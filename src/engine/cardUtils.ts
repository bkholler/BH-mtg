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

export function isLand(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('land');
}

export function isBasicLand(card: CardData): boolean {
  return (
    card.typeLine.toLowerCase().includes('basic') ||
    BASIC_LAND_NAMES.has(card.name.trim().toLowerCase())
  );
}

export function isCreature(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('creature');
}

export function isInstant(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('instant');
}

export function isSorcery(card: CardData): boolean {
  return card.typeLine.toLowerCase().includes('sorcery');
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

let staticEffectsResolver: StaticEffectsResolver | null = null;
let layerCharacteristicsResolver: LayerCharacteristicsResolver | null = null;

export function registerStaticEffectsResolver(resolver: StaticEffectsResolver): void {
  staticEffectsResolver = resolver;
}

export function registerLayerCharacteristicsResolver(
  resolver: LayerCharacteristicsResolver
): void {
  layerCharacteristicsResolver = resolver;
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
      /lose(?:s)? all abilities|base power and toughness|nonbasic lands are|all lands are|creatures you control get|other creatures you control/i.test(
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
        return null;
      }
      if (computed.power !== null && computed.toughness !== null) {
        const basePower = computed.basePower ?? parseStatNumber(instance.card.power);
        const baseToughness = computed.baseToughness ?? parseStatNumber(instance.card.toughness);
        const power = computed.power;
        const toughness = computed.toughness;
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

  if (!isCreature(instance.card) && instance.card.power === undefined && instance.card.toughness === undefined) {
    return null;
  }

  const basePower = parseStatNumber(instance.card.power);
  const baseToughness = parseStatNumber(instance.card.toughness);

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

/**
 * Compute all effective keywords currently active on `instanceId`, including
 * intrinsic card keywords, permanent/temp granted keywords, and battlefield
 * static anthems / attached Equipment & Auras.
 */
export function getEffectiveKeywords(state: GameState, instanceId: string): string[] {
  const instance = state.cards[instanceId];
  if (!instance) return [];

  // Delegate battlefield keyword evaluation to CR 613 Layer 6 when any layer effect applies
  if (
    layerCharacteristicsResolver &&
    instance.zone === 'battlefield' &&
    hasActiveLayerEffects(state, instanceId)
  ) {
    const computed = layerCharacteristicsResolver(state, instanceId);
    if (computed) {
      return [...computed.keywords];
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
