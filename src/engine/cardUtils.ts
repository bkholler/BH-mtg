import type {
  AutomationTier,
  CardData,
  CardInstance,
  CompiledCardEffect,
  DeckCardEntry,
  GameState,
  ManaColor,
} from '@/types';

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

const BIT_LAND = 1 << 0;
const BIT_BASIC_LAND = 1 << 1;
const BIT_CREATURE = 1 << 2;
const BIT_INSTANT = 1 << 3;
const BIT_SORCERY = 1 << 4;
const BIT_ARTIFACT = 1 << 5;
const BIT_ENCHANTMENT = 1 << 6;
const BIT_PLANESWALKER = 1 << 7;
const BIT_LEGENDARY = 1 << 8;
const BIT_EQUIPMENT = 1 << 9;
const BIT_AURA = 1 << 10;
const BIT_VEHICLE = 1 << 11;
const BIT_HAS_LAND_BACK_FACE = 1 << 12;

interface CardTypeFlags {
  name: string;
  typeLine: string;
  cardFaces: CardData['cardFaces'];
  frontFaceTypeLine: string;
  bits: number;
}

const cardTypeFlagsCache = new WeakMap<CardData, CardTypeFlags>();

function computeFrontFaceTypeLine(card: CardData): string {
  if (card.cardFaces && card.cardFaces.length > 0 && card.cardFaces[0]?.typeLine) {
    return card.cardFaces[0].typeLine;
  }
  const slashIdx = card.typeLine.indexOf('//');
  if (slashIdx > 0) {
    return card.typeLine.slice(0, slashIdx).trim();
  }
  return card.typeLine;
}

function getCardTypeFlags(card: CardData): CardTypeFlags {
  const hit = cardTypeFlagsCache.get(card);
  if (
    hit &&
    hit.name === card.name &&
    hit.typeLine === card.typeLine &&
    hit.cardFaces === card.cardFaces
  ) {
    return hit;
  }
  const frontFaceTypeLine = computeFrontFaceTypeLine(card);
  const frontLower = frontFaceTypeLine.toLowerCase();
  const fullLower = card.typeLine.toLowerCase();
  let bits = 0;
  if (frontLower.includes('land')) bits |= BIT_LAND;
  if (frontLower.includes('basic') || BASIC_LAND_NAMES.has(card.name.trim().toLowerCase())) {
    bits |= BIT_BASIC_LAND;
  }
  if (frontLower.includes('creature')) bits |= BIT_CREATURE;
  if (frontLower.includes('instant')) bits |= BIT_INSTANT;
  if (frontLower.includes('sorcery')) bits |= BIT_SORCERY;
  if (fullLower.includes('artifact')) bits |= BIT_ARTIFACT;
  if (fullLower.includes('enchantment')) bits |= BIT_ENCHANTMENT;
  if (fullLower.includes('planeswalker')) bits |= BIT_PLANESWALKER;
  if (fullLower.includes('legendary')) bits |= BIT_LEGENDARY;
  if (fullLower.includes('equipment')) bits |= BIT_EQUIPMENT;
  if (fullLower.includes('aura')) bits |= BIT_AURA;
  if (fullLower.includes('vehicle')) bits |= BIT_VEHICLE;

  let landBackFace = false;
  if (card.cardFaces && card.cardFaces.length > 1) {
    for (let i = 1; i < card.cardFaces.length; i++) {
      if (card.cardFaces[i].typeLine.toLowerCase().includes('land')) {
        landBackFace = true;
        break;
      }
    }
  } else {
    const slashIdx = card.typeLine.indexOf('//');
    if (slashIdx > 0 && fullLower.indexOf('land', slashIdx + 2) !== -1) {
      landBackFace = true;
    }
  }
  if (landBackFace) bits |= BIT_HAS_LAND_BACK_FACE;

  const entry: CardTypeFlags = {
    name: card.name,
    typeLine: card.typeLine,
    cardFaces: card.cardFaces,
    frontFaceTypeLine,
    bits,
  };
  cardTypeFlagsCache.set(card, entry);
  return entry;
}

export function getFrontFaceTypeLine(card: CardData): string {
  return getCardTypeFlags(card).frontFaceTypeLine;
}

export function getActiveFaceTypeLine(instance: CardInstance): string {
  if (
    instance.activeFaceIndex !== undefined &&
    instance.card.cardFaces?.[instance.activeFaceIndex]?.typeLine
  ) {
    return instance.card.cardFaces[instance.activeFaceIndex].typeLine;
  }
  if (instance.activeFaceIndex === 1) {
    const slashIdx = instance.card.typeLine.indexOf('//');
    if (slashIdx > 0) {
      return instance.card.typeLine.slice(slashIdx + 2).trim();
    }
  }
  return getFrontFaceTypeLine(instance.card);
}

/** True when a multi-faced card (e.g. MDFC Spell // Land like Fell the Profane // Fell Mire) has a Land back face. */
export function hasLandBackFace(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_HAS_LAND_BACK_FACE) !== 0;
}

export function isLand(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_LAND) !== 0;
}

export function isActiveLand(instance: CardInstance): boolean {
  if (instance.activeFaceIndex === undefined) {
    return (getCardTypeFlags(instance.card).bits & BIT_LAND) !== 0;
  }
  return getActiveFaceTypeLine(instance).toLowerCase().includes('land');
}

export function isBasicLand(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_BASIC_LAND) !== 0;
}

export function isCreature(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_CREATURE) !== 0;
}

/** Return true when `instance` is a Vehicle currently animated by Crew this turn (CR 702.122). */
export function isCrewedVehicle(instance: CardInstance, turnNumber: number): boolean {
  if (instance.zone !== 'battlefield') return false;
  if ((getCardTypeFlags(instance.card).bits & BIT_VEHICLE) === 0) return false;
  if (!instance.notes || !instance.notes.includes('__crewed_')) return false;
  const t = String(turnNumber);
  for (const part of instance.notes.split(' | ')) {
    const trimmed = part.trim();
    if (trimmed === `__crewed_until_eot:${t}` || trimmed === `__crewed_turn:${t}`) {
      return true;
    }
  }
  return false;
}

/** Return true when `instance` is currently a creature on the battlefield (including crewed Vehicles, face-down creatures, base P/T animated permanents & transformed back faces). */
export function isActiveCreature(instance: CardInstance, turnNumber: number): boolean {
  if (instance.zone === 'battlefield' && instance.faceDown) return true;
  if (
    instance.zone === 'battlefield' &&
    instance.basePowerOverride !== undefined &&
    instance.baseToughnessOverride !== undefined
  ) {
    return true;
  }
  if (instance.activeFaceIndex !== undefined) {
    return getActiveFaceTypeLine(instance).toLowerCase().includes('creature');
  }
  return isCreature(instance.card) || isCrewedVehicle(instance, turnNumber);
}

export function isInstant(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_INSTANT) !== 0;
}

export function isSorcery(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_SORCERY) !== 0;
}

export function isArtifact(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_ARTIFACT) !== 0;
}

export function isEnchantment(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_ENCHANTMENT) !== 0;
}

export function isPlaneswalker(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_PLANESWALKER) !== 0;
}

export function isLegendary(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_LEGENDARY) !== 0;
}

export function isEquipment(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_EQUIPMENT) !== 0;
}

export function isAura(card: CardData): boolean {
  return (getCardTypeFlags(card).bits & BIT_AURA) !== 0;
}

export function isPermanentCard(card: CardData): boolean {
  const bits = getCardTypeFlags(card).bits;
  return (bits & (BIT_INSTANT | BIT_SORCERY)) === 0;
}

export function parseStatNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  const parsed = parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function hasKeyword(keywords: readonly string[], target: string): boolean {
  if (keywords.length === 0) return false;
  const lower = target.toLowerCase();
  for (let i = 0; i < keywords.length; i++) {
    const k = keywords[i];
    if (k === target || k === lower || k.toLowerCase() === lower) return true;
  }
  return false;
}

export function hasFlash(card: CardData, effectiveKeywords?: readonly string[]): boolean {
  if (effectiveKeywords && hasKeyword(effectiveKeywords, 'flash')) return true;
  if (hasKeyword(card.keywords, 'flash')) return true;
  return /\bflash\b/i.test(card.oracleText ?? '');
}

/**
 * Callback hook registered by compiler.ts to avoid circular imports while allowing
 * cardUtils to evaluate static anthems and equipment buffs dynamically.
 */
type StaticEffectsResolver = (card: CardData) => {
  tier: AutomationTier;
  effects: CompiledCardEffect[];
};

export interface LayerCharacteristicsView {
  power: number | null;
  toughness: number | null;
  basePower: number | null;
  baseToughness: number | null;
  keywords: string[];
  isCreature: boolean;
  abilitiesRemoved: boolean;
}

type LayerCharacteristicsResolver = (
  state: GameState,
  instanceId: string
) => LayerCharacteristicsView | null;

type LayerBatchResolver = (
  state: GameState
) => Record<string, LayerCharacteristicsView>;

type DynamicStaticPTResolver = (
  state: GameState,
  instanceId: string,
  options?: {
    skipLayerHandledCdas?: boolean;
    skipLayerHandledGlobalDebuffs?: boolean;
    batchCacheKey?: object | null;
  }
) => { power: number; toughness: number };

type DynamicStaticKeywordsResolver = (
  state: GameState,
  instanceId: string,
  batchCacheKey?: object | null
) => string[];

let staticEffectsResolver: StaticEffectsResolver | null = null;
let layerCharacteristicsResolver: LayerCharacteristicsResolver | null = null;
let layerBatchResolver: LayerBatchResolver | null = null;
let dynamicStaticPTResolver: DynamicStaticPTResolver | null = null;
let dynamicStaticKeywordsResolver: DynamicStaticKeywordsResolver | null = null;

export function registerStaticEffectsResolver(resolver: StaticEffectsResolver): void {
  staticEffectsResolver = resolver;
}

export function registerLayerCharacteristicsResolver(
  resolver: LayerCharacteristicsResolver
): void {
  layerCharacteristicsResolver = resolver;
}

export function registerLayerBatchResolver(resolver: LayerBatchResolver): void {
  layerBatchResolver = resolver;
}

export function registerDynamicStaticResolvers(resolvers: {
  evaluatePTBonus: DynamicStaticPTResolver;
  evaluateKeywords: DynamicStaticKeywordsResolver;
}): void {
  dynamicStaticPTResolver = resolvers.evaluatePTBonus;
  dynamicStaticKeywordsResolver = resolvers.evaluateKeywords;
}

const GLOBAL_LAYER_EFFECT_NAMES = new Set<string>([
  'blood moon',
  'magus of the moon',
  'harbinger of the seas',
  'urborg, tomb of yawgmoth',
  'yavimaya, cradle of growth',
  'ashaya, soul of the wild',
  'dryad of the ilysian grove',
  'mycosynth lattice',
  'enchanted evening',
  'song of the dryads',
  'imprisoned in the moon',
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
  'elesh norn, grand cenobite',
  "mirari's wake",
  "night of souls' betrayal",
  'chromatic lantern',
  'levitation',
]);

const LAYER_ORACLE_PATTERN =
  /lose(?:s)? all abilities|base power and toughness|nonbasic lands are|all lands are|(?:^|\n)(?:other\s+)?creatures you control get|switch (?:enchanted|equipped) creature's power and toughness|(?:^|\n)(?:all creatures|creatures your opponents control)\s+get\s+[+-]\d+\/[+-]\d+(?!\s+until\s+end\s+of\s+turn)/i;

interface StaticAnthemEntry {
  scope: 'own_creatures' | 'other_own_creatures' | 'equipped_or_enchanted';
  powerMod: number;
  toughnessMod: number;
  keywords?: string[];
}

interface CardStaticFlags {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  power: string | undefined;
  toughness: string | undefined;
  producedMana: readonly string[] | undefined;
  resolver: StaticEffectsResolver | null;
  isGlobalLayerName: boolean;
  hasLayerOraclePattern: boolean;
  isAbilityRemovalSource: boolean;
  hasUnattachedStaticAnthem: boolean;
  hasAttachedStaticAnthem: boolean;
  hasStarStat: boolean;
  isAttachmentPtSwitcher: boolean;
  staticAnthems: readonly StaticAnthemEntry[];
  nonCreatureKeywordRules: readonly NonCreatureKeywordRule[];
}

const EMPTY_STATIC_ANTHEMS: readonly StaticAnthemEntry[] = [];
const cardStaticFlagsCache = new WeakMap<CardData, CardStaticFlags>();

function getCardStaticFlags(card: CardData): CardStaticFlags {
  const hit = cardStaticFlagsCache.get(card);
  if (
    hit &&
    hit.name === card.name &&
    hit.typeLine === card.typeLine &&
    hit.oracleText === card.oracleText &&
    hit.power === card.power &&
    hit.toughness === card.toughness &&
    hit.producedMana === card.producedMana &&
    hit.resolver === staticEffectsResolver
  ) {
    return hit;
  }

  const lowerName = card.name.trim().toLowerCase();
  const oracle = card.oracleText ?? '';
  const oLow = oracle.length > 0 ? oracle.toLowerCase() : '';
  const isGlobalLayerName = GLOBAL_LAYER_EFFECT_NAMES.has(lowerName);
  const hasLayerOraclePattern = oracle.length > 0 && LAYER_ORACLE_PATTERN.test(oracle);
  const isAbilityRemovalSource =
    ABILITY_REMOVAL_SOURCE_NAMES.has(lowerName) ||
    (oLow.length > 0 && (oLow.includes('loses all abilities') || oLow.includes('lose all abilities')));
  const hasStarStat = Boolean(card.power?.includes('*') || card.toughness?.includes('*'));
  const isAttachmentPtSwitcher = Boolean(
    oLow.includes('switch') &&
      /switch (?:enchanted|equipped) creature's power and toughness/i.test(oracle)
  );

  const effects = staticEffectsResolver ? staticEffectsResolver(card).effects : [];
  let anthems: StaticAnthemEntry[] | null = null;
  let hasUnattachedStaticAnthem = false;
  let hasAttachedStaticAnthem = false;

  for (let i = 0; i < effects.length; i++) {
    const eff = effects[i];
    if (eff.timing !== 'static') continue;
    for (let j = 0; j < eff.actions.length; j++) {
      const act = eff.actions[j];
      if (act.type === 'static_anthem') {
        if (act.scope === 'equipped_or_enchanted') hasAttachedStaticAnthem = true;
        else hasUnattachedStaticAnthem = true;
        if (!anthems) anthems = [];
        anthems.push({
          scope: act.scope,
          powerMod: act.powerMod,
          toughnessMod: act.toughnessMod,
          keywords: act.keywords,
        });
      }
    }
  }

  const ncRules = computeNonCreatureKeywordRules(card, lowerName, effects);

  const entry: CardStaticFlags = {
    name: card.name,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    power: card.power,
    toughness: card.toughness,
    producedMana: card.producedMana,
    resolver: staticEffectsResolver,
    isGlobalLayerName,
    hasLayerOraclePattern,
    isAbilityRemovalSource,
    hasUnattachedStaticAnthem,
    hasAttachedStaticAnthem,
    hasStarStat,
    isAttachmentPtSwitcher,
    staticAnthems: anthems ?? EMPTY_STATIC_ANTHEMS,
    nonCreatureKeywordRules: ncRules,
  };
  cardStaticFlagsCache.set(card, entry);
  return entry;
}

/**
 * Fast O(B) check determining whether `state` has ANY active global or per-permanent CR 613 continuous effect
 * (including CDA star/star stats, attachments, face-down permanents, DFC active faces, base P/T overrides,
 * manual keyword removals, or P/T switches).
 * Preserves 100% exact Layer 1–7 semantics while avoiding O(B^3) work on ordinary boards!
 */
export function hasActiveLayerEffects(state: GameState, instanceId?: string): boolean {
  if (instanceId) {
    const inst = state.cards[instanceId];
    if (inst) {
      if (
        inst.faceDown ||
        inst.activeFaceIndex !== undefined ||
        inst.basePowerOverride !== undefined ||
        inst.baseToughnessOverride !== undefined ||
        (inst.removedKeywords && inst.removedKeywords.length > 0) ||
        inst.card.power?.includes('*') ||
        inst.card.toughness?.includes('*') ||
        (inst.counters['__switch_pt'] ?? 0) > 0 ||
        (inst.counters['__phased_out'] ?? 0) > 0 ||
        (inst.notes && (inst.notes.includes('__switch_pt') || inst.notes.includes('phased_out')))
      ) {
        return true;
      }
    }
  }
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const perm = cards[bf[i]];
    if (!perm) continue;
    if (
      perm.faceDown ||
      perm.activeFaceIndex !== undefined ||
      perm.basePowerOverride !== undefined ||
      perm.baseToughnessOverride !== undefined ||
      (perm.removedKeywords && perm.removedKeywords.length > 0) ||
      (perm.counters['__switch_pt'] ?? 0) > 0 ||
      Boolean(perm.notes && perm.notes.includes('__switch_pt'))
    ) {
      return true;
    }
    if (instanceId && perm.attachedTo === instanceId) return true;
    const flags = getCardStaticFlags(perm.card);
    if (
      flags.isGlobalLayerName ||
      flags.hasLayerOraclePattern ||
      flags.hasUnattachedStaticAnthem ||
      flags.hasStarStat ||
      (flags.hasAttachedStaticAnthem && Boolean(perm.attachedTo)) ||
      (flags.isAttachmentPtSwitcher && Boolean(perm.attachedTo))
    ) {
      return true;
    }
  }
  return false;
}

const ABILITY_REMOVAL_SOURCE_NAMES = new Set([
  'humility',
  'dress down',
  'blood moon',
  'magus of the moon',
  'harbinger of the seas',
  "kenrith's transformation",
  'darksteel mutation',
  'imprisoned in the moon',
  'song of the dryads',
  'overwhelming splendor',
  'sudden spoiling',
  'oko, thief of crowns',
  'lignify',
  'frogify',
  "kasmina's transmutation",
  'witness protection',
  'unable to scream',
  'eaten by piranhas',
  'deep freeze',
  'ichorid',
  'merfolk trickster',
  'yixlid jailer',
  'polymorphist\'s jest',
  'turn to frog',
  'humble',
]);

export function boardMayHaveAbilityRemoval(state: GameState): boolean {
  const bf = state.zones.battlefield;
  const cards = state.cards;
  for (let i = 0; i < bf.length; i++) {
    const perm = cards[bf[i]];
    if (!perm) continue;
    if (
      perm.notes &&
      (perm.notes.includes('abilities_removed') ||
        perm.notes.includes('dress_down') ||
        perm.notes.includes('elk'))
    ) {
      return true;
    }
    if (getCardStaticFlags(perm.card).isAbilityRemovalSource) return true;
  }
  return false;
}

interface LayerMapAuxCache {
  bfLen: number;
  cardsRef: Record<string, CardInstance>;
  filteredCards?: Record<string, CardInstance> | null;
  anthemSources?: CardInstance[];
  ncKwSources?: CardInstance[];
}

const layerMapAuxCache = new WeakMap<object, LayerMapAuxCache>();

function getLayerMapAuxCache(
  state: GameState,
  batchKey: object
): LayerMapAuxCache {
  let entry = layerMapAuxCache.get(batchKey);
  if (
    !entry ||
    entry.bfLen !== state.zones.battlefield.length ||
    entry.cardsRef !== state.cards
  ) {
    entry = {
      bfLen: state.zones.battlefield.length,
      cardsRef: state.cards,
    };
    layerMapAuxCache.set(batchKey, entry);
  }
  return entry;
}

function getBatchAnthemSources(state: GameState, batchKey?: object | null): CardInstance[] | null {
  if (!batchKey) return null;
  const aux = getLayerMapAuxCache(state, batchKey);
  if (!aux.anthemSources) {
    const list: CardInstance[] = [];
    const bf = state.zones.battlefield;
    const cards = state.cards;
    for (let i = 0; i < bf.length; i++) {
      const perm = cards[bf[i]];
      if (perm && getCardStaticFlags(perm.card).staticAnthems.length > 0) list.push(perm);
    }
    aux.anthemSources = list;
  }
  return aux.anthemSources;
}

/**
 * Build a shallow view of `state` where any battlefield permanent whose abilities were
 * removed in Layer 6 (e.g. Humility / Dress Down) has its ability text blanked so
 * `dynamicStaticPTResolver` / `dynamicStaticKeywordsResolver` never apply buffs from
 * ability-less creatures (like Kaheera or a transformed DFC anthem under Humility) while preserving types/subtypes.
 */
function buildAbilitiesFilteredState(
  state: GameState,
  precomputedLayerMap?: Record<string, LayerCharacteristicsView> | null
): GameState {
  // Fast O(1) memoized path when a read-only batch `precomputedLayerMap` is active.
  // Cache ONLY `filteredCards` (never `GameState`), so live `state.combat`, `state.players`, `state.zones`, etc. are never stale!
  if (precomputedLayerMap) {
    const aux = getLayerMapAuxCache(state, precomputedLayerMap);
    if (aux.filteredCards !== undefined) {
      return aux.filteredCards ? { ...state, cards: aux.filteredCards } : state;
    }
    let mutated = false;
    let nextCards: Record<string, CardInstance> | null = null;
    const bf = state.zones.battlefield;
    const cards = state.cards;
    for (let i = 0; i < bf.length; i++) {
      const bfId = bf[i];
      const chars = precomputedLayerMap[bfId];
      if (!chars?.abilitiesRemoved) continue;
      const perm = cards[bfId];
      if (
        !perm ||
        (!perm.card.oracleText &&
          perm.card.keywords.length === 0 &&
          !(perm.card.cardFaces && perm.card.cardFaces.length > 0))
      ) {
        continue;
      }
      if (!nextCards) nextCards = { ...cards };
      nextCards[bfId] = {
        ...perm,
        card: {
          ...perm.card,
          name: '__abilities_removed__',
          oracleText: '',
          keywords: [],
          cardFaces: undefined,
        },
      };
      mutated = true;
    }
    aux.filteredCards = mutated && nextCards ? nextCards : null;
    return aux.filteredCards ? { ...state, cards: aux.filteredCards } : state;
  }

  if ((!layerBatchResolver && !layerCharacteristicsResolver) || !boardMayHaveAbilityRemoval(state)) {
    return state;
  }
  const batchMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : layerBatchResolver
        ? layerBatchResolver(state)
        : null;
  let mutated = false;
  let nextCards: Record<string, CardInstance> | null = null;
  for (const bfId of state.zones.battlefield) {
    const bf = state.cards[bfId];
    if (!bf) continue;
    if (
      !bf.card.oracleText &&
      bf.card.keywords.length === 0 &&
      !(bf.card.cardFaces && bf.card.cardFaces.length > 0)
    ) {
      continue;
    }
    const chars = batchMap ? batchMap[bfId] : layerCharacteristicsResolver?.(state, bfId);
    if (chars?.abilitiesRemoved) {
      if (!nextCards) nextCards = { ...state.cards };
      nextCards[bfId] = {
        ...bf,
        card: {
          ...bf.card,
          name: '__abilities_removed__',
          oracleText: '',
          keywords: [],
          cardFaces: undefined,
        },
      };
      mutated = true;
    }
  }
  return mutated && nextCards ? { ...state, cards: nextCards } : state;
}

function formatStaticKeywordName(raw: string): string {
  const cleaned = raw.replace(/_/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned
    .split(/\s+/)
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
}

function cardMatchesSubtypeOrChangelingBasic(inst: CardInstance, tribe: string): boolean {
  const t = tribe.trim().toLowerCase().replace(/_/g, ' ');
  if (!t) return false;
  const tl = getActiveFaceTypeLine(inst).toLowerCase();
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`\\b${escaped}\\b`, 'i').test(tl)) return true;
  if (
    hasKeyword(inst.card.keywords, 'changeling') ||
    hasKeyword(inst.grantedKeywords, 'changeling') ||
    /\bchangeling\b/i.test(inst.card.oracleText ?? '')
  ) {
    return true;
  }
  return false;
}

interface NonCreatureKeywordRule {
  kind: 'anthem' | 'tribal';
  scope: string;
  tribe?: string;
  keywords: string[];
}

const EMPTY_NC_KW_RULES: readonly NonCreatureKeywordRule[] = [];

function computeNonCreatureKeywordRules(
  card: CardData,
  nameLower: string,
  effects: readonly CompiledCardEffect[]
): readonly NonCreatureKeywordRule[] {
  const rules: NonCreatureKeywordRule[] = [];
  if (nameLower === 'avacyn, angel of hope') {
    rules.push({ kind: 'anthem', scope: 'other_own_permanents', keywords: ['Indestructible'] });
  } else if (nameLower === 'darksteel forge') {
    rules.push({ kind: 'anthem', scope: 'own_artifacts', keywords: ['Indestructible'] });
  }

  if (card.oracleText && card.oracleText.length > 0 && !card.typeLine.includes('Basic Land')) {
    for (let i = 0; i < effects.length; i++) {
      const eff = effects[i];
      if (eff.timing !== 'static') continue;
      for (let j = 0; j < eff.actions.length; j++) {
        const act = eff.actions[j];
        if (act.type !== 'scripted_handler') continue;
        const sid = act.scriptId;
        if (sid.startsWith('v4:static:anthem_kw:')) {
          const [, , , scope = '', kwStr = ''] = sid.split(':');
          if (
            scope === 'own_artifacts' ||
            scope === 'other_own_artifacts' ||
            scope === 'own_permanents' ||
            scope === 'other_own_permanents' ||
            scope === 'own_lands' ||
            scope === 'other_own_lands' ||
            scope === 'own_enchantments' ||
            scope === 'other_own_enchantments'
          ) {
            const kws = kwStr.split('+').map(formatStaticKeywordName).filter(Boolean);
            if (kws.length > 0) rules.push({ kind: 'anthem', scope, keywords: kws });
          }
        } else if (sid.startsWith('v4:static:tribal_pt:') || sid.startsWith('static_tribal_anthem:')) {
          const parts = sid.split(':');
          const isV4 = sid.startsWith('v4:static:tribal_pt:');
          const tribe = isV4 ? (parts[3] ?? '') : (parts[1] ?? '');
          const scope = isV4 ? (parts[4] ?? 'own') : (parts[2] ?? 'own');
          const kwStr = isV4 ? (parts[6] ?? '') : (parts[4] ?? '');
          if (kwStr && !/\bcreatures\b/i.test(eff.description)) {
            const kws = kwStr.split('+').map(formatStaticKeywordName).filter(Boolean);
            if (kws.length > 0) rules.push({ kind: 'tribal', scope, tribe, keywords: kws });
          }
        }
      }
    }
  }

  return rules.length > 0 ? rules : EMPTY_NC_KW_RULES;
}

function getNonCreatureKeywordRules(card: CardData): readonly NonCreatureKeywordRule[] {
  return getCardStaticFlags(card).nonCreatureKeywordRules;
}

function collectNonCreatureAndTribalStaticKeywords(
  state: GameState,
  instance: CardInstance,
  skipAbilityRemovedSources: boolean,
  precomputedLayerMap?: Record<string, LayerCharacteristicsView> | null,
  readOnlyBatchKey?: object | null
): string[] {
  if (instance.zone !== 'battlefield') return [];
  const results: string[] = [];
  let targetFlagsComputed = false;
  let targetIsArtifact = false;
  let targetIsEnchantment = false;
  let targetIsLand = false;
  let targetIsCreature = false;
  let abilityRemovalChecked = false;
  let hasAbilityRemoval = false;
  let batchLayerMap: Record<string, LayerCharacteristicsView> | null =
    precomputedLayerMap !== undefined ? precomputedLayerMap : null;

  // Use read-only batch-scoped non-creature keyword source list ONLY when an explicit read-only batch key is active
  const activeBatchKey = readOnlyBatchKey ?? precomputedLayerMap ?? null;
  let sourceList: CardInstance[] | null = null;
  if (activeBatchKey) {
    const aux = getLayerMapAuxCache(state, activeBatchKey);
    if (!aux.ncKwSources) {
      const list: CardInstance[] = [];
      const bf = state.zones.battlefield;
      const cards = state.cards;
      for (let i = 0; i < bf.length; i++) {
        const perm = cards[bf[i]];
        if (perm && getNonCreatureKeywordRules(perm.card).length > 0) list.push(perm);
      }
      aux.ncKwSources = list;
    }
    sourceList = aux.ncKwSources;
  }

  if (sourceList && sourceList.length === 0) return results;

  const bf = state.zones.battlefield;
  const loopLen = sourceList ? sourceList.length : bf.length;
  for (let i = 0; i < loopLen; i++) {
    const src = sourceList ? sourceList[i] : state.cards[bf[i]];
    if (!src || src.faceDown) continue;
    const bfId = src.instanceId;
    const rules = getNonCreatureKeywordRules(src.card);
    if (rules.length === 0) continue;

    if (
      (src.notes && src.notes.includes('__phased_out:')) ||
      (src.counters['__phased_out'] ?? 0) > 0 ||
      (src.counters['phased_out'] ?? 0) > 0
    ) {
      continue;
    }
    if (skipAbilityRemovedSources && (batchLayerMap || layerBatchResolver || layerCharacteristicsResolver)) {
      if (!batchLayerMap && !abilityRemovalChecked) {
        abilityRemovalChecked = true;
        hasAbilityRemoval = boardMayHaveAbilityRemoval(state);
        if (hasAbilityRemoval && layerBatchResolver) {
          batchLayerMap = layerBatchResolver(state);
        }
      }
      const chars = batchLayerMap ? batchLayerMap[bfId] : hasAbilityRemoval ? layerCharacteristicsResolver?.(state, bfId) : null;
      if (chars?.abilitiesRemoved) continue;
    }

    if (!targetFlagsComputed) {
      targetFlagsComputed = true;
      targetIsArtifact = isArtifact(instance.card);
      targetIsEnchantment = isEnchantment(instance.card);
      targetIsLand = isActiveLand(instance);
      targetIsCreature = isActiveCreature(instance, state.turnNumber);
    }

    const sameCtrl = src.controllerId === instance.controllerId;
    const isOther = src.instanceId !== instance.instanceId;

    for (const rule of rules) {
      if (rule.kind === 'anthem') {
        let applies = false;
        if (rule.scope === 'own_artifacts') applies = sameCtrl && targetIsArtifact;
        else if (rule.scope === 'other_own_artifacts') applies = sameCtrl && isOther && targetIsArtifact;
        else if (rule.scope === 'own_permanents') applies = sameCtrl;
        else if (rule.scope === 'other_own_permanents') applies = sameCtrl && isOther;
        else if (rule.scope === 'own_lands') applies = sameCtrl && targetIsLand;
        else if (rule.scope === 'other_own_lands') applies = sameCtrl && isOther && targetIsLand;
        else if (rule.scope === 'own_enchantments') applies = sameCtrl && targetIsEnchantment;
        else if (rule.scope === 'other_own_enchantments') applies = sameCtrl && isOther && targetIsEnchantment;
        if (applies) {
          for (const kw of rule.keywords) results.push(kw);
        }
      } else if (!targetIsCreature && rule.tribe) {
        const scopeMatch = rule.scope === 'other_own' ? sameCtrl && isOther : sameCtrl;
        if (scopeMatch && cardMatchesSubtypeOrChangelingBasic(instance, rule.tribe)) {
          for (const kw of rule.keywords) results.push(kw);
        }
      }
    }
  }
  return results;
}

export interface EffectivePT {
  power: number;
  toughness: number;
  basePower: number;
  baseToughness: number;
  isBuffed: boolean;
  isDamaged: boolean;
  remainingToughness: number;
}

/**
 * Compute live Power / Toughness for a creature instance, incorporating:
 * - base P/T
 * - +1/+1 and -1/-1 counters
 * - permanent powerMod / toughnessMod
 * - temporary until-end-of-turn tempPowerMod / tempToughnessMod
 * - battlefield static anthems & attached equipment/aura buffs
 * - marked damage
 */
export function getEffectivePowerToughness(
  state: GameState,
  instanceId: string,
  precomputedLayerMap?: Record<string, LayerCharacteristicsView> | null,
  readOnlyBatchKey?: object | null
): EffectivePT | null {
  const instance = state.cards[instanceId];
  if (!instance) return null;

  const isFullManual = state.settings.rulesMode === 'full_manual';
  const activeBatchKey = readOnlyBatchKey ?? precomputedLayerMap ?? undefined;

  // Delegate to the full CR 613 Layer 1–7 continuous-effect pipeline in auto mode when any layer effect applies
  const computedFromPre =
    precomputedLayerMap !== undefined ? (precomputedLayerMap?.[instanceId] ?? null) : undefined;
  const shouldUseLayers =
    !isFullManual &&
    (computedFromPre !== undefined
      ? computedFromPre !== null
      : Boolean(layerCharacteristicsResolver && hasActiveLayerEffects(state, instanceId)));

  if (shouldUseLayers) {
    const computed =
      computedFromPre !== undefined
        ? computedFromPre
        : layerCharacteristicsResolver!(state, instanceId);
    if (computed) {
      if (!computed.isCreature && computed.power === null && computed.toughness === null) {
        if (!isCrewedVehicle(instance, state.turnNumber)) {
          return null;
        }
      } else if (computed.power !== null && computed.toughness !== null) {
        const basePower = computed.basePower ?? parseStatNumber(instance.card.power);
        const baseToughness = computed.baseToughness ?? parseStatNumber(instance.card.toughness);
        const filteredState =
          dynamicStaticPTResolver && instance.zone === 'battlefield'
            ? buildAbilitiesFilteredState(state, precomputedLayerMap)
            : state;
        const dynBonus =
          dynamicStaticPTResolver && instance.zone === 'battlefield'
            ? dynamicStaticPTResolver(filteredState, instanceId, {
                skipLayerHandledCdas: true,
                skipLayerHandledGlobalDebuffs: true,
                batchCacheKey: activeBatchKey,
              })
            : { power: 0, toughness: 0 };
        const power = computed.power + dynBonus.power;
        const toughness = computed.toughness + dynBonus.toughness;
        const remainingToughness = toughness - instance.damageMarked;
        const isBuffed = power > basePower || toughness > baseToughness;
        const isDamaged = instance.damageMarked > 0 || toughness < baseToughness;
        return {
          power,
          toughness,
          basePower,
          baseToughness,
          isBuffed,
          isDamaged,
          remainingToughness,
        };
      }
    }
  }

  const hasBaseOverride =
    instance.basePowerOverride !== undefined && instance.baseToughnessOverride !== undefined;
  const isFaceDownOnBf = instance.zone === 'battlefield' && Boolean(instance.faceDown);

  const isVehicleCard =
    !isCreature(instance.card) && instance.card.typeLine.toLowerCase().includes('vehicle');
  if (isVehicleCard && !isCrewedVehicle(instance, state.turnNumber) && !hasBaseOverride && !isFaceDownOnBf) {
    return null;
  }

  const activeFace =
    !isFaceDownOnBf && instance.activeFaceIndex !== undefined
      ? instance.card.cardFaces?.[instance.activeFaceIndex]
      : undefined;
  const rawPower = isFaceDownOnBf ? '2' : activeFace?.power ?? instance.card.power;
  const rawToughness = isFaceDownOnBf ? '2' : activeFace?.toughness ?? instance.card.toughness;

  if (
    !isActiveCreature(instance, state.turnNumber) &&
    !hasBaseOverride &&
    instance.basePowerOverride === undefined &&
    instance.baseToughnessOverride === undefined &&
    rawPower === undefined &&
    rawToughness === undefined
  ) {
    return null;
  }

  const basePower =
    instance.basePowerOverride !== undefined ? instance.basePowerOverride : parseStatNumber(rawPower);
  const baseToughness =
    instance.baseToughnessOverride !== undefined
      ? instance.baseToughnessOverride
      : parseStatNumber(rawToughness);

  let counterP = 0;
  let counterT = 0;
  const instCounters = instance.counters;
  if (instCounters) {
    for (const counterKey in instCounters) {
      const count = instCounters[counterKey];
      if (!count) continue;
      if (counterKey === '+1/+1') {
        counterP += count;
        counterT += count;
      } else if (counterKey === '-1/-1') {
        counterP -= count;
        counterT -= count;
      } else {
        const ptMatch = counterKey.match(/^([+-]\d+)\/([+-]\d+)$/);
        if (ptMatch) {
          counterP += count * parseInt(ptMatch[1], 10);
          counterT += count * parseInt(ptMatch[2], 10);
        }
      }
    }
  }

  let power = basePower + counterP + instance.powerMod + instance.tempPowerMod;
  let toughness = baseToughness + counterT + instance.toughnessMod + instance.tempToughnessMod;

  if (!isFullManual && instance.zone === 'battlefield') {
    const anthemList = getBatchAnthemSources(state, activeBatchKey);
    const bf = state.zones.battlefield;
    const cards = state.cards;
    const loopLen = anthemList ? anthemList.length : bf.length;
    for (let i = 0; i < loopLen; i++) {
      const other = anthemList ? anthemList[i] : cards[bf[i]];
      if (!other) continue;
      const anthems = getCardStaticFlags(other.card).staticAnthems;
      if (anthems.length === 0) continue;
      for (let j = 0; j < anthems.length; j++) {
        const act = anthems[j];
        if (act.scope === 'own_creatures' && other.controllerId === instance.controllerId) {
          power += act.powerMod;
          toughness += act.toughnessMod;
        } else if (
          act.scope === 'other_own_creatures' &&
          other.controllerId === instance.controllerId &&
          other.instanceId !== instance.instanceId
        ) {
          power += act.powerMod;
          toughness += act.toughnessMod;
        } else if (
          act.scope === 'equipped_or_enchanted' &&
          other.attachedTo === instance.instanceId
        ) {
          power += act.powerMod;
          toughness += act.toughnessMod;
        }
      }
    }
  }

  if (!isFullManual && dynamicStaticPTResolver) {
    const dynBonus = dynamicStaticPTResolver(
      state,
      instanceId,
      activeBatchKey ? { batchCacheKey: activeBatchKey } : undefined
    );
    power += dynBonus.power;
    toughness += dynBonus.toughness;
  }

  // Apply Layer 7d P/T switch if active (`__switch_pt` note tag or counter)
  let switchCount = Math.max(0, instance.counters['__switch_pt'] ?? 0);
  if (typeof instance.notes === 'string' && instance.notes.includes('__switch_pt')) {
    for (const part of instance.notes.split(/[|;,\s]+/)) {
      const t = part.trim().toLowerCase();
      if (t === '__switch_pt' || t === '__switch_pt:1' || t === '__switch_pt:true') {
        switchCount += 1;
      }
    }
  }
  if (switchCount % 2 === 1) {
    const prevP = power;
    power = toughness;
    toughness = prevP;
  }

  const remainingToughness = toughness - instance.damageMarked;
  const isBuffed = power > basePower || toughness > baseToughness;
  const isDamaged = instance.damageMarked > 0 || toughness < baseToughness;

  return {
    power,
    toughness,
    basePower,
    baseToughness,
    isBuffed,
    isDamaged,
    remainingToughness,
  };
}

const DFC_FACE_KEYWORDS = [
  'Flying',
  'First strike',
  'Double strike',
  'Deathtouch',
  'Haste',
  'Hexproof',
  'Indestructible',
  'Lifelink',
  'Menace',
  'Reach',
  'Shroud',
  'Trample',
  'Vigilance',
  'Defender',
  'Flash',
];

function extractActiveFaceKeywords(instance: CardInstance): string[] {
  if (instance.activeFaceIndex === undefined || !instance.card.cardFaces?.[instance.activeFaceIndex]) {
    return [];
  }
  const faceOracle = instance.card.cardFaces[instance.activeFaceIndex].oracleText ?? '';
  if (!faceOracle) return [];
  const found: string[] = [];
  for (const line of faceOracle.split(/\r?\n/)) {
    const stripped = line.replace(/\([^)]*\)/g, '').replace(/\.$/, '').trim();
    if (!stripped) continue;
    const parts = stripped.split(/,\s*/).map((p) => p.trim());
    if (parts.length === 0) continue;
    const matchedAll = parts.every((part) =>
      DFC_FACE_KEYWORDS.some((kw) => kw.toLowerCase() === part.toLowerCase())
    );
    if (matchedAll) {
      for (const part of parts) {
        const canonical = DFC_FACE_KEYWORDS.find((kw) => kw.toLowerCase() === part.toLowerCase());
        if (canonical) found.push(canonical);
      }
    }
  }
  return found;
}

function hasTurnScopedNoteTag(notes: string | undefined, key: string, turnNumber: number): boolean {
  if (!notes) return false;
  const expected = `__${key}:${turnNumber}`;
  for (const part of notes.split(' | ')) {
    if (part.trim() === expected) return true;
  }
  return false;
}

function applyEotKeywordStrips(
  state: GameState,
  instance: CardInstance,
  keywords: string[]
): string[] {
  if (!instance.notes || keywords.length === 0) return keywords;
  const stripShadowspear = hasTurnScopedNoteTag(instance.notes, 'shadowspear_stripped_turn', state.turnNumber);
  const stripLighthouse = hasTurnScopedNoteTag(instance.notes, 'arcane_lighthouse_stripped_turn', state.turnNumber);
  if (!stripShadowspear && !stripLighthouse) return keywords;
  return keywords.filter((kw) => {
    const low = kw.trim().toLowerCase();
    if (stripShadowspear && (low === 'hexproof' || low === 'indestructible')) return false;
    if (stripLighthouse && (low === 'hexproof' || low === 'shroud')) return false;
    return true;
  });
}

/**
 * Compute all effective keywords currently active on `instanceId`, including
 * intrinsic card keywords, permanent/temp granted keywords, and battlefield
 * static anthems / attached Equipment & Auras.
 */
export function getEffectiveKeywords(
  state: GameState,
  instanceId: string,
  precomputedLayerMap?: Record<string, Pick<LayerCharacteristicsView, 'keywords' | 'abilitiesRemoved'>> | null,
  readOnlyBatchKey?: object | null
): string[] {
  const instance = state.cards[instanceId];
  if (!instance) return [];

  const isFullManual = state.settings.rulesMode === 'full_manual';
  const activeBatchKey = readOnlyBatchKey ?? precomputedLayerMap ?? undefined;
  const isFaceDownOnBf = instance.zone === 'battlefield' && Boolean(instance.faceDown);
  const removedSet = new Set(
    (instance.removedKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)
  );
  const activeFaceKeywords = isFaceDownOnBf ? [] : extractActiveFaceKeywords(instance);

  // Delegate battlefield keyword evaluation to CR 613 Layer 6 in auto mode when any layer effect applies
  const computedFromPre =
    precomputedLayerMap !== undefined ? (precomputedLayerMap?.[instanceId] ?? null) : undefined;
  const shouldUseLayers =
    !isFullManual &&
    instance.zone === 'battlefield' &&
    (computedFromPre !== undefined
      ? computedFromPre !== null
      : Boolean(layerCharacteristicsResolver && hasActiveLayerEffects(state, instanceId)));

  if (shouldUseLayers) {
    const computed =
      computedFromPre !== undefined
        ? computedFromPre
        : layerCharacteristicsResolver!(state, instanceId);
    if (computed) {
      const merged = new Map<string, string>();
      for (const kw of computed.keywords) {
        const trimmed = kw.trim();
        if (trimmed && !removedSet.has(trimmed.toLowerCase())) {
          merged.set(trimmed.toLowerCase(), trimmed);
        }
      }
      if (!computed.abilitiesRemoved && !isFaceDownOnBf) {
        for (const kw of activeFaceKeywords) {
          const trimmed = kw.trim();
          const key = trimmed.toLowerCase();
          if (trimmed && !removedSet.has(key) && !merged.has(key)) {
            merged.set(key, trimmed);
          }
        }
        if (dynamicStaticKeywordsResolver) {
          const filteredState = buildAbilitiesFilteredState(
            state,
            precomputedLayerMap as Record<string, LayerCharacteristicsView> | null | undefined
          );
          for (const kw of dynamicStaticKeywordsResolver(filteredState, instanceId, activeBatchKey)) {
            const trimmed = kw.trim();
            const key = trimmed.toLowerCase();
            if (trimmed && !removedSet.has(key) && !merged.has(key)) {
              merged.set(key, trimmed);
            }
          }
        }
        for (const kw of collectNonCreatureAndTribalStaticKeywords(
          state,
          instance,
          true,
          precomputedLayerMap as Record<string, LayerCharacteristicsView> | null | undefined,
          activeBatchKey
        )) {
          const trimmed = kw.trim();
          const key = trimmed.toLowerCase();
          if (trimmed && !removedSet.has(key) && !merged.has(key)) {
            merged.set(key, trimmed);
          }
        }
      }
      return applyEotKeywordStrips(state, instance, Array.from(merged.values()));
    }
  }

  const seen = new Map<string, string>();
  const addKw = (kw: string) => {
    const trimmed = kw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (removedSet.has(key)) return;
    if (!seen.has(key)) {
      seen.set(key, trimmed);
    }
  };

  if (!isFaceDownOnBf) {
    for (const kw of instance.card.keywords) addKw(kw);
    for (const kw of activeFaceKeywords) addKw(kw);
  }
  for (const kw of instance.grantedKeywords) addKw(kw);
  for (const kw of instance.tempGrantedKeywords ?? []) addKw(kw);

  if (!isFullManual && instance.zone === 'battlefield' && isCreature(instance.card)) {
    const anthemList = getBatchAnthemSources(state, activeBatchKey);
    const bf = state.zones.battlefield;
    const cards = state.cards;
    const loopLen = anthemList ? anthemList.length : bf.length;
    for (let i = 0; i < loopLen; i++) {
      const other = anthemList ? anthemList[i] : cards[bf[i]];
      if (!other) continue;
      const anthems = getCardStaticFlags(other.card).staticAnthems;
      if (anthems.length === 0) continue;
      for (let j = 0; j < anthems.length; j++) {
        const act = anthems[j];
        if (!act.keywords || act.keywords.length === 0) continue;
        const applies =
          (act.scope === 'own_creatures' && other.controllerId === instance.controllerId) ||
          (act.scope === 'other_own_creatures' &&
            other.controllerId === instance.controllerId &&
            other.instanceId !== instance.instanceId) ||
          (act.scope === 'equipped_or_enchanted' && other.attachedTo === instance.instanceId);
        if (applies) {
          for (let k = 0; k < act.keywords.length; k++) addKw(act.keywords[k]);
        }
      }
    }
  }

  if (!isFullManual && dynamicStaticKeywordsResolver && instance.zone === 'battlefield') {
    for (const kw of dynamicStaticKeywordsResolver(state, instanceId, activeBatchKey)) {
      addKw(kw);
    }
  }

  if (!isFullManual && instance.zone === 'battlefield') {
    for (const kw of collectNonCreatureAndTribalStaticKeywords(
      state,
      instance,
      false,
      undefined,
      activeBatchKey
    )) {
      addKw(kw);
    }
  }

  return applyEotKeywordStrips(state, instance, Array.from(seen.values()));
}

/** Sum the effective power of all non-phased creatures currently on the battlefield controlled by `playerId`. */
export function getPlayerBoardPower(state: GameState, playerId: string): number {
  let total = 0;
  let boardLayerMap: Record<string, LayerCharacteristicsView> | null | undefined;
  const boardReadBatch = {};
  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst || inst.controllerId !== playerId || !isCreature(inst.card)) continue;
    if (
      (inst.notes && inst.notes.includes('__phased_out:')) ||
      (inst.counters['__phased_out'] ?? 0) > 0 ||
      (inst.counters['phased_out'] ?? 0) > 0
    ) {
      continue;
    }
    if (boardLayerMap === undefined) {
      boardLayerMap =
        layerBatchResolver && hasActiveLayerEffects(state) ? layerBatchResolver(state) : null;
    }
    const pt = getEffectivePowerToughness(state, id, boardLayerMap, boardReadBatch);
    if (pt) {
      total += Math.max(0, pt.power);
    }
  }
  return total;
}

/** Build a fallback CardData object when a DeckCardEntry lacks hydrated Scryfall metadata. */
export function createFallbackCardData(entry: DeckCardEntry): CardData {
  const lower = entry.cardName.trim().toLowerCase();
  const basicMap: Record<string, { mana: ManaColor; sub: string }> = {
    plains: { mana: 'W', sub: 'Plains' },
    island: { mana: 'U', sub: 'Island' },
    swamp: { mana: 'B', sub: 'Swamp' },
    mountain: { mana: 'R', sub: 'Mountain' },
    forest: { mana: 'G', sub: 'Forest' },
    wastes: { mana: 'C', sub: 'Wastes' },
  };
  const basic = basicMap[lower];
  if (basic) {
    return {
      id: entry.scryfallId ?? `fallback-${lower}`,
      oracleId: `fallback-oracle-${lower}`,
      name: entry.cardName,
      manaCost: '',
      cmc: 0,
      typeLine: basic.sub === 'Wastes' ? 'Basic Land' : `Basic Land — ${basic.sub}`,
      oracleText: `({T}: Add {${basic.mana}}.)`,
      colors: [],
      colorIdentity: basic.mana === 'C' ? [] : [basic.mana],
      keywords: [],
      producedMana: [basic.mana],
      legalities: { commander: 'legal' },
      set: 'fnd',
      collectorNumber: '0',
      layout: 'normal',
    };
  }

  return {
    id: entry.scryfallId ?? `fallback-${lower.replace(/[^a-z0-9]+/g, '-')}`,
    oracleId: `fallback-oracle-${lower.replace(/[^a-z0-9]+/g, '-')}`,
    name: entry.cardName,
    manaCost: '{2}',
    cmc: 2,
    typeLine: entry.isCommander ? 'Legendary Creature' : 'Artifact',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    keywords: [],
    power: entry.isCommander ? '3' : undefined,
    toughness: entry.isCommander ? '3' : undefined,
    legalities: { commander: 'legal' },
    set: 'unk',
    collectorNumber: '0',
    layout: 'normal',
    canBeCommander: entry.isCommander,
  };
}

/** Create a token CardInstance on the battlefield. */
export function createTokenCardInstance(params: {
  instanceId: string;
  controllerId: string;
  name: string;
  power: number;
  toughness: number;
  colors: ManaColor[];
  typeLine?: string;
  keywords?: string[];
  tapped?: boolean;
  turnNumber: number;
}): CardInstance {
  const typeLine = params.typeLine ?? 'Token Creature';
  const isCreatureToken = typeLine.toLowerCase().includes('creature');
  const card: CardData = {
    id: `token-${params.instanceId}`,
    oracleId: `token-${params.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name: params.name,
    manaCost: '',
    cmc: 0,
    typeLine,
    oracleText:
      params.name.toLowerCase() === 'treasure'
        ? '{T}, Sacrifice this artifact: Add one mana of any color.'
        : (params.keywords ?? []).join(', '),
    colors: [...params.colors],
    colorIdentity: [...params.colors],
    keywords: [...(params.keywords ?? [])],
    power: isCreatureToken ? String(params.power) : undefined,
    toughness: isCreatureToken ? String(params.toughness) : undefined,
    legalities: { commander: 'legal' },
    set: 'tok',
    collectorNumber: '0',
    layout: 'token',
    producedMana: params.name.toLowerCase() === 'treasure' ? ['W', 'U', 'B', 'R', 'G'] : undefined,
  };

  return {
    instanceId: params.instanceId,
    card,
    ownerId: params.controllerId,
    controllerId: params.controllerId,
    zone: 'battlefield',
    tapped: Boolean(params.tapped),
    summoningSick: isCreatureToken,
    damageMarked: 0,
    counters: {},
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: true,
    automationTier: 'compiled',
    grantedKeywords: [],
    tempGrantedKeywords: [],
    enteredBattlefieldTurn: params.turnNumber,
  };
}
