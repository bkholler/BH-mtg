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

export function getFrontFaceTypeLine(card: CardData): string {
  if (card.cardFaces && card.cardFaces.length > 0 && card.cardFaces[0]?.typeLine) {
    return card.cardFaces[0].typeLine;
  }
  const slashIdx = card.typeLine.indexOf('//');
  if (slashIdx > 0) {
    return card.typeLine.slice(0, slashIdx).trim();
  }
  return card.typeLine;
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
  if (card.cardFaces && card.cardFaces.length > 1) {
    return card.cardFaces.slice(1).some((f) => f.typeLine.toLowerCase().includes('land'));
  }
  const slashIdx = card.typeLine.indexOf('//');
  if (slashIdx > 0) {
    return card.typeLine.slice(slashIdx + 2).toLowerCase().includes('land');
  }
  return false;
}

export function isLand(card: CardData): boolean {
  return getFrontFaceTypeLine(card).toLowerCase().includes('land');
}

export function isActiveLand(instance: CardInstance): boolean {
  return getActiveFaceTypeLine(instance).toLowerCase().includes('land');
}

export function isBasicLand(card: CardData): boolean {
  return (
    getFrontFaceTypeLine(card).toLowerCase().includes('basic') ||
    BASIC_LAND_NAMES.has(card.name.trim().toLowerCase())
  );
}

export function isCreature(card: CardData): boolean {
  return getFrontFaceTypeLine(card).toLowerCase().includes('creature');
}

/** Return true when `instance` is a Vehicle currently animated by Crew this turn (CR 702.122). */
export function isCrewedVehicle(instance: CardInstance, turnNumber: number): boolean {
  if (instance.zone !== 'battlefield') return false;
  if (!instance.card.typeLine.toLowerCase().includes('vehicle')) return false;
  if (!instance.notes) return false;
  const t = String(turnNumber);
  for (const part of instance.notes.split(' | ')) {
    const trimmed = part.trim();
    if (trimmed === `__crewed_until_eot:${t}` || trimmed === `__crewed_turn:${t}`) {
      return true;
    }
  }
  return false;
}

/** Return true when `instance` is currently a creature on the battlefield (including crewed Vehicles, face-down creatures & transformed back faces). */
export function isActiveCreature(instance: CardInstance, turnNumber: number): boolean {
  if (instance.zone === 'battlefield' && instance.faceDown) return true;
  if (instance.activeFaceIndex !== undefined && instance.card.cardFaces?.[instance.activeFaceIndex]) {
    return instance.card.cardFaces[instance.activeFaceIndex].typeLine.toLowerCase().includes('creature');
  }
  return isCreature(instance.card) || isCrewedVehicle(instance, turnNumber);
}

export function isInstant(card: CardData): boolean {
  return getFrontFaceTypeLine(card).toLowerCase().includes('instant');
}

export function isSorcery(card: CardData): boolean {
  return getFrontFaceTypeLine(card).toLowerCase().includes('sorcery');
}

export function isArtifact(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('artifact');
}

export function isEnchantment(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('enchantment');
}

export function isPlaneswalker(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('planeswalker');
}

export function isLegendary(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('legendary');
}

export function isEquipment(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('equipment');
}

export function isAura(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('aura');
}

export function isPermanentCard(card: CardData): boolean {
  return !isInstant(card) && !isSorcery(card);
}

export function parseStatNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  const parsed = parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function hasKeyword(keywords: readonly string[], target: string): boolean {
  const lower = target.toLowerCase();
  return keywords.some((k) => k.toLowerCase() === lower);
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

type DynamicStaticPTResolver = (
  state: GameState,
  instanceId: string,
  options?: { skipLayerHandledCdas?: boolean; skipLayerHandledGlobalDebuffs?: boolean }
) => { power: number; toughness: number };

type DynamicStaticKeywordsResolver = (state: GameState, instanceId: string) => string[];

let staticEffectsResolver: StaticEffectsResolver | null = null;
let layerCharacteristicsResolver: LayerCharacteristicsResolver | null = null;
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

/**
 * Fast O(B) check determining whether `state` has ANY active global CR 613 continuous effect
 * (or whether `instanceId` has CDA star/star stats, attachments, face-down, DFC face, or P/T switch).
 * Preserves 100% exact Layer 1–7 semantics while avoiding O(B^3) work on ordinary boards!
 */
export function hasActiveLayerEffects(state: GameState, instanceId?: string): boolean {
  if (instanceId) {
    const inst = state.cards[instanceId];
    if (inst) {
      if (
        inst.faceDown ||
        inst.activeFaceIndex !== undefined ||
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
  for (const bfId of state.zones.battlefield) {
    const bf = state.cards[bfId];
    if (!bf) continue;
    if (instanceId && bf.attachedTo === instanceId) return true;
    const lower = bf.card.name.trim().toLowerCase();
    if (GLOBAL_LAYER_EFFECT_NAMES.has(lower)) return true;
    const oracle = bf.card.oracleText ?? '';
    if (
      /lose(?:s)? all abilities|base power and toughness|nonbasic lands are|all lands are|(?:^|\n)(?:other\s+)?creatures you control get/i.test(
        oracle
      )
    ) {
      return true;
    }
    const staticEffs = getStaticEffectsForCard(bf.card);
    if (staticEffs.some((e) => e.timing === 'static' && e.actions.some((a) => a.type === 'static_anthem'))) {
      return true;
    }
  }
  return false;
}

function getStaticEffectsForCard(card: CardData): CompiledCardEffect[] {
  if (!staticEffectsResolver) return [];
  return staticEffectsResolver(card).effects;
}

/**
 * Build a shallow view of `state` where any battlefield permanent whose abilities were
 * removed in Layer 6 (e.g. Humility / Dress Down) has its ability text blanked so
 * `dynamicStaticPTResolver` / `dynamicStaticKeywordsResolver` never apply buffs from
 * ability-less creatures (like Kaheera under Humility) while preserving types/subtypes.
 */
function buildAbilitiesFilteredState(state: GameState): GameState {
  if (!layerCharacteristicsResolver) return state;
  let mutated = false;
  let nextCards: Record<string, CardInstance> | null = null;
  for (const bfId of state.zones.battlefield) {
    const bf = state.cards[bfId];
    if (!bf) continue;
    const chars = layerCharacteristicsResolver(state, bfId);
    if (chars?.abilitiesRemoved) {
      if (!nextCards) nextCards = { ...state.cards };
      nextCards[bfId] = {
        ...bf,
        card: {
          ...bf.card,
          name: '__abilities_removed__',
          oracleText: '',
          keywords: [],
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

function collectNonCreatureAndTribalStaticKeywords(
  state: GameState,
  instance: CardInstance,
  skipAbilityRemovedSources: boolean
): string[] {
  if (instance.zone !== 'battlefield') return [];
  const results: string[] = [];
  const targetIsArtifact = isArtifact(instance.card);
  const targetIsEnchantment = isEnchantment(instance.card);
  const targetIsLand = isActiveLand(instance);
  const targetIsCreature = isActiveCreature(instance, state.turnNumber);

  for (const bfId of state.zones.battlefield) {
    const src = state.cards[bfId];
    if (!src || src.faceDown) continue;
    if (
      (src.notes && src.notes.includes('__phased_out:')) ||
      (src.counters['__phased_out'] ?? 0) > 0 ||
      (src.counters['phased_out'] ?? 0) > 0
    ) {
      continue;
    }
    if (skipAbilityRemovedSources && layerCharacteristicsResolver) {
      if (layerCharacteristicsResolver(state, bfId)?.abilitiesRemoved) continue;
    }
    const sameCtrl = src.controllerId === instance.controllerId;
    const isOther = src.instanceId !== instance.instanceId;
    const srcNameLower = src.card.name.trim().toLowerCase();

    // Known noncreature-affecting permanents (Avacyn, Darksteel Forge)
    if (srcNameLower === 'avacyn, angel of hope' && sameCtrl && isOther) {
      results.push('Indestructible');
    } else if (srcNameLower === 'darksteel forge' && sameCtrl && targetIsArtifact) {
      results.push('Indestructible');
    }

    const effects = getStaticEffectsForCard(src.card);
    for (const eff of effects) {
      if (eff.timing !== 'static') continue;
      for (const act of eff.actions) {
        if (act.type !== 'scripted_handler') continue;
        const sid = act.scriptId;
        if (sid.startsWith('v4:static:anthem_kw:')) {
          const [, , , scope = '', kwStr = ''] = sid.split(':');
          let applies = false;
          if (scope === 'own_artifacts') applies = sameCtrl && targetIsArtifact;
          else if (scope === 'other_own_artifacts') applies = sameCtrl && isOther && targetIsArtifact;
          else if (scope === 'own_permanents') applies = sameCtrl;
          else if (scope === 'other_own_permanents') applies = sameCtrl && isOther;
          else if (scope === 'own_lands') applies = sameCtrl && targetIsLand;
          else if (scope === 'other_own_lands') applies = sameCtrl && isOther && targetIsLand;
          else if (scope === 'own_enchantments') applies = sameCtrl && targetIsEnchantment;
          else if (scope === 'other_own_enchantments') applies = sameCtrl && isOther && targetIsEnchantment;
          if (applies) {
            for (const kw of kwStr.split('+')) {
              const fmt = formatStaticKeywordName(kw);
              if (fmt) results.push(fmt);
            }
          }
        } else if (!targetIsCreature && (sid.startsWith('v4:static:tribal_pt:') || sid.startsWith('static_tribal_anthem:'))) {
          // Allow tribal keyword grants (e.g. Scion of Oona granting Shroud to Kindred/Changeling non-creature Faeries!)
          const parts = sid.split(':');
          const isV4 = sid.startsWith('v4:static:tribal_pt:');
          const tribe = isV4 ? (parts[3] ?? '') : (parts[1] ?? '');
          const scope = isV4 ? (parts[4] ?? 'own') : (parts[2] ?? 'own');
          const kwStr = isV4 ? (parts[6] ?? '') : (parts[4] ?? '');
          if (kwStr && !/\bcreatures\b/i.test(eff.description)) {
            const scopeMatch = scope === 'other_own' ? sameCtrl && isOther : sameCtrl;
            if (scopeMatch && cardMatchesSubtypeOrChangelingBasic(instance, tribe)) {
              for (const kw of kwStr.split('+')) {
                const fmt = formatStaticKeywordName(kw);
                if (fmt) results.push(fmt);
              }
            }
          }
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
  instanceId: string
): EffectivePT | null {
  const instance = state.cards[instanceId];
  if (!instance) return null;

  // Delegate to the full CR 613 Layer 1–7 continuous-effect pipeline when any layer effect applies
  if (layerCharacteristicsResolver && hasActiveLayerEffects(state, instanceId)) {
    const computed = layerCharacteristicsResolver(state, instanceId);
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
            ? buildAbilitiesFilteredState(state)
            : state;
        const dynBonus =
          dynamicStaticPTResolver && instance.zone === 'battlefield'
            ? dynamicStaticPTResolver(filteredState, instanceId, {
                skipLayerHandledCdas: true,
                skipLayerHandledGlobalDebuffs: true,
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

  const isVehicleCard =
    !isCreature(instance.card) && instance.card.typeLine.toLowerCase().includes('vehicle');
  if (isVehicleCard && !isCrewedVehicle(instance, state.turnNumber)) {
    return null;
  }

  const activeFace =
    instance.activeFaceIndex !== undefined
      ? instance.card.cardFaces?.[instance.activeFaceIndex]
      : undefined;
  const rawPower = activeFace?.power ?? instance.card.power;
  const rawToughness = activeFace?.toughness ?? instance.card.toughness;

  if (
    !isActiveCreature(instance, state.turnNumber) &&
    rawPower === undefined &&
    rawToughness === undefined
  ) {
    return null;
  }

  const basePower = parseStatNumber(rawPower);
  const baseToughness = parseStatNumber(rawToughness);

  const plusCounters = instance.counters['+1/+1'] ?? 0;
  const minusCounters = instance.counters['-1/-1'] ?? 0;

  let power = basePower + plusCounters - minusCounters + instance.powerMod + instance.tempPowerMod;
  let toughness =
    baseToughness + plusCounters - minusCounters + instance.toughnessMod + instance.tempToughnessMod;

  if (instance.zone === 'battlefield') {
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (!other) continue;
      const effects = getStaticEffectsForCard(other.card);
      for (const eff of effects) {
        if (eff.timing !== 'static') continue;
        for (const act of eff.actions) {
          if (act.type === 'static_anthem') {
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
    }
  }

  if (dynamicStaticPTResolver) {
    const dynBonus = dynamicStaticPTResolver(state, instanceId);
    power += dynBonus.power;
    toughness += dynBonus.toughness;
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

/**
 * Compute all effective keywords currently active on `instanceId`, including
 * intrinsic card keywords, permanent/temp granted keywords, and battlefield
 * static anthems / attached Equipment & Auras.
 */
export function getEffectiveKeywords(state: GameState, instanceId: string): string[] {
  const instance = state.cards[instanceId];
  if (!instance) return [];

  const activeFaceKeywords = extractActiveFaceKeywords(instance);

  // Delegate battlefield keyword evaluation to CR 613 Layer 6 when any layer effect applies
  if (
    layerCharacteristicsResolver &&
    instance.zone === 'battlefield' &&
    hasActiveLayerEffects(state, instanceId)
  ) {
    const computed = layerCharacteristicsResolver(state, instanceId);
    if (computed) {
      const merged = new Map<string, string>();
      for (const kw of computed.keywords) {
        const trimmed = kw.trim();
        if (trimmed) merged.set(trimmed.toLowerCase(), trimmed);
      }
      if (!computed.abilitiesRemoved) {
        for (const kw of activeFaceKeywords) {
          const trimmed = kw.trim();
          if (trimmed && !merged.has(trimmed.toLowerCase())) {
            merged.set(trimmed.toLowerCase(), trimmed);
          }
        }
        if (dynamicStaticKeywordsResolver) {
          const filteredState = buildAbilitiesFilteredState(state);
          for (const kw of dynamicStaticKeywordsResolver(filteredState, instanceId)) {
            const trimmed = kw.trim();
            if (trimmed && !merged.has(trimmed.toLowerCase())) {
              merged.set(trimmed.toLowerCase(), trimmed);
            }
          }
        }
        for (const kw of collectNonCreatureAndTribalStaticKeywords(state, instance, true)) {
          const trimmed = kw.trim();
          if (trimmed && !merged.has(trimmed.toLowerCase())) {
            merged.set(trimmed.toLowerCase(), trimmed);
          }
        }
      }
      return Array.from(merged.values());
    }
  }

  const seen = new Map<string, string>();
  const addKw = (kw: string) => {
    const trimmed = kw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, trimmed);
    }
  };

  for (const kw of instance.card.keywords) addKw(kw);
  for (const kw of activeFaceKeywords) addKw(kw);
  for (const kw of instance.grantedKeywords) addKw(kw);
  for (const kw of instance.tempGrantedKeywords ?? []) addKw(kw);

  if (instance.zone === 'battlefield' && isCreature(instance.card)) {
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (!other) continue;
      const effects = getStaticEffectsForCard(other.card);
      for (const eff of effects) {
        if (eff.timing !== 'static') continue;
        for (const act of eff.actions) {
          if (act.type === 'static_anthem' && act.keywords) {
            const applies =
              (act.scope === 'own_creatures' && other.controllerId === instance.controllerId) ||
              (act.scope === 'other_own_creatures' &&
                other.controllerId === instance.controllerId &&
                other.instanceId !== instance.instanceId) ||
              (act.scope === 'equipped_or_enchanted' && other.attachedTo === instance.instanceId);
            if (applies) {
              for (const kw of act.keywords) addKw(kw);
            }
          }
        }
      }
    }
  }

  if (dynamicStaticKeywordsResolver && instance.zone === 'battlefield') {
    for (const kw of dynamicStaticKeywordsResolver(state, instanceId)) {
      addKw(kw);
    }
  }

  if (instance.zone === 'battlefield') {
    for (const kw of collectNonCreatureAndTribalStaticKeywords(state, instance, false)) {
      addKw(kw);
    }
  }

  return Array.from(seen.values());
}

/** Sum the effective power of all non-phased creatures currently on the battlefield controlled by `playerId`. */
export function getPlayerBoardPower(state: GameState, playerId: string): number {
  let total = 0;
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
    const pt = getEffectivePowerToughness(state, id);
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
    colors: params.colors,
    colorIdentity: params.colors,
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
