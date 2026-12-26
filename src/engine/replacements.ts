import type { CardData, CardInstance, GameState, ManaColor, PlayerState, ZoneType } from '@/types';
import {
  getActiveFaceTypeLine,
  hasActiveLayerEffects,
  hasKeyword,
  hasPrintedChangeling,
  isActiveCreature,
} from './cardUtils';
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
  keywords?: string[];
  source: string;
}

export interface EsixCopySpec {
  sourceInstanceId: string;
  name: string;
  power: number;
  toughness: number;
  colors: ManaColor[];
  typeLine: string;
  keywords: string[];
  oracleText?: string;
  source: string;
}

export interface TokenReplacementResult {
  finalCount: number;
  appliedSources: string[];
  extraTokens?: ExtraTokenSpec[];
  /** Populated when Esix, Fractal Bloom replaces token creation with token copies of another creature. */
  replaceWithCopyOf?: EsixCopySpec;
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
  gisaExilerId?: string;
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
  /** If set (Nine Lives), damage was prevented and 1 incarnation counter must be placed on this Nine Lives permanent. */
  nineLivesId?: string;
  /** If set (Weeping Angel), combat damage to this creature was prevented and its owner shuffles it into their library. */
  shuffleTargetCreatureId?: string;
  /** Populated when Deflecting Palm / Comeuppance prevents damage and reflects that much damage to the source's controller or creature. */
  reflectedDamage?: {
    amount: number;
    targetPlayerId?: string;
    targetCreatureId?: string;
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
  if (!notes || (notes.indexOf('p') === -1 && notes.indexOf('P') === -1) || !PHASED_OUT_RE.test(notes)) return false;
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
  isCombat = false,
  sourceInstanceId: string | null = null
): boolean {
  const extended = state as GameState & { damageCantBePreventedThisTurn?: boolean };
  if (extended.damageCantBePreventedThisTurn === true) return true;

  // Malignus: "Damage that would be dealt by this creature can't be prevented."
  if (sourceInstanceId) {
    const srcInst = state.cards[sourceInstanceId];
    const srcComp = computed[sourceInstanceId];
    if (srcInst && !srcInst.faceDown && !isPhasedOut(srcInst) && !srcComp?.abilitiesRemoved) {
      const sLow = (srcComp?.activeName ?? srcInst.card.name).trim().toLowerCase();
      if (sLow === 'malignus') return true;
    }
  }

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

/** Return the active face's trimmed lowercase name (handles DFCs even when `activeFaceIndex` is undefined or `cardFaces` is absent). */
function getActiveFaceNameLower(inst: CardInstance): string {
  const faceIdx = inst.activeFaceIndex ?? 0;
  const faceName = inst.card.cardFaces?.[faceIdx]?.name;
  if (faceName) return faceName.trim().toLowerCase();
  const rawName = inst.card.name;
  if (rawName.includes('//')) {
    const parts = rawName.split('//');
    const picked = parts[faceIdx] ?? parts[0];
    if (picked && picked.trim().length > 0) return picked.trim().toLowerCase();
  }
  return rawName.trim().toLowerCase();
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
    const rawName = comp.activeName !== undefined ? comp.activeName : inst.card.name;
    let lowerName = rawName.trim().toLowerCase();
    if (lowerName.includes('//')) {
      const parts = lowerName.split('//');
      const faceIdx = inst.activeFaceIndex ?? 0;
      const picked = parts[faceIdx] ?? parts[0];
      if (picked && picked.trim().length > 0) lowerName = picked.trim();
    }
    if (!lowerName) continue;
    result.push({ inst, comp, lowerName });
  }
  return result;
}

/**
 * Layer-4 & face-down aware battlefield creature-subtype check (usable without circular imports across
 * `mana.ts`, `replacements.ts`, and `runtimeHandlers.ts`).
 * - Respects face-down (CR 708.2: no printed subtypes or printed Changeling).
 * - Respects Layer-4 subtype-overwriting effects (`Lignify`, `Kenrith's Transformation`, `Song of the Dryads`,
 *   `Darksteel Mutation`, `Imprisoned in the Moon`, `Polymorphist's Jest`).
 * - Respects CR 613.3: Layer-6-only ability removal (`Humility`, `Dress Down`) does NOT remove Layer-4 Changeling!
 * - Respects active `Maskwood Nexus` for creatures you control.
 */
export function hasBattlefieldCreatureSubtype(
  state: GameState,
  inst: CardInstance,
  rawSubtype: string,
  computedMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  const target = rawSubtype.trim().toLowerCase();
  if (!target) return false;

  const hasActiveMaskwood = (controllerId: string): boolean => {
    const bf = state.zones.battlefield;
    for (let i = 0; i < bf.length; i++) {
      const bid = bf[i];
      const perm = state.cards[bid];
      if (!perm || perm.faceDown || isPhasedOut(perm) || perm.controllerId !== controllerId) continue;
      if (computedMap?.[bid]?.abilitiesRemoved) continue;
      if (getActiveFaceNameLower(perm) === 'maskwood nexus') return true;
    }
    return false;
  };

  if (inst.zone !== 'battlefield') {
    const tl = inst.card.typeLine.toLowerCase();
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`, 'i').test(tl)) return true;
    return hasPrintedChangeling(inst.card);
  }

  const comp = computedMap?.[inst.instanceId];

  // Face-down battlefield permanents have NO printed subtypes or Changeling (CR 708.2)
  if (inst.faceDown) {
    if (comp?.subtypes.some((s) => s.toLowerCase() === target)) return true;
    if (target === 'bear' && inst.notes?.includes('__added_subtype_bear:')) return true;
    const granted = readInternalTag(inst.notes, 'granted_subtypes');
    if (granted && granted.split(',').some((s) => s.trim().toLowerCase() === target)) return true;
    const isCrea = comp ? comp.isCreature : true;
    return isCrea && hasActiveMaskwood(inst.controllerId);
  }

  // Check Layer-4 subtype-overwriting effects
  let layer4Overwritten = false;
  let becameNonCreatureLand = false;
  if (inst.notes?.includes(`__polymorphists_jest_turn:${state.turnNumber}`)) {
    layer4Overwritten = true;
    if (target === 'frog') return true;
  } else {
    const bf = state.zones.battlefield;
    for (let i = 0; i < bf.length; i++) {
      const auraId = bf[i];
      const aura = state.cards[auraId];
      if (!aura || aura.attachedTo !== inst.instanceId || isPhasedOut(aura) || aura.faceDown) continue;
      if (computedMap?.[auraId]?.abilitiesRemoved) continue;
      const aLow = getActiveFaceNameLower(aura);
      if (aLow === 'song of the dryads' || aLow === 'imprisoned in the moon') {
        layer4Overwritten = true;
        becameNonCreatureLand = true;
        break;
      }
      if (aLow === 'lignify' || aLow === "kenrith's transformation" || aLow === 'darksteel mutation') {
        layer4Overwritten = true;
        if (
          (aLow === 'lignify' && target === 'treefolk') ||
          (aLow === "kenrith's transformation" && target === 'elk') ||
          (aLow === 'darksteel mutation' && target === 'insect')
        ) {
          return true;
        }
      }
    }
  }

  if (becameNonCreatureLand) {
    return false;
  }

  if (comp && comp.subtypes.some((s) => s.toLowerCase() === target)) {
    return true;
  }

  if (!layer4Overwritten) {
    if (!comp) {
      // Check granted subtypes / active clone copy / active face typeLine when no precomputed layer map is passed
      if (target === 'bear' && inst.notes?.includes('__added_subtype_bear:')) return true;
      const granted = readInternalTag(inst.notes, 'granted_subtypes');
      if (granted && granted.split(',').some((s) => s.trim().toLowerCase() === target)) return true;
      const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if ((inst.counters?.['__sakashima_clone_active'] ?? 0) > 0) {
        const copyType = readInternalTag(inst.notes, 'sakashima_copy_type') ?? '';
        if (new RegExp(`\\b${escaped}\\b`, 'i').test(copyType)) return true;
        const copyKws = (readInternalTag(inst.notes, 'sakashima_copy_kws') ?? '').toLowerCase();
        if (copyKws.includes('changeling')) return true;
      } else {
        const tl = getActiveFaceTypeLine(inst).toLowerCase();
        if (new RegExp(`\\b${escaped}\\b`, 'i').test(tl)) return true;
      }
    }
    // CR 613.3: Changeling is Layer 4, so Layer-6-only ability removal (Humility / Dress Down) does NOT strip it!
    if (hasPrintedChangeling(inst.card)) return true;
    const kws = comp ? comp.keywords : inst.card.keywords ?? [];
    if (hasKeyword(kws, 'changeling')) return true;
  }

  const isCrea = comp ? comp.isCreature : isActiveCreature(inst, state.turnNumber);
  if (isCrea && hasActiveMaskwood(inst.controllerId)) {
    return true;
  }
  return false;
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
  'adrix and nev, twincasters',
  'exalted sunborn',
  'primal vigor',
  'ojer taq, deepest foundation',
  'chatterfang, squirrel general',
  'peregrin took',
  'academy manufactor',
  'esix, fractal bloom',
  'stridehangar automaton',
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
  'liesa, forgotten archangel',
  'gisa, glorious resurrector',
  'vren, the relentless',
  'wheel of sun and moon',
  "misery's shadow",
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
  'gisela, blade of goldnight',
  'twinflame tyrant',
  'dolmen gate',
  'statecraft',
  'weeping angel',
  "reidane, god of the worthy // valkmira, protector's shield",
  "valkmira, protector's shield",
  'ancient adamantoise',
  'vigor',
  'nine lives',
  'spiked corridor // torture pit',
  'spiked corridor',
  'torture pit',
  'sword of wealth and power',
  'fog bank',
  'malignus',
]);

const LIFE_REPLACEMENT_BF_NAMES = new Set([
  'platinum emperion',
  'erebos, god of the dead',
  'sulfuric vortex',
  'leyline of punishment',
  'rhox faithmender',
  'boon reflection',
  "alhammarret's archive",
  'angel of vitality',
  'the wind crystal',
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
  "kinjalli's sunwing",
  'thalia, heretic cathar',
  'root maze',
  'mycosynth lattice',
  'ashaya, soul of the wild',
  "reidane, god of the worthy // valkmira, protector's shield",
  'reidane, god of the worthy',
]);

function battlefieldHasAnyNamed(state: GameState, names: ReadonlySet<string>): boolean {
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const inst = cards[bf[i]];
    if (!inst || inst.faceDown || isPhasedOut(inst)) continue;
    if (names.has(getActiveFaceNameLower(inst))) return true;
  }
  return false;
}

function readInternalTag(notes: string | undefined, key: string): string | null {
  if (!notes) return null;
  const prefix = `__${key}:`;
  if (!notes.includes(prefix)) return null;
  for (const part of notes.split(' | ')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  return null;
}

function writeInternalTag(inst: CardInstance, key: string, value: string): void {
  const prefix = `__${key}:`;
  const parts = (inst.notes ?? '')
    .split(' | ')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith(prefix));
  parts.push(`${prefix}${value}`);
  inst.notes = parts.join(' | ');
}

/**
 * MTG-Arena-style per-player battlefield token ceiling preventing exponential multiplier blowups
 * (e.g. Ojer Taq + Helm of the Host `3^7`, Myrel + Ojer Taq + Exalted Sunborn, Preston + Exalted Sunborn)
 * from creating thousands/Infinity tokens in a single event and hanging gameplay.
 */
export const MAX_BATTLEFIELD_TOKENS_PER_PLAYER = 200;

function getRemainingTokenBudget(state: GameState, playerId: string): number {
  let current = 0;
  for (let i = 0; i < state.zones.battlefield.length; i++) {
    const c = state.cards[state.zones.battlefield[i]];
    if (c && c.isToken && c.controllerId === playerId) current++;
  }
  return Math.max(0, MAX_BATTLEFIELD_TOKENS_PER_PLAYER - current);
}

function clampTokenMult(val: number): number {
  if (!Number.isFinite(val) || Number.isNaN(val) || val <= 0) {
    return 0;
  }
  return Math.min(val, MAX_BATTLEFIELD_TOKENS_PER_PLAYER + 1);
}

export function applyTokenReplacements(
  state: GameState,
  controllerId: string,
  baseCount: number,
  options?: { isCreatureToken?: boolean; isArtifactToken?: boolean; tokenName?: string; tokenTypeLine?: string }
): TokenReplacementResult {
  if (!Number.isFinite(baseCount) || baseCount <= 0) {
    return { finalCount: 0, appliedSources: [] };
  }
  const safeBaseCount = Math.floor(baseCount);
  if (safeBaseCount <= 0) {
    return { finalCount: 0, appliedSources: [] };
  }
  const initialBudget = getRemainingTokenBudget(state, controllerId);
  if (initialBudget <= 0) {
    return { finalCount: 0, appliedSources: [] };
  }
  if (!battlefieldHasAnyNamed(state, TOKEN_REPLACEMENT_NAMES)) {
    return { finalCount: Math.min(safeBaseCount, initialBudget), appliedSources: [] };
  }

  let isCreatureToken = options?.isCreatureToken ?? true;
  const tokLower = (options?.tokenName ?? '').trim().toLowerCase();
  const isManufactorKind = tokLower === 'clue' || tokLower === 'food' || tokLower === 'treasure';
  const KNOWN_ARTIFACT_TOKEN_NAMES = new Set([
    'treasure', 'clue', 'food', 'blood', 'map', 'powerstone', 'gold', 'junk', 'shard',
    'thopter', 'servo', 'construct', 'myr', 'golem', 'incubator', 'the blackjack', 'lander', 'smaug',
  ]);
  const isArtifactToken =
    options?.isArtifactToken === true ||
    Boolean(options?.tokenTypeLine && options.tokenTypeLine.toLowerCase().includes('artifact')) ||
    KNOWN_ARTIFACT_TOKEN_NAMES.has(tokLower);
  const computed = evaluateContinuousEffects(state, { battlefieldOnly: true });
  const activePerms = getActiveBattlefieldPermanents(state, computed);

  let allTokenMultiplier = 1;
  let creatureTokenMultiplier = 1;
  let chatterfangCount = 0;
  let peregrinCount = 0;
  let manufactorCount = 0;
  let stridehangarCount = 0;
  let replaceWithCopyOf: EsixCopySpec | undefined;
  const appliedSources: string[] = [];

  // Esix, Fractal Bloom: "The first time you would create one or more tokens during each of your turns,
  // you may instead choose a creature other than Esix, Fractal Bloom and create that many tokens that are copies of that creature."
  const activeTurnPlayerId = state.players[state.activePlayerIndex]?.id;
  if (activeTurnPlayerId === controllerId) {
    const esixEntry = activePerms.find(
      (p) =>
        p.inst.controllerId === controllerId &&
        p.lowerName === 'esix, fractal bloom' &&
        readInternalTag(p.inst.notes, 'esix_used_turn') !== String(state.turnNumber)
    );
    if (esixEntry) {
      let bestTarget: CardInstance | null = null;
      let bestScore = -1;
      for (const bfId of state.zones.battlefield) {
        if (bfId === esixEntry.inst.instanceId) continue;
        const cand = state.cards[bfId];
        if (!cand || isPhasedOut(cand)) continue;
        const candComp = computed[bfId];
        const candIsCrea = candComp
          ? candComp.isCreature
          : Boolean(cand.faceDown || parseCardTypeLine(cand.card).cardTypes.includes('Creature'));
        if (!candIsCrea) continue;
        if (cand.faceDown) {
          if (4 > bestScore) {
            bestScore = 4;
            bestTarget = cand;
          }
          continue;
        }
        const face =
          cand.activeFaceIndex !== undefined && cand.card.cardFaces?.[cand.activeFaceIndex]
            ? cand.card.cardFaces[cand.activeFaceIndex]
            : cand.card;
        const pow = candComp?.basePower ?? (parseInt(face.power ?? '0', 10) || 0);
        const tgh = candComp?.baseToughness ?? (parseInt(face.toughness ?? '0', 10) || 0);
        const score = pow * 2 + tgh + (cand.card.cmc ?? 0) + 5;
        if (score > bestScore) {
          bestScore = score;
          bestTarget = cand;
        }
      }
      if (bestTarget) {
        writeInternalTag(esixEntry.inst, 'esix_used_turn', String(state.turnNumber));
        if (bestTarget.faceDown) {
          replaceWithCopyOf = {
            sourceInstanceId: bestTarget.instanceId,
            name: '',
            power: 2,
            toughness: 2,
            colors: [],
            typeLine: 'Token Creature',
            keywords: [],
            oracleText: '',
            source: 'Esix, Fractal Bloom',
          };
        } else {
          const isCloneTarget = (bestTarget.counters?.['__sakashima_clone_active'] ?? 0) > 0;
          const face =
            bestTarget.activeFaceIndex !== undefined && bestTarget.card.cardFaces?.[bestTarget.activeFaceIndex]
              ? bestTarget.card.cardFaces[bestTarget.activeFaceIndex]
              : bestTarget.card;
          const compTgt = computed[bestTarget.instanceId];
          const copyName = isCloneTarget
            ? (readInternalTag(bestTarget.notes, 'sakashima_copy_name') ?? face.name)
            : face.name;
          const copyPow = isCloneTarget
            ? parseInt(readInternalTag(bestTarget.notes, 'sakashima_copy_pow') ?? String(compTgt?.basePower ?? 0), 10) || 0
            : (parseInt(face.power ?? '', 10) || compTgt?.basePower || 0);
          const copyTgh = isCloneTarget
            ? parseInt(readInternalTag(bestTarget.notes, 'sakashima_copy_tgh') ?? String(compTgt?.baseToughness ?? 0), 10) || 0
            : (parseInt(face.toughness ?? '', 10) || compTgt?.baseToughness || 0);
          const rawTypeLine = isCloneTarget && compTgt ? compTgt.typeLine : face.typeLine;
          const copyTypeLine = /\btoken\b/i.test(rawTypeLine) ? rawTypeLine : `Token ${rawTypeLine}`;
          const copyColors = (face.colors ?? bestTarget.card.colors).filter((c): c is ManaColor => c !== 'C');
          const copyKws = isCloneTarget
            ? (readInternalTag(bestTarget.notes, 'sakashima_copy_kws') ?? '').split('|').filter(Boolean)
            : [...(bestTarget.card.keywords ?? [])];
          replaceWithCopyOf = {
            sourceInstanceId: bestTarget.instanceId,
            name: copyName,
            power: copyPow,
            toughness: copyTgh,
            colors: copyColors,
            typeLine: copyTypeLine,
            keywords: copyKws,
            oracleText: face.oracleText,
            source: 'Esix, Fractal Bloom',
          };
        }
        isCreatureToken = true;
        appliedSources.push(esixEntry.inst.card.name);
      }
    }
  }

  for (const { inst, lowerName } of activePerms) {
    const isOwn = inst.controllerId === controllerId;

    if (
      isOwn &&
      (lowerName === 'doubling season' ||
        lowerName === 'parallel lives' ||
        lowerName === 'anointed procession' ||
        lowerName === 'mondrak, glory dominus' ||
        lowerName === 'adrix and nev, twincasters' ||
        lowerName === 'exalted sunborn')
    ) {
      allTokenMultiplier = clampTokenMult(allTokenMultiplier * 2);
      appliedSources.push(inst.card.name);
      continue;
    }

    if (lowerName === 'primal vigor') {
      // Primal Vigor affects ALL players!
      allTokenMultiplier = clampTokenMult(allTokenMultiplier * 2);
      appliedSources.push(inst.card.name);
      continue;
    }

    if (isOwn && lowerName === 'ojer taq, deepest foundation') {
      creatureTokenMultiplier = clampTokenMult(creatureTokenMultiplier * 3);
      if (isCreatureToken) {
        appliedSources.push(inst.card.name);
      }
      continue;
    }

    if (isOwn && lowerName === 'chatterfang, squirrel general') {
      chatterfangCount += 1;
      appliedSources.push(inst.card.name);
      continue;
    }

    if (isOwn && lowerName === 'peregrin took') {
      peregrinCount += 1;
      appliedSources.push(inst.card.name);
      continue;
    }

    if (isOwn && lowerName === 'academy manufactor') {
      manufactorCount += 1;
      if (isManufactorKind || peregrinCount > 0) {
        appliedSources.push(inst.card.name);
      }
      continue;
    }

    if (isOwn && lowerName === 'stridehangar automaton') {
      stridehangarCount += 1;
      if (isArtifactToken || peregrinCount > 0) {
        appliedSources.push(inst.card.name);
      }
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

  // Academy Manufactor: 1st replaces Clue/Food/Treasure with 1 of each; each additional triples (3^(k-1))
  // Optimal CR 616.1: when Esix, Fractal Bloom replaces the event with creature copies (`replaceWithCopyOf`),
  // apply Academy Manufactor FIRST (1 Treasure -> 3^k tokens) then Esix turns ALL 3^k tokens into creature copies!
  const esixAbsorbsManufactor = Boolean(replaceWithCopyOf && manufactorCount > 0 && isManufactorKind);
  const manufactorExp = Math.min(10, esixAbsorbsManufactor ? manufactorCount : manufactorCount - 1);
  const manufactorMult =
    manufactorCount > 0 && isManufactorKind ? clampTokenMult(Math.pow(3, manufactorExp)) : 1;
  const primaryMultiplier = clampTokenMult(
    isCreatureToken || replaceWithCopyOf
      ? allTokenMultiplier * creatureTokenMultiplier * manufactorMult
      : allTokenMultiplier * manufactorMult
  );
  const rawFinalCount = clampTokenMult(safeBaseCount * primaryMultiplier);
  const finalCount = Math.min(initialBudget, Math.max(0, Math.floor(rawFinalCount)));
  const remainingByPlayer = new Map<string, number>([[controllerId, Math.max(0, initialBudget - finalCount)]]);
  const consumeExtraBudget = (pid: string, requested: number): number => {
    const safeReq = Math.max(0, Math.floor(clampTokenMult(requested)));
    if (safeReq <= 0) return 0;
    let rem = remainingByPlayer.get(pid);
    if (rem === undefined) {
      rem = getRemainingTokenBudget(state, pid);
    }
    const granted = Math.min(rem, safeReq);
    remainingByPlayer.set(pid, rem - granted);
    return granted;
  };

  const extraTokens: ExtraTokenSpec[] = [];

  // Academy Manufactor extra Clue/Food/Treasure tokens when primary is one of the trio (skipped if Esix absorbed all 3^k into primary!)
  if (manufactorCount > 0 && isManufactorKind && !esixAbsorbsManufactor) {
    const eachCount = clampTokenMult(safeBaseCount * manufactorMult * allTokenMultiplier);
    const trio: Array<{ key: string; name: string; typeLine: string }> = [
      { key: 'clue', name: 'Clue', typeLine: 'Token Artifact — Clue' },
      { key: 'food', name: 'Food', typeLine: 'Token Artifact — Food' },
      { key: 'treasure', name: 'Treasure', typeLine: 'Token Artifact — Treasure' },
    ];
    for (const item of trio) {
      if (item.key === tokLower) continue;
      const capped = consumeExtraBudget(controllerId, eachCount);
      if (capped <= 0) continue;
      extraTokens.push({
        controllerId,
        name: item.name,
        count: capped,
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: item.typeLine,
        source: 'Academy Manufactor',
      });
    }
  }

  // Peregrin Took: "+1 Food" per Peregrin Took (optimal CR 616.1 applies Peregrin BEFORE doublers & Academy Manufactor!)
  if (peregrinCount > 0) {
    const foodBase = clampTokenMult(peregrinCount * allTokenMultiplier);
    if (manufactorCount > 0) {
      const mFactor = clampTokenMult(Math.pow(3, Math.min(10, manufactorCount - 1)));
      const cnt = clampTokenMult(foodBase * mFactor);
      for (const item of [
        { name: 'Food', typeLine: 'Token Artifact — Food' },
        { name: 'Clue', typeLine: 'Token Artifact — Clue' },
        { name: 'Treasure', typeLine: 'Token Artifact — Treasure' },
      ]) {
        const capped = consumeExtraBudget(controllerId, cnt);
        if (capped <= 0) continue;
        extraTokens.push({
          controllerId,
          name: item.name,
          count: capped,
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: item.typeLine,
          source: 'Peregrin Took + Academy Manufactor',
        });
      }
    } else {
      const capped = consumeExtraBudget(controllerId, foodBase);
      if (capped > 0) {
        extraTokens.push({
          controllerId,
          name: 'Food',
          count: capped,
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Food',
          source: 'Peregrin Took',
        });
      }
    }
  }

  if (chatterfangCount > 0) {
    // Under optimal CR 616.1 ordering, apply Chatterfang(s) first, then all-token multipliers,
    // then creature-token multipliers (Squirrels are always creature tokens!).
    const basePlusExtras = clampTokenMult(
      safeBaseCount * (manufactorCount > 0 && isManufactorKind ? clampTokenMult(Math.pow(3, Math.min(10, manufactorCount))) : 1) +
        (peregrinCount > 0 ? peregrinCount * (manufactorCount > 0 ? clampTokenMult(3 * Math.pow(3, Math.min(10, manufactorCount - 1))) : 1) : 0)
    );
    let squirrelBase = 0;
    for (let i = 0; i < chatterfangCount; i++) {
      squirrelBase = clampTokenMult(squirrelBase + basePlusExtras + squirrelBase);
    }
    const squirrelCount = consumeExtraBudget(
      controllerId,
      clampTokenMult(squirrelBase * allTokenMultiplier * creatureTokenMultiplier)
    );
    if (squirrelCount > 0) {
      extraTokens.push({
        controllerId,
        name: 'Squirrel',
        count: squirrelCount,
        power: 1,
        toughness: 1,
        colors: ['G'],
        typeLine: 'Token Creature — Squirrel',
        source: 'Chatterfang, Squirrel General',
      });
    }
  }

  // Stridehangar Automaton: "If one or more artifact tokens would be created under your control,
  // those tokens plus an additional 1/1 colorless Thopter artifact creature token with flying are created instead."
  if (stridehangarCount > 0 && (isArtifactToken || peregrinCount > 0)) {
    const thopterCount = consumeExtraBudget(
      controllerId,
      clampTokenMult(stridehangarCount * allTokenMultiplier * creatureTokenMultiplier)
    );
    if (thopterCount > 0) {
      extraTokens.push({
        controllerId,
        name: 'Thopter',
        count: thopterCount,
        power: 1,
        toughness: 1,
        colors: [],
        typeLine: 'Token Artifact Creature — Thopter',
        keywords: ['Flying'],
        source: 'Stridehangar Automaton',
      });
    }
  }

  return {
    finalCount,
    appliedSources,
    ...(extraTokens.length > 0 ? { extraTokens } : {}),
    ...(replaceWithCopyOf ? { replaceWithCopyOf } : {}),
  };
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
  const card = state.cards[instanceId];
  if (!card) {
    return { finalZone: toZone };
  }

  // CR 702.180a Harmonize: if a spell cast using Harmonize would leave the stack to any zone other than exile, exile it instead!
  if (
    fromZone === 'stack' &&
    toZone !== 'exile' &&
    card.notes?.includes('__cast_via_harmonize:1')
  ) {
    return {
      finalZone: 'exile',
      appliedSource: 'Harmonize',
    };
  }

  if (toZone !== 'graveyard') {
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

  // CR 702.146 / Disturb back-face exile replacement (e.g. Ghastly Mimicry, Benevolent Geist:
  // "If [card] would be put into a graveyard from anywhere, exile it instead.")
  let isDisturbBackFaceExile = false;
  if (card.activeFaceIndex === 1 && !card.faceDown) {
    const backFaceOracle =
      card.card.cardFaces?.[1]?.oracleText ??
      (card.card.oracleText?.includes('\n//\n') ? card.card.oracleText.split(/\n\/\/\n/)[1] : '');
    if (
      backFaceOracle &&
      /if\s+.+?\s+would\s+be\s+put\s+into\s+a\s+graveyard\s+from\s+anywhere,\s*exile\s+it\s+instead/i.test(backFaceOracle)
    ) {
      isDisturbBackFaceExile = true;
    }
  }

  if (
    !isSelfShuffler &&
    !hasFinalityCounter &&
    !isDisturbBackFaceExile &&
    !battlefieldHasAnyNamed(state, ZONE_REPLACEMENT_BF_NAMES)
  ) {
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
  //    and Disturb back-face self-exile replacement effects (Ghastly Mimicry, Benevolent Geist).
  //    On battlefield, Humility/Dress Down removes this ability before the move (CR 614.10a).
  //    From hand/library/stack, Humility does not apply so it ALWAYS replaces!
  //    Under CR 616.1, if both Blightsteel and Rest in Peace / Finality counter apply, owner chooses Blightsteel -> library!
  const cardAbilitiesActive = !(fromZone === 'battlefield' && cardComp?.abilitiesRemoved);
  if (cardAbilitiesActive && isDisturbBackFaceExile) {
    return {
      finalZone: 'exile',
      appliedSource: card.card.cardFaces?.[1]?.name ?? card.card.name,
    };
  }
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

    // Misery's Shadow: If a creature an opponent controls would die, exile it instead (includes tokens!).
    if (lowerName === "misery's shadow") {
      if (isDying && cardIsCreature && card.controllerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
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

    // Liesa, Forgotten Archangel & Vren, the Relentless: "If a creature an opponent controls would die, exile it instead."
    if (lowerName === 'liesa, forgotten archangel' || lowerName === 'vren, the relentless') {
      if (isDying && cardIsCreature && card.controllerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
        });
      }
      continue;
    }

    // Gisa, Glorious Resurrector: "If a creature an opponent controls would die, exile it instead."
    if (lowerName === 'gisa, glorious resurrector') {
      if (isDying && cardIsCreature && card.controllerId !== inst.controllerId) {
        candidates.push({
          finalZone: 'exile',
          appliedSource: inst.card.name,
          gisaExilerId: inst.instanceId,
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
    const plainExile = candidates.find((c) => !c.extraTokens && !c.voidCounter && !c.gisaExilerId);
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
  skipDeflectingPalm = false,
  sourceCard?: CardData | null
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
  const hasAnyStaggerOrCustomPrev = Object.values(state.cards).some((c) => {
    const n = c.notes;
    return Boolean(
      n &&
        (n.includes('stagger_double_dmg:') ||
          n.includes('obscuring_haze_turn:') ||
          n.includes('galadhrim_ambush_turn:') ||
          n.includes('galadhrim_nonelf_fog_turn:') ||
          n.includes('comeuppance_turn:') ||
          n.includes('judgment_of_alexander_turn:') ||
          n.includes('judgment_alex_turn:') ||
          n.includes('jeska_triple_combat:') ||
          n.includes('prevent_all_dmg_player_turn:') ||
          n.includes('prevent_combat_dmg_player_pws_turn:') ||
          n.includes('selfless_squire_fog_turn:'))
    );
  });
  const targetHasSpecialProt =
    target.kind === 'creature' &&
    (() => {
      const tInst = state.cards[target.id];
      if (!tInst || tInst.faceDown) return false;
      const kws = [
        ...(tInst.card.keywords ?? []),
        ...(tInst.grantedKeywords ?? []),
        ...(tInst.tempGrantedKeywords ?? []),
      ];
      const oLow = (tInst.card.oracleText ?? '').toLowerCase();
      return (
        hasKeyword(kws, 'protection from multicolored') ||
        hasKeyword(kws, 'protection from creatures') ||
        oLow.includes('protection from multicolored') ||
        oLow.includes('protection from creatures') ||
        tInst.card.name.trim().toLowerCase() === 'spectrum sentinel' ||
        (tInst.counters['__sakashima_clone_active'] ?? 0) > 0
      );
    })();
  if (!battlefieldHasAnyNamed(state, DAMAGE_REPLACEMENT_BF_NAMES) && !hasAnyStaggerOrCustomPrev && !targetHasSpecialProt) {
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
  const unpreventable = isDamageUnpreventable(state, computed, isCombat, sourceInstanceId);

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
      // Nine Lives: "If a source would deal damage to you, prevent that damage and put an incarnation counter on this enchantment."
      const nineLives = activePerms.find(
        (p) => p.lowerName === 'nine lives' && p.inst.controllerId === target.id
      );
      if (nineLives) {
        return {
          finalAmount: 0,
          prevented: true,
          appliedSources: [nineLives.inst.card.name],
          nineLivesId: nineLives.inst.instanceId,
        };
      }
    }

    // Sword of Wealth and Power + Spectrum Sentinel + Seasoned Dungeoneer (CR 702.16e):
    // Protection from instants/sorceries/multicolored/creatures prevents damage from matching sources!
    if (target.kind === 'creature' && (sourceInstanceId || sourceCard)) {
      const srcInstForProt = sourceInstanceId ? state.cards[sourceInstanceId] : undefined;
      const srcCardForProt = sourceCard ?? srcInstForProt?.card;
      const srcCompForProt = sourceInstanceId ? computed[sourceInstanceId] : undefined;
      const tgtComp = computed[target.id];
      const srcTl = (srcCompForProt?.typeLine ?? srcCardForProt?.typeLine ?? '').toLowerCase();
      const srcIsInst = srcTl.includes('instant');
      const srcIsSorc = srcTl.includes('sorcery');
      const srcIsCrea = srcCompForProt
        ? srcCompForProt.isCreature
        : Boolean(srcInstForProt?.faceDown || srcTl.includes('creature'));
      const srcColors = srcCompForProt
        ? srcCompForProt.colors
        : (srcInstForProt?.faceDown ? [] : (srcCardForProt?.colors ?? []));
      const srcIsMulti = srcColors.filter((c) => c !== 'C').length >= 2;
      if (
        tgtComp &&
        ((srcIsInst && hasKeyword(tgtComp.keywords, 'protection from instants')) ||
          (srcIsSorc && hasKeyword(tgtComp.keywords, 'protection from sorceries')) ||
          (srcIsMulti && hasKeyword(tgtComp.keywords, 'protection from multicolored')) ||
          (srcIsCrea && hasKeyword(tgtComp.keywords, 'protection from creatures')))
      ) {
        return {
          finalAmount: 0,
          prevented: true,
          appliedSources: ['Protection'],
        };
      }
    }

    // Fog Bank: Prevent all combat damage that would be dealt to and dealt by this creature.
    if (isCombat) {
      if (target.kind === 'creature') {
        const tInst = state.cards[target.id];
        if (
          tInst &&
          !tInst.faceDown &&
          !isPhasedOut(tInst) &&
          !computed[target.id]?.abilitiesRemoved &&
          (computed[target.id]?.activeName ?? tInst.card.name).trim().toLowerCase() === 'fog bank'
        ) {
          return { finalAmount: 0, prevented: true, appliedSources: ['Fog Bank'] };
        }
      }
      if (sourceInstanceId) {
        const sInst = state.cards[sourceInstanceId];
        if (
          sInst &&
          !sInst.faceDown &&
          !isPhasedOut(sInst) &&
          !computed[sourceInstanceId]?.abilitiesRemoved &&
          (computed[sourceInstanceId]?.activeName ?? sInst.card.name).trim().toLowerCase() === 'fog bank'
        ) {
          return { finalAmount: 0, prevented: true, appliedSources: ['Fog Bank'] };
        }
      }
    }

    // Weeping Angel: If this creature would deal combat damage to a creature, prevent that damage and that creature's owner shuffles it into their library.
    if (isCombat && target.kind === 'creature' && sourceInstanceId) {
      const srcWeep = activePerms.find(
        (p) => p.inst.instanceId === sourceInstanceId && p.lowerName === 'weeping angel'
      );
      if (srcWeep) {
        const tgtInstW = state.cards[target.id];
        const tgtIsCreaW = Boolean(
          tgtInstW &&
            (computed[target.id]?.isCreature ??
              (tgtInstW.faceDown || parseCardTypeLine(tgtInstW.card).cardTypes.includes('Creature')))
        );
        if (tgtInstW && tgtIsCreaW) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: ['Weeping Angel'],
            shuffleTargetCreatureId: target.id,
          };
        }
      }
    }

    // Dolmen Gate: Prevent all combat damage that would be dealt to attacking creatures you control.
    if (isCombat && target.kind === 'creature') {
      const targetInst = state.cards[target.id];
      const isAttacking = Boolean(
        state.combat.active && state.combat.attackers.some((a) => a.attackerId === target.id)
      );
      if (targetInst && isAttacking) {
        const dolmen = activePerms.find(
          (p) => p.lowerName === 'dolmen gate' && p.inst.controllerId === targetInst.controllerId
        );
        if (dolmen) {
          return { finalAmount: 0, prevented: true, appliedSources: [dolmen.inst.card.name] };
        }
      }
    }

    // Statecraft: Prevent all combat damage that would be dealt to and dealt by creatures you control (NOT Planeswalkers!).
    if (isCombat) {
      const targetInst = target.kind === 'creature' ? state.cards[target.id] : null;
      const targetIsCrea = Boolean(
        targetInst &&
          (computed[target.id]?.isCreature ??
            (!targetInst.faceDown
              ? parseCardTypeLine(targetInst.card).cardTypes.includes('Creature')
              : true))
      );
      const srcInst = sourceInstanceId ? state.cards[sourceInstanceId] : null;
      const srcIsCrea = Boolean(
        srcInst &&
          (computed[srcInst.instanceId]?.isCreature ??
            (srcInst.faceDown || parseCardTypeLine(srcInst.card).cardTypes.includes('Creature')))
      );
      for (const { inst, lowerName } of activePerms) {
        if (lowerName !== 'statecraft') continue;
        if (
          (targetInst && targetIsCrea && targetInst.controllerId === inst.controllerId) ||
          (srcInst && srcIsCrea && srcInst.controllerId === inst.controllerId)
        ) {
          return { finalAmount: 0, prevented: true, appliedSources: [inst.card.name] };
        }
      }
    }

    // Obscuring Haze / Galadhrim Ambush / Comeuppance / Judgment of Alexander turn-based preventions
    const srcInstPrev = sourceInstanceId ? state.cards[sourceInstanceId] : null;
    const srcCompPrev = sourceInstanceId ? computed[sourceInstanceId] : undefined;
    const srcPrevIsCrea = Boolean(
      srcInstPrev &&
        (srcCompPrev ? srcCompPrev.isCreature : (srcInstPrev.faceDown || parseCardTypeLine(srcInstPrev.card).cardTypes.includes('Creature')))
    );
    const targetInstPrev = target.kind === 'creature' ? state.cards[target.id] : null;
    const targetPrevIsPw = Boolean(
      targetInstPrev &&
        (computed[target.id]?.isPlaneswalker ??
          (!targetInstPrev.faceDown && parseCardTypeLine(targetInstPrev.card).cardTypes.includes('Planeswalker')))
    );
    const turnStr = String(state.turnNumber);
    for (const c of Object.values(state.cards)) {
      const notes = c.notes;
      if (!notes) continue;
      // Selfless Squire: Prevent all damage that would be dealt to you this turn.
      if (target.kind === 'player') {
        const squireTag = readInternalTag(notes, 'selfless_squire_fog_turn');
        if (squireTag === `${target.id}@${turnStr}`) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: ['Selfless Squire'],
          };
        }
      }
      // Obscuring Haze
      const hazeTag = readInternalTag(notes, 'obscuring_haze_turn');
      if (
        (hazeTag === turnStr || hazeTag?.endsWith(`@${turnStr}`) || notes.includes(`obscuring_haze_turn:${turnStr}`)) &&
        srcInstPrev &&
        srcPrevIsCrea
      ) {
        const hazeCaster = hazeTag && hazeTag.includes('@') ? hazeTag.split('@')[0] : c.controllerId;
        if (srcInstPrev.controllerId !== hazeCaster) {
          return { finalAmount: 0, prevented: true, appliedSources: ['Obscuring Haze'] };
        }
      }
      // Galadhrim Ambush: prevent all combat damage that would be dealt this turn by non-Elf creatures
      const galTag =
        readInternalTag(notes, 'galadhrim_ambush_turn') ??
        readInternalTag(notes, 'galadhrim_nonelf_fog_turn');
      if (
        isCombat &&
        galTag !== null &&
        (galTag === turnStr || galTag.endsWith(`@${turnStr}`)) &&
        srcInstPrev &&
        srcPrevIsCrea
      ) {
        const isElf = hasBattlefieldCreatureSubtype(state, srcInstPrev, 'elf', computed);
        if (!isElf) {
          return { finalAmount: 0, prevented: true, appliedSources: ['Galadhrim Ambush'] };
        }
      }
      // Comeuppance: prevent all damage that would be dealt to you and planeswalkers you control this turn by sources you don't control,
      // and reflect that much damage to the creature (if creature source) or to the source's controller (if noncreature source).
      const comTag = readInternalTag(notes, 'comeuppance_turn');
      if (comTag !== null && (comTag === turnStr || comTag.endsWith(`@${turnStr}`))) {
        const comCaster = comTag.includes('@') ? comTag.split('@')[0] : c.controllerId;
        const protectsTarget =
          (target.kind === 'player' && target.id === comCaster) ||
          (target.kind === 'creature' && targetPrevIsPw && targetInstPrev?.controllerId === comCaster);
        if (protectsTarget && srcInstPrev && srcInstPrev.controllerId !== comCaster) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: ['Comeuppance'],
            reflectedDamage: !skipDeflectingPalm
              ? srcPrevIsCrea
                ? {
                    amount,
                    targetCreatureId: srcInstPrev.instanceId,
                    controllerId: comCaster,
                    sourceName: 'Comeuppance',
                    sourceInstanceId: null,
                  }
                : {
                    amount,
                    targetPlayerId: srcInstPrev.controllerId,
                    controllerId: comCaster,
                    sourceName: 'Comeuppance',
                    sourceInstanceId: null,
                  }
              : undefined,
          };
        }
      }
      // Judgment of Alexander: prevent all damage that would be dealt to you this turn by sources your opponents control.
      const judTag =
        readInternalTag(notes, 'judgment_of_alexander_turn') ??
        readInternalTag(notes, 'judgment_alex_turn');
      if (judTag !== null && (judTag === turnStr || judTag.endsWith(`@${turnStr}`))) {
        const judCaster = judTag.includes('@') ? judTag.split('@')[0] : c.controllerId;
        if (
          target.kind === 'player' &&
          target.id === judCaster &&
          srcInstPrev &&
          srcInstPrev.controllerId !== judCaster
        ) {
          return {
            finalAmount: 0,
            prevented: true,
            appliedSources: ['Judgment of Alexander'],
          };
        }
      }
      // Riot Control: prevent all damage that would be dealt to caster this turn
      const riotTag = readInternalTag(notes, 'prevent_all_dmg_player_turn');
      if (riotTag !== null && riotTag.endsWith(`@${turnStr}`)) {
        const riotPlayerId = riotTag.split('@')[0];
        if (target.kind === 'player' && target.id === riotPlayerId) {
          return { finalAmount: 0, prevented: true, appliedSources: ['Riot Control'] };
        }
      }
      // Take the Bait: prevent all combat damage that would be dealt to caster and planeswalkers they control this turn
      const baitTag = readInternalTag(notes, 'prevent_combat_dmg_player_pws_turn');
      if (isCombat && baitTag !== null && baitTag.endsWith(`@${turnStr}`)) {
        const baitPlayerId = baitTag.split('@')[0];
        if (
          (target.kind === 'player' && target.id === baitPlayerId) ||
          (target.kind === 'creature' && targetPrevIsPw && targetInstPrev?.controllerId === baitPlayerId)
        ) {
          return { finalAmount: 0, prevented: true, appliedSources: ['Take the Bait'] };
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
  const halvers: string[] = [];
  let flatPrevent = 0;
  const flatPreventSources: string[] = [];

  // Jeska, Thrice Reborn (0:): "Until your next turn, if that creature would deal combat damage to one of your opponents, it deals triple that damage to that player instead."
  if (isCombat && effectiveTarget.kind === 'player' && sourceInst?.notes?.includes('jeska_triple_combat:')) {
    const jeskaVal = readInternalTag(sourceInst.notes, 'jeska_triple_combat');
    if (jeskaVal) {
      const jeskaCtrl = jeskaVal.split(':')[0];
      if (jeskaCtrl && effectiveTarget.id !== jeskaCtrl) {
        multipliers.push({ factor: 3, source: 'Jeska, Thrice Reborn' });
      }
    }
  }

  for (const { inst, lowerName } of activePerms) {
    const controlsSource = sourceControllerId !== null && inst.controllerId === sourceControllerId;
    const targetIsOpponentSide =
      affectedPlayerId !== null && affectedPlayerId !== inst.controllerId;
    const targetIsOwnSide = affectedPlayerId !== null && affectedPlayerId === inst.controllerId;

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

    // Twinflame Tyrant: 2x for sources you control dealing damage to an opponent or permanent an opponent controls
    if (lowerName === 'twinflame tyrant') {
      if (controlsSource && targetIsOpponentSide) {
        multipliers.push({ factor: 2, source: inst.card.name });
      }
      continue;
    }

    // Gisela, Blade of Goldnight: 2x to opponents/their permanents; prevent half (rounded up) to you/your permanents
    if (lowerName === 'gisela, blade of goldnight') {
      if (targetIsOpponentSide) {
        multipliers.push({ factor: 2, source: inst.card.name });
      } else if (targetIsOwnSide && !unpreventable) {
        halvers.push(inst.card.name);
      }
      continue;
    }

    // Spiked Corridor // Torture Pit (right door unlocked): +2 noncombat damage from sources you control to an opponent
    if (
      (lowerName === 'spiked corridor // torture pit' ||
        lowerName === 'spiked corridor' ||
        lowerName === 'torture pit') &&
      !isCombat &&
      controlsSource &&
      effectiveTarget.kind === 'player' &&
      targetIsOpponentSide
    ) {
      const doorUnlocked =
        readInternalTag(inst.notes, 'room_door_1') === '1' ||
        inst.activeFaceIndex === 1;
      if (doorUnlocked) {
        additives.push({ bonus: 2, source: 'Torture Pit' });
      }
      continue;
    }

    // Valkmira, Protector's Shield (back face of Reidane): prevent 1 damage from opponent's source to you/your permanents
    if (
      (lowerName === "reidane, god of the worthy // valkmira, protector's shield" &&
        inst.activeFaceIndex === 1) ||
      lowerName === "valkmira, protector's shield"
    ) {
      if (!unpreventable && targetIsOwnSide && sourceControllerId !== null && sourceControllerId !== inst.controllerId) {
        flatPrevent += 1;
        flatPreventSources.push("Valkmira, Protector's Shield");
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

  // Lightning, Army of One Stagger: double damage to staggered player or permanents they control
  // Exact token match (`targetPlayerId@casterPlayerId` CSV entries -> stacks multiplicatively for Double Strike = 4x, zero p1/p10 prefix collision!)
  if (affectedPlayerId) {
    for (const c of Object.values(state.cards)) {
      const stagRaw = readInternalTag(c.notes, 'stagger_double_dmg');
      if (!stagRaw) continue;
      for (const entry of stagRaw.split(',')) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const targetId = trimmed.split('@')[0];
        if (targetId === affectedPlayerId) {
          multipliers.push({ factor: 2, source: 'Lightning, Army of One' });
        }
      }
    }
  }

  // CR 616.1: Affected player chooses ordering -> apply multipliers FIRST, then additive bonuses (+2),
  // then halving/prevention (Gisela prevent half rounded up, Valkmira prevent 1).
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
  for (const h of halvers) {
    // Prevent half, rounded up => remaining is Math.floor(finalAmount / 2)
    finalAmount = Math.floor(finalAmount / 2);
    appliedSources.push(h);
  }
  if (flatPrevent > 0) {
    finalAmount = Math.max(0, finalAmount - flatPrevent);
    appliedSources.push(...flatPreventSources);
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
    prevented: finalAmount === 0 && (halvers.length > 0 || flatPrevent > 0),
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

    // CR 616.1: Affected player chooses ordering -> apply Angel of Vitality (+1) BEFORE 2x multipliers to maximize life gained!
    for (const { inst, lowerName } of activePerms) {
      if (inst.controllerId === playerId && lowerName === 'angel of vitality') {
        finalDelta += 1;
        appliedSources.push(inst.card.name);
      }
    }

    for (const { inst, lowerName } of activePerms) {
      if (
        inst.controllerId === playerId &&
        (lowerName === 'rhox faithmender' ||
          lowerName === 'boon reflection' ||
          lowerName === "alhammarret's archive" ||
          lowerName === 'the wind crystal')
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
  const hasConeOfColdTapped = Object.values(state.cards).some((c) =>
    Boolean(c.notes && c.notes.includes('__cone_of_cold_tapped_until:'))
  );

  // Ultra-fast O(B) exit when neither the entering card nor any battlefield permanent modifies ETB-tapped!
  if (!hasBfModifier && !hasConeOfColdTapped && selfRule === null) {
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
    hasBfModifier || hasConeOfColdTapped || needsLayersForSelfRule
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

      if ((lowerName === 'authority of the consuls' || lowerName === "kinjalli's sunwing") && isOpponent && isCrea) {
        appliedSources.push(perm.card.name);
        continue;
      }

      if (lowerName === 'thalia, heretic cathar' && isOpponent && (isCrea || (isLnd && !isBasic))) {
        appliedSources.push(perm.card.name);
        continue;
      }

      if (lowerName === 'root maze' && (isArt || isLnd)) {
        appliedSources.push(perm.card.name);
        continue;
      }

      // Reidane, God of the Worthy (front face): "Snow lands your opponents control enter tapped."
      if (
        (lowerName === "reidane, god of the worthy // valkmira, protector's shield" ||
          lowerName === 'reidane, god of the worthy') &&
        perm.activeFaceIndex !== 1 &&
        isOpponent &&
        isLnd &&
        inst.card.typeLine.toLowerCase().includes('snow')
      ) {
        appliedSources.push('Reidane, God of the Worthy');
      }
    }
  }

  // Cone of Cold (roll 20): "Until your next turn, creatures your opponents control enter tapped."
  if (hasConeOfColdTapped) {
    const isCreaEntering = targetComp?.isCreature ?? parseCardTypeLine(inst.card).cardTypes.includes('Creature');
    if (isCreaEntering) {
      for (const c of Object.values(state.cards)) {
        const coneCaster = readInternalTag(c.notes, 'cone_of_cold_tapped_until');
        if (coneCaster && coneCaster !== inst.controllerId) {
          appliedSources.push('Cone of Cold');
          break;
        }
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
            hasPrintedChangeling(hc.card)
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
