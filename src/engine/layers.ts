import type { CardData, CardInstance, GameState, ManaColor } from '@/types';
import { compileCard } from './compiler';

/**
 * Deterministic MTG Comprehensive Rules 613 Continuous-Effect Layer Pipeline (Layers 1–7).
 *
 * Pure, side-effect-free evaluator with zero React/DOM/Firebase/Math.random dependencies.
 * Evaluates all battlefield permanents (and zone-independent Layer 5/7a effects) across:
 *   - Layer 1: Copy effects (baseline copiable values / face-down handling)
 *   - Layer 2: Control-changing effects
 *   - Layer 3: Text-changing effects
 *   - Layer 4: Type-changing effects (CR 613.8 dependency + CR 613.7 timestamp ordering)
 *   - Layer 5: Color-changing effects (e.g. Mycosynth Lattice)
 *   - Layer 6: Ability-adding & ability-removing effects (CR 613.8 dependency + CR 613.7 timestamps + CR 101.2 "can't")
 *   - Layer 7a: Characteristic-defining abilities (star/star P/T, active in all zones per CR 604.3)
 *   - Layer 7b: Base power/toughness setting effects (timestamp order)
 *   - Layer 7c: Static anthems, equipment/aura P/T mods, permanent/temp mods, and +1/+1 & -1/-1 counters
 *   - Layer 7d: Power/toughness switching effects
 */

export type LayerCode = '1' | '2' | '3' | '4' | '5' | '6' | '7a' | '7b' | '7c' | '7d';

export interface LayerTimestamp {
  turn: number;
  order: number;
}

export interface AppliedLayerEffect {
  layer: LayerCode;
  sourceInstanceId: string | null;
  sourceName: string;
  description: string;
  timestamp: LayerTimestamp;
}

export interface ComputedCardCharacteristics {
  instanceId: string;
  typeLine: string;
  supertypes: string[];
  cardTypes: string[];
  subtypes: string[];
  power: number | null;
  toughness: number | null;
  basePower: number | null;
  baseToughness: number | null;
  keywords: string[];
  cantHaveKeywords: string[];
  abilitiesRemoved: boolean;
  colors: ManaColor[];
  producedMana: ManaColor[];
  enteredTappedOverride: boolean;
  isCreature: boolean;
  isLand: boolean;
  isBasicLand: boolean;
  isArtifact: boolean;
  isEnchantment: boolean;
  isPlaneswalker: boolean;
  phasedOut: boolean;
  appliedEffects: AppliedLayerEffect[];
}

export interface LayerSummary {
  instanceId: string;
  cardName: string;
  zone: CardInstance['zone'];
  base: {
    typeLine: string;
    power: string | undefined;
    toughness: string | undefined;
    keywords: string[];
    colors: ManaColor[];
  };
  final: ComputedCardCharacteristics;
  effectsByLayer: Record<LayerCode, AppliedLayerEffect[]>;
}

const KNOWN_SUPERTYPES = new Set(['Basic', 'Legendary', 'Snow', 'World', 'Ongoing']);

const KNOWN_CARD_TYPES = new Set([
  'Artifact',
  'Battle',
  'Creature',
  'Enchantment',
  'Instant',
  'Kindred',
  'Land',
  'Planeswalker',
  'Sorcery',
  'Tribal',
]);

const BASIC_LAND_SUBTYPES = new Set(['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']);

const ALL_LAND_SUBTYPES = new Set([
  'Plains',
  'Island',
  'Swamp',
  'Mountain',
  'Forest',
  'Cave',
  'Desert',
  'Gate',
  'Lair',
  'Locus',
  'Mine',
  'Planar',
  'Power-Plant',
  'Sphere',
  'Tower',
  'Town',
  "Urza's",
]);

const BASIC_SUBTYPE_TO_MANA: Record<string, ManaColor> = {
  Plains: 'W',
  Island: 'U',
  Swamp: 'B',
  Mountain: 'R',
  Forest: 'G',
};

const BASIC_LAND_NAMES = new Set([
  'plains',
  'island',
  'swamp',
  'mountain',
  'forest',
  'wastes',
  'snow-covered plains',
  'snow-covered island',
  'snow-covered swamp',
  'snow-covered mountain',
  'snow-covered forest',
]);

const ARCHETYPE_KEYWORD_MAP: Record<string, string> = {
  'archetype of imagination': 'Flying',
  'archetype of courage': 'First strike',
  'archetype of finality': 'Deathtouch',
  'archetype of aggression': 'Trample',
  'archetype of endurance': 'Hexproof',
};

const AKROMAS_MEMORIAL_KEYWORDS = [
  'Flying',
  'First strike',
  'Vigilance',
  'Trample',
  'Haste',
  'Protection from black',
  'Protection from red',
];

const WUBRG_ORDER: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

const MANA_ORDER: ManaColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

const NAMED_LAYER_6_OR_7_SOURCES = new Set([
  'humility',
  'dress down',
  'overwhelming splendor',
  'godhead of awe',
  'archetype of imagination',
  'archetype of courage',
  'archetype of finality',
  'archetype of aggression',
  'archetype of endurance',
  "akroma's memorial",
  'eldrazi monument',
  'lightning greaves',
  'swiftfoot boots',
  'whispersilk cloak',
  'chromatic lantern',
  'elesh norn, grand cenobite',
  "mirari's wake",
  "night of souls' betrayal",
  'lignify',
  "kenrith's transformation",
  'song of the dryads',
]);

interface ParsedTypeLine {
  isTokenPrefix: boolean;
  supertypes: string[];
  cardTypes: string[];
  subtypes: string[];
}

interface StarStatSpec {
  hasStar: boolean;
  offset: number;
  fixedValue: number | null;
}

interface WorkingCardState {
  instance: CardInstance;
  activeName: string;
  activeOracleText: string;
  activeManaCost: string;
  isTokenPrefix: boolean;
  supertypes: string[];
  cardTypes: string[];
  subtypes: string[];
  colors: ManaColor[];
  producedMana: ManaColor[];
  keywords: Map<string, string>; // lowercase -> canonical display casing
  cantHaveKeywords: Set<string>; // lowercase
  abilitiesRemoved: boolean;
  powerSpec: StarStatSpec;
  toughnessSpec: StarStatSpec;
  power: number | null;
  toughness: number | null;
  basePower: number | null;
  baseToughness: number | null;
  phasedOut: boolean;
  bfIndex: number;
  timestamp: LayerTimestamp;
  appliedEffects: AppliedLayerEffect[];
}

interface LayerEffectDescriptor {
  id: string;
  layer: '4' | '6';
  sourceInstanceId: string;
  sourceName: string;
  description: string;
  timestamp: LayerTimestamp;
  /** Whether the effect originates from the source permanent's abilities (lost if abilitiesRemoved). */
  requiresSourceAbilities: boolean;
  /** Return sorted list of instanceIds currently affected by this effect. */
  getAffectedIds: (working: Map<string, WorkingCardState>) => string[];
  /** Apply this effect to `working` (mutates working entries). */
  apply: (working: Map<string, WorkingCardState>, recordLog: boolean) => void;
}

/** Check if a permanent is currently phased out (CR 702.26), compatible with `sba.ts` / `mechanics.ts` internal tags. */
function checkPhasedOut(instance: CardInstance): boolean {
  const extended = instance as CardInstance & { phasedOut?: boolean };
  if (extended.phasedOut === true) return true;
  if ((instance.counters?.['__phased_out'] ?? 0) > 0) return true;
  if ((instance.counters?.['phased_out'] ?? 0) > 0) return true;
  if (typeof instance.notes === 'string' && instance.notes.length > 0) {
    const tokens = instance.notes
      .split(/[|;,\s]+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    for (const token of tokens) {
      if (token === '__phased_out' || token === 'phased_out') return true;
      if (token.startsWith('__phased_out:') || token.startsWith('__phased_out=')) {
        const val = token.slice('__phased_out:'.length);
        if (val !== '0' && val !== 'false' && val !== 'no') return true;
      }
      if (token.startsWith('phased_out:') || token.startsWith('phased_out=')) {
        const val = token.slice('phased_out:'.length);
        if (val !== '0' && val !== 'false' && val !== 'no') return true;
      }
    }
  }
  return false;
}

function getEffectiveFace(instance: CardInstance): {
  name: string;
  typeLine: string;
  oracleText: string;
  manaCost: string;
  colors: ManaColor[];
  power?: string;
  toughness?: string;
} {
  const card = instance.card;
  const isSplitLayout = card.layout === 'split';
  if (card.cardFaces && card.cardFaces.length > 0) {
    const faceIdx =
      instance.activeFaceIndex !== undefined && card.cardFaces[instance.activeFaceIndex]
        ? instance.activeFaceIndex
        : !isSplitLayout
          ? 0
          : -1;
    if (faceIdx >= 0 && card.cardFaces[faceIdx]) {
      const face = card.cardFaces[faceIdx];
      return {
        name: face.name,
        typeLine: face.typeLine,
        oracleText: face.oracleText ?? '',
        manaCost: face.manaCost ?? '',
        colors: face.colors ?? card.colors ?? [],
        power: face.power,
        toughness: face.toughness,
      };
    }
  }
  const typeParts = card.typeLine.split(/\s*\/\/\s*/);
  const nameParts = card.name.split(/\s*\/\/\s*/);
  const faceIdx = !isSplitLayout ? (instance.activeFaceIndex ?? 0) : -1;
  const effectiveTypeLine =
    !isSplitLayout && typeParts[faceIdx] ? typeParts[faceIdx] : card.typeLine;
  const effectiveName =
    !isSplitLayout && nameParts[faceIdx] ? nameParts[faceIdx] : card.name;
  return {
    name: effectiveName,
    typeLine: effectiveTypeLine,
    oracleText: card.oracleText ?? '',
    manaCost: card.manaCost ?? '',
    colors: card.colors ?? [],
    power: card.power,
    toughness: card.toughness,
  };
}

function parseTypeLine(typeLine: string): ParsedTypeLine {
  // Always parse a single face; strip any secondary DFC/MDFC/Split face after "//"
  const primaryFace = (typeLine.split(/\s*\/\/\s*/)[0] ?? typeLine).trim();
  const parts = primaryFace.split(/\s+[—–-]\s+/);
  const left = (parts[0] ?? '').trim();
  const right = (parts[1] ?? '').trim();

  const supertypes: string[] = [];
  const cardTypes: string[] = [];
  let isTokenPrefix = false;

  for (const rawWord of left.split(/\s+/).filter(Boolean)) {
    if (rawWord === '//') continue;
    const normalized = rawWord.charAt(0).toUpperCase() + rawWord.slice(1).toLowerCase();
    if (normalized === 'Token') {
      isTokenPrefix = true;
    } else if (KNOWN_SUPERTYPES.has(normalized)) {
      if (!supertypes.includes(normalized)) supertypes.push(normalized);
    } else if (KNOWN_CARD_TYPES.has(normalized)) {
      if (!cardTypes.includes(normalized)) cardTypes.push(normalized);
    } else {
      // Preserve unknown type token gracefully
      if (!cardTypes.includes(rawWord)) cardTypes.push(rawWord);
    }
  }

  const subtypes: string[] = [];
  if (right) {
    // Preserve "Time Lord" as a single subtype; all other MTG subtypes are single words
    const replaced = right.replace(/\bTime\s+Lord\b/gi, 'Time_Lord');
    for (const rawSub of replaced.split(/\s+/).filter(Boolean)) {
      const sub = rawSub === 'Time_Lord' ? 'Time Lord' : rawSub;
      if (!subtypes.includes(sub)) subtypes.push(sub);
    }
  }

  return { isTokenPrefix, supertypes, cardTypes, subtypes };
}

function buildTypeLine(
  isTokenPrefix: boolean,
  supertypes: readonly string[],
  cardTypes: readonly string[],
  subtypes: readonly string[]
): string {
  const leftParts: string[] = [];
  if (isTokenPrefix) leftParts.push('Token');
  for (const st of supertypes) leftParts.push(st);
  for (const ct of cardTypes) leftParts.push(ct);
  const left = leftParts.join(' ');
  if (subtypes.length === 0) return left;
  return `${left} — ${subtypes.join(' ')}`;
}

function parseStarStat(raw: string | undefined): StarStatSpec {
  if (raw === undefined || raw.trim() === '') {
    return { hasStar: false, offset: 0, fixedValue: null };
  }
  const s = raw.trim();
  if (s === '*') {
    return { hasStar: true, offset: 0, fixedValue: null };
  }
  const plusStarLeft = s.match(/^([+-]?\d+)\s*\+\s*\*$/);
  if (plusStarLeft) {
    return { hasStar: true, offset: parseInt(plusStarLeft[1], 10), fixedValue: null };
  }
  const plusStarRight = s.match(/^\*\s*([+-])\s*(\d+)$/);
  if (plusStarRight) {
    const val = parseInt(plusStarRight[2], 10);
    return {
      hasStar: true,
      offset: plusStarRight[1] === '-' ? -val : val,
      fixedValue: null,
    };
  }
  const num = parseInt(s, 10);
  if (!Number.isNaN(num)) {
    return { hasStar: false, offset: 0, fixedValue: num };
  }
  return { hasStar: false, offset: 0, fixedValue: 0 };
}

function getNumericNoteTag(notes: string | undefined, tag: string): number | undefined {
  if (!notes) return undefined;
  const regex = new RegExp(`(?:^|[|;,\\s])${tag}[:=](-?\\d+)(?:$|[|;,\\s])`, 'i');
  const m = notes.match(regex);
  if (!m) return undefined;
  const parsed = parseInt(m[1], 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function getPermanentTimestamp(instance: CardInstance, bfIndex: number): LayerTimestamp {
  const noteTs = getNumericNoteTag(instance.notes, '__timestamp');
  if (noteTs !== undefined) {
    return { turn: noteTs, order: bfIndex };
  }
  if (instance.counters?.['__timestamp'] !== undefined) {
    return { turn: instance.counters['__timestamp'], order: bfIndex };
  }
  // CR 613.7d: An Aura or Equipment receives a new timestamp when it becomes attached
  if (instance.attachedTo) {
    const noteAttachedTurn = getNumericNoteTag(instance.notes, '__attached_turn');
    if (noteAttachedTurn !== undefined) {
      return {
        turn: noteAttachedTurn,
        order: getNumericNoteTag(instance.notes, '__attached_seq') ?? bfIndex,
      };
    }
    if (instance.counters?.['__attached_turn'] !== undefined) {
      return {
        turn: instance.counters['__attached_turn'],
        order: instance.counters['__attached_seq'] ?? bfIndex,
      };
    }
  }
  return {
    turn: instance.enteredBattlefieldTurn ?? 0,
    order: bfIndex,
  };
}

function compareTimestamps(a: LayerTimestamp, b: LayerTimestamp): number {
  if (a.turn !== b.turn) return a.turn - b.turn;
  return a.order - b.order;
}

function addUnique<T>(arr: T[], item: T): void {
  if (!arr.includes(item)) arr.push(item);
}

function sortManaColors(colors: ManaColor[], includeColorless: boolean): ManaColor[] {
  const order = includeColorless ? MANA_ORDER : WUBRG_ORDER;
  const set = new Set(colors);
  return order.filter((c) => set.has(c));
}

function isWorkingBasicLand(w: WorkingCardState): boolean {
  const hasLand = w.cardTypes.includes('Land');
  if (!hasLand) return false;
  if (w.supertypes.includes('Basic')) return true;
  if (BASIC_LAND_NAMES.has(w.activeName.trim().toLowerCase())) return true;
  return false;
}

function isWorkingCreature(w: WorkingCardState): boolean {
  return w.cardTypes.includes('Creature');
}

function isWorkingLand(w: WorkingCardState): boolean {
  return w.cardTypes.includes('Land');
}

function isWorkingArtifact(w: WorkingCardState): boolean {
  return w.cardTypes.includes('Artifact');
}

function isWorkingEnchantment(w: WorkingCardState): boolean {
  return w.cardTypes.includes('Enchantment');
}

function isWorkingPlaneswalker(w: WorkingCardState): boolean {
  return w.cardTypes.includes('Planeswalker');
}

function addKeywordToWorking(w: WorkingCardState, kw: string): void {
  const trimmed = kw.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (w.cantHaveKeywords.has(lower)) return;
  if (!w.keywords.has(lower)) {
    w.keywords.set(lower, trimmed);
  }
}

function removeKeywordFromWorking(w: WorkingCardState, kw: string): void {
  w.keywords.delete(kw.trim().toLowerCase());
}

function cloneWorkingForDependencyProbe(
  working: Map<string, WorkingCardState>
): Map<string, WorkingCardState> {
  const copy = new Map<string, WorkingCardState>();
  // Layer 4 & Layer 6 continuous effects ONLY inspect/modify battlefield permanents — never clone 380+ library/hand/GY cards!
  for (const [id, w] of working) {
    if (w.bfIndex < 0) continue;
    copy.set(id, {
      ...w,
      supertypes: [...w.supertypes],
      cardTypes: [...w.cardTypes],
      subtypes: [...w.subtypes],
      colors: [...w.colors],
      producedMana: [...w.producedMana],
      keywords: new Map(w.keywords),
      cantHaveKeywords: new Set(w.cantHaveKeywords),
      appliedEffects: [], // probe doesn't need log entries
    });
  }
  return copy;
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * CR 613.8 Dependency + CR 613.7 Timestamp Resolver for a single layer.
 *
 * Effect `a` depends on effect `b` (CR 613.8a) if applying `b` first would change:
 *  1. The existence of `a` (e.g. `b` strips `a`'s source's abilities: Blood Moon -> Urborg, Humility -> Archetype Creature), OR
 *  2. The set of objects `a` applies to (e.g. Ashaya adds nonbasic lands -> Blood Moon applies to them).
 *
 * If a dependency loop exists (CR 613.8b), the loop is broken in timestamp order.
 */
function resolveLayerEffectsWithDependencies(
  effects: LayerEffectDescriptor[],
  working: Map<string, WorkingCardState>
): void {
  const remaining = [...effects].sort((a, b) => compareTimestamps(a.timestamp, b.timestamp));

  while (remaining.length > 0) {
    // Filter out effects whose source permanent has already lost its abilities in this or an earlier layer
    for (let i = remaining.length - 1; i >= 0; i--) {
      const eff = remaining[i];
      if (eff.requiresSourceAbilities) {
        const src = working.get(eff.sourceInstanceId);
        if (!src || src.abilitiesRemoved) {
          remaining.splice(i, 1);
        }
      }
    }
    if (remaining.length === 0) break;

    // Fast path: a single remaining effect in this layer cannot depend on any other effect!
    if (remaining.length === 1) {
      remaining.pop()!.apply(working, true);
      break;
    }

    // Precompute baseline affected sets for each remaining effect
    const baseAffected = new Map<string, string[]>();
    for (const eff of remaining) {
      baseAffected.set(eff.id, eff.getAffectedIds(working));
    }

    // Build dependency graph: deps.get(a.id) contains b.id if `a` depends on `b`
    const deps = new Map<string, Set<string>>();
    for (const eff of remaining) {
      deps.set(eff.id, new Set());
    }

    for (const b of remaining) {
      const probe = cloneWorkingForDependencyProbe(working);
      b.apply(probe, false);

      for (const a of remaining) {
        if (a.id === b.id) continue;

        // Check (i): Did applying `b` remove the existence of `a`?
        if (a.requiresSourceAbilities) {
          const aSrcAfter = probe.get(a.sourceInstanceId);
          if (!aSrcAfter || aSrcAfter.abilitiesRemoved) {
            deps.get(a.id)!.add(b.id);
            continue;
          }
        }

        // Check (ii): Did applying `b` change the set of objects `a` applies to?
        const beforeIds = baseAffected.get(a.id)!;
        const afterIds = a.getAffectedIds(probe);
        if (!stringArraysEqual(beforeIds, afterIds)) {
          deps.get(a.id)!.add(b.id);
        }
      }
    }

    // Pick earliest-timestamp independent effect; if all are in a cycle, break cycle by earliest timestamp (CR 613.8b)
    let chosenIdx = remaining.findIndex((eff) => deps.get(eff.id)!.size === 0);
    if (chosenIdx === -1) {
      chosenIdx = 0;
    }

    const chosen = remaining.splice(chosenIdx, 1)[0];
    chosen.apply(working, true);
  }
}

/**
 * Determine which player is enchanted by an Aura Curse (e.g. Overwhelming Splendor).
 */
function resolveCursePlayerId(state: GameState, curse: CardInstance): string | null {
  if (curse.attachedTo && state.players.some((p) => p.id === curse.attachedTo)) {
    return curse.attachedTo;
  }
  if (curse.notes) {
    const match = curse.notes.match(/enchant_player:([^\s;,]+)/i);
    if (match && state.players.some((p) => p.id === match[1])) {
      return match[1];
    }
  }
  return null;
}

/**
 * Build Layer 4 (Type-Changing) continuous effect descriptors from active battlefield permanents.
 */
function collectLayer4Effects(
  state: GameState,
  working: Map<string, WorkingCardState>
): LayerEffectDescriptor[] {
  const effects: LayerEffectDescriptor[] = [];

  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut || src.abilitiesRemoved) continue;

    const lowerName = src.activeName.trim().toLowerCase();

    // Blood Moon / Magus of the Moon: Nonbasic lands are Mountains (CR 305.7 strips rules text abilities)
    if (lowerName === 'blood moon' || lowerName === 'magus of the moon') {
      effects.push({
        id: `L4_blood_moon_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Nonbasic lands are Mountains (and lose rules text abilities, gaining {T}: Add {R}).',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && isWorkingLand(w) && !isWorkingBasicLand(w));
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingLand(w) || isWorkingBasicLand(w)) continue;
            // CR 205.3d & 305.7: Replace land subtypes ONLY; preserve non-land subtypes (e.g. Elf Druid from Ashaya)
            w.subtypes = w.subtypes.filter((sub) => !ALL_LAND_SUBTYPES.has(sub));
            addUnique(w.subtypes, 'Mountain');
            // CR 305.7: Setting a land's subtype to a basic land type removes rules text abilities
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = ['R'];
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Becomes a Mountain (loses rules text abilities; gains {T}: Add {R}).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Harbinger of the Seas: Nonbasic lands are Islands (CR 305.7)
    if (lowerName === 'harbinger of the seas') {
      effects.push({
        id: `L4_harbinger_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Nonbasic lands are Islands (and lose rules text abilities, gaining {T}: Add {U}).',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && isWorkingLand(w) && !isWorkingBasicLand(w));
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingLand(w) || isWorkingBasicLand(w)) continue;
            w.subtypes = w.subtypes.filter((sub) => !ALL_LAND_SUBTYPES.has(sub));
            addUnique(w.subtypes, 'Island');
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = ['U'];
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Becomes an Island (loses rules text abilities; gains {T}: Add {U}).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Urborg, Tomb of Yawgmoth: Each land is a Swamp in addition to its other land types
    if (lowerName === 'urborg, tomb of yawgmoth') {
      effects.push({
        id: `L4_urborg_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Each land is a Swamp in addition to its other land types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && isWorkingLand(w));
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingLand(w)) continue;
            addUnique(w.subtypes, 'Swamp');
            addUnique(w.producedMana, 'B');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Gains Swamp land type in addition to other types ({T}: Add {B}).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Yavimaya, Cradle of Growth: Each land is a Forest in addition to its other land types
    if (lowerName === 'yavimaya, cradle of growth') {
      effects.push({
        id: `L4_yavimaya_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Each land is a Forest in addition to its other land types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && isWorkingLand(w));
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingLand(w)) continue;
            addUnique(w.subtypes, 'Forest');
            addUnique(w.producedMana, 'G');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Gains Forest land type in addition to other types ({T}: Add {G}).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Dryad of the Ilysian Grove: Lands you control are every basic land type in addition
    if (lowerName === 'dryad of the ilysian grove') {
      effects.push({
        id: `L4_dryad_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Lands you control are every basic land type in addition to their other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                w.instance.controllerId === src.instance.controllerId &&
                isWorkingLand(w)
            );
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              w.instance.controllerId !== src.instance.controllerId ||
              !isWorkingLand(w)
            ) {
              continue;
            }
            for (const basicSub of BASIC_LAND_SUBTYPES) {
              addUnique(w.subtypes, basicSub);
              addUnique(w.producedMana, BASIC_SUBTYPE_TO_MANA[basicSub]);
            }
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Gains all five basic land types in addition to other types.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Ashaya, Soul of the Wild: Nontoken creatures you control are Forest lands in addition
    if (lowerName === 'ashaya, soul of the wild') {
      effects.push({
        id: `L4_ashaya_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Nontoken creatures you control are Forest lands in addition to their other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                !w.instance.isToken &&
                w.instance.controllerId === src.instance.controllerId &&
                isWorkingCreature(w)
            );
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              w.instance.isToken ||
              w.instance.controllerId !== src.instance.controllerId ||
              !isWorkingCreature(w)
            ) {
              continue;
            }
            addUnique(w.cardTypes, 'Land');
            addUnique(w.subtypes, 'Forest');
            addUnique(w.producedMana, 'G');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Becomes a Forest Land in addition to other types.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Mycosynth Lattice (Layer 4): All permanents are artifacts in addition to their other types
    if (lowerName === 'mycosynth lattice') {
      effects.push({
        id: `L4_mycosynth_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'All permanents are artifacts in addition to their other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut);
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut) continue;
            addUnique(w.cardTypes, 'Artifact');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Becomes an Artifact in addition to other types.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Enchanted Evening (Layer 4): All permanents are enchantments in addition to their other types
    if (lowerName === 'enchanted evening') {
      effects.push({
        id: `L4_enchanted_evening_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'All permanents are enchantments in addition to their other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut);
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut) continue;
            addUnique(w.cardTypes, 'Enchantment');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Becomes an Enchantment in addition to other types.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Lignify (Layer 4): Enchanted creature is a Treefolk
    if (lowerName === 'lignify' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_lignify_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature is a Treefolk.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' && isWorkingCreature(h) ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield' || !isWorkingCreature(h)) return;
          // Preserve land subtypes if any, replace creature subtypes with Treefolk
          const preservedLandSubs = h.subtypes.filter((s) => ALL_LAND_SUBTYPES.has(s));
          h.subtypes = [...preservedLandSubs, 'Treefolk'];
          if (recordLog) {
            h.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes a Treefolk.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Kenrith's Transformation (Layer 4): Enchanted creature is an Elk creature (loses all other card/creature types)
    if (lowerName === "kenrith's transformation" && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_kenriths_transform_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature is an Elk creature.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield') return;
          h.cardTypes = ['Creature'];
          h.subtypes = ['Elk'];
          if (recordLog) {
            h.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes an Elk Creature (loses other card and creature types).',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Song of the Dryads (Layer 4): Enchanted permanent is a colorless Forest land (loses all other card types & rules text abilities, gains {T}: Add {G})
    if (lowerName === 'song of the dryads' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_song_of_the_dryads_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted permanent is a Forest land.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield') return;
          h.cardTypes = ['Land'];
          h.subtypes = ['Forest'];
          h.abilitiesRemoved = true;
          h.keywords.clear();
          h.producedMana = ['G'];
          if (recordLog) {
            h.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes a Forest Land (loses abilities; gains {T}: Add {G}).',
              timestamp: src.timestamp,
            });
          }
        },
      });
    }
  }

  // Instance-local Layer 4 effects: Enduring Vitality returned as Enchantment-only, Beorn's Bear subtype grant, animated creature lands
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut || !w.instance.notes) continue;
    const notes = w.instance.notes;

    if (notes.includes('__enduring_enchantment_only:1')) {
      effects.push({
        id: `L4_enduring_ench_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: "It's an enchantment (not a creature).",
        timestamp: w.timestamp,
        requiresSourceAbilities: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          t.cardTypes = ['Enchantment'];
          t.subtypes = [];
          t.power = null;
          t.toughness = null;
          if (recordLog) {
            t.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: t.activeName,
              description: "It's an enchantment (not a creature).",
              timestamp: t.timestamp,
            });
          }
        },
      });
    }

    if (notes.includes('__added_subtype_bear:1')) {
      effects.push({
        id: `L4_beorn_bear_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Beorn the Fierce',
        description: 'Becomes a Bear in addition to its other types.',
        timestamp: w.timestamp,
        requiresSourceAbilities: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          addUnique(t.subtypes, 'Bear');
          if (recordLog) {
            t.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: 'Beorn the Fierce',
              description: 'Gains Bear creature type.',
              timestamp: t.timestamp,
            });
          }
        },
      });
    }

    const animMatch = notes.match(
      new RegExp(`__animated_land_eot:${state.turnNumber}:(\\d+)/(\\d+):([WUBRGC]):([A-Za-z]+)`)
    );
    if (animMatch) {
      const animSub = animMatch[4];
      effects.push({
        id: `L4_anim_land_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: `Becomes a ${animSub} creature until end of turn (still a land).`,
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + w.bfIndex + 1 },
        requiresSourceAbilities: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          addUnique(t.cardTypes, 'Creature');
          addUnique(t.subtypes, animSub);
          if (recordLog) {
            t.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: t.activeName,
              description: `Animated as ${animSub} Creature until EOT.`,
              timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + t.bfIndex + 1 },
            });
          }
        },
      });
    }
  }

  return effects;
}

/**
 * Apply Layer 5 (Color-Changing) continuous effects (e.g. Mycosynth Lattice).
 */
function applyLayer5Effects(state: GameState, working: Map<string, WorkingCardState>): void {
  const colorChangers: Array<{
    src: WorkingCardState;
    kind: 'mycosynth_lattice' | 'kenriths_transformation' | 'song_of_the_dryads';
  }> = [];

  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut || src.abilitiesRemoved) continue;
    const low = src.activeName.trim().toLowerCase();
    if (low === 'mycosynth lattice') {
      colorChangers.push({ src, kind: 'mycosynth_lattice' });
    } else if (low === "kenrith's transformation" && src.instance.attachedTo) {
      colorChangers.push({ src, kind: 'kenriths_transformation' });
    } else if (low === 'song of the dryads' && src.instance.attachedTo) {
      colorChangers.push({ src, kind: 'song_of_the_dryads' });
    }
  }

  colorChangers.sort((a, b) => compareTimestamps(a.src.timestamp, b.src.timestamp));

  for (const eff of colorChangers) {
    if (eff.kind === 'mycosynth_lattice') {
      // Mycosynth Lattice: "All cards that aren't on the battlefield, spells, and permanents are colorless."
      for (const [, w] of working) {
        if (w.phasedOut) continue;
        w.colors = [];
        w.appliedEffects.push({
          layer: '5',
          sourceInstanceId: eff.src.instance.instanceId,
          sourceName: eff.src.activeName,
          description: 'Becomes colorless.',
          timestamp: eff.src.timestamp,
        });
      }
    } else if (eff.kind === 'kenriths_transformation') {
      const host = eff.src.instance.attachedTo ? working.get(eff.src.instance.attachedTo) : undefined;
      if (host && !host.phasedOut && host.instance.zone === 'battlefield') {
        host.colors = ['G'];
        host.appliedEffects.push({
          layer: '5',
          sourceInstanceId: eff.src.instance.instanceId,
          sourceName: eff.src.activeName,
          description: 'Becomes green.',
          timestamp: eff.src.timestamp,
        });
      }
    } else if (eff.kind === 'song_of_the_dryads') {
      const host = eff.src.instance.attachedTo ? working.get(eff.src.instance.attachedTo) : undefined;
      if (host && !host.phasedOut && host.instance.zone === 'battlefield') {
        host.colors = [];
        host.appliedEffects.push({
          layer: '5',
          sourceInstanceId: eff.src.instance.instanceId,
          sourceName: eff.src.activeName,
          description: 'Becomes colorless.',
          timestamp: eff.src.timestamp,
        });
      }
    }
  }

  // Animated creature lands color (Layer 5)
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut || !w.instance.notes) continue;
    const animMatch = w.instance.notes.match(
      new RegExp(`__animated_land_eot:${state.turnNumber}:(\\d+)/(\\d+):([WUBRGC]):([A-Za-z]+)`)
    );
    if (animMatch && animMatch[3] !== 'C') {
      w.colors = [animMatch[3] as ManaColor];
    }
  }
}

/**
 * Build Layer 6 (Ability-Adding & Ability-Removing) continuous effect descriptors.
 */
function collectLayer6Effects(
  state: GameState,
  working: Map<string, WorkingCardState>
): LayerEffectDescriptor[] {
  const effects: LayerEffectDescriptor[] = [];

  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut || src.abilitiesRemoved) continue;

    const lowerName = src.activeName.trim().toLowerCase();

    // Humility / Dress Down: All creatures lose all abilities
    if (lowerName === 'humility' || lowerName === 'dress down') {
      effects.push({
        id: `L6_remove_all_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'All creatures lose all abilities.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && isWorkingCreature(w));
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w)) continue;
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = [];
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Loses all abilities.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Lignify & Kenrith's Transformation (Layer 6): Enchanted creature loses all abilities
    if ((lowerName === 'lignify' || lowerName === "kenrith's transformation") && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_aura_strip_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature loses all abilities.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield') return;
          h.abilitiesRemoved = true;
          h.keywords.clear();
          h.producedMana = [];
          if (recordLog) {
            h.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Loses all abilities.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Overwhelming Splendor: Enchanted player's creatures lose all abilities
    if (lowerName === 'overwhelming splendor') {
      const cursedPlayerId = resolveCursePlayerId(state, src.instance);
      effects.push({
        id: `L6_overwhelming_splendor_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: "Enchanted player's creatures lose all abilities.",
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w)) return false;
            return cursedPlayerId
              ? w.instance.controllerId === cursedPlayerId
              : w.instance.controllerId !== src.instance.controllerId;
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w)) continue;
            const matches = cursedPlayerId
              ? w.instance.controllerId === cursedPlayerId
              : w.instance.controllerId !== src.instance.controllerId;
            if (!matches) continue;
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = [];
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Loses all abilities (Overwhelming Splendor).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Archetype cycle (Archetype of Imagination, Courage, Finality, Aggression, Endurance)
    if (ARCHETYPE_KEYWORD_MAP[lowerName]) {
      const kw = ARCHETYPE_KEYWORD_MAP[lowerName];
      const kwLower = kw.toLowerCase();
      effects.push({
        id: `L6_archetype_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: `Creatures you control have ${kw}. Opponents' creatures lose ${kw} and can't have or gain ${kw}.`,
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && isWorkingCreature(w));
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w)) continue;
            if (w.instance.controllerId === src.instance.controllerId) {
              addKeywordToWorking(w, kw);
              if (recordLog) {
                w.appliedEffects.push({
                  layer: '6',
                  sourceInstanceId: bfId,
                  sourceName: src.activeName,
                  description: `Gains ${kw}${w.cantHaveKeywords.has(kwLower) ? ' (blocked by can\'t-have rule)' : ''}.`,
                  timestamp: src.timestamp,
                });
              }
            } else {
              removeKeywordFromWorking(w, kw);
              w.cantHaveKeywords.add(kwLower);
              if (recordLog) {
                w.appliedEffects.push({
                  layer: '6',
                  sourceInstanceId: bfId,
                  sourceName: src.activeName,
                  description: `Loses ${kw} and can't have or gain ${kw}.`,
                  timestamp: src.timestamp,
                });
              }
            }
          }
        },
      });
      continue;
    }

    // Akroma's Memorial: Creatures you control have Flying, First strike, Vigilance, Trample, Haste, Protection from black & red
    if (lowerName === "akroma's memorial") {
      effects.push({
        id: `L6_akromas_memorial_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description:
          'Creatures you control have flying, first strike, vigilance, trample, haste, protection from black, and protection from red.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                w.instance.controllerId === src.instance.controllerId &&
                isWorkingCreature(w)
            );
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              w.instance.controllerId !== src.instance.controllerId ||
              !isWorkingCreature(w)
            ) {
              continue;
            }
            for (const kw of AKROMAS_MEMORIAL_KEYWORDS) {
              addKeywordToWorking(w, kw);
            }
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: `Grants ${AKROMAS_MEMORIAL_KEYWORDS.join(', ')}.`,
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Eldrazi Monument (Layer 6 portion): Creatures you control have flying and indestructible
    if (lowerName === 'eldrazi monument') {
      effects.push({
        id: `L6_eldrazi_monument_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Creatures you control have flying and indestructible.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                w.instance.controllerId === src.instance.controllerId &&
                isWorkingCreature(w)
            );
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              w.instance.controllerId !== src.instance.controllerId ||
              !isWorkingCreature(w)
            ) {
              continue;
            }
            addKeywordToWorking(w, 'Flying');
            addKeywordToWorking(w, 'Indestructible');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Grants Flying and Indestructible.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Lightning Greaves: Equipped creature has haste and shroud
    if (lowerName === 'lightning greaves') {
      effects.push({
        id: `L6_lightning_greaves_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Equipped creature has haste and shroud.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const hostId = src.instance.attachedTo;
          if (!hostId) return [];
          const host = wMap.get(hostId);
          return host && !host.phasedOut && host.instance.zone === 'battlefield' && isWorkingCreature(host)
            ? [hostId]
            : [];
        },
        apply: (wMap, recordLog) => {
          const hostId = src.instance.attachedTo;
          if (!hostId) return;
          const host = wMap.get(hostId);
          if (!host || host.phasedOut || host.instance.zone !== 'battlefield' || !isWorkingCreature(host)) {
            return;
          }
          addKeywordToWorking(host, 'Haste');
          addKeywordToWorking(host, 'Shroud');
          if (recordLog) {
            host.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Haste and Shroud.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Swiftfoot Boots: Equipped creature has hexproof and haste
    if (lowerName === 'swiftfoot boots') {
      effects.push({
        id: `L6_swiftfoot_boots_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Equipped creature has hexproof and haste.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const hostId = src.instance.attachedTo;
          if (!hostId) return [];
          const host = wMap.get(hostId);
          return host && !host.phasedOut && host.instance.zone === 'battlefield' && isWorkingCreature(host)
            ? [hostId]
            : [];
        },
        apply: (wMap, recordLog) => {
          const hostId = src.instance.attachedTo;
          if (!hostId) return;
          const host = wMap.get(hostId);
          if (!host || host.phasedOut || host.instance.zone !== 'battlefield' || !isWorkingCreature(host)) {
            return;
          }
          addKeywordToWorking(host, 'Hexproof');
          addKeywordToWorking(host, 'Haste');
          if (recordLog) {
            host.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Hexproof and Haste.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Whispersilk Cloak: Equipped creature has shroud
    if (lowerName === 'whispersilk cloak') {
      effects.push({
        id: `L6_whispersilk_cloak_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: "Equipped creature can't be blocked and has shroud.",
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) => {
          const hostId = src.instance.attachedTo;
          if (!hostId) return [];
          const host = wMap.get(hostId);
          return host && !host.phasedOut && host.instance.zone === 'battlefield' && isWorkingCreature(host)
            ? [hostId]
            : [];
        },
        apply: (wMap, recordLog) => {
          const hostId = src.instance.attachedTo;
          if (!hostId) return;
          const host = wMap.get(hostId);
          if (!host || host.phasedOut || host.instance.zone !== 'battlefield' || !isWorkingCreature(host)) {
            return;
          }
          addKeywordToWorking(host, 'Shroud');
          if (recordLog) {
            host.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Shroud.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Chromatic Lantern: Lands you control have "{T}: Add one mana of any color." (Layer 6 — works under Blood Moon!)
    if (lowerName === 'chromatic lantern') {
      effects.push({
        id: `L6_chromatic_lantern_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Lands you control have "{T}: Add one mana of any color."',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                w.instance.controllerId === src.instance.controllerId &&
                isWorkingLand(w)
            );
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              w.instance.controllerId !== src.instance.controllerId ||
              !isWorkingLand(w)
            ) {
              continue;
            }
            for (const c of WUBRG_ORDER) addUnique(w.producedMana, c);
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Gains "{T}: Add one mana of any color."',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Generic compiled static_anthem keyword grants (e.g. Levitation, Fervor, custom Equipment/Auras/Lords)
    if (!NAMED_LAYER_6_OR_7_SOURCES.has(lowerName) && src.activeOracleText.length > 0) {
      const compiled = compileCard(src.instance.card);
      for (let eIdx = 0; eIdx < compiled.effects.length; eIdx++) {
        const eff = compiled.effects[eIdx];
        if (eff.timing !== 'static') continue;
        for (let aIdx = 0; aIdx < eff.actions.length; aIdx++) {
          const act = eff.actions[aIdx];
          if (act.type !== 'static_anthem' || !act.keywords || act.keywords.length === 0) continue;
          const kwsToGrant = [...act.keywords];
          const scope = act.scope;
          effects.push({
            id: `L6_anthem_${bfId}_${eIdx}_${aIdx}`,
            layer: '6',
            sourceInstanceId: bfId,
            sourceName: src.activeName,
            description: `Grants ${kwsToGrant.join(', ')} (${scope}).`,
            timestamp: src.timestamp,
            requiresSourceAbilities: true,
            getAffectedIds: (wMap) =>
              state.zones.battlefield.filter((id) => {
                const w = wMap.get(id);
                if (!w || w.phasedOut || !isWorkingCreature(w)) return false;
                if (scope === 'own_creatures') {
                  return w.instance.controllerId === src.instance.controllerId;
                }
                if (scope === 'other_own_creatures') {
                  return w.instance.controllerId === src.instance.controllerId && id !== bfId;
                }
                if (scope === 'equipped_or_enchanted') {
                  return src.instance.attachedTo === id;
                }
                return false;
              }),
            apply: (wMap, recordLog) => {
              for (const id of state.zones.battlefield) {
                const w = wMap.get(id);
                if (!w || w.phasedOut || !isWorkingCreature(w)) continue;
                const applies =
                  (scope === 'own_creatures' &&
                    w.instance.controllerId === src.instance.controllerId) ||
                  (scope === 'other_own_creatures' &&
                    w.instance.controllerId === src.instance.controllerId &&
                    id !== bfId) ||
                  (scope === 'equipped_or_enchanted' && src.instance.attachedTo === id);
                if (!applies) continue;
                for (const kw of kwsToGrant) addKeywordToWorking(w, kw);
                if (recordLog) {
                  w.appliedEffects.push({
                    layer: '6',
                    sourceInstanceId: bfId,
                    sourceName: src.activeName,
                    description: `Grants ${kwsToGrant.join(', ')}.`,
                    timestamp: src.timestamp,
                  });
                }
              }
            },
          });
        }
      }
    }
  }

  // Also add instance-level grantedKeywords and tempGrantedKeywords as Layer 6 effects
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut) continue;

    if (w.instance.grantedKeywords.length > 0) {
      const granted = [...w.instance.grantedKeywords];
      const grantedTs: LayerTimestamp =
        w.instance.counters?.['__granted_kw_turn'] !== undefined
          ? { turn: w.instance.counters['__granted_kw_turn'], order: bfId.length + w.bfIndex }
          : w.timestamp;
      effects.push({
        id: `L6_granted_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: `Granted keywords: ${granted.join(', ')}.`,
        timestamp: grantedTs,
        requiresSourceAbilities: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const target = wMap.get(bfId);
          if (!target) return;
          for (const kw of granted) addKeywordToWorking(target, kw);
          if (recordLog) {
            target.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: target.activeName,
              description: `Granted keywords: ${granted.join(', ')}.`,
              timestamp: grantedTs,
            });
          }
        },
      });
    }

    if (w.instance.tempGrantedKeywords && w.instance.tempGrantedKeywords.length > 0) {
      const tempKws = [...w.instance.tempGrantedKeywords];
      const tempTs: LayerTimestamp =
        w.instance.counters?.['__temp_kw_turn'] !== undefined
          ? {
              turn: w.instance.counters['__temp_kw_turn'],
              order: w.instance.counters['__temp_kw_seq'] ?? state.zones.battlefield.length + w.bfIndex,
            }
          : { turn: state.turnNumber, order: state.zones.battlefield.length + w.bfIndex };
      effects.push({
        id: `L6_temp_granted_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: `Temporary keywords until end of turn: ${tempKws.join(', ')}.`,
        timestamp: tempTs,
        requiresSourceAbilities: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const target = wMap.get(bfId);
          if (!target) return;
          for (const kw of tempKws) addKeywordToWorking(target, kw);
          if (recordLog) {
            target.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: target.activeName,
              description: `Temporary keywords until EOT: ${tempKws.join(', ')}.`,
              timestamp: tempTs,
            });
          }
        },
      });
    }
  }

  return effects;
}

/**
 * Count distinct MTG card types among all cards in all graveyards (for Tarmogoyf / Delirium).
 * - CR 205.2a & 300.1: Supertypes (Basic, Legendary, Snow) are NOT card types.
 * - CR 712.8a: DFC / MDFC / Adventure cards in graveyards have ONLY their front face's characteristics.
 * - CR 709.4: Split cards in graveyards have the combined characteristics of BOTH halves.
 */
function countCardTypesInAllGraveyards(state: GameState): number {
  const typesFound = new Set<string>();
  const recordTypeLine = (tl: string) => {
    const parsed = parseTypeLine(tl);
    for (const ct of parsed.cardTypes) {
      if (KNOWN_CARD_TYPES.has(ct)) {
        // Tribal was renamed to Kindred; treat as the same single card type
        typesFound.add(ct === 'Tribal' ? 'Kindred' : ct);
      }
    }
  };

  for (const gy of Object.values(state.zones.graveyards)) {
    for (const id of gy) {
      const inst = state.cards[id];
      if (!inst) continue;
      if (inst.card.layout === 'split') {
        if (inst.card.cardFaces && inst.card.cardFaces.length > 0) {
          for (const face of inst.card.cardFaces) {
            recordTypeLine(face.typeLine);
          }
        } else {
          for (const half of inst.card.typeLine.split(/\s*\/\/\s*/)) {
            recordTypeLine(half);
          }
        }
      } else {
        const frontTypeLine = inst.card.cardFaces?.[0]?.typeLine ?? inst.card.typeLine;
        recordTypeLine(frontTypeLine);
      }
    }
  }
  return typesFound.size;
}

/**
 * Evaluate the `*` value of a Characteristic-Defining Ability (Layer 7a, CR 613.4a & CR 604.3).
 */
function evaluateCdaStarValue(
  state: GameState,
  w: WorkingCardState,
  working: Map<string, WorkingCardState>
): number | null {
  const lowerName = w.activeName.trim().toLowerCase();
  const oracle = w.activeOracleText.toLowerCase();
  const controllerId = w.instance.controllerId;

  // Tarmogoyf: number of card types among cards in all graveyards
  if (
    lowerName === 'tarmogoyf' ||
    /card types among cards in all graveyards/i.test(oracle)
  ) {
    return countCardTypesInAllGraveyards(state);
  }

  // Ashaya, Soul of the Wild: number of lands you control (includes Layer 4 Forest-creatures!)
  if (
    lowerName === 'ashaya, soul of the wild' ||
    /equal to the number of lands you control/i.test(oracle)
  ) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (perm && !perm.phasedOut && perm.instance.controllerId === controllerId && isWorkingLand(perm)) {
        count++;
      }
    }
    return count;
  }

  // Serra Avatar: equal to your life total
  if (lowerName === 'serra avatar' || /equal to your life total/i.test(oracle)) {
    const player = state.players.find((p) => p.id === controllerId);
    return player ? player.life : 0;
  }

  // Basic land subtype count: "number of Forests/Swamps/Plains/Islands/Mountains you control"
  const basicTypeMatch = oracle.match(
    /equal to the number of (plains|islands|swamps|mountains|forests) you control/i
  );
  if (basicTypeMatch) {
    const raw = basicTypeMatch[1].toLowerCase();
    const targetSub =
      raw === 'plains'
        ? 'Plains'
        : raw === 'islands'
          ? 'Island'
          : raw === 'swamps'
            ? 'Swamp'
            : raw === 'mountains'
              ? 'Mountain'
              : 'Forest';
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (
        perm &&
        !perm.phasedOut &&
        perm.instance.controllerId === controllerId &&
        perm.subtypes.includes(targetSub)
      ) {
        count++;
      }
    }
    return count;
  }

  // Number of creatures you control
  if (/equal to the number of creatures you control/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (
        perm &&
        !perm.phasedOut &&
        perm.instance.controllerId === controllerId &&
        isWorkingCreature(perm)
      ) {
        count++;
      }
    }
    return count;
  }

  // Number of creatures on the battlefield
  if (/equal to the number of creatures on the battlefield/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (perm && !perm.phasedOut && isWorkingCreature(perm)) count++;
    }
    return count;
  }

  // Number of artifacts you control
  if (/equal to the number of artifacts you control/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (
        perm &&
        !perm.phasedOut &&
        perm.instance.controllerId === controllerId &&
        isWorkingArtifact(perm)
      ) {
        count++;
      }
    }
    return count;
  }

  // Number of enchantments you control
  if (/equal to the number of enchantments you control/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (
        perm &&
        !perm.phasedOut &&
        perm.instance.controllerId === controllerId &&
        isWorkingEnchantment(perm)
      ) {
        count++;
      }
    }
    return count;
  }

  // Number of cards in your hand (Maro, Psychosis Crawler, etc.)
  if (/equal to the number of cards in your hand/i.test(oracle)) {
    return (state.zones.hands[controllerId] ?? []).length;
  }

  // Number of creature cards in your graveyard (Boneyard Wurm, etc.)
  if (/equal to the number of creature cards in your graveyard/i.test(oracle)) {
    const gy = state.zones.graveyards[controllerId] ?? [];
    return gy.filter((id) => {
      const c = state.cards[id];
      return c && parseTypeLine(c.card.typeLine).cardTypes.includes('Creature');
    }).length;
  }

  // Number of creature cards in all graveyards (Lhurgoyf, etc.)
  if (/equal to the number of creature cards in all graveyards/i.test(oracle)) {
    let count = 0;
    for (const gy of Object.values(state.zones.graveyards)) {
      for (const id of gy) {
        const c = state.cards[id];
        if (c && parseTypeLine(c.card.typeLine).cardTypes.includes('Creature')) count++;
      }
    }
    return count;
  }

  // Number of cards in all graveyards (Lord of Extinction)
  if (/equal to the number of cards in all graveyards/i.test(oracle)) {
    let count = 0;
    for (const gy of Object.values(state.zones.graveyards)) {
      count += gy.length;
    }
    return count;
  }

  // Number of cards in your graveyard
  if (/equal to the number of cards in your graveyard/i.test(oracle)) {
    return (state.zones.graveyards[controllerId] ?? []).length;
  }

  // Number of instant and sorcery cards in your graveyard
  if (/equal to the number of instant and sorcery cards in your graveyard/i.test(oracle)) {
    const gy = state.zones.graveyards[controllerId] ?? [];
    return gy.filter((id) => {
      const c = state.cards[id];
      if (!c) return false;
      const types = parseTypeLine(c.card.typeLine).cardTypes;
      return types.includes('Instant') || types.includes('Sorcery');
    }).length;
  }

  // Number of lands on the battlefield
  if (/equal to the number of lands on the battlefield/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (perm && !perm.phasedOut && isWorkingLand(perm)) count++;
    }
    return count;
  }

  return null;
}

/**
 * Layer 7a (CR 613.4a): Characteristic-Defining Abilities for star/star power/toughness.
 * Applies in ALL zones (CR 604.3), unless abilities were removed on the battlefield in Layers 4 or 6.
 */
function applyLayer7aCdas(state: GameState, working: Map<string, WorkingCardState>): void {
  for (const [, w] of working) {
    if (!w.powerSpec.hasStar && !w.toughnessSpec.hasStar) continue;
    // If on the battlefield and abilities were removed (e.g. Dress Down, Humility, Blood Moon + Ashaya),
    // the CDA no longer exists and CR 208.2a treats `*` as 0.
    if (w.instance.zone === 'battlefield' && (w.abilitiesRemoved || w.phasedOut)) {
      continue;
    }
    const starVal = evaluateCdaStarValue(state, w, working);
    if (starVal === null) continue;

    if (w.powerSpec.hasStar) {
      w.power = starVal + w.powerSpec.offset;
      w.basePower = w.power;
    }
    if (w.toughnessSpec.hasStar) {
      w.toughness = starVal + w.toughnessSpec.offset;
      w.baseToughness = w.toughness;
    }
    w.appliedEffects.push({
      layer: '7a',
      sourceInstanceId: w.instance.instanceId,
      sourceName: w.activeName,
      description: `Characteristic-defining ability sets base P/T to ${w.power}/${w.toughness} (* = ${starVal}).`,
      timestamp: w.timestamp,
    });
  }
}

/**
 * Layer 7b (CR 613.4b): Effects that SET base power and/or toughness to specific numbers.
 * Applied in timestamp order (CR 613.7).
 */
function applyLayer7bBasePT(state: GameState, working: Map<string, WorkingCardState>): void {
  interface BasePtEffect {
    sourceInstanceId: string;
    sourceName: string;
    timestamp: LayerTimestamp;
    setPower: number;
    setToughness: number;
    matches: (target: WorkingCardState) => boolean;
    description: string;
  }

  const setters: BasePtEffect[] = [];

  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut) continue;

    const lowerName = src.activeName.trim().toLowerCase();

    // Humility: All creatures have base power and toughness 1/1.
    // Note CR 613.6: Humility's effect began applying in Layer 6, so even if Humility somehow became
    // a creature and lost its own abilities in Layer 6, its Layer 7b portion continues to apply.
    if (lowerName === 'humility') {
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: 1,
        setToughness: 1,
        matches: (t) => !t.phasedOut && isWorkingCreature(t),
        description: 'Sets base power and toughness to 1/1.',
      });
      continue;
    }

    // All other Layer 7b sources only apply if their abilities were NOT removed in earlier layers
    if (src.abilitiesRemoved) continue;

    // Godhead of Awe: Other creatures have base power and toughness 1/1
    if (lowerName === 'godhead of awe') {
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: 1,
        setToughness: 1,
        matches: (t) => !t.phasedOut && isWorkingCreature(t) && t.instance.instanceId !== bfId,
        description: 'Sets base power and toughness of other creatures to 1/1.',
      });
      continue;
    }

    // Overwhelming Splendor: Enchanted player's creatures have base power and toughness 1/1
    if (lowerName === 'overwhelming splendor') {
      const cursedPlayerId = resolveCursePlayerId(state, src.instance);
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: 1,
        setToughness: 1,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          (cursedPlayerId
            ? t.instance.controllerId === cursedPlayerId
            : t.instance.controllerId !== src.instance.controllerId),
        description: "Sets enchanted player's creatures' base power and toughness to 1/1.",
      });
      continue;
    }

    // Lignify (0/4) & Kenrith's Transformation (3/3) Layer 7b base P/T
    if ((lowerName === 'lignify' || lowerName === "kenrith's transformation") && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      const setP = lowerName === 'lignify' ? 0 : 3;
      const setT = lowerName === 'lignify' ? 4 : 3;
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: setP,
        setToughness: setT,
        matches: (t) => !t.phasedOut && t.instance.instanceId === hostId && isWorkingCreature(t),
        description: `Sets base power and toughness to ${setP}/${setT}.`,
      });
      continue;
    }

    // Generic Oracle-text base P/T setting static abilities
    const basePtMatch = src.activeOracleText.match(
      /(all creatures|other creatures|creatures you control|creatures your opponents control|equipped creature|enchanted creature)\s+(?:have|has)\s+base power and toughness\s+(\d+)\/(\d+)/i
    );
    if (basePtMatch) {
      const scope = basePtMatch[1].toLowerCase();
      const setP = parseInt(basePtMatch[2], 10);
      const setT = parseInt(basePtMatch[3], 10);
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: setP,
        setToughness: setT,
        matches: (t) => {
          if (t.phasedOut || !isWorkingCreature(t)) return false;
          if (scope === 'all creatures') return true;
          if (scope === 'other creatures') return t.instance.instanceId !== bfId;
          if (scope === 'creatures you control') {
            return t.instance.controllerId === src.instance.controllerId;
          }
          if (scope === 'creatures your opponents control') {
            return t.instance.controllerId !== src.instance.controllerId;
          }
          if (scope === 'equipped creature' || scope === 'enchanted creature') {
            return src.instance.attachedTo === t.instance.instanceId;
          }
          return false;
        },
        description: `Sets base power and toughness to ${setP}/${setT}.`,
      });
    }
  }

  // Animated creature lands Layer 7b base P/T
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut || !w.instance.notes) continue;
    const animMatch = w.instance.notes.match(
      new RegExp(`__animated_land_eot:${state.turnNumber}:(\\d+)/(\\d+):([WUBRGC]):([A-Za-z]+)`)
    );
    if (animMatch) {
      const pVal = parseInt(animMatch[1], 10);
      const tVal = parseInt(animMatch[2], 10);
      setters.push({
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + w.bfIndex + 1 },
        setPower: pVal,
        setToughness: tVal,
        matches: (t) => t.instance.instanceId === bfId,
        description: `Sets base power and toughness to ${pVal}/${tVal} until end of turn.`,
      });
    }
  }

  setters.sort((a, b) => compareTimestamps(a.timestamp, b.timestamp));

  for (const eff of setters) {
    for (const bfId of state.zones.battlefield) {
      const target = working.get(bfId);
      if (!target || !eff.matches(target)) continue;
      target.power = eff.setPower;
      target.toughness = eff.setToughness;
      target.basePower = eff.setPower;
      target.baseToughness = eff.setToughness;
      target.appliedEffects.push({
        layer: '7b',
        sourceInstanceId: eff.sourceInstanceId,
        sourceName: eff.sourceName,
        description: eff.description,
        timestamp: eff.timestamp,
      });
    }
  }

  // Manual Tabletop Base P/T Overrides apply as the latest Layer 7b setter so user overrides always take precedence
  for (const [instanceId, target] of working) {
    if (target.phasedOut) continue;
    const bp = target.instance.basePowerOverride;
    const bt = target.instance.baseToughnessOverride;
    if (bp === undefined && bt === undefined) continue;
    if (bp !== undefined) {
      target.power = bp;
      target.basePower = bp;
    }
    if (bt !== undefined) {
      target.toughness = bt;
      target.baseToughness = bt;
    }
    target.appliedEffects.push({
      layer: '7b',
      sourceInstanceId: instanceId,
      sourceName: 'Manual Base P/T Override',
      description: `Sets base power and toughness to ${target.basePower ?? '?'}/${target.baseToughness ?? '?'}.`,
      timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, target.bfIndex) + 1 },
    });
  }
}

/**
 * Layer 7c (CR 613.4c): Static anthems, Equipment/Aura P/T modifiers, permanent/temp mods,
 * and +1/+1 & -1/-1 counters. Strictly applied AFTER Layer 7b base P/T setting!
 */
function applyLayer7cModifiersAndCounters(
  state: GameState,
  working: Map<string, WorkingCardState>
): void {
  // 1. Collect battlefield static P/T modifiers from sources that still have their abilities
  interface StaticPtMod {
    sourceInstanceId: string;
    sourceName: string;
    timestamp: LayerTimestamp;
    powerDelta: number;
    toughnessDelta: number;
    matches: (target: WorkingCardState) => boolean;
  }

  const mods: StaticPtMod[] = [];

  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut || src.abilitiesRemoved) continue;

    const lowerName = src.activeName.trim().toLowerCase();

    if (lowerName === 'eldrazi monument') {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut && isWorkingCreature(t) && t.instance.controllerId === src.instance.controllerId,
      });
      continue;
    }

    if (lowerName === "mirari's wake") {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut && isWorkingCreature(t) && t.instance.controllerId === src.instance.controllerId,
      });
      continue;
    }

    if (lowerName === 'elesh norn, grand cenobite') {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 2,
        toughnessDelta: 2,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          t.instance.controllerId === src.instance.controllerId &&
          t.instance.instanceId !== bfId,
      });
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: -2,
        toughnessDelta: -2,
        matches: (t) =>
          !t.phasedOut && isWorkingCreature(t) && t.instance.controllerId !== src.instance.controllerId,
      });
      continue;
    }

    if (lowerName === "night of souls' betrayal") {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: -1,
        toughnessDelta: -1,
        matches: (t) => !t.phasedOut && isWorkingCreature(t),
      });
      continue;
    }

    if (!NAMED_LAYER_6_OR_7_SOURCES.has(lowerName) && src.activeOracleText.length > 0) {
      const compiled = compileCard(src.instance.card);
      let foundCompiledPt = false;
      for (const eff of compiled.effects) {
        if (eff.timing !== 'static') continue;
        for (const act of eff.actions) {
          if (act.type !== 'static_anthem') continue;
          if (act.powerMod === 0 && act.toughnessMod === 0) continue;
          foundCompiledPt = true;
          const scope = act.scope;
          mods.push({
            sourceInstanceId: bfId,
            sourceName: src.activeName,
            timestamp: src.timestamp,
            powerDelta: act.powerMod,
            toughnessDelta: act.toughnessMod,
            matches: (t) => {
              if (t.phasedOut || !isWorkingCreature(t)) return false;
              if (scope === 'own_creatures') {
                return t.instance.controllerId === src.instance.controllerId;
              }
              if (scope === 'other_own_creatures') {
                return (
                  t.instance.controllerId === src.instance.controllerId &&
                  t.instance.instanceId !== bfId
                );
              }
              if (scope === 'equipped_or_enchanted') {
                return src.instance.attachedTo === t.instance.instanceId;
              }
              return false;
            },
          });
        }
      }

      // Also catch symmetric / opponent-scoped static anthems not yet parsed by compiler
      if (!foundCompiledPt) {
        const oppMatch = src.activeOracleText.match(
          /(all creatures|creatures your opponents control)\s+get\s+([+-]\d+)\/([+-]\d+)/i
        );
        if (oppMatch) {
          const scope = oppMatch[1].toLowerCase();
          const pMod = parseInt(oppMatch[2], 10);
          const tMod = parseInt(oppMatch[3], 10);
          mods.push({
            sourceInstanceId: bfId,
            sourceName: src.activeName,
            timestamp: src.timestamp,
            powerDelta: pMod,
            toughnessDelta: tMod,
            matches: (t) =>
              !t.phasedOut &&
              isWorkingCreature(t) &&
              (scope === 'all creatures' || t.instance.controllerId !== src.instance.controllerId),
          });
        }
      }
    }
  }

  mods.sort((a, b) => compareTimestamps(a.timestamp, b.timestamp));

  // Apply battlefield static P/T mods
  for (const mod of mods) {
    for (const bfId of state.zones.battlefield) {
      const target = working.get(bfId);
      if (!target || !mod.matches(target)) continue;
      if (target.power === null) target.power = 0;
      if (target.toughness === null) target.toughness = 0;
      target.power += mod.powerDelta;
      target.toughness += mod.toughnessDelta;
      const signP = mod.powerDelta >= 0 ? `+${mod.powerDelta}` : `${mod.powerDelta}`;
      const signT = mod.toughnessDelta >= 0 ? `+${mod.toughnessDelta}` : `${mod.toughnessDelta}`;
      target.appliedEffects.push({
        layer: '7c',
        sourceInstanceId: mod.sourceInstanceId,
        sourceName: mod.sourceName,
        description: `Static modifier ${signP}/${signT}.`,
        timestamp: mod.timestamp,
      });
    }
  }

  // 2. Apply per-instance powerMod/toughnessMod, tempPowerMod/tempToughnessMod, and +1/+1 & -1/-1 counters
  for (const bfId of state.zones.battlefield) {
    const target = working.get(bfId);
    if (!target || target.phasedOut) continue;
    if (!isWorkingCreature(target) && target.power === null && target.toughness === null) continue;

    if (target.power === null) target.power = 0;
    if (target.toughness === null) target.toughness = 0;

    const inst = target.instance;
    if (inst.powerMod !== 0 || inst.toughnessMod !== 0) {
      target.power += inst.powerMod;
      target.toughness += inst.toughnessMod;
      target.appliedEffects.push({
        layer: '7c',
        sourceInstanceId: bfId,
        sourceName: 'Permanent P/T Modifier',
        description: `Permanent modifier ${inst.powerMod >= 0 ? '+' : ''}${inst.powerMod}/${inst.toughnessMod >= 0 ? '+' : ''}${inst.toughnessMod}.`,
        timestamp: target.timestamp,
      });
    }

    if (inst.tempPowerMod !== 0 || inst.tempToughnessMod !== 0) {
      target.power += inst.tempPowerMod;
      target.toughness += inst.tempToughnessMod;
      target.appliedEffects.push({
        layer: '7c',
        sourceInstanceId: bfId,
        sourceName: 'Temporary P/T Modifier',
        description: `Until-EOT modifier ${inst.tempPowerMod >= 0 ? '+' : ''}${inst.tempPowerMod}/${inst.tempToughnessMod >= 0 ? '+' : ''}${inst.tempToughnessMod}.`,
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + target.bfIndex },
      });
    }

    let totalCounterP = 0;
    let totalCounterT = 0;
    let hasPtCounters = false;
    for (const [counterKey, count] of Object.entries(inst.counters ?? {})) {
      if (!count) continue;
      const ptMatch = counterKey.match(/^([+-]\d+)\/([+-]\d+)$/);
      if (ptMatch) {
        hasPtCounters = true;
        totalCounterP += count * parseInt(ptMatch[1], 10);
        totalCounterT += count * parseInt(ptMatch[2], 10);
      }
    }
    if (hasPtCounters) {
      target.power += totalCounterP;
      target.toughness += totalCounterT;
      target.appliedEffects.push({
        layer: '7c',
        sourceInstanceId: bfId,
        sourceName: 'P/T Counters',
        description: `P/T counters -> ${totalCounterP >= 0 ? '+' : ''}${totalCounterP}/${totalCounterT >= 0 ? '+' : ''}${totalCounterT}.`,
        timestamp: target.timestamp,
      });
    }
  }
}

/**
 * Layer 7d (CR 613.4d): Power and toughness switching effects.
 * Applied strictly AFTER Layer 7b and Layer 7c!
 */
function applyLayer7dSwitches(state: GameState, working: Map<string, WorkingCardState>): void {
  // Count static attachment switchers per host
  const attachmentSwitches = new Map<string, Array<{ id: string; name: string; ts: LayerTimestamp }>>();
  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut || src.abilitiesRemoved) continue;
    if (
      src.instance.attachedTo &&
      /switch (?:enchanted|equipped) creature's power and toughness/i.test(src.activeOracleText)
    ) {
      const list = attachmentSwitches.get(src.instance.attachedTo) ?? [];
      list.push({ id: bfId, name: src.activeName, ts: src.timestamp });
      attachmentSwitches.set(src.instance.attachedTo, list);
    }
  }

  for (const bfId of state.zones.battlefield) {
    const target = working.get(bfId);
    if (!target || target.phasedOut || !isWorkingCreature(target)) continue;
    if (target.power === null || target.toughness === null) continue;

    const counterSwitches = Math.max(0, target.instance.counters?.['__switch_pt'] ?? 0);
    let noteSwitch = 0;
    if (typeof target.instance.notes === 'string' && target.instance.notes.length > 0) {
      const tokens = target.instance.notes
        .split(/[|;,\s]+/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      for (const token of tokens) {
        if (token === '__switch_pt') {
          noteSwitch += 1;
        } else if (token.startsWith('__switch_pt:') || token.startsWith('__switch_pt=')) {
          const val = token.slice('__switch_pt:'.length);
          if (val === 'false' || val === 'no' || val === '0') continue;
          if (val === 'true' || val === 'yes') {
            noteSwitch += 1;
          } else {
            const parsed = parseInt(val, 10);
            if (!Number.isNaN(parsed) && parsed > 0) noteSwitch += parsed;
          }
        }
      }
    }
    const attached = attachmentSwitches.get(bfId) ?? [];
    const totalSwitches = counterSwitches + noteSwitch + attached.length;

    if (totalSwitches > 0) {
      if (totalSwitches % 2 === 1) {
        const oldP = target.power;
        target.power = target.toughness;
        target.toughness = oldP;
      }
      target.appliedEffects.push({
        layer: '7d',
        sourceInstanceId: attached[0]?.id ?? bfId,
        sourceName: attached[0]?.name ?? 'P/T Switch Effect',
        description: `Switched power and toughness (${totalSwitches}x -> ${target.power}/${target.toughness}).`,
        timestamp: attached[0]?.ts ?? { turn: state.turnNumber, order: target.bfIndex },
      });
    }
  }
}

/**
 * Determine whether `target` has an entered-tapped replacement override active from battlefield stax
 * (Blind Obedience, Kismet, Frozen Aether, Authority of the Consuls, Thalia, Root Maze).
 */
const ENTERED_TAPPED_STAX_NAMES = new Set([
  'blind obedience',
  'kismet',
  'frozen aether',
  'loxodon gatekeeper',
  'authority of the consuls',
  'thalia, heretic cathar',
  'root maze',
]);

function computeEnteredTappedOverride(
  state: GameState,
  target: WorkingCardState,
  working: Map<string, WorkingCardState>,
  staxIds?: readonly string[]
): boolean {
  if (staxIds && staxIds.length === 0) return false;
  let isArt = isWorkingArtifact(target);
  const isCrea = isWorkingCreature(target);
  let isLnd = isWorkingLand(target);
  const isBasic = isWorkingBasicLand(target);

  // CR 614.12 lookahead when permanent is not yet on the battlefield
  if (target.instance.zone !== 'battlefield') {
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (!perm || perm.phasedOut || perm.abilitiesRemoved) continue;
      const lower = perm.activeName.trim().toLowerCase();
      if (lower === 'mycosynth lattice') isArt = true;
      if (
        lower === 'ashaya, soul of the wild' &&
        !target.instance.isToken &&
        isCrea &&
        perm.instance.controllerId === target.instance.controllerId
      ) {
        isLnd = true;
      }
    }
  }

  const scanIds = staxIds ?? state.zones.battlefield;
  for (const bfId of scanIds) {
    if (bfId === target.instance.instanceId) continue;
    const stax = working.get(bfId);
    if (!stax || stax.phasedOut || stax.abilitiesRemoved) continue;

    const lower = stax.activeName.trim().toLowerCase();
    const isOpponent = stax.instance.controllerId !== target.instance.controllerId;

    if (lower === 'blind obedience' && isOpponent && (isArt || isCrea)) return true;
    if (
      (lower === 'kismet' || lower === 'frozen aether' || lower === 'loxodon gatekeeper') &&
      isOpponent &&
      (isArt || isCrea || isLnd)
    ) {
      return true;
    }
    if (lower === 'authority of the consuls' && isOpponent && isCrea) return true;
    if (lower === 'thalia, heretic cathar' && isOpponent && (isCrea || (isLnd && !isBasic))) {
      return true;
    }
    if (lower === 'root maze' && (isArt || isLnd)) return true;
  }

  return false;
}

/**
 * Evaluate the complete CR 613 Layer 1–7 continuous-effects pipeline.
 * Pass `{ battlefieldOnly: true }` (plus optional `includeInstanceIds`) on hot paths
 * to iterate ONLY battlefield permanents (~15–30 cards) instead of all 400+ library/hand/GY cards!
 * Pure & deterministic — does NOT mutate `state`.
 */
export function evaluateContinuousEffects(
  state: GameState,
  options?: { battlefieldOnly?: boolean; includeInstanceIds?: string[] }
): Record<string, ComputedCardCharacteristics> {
  const bfIndexMap = new Map<string, number>();
  for (let i = 0; i < state.zones.battlefield.length; i++) {
    bfIndexMap.set(state.zones.battlefield[i], i);
  }

  // Layer 0 / Layer 1: Baseline copiable characteristics (including face-down & DFC active face)
  const working = new Map<string, WorkingCardState>();

  const targetIds: string[] = [];
  if (options?.battlefieldOnly) {
    for (const bfId of state.zones.battlefield) {
      if (state.cards[bfId]) targetIds.push(bfId);
    }
    if (options.includeInstanceIds) {
      for (const extraId of options.includeInstanceIds) {
        if (!bfIndexMap.has(extraId) && state.cards[extraId]) {
          targetIds.push(extraId);
        }
      }
    }
  } else {
    for (const id of Object.keys(state.cards)) {
      targetIds.push(id);
    }
  }

  for (const instanceId of targetIds) {
    const instance = state.cards[instanceId];
    if (!instance) continue;
    const bfIndex = bfIndexMap.get(instanceId) ?? -1;
    const phasedOut = checkPhasedOut(instance);

    if (instance.zone === 'battlefield' && instance.faceDown) {
      // CR 708.2: Face-down permanent on battlefield is a 2/2 colorless nameless Creature with no abilities
      working.set(instanceId, {
        instance,
        activeName: '',
        activeOracleText: '',
        activeManaCost: '',
        isTokenPrefix: false,
        supertypes: [],
        cardTypes: ['Creature'],
        subtypes: [],
        colors: [],
        producedMana: [],
        keywords: new Map(),
        cantHaveKeywords: new Set(),
        abilitiesRemoved: false,
        powerSpec: { hasStar: false, offset: 0, fixedValue: 2 },
        toughnessSpec: { hasStar: false, offset: 0, fixedValue: 2 },
        power: 2,
        toughness: 2,
        basePower: 2,
        baseToughness: 2,
        phasedOut,
        bfIndex,
        timestamp: getPermanentTimestamp(instance, bfIndex),
        appliedEffects: [],
      });
      continue;
    }

    const face = getEffectiveFace(instance);
    const parsedType = parseTypeLine(face.typeLine);
    const powerSpec = parseStarStat(face.power);
    const toughnessSpec = parseStarStat(face.toughness);

    const hasCreatureType = parsedType.cardTypes.includes('Creature');
    const initialPower = powerSpec.hasStar
      ? powerSpec.offset // CR 208.2a: * defaults to 0 if CDA does not apply
      : powerSpec.fixedValue !== null
        ? powerSpec.fixedValue
        : hasCreatureType
          ? 0
          : null;
    const initialToughness = toughnessSpec.hasStar
      ? toughnessSpec.offset
      : toughnessSpec.fixedValue !== null
        ? toughnessSpec.fixedValue
        : hasCreatureType
          ? 0
          : null;

    const keywords = new Map<string, string>();
    for (const kw of instance.card.keywords ?? []) {
      const trimmed = kw.trim();
      if (trimmed) keywords.set(trimmed.toLowerCase(), trimmed);
    }

    const producedMana: ManaColor[] = [...(instance.card.producedMana ?? [])];
    for (const sub of parsedType.subtypes) {
      if (BASIC_SUBTYPE_TO_MANA[sub]) {
        addUnique(producedMana, BASIC_SUBTYPE_TO_MANA[sub]);
      }
    }

    const colors = sortManaColors(
      (face.colors ?? []).filter((c): c is ManaColor => c !== 'C'),
      false
    );

    working.set(instanceId, {
      instance,
      activeName: face.name,
      activeOracleText: face.oracleText,
      activeManaCost: face.manaCost,
      isTokenPrefix: parsedType.isTokenPrefix,
      supertypes: parsedType.supertypes,
      cardTypes: parsedType.cardTypes,
      subtypes: parsedType.subtypes,
      colors,
      producedMana: sortManaColors(producedMana, true),
      keywords,
      cantHaveKeywords: new Set(),
      abilitiesRemoved: false,
      powerSpec,
      toughnessSpec,
      power: initialPower,
      toughness: initialToughness,
      basePower: initialPower,
      baseToughness: initialToughness,
      phasedOut,
      bfIndex,
      timestamp: getPermanentTimestamp(instance, bfIndex),
      appliedEffects: [],
    });
  }

  // Layer 4: Type-changing effects (CR 613.8 dependency + CR 613.7 timestamp)
  const layer4Effects = collectLayer4Effects(state, working);
  resolveLayerEffectsWithDependencies(layer4Effects, working);

  // Manual Base P/T Overrides animate non-creature battlefield permanents (Vehicles, Manlands, Artifacts) in Layer 4
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut) continue;
    if (
      w.instance.basePowerOverride !== undefined &&
      w.instance.baseToughnessOverride !== undefined &&
      !w.cardTypes.includes('Creature')
    ) {
      w.cardTypes.push('Creature');
      w.appliedEffects.push({
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Manual Base P/T Override',
        description: 'Animated as a Creature via manual base P/T override.',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 1 },
      });
    }
  }

  // Layer 5: Color-changing effects
  applyLayer5Effects(state, working);

  // Layer 6: Ability-adding and ability-removing effects (CR 613.8 dependency + CR 613.7 timestamp)
  const layer6Effects = collectLayer6Effects(state, working);
  resolveLayerEffectsWithDependencies(layer6Effects, working);

  // Manual keyword removals (`removedKeywords`) strip printed, granted, and static keywords cleanly
  for (const [instanceId, w] of working) {
    if (w.phasedOut || !w.instance.removedKeywords || w.instance.removedKeywords.length === 0) continue;
    for (const rawKw of w.instance.removedKeywords) {
      const kwLower = rawKw.trim().toLowerCase();
      if (!kwLower) continue;
      w.keywords.delete(kwLower);
      w.cantHaveKeywords.add(kwLower);
    }
    w.appliedEffects.push({
      layer: '6',
      sourceInstanceId: instanceId,
      sourceName: 'Manual Keyword Removal',
      description: `Removed keyword(s): ${w.instance.removedKeywords.join(', ')}.`,
      timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 1 },
    });
  }

  // Layer 7a: Characteristic-defining abilities (*/*)
  applyLayer7aCdas(state, working);

  // Layer 7b: Base P/T setting effects (timestamp order)
  applyLayer7bBasePT(state, working);

  // Layer 7c: Static anthems, Equipment/Aura mods, permanent/temp mods, and +1/+1 & -1/-1 counters
  applyLayer7cModifiersAndCounters(state, working);

  // Layer 7d: P/T switching effects
  applyLayer7dSwitches(state, working);

  // Pre-collect entered-tapped stax sources ONCE so finalize loop stays O(B) instead of O(B^2)!
  const enteredTappedStaxIds: string[] = [];
  for (const bfId of state.zones.battlefield) {
    const stax = working.get(bfId);
    if (!stax || stax.phasedOut || stax.abilitiesRemoved) continue;
    if (ENTERED_TAPPED_STAX_NAMES.has(stax.activeName.trim().toLowerCase())) {
      enteredTappedStaxIds.push(bfId);
    }
  }

  // Finalize immutable ComputedCardCharacteristics records
  const results: Record<string, ComputedCardCharacteristics> = {};
  for (const [instanceId, w] of working) {
    const isCrea = isWorkingCreature(w);
    const isLnd = isWorkingLand(w);
    const isBasic = isWorkingBasicLand(w);
    const isArt = isWorkingArtifact(w);
    const isEnch = isWorkingEnchantment(w);
    const isPw = isWorkingPlaneswalker(w);

    const finalPower =
      isCrea ||
      w.powerSpec.fixedValue !== null ||
      w.powerSpec.hasStar ||
      w.instance.basePowerOverride !== undefined
        ? w.power
        : null;
    const finalToughness =
      isCrea ||
      w.toughnessSpec.fixedValue !== null ||
      w.toughnessSpec.hasStar ||
      w.instance.baseToughnessOverride !== undefined
        ? w.toughness
        : null;

    results[instanceId] = {
      instanceId,
      typeLine: buildTypeLine(w.isTokenPrefix, w.supertypes, w.cardTypes, w.subtypes),
      supertypes: [...w.supertypes],
      cardTypes: [...w.cardTypes],
      subtypes: [...w.subtypes],
      power: finalPower,
      toughness: finalToughness,
      basePower: finalPower !== null ? w.basePower : null,
      baseToughness: finalToughness !== null ? w.baseToughness : null,
      keywords: Array.from(w.keywords.values()),
      cantHaveKeywords: Array.from(w.cantHaveKeywords.values()),
      abilitiesRemoved: w.abilitiesRemoved,
      colors: sortManaColors(w.colors, false),
      producedMana: sortManaColors(w.producedMana, true),
      enteredTappedOverride: computeEnteredTappedOverride(state, w, working, enteredTappedStaxIds),
      isCreature: isCrea,
      isLand: isLnd,
      isBasicLand: isBasic,
      isArtifact: isArt,
      isEnchantment: isEnch,
      isPlaneswalker: isPw,
      phasedOut: w.phasedOut,
      appliedEffects: [...w.appliedEffects],
    };
  }

  return results;
}

/**
 * Evaluate CR 613 computed characteristics for a single card instance (battlefield + requested card only).
 */
export function evaluateCardCharacteristics(
  state: GameState,
  instanceId: string
): ComputedCardCharacteristics | null {
  if (!state.cards[instanceId]) return null;
  const all = evaluateContinuousEffects(state, {
    battlefieldOnly: true,
    includeInstanceIds: [instanceId],
  });
  return all[instanceId] ?? null;
}

/**
 * Return a detailed layer-by-layer inspection summary for debugging or UI tooltips.
 */
export function getLayerSummaryForCard(
  state: GameState,
  instanceId: string
): LayerSummary | null {
  const instance = state.cards[instanceId];
  if (!instance) return null;
  const computed = evaluateCardCharacteristics(state, instanceId);
  if (!computed) return null;

  const face = getEffectiveFace(instance);
  const effectsByLayer: Record<LayerCode, AppliedLayerEffect[]> = {
    '1': [],
    '2': [],
    '3': [],
    '4': [],
    '5': [],
    '6': [],
    '7a': [],
    '7b': [],
    '7c': [],
    '7d': [],
  };

  for (const eff of computed.appliedEffects) {
    effectsByLayer[eff.layer].push(eff);
  }

  return {
    instanceId,
    cardName: instance.card.name,
    zone: instance.zone,
    base: {
      typeLine: face.typeLine,
      power: face.power,
      toughness: face.toughness,
      keywords: [...(instance.card.keywords ?? [])],
      colors: [...(face.colors ?? [])],
    },
    final: computed,
    effectsByLayer,
  };
}

/** Utility export for checking a card's base data without full state (e.g. non-battlefield helpers). */
export function parseCardTypeLine(card: Pick<CardData, 'typeLine'>): {
  supertypes: string[];
  cardTypes: string[];
  subtypes: string[];
} {
  const parsed = parseTypeLine(card.typeLine);
  return {
    supertypes: parsed.supertypes,
    cardTypes: parsed.cardTypes,
    subtypes: parsed.subtypes,
  };
}
