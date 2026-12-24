import type {
  CardData,
  CardInstance,
  CompiledCardEffect,
  CompiledEffectAction,
  GameState,
  ManaColor,
  StackItem,
  TargetRef,
  TriggerCondition,
  ZoneType,
} from '@/types';
import {
  boardMayHaveAbilityRemoval,
  createTokenCardInstance,
  getActiveFaceTypeLine,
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
  registerLayerBatchResolver,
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
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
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
  recordTurnLifeChange,
  registerZoneTriggerHooks,
  removeInternalTag,
  removePermanentFromCombat,
  runStateBasedActions,
  setInternalTag,
  shufflePlayerLibrary,
} from './sba';

export type ExtendedTriggerCondition = TriggerCondition;

export interface TriggerContext {
  sourceInstanceId?: string;
  actorPlayerId?: string;
  targetPlayerId?: string;
  damageAmount?: number;
  attackingPlaneswalker?: boolean;
  batchedTriggerKeys?: Set<string>;
  spellCard?: CardInstance;
  spellTargets?: TargetRef[];
  castFromZone?: ZoneType;
  xValue?: number;
  counterType?: string;
  extraObservers?: Array<{ instanceId: string; controllerId: string }>;
  selfAbilitiesRemoved?: boolean;
}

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
registerLayerBatchResolver((state) => evaluateContinuousEffects(state, { battlefieldOnly: true }));

registerZoneTriggerHooks({
  onTokenCreated: (state, tokenInstanceId, controllerId, events) => {
    fireTriggers(
      state,
      'etb',
      { sourceInstanceId: tokenInstanceId, actorPlayerId: controllerId },
      events
    );
  },
  onLeftBattlefield: (state, instanceId, previousControllerId, events) => {
    fireTriggers(
      state,
      'leaves_battlefield',
      { sourceInstanceId: instanceId, actorPlayerId: previousControllerId },
      events
    );
  },
  onSimultaneousBatchDied: (state, diedBatch, preDeathObservers, events) => {
    for (const dead of diedBatch) {
      fireTriggers(
        state,
        'dies',
        {
          sourceInstanceId: dead.instanceId,
          actorPlayerId: dead.controllerId,
          extraObservers: preDeathObservers,
          selfAbilitiesRemoved: dead.abilitiesRemoved,
        },
        events
      );
    }
  },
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

function getPlayerAnchorCard(state: GameState, playerId: string): CardInstance | null {
  const player = state.players.find((p) => p.id === playerId);
  if (player && player.commanders.length > 0) {
    const cmd = state.cards[player.commanders[0]];
    if (cmd) return cmd;
  }
  for (const inst of Object.values(state.cards)) {
    if (inst.ownerId === playerId && !inst.isToken) return inst;
  }
  return null;
}

function incrementPlayerTurnCounter(
  state: GameState,
  playerId: string,
  prefix: 'draws_t' | 'life_gained_t',
  delta: number
): void {
  if (delta <= 0) return;
  const anchor = getPlayerAnchorCard(state, playerId);
  if (!anchor) return;
  const key = `${prefix}${state.turnNumber}`;
  const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
  setInternalTag(anchor, key, String(prev + delta));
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
  skipTriggers = false,
  isDrawStepTurnDraw = false
): void {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || player.eliminated || count <= 0) return;

  // Check Alhammarret's Archive ("If you would draw a card except the first one you draw in each of your draw steps, draw two cards instead.")
  let archiveMultiplier = 1;
  if (state.status === 'playing') {
    const activePlayer = state.players[state.activePlayerIndex];
    const isOwnDrawStepFirst = isDrawStepTurnDraw && activePlayer?.id === playerId;
    if (!isOwnDrawStepFirst) {
      let archiveCount = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || isPhasedOut(perm) || perm.faceDown || perm.controllerId !== playerId) continue;
        if (perm.card.name.trim().toLowerCase() === "alhammarret's archive") {
          archiveCount++;
        }
      }
      if (archiveCount > 0) {
        archiveMultiplier = Math.pow(2, Math.min(archiveCount, 4));
      }
    }
  }
  const effectiveCount = count * archiveMultiplier;

  for (let i = 0; i < effectiveCount; i++) {
    const lib = state.zones.libraries[playerId] ?? [];
    if (lib.length === 0) {
      // Laboratory Maniac: "If you would draw a card while your library has no cards in it, you win the game instead."
      const hasLabMan = state.zones.battlefield.some((bfId) => {
        const perm = state.cards[bfId];
        return Boolean(
          perm &&
            !isPhasedOut(perm) &&
            !perm.faceDown &&
            perm.controllerId === playerId &&
            perm.card.name.trim().toLowerCase() === 'laboratory maniac'
        );
      });
      if (hasLabMan) {
        state.winnerId = playerId;
        state.status = 'finished';
        const winMsg = `${player.name} wins the game via Laboratory Maniac!`;
        events.push(winMsg);
        appendLog(state, 'system', winMsg, { actorPlayerId: playerId, cardName: 'Laboratory Maniac' });
        return;
      }
      player.eliminatedReason = 'deck_out';
      return;
    }
    const topId = lib[0];
    moveCardToZone(state, topId, 'hand', { events });
    if (state.status === 'playing') {
      incrementPlayerTurnCounter(state, playerId, 'draws_t', 1);
    }
    if (!skipTriggers && state.status === 'playing') {
      fireTriggers(state, 'draw_card', { actorPlayerId: playerId }, events);
    }
  }
}

function extractTriggerHeaderPart(description: string, cardName: string): string {
  const frontName = cardName.split(/\s*\/\/\s*/)[0].trim();
  const escaped = frontName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let normalized = escaped.length >= 2
    ? description.replace(new RegExp(escaped, 'gi'), '~')
    : description;
  // Handle short legendary names before comma (e.g. "Alela, Cunning Conqueror" -> "Alela")
  if (frontName.includes(',')) {
    const shortName = frontName.split(',')[0].trim();
    if (shortName.length >= 3) {
      normalized = normalized.replace(
        new RegExp(`\\b${shortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
        '~'
      );
    }
  } else {
    // Also handle non-comma legendary names ("Kaalia of the Vast" -> "Kaalia", "Rhys the Exiled" -> "Rhys", "Elanor Gardner" -> "Elanor")
    const firstWordMatch = frontName.match(/^([A-Z][a-z'\u2019-]{2,})(?:\s+(?:of|the)\s+|\s+[A-Z][a-z'\u2019-]+)/);
    if (firstWordMatch) {
      const shortWord = firstWordMatch[1];
      if (!/^(?:The|Agent|Angel|Ancient|Archfiend|Aven|Battle|Blighted|Blood|Bountiful|Brave|Cabal|Castle|Clever|Cloud|Coastal|Command|Copperhorn|Crypt|Curiosity|Darksteel|Dauthi|Deadeye|Dread|Elvish|Enduring|Eternal|Faerie|Favorable|Felidar|Fierce|Firemane|Flawless|Fortune|Frostcliff|Generous|Ghostly|Gilded|Glaring|Glen|Glimmer|Goldvein|Grand|Grave|Grim|Guardian|Hagra|Hammers|High|Honest|Hungering|Hydroid|Impact|Invisible|Iron|Ivory|Killer|Kuldotha|Laboratory|Lantern|Leyline|Lightmine|Lion|Liquimetal|Lunarch|Lupinflower|Maze|Midnight|Military|Minister|Mirror|Mistveil|Mockingbird|Molten|Monastery|Myriad|Mystic|Nesting|Night|Nimbus|No|Notorious|Nykthos|Oakhollow|Ocelot|Ogre|Orzhov|Paladin|Parting|Patchwork|Path|Pawn|Persistent|Phantasmal|Phoenix|Phyrexian|Placid|Polymorphist|Primordial|Prismatic|Professional|Professor|Prowess|Rathi|Realmwalker|Reassembling|Reckless|Reliquary|Restless|Retreat|Righteous|Rimewood|Rootcast|Rustvale|Sacred|Sanguine|Scoured|Scourge|Sculpting|Sea|Season|Second|Secret|Shambling|Shamanic|Shardmage|Sheltered|Shoreline|Silent|Silundi|Single|Skyhunter|Slayers|Solitary|Spark|Spellstutter|Sphere|Spirit|Split|Springleaf|Starfield|Starscape|Stitch|Stocking|Stone|Storm|Sunblast|Sundering|Sunhome|Sunlit|Sunset|Supreme|Suture|Talisman|Tangled|Tectonic|Teleportation|Tempest|Temple|Tender|Terramorphic|Terror|Thought|Three|Thriving|Thundering|Timely|Tome|Touch|Toxic|Tragic|Tramway|Treasure|Twinflame|Unbound|Undergrowth|Unstoppable|Utopia|Valakut|Vastwood|Vault|Vaultborn|Verdant|Village|Vineglimmer|Voice|Void|Volatile|Voracious|Warren|Wash|Waterlogged|Weapons|Wear|Weftstalker|Welcoming|Wild|Wilderness|Wind|Windborn|Windswept|Witch|Witty|Woe|Wooded|Woodland)$/i.test(shortWord)) {
        normalized = normalized.replace(
          new RegExp(`\\b${shortWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'),
          '~'
        );
      }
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

function parsePrintedPower(raw?: string): number | null {
  if (!raw) return null;
  const n = parseInt(raw, 10);
  return Number.isNaN(n) ? null : n;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function spawnTokensWithEtb(
  state: GameState,
  spec: {
    controllerId: string;
    count: number;
    name: string;
    power: number;
    toughness: number;
    colors: ManaColor[];
    typeLine: string;
    keywords?: string[];
    tapped?: boolean;
    initialCounters?: Record<string, number>;
  },
  events: string[]
): { finalCount: number; createdIds: string[] } {
  const isCreatureToken = spec.typeLine.toLowerCase().includes('creature');
  const tokRep = applyTokenReplacements(state, spec.controllerId, spec.count, {
    isCreatureToken,
    tokenName: spec.name,
  });
  const createdEntries: Array<{ id: string; controllerId: string }> = [];

  for (let i = 0; i < tokRep.finalCount; i++) {
    const tokenId = nextDeterministicTokenId(state, i);
    const tokInst = createTokenCardInstance({
      instanceId: tokenId,
      controllerId: spec.controllerId,
      name: spec.name,
      power: spec.power,
      toughness: spec.toughness,
      colors: spec.colors,
      typeLine: spec.typeLine,
      keywords: spec.keywords,
      tapped: spec.tapped,
      turnNumber: state.turnNumber,
    });
    state.cards[tokenId] = tokInst;
    state.zones.battlefield.push(tokenId);
    if (spec.initialCounters) {
      for (const [cType, amt] of Object.entries(spec.initialCounters)) {
        if (amt <= 0) continue;
        const cRep = applyCounterReplacements(state, tokenId, cType, amt, 'etb', {
          actingPlayerId: spec.controllerId,
        });
        if (cRep.finalAmount > 0) {
          tokInst.counters[cType] = (tokInst.counters[cType] ?? 0) + cRep.finalAmount;
        }
      }
    }
    createdEntries.push({ id: tokenId, controllerId: spec.controllerId });
  }

  if (tokRep.extraTokens && tokRep.extraTokens.length > 0) {
    let extraSalt = tokRep.finalCount + 1;
    for (const extra of tokRep.extraTokens) {
      for (let j = 0; j < extra.count; j++) {
        const extraId = nextDeterministicTokenId(state, extraSalt++);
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
        createdEntries.push({ id: extraId, controllerId: extra.controllerId });
      }
    }
  }

  // CR 603.6a: Fire ETB triggers AFTER all simultaneous tokens have entered the battlefield
  for (const entry of createdEntries) {
    fireTriggers(
      state,
      'etb',
      { sourceInstanceId: entry.id, actorPlayerId: entry.controllerId },
      events
    );
  }

  return {
    finalCount: tokRep.finalCount,
    createdIds: createdEntries.map((e) => e.id),
  };
}

type LazyLayerMapGetter = () => Record<string, ComputedCardCharacteristics> | null;

const tribeWordRegexCache = new Map<string, RegExp>();
function getTribeWordRegex(tribe: string): RegExp {
  let re = tribeWordRegexCache.get(tribe);
  if (!re) {
    re = new RegExp(`\\b${escapeRegExp(tribe)}\\b`, 'i');
    if (tribeWordRegexCache.size > 1024) tribeWordRegexCache.clear();
    tribeWordRegexCache.set(tribe, re);
  }
  return re;
}

function cardHasSubtypeOrChangeling(
  state: GameState,
  inst: CardInstance,
  rawTribe: string,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const parts = rawTribe
    .split(/\||\s+or\s+/i)
    .map((p) => p.trim().toLowerCase().replace(/_/g, ' '))
    .filter(Boolean);
  if (parts.length === 0) return false;

  const tl = getActiveFaceTypeLine(inst);
  for (let i = 0; i < parts.length; i++) {
    if (getTribeWordRegex(parts[i]).test(tl)) {
      return true;
    }
  }

  // CR 702.73a: Changeling applies in ALL zones and on non-creature Kindred cards (e.g. Firdoch Core)!
  if (
    hasKeyword(inst.card.keywords ?? [], 'changeling') ||
    (inst.card.oracleText ? /\bchangeling\b/i.test(inst.card.oracleText) : false)
  ) {
    return true;
  }
  const kws = getEffectiveKeywords(state, inst.instanceId, getLayerMap ? getLayerMap() : undefined);
  return hasKeyword(kws, 'changeling');
}

function isModifiedCreature(state: GameState, inst: CardInstance): boolean {
  if (!isCreature(inst.card)) return false;
  if (Object.entries(inst.counters).some(([k, v]) => !k.startsWith('__') && v > 0)) return true;
  for (const id of state.zones.battlefield) {
    const att = state.cards[id];
    if (!att || isPhasedOut(att) || att.attachedTo !== inst.instanceId) continue;
    if (att.card.typeLine.toLowerCase().includes('equipment')) return true;
    if (isAura(att.card) && att.controllerId === inst.controllerId) return true;
  }
  return false;
}

type ParsedTriggerHeader = ReturnType<typeof parseTriggerHeader> | ReturnType<typeof parseV4TriggerHeader>;

const parsedTriggerHeaderCache = new Map<string, ParsedTriggerHeader>();
const effectiveTriggerEventsCache = new Map<string, ExtendedTriggerCondition[]>();
const cardTriggerEventSetCache = new Map<string, Set<ExtendedTriggerCondition>>();
const EMPTY_EVENT_SET = new Set<ExtendedTriggerCondition>();

function getParsedTriggerHeader(card: CardData, description: string): ParsedTriggerHeader {
  const key = `${card.name}::${description}`;
  if (parsedTriggerHeaderCache.has(key)) {
    return parsedTriggerHeaderCache.get(key) ?? null;
  }
  const headerPart = extractTriggerHeaderPart(description, card.name);
  const hdr = parseTriggerHeader(headerPart, card) ?? parseV4TriggerHeader(headerPart, card);
  if (parsedTriggerHeaderCache.size > 4000) parsedTriggerHeaderCache.clear();
  parsedTriggerHeaderCache.set(key, hdr);
  return hdr;
}

interface WeakTriggerEventSetEntry {
  name: string;
  typeLine: string;
  oracleText: string | undefined;
  producedMana: readonly string[] | undefined;
  events: Set<ExtendedTriggerCondition>;
}

const weakCardTriggerEventSetCache = new WeakMap<CardData, WeakTriggerEventSetEntry>();

function getCardTriggerEventSet(card: CardData): Set<ExtendedTriggerCondition> {
  if (!card.oracleText && card.typeLine.includes('Basic Land')) return EMPTY_EVENT_SET;
  const weakHit = weakCardTriggerEventSetCache.get(card);
  if (
    weakHit &&
    weakHit.name === card.name &&
    weakHit.typeLine === card.typeLine &&
    weakHit.oracleText === card.oracleText &&
    weakHit.producedMana === card.producedMana
  ) {
    return weakHit.events;
  }
  const key = `${card.id}::${card.name}::${card.oracleText ?? ''}`;
  const cached = cardTriggerEventSetCache.get(key);
  if (cached) {
    weakCardTriggerEventSetCache.set(card, {
      name: card.name,
      typeLine: card.typeLine,
      oracleText: card.oracleText,
      producedMana: card.producedMana,
      events: cached,
    });
    return cached;
  }
  const compiled = compileCard(card);
  let set: Set<ExtendedTriggerCondition> | null = null;
  for (const eff of compiled.effects) {
    if (eff.timing !== 'triggered') continue;
    for (const ev of resolveEffectiveTriggerEvents(eff, card, compiled.effects)) {
      if (!set) set = new Set<ExtendedTriggerCondition>();
      set.add(ev);
    }
  }
  const result = set ?? EMPTY_EVENT_SET;
  if (cardTriggerEventSetCache.size > 4000) cardTriggerEventSetCache.clear();
  cardTriggerEventSetCache.set(key, result);
  weakCardTriggerEventSetCache.set(card, {
    name: card.name,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    producedMana: card.producedMana,
    events: result,
  });
  return result;
}

/**
 * Determine which runtime trigger lifecycle events an effect actually listens to,
 * reconciling legacy staple `trigger` tags (`upkeep` on draw-step/main-phase triggers,
 * `attacks` on beginning-of-combat triggers, `cast_spell` on Guardian Project / Baral,
 * `draw_card` on Waste Not, and dual `etb`+`attacks` triggers).
 */
function resolveEffectiveTriggerEvents(
  eff: CompiledCardEffect,
  card: CardData,
  allEffects?: CompiledCardEffect[]
): ExtendedTriggerCondition[] {
  if (eff.timing !== 'triggered') return [];
  const hasSiblingEtb = Boolean(allEffects?.some((e) => e !== eff && e.timing === 'triggered' && e.trigger === 'etb'));
  const hasSiblingAtk = Boolean(allEffects?.some((e) => e !== eff && e.timing === 'triggered' && e.trigger === 'attacks'));
  const cacheKey = `${card.name}::${eff.id}::${eff.trigger ?? ''}::${hasSiblingEtb ? 1 : 0}${hasSiblingAtk ? 1 : 0}::${eff.description}`;
  const cached = effectiveTriggerEventsCache.get(cacheKey);
  if (cached) return cached;

  const compute = (): ExtendedTriggerCondition[] => {
    const descLower = (eff.description ?? '').toLowerCase();
    const idLower = eff.id.toLowerCase();

    // Dual ETB + Attacks triggers (single compiled effect like `ext_trig:self_etb_or_attacks:` or `t5_kindred_discovery_etb`);
    // if the card ALREADY declares separate sibling `etb` and `attacks` effects (e.g. Nadaar), keep each on its own trigger!
    if (
      idLower.includes('self_etb_or_attacks') ||
      /\benters(?:\s+the\s+battlefield)?\s+or\s+attacks\b/.test(descLower)
    ) {
      if (eff.trigger === 'etb' && hasSiblingAtk) return ['etb'];
      if (eff.trigger === 'attacks' && hasSiblingEtb) return ['attacks'];
      return ['etb', 'attacks'];
    }

    // Baral triggers on countering a spell, NEVER on casting any spell
    if (idLower === 't5_baral_loot' || /\bcounters?\s+a\s+spell\b/.test(descLower)) {
      return [];
    }

    // Guardian Project triggers when a nontoken creature ENTERS, not on cast
    if (idLower === 'guardian_project_trigger') {
      return ['etb'];
    }

    // Waste Not triggers on opponent discard, NEVER on draw_card
    if (
      idLower === 't2k_waste_not_trig' ||
      /^whenever\s+(?:an\s+opponent|a\s+player|you)\s+discards?\b/.test(descLower)
    ) {
      return ['discard'];
    }

    // Main phase triggers (e.g. Black Market, v4_your_first_main / v4_your_postcombat_main)
    if (
      idLower.includes('v4_your_first_main') ||
      /\bat\s+(?:the\s+beginning\s+of\s+)?your\s+(?:first|precombat)\s+main\s+phase\b/.test(descLower)
    ) {
      return ['precombat_main'];
    }
    if (
      idLower.includes('v4_your_postcombat_main') ||
      /\bat\s+(?:the\s+beginning\s+of\s+)?your\s+postcombat\s+main\s+phase\b/.test(descLower)
    ) {
      return ['postcombat_main'];
    }

    // Draw step triggers (Kami of the Crescent Moon, Howling Mine, Font of Mythos, Nekusar, Sylvan Library)
    if (
      idLower.includes('draw_step') ||
      /\bat\s+the\s+beginning\s+of\s+(?:your|each\s+player's|each\s+opponent's)\s+draw\s+step\b/.test(descLower)
    ) {
      return ['draw_step'];
    }

    // Beginning of combat triggers (Helm of the Host, Unnatural Growth, Luminarch Aspirant, Eshki)
    if (
      idLower === 't5_helm_of_the_host_combat' ||
      idLower === 't5_unnatural_growth_combat' ||
      /\bat\s+the\s+beginning\s+of\s+(?:each\s+|your\s+)?combat\b/.test(descLower)
    ) {
      return ['beginning_of_combat'];
    }

    // Mangara triggers on BOTH opponent attacking with 2+ creatures AND casting their 2nd spell
    if (idLower === 't5_mangara_draw') {
      return ['attacks', 'cast_spell'];
    }

    if (eff.trigger) {
      return [eff.trigger];
    }

    // Fallback for compiled triggers whose `trigger` field was omitted
    const hdr = getParsedTriggerHeader(card, eff.description);
    if (hdr?.baseTrigger) return [hdr.baseTrigger];
    if (hdr?.kind === 'v4_your_first_main') return ['precombat_main'];
    if (hdr?.kind === 'v4_your_postcombat_main') return ['postcombat_main'];
    return [];
  };

  const out = compute();
  if (effectiveTriggerEventsCache.size > 4000) effectiveTriggerEventsCache.clear();
  effectiveTriggerEventsCache.set(cacheKey, out);
  return out;
}

/** Track once-per-attack-declaration batching for "Whenever you attack" / "Whenever one or more ... attack". */
function claimAttackBatchOnce(state: GameState, perm: CardInstance, effId: string): boolean {
  const live = state.cards[perm.instanceId] ?? perm;
  const key = `atk_batch_${effId.replace(/[^a-z0-9_]/gi, '').slice(0, 20)}`;
  const stamp = `${state.turnNumber}@${state.actionSequence}`;
  if (getInternalTagValue(live, key) === stamp) {
    return false;
  }
  setInternalTag(live, key, stamp);
  return true;
}

/** Track per-player draws seen this turn by `perm` and evaluate extra/2nd/3rd draw rules accurately. */
function checkPerTurnDrawTrigger(
  state: GameState,
  perm: CardInstance,
  actorPlayerId: string | undefined,
  mode: 'second' | 'third' | 'extra',
  onlyDuringActorsTurn = false
): boolean {
  if (!actorPlayerId) return false;
  const activePlayer = state.players[state.activePlayerIndex];
  const isActorsTurn = activePlayer?.id === actorPlayerId;
  if (onlyDuringActorsTurn && !isActorsTurn) return false;

  const live = state.cards[perm.instanceId] ?? perm;
  const drawKey = `seen_draws_${actorPlayerId}_t${state.turnNumber}`;
  const nextCount = (parseInt(getInternalTagValue(live, drawKey) ?? '0', 10) || 0) + 1;
  setInternalTag(live, drawKey, String(nextCount));

  if (mode === 'extra') {
    // CR: "except the first one they draw in each of their draw steps"
    // On an opponent's own turn, their 1st draw is their draw-step draw (skip);
    // on ANY other player's turn, even their 1st draw is an extra draw (triggers)!
    return !(isActorsTurn && nextCount === 1);
  }
  if (mode === 'third') {
    return nextCount === 3;
  }
  return nextCount === 2;
}

function checkColorFilter(card: CardData, filterLower: string): boolean {
  if (filterLower.includes('multicolored') && card.colors.length < 2) return false;
  if (filterLower.includes('colorless') && card.colors.length > 0) return false;
  if (/\bwhite\b/.test(filterLower) && !card.colors.includes('W')) return false;
  if (/\bblue\b/.test(filterLower) && !card.colors.includes('U')) return false;
  if (/\bblack\b/.test(filterLower) && !card.colors.includes('B')) return false;
  if (/\bred\b/.test(filterLower) && !card.colors.includes('R')) return false;
  if (/\bgreen\b/.test(filterLower) && !card.colors.includes('G')) return false;
  return true;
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
  effId: string,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  if (kind === 'cast_self' || kind === 'v4_cast_self') return false; // Handled directly on CAST_SPELL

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
        const allowsSelfViaOrAnother = /^when(?:ever)?\s+(?:~|this\s+\w+)\s+or\s+another\b/i.test(rawHdrLower);
        if (isSelf && allowsSelfViaOrAnother) return true;
        if (excludeSelf && isSelf) return false;
        if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
        if (scopeIsOpp && entered.controllerId === perm.controllerId) return false;
        return cardHasSubtypeOrChangeling(state, entered, tribe, getLayerMap);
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
          if (scopeIsOpp) {
            if (entered.controllerId === perm.controllerId) return false;
          } else if (scopeIsOwn || !/\bany\b/.test(rawHdrLower)) {
            if (entered.controllerId !== perm.controllerId) return false;
          }
          if (excludeSelf && isSelf) return false;
          const filterWords = filterStr.replace(/_/g, ' ');
          if (!checkColorFilter(entered.card, filterWords)) return false;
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
          const enteredTlLow = entered.card.typeLine.toLowerCase();
          if (/\bswamp\b/.test(rawHdrLower) && !enteredTlLow.includes('swamp')) return false;
          if (/\bisland\b/.test(rawHdrLower) && !enteredTlLow.includes('island')) return false;
          if (/\bplains\b/.test(rawHdrLower) && !enteredTlLow.includes('plains')) return false;
          if (/\bmountain\b/.test(rawHdrLower) && !enteredTlLow.includes('mountain')) return false;
          if (/\bforest\b/.test(rawHdrLower) && !enteredTlLow.includes('forest')) return false;
          if (filterStr.includes('chosen_type') || /\bchosen\s+type\b/.test(rawHdrLower)) {
            const chosenType = getInternalTagValue(perm, 'chosen_type');
            if (chosenType && !cardHasSubtypeOrChangeling(state, entered, chosenType, getLayerMap)) return false;
          }
          const kwMatch = rawHdrLower.match(
            /\bwith\s+(flying|trample|haste|lifelink|deathtouch|vigilance|menace|first\s+strike|double\s+strike|reach|hexproof|indestructible|defender|flash)\b/
          );
          if (kwMatch) {
            const kws = getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined);
            if (!hasKeyword(kws, kwMatch[1])) return false;
          }
          const powGte = rawHdrLower.match(/power\s+(\d+)\s+or\s+greater/);
          if (powGte && (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 0) < parseInt(powGte[1], 10)) {
            return false;
          }
          const powLte = rawHdrLower.match(/power\s+(\d+)\s+or\s+less/);
          if (powLte && (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 99) > parseInt(powLte[1], 10)) {
            return false;
          }
          const mvGte = rawHdrLower.match(/mana\s+value\s+(\d+)\s+or\s+greater/);
          if (mvGte && entered.card.cmc < parseInt(mvGte[1], 10)) return false;
          const mvLte = rawHdrLower.match(/mana\s+value\s+(\d+)\s+or\s+less/);
          if (mvLte && entered.card.cmc > parseInt(mvLte[1], 10)) return false;
          return true;
        }
        case 'v4_zone_creature_etb':
          if (!isCreature(entered.card)) return false;
          if (scopeIsOwn && entered.controllerId !== perm.controllerId) return false;
          return true;
        case 'creature_power_4_enters': {
          if (!isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
          if (excludeSelf && isSelf) return false;
          const pt = getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined);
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

    case 'leaves_battlefield': {
      const left = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      if (/\bduring\s+your\s+turn\b/.test(rawHdrLower)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== perm.controllerId) return false;
      }
      if (kind === 'leaves_battlefield') {
        if (/\b(?:a|another|one\s+or\s+more)\s+(?:nontoken\s+)?(?:creature|permanent|artifact|enchantment|token)\b/.test(rawHdrLower)) {
          if (!left) return false;
          if (excludeSelf && isSelf) return false;
          if (/\banother\b/.test(rawHdrLower) && isSelf) return false;
          if (nontokenOnly && left.isToken) return false;
          if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
          if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
          if (/\bcreature\b/.test(rawHdrLower) && !isCreature(left.card)) return false;
          if (/\bartifact\b/.test(rawHdrLower) && !/\bcreature\b/.test(rawHdrLower) && !isArtifact(left.card)) return false;
          return true;
        }
        return isSelf;
      }
      return false;
    }

    case 'attacks': {
      const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!attacker) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;

      if (kind.startsWith('v4_tribe_attacks_')) {
        const tribe = kind.slice('v4_tribe_attacks_'.length);
        if (excludeSelf && isSelf) return false;
        if (!isCreature(attacker.card)) return false;
        if (scopeIsOwn && attacker.controllerId !== perm.controllerId) return false;
        if (scopeIsOpp && attacker.controllerId === perm.controllerId) return false;
        if (!cardHasSubtypeOrChangeling(state, attacker, tribe)) return false;
        if (/\bone\s+or\s+more\b/.test(rawHdrLower)) {
          return claimAttackBatchOnce(state, perm, effId);
        }
        return true;
      }
      if (kind === 'self_attacks' || kind === 'self_etb_or_attacks') {
        return isSelf;
      }
      if (kind === 'equipped_creature_attacks' || kind === 'enchanted_creature_attacks') {
        return perm.attachedTo === attacker.instanceId;
      }
      if (kind === 'own_creature_attacks_alone') {
        const atkCount =
          state.combat.attackers.length > 0
            ? state.combat.attackers.length
            : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
        return (
          isCreature(attacker.card) &&
          attacker.controllerId === perm.controllerId &&
          atkCount === 1
        );
      }
      if (kind === 'v4_you_attack' || kind === 'v4_you_attack_with') {
        if (!isCreature(attacker.card)) return false;
        if (scopeIsOpp) {
          if (attacker.controllerId === perm.controllerId) return false;
        } else if (scopeIsOwn || !/\ba\s+player\s+attacks\b/.test(rawHdrLower)) {
          if (attacker.controllerId !== perm.controllerId) return false;
        }
        if (/\bartifact\s+creatures?\b/.test(rawHdrLower) && !isArtifact(attacker.card)) return false;
        const cntMatch = rawHdrLower.match(/\bwith\s+(two|three|four|five|\d+)\s+or\s+more\b/);
        if (cntMatch) {
          const wordMap: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };
          const req = wordMap[cntMatch[1]] ?? (parseInt(cntMatch[1], 10) || 1);
          const atkCount =
            state.combat.attackers.length > 0
              ? state.combat.attackers.length
              : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
          if (atkCount < req) return false;
        }
        return claimAttackBatchOnce(state, perm, effId);
      }
      if (kind === 'own_creatures_attack') {
        if (excludeSelf && isSelf) return false;
        if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
        if (/\bnon-?human\b/.test(rawHdrLower) && cardHasSubtypeOrChangeling(state, attacker, 'human')) {
          return false;
        }
        if (/\bartifact\s+creatures?\b/.test(rawHdrLower) && !isArtifact(attacker.card)) return false;
        if (/\bchosen\s+type\b/.test(rawHdrLower)) {
          const chosenType = getInternalTagValue(perm, 'chosen_type');
          if (chosenType && !cardHasSubtypeOrChangeling(state, attacker, chosenType)) return false;
        }
        if (/\bone\s+or\s+more\b/.test(rawHdrLower)) {
          return claimAttackBatchOnce(state, perm, effId);
        }
        return true;
      }
      if (kind === 'v4_opp_attacks') {
        if (!isCreature(attacker.card) || attacker.controllerId === perm.controllerId) return false;
        if (/\bone\s+or\s+more\b/.test(rawHdrLower)) {
          return claimAttackBatchOnce(state, perm, effId);
        }
        return true;
      }
      return false;
    }

    case 'deals_combat_damage_to_player': {
      const source = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!source) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;

      if (kind.startsWith('v4_tribe_combat_damage_')) {
        const tribe = kind.slice('v4_tribe_combat_damage_'.length);
        if (excludeSelf && isSelf) return false;
        if (!isCreature(source.card)) return false;
        if (scopeIsOwn && source.controllerId !== perm.controllerId) return false;
        if (scopeIsOpp && source.controllerId === perm.controllerId) return false;
        if (!cardHasSubtypeOrChangeling(state, source, tribe)) return false;
        if (/\bone\s+of\s+your\s+opponents\b|\ban\s+opponent\b/.test(rawHdrLower)) {
          if (context.targetPlayerId === perm.controllerId) return false;
        }
        return true;
      }
      if (kind === 'self_combat_damage_player') {
        return isSelf;
      }
      if (kind === 'equipped_creature_combat_damage' || kind === 'enchanted_creature_combat_damage') {
        return perm.attachedTo === source.instanceId;
      }
      if (kind === 'own_creatures_combat_damage_player') {
        if (!isCreature(source.card)) return false;
        if (excludeSelf && isSelf) return false;
        if (/\bone\s+of\s+your\s+opponents\b/.test(rawHdrLower)) {
          // Edric / Gix: ANY creature dealing combat damage to an opponent of perm's controller!
          return context.targetPlayerId !== perm.controllerId;
        }
        if (scopeIsOpp) {
          if (source.controllerId === perm.controllerId) return false;
        } else if (hdr?.actorScope !== 'any') {
          if (source.controllerId !== perm.controllerId) return false;
        }
        if (/\bmodified\b/.test(rawHdrLower) && !isModifiedCreature(state, source)) return false;
        if (
          /\b(?:creature\s+token|token\s+creature|a\s+token|tokens?)\b/.test(rawHdrLower) &&
          !/\bnontoken\b/.test(rawHdrLower) &&
          !source.isToken
        ) {
          return false;
        }
        if (/\bnontoken\b/.test(rawHdrLower) && source.isToken) return false;
        if (/\bcombat\s+damage\s+to\s+an\s+opponent\b/.test(rawHdrLower) && context.targetPlayerId === perm.controllerId) {
          return false;
        }
        return true;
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

    case 'draw_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'v4_your_draw_step') return isOwnTurn;
      if (kind === 'v4_each_draw_step') return true;
      if (kind === 'v4_opp_draw_step') return !isOwnTurn;
      if (/\beach\s+opponent's\b/.test(rawHdrLower)) return !isOwnTurn;
      if (/\beach\s+player's\b/.test(rawHdrLower)) return true;
      return isOwnTurn;
    }

    case 'precombat_main': {
      return context.actorPlayerId === perm.controllerId;
    }

    case 'postcombat_main': {
      return context.actorPlayerId === perm.controllerId;
    }

    case 'beginning_of_combat': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (kind === 'each_combat' || /\beach\s+combat\b/.test(rawHdrLower)) return true;
      if (/\bopponent's\b/.test(rawHdrLower)) return !isOwnTurn;
      return isOwnTurn;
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

      // Turn-timing constraint ("during each opponent's turn" / "during an opponent's turn", e.g. Alela)
      if (/\bduring\s+(?:each|an)\s+opponent's\s+turn\b/.test(rawHdrLower)) {
        const activePlayer = state.players[state.activePlayerIndex];
        if (activePlayer?.id === perm.controllerId) return false;
      }

      // Origin-zone cast constraints ("from exile", "from your graveyard", "from anywhere other than your hand")
      if (/\bfrom\s+exile\b/.test(rawHdrLower) && context.castFromZone !== 'exile') return false;
      if (/\bfrom\s+(?:your\s+)?graveyard\b/.test(rawHdrLower) && context.castFromZone !== 'graveyard') return false;
      if (
        /\bfrom\s+anywhere\s+other\s+than\s+(?:your\s+)?hand\b|\bother\s+than\s+(?:your\s+)?hand\b/.test(rawHdrLower) &&
        (!context.castFromZone || context.castFromZone === 'hand')
      ) {
        return false;
      }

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
        if (filterStr.includes('aura_equipment_or_vehicle') || /\baura,\s*equipment,\s*or\s+vehicle\b/.test(rawHdrLower)) {
          const tl = spell.card.typeLine.toLowerCase();
          return isAura(spell.card) || tl.includes('equipment') || tl.includes('vehicle');
        }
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
        if (/\bfrom\s+exile\b/.test(rawHdrLower)) return context.castFromZone === 'exile';
        if (/\bfrom\s+(?:your\s+)?graveyard\b/.test(rawHdrLower)) return context.castFromZone === 'graveyard';
        if (/\bfrom\s+anywhere\s+other\s+than\s+(?:your\s+)?hand\b|\bother\s+than\s+(?:your\s+)?hand\b/.test(rawHdrLower)) {
          return Boolean(context.castFromZone && context.castFromZone !== 'hand');
        }
        if (/\bchosen\s+type\b/.test(rawHdrLower)) {
          const chosenType = getInternalTagValue(perm, 'chosen_type');
          if (!chosenType) return false;
          return cardHasSubtypeOrChangeling(state, spell, chosenType);
        }
        if (/\bwithout\s+paying\s+its\s+mana\s+cost\b/.test(rawHdrLower)) {
          return false;
        }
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
        const onlyDuringTurn = /\bduring\s+(?:their|your|each)\s+turn\b/.test(rawHdrLower);
        const mode =
          kind === 'v4_opp_extra_draw'
            ? 'extra'
            : /\b(?:third|3rd)\s+card\b/.test(rawHdrLower)
            ? 'third'
            : 'second';
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, mode, onlyDuringTurn);
      }
      return false;
    }

    case 'gain_life':
      return kind === 'you_gain_life' && context.actorPlayerId === perm.controllerId;

    case 'lose_life': {
      if (scopeIsOpp || kind === 'opponent_loses_life') {
        return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      }
      if (scopeIsOwn) return context.actorPlayerId === perm.controllerId;
      return Boolean(context.actorPlayerId);
    }

    case 'sacrifice': {
      const sacCard = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      if (sacCard) {
        if (/\bcreature\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isCreature(sacCard.card)) return false;
        if (/\bartifact\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isArtifact(sacCard.card)) return false;
        if (/\btreasure\b/.test(rawHdrLower) && !sacCard.card.typeLine.toLowerCase().includes('treasure')) return false;
        if (/\bclue\b/.test(rawHdrLower) && !sacCard.card.typeLine.toLowerCase().includes('clue')) return false;
        if (/\bfood\b/.test(rawHdrLower) && !sacCard.card.typeLine.toLowerCase().includes('food')) return false;
        if (/\bland\b/.test(rawHdrLower) && !/\bpermanent\b/.test(rawHdrLower) && !isLand(sacCard.card)) return false;
      }
      return true;
    }

    case 'discard': {
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      return Boolean(context.actorPlayerId);
    }

    case 'becomes_target': {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt) return false;
      const isSelf = context.sourceInstanceId === perm.instanceId;
      if (/\bbecomes\s+the\s+target\b/.test(rawHdrLower)) {
        if (/\b(?:a|any)\s+creature\b/.test(rawHdrLower)) {
          if (!isCreature(tgt.card)) return false;
          if (/\byou\s+control\b/.test(rawHdrLower) && tgt.controllerId !== perm.controllerId) return false;
          return true;
        }
        return isSelf;
      }
      return isSelf;
    }

    case 'tap_for_mana': {
      const tappedSrc = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tappedSrc) return false;
      // Enchanted land aura triggers (Wild Growth, Utopia Sprawl, Overgrowth, Fertile Ground)
      if (/\benchanted\b/.test(rawHdrLower)) {
        return perm.attachedTo === tappedSrc.instanceId;
      }
      // Self-tap triggers (City of Brass, "Whenever ~ becomes tapped" / "Whenever this land is tapped")
      const permNameLow = perm.card.name.toLowerCase();
      if (
        /\b(?:~|this\s+(?:land|permanent|artifact|creature))\s+(?:is\s+tapped|becomes\s+tapped)\b/.test(rawHdrLower) ||
        (permNameLow.length >= 3 && rawHdrLower.includes(permNameLow) && /\b(?:becomes\s+tapped|is\s+tapped)\b/.test(rawHdrLower))
      ) {
        return tappedSrc.instanceId === perm.instanceId;
      }
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      if (/\bforest\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('forest')) return false;
      if (/\bisland\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('island')) return false;
      if (/\bswamp\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('swamp')) return false;
      if (/\bmountain\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('mountain')) return false;
      if (/\bplains\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('plains')) return false;
      if (/\bsnow\s+land\b/.test(rawHdrLower) && !tappedSrc.card.typeLine.toLowerCase().includes('snow')) return false;
      if (/\bland\b/.test(rawHdrLower) && !isLand(tappedSrc.card)) return false;
      if (/\bcreature\b/.test(rawHdrLower) && !/\bland\b/.test(rawHdrLower) && !isCreature(tappedSrc.card)) return false;
      return true;
    }

    case 'counters_put': {
      const targetPerm = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (scopeIsOwn && context.actorPlayerId !== perm.controllerId) return false;
      if (scopeIsOpp && context.actorPlayerId === perm.controllerId) return false;
      if (context.counterType) {
        if (/\+1\/\+1/.test(rawHdrLower) && context.counterType !== '+1/+1') return false;
        if (/-1\/-1/.test(rawHdrLower) && context.counterType !== '-1/-1') return false;
      }
      if (/\bon\s+(?:~|this\s+creature|this\s+permanent)\b/.test(rawHdrLower)) {
        return context.sourceInstanceId === perm.instanceId;
      }
      if (targetPerm && /\bon\s+a\s+creature\s+you\s+control\b/.test(rawHdrLower)) {
        return isCreature(targetPerm.card) && targetPerm.controllerId === perm.controllerId;
      }
      return true;
    }

    default:
      return false;
  }
}

function matchesExtendedTrigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const kind = eff.id.split(':')[1] ?? '';
  const hdr = getParsedTriggerHeader(perm.card, eff.description);
  return matchesTriggerByKind(state, perm, kind, hdr, eff.description, eff.id, condition, context, getLayerMap);
}

/**
 * Unified smart trigger matcher for ALL non-`ext_trig:` scripted triggers
 * (`staples.ts`, `staplesExtra.ts`, `staplesTop500.ts`, `t2k_*`, `c1k_*`, `c2k_*`).
 * Handles named Commander staples whose descriptions are abbreviated, delegates standard
 * Oracle headers to `matchesTriggerByKind`, and fails CLOSED (never default-true!).
 */
function matchesScriptedTrigger(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  getLayerMap?: LazyLayerMapGetter
): boolean {
  const nameLower = perm.card.name.toLowerCase();
  const desc = (eff.description ?? '').toLowerCase();
  const isSelf = context.sourceInstanceId === perm.instanceId;

  // --- 1. Exact named-staple overrides where descriptions are abbreviated or carry special MTG rules ---
  if (condition === 'etb') {
    const entered = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!entered) return false;

    if (
      nameLower === 'impact tremors' ||
      nameLower === 'purphoros, god of the forge' ||
      nameLower === "cathars' crusade"
    ) {
      return !isSelf && isCreature(entered.card) && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'the great henge') {
      return !isSelf && isCreature(entered.card) && !entered.isToken && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'guardian project') {
      if (isSelf || !isCreature(entered.card) || entered.isToken || entered.controllerId !== perm.controllerId) {
        return false;
      }
      const enteredName = entered.card.name.trim().toLowerCase();
      const dupOnBf = state.zones.battlefield.some((id) => {
        if (id === entered.instanceId) return false;
        const c = state.cards[id];
        return c && !isPhasedOut(c) && c.controllerId === perm.controllerId && isCreature(c.card) && c.card.name.trim().toLowerCase() === enteredName;
      });
      const dupInGy = (state.zones.graveyards[perm.controllerId] ?? []).some((id) => {
        const c = state.cards[id];
        return c && isCreature(c.card) && c.card.name.trim().toLowerCase() === enteredName;
      });
      return !dupOnBf && !dupInGy;
    }
    if (nameLower === "garruk's uprising" || nameLower === 'elemental bond') {
      if (eff.id.includes('_self_etb')) return isSelf;
      if (isSelf || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
      const minP = nameLower === 'elemental bond' ? 3 : 4;
      return (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 0) >= minP;
    }
    if (nameLower === 'soul warden' || nameLower === "soul's attendant") {
      return !isSelf && isCreature(entered.card);
    }
    if (nameLower === 'suture priest') {
      if (isSelf || !isCreature(entered.card)) return false;
      // Legacy combined single effect handles both; split own/opp triggers (e.g. t2k_suture_priest_own_etb / _opp_etb) filter strictly!
      if (eff.id === 't2k_suture_priest_etb') return true;
      if (eff.id.includes('_opp_') || /\bopponent\b|\bopposing\b/.test(desc)) {
        return entered.controllerId !== perm.controllerId;
      }
      if (eff.id.includes('_own_') || /\byou\s+control\b|\bunder\s+your\s+control\b|\byour\s+creature\b/.test(desc)) {
        return entered.controllerId === perm.controllerId;
      }
      return true;
    }
    if (nameLower === 'welcoming vampire') {
      if (isSelf || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
      return (getEffectivePowerToughness(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 99) <= 2;
    }
    if (nameLower === 'authority of the consuls') {
      return !isSelf && isCreature(entered.card) && entered.controllerId !== perm.controllerId;
    }
    if (nameLower === 'terror of the peaks') {
      return !isSelf && isCreature(entered.card) && entered.controllerId === perm.controllerId;
    }
    if (nameLower === 'kindred discovery') {
      if (isSelf || !isCreature(entered.card) || entered.controllerId !== perm.controllerId) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      return chosenType ? cardHasSubtypeOrChangeling(state, entered, chosenType, getLayerMap) : true;
    }
    if (nameLower === 'weftstalker ardent') {
      return !isSelf && entered.controllerId === perm.controllerId && (isCreature(entered.card) || isArtifact(entered.card));
    }
    if (nameLower === 'evelyn, the covetous') {
      return isSelf || (entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'vampire', getLayerMap));
    }
    if (nameLower === 'momo, friendly flier') {
      return !isSelf && entered.controllerId === perm.controllerId && isCreature(entered.card) && hasKeyword(getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined), 'flying');
    }
    if (nameLower === 'high perfect morcant') {
      return isSelf || (entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'elf', getLayerMap));
    }
    if (nameLower === 'haliya, guided by light') {
      return isSelf || (entered.controllerId === perm.controllerId && (isCreature(entered.card) || isArtifact(entered.card)));
    }
    if (nameLower === 'elvish warmaster') {
      return !isSelf && entered.controllerId === perm.controllerId && cardHasSubtypeOrChangeling(state, entered, 'elf', getLayerMap);
    }
    if (nameLower === 'ingenious artillerist') {
      return entered.controllerId === perm.controllerId && isArtifact(entered.card);
    }
    if (nameLower === 'kappa cannoneer') {
      return isSelf || (entered.controllerId === perm.controllerId && isArtifact(entered.card));
    }
    if (nameLower === 'weapons manufacturing') {
      return !isSelf && entered.controllerId === perm.controllerId && !entered.isToken && isArtifact(entered.card);
    }
    if (nameLower === 'tome of legends') {
      return Boolean(entered.isCommander && entered.controllerId === perm.controllerId);
    }
    if (nameLower === 'pollywog prodigy') {
      if (isSelf || entered.controllerId !== perm.controllerId || !isCreature(entered.card)) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const selfPt = getEffectivePowerToughness(state, perm.instanceId, lMap);
      const entPt = getEffectivePowerToughness(state, entered.instanceId, lMap);
      return Boolean(selfPt && entPt && (entPt.power > selfPt.power || entPt.toughness > selfPt.toughness));
    }
    if (
      nameLower === 'claim jumper' ||
      nameLower === 'aven interrupter' ||
      nameLower === 'guardian of faith' ||
      nameLower === 'karmic guide' ||
      nameLower === 'moonshaker cavalry' ||
      nameLower === 'loran of the third path' ||
      nameLower === 'elanor gardner' ||
      nameLower === 'rhoda, geist avenger' ||
      nameLower === 'sharae of numbing depths' ||
      nameLower === 'thickest in the thicket' ||
      nameLower === 'coin of fate' ||
      nameLower === 'honest work' ||
      nameLower === 'journey to nowhere' ||
      nameLower === 'angel of sanctions' ||
      nameLower === 'killer service' ||
      nameLower === 'illusions of grandeur' ||
      nameLower === 'volatile stormdrake'
    ) {
      return isSelf;
    }
    if (nameLower === 'lunarch veteran // luminous phantom') {
      return !isSelf && perm.activeFaceIndex !== 1 && entered.controllerId === perm.controllerId && isCreature(entered.card);
    }
    if (nameLower === 'cayth, famed mechanist') {
      if (eff.id.endsWith('_0')) return isSelf;
      return !isSelf && !entered.isToken && entered.controllerId === perm.controllerId && isCreature(entered.card);
    }
    if (/\bfabricat(?:e|ing)\b|\bfor\s+mirrodin\b|\bliving\s+weapon\b/.test(desc)) {
      return isSelf;
    }
    if (nameLower === 'selvala, heart of the wilds') {
      if (isSelf || !isCreature(entered.card)) return false;
      const lMap = getLayerMap ? getLayerMap() : undefined;
      const enteredP = getEffectivePowerToughness(state, entered.instanceId, lMap)?.power ?? 0;
      let maxOtherP = -999;
      for (const bid of state.zones.battlefield) {
        if (bid === entered.instanceId) continue;
        const other = state.cards[bid];
        if (!other || isPhasedOut(other) || !isCreature(other.card)) continue;
        maxOtherP = Math.max(maxOtherP, getEffectivePowerToughness(state, bid, lMap)?.power ?? 0);
      }
      return enteredP > maxOtherP;
    }
  }

  if (condition === 'beginning_of_combat') {
    if (nameLower === 'helm of the host') {
      return context.actorPlayerId === perm.controllerId && Boolean(perm.attachedTo && state.cards[perm.attachedTo]?.zone === 'battlefield');
    }
    if (nameLower === 'unnatural growth') {
      return true;
    }
  }

  if (condition === 'draw_step') {
    if (nameLower === 'howling mine') {
      return !perm.tapped;
    }
    if (nameLower === 'nekusar, the mindrazer' || nameLower === 'kami of the crescent moon' || nameLower === 'font of mythos') {
      return true;
    }
  }

  if (condition === 'attacks') {
    const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!attacker) return false;

    if (nameLower === 'noble hierarch' || nameLower === 'ignoble hierarch' || /\bexalted\b/.test(desc)) {
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      return (
        isCreature(attacker.card) &&
        attacker.controllerId === perm.controllerId &&
        atkCount === 1
      );
    }
    if (nameLower === 'sword of the animist') {
      return perm.attachedTo === attacker.instanceId;
    }
    if (nameLower === 'kaalia of the vast') {
      return isSelf && !context.attackingPlaneswalker;
    }
    if (
      nameLower === 'ilharg, the raze-boar' ||
      nameLower === 'rhys the exiled' ||
      nameLower === "smuggler's copter" ||
      nameLower === 'katara, waterbending master' ||
      nameLower === 'edgar, master machinist' ||
      nameLower === 'restless reef' ||
      nameLower === 'sunset saboteur'
    ) {
      return isSelf;
    }
    if (nameLower === 'warren warleader') {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'byrke, long ear of the law') {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId && (attacker.counters['+1/+1'] ?? 0) > 0;
    }
    if (nameLower === "banon, the returners' leader") {
      return isCreature(attacker.card) && attacker.controllerId === perm.controllerId && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'tome of legends') {
      return Boolean(attacker.isCommander && attacker.controllerId === perm.controllerId);
    }
    if (nameLower === 'lightmine field') {
      return isCreature(attacker.card) && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'military intelligence' || nameLower === 'firemane commando') {
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      if (atkCount < 2) return false;
      if (nameLower === 'military intelligence' && attacker.controllerId !== perm.controllerId) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'breena, the demagogue') {
      if (attacker.controllerId === perm.controllerId && context.targetPlayerId === perm.controllerId) return false;
      return Boolean(context.targetPlayerId && context.targetPlayerId !== perm.controllerId) && claimAttackBatchOnce(state, perm, eff.id);
    }
    if (/\bmyriad\b|\bmelee\b|\bmobilize\b/.test(desc)) {
      return perm.attachedTo ? perm.attachedTo === attacker.instanceId : isSelf;
    }
    if (nameLower === 'winota, joiner of forces') {
      return (
        isCreature(attacker.card) &&
        attacker.controllerId === perm.controllerId &&
        !cardHasSubtypeOrChangeling(state, attacker, 'human')
      );
    }
    if (nameLower === 'the ur-dragon') {
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      if (!cardHasSubtypeOrChangeling(state, attacker, 'dragon')) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'adeline, resplendent cathar') {
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'kindred discovery') {
      if (!isCreature(attacker.card) || attacker.controllerId !== perm.controllerId) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      return chosenType ? cardHasSubtypeOrChangeling(state, attacker, chosenType) : true;
    }
    if (nameLower === 'mangara, the diplomat') {
      if (attacker.controllerId === perm.controllerId) return false;
      const attackersAtMe =
        state.combat.attackers.length > 0
          ? state.combat.attackers.filter((a) => a.defendingPlayerId === perm.controllerId).length
          : parseInt(getInternalTagValue(attacker, `declared_atk_def_${perm.controllerId}`) ?? '0', 10) || 0;
      if (attackersAtMe < 2) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'alibou, ancient witness') {
      if (!isCreature(attacker.card) || !isArtifact(attacker.card) || attacker.controllerId !== perm.controllerId) {
        return false;
      }
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'curse of opulence' || /\benchanted\s+player\s+is\s+attacked\b/.test(desc)) {
      const enchantedPlayerId =
        getInternalTagValue(perm, 'enchanted_player') ??
        (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
      if (!enchantedPlayerId) return false;
      const attacksEnchanted = state.combat.attackers.some(
        (a) =>
          !a.defendingPlaneswalkerId &&
          a.defendingPlayerId === enchantedPlayerId &&
          a.attackerId === attacker.instanceId
      );
      if (!attacksEnchanted) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
    if (nameLower === 'aurelia, the law above') {
      const reqCount = /\bfive\b/.test(desc) ? 5 : 3;
      const atkCount =
        state.combat.attackers.length > 0
          ? state.combat.attackers.length
          : parseInt(getInternalTagValue(attacker, 'declared_attackers_batch') ?? '0', 10) || 0;
      if (atkCount < reqCount) return false;
      return claimAttackBatchOnce(state, perm, eff.id);
    }
  }

  if (condition === 'deals_combat_damage_to_player') {
    const src = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!src) return false;

    if (
      nameLower === 'curiosity' ||
      nameLower === 'keen sense' ||
      nameLower === 'ophidian eye' ||
      nameLower === 'sword of feast and famine' ||
      nameLower === 'sword of fire and ice' ||
      nameLower === 'buster sword'
    ) {
      return perm.attachedTo === src.instanceId;
    }
    if (nameLower === 'edric, spymaster of trest' || nameLower === 'gix, yawgmoth praetor' || nameLower === 'gonti, night minister') {
      return isCreature(src.card) && context.targetPlayerId !== perm.controllerId;
    }
    if (nameLower === 'kodama of the west tree') {
      return src.controllerId === perm.controllerId && isModifiedCreature(state, src);
    }
    if (nameLower === 'frostcliff siege') {
      return isCreature(src.card) && src.controllerId === perm.controllerId;
    }
    if (
      nameLower === 'ancient copper dragon' ||
      nameLower === 'battle angels of tyr' ||
      nameLower === 'unstoppable slasher' ||
      nameLower === 'silent hallcreeper' ||
      nameLower === 'ink-eyes, servant of oni' ||
      nameLower === 'lightning, army of one' ||
      nameLower === 'sea-dasher octopus'
    ) {
      return isSelf;
    }
    if (/\bon\s+combat\s+damage\s+to\s+player\b/.test(desc)) {
      return isSelf;
    }
    if (
      nameLower === 'toski, bearer of secrets' ||
      nameLower === 'ohran frostfang' ||
      nameLower === 'bident of thassa' ||
      nameLower === 'tandem lookout'
    ) {
      return isCreature(src.card) && src.controllerId === perm.controllerId;
    }
    if (nameLower === 'curiosity crafter') {
      return isCreature(src.card) && src.isToken && src.controllerId === perm.controllerId;
    }
    if (nameLower === 'kutzil, malamet exemplar') {
      return src.controllerId === perm.controllerId && isModifiedCreature(state, src);
    }
    if (nameLower === "yuriko, the tiger's shadow") {
      return (
        isCreature(src.card) &&
        src.controllerId === perm.controllerId &&
        cardHasSubtypeOrChangeling(state, src, 'ninja')
      );
    }
  }

  if (condition === 'dies') {
    const dead = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (!dead) return false;

    if (nameLower === 'skullclamp') {
      const detached = getInternalTagValue(perm, 'just_detached_from');
      return (
        perm.attachedTo === dead.instanceId ||
        detached === `${dead.instanceId}@${state.actionSequence}`
      );
    }
    if (nameLower === 'meren of clan nel toth') {
      return !isSelf && isCreature(dead.card) && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'blood artist') {
      return isCreature(dead.card);
    }
    if (nameLower === 'morbid opportunist' || nameLower === 'syr konrad, the grim' || nameLower === 'falkenrath noble') {
      return !isSelf && isCreature(dead.card);
    }
    if (nameLower === 'cruel celebrant') {
      return (
        (isCreature(dead.card) || isPlaneswalker(dead.card)) &&
        context.actorPlayerId === perm.controllerId
      );
    }
    if (
      nameLower === 'zulaport cutthroat' ||
      nameLower === 'bastion of remembrance' ||
      nameLower === 'the meathook massacre' ||
      nameLower === 'pitiless plunderer'
    ) {
      return isCreature(dead.card) && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'wilhelt, the rotcleaver') {
      if (isSelf || !isCreature(dead.card) || context.actorPlayerId !== perm.controllerId) return false;
      if (!cardHasSubtypeOrChangeling(state, dead, 'zombie', getLayerMap)) return false;
      if (hasKeyword(getEffectiveKeywords(state, dead.instanceId, getLayerMap ? getLayerMap() : undefined), 'decayed')) return false;
      return true;
    }
    if (nameLower === 'midnight reaper' || nameLower === 'grim haruspex') {
      return !isSelf && !dead.isToken && isCreature(dead.card) && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'starfield mystic') {
      return !isSelf && isEnchantment(dead.card) && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'karmic justice') {
      const deadCtrl = context.actorPlayerId ?? dead.controllerId;
      return !isSelf && deadCtrl === perm.controllerId && !isCreature(dead.card);
    }
    if (
      nameLower === 'enduring curiosity' ||
      nameLower === 'enduring innocence' ||
      nameLower === 'enduring vitality'
    ) {
      return (
        isSelf &&
        isCreature(dead.card) &&
        getInternalTagValue(dead, 'died_as_noncreature_enchantment') !== String(state.actionSequence)
      );
    }
    if (nameLower === 'unstoppable slasher' || nameLower === 'ilharg, the raze-boar') {
      return isSelf;
    }
    if (nameLower === 'dingus staff') {
      return isCreature(dead.card);
    }
    if (nameLower === 'grave betrayal') {
      return !isSelf && isCreature(dead.card) && context.actorPlayerId !== perm.controllerId;
    }
    if (nameLower === 'prowess of the fair') {
      return !isSelf && !dead.isToken && context.actorPlayerId === perm.controllerId && cardHasSubtypeOrChangeling(state, dead, 'elf', getLayerMap);
    }
    if (nameLower === 'karmic justice') {
      return !isSelf && !isCreature(dead.card) && context.actorPlayerId === perm.controllerId;
    }
    if (nameLower === 'massacre wurm') {
      return !isSelf && isCreature(dead.card) && context.actorPlayerId !== perm.controllerId;
    }
  }

  if (condition === 'cast_spell') {
    const spell = context.spellCard;
    if (!spell) return false;
    const isOwnCast = context.actorPlayerId === perm.controllerId;

    if (nameLower === 'baral, chief of compliance') return false;
    if (nameLower === 'sram, senior edificer') {
      if (!isOwnCast) return false;
      const tl = spell.card.typeLine.toLowerCase();
      return isAura(spell.card) || tl.includes('equipment') || tl.includes('vehicle');
    }
    if (nameLower === "vanquisher's banner") {
      if (!isOwnCast || !isCreature(spell.card)) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      return chosenType ? cardHasSubtypeOrChangeling(state, spell, chosenType) : true;
    }
    if (nameLower === 'esper sentinel') {
      if (isOwnCast || isCreature(spell.card)) return false;
      const casterKey = `esper_seen_${context.actorPlayerId ?? 'opp'}_t${state.turnNumber}`;
      if (getInternalTagValue(perm, casterKey) === '1') return false;
      setInternalTag(perm, casterKey, '1');
      return true;
    }
    if (nameLower === 'mangara, the diplomat') {
      if (isOwnCast) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 2;
    }
    if (nameLower === 'lotho, corrupt shirriff') {
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 2;
    }
    if (nameLower === 'arcane bombardment') {
      if (!isOwnCast || (!isInstant(spell.card) && !isSorcery(spell.card))) return false;
      const instSorcKey = `ab_seen_t${state.turnNumber}`;
      if (getInternalTagValue(perm, instSorcKey) === '1') return false;
      setInternalTag(perm, instSorcKey, '1');
      return true;
    }
    if (nameLower === 'ivy, gleeful spellthief') {
      const cardTargets = (context.spellTargets ?? []).filter((t) => t.type === 'card');
      if ((context.spellTargets ?? []).length !== 1 || cardTargets.length !== 1) return false;
      const onlyTgt = state.cards[cardTargets[0].instanceId];
      return Boolean(onlyTgt && isCreature(onlyTgt.card) && onlyTgt.instanceId !== perm.instanceId);
    }
    if (nameLower === 'the council of four') {
      const activePlayer = state.players[state.activePlayerIndex];
      if (activePlayer?.id !== context.actorPlayerId) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 2;
    }
    if (/\bprowess\b/.test(desc)) {
      return isOwnCast && !isCreature(spell.card);
    }
    if (/\bextort\b/.test(desc)) {
      return isOwnCast;
    }
    if (nameLower === 'alela, cunning conqueror' || nameLower === "nymris, oona's trickster") {
      if (!isOwnCast) return false;
      const activeP = state.players[state.activePlayerIndex];
      if (!activeP || activeP.id === perm.controllerId) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 1;
    }
    if (nameLower === 'katara, waterbending master') {
      if (!isOwnCast) return false;
      const activeP = state.players[state.activePlayerIndex];
      return Boolean(activeP && activeP.id !== perm.controllerId);
    }
    if (nameLower === 'insight') {
      return !isOwnCast && spell.card.colors.includes('G');
    }
    if (nameLower === 'gadwick, the wizened') {
      return isOwnCast && spell.card.colors.includes('U');
    }
    if (nameLower === 'reflections of littjara') {
      if (!isOwnCast) return false;
      const chosenType = getInternalTagValue(perm, 'chosen_type');
      if (!chosenType) return false;
      return cardHasSubtypeOrChangeling(state, spell, chosenType, getLayerMap);
    }
    if (nameLower === 'pollywog prodigy') {
      if (isOwnCast || isCreature(spell.card)) return false;
      const pPow = getEffectivePowerToughness(state, perm.instanceId, getLayerMap ? getLayerMap() : undefined)?.power ?? 0;
      return (spell.card.cmc ?? 0) < pPow;
    }
    if (nameLower === "mind's dilation") {
      if (isOwnCast) return false;
      const caster = state.players.find((p) => p.id === context.actorPlayerId);
      return (caster?.cardsCastThisTurn ?? 0) === 1;
    }
    if (nameLower === 'unbound flourishing') {
      if (!isOwnCast) return false;
      return (spell.card.manaCost ?? '').toUpperCase().includes('{X}');
    }
    if (nameLower === 'tasha, the witch queen') {
      return isOwnCast && spell.ownerId !== perm.controllerId;
    }
  }

  if (condition === 'upkeep') {
    const isOwnTurn = context.actorPlayerId === perm.controllerId;
    if (
      nameLower === 'felidar sovereign' ||
      nameLower === 'ivory tower' ||
      nameLower === 'triskaidekaphile' ||
      nameLower === 'solitary confinement' ||
      nameLower === 'gisa, glorious resurrector' ||
      nameLower === 'generous plunderer'
    ) {
      return isOwnTurn;
    }
    if (nameLower === 'iron maiden' || nameLower === 'black vise' || nameLower === 'persistent constrictor') {
      return !isOwnTurn;
    }
  }

  if (condition === 'leaves_battlefield') {
    const left = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
    if (nameLower === 'illusions of grandeur') {
      return isSelf;
    }
    if (nameLower === 'lunarch veteran // luminous phantom') {
      return Boolean(left && !isSelf && perm.activeFaceIndex === 1 && left.controllerId === perm.controllerId && isCreature(left.card));
    }
  }

  if (condition === 'counters_put') {
    if (nameLower === 'exemplar of light') {
      return isSelf && (!context.counterType || context.counterType === '+1/+1');
    }
  }

  if (condition === 'gain_life') {
    if (nameLower === 'exemplar of light' || nameLower === 'nykthos paragon') {
      return context.actorPlayerId === perm.controllerId;
    }
  }

  if (condition === 'tap_for_mana') {
    if (nameLower === 'wild growth' || nameLower === 'utopia sprawl') {
      return Boolean(perm.attachedTo && perm.attachedTo === context.sourceInstanceId);
    }
  }

  if (condition === 'becomes_target') {
    if (nameLower === 'phantasmal image') {
      return isSelf;
    }
    if (nameLower === 'kira, great glass-spinner') {
      const tgt = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tgt || tgt.controllerId !== perm.controllerId || !isCreature(tgt.card)) return false;
      const kiraKey = `kira_shield_used_t${state.turnNumber}`;
      if (getInternalTagValue(tgt, kiraKey) === '1') return false;
      setInternalTag(tgt, kiraKey, '1');
      return true;
    }
  }

  if (condition === 'draw_card') {
    const isOwnDraw = context.actorPlayerId === perm.controllerId;
    if (nameLower === 'orcish bowmasters') {
      if (isOwnDraw) return false;
      return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'extra');
    }
    if (nameLower === 'faerie mastermind') {
      if (isOwnDraw) return false;
      return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'second');
    }
    if (nameLower === 'the council of four') {
      return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'second', true);
    }
    if (nameLower === 'nekusar, the mindrazer' || nameLower === 'smothering tithe' || nameLower === 'consecrated sphinx') {
      return !isOwnDraw;
    }
    if (nameLower === 'sheoldred, the apocalypse') {
      if (/\bopponent\s+draws\b/.test(desc)) return !isOwnDraw;
      if (/\byou\s+draw\b/.test(desc)) return isOwnDraw;
      return true;
    }
  }

  if (condition === 'end_step') {
    const isOwnTurn = context.actorPlayerId === perm.controllerId;
    if (nameLower === "smuggler's share") {
      return true;
    }
    if (nameLower === 'archfiend of depravity') {
      return !isOwnTurn;
    }
    if (
      nameLower === 'gisela, the broken blade' ||
      nameLower === 'thickest in the thicket' ||
      nameLower === 'elanor gardner' ||
      nameLower === 'soulherder' ||
      nameLower === 'killer service'
    ) {
      return isOwnTurn;
    }
  }

  // --- 2. Standard header parser routing ---
  const hdr = getParsedTriggerHeader(perm.card, eff.description);
  if (hdr && (!hdr.baseTrigger || hdr.baseTrigger === condition)) {
    return matchesTriggerByKind(state, perm, hdr.kind, hdr, eff.description, eff.id, condition, context, getLayerMap);
  }

  // --- 3. Strict fail-closed phrasing fallback (NO unrestricted default-true leaks!) ---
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
        if (/\bcreature\s+or\s+artifact\b|\bartifact\s+or\s+creature\b/.test(desc)) {
          if (!isCreature(entered.card) && !isArtifact(entered.card)) return false;
        } else {
          if (/\bcreature\b/.test(desc) && !isCreature(entered.card)) return false;
          if (/\bartifact\b/.test(desc) && !/\bcreature\b/.test(desc) && !isArtifact(entered.card)) return false;
          if (/\benchantment\b/.test(desc) && !/\bcreature\b/.test(desc) && !isEnchantment(entered.card)) return false;
        }
        if (/\bwith\s+flying\b/.test(desc)) {
          const kws = getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined);
          if (!hasKeyword(kws, 'flying')) return false;
        }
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
      if (/\bentering\b/.test(desc) && !isSelf) {
        if (/\bopponent/.test(desc) && entered.controllerId === perm.controllerId) return false;
        if (!/\bopponent/.test(desc) && entered.controllerId !== perm.controllerId) return false;
        if (/\bdragons?\b/.test(desc) && cardHasSubtypeOrChangeling(state, entered, 'dragon', getLayerMap)) return true;
        if (/\bflying\b/.test(desc) && hasKeyword(getEffectiveKeywords(state, entered.instanceId, getLayerMap ? getLayerMap() : undefined), 'flying')) {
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

    case 'leaves_battlefield': {
      const left = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (/\bduring\s+your\s+turn\b/.test(desc)) {
        const activeP = state.players[state.activePlayerIndex];
        if (activeP?.id !== perm.controllerId) return false;
      }
      if (/\banother\s+(?:nontoken\s+)?(?:permanent|creature|artifact)\b/.test(desc)) {
        if (!left || isSelf) return false;
        if (/\byou\s+control\b/.test(desc) && context.actorPlayerId !== perm.controllerId) return false;
        if (/\bcreature\b/.test(desc) && !isCreature(left.card)) return false;
        return true;
      }
      return isSelf;
    }

    case 'attacks': {
      const attacker = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!attacker) return false;
      if (/\benchanted\s+player\s+is\s+attacked\b/.test(desc)) {
        const enchantedPlayerId =
          getInternalTagValue(perm, 'enchanted_player') ??
          (perm.attachedTo && state.players.some((p) => p.id === perm.attachedTo) ? perm.attachedTo : null);
        if (!enchantedPlayerId) return false;
        const attacksEnchanted = state.combat.attackers.some(
          (a) =>
            !a.defendingPlaneswalkerId &&
            a.defendingPlayerId === enchantedPlayerId &&
            a.attackerId === attacker.instanceId
        );
        if (!attacksEnchanted) return false;
        return claimAttackBatchOnce(state, perm, eff.id);
      }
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
        if (!isCreature(src.card) || src.controllerId !== perm.controllerId) return false;
        if (/\b(?:creature\s+token|token\s+creature|a\s+token|tokens?)\b/.test(desc) && !/\bnontoken\b/.test(desc) && !src.isToken) {
          return false;
        }
        if (/\bnontoken\b/.test(desc) && src.isToken) return false;
        return true;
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

    case 'draw_step': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (/\beach\s+opponent's\b/.test(desc)) return !isOwnTurn;
      if (/\beach\s+player's\b/.test(desc)) return true;
      return isOwnTurn;
    }

    case 'precombat_main':
    case 'postcombat_main':
      return context.actorPlayerId === perm.controllerId;

    case 'beginning_of_combat': {
      const isOwnTurn = context.actorPlayerId === perm.controllerId;
      if (/\beach\s+combat\b/.test(desc)) return true;
      if (/\bopponent's\b/.test(desc)) return !isOwnTurn;
      return isOwnTurn;
    }

    case 'cast_spell': {
      const spell = context.spellCard;
      if (!spell) return false;
      // Never trigger self-cast ("When you cast this spell") from the battlefield!
      if (/\bwhen(?:ever)?\s+you\s+cast\s+this\s+spell\b/.test(desc)) return false;
      // Fail closed if description does not describe a spell-cast trigger
      if (!/\bcasts?\b|\bmagecraft\b|\bprowess\b/.test(desc)) return false;

      const isOwnCast = context.actorPlayerId === perm.controllerId;
      if (/\bduring\s+(?:each|an)\s+opponent's\s+turn\b/.test(desc)) {
        const activePlayer = state.players[state.activePlayerIndex];
        if (activePlayer?.id === perm.controllerId) return false;
      }
      if (/\bwhenever\s+an\s+opponent\s+casts\b/.test(desc)) {
        if (isOwnCast) return false;
      } else if (!/\bwhenever\s+a\s+player\s+casts\b/.test(desc)) {
        if (!isOwnCast) return false;
      }
      if (/\bfrom\s+exile\b/.test(desc) && context.castFromZone !== 'exile') return false;
      if (/\bfrom\s+(?:your\s+)?graveyard\b/.test(desc) && context.castFromZone !== 'graveyard') return false;
      if (/\banywhere\s+other\s+than\s+(?:your\s+)?hand\b/.test(desc) && (!context.castFromZone || context.castFromZone === 'hand')) {
        return false;
      }
      if (/\btargets?\s+only\s+a\s+single\s+creature\b/.test(desc)) {
        const cardTargets = (context.spellTargets ?? []).filter((t) => t.type === 'card');
        if ((context.spellTargets ?? []).length !== 1 || cardTargets.length !== 1) return false;
        const onlyTgt = state.cards[cardTargets[0].instanceId];
        if (!onlyTgt || !isCreature(onlyTgt.card) || onlyTgt.instanceId === perm.instanceId) return false;
      }
      if (/\bchosen\s+type\b/.test(desc)) {
        const chosenType = getInternalTagValue(perm, 'chosen_type');
        if (!chosenType || !cardHasSubtypeOrChangeling(state, spell, chosenType)) return false;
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
      if (/\baura\s+spell\b/.test(desc)) return isAura(spell.card);
      if (/\bequipment\s+spell\b/.test(desc)) return spell.card.typeLine.toLowerCase().includes('equipment');
      if (/\bhistoric\s+spell\b/.test(desc)) {
        return isArtifact(spell.card) || isLegendary(spell.card) || spell.card.typeLine.toLowerCase().includes('saga');
      }
      if (/\blegendary\s+spell\b/.test(desc)) return isLegendary(spell.card);
      if (/\bwhite\s+spell\b/.test(desc)) return spell.card.colors.includes('W');
      if (/\bblue\s+spell\b/.test(desc)) return spell.card.colors.includes('U');
      if (/\bblack\s+spell\b/.test(desc)) return spell.card.colors.includes('B');
      if (/\bred\s+spell\b/.test(desc)) return spell.card.colors.includes('R');
      if (/\bgreen\s+spell\b/.test(desc)) return spell.card.colors.includes('G');
      if (/\bmulticolored\s+spell\b/.test(desc)) return spell.card.colors.length >= 2;
      if (/\bcolorless\s+spell\b/.test(desc)) return spell.card.colors.length === 0;
      if (/\bfirst\s+spell\b/.test(desc)) {
        const caster = state.players.find((p) => p.id === context.actorPlayerId);
        return (caster?.cardsCastThisTurn ?? 0) === 1;
      }
      if (/\bsecond\s+spell\b/.test(desc)) {
        const caster = state.players.find((p) => p.id === context.actorPlayerId);
        return (caster?.cardsCastThisTurn ?? 0) === 2;
      }
      return true;
    }

    case 'draw_card': {
      // Fail closed: non-draw descriptions (e.g. Waste Not discard trigger) MUST NEVER match draw_card!
      if (!/\bdraws?\b/.test(desc)) return false;
      const isOwnDraw = context.actorPlayerId === perm.controllerId;
      // Match BOTH direct "whenever an opponent draws" AND multi-clause "whenever an opponent ..., draws ..." (fixes Trouble in Pairs!)
      if (
        /\bwhenever\s+(?:an\s+opponent|opponents?)\b/.test(desc) &&
        !/\bwhenever\s+(?:a|each)\s+player\b/.test(desc)
      ) {
        if (isOwnDraw) return false;
      } else if (!/\bwhenever\s+(?:a|each)\s+player\s+draws\b/.test(desc)) {
        if (!isOwnDraw) return false;
      }
      const onlyDuringTurn = /\bduring\s+(?:their|your|each)\s+turn\b/.test(desc);
      if (/\b(?:third|3rd)\s+card\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'third', onlyDuringTurn);
      }
      if (/\b(?:second|2nd)\s+card\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'second', onlyDuringTurn);
      }
      if (/\bextra\s+card\b|\bexcept\s+the\s+first\b/.test(desc)) {
        return checkPerTurnDrawTrigger(state, perm, context.actorPlayerId, 'extra', onlyDuringTurn);
      }
      return true;
    }

    case 'gain_life':
      return context.actorPlayerId === perm.controllerId;

    case 'lose_life': {
      if (/\bopponent\b/.test(desc)) return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      if (/\byou\b/.test(desc) && !/\bplayer\b/.test(desc)) return context.actorPlayerId === perm.controllerId;
      return Boolean(context.actorPlayerId);
    }

    case 'discard': {
      if (/\bopponent\b/.test(desc)) return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      if (/\ba\s+player\b/.test(desc)) return Boolean(context.actorPlayerId);
      return context.actorPlayerId === perm.controllerId;
    }

    case 'sacrifice': {
      if (/\bopponent\b/.test(desc)) return Boolean(context.actorPlayerId && context.actorPlayerId !== perm.controllerId);
      if (/\ba\s+player\b/.test(desc)) return Boolean(context.actorPlayerId);
      return context.actorPlayerId === perm.controllerId;
    }

    case 'becomes_target':
      return isSelf;

    case 'tap_for_mana': {
      const tappedSrc = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
      if (!tappedSrc) return false;
      if (/\benchanted\b/.test(desc)) {
        return perm.attachedTo === tappedSrc.instanceId;
      }
      const permNameLow = perm.card.name.toLowerCase();
      if (
        /\b(?:~|this\s+(?:land|permanent|artifact|creature))\s+(?:is\s+tapped|becomes\s+tapped)\b/.test(desc) ||
        (permNameLow.length >= 3 && desc.includes(permNameLow) && /\b(?:becomes\s+tapped|is\s+tapped)\b/.test(desc))
      ) {
        return tappedSrc.instanceId === perm.instanceId;
      }
      if (!/\ba\s+player\b/.test(desc) && !/\ban\s+opponent\b/.test(desc)) {
        if (context.actorPlayerId !== perm.controllerId) return false;
      } else if (/\ban\s+opponent\b/.test(desc) && context.actorPlayerId === perm.controllerId) {
        return false;
      }
      if (/\bforest\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('forest')) return false;
      if (/\bisland\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('island')) return false;
      if (/\bswamp\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('swamp')) return false;
      if (/\bmountain\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('mountain')) return false;
      if (/\bplains\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('plains')) return false;
      if (/\bsnow\s+land\b/.test(desc) && !tappedSrc.card.typeLine.toLowerCase().includes('snow')) return false;
      if (/\bland\b/.test(desc) && !isLand(tappedSrc.card)) return false;
      if (/\bcreature\b/.test(desc) && !/\bland\b/.test(desc) && !isCreature(tappedSrc.card)) return false;
      return true;
    }

    case 'counters_put':
      return context.sourceInstanceId === perm.instanceId || context.actorPlayerId === perm.controllerId;

    default:
      return false;
  }
}

const TRIGGER_DOUBLER_NAMES = new Set<string>([
  'elesh norn, mother of machines',
  'panharmonicon',
  'yarok, the desecrated',
  'isshin, two heavens as one',
  'wulfgar of icewind dale',
  'teysa karlov',
  'drivnod, carnage dominus',
  'veyran, voice of duality',
  'harmonic prodigy',
  'roaming throne',
  'delney, streetwise lookout',
  'annie joins up',
  'gandalf the white',
]);

/**
 * Compute CR 603.2d trigger multiplier and suppression across all iconic Commander trigger doublers:
 * Panharmonicon, Yarok, Elesh Norn Mother of Machines, Isshin, Wulfgar, Teysa Karlov, Drivnod,
 * Veyran, Harmonic Prodigy, Roaming Throne, Delney, Annie Joins Up, Gandalf the White.
 */
function computeTriggerCopies(
  state: GameState,
  perm: CardInstance,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  isSelfDiesPath = false,
  getLayerMap?: LazyLayerMapGetter
): number {
  const srcCard = context.sourceInstanceId ? state.cards[context.sourceInstanceId] : undefined;
  let copies = 1;

  for (const bid of state.zones.battlefield) {
    const b = state.cards[bid];
    if (!b || b.faceDown) continue;
    const bName = b.card.name.toLowerCase();
    if (!TRIGGER_DOUBLER_NAMES.has(bName)) continue;
    if (isPhasedOut(b)) continue;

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
      // Isshin doubles ANY creature attacking triggering a permanent you control (including opponent attackers!)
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
      condition === 'dies' &&
      srcCard &&
      isCreature(srcCard.card)
    ) {
      copies += 1;
    } else if (
      bName === 'veyran, voice of duality' &&
      condition === 'cast_spell' &&
      context.actorPlayerId === perm.controllerId &&
      context.spellCard &&
      (isInstant(context.spellCard.card) || isSorcery(context.spellCard.card))
    ) {
      copies += 1;
    } else if (
      bName === 'harmonic prodigy' &&
      b.instanceId !== perm.instanceId &&
      (cardHasSubtypeOrChangeling(state, perm, 'shaman', getLayerMap) ||
        cardHasSubtypeOrChangeling(state, perm, 'wizard', getLayerMap))
    ) {
      copies += 1;
    } else if (
      bName === 'roaming throne' &&
      b.instanceId !== perm.instanceId &&
      isCreature(perm.card)
    ) {
      const chosenType = getInternalTagValue(b, 'chosen_type');
      if (chosenType && cardHasSubtypeOrChangeling(state, perm, chosenType, getLayerMap)) {
        copies += 1;
      }
    } else if (
      bName === 'delney, streetwise lookout' &&
      isCreature(perm.card) &&
      ((isSelfDiesPath
        ? parsePrintedPower(perm.card.power)
        : getEffectivePowerToughness(state, perm.instanceId, getLayerMap ? getLayerMap() : undefined)?.power) ?? 99) <= 2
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
 * Return true ONLY when a triggered ability genuinely references the triggering/active/attacking/damaged
 * player (`that player`, `they lose/draw/discard/sacrifice`, `to them`, `its controller`, `its owner`,
 * or known scripted single-player context triggers).
 * Prevents (a) attaching an opponent ref to UNTARGETED triggers (`Rhystic Study`, `Smothering Tithe`, `Soul Warden`),
 * and (b) attaching `p1` as target on own-turn upkeep/end-step targeting triggers (`Court of Ire`).
 */
function triggerReferencesContextPlayer(eff: CompiledCardEffect): boolean {
  const idLower = eff.id.toLowerCase();
  if (
    idLower === 'nekusar_draw_step_extra' ||
    idLower === 'nekusar_opponent_draw_damage' ||
    idLower === 't2k_howling_mine_draw' ||
    idLower === 't2k_suture_priest_etb' ||
    idLower === 't2k_suture_priest_opp_etb' ||
    idLower === 't2k_underworld_dreams_draw' ||
    idLower === 't2k_fate_unraveler_draw' ||
    idLower === 't2k_razorkin_needlehead_draw' ||
    idLower === 't5_massacre_wurm_dies'
  ) {
    return true;
  }
  const descLower = (eff.description ?? '').toLowerCase();
  if (
    /\b(?:that\s+player|to\s+them|its\s+controller|its\s+owner|they\s+lose|they\s+draw|they\s+discard|they\s+sacrifice|they\s+mill)\b/.test(
      descLower
    )
  ) {
    return true;
  }
  for (const act of eff.actions) {
    if (act.type === 'scripted_handler') {
      const sid = act.scriptId.toLowerCase();
      if (
        sid.includes(':that_player') ||
        sid.includes(':its_controller') ||
        sid.includes(':its_owner') ||
        sid.includes(':active_player') ||
        sid.includes(':attacking_player') ||
        sid.includes(':defending_player')
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Build context-propagated `TargetRef[]` for a triggered ability pushed onto the stack. */
function buildTriggeredTargets(
  state: GameState,
  perm: CardInstance,
  eff: CompiledCardEffect,
  condition: ExtendedTriggerCondition,
  context: TriggerContext
): TargetRef[] {
  if (condition === 'etb' && context.spellTargets && context.spellTargets.length > 0) {
    // Aura spells carry their Enchant host in `spellTargets`: never leak the attached host into an ETB trigger
    // like Sheltered by Ghosts / Chains of Custody, while preserving graveyard targets for Animate Dead / Necromancy!
    const filtered = isAura(perm.card)
      ? context.spellTargets.filter(
          (t) => !(t.type === 'card' && perm.attachedTo && t.instanceId === perm.attachedTo)
        )
      : context.spellTargets;
    if (filtered.length > 0) {
      return filtered.map((t) => ({ ...t }));
    }
  }

  const targets: TargetRef[] = [];
  const descLower = (eff.description ?? '').toLowerCase();
  const refsContextPlayer = triggerReferencesContextPlayer(eff);

  if (refsContextPlayer) {
    if (condition === 'deals_combat_damage_to_player') {
      const dmgControllerId =
        context.actorPlayerId ??
        (context.sourceInstanceId ? state.cards[context.sourceInstanceId]?.controllerId : undefined);
      if (/\bits\s+controller\b/.test(descLower) && dmgControllerId) {
        targets.push({ type: 'player', playerId: dmgControllerId });
      } else if (context.targetPlayerId && context.targetPlayerId !== perm.controllerId) {
        targets.push({ type: 'player', playerId: context.targetPlayerId });
      }
    } else if (
      condition === 'draw_step' ||
      condition === 'upkeep' ||
      condition === 'end_step' ||
      condition === 'precombat_main' ||
      condition === 'postcombat_main'
    ) {
      // ONLY attach active player when trigger genuinely references "that player" / "they" (e.g. Kami, Howling Mine, Nekusar draw step)
      if (context.actorPlayerId) {
        targets.push({ type: 'player', playerId: context.actorPlayerId });
      }
    } else if (
      condition === 'draw_card' ||
      condition === 'discard' ||
      condition === 'cast_spell' ||
      condition === 'lose_life' ||
      condition === 'dies' ||
      condition === 'sacrifice' ||
      condition === 'etb' ||
      condition === 'landfall'
    ) {
      const actor =
        context.actorPlayerId ??
        (context.sourceInstanceId ? state.cards[context.sourceInstanceId]?.controllerId : undefined);
      if (actor && actor !== perm.controllerId) {
        targets.push({ type: 'player', playerId: actor });
      } else if (
        actor === perm.controllerId &&
        (/\bthat\s+player\s+draws\b/.test(descLower) || /\bits\s+controller\s+draws\b/.test(descLower))
      ) {
        targets.push({ type: 'player', playerId: actor });
      }
    }
  }

  if (
    condition === 'becomes_target' &&
    context.sourceInstanceId &&
    state.cards[context.sourceInstanceId]?.zone === 'battlefield'
  ) {
    targets.push({ type: 'card', instanceId: context.sourceInstanceId });
  }

  return targets;
}

/** Check if a tap_for_mana trigger is a CR 605.4a triggered mana ability (resolves immediately without stack). */
function isTriggeredManaAbility(eff: CompiledCardEffect): boolean {
  if (eff.actions.length === 0) return false;
  return eff.actions.every(
    (a) =>
      a.type === 'add_mana' ||
      (a.type === 'scripted_handler' &&
        (a.scriptId.startsWith('v4:mana_add:') || a.scriptId.startsWith('v4:mana_scaled:')))
  );
}

/**
 * Fire triggers for tapping an untapped creature an opponent controls:
 * - **Hylda of the Icy Crown**: pay {1} -> modal (4/4 Elemental / +1/+1 on own creatures / scry 2 + draw 1)
 * - **Sharae of Numbing Depths**: once each turn, draw a card
 * - **Rhoda, Geist Avenger**: whenever an opponent's creature becomes tapped (not attacking), put a +1/+1 counter on Rhoda
 */
export function fireTapOpponentCreatureTriggers(
  state: GameState,
  actorPlayerId: string,
  tappedInstanceId: string,
  events: string[]
): void {
  if (state.status !== 'playing' || state.settings.rulesMode === 'full_manual') return;
  const tapped = state.cards[tappedInstanceId];
  if (!tapped || tapped.zone !== 'battlefield') return;
  const layerMap = hasActiveLayerEffects(state)
    ? evaluateContinuousEffects(state, { battlefieldOnly: true })
    : null;

  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || isPhasedOut(perm) || perm.faceDown) continue;
    if (layerMap?.[bfId]?.abilitiesRemoved) continue;
    const n = perm.card.name.trim().toLowerCase();

    if (n === 'hylda of the icy crown' && perm.controllerId === actorPlayerId && tapped.controllerId !== actorPlayerId) {
      if (state.stack.length <= 40) {
        const eff: CompiledCardEffect = {
          id: `hylda_tap_trig_${state.actionSequence}_${state.stack.length}`,
          timing: 'triggered',
          actions: [{ type: 'scripted_handler', scriptId: 'v4:hylda_tap_pay_modal' }],
          description:
            'Whenever you tap an untapped creature an opponent controls, you may pay {1}. When you do, choose one — create a 4/4 Elemental, put a +1/+1 counter on each creature you control, or scry 2 then draw a card.',
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_hylda_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Hylda of the Icy Crown triggers!`);
      }
    } else if (
      n === 'sharae of numbing depths' &&
      perm.controllerId === actorPlayerId &&
      tapped.controllerId !== actorPlayerId
    ) {
      const sharaeKey = `sharae_draw_t${state.turnNumber}`;
      if (getInternalTagValue(perm, sharaeKey) !== '1' && state.stack.length <= 40) {
        setInternalTag(perm, sharaeKey, '1');
        const eff: CompiledCardEffect = {
          id: `sharae_tap_draw_${state.actionSequence}`,
          timing: 'triggered',
          actions: [{ type: 'draw', amount: 1, target: 'self' }],
          description: 'Whenever you tap one or more untapped creatures your opponents control, draw a card.',
          tier: 'scripted',
        };
        state.stack.push({
          id: `stk_sharae_${state.actionSequence}_${state.stack.length + 1}_${bfId}`,
          kind: 'triggered_ability',
          sourceInstanceId: bfId,
          controllerId: perm.controllerId,
          cardName: perm.card.name,
          card: perm.card,
          abilityText: eff.description,
          targets: [],
          automationTier: 'scripted',
          compiledEffects: [eff],
          createdAtTurn: state.turnNumber,
        });
        events.push(`Sharae of Numbing Depths triggers (draw a card).`);
      }
    } else if (n === 'rhoda, geist avenger' && tapped.controllerId !== perm.controllerId) {
      perm.counters['+1/+1'] = (perm.counters['+1/+1'] ?? 0) + 1;
      events.push(`Rhoda, Geist Avenger gets a +1/+1 counter.`);
    }
  }
}

/**
 * Fire triggered abilities across battlefield permanents in APNAP order,
 * pushing matching `StackItem`s onto `state.stack`.
 */
export function fireTriggers(
  state: GameState,
  condition: ExtendedTriggerCondition,
  context: TriggerContext,
  events: string[]
): void {
  if (state.status !== 'playing') return;

  // Fast-path: check if ANY battlefield permanent actually listens to `condition` (or has Prowess on cast_spell)
  const isNonCreatureCast =
    condition === 'cast_spell' && Boolean(context.spellCard && !isCreature(context.spellCard.card));
  const bfCandidates: CardInstance[] = [];
  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || perm.faceDown || isPhasedOut(perm)) continue;
    if (getCardTriggerEventSet(perm.card).has(condition)) {
      bfCandidates.push(perm);
    } else if (isNonCreatureCast && perm.controllerId === context.actorPlayerId && isCreature(perm.card)) {
      bfCandidates.push(perm);
    }
  }

  const hasExtraObservers =
    condition === 'dies' && Boolean(context.extraObservers && context.extraObservers.length > 0);

  if (bfCandidates.length > 0 || hasExtraObservers) {
    // Lazily evaluate CR 613 battlefield layers AT MOST ONCE per fireTriggers call,
    // and skip upfront evaluation when no ability-removal source is on the battlefield!
    let cachedLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined;
    const getTriggerLayerMap: LazyLayerMapGetter = () => {
      if (cachedLayerMap === undefined) {
        cachedLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      }
      return cachedLayerMap;
    };
    const abilityRemovalLayerMap =
      bfCandidates.length > 0 && boardMayHaveAbilityRemoval(state) ? getTriggerLayerMap() : null;

    const playerCount = state.players.length;
    for (let offset = 0; offset < playerCount; offset++) {
      const pIdx = (state.activePlayerIndex + offset) % playerCount;
      const player = state.players[pIdx];
      if (!player || player.eliminated) continue;

      const observerEntries: Array<{ perm: CardInstance; tagTarget: CardInstance }> = [];
      const seenIds = new Set<string>();

      for (const perm of bfCandidates) {
        if (perm.controllerId !== player.id) continue;
        if (abilityRemovalLayerMap?.[perm.instanceId]?.abilitiesRemoved) continue;
        seenIds.add(perm.instanceId);
        observerEntries.push({ perm, tagTarget: perm });
      }

      // Simultaneous death snapshot observers (e.g. Wrath of God killing Blood Artist / Morbid Opportunist + 2 Bears)
      if (hasExtraObservers && context.extraObservers) {
        for (const obs of context.extraObservers) {
          if (obs.controllerId !== player.id) continue;
          if (seenIds.has(obs.instanceId)) continue;
          if (obs.instanceId === context.sourceInstanceId) continue; // Self-dies path handles this permanent itself
          const rawPerm = state.cards[obs.instanceId];
          if (!rawPerm || rawPerm.faceDown) continue;
          if (!getCardTriggerEventSet(rawPerm.card).has('dies')) continue;
          seenIds.add(obs.instanceId);
          observerEntries.push({
            perm: { ...rawPerm, controllerId: obs.controllerId },
            tagTarget: rawPerm,
          });
        }
      }

      for (const { perm, tagTarget } of observerEntries) {
        const compiled = compileCard(perm.card);
        let firedProwess = false;

        for (const eff of compiled.effects) {
          if (eff.timing !== 'triggered') continue;
          const listenedEvents = resolveEffectiveTriggerEvents(eff, perm.card, compiled.effects);
          if (!listenedEvents.includes(condition)) continue;

          if (eff.id.startsWith('ext_trig:')) {
            if (!matchesExtendedTrigger(state, perm, eff, condition, context, getTriggerLayerMap)) continue;
          } else {
            if (!matchesScriptedTrigger(state, perm, eff, condition, context, getTriggerLayerMap)) continue;
          }

          if (/\bprowess\b/i.test(eff.description)) firedProwess = true;
          if (state.stack.length > 40) continue;

          // Aurelia, the Warleader: "attacks for the first time each turn" — checked at trigger time so Isshin doubles
          // the first combat's trigger into 2 extra combats while blocking re-triggering in Combat 2+!
          if (
            condition === 'attacks' &&
            eff.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'aurelia_attacks')
          ) {
            if (getInternalTagValue(tagTarget, 'aurelia_triggered_turn') === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, 'aurelia_triggered_turn', String(state.turnNumber));
          }

          // Kaalia of the Vast: "Whenever Kaalia of the Vast attacks an opponent" — does not trigger when attacking a Planeswalker
          const isKaaliaAttackTrigger =
            condition === 'attacks' &&
            eff.actions.some(
              (a) =>
                a.type === 'scripted_handler' &&
                (a.scriptId === 'v4:kaalia_cheat_hand' || a.scriptId === 'v4:static:ability:kaalia_cheat_hand')
            );
          if (isKaaliaAttackTrigger && context.attackingPlaneswalker) {
            continue;
          }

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

          // Check CR 603.2d trigger doublers & Elesh Norn suppression FIRST
          const rawCopies = computeTriggerCopies(state, perm, condition, context, false, getTriggerLayerMap);
          if (rawCopies <= 0) continue;

          // Enforce "This ability triggers only once each turn." AFTER computeTriggerCopies on the live `tagTarget`!
          let triggerCopies = rawCopies;
          if (/triggers?\s+only\s+once\s+each\s+turn/i.test(eff.description)) {
            const onceKey = `trig_once_${eff.id.replace(/[^a-z0-9_]/gi, '').slice(0, 24)}`;
            if (getInternalTagValue(tagTarget, onceKey) === String(state.turnNumber)) {
              continue;
            }
            setInternalTag(tagTarget, onceKey, String(state.turnNumber));
            triggerCopies = Math.min(1, rawCopies);
          }

          // CR 605.4a: Triggered mana abilities (e.g. Mirari's Wake / Zendikar Resurgent / Vernal Bloom / Wild Growth) resolve immediately!
          if (condition === 'tap_for_mana' && isTriggeredManaAbility(eff)) {
            const manaRecipientId =
              /\b(?:its\s+controller|that\s+player)\b/i.test(eff.description ?? '') && context.actorPlayerId
                ? context.actorPlayerId
                : perm.controllerId;
            for (let tc = 0; tc < triggerCopies; tc++) {
              const tempItem: StackItem = {
                id: `stk_mana_${state.actionSequence}_${perm.instanceId}_${tc}`,
                kind: 'triggered_ability',
                sourceInstanceId: perm.instanceId,
                controllerId: manaRecipientId,
                cardName: perm.card.name,
                card: perm.card,
                abilityText: eff.description,
                targets: [],
                automationTier: eff.tier,
                compiledEffects: [eff],
                createdAtTurn: state.turnNumber,
              };
              for (const act of eff.actions) {
                executeAction(state, act, tempItem, events);
              }
            }
            continue;
          }

          const isEdricLegacyDraw =
            condition === 'deals_combat_damage_to_player' &&
            perm.card.name.toLowerCase() === 'edric, spymaster of trest' &&
            eff.actions.some((a) => a.type === 'draw' && a.target === 'self');
          const edricDrawerId = isEdricLegacyDraw
            ? state.cards[context.sourceInstanceId ?? '']?.controllerId ?? perm.controllerId
            : null;

          for (let tc = 0; tc < triggerCopies; tc++) {
            if (state.stack.length > 40) break;

            const inheritedTargets = buildTriggeredTargets(state, perm, eff, condition, context);
            if (isKaaliaAttackTrigger && context.targetPlayerId && inheritedTargets.length === 0) {
              inheritedTargets.push({ type: 'player', playerId: context.targetPlayerId });
            } else if (isEdricLegacyDraw && edricDrawerId && inheritedTargets.length === 0) {
              inheritedTargets.push({ type: 'player', playerId: edricDrawerId });
            }

            // Capture combat damage amount (e.g. Lathril) or Terror of the Peaks entering power via xValue
            let triggerXValue =
              context.xValue ??
              (condition === 'deals_combat_damage_to_player' && context.damageAmount !== undefined
                ? context.damageAmount
                : undefined);
            if (
              eff.id === 't5_terror_of_the_peaks' &&
              condition === 'etb' &&
              context.sourceInstanceId
            ) {
              triggerXValue = Math.max(
                0,
                getEffectivePowerToughness(state, context.sourceInstanceId, getTriggerLayerMap())?.power ?? 0
              );
            }

            const effectiveCompiled = isEdricLegacyDraw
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
              xValue: triggerXValue,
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

        // Static-granted Prowess (e.g. Sokka granting Prowess to Allies)
        if (
          isNonCreatureCast &&
          !firedProwess &&
          context.actorPlayerId === perm.controllerId &&
          isCreature(perm.card) &&
          hasKeyword(getEffectiveKeywords(state, perm.instanceId, getTriggerLayerMap()), 'prowess') &&
          state.stack.length <= 40
        ) {
          const prowessEff: CompiledCardEffect = {
            id: `granted_prowess_${perm.instanceId}`,
            timing: 'triggered',
            trigger: 'cast_spell',
            actions: [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }],
            description: 'Prowess (Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.)',
            tier: 'compiled',
          };
          const copies = computeTriggerCopies(state, perm, 'cast_spell', context, false, getTriggerLayerMap);
          for (let pc = 0; pc < copies; pc++) {
            if (state.stack.length > 40) break;
            state.stack.push({
              id: `stk_${state.actionSequence}_${state.stack.length + 1}_${perm.instanceId}_prowess${pc > 0 ? `_d${pc}` : ''}`,
              kind: 'triggered_ability',
              sourceInstanceId: perm.instanceId,
              controllerId: perm.controllerId,
              cardName: perm.card.name,
              card: perm.card,
              abilityText: prowessEff.description,
              targets: [],
              automationTier: 'compiled',
              compiledEffects: [prowessEff],
              createdAtTurn: state.turnNumber,
            });
          }
        }
      }
    }
  }

  // Self-dies trigger for the permanent (including tokens!) that just died — strictly exclude non-self, faceDown, and Layer 6 abilitiesRemoved!
  if (condition === 'dies' && context.sourceInstanceId && !context.selfAbilitiesRemoved) {
    const deadCard = state.cards[context.sourceInstanceId];
    if (deadCard && deadCard.zone !== 'battlefield' && !deadCard.faceDown && getCardTriggerEventSet(deadCard.card).has('dies')) {
      const compiled = compileCard(deadCard.card);
      const controllerId = context.actorPlayerId ?? deadCard.ownerId;
      const deadIsCreature = isCreature(deadCard.card);
      for (const eff of compiled.effects) {
        if (eff.timing !== 'triggered') continue;
        const listened = resolveEffectiveTriggerEvents(eff, deadCard.card, compiled.effects);
        if (!listened.includes('dies')) continue;

        const deadNameLower = deadCard.card.name.toLowerCase();
        const dLow = (eff.description ?? '').toLowerCase();

        // Equipment/Aura "equipped/enchanted creature dies" MUST NEVER fire when the Equipment/Aura itself dies!
        if (
          deadNameLower === 'skullclamp' ||
          /\bequipped\s+creature\b|\benchanted\s+creature\b/.test(dLow)
        ) {
          continue;
        }
        // "Whenever a creature dies" on a non-creature (e.g. Bastion of Remembrance, Meathook Massacre) MUST NOT fire when the enchantment itself is destroyed!
        if (
          !deadIsCreature &&
          (/\bwhenever\s+(?:a|another|one\s+or\s+more)\s+(?:nontoken\s+)?creatures?\b/.test(dLow) ||
            deadNameLower === 'bastion of remembrance' ||
            deadNameLower === 'the meathook massacre')
        ) {
          continue;
        }
        if (
          deadNameLower === 'meren of clan nel toth' ||
          deadNameLower === 'syr konrad, the grim' ||
          deadNameLower === 'wilhelt, the rotcleaver' ||
          deadNameLower === 'morbid opportunist' ||
          deadNameLower === 'falkenrath noble' ||
          deadNameLower === 'midnight reaper' ||
          deadNameLower === 'grim haruspex' ||
          deadNameLower === 'massacre wurm'
        ) {
          continue;
        }
        if (
          (deadNameLower === 'enduring curiosity' ||
            deadNameLower === 'enduring innocence' ||
            deadNameLower === 'enduring vitality') &&
          getInternalTagValue(deadCard, 'died_as_noncreature_enchantment') === String(state.actionSequence)
        ) {
          continue;
        }
        const deadHdrLow = extractTriggerHeaderPart(eff.description, deadCard.card.name).toLowerCase();
        if (/\bnontoken\b/.test(deadHdrLow) && deadCard.isToken) continue;
        if (
          /\b(?:an\s+opponent\s+controls|opponent's)\b/.test(deadHdrLow) ||
          /\bwhenever\s+another\b/.test(deadHdrLow)
        ) {
          continue;
        }

        if (eff.id.startsWith('ext_trig:')) {
          const kind = eff.id.split(':')[1] ?? '';
          if (
            kind === 'opponent_creature_dies' ||
            kind === 'other_own_creature_dies' ||
            kind === 'equipped_creature_dies' ||
            kind === 'enchanted_creature_dies'
          ) {
            continue;
          }
          if (
            !deadIsCreature &&
            (kind === 'own_creature_dies' || kind === 'any_creature_dies' || kind.startsWith('v4_tribe_dies_'))
          ) {
            continue;
          }
          const hdrPart = extractTriggerHeaderPart(eff.description, deadCard.card.name);
          const hdr =
            parseTriggerHeader(hdrPart, deadCard.card) ?? parseV4TriggerHeader(hdrPart, deadCard.card);
          if (hdr?.excludeSelf || hdr?.actorScope === 'opponent') continue;
        }

        const rawSelfDiesCopies = computeTriggerCopies(
          state,
          { ...deadCard, controllerId },
          'dies',
          context,
          true
        );
        if (rawSelfDiesCopies <= 0) continue;

        let selfDiesCopies = rawSelfDiesCopies;
        if (/triggers?\s+only\s+once\s+each\s+turn/i.test(eff.description)) {
          const onceKey = `trig_once_${eff.id.replace(/[^a-z0-9_]/gi, '').slice(0, 24)}`;
          if (getInternalTagValue(deadCard, onceKey) === String(state.turnNumber)) continue;
          setInternalTag(deadCard, onceKey, String(state.turnNumber));
          selfDiesCopies = Math.min(1, rawSelfDiesCopies);
        }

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

  // Self leaves-the-battlefield trigger for the permanent that just left the battlefield!
  if (condition === 'leaves_battlefield' && context.sourceInstanceId && !context.selfAbilitiesRemoved) {
    const leftCard = state.cards[context.sourceInstanceId];
    if (leftCard && leftCard.zone !== 'battlefield' && !leftCard.faceDown && getCardTriggerEventSet(leftCard.card).has('leaves_battlefield')) {
      const compiled = compileCard(leftCard.card);
      const controllerId = context.actorPlayerId ?? leftCard.ownerId;
      for (const eff of compiled.effects) {
        if (eff.timing !== 'triggered') continue;
        const listened = resolveEffectiveTriggerEvents(eff, leftCard.card, compiled.effects);
        if (!listened.includes('leaves_battlefield')) continue;
        const dLow = (eff.description ?? '').toLowerCase();
        if (/\bwhenever\s+another\b|\bopponent\b/.test(dLow)) continue;
        const copies = computeTriggerCopies(
          state,
          { ...leftCard, controllerId },
          'leaves_battlefield',
          context,
          true
        );
        for (let lc = 0; lc < copies; lc++) {
          if (state.stack.length > 40) break;
          state.stack.push({
            id: `stk_${state.actionSequence}_${state.stack.length + 1}_${leftCard.instanceId}_ltb${lc > 0 ? `_d${lc}` : ''}`,
            kind: 'triggered_ability',
            sourceInstanceId: leftCard.instanceId,
            controllerId,
            cardName: leftCard.card.name,
            card: leftCard.card,
            abilityText: eff.description,
            targets: [],
            automationTier: eff.tier,
            compiledEffects: [eff],
            createdAtTurn: state.turnNumber,
          });
          const msg = `${leftCard.card.name}'s leaves-the-battlefield trigger goes on the stack.`;
          events.push(msg);
          appendLog(state, 'ability', msg, {
            actorPlayerId: controllerId,
            cardName: leftCard.card.name,
            instanceId: leftCard.instanceId,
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
      revealTo: toZone === 'hand' ? ['all'] : undefined,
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
          recordTurnLifeChange(state, targetController.id, lifeRep.finalDelta);
          incrementPlayerTurnCounter(state, targetController.id, 'life_gained_t', lifeRep.finalDelta);
          const msg = `Swords to Plowshares exiles ${target.card.name}; ${targetController.name} gains ${lifeRep.finalDelta} life.`;
          events.push(msg);
          appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: target.card.name });
          fireTriggers(state, 'gain_life', { actorPlayerId: targetController.id, xValue: lifeRep.finalDelta }, events);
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
      const isBeast = scriptId === 'beast_within';
      const tokenName = isBeast ? 'Beast' : 'Elephant';
      const tokenColors: ManaColor[] = isBeast ? ['G'] : ['W'];
      const colorWord = isBeast ? 'green' : 'white';
      const { finalCount } = spawnTokensWithEtb(
        state,
        {
          controllerId: targetControllerId,
          count: 1,
          name: tokenName,
          power: 3,
          toughness: 3,
          colors: tokenColors,
          typeLine: `Token Creature — ${tokenName}`,
        },
        events
      );
      const msg = `${stackItem.cardName} destroys ${target.card.name}; creates ${finalCount} 3/3 ${colorWord} ${tokenName} token(s).`;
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
        const wasFaceDown = Boolean(explicitTarget.faceDown);
        moveCardToZone(state, explicitTarget.instanceId, 'hand', { events });
        const targetLabel = wasFaceDown ? 'a face-down permanent' : explicitTarget.card.name;
        const msg = `Cyclonic Rift returns ${targetLabel} to its owner's hand.`;
        events.push(msg);
        appendLog(state, 'zone', msg, {
          actorPlayerId: controllerId,
          cardName: wasFaceDown ? undefined : explicitTarget.card.name,
        });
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
      const { finalCount } = spawnTokensWithEtb(
        state,
        {
          controllerId,
          count: 1,
          name: 'Treasure',
          power: 0,
          toughness: 0,
          colors: [],
          typeLine: 'Token Artifact — Treasure',
        },
        events
      );
      const msg = `${controller.name} creates ${finalCount} Treasure token(s) from Smothering Tithe.`;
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
              recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
              if (lifeRep.finalDelta < 0) {
                fireTriggers(
                  state,
                  'lose_life',
                  { actorPlayerId: opp.id, xValue: Math.abs(lifeRep.finalDelta) },
                  events
                );
              }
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
      // 1. Incubate N (`v4:tokens:Incubator:0/0:C:<count>:counters=+1/+1:<n>`) — counters go on EACH Incubator token, NEVER caster!
      if (scriptId.startsWith('v4:tokens:Incubator:') && scriptId.includes(':counters=')) {
        const parts = scriptId.split(':');
        const count = Math.max(1, parseInt(parts[5] ?? '1', 10) || 1);
        const counterSpec = parts.find((p) => p.startsWith('counters='));
        const cType = counterSpec ? counterSpec.slice('counters='.length) : '+1/+1';
        const rawAmt = parts[parts.length - 1] ?? '1';
        const cAmt = rawAmt === 'x' ? Math.max(0, stackItem.xValue ?? 0) : Math.max(0, parseInt(rawAmt, 10) || 1);
        const { finalCount } = spawnTokensWithEtb(
          state,
          {
            controllerId,
            count,
            name: 'Incubator',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact — Incubator',
            initialCounters: cAmt > 0 ? { [cType]: cAmt } : undefined,
          },
          events
        );
        const msg = `${controller.name} incubates ${cAmt} (creates ${finalCount} Incubator token(s) with ${cAmt} ${cType} counter(s)).`;
        events.push(msg);
        appendLog(state, 'ability', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        break;
      }

      // 2. Double counters (`v4:counters:<scope>:<counterType>:double`) — doubles existing counters on target creature(s)!
      if (scriptId.startsWith('v4:counters:') && scriptId.endsWith(':double')) {
        const parts = scriptId.split(':');
        const scope = parts[2] ?? 'target_creature';
        const counterType = parts[3] ?? '+1/+1';
        const doubleOn = (perm: CardInstance) => {
          const existing = perm.counters[counterType] ?? 0;
          if (existing <= 0) return;
          const rep = applyCounterReplacements(state, perm.instanceId, counterType, existing, 'effect', {
            actingPlayerId: controllerId,
          });
          if (rep.finalAmount > 0) {
            perm.counters[counterType] = existing + rep.finalAmount;
            events.push(`Doubled ${counterType} counters on ${perm.card.name} (now ${perm.counters[counterType]}).`);
            fireTriggers(
              state,
              'counters_put',
              { sourceInstanceId: perm.instanceId, actorPlayerId: controllerId, counterType },
              events
            );
          }
        };

        if (scope === 'own_creatures' || scope === 'all_own_creatures') {
          for (const id of [...state.zones.battlefield]) {
            const c = state.cards[id];
            if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
              doubleOn(c);
            }
          }
        } else if (scope === 'self') {
          const self = state.cards[stackItem.sourceInstanceId];
          if (self && self.zone === 'battlefield') doubleOn(self);
        } else {
          const src = state.cards[stackItem.sourceInstanceId];
          const explicit = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
            isCreature(c.card)
          );
          const fallbackHost =
            !explicit && src?.attachedTo ? state.cards[src.attachedTo] : undefined;
          const fallbackOwn =
            !explicit && !fallbackHost
              ? state.zones.battlefield
                  .map((id) => state.cards[id])
                  .find(
                    (c) =>
                      c &&
                      !isPhasedOut(c) &&
                      c.controllerId === controllerId &&
                      isCreature(c.card) &&
                      (c.counters[counterType] ?? 0) > 0 &&
                      canTargetPermanent(state, c.instanceId, controllerId)
                  )
              : undefined;
          const chosen = explicit ?? fallbackHost ?? fallbackOwn;
          if (chosen && chosen.zone === 'battlefield') doubleOn(chosen);
        }
        break;
      }

      // 3. Put N cards from hand on top of library (`v4:scry:put_top_<n>`, e.g. Riverwise Augur)
      if (scriptId.startsWith('v4:scry:put_top_')) {
        const n = Math.max(1, parseInt(scriptId.slice('v4:scry:put_top_'.length), 10) || 1);
        const hand = state.zones.hands[controllerId] ?? [];
        const putBackCount = Math.min(n, hand.length);
        if (putBackCount > 0 && !state.pendingChoice) {
          state.pendingChoice = {
            id: `choice_brainstorm_top_${state.actionSequence}_${state.log.length}`,
            kind: 'mulligan_bottom',
            playerId: controllerId,
            prompt: `${stackItem.cardName}: Put ${putBackCount} card(s) from your hand on top of your library.`,
            sourceInstanceId: stackItem.sourceInstanceId,
            cardName: stackItem.cardName,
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

      // 4. Rest in Peace / all-graveyard / opponents-graveyard exile (`exile_graveyard:all_graveyards` / `each_opponents_graveyard`)
      if (
        scriptId === 'exile_graveyard:all_graveyards' ||
        scriptId === 'exile_graveyard:each_opponents_graveyard'
      ) {
        const targetPlayers =
          scriptId === 'exile_graveyard:each_opponents_graveyard'
            ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
            : state.players;
        let exiledCount = 0;
        for (const p of targetPlayers) {
          for (const cid of [...(state.zones.graveyards[p.id] ?? [])]) {
            moveCardToZone(state, cid, 'exile', { events });
            exiledCount += 1;
          }
        }
        const msg = `${stackItem.cardName} exiles ${exiledCount} card(s) from graveyard(s).`;
        events.push(msg);
        appendLog(state, 'zone', msg, { actorPlayerId: controllerId, cardName: stackItem.cardName });
        break;
      }

      // 5. Edric / Gix ("its controller draws a card") in multiplayer pods: draw for the creature's controller!
      if (
        stackItem.kind === 'triggered_ability' &&
        scriptId.startsWith('v4:draw:self:') &&
        /\bits\s+controller\b/i.test(stackItem.abilityText ?? '')
      ) {
        const recipientId = getTargetPlayerIdFromRefs(state, stackItem.targets) ?? controllerId;
        const amt = Math.max(1, parseInt(scriptId.split(':')[3] ?? '1', 10) || 1);
        drawCardsForPlayer(state, recipientId, amt, events);
        break;
      }

      // 6. Safety rewrite for legacy `v4:damage:self_player:` entries whose oracle text damages opponents/any target (Aurelia / Alibou)
      let effectiveScriptId = scriptId;
      if (effectiveScriptId.includes('v4:damage:self_player:')) {
        const abText = (stackItem.abilityText ?? '').toLowerCase();
        if (/\beach\s+of\s+your\s+opponents\b|\beach\s+opponent\b/.test(abText)) {
          effectiveScriptId = effectiveScriptId.replace(
            /v4:damage:self_player:/g,
            'v4:damage:each_opponent:'
          );
        } else if (/\bany\s+target\b/.test(abText)) {
          if (/\btapped\s+artifacts\b/.test(abText)) {
            const tappedArts = state.zones.battlefield.filter((id) => {
              const c = state.cards[id];
              return c && !isPhasedOut(c) && c.controllerId === controllerId && isArtifact(c.card) && c.tapped;
            }).length;
            effectiveScriptId = effectiveScriptId.replace(
              /v4:damage:self_player:[^;]+/g,
              `v4:damage:target_any:${tappedArts}`
            );
          } else {
            effectiveScriptId = effectiveScriptId.replace(
              /v4:damage:self_player:/g,
              'v4:damage:target_any:'
            );
          }
        }
      }

      const lifeBefore = new Map<string, number>();
      for (const p of state.players) {
        lifeBefore.set(p.id, p.life);
      }

      // Snapshot untapped opponent creatures BEFORE handler execution to catch all tap-opponent-creature effects (Hylda / Sharae / Rhoda)!
      const untappedOppCreaturesBefore: string[] = [];
      for (const bfId of state.zones.battlefield) {
        const c = state.cards[bfId];
        if (c && !c.tapped && !isPhasedOut(c) && c.controllerId !== controllerId && isCreature(c.card)) {
          untappedOppCreaturesBefore.push(bfId);
        }
      }

      const cb = {
        drawCards: drawCardsForPlayer,
        fireTrigger: (
          st: GameState,
          cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
          ctx: { sourceInstanceId?: string; actorPlayerId?: string; xValue?: number },
          evs: string[]
        ) => fireTriggers(st, cond, ctx, evs),
        onTapOpponentCreature: fireTapOpponentCreatureTriggers,
      };
      const handledExt = executeExtendedScriptedHandler(state, effectiveScriptId, stackItem, events, cb);
      if (!handledExt) {
        executeDynamicScriptedHandler(state, effectiveScriptId, stackItem, events, cb);
      }

      // Fire Hylda / Sharae / Rhoda for every previously-untapped opponent creature tapped by this spell/ability!
      for (const tappedId of untappedOppCreaturesBefore) {
        const c = state.cards[tappedId];
        if (c && c.zone === 'battlefield' && c.tapped) {
          fireTapOpponentCreatureTriggers(state, controllerId, tappedId, events);
        }
      }

      // Emit `lose_life` triggers for any player whose life decreased during scripted/dynamic resolution!
      for (const p of state.players) {
        const prev = lifeBefore.get(p.id);
        if (prev !== undefined && p.life < prev) {
          fireTriggers(state, 'lose_life', { actorPlayerId: p.id, xValue: prev - p.life }, events);
        }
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
      const explicitPlayerId = getTargetPlayerIdFromRefs(state, stackItem.targets);
      if (
        act.target === 'each_player' &&
        stackItem.kind === 'triggered_ability' &&
        explicitPlayerId &&
        /\bthat\s+player\s+draws\b/i.test(stackItem.abilityText ?? '')
      ) {
        // Nekusar / Howling Mine draw step: ONLY the active player draws an additional card!
        drawCardsForPlayer(state, explicitPlayerId, act.amount, events);
      } else if (act.target === 'each_player') {
        for (const p of state.players) {
          if (!p.eliminated) drawCardsForPlayer(state, p.id, act.amount, events);
        }
      } else if (act.target === 'target_player') {
        const pid = explicitPlayerId ?? controllerId;
        drawCardsForPlayer(state, pid, act.amount, events);
      } else {
        drawCardsForPlayer(state, controllerId, act.amount, events);
      }
      return undefined;
    }

    case 'gain_life': {
      // Suture Priest: when triggered by an OPPONENT's creature entering, do NOT gain life (only opponent loses life)!
      if (
        stackItem.kind === 'triggered_ability' &&
        stackItem.compiledEffects?.[0]?.id === 't2k_suture_priest_etb'
      ) {
        const oppRef = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (oppRef && oppRef !== controllerId) return undefined;
      }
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
          recordTurnLifeChange(state, p.id, rep.finalDelta);
          incrementPlayerTurnCounter(state, p.id, 'life_gained_t', rep.finalDelta);
          events.push(`${p.name} gains ${rep.finalDelta} life (now ${p.life}).`);
          fireTriggers(state, 'gain_life', { actorPlayerId: p.id, xValue: rep.finalDelta }, events);
        }
      }
      return undefined;
    }

    case 'lose_life': {
      // Suture Priest: when triggered by YOUR OWN creature entering (no opponent target), skip lose_life;
      // when triggered by an opponent's creature entering, ONLY that opponent loses 1 life!
      if (
        stackItem.kind === 'triggered_ability' &&
        stackItem.compiledEffects?.[0]?.id === 't2k_suture_priest_etb'
      ) {
        const oppRef = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (!oppRef || oppRef === controllerId) return undefined;
        const opp = state.players.find((p) => p.id === oppRef && !p.eliminated);
        if (opp) {
          const rep = applyLifeChangeReplacements(state, opp.id, -act.amount);
          if (!rep.blocked && rep.finalDelta !== 0) {
            opp.life += rep.finalDelta;
            recordTurnLifeChange(state, opp.id, rep.finalDelta);
            events.push(`${opp.name} loses ${Math.abs(rep.finalDelta)} life (now ${opp.life}).`);
            if (rep.finalDelta < 0) {
              fireTriggers(
                state,
                'lose_life',
                { actorPlayerId: opp.id, xValue: Math.abs(rep.finalDelta) },
                events
              );
            }
          }
        }
        return undefined;
      }

      // Sign in Blood consistency: if the same stackItem also has a beneficial target_player draw/gain_life,
      // default empty targets to `controllerId` (same player draws 2 AND loses 2 — never split-brain!).
      const hasBeneficialTargetPlayerAction = (stackItem.compiledEffects ?? []).some((e) =>
        e.actions.some(
          (a) =>
            (a.type === 'draw' || a.type === 'gain_life') &&
            a.target === 'target_player'
        )
      );
      const explicitTargetPlayer = getTargetPlayerIdFromRefs(state, stackItem.targets);
      const fallbackTargetPlayer = hasBeneficialTargetPlayerAction
        ? controllerId
        : state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;

      const targets =
        act.target === 'each_opponent'
          ? stackItem.kind === 'triggered_ability' &&
            explicitTargetPlayer &&
            explicitTargetPlayer !== controllerId &&
            /\b(?:that\s+player\s+loses|they\s+lose)\b/i.test(stackItem.abilityText ?? '')
            ? state.players.filter((p) => p.id === explicitTargetPlayer && !p.eliminated)
            : state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'each_player'
          ? state.players.filter((p) => !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter((p) => p.id === (explicitTargetPlayer ?? fallbackTargetPlayer))
          : [controller];
      for (const p of targets) {
        const rep = applyLifeChangeReplacements(state, p.id, -act.amount);
        if (!rep.blocked && rep.finalDelta !== 0) {
          p.life += rep.finalDelta;
          recordTurnLifeChange(state, p.id, rep.finalDelta);
          events.push(`${p.name} loses ${Math.abs(rep.finalDelta)} life (now ${p.life}).`);
          if (rep.finalDelta < 0) {
            fireTriggers(
              state,
              'lose_life',
              { actorPlayerId: p.id, xValue: Math.abs(rep.finalDelta) },
              events
            );
          }
        }
      }
      return undefined;
    }

    case 'deal_damage': {
      const { deathtouch, lifelink } = getSourceDamageKeywords(state, stackItem);
      const dmgAmount =
        stackItem.compiledEffects?.[0]?.id === 't5_terror_of_the_peaks' &&
        stackItem.xValue !== undefined
          ? stackItem.xValue
          : act.amount;
      let totalDealt = 0;

      const applyNonCombatCreatureDmg = (c: CardInstance) => {
        const rep = applyDamageReplacements(
          state,
          stackItem.sourceInstanceId,
          { kind: 'creature', id: c.instanceId },
          dmgAmount,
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
          dmgAmount,
          false
        );
        if (rep.prevented || rep.finalAmount <= 0) return;
        const lifeRep = applyLifeChangeReplacements(state, p.id, -rep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          p.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, p.id, lifeRep.finalDelta);
          if (lifeRep.finalDelta < 0) {
            fireTriggers(
              state,
              'lose_life',
              { actorPlayerId: p.id, xValue: Math.abs(lifeRep.finalDelta) },
              events
            );
          }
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
        events.push(`${stackItem.cardName} deals ${dmgAmount} damage to each creature.`);
      } else if (act.target === 'each_opponent') {
        const explicitOppId = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (
          stackItem.kind === 'triggered_ability' &&
          explicitOppId &&
          explicitOppId !== controllerId &&
          /\bto\s+that\s+player\b|\bto\s+them\b/i.test(stackItem.abilityText ?? '')
        ) {
          // Nekusar: deal damage ONLY to the opponent who actually drew!
          const opp = state.players.find((p) => p.id === explicitOppId && !p.eliminated);
          if (opp) applyNonCombatPlayerDmg(opp);
        } else {
          for (const p of state.players) {
            if (p.id !== controllerId && !p.eliminated) applyNonCombatPlayerDmg(p);
          }
        }
      } else if (act.target === 'each_player') {
        for (const p of state.players) {
          if (!p.eliminated) applyNonCombatPlayerDmg(p);
        }
      } else {
        const targetCard = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          act.target === 'any' ? isCreature(c.card) || isPlaneswalker(c.card) : isCreature(c.card)
        );
        const explicitPlayerId = getTargetPlayerIdFromRefs(state, stackItem.targets);
        if (targetCard && act.target !== 'player') {
          if (isPlaneswalker(targetCard.card)) {
            const rep = applyDamageReplacements(
              state,
              stackItem.sourceInstanceId,
              { kind: 'creature', id: targetCard.instanceId },
              dmgAmount,
              false
            );
            if (!rep.prevented && rep.finalAmount > 0) {
              const pwRes = damagePlaneswalker(
                state,
                targetCard.instanceId,
                rep.finalAmount,
                undefined,
                (deadId, deadCtrl) =>
                  fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
              );
              events.push(...pwRes.events);
              totalDealt += rep.finalAmount;
            }
          } else {
            applyNonCombatCreatureDmg(targetCard);
            events.push(`${stackItem.cardName} deals ${dmgAmount} damage to ${targetCard.card.name}.`);
          }
        } else if (explicitPlayerId && act.target !== 'creature') {
          const p = state.players.find((pl) => pl.id === explicitPlayerId);
          if (p) applyNonCombatPlayerDmg(p);
        } else if (
          act.target === 'creature'
            ? !stackItem.targets.some((t) => t.type === 'card')
            : stackItem.targets.length === 0
        ) {
          // Fallback for untargeted triggers (Underworld Dreams, Fate Unraveler, Razorkin Needlehead, Terror of the Peaks, Mayhem Devil)
          if (act.target === 'creature') {
            const oppCreature = state.zones.battlefield
              .map((id) => state.cards[id])
              .find(
                (c) =>
                  c &&
                  !isPhasedOut(c) &&
                  c.controllerId !== controllerId &&
                  isCreature(c.card) &&
                  canTargetPermanent(state, c.instanceId, controllerId)
              );
            if (oppCreature) {
              applyNonCombatCreatureDmg(oppCreature);
              events.push(`${stackItem.cardName} deals ${dmgAmount} damage to ${oppCreature.card.name}.`);
            }
          } else {
            const opp = state.players.find((pl) => pl.id !== controllerId && !pl.eliminated);
            if (opp) applyNonCombatPlayerDmg(opp);
          }
        }
      }

      if (lifelink && totalDealt > 0) {
        const lifeRep = applyLifeChangeReplacements(state, controller.id, totalDealt);
        if (!lifeRep.blocked && lifeRep.finalDelta > 0) {
          controller.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, controller.id, lifeRep.finalDelta);
          incrementPlayerTurnCounter(state, controller.id, 'life_gained_t', lifeRep.finalDelta);
          events.push(`${controller.name} gains ${lifeRep.finalDelta} life from Lifelink.`);
          fireTriggers(state, 'gain_life', { actorPlayerId: controller.id, xValue: lifeRep.finalDelta }, events);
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

      const destroyBatchSimultaneously = (predicate: (c: CardInstance) => boolean) => {
        // Snapshot all pre-wipe observers BEFORE moving anything to graveyard (CR 603.10a),
        // filtering out phased-out, face-down, and Layer 6 abilitiesRemoved permanents!
        const layerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const preWipeObservers: Array<{ instanceId: string; controllerId: string }> = [];
        for (const id of state.zones.battlefield) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && !c.faceDown && !layerMap?.[id]?.abilitiesRemoved) {
            preWipeObservers.push({ instanceId: id, controllerId: c.controllerId });
          }
        }
        const dyingPerms = [...state.zones.battlefield]
          .map((id) => state.cards[id])
          .filter((c): c is CardInstance => Boolean(c && !isPhasedOut(c) && predicate(c)));

        const actuallyDied: Array<{ instanceId: string; controllerId: string; abilitiesRemoved: boolean }> = [];
        for (const perm of dyingPerms) {
          const kws = getEffectiveKeywords(state, perm.instanceId, layerMap);
          if (hasKeyword(kws, 'indestructible')) {
            events.push(`${perm.card.name} is indestructible and cannot be destroyed.`);
            continue;
          }
          const isTok = perm.isToken;
          const selfAbilitiesRemoved = Boolean(perm.faceDown || layerMap?.[perm.instanceId]?.abilitiesRemoved);
          moveCardToZone(state, perm.instanceId, 'graveyard', {
            events,
            onDied: (deadId, deadCtrl) => {
              if (isTok) {
                // Tokens cease to exist right after moveCardToZone returns; fire with preWipeObservers immediately
                fireTriggers(
                  state,
                  'dies',
                  {
                    sourceInstanceId: deadId,
                    actorPlayerId: deadCtrl,
                    extraObservers: preWipeObservers,
                    selfAbilitiesRemoved,
                  },
                  events
                );
              } else {
                actuallyDied.push({
                  instanceId: deadId,
                  controllerId: deadCtrl,
                  abilitiesRemoved: selfAbilitiesRemoved,
                });
              }
            },
          });
          events.push(`${perm.card.name} is destroyed.`);
        }

        for (const dead of actuallyDied) {
          fireTriggers(
            state,
            'dies',
            {
              sourceInstanceId: dead.instanceId,
              actorPlayerId: dead.controllerId,
              extraObservers: preWipeObservers,
              selfAbilitiesRemoved: dead.abilitiesRemoved,
            },
            events
          );
        }
      };

      if (act.target === 'all_creatures') {
        destroyBatchSimultaneously((c) => isCreature(c.card));
      } else if (act.target === 'all_artifacts') {
        destroyBatchSimultaneously((c) => isArtifact(c.card));
      } else if (act.target === 'all_enchantments') {
        destroyBatchSimultaneously((c) => isEnchantment(c.card));
      } else if (act.target === 'all_nonland_permanents') {
        destroyBatchSimultaneously((c) => !isLand(c.card));
      } else {
        const pred = (c: CardInstance) => {
          if (act.target === 'target_creature') return isCreature(c.card);
          if (act.target === 'target_artifact') return isArtifact(c.card);
          if (act.target === 'target_enchantment') return isEnchantment(c.card);
          if (act.target === 'target_nonland_permanent') return !isLand(c.card);
          return true;
        };
        let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const oppCands = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.instanceId !== stackItem.sourceInstanceId &&
                    c.controllerId !== controllerId &&
                    pred(c) &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                )
            )
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          target = oppCands[0] ?? null;
        }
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
        let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, pred);
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const oppCands = state.zones.battlefield
            .map((id) => state.cards[id])
            .filter(
              (c): c is CardInstance =>
                Boolean(
                  c &&
                    !isPhasedOut(c) &&
                    c.instanceId !== stackItem.sourceInstanceId &&
                    c.controllerId !== controllerId &&
                    pred(c) &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                )
            )
            .sort((a, b) => (b.card.cmc ?? 0) - (a.card.cmc ?? 0));
          target = oppCands[0] ?? null;
        }
        if (target) {
          const srcOracle = (state.cards[stackItem.sourceInstanceId]?.card.oracleText ?? stackItem.card?.oracleText ?? '').toLowerCase();
          const isUntilLtb =
            /until\s+[^.\n]*leaves\s+the\s+battlefield/.test(srcOracle) ||
            /leaves\s+the\s+battlefield,\s*return\s+the\s+exiled\s+card/.test(srcOracle);
          moveCardToZone(state, target.instanceId, 'exile', { events });
          if (isUntilLtb && target.zone === 'exile' && stackItem.sourceInstanceId) {
            setInternalTag(target, 'exiled_until_ltb', stackItem.sourceInstanceId);
          }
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
          const wasFaceDown = Boolean(target.faceDown);
          moveCardToZone(state, target.instanceId, 'hand', { events });
          const targetLabel = wasFaceDown ? 'A face-down permanent' : target.card.name;
          events.push(`${targetLabel} returned to owner's hand.`);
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

      const sourceCard = state.cards[stackItem.sourceInstanceId]?.card ?? stackItem.card;
      const oracleSaysReveal = Boolean(
        sourceCard?.oracleText && /\breveal\b/i.test(sourceCard.oracleText)
      );
      const revealTutoredCard = Boolean(act.reveal || oracleSaysReveal || act.filter !== 'any');

      state.pendingChoice = {
        id: `choice_tutor_${state.actionSequence}_${state.log.length}`,
        kind: 'tutor',
        playerId: controllerId,
        prompt: `${stackItem.cardName}: Choose a card from your library (${act.toZone}${act.tapped ? ' tapped' : ''}).`,
        sourceInstanceId: stackItem.sourceInstanceId,
        cardName: stackItem.cardName,
        minSelections: 0,
        maxSelections: 1,
        options,
        candidateInstanceIds: matches.slice(0, 60),
        revealTutoredCard,
      };
      return undefined;
    }

    case 'create_token': {
      const { finalCount } = spawnTokensWithEtb(
        state,
        {
          controllerId,
          count: act.count,
          name: act.name,
          power: act.power,
          toughness: act.toughness,
          colors: act.colors,
          typeLine: act.typeLine,
          keywords: act.keywords,
          tapped: act.tapped,
        },
        events
      );
      events.push(`${controller.name} creates ${finalCount} ${act.name} token(s).`);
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
          fireTriggers(
            state,
            'counters_put',
            { sourceInstanceId: c.instanceId, actorPlayerId: controllerId, counterType: act.counterType },
            events
          );
        }
      };
      if (act.target === 'all_own_creatures') {
        for (const id of [...state.zones.battlefield]) {
          const c = state.cards[id];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isCreature(c.card)) {
            applyCountersToTarget(c);
          }
        }
      } else if (act.target === 'target_creature') {
        let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          isCreature(c.card)
        );
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          const self = state.cards[stackItem.sourceInstanceId];
          if (
            self &&
            self.zone === 'battlefield' &&
            self.controllerId === controllerId &&
            isCreature(self.card) &&
            canTargetPermanent(state, self.instanceId, controllerId)
          ) {
            target = self;
          } else {
            target =
              state.zones.battlefield
                .map((id) => state.cards[id])
                .find(
                  (c) =>
                    c &&
                    !isPhasedOut(c) &&
                    c.controllerId === controllerId &&
                    isCreature(c.card) &&
                    canTargetPermanent(state, c.instanceId, controllerId)
                ) ?? null;
          }
        }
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
        let target = getTargetPermanentFromRefs(state, stackItem.targets, controllerId, (c) =>
          isCreature(c.card)
        );
        if (!target && !stackItem.targets.some((t) => t.type === 'card') && stackItem.kind === 'triggered_ability') {
          target =
            state.zones.battlefield
              .map((id) => state.cards[id])
              .find(
                (c) =>
                  c &&
                  !isPhasedOut(c) &&
                  c.controllerId === controllerId &&
                  isCreature(c.card) &&
                  canTargetPermanent(state, c.instanceId, controllerId)
              ) ?? null;
        }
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
      const fallbackOpp =
        state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? fallbackOpp)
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
      const fallbackOpp =
        state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? fallbackOpp)
            )
          : [controller];
      for (const p of targetPlayers) {
        const hand = state.zones.hands[p.id] ?? [];
        const n = Math.min(act.amount, hand.length);
        for (let i = 0; i < n; i++) {
          const discardId = hand[hand.length - 1];
          if (discardId) {
            moveCardToZone(state, discardId, 'graveyard', { events });
            fireTriggers(state, 'discard', { sourceInstanceId: discardId, actorPlayerId: p.id }, events);
          }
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
        const wasUntappedOppCreature =
          act.mode === 'tap' &&
          !target.tapped &&
          target.controllerId !== controllerId &&
          isCreature(target.card);
        target.tapped = act.mode === 'tap';
        if (wasUntappedOppCreature) {
          fireTapOpponentCreatureTriggers(state, controllerId, target.instanceId, events);
        }
      }
      return undefined;
    }

    case 'sacrifice': {
      const fallbackOpp =
        state.players.find((o) => o.id !== controllerId && !o.eliminated)?.id ?? controllerId;
      const targetPlayers =
        act.target === 'each_opponent'
          ? state.players.filter((p) => p.id !== controllerId && !p.eliminated)
          : act.target === 'target_player'
          ? state.players.filter(
              (p) => p.id === (getTargetPlayerIdFromRefs(state, stackItem.targets) ?? fallbackOpp)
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
            fireTriggers(state, 'sacrifice', { sourceInstanceId: id, actorPlayerId: p.id }, events);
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
  const reqKind = itemCardForTargetKind(stackItem, effects);
  // Non-targeting spells/abilities (e.g. untargeted triggered abilities) NEVER fizzle under CR 608.2b!
  if (reqKind === null && stackItem.kind === 'triggered_ability') {
    const explicitlyTargets = effects.some((e) => /\btarget\b/i.test(e.description ?? ''));
    if (!explicitlyTargets) return true;
  }
  for (const ref of stackItem.targets) {
    if (ref.type === 'player') {
      if (state.players.some((p) => p.id === ref.playerId && !p.eliminated)) return true;
    } else if (ref.type === 'stack') {
      const sItem = state.stack.find((s) => s.id === ref.stackItemId);
      if (sItem) {
        if (reqKind === 'noncreature_spell' && sItem.card && isCreature(sItem.card)) continue;
        if (reqKind === 'sorcery_spell' && (!sItem.card || !isSorcery(sItem.card))) continue;
        if (reqKind === 'instant_spell' && (!sItem.card || !isInstant(sItem.card))) continue;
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
      if (reqKind === 'opponent_creature' && (!isCreature(card.card) || card.controllerId === stackItem.controllerId)) continue;
      if (reqKind === 'artifact' && !isArtifact(card.card)) continue;
      if (reqKind === 'enchantment' && !isEnchantment(card.card)) continue;
      if (reqKind === 'artifact_or_enchantment' && !isArtifact(card.card) && !isEnchantment(card.card)) continue;
      if (reqKind === 'land' && !isLand(card.card)) continue;
      if (reqKind === 'own_land' && (!isLand(card.card) || card.controllerId !== stackItem.controllerId)) continue;
      if (reqKind === 'forest') {
        const layerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        const chars = layerMap?.[card.instanceId];
        const isForest = chars
          ? chars.subtypes.some((s) => s.toLowerCase() === 'forest')
          : card.card.typeLine.toLowerCase().includes('forest');
        if (!isForest) continue;
      }
      if (reqKind === 'own_permanent' && card.controllerId !== stackItem.controllerId) continue;
      if (reqKind === 'nonland_permanent' && isLand(card.card)) continue;
      if (reqKind === 'creature_or_planeswalker' && !isCreature(card.card) && !isPlaneswalker(card.card)) continue;
      if (
        reqKind === 'creature_land_or_planeswalker' &&
        !isCreature(card.card) &&
        !isLand(card.card) &&
        !isPlaneswalker(card.card)
      ) {
        continue;
      }
      if (reqKind === 'any' && !isCreature(card.card) && !isPlaneswalker(card.card)) continue;
      return true;
    }
  }
  return false;
}

function itemCardForTargetKind(stackItem: StackItem, effects: CompiledCardEffect[]): RequiredTargetKind | null {
  const includeTriggered = stackItem.kind === 'triggered_ability';
  const includeActivated = stackItem.kind === 'activated_ability';
  if (stackItem.card && stackItem.kind === 'spell') {
    return getRequiredTargetKindForCard(stackItem.card, effects, includeTriggered, includeActivated);
  }
  return getRequiredTargetKind(effects, includeTriggered, includeActivated);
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
      const isPlayerAura =
        isAura(cardInst.card) &&
        !isGraveyardReanimationAura &&
        (/enchant\s+(?:target\s+)?(?:player|opponent)\b/i.test(cardInst.card.oracleText ?? '') ||
          (cardInst.card.typeLine.toLowerCase().includes('curse') &&
            !/enchant\s+(?:a\s+)?(?:creature|land|artifact|enchantment|permanent|planeswalker)/i.test(
              cardInst.card.oracleText ?? ''
            )));
      if (isPlayerAura) {
        const playerRef = item.targets.find((ref): ref is { type: 'player'; playerId: string } => {
          if (ref.type !== 'player') return false;
          return state.players.some((p) => p.id === ref.playerId && !p.eliminated);
        });
        if (!playerRef) {
          moveCardToZone(state, cardInst.instanceId, 'graveyard', { events });
          const msg = `${cardInst.card.name} fizzles (no legal target player) and is put into its owner's graveyard.`;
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
        cardInst.attachedTo = playerRef.playerId;
      } else if (isAura(cardInst.card) && !isGraveyardReanimationAura) {
        // Set controller BEFORE host check so "Enchant creature you control" checks against caster!
        cardInst.controllerId = item.controllerId;
        const auraLayerMap = hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
        auraTarget = getTargetPermanentFromRefs(state, item.targets, item.controllerId, (host) =>
          isLegalAuraHost(cardInst, host, auraLayerMap, state)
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
          // CR 707.5: As-it-enters clone replacement (Glasspool Mimic, Mirror Image, Clever Impersonator,
          // Phyrexian Metamorph, Phantasmal Image, Sakashima of a Thousand Faces, Spark Double, Sculpting Steel,
          // Mirrormade, Mockingbird) — non-destructive, zone-resettable, runs BEFORE SBA so 0/0 clones survive!
          const enteredNameLow = cardInst.card.name.trim().toLowerCase();
          const CLONE_RULES: Record<
            string,
            {
              ownOnly: boolean;
              allowCreature: boolean;
              allowArtifact: boolean;
              allowEnchantment: boolean;
              allowPlaneswalker: boolean;
              allowAnyNonland: boolean;
              mvCapByManaSpent?: boolean;
              extraType?: 'artifact' | 'illusion' | 'bird';
              extraKw?: string;
              nonLegendary?: boolean;
              extraPlus1OrLoyalty?: boolean;
            }
          > = {
            'glasspool mimic': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'glasspool mimic // glasspool shore': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'mirror image': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'sakashima of a thousand faces': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'spark double': { ownOnly: true, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: true, allowAnyNonland: false, nonLegendary: true, extraPlus1OrLoyalty: true },
            'phantasmal image': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraType: 'illusion' },
            'phyrexian metamorph': { ownOnly: false, allowCreature: true, allowArtifact: true, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, extraType: 'artifact' },
            'clever impersonator': { ownOnly: false, allowCreature: true, allowArtifact: true, allowEnchantment: true, allowPlaneswalker: true, allowAnyNonland: true },
            'sculpting steel': { ownOnly: false, allowCreature: false, allowArtifact: true, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false },
            'mirrormade': { ownOnly: false, allowCreature: false, allowArtifact: true, allowEnchantment: true, allowPlaneswalker: false, allowAnyNonland: false },
            'mockingbird': { ownOnly: false, allowCreature: true, allowArtifact: false, allowEnchantment: false, allowPlaneswalker: false, allowAnyNonland: false, mvCapByManaSpent: true, extraType: 'bird', extraKw: 'Flying' },
          };
          const cloneRule = cardInst.activeFaceIndex !== 1 ? CLONE_RULES[enteredNameLow] : undefined;
          if (cloneRule) {
            const manaSpentCap = cloneRule.mvCapByManaSpent
              ? (item.xValue ?? 0) + 1
              : Infinity;
            let bestHost: CardInstance | null = null;
            let bestScore = -1;
            for (const bid of state.zones.battlefield) {
              if (bid === enteredId) continue;
              const cand = state.cards[bid];
              if (!cand || isPhasedOut(cand)) continue;
              if (cloneRule.ownOnly && cand.controllerId !== item.controllerId) continue;
              const isCreaCand = isCreature(cand.card) || Boolean(cand.faceDown);
              const isArtCand = isArtifact(cand.card);
              const isEnchCand = isEnchantment(cand.card);
              const isPwCand = isPlaneswalker(cand.card);
              const eligible =
                (cloneRule.allowAnyNonland && !isLand(cand.card)) ||
                (cloneRule.allowCreature && isCreaCand) ||
                (cloneRule.allowArtifact && isArtCand) ||
                (cloneRule.allowEnchantment && isEnchCand) ||
                (cloneRule.allowPlaneswalker && isPwCand);
              if (!eligible) continue;
              if (cloneRule.mvCapByManaSpent && cand.card.cmc > manaSpentCap) continue;
              const pt = isCreaCand ? getEffectivePowerToughness(state, bid) : null;
              const score = pt ? (pt.power ?? 0) * 2 + (pt.toughness ?? 0) + 5 : cand.card.cmc + 2;
              if (score > bestScore) {
                bestScore = score;
                bestHost = cand;
              }
            }
            if (bestHost) {
              if (bestHost.faceDown) {
                cardInst.counters['__sakashima_clone_active'] = 1;
                setInternalTag(cardInst, 'sakashima_copy_pow', '2');
                setInternalTag(cardInst, 'sakashima_copy_tgh', '2');
                if (cloneRule.extraKw) setInternalTag(cardInst, 'sakashima_copy_kws', cloneRule.extraKw);
                else removeInternalTag(cardInst, 'sakashima_copy_kws');
                setInternalTag(cardInst, 'sakashima_copy_name', 'Face-down creature');
              } else {
                const hostFace =
                  bestHost.activeFaceIndex !== undefined && bestHost.card.cardFaces?.[bestHost.activeFaceIndex]
                    ? bestHost.card.cardFaces[bestHost.activeFaceIndex]
                    : bestHost.card;
                const hostPt = getEffectivePowerToughness(state, bestHost.instanceId);
                const copiedPow = parseInt(hostFace.power ?? '', 10);
                const copiedTgh = parseInt(hostFace.toughness ?? '', 10);
                const finalPow = Number.isNaN(copiedPow) ? (hostPt?.basePower ?? hostPt?.power ?? 0) : copiedPow;
                const finalTgh = Number.isNaN(copiedTgh) ? (hostPt?.baseToughness ?? hostPt?.toughness ?? 0) : copiedTgh;
                const copiedKws = Array.from(
                  new Set([...(bestHost.card.keywords ?? []), ...(cloneRule.extraKw ? [cloneRule.extraKw] : [])])
                );
                cardInst.counters['__sakashima_clone_active'] = 1;
                setInternalTag(cardInst, 'sakashima_copy_pow', String(finalPow));
                setInternalTag(cardInst, 'sakashima_copy_tgh', String(finalTgh));
                if (copiedKws.length > 0) {
                  setInternalTag(cardInst, 'sakashima_copy_kws', copiedKws.join('|'));
                } else {
                  removeInternalTag(cardInst, 'sakashima_copy_kws');
                }
                setInternalTag(cardInst, 'sakashima_copy_name', hostFace.name);
                if (cloneRule.nonLegendary) setInternalTag(cardInst, 'nonlegendary_copy', '1');
                if (cloneRule.extraType === 'artifact') setInternalTag(cardInst, 'clone_is_artifact', '1');
                if (cloneRule.extraType === 'illusion') setInternalTag(cardInst, 'clone_is_illusion', '1');
                if (cloneRule.extraType === 'bird') setInternalTag(cardInst, 'clone_is_bird', '1');
                if (cloneRule.extraPlus1OrLoyalty) {
                  if (isPlaneswalker(bestHost.card)) {
                    const repL = applyCounterReplacements(state, enteredId, 'loyalty', 1, 'etb', { actingPlayerId: item.controllerId });
                    cardInst.counters['loyalty'] = (cardInst.counters['loyalty'] ?? 0) + repL.finalAmount;
                  } else if (isCreature(bestHost.card)) {
                    const repP = applyCounterReplacements(state, enteredId, '+1/+1', 1, 'etb', { actingPlayerId: item.controllerId });
                    cardInst.counters['+1/+1'] = (cardInst.counters['+1/+1'] ?? 0) + repP.finalAmount;
                  }
                }
                events.push(`${cardInst.card.name} enters as a copy of ${hostFace.name} (${finalPow}/${finalTgh}).`);
              }
            }
          }

          // Edgar, Master Machinist: artifact cast from graveyard enters with a finality counter
          if (getInternalTagValue(cardInst, 'finality_on_etb') === '1') {
            removeInternalTag(cardInst, 'finality_on_etb');
            const repFin = applyCounterReplacements(state, enteredId, 'finality', 1, 'etb', { actingPlayerId: item.controllerId });
            if (repFin.finalAmount > 0) {
              cardInst.counters['finality'] = (cardInst.counters['finality'] ?? 0) + repFin.finalAmount;
            }
          }
          // CR 122.6 / 614.1c: As-it-enters counters replacement ("enters with X +1/+1 counters" / "enters with N <type> counters")
          // Runs BEFORE SBA so 0/0 X-Hydras (Goldvein Hydra, Hungering Hydra, Primordial Hydra, Genesis Hydra, Hydroid Krasis, Nimbus Swimmer) survive!
          if (item.xValue !== undefined) {
            setInternalTag(cardInst, 'cast_x_value', String(item.xValue));
          }
          const cleanEnterOracle = oracleText.replace(/\([^)]*\)/g, '');
          const entersXMatch = cleanEnterOracle.match(
            /\benters(?:\s+the\s+battlefield)?\s+with\s+x\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+it/i
          );
          if (entersXMatch) {
            const cType = entersXMatch[1].toLowerCase();
            // Default to X = item.xValue (if cast with X=0 on a 0/0 in sandbox without xValue, honor item.xValue ?? 0!)
            const xCnt = Math.max(0, item.xValue ?? 0);
            if (xCnt > 0) {
              const repC = applyCounterReplacements(state, enteredId, cType, xCnt, 'etb', { actingPlayerId: item.controllerId });
              if (repC.finalAmount > 0) {
                cardInst.counters[cType] = (cardInst.counters[cType] ?? 0) + repC.finalAmount;
                setInternalTag(cardInst, 'cr122_6_applied', '1');
              }
            }
          } else {
            const entersFixedMatch = cleanEnterOracle.match(
              /\benters(?:\s+the\s+battlefield)?\s+with\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+it/i
            );
            if (entersFixedMatch && !/\blore\b/i.test(entersFixedMatch[2])) {
              const wordMap: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
              const rawN = entersFixedMatch[1].toLowerCase();
              const fixedCnt = wordMap[rawN] ?? (parseInt(rawN, 10) || 0);
              const cType = entersFixedMatch[2].toLowerCase();
              if (fixedCnt > 0) {
                const repC = applyCounterReplacements(state, enteredId, cType, fixedCnt, 'etb', { actingPlayerId: item.controllerId });
                if (repC.finalAmount > 0) {
                  cardInst.counters[cType] = (cardInst.counters[cType] ?? 0) + repC.finalAmount;
                }
              }
            }
          }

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
            { sourceInstanceId: enteredId, actorPlayerId: item.controllerId, spellTargets: item.targets, xValue: item.xValue },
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
    // Activated / Triggered ability, OR copied non-permanent spell (`item.kind === 'spell' && item.isCopy && !cardInst`)
    const effects =
      item.compiledEffects ??
      (item.kind === 'spell' && item.card
        ? compileCard(item.card).effects.filter((e) => e.timing === 'spell_resolution')
        : []);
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
      const isSpellCopy = item.kind === 'spell' && Boolean(item.isCopy);
      const msg = isSpellCopy ? `${item.cardName} (copy) resolves.` : `${item.cardName}'s ability resolves.`;
      events.push(msg);
      appendLog(state, isSpellCopy ? 'cast' : 'ability', msg, {
        actorPlayerId: item.controllerId,
        cardName: item.cardName,
        instanceId: item.sourceInstanceId || undefined,
      });
    } else {
      const isSpellCopy = item.kind === 'spell' && Boolean(item.isCopy);
      const msg = isSpellCopy
        ? `${item.cardName} (copy) fizzles (all targets illegal).`
        : `${item.cardName}'s ability fizzles (all targets illegal).`;
      events.push(msg);
      appendLog(state, isSpellCopy ? 'cast' : 'ability', msg, {
        actorPlayerId: item.controllerId,
        cardName: item.cardName,
        instanceId: item.sourceInstanceId || undefined,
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
  | 'instant_spell'
  | 'sorcery_spell'
  | 'graveyard_card'
  | 'own_graveyard_creature'
  | 'any_graveyard_creature'
  | 'any'
  | 'own_creature'
  | 'opponent_creature'
  | 'land'
  | 'own_land'
  | 'forest'
  | 'own_permanent'
  | 'player'
  | 'creature_or_planeswalker'
  | 'creature_land_or_planeswalker';

/**
 * Determine the cast-time target requirement for an Aura or Curse card from its `"Enchant <object/player>"`
 * clause (CR 303.4a). Returns `null` for non-Aura cards.
 */
export function getAuraRequiredTargetKind(card: CardData): RequiredTargetKind | null {
  if (!isAura(card)) return null;
  const nameLower = card.name.trim().toLowerCase();
  const oracle = card.oracleText ?? '';

  if (
    nameLower === 'animate dead' ||
    nameLower === 'dance of the dead' ||
    nameLower === 'necromancy' ||
    /enchant\s+creature\s+card\s+in\s+(?:a|any)\s+graveyard/i.test(oracle)
  ) {
    return 'any_graveyard_creature';
  }
  if (/enchant\s+creature\s+card\s+in\s+your\s+graveyard/i.test(oracle)) {
    return 'own_graveyard_creature';
  }

  const enchantMatch = oracle.match(/^Enchant\s+([^\n.(]+)/im);
  if (enchantMatch) {
    const desc = enchantMatch[1].trim().toLowerCase();
    if (/\b(?:player|opponent)\b/.test(desc) && !/\ban\s+opponent\s+controls\b/.test(desc)) return 'player';
    if (/\bnonland\s+permanent\b/.test(desc)) return 'nonland_permanent';
    if (/\bcreature\b/.test(desc) && /\bland\b/.test(desc) && /\bplaneswalker\b/.test(desc)) {
      return 'creature_land_or_planeswalker';
    }
    if (/\bcreature\b/.test(desc) && /\bplaneswalker\b/.test(desc)) {
      return 'creature_or_planeswalker';
    }
    if (/\bartifact\b/.test(desc) && /\benchantment\b/.test(desc)) {
      return 'artifact_or_enchantment';
    }
    if (/\bcreature\b/.test(desc)) {
      if (/\byou\s+control\b/.test(desc)) return 'own_creature';
      if (/\ban\s+opponent\s+controls\b|\byou\s+don't\s+control\b/.test(desc)) return 'opponent_creature';
      return 'creature';
    }
    if (/\bforest\b/.test(desc)) return 'forest';
    if (/\bland\b|\bisland\b|\bplains\b|\bswamp\b|\bmountain\b/.test(desc)) {
      return /\byou\s+control\b/.test(desc) ? 'own_land' : 'land';
    }
    if (/\bartifact\b/.test(desc)) return 'artifact';
    if (/\benchantment\b/.test(desc)) return 'enchantment';
    if (/\bpermanent\b/.test(desc)) {
      return /\byou\s+control\b/.test(desc) ? 'own_permanent' : 'permanent';
    }
  }

  // Fallback for Aura/Curse cards whose oracle text omits an explicit "Enchant ..." header
  if (card.typeLine.toLowerCase().includes('curse') || /\benchanted\s+player\b/i.test(oracle)) {
    return 'player';
  }
  if (/\benchanted\s+land\b/i.test(oracle)) return 'land';
  if (/\benchanted\s+artifact\b/i.test(oracle)) return 'artifact';
  if (/\benchanted\s+permanent\b/i.test(oracle)) return 'permanent';
  return 'creature';
}

/**
 * Card-aware cast-time target requirement resolver: checks Aura/Curse `Enchant ...` rules (CR 303.4a),
 * stack-targeting spells like Reprieve & Wash Away, and compiled effects.
 */
export function getRequiredTargetKindForCard(
  card: CardData,
  effects: CompiledCardEffect[],
  includeTriggered = false,
  includeActivated = false
): RequiredTargetKind | null {
  if (!includeTriggered && !includeActivated && isAura(card)) {
    return getAuraRequiredTargetKind(card);
  }
  const fromEffects = getRequiredTargetKind(effects, includeTriggered, includeActivated);
  if (fromEffects) return fromEffects;

  // Fallback for Instant/Sorcery stack-targeting spells whose oracle uses Cleave brackets or special clauses
  // (e.g. Wash Away: "Counter target spell [that wasn't cast from its owner's hand].", Reprieve: "Return target spell...")
  if (!includeTriggered && !includeActivated && (isInstant(card) || isSorcery(card))) {
    const nameLower = card.name.trim().toLowerCase();
    const oracle = card.oracleText ?? '';
    if (nameLower === 'wash away' || nameLower === 'reprieve') {
      return 'spell';
    }
    if (
      /^(?:cleave\s+\{[^}]+\}(?:\{[^}]+\})*\s*\n)?(?:counter|return|exile)\s+target\s+noncreature\s+spell\b/im.test(
        oracle
      )
    ) {
      return 'noncreature_spell';
    }
    if (
      /^(?:cleave\s+\{[^}]+\}(?:\{[^}]+\})*\s*\n)?(?:counter|return|exile)\s+target\s+(?:instant\s+or\s+sorcery\s+)?spell\b/im.test(
        oracle
      ) &&
      !/target\s+spell\s+or\s+(?:nonland\s+)?permanent/i.test(oracle)
    ) {
      return 'spell';
    }
  }
  return null;
}

/** Check whether a compiled spell/ability requires a target before casting/activating. */
export function getRequiredTargetKind(
  effects: CompiledCardEffect[],
  includeTriggered = false,
  includeActivated = false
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
      !(includeActivated && eff.timing === 'activated') &&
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
