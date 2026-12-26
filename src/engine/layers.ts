import type { CardData, CardInstance, GameState, ManaColor } from '@/types';
import {
  effectBelongsToActiveFace,
  extractOracleProtectionKeywords,
  getEffectiveManualBasePT,
  getManualColorOverride,
  getManualTypeOverride,
  hasManualAbilitiesRemoved,
  isCrewedVehicle,
} from './cardUtils';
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
  subOrder?: number;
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
  activeName?: string;
  activeManaCost?: string;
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
  /** Subset of `producedMana` explicitly granted by CR 613 Layer 4/6 continuous effects (Urborg, Yavimaya, Dryad, Ashaya, Chromatic Lantern). */
  layerGrantedMana?: ManaColor[];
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
  'unable to scream',
  'ancestral mask',
  "auramancer's guise",
  'combat research',
  'elderfang venom',
  "legion's initiative",
  'paladin class',
  'mirror box',
  'banner of kinship',
  'oviya, automech artisan',
  'primordial hydra',
  'skyhunter strike force',
  'stridehangar automaton',
  'teething wurmlet',
  'timber paladin',
  'umbra mystic',
  'valley questcaller',
  'voice of the blessed',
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
  canonicalTypeLine: string | null;
  colors: ManaColor[];
  producedMana: ManaColor[];
  layerGrantedMana: ManaColor[];
  producedManaDirty: boolean;
  keywords: Map<string, string>; // lowercase -> canonical display casing
  cantHaveKeywords: Set<string>; // lowercase
  abilitiesRemoved: boolean;
  layer4StrippedCreature?: boolean;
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
  /** True iff applying this effect can remove another source's abilities or change another effect's affected set (CR 613.8a). */
  canCauseDependency: boolean;
  /** Return sorted list of instanceIds currently affected by this effect. */
  getAffectedIds: (working: Map<string, WorkingCardState>) => string[];
  /** Apply this effect to `working` (mutates working entries). */
  apply: (working: Map<string, WorkingCardState>, recordLog: boolean) => void;
}

const LAYER_PHASED_OUT_RE = /phased_out/i;

/** Check if a permanent is currently phased out (CR 702.26), compatible with `sba.ts` / `mechanics.ts` internal tags. */
function checkPhasedOut(instance: CardInstance): boolean {
  const extended = instance as CardInstance & { phasedOut?: boolean };
  if (extended.phasedOut === true) return true;
  if (instance.counters) {
    if ((instance.counters['__phased_out'] ?? 0) > 0) return true;
    if ((instance.counters['phased_out'] ?? 0) > 0) return true;
  }
  const notes = instance.notes;
  if (
    typeof notes === 'string' &&
    notes.length > 0 &&
    (notes.indexOf('p') !== -1 || notes.indexOf('P') !== -1) &&
    LAYER_PHASED_OUT_RE.test(notes)
  ) {
    const tokens = notes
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
  const faceIdx = !isSplitLayout ? (instance.activeFaceIndex ?? 0) : -1;
  let effectiveTypeLine = card.typeLine;
  if (!isSplitLayout && card.typeLine.includes('//')) {
    const typeParts = card.typeLine.split(/\s*\/\/\s*/);
    if (typeParts[faceIdx]) effectiveTypeLine = typeParts[faceIdx];
  }
  let effectiveName = card.name;
  if (!isSplitLayout && card.name.includes('//')) {
    const nameParts = card.name.split(/\s*\/\/\s*/);
    if (nameParts[faceIdx]) effectiveName = nameParts[faceIdx];
  }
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

interface CachedParsedTypeLine extends ParsedTypeLine {
  canonicalTypeLine: string;
}

const parsedTypeLineCache = new Map<string, CachedParsedTypeLine>();

function parseTypeLineCached(typeLine: string): CachedParsedTypeLine {
  const hit = parsedTypeLineCache.get(typeLine);
  if (hit) return hit;

  // Always parse a single face; strip any secondary DFC/MDFC/Split face after "//"
  const slashIdx = typeLine.indexOf('//');
  const primaryFace = (slashIdx >= 0 ? typeLine.slice(0, slashIdx) : typeLine).trim();
  const parts = primaryFace.split(/\s+[—–-]\s+/);
  const left = (parts[0] ?? '').trim();
  const right = (parts[1] ?? '').trim();

  const supertypes: string[] = [];
  const cardTypes: string[] = [];
  let isTokenPrefix = false;

  for (const rawWord of left.split(/\s+/)) {
    if (!rawWord || rawWord === '//') continue;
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
    const replaced = right.includes('Time') || right.includes('time')
      ? right.replace(/\bTime\s+Lord\b/gi, 'Time_Lord')
      : right;
    for (const rawSub of replaced.split(/\s+/)) {
      if (!rawSub) continue;
      const sub = rawSub === 'Time_Lord' ? 'Time Lord' : rawSub;
      if (!subtypes.includes(sub)) subtypes.push(sub);
    }
  }

  const canonicalTypeLine = buildTypeLine(isTokenPrefix, supertypes, cardTypes, subtypes);
  const entry: CachedParsedTypeLine = {
    isTokenPrefix,
    supertypes,
    cardTypes,
    subtypes,
    canonicalTypeLine,
  };
  if (parsedTypeLineCache.size > 4096) parsedTypeLineCache.clear();
  parsedTypeLineCache.set(typeLine, entry);
  return entry;
}

function parseTypeLine(typeLine: string): ParsedTypeLine {
  const c = parseTypeLineCached(typeLine);
  return {
    isTokenPrefix: c.isTokenPrefix,
    supertypes: c.supertypes.slice(),
    cardTypes: c.cardTypes.slice(),
    subtypes: c.subtypes.slice(),
  };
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

const EMPTY_STAR_STAT: StarStatSpec = { hasStar: false, offset: 0, fixedValue: null };
const starStatCache = new Map<string, StarStatSpec>();

function parseStarStat(raw: string | undefined): StarStatSpec {
  if (raw === undefined || raw === '') {
    return EMPTY_STAR_STAT;
  }
  const cached = starStatCache.get(raw);
  if (cached) return cached;

  const s = raw.trim();
  let spec: StarStatSpec;
  if (s === '') {
    spec = EMPTY_STAR_STAT;
  } else if (s === '*') {
    spec = { hasStar: true, offset: 0, fixedValue: null };
  } else {
    const plusStarLeft = s.match(/^([+-]?\d+)\s*\+\s*\*$/);
    if (plusStarLeft) {
      spec = { hasStar: true, offset: parseInt(plusStarLeft[1], 10), fixedValue: null };
    } else {
      const plusStarRight = s.match(/^\*\s*([+-])\s*(\d+)$/);
      if (plusStarRight) {
        const val = parseInt(plusStarRight[2], 10);
        spec = {
          hasStar: true,
          offset: plusStarRight[1] === '-' ? -val : val,
          fixedValue: null,
        };
      } else {
        const num = parseInt(s, 10);
        spec = !Number.isNaN(num)
          ? { hasStar: false, offset: 0, fixedValue: num }
          : { hasStar: false, offset: 0, fixedValue: 0 };
      }
    }
  }
  if (starStatCache.size > 256) starStatCache.clear();
  starStatCache.set(raw, spec);
  return spec;
}

const noteTagRegexCache = new Map<string, RegExp>();

function getStringNoteTag(notes: string | undefined, tag: string): string | undefined {
  if (!notes) return undefined;
  const prefix = `${tag}:`;
  if (!notes.includes(prefix)) return undefined;
  for (const part of notes.split(' | ')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length);
    }
  }
  return undefined;
}

function getNumericNoteTag(notes: string | undefined, tag: string): number | undefined {
  if (!notes) return undefined;
  const tagLower = tag.toLowerCase();
  if (!notes.toLowerCase().includes(tagLower)) return undefined;
  let regex = noteTagRegexCache.get(tag);
  if (!regex) {
    regex = new RegExp(`(?:^|[|;,\\s])${tag}[:=](-?\\d+)(?:$|[|;,\\s])`, 'i');
    if (noteTagRegexCache.size > 256) noteTagRegexCache.clear();
    noteTagRegexCache.set(tag, regex);
  }
  const m = notes.match(regex);
  if (!m) return undefined;
  const parsed = parseInt(m[1], 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function getPermanentTimestamp(instance: CardInstance, bfIndex: number): LayerTimestamp {
  const noteTs = getNumericNoteTag(instance.notes, '__timestamp');
  if (noteTs !== undefined) {
    return { turn: noteTs, order: bfIndex, subOrder: bfIndex };
  }
  if (instance.counters?.['__timestamp'] !== undefined) {
    return { turn: instance.counters['__timestamp'], order: bfIndex, subOrder: bfIndex };
  }
  const etbSeq = getNumericNoteTag(instance.notes, '__etb_seq');
  // CR 613.7d: An Aura or Equipment receives a new timestamp when it becomes attached
  if (instance.attachedTo) {
    const noteAttachedTurn = getNumericNoteTag(instance.notes, '__attached_turn');
    if (noteAttachedTurn !== undefined) {
      return {
        turn: noteAttachedTurn,
        order: getNumericNoteTag(instance.notes, '__attached_seq') ?? etbSeq ?? bfIndex,
        subOrder: bfIndex,
      };
    }
    if (instance.counters?.['__attached_turn'] !== undefined) {
      return {
        turn: instance.counters['__attached_turn'],
        order: instance.counters['__attached_seq'] ?? etbSeq ?? bfIndex,
        subOrder: bfIndex,
      };
    }
  }
  if (etbSeq !== undefined) {
    return {
      turn: instance.enteredBattlefieldTurn ?? 0,
      order: etbSeq,
      subOrder: bfIndex,
    };
  }
  return {
    turn: instance.enteredBattlefieldTurn ?? 0,
    order: bfIndex,
    subOrder: bfIndex,
  };
}

function compareTimestamps(a: LayerTimestamp, b: LayerTimestamp): number {
  if (a.turn !== b.turn) return a.turn - b.turn;
  if (a.order !== b.order) return a.order - b.order;
  return (a.subOrder ?? 0) - (b.subOrder ?? 0);
}

function addUnique<T>(arr: T[], item: T): void {
  if (!arr.includes(item)) arr.push(item);
}

function sortManaColors(colors: ManaColor[], includeColorless: boolean): ManaColor[] {
  const len = colors.length;
  if (len === 0) return [];
  if (len === 1) {
    const c = colors[0];
    if (includeColorless) {
      return c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G' || c === 'C' ? [c] : [];
    }
    return c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G' ? [c] : [];
  }
  const order = includeColorless ? MANA_ORDER : WUBRG_ORDER;
  const out: ManaColor[] = [];
  for (let i = 0; i < order.length; i++) {
    const c = order[i];
    if (colors.includes(c)) out.push(c);
  }
  return out;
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
      layerGrantedMana: [...w.layerGrantedMana],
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

    // Fast path: if NO remaining effect can remove abilities or alter affected sets (e.g. pure Layer 6 keyword/mana grants),
    // zero CR 613.8 dependencies can exist between them — apply all in exact timestamp order with zero cloning!
    let hasDepCapableEffect = false;
    for (let i = 0; i < remaining.length; i++) {
      if (remaining[i].canCauseDependency) {
        hasDepCapableEffect = true;
        break;
      }
    }
    if (!hasDepCapableEffect) {
      for (let i = 0; i < remaining.length; i++) {
        const eff = remaining[i];
        if (eff.requiresSourceAbilities) {
          const src = working.get(eff.sourceInstanceId);
          if (!src || src.abilitiesRemoved) continue;
        }
        eff.apply(working, true);
      }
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
      if (!b.canCauseDependency) continue;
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

/** Pure Layer-safe devotion counter (counts `{C}` and hybrid/phyrexian pips across face-up phased-in battlefield permanents). */
function computeLayerDevotion(state: GameState, playerId: string, color: ManaColor): number {
  let total = 0;
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || checkPhasedOut(inst) || inst.faceDown || inst.controllerId !== playerId) continue;
    const raw =
      (inst.activeFaceIndex !== undefined ? inst.card.cardFaces?.[inst.activeFaceIndex]?.manaCost : undefined) ??
      inst.card.manaCost ??
      '';
    const frontRaw = raw.includes(' // ') ? raw.split(' // ')[0] : raw;
    const tokenRe = /\{([^}]+)\}/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(frontRaw)) !== null) {
      const sym = m[1].trim().toUpperCase();
      if (sym === color || (sym.includes('/') && sym.split('/').includes(color))) {
        total += 1;
      }
    }
  }
  return total;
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
    if (!src || src.phasedOut) continue;

    // Enduring Glimmer cycle: returned to battlefield as an enchantment (not a creature) — Layer 4 type removal
    if (
      getStringNoteTag(src.instance.notes, '__not_a_creature') === '1' ||
      getStringNoteTag(src.instance.notes, '__enduring_noncreature_enchantment') === '1'
    ) {
      effects.push({
        id: `L4_not_a_creature_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: "It's an enchantment (not a creature).",
        timestamp: src.timestamp,
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.cardTypes = w.cardTypes.filter((t) => t !== 'Creature');
          addUnique(w.cardTypes, 'Enchantment');
          const enchSubtypes = new Set(['Aura', 'Saga', 'Shrine', 'Class', 'Case', 'Room', 'Background', 'Curse', 'Role']);
          w.subtypes = w.subtypes.filter((s) => enchSubtypes.has(s));
          w.canonicalTypeLine = null;
          w.layer4StrippedCreature = true;
          w.power = null;
          w.toughness = null;
          w.basePower = null;
          w.baseToughness = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: "Is an Enchantment (not a creature).",
              timestamp: src.timestamp,
            });
          }
        },
      });
    }

    // Per-permanent spell/effect Layer 4 overrides MUST run BEFORE `abilitiesRemoved`/`faceDown` early `continue`
    // so Polymorphist's Jest / Liquimetal Coating / Grave Betrayal / Storm of Souls apply even on face-down or ability-less permanents!
    const srcNotes = src.instance.notes ?? '';
    if (srcNotes.includes(`polymorphists_jest_turn:${state.turnNumber}`)) {
      effects.push({
        id: `L4_poly_jest_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: "Polymorphist's Jest",
        description: 'Becomes a blue Frog until end of turn.',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 1 },
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.subtypes = ['Frog'];
          addUnique(w.cardTypes, 'Creature');
          w.canonicalTypeLine = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: "Polymorphist's Jest",
              description: 'Becomes a Frog until end of turn.',
              timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 1 },
            });
          }
        },
      });
    }
    if (srcNotes.includes(`liquimetal_artifact_turn:${state.turnNumber}`)) {
      effects.push({
        id: `L4_liquimetal_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Liquimetal Coating',
        description: 'Becomes an artifact in addition to its other types until end of turn.',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 1 },
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addUnique(w.cardTypes, 'Artifact');
          w.canonicalTypeLine = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: 'Liquimetal Coating',
              description: 'Becomes an Artifact until end of turn.',
              timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 1 },
            });
          }
        },
      });
    }
    if (srcNotes.includes('__grave_betrayal_zombie:1') || srcNotes.includes('grave_betrayal_zombie:1')) {
      effects.push({
        id: `L4_grave_betrayal_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Grave Betrayal',
        description: 'Is a black Zombie in addition to its other colors and types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addUnique(w.subtypes, 'Zombie');
          w.canonicalTypeLine = null;
        },
      });
    }
    if (srcNotes.includes('__storm_of_souls_spirit:1') || srcNotes.includes('storm_of_souls_spirit:1')) {
      effects.push({
        id: `L4_storm_of_souls_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Storm of Souls',
        description: 'Is a Spirit in addition to its other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addUnique(w.subtypes, 'Spirit');
          w.canonicalTypeLine = null;
        },
      });
    }
    const ccL4Raw = getStringNoteTag(srcNotes, '__curious_colossus');
    if (ccL4Raw) {
      const ccParts = ccL4Raw.split(':');
      const ccTs: LayerTimestamp =
        ccParts.length >= 2 && !Number.isNaN(Number(ccParts[0])) && !Number.isNaN(Number(ccParts[1]))
          ? { turn: Number(ccParts[0]), order: Number(ccParts[1]) }
          : { turn: state.turnNumber, order: state.actionSequence };
      effects.push({
        id: `L4_curious_colossus_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Curious Colossus',
        description: 'Becomes a Coward in addition to its other types.',
        timestamp: ccTs,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addUnique(w.subtypes, 'Coward');
          w.canonicalTypeLine = null;
        },
      });
    }

    if (src.abilitiesRemoved || src.instance.faceDown) continue;

    const lowerName = src.activeName.trim().toLowerCase();

    // Rimefeather Owl: Permanents with ice counters on them are snow
    if (lowerName === 'rimefeather owl' || /permanents\s+with\s+ice\s+counters\s+on\s+them\s+are\s+snow/i.test(src.activeOracleText)) {
      effects.push({
        id: `L4_rimefeather_snow_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Permanents with ice counters on them are snow.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && (w.instance.counters['ice'] ?? 0) > 0);
          }),
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !((w.instance.counters['ice'] ?? 0) > 0)) continue;
            addUnique(w.supertypes, 'Snow');
            w.canonicalTypeLine = null;
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Becomes Snow (ice counter).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
    }

    // Swampbenders: Lands you control are Swamps in addition to their other types
    if (lowerName === 'swampbenders' || /lands\s+you\s+control\s+are\s+swamps\s+in\s+addition\s+to\s+their\s+other\s+types/i.test(src.activeOracleText)) {
      effects.push({
        id: `L4_swampbenders_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Lands you control are Swamps in addition to their other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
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
            addUnique(w.subtypes, 'Swamp');
            w.canonicalTypeLine = null;
            addUnique(w.producedMana, 'B');
            addUnique(w.layerGrantedMana, 'B');
            w.producedManaDirty = true;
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
    }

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
        canCauseDependency: true,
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
            w.canonicalTypeLine = null;
            // CR 305.7: Setting a land's subtype to a basic land type removes rules text abilities
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = ['R'];
            w.layerGrantedMana = [];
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
        canCauseDependency: true,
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
            w.canonicalTypeLine = null;
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = ['U'];
            w.layerGrantedMana = [];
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

    // Multiversal Passage (and lands with ETB `chosen_land_type` "This land is the chosen type."):
    // Apply the chosen basic land subtype in CR 613 Layer 4 so Cabal Coffers / Scourge of Fleets / Valakut / High Tide recognize it!
    const chosenLandRaw = getStringNoteTag(state.cards[bfId]?.notes, '__chosen_land_type');
    if (
      chosenLandRaw &&
      (lowerName === 'multiversal passage' ||
        /this\s+land\s+is\s+the\s+chosen\s+type/i.test(src.activeOracleText))
    ) {
      const capSubtype =
        chosenLandRaw.trim().charAt(0).toUpperCase() + chosenLandRaw.trim().slice(1).toLowerCase();
      const manaCol = BASIC_SUBTYPE_TO_MANA[capSubtype];
      if (BASIC_LAND_SUBTYPES.has(capSubtype) && manaCol) {
        effects.push({
          id: `L4_chosen_land_${bfId}`,
          layer: '4',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: `Is a ${capSubtype} (chosen basic land type).`,
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: (wMap) => {
            const w = wMap.get(bfId);
            return w && !w.phasedOut && isWorkingLand(w) ? [bfId] : [];
          },
          apply: (wMap, recordLog) => {
            const w = wMap.get(bfId);
            if (!w || w.phasedOut || !isWorkingLand(w)) return;
            addUnique(w.subtypes, capSubtype);
            w.canonicalTypeLine = null;
            addUnique(w.producedMana, manaCol);
            addUnique(w.layerGrantedMana, manaCol);
            w.producedManaDirty = true;
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: `Gains chosen basic land subtype ${capSubtype} ({T}: Add {${manaCol}}).`,
                timestamp: src.timestamp,
              });
            }
          },
        });
      }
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
        // Pure additive basic land subtype granter: never removes abilities, never changes cardTypes or basic status.
        canCauseDependency: false,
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
            w.canonicalTypeLine = null;
            addUnique(w.producedMana, 'B');
            addUnique(w.layerGrantedMana, 'B');
            w.producedManaDirty = true;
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
        // Pure additive basic land subtype granter: never removes abilities, never changes cardTypes or basic status.
        canCauseDependency: false,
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
            w.canonicalTypeLine = null;
            addUnique(w.producedMana, 'G');
            addUnique(w.layerGrantedMana, 'G');
            w.producedManaDirty = true;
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
        // Pure additive basic land subtype granter: never removes abilities, never changes cardTypes or basic status.
        canCauseDependency: false,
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
              addUnique(w.layerGrantedMana, BASIC_SUBTYPE_TO_MANA[basicSub]);
            }
            w.canonicalTypeLine = null;
            w.producedManaDirty = true;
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
        canCauseDependency: true,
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
            w.canonicalTypeLine = null;
            addUnique(w.producedMana, 'G');
            addUnique(w.layerGrantedMana, 'G');
            w.producedManaDirty = true;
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
        canCauseDependency: true,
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
            w.canonicalTypeLine = null;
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

    // Ragost, Deft Gastronaut (Layer 4): Artifacts you control are Foods in addition to their other types
    if (lowerName === 'ragost, deft gastronaut') {
      effects.push({
        id: `L4_ragost_foods_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Artifacts you control are Foods in addition to their other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w && !w.phasedOut && w.instance.controllerId === src.instance.controllerId && w.cardTypes.includes('Artifact')
            );
          }),
        apply: (wMap) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || w.instance.controllerId !== src.instance.controllerId) continue;
            if (!w.cardTypes.includes('Artifact')) continue;
            addUnique(w.subtypes, 'Food');
            w.canonicalTypeLine = null;
          }
        },
      });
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
        canCauseDependency: true,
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
            w.canonicalTypeLine = null;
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

    // Darksteel Mutation (Layer 4): Enchanted creature is an Insect artifact creature (loses other card types & creature types)
    if (lowerName === 'darksteel mutation' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_darksteel_mutation_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature is an Insect artifact creature.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
        getAffectedIds: (wMap) => (wMap.has(hostId) ? [hostId] : []),
        apply: (wMap, recordLog) => {
          const w = wMap.get(hostId);
          if (!w || w.phasedOut) return;
          w.cardTypes = ['Artifact', 'Creature'];
          w.subtypes = ['Insect'];
          w.canonicalTypeLine = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes an Insect Artifact Creature.',
              timestamp: src.timestamp,
            });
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
        canCauseDependency: true,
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
          h.canonicalTypeLine = null;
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

    // Oko, Thief of Crowns (+1 indefinite Layer 4): Becomes a green Elk creature (loses other card/creature types)
    if (getStringNoteTag(src.instance.notes, '__oko_elk') === '1') {
      const elkTurn = getNumericNoteTag(src.instance.notes, '__oko_elk_turn') ?? src.timestamp.turn;
      const elkSeq = getNumericNoteTag(src.instance.notes, '__oko_elk_seq') ?? src.timestamp.order;
      const elkTs: LayerTimestamp = { turn: elkTurn, order: elkSeq, subOrder: src.bfIndex };
      effects.push({
        id: `L4_oko_elk_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Oko, Thief of Crowns',
        description: 'Becomes an Elk creature.',
        timestamp: elkTs,
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.cardTypes = ['Creature'];
          w.subtypes = ['Elk'];
          w.canonicalTypeLine = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: 'Oko, Thief of Crowns',
              description: 'Becomes an Elk creature.',
              timestamp: elkTs,
            });
          }
        },
      });
    }

    // Minas Morgul, Dark Fortress (Layer 4): While creature has a shadow counter, it is a Wraith in addition to its other types
    if (
      (src.instance.counters['shadow'] ?? 0) > 0 &&
      getStringNoteTag(src.instance.notes, '__minas_morgul_wraith') === '1'
    ) {
      effects.push({
        id: `L4_minas_morgul_wraith_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Minas Morgul, Dark Fortress',
        description: 'Is a Wraith in addition to its other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addUnique(w.subtypes, 'Wraith');
          w.canonicalTypeLine = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: 'Minas Morgul, Dark Fortress',
              description: 'Gains subtype Wraith.',
              timestamp: src.timestamp,
            });
          }
        },
      });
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
        canCauseDependency: true,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield') return;
          h.cardTypes = ['Creature'];
          h.subtypes = ['Elk'];
          h.canonicalTypeLine = null;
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

    // Song of the Dryads / Imprisoned in the Moon (Layer 4 + CR 305.7):
    // Enchanted permanent becomes a colorless Land (Forest for Song of the Dryads) and loses all other card types & abilities.
    if ((lowerName === 'song of the dryads' || lowerName === 'imprisoned in the moon') && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      const isSong = lowerName === 'song of the dryads';
      effects.push({
        id: `L4_${isSong ? 'song_dryads' : 'imprisoned_moon'}_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: isSong
          ? 'Enchanted permanent is a colorless Forest land and loses all other card types and abilities.'
          : 'Enchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
        getAffectedIds: (wMap) => {
          const host = wMap.get(hostId);
          return host && !host.phasedOut && host.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const w = wMap.get(hostId);
          if (!w || w.phasedOut || w.instance.zone !== 'battlefield') return;
          w.cardTypes = ['Land'];
          w.subtypes = isSong ? ['Forest'] : [];
          w.canonicalTypeLine = null;
          w.colors = [];
          w.abilitiesRemoved = true;
          w.layer4StrippedCreature = true;
          w.keywords.clear();
          w.producedMana = isSong ? ['G'] : ['C'];
          w.layerGrantedMana = isSong ? ['G'] : ['C'];
          w.producedManaDirty = true;
          w.power = null;
          w.toughness = null;
          w.basePower = null;
          w.baseToughness = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: isSong
                ? 'Becomes a colorless Forest land (loses creature type and abilities).'
                : 'Becomes a colorless land (loses creature type and abilities).',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }
    // Unable to Scream (Layer 4): Enchanted creature is a Toy artifact creature in addition to its other types
    if (lowerName === 'unable to scream' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_unable_to_scream_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature is a Toy artifact creature in addition to its other types.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield') return;
          addUnique(h.cardTypes, 'Artifact');
          addUnique(h.cardTypes, 'Creature');
          addUnique(h.subtypes, 'Toy');
          h.canonicalTypeLine = null;
          if (recordLog) {
            h.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes a Toy Artifact Creature in addition to its other types.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // On Serra's Wings (Layer 4): Enchanted creature is legendary
    if (lowerName === "on serra's wings" && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_on_serras_wings_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature is legendary.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && h.instance.zone === 'battlefield' ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || h.instance.zone !== 'battlefield') return;
          addUnique(h.supertypes, 'Legendary');
          h.canonicalTypeLine = null;
          if (recordLog) {
            h.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes Legendary.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Luxior, Giada's Gift (Layer 4): Equipped planeswalker isn't a planeswalker and is a creature in addition to its other types.
    if (lowerName === "luxior, giada's gift" && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_luxior_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: "Equipped planeswalker isn't a planeswalker and is a creature in addition to its other types.",
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const host = wMap.get(hostId);
          return host && !host.phasedOut && isWorkingPlaneswalker(host) ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const host = wMap.get(hostId);
          if (!host || host.phasedOut || !isWorkingPlaneswalker(host)) return;
          host.cardTypes = host.cardTypes.filter((t) => t !== 'Planeswalker');
          addUnique(host.cardTypes, 'Creature');
          host.canonicalTypeLine = null;
          if (recordLog) {
            host.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: "Isn't a planeswalker and becomes a Creature.",
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Honest Work (Layer 4): Enchanted creature is a Citizen (loses all other creature types)
    if (lowerName === 'honest work' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L4_honest_work_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature is a Citizen.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => (wMap.has(hostId) ? [hostId] : []),
        apply: (wMap, recordLog) => {
          const w = wMap.get(hostId);
          if (!w || w.phasedOut) return;
          w.subtypes = ['Citizen'];
          w.canonicalTypeLine = null;
          if (recordLog) {
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Becomes a Citizen.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // The Warring Triad: "As long as there are fewer than eight cards in your graveyard, The Warring Triad isn't a creature."
    if (lowerName === 'the warring triad') {
      const gyLen = (state.zones.graveyards[src.instance.controllerId] ?? []).length;
      if (gyLen < 8) {
        effects.push({
          id: `L4_warring_triad_${bfId}`,
          layer: '4',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: 'Not a creature while fewer than 8 cards in graveyard.',
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const w = wMap.get(bfId);
            if (!w || w.phasedOut) return;
            w.cardTypes = w.cardTypes.filter((t) => t !== 'Creature');
            w.canonicalTypeLine = null;
            w.layer4StrippedCreature = true;
            if (recordLog) {
              w.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Not a creature (< 8 cards in graveyard).',
                timestamp: src.timestamp,
              });
            }
          },
        });
      }
      continue;
    }

    // Heliod, Sun-Crowned (and Theros mono-white God devotion < 5): "As long as your devotion to white is less than five, Heliod isn't a creature."
    if (lowerName === 'heliod, sun-crowned') {
      const devW = computeLayerDevotion(state, src.instance.controllerId, 'W');
      if (devW < 5) {
        effects.push({
          id: `L4_heliod_devotion_${bfId}`,
          layer: '4',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: `Not a creature while devotion to white (${devW}) is less than 5.`,
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap) => {
            const w = wMap.get(bfId);
            if (!w || w.phasedOut) return;
            w.cardTypes = w.cardTypes.filter((t) => t !== 'Creature');
            w.canonicalTypeLine = null;
            w.layer4StrippedCreature = true;
          },
        });
      }
      continue;
    }

    // Don Andres, the Renegade (Layer 4): Each creature you control but don't own is a Pirate in addition to its other types.
    if (lowerName === 'don andres, the renegade') {
      effects.push({
        id: `L4_don_andres_pirate_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: "Each creature you control but don't own is a Pirate in addition to its other types.",
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                isWorkingCreature(w) &&
                w.instance.controllerId === src.instance.controllerId &&
                w.instance.ownerId !== src.instance.controllerId
            );
          }),
        apply: (wMap) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              !isWorkingCreature(w) ||
              w.instance.controllerId !== src.instance.controllerId ||
              w.instance.ownerId === src.instance.controllerId
            ) {
              continue;
            }
            addUnique(w.subtypes, 'Pirate');
            w.canonicalTypeLine = null;
          }
        },
      });
      continue;
    }
  }

  // Instance-local Layer 4 effects: Enduring Vitality returned as Enchantment-only, Beorn's Bear subtype grant, animated creature lands
  let animLandL4Re: RegExp | null = null;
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
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          t.cardTypes = ['Enchantment'];
          t.subtypes = [];
          t.layer4StrippedCreature = true;
          t.power = null;
          t.toughness = null;
          t.basePower = null;
          t.baseToughness = null;
          t.canonicalTypeLine = null;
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

    const bearTagMatch = notes.match(/__added_subtype_bear:([^|\s]+)/);
    if (bearTagMatch) {
      const rawBearVal = bearTagMatch[1];
      let bearTs: LayerTimestamp = w.timestamp;
      const tsParts = rawBearVal.split(':');
      if (tsParts.length >= 2) {
        const bTurn = parseInt(tsParts[0], 10);
        const bOrder = parseInt(tsParts[1], 10);
        if (!Number.isNaN(bTurn) && !Number.isNaN(bOrder)) {
          // +0.5 places Beorn's resolution strictly AFTER Auras attached at <= bOrder,
          // and strictly BEFORE Auras cast/attached at any later actionSequence (> bOrder) on the same turn (CR 613.7b/d)!
          bearTs = { turn: bTurn, order: bOrder + 0.5 };
        }
      } else {
        // Fallback for legacy `__added_subtype_bear:1` tag: timestamp AFTER current battlefield permanents
        bearTs = { turn: state.turnNumber, order: Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 1 };
      }
      effects.push({
        id: `L4_beorn_bear_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Beorn the Fierce',
        description: 'Becomes a Bear in addition to its other types.',
        timestamp: bearTs,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          addUnique(t.subtypes, 'Bear');
          t.canonicalTypeLine = null;
          if (recordLog) {
            t.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: 'Beorn the Fierce',
              description: 'Gains Bear creature type.',
              timestamp: bearTs,
            });
          }
        },
      });
    }

    const animMatch = notes.includes('__animated_land_eot:')
      ? notes.match(
          (animLandL4Re ??= new RegExp(
            `__animated_land_eot:${state.turnNumber}:(\\d+)/(\\d+):([WUBRGC]):([A-Za-z]+)`
          ))
        )
      : null;
    if (animMatch) {
      const animSub = animMatch[4];
      effects.push({
        id: `L4_anim_land_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: `Becomes a ${animSub} creature until end of turn (still a land).`,
        timestamp: {
          turn: state.turnNumber,
          order: Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 1,
        },
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          addUnique(t.cardTypes, 'Creature');
          addUnique(t.subtypes, animSub);
          t.canonicalTypeLine = null;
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

    // Turn-scoped EOT artifact/permanent animation (e.g. Tough Cookie / Firdoch Core -> 4/4 artifact creature until EOT)
    if (notes.includes('__animated_creature_turn:')) {
      const animCreaMatch = notes.match(
        new RegExp(`__animated_creature_turn:${state.turnNumber}(?::(\\d+)/(\\d+))?(?:@(\\d+))?(?:\\s*\\||$)`)
      );
      if (animCreaMatch) {
        const pDisp = animCreaMatch[1] ?? '4';
        const tDisp = animCreaMatch[2] ?? '4';
        const animSeq = animCreaMatch[3]
          ? parseInt(animCreaMatch[3], 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 1;
        const animTs: LayerTimestamp = { turn: state.turnNumber, order: animSeq, subOrder: w.bfIndex };
        effects.push({
          id: `L4_anim_crea_${bfId}`,
          layer: '4',
          sourceInstanceId: bfId,
          sourceName: w.activeName,
          description: `Becomes a ${pDisp}/${tDisp} Creature until end of turn.`,
          timestamp: animTs,
          requiresSourceAbilities: false,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const t = wMap.get(bfId);
            if (!t) return;
            addUnique(t.cardTypes, 'Creature');
            t.layer4StrippedCreature = false;
            t.canonicalTypeLine = null;
            if (recordLog) {
              t.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: t.activeName,
                description: `Animated as Creature until EOT.`,
                timestamp: animTs,
              });
            }
          },
        });
      }
    }

    // Druid Class Level 3 (Layer 4): Animated land becomes a Creature (still a Land).
    if (notes.includes('__pt_equals_own_lands:1')) {
      effects.push({
        id: `L4_druid_class_l3_${bfId}`,
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: 'Becomes a Creature in addition to its other types (Druid Class Level 3).',
        timestamp: w.timestamp,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t) return;
          addUnique(t.cardTypes, 'Creature');
          t.canonicalTypeLine = null;
          if (recordLog) {
            t.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: 'Druid Class',
              description: 'Animated as a Creature (still a Land).',
              timestamp: w.timestamp,
            });
          }
        },
      });
    }

    // Weeping Angel (Layer 4): Whenever an opponent casts a creature spell, isn't a creature until end of turn (CR 613.7 exact timestamp!).
    const waRaw = getStringNoteTag(notes, '__weeping_angel_not_creature_eot');
    if (waRaw) {
      const [waTurnStr, waSeqStr] = waRaw.split('@');
      if (waTurnStr === String(state.turnNumber)) {
        const waSeq = waSeqStr
          ? parseInt(waSeqStr, 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 2;
        const waTs: LayerTimestamp = { turn: state.turnNumber, order: waSeq, subOrder: w.bfIndex };
        effects.push({
          id: `L4_weeping_angel_${bfId}`,
          layer: '4',
          sourceInstanceId: bfId,
          sourceName: w.activeName,
          description: "Isn't a creature until end of turn (Weeping Angel).",
          timestamp: waTs,
          requiresSourceAbilities: false,
          canCauseDependency: true,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const t = wMap.get(bfId);
            if (!t) return;
            t.cardTypes = t.cardTypes.filter((ct) => ct !== 'Creature');
            t.layer4StrippedCreature = true;
            t.canonicalTypeLine = null;
            if (recordLog) {
              t.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: 'Weeping Angel',
                description: "Isn't a creature until end of turn.",
                timestamp: waTs,
              });
            }
          },
        });
      }
    }

    // Shadow Puppeteers (Layer 4): Becomes a Dragon in addition to its other types until end of turn (CR 613.7 exact timestamp!).
    const sdRaw = getStringNoteTag(notes, '__shadow_dragon_eot');
    if (sdRaw) {
      const [sdTurnStr, sdSeqStr] = sdRaw.split('@');
      if (sdTurnStr === String(state.turnNumber)) {
        const sdSeq = sdSeqStr
          ? parseInt(sdSeqStr, 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 1;
        const sdTs: LayerTimestamp = { turn: state.turnNumber, order: sdSeq, subOrder: w.bfIndex };
        effects.push({
          id: `L4_shadow_puppeteers_dragon_${bfId}`,
          layer: '4',
          sourceInstanceId: bfId,
          sourceName: 'Shadow Puppeteers',
          description: 'Becomes a Dragon in addition to its other types until end of turn.',
          timestamp: sdTs,
          requiresSourceAbilities: false,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const t = wMap.get(bfId);
            if (!t) return;
            addUnique(t.subtypes, 'Dragon');
            t.canonicalTypeLine = null;
            if (recordLog) {
              t.appliedEffects.push({
                layer: '4',
                sourceInstanceId: bfId,
                sourceName: 'Shadow Puppeteers',
                description: 'Gains creature type Dragon until end of turn.',
                timestamp: sdTs,
              });
            }
          },
        });
      }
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
    kind:
      | 'mycosynth_lattice'
      | 'kenriths_transformation'
      | 'song_of_the_dryads'
      | 'oko_elk'
      | 'color_override_eot'
      | 'shadow_dragon_eot';
    ts?: LayerTimestamp;
    overrideColors?: ManaColor[];
  }> = [];

  let colorOverrideL5Re: RegExp | null = null;
  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut) continue;
    const notes = src.instance.notes;
    if (notes) {
      if (getStringNoteTag(notes, '__oko_elk') === '1') {
        const elkTurn = getNumericNoteTag(notes, '__oko_elk_turn') ?? src.timestamp.turn;
        const elkSeq = getNumericNoteTag(notes, '__oko_elk_seq') ?? src.timestamp.order;
        colorChangers.push({
          src,
          kind: 'oko_elk',
          ts: { turn: elkTurn, order: elkSeq, subOrder: src.bfIndex },
        });
      }
      if (notes.includes('color_override_eot:')) {
        const colorMatch = notes.match(
          (colorOverrideL5Re ??= new RegExp(`color_override_eot:([WUBRG,]+)[@:]${state.turnNumber}(?:@(\\d+))?(?:\\s*\\||$)`))
        );
        if (colorMatch) {
          const parsedCols = colorMatch[1]
            .split(',')
            .map((c) => c.trim())
            .filter((c): c is ManaColor => c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G');
          if (parsedCols.length > 0) {
            const cSeq = colorMatch[2] ? parseInt(colorMatch[2], 10) : state.actionSequence;
            colorChangers.push({
              src,
              kind: 'color_override_eot',
              ts: { turn: state.turnNumber, order: cSeq, subOrder: src.bfIndex },
              overrideColors: sortManaColors(parsedCols, false),
            });
          }
        }
      }
      const sdColRaw = getStringNoteTag(notes, '__shadow_dragon_eot');
      if (sdColRaw) {
        const [sdTurnStr, sdSeqStr] = sdColRaw.split('@');
        if (sdTurnStr === String(state.turnNumber)) {
          const sdSeq = sdSeqStr ? parseInt(sdSeqStr, 10) : state.actionSequence + 1;
          colorChangers.push({
            src,
            kind: 'shadow_dragon_eot',
            ts: { turn: state.turnNumber, order: sdSeq, subOrder: src.bfIndex },
          });
        }
      }
    }
    if (src.abilitiesRemoved || src.instance.faceDown) continue;
    const low = src.activeName.trim().toLowerCase();
    if (low === 'mycosynth lattice') {
      colorChangers.push({ src, kind: 'mycosynth_lattice' });
    } else if (low === "kenrith's transformation" && src.instance.attachedTo) {
      colorChangers.push({ src, kind: 'kenriths_transformation' });
    } else if (low === 'song of the dryads' && src.instance.attachedTo) {
      colorChangers.push({ src, kind: 'song_of_the_dryads' });
    }
  }

  colorChangers.sort((a, b) => compareTimestamps(a.ts ?? a.src.timestamp, b.ts ?? b.src.timestamp));

  for (const eff of colorChangers) {
    if (eff.kind === 'oko_elk') {
      eff.src.colors = ['G'];
      eff.src.appliedEffects.push({
        layer: '5',
        sourceInstanceId: eff.src.instance.instanceId,
        sourceName: 'Oko, Thief of Crowns',
        description: 'Becomes green.',
        timestamp: eff.ts ?? eff.src.timestamp,
      });
      continue;
    }
    if (eff.kind === 'color_override_eot' && eff.overrideColors) {
      eff.src.colors = eff.overrideColors.slice();
      eff.src.appliedEffects.push({
        layer: '5',
        sourceInstanceId: eff.src.instance.instanceId,
        sourceName: 'Color override',
        description: `Becomes ${eff.overrideColors.join('/')} until end of turn.`,
        timestamp: eff.ts ?? eff.src.timestamp,
      });
      continue;
    }
    if (eff.kind === 'shadow_dragon_eot') {
      addUnique(eff.src.colors, 'R');
      eff.src.appliedEffects.push({
        layer: '5',
        sourceInstanceId: eff.src.instance.instanceId,
        sourceName: 'Shadow Puppeteers',
        description: 'Becomes red in addition to its other colors until end of turn.',
        timestamp: eff.ts ?? eff.src.timestamp,
      });
      continue;
    }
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

  // Animated creature lands color, Imprisoned in the Moon (colorless), Polymorphist's Jest (blue),
  // and Grave Betrayal (black) — single O(B) pass!
  const polyJestTag = `polymorphists_jest_turn:${state.turnNumber}`;
  let animLandL5Re: RegExp | null = null;
  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut) continue;
    if (
      !src.abilitiesRemoved &&
      !src.instance.faceDown &&
      src.instance.attachedTo &&
      src.activeName.trim().toLowerCase() === 'imprisoned in the moon'
    ) {
      const host = working.get(src.instance.attachedTo);
      if (host && !host.phasedOut) {
        host.colors = [];
      }
    }
    const notes = src.instance.notes;
    if (!notes) continue;
    if (notes.includes('__animated_land_eot:')) {
      const animMatch = notes.match(
        (animLandL5Re ??= new RegExp(
          `__animated_land_eot:${state.turnNumber}:(\\d+)/(\\d+):([WUBRGC]):([A-Za-z]+)`
        ))
      );
      if (animMatch && animMatch[3] !== 'C') {
        src.colors = [animMatch[3] as ManaColor];
      }
    }
    if (notes.includes(polyJestTag)) {
      src.colors = ['U'];
    }
    if (notes.includes('grave_betrayal_zombie:1')) {
      addUnique(src.colors, 'B');
    }
  }
}

interface Layer6CompiledAnthem {
  eIdx: number;
  aIdx: number;
  scope: 'own_creatures' | 'other_own_creatures' | 'equipped_or_enchanted';
  keywords: string[];
}

interface Layer7cCompiledAnthem {
  scope: 'own_creatures' | 'other_own_creatures' | 'equipped_or_enchanted';
  powerMod: number;
  toughnessMod: number;
}

interface LayerCardStaticMeta {
  l6Anthems: readonly Layer6CompiledAnthem[];
  l7bBasePt: { scope: string; setP: number; setT: number } | null;
  l7cAnthems: readonly Layer7cCompiledAnthem[];
  l7cOppDebuff: { scope: string; pMod: number; tMod: number } | null;
  isAttachmentPtSwitcher: boolean;
}

interface CachedLayerCardFaces {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  cardFaces: CardData['cardFaces'];
  defaultFace: LayerCardStaticMeta | null;
  extraFaces?: Map<number, LayerCardStaticMeta>;
}

const EMPTY_L6_ANTHEMS: readonly Layer6CompiledAnthem[] = [];
const EMPTY_L7C_ANTHEMS: readonly Layer7cCompiledAnthem[] = [];
const EMPTY_LAYER_CARD_STATIC_META: LayerCardStaticMeta = {
  l6Anthems: EMPTY_L6_ANTHEMS,
  l7bBasePt: null,
  l7cAnthems: EMPTY_L7C_ANTHEMS,
  l7cOppDebuff: null,
  isAttachmentPtSwitcher: false,
};
const layerCardStaticMetaCache = new WeakMap<CardData, CachedLayerCardFaces>();

function buildLayerCardStaticMeta(w: WorkingCardState): LayerCardStaticMeta {
  const lowerName = w.activeName.trim().toLowerCase();
  const oracle = w.activeOracleText;
  let l6Anthems: Layer6CompiledAnthem[] | null = null;
  let l7cAnthems: Layer7cCompiledAnthem[] | null = null;
  let l7cOppDebuff: { scope: string; pMod: number; tMod: number } | null = null;

  if (!NAMED_LAYER_6_OR_7_SOURCES.has(lowerName)) {
    const faceIdx = w.instance.activeFaceIndex;
    const activeFace = faceIdx !== undefined ? w.instance.card.cardFaces?.[faceIdx] : undefined;
    const topCompiled = compileCard(w.instance.card);
    const topStaticEffects = topCompiled.effects.filter(
      (eff) => eff.timing === 'static' && effectBelongsToActiveFace(w.instance, eff, topCompiled.effects)
    );
    const activeStaticEffects =
      activeFace && activeFace.oracleText && topStaticEffects.length === 0
        ? compileCard({
            ...w.instance.card,
            name: activeFace.name,
            typeLine: activeFace.typeLine,
            oracleText: activeFace.oracleText,
            manaCost: activeFace.manaCost ?? w.instance.card.manaCost,
            power: activeFace.power,
            toughness: activeFace.toughness,
            colors: activeFace.colors ?? w.instance.card.colors,
          }).effects.filter((eff) => eff.timing === 'static')
        : topStaticEffects;
    let foundCompiledPt = false;
    for (let eIdx = 0; eIdx < activeStaticEffects.length; eIdx++) {
      const eff = activeStaticEffects[eIdx];
      for (let aIdx = 0; aIdx < eff.actions.length; aIdx++) {
        const act = eff.actions[aIdx];
        if (act.type !== 'static_anthem') continue;
        if (act.keywords && act.keywords.length > 0) {
          (l6Anthems ??= []).push({
            eIdx,
            aIdx,
            scope: act.scope,
            keywords: act.keywords.slice(),
          });
        }
        if (act.powerMod !== 0 || act.toughnessMod !== 0) {
          foundCompiledPt = true;
          (l7cAnthems ??= []).push({
            scope: act.scope,
            powerMod: act.powerMod,
            toughnessMod: act.toughnessMod,
          });
        }
      }
    }
    if (!foundCompiledPt && oracle && oracle.toLowerCase().includes(' get ')) {
      const oppMatch = oracle.match(
        /(?:^|\n)(all creatures|creatures your opponents control)\s+get\s+([+-]\d+)\/([+-]\d+)(?!\s+until\s+end\s+of\s+turn)/i
      );
      if (oppMatch) {
        l7cOppDebuff = {
          scope: oppMatch[1].toLowerCase(),
          pMod: parseInt(oppMatch[2], 10),
          tMod: parseInt(oppMatch[3], 10),
        };
      }
    }
  }

  let l7bBasePt: { scope: string; setP: number; setT: number } | null = null;
  if (oracle && oracle.toLowerCase().includes('base power and toughness')) {
    const basePtMatch = oracle.match(
      /(all creatures|other creatures|creatures you control|creatures your opponents control|equipped creature|enchanted creature)\s+(?:have|has)\s+base power and toughness\s+(\d+)\/(\d+)/i
    );
    if (basePtMatch) {
      l7bBasePt = {
        scope: basePtMatch[1].toLowerCase(),
        setP: parseInt(basePtMatch[2], 10),
        setT: parseInt(basePtMatch[3], 10),
      };
    }
  }

  const isAttachmentPtSwitcher = Boolean(
    oracle &&
      oracle.toLowerCase().includes('switch') &&
      /switch (?:enchanted|equipped) creature's power and toughness/i.test(oracle)
  );

  return {
    l6Anthems: l6Anthems ?? EMPTY_L6_ANTHEMS,
    l7bBasePt,
    l7cAnthems: l7cAnthems ?? EMPTY_L7C_ANTHEMS,
    l7cOppDebuff,
    isAttachmentPtSwitcher,
  };
}

function getLayerCardStaticMeta(w: WorkingCardState): LayerCardStaticMeta {
  // CR 708.2: Face-down battlefield permanents have NO abilities and must never read or poison the card WeakMap!
  if (w.instance.zone === 'battlefield' && w.instance.faceDown) {
    return EMPTY_LAYER_CARD_STATIC_META;
  }
  const card = w.instance.card;
  const faceIdx = w.instance.activeFaceIndex;
  let cached = layerCardStaticMetaCache.get(card);
  if (
    !cached ||
    cached.name !== card.name ||
    cached.typeLine !== card.typeLine ||
    cached.oracleText !== card.oracleText ||
    cached.cardFaces !== card.cardFaces
  ) {
    cached = {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      cardFaces: card.cardFaces,
      defaultFace: null,
    };
    layerCardStaticMetaCache.set(card, cached);
  }
  if (faceIdx === undefined) {
    if (!cached.defaultFace) {
      cached.defaultFace = buildLayerCardStaticMeta(w);
    }
    return cached.defaultFace;
  }
  let extra = cached.extraFaces;
  if (!extra) {
    extra = new Map<number, LayerCardStaticMeta>();
    cached.extraFaces = extra;
  }
  let faceMeta = extra.get(faceIdx);
  if (!faceMeta) {
    faceMeta = buildLayerCardStaticMeta(w);
    extra.set(faceIdx, faceMeta);
  }
  return faceMeta;
}

function parseColonTimestamp(
  segment: string | undefined,
  fallbackTurn: number,
  fallbackOrder: number
): LayerTimestamp {
  if (segment && segment.includes(':')) {
    const [tStr, sStr] = segment.split(':');
    const t = parseFloat(tStr);
    const s = parseFloat(sStr);
    if (!Number.isNaN(t) && !Number.isNaN(s)) return { turn: t, order: s };
  }
  return { turn: fallbackTurn, order: fallbackOrder };
}

function getElspethSunsChampionEmblemState(
  state: GameState,
  playerId: string
): { count: number; timestamps: LayerTimestamp[]; sourceInstanceId: string | null } {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated) {
    return { count: 0, timestamps: [], sourceInstanceId: null };
  }

  // Locate stable anchor (matching getStablePlayerTagAnchor: lexicographically smallest commander first)
  let anchor: CardInstance | null = null;
  let bestCmdId = '';
  for (let i = 0; i < player.commanders.length; i++) {
    const cid = player.commanders[i];
    const c = state.cards[cid];
    if (!c || c.isToken || c.ownerId !== playerId || !c.isCommander) continue;
    if (!anchor || cid < bestCmdId) {
      anchor = c;
      bestCmdId = cid;
    }
  }
  let tagRaw = anchor ? getStringNoteTag(anchor.notes, '__emblem_elspeth_suns_champion') : undefined;
  let tsRaw = anchor ? getStringNoteTag(anchor.notes, '__emblem_elspeth_suns_champion_ts') : undefined;
  if (tagRaw === undefined) {
    // Fallback scan for commanderless sandboxes where anchor is a non-commander card owned by playerId
    let bestCardId = '';
    for (const id in state.cards) {
      const c = state.cards[id];
      if (!c || c.ownerId !== playerId || !c.notes || !c.notes.includes('emblem_elspeth_suns_champion:')) continue;
      if (!bestCardId || id < bestCardId) {
        anchor = c;
        bestCardId = id;
        tagRaw = getStringNoteTag(c.notes, '__emblem_elspeth_suns_champion');
        tsRaw = getStringNoteTag(c.notes, '__emblem_elspeth_suns_champion_ts');
      }
    }
  }

  const parsedTagCount = tagRaw !== undefined ? parseInt(tagRaw, 10) : 0;
  const tagCount = Number.isFinite(parsedTagCount) && parsedTagCount > 0 ? parsedTagCount : 0;
  const emblemListCount =
    player.emblems?.filter((e) => e.id === 'emblem_elspeth_suns_champion').length ?? 0;
  const count = Math.max(tagCount, emblemListCount);
  if (count <= 0) {
    return { count: 0, timestamps: [], sourceInstanceId: null };
  }

  const timestamps: LayerTimestamp[] = [];
  if (tsRaw) {
    for (const part of tsRaw.split('/')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      timestamps.push(parseColonTimestamp(trimmed, 0, 0));
    }
  }
  while (timestamps.length < count) {
    timestamps.push(timestamps[timestamps.length - 1] ?? { turn: 0, order: 0 });
  }
  return { count, timestamps, sourceInstanceId: anchor?.instanceId ?? null };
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
    if (!src || src.phasedOut) continue;

    // Polymorphist's Jest (Layer 6): spell-created effect MUST run BEFORE `abilitiesRemoved`/`faceDown` early `continue`!
    if ((src.instance.notes ?? '').includes(`polymorphists_jest_turn:${state.turnNumber}`)) {
      effects.push({
        id: `L6_poly_jest_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: "Polymorphist's Jest",
        description: 'Loses all abilities until end of turn.',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 1 },
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.abilitiesRemoved = true;
          w.keywords.clear();
          w.producedMana = [];
          w.layerGrantedMana = [];
        },
      });
    }

    // Final Showdown / Azure Beastbinder / Curious Colossus (Layer 6): exact CR 613.7 creation timestamps!
    const l6Notes = src.instance.notes ?? '';
    const parseColonTs = (segment: string | undefined, fallbackTurn: number, fallbackOrder: number): LayerTimestamp => {
      if (segment && segment.includes(':')) {
        const [tStr, sStr] = segment.split(':');
        const t = parseFloat(tStr);
        const s = parseFloat(sStr);
        if (!Number.isNaN(t) && !Number.isNaN(s)) return { turn: t, order: s };
      }
      return { turn: fallbackTurn, order: fallbackOrder };
    };
    const abEotRaw = getStringNoteTag(l6Notes, '__abilities_removed_eot');
    if (abEotRaw) {
      const abEotTurn = Number(abEotRaw.split(':')[0]);
      if (abEotTurn === state.turnNumber) {
        effects.push({
          id: `L6_f2_final_showdown_remove_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: 'Final Showdown',
          description: 'Loses all abilities until end of turn.',
          timestamp: parseColonTs(abEotRaw, state.turnNumber, state.actionSequence),
          requiresSourceAbilities: false,
          canCauseDependency: true,
          getAffectedIds: () => [bfId],
          apply: (wMap) => {
            const w = wMap.get(bfId);
            if (!w || w.phasedOut) return;
            w.abilitiesRemoved = true;
            w.keywords.clear();
            w.producedMana = [];
            w.layerGrantedMana = [];
          },
        });
      }
    }
    const abNextRaw = getStringNoteTag(l6Notes, '__abilities_removed_until_next_turn');
    if (abNextRaw) {
      const abNextParts = abNextRaw.split('@');
      const abNextTs = parseColonTs(
        abNextParts[2],
        Number(abNextParts[1]) || state.turnNumber,
        state.actionSequence
      );
      effects.push({
        id: `L6_f2_azure_remove_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: 'Azure Beastbinder',
        description: 'Loses all abilities until next turn.',
        timestamp: abNextTs,
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.abilitiesRemoved = true;
          w.keywords.clear();
          w.producedMana = [];
          w.layerGrantedMana = [];
        },
      });
    }
    const ccL6Raw = getStringNoteTag(l6Notes, '__curious_colossus');
    if (ccL6Raw) {
      effects.push({
        id: `L6_f2_curious_colossus_remove_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: 'Curious Colossus',
        description: 'Loses all abilities.',
        timestamp: parseColonTs(ccL6Raw, state.turnNumber, state.actionSequence),
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.abilitiesRemoved = true;
          w.keywords.clear();
          w.producedMana = [];
          w.layerGrantedMana = [];
        },
      });
    }
    const indEotRaw = getStringNoteTag(l6Notes, '__indestructible_eot');
    if (indEotRaw && Number(indEotRaw.split(':')[0]) === state.turnNumber) {
      effects.push({
        id: `L6_f2_indestr_eot_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: 'Indestructible Until EOT',
        description: 'Has indestructible until end of turn.',
        timestamp: parseColonTs(indEotRaw, state.turnNumber, state.actionSequence),
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addKeywordToWorking(w, 'Indestructible');
        },
      });
    }
    const indNextRaw = getStringNoteTag(l6Notes, '__indestructible_until_next_turn');
    if (indNextRaw) {
      const indParts = indNextRaw.split('@');
      const indTs = parseColonTs(
        indParts[2],
        Number(indParts[1]) || state.turnNumber,
        state.actionSequence
      );
      effects.push({
        id: `L6_f2_indestr_next_turn_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: 'Indestructible Until Next Turn',
        description: 'Has indestructible until your next turn.',
        timestamp: indTs,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addKeywordToWorking(w, 'Indestructible');
        },
      });
    }
    const kwsNextRaw = getStringNoteTag(l6Notes, '__kws_until_next_turn');
    if (kwsNextRaw) {
      const entries = kwsNextRaw.split('/').map((e) => e.trim()).filter(Boolean);
      for (let ei = 0; ei < entries.length; ei++) {
        const kwParts = entries[ei].split('@');
        const kwTs = parseColonTs(
          kwParts[2],
          Number(kwParts[1]) || state.turnNumber,
          state.actionSequence
        );
        const grantedKws = (kwParts[3] ?? '')
          .split('+')
          .map((k) => k.replace(/_/g, ' ').trim())
          .filter(Boolean);
        if (grantedKws.length === 0) continue;
        effects.push({
          id: `L6_f3_kws_next_turn_${bfId}_${ei}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: 'Keywords Until Next Turn',
          description: `Has ${grantedKws.join(', ')} until next turn.`,
          timestamp: kwTs,
          requiresSourceAbilities: false,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const w = wMap.get(bfId);
            if (!w || w.phasedOut) return;
            for (const kw of grantedKws) addKeywordToWorking(w, kw);
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: 'Keywords Until Next Turn',
                description: `Grants ${grantedKws.join(', ')} until next turn.`,
                timestamp: kwTs,
              });
            }
          },
        });
      }
    }

    // Manual Tabletop Layer 6 "Loses All Abilities" override MUST participate in Layer 6 dependency resolution
    // so stripping abilities from static granters (e.g. Avacyn, Angel of Hope) suppresses their grants!
    if (hasManualAbilitiesRemoved(src.instance, state.turnNumber)) {
      effects.push({
        id: `L6_manual_remove_abilities_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: 'Manual Ability Removal',
        description: 'Loses all abilities (manual override).',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 2 },
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          w.abilitiesRemoved = true;
          w.keywords.clear();
          w.producedMana = [];
          w.layerGrantedMana = [];
          for (const kw of w.instance.grantedKeywords) addKeywordToWorking(w, kw);
          for (const kw of w.instance.tempGrantedKeywords ?? []) addKeywordToWorking(w, kw);
          if (recordLog) {
            w.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: 'Manual Ability Removal',
              description: 'Loses all abilities (manual override).',
              timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 2 },
            });
          }
        },
      });
    }

    if (src.abilitiesRemoved || src.instance.faceDown) continue;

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
        canCauseDependency: true,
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
            w.layerGrantedMana = [];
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

    // Darksteel Mutation (Layer 6): Enchanted creature loses all abilities and has indestructible
    if (lowerName === 'darksteel mutation' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_darksteel_mutation_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature loses all abilities and has indestructible.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
        getAffectedIds: (wMap) => (wMap.has(hostId) ? [hostId] : []),
        apply: (wMap, recordLog) => {
          const w = wMap.get(hostId);
          if (!w || w.phasedOut) return;
          w.abilitiesRemoved = true;
          w.keywords.clear();
          w.producedMana = [];
          w.layerGrantedMana = [];
          addKeywordToWorking(w, 'Indestructible');
          if (recordLog) {
            w.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Loses all abilities and gains Indestructible.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Lignify, Kenrith's Transformation & Unable to Scream (Layer 6): Enchanted creature loses all abilities
    if (
      (lowerName === 'lignify' ||
        lowerName === "kenrith's transformation" ||
        lowerName === 'unable to scream') &&
      src.instance.attachedTo
    ) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_aura_strip_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature loses all abilities.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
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

    // Imprisoned in the Moon / Honest Work (Layer 6): loses all abilities and gains "{T}: Add {C}."
    if ((lowerName === 'imprisoned in the moon' || lowerName === 'honest work') && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_strip_add_c_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Loses all abilities and gains "{T}: Add {C}."',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: true,
        getAffectedIds: (wMap) => (wMap.has(hostId) ? [hostId] : []),
        apply: (wMap, recordLog) => {
          const w = wMap.get(hostId);
          if (!w || w.phasedOut) return;
          w.abilitiesRemoved = true;
          w.keywords.clear();
          w.producedMana = ['C'];
          w.layerGrantedMana = ['C'];
          if (recordLog) {
            w.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Loses all abilities and gains {T}: Add {C}.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Sokka's Charge: "During your turn, Allies you control have double strike and lifelink."
    if (lowerName === "sokka's charge") {
      const activeP = state.players[state.activePlayerIndex];
      if (activeP && activeP.id === src.instance.controllerId) {
        effects.push({
          id: `L6_sokkas_charge_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: 'Allies you control have double strike and lifelink during your turn.',
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: (wMap) =>
            state.zones.battlefield.filter((id) => {
              const w = wMap.get(id);
              return Boolean(
                w &&
                  !w.phasedOut &&
                  w.instance.controllerId === src.instance.controllerId &&
                  (w.subtypes.some((s) => s.toLowerCase() === 'ally') || w.keywords.has('changeling'))
              );
            }),
          apply: (wMap) => {
            for (const id of state.zones.battlefield) {
              const w = wMap.get(id);
              if (!w || w.phasedOut || w.instance.controllerId !== src.instance.controllerId) continue;
              if (w.subtypes.some((s) => s.toLowerCase() === 'ally') || w.keywords.has('changeling')) {
                addKeywordToWorking(w, 'Double strike');
                addKeywordToWorking(w, 'Lifelink');
              }
            }
          },
        });
      }
      continue;
    }

    // Vadmir, New Blood: "As long as Vadmir has four or more +1/+1 counters on it, it has menace and lifelink."
    if (lowerName === 'vadmir, new blood' && (src.instance.counters['+1/+1'] ?? 0) >= 4) {
      effects.push({
        id: `L6_vadmir_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Has menace and lifelink (4+ +1/+1 counters).',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap) => {
          const w = wMap.get(bfId);
          if (!w || w.phasedOut) return;
          addKeywordToWorking(w, 'Menace');
          addKeywordToWorking(w, 'Lifelink');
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
        canCauseDependency: true,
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
            w.layerGrantedMana = [];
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
        canCauseDependency: false,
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

    // Don Andres, the Renegade (Layer 6): stolen creatures have Menace and Deathtouch
    if (lowerName === 'don andres, the renegade') {
      effects.push({
        id: `L6_don_andres_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: "Creatures you control but don't own have menace and deathtouch.",
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                isWorkingCreature(w) &&
                w.instance.controllerId === src.instance.controllerId &&
                w.instance.ownerId !== src.instance.controllerId
            );
          }),
        apply: (wMap) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (
              !w ||
              w.phasedOut ||
              !isWorkingCreature(w) ||
              w.instance.controllerId !== src.instance.controllerId ||
              w.instance.ownerId === src.instance.controllerId
            ) {
              continue;
            }
            addKeywordToWorking(w, 'Menace');
            addKeywordToWorking(w, 'Deathtouch');
          }
        },
      });
      continue;
    }

    // Elvish Champion (Layer 6): Other Elf creatures have forestwalk.
    if (lowerName === 'elvish champion') {
      effects.push({
        id: `L6_elvish_champion_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Other Elf creatures have forestwalk.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            if (id === bfId) return false;
            const w = wMap.get(id);
            return Boolean(
              w &&
                !w.phasedOut &&
                isWorkingCreature(w) &&
                (w.subtypes.some((s) => s.toLowerCase() === 'elf') || w.keywords.has('changeling'))
            );
          }),
        apply: (wMap) => {
          for (const id of state.zones.battlefield) {
            if (id === bfId) continue;
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w)) continue;
            if (w.subtypes.some((s) => s.toLowerCase() === 'elf') || w.keywords.has('changeling')) {
              addKeywordToWorking(w, 'Forestwalk');
            }
          }
        },
      });
      continue;
    }

    // Codsworth, Handy Helper (Layer 6): Commanders you control have ward {2}.
    if (lowerName === 'codsworth, handy helper') {
      effects.push({
        id: `L6_codsworth_ward_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Commanders you control have ward {2}.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.zones.battlefield.filter((id) => {
            const w = wMap.get(id);
            return Boolean(w && !w.phasedOut && w.instance.controllerId === src.instance.controllerId && w.instance.isCommander);
          }),
        apply: (wMap) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || w.instance.controllerId !== src.instance.controllerId || !w.instance.isCommander) continue;
            addKeywordToWorking(w, 'Ward {2}');
          }
        },
      });
      continue;
    }

    // Kefka, Dancing Mad (Layer 6): During your turn, Kefka has indestructible.
    if (lowerName === 'kefka, dancing mad') {
      const activePlayerId = state.players[state.activePlayerIndex]?.id;
      if (activePlayerId === src.instance.controllerId) {
        effects.push({
          id: `L6_kefka_indestr_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: 'During your turn, Kefka has indestructible.',
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap) => {
            const w = wMap.get(bfId);
            if (!w || w.phasedOut) return;
            addKeywordToWorking(w, 'Indestructible');
          },
        });
      }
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
        canCauseDependency: false,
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
        canCauseDependency: false,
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
        canCauseDependency: false,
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
        canCauseDependency: false,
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
        canCauseDependency: false,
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
        canCauseDependency: false,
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
            for (const c of WUBRG_ORDER) {
              addUnique(w.producedMana, c);
              addUnique(w.layerGrantedMana, c);
            }
            w.producedManaDirty = true;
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

    // Auramancer's Guise (Layer 6): Enchanted creature has vigilance
    if (lowerName === "auramancer's guise" && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_auramancers_guise_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature has vigilance.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && isWorkingCreature(h) ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || !isWorkingCreature(h)) return;
          addKeywordToWorking(h, 'Vigilance');
          if (recordLog) {
            h.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Vigilance.',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Combat Research (Layer 6): As long as enchanted creature is legendary, it has ward {1}
    if (lowerName === 'combat research' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_combat_research_ward_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'As long as enchanted creature is legendary, it has ward {1}.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && isWorkingCreature(h) && h.supertypes.includes('Legendary')
            ? [hostId]
            : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || !isWorkingCreature(h) || !h.supertypes.includes('Legendary')) return;
          addKeywordToWorking(h, 'Ward {1}');
          if (recordLog) {
            h.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Ward {1} (legendary).',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Shardmage's Rescue (Layer 6): As long as this Aura entered this turn, enchanted creature has hexproof
    if (
      lowerName === "shardmage's rescue" &&
      src.instance.attachedTo &&
      src.instance.enteredBattlefieldTurn === state.turnNumber
    ) {
      const hostId = src.instance.attachedTo;
      effects.push({
        id: `L6_shardmages_rescue_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Enchanted creature has hexproof (entered this turn).',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && isWorkingCreature(h) ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || !isWorkingCreature(h)) return;
          addKeywordToWorking(h, 'Hexproof');
          if (recordLog) {
            h.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Hexproof (entered this turn).',
              timestamp: src.timestamp,
            });
          }
        },
      });
    }

    // Traveler's Cloak (Layer 6): Enchanted creature has landwalk of the chosen land type
    if (lowerName === "traveler's cloak" && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      const chosenLand = getStringNoteTag(src.instance.notes, '__chosen_land_type') ?? 'Island';
      const walkKw = `${chosenLand.charAt(0).toUpperCase()}${chosenLand.slice(1).toLowerCase()}walk`;
      effects.push({
        id: `L6_travelers_cloak_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: `Enchanted creature has ${walkKw}.`,
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const h = wMap.get(hostId);
          return h && !h.phasedOut && isWorkingCreature(h) ? [hostId] : [];
        },
        apply: (wMap, recordLog) => {
          const h = wMap.get(hostId);
          if (!h || h.phasedOut || !isWorkingCreature(h)) return;
          addKeywordToWorking(h, walkKw);
          if (recordLog) {
            h.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: `Grants ${walkKw}.`,
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Oviya, Automech Artisan (Layer 6): Each creature that's attacking one of your opponents (NOT planeswalkers!) has trample.
    if (lowerName === 'oviya, automech artisan' && state.combat.active) {
      const oviyaCtrl = src.instance.controllerId;
      const oppAttackingIds = state.combat.attackers
        .filter((a) => a.defendingPlayerId !== oviyaCtrl && !a.defendingPlaneswalkerId)
        .map((a) => a.attackerId);
      if (oppAttackingIds.length > 0) {
        effects.push({
          id: `L6_oviya_trample_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: "Each creature attacking one of your opponents has trample.",
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: (wMap) =>
            oppAttackingIds.filter((id) => {
              const t = wMap.get(id);
              return Boolean(t && !t.phasedOut && isWorkingCreature(t));
            }),
          apply: (wMap, recordLog) => {
            for (const aid of oppAttackingIds) {
              const t = wMap.get(aid);
              if (!t || t.phasedOut || !isWorkingCreature(t)) continue;
              addKeywordToWorking(t, 'Trample');
              if (recordLog) {
                t.appliedEffects.push({
                  layer: '6',
                  sourceInstanceId: bfId,
                  sourceName: src.activeName,
                  description: 'Grants Trample while attacking an opponent.',
                  timestamp: src.timestamp,
                });
              }
            }
          },
        });
      }
      continue;
    }

    // Primordial Hydra (Layer 6): Trample as long as it has ten or more +1/+1 counters on it.
    if (lowerName === 'primordial hydra' && (src.instance.counters['+1/+1'] ?? 0) >= 10) {
      effects.push({
        id: `L6_primordial_hydra_trample_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Has trample (10+ +1/+1 counters).',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const t = wMap.get(bfId);
          if (!t || t.phasedOut) return;
          addKeywordToWorking(t, 'Trample');
          if (recordLog) {
            t.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: src.activeName,
              description: 'Grants Trample (10+ +1/+1 counters).',
              timestamp: src.timestamp,
            });
          }
        },
      });
      continue;
    }

    // Skyhunter Strike Force (Layer 6): Lieutenant — As long as you control your commander, other creatures you control have melee.
    if (lowerName === 'skyhunter strike force') {
      const ctrlId = src.instance.controllerId;
      const controlsOwnCommander = state.zones.battlefield.some((cid) => {
        const cw = working.get(cid);
        return Boolean(
          cw &&
            !cw.phasedOut &&
            cw.instance.isCommander &&
            cw.instance.ownerId === ctrlId &&
            cw.instance.controllerId === ctrlId
        );
      });
      if (controlsOwnCommander) {
        effects.push({
          id: `L6_skyhunter_melee_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: 'Lieutenant — Other creatures you control have melee.',
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: (wMap) => {
            const out: string[] = [];
            for (const cid of state.zones.battlefield) {
              if (cid === bfId) continue;
              const t = wMap.get(cid);
              if (t && !t.phasedOut && isWorkingCreature(t) && t.instance.controllerId === ctrlId) {
                out.push(cid);
              }
            }
            return out;
          },
          apply: (wMap, recordLog) => {
            for (const cid of state.zones.battlefield) {
              if (cid === bfId) continue;
              const t = wMap.get(cid);
              if (!t || t.phasedOut || !isWorkingCreature(t) || t.instance.controllerId !== ctrlId) continue;
              addKeywordToWorking(t, 'Melee');
              if (recordLog) {
                t.appliedEffects.push({
                  layer: '6',
                  sourceInstanceId: bfId,
                  sourceName: src.activeName,
                  description: 'Grants Melee (Lieutenant).',
                  timestamp: src.timestamp,
                });
              }
            }
          },
        });
      }
      continue;
    }

    // Teething Wurmlet (Layer 6): Deathtouch as long as you control three or more artifacts.
    if (lowerName === 'teething wurmlet') {
      const ctrlId = src.instance.controllerId;
      let artCount = 0;
      for (const cid of state.zones.battlefield) {
        const cw = working.get(cid);
        if (cw && !cw.phasedOut && cw.instance.controllerId === ctrlId && isWorkingArtifact(cw)) {
          artCount++;
        }
      }
      if (artCount >= 3) {
        effects.push({
          id: `L6_teething_wurmlet_dt_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: 'Has deathtouch (3+ artifacts controlled).',
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const t = wMap.get(bfId);
            if (!t || t.phasedOut) return;
            addKeywordToWorking(t, 'Deathtouch');
            if (recordLog) {
              t.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Grants Deathtouch (3+ artifacts).',
                timestamp: src.timestamp,
              });
            }
          },
        });
      }
      continue;
    }

    // Timber Paladin (Layer 6): 2 Auras -> Vigilance; 3+ Auras -> Vigilance and Trample.
    if (lowerName === 'timber paladin') {
      let auraCnt = 0;
      for (const aid of state.zones.battlefield) {
        const aw = working.get(aid);
        if (
          aw &&
          !aw.phasedOut &&
          !aw.instance.faceDown &&
          aw.instance.attachedTo === bfId &&
          aw.subtypes.some((s) => s.toLowerCase() === 'aura')
        ) {
          auraCnt++;
        }
      }
      if (auraCnt >= 2) {
        const kws = auraCnt >= 3 ? ['Vigilance', 'Trample'] : ['Vigilance'];
        effects.push({
          id: `L6_timber_paladin_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: `Has ${kws.join(' and ')} (${auraCnt} Auras attached).`,
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const t = wMap.get(bfId);
            if (!t || t.phasedOut) return;
            for (const kw of kws) addKeywordToWorking(t, kw);
            if (recordLog) {
              t.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: `Grants ${kws.join(', ')} (${auraCnt} Auras).`,
                timestamp: src.timestamp,
              });
            }
          },
        });
      }
      continue;
    }

    // Umbra Mystic (Layer 6): Auras attached to permanents you control have umbra armor.
    if (lowerName === 'umbra mystic') {
      const ctrlId = src.instance.controllerId;
      effects.push({
        id: `L6_umbra_mystic_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Auras attached to permanents you control have umbra armor.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const out: string[] = [];
          for (const aid of state.zones.battlefield) {
            const aw = wMap.get(aid);
            if (!aw || aw.phasedOut || aw.instance.faceDown || !aw.instance.attachedTo) continue;
            if (!aw.subtypes.some((s) => s.toLowerCase() === 'aura')) continue;
            const host = wMap.get(aw.instance.attachedTo);
            if (host && !host.phasedOut && host.instance.controllerId === ctrlId) {
              out.push(aid);
            }
          }
          return out;
        },
        apply: (wMap, recordLog) => {
          for (const aid of state.zones.battlefield) {
            const aw = wMap.get(aid);
            if (!aw || aw.phasedOut || aw.instance.faceDown || !aw.instance.attachedTo) continue;
            if (!aw.subtypes.some((s) => s.toLowerCase() === 'aura')) continue;
            const host = wMap.get(aw.instance.attachedTo);
            if (!host || host.phasedOut || host.instance.controllerId !== ctrlId) continue;
            addKeywordToWorking(aw, 'Umbra armor');
            if (recordLog) {
              aw.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Grants Umbra armor.',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Voice of the Blessed (Layer 6): 4+ +1/+1 counters -> Flying, Vigilance; 10+ -> Indestructible.
    if (lowerName === 'voice of the blessed') {
      const plus1 = src.instance.counters['+1/+1'] ?? 0;
      if (plus1 >= 4) {
        const kws = plus1 >= 10 ? ['Flying', 'Vigilance', 'Indestructible'] : ['Flying', 'Vigilance'];
        effects.push({
          id: `L6_voice_of_blessed_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: `Has ${kws.join(', ')} (${plus1} +1/+1 counters).`,
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const t = wMap.get(bfId);
            if (!t || t.phasedOut) return;
            for (const kw of kws) addKeywordToWorking(t, kw);
            if (recordLog) {
              t.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: `Grants ${kws.join(', ')} (${plus1} +1/+1 counters).`,
                timestamp: src.timestamp,
              });
            }
          },
        });
      }
      continue;
    }

    // Elderfang Venom (Layer 6): Attacking Elves you control have deathtouch
    if (lowerName === 'elderfang venom') {
      effects.push({
        id: `L6_elderfang_venom_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        description: 'Attacking Elves you control have deathtouch.',
        timestamp: src.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: (wMap) =>
          state.combat.attackers
            .map((a) => a.attackerId)
            .filter((id) => {
              const w = wMap.get(id);
              if (!w || w.phasedOut || !isWorkingCreature(w) || w.instance.controllerId !== src.instance.controllerId) {
                return false;
              }
              return (
                w.subtypes.some((s) => s.toLowerCase() === 'elf') ||
                w.keywords.has('changeling')
              );
            }),
        apply: (wMap, recordLog) => {
          for (const a of state.combat.attackers) {
            const w = wMap.get(a.attackerId);
            if (!w || w.phasedOut || !isWorkingCreature(w) || w.instance.controllerId !== src.instance.controllerId) {
              continue;
            }
            const isElf =
              w.subtypes.some((s) => s.toLowerCase() === 'elf') ||
              w.keywords.has('changeling');
            if (!isElf) continue;
            addKeywordToWorking(w, 'Deathtouch');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: src.activeName,
                description: 'Grants Deathtouch (attacking Elf).',
                timestamp: src.timestamp,
              });
            }
          }
        },
      });
      continue;
    }

    // Generic compiled static_anthem keyword grants (e.g. Levitation, Fervor, custom Equipment/Auras/Lords)
    if (!NAMED_LAYER_6_OR_7_SOURCES.has(lowerName)) {
      const allowsNonCreatureHost =
        lowerName === 'indestructibility' ||
        /\benchant\s+permanent\b/i.test(src.activeOracleText);
      const l6Anthems = getLayerCardStaticMeta(src).l6Anthems;
      for (let i = 0; i < l6Anthems.length; i++) {
        const anthem = l6Anthems[i];
        const kwsToGrant = anthem.keywords;
        const scope = anthem.scope;
        effects.push({
          id: `L6_anthem_${bfId}_${anthem.eIdx}_${anthem.aIdx}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          description: `Grants ${kwsToGrant.join(', ')} (${scope}).`,
          timestamp: src.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: (wMap) =>
            state.zones.battlefield.filter((id) => {
              const w = wMap.get(id);
              if (!w || w.phasedOut) return false;
              if (scope === 'equipped_or_enchanted') {
                return src.instance.attachedTo === id && (allowsNonCreatureHost || isWorkingCreature(w));
              }
              if (!isWorkingCreature(w)) return false;
              if (scope === 'own_creatures') {
                return w.instance.controllerId === src.instance.controllerId;
              }
              if (scope === 'other_own_creatures') {
                return w.instance.controllerId === src.instance.controllerId && id !== bfId;
              }
              return false;
            }),
          apply: (wMap, recordLog) => {
            if (scope === 'equipped_or_enchanted') {
              const hostId = src.instance.attachedTo;
              if (!hostId) return;
              const w = wMap.get(hostId);
              if (!w || w.bfIndex < 0 || w.phasedOut || (!allowsNonCreatureHost && !isWorkingCreature(w))) return;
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
              return;
            }
            for (const id of state.zones.battlefield) {
              const w = wMap.get(id);
              if (!w || w.phasedOut || !isWorkingCreature(w)) continue;
              const applies =
                (scope === 'own_creatures' &&
                  w.instance.controllerId === src.instance.controllerId) ||
                (scope === 'other_own_creatures' &&
                  w.instance.controllerId === src.instance.controllerId &&
                  id !== bfId);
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

  // Also add instance-level grantedKeywords, tempGrantedKeywords, and Corrupted Shapeshifter choice keyword as Layer 6 effects
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut) continue;

    // Oko, Thief of Crowns (+1 indefinite Layer 6): loses all abilities
    if (getStringNoteTag(w.instance.notes, '__oko_elk') === '1') {
      const elkTurn = getNumericNoteTag(w.instance.notes, '__oko_elk_turn') ?? w.timestamp.turn;
      const elkSeq = getNumericNoteTag(w.instance.notes, '__oko_elk_seq') ?? w.timestamp.order;
      const elkTs: LayerTimestamp = { turn: elkTurn, order: elkSeq, subOrder: w.bfIndex };
      effects.push({
        id: `L6_oko_elk_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: 'Oko, Thief of Crowns',
        description: 'Loses all abilities (Oko, Thief of Crowns).',
        timestamp: elkTs,
        requiresSourceAbilities: false,
        canCauseDependency: true,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const target = wMap.get(bfId);
          if (!target || target.phasedOut) return;
          target.abilitiesRemoved = true;
          target.keywords.clear();
          target.producedMana = [];
          if (recordLog) {
            target.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: 'Oko, Thief of Crowns',
              description: 'Loses all abilities.',
              timestamp: elkTs,
            });
          }
        },
      });
    }

    // Shadow counter (CR 122.1b keyword counter — e.g. Minas Morgul, Dark Fortress)
    if ((w.instance.counters['shadow'] ?? 0) > 0) {
      effects.push({
        id: `L6_shadow_counter_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: 'Shadow counter grants Shadow.',
        timestamp: w.timestamp,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const target = wMap.get(bfId);
          if (!target || target.phasedOut) return;
          addKeywordToWorking(target, 'Shadow');
          if (recordLog) {
            target.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: 'Shadow Counter',
              description: 'Grants Shadow.',
              timestamp: target.timestamp,
            });
          }
        },
      });
    }

    const corruptedTag = !w.instance.faceDown ? getStringNoteTag(w.instance.notes, '__corrupted_shape') : undefined;
    if (corruptedTag) {
      const kw = corruptedTag.split(':')[1]?.trim();
      if (kw) {
        effects.push({
          id: `L6_corrupted_shape_${bfId}`,
          layer: '6',
          sourceInstanceId: bfId,
          sourceName: w.activeName,
          description: `As-it-enters choice grants ${kw}.`,
          timestamp: w.timestamp,
          requiresSourceAbilities: true,
          canCauseDependency: false,
          getAffectedIds: () => [bfId],
          apply: (wMap, recordLog) => {
            const target = wMap.get(bfId);
            if (!target || target.abilitiesRemoved) return;
            addKeywordToWorking(target, kw);
            if (recordLog) {
              target.appliedEffects.push({
                layer: '6',
                sourceInstanceId: bfId,
                sourceName: target.activeName,
                description: `Gains ${kw}.`,
                timestamp: target.timestamp,
              });
            }
          },
        });
      }
    }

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
        canCauseDependency: false,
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
          : {
              turn: state.turnNumber,
              order: Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex,
            };
      effects.push({
        id: `L6_temp_granted_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: `Temporary keywords until end of turn: ${tempKws.join(', ')}.`,
        timestamp: tempTs,
        requiresSourceAbilities: false,
        canCauseDependency: false,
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

    // Druid Class Level 3 (Layer 6): Grants Haste (stripped cleanly by Humility / Dress Down!).
    if (w.instance.notes?.includes('__pt_equals_own_lands:1')) {
      effects.push({
        id: `L6_druid_class_l3_haste_${bfId}`,
        layer: '6',
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        description: 'Gains Haste (Druid Class Level 3).',
        timestamp: w.timestamp,
        requiresSourceAbilities: true,
        canCauseDependency: false,
        getAffectedIds: () => [bfId],
        apply: (wMap, recordLog) => {
          const target = wMap.get(bfId);
          if (!target || target.abilitiesRemoved) return;
          addKeywordToWorking(target, 'Haste');
          if (recordLog) {
            target.appliedEffects.push({
              layer: '6',
              sourceInstanceId: bfId,
              sourceName: 'Druid Class',
              description: 'Grants Haste.',
              timestamp: w.timestamp,
            });
          }
        },
      });
    }
  }

  // Elspeth, Sun's Champion (-7) Emblem (Layer 6): "Creatures you control get +2/+2 and have flying."
  // Emblems exist in the Command Zone (unaffected by Humility stripping abilities; CR 613.7 timestamp order applies!).
  for (let pi = 0; pi < state.players.length; pi++) {
    const pl = state.players[pi];
    if (pl.eliminated) continue;
    const emb = getElspethSunsChampionEmblemState(state, pl.id);
    if (emb.count <= 0) continue;
    for (let ei = 0; ei < emb.timestamps.length; ei++) {
      const embTs = emb.timestamps[ei];
      const ownerPlayerId = pl.id;
      effects.push({
        id: `L6_emblem_elspeth_suns_champion_${ownerPlayerId}_${ei}`,
        layer: '6',
        sourceInstanceId: emb.sourceInstanceId ?? `emblem_elspeth_suns_champion_${ownerPlayerId}`,
        sourceName: "Elspeth, Sun's Champion Emblem",
        description: 'Creatures you control have flying.',
        timestamp: embTs,
        requiresSourceAbilities: false,
        canCauseDependency: false,
        getAffectedIds: (wMap) => {
          const out: string[] = [];
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w) || w.instance.controllerId !== ownerPlayerId) continue;
            out.push(id);
          }
          return out;
        },
        apply: (wMap, recordLog) => {
          for (const id of state.zones.battlefield) {
            const w = wMap.get(id);
            if (!w || w.phasedOut || !isWorkingCreature(w) || w.instance.controllerId !== ownerPlayerId) continue;
            addKeywordToWorking(w, 'Flying');
            if (recordLog) {
              w.appliedEffects.push({
                layer: '6',
                sourceInstanceId: emb.sourceInstanceId,
                sourceName: "Elspeth, Sun's Champion Emblem",
                description: 'Grants Flying.',
                timestamp: embTs,
              });
            }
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

  // Malignus: half the highest life total among your opponents, rounded up
  if (lowerName === 'malignus' || /half the highest life total among your opponents/i.test(oracle)) {
    let maxOppLife = 0;
    for (const p of state.players) {
      if (p.id !== controllerId && !p.eliminated && p.life > maxOppLife) {
        maxOppLife = p.life;
      }
    }
    return Math.ceil(maxOppLife / 2);
  }

  // Abomination of Llanowar: number of Elves you control plus number of Elf cards in your graveyard
  if (
    lowerName === 'abomination of llanowar' ||
    /number of elves you control plus the number of elf cards in your graveyard/i.test(oracle)
  ) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (
        perm &&
        !perm.phasedOut &&
        perm.instance.controllerId === controllerId &&
        (perm.subtypes.some((s) => s.toLowerCase() === 'elf') || perm.keywords.has('changeling'))
      ) {
        count++;
      }
    }
    const gy = state.zones.graveyards[controllerId] ?? [];
    for (const id of gy) {
      const c = state.cards[id];
      if (c && (/\belf\b/i.test(c.card.typeLine) || c.card.keywords.some((k) => k.toLowerCase() === 'changeling'))) {
        count++;
      }
    }
    return count;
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

  // Sewer Nemesis: cards in the chosen player's graveyard (CR 208.2a: 0 off-battlefield since no player has been chosen)
  if (lowerName === 'sewer nemesis' || /cards in the chosen player's graveyard/i.test(oracle)) {
    if (w.instance.zone !== 'battlefield') return 0;
    const chosenId = getStringNoteTag(w.instance.notes, '__chosen_player');
    if (chosenId && state.zones.graveyards[chosenId]) {
      return state.zones.graveyards[chosenId].length;
    }
    let best = 0;
    for (const gy of Object.values(state.zones.graveyards)) {
      if (gy.length > best) best = gy.length;
    }
    return best;
  }

  // Malignus: half the highest life total among your opponents, rounded up
  if (lowerName === 'malignus' || /half the highest life total among your opponents, rounded up/i.test(oracle)) {
    let maxOpp = 0;
    for (const p of state.players) {
      if (p.id !== controllerId && !p.eliminated && p.life > maxOpp) {
        maxOpp = p.life;
      }
    }
    return maxOpp > 0 ? Math.ceil(maxOpp / 2) : 0;
  }

  // Ixidron: number of face-down creatures on the battlefield
  if (lowerName === 'ixidron' || /number of face-down creatures on the battlefield/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (perm && !perm.phasedOut && perm.instance.faceDown && isWorkingCreature(perm)) count++;
    }
    return count;
  }

  // Scourge of the Skyclaves: 20 minus the highest life total among players
  if (lowerName === 'scourge of the skyclaves' || /20 minus the highest life total among players/i.test(oracle)) {
    let maxLife = Number.NEGATIVE_INFINITY;
    for (const p of state.players) {
      if (!p.eliminated && p.life > maxLife) maxLife = p.life;
    }
    return maxLife === Number.NEGATIVE_INFINITY ? 20 : 20 - maxLife;
  }

  // Abominable Treefolk: number of snow permanents you control
  if (lowerName === 'abominable treefolk' || /number of snow permanents you control/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (
        perm &&
        !perm.phasedOut &&
        perm.instance.controllerId === controllerId &&
        perm.supertypes.includes('Snow')
      ) {
        count++;
      }
    }
    return count;
  }

  // Rimefeather Owl: number of snow permanents on the battlefield
  if (lowerName === 'rimefeather owl' || /number of snow permanents on the battlefield/i.test(oracle)) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (perm && !perm.phasedOut && perm.supertypes.includes('Snow')) count++;
    }
    return count;
  }

  // Terravore: number of land cards in all graveyards
  if (lowerName === 'terravore' || /number of land cards in all graveyards/i.test(oracle)) {
    let count = 0;
    for (const gy of Object.values(state.zones.graveyards)) {
      for (const id of gy) {
        const c = state.cards[id];
        if (c && parseTypeLine(c.card.cardFaces?.[0]?.typeLine ?? c.card.typeLine).cardTypes.includes('Land')) {
          count++;
        }
      }
    }
    return count;
  }

  // Detritivore: number of nonbasic land cards in your opponents' graveyards
  if (lowerName === 'detritivore' || /number of nonbasic land cards in your opponents' graveyards/i.test(oracle)) {
    let count = 0;
    for (const p of state.players) {
      if (p.id === controllerId || p.eliminated) continue;
      for (const id of state.zones.graveyards[p.id] ?? []) {
        const c = state.cards[id];
        if (!c) continue;
        const parsed = parseTypeLine(c.card.cardFaces?.[0]?.typeLine ?? c.card.typeLine);
        if (
          parsed.cardTypes.includes('Land') &&
          !parsed.supertypes.includes('Basic') &&
          !BASIC_LAND_NAMES.has(c.card.name.trim().toLowerCase())
        ) {
          count++;
        }
      }
    }
    return count;
  }

  // Soulless One: Zombies on the battlefield plus Zombie cards in all graveyards
  if (
    lowerName === 'soulless one' ||
    /number of zombies on the battlefield plus the number of zombie cards in all graveyards/i.test(oracle)
  ) {
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (!perm || perm.phasedOut) continue;
      if (
        perm.subtypes.some((s) => s.toLowerCase() === 'zombie') ||
        (isWorkingCreature(perm) && perm.keywords.has('changeling'))
      ) {
        count++;
      }
    }
    for (const gy of Object.values(state.zones.graveyards)) {
      for (const id of gy) {
        const c = state.cards[id];
        if (!c) continue;
        const parsed = parseTypeLine(c.card.cardFaces?.[0]?.typeLine ?? c.card.typeLine);
        if (
          parsed.subtypes.some((s) => s.toLowerCase() === 'zombie') ||
          (c.card.keywords ?? []).some((k) => k.toLowerCase() === 'changeling')
        ) {
          count++;
        }
      }
    }
    return count;
  }

  // Melek, Reforged Researcher: twice the number of instant and sorcery cards in your graveyard
  if (
    lowerName === 'melek, reforged researcher' ||
    /twice the number of instant and sorcery cards in your graveyard/i.test(oracle)
  ) {
    let count = 0;
    for (const id of state.zones.graveyards[controllerId] ?? []) {
      const c = state.cards[id];
      if (!c) continue;
      const types = parseTypeLine(c.card.cardFaces?.[0]?.typeLine ?? c.card.typeLine).cardTypes;
      if (types.includes('Instant') || types.includes('Sorcery')) count++;
    }
    return count * 2;
  }

  // Masumaro, First to Live: twice the number of cards in your hand
  if (lowerName === 'masumaro, first to live' || /twice the number of cards in your hand/i.test(oracle)) {
    return (state.zones.hands[controllerId] ?? []).length * 2;
  }

  // Multani, Maro-Sorcerer: total number of cards in all players' hands
  if (lowerName === 'multani, maro-sorcerer' || /total number of cards in all players' hands/i.test(oracle)) {
    let total = 0;
    for (const p of state.players) {
      if (!p.eliminated) total += (state.zones.hands[p.id] ?? []).length;
    }
    return total;
  }

  // Captain Pike, Fullness of Time / Lt. Arex, Ever-Adapting: differently named lands you control
  if (/differently named lands you control/i.test(oracle)) {
    const names = new Set<string>();
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (perm && !perm.phasedOut && perm.instance.controllerId === controllerId && isWorkingLand(perm)) {
        const trimmedName = perm.activeName.trim().toLowerCase();
        if (trimmedName) names.add(trimmedName);
      }
    }
    return names.size;
  }

  // Chameleon Spirit: permanents of the chosen color your opponents control (CR 208.2a: 0 off-battlefield)
  if (lowerName === 'chameleon spirit' || /permanents of the chosen color your opponents control/i.test(oracle)) {
    if (w.instance.zone !== 'battlefield') return 0;
    const chosenCol = getStringNoteTag(w.instance.notes, '__chosen_color') as ManaColor | undefined;
    if (chosenCol && (WUBRG_ORDER as readonly string[]).includes(chosenCol)) {
      let count = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = working.get(bfId);
        if (perm && !perm.phasedOut && perm.instance.controllerId !== controllerId && perm.colors.includes(chosenCol)) {
          count++;
        }
      }
      return count;
    }
    let best = 0;
    for (const col of WUBRG_ORDER) {
      let count = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = working.get(bfId);
        if (perm && !perm.phasedOut && perm.instance.controllerId !== controllerId && perm.colors.includes(col)) {
          count++;
        }
      }
      if (count > best) best = count;
    }
    return best;
  }

  // Drove of Elves & colored-permanents-you-control CDAs
  const colorPermMatch = oracle.match(
    /equal to the number of (white|blue|black|red|green) permanents (you control|on the battlefield)/i
  );
  if (colorPermMatch) {
    const colMap: Record<string, ManaColor> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const col = colMap[colorPermMatch[1].toLowerCase()];
    const ownOnly = colorPermMatch[2].toLowerCase() === 'you control';
    let count = 0;
    for (const bfId of state.zones.battlefield) {
      const perm = working.get(bfId);
      if (!perm || perm.phasedOut) continue;
      if (ownOnly && perm.instance.controllerId !== controllerId) continue;
      if (perm.colors.includes(col)) count++;
    }
    return count;
  }

  // Swampbenders & basic land subtype count on the battlefield
  const basicBfMatch = oracle.match(
    /equal to the number of (plains|islands|swamps|mountains|forests) on the battlefield/i
  );
  if (basicBfMatch) {
    const raw = basicBfMatch[1].toLowerCase();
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
      if (perm && !perm.phasedOut && perm.subtypes.includes(targetSub)) count++;
    }
    return count;
  }

  // Krovikan Mist & generic tribal CDA ("equal to the number of <Tribe>s on the battlefield / you control")
  const tribalCdaMatch = oracle.match(
    /equal to the number of ([a-z]+?)s?\s+(on the battlefield|you control)/i
  );
  if (tribalCdaMatch) {
    const rawNoun = tribalCdaMatch[1].toLowerCase();
    const irregulars: Record<string, string> = {
      elve: 'elf',
      wolve: 'wolf',
      faerie: 'faerie',
      allie: 'ally',
      zombi: 'zombie',
      goblin: 'goblin',
      illusion: 'illusion',
      merfolk: 'merfolk',
      fungu: 'fungus',
      sliver: 'sliver',
      rat: 'rat',
      saproling: 'saproling',
    };
    const subLower = irregulars[rawNoun] ?? rawNoun;
    const ownOnly = tribalCdaMatch[2].toLowerCase() === 'you control';
    const nonTribeNouns = new Set([
      'card',
      'creature',
      'land',
      'artifact',
      'enchantment',
      'permanent',
      'planeswalker',
      'counter',
      'token',
      'spell',
      'player',
      'opponent',
    ]);
    if (!nonTribeNouns.has(subLower) && subLower.length >= 3) {
      let count = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = working.get(bfId);
        if (!perm || perm.phasedOut) continue;
        if (ownOnly && perm.instance.controllerId !== controllerId) continue;
        if (
          perm.subtypes.some((s) => s.toLowerCase() === subLower) ||
          (isWorkingCreature(perm) && perm.keywords.has('changeling'))
        ) {
          count++;
        }
      }
      return count;
    }
  }

  // Daxos, Blessed by the Sun: toughness is equal to your devotion to white
  if (lowerName === 'daxos, blessed by the sun' || /toughness is equal to your devotion to white/i.test(oracle)) {
    return computeLayerDevotion(state, controllerId, 'W');
  }

  return null;
}

/**
 * Layer 7a (CR 613.4a): Characteristic-Defining Abilities for star/star power/toughness.
 * Applies in ALL zones (CR 604.3), unless abilities were removed on the battlefield in Layers 4 or 6.
 */
function applyLayer7aCdas(state: GameState, working: Map<string, WorkingCardState>): void {
  for (const [, w] of working) {
    // Druid Class Level 3 CDA: "This creature's power and toughness are each equal to the number of lands you control."
    // Runs in Layer 7a (BEFORE Layer 7b Humility!), gated on `!abilitiesRemoved`, and sets BOTH power/toughness AND basePower/baseToughness!
    if (
      w.instance.zone === 'battlefield' &&
      !w.abilitiesRemoved &&
      !w.phasedOut &&
      !w.instance.faceDown &&
      w.instance.notes?.includes('__pt_equals_own_lands:1')
    ) {
      let ownLands = 0;
      for (const [, other] of working) {
        if (
          other.instance.zone === 'battlefield' &&
          !other.phasedOut &&
          other.instance.controllerId === w.instance.controllerId &&
          isWorkingLand(other)
        ) {
          ownLands += 1;
        }
      }
      w.power = ownLands;
      w.toughness = ownLands;
      w.basePower = ownLands;
      w.baseToughness = ownLands;
      w.appliedEffects.push({
        layer: '7a',
        sourceInstanceId: w.instance.instanceId,
        sourceName: w.activeName,
        description: `Druid Class CDA sets base P/T to ${ownLands}/${ownLands} (lands you control).`,
        timestamp: w.timestamp,
      });
      continue;
    }

    if (!w.powerSpec.hasStar && !w.toughnessSpec.hasStar) continue;
    // If on the battlefield and abilities were removed (e.g. Dress Down, Humility, Blood Moon + Ashaya) or face-down (CR 708.2),
    // the CDA no longer exists and CR 208.2a treats `*` as 0.
    if (w.instance.zone === 'battlefield' && (w.abilitiesRemoved || w.phasedOut || w.instance.faceDown)) {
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
    setToughness: number | null;
    matches: (target: WorkingCardState) => boolean;
    description: string;
  }

  const setters: BasePtEffect[] = [];

  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut) continue;

    // Polymorphist's Jest (Layer 7b): spell-created continuous effect (applies even to face-down creatures and after Layer 6 removes abilities!)
    if ((src.instance.notes ?? '').includes(`polymorphists_jest_turn:${state.turnNumber}`)) {
      setters.push({
        sourceInstanceId: bfId,
        sourceName: "Polymorphist's Jest",
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + src.bfIndex + 1 },
        setPower: 1,
        setToughness: 1,
        matches: (t) => !t.phasedOut && t.instance.instanceId === bfId,
        description: 'Sets base power and toughness to 1/1 until end of turn.',
      });
    }
    // Curious Colossus (Layer 7b): permanent base P/T 1/1 with exact creation timestamp
    const ccL7Raw = getStringNoteTag(src.instance.notes, '__curious_colossus');
    if (ccL7Raw) {
      const ccP = ccL7Raw.split(':');
      const ccTs: LayerTimestamp =
        ccP.length >= 2 && !Number.isNaN(Number(ccP[0])) && !Number.isNaN(Number(ccP[1]))
          ? { turn: Number(ccP[0]), order: Number(ccP[1]) }
          : { turn: state.turnNumber, order: state.actionSequence };
      setters.push({
        sourceInstanceId: bfId,
        sourceName: 'Curious Colossus',
        timestamp: ccTs,
        setPower: 1,
        setToughness: 1,
        matches: (t) => !t.phasedOut && t.instance.instanceId === bfId,
        description: 'Sets base power and toughness to 1/1 (Curious Colossus).',
      });
    }
    // Azure Beastbinder (Layer 7b): base P/T 2/2 until next turn with exact creation timestamp
    const basePtNext = getStringNoteTag(src.instance.notes, '__base_pt_until_next_turn');
    if (basePtNext) {
      const m = basePtNext.match(/^(\d+)\/(\d+)@/);
      if (m) {
        const ptParts = basePtNext.split('@');
        const tsSeg = ptParts[3];
        let ptTs: LayerTimestamp = { turn: Number(ptParts[2]) || state.turnNumber, order: state.actionSequence };
        if (tsSeg && tsSeg.includes(':')) {
          const [tStr, sStr] = tsSeg.split(':');
          if (!Number.isNaN(Number(tStr)) && !Number.isNaN(Number(sStr))) {
            ptTs = { turn: Number(tStr), order: Number(sStr) };
          }
        }
        setters.push({
          sourceInstanceId: bfId,
          sourceName: 'Azure Beastbinder',
          timestamp: ptTs,
          setPower: parseInt(m[1], 10),
          setToughness: parseInt(m[2], 10),
          matches: (t) => !t.phasedOut && t.instance.instanceId === bfId,
          description: `Sets base power and toughness to ${m[1]}/${m[2]} until next turn.`,
        });
      }
    }

    if (src.instance.faceDown) continue;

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

    // Corrupted Shapeshifter & Vedalken Squirrel-Whacker: as-it-enters replacement-generated continuous
    // Layer 7b effects (CR 611.2a). Pre-existing Humility/Dress Down suppresses stamping at entry via CR 614.12;
    // once stamped, a LATER Dress Down removes abilities (Layer 6) without erasing this Layer 7b base P/T,
    // while a LATER Humility still wins in Layer 7b by timestamp (CR 613.7)!
    const corruptedShape = getStringNoteTag(src.instance.notes, '__corrupted_shape');
    if (corruptedShape) {
      const ptMatch = corruptedShape.match(/^(\d+)\/(\d+)/);
      if (ptMatch) {
        const setP = parseInt(ptMatch[1], 10);
        const setT = parseInt(ptMatch[2], 10);
        setters.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          setPower: setP,
          setToughness: setT,
          matches: (t) => t.instance.instanceId === bfId && !t.phasedOut,
          description: `As-it-enters choice sets base P/T to ${setP}/${setT}.`,
        });
      }
    }

    const whackerP = getNumericNoteTag(src.instance.notes, '__whacker_p');
    const whackerT = getNumericNoteTag(src.instance.notes, '__whacker_t');
    if (whackerP !== undefined && whackerT !== undefined) {
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: whackerP,
        setToughness: whackerT,
        matches: (t) => t.instance.instanceId === bfId && !t.phasedOut,
        description: `As-it-enters 2d6 sets base P/T to ${whackerP}/${whackerT}.`,
      });
    }

    // All other Layer 7b sources only apply if their abilities were NOT removed in earlier layers
    if (src.abilitiesRemoved) continue;

    // Darksteel Mutation (Layer 7b): base P/T 0/1
    if (lowerName === 'darksteel mutation' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: 0,
        setToughness: 1,
        matches: (t) => !t.phasedOut && t.instance.instanceId === hostId,
        description: 'Sets base power and toughness to 0/1 (Darksteel Mutation).',
      });
      continue;
    }

    // Honest Work (Layer 7b): base P/T 1/1
    if (lowerName === 'honest work' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      setters.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        setPower: 1,
        setToughness: 1,
        matches: (t) => !t.phasedOut && t.instance.instanceId === hostId,
        description: 'Sets base power and toughness to 1/1 (Honest Work).',
      });
      continue;
    }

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

    // Lignify (0/4), Kenrith's Transformation (3/3) & Unable to Scream (0/2) Layer 7b base P/T
    if (
      (lowerName === 'lignify' ||
        lowerName === "kenrith's transformation" ||
        lowerName === 'unable to scream') &&
      src.instance.attachedTo
    ) {
      const hostId = src.instance.attachedTo;
      const setP = lowerName === "kenrith's transformation" ? 3 : 0;
      const setT = lowerName === 'lignify' ? 4 : lowerName === 'unable to scream' ? 2 : 3;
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

    // Timber Paladin (Layer 7b): 1 Aura -> 3/3; 2 Auras -> 5/5; 3+ Auras -> 10/10
    if (lowerName === 'timber paladin') {
      let auraCnt = 0;
      for (const aid of state.zones.battlefield) {
        const aw = working.get(aid);
        if (
          aw &&
          !aw.phasedOut &&
          !aw.instance.faceDown &&
          aw.instance.attachedTo === bfId &&
          aw.subtypes.some((s) => s.toLowerCase() === 'aura')
        ) {
          auraCnt++;
        }
      }
      if (auraCnt >= 1) {
        const pt = auraCnt >= 3 ? 10 : auraCnt === 2 ? 5 : 3;
        setters.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          setPower: pt,
          setToughness: pt,
          matches: (t) => !t.phasedOut && t.instance.instanceId === bfId && isWorkingCreature(t),
          description: `Sets base power and toughness to ${pt}/${pt} (${auraCnt} Aura(s) attached).`,
        });
      }
      continue;
    }

    // Generic Oracle-text base P/T setting static abilities (WeakMap-cached per CardData!)
    const basePtSpec = getLayerCardStaticMeta(src).l7bBasePt;
    if (basePtSpec) {
      const { scope, setP, setT } = basePtSpec;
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

  // Oko, Thief of Crowns (+1 indefinite Layer 7b): sets base power and toughness to 3/3
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut || getStringNoteTag(w.instance.notes, '__oko_elk') !== '1') continue;
    const elkTurn = getNumericNoteTag(w.instance.notes, '__oko_elk_turn') ?? w.timestamp.turn;
    const elkSeq = getNumericNoteTag(w.instance.notes, '__oko_elk_seq') ?? w.timestamp.order;
    setters.push({
      sourceInstanceId: bfId,
      sourceName: 'Oko, Thief of Crowns',
      timestamp: { turn: elkTurn, order: elkSeq, subOrder: w.bfIndex },
      setPower: 3,
      setToughness: 3,
      matches: (t) => t.instance.instanceId === bfId && isWorkingCreature(t),
      description: 'Sets base power and toughness to 3/3 (Oko, Thief of Crowns).',
    });
  }

  // Animated creature lands Layer 7b base P/T
  let animLandL7bRe: RegExp | null = null;
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut || !w.instance.notes || !w.instance.notes.includes('__animated_land_eot:')) continue;
    const animMatch = w.instance.notes.match(
      (animLandL7bRe ??= new RegExp(
        `__animated_land_eot:${state.turnNumber}:(\\d+)/(\\d+):([WUBRGC]):([A-Za-z]+)`
      ))
    );
    if (animMatch) {
      const pVal = parseInt(animMatch[1], 10);
      const tVal = parseInt(animMatch[2], 10);
      setters.push({
        sourceInstanceId: bfId,
        sourceName: w.activeName,
        timestamp: {
          turn: state.turnNumber,
          order: Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 1,
        },
        setPower: pVal,
        setToughness: tVal,
        matches: (t) => t.instance.instanceId === bfId,
        description: `Sets base power and toughness to ${pVal}/${tVal} until end of turn.`,
      });
    }
  }

  // Turn-scoped EOT animated creatures Layer 7b base P/T (e.g. Firdoch Core / Tough Cookie -> 4/4 until EOT),
  // plus Sorceress Queen (0/2 EOT), Shadow Puppeteers (4/4 Dragon EOT), and PuPu UFO (base power = Towns EOT).
  let animCreaL7bRe: RegExp | null = null;
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut || !w.instance.notes) continue;
    const notes = w.instance.notes;
    if (notes.includes('__animated_creature_turn:')) {
      const animCreaMatch = notes.match(
        (animCreaL7bRe ??= new RegExp(
          `__animated_creature_turn:${state.turnNumber}(?::(\\d+)/(\\d+))?(?:@(\\d+))?(?:\\s*\\||$)`
        ))
      );
      if (animCreaMatch) {
        const pVal = animCreaMatch[1] ? parseInt(animCreaMatch[1], 10) : 4;
        const tVal = animCreaMatch[2] ? parseInt(animCreaMatch[2], 10) : 4;
        const animSeq = animCreaMatch[3]
          ? parseInt(animCreaMatch[3], 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 1;
        setters.push({
          sourceInstanceId: bfId,
          sourceName: w.activeName,
          timestamp: { turn: state.turnNumber, order: animSeq, subOrder: w.bfIndex },
          setPower: pVal,
          setToughness: tVal,
          matches: (t) => t.instance.instanceId === bfId && isWorkingCreature(t),
          description: `Sets base power and toughness to ${pVal}/${tVal} until end of turn.`,
        });
      }
    }
    const sqRaw = getStringNoteTag(notes, '__sorceress_queen_eot');
    if (sqRaw) {
      const [sqTurnStr, sqSeqStr] = sqRaw.split('@');
      if (sqTurnStr === String(state.turnNumber)) {
        const sqSeq = sqSeqStr
          ? parseInt(sqSeqStr, 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 2;
        setters.push({
          sourceInstanceId: bfId,
          sourceName: 'Sorceress Queen',
          timestamp: { turn: state.turnNumber, order: sqSeq, subOrder: w.bfIndex },
          setPower: 0,
          setToughness: 2,
          matches: (t) => t.instance.instanceId === bfId && isWorkingCreature(t),
          description: 'Sets base power and toughness to 0/2 until end of turn (Sorceress Queen).',
        });
      }
    }
    const sdL7Raw = getStringNoteTag(notes, '__shadow_dragon_eot');
    if (sdL7Raw) {
      const [sdTurnStr, sdSeqStr] = sdL7Raw.split('@');
      if (sdTurnStr === String(state.turnNumber)) {
        const sdSeq = sdSeqStr
          ? parseInt(sdSeqStr, 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 2;
        setters.push({
          sourceInstanceId: bfId,
          sourceName: 'Shadow Puppeteers',
          timestamp: { turn: state.turnNumber, order: sdSeq, subOrder: w.bfIndex },
          setPower: 4,
          setToughness: 4,
          matches: (t) => t.instance.instanceId === bfId && isWorkingCreature(t),
          description: 'Sets base power and toughness to 4/4 until end of turn (Shadow Puppeteers).',
        });
      }
    }
    const pupuTag = getStringNoteTag(notes, '__pupu_base_pow_eot');
    if (pupuTag) {
      const [turnStr, powStr, pupuSeqStr] = pupuTag.split('@');
      if (turnStr === String(state.turnNumber)) {
        const pVal = Math.max(0, parseInt(powStr ?? '0', 10) || 0);
        const pupuSeq = pupuSeqStr
          ? parseInt(pupuSeqStr, 10)
          : Math.max(state.actionSequence, state.zones.battlefield.length) + w.bfIndex + 2;
        setters.push({
          sourceInstanceId: bfId,
          sourceName: 'PuPu UFO',
          timestamp: { turn: state.turnNumber, order: pupuSeq, subOrder: w.bfIndex },
          setPower: pVal,
          setToughness: null,
          matches: (t) => t.instance.instanceId === bfId && isWorkingCreature(t),
          description: `Sets base power to ${pVal} until end of turn (PuPu UFO).`,
        });
      }
    }
  }

  setters.sort((a, b) => compareTimestamps(a.timestamp, b.timestamp));

  for (const eff of setters) {
    for (const bfId of state.zones.battlefield) {
      const target = working.get(bfId);
      if (!target || !eff.matches(target)) continue;
      target.power = eff.setPower;
      target.basePower = eff.setPower;
      if (eff.setToughness !== null) {
        target.toughness = eff.setToughness;
        target.baseToughness = eff.setToughness;
      }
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
    const { basePower: bp, baseToughness: bt } = getEffectiveManualBasePT(target.instance, state.turnNumber);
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
    if (!src || src.phasedOut || src.abilitiesRemoved || src.instance.faceDown) continue;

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

    // Bad Moon: "Black creatures get +1/+1." (symmetric!)
    if (lowerName === 'bad moon') {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) => !t.phasedOut && isWorkingCreature(t) && t.colors.includes('B'),
      });
      continue;
    }

    // Favorable Winds: "Creatures you control with flying get +1/+1."
    if (lowerName === 'favorable winds') {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          t.instance.controllerId === src.instance.controllerId &&
          t.keywords.has('flying'),
      });
      continue;
    }

    // Angel of Vitality: "This creature gets +2/+2 as long as you have 25 or more life."
    if (lowerName === 'angel of vitality') {
      const ctrl = state.players.find((p) => p.id === src.instance.controllerId);
      if (ctrl && ctrl.life >= 25) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: 2,
          toughnessDelta: 2,
          matches: (t) => t.instance.instanceId === bfId,
        });
      }
      continue;
    }

    // Luxior, Giada's Gift: "Equipped permanent gets +1/+1 for each counter on it."
    if (lowerName === "luxior, giada's gift" && src.instance.attachedTo) {
      const host = working.get(src.instance.attachedTo);
      if (host && !host.phasedOut && isWorkingCreature(host)) {
        let counterTotal = 0;
        const hostCounters = host.instance.counters;
        if (hostCounters) {
          for (const k in hostCounters) {
            if (!k.startsWith('__') && hostCounters[k] > 0) {
              counterTotal += hostCounters[k];
            }
          }
        }
        if (counterTotal > 0) {
          mods.push({
            sourceInstanceId: bfId,
            sourceName: src.activeName,
            timestamp: src.timestamp,
            powerDelta: counterTotal,
            toughnessDelta: counterTotal,
            matches: (t) => t.instance.instanceId === src.instance.attachedTo,
          });
        }
      }
      continue;
    }

    // Righteous Valkyrie: "As long as you have at least 7 life more than your starting life total, creatures you control get +2/+2."
    if (lowerName === 'righteous valkyrie') {
      const ctrl = state.players.find((p) => p.id === src.instance.controllerId);
      const threshold = (state.settings?.startingLife ?? 40) + 7;
      if (ctrl && ctrl.life >= threshold) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: 2,
          toughnessDelta: 2,
          matches: (t) => !t.phasedOut && isWorkingCreature(t) && t.instance.controllerId === src.instance.controllerId,
        });
      }
      continue;
    }

    // Ancestral Mask: Enchanted creature gets +2/+2 for each other enchantment on the battlefield
    if (lowerName === 'ancestral mask' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      let otherEnch = 0;
      for (const bid of state.zones.battlefield) {
        if (bid === bfId) continue;
        const bw = working.get(bid);
        if (bw && !bw.phasedOut && isWorkingEnchantment(bw)) otherEnch++;
      }
      if (otherEnch > 0) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: otherEnch * 2,
          toughnessDelta: otherEnch * 2,
          matches: (t) => !t.phasedOut && t.instance.instanceId === hostId && isWorkingCreature(t),
        });
      }
      continue;
    }

    // Auramancer's Guise: Enchanted creature gets +2/+2 for each Aura attached to it
    if (lowerName === "auramancer's guise" && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      let auraCount = 0;
      for (const bid of state.zones.battlefield) {
        const bw = working.get(bid);
        if (
          bw &&
          !bw.phasedOut &&
          bw.instance.attachedTo === hostId &&
          bw.subtypes.some((s) => s.toLowerCase() === 'aura')
        ) {
          auraCount++;
        }
      }
      if (auraCount > 0) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: auraCount * 2,
          toughnessDelta: auraCount * 2,
          matches: (t) => !t.phasedOut && t.instance.instanceId === hostId && isWorkingCreature(t),
        });
      }
      continue;
    }

    // Combat Research: As long as enchanted creature is legendary, it gets +1/+1
    if (lowerName === 'combat research' && src.instance.attachedTo) {
      const hostId = src.instance.attachedTo;
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut &&
          t.instance.instanceId === hostId &&
          isWorkingCreature(t) &&
          t.supertypes.includes('Legendary'),
      });
      continue;
    }

    // Legion's Initiative: Red creatures you control get +1/+0; White creatures you control get +0/+1
    if (lowerName === "legion's initiative") {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 0,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          t.instance.controllerId === src.instance.controllerId &&
          t.colors.includes('R'),
      });
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 0,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          t.instance.controllerId === src.instance.controllerId &&
          t.colors.includes('W'),
      });
      continue;
    }

    // Valley Questcaller: Other Rabbits, Bats, Birds, and Mice you control get +1/+1
    if (lowerName === 'valley questcaller') {
      const vqSubs = new Set(['rabbit', 'bat', 'bird', 'mouse']);
      const vqCtrl = src.instance.controllerId;
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          t.instance.instanceId !== bfId &&
          t.instance.controllerId === vqCtrl &&
          (t.subtypes.some((s) => vqSubs.has(s.toLowerCase())) || t.keywords.has('changeling')),
      });
      continue;
    }

    // Paladin Class (Level 2+): Creatures you control get +1/+1
    if (lowerName === 'paladin class') {
      const curLvl = getNumericNoteTag(src.instance.notes, '__class_level') ?? 1;
      if (curLvl >= 2) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: 1,
          toughnessDelta: 1,
          matches: (t) =>
            !t.phasedOut &&
            isWorkingCreature(t) &&
            t.instance.controllerId === src.instance.controllerId,
        });
      }
      continue;
    }

    // Mirror Box: Legendary creatures you control get +1/+1; each nontoken creature you control gets +1/+1 for each other creature you control with the same name
    if (lowerName === 'mirror box') {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut &&
          isWorkingCreature(t) &&
          t.instance.controllerId === src.instance.controllerId &&
          t.supertypes.includes('Legendary'),
      });
      const nameCounts = new Map<string, number>();
      for (const bid of state.zones.battlefield) {
        const bw = working.get(bid);
        if (
          !bw ||
          bw.phasedOut ||
          bw.instance.faceDown ||
          bw.instance.controllerId !== src.instance.controllerId ||
          !isWorkingCreature(bw)
        ) {
          continue;
        }
        const nm = bw.activeName.trim().toLowerCase();
        if (nm) nameCounts.set(nm, (nameCounts.get(nm) ?? 0) + 1);
      }
      for (const bid of state.zones.battlefield) {
        const bw = working.get(bid);
        if (
          !bw ||
          bw.phasedOut ||
          bw.instance.faceDown ||
          bw.instance.isToken ||
          bw.instance.controllerId !== src.instance.controllerId ||
          !isWorkingCreature(bw)
        ) {
          continue;
        }
        const nm = bw.activeName.trim().toLowerCase();
        const others = nm ? Math.max(0, (nameCounts.get(nm) ?? 0) - 1) : 0;
        if (others > 0) {
          mods.push({
            sourceInstanceId: bfId,
            sourceName: src.activeName,
            timestamp: src.timestamp,
            powerDelta: others,
            toughnessDelta: others,
            matches: (t) => t.instance.instanceId === bid,
          });
        }
      }
      continue;
    }

    // Banner of Kinship: Creatures you control of the chosen type get +1/+1 for each fellowship counter on it
    if (lowerName === 'banner of kinship') {
      const fellowship = src.instance.counters['fellowship'] ?? 0;
      const chosenType = (getStringNoteTag(src.instance.notes, '__chosen_type') ?? '').trim().toLowerCase();
      if (fellowship > 0 && chosenType) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: fellowship,
          toughnessDelta: fellowship,
          matches: (t) =>
            !t.phasedOut &&
            isWorkingCreature(t) &&
            t.instance.controllerId === src.instance.controllerId &&
            (t.subtypes.some((s) => s.toLowerCase() === chosenType) ||
              t.keywords.has('changeling')),
        });
      }
      continue;
    }

    // Karnstruct token ("This token/creature gets +1/+1 for each artifact you control.")
    if (
      /gets\s+\+1\/\+1\s+for\s+each\s+artifact\s+you\s+control/i.test(src.activeOracleText) &&
      isWorkingCreature(src)
    ) {
      let ownArtifacts = 0;
      for (const bid of state.zones.battlefield) {
        const bw = working.get(bid);
        if (bw && !bw.phasedOut && bw.instance.controllerId === src.instance.controllerId && isWorkingArtifact(bw)) {
          ownArtifacts++;
        }
      }
      if (ownArtifacts > 0) {
        mods.push({
          sourceInstanceId: bfId,
          sourceName: src.activeName,
          timestamp: src.timestamp,
          powerDelta: ownArtifacts,
          toughnessDelta: ownArtifacts,
          matches: (t) => t.instance.instanceId === bfId,
        });
      }
    }

    if (!NAMED_LAYER_6_OR_7_SOURCES.has(lowerName)) {
      const meta = getLayerCardStaticMeta(src);
      const l7cAnthems = meta.l7cAnthems;
      for (let i = 0; i < l7cAnthems.length; i++) {
        const act = l7cAnthems[i];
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

      // Also catch symmetric / opponent-scoped static anthems not yet parsed by compiler
      if (meta.l7cOppDebuff) {
        const { scope, pMod, tMod } = meta.l7cOppDebuff;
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

    // Don Andres, the Renegade (Layer 7c): stolen creatures get +2/+2
    if (lowerName === 'don andres, the renegade') {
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
          t.instance.ownerId !== src.instance.controllerId,
      });
    }

    // Elvish Champion (Layer 7c): Other Elf creatures get +1/+1
    if (lowerName === 'elvish champion') {
      mods.push({
        sourceInstanceId: bfId,
        sourceName: src.activeName,
        timestamp: src.timestamp,
        powerDelta: 1,
        toughnessDelta: 1,
        matches: (t) =>
          !t.phasedOut &&
          t.instance.instanceId !== bfId &&
          isWorkingCreature(t) &&
          (t.subtypes.some((s) => s.toLowerCase() === 'elf') || t.keywords.has('changeling')),
      });
    }
  }

  // Elspeth, Sun's Champion (-7) Emblem (Layer 7c): "Creatures you control get +2/+2 and have flying." (stackable!)
  for (let pi = 0; pi < state.players.length; pi++) {
    const pl = state.players[pi];
    if (pl.eliminated) continue;
    const emb = getElspethSunsChampionEmblemState(state, pl.id);
    if (emb.count <= 0) continue;
    const ownerPlayerId = pl.id;
    const latestTs = emb.timestamps[emb.timestamps.length - 1] ?? { turn: 0, order: 0 };
    mods.push({
      sourceInstanceId: emb.sourceInstanceId ?? `emblem_elspeth_suns_champion_${ownerPlayerId}`,
      sourceName: "Elspeth, Sun's Champion Emblem",
      timestamp: latestTs,
      powerDelta: 2 * emb.count,
      toughnessDelta: 2 * emb.count,
      matches: (t) => !t.phasedOut && isWorkingCreature(t) && t.instance.controllerId === ownerPlayerId,
    });
  }

  mods.sort((a, b) => compareTimestamps(a.timestamp, b.timestamp));

  // Apply battlefield static P/T mods
  for (const mod of mods) {
    for (const bfId of state.zones.battlefield) {
      const target = working.get(bfId);
      if (!target || !mod.matches(target)) continue;
      if (target.power === null) {
        target.power = 0;
        if (target.basePower === null) target.basePower = 0;
      }
      if (target.toughness === null) {
        target.toughness = 0;
        if (target.baseToughness === null) target.baseToughness = 0;
      }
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

    if (target.power === null) {
      target.power = 0;
      if (target.basePower === null) target.basePower = 0;
    }
    if (target.toughness === null) {
      target.toughness = 0;
      if (target.baseToughness === null) target.baseToughness = 0;
    }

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
    const instCounters = inst.counters;
    if (instCounters) {
      for (const counterKey in instCounters) {
        const count = instCounters[counterKey];
        if (!count) continue;
        if (counterKey === '+1/+1') {
          hasPtCounters = true;
          totalCounterP += count;
          totalCounterT += count;
        } else if (counterKey === '-1/-1') {
          hasPtCounters = true;
          totalCounterP -= count;
          totalCounterT -= count;
        } else {
          const ptMatch = counterKey.match(/^([+-]\d+)\/([+-]\d+)$/);
          if (ptMatch) {
            hasPtCounters = true;
            totalCounterP += count * parseInt(ptMatch[1], 10);
            totalCounterT += count * parseInt(ptMatch[2], 10);
          }
        }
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
  let attachmentSwitches: Map<string, Array<{ id: string; name: string; ts: LayerTimestamp }>> | null = null;
  for (const bfId of state.zones.battlefield) {
    const src = working.get(bfId);
    if (!src || src.phasedOut || src.abilitiesRemoved || src.instance.faceDown) continue;
    if (src.instance.attachedTo && getLayerCardStaticMeta(src).isAttachmentPtSwitcher) {
      if (!attachmentSwitches) attachmentSwitches = new Map();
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
    const notes = target.instance.notes;
    if (typeof notes === 'string' && notes.length > 0 && notes.toLowerCase().includes('__switch_pt')) {
      const tokens = notes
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
    const attached = attachmentSwitches?.get(bfId);
    const totalSwitches = counterSwitches + noteSwitch + (attached ? attached.length : 0);

    if (totalSwitches > 0) {
      if (totalSwitches % 2 === 1) {
        const oldP = target.power;
        target.power = target.toughness;
        target.toughness = oldP;
      }
      target.appliedEffects.push({
        layer: '7d',
        sourceInstanceId: attached?.[0]?.id ?? bfId,
        sourceName: attached?.[0]?.name ?? 'P/T Switch Effect',
        description: `Switched power and toughness (${totalSwitches}x -> ${target.power}/${target.toughness}).`,
        timestamp: attached?.[0]?.ts ?? { turn: state.turnNumber, order: target.bfIndex },
      });
    }
  }
}

interface ActiveEnteredTappedStax {
  instanceId: string;
  controllerId: string;
  kind: 'blind_obedience' | 'kismet' | 'authority' | 'thalia' | 'root_maze';
}

interface EnteredTappedStaxContext {
  stax: ActiveEnteredTappedStax[];
  hasMycosynth: boolean;
  ashayaControllers: Set<string>;
}

function collectEnteredTappedStaxContext(
  state: GameState,
  working: Map<string, WorkingCardState>
): EnteredTappedStaxContext | null {
  let stax: ActiveEnteredTappedStax[] | null = null;
  let hasMycosynth = false;
  let ashayaControllers: Set<string> | null = null;

  for (const bfId of state.zones.battlefield) {
    const perm = working.get(bfId);
    if (!perm || perm.phasedOut || perm.abilitiesRemoved) continue;
    const lower = perm.activeName.trim().toLowerCase();
    if (lower === 'mycosynth lattice') {
      hasMycosynth = true;
    } else if (lower === 'ashaya, soul of the wild') {
      (ashayaControllers ??= new Set()).add(perm.instance.controllerId);
    } else if (lower === 'blind obedience') {
      (stax ??= []).push({ instanceId: bfId, controllerId: perm.instance.controllerId, kind: 'blind_obedience' });
    } else if (lower === 'kismet' || lower === 'frozen aether' || lower === 'loxodon gatekeeper') {
      (stax ??= []).push({ instanceId: bfId, controllerId: perm.instance.controllerId, kind: 'kismet' });
    } else if (lower === 'authority of the consuls') {
      (stax ??= []).push({ instanceId: bfId, controllerId: perm.instance.controllerId, kind: 'authority' });
    } else if (lower === 'thalia, heretic cathar') {
      (stax ??= []).push({ instanceId: bfId, controllerId: perm.instance.controllerId, kind: 'thalia' });
    } else if (lower === 'root maze') {
      (stax ??= []).push({ instanceId: bfId, controllerId: perm.instance.controllerId, kind: 'root_maze' });
    }
  }

  if (!stax) return null;
  return {
    stax,
    hasMycosynth,
    ashayaControllers: ashayaControllers ?? new Set(),
  };
}

/**
 * Determine whether `target` has an entered-tapped replacement override active from battlefield stax
 * (Blind Obedience, Kismet, Frozen Aether, Authority of the Consuls, Thalia, Root Maze).
 */
function computeEnteredTappedOverrideFast(
  target: WorkingCardState,
  ctx: EnteredTappedStaxContext | null
): boolean {
  if (!ctx) return false;
  let isArt = isWorkingArtifact(target);
  const isCrea = isWorkingCreature(target);
  let isLnd = isWorkingLand(target);
  const isBasic = isWorkingBasicLand(target);

  // CR 614.12 lookahead when permanent is not yet on the battlefield
  if (target.instance.zone !== 'battlefield') {
    if (ctx.hasMycosynth) isArt = true;
    if (!target.instance.isToken && isCrea && ctx.ashayaControllers.has(target.instance.controllerId)) {
      isLnd = true;
    }
  }

  for (let i = 0; i < ctx.stax.length; i++) {
    const s = ctx.stax[i];
    if (s.instanceId === target.instance.instanceId) continue;
    const isOpponent = s.controllerId !== target.instance.controllerId;
    if (s.kind === 'blind_obedience' && isOpponent && (isArt || isCrea)) return true;
    if (s.kind === 'kismet' && isOpponent && (isArt || isCrea || isLnd)) return true;
    if (s.kind === 'authority' && isOpponent && isCrea) return true;
    if (s.kind === 'thalia' && isOpponent && (isCrea || (isLnd && !isBasic))) return true;
    if (s.kind === 'root_maze' && (isArt || isLnd)) return true;
  }

  return false;
}

interface CachedBaseFaceTemplate {
  activeName: string;
  activeOracleText: string;
  activeManaCost: string;
  isTokenPrefix: boolean;
  supertypes: readonly string[];
  cardTypes: readonly string[];
  subtypes: readonly string[];
  canonicalTypeLine: string;
  colors: readonly ManaColor[];
  producedMana: readonly ManaColor[];
  keywordEntries: ReadonlyArray<readonly [string, string]>;
  powerSpec: StarStatSpec;
  toughnessSpec: StarStatSpec;
  initialPower: number | null;
  initialToughness: number | null;
}

interface CachedBaseFaceRoot {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  manaCost: string | undefined;
  power: string | undefined;
  toughness: string | undefined;
  keywords: readonly string[] | undefined;
  producedMana: readonly ManaColor[] | undefined;
  colors: readonly ManaColor[] | undefined;
  cardFaces: CardInstance['card']['cardFaces'];
  defaultFace: CachedBaseFaceTemplate | null;
  extraFaces?: Map<number, CachedBaseFaceTemplate>;
}

const baseFaceTemplateCache = new WeakMap<CardInstance['card'], CachedBaseFaceRoot>();

function buildBaseFaceTemplate(instance: CardInstance): CachedBaseFaceTemplate {
  const face = getEffectiveFace(instance);
  const parsedTypeCached = parseTypeLineCached(face.typeLine);
  const powerSpec = parseStarStat(face.power);
  const toughnessSpec = parseStarStat(face.toughness);

  const hasCreatureType = parsedTypeCached.cardTypes.includes('Creature');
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

  const kwMap = new Map<string, string>();
  for (const kw of instance.card.keywords ?? []) {
    const trimmed = kw.trim();
    if (trimmed) kwMap.set(trimmed.toLowerCase(), trimmed);
  }
  for (const protKw of extractOracleProtectionKeywords(face.oracleText)) {
    kwMap.set(protKw.toLowerCase(), protKw);
  }
  if (face.name.trim().toLowerCase() === 'spectrum sentinel') {
    kwMap.set('protection from multicolored', 'Protection from multicolored');
  }
  const keywordEntries: Array<readonly [string, string]> = [];
  for (const [k, v] of kwMap) {
    keywordEntries.push([k, v]);
  }

  const rawProduced: ManaColor[] = [...(instance.card.producedMana ?? [])];
  for (const sub of parsedTypeCached.subtypes) {
    if (BASIC_SUBTYPE_TO_MANA[sub]) {
      addUnique(rawProduced, BASIC_SUBTYPE_TO_MANA[sub]);
    }
  }
  const producedMana = sortManaColors(rawProduced, true);

  const rawColors: ManaColor[] = [];
  for (const c of face.colors ?? []) {
    if (c !== 'C') rawColors.push(c);
  }
  const colors = sortManaColors(rawColors, false);

  return {
    activeName: face.name,
    activeOracleText: face.oracleText,
    activeManaCost: face.manaCost,
    isTokenPrefix: parsedTypeCached.isTokenPrefix,
    supertypes: parsedTypeCached.supertypes,
    cardTypes: parsedTypeCached.cardTypes,
    subtypes: parsedTypeCached.subtypes,
    canonicalTypeLine: parsedTypeCached.canonicalTypeLine,
    colors,
    producedMana,
    keywordEntries,
    powerSpec,
    toughnessSpec,
    initialPower,
    initialToughness,
  };
}

function getBaseFaceTemplate(instance: CardInstance): CachedBaseFaceTemplate {
  const card = instance.card;
  const faceIdx = instance.activeFaceIndex;
  let root = baseFaceTemplateCache.get(card);
  if (
    !root ||
    root.name !== card.name ||
    root.typeLine !== card.typeLine ||
    root.oracleText !== card.oracleText ||
    root.manaCost !== card.manaCost ||
    root.power !== card.power ||
    root.toughness !== card.toughness ||
    root.keywords !== card.keywords ||
    root.producedMana !== card.producedMana ||
    root.colors !== card.colors ||
    root.cardFaces !== card.cardFaces
  ) {
    root = {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      manaCost: card.manaCost,
      power: card.power,
      toughness: card.toughness,
      keywords: card.keywords,
      producedMana: card.producedMana,
      colors: card.colors,
      cardFaces: card.cardFaces,
      defaultFace: null,
    };
    baseFaceTemplateCache.set(card, root);
  }
  if (faceIdx === undefined) {
    if (!root.defaultFace) {
      root.defaultFace = buildBaseFaceTemplate(instance);
    }
    return root.defaultFace;
  }
  let extra = root.extraFaces;
  if (!extra) {
    extra = new Map<number, CachedBaseFaceTemplate>();
    root.extraFaces = extra;
  }
  let tmpl = extra.get(faceIdx);
  if (!tmpl) {
    tmpl = buildBaseFaceTemplate(instance);
    extra.set(faceIdx, tmpl);
  }
  return tmpl;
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
  const bf = state.zones.battlefield;
  const cards = state.cards;
  const bfOnlyNoExtras = Boolean(
    options?.battlefieldOnly && (!options.includeInstanceIds || options.includeInstanceIds.length === 0)
  );

  // Layer 0 / Layer 1: Baseline copiable characteristics (including face-down & DFC active face)
  const working = new Map<string, WorkingCardState>();

  const initWorkingEntry = (instanceId: string, instance: CardInstance, bfIndex: number) => {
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
        canonicalTypeLine: 'Creature',
        colors: [],
        producedMana: [],
        layerGrantedMana: [],
        producedManaDirty: false,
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
      return;
    }

    const base = getBaseFaceTemplate(instance);
    const keywords = new Map<string, string>();
    const kwEntries = base.keywordEntries;
    for (let k = 0; k < kwEntries.length; k++) {
      keywords.set(kwEntries[k][0], kwEntries[k][1]);
    }

    let cardTypes = base.cardTypes.length === 0 ? [] : base.cardTypes.slice();
    let supertypes = base.supertypes.length === 0 ? [] : base.supertypes.slice();
    let subtypes = base.subtypes.length === 0 ? [] : base.subtypes.slice();
    let activeName = base.activeName;
    let activeManaCost = base.activeManaCost;
    let colors = base.colors.length === 0 ? [] : base.colors.slice();
    let canonicalTypeLine: string | null = base.canonicalTypeLine;
    let powerSpec = base.powerSpec;
    let toughnessSpec = base.toughnessSpec;
    let initialPower = base.initialPower;
    let initialToughness = base.initialToughness;
    const appliedEffects: AppliedLayerEffect[] = [];

    // CR 613.2a / 707.5 Layer 1 Copy Effect: non-destructive Clone values applied in Layer 1 BEFORE Layer 4/6/7b!
    // Supports BOTH structured `clone_card_types`/`clone_subtypes` tags AND `sakashima_copy_type` type-line tags
    // as well as temporary until-EOT copy effects (Cursed Mirror)!
    const isCursedMirrorCopy =
      instance.zone === 'battlefield' &&
      getStringNoteTag(instance.notes, '__cursed_mirror_copy_turn') === String(state.turnNumber);
    if (
      instance.zone === 'battlefield' &&
      ((instance.counters?.['__sakashima_clone_active'] ?? 0) > 0 || isCursedMirrorCopy)
    ) {
      const readCloneTag = (key: string): string | undefined => {
        const notes = instance.notes;
        if (!notes) return undefined;
        const prefix = `__${key}:`;
        if (!notes.includes(prefix)) return undefined;
        for (const part of notes.split(' | ')) {
          const t = part.trim();
          if (t.startsWith(prefix)) return t.slice(prefix.length);
        }
        return undefined;
      };
      const copyName = readCloneTag('sakashima_copy_name');
      if (copyName !== undefined) {
        activeName = copyName;
      }
      const copySrcId = readCloneTag('sakashima_copy_source_id');
      const copySrcInst = copySrcId ? state.cards[copySrcId] : undefined;
      if (copySrcInst) {
        const srcFaceIdx = copySrcInst.activeFaceIndex ?? 0;
        activeManaCost =
          copySrcInst.card.cardFaces && copySrcInst.card.cardFaces.length > 0 && copySrcInst.card.cardFaces[srcFaceIdx]?.manaCost !== undefined
            ? copySrcInst.card.cardFaces[srcFaceIdx].manaCost!
            : (copySrcInst.card.cardFaces?.[0]?.manaCost ?? copySrcInst.card.manaCost ?? '');
      }
      const copyTypeLineRaw = readCloneTag('sakashima_copy_type');
      if (copyTypeLineRaw) {
        const parsedCopy = parseTypeLineCached(copyTypeLineRaw);
        supertypes = parsedCopy.supertypes.slice();
        cardTypes = parsedCopy.cardTypes.slice();
        subtypes = parsedCopy.subtypes.slice();
        canonicalTypeLine = parsedCopy.canonicalTypeLine;
      }
      const copyCardTypesRaw = readCloneTag('clone_card_types');
      if (copyCardTypesRaw !== undefined) {
        cardTypes = [];
        for (const ct of copyCardTypesRaw.split(',')) {
          const trimmed = ct.trim();
          if (trimmed) addUnique(cardTypes, trimmed);
        }
      }
      if (readCloneTag('clone_is_artifact') === '1') {
        addUnique(cardTypes, 'Artifact');
      }
      const copySubtypesRaw = readCloneTag('clone_subtypes');
      if (copySubtypesRaw !== undefined) {
        subtypes = copySubtypesRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
      if (readCloneTag('clone_is_illusion') === '1') {
        addUnique(subtypes, 'Illusion');
      }
      if (readCloneTag('clone_is_bird') === '1') {
        addUnique(subtypes, 'Bird');
      }
      const copyLegRaw = readCloneTag('clone_is_legendary') ?? readCloneTag('sakashima_copy_legendary');
      if (readCloneTag('nonlegendary_copy') === '1' || readCloneTag('nonlegendary_clone') === '1' || copyLegRaw === '0') {
        const legIdx = supertypes.indexOf('Legendary');
        if (legIdx !== -1) supertypes.splice(legIdx, 1);
      } else if (copyLegRaw === '1') {
        addUnique(supertypes, 'Legendary');
      }
      const copyColorsRaw = readCloneTag('sakashima_copy_colors');
      if (copyColorsRaw !== undefined) {
        colors = copyColorsRaw
          .split(',')
          .map((c) => c.trim())
          .filter((c): c is ManaColor => c === 'W' || c === 'U' || c === 'B' || c === 'R' || c === 'G');
      }
      keywords.clear();
      const copyKwsRaw = readCloneTag('sakashima_copy_kws');
      if (copyKwsRaw) {
        for (const kw of copyKwsRaw.split('|')) {
          const trimmed = kw.trim();
          if (trimmed) keywords.set(trimmed.toLowerCase(), trimmed);
        }
      }
      if (copySrcInst) {
        const srcOracle = getEffectiveFace(copySrcInst).oracleText ?? '';
        for (const protKw of extractOracleProtectionKeywords(srcOracle)) {
          keywords.set(protKw.toLowerCase(), protKw);
        }
      }
      if (activeName?.trim().toLowerCase() === 'spectrum sentinel') {
        keywords.set('protection from multicolored', 'Protection from multicolored');
      }
      const copyPowRaw = readCloneTag('sakashima_copy_pow');
      const copyTghRaw = readCloneTag('sakashima_copy_tgh');
      if (cardTypes.includes('Creature') && copyPowRaw !== undefined && copyTghRaw !== undefined) {
        const cp = parseInt(copyPowRaw, 10);
        const ct = parseInt(copyTghRaw, 10);
        if (!Number.isNaN(cp) && !Number.isNaN(ct)) {
          powerSpec = { hasStar: false, offset: 0, fixedValue: cp };
          toughnessSpec = { hasStar: false, offset: 0, fixedValue: ct };
          initialPower = cp;
          initialToughness = ct;
        }
      } else if (!cardTypes.includes('Creature')) {
        powerSpec = { hasStar: false, offset: 0, fixedValue: null };
        toughnessSpec = { hasStar: false, offset: 0, fixedValue: null };
        initialPower = null;
        initialToughness = null;
      }
      canonicalTypeLine = null;
      appliedEffects.push({
        layer: '1',
        sourceInstanceId: instanceId,
        sourceName: instance.card.name,
        description: activeName ? `Copy of ${activeName}.` : 'Copy of face-down creature (2/2).',
        timestamp: getPermanentTimestamp(instance, bfIndex),
      });
    }
    // CR 702.122: Crewed Vehicles & active base-P/T-animated permanents are Creatures prior to Layer 4 overrides (e.g. Song of the Dryads).
    const initManualBase = getEffectiveManualBasePT(instance, state.turnNumber);
    if (
      instance.zone === 'battlefield' &&
      !cardTypes.includes('Creature') &&
      ((initManualBase.basePower !== undefined && initManualBase.baseToughness !== undefined) ||
        isCrewedVehicle(instance, state.turnNumber))
    ) {
      cardTypes.push('Creature');
      canonicalTypeLine = null;
    }

    working.set(instanceId, {
      instance,
      activeName,
      activeOracleText: base.activeOracleText,
      activeManaCost,
      isTokenPrefix: base.isTokenPrefix,
      supertypes,
      cardTypes,
      subtypes,
      canonicalTypeLine,
      colors,
      producedMana: base.producedMana.length === 0 ? [] : base.producedMana.slice(),
      layerGrantedMana: [],
      producedManaDirty: false,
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
      appliedEffects,
    });
  };

  if (bfOnlyNoExtras) {
    for (let i = 0; i < bf.length; i++) {
      const bfId = bf[i];
      const instance = cards[bfId];
      if (instance) initWorkingEntry(bfId, instance, i);
    }
  } else {
    const bfIndexMap = new Map<string, number>();
    for (let i = 0; i < bf.length; i++) {
      bfIndexMap.set(bf[i], i);
    }
    if (options?.battlefieldOnly) {
      for (let i = 0; i < bf.length; i++) {
        const bfId = bf[i];
        const instance = cards[bfId];
        if (instance) initWorkingEntry(bfId, instance, i);
      }
      if (options.includeInstanceIds) {
        for (const extraId of options.includeInstanceIds) {
          if (!bfIndexMap.has(extraId)) {
            const instance = cards[extraId];
            if (instance) initWorkingEntry(extraId, instance, -1);
          }
        }
      }
    } else {
      for (const id in cards) {
        initWorkingEntry(id, cards[id], bfIndexMap.get(id) ?? -1);
      }
    }
  }

  // Layer 4: Type-changing effects (CR 613.8 dependency + CR 613.7 timestamp)
  const layer4Effects = collectLayer4Effects(state, working);
  resolveLayerEffectsWithDependencies(layer4Effects, working);

  // CR 702.122: Crewed Vehicles, Manual Base P/T Overrides, and per-instance granted subtypes (e.g. Excava Spirit reanimation) in Layer 4
  for (const bfId of state.zones.battlefield) {
    const w = working.get(bfId);
    if (!w || w.phasedOut) continue;
    if (
      isCrewedVehicle(w.instance, state.turnNumber) &&
      !w.cardTypes.includes('Creature') &&
      !w.layer4StrippedCreature
    ) {
      w.cardTypes.push('Creature');
      w.canonicalTypeLine = null;
      w.appliedEffects.push({
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Crew',
        description: 'Animated as a Creature via Crew until end of turn.',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 1 },
      });
    } else if (
      (() => {
        const mb = getEffectiveManualBasePT(w.instance, state.turnNumber);
        return mb.basePower !== undefined && mb.baseToughness !== undefined;
      })() &&
      !w.cardTypes.includes('Creature') &&
      !w.layer4StrippedCreature
    ) {
      w.cardTypes.push('Creature');
      w.canonicalTypeLine = null;
      w.appliedEffects.push({
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Manual Base P/T Override',
        description: 'Animated as a Creature via manual base P/T override.',
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 1 },
      });
    }
    const notes = w.instance.notes;
    if (notes && notes.includes('__granted_subtypes:')) {
      for (const part of notes.split(' | ')) {
        const trimmed = part.trim();
        if (!trimmed.startsWith('__granted_subtypes:')) continue;
        const rawSubs = trimmed.slice('__granted_subtypes:'.length).split(',');
        for (const rawSub of rawSubs) {
          const sub = rawSub.trim();
          if (sub && !w.subtypes.some((s) => s.toLowerCase() === sub.toLowerCase())) {
            w.subtypes.push(sub);
            w.canonicalTypeLine = null;
            w.appliedEffects.push({
              layer: '4',
              sourceInstanceId: bfId,
              sourceName: w.activeName,
              description: `Gains ${sub} subtype in addition to its other types.`,
              timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 1 },
            });
          }
        }
      }
    }
    // Manual Tabletop Layer 4 Type/Subtype Overrides (`__manual_typeline`, `__manual_add_types`, `__manual_rem_types`)
    const manualType = getManualTypeOverride(w.instance, state.turnNumber);
    if (manualType) {
      if (manualType.typeLineOverride !== undefined) {
        const parsed = parseTypeLine(manualType.typeLineOverride);
        w.isTokenPrefix = parsed.isTokenPrefix;
        w.supertypes = parsed.supertypes;
        w.cardTypes = parsed.cardTypes;
        w.subtypes = parsed.subtypes;
        w.canonicalTypeLine = null;
      }
      for (const rawAdd of manualType.addedTypes) {
        const tok = rawAdd.trim();
        if (!tok) continue;
        const titled = tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
        if (KNOWN_SUPERTYPES.has(titled)) {
          addUnique(w.supertypes, titled);
        } else if (KNOWN_CARD_TYPES.has(titled)) {
          addUnique(w.cardTypes, titled);
        } else if (!w.subtypes.some((s) => s.toLowerCase() === tok.toLowerCase())) {
          w.subtypes.push(tok);
        }
        w.canonicalTypeLine = null;
      }
      if (manualType.removedTypes.length > 0) {
        const remSet = new Set(manualType.removedTypes.map((r) => r.trim().toLowerCase()).filter(Boolean));
        w.supertypes = w.supertypes.filter((s) => !remSet.has(s.toLowerCase()));
        w.cardTypes = w.cardTypes.filter((c) => !remSet.has(c.toLowerCase()));
        w.subtypes = w.subtypes.filter((s) => !remSet.has(s.toLowerCase()));
        w.canonicalTypeLine = null;
      }
      if (!w.cardTypes.includes('Creature')) {
        w.layer4StrippedCreature = true;
        w.power = null;
        w.toughness = null;
        w.basePower = null;
        w.baseToughness = null;
      }
      w.appliedEffects.push({
        layer: '4',
        sourceInstanceId: bfId,
        sourceName: 'Manual Type Override',
        description: `Manual type override applied (${buildTypeLine(w.isTokenPrefix, w.supertypes, w.cardTypes, w.subtypes)}).`,
        timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 2 },
      });
    }
  }

  // Layer 5: Color-changing effects
  applyLayer5Effects(state, working);

  // Manual Tabletop Layer 5 Color Overrides
  for (const [instanceId, w] of working) {
    if (w.phasedOut) continue;
    const manualColors = getManualColorOverride(w.instance, state.turnNumber);
    if (manualColors === null) continue;
    w.colors = sortManaColors(manualColors, false);
    w.appliedEffects.push({
      layer: '5',
      sourceInstanceId: instanceId,
      sourceName: 'Manual Color Override',
      description:
        w.colors.length > 0 ? `Manual color override: ${w.colors.join('')}.` : 'Manual color override: Colorless.',
      timestamp: { turn: state.turnNumber, order: state.zones.battlefield.length + Math.max(0, w.bfIndex) + 2 },
    });
  }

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

  // Finalize immutable ComputedCardCharacteristics records (hoist stax detection ONCE per call!)
  const staxCtx = collectEnteredTappedStaxContext(state, working);
  const results: Record<string, ComputedCardCharacteristics> = {};
  for (const [instanceId, w] of working) {
    const isCrea = isWorkingCreature(w);
    const isLnd = isWorkingLand(w);
    const isBasic = isWorkingBasicLand(w);
    const isArt = isWorkingArtifact(w);
    const isEnch = isWorkingEnchantment(w);
    const isPw = isWorkingPlaneswalker(w);

    // CR 208.3: Noncreature permanents on the battlefield have no power/toughness
    // (printed P/T on cards outside the battlefield or Vehicles stays available when non-battlefield).
    const isOnBattlefield = w.instance.zone === 'battlefield';
    const hasPt = isOnBattlefield
      ? isCrea
      : isCrea ||
        w.powerSpec.fixedValue !== null ||
        w.powerSpec.hasStar ||
        getEffectiveManualBasePT(w.instance, state.turnNumber).basePower !== undefined;
    const finalPower = hasPt ? w.power : null;
    const finalToughness = hasPt ? w.toughness : null;

    results[instanceId] = {
      instanceId,
      activeName: w.activeName,
      activeManaCost: w.activeManaCost,
      typeLine:
        w.canonicalTypeLine !== null
          ? w.canonicalTypeLine
          : buildTypeLine(w.isTokenPrefix, w.supertypes, w.cardTypes, w.subtypes),
      supertypes: w.supertypes,
      cardTypes: w.cardTypes,
      subtypes: w.subtypes,
      power: finalPower,
      toughness: finalToughness,
      basePower: finalPower !== null ? w.basePower : null,
      baseToughness: finalToughness !== null ? w.baseToughness : null,
      keywords: w.keywords.size === 0 ? [] : Array.from(w.keywords.values()),
      cantHaveKeywords: w.cantHaveKeywords.size === 0 ? [] : Array.from(w.cantHaveKeywords.values()),
      abilitiesRemoved: w.abilitiesRemoved,
      colors: w.colors,
      producedMana: w.producedManaDirty ? sortManaColors(w.producedMana, true) : w.producedMana,
      layerGrantedMana:
        w.layerGrantedMana.length > 0 ? sortManaColors(w.layerGrantedMana, true) : undefined,
      enteredTappedOverride: computeEnteredTappedOverrideFast(w, staxCtx),
      isCreature: isCrea,
      isLand: isLnd,
      isBasicLand: isBasic,
      isArtifact: isArt,
      isEnchantment: isEnch,
      isPlaneswalker: isPw,
      phasedOut: w.phasedOut,
      appliedEffects: w.appliedEffects,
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
