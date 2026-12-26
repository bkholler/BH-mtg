import type {
  CardData,
  CardInstance,
  CardLastKnownInfo,
  GameLogCategory,
  GameState,
  ManaColor,
  PlayerState,
  StackItem,
  TurnStats,
  ZoneType,
} from '@/types';
import {
  boardMayHaveAbilityRemoval,
  createTokenCardInstance,
  getActiveFaceLoyalty,
  getActiveFaceOracleText,
  getActiveFaceTypeLine,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasActiveLayerEffects,
  hasActiveSbaRelevantLayerEffects,
  hasKeyword,
  isActiveAura,
  isActiveCreature,
  isActiveLand,
  isActiveLegendary,
  isActivePlaneswalker,
  isArtifact,
  isCreature,
  isEnchantment,
  isLand,
  isLegendary,
  isPermanentCard,
  isPlaneswalker,
  parseStatNumber,
} from './cardUtils';
import { evaluateContinuousEffects, type ComputedCardCharacteristics } from './layers';
import {
  applyCounterReplacements,
  applyDamageReplacements,
  applyLifeChangeReplacements,
  applyTokenReplacements,
  applyZoneChangeReplacements,
  isPhasedOut,
} from './replacements';
import { nextInt, shuffleArray } from './rng';

export interface MoveCardOptions {
  toOwnerId?: string;
  position?: 'top' | 'bottom' | number;
  tapped?: boolean;
  faceDown?: boolean;
  skipCommanderReplacement?: boolean;
  /** True only for explicit Tabletop Assist overrides (allows overriding owner-zone rules if requested). */
  isManualOverride?: boolean;
  /** Preserve counters across zone changes (e.g. Skullbriar, manual override). */
  keepCounters?: boolean;
  /** Set explicit DFC/MDFC active face index during move (e.g. playing MDFC back face). */
  activeFaceIndex?: number;
  /** Explicit private viewer list when entering a zone face-down. */
  visibleToPlayerIds?: string[];
  /** Explicit known-card viewers when entering `hand` or `library` (e.g. `['all']` on revealed tutors). */
  revealTo?: string[];
  /** Optional pre-captured CR 608.2h LKI snapshot (used for simultaneous SBA deaths so anthems/lords still apply). */
  precomputedLki?: CardLastKnownInfo;
  /** Optional pre-captured CR 608.2h Layer-6 abilitiesRemoved flag for simultaneous SBA deaths. */
  precomputedAbilitiesRemoved?: boolean;
  /** Optional precomputed battlefield layer map to avoid O(N^2) re-evaluation during mass moves/elimination. */
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null;
  /** Skip CR 608.2h LKI capture when leaving battlefield (e.g. CR 800.4a player elimination cleanup). */
  skipLki?: boolean;
  /** X value paid when casting a permanent spell (CR 614.1c enters-with-X-counters replacement). */
  xValue?: number;
  /** Exact total mana spent when casting a permanent spell (e.g. Verazol, the Split Current). */
  manaSpent?: number;
  /** Exact number of distinct colors of mana spent when casting a permanent spell (Sunburst). */
  colorsSpent?: number;
  /** True when cast via Escape (e.g. Polukranos, Unchained). */
  escaped?: boolean;
  events?: string[];
  /** Shared batch key set across simultaneous multi-card graveyard leaves (e.g. Endurance, Scavenger Grounds). */
  batchedGyLeaveKeys?: Set<string>;
  onDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void;
  onEnteredBattlefield?: (instanceId: string) => void;
}

/** Hooks registered by `effects.ts` to avoid ESM cycle between `sba.ts` <-> `effects.ts`. */
export interface ZoneTriggerHooks {
  onTokenCreated?: (
    state: GameState,
    tokenInstanceId: string,
    controllerId: string,
    events: string[]
  ) => void;
  onLeftBattlefield?: (
    state: GameState,
    instanceId: string,
    previousControllerId: string,
    events: string[],
    previousActiveFaceIndex?: number
  ) => void;
  onSacrificed?: (
    state: GameState,
    instanceId: string,
    controllerId: string,
    events: string[]
  ) => void;
  onSimultaneousBatchDied?: (
    state: GameState,
    diedBatch: Array<{
      instanceId: string;
      controllerId: string;
      abilitiesRemoved?: boolean;
      previousActiveFaceIndex?: number;
    }>,
    preDeathObservers: Array<{ instanceId: string; controllerId: string; activeFaceIndex?: number }>,
    events: string[]
  ) => void;
  /** Fallback dies hook fired when a permanent moves battlefield -> graveyard without an explicit `options.onDied`. */
  onDiedDefault?: (
    state: GameState,
    instanceId: string,
    previousControllerId: string,
    events: string[],
    previousActiveFaceIndex?: number
  ) => void;
  /** Hook fired when a card leaves a player's graveyard for another zone (e.g. Insidious Roots, Teval's Judgment). */
  onLeftGraveyard?: (
    state: GameState,
    instanceId: string,
    ownerId: string,
    events: string[],
    batchedGyLeaveKeys?: Set<string>
  ) => void;
  /** Hook fired when a card is put into exile from a player's library or graveyard (e.g. Laelia, the Blade Reforged). */
  onExiledFromLibOrGy?: (
    state: GameState,
    ownerId: string,
    fromZone: ZoneType,
    events: string[],
    batchedKeys?: Set<string>
  ) => void;
  /** Hook fired when a permanent returns to the battlefield via internal zone cleanup (e.g. Sheltered by Ghosts LTB). */
  onEnteredBattlefield?: (
    state: GameState,
    instanceId: string,
    controllerId: string,
    events: string[]
  ) => void;
  /** Hook fired when a non-token card enters a graveyard from anywhere (Profane Memento, Tamiyo emblem). */
  onEnteredGraveyard?: (
    state: GameState,
    instanceId: string,
    ownerId: string,
    events: string[]
  ) => void;
}

const deletedTokenSnapshotsByState = new WeakMap<GameState, Map<string, CardData>>();

/** Retrieve the LKI `CardData` of a token deleted during the current state mutation (CR 603.10a). */
export function getDeletedTokenCardSnapshot(state: GameState, instanceId: string): CardData | undefined {
  return deletedTokenSnapshotsByState.get(state)?.get(instanceId);
}

let zoneTriggerHooks: ZoneTriggerHooks | null = null;

export function registerZoneTriggerHooks(hooks: ZoneTriggerHooks): void {
  zoneTriggerHooks = hooks;
}

/**
 * Pure tag helpers stored inside `card.notes` so internal engine flags NEVER pollute `card.counters`
 * (preventing Proliferate / Doubling Season corruption!).
 */
const TAG_SEP = ' | ';

export function getInternalTagValue(card: CardInstance, key: string): string | null {
  const notes = card.notes;
  if (!notes || notes.indexOf(key) === -1) return null;
  const prefix = `__${key}:`;
  let searchFrom = 0;
  while (searchFrom < notes.length) {
    const idx = notes.indexOf(prefix, searchFrom);
    if (idx === -1) return null;
    // Ensure match begins strictly at start of string or right after exact `TAG_SEP` (' | ')
    const atBoundary =
      idx === 0 || (idx >= TAG_SEP.length && notes.slice(idx - TAG_SEP.length, idx) === TAG_SEP);
    if (atBoundary) {
      const start = idx + prefix.length;
      const end = notes.indexOf(TAG_SEP, start);
      return (end === -1 ? notes.slice(start) : notes.slice(start, end)).trim();
    }
    searchFrom = idx + 1;
  }
  return null;
}

export function hasInternalTag(card: CardInstance, key: string): boolean {
  return getInternalTagValue(card, key) !== null;
}

export function setInternalTag(card: CardInstance, key: string, value: string): void {
  removeInternalTag(card, key);
  const tag = `__${key}:${value}`;
  card.notes = card.notes ? `${card.notes}${TAG_SEP}${tag}` : tag;
}

export function removeInternalTag(card: CardInstance, key: string): void {
  if (!card.notes) return;
  const prefix = `__${key}:`;
  const kept = card.notes
    .split(TAG_SEP)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith(prefix));
  card.notes = kept.length > 0 ? kept.join(TAG_SEP) : undefined;
}

export function removeInternalTagsByPrefix(card: CardInstance, keyPrefix: string): void {
  if (!card.notes) return;
  const prefix = `__${keyPrefix}`;
  const kept = card.notes
    .split(TAG_SEP)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith(prefix));
  card.notes = kept.length > 0 ? kept.join(TAG_SEP) : undefined;
}

function getGameTurnAnchorCard(state: GameState): CardInstance | undefined {
  for (const p of state.players) {
    const a = getStablePlayerTagAnchor(state, p.id);
    if (a) return a;
  }
  let best: CardInstance | undefined;
  let bestId = '';
  for (const id in state.cards) {
    const c = state.cards[id];
    if (!c || c.isToken) continue;
    if (!best || id < bestId) {
      best = c;
      bestId = id;
    }
  }
  return best;
}

/** Record that a nonland permanent left the battlefield this turn (for Void / Decode Transmissions). */
export function recordNonlandLeftThisTurn(state: GameState): void {
  const anchor = getGameTurnAnchorCard(state);
  if (anchor) {
    setInternalTag(anchor, `nonland_left_t${state.turnNumber}`, '1');
  }
}

/** Record that a card was put into exile this turn (for Ashiok, Wicked Manipulator Nightmare tokens). */
export function recordCardExiledThisTurn(state: GameState): void {
  const anchor = getGameTurnAnchorCard(state);
  if (anchor) {
    setInternalTag(anchor, `card_exiled_t${state.turnNumber}`, '1');
  }
}

/** Check whether any card was put into exile this turn. */
export function hasCardBeenExiledThisTurn(state: GameState): boolean {
  const anchor = getGameTurnAnchorCard(state);
  return Boolean(anchor && getInternalTagValue(anchor, `card_exiled_t${state.turnNumber}`) === '1');
}

/** Check whether a creature has an active Umbra Armor / Totem Armor Aura attached and apply CR 702.89a destruction replacement. */
export function tryApplyUmbraArmor(
  state: GameState,
  targetInstanceId: string,
  events: string[],
  onDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void,
  precomputedLayerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  const target = state.cards[targetInstanceId];
  if (!target || target.zone !== 'battlefield' || isPhasedOut(target)) return false;
  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const hasOwnUmbraMystic = state.zones.battlefield.some((mid) => {
    const m = state.cards[mid];
    if (!m || m.faceDown || isPhasedOut(m) || m.controllerId !== target.controllerId) return false;
    if (layerMap?.[mid]?.abilitiesRemoved) return false;
    return (layerMap?.[mid]?.activeName ?? m.card.name).trim().toLowerCase() === 'umbra mystic';
  });
  for (const bfId of state.zones.battlefield) {
    const aura = state.cards[bfId];
    if (!aura || aura.faceDown || isPhasedOut(aura) || aura.attachedTo !== targetInstanceId) continue;
    if (!isActiveAura(aura)) continue;
    const effAuraKws = getEffectiveKeywords(state, bfId, layerMap);
    const auraOracle = getActiveFaceOracleText(aura).toLowerCase();
    const hasOwnUmbra =
      !layerMap?.[bfId]?.abilitiesRemoved &&
      (hasKeyword(aura.card.keywords ?? [], 'umbra armor') ||
        hasKeyword(aura.card.keywords ?? [], 'totem armor') ||
        /\b(?:umbra|totem)\s+armor\b/.test(auraOracle));
    const hasUmbra =
      hasOwnUmbra ||
      hasKeyword(effAuraKws, 'umbra armor') ||
      (hasOwnUmbraMystic && !layerMap?.[bfId]?.abilitiesRemoved);
    if (!hasUmbra) continue;
    target.damageMarked = 0;
    removeInternalTag(target, 'deathtouch_damaged');
    // CR 702.89a + CR 702.12b: If the Umbra Armor Aura itself has Indestructible, it STILL replaces
    // destroying the host and removes all damage from the host, while the indestructible Aura stays on the battlefield!
    const auraIndestructible = hasKeyword(getEffectiveKeywords(state, bfId, layerMap), 'indestructible');
    const msg = auraIndestructible
      ? `Umbra armor: ${aura.card.name} is indestructible and remains on the battlefield while saving ${target.card.name} (all damage removed).`
      : `Umbra armor: ${aura.card.name} is destroyed instead of ${target.card.name} (all damage removed).`;
    events.push(msg);
    appendLog(state, 'zone', msg, {
      actorPlayerId: aura.controllerId,
      cardName: aura.card.name,
      instanceId: bfId,
    });
    if (!auraIndestructible) {
      moveCardToZone(state, bfId, 'graveyard', { events, onDied });
    }
    return true;
  }
  return false;
}

/**
 * Pay `amount` life for `playerId`, applying Ashiok, Wicked Manipulator's replacement effect
 * ("If you would pay life while your library has at least that many cards in it, exile that many
 * cards from the top of your library instead.") and Platinum Emperion's life-change prohibition.
 */
export function canPayLifeWithAshiok(
  state: GameState,
  playerId: string,
  amount: number,
  precomputedLayerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  const player = state.players.find((p) => p.id === playerId && !p.eliminated);
  if (!player) return false;
  if (amount <= 0) return true;
  if (applyLifeChangeReplacements(state, playerId, -amount).blocked) return false;
  if (player.life >= amount) return true;
  const layerMap =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  const hasAshiok = state.zones.battlefield.some((bfId) => {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) return false;
    if (layerMap?.[bfId]?.abilitiesRemoved) return false;
    return (layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'ashiok, wicked manipulator';
  });
  return hasAshiok && (state.zones.libraries[playerId]?.length ?? 0) >= amount;
}

export function payLifeWithAshiokReplacement(
  state: GameState,
  playerId: string,
  amount: number,
  events: string[]
): { paid: boolean; exiledInstead: number } {
  const player = state.players.find((p) => p.id === playerId && !p.eliminated);
  if (!player) return { paid: false, exiledInstead: 0 };
  if (amount <= 0) return { paid: true, exiledInstead: 0 };

  // CR 119.4: A player whose life total can't change (Platinum Emperion / Teferi's Protection) cannot pay life > 0,
  // so there is no life-payment event for Ashiok, Wicked Manipulator to replace!
  const lifeRep = applyLifeChangeReplacements(state, playerId, -amount);
  if (lifeRep.blocked) return { paid: false, exiledInstead: 0 };

  const layerMap =
    hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;
  const hasAshiok = state.zones.battlefield.some((bfId) => {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== playerId) return false;
    if (layerMap?.[bfId]?.abilitiesRemoved) return false;
    return (layerMap?.[bfId]?.activeName ?? p.card.name).trim().toLowerCase() === 'ashiok, wicked manipulator';
  });
  const lib = state.zones.libraries[playerId] ?? [];
  if (hasAshiok && lib.length >= amount) {
    for (let i = 0; i < amount; i++) {
      const topId = state.zones.libraries[playerId]?.[0];
      if (!topId) break;
      moveCardToZone(state, topId, 'exile', { events });
    }
    const msg = `Ashiok, Wicked Manipulator replaces paying ${amount} life: ${player.name} exiles the top ${amount} card(s) of their library.`;
    events.push(msg);
    appendLog(state, 'zone', msg, { actorPlayerId: playerId, cardName: 'Ashiok, Wicked Manipulator' });
    return { paid: true, exiledInstead: amount };
  }

  if (player.life < amount) return { paid: false, exiledInstead: 0 };
  player.life += lifeRep.finalDelta;
  recordTurnLifeChange(state, playerId, lifeRep.finalDelta);
  return { paid: true, exiledInstead: 0 };
}

/** Check whether any nonland permanent left the battlefield this turn. */
export function hasNonlandLeftThisTurn(state: GameState): boolean {
  const anchor = getGameTurnAnchorCard(state);
  if (anchor && getInternalTagValue(anchor, `nonland_left_t${state.turnNumber}`) === '1') {
    return true;
  }
  return (state.turnStats?.creaturesDiedThisTurn ?? 0) > 0;
}

const ETB_WORD_NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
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
  eleven: 11,
  twelve: 12,
};

function parseEtbWordCount(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  return ETB_WORD_NUMBERS[s] ?? null;
}

/**
 * CR 614.1c: Apply "enters with N / X / dynamic counters" AND "as ~ enters" CDA replacement effects
 * BEFORE State-Based Actions run so 0/0 Hydras, Modular/Graft/Ravenous/Devour creatures, dynamic-loyalty
 * Planeswalkers (Jeska, Nissa, Dakkon), and as-it-enters CDAs (Ixidron, Corrupted Shapeshifter, Sewer Nemesis,
 * Chameleon Spirit, Vedalken Squirrel-Whacker) enter with their true counters & choices cleanly!
 */
function applyEntersWithCountersAndAsEntersReplacements(
  state: GameState,
  instanceId: string,
  options: MoveCardOptions,
  fromZone?: ZoneType
): void {
  if (options.isManualOverride || state.settings.rulesMode === 'full_manual') return;
  const card = state.cards[instanceId];
  if (!card || card.zone !== 'battlefield' || card.faceDown) return;

  const isMultiFace = Boolean(
    card.card.cardFaces && card.card.cardFaces.length > 0 && card.card.layout !== 'split'
  );
  const activeFaceIdx = card.activeFaceIndex ?? 0;
  const face = isMultiFace
    ? (card.card.cardFaces![activeFaceIdx] ?? card.card.cardFaces![0])
    : card.card;
  const rawOracle = isMultiFace
    ? (face.oracleText ?? '')
    : (face.oracleText ?? card.card.oracleText ?? '');
  const cleanOracle = rawOracle.replace(/\([^)]*\)/g, '');
  const singleFaceKwsLower = isMultiFace ? [] : (card.card.keywords ?? []).map((k) => k.toLowerCase());
  const nameLow = face.name.trim().toLowerCase();
  const xVal = Math.max(0, options.xValue ?? 0);
  const controllerId = card.controllerId;

  const addEtbCounters = (counterType: string, rawAmount: number): void => {
    if (rawAmount <= 0) return;
    const rep = applyCounterReplacements(state, instanceId, counterType, rawAmount, 'etb', {
      actingPlayerId: controllerId,
    });
    if (rep.finalAmount > 0) {
      card.counters[counterType] = (card.counters[counterType] ?? 0) + rep.finalAmount;
    }
  };

  // Intrinsic CR 306.5b Planeswalker printed `X` starting loyalty (e.g. Nissa, Steward of Elements)
  // is a game rule, NOT a card ability — it applies even if continuous effects remove abilities (CR 614.12)!
  if (isActivePlaneswalker(card) && !(card.counters['loyalty'] > 0)) {
    const rawLoy = (getActiveFaceLoyalty(card) ?? '').trim();
    if (rawLoy.toUpperCase() === 'X') {
      addEtbCounters('loyalty', xVal);
    }
  }

  // CR 614.12: Look ahead to how this permanent will exist on the battlefield under continuous effects
  // already in play (e.g. Humility, Dress Down, Overwhelming Splendor). If its abilities are removed,
  // NONE of its card-ability enters-with-counters or as-it-enters replacements apply!
  let cachedLayerMap: ReturnType<typeof evaluateContinuousEffects> | null = null;
  if (boardMayHaveAbilityRemoval(state)) {
    cachedLayerMap = evaluateContinuousEffects(state, { battlefieldOnly: true });
    if (cachedLayerMap[instanceId]?.abilitiesRemoved) {
      return;
    }
  }
  const getLayerMap = (): ReturnType<typeof evaluateContinuousEffects> | null => {
    if (cachedLayerMap) return cachedLayerMap;
    if (hasActiveLayerEffects(state)) {
      cachedLayerMap = evaluateContinuousEffects(state, { battlefieldOnly: true });
    }
    return cachedLayerMap;
  };

  // 1. As-it-enters CDA replacements (Ixidron, Corrupted Shapeshifter, Sewer Nemesis, Chameleon Spirit, Vedalken Squirrel-Whacker)
  if (nameLow === 'ixidron' || /as\s+.+?\s+enters,\s*turn\s+all\s+other\s+nontoken\s+creatures\s+face\s+down/i.test(cleanOracle)) {
    for (const bfId of state.zones.battlefield) {
      if (bfId === instanceId) continue;
      const other = state.cards[bfId];
      if (!other || isPhasedOut(other) || other.isToken || other.faceDown) continue;
      if (isActiveCreature(other, state.turnNumber)) {
        other.faceDown = true;
      }
    }
  } else if (nameLow === 'corrupted shapeshifter') {
    setInternalTag(card, 'corrupted_shape', '3/3:Flying');
  } else if (
    nameLow === 'sewer nemesis' ||
    nameLow === 'black vise' ||
    /as\s+.+?\s+enters(?:\s+the\s+battlefield)?,\s*choose\s+(?:a\s+player|an\s+opponent)/i.test(cleanOracle)
  ) {
    const oppOnly = nameLow === 'black vise' || /choose\s+an\s+opponent/i.test(cleanOracle);
    const scoreByHand =
      nameLow === 'black vise' || /\bcards?\s+in\s+(?:their|that\s+player['’]s)\s+hand\b/i.test(cleanOracle);
    let bestPid = oppOnly
      ? (state.players.find((p) => p.id !== controllerId && !p.eliminated)?.id ?? controllerId)
      : controllerId;
    let bestScore = -1;
    for (const p of state.players) {
      if (p.eliminated) continue;
      if (oppOnly && p.id === controllerId) continue;
      const metric = scoreByHand
        ? (state.zones.hands[p.id]?.length ?? 0)
        : (state.zones.graveyards[p.id]?.length ?? 0);
      if (metric > bestScore) {
        bestScore = metric;
        bestPid = p.id;
      }
    }
    setInternalTag(card, 'chosen_player', bestPid);
  } else if (nameLow === 'chameleon spirit') {
    const colorOrder: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
    const lm = getLayerMap();
    let bestCol: ManaColor = 'G';
    let bestCnt = -1;
    for (const col of colorOrder) {
      let cnt = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (!perm || perm.faceDown || isPhasedOut(perm) || perm.controllerId === controllerId) continue;
        const permColors = lm?.[bfId]?.colors ?? perm.card.colors;
        if (permColors.includes(col)) cnt++;
      }
      if (cnt > bestCnt) {
        bestCnt = cnt;
        bestCol = col;
      }
    }
    setInternalTag(card, 'chosen_color', bestCol);
  } else if (nameLow === 'utopia sprawl' && !getInternalTagValue(card, 'chosen_color')) {
    // Choose the controller's most-represented color across commanders & hand (defaulting to G if mono-green)
    const colorOrder: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
    const scores: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const ctrlPlayer = state.players.find((p) => p.id === controllerId);
    for (const cid of ctrlPlayer?.commanders ?? []) {
      const cmd = state.cards[cid];
      if (!cmd) continue;
      for (const col of cmd.card.colorIdentity) {
        if (col !== 'C') scores[col] += 3;
      }
    }
    for (const hid of state.zones.hands[controllerId] ?? []) {
      const hc = state.cards[hid];
      if (!hc) continue;
      for (const col of hc.card.colors) {
        if (col !== 'C') scores[col] += 1;
      }
    }
    // Prefer a non-green color if controller plays multicolor, otherwise Green
    let bestCol: ManaColor = 'G';
    let bestScore = 0;
    for (const col of colorOrder) {
      if (col === 'G') continue;
      if (scores[col] > bestScore) {
        bestScore = scores[col];
        bestCol = col;
      }
    }
    setInternalTag(card, 'chosen_color', bestCol);
  } else if (nameLow === 'vedalken squirrel-whacker') {
    const step1 = nextInt(state.rngSeed, 6);
    const step2 = nextInt(step1.nextSeed, 6);
    state.rngSeed = step2.nextSeed;
    setInternalTag(card, 'whacker_p', String(step1.value + 1));
    setInternalTag(card, 'whacker_t', String(step2.value + 1));
  }

  // CR 614.1c: "As <this> enters, choose a creature type / basic land type / color" (Kindred Discovery,
  // Vanquisher's Banner, Reflections of Littjara, Door of Destinies, Patchwork Banner, Multiversal Passage, Caged Sun, etc.)
  const CHOOSE_CREATURE_TYPE_NAMES = new Set([
    'kindred discovery',
    "vanquisher's banner",
    'reflections of littjara',
    'door of destinies',
    'patchwork banner',
    "herald's horn",
    "urza's incubator",
    'morophon, the boundless',
    'realmwalker',
    'adaptive automaton',
    'chronicle of victory',
    'banner of kinship',
    'bloodline pretender',
    'lifecraft engine',
    'three tree city',
    'cavern of souls',
  ]);
  if (
    !getInternalTagValue(card, 'chosen_type') &&
    (CHOOSE_CREATURE_TYPE_NAMES.has(nameLow) ||
      /as\s+[^.\n]+\benters(?:\s+the\s+battlefield)?,\s*choose\s+a\s+creature\s+type/i.test(cleanOracle))
  ) {
    const NON_CREA_SUBS = new Set([
      'plains', 'island', 'swamp', 'mountain', 'forest', 'desert', 'gate', 'cave', 'locus', 'sphere', 'town', 'urza',
      'aura', 'equipment', 'vehicle', 'treasure', 'clue', 'food', 'blood', 'map', 'powerstone', 'saga', 'class', 'shrine',
      'curse', 'role', 'room', 'background', 'shard', 'junk', 'gold', 'incubator', 'adventure', 'arcane', 'lesson', 'trap',
    ]);
    const tallySubs = (ids: string[], ownOnly: boolean): Map<string, number> => {
      const counts = new Map<string, number>();
      for (const id of ids) {
        const inst = state.cards[id];
        if (!inst || inst.instanceId === instanceId) continue;
        if (ownOnly && inst.controllerId !== controllerId) continue;
        const tl = getActiveFaceTypeLine(inst).split('//')[0];
        if (!tl.toLowerCase().includes('creature')) continue;
        const dash = tl.indexOf('—');
        if (dash === -1) continue;
        for (const rawSub of tl.slice(dash + 1).trim().split(/\s+/)) {
          const s = rawSub.trim();
          if (!s || NON_CREA_SUBS.has(s.toLowerCase())) continue;
          counts.set(s, (counts.get(s) ?? 0) + 1);
        }
      }
      return counts;
    };
    const pickBest = (m: Map<string, number>): string | null => {
      let best: string | null = null;
      let bestN = 0;
      for (const [sub, cnt] of m) {
        if (cnt > bestN || (cnt === bestN && best !== null && sub < best)) {
          best = sub;
          bestN = cnt;
        }
      }
      return best;
    };
    const chosenTribe =
      pickBest(tallySubs(state.zones.battlefield, true)) ??
      pickBest(tallySubs(state.zones.hands[controllerId] ?? [], false)) ??
      pickBest(tallySubs(state.zones.libraries[controllerId] ?? [], false)) ??
      'Human';
    setInternalTag(card, 'chosen_type', chosenTribe);
  }
  // Banner of Kinship: Enters with a fellowship counter for each creature you control of the chosen type
  if (nameLow === 'banner of kinship') {
    const chosenTribeLow = (getInternalTagValue(card, 'chosen_type') ?? '').trim().toLowerCase();
    if (chosenTribeLow) {
      const lm = getLayerMap();
      let matchingCount = 0;
      for (const bfId of state.zones.battlefield) {
        if (bfId === instanceId) continue;
        const c = state.cards[bfId];
        if (!c || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        const comp = lm?.[bfId];
        const isCrea = comp ? comp.isCreature : isActiveCreature(c, state.turnNumber);
        if (!isCrea) continue;
        const isMatch = comp
          ? comp.subtypes.some((s) => s.toLowerCase() === chosenTribeLow) ||
            comp.keywords.some((k) => k.toLowerCase() === 'changeling')
          : (!c.faceDown &&
              (getActiveFaceTypeLine(c).toLowerCase().includes(chosenTribeLow) ||
                hasKeyword(c.card.keywords ?? [], 'changeling')));
        if (isMatch) matchingCount++;
      }
      addEtbCounters('fellowship', matchingCount);
    }
  }
  // Traveler's Cloak: As this Aura enters, choose a land type (preferring opponents' most common basic land type)
  if (nameLow === "traveler's cloak" && !getInternalTagValue(card, 'chosen_land_type')) {
    const landSubs = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
    const lm = getLayerMap();
    const oppCounts = new Map<string, number>();
    for (const bfId of state.zones.battlefield) {
      const perm = state.cards[bfId];
      if (!perm || isPhasedOut(perm) || perm.controllerId === controllerId) continue;
      const comp = lm?.[bfId];
      const isLnd = comp ? comp.isLand : isActiveLand(perm);
      if (!isLnd) continue;
      const tlLow = (comp?.typeLine ?? getActiveFaceTypeLine(perm)).toLowerCase();
      for (const sub of landSubs) {
        if (tlLow.includes(sub.toLowerCase())) {
          oppCounts.set(sub, (oppCounts.get(sub) ?? 0) + 1);
        }
      }
    }
    let bestLand = 'Island';
    let bestN = 0;
    for (const sub of landSubs) {
      const n = oppCounts.get(sub) ?? 0;
      if (n > bestN) {
        bestN = n;
        bestLand = sub;
      }
    }
    setInternalTag(card, 'chosen_land_type', bestLand);
  }
  // Sower of Discord: As this creature enters, choose two players (prefer 2 living opponents, else opponent + controller)
  if (nameLow === 'sower of discord' && !getInternalTagValue(card, 'sower_players')) {
    const livingOpps = state.players.filter((p) => p.id !== controllerId && !p.eliminated);
    let chosenPair: string[] = [];
    if (livingOpps.length >= 2) {
      const sorted = [...livingOpps].sort((a, b) => b.life - a.life);
      chosenPair = [sorted[0].id, sorted[1].id];
    } else if (livingOpps.length === 1) {
      chosenPair = [livingOpps[0].id, controllerId];
    }
    if (chosenPair.length === 2) {
      setInternalTag(card, 'sower_players', chosenPair.join(','));
    }
  }
  // Primordial Hydra: Enters with X +1/+1 counters even when instantiated with minimal oracleText
  if (nameLow === 'primordial hydra' && xVal > 0 && !/\benters\s+(?:the\s+battlefield\s+)?with\s+x\s+\+1\/\+1\s+counters/i.test(cleanOracle)) {
    addEtbCounters('+1/+1', xVal);
  }
  // Pendant of Prosperity: Enters under the control of an opponent of your choice
  if (nameLow === 'pendant of prosperity') {
    const opp = state.players.find((p) => p.id !== controllerId && !p.eliminated);
    if (opp) {
      card.controllerId = opp.id;
      if (card.controllerId !== card.ownerId) {
        setInternalTag(card, 'entered_under_non_owner', '1');
      }
    }
  }
  // Spiked Corridor // Torture Pit: Unlock the cast door (CR 709.5)
  if (nameLow === 'spiked corridor // torture pit' || nameLow === 'spiked corridor' || nameLow === 'torture pit') {
    const doorKey = activeFaceIdx === 1 ? 'room_door_1' : 'room_door_0';
    setInternalTag(card, doorKey, '1');
  }
  // Cursed Mirror: As it enters, may become a copy of any creature on the battlefield until end of turn, except it has haste
  if (nameLow === 'cursed mirror' && !getInternalTagValue(card, 'cursed_mirror_copy_turn')) {
    const lm = getLayerMap();
    let bestTarget: CardInstance | null = null;
    let bestScore = -1;
    for (const bfId of state.zones.battlefield) {
      if (bfId === instanceId) continue;
      const cand = state.cards[bfId];
      if (!cand || isPhasedOut(cand)) continue;
      const comp = lm?.[bfId];
      const isCrea = comp ? comp.isCreature : isActiveCreature(cand, state.turnNumber);
      if (!isCrea) continue;
      const pt = getEffectivePowerToughness(state, bfId, lm);
      const score = (pt?.power ?? 0) * 2 + (pt?.toughness ?? 0) + (cand.card.cmc ?? 0) + 1;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = cand;
      }
    }
    if (bestTarget) {
      const comp = lm?.[bestTarget.instanceId];
      const targetFace =
        bestTarget.activeFaceIndex !== undefined && bestTarget.card.cardFaces?.[bestTarget.activeFaceIndex]
          ? bestTarget.card.cardFaces[bestTarget.activeFaceIndex]
          : bestTarget.card;
      const copyName = bestTarget.faceDown ? '' : (comp?.activeName ?? targetFace.name);
      const copyType = bestTarget.faceDown ? 'Creature' : (comp?.typeLine ?? targetFace.typeLine);
      const copyPow = bestTarget.faceDown
        ? '2'
        : String(comp?.basePower ?? parseStatNumber(targetFace.power ?? bestTarget.card.power));
      const copyTgh = bestTarget.faceDown
        ? '2'
        : String(comp?.baseToughness ?? parseStatNumber(targetFace.toughness ?? bestTarget.card.toughness));
      const copyCols = bestTarget.faceDown ? [] : (comp?.colors ?? bestTarget.card.colors);
      const baseKws = bestTarget.faceDown ? [] : (comp?.keywords ?? bestTarget.card.keywords ?? []);
      const kwsWithHaste = Array.from(new Set([...baseKws, 'Haste']));
      setInternalTag(card, 'cursed_mirror_copy_turn', String(state.turnNumber));
      setInternalTag(card, 'sakashima_copy_name', copyName);
      setInternalTag(card, 'sakashima_copy_type', copyType);
      setInternalTag(card, 'sakashima_copy_legendary', copyType.toLowerCase().includes('legendary') ? '1' : '0');
      setInternalTag(card, 'sakashima_copy_colors', copyCols.join(','));
      setInternalTag(card, 'sakashima_copy_kws', kwsWithHaste.join('|'));
      setInternalTag(card, 'sakashima_copy_pow', copyPow);
      setInternalTag(card, 'sakashima_copy_tgh', copyTgh);
    }
  }
  if (
    !getInternalTagValue(card, 'chosen_land_type') &&
    (nameLow === 'multiversal passage' ||
      /as\s+[^.\n]+\benters(?:\s+the\s+battlefield)?,\s*choose\s+a\s+basic\s+land\s+type/i.test(cleanOracle))
  ) {
    const colorToLand: Record<ManaColor, string> = {
      W: 'Plains',
      U: 'Island',
      B: 'Swamp',
      R: 'Mountain',
      G: 'Forest',
      C: 'Forest',
    };
    const ctrlPlayer = state.players.find((p) => p.id === controllerId);
    let chosenLand = 'Forest';
    for (const cid of ctrlPlayer?.commanders ?? []) {
      const cmdCol = state.cards[cid]?.card.colorIdentity.find((c) => c !== 'C');
      if (cmdCol) {
        chosenLand = colorToLand[cmdCol];
        break;
      }
    }
    setInternalTag(card, 'chosen_land_type', chosenLand);
  }
  if (
    !getInternalTagValue(card, 'chosen_color') &&
    (nameLow === 'caged sun' ||
      /as\s+[^.\n]+\benters(?:\s+the\s+battlefield)?,\s*choose\s+a\s+color\b/i.test(cleanOracle))
  ) {
    const ctrlPlayer = state.players.find((p) => p.id === controllerId);
    const colorWeights: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const basicToCol: Array<[string, ManaColor]> = [
      ['plains', 'W'],
      ['island', 'U'],
      ['swamp', 'B'],
      ['mountain', 'R'],
      ['forest', 'G'],
    ];
    for (const bfId of state.zones.battlefield) {
      const p = state.cards[bfId];
      if (!p || bfId === card.instanceId || isPhasedOut(p) || p.controllerId !== controllerId) continue;
      for (const col of p.card.colors) {
        if (col !== 'C') colorWeights[col] += 2;
      }
      const tlLow = p.card.typeLine.toLowerCase();
      for (const [bName, bCol] of basicToCol) {
        if (tlLow.includes(bName)) colorWeights[bCol] += 1;
      }
    }
    for (const cid of ctrlPlayer?.commanders ?? []) {
      for (const col of state.cards[cid]?.card.colorIdentity ?? []) {
        if (col !== 'C') colorWeights[col] += 3;
      }
    }
    let chosenCol: ManaColor = 'G';
    let bestWeight = 0;
    for (const col of ['W', 'U', 'B', 'R', 'G'] as ManaColor[]) {
      if (colorWeights[col] > bestWeight) {
        bestWeight = colorWeights[col];
        chosenCol = col;
      }
    }
    setInternalTag(card, 'chosen_color', chosenCol);
  }

  // 2. Dynamic Planeswalker ability-based starting loyalty (Jeska Thrice Reborn, Dakkon Shadow Slayer)
  if (isActivePlaneswalker(card) && !(card.counters['loyalty'] > 0)) {
    if (
      nameLow === 'jeska, thrice reborn' ||
      /enters\s+(?:the\s+battlefield\s+)?with\s+a\s+loyalty\s+counter\s+on\s+(?:him|her|it)\s+for\s+each\s+time\s+you've\s+cast\s+a\s+commander/i.test(
        cleanOracle
      )
    ) {
      const ctrl = state.players.find((p) => p.id === controllerId);
      const cmdCasts = ctrl
        ? Object.values(ctrl.commanderTax).reduce((s, tax) => s + Math.floor(tax / 2), 0)
        : 0;
      addEtbCounters('loyalty', cmdCasts);
    } else if (
      nameLow === 'dakkon, shadow slayer' ||
      /enters\s+(?:the\s+battlefield\s+)?with\s+a\s+number\s+of\s+loyalty\s+counters\s+on\s+(?:him|her|it)\s+equal\s+to\s+the\s+number\s+of\s+lands\s+you\s+control/i.test(
        cleanOracle
      )
    ) {
      let ownLands = 0;
      for (const bfId of state.zones.battlefield) {
        const perm = state.cards[bfId];
        if (perm && !isPhasedOut(perm) && perm.controllerId === controllerId && isActiveLand(perm)) {
          ownLands++;
        }
      }
      addEtbCounters('loyalty', ownLands);
    }
  }

  // Synthetic card fallback (when tests instantiate Hydroid Krasis or Dark Depths without oracleText)
  if (!cleanOracle && nameLow === 'hydroid krasis') {
    addEtbCounters('+1/+1', xVal);
    return;
  }
  if (!cleanOracle && nameLow === 'dark depths') {
    addEtbCounters('ice', 10);
    return;
  }
  // The Goose Mother (2/2) applies its X +1/+1 counters inside its scripted ETB handler (avoid double-counting!)
  if (nameLow === 'the goose mother') {
    return;
  }

  const lines = cleanOracle
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Match keyword abilities strictly on standalone keyword / comma-separated keyword lines
  // (NEVER matching sentences like "Creatures you control have riot." on Rhythm of the Wild or card names like Riot Piker!)
  const isKeywordListLine = (l: string): boolean =>
    !/[.:]/.test(l) &&
    !/\b(?:have|has|gain|gains|get|gets|enters?|when|whenever|if|unless|attacks?)\b/i.test(l);
  const hasStandaloneKeyword = (kw: string): boolean => {
    if (!cleanOracle) return singleFaceKwsLower.includes(kw);
    const re = new RegExp(`(?:^|,|—)\\s*${kw}(?:\\s*,|\\s*$)`, 'i');
    return lines.some((l) => isKeywordListLine(l) && re.test(l));
  };
  const matchStandaloneKeywordParam = (kw: string, paramPattern: string): RegExpMatchArray | null => {
    const re = new RegExp(`(?:^|,)\\s*${kw}\\s+(${paramPattern})(?:\\s*,|\\s*$)`, 'i');
    for (const l of lines) {
      if (!isKeywordListLine(l)) continue;
      const m = l.match(re);
      if (m) return m;
    }
    return null;
  };

  // 3. Keyword enters-with-counters (Modular N, Graft N, Ravenous, Sunburst, Riot, Devour)
  const modMatch = matchStandaloneKeywordParam('modular', '\\d+');
  if (modMatch) {
    addEtbCounters('+1/+1', parseInt(modMatch[1], 10));
  }
  const graftMatch = matchStandaloneKeywordParam('graft', '\\d+');
  if (graftMatch) {
    addEtbCounters('+1/+1', parseInt(graftMatch[1], 10));
  }
  if (hasStandaloneKeyword('ravenous')) {
    addEtbCounters('+1/+1', xVal);
  }
  if (hasStandaloneKeyword('sunburst')) {
    // CR 702.44a: Strictly uses the number of distinct COLORS of mana spent to cast it (0 if not cast or cast with colorless mana!)
    const tagColors = fromZone === 'stack' ? getInternalTagValue(card, 'cast_colors_spent') : null;
    const sunburstN =
      options.colorsSpent !== undefined
        ? Math.min(5, Math.max(0, options.colorsSpent))
        : tagColors !== null
          ? Math.min(5, Math.max(0, parseInt(tagColors, 10) || 0))
          : 0;
    if (sunburstN > 0) {
      addEtbCounters(isActiveCreature(card, state.turnNumber) ? '+1/+1' : 'charge', sunburstN);
    }
  }
  if (hasStandaloneKeyword('riot')) {
    addEtbCounters('+1/+1', 1);
  }
  const devourMatch = matchStandaloneKeywordParam('devour', 'x|\\d+');
  if (devourMatch) {
    const baseTgh = parseStatNumber(face.toughness ?? card.card.toughness);
    // CR 702.82a Devour N: sacrifice up to 1 non-commander fodder creature you control
    // (any smallest non-commander for 0/0 Devour creatures like Thromok, or tokens / cheap cmc<=2 fodder for non-0/0 like Mycoloth / Fell Beast of Mordor).
    const fodder = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter(
        (c): c is CardInstance =>
          Boolean(
            c &&
              c.instanceId !== instanceId &&
              !isPhasedOut(c) &&
              c.controllerId === controllerId &&
              !c.isCommander &&
              isActiveCreature(c, state.turnNumber) &&
              (baseTgh <= 0 || c.isToken || (c.card.cmc ?? 0) <= 2)
          )
      )
      .sort((a, b) => (a.isToken ? 0 : 1) - (b.isToken ? 0 : 1) || (a.card.cmc ?? 0) - (b.card.cmc ?? 0));
    if (fodder.length > 0) {
      const sac = fodder[0];
      moveCardToZone(state, sac.instanceId, 'graveyard', { events: options.events });
      zoneTriggerHooks?.onSacrificed?.(state, sac.instanceId, controllerId, options.events ?? []);
      const devoured = 1;
      const mult = devourMatch[1].toLowerCase() === 'x' ? devoured : parseInt(devourMatch[1], 10) || 1;
      addEtbCounters('+1/+1', devoured * mult);
    }
  }
  const vanishingMatch = matchStandaloneKeywordParam('vanishing', '\\d+');
  if (vanishingMatch) {
    addEtbCounters('time', parseInt(vanishingMatch[1], 10));
  }

  // 4. Clean Oracle "enters with ..." lines (strictly skipping triggered abilities, conditionals, activated abilities, and lord/other replacements!)
  for (const line of lines) {
    const lLow = line.toLowerCase();
    if (
      lLow.startsWith('when ') ||
      lLow.startsWith('whenever ') ||
      lLow.startsWith('at the beginning') ||
      lLow.startsWith('if ') ||
      lLow.startsWith('unless ') ||
      lLow.startsWith('you may ') ||
      line.includes(':')
    ) {
      continue;
    }

    // Mimeoplasm, Revered One: "As Mimeoplasm enters, exile up to X creature cards from your graveyard. It enters with three +1/+1 counters on it for each creature card exiled this way."
    if (
      /as\s+.+?\s+enters,\s*exile\s+up\s+to\s+x\s+creature\s+cards?\s+from\s+your\s+graveyard/i.test(line) &&
      /three\s+\+1\/\+1\s+counters/i.test(line)
    ) {
      if (xVal > 0) {
        const gy = [...(state.zones.graveyards[controllerId] ?? [])];
        let exiledCount = 0;
        for (const gid of gy) {
          if (exiledCount >= xVal) break;
          const gc = state.cards[gid];
          if (gc && isCreature(gc.card)) {
            moveCardToZone(state, gid, 'exile', { events: options.events });
            exiledCount++;
          }
        }
        addEtbCounters('+1/+1', exiledCount * 3);
      }
      continue;
    }

    if (!lLow.includes('enters') || !lLow.includes(' with ')) continue;

    // Exclude lord / non-self replacements ("Other creatures you control enter with...", "that artifact enters with...", etc.)
    if (
      /\b(?:that\s+(?:artifact|creature|land|enchantment|permanent|spell)|each\s+other|other(?:\s+[a-z]+){0,2}|creatures?\s+you\s+control|each\s+creature|artifacts?\s+you\s+control|lands?\s+you\s+control|a\s+creature\s+you\s+control|another\s+creature|noncreature\s+artifacts?)\s+enters?\b/i.test(
        line
      )
    ) {
      continue;
    }

    // Polukranos, Unchained: escapes with 12 instead of 6
    if (options.escaped && /escapes\s+with\s+(twelve|\d+)\s+\+1\/\+1\s+counters/i.test(line)) {
      const em = line.match(/escapes\s+with\s+(twelve|\d+)\s+\+1\/\+1\s+counters/i)!;
      const escN = parseEtbWordCount(em[1]) ?? 12;
      addEtbCounters('+1/+1', escN);
      continue;
    }

    // Ulasht, the Hate Seed: +1/+1 for each other red creature and +1/+1 for each other green creature
    if (
      /for\s+each\s+other\s+red\s+creature\s+you\s+control\s+and\s+a\s+\+1\/\+1\s+counter\s+on\s+it\s+for\s+each\s+other\s+green\s+creature\s+you\s+control/i.test(
        line
      )
    ) {
      const lm = getLayerMap();
      let total = 0;
      for (const bfId of state.zones.battlefield) {
        if (bfId === instanceId) continue;
        const c = state.cards[bfId];
        if (!c || c.faceDown || isPhasedOut(c) || c.controllerId !== controllerId || !isActiveCreature(c, state.turnNumber)) {
          continue;
        }
        const cols = lm?.[bfId]?.colors ?? c.card.colors;
        if (cols.includes('R')) total++;
        if (cols.includes('G')) total++;
      }
      addEtbCounters('+1/+1', total);
      continue;
    }

    // Unbreathing Horde: for each other Zombie you control and each Zombie card in your graveyard
    if (
      /for\s+each\s+other\s+zombie\s+you\s+control\s+and\s+each\s+zombie\s+card\s+in\s+your\s+graveyard/i.test(line)
    ) {
      const lm = getLayerMap();
      let total = 0;
      for (const bfId of state.zones.battlefield) {
        if (bfId === instanceId) continue;
        const c = state.cards[bfId];
        if (!c || c.faceDown || isPhasedOut(c) || c.controllerId !== controllerId) continue;
        const comp = lm?.[bfId];
        const isZombiePerm = comp
          ? comp.subtypes.some((s) => s.toLowerCase() === 'zombie') ||
            (comp.isCreature && comp.keywords.includes('Changeling'))
          : c.card.typeLine.toLowerCase().includes('zombie') ||
            (isActiveCreature(c, state.turnNumber) && hasKeyword(c.card.keywords, 'changeling'));
        if (isZombiePerm) {
          total++;
        }
      }
      for (const gid of state.zones.graveyards[controllerId] ?? []) {
        const gc = state.cards[gid];
        if (gc && (gc.card.typeLine.toLowerCase().includes('zombie') || hasKeyword(gc.card.keywords, 'changeling'))) {
          total++;
        }
      }
      addEtbCounters('+1/+1', total);
      continue;
    }

    // Verazol, the Split Current: for each mana spent to cast it (ONLY when entering from stack!)
    if (/for\s+each\s+mana\s+spent\s+to\s+cast\s+it/i.test(line)) {
      const tagSpent = fromZone === 'stack' ? getInternalTagValue(card, 'cast_mana_spent') : null;
      const spent =
        options.manaSpent !== undefined
          ? options.manaSpent
          : tagSpent !== null
            ? parseInt(tagSpent, 10) || 0
            : 0;
      addEtbCounters('+1/+1', spent);
      continue;
    }

    // Dynamic "with X <counterType> counters on it, where X is ..." OR "with a number of <counterType> counters on it equal to ..."
    const whereXMatch =
      line.match(
        /enters\s+(?:the\s+battlefield\s+)?(?:tapped\s+)?with\s+x\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+(?:it|him|her|this\b[^,.]*),?\s*where\s+x\s+is\s+(.+?)(?:\.|$)/i
      ) ??
      line.match(
        /enters\s+(?:the\s+battlefield\s+)?(?:tapped\s+)?with\s+a\s+number\s+of\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+(?:it|him|her|this\b[^,.]*)\s+equal\s+to\s+(.+?)(?:\.|$)/i
      );
    if (whereXMatch) {
      const cType = whereXMatch[1];
      if (cType.toLowerCase() === 'loyalty' && (card.counters['loyalty'] ?? 0) > 0) {
        continue;
      }
      const expr = whereXMatch[2].trim().toLowerCase();
      let dynVal = 0;
      if (expr.includes('total toughness of other creatures you control')) {
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const c = state.cards[bfId];
          if (!c || isPhasedOut(c) || c.controllerId !== controllerId || !isActiveCreature(c, state.turnNumber)) {
            continue;
          }
          dynVal += Math.max(0, getEffectivePowerToughness(state, bfId)?.toughness ?? 0);
        }
      } else if (expr.includes("total number of cards in all players' hands")) {
        for (const p of state.players) {
          if (!p.eliminated) dynVal += state.zones.hands[p.id]?.length ?? 0;
        }
      } else if (expr.includes('total life lost by your opponents this turn')) {
        for (const p of state.players) {
          if (p.id !== controllerId && !p.eliminated) {
            dynVal += Math.max(state.turnStats?.lifeLostByPlayer[p.id] ?? 0, p.lifeLostThisTurn ?? 0);
          }
        }
      } else if (expr.includes('one plus the number of other creatures you control')) {
        dynVal = 1;
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) {
            dynVal++;
          }
        }
      } else if (expr.includes('number of other creatures you control')) {
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) {
            dynVal++;
          }
        }
      } else if (expr.includes('number of creatures you control')) {
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) {
            dynVal++;
          }
        }
      } else if (expr.includes('number of creature cards in your graveyard')) {
        for (const gid of state.zones.graveyards[controllerId] ?? []) {
          if (state.cards[gid] && isCreature(state.cards[gid].card)) dynVal++;
        }
      } else if (expr.includes('number of lands you control')) {
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveLand(c)) dynVal++;
        }
      } else if (expr.includes('number of cards in your hand')) {
        dynVal = state.zones.hands[controllerId]?.length ?? 0;
      } else if (expr.includes('number of opponents')) {
        dynVal = state.players.filter((p) => p.id !== controllerId && !p.eliminated).length;
      }
      addEtbCounters(cType, dynVal);
      continue;
    }

    // Dynamic "with a/an <counterType> counter on it for each ..."
    const forEachMatch = line.match(
      /enters\s+(?:the\s+battlefield\s+)?(?:tapped\s+)?with\s+(?:a|an|one|two|three|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+(?:it|him|her|this\b[^,.]*)\s+for\s+each\s+(.+?)(?:\.|$)/i
    );
    if (forEachMatch) {
      const multMatch = line.match(/with\s+(a|an|one|two|three|\d+)\s+/i);
      const mult = multMatch ? (parseEtbWordCount(multMatch[1]) ?? 1) : 1;
      const cType = forEachMatch[1];
      const expr = forEachMatch[2].trim().toLowerCase();
      let cnt = 0;
      if (expr.includes('creature card in your graveyard')) {
        for (const gid of state.zones.graveyards[controllerId] ?? []) {
          if (state.cards[gid] && isCreature(state.cards[gid].card)) cnt++;
        }
      } else if (expr.includes('card in your graveyard')) {
        cnt = state.zones.graveyards[controllerId]?.length ?? 0;
      } else if (expr.includes('other creature you control')) {
        for (const bfId of state.zones.battlefield) {
          if (bfId === instanceId) continue;
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) cnt++;
        }
      } else if (expr.includes('creature you control')) {
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveCreature(c, state.turnNumber)) cnt++;
        }
      } else if (expr.includes('land you control')) {
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (c && !isPhasedOut(c) && c.controllerId === controllerId && isActiveLand(c)) cnt++;
        }
      } else if (expr.includes('artifact you control')) {
        const lm = getLayerMap();
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (!c || c.faceDown || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          if (lm?.[bfId] ? lm[bfId].isArtifact : isArtifact(c.card)) cnt++;
        }
      } else if (expr.includes('enchantment you control')) {
        const lm = getLayerMap();
        for (const bfId of state.zones.battlefield) {
          const c = state.cards[bfId];
          if (!c || c.faceDown || isPhasedOut(c) || c.controllerId !== controllerId) continue;
          if (lm?.[bfId] ? lm[bfId].isEnchantment : isEnchantment(c.card)) cnt++;
        }
      } else if (expr.includes('opponent')) {
        cnt = state.players.filter((p) => p.id !== controllerId && !p.eliminated).length;
      } else if (expr.includes('card in your hand')) {
        cnt = state.zones.hands[controllerId]?.length ?? 0;
      }
      addEtbCounters(cType, cnt * mult);
      continue;
    }

    // X / twice X counters ("This creature enters with X +1/+1 counters on it." + Apocalypse Hydra bonus)
    const xMatch = line.match(
      /enters\s+(?:the\s+battlefield\s+)?(?:tapped\s+)?with\s+(twice\s+x|x)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+(?:it|him|her|this\b)/i
    );
    if (xMatch && !/\bwhere\s+x\s+is\b/i.test(line)) {
      const cType = xMatch[2];
      let amount = xMatch[1].toLowerCase().startsWith('twice') ? xVal * 2 : xVal;
      if (
        /if\s+x\s+is\s+5\s+or\s+more,\s*it\s+enters\s+(?:the\s+battlefield\s+)?with\s+an\s+additional\s+x\s+\+1\/\+1\s+counters/i.test(line) &&
        xVal >= 5
      ) {
        amount += xVal;
      }
      addEtbCounters(cType, amount);
      continue;
    }

    // Fixed count counters ("This creature enters with four +1/+1 counters on it.", "enters tapped with three charge counters on it.")
    // Conditional clauses ("if you control an Elf", "if it's your turn", "if a creature died this turn", etc.) are evaluated strictly!
    const fixedMatch = line.match(
      /enters\s+(?:the\s+battlefield\s+)?(?:tapped\s+)?with\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\s+([+-]\d+\/[+-]\d+|[a-z]+)\s+counters?\s+on\s+(?:it|him|her|this\b)/i
    );
    if (fixedMatch && !/\bfor\s+each\b/i.test(line)) {
      const hasCondition = /\bif\b|\bunless\b|\bas\s+long\s+as\b|\bwas\s+kicked\b/i.test(line);
      let condMet = !hasCondition;
      if (hasCondition) {
        const ctrlMatch = line.match(/\bif\s+you\s+control\s+(?:another|an?)\s+([a-z][a-z\s-]{1,28}?)(?:\.|,|$)/i);
        if (ctrlMatch) {
          const wanted = ctrlMatch[1].trim().toLowerCase();
          const lm = getLayerMap();
          // CR 614.12: Replacement effects checking "if you control a(n)/another X" evaluate BEFORE the permanent enters (never self-count)!
          condMet = state.zones.battlefield.some((bfId) => {
            if (bfId === instanceId) return false;
            const other = state.cards[bfId];
            if (!other || other.faceDown || isPhasedOut(other) || other.controllerId !== controllerId) return false;
            const c = lm?.[bfId];
            if (wanted === 'creature') return c ? c.isCreature : isActiveCreature(other, state.turnNumber);
            if (wanted === 'artifact') return c ? c.isArtifact : isArtifact(other.card);
            if (wanted === 'enchantment') return c ? c.isEnchantment : isEnchantment(other.card);
            if (wanted === 'land') return c ? c.isLand : isActiveLand(other);
            if (wanted === 'planeswalker') return c ? c.isPlaneswalker : isActivePlaneswalker(other);
            const subs = c
              ? c.subtypes
              : (getActiveFaceTypeLine(other).split('—')[1] ?? '').trim().split(/\s+/).filter(Boolean);
            if (subs.some((s: string) => s.toLowerCase() === wanted)) return true;
            const NON_CREATURE_SUBTYPES = new Set([
              'plains', 'island', 'swamp', 'mountain', 'forest', 'desert', 'gate', 'cave', 'locus', 'sphere', 'town', 'urza',
              'aura', 'equipment', 'vehicle', 'treasure', 'clue', 'food', 'blood', 'map', 'powerstone', 'saga', 'class', 'shrine', 'curse', 'role', 'room',
            ]);
            if (NON_CREATURE_SUBTYPES.has(wanted)) return false;
            const kws = c ? c.keywords : other.card.keywords ?? [];
            const isCreaOther = c ? c.isCreature : isActiveCreature(other, state.turnNumber);
            return isCreaOther && kws.some((k: string) => k.toLowerCase() === 'changeling');
          });
        } else if (/\bif\s+it's\s+your\s+turn\b/i.test(line)) {
          condMet = state.players[state.activePlayerIndex]?.id === controllerId;
        } else if (/\bif\s+a\s+creature\s+died\s+this\s+turn\b/i.test(line)) {
          condMet = (state.creaturesDiedThisTurn ?? state.turnStats?.creaturesDiedThisTurn ?? 0) > 0;
        } else if (/\bif\s+you\s+gained\s+life\s+this\s+turn\b/i.test(line)) {
          condMet = (state.turnStats?.lifeGainedByPlayer?.[controllerId] ?? 0) > 0;
        }
      }
      if (condMet) {
        const n = parseEtbWordCount(fixedMatch[1]);
        if (n !== null && n > 0) {
          addEtbCounters(fixedMatch[2], n);
        }
      }
    }
  }
}

/** Return true if a permanent departed the battlefield with Layer-6 abilities removed (e.g. Humility / Dress Down). */
export function hadLkiAbilitiesRemoved(card: CardInstance | undefined): boolean {
  return Boolean(card && getInternalTagValue(card, 'lki_abilities_removed') === '1');
}

/** Create a fresh zeroed `TurnStats` snapshot. */
export function createEmptyTurnStats(): TurnStats {
  return {
    spellsCastThisTurn: 0,
    creaturesDiedThisTurn: 0,
    creaturesDiedByPlayer: {},
    lifeGainedByPlayer: {},
    lifeLostByPlayer: {},
    landsPlayedByPlayer: {},
  };
}

/** Lazily initialize `state.turnStats` on states created without it (backwards-compatible with saved snapshots). */
export function ensureTurnStats(state: GameState): TurnStats {
  if (!state.turnStats) {
    state.turnStats = {
      spellsCastThisTurn: state.players.reduce((sum, p) => sum + Math.max(0, p.cardsCastThisTurn ?? 0), 0),
      creaturesDiedThisTurn: 0,
      creaturesDiedByPlayer: {},
      lifeGainedByPlayer: {},
      lifeLostByPlayer: {},
      landsPlayedByPlayer: {},
    };
  }
  return state.turnStats;
}

/** Reset all per-turn counters cleanly at the start of every turn. */
export function resetTurnStats(state: GameState): void {
  state.turnStats = createEmptyTurnStats();
  state.creaturesDiedThisTurn = 0;
  for (const p of state.players) {
    p.cardsCastThisTurn = 0;
    p.castSpellIdsThisTurn = [];
    p.spellsCastThisTurn = 0;
    p.creaturesDiedThisTurn = 0;
    p.lifeGainedThisTurn = 0;
    p.lifeLostThisTurn = 0;
    p.landsPlayedThisTurn = 0;
  }
}

/** Increment Storm count (total spells cast this turn across all players) and per-player spell counters cleanly. */
export function recordTurnSpellCast(state: GameState, playerId: string): void {
  // Always ensure turnStats BEFORE mutating `cardsCastThisTurn` so legacy snapshots never double-count!
  const stats = ensureTurnStats(state);
  stats.spellsCastThisTurn += 1;
  const player = state.players.find((p) => p.id === playerId);
  if (player) {
    player.cardsCastThisTurn = (player.cardsCastThisTurn ?? 0) + 1;
    player.spellsCastThisTurn = player.cardsCastThisTurn;
  }
}

/**
 * Flush a queue of simultaneous triggered abilities onto `state.stack` in APNAP order.
 * Pauses with `state.pendingTriggerOrder` whenever a living, non-bot player who opted into
 * `manualTriggerOrdering === true` controls 2+ consecutive triggers in the queue.
 */
export function flushTriggerQueueAPNAP(
  state: GameState,
  queue: StackItem[],
  events: string[]
): void {
  if (queue.length === 0) return;

  let cursor = 0;
  while (cursor < queue.length) {
    const controllerId = queue[cursor].controllerId;
    let end = cursor + 1;
    while (end < queue.length && queue[end].controllerId === controllerId) {
      end += 1;
    }

    const batch = queue.slice(cursor, end);
    const remaining = queue.slice(end);
    const ctrl = state.players.find((p) => p.id === controllerId);

    if (!ctrl || ctrl.eliminated) {
      cursor = end;
      continue;
    }

    if (batch.length >= 2 && ctrl.manualTriggerOrdering && !ctrl.isBot) {
      state.pendingTriggerOrder = {
        id: `trig_order_${state.actionSequence}_${state.stack.length}_${controllerId}`,
        controllerId: ctrl.id,
        items: batch,
        remainingQueue: remaining.length > 0 ? remaining : undefined,
      };
      const msg = `${ctrl.name} has ${batch.length} simultaneous triggers to order on the stack.`;
      events.push(msg);
      return;
    }

    for (const item of batch) {
      state.stack.push(item);
    }
    cursor = end;
  }
}

/** Increment per-turn creatures-died counters (total + controller breakdown) per CR 700.4. */
export function recordTurnCreatureDied(state: GameState, controllerId: string): void {
  const stats = ensureTurnStats(state);
  stats.creaturesDiedThisTurn += 1;
  state.creaturesDiedThisTurn = stats.creaturesDiedThisTurn;
  stats.creaturesDiedByPlayer[controllerId] = (stats.creaturesDiedByPlayer[controllerId] ?? 0) + 1;
  const player = state.players.find((p) => p.id === controllerId);
  if (player) {
    player.creaturesDiedThisTurn = (player.creaturesDiedThisTurn ?? 0) + 1;
  }
}

export function getStablePlayerTagAnchor(state: GameState, playerId: string): CardInstance | null {
  // Strictly zone-invariant & deterministic: NEVER consult `state.zones.command`
  // (which drifts mid-turn when one Partner/Background commander is cast!).
  // Fast O(1) lookup via player.commanders (lexicographically smallest commander instanceId,
  // identical to the full scan below without iterating 1,500+ tokens!).
  const player = state.players.find((p) => p.id === playerId);
  if (player && player.commanders.length > 0) {
    let bestCmd: CardInstance | null = null;
    let bestCmdId = '';
    for (let i = 0; i < player.commanders.length; i++) {
      const cid = player.commanders[i];
      const c = state.cards[cid];
      if (!c || c.isToken || c.ownerId !== playerId || !c.isCommander) continue;
      if (!bestCmd || cid < bestCmdId) {
        bestCmd = c;
        bestCmdId = cid;
      }
    }
    if (bestCmd) return bestCmd;
  }
  let bestCmd: CardInstance | null = null;
  let bestCmdId = '';
  let bestFallback: CardInstance | null = null;
  let bestFallbackId = '';
  for (const id in state.cards) {
    const c = state.cards[id];
    if (!c || c.isToken || c.ownerId !== playerId) continue;
    if (c.isCommander) {
      if (!bestCmd || id < bestCmdId) {
        bestCmd = c;
        bestCmdId = id;
      }
    } else if (!bestFallback || id < bestFallbackId) {
      bestFallback = c;
      bestFallbackId = id;
    }
  }
  return bestCmd ?? bestFallback;
}

/**
 * Track creatures exiled from the battlefield this turn by controller (for Vren, the Relentless, etc.).
 * Stored as a turn-scoped internal tag on the player's stable non-token anchor card (zero schema mutation).
 */
export function recordTurnCreatureExiledFromBattlefield(state: GameState, controllerId: string): void {
  if (state.status !== 'playing') return;
  const anchor = getStablePlayerTagAnchor(state, controllerId);
  if (!anchor) return;
  const raw = getInternalTagValue(anchor, 'turn_creatures_exiled');
  let count = 0;
  if (raw) {
    const sepIdx = raw.indexOf('@');
    if (sepIdx > 0) {
      const turn = parseInt(raw.slice(0, sepIdx), 10);
      const prev = parseInt(raw.slice(sepIdx + 1), 10);
      if (turn === state.turnNumber && Number.isFinite(prev) && prev > 0) {
        count = prev;
      }
    }
  }
  setInternalTag(anchor, 'turn_creatures_exiled', `${state.turnNumber}@${count + 1}`);
}

/** Return total creatures exiled from under opponents' control during the current turn. */
export function getOpponentCreaturesExiledThisTurn(state: GameState, controllerId: string): number {
  let total = 0;
  for (const p of state.players) {
    if (p.id === controllerId) continue;
    const anchor = getStablePlayerTagAnchor(state, p.id);
    if (!anchor) continue;
    const raw = getInternalTagValue(anchor, 'turn_creatures_exiled');
    if (!raw) continue;
    const sepIdx = raw.indexOf('@');
    if (sepIdx <= 0) continue;
    const turn = parseInt(raw.slice(0, sepIdx), 10);
    const cnt = parseInt(raw.slice(sepIdx + 1), 10);
    if (turn === state.turnNumber && Number.isFinite(cnt) && cnt > 0) {
      total += cnt;
    }
  }
  return total;
}

/** Return true if a token `instanceId` is still referenced as the source of a live stack item, trigger order queue, or pending choice (LKI preservation per CR 608.2h). */
function isTokenReferencedOnStackOrChoice(state: GameState, instanceId: string): boolean {
  for (let i = 0; i < state.stack.length; i++) {
    if (state.stack[i].sourceInstanceId === instanceId) return true;
  }
  if (state.pendingTriggerOrder) {
    for (const item of state.pendingTriggerOrder.items) {
      if (item.sourceInstanceId === instanceId) return true;
    }
    if (state.pendingTriggerOrder.remainingQueue) {
      for (const item of state.pendingTriggerOrder.remainingQueue) {
        if (item.sourceInstanceId === instanceId) return true;
      }
    }
  }
  if (state.pendingChoice && state.pendingChoice.sourceInstanceId === instanceId) {
    return true;
  }
  return false;
}

/** CR 702.179: Read a player's current Speed (0 if no speed yet, else 1..4). */
export function getPlayerSpeed(state: GameState, playerId: string): number {
  const player = state.players.find((p) => p.id === playerId);
  const raw = player?.playerCounters?.['speed'] ?? 0;
  return Math.max(0, Math.min(4, raw));
}

/** Check if a battlefield permanent currently has "Start your engines!" (CR 702.179 / 704.5z), respecting face-down, phased-out, Layer 6, active face & clones. */
function permanentHasStartYourEngines(
  card: CardInstance,
  layerMap?: Record<string, ComputedCardCharacteristics> | null
): boolean {
  if (card.zone !== 'battlefield' || card.faceDown || isPhasedOut(card)) return false;
  if (layerMap?.[card.instanceId]?.abilitiesRemoved) return false;
  const activeFace =
    card.card.cardFaces && card.card.cardFaces.length > 0
      ? card.card.cardFaces[card.activeFaceIndex ?? 0] ?? card.card.cardFaces[0]
      : null;
  const oracle = activeFace?.oracleText ?? card.card.oracleText ?? '';
  if (/\bstart\s+your\s+engines!/i.test(oracle)) return true;
  if (!activeFace && card.card.keywords.some((k) => k.toLowerCase().includes('start your engines'))) {
    return true;
  }
  const cloneKws = getInternalTagValue(card, 'sakashima_copy_kws');
  if (cloneKws && cloneKws.toLowerCase().includes('start your engines')) return true;
  return false;
}

/** CR 702.179a: "Start your engines!" initializes a player's speed from 0 to 1. */
export function ensureStartYourEnginesSpeed(state: GameState, playerId: string): number {
  const player = state.players.find((p) => p.id === playerId && !p.eliminated);
  if (!player) return 0;
  const cur = player.playerCounters?.['speed'] ?? 0;
  if (cur >= 1) return Math.min(4, cur);
  if (!player.playerCounters) player.playerCounters = {};
  player.playerCounters['speed'] = 1;
  return 1;
}

/** Build CR 400.7 object-identity token for a damage source (includes its current `etb_seq` so blinking breaks the link). */
function getDamageSourceObjectKey(state: GameState, sourceInstanceId: string): string {
  const src = state.cards[sourceInstanceId];
  const etbSeq = src ? (getInternalTagValue(src, 'etb_seq') ?? '0') : '0';
  return `${sourceInstanceId}@${etbSeq}`;
}

/** Record that `sourceInstanceId` dealt damage to `target` creature during the current turn (for Zurgo Helmsmasher / Sengir triggers). */
export function recordCreatureDamagedBySource(
  state: GameState,
  target: CardInstance | undefined,
  sourceInstanceId: string | undefined
): void {
  if (!target || !sourceInstanceId || target.zone !== 'battlefield') return;
  const key = `damaged_by_t${state.turnNumber}`;
  const token = getDamageSourceObjectKey(state, sourceInstanceId);
  const prev = getInternalTagValue(target, key);
  if (prev) {
    const parts = prev.split(',');
    if (parts.includes(token)) return;
    setInternalTag(target, key, `${prev},${token}`);
  } else {
    setInternalTag(target, key, token);
  }
}

/** Returns true if `card` was dealt damage by the CURRENT battlefield object `sourceInstanceId` during `state.turnNumber` (CR 400.7 blink-safe). */
export function wasCreatureDamagedBySourceThisTurn(
  state: GameState,
  card: CardInstance | undefined,
  sourceInstanceId: string | undefined
): boolean {
  if (!card || !sourceInstanceId) return false;
  const raw = getInternalTagValue(card, `damaged_by_t${state.turnNumber}`);
  if (!raw) return false;
  const token = getDamageSourceObjectKey(state, sourceInstanceId);
  return raw.split(',').includes(token);
}

/** Clear all turn-scoped `damaged_by_t*` tags from a card instance (called on ETB / cleanup). */
export function clearCreatureDamagedByTags(card: CardInstance | undefined): void {
  if (!card?.notes || !card.notes.includes('__damaged_by_t')) return;
  const kept = card.notes
    .split(' | ')
    .filter((part) => !part.trim().startsWith('__damaged_by_t'));
  card.notes = kept.length > 0 ? kept.join(' | ') : undefined;
}

/** Track positive life gain and negative life loss (damage, drain, life payments) separately for the current turn. */
export function recordTurnLifeChange(state: GameState, playerId: string, delta: number): void {
  if (state.status !== 'playing' || !Number.isFinite(delta) || delta === 0) return;
  const stats = ensureTurnStats(state);
  const player = state.players.find((p) => p.id === playerId);
  if (delta > 0) {
    stats.lifeGainedByPlayer[playerId] = (stats.lifeGainedByPlayer[playerId] ?? 0) + delta;
    if (player) {
      player.lifeGainedThisTurn = (player.lifeGainedThisTurn ?? 0) + delta;
    }
    const anchor = getTurnCounterAnchor(state, playerId);
    if (anchor) {
      setInternalTag(anchor, `last_life_gained_t${state.turnNumber}`, String(delta));
    }
  } else {
    const lost = Math.abs(delta);
    stats.lifeLostByPlayer[playerId] = (stats.lifeLostByPlayer[playerId] ?? 0) + lost;
    if (player) {
      player.lifeLostThisTurn = (player.lifeLostThisTurn ?? 0) + lost;
    }
    // CR 702.179b: Once on each of your turns when an opponent loses life, increase your speed by 1 (up to 4).
    const activePlayer = state.players[state.activePlayerIndex];
    if (activePlayer && !activePlayer.eliminated && activePlayer.id !== playerId) {
      const curSpeed = activePlayer.playerCounters?.['speed'] ?? 0;
      if (curSpeed >= 1 && curSpeed < 4) {
        const statsWithSpeed = stats as typeof stats & { speedIncrementedByPlayer?: Record<string, boolean> };
        if (!statsWithSpeed.speedIncrementedByPlayer) {
          statsWithSpeed.speedIncrementedByPlayer = {};
        }
        if (!statsWithSpeed.speedIncrementedByPlayer[activePlayer.id]) {
          if (!activePlayer.playerCounters) activePlayer.playerCounters = {};
          activePlayer.playerCounters['speed'] = Math.min(4, curSpeed + 1);
          statsWithSpeed.speedIncrementedByPlayer[activePlayer.id] = true;
        }
      }
    }
  }
}

/** Increment per-turn lands-played counter for `playerId`. */
export function recordTurnLandPlayed(state: GameState, playerId: string): void {
  const stats = ensureTurnStats(state);
  stats.landsPlayedByPlayer[playerId] = (stats.landsPlayedByPlayer[playerId] ?? 0) + 1;
  const player = state.players.find((p) => p.id === playerId);
  if (player) {
    player.landsPlayedThisTurn = (player.landsPlayedThisTurn ?? 0) + 1;
  }
}

function getTurnCounterAnchor(state: GameState, playerId: string): CardInstance | null {
  const player = state.players.find((p) => p.id === playerId);
  if (player && player.commanders.length > 0) {
    const cmd = state.cards[player.commanders[0]];
    if (cmd) return cmd;
  }
  for (const id in state.cards) {
    const inst = state.cards[id];
    if (inst && inst.ownerId === playerId && !inst.isToken) return inst;
  }
  return null;
}

function incrementAnchoredTurnMetric(
  state: GameState,
  playerId: string,
  prefix: string,
  delta: number
): void {
  if (state.status !== 'playing' || delta <= 0) return;
  const anchor = getTurnCounterAnchor(state, playerId);
  if (!anchor) return;
  const key = `${prefix}${state.turnNumber}`;
  const prev = parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0;
  setInternalTag(anchor, key, String(prev + delta));
}

function readAnchoredTurnMetric(state: GameState, playerId: string, prefix: string): number {
  const anchor = getTurnCounterAnchor(state, playerId);
  if (!anchor) return 0;
  const key = `${prefix}${state.turnNumber}`;
  return Math.max(0, parseInt(getInternalTagValue(anchor, key) ?? '0', 10) || 0);
}

/** Track number of tokens created by `playerId` during the current turn (for Thalisse, Bennie Bracks, etc.). */
export function recordTokensCreatedThisTurn(state: GameState, playerId: string, count: number): void {
  incrementAnchoredTurnMetric(state, playerId, 'tokens_created_t', count);
}

export function getTokensCreatedThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'tokens_created_t');
}

/** CR 700.11: Track each time a permanent card is put into `playerId`'s graveyard from anywhere this turn (The Mycotyrant). */
export function recordDescendedThisTurn(state: GameState, playerId: string, count = 1): void {
  incrementAnchoredTurnMetric(state, playerId, 'descended_t', count);
}

export function getDescendedThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'descended_t');
}

/** Track instant & sorcery spells cast by `playerId` this turn (for Thousand-Year Storm, Rionya, etc.). */
export function recordInstantSorceryCastThisTurn(state: GameState, playerId: string): void {
  incrementAnchoredTurnMetric(state, playerId, 'inst_sorc_cast_t', 1);
}

export function getInstantSorceriesCastThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'inst_sorc_cast_t');
}

/** Track whether `playerId` declared at least one attacker this turn (CR Raid check for Midnight Snack, etc.). */
export function recordPlayerAttackedThisTurn(state: GameState, playerId: string): void {
  incrementAnchoredTurnMetric(state, playerId, 'attacked_t', 1);
}

export function hasPlayerAttackedThisTurn(state: GameState, playerId: string): boolean {
  return readAnchoredTurnMetric(state, playerId, 'attacked_t') > 0;
}

/** Read how many cards `playerId` has drawn during the current turn (populated by `drawCardsForPlayer`). */
export function getCardsDrawnThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'draws_t');
}

/** Read the exact amount of life gained in `playerId`'s most recent life-gain event this turn (for Well of Lost Dreams). */
export function getLastLifeGained(state: GameState, playerId: string): number {
  const anchor = getTurnCounterAnchor(state, playerId);
  if (!anchor) return 0;
  return Math.max(0, parseInt(getInternalTagValue(anchor, `last_life_gained_t${state.turnNumber}`) ?? '0', 10) || 0);
}

/** Track repeated spell copies created by `playerId` this turn (deterministic loop guard for Dualcaster Mage + Twinflame / Ghostly Flicker). */
export function recordSpellCopyCreatedThisTurn(state: GameState, playerId: string, count = 1): void {
  incrementAnchoredTurnMetric(state, playerId, 'spell_copies_t', count);
}

export function getSpellCopiesCreatedThisTurn(state: GameState, playerId: string): number {
  return readAnchoredTurnMetric(state, playerId, 'spell_copies_t');
}

/** Remove a permanent from active combat declarations (CR 506.4). */
export function removePermanentFromCombat(state: GameState, instanceId: string): void {
  state.combat.attackers = state.combat.attackers.filter((a) => a.attackerId !== instanceId);
  for (const atk of state.combat.attackers) {
    atk.blockerIds = atk.blockerIds.filter((b) => b !== instanceId);
  }
  state.combat.blockers = state.combat.blockers.filter(
    (b) => b.blockerId !== instanceId && b.blockingAttackerId !== instanceId
  );
}

/** CR 702.16c: Return true if `host` has Protection from `auraCard` (blocking attachment and causing SBA 704.5m detach). */
export function hostHasProtectionFromAura(
  auraCard: CardInstance,
  host: CardInstance,
  precomputedLayerMap?: Record<
    string,
    {
      keywords?: string[];
      abilitiesRemoved?: boolean;
      colors?: ManaColor[];
    }
  > | null,
  effectiveHostKeywords?: readonly string[]
): boolean {
  const hostLayer = precomputedLayerMap?.[host.instanceId];
  const auraLayer = precomputedLayerMap?.[auraCard.instanceId];
  const auraColors: readonly ManaColor[] = (auraLayer?.colors ?? auraCard.card.colors ?? []).filter(
    (c): c is ManaColor => c !== 'C'
  );
  const removed = new Set((host.removedKeywords ?? []).map((k) => k.trim().toLowerCase()));

  const phrases: string[] = [];
  if (effectiveHostKeywords && effectiveHostKeywords.length > 0) {
    for (const kw of effectiveHostKeywords) {
      if (kw.toLowerCase().includes('protection')) phrases.push(kw.toLowerCase());
    }
  } else if (hostLayer?.keywords) {
    for (const kw of hostLayer.keywords) {
      if (kw.toLowerCase().includes('protection')) phrases.push(kw.toLowerCase());
    }
  } else {
    const rawKws = [
      ...(host.card.keywords ?? []),
      ...(host.grantedKeywords ?? []),
      ...(host.tempGrantedKeywords ?? []),
    ];
    for (const kw of rawKws) {
      const low = kw.trim().toLowerCase();
      if (low.includes('protection') && !removed.has(low)) {
        phrases.push(low);
      }
    }
  }
  if (!hostLayer?.abilitiesRemoved && !host.faceDown) {
    const oracle = (host.card.oracleText ?? '').toLowerCase();
    if (oracle.includes('protection from')) {
      const re = /\bprotection\s+from\s+([^\n.;(]+)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(oracle)) !== null) {
        const phrase = `protection from ${m[1].trim()}`;
        if (!removed.has(phrase)) phrases.push(phrase);
      }
    }
  }

  if (phrases.length === 0) return false;

  const colorWords: Array<[string, ManaColor]> = [
    ['white', 'W'],
    ['blue', 'U'],
    ['black', 'B'],
    ['red', 'R'],
    ['green', 'G'],
  ];

  for (const p of phrases) {
    if (/\bprotection\s+from\s+everything\b/.test(p)) return true;
    if (/\bprotection\s+from\s+(?:enchantments?|auras?)\b/.test(p)) return true;
    if (/\bprotection\s+from\s+all\s+colors\b/.test(p) && auraColors.length > 0) return true;
    if (/\bprotection\s+from\s+monocolored\b/.test(p) && auraColors.length === 1) return true;
    if (/\bprotection\s+from\s+multicolored\b/.test(p) && auraColors.length >= 2) return true;
    if (/\bprotection\s+from\s+colorless\b/.test(p) && auraColors.length === 0) return true;
    for (const [word, code] of colorWords) {
      if (new RegExp(`\\b${word}\\b`).test(p) && auraColors.includes(code)) {
        return true;
      }
    }
  }
  return false;
}

/** Check whether an Aura can legally enchant `host` according to its "Enchant <type>" clause & CR 702.16c Protection (CR 704.5m). */
export function isLegalAuraHost(
  auraCard: CardInstance,
  host: CardInstance,
  precomputedLayerMap?: Record<
    string,
    {
      typeLine: string;
      subtypes: string[];
      isCreature: boolean;
      isLand: boolean;
      isArtifact: boolean;
      isEnchantment: boolean;
      isPlaneswalker: boolean;
      keywords?: string[];
      abilitiesRemoved?: boolean;
      colors?: ManaColor[];
    }
  > | null,
  turnNumber?: number,
  effectiveHostKeywords?: readonly string[],
  state?: GameState
): boolean {
  if (host.zone !== 'battlefield') return false;
  if (hostHasProtectionFromAura(auraCard, host, precomputedLayerMap, effectiveHostKeywords)) {
    return false;
  }
  const oracle = auraCard.card.oracleText ?? '';
  const match = oracle.match(/^Enchant\s+([^\n.(]+)/im);
  if (!match) {
    return true;
  }
  const targetDesc = match[1].trim().toLowerCase();

  // Enchant player / Enchant opponent Curses NEVER legally enchant a battlefield permanent!
  if (
    /\b(?:player|opponent)\b/.test(targetDesc) &&
    !/\b(?:creature|permanent|land|artifact|enchantment|planeswalker|vehicle|battle|forest|island|plains|swamp|mountain)\b/.test(
      targetDesc
    )
  ) {
    return false;
  }

  // Controller restrictions ("Enchant creature you control", "Enchant creature an opponent controls")
  if (/\byou\s+control\b/.test(targetDesc) && host.controllerId !== auraCard.controllerId) {
    return false;
  }
  if (
    (/\ban\s+opponent\s+controls\b/.test(targetDesc) || /\byou\s+don't\s+control\b/.test(targetDesc)) &&
    host.controllerId === auraCard.controllerId
  ) {
    return false;
  }

  const hostLayer = precomputedLayerMap?.[host.instanceId];
  const hostIsCreature = hostLayer
    ? hostLayer.isCreature
    : turnNumber !== undefined
      ? isActiveCreature(host, turnNumber)
      : getActiveFaceTypeLine(host).toLowerCase().includes('creature') ||
        Boolean(host.faceDown) ||
        (host.basePowerOverride !== undefined && host.baseToughnessOverride !== undefined);
  const hostIsLand = hostLayer ? hostLayer.isLand : isActiveLand(host);
  const hostIsArtifact = hostLayer ? hostLayer.isArtifact : isArtifact(host.card);
  const hostIsEnchantment = hostLayer ? hostLayer.isEnchantment : isEnchantment(host.card);
  const hostIsPlaneswalker = hostLayer ? hostLayer.isPlaneswalker : isActivePlaneswalker(host);

  // Handle "nonland permanent" before generic land/permanent checks!
  if (/\bnonland\s+permanent\b/.test(targetDesc)) {
    return !hostIsLand;
  }
  if (/^permanent\b/.test(targetDesc) && !/\b(?:creature|land|artifact|enchantment|planeswalker)\b/.test(targetDesc)) {
    return true;
  }

  // Basic land subtype Auras (e.g. Utopia Sprawl -> "Enchant Forest", Chained to the Rocks -> "Enchant Mountain you control")
  // Honor CR 613 Layer 4 subtypes when available (e.g. Yavimaya, Cradle of Growth / Blood Moon)!
  const hostTypeLower = (hostLayer?.typeLine ?? host.card.typeLine).toLowerCase();
  const hostSubtypesLower = hostLayer ? hostLayer.subtypes.map((s) => s.toLowerCase()) : null;
  const hasLandSubtype = (sub: string) =>
    hostSubtypesLower ? hostSubtypesLower.includes(sub) : hostTypeLower.includes(sub);

  const landSubtypeChecks: boolean[] = [];
  if (/\bforest\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('forest'));
  if (/\bisland\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('island'));
  if (/\bplains\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('plains'));
  if (/\bswamp\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('swamp'));
  if (/\bmountain\b/.test(targetDesc)) landSubtypeChecks.push(hasLandSubtype('mountain'));

  // Modified creature check ("Enchant modified creature", e.g. Lion Umbra)
  if (/\bmodified\s+creature\b/.test(targetDesc)) {
    if (!hostIsCreature) return false;
    const hasCounter = Object.entries(host.counters).some(([k, v]) => !k.startsWith('__') && v > 0);
    const hasEquipOrOwnAura = state
      ? state.zones.battlefield.some((bid) => {
          const att = state.cards[bid];
          if (!att || isPhasedOut(att) || att.attachedTo !== host.instanceId) return false;
          const tl = att.card.typeLine.toLowerCase();
          return tl.includes('equipment') || (tl.includes('aura') && att.controllerId === host.controllerId);
        })
      : false;
    if (!hasCounter && !hasEquipOrOwnAura) return false;
  }

  // "Enchant creature with another Aura attached to it" (Daybreak Coronet)
  if (/\bwith\s+another\s+aura\s+attached\b/.test(targetDesc)) {
    if (!hostIsCreature) return false;
    const hasOtherAura = state
      ? state.zones.battlefield.some((bid) => {
          if (bid === auraCard.instanceId) return false;
          const att = state.cards[bid];
          return Boolean(
            att &&
              !isPhasedOut(att) &&
              att.attachedTo === host.instanceId &&
              att.card.typeLine.toLowerCase().includes('aura')
          );
        })
      : false;
    if (!hasOtherAura) return false;
  }

  // Collect ALL type predicates for multi-type Auras (e.g. "Enchant creature, land, or planeswalker")
  const checks: boolean[] = [...landSubtypeChecks];
  if (/\bcreature\b/.test(targetDesc)) checks.push(hostIsCreature);
  if (/\bland\b/.test(targetDesc)) checks.push(hostIsLand);
  if (/\bartifact\b/.test(targetDesc)) checks.push(hostIsArtifact);
  if (/\benchantment\b/.test(targetDesc)) checks.push(hostIsEnchantment);
  if (/\bplaneswalker\b/.test(targetDesc)) checks.push(hostIsPlaneswalker);
  if (/\bvehicle\b/.test(targetDesc)) checks.push(hostTypeLower.includes('vehicle'));

  return checks.length > 0 ? checks.some(Boolean) : true;
}

/** Append a structured log entry onto mutable draft `state`. */
export function appendLog(
  state: GameState,
  category: GameLogCategory,
  message: string,
  extra?: {
    actorPlayerId?: string;
    cardName?: string;
    instanceId?: string;
    isManualOverride?: boolean;
  }
): void {
  const id = `log_${state.actionSequence}_${state.log.length + 1}`;
  state.log.push({
    id,
    turn: state.turnNumber,
    phase: state.phase,
    step: state.step,
    timestamp: new Date().toISOString(),
    category,
    message,
    ...extra,
  });
  if (state.log.length > 500) {
    state.log.splice(0, state.log.length - 500);
  }
}

/** Remove `instanceId` from whichever zone array(s) currently reference it. */
export function removeCardFromAllZones(state: GameState, instanceId: string): void {
  for (const pid of Object.keys(state.zones.libraries)) {
    const arr = state.zones.libraries[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  for (const pid of Object.keys(state.zones.hands)) {
    const arr = state.zones.hands[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  for (const pid of Object.keys(state.zones.graveyards)) {
    const arr = state.zones.graveyards[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  for (const pid of Object.keys(state.zones.command)) {
    const arr = state.zones.command[pid];
    const idx = arr.indexOf(instanceId);
    if (idx !== -1) arr.splice(idx, 1);
  }
  const bfIdx = state.zones.battlefield.indexOf(instanceId);
  if (bfIdx !== -1) state.zones.battlefield.splice(bfIdx, 1);

  const exIdx = state.zones.exile.indexOf(instanceId);
  if (exIdx !== -1) state.zones.exile.splice(exIdx, 1);
}

/**
 * Move a card cleanly between zones while enforcing MTG Comprehensive Rules zone invariants:
 * - CR 400.3: Cards moving to library/hand/graveyard/command ALWAYS move to their owner's zone
 * - CR 111.7 & 603.10a: Tokens trigger `dies` BEFORE ceasing to exist in non-battlefield zones
 * - CR 302.6 & 506.4: Control changes set summoning sickness and remove creatures from combat
 * - CR 903.9a/b: Commander moving to graveyard, exile, or library returns to owner's Command Zone
 */
export function moveCardToZone(
  state: GameState,
  instanceId: string,
  toZone: ZoneType,
  options: MoveCardOptions = {}
): void {
  const card = state.cards[instanceId];
  if (!card) return;

  const fromZone = card.zone;
  const previousControllerId = card.controllerId;
  const previousActiveFaceIndex = card.activeFaceIndex;
  // Snapshot Layer-4-aware creature status BEFORE clearing battlefield overrides / activeFaceIndex (CR 700.4)
  let bfLayerMap: Record<string, ComputedCardCharacteristics> | null | undefined = options.precomputedLayerMap;
  let wasActiveCreatureOnBf = false;
  if (fromZone === 'battlefield' && !isPhasedOut(card)) {
    if (bfLayerMap === undefined && state.settings.rulesMode !== 'full_manual' && hasActiveLayerEffects(state, instanceId)) {
      bfLayerMap = evaluateContinuousEffects(state, {
        battlefieldOnly: true,
        includeInstanceIds: [instanceId],
      });
    }
    wasActiveCreatureOnBf = bfLayerMap?.[instanceId]
      ? bfLayerMap[instanceId].isCreature
      : isActiveCreature(card, state.turnNumber);
  }

  // CR 614.4 & 614.10a: Evaluate zone-change replacements BEFORE removing card from battlefield or
  // stripping battlefield state (so Rest in Peace exiles itself on destruction, Humility suppresses
  // Blightsteel Colossus shuffle replacement, and Kalitas sees layer-computed isCreature!).
  let replacedZone: ZoneType = toZone;
  let replacedPosition = options.position;
  let shouldShuffleOwnerLib = false;
  let kalitasVoidCounter = false;
  let gisaExilerId: string | undefined;
  let pendingExtraTokens:
    | ReturnType<typeof applyZoneChangeReplacements>['extraTokens']
    | undefined;
  let zoneRepAppliedSource: string | undefined;

  // CR 702.35a + CR 616.1 Madness: If a player would discard a card with Madness from hand,
  // apply Madness exile replacement FIRST so Rest in Peace / Leyline of the Void / Dauthi Voidwalker
  // cannot swallow `madness_castable_turn` & `madness_owner` (and if uncast at cleanup, RIP keeps it in exile!).
  let replacedByMadness = false;
  if (
    fromZone === 'hand' &&
    toZone === 'graveyard' &&
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    state.status === 'playing' &&
    !card.isToken
  ) {
    const rawMadOracle = (card.card.cardFaces?.[0]?.oracleText ?? card.card.oracleText ?? '').replace(/\([^)]*\)/g, '');
    const madnessLine = rawMadOracle
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /^madness(?:\s*(?:—|\u2014|-)\s*|\s+)(?:\{[^}]+\}|.+)/i.test(l));
    if (madnessLine) {
      const mCost = madnessLine.replace(/^madness(?:\s*(?:—|\u2014|-)\s*|\s+)/i, '').replace(/\.$/, '').trim();
      replacedZone = 'exile';
      replacedByMadness = true;
      setInternalTag(card, 'madness_castable_turn', String(state.turnNumber));
      setInternalTag(card, 'madness_owner', card.ownerId);
      const madMsg = `${card.card.name} is exiled via Madness (castable for ${mCost} this turn).`;
      options.events?.push(madMsg);
      appendLog(state, 'zone', madMsg, {
        actorPlayerId: card.ownerId,
        cardName: card.card.name,
        instanceId: card.instanceId,
      });
    }
  }

  if (
    !replacedByMadness &&
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    fromZone !== toZone
  ) {
    const zRep = applyZoneChangeReplacements(state, instanceId, fromZone, toZone);
    replacedZone = zRep.finalZone;
    if (zRep.libraryPosition === 'bottom') {
      replacedPosition = 'bottom';
    } else if (zRep.libraryPosition === 'shuffle') {
      replacedPosition = 'top';
      shouldShuffleOwnerLib = true;
    }
    if (zRep.voidCounter) {
      kalitasVoidCounter = true;
    }
    if (zRep.gisaExilerId) {
      gisaExilerId = zRep.gisaExilerId;
    }
    zoneRepAppliedSource = zRep.appliedSource;
    pendingExtraTokens = zRep.extraTokens;
  }

  // CR 400.7 / CR 702.94a: Clear Miracle eligibility whenever a card leaves hand.
  if (fromZone === 'hand' && replacedZone !== 'hand') {
    removeInternalTag(card, 'miracle_eligible_turn');
  }

  // CR 608.2h: Capture Last Known Information (LKI) BEFORE removing from battlefield so static anthems,
  // lords, and continuous Layer 4/6/7 effects on the battlefield STILL apply to the departing permanent!
  let lkiSnapshot: CardLastKnownInfo | null = null;
  let lkiAbilitiesRemoved = false;
  if (fromZone === 'battlefield' && replacedZone !== 'battlefield' && !options.skipLki) {
    if (
      bfLayerMap === undefined &&
      state.settings.rulesMode !== 'full_manual' &&
      hasActiveLayerEffects(state, instanceId)
    ) {
      bfLayerMap = evaluateContinuousEffects(state, {
        battlefieldOnly: true,
        includeInstanceIds: [instanceId],
      });
    }
    const lkiChars = bfLayerMap?.[instanceId];
    lkiAbilitiesRemoved =
      options.precomputedAbilitiesRemoved !== undefined
        ? options.precomputedAbilitiesRemoved
        : Boolean(lkiChars?.abilitiesRemoved);
    if (options.precomputedLki) {
      lkiSnapshot = options.precomputedLki;
    } else {
      const activeCrea = lkiChars ? lkiChars.isCreature : isActiveCreature(card, state.turnNumber);
      const activeLand = lkiChars ? lkiChars.isLand : isActiveLand(card);
      const activeLeg = isActiveLegendary(card);
      const lkiPt = activeCrea ? getEffectivePowerToughness(state, instanceId, bfLayerMap) : null;
      const countersCopy: Record<string, number> = {};
      for (const [ck, cv] of Object.entries(card.counters)) {
        if (!ck.startsWith('__') && cv > 0) countersCopy[ck] = cv;
      }
      const lkiKws = getEffectiveKeywords(state, instanceId, bfLayerMap);
      const lkiEtbSeq = getInternalTagValue(card, 'etb_seq') ?? undefined;
      lkiSnapshot = {
        power: lkiPt ? Math.max(0, lkiPt.power) : Math.max(0, parseStatNumber(card.card.power)),
        toughness: lkiPt ? Math.max(0, lkiPt.toughness) : Math.max(0, parseStatNumber(card.card.toughness)),
        manaValue: Math.max(0, card.card.cmc ?? 0),
        isCreature: activeCrea,
        isLand: activeLand,
        isLegendary: activeLeg,
        activeFaceIndex: card.activeFaceIndex ?? 0,
        controllerId: previousControllerId,
        counters: Object.keys(countersCopy).length > 0 ? countersCopy : undefined,
        keywords: lkiKws.length > 0 ? lkiKws : [],
        etbSeq: lkiEtbSeq,
      };
    }
  }

  // Remove from all zone arrays so a card can NEVER appear in two zones
  removeCardFromAllZones(state, instanceId);

  // Snapshot Persist eligibility BEFORE moving off battlefield & stripping counters (CR 702.79a)
  const hadPersistEligible =
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    fromZone === 'battlefield' &&
    replacedZone === 'graveyard' &&
    !card.isToken &&
    wasActiveCreatureOnBf &&
    (card.counters['-1/-1'] ?? 0) === 0 &&
    (hasKeyword(getEffectiveKeywords(state, instanceId), 'persist') ||
      hasInternalTag(card, 'persist_eot'));

  // Snapshot Munitions token (Weapons Manufacturing) LTB before moving
  const isMunitionsLeavingBf =
    !options.isManualOverride &&
    state.settings.rulesMode !== 'full_manual' &&
    fromZone === 'battlefield' &&
    replacedZone !== 'battlefield' &&
    card.card.name.trim().toLowerCase() === 'munitions';

  // Track creatures dying this turn for Morbid / Purple Worm
  if (fromZone === 'battlefield' && replacedZone === 'graveyard' && wasActiveCreatureOnBf) {
    state.creaturesDiedThisTurn = (state.creaturesDiedThisTurn ?? 0) + 1;
  }

  let ltbExileReturns: string[] = [];
  let ltbReanimateSacHostId: string | undefined;

  // If moving off the battlefield, clear transient battlefield state and detach any equipment/auras
  if (fromZone === 'battlefield' && replacedZone !== 'battlefield') {
    if (!isLand(card.card) && !options.isManualOverride) {
      recordNonlandLeftThisTurn(state);
    }
    const prevAttachedTo = card.attachedTo;
    // Return control of any permanent stolen "for as long as you control this creature" (e.g. Mind Flayer)
    const stealPrefix = `__control_while_source_controlled:${instanceId}:`;
    for (const bfId of state.zones.battlefield) {
      const stolen = state.cards[bfId];
      if (!stolen || !stolen.notes || !stolen.notes.includes(stealPrefix)) continue;
      const tagVal = getInternalTagValue(stolen, 'control_while_source_controlled');
      if (tagVal && tagVal.startsWith(`${instanceId}:`)) {
        const origCtrl = tagVal.slice(instanceId.length + 1);
        removeInternalTag(stolen, 'control_while_source_controlled');
        if (origCtrl && stolen.controllerId !== origCtrl) {
          stolen.controllerId = origCtrl;
          stolen.summoningSick = isCreature(stolen.card);
          removePermanentFromCombat(state, stolen.instanceId);
        }
      }
    }
    // If this was a control-changing Aura leaving the battlefield, return host control to owner (CR 302.6 / 506.4)
    if (
      prevAttachedTo &&
      (card.card.name.toLowerCase() === 'control magic' ||
        /you control enchanted (?:creature|permanent)/i.test(card.card.oracleText ?? ''))
    ) {
      const host = state.cards[prevAttachedTo];
      if (host && host.zone === 'battlefield') {
        const hostPrevCtrl = host.controllerId;
        host.controllerId = host.ownerId;
        if (host.controllerId !== hostPrevCtrl) {
          host.summoningSick = isCreature(host.card);
          removePermanentFromCombat(state, host.instanceId);
        }
      }
    }
    // Dance of the Dead LTB sacrifice ("When this Aura leaves the battlefield, that creature's controller sacrifices it.")
    if (
      !options.isManualOverride &&
      prevAttachedTo &&
      card.card.name.trim().toLowerCase() === 'dance of the dead'
    ) {
      const host = state.cards[prevAttachedTo];
      if (host && host.zone === 'battlefield') {
        ltbReanimateSacHostId = prevAttachedTo;
      }
    }
    // Collect any permanents exiled "until this permanent leaves the battlefield" (e.g. Sheltered by Ghosts, Deputy of Detention)
    const leavingEtbSeq = getInternalTagValue(card, 'etb_seq');
    for (const exId of state.zones.exile) {
      const exCard = state.cards[exId];
      const exLink = exCard ? getInternalTagValue(exCard, 'exiled_until_leaves') : null;
      if (exLink === instanceId || (leavingEtbSeq && exLink === `${instanceId}@${leavingEtbSeq}`)) {
        ltbExileReturns.push(exId);
      }
    }

    card.tapped = false;
    card.damageMarked = 0;
    card.powerMod = 0;
    card.toughnessMod = 0;
    card.tempPowerMod = 0;
    card.tempToughnessMod = 0;
    card.grantedKeywords = [];
    card.tempGrantedKeywords = [];
    card.removedKeywords = undefined;
    card.basePowerOverride = undefined;
    card.baseToughnessOverride = undefined;
    removeInternalTagsByPrefix(card, 'manual_');
    card.phasedOut = undefined;
    card.cantUntapNextUntap = undefined;
    // Defer clearing `card.activeFaceIndex = undefined` until AFTER `onLeftBattlefield` / `onDied` hooks complete
    // so every death/LTB path sees the departing DFC face cleanly even if a caller omits `previousActiveFaceIndex`!
    if (!options.keepCounters) {
      card.counters = {};
    }
    card.summoningSick = false;
    card.attachedTo = undefined;
    // Clear CR 400.7 object-local tags when leaving battlefield (preserving player_experience!)
    const wasBlitzOnBf = getInternalTagValue(card, 'blitz_draw_on_dies') === '1';
    const wasAttackingOnBf = state.combat.attackers.some((a) => a.attackerId === instanceId);
    removeInternalTag(card, 'return_control_eot');
    removeInternalTag(card, 'return_to_hand_at_end_step');
    removeInternalTag(card, 'saddled_turn');
    removeInternalTag(card, 'shifting_woodland_eot_turn');
    removeInternalTag(card, 'blitz_draw_on_dies');
    removeInternalTag(card, 'cast_dash_turn');
    removeInternalTag(card, 'cast_blitz_turn');
    removeInternalTag(card, 'offspring_paid');
    removeInternalTag(card, 'squad_paid');
    removeInternalTag(card, 'gift_promised');
    removeInternalTag(card, 'gift_pending_kind');
    removeInternalTag(card, 'mistrise_uncounterable');
    removeInternalTag(card, 'mana_once_used_turn');
    removeInternalTagsByPrefix(card, 'act_once_');
    removeInternalTagsByPrefix(card, 'omnath_lf_t');
    if (wasAttackingOnBf) {
      setInternalTag(card, 'left_bf_was_attacking', String(state.turnNumber));
    } else {
      removeInternalTag(card, 'left_bf_was_attacking');
    }
    // CR 603.10a / CR 702.152a: Blitz death trigger only fires if creature still had abilities when it died!
    if (wasBlitzOnBf && replacedZone === 'graveyard' && !lkiAbilitiesRemoved) {
      setInternalTag(card, 'died_with_blitz', '1');
    } else {
      removeInternalTag(card, 'died_with_blitz');
    }
    removeInternalTag(card, 'deathtouch_damaged');
    removeInternalTag(card, 'entered_under_non_owner');
    removeInternalTag(card, 'loyalty_activated_turn');
    removeInternalTag(card, 'goaded_by');
    removeInternalTag(card, 'phased_out');
    removeInternalTag(card, 'evoke_pending');
    removeInternalTag(card, 'flashback_cast');
    removeInternalTag(card, 'unblockable_eot');
    removeInternalTag(card, 'dealt_first_strike_damage');
    removeInternalTag(card, 'just_detached_from');
    removeInternalTag(card, 'switch_pt');
    removeInternalTag(card, 'sakashima_copy_pow');
    removeInternalTag(card, 'sakashima_copy_tgh');
    removeInternalTag(card, 'sakashima_copy_kws');
    removeInternalTag(card, 'sakashima_copy_name');
    removeInternalTag(card, 'sakashima_copy_colors');
    removeInternalTag(card, 'sakashima_copy_source_id');
    removeInternalTag(card, 'sakashima_copy_type');
    removeInternalTag(card, 'sakashima_copy_legendary');
    removeInternalTag(card, 'nonlegendary_copy');
    removeInternalTag(card, 'nonlegendary_clone');
    removeInternalTag(card, 'clone_is_artifact');
    removeInternalTag(card, 'clone_is_illusion');
    removeInternalTag(card, 'clone_is_bird');
    removeInternalTag(card, 'clone_card_types');
    removeInternalTag(card, 'clone_subtypes');
    removeInternalTag(card, 'clone_is_legendary');
    removeInternalTag(card, 'esix_used_turn');
    removeInternalTag(card, 'gisa_epoch');
    removeInternalTag(card, 'etb_seq');
    removeInternalTag(card, 'attached_turn');
    removeInternalTag(card, 'attached_seq');
    removeInternalTag(card, 'kodama_placed');
    // Preserve whether Enduring Glimmer died while already an enchantment-only (ONLY when going to graveyard!)
    if (
      replacedZone === 'graveyard' &&
      (getInternalTagValue(card, 'enduring_enchantment_only') === '1' ||
        getInternalTagValue(card, 'enduring_noncreature_enchantment') === '1' ||
        getInternalTagValue(card, 'not_a_creature') === '1')
    ) {
      setInternalTag(card, 'died_as_enchantment_only', '1');
    } else if (replacedZone !== 'graveyard') {
      removeInternalTag(card, 'died_as_enchantment_only');
    }
    removeInternalTag(card, 'enduring_noncreature_enchantment');
    removeInternalTag(card, 'enduring_enchantment_only');
    removeInternalTag(card, 'added_subtype_bear');
    removeInternalTag(card, 'grave_betrayal_zombie');
    removeInternalTag(card, 'storm_of_souls_spirit');
    removeInternalTag(card, 'persist_eot');
    removeInternalTag(card, 'strength_of_will_turn');
    removeInternalTag(card, 'mirror_strike_turn');
    removeInternalTag(card, 'cast_x_value');
    removeInternalTag(card, 'cr122_6_applied');
    removeInternalTag(card, 'berserk_destroy_turn');
    removeInternalTag(card, 'sac_at_end_step');
    removeInternalTag(card, 'exile_at_end_step');
    removeInternalTag(card, 'exile_at_end_of_combat');
    removeInternalTag(card, 'not_a_creature');
    removeInternalTag(card, 'chosen_player');
    removeInternalTag(card, 'chosen_color');
    removeInternalTag(card, 'chosen_land_type');
    removeInternalTag(card, 'enchanted_player');
    removeInternalTag(card, 'animated_land_eot');
    removeInternalTag(card, 'animated_creature_turn');
    removeInternalTag(card, 'noted_types');
    removeInternalTag(card, 'echo_pending');
    removeInternalTag(card, 'control_while_source_controlled');
    removeInternalTag(card, 'not_a_creature');
    removeInternalTag(card, 'corrupted_shape');
    removeInternalTag(card, 'whacker_p');
    removeInternalTag(card, 'whacker_t');
    removeInternalTag(card, 'cast_mana_spent');
    removeInternalTag(card, 'cast_colors_spent');
    removeInternalTag(card, 'cavern_uncounterable');
    removeInternalTag(card, 'last_sac_power');
    removeInternalTag(card, 'last_sac_toughness');
    removeInternalTag(card, 'last_sac_mv');
    removeInternalTag(card, 'granted_subtypes');
    removeInternalTag(card, 'clear_granted_subtypes_eot');
    removeInternalTag(card, 'cant_block');
    removeInternalTag(card, 'cant_block_eot');
    removeInternalTag(card, 'jeska_triple_combat');
    removeInternalTagsByPrefix(card, 'teval_modes_t');
    removeInternalTag(card, 'pt_equals_own_lands');
    removeInternalTag(card, 'class_level');
    removeInternalTag(card, 'imprinted_name');
    removeInternalTag(card, 'scourge_extra_combat_turn');
    // CR 400.7: Clear Wave F3 battlefield-local & EOT tags when leaving battlefield
    removeInternalTag(card, 'sorceress_queen_eot');
    removeInternalTag(card, 'pupu_base_pow_eot');
    removeInternalTag(card, 'shadow_dragon_eot');
    removeInternalTag(card, 'weeping_angel_not_creature_eot');
    removeInternalTag(card, 'color_override_eot');
    removeInternalTag(card, 'sower_players');
    removeInternalTagsByPrefix(card, 'rose_room_res_t');
    removeInternalTagsByPrefix(card, 'teething_wurmlet_res_t');
    // CR 400.7: Clear transient Spider-damage turn tags on non-death LTB (blink/bounce/exile) while preserving it
    // through `battlefield -> graveyard` so both immediate `onDied` AND simultaneous board-wipe Shelob triggers see it!
    if (replacedZone !== 'graveyard') {
      removeInternalTagsByPrefix(card, 'damaged_by_spider_t');
    }

    // Store pre-departure LKI snapshot on dedicated internal `card.lastKnownInfo` (NEVER polluting user-visible `card.notes`!)
    card.lastKnownInfo = lkiSnapshot ?? undefined;
    if (lkiAbilitiesRemoved) {
      setInternalTag(card, 'lki_abilities_removed', '1');
    } else {
      removeInternalTag(card, 'lki_abilities_removed');
    }

    // Detach any attachments pointing to this permanent (preserve LKI tag for "equipped/enchanted creature dies" triggers!)
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (other && other.attachedTo === instanceId) {
        setInternalTag(other, 'just_detached_from', `${instanceId}@${state.actionSequence}`);
        other.attachedTo = undefined;
      }
    }

    removePermanentFromCombat(state, instanceId);
  }

  if (zoneRepAppliedSource) {
    const repMsg = `${zoneRepAppliedSource} replaces ${card.card.name} moving to ${toZone} -> ${replacedZone}.`;
    options.events?.push(repMsg);
    appendLog(state, 'zone', repMsg, {
      actorPlayerId: card.ownerId,
      cardName: card.card.name,
      instanceId: card.instanceId,
    });
  }

  // Spawn replacement extra tokens (e.g. Kalitas Zombies) routed through CR 614 token replacements & firing ETB triggers!
  const createdReplacementTokens: Array<{ id: string; controllerId: string }> = [];
  if (pendingExtraTokens && pendingExtraTokens.length > 0) {
    for (const spec of pendingExtraTokens) {
      const isCreatureTok = spec.typeLine.toLowerCase().includes('creature');
      const tokRep = applyTokenReplacements(state, spec.controllerId, spec.count, {
        isCreatureToken: isCreatureTok,
        tokenName: spec.name,
      });
      const esixCopy = tokRep.replaceWithCopyOf;
      for (let ti = 0; ti < tokRep.finalCount; ti++) {
        let salt = ti;
        let tokId = `tok_rep_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${salt}`;
        while (state.cards[tokId]) {
          salt += 1;
          tokId = `tok_rep_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${salt}`;
        }
        state.cards[tokId] = createTokenCardInstance({
          instanceId: tokId,
          controllerId: spec.controllerId,
          name: esixCopy ? esixCopy.name : spec.name,
          power: esixCopy ? esixCopy.power : spec.power,
          toughness: esixCopy ? esixCopy.toughness : spec.toughness,
          colors: esixCopy ? esixCopy.colors : spec.colors,
          typeLine: esixCopy ? esixCopy.typeLine : spec.typeLine,
          keywords: esixCopy ? esixCopy.keywords : undefined,
          oracleText: esixCopy ? esixCopy.oracleText : undefined,
          turnNumber: state.turnNumber,
        });
        state.zones.battlefield.push(tokId);
        createdReplacementTokens.push({ id: tokId, controllerId: spec.controllerId });
      }
      if (tokRep.finalCount > 0) {
        recordTokensCreatedThisTurn(state, spec.controllerId, tokRep.finalCount);
      }
      if (tokRep.extraTokens && tokRep.extraTokens.length > 0) {
        for (const extra of tokRep.extraTokens) {
          for (let ei = 0; ei < extra.count; ei++) {
            let exSalt = ei;
            let extraId = `tok_rep_ex_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${exSalt}`;
            while (state.cards[extraId]) {
              exSalt += 1;
              extraId = `tok_rep_ex_${state.actionSequence}_${state.turnNumber}_${Object.keys(state.cards).length}_${exSalt}`;
            }
            state.cards[extraId] = createTokenCardInstance({
              instanceId: extraId,
              controllerId: extra.controllerId,
              name: extra.name,
              power: extra.power,
              toughness: extra.toughness,
              colors: extra.colors,
              typeLine: extra.typeLine,
              keywords: extra.keywords,
              turnNumber: state.turnNumber,
            });
            state.zones.battlefield.push(extraId);
            createdReplacementTokens.push({ id: extraId, controllerId: extra.controllerId });
          }
          if (extra.count > 0) {
            recordTokensCreatedThisTurn(state, extra.controllerId, extra.count);
          }
        }
      }
    }
    if (zoneTriggerHooks?.onTokenCreated) {
      const outEvents = options.events ?? [];
      for (const tok of createdReplacementTokens) {
        zoneTriggerHooks.onTokenCreated(state, tok.id, tok.controllerId, outEvents);
      }
    }
  }

  if (replacedZone === 'exile' && gisaExilerId && !card.isToken) {
    const gisaInst = state.cards[gisaExilerId];
    const gisaEpoch = (gisaInst ? getInternalTagValue(gisaInst, 'gisa_epoch') : null) ?? '0';
    setInternalTag(card, 'exiled_by_gisa', `${gisaExilerId}@${gisaEpoch}`);
  }

  // CR 700.4: Track creature death (battlefield -> graveyard, including tokens & commanders before CR 903.9a replacement)
  if (state.status === 'playing' && wasActiveCreatureOnBf && replacedZone === 'graveyard') {
    recordTurnCreatureDied(state, previousControllerId);
  }
  // Track creatures exiled from battlefield this turn (including replacement-exiled creatures like Vren, the Relentless)
  if (state.status === 'playing' && wasActiveCreatureOnBf && replacedZone === 'exile') {
    recordTurnCreatureExiledFromBattlefield(state, previousControllerId);
  }

  // Weapons Manufacturing Munitions token LTB: deal 2 damage to opponent (runs BEFORE token early-return!)
  if (isMunitionsLeavingBf) {
    const opp = state.players.find((p) => p.id !== previousControllerId && !p.eliminated);
    if (opp) {
      const dmgRep = applyDamageReplacements(state, instanceId, { kind: 'player', id: opp.id }, 2, false);
      if (!dmgRep.prevented && dmgRep.finalAmount > 0) {
        const lifeRep = applyLifeChangeReplacements(state, opp.id, -dmgRep.finalAmount);
        if (!lifeRep.blocked && lifeRep.finalDelta !== 0) {
          opp.life += lifeRep.finalDelta;
          recordTurnLifeChange(state, opp.id, lifeRep.finalDelta);
        }
        options.events?.push(`Munitions deals ${dmgRep.finalAmount} damage to ${opp.name}.`);
      }
    }
  }

  // Clear stale `exiled_until_leaves`, `exiled_by_gisa`, `airbend_cast_cost`, `foretold_by`, `on_adventure`, Wave F3 exile permissions & Madness castability whenever a card leaves exile (CR 400.7)
  if (fromZone === 'exile' && replacedZone !== 'exile') {
    removeInternalTag(card, 'exiled_until_leaves');
    removeInternalTag(card, 'exiled_by_gisa');
    removeInternalTag(card, 'angel_serenity_exiled_by');
    removeInternalTag(card, 'airbend_cast_cost');
    removeInternalTag(card, 'foretold_by');
    removeInternalTag(card, 'on_adventure');
    removeInternalTag(card, 'madness_castable_turn');
    removeInternalTag(card, 'madness_owner');
    removeInternalTag(card, 'palace_jailer_owner_ctrl');
    removeInternalTag(card, 'cast_only_exile');
    removeInternalTag(card, 'any_mana_exile');
    removeInternalTag(card, 'nashi_batch');
    removeInternalTag(card, 'impulse_playable');
    removeInternalTag(card, 'impulse_playable_by');
    removeInternalTag(card, 'impulse_expires_turn');
    removeInternalTag(card, 'prosper_exiled_by');
    removeInternalTag(card, 'valigarmanda_cast_batch');
    removeInternalTag(card, 'valigarmanda_exiled_by');
  }
  // Clear delayed `grave_betrayal_pending`, `liesa_return_end_step`, `locke_castable`, and `harmonize_eot` whenever a card leaves the graveyard (CR 400.7)
  if (fromZone === 'graveyard' && replacedZone !== 'graveyard') {
    removeInternalTag(card, 'grave_betrayal_pending');
    removeInternalTag(card, 'liesa_return_end_step');
    removeInternalTag(card, 'locke_castable');
    removeInternalTag(card, 'harmonize_eot');
  }
  // Clear `cast_via_harmonize` & queued modal target tags whenever a spell leaves the stack (CR 702.180a / 400.7)
  if (fromZone === 'stack' && replacedZone !== 'stack') {
    removeInternalTag(card, 'cast_via_harmonize');
    removeInternalTagsByPrefix(card, 'pending_modal_target_kinds_');
  }
  // Clear battlefield-only Wave F2 continuous effect & per-turn object tags on departure (CR 400.7)
  if (fromZone === 'battlefield' && replacedZone !== 'battlefield') {
    removeInternalTag(card, 'curious_colossus');
    removeInternalTag(card, 'abilities_removed_eot');
    removeInternalTag(card, 'abilities_removed_until_next_turn');
    removeInternalTag(card, 'base_pt_until_next_turn');
    removeInternalTag(card, 'indestructible_eot');
    removeInternalTag(card, 'indestructible_until_next_turn');
    removeInternalTag(card, 'kws_until_next_turn');
    removeInternalTag(card, 'monstrous');
    removeInternalTag(card, 'fomo_triggered_turn');
    removeInternalTagsByPrefix(card, 'fomo_atk_t');
    removeInternalTagsByPrefix(card, 'crime_used_t');
    removeInternalTagsByPrefix(card, 'deep_gnome_t');
    removeInternalTagsByPrefix(card, 'harvestrite_res_t');
    if (replacedZone !== 'graveyard') {
      removeInternalTag(card, 'end_blaze_watch');
    }
  }

  const runLtbExileAndReanimateCleanup = (): void => {
    if (fromZone !== 'battlefield' || replacedZone === 'battlefield' || options.isManualOverride) return;
    // Return any cards exiled "until this permanent leaves the battlefield" (e.g. Sheltered by Ghosts, Chains of Custody, Journey to Nowhere)
    for (const exId of ltbExileReturns) {
      const exCard = state.cards[exId];
      if (exCard && exCard.zone === 'exile') {
        removeInternalTag(exCard, 'exiled_until_leaves');
        moveCardToZone(state, exId, 'battlefield', {
          toOwnerId: exCard.ownerId,
          events: options.events,
          onEnteredBattlefield: (enteredId) => {
            zoneTriggerHooks?.onEnteredBattlefield?.(
              state,
              enteredId,
              exCard.ownerId,
              options.events ?? []
            );
          },
        });
      }
    }
    // Dance of the Dead LTB sacrifice
    if (ltbReanimateSacHostId && state.cards[ltbReanimateSacHostId]?.zone === 'battlefield') {
      moveCardToZone(state, ltbReanimateSacHostId, 'graveyard', { events: options.events });
    }
  };

  const shouldClearActiveFace =
    fromZone === 'battlefield' && replacedZone !== 'battlefield' && options.activeFaceIndex === undefined;

  try {
  // CR 111.7 & 603.10a: Tokens leaving battlefield briefly enter destination (firing `dies` & `leaves_battlefield`) BEFORE ceasing to exist.
  // Keep LKI entry in `state.cards` while still referenced by a live stack ability / pending choice (pruned cleanly by SBA step 5 once resolved).
  if (card.isToken && replacedZone !== 'battlefield') {
    let snapMap = deletedTokenSnapshotsByState.get(state);
    if (!snapMap) {
      snapMap = new Map<string, CardData>();
      deletedTokenSnapshotsByState.set(state, snapMap);
    }
    snapMap.set(instanceId, card.card);
    card.zone = replacedZone;
    if (fromZone === 'stack') {
      removeInternalTag(card, 'cast_mana_spent');
      removeInternalTag(card, 'cast_colors_spent');
    }
    runLtbExileAndReanimateCleanup();
    if (fromZone === 'battlefield' && !options.isManualOverride) {
      zoneTriggerHooks?.onLeftBattlefield?.(
        state,
        instanceId,
        previousControllerId,
        options.events ?? [],
        previousActiveFaceIndex
      );
    }
    if (fromZone === 'battlefield' && replacedZone === 'graveyard') {
      if (options.onDied) {
        options.onDied(instanceId, previousControllerId, previousActiveFaceIndex);
      } else if (!options.isManualOverride) {
        zoneTriggerHooks?.onDiedDefault?.(
          state,
          instanceId,
          previousControllerId,
          options.events ?? [],
          previousActiveFaceIndex
        );
      }
    }
    if (!isTokenReferencedOnStackOrChoice(state, instanceId)) {
      delete state.cards[instanceId];
    }
    return;
  }

  const diedFromBattlefield = fromZone === 'battlefield' && replacedZone === 'graveyard';

  // CR 400.3: A card moving to library, hand, graveyard, or command ALWAYS goes to its OWNER's zone
  // unless explicitly overridden by Tabletop Assist!
  const ownerZoneId =
    options.isManualOverride && options.toOwnerId ? options.toOwnerId : card.ownerId;

  // CR 700.11: Descend — whenever a permanent card (non-token) is put into your graveyard from anywhere
  // (Counted BEFORE CR 903.9a commander command-zone redirect, because a dying commander enters graveyard first!)
  if (
    state.status === 'playing' &&
    !card.isToken &&
    fromZone !== 'graveyard' &&
    replacedZone === 'graveyard' &&
    isPermanentCard(card.card)
  ) {
    recordDescendedThisTurn(state, ownerZoneId, 1);
  }

  // Commander zone replacement (CR 903.9a graveyard/exile & CR 903.9b library when not overridden)
  let finalZone = replacedZone;
  if (
    card.isCommander &&
    !options.skipCommanderReplacement &&
    state.settings.rulesMode !== 'full_manual' &&
    (replacedZone === 'graveyard' ||
      replacedZone === 'exile' ||
      (fromZone === 'battlefield' && replacedZone === 'library'))
  ) {
    finalZone = 'command';
    const owner = state.players.find((p) => p.id === card.ownerId);
    const msg = `${card.card.name} returns to ${owner?.name ?? card.ownerId}'s Command Zone.`;
    options.events?.push(msg);
    appendLog(state, 'zone', msg, {
      actorPlayerId: card.ownerId,
      cardName: card.card.name,
      instanceId: card.instanceId,
    });
  }

  card.zone = finalZone;

  if (options.activeFaceIndex !== undefined) {
    card.activeFaceIndex = options.activeFaceIndex;
  }

  // TRAP 2.2: Cleanly manage faceDown / visibility / revealedTo flags on zone transitions so a face-down card
  // leaving battlefield/exile NEVER stays stuck invisible AND stale `revealedTo` NEVER leaks across zones!
  const wasFaceDown = Boolean(card.faceDown);
  if (fromZone !== finalZone) {
    removeInternalTag(card, 'static_top_reveal');
    if (finalZone === 'battlefield' || fromZone === 'graveyard') {
      removeInternalTagsByPrefix(card, 'damaged_by_spider_t');
    }
    card.revealedTo = undefined;

    if (options.faceDown === true) {
      card.faceDown = true;
      card.revealedToAll = false;
      card.visibleToPlayerIds = options.visibleToPlayerIds
        ? Array.from(new Set(options.visibleToPlayerIds))
        : undefined;
    } else {
      card.faceDown = false;
      card.revealedToAll = false;
      card.visibleToPlayerIds = undefined;
    }

    // Known-card memory (MTG Arena):
    // 1. Explicit revealTo (e.g. tutor effects with "reveal") applies when entering hand/library.
    // 2. Any face-up card returned/bounced from a public zone (battlefield, stack, graveyard, exile, command)
    //    into a player's hand is automatically known to the entire table (`revealedTo: ['all']`).
    if (options.revealTo && options.revealTo.length > 0 && (finalZone === 'hand' || finalZone === 'library')) {
      card.revealedTo = Array.from(new Set(options.revealTo));
    } else if (
      finalZone === 'hand' &&
      !wasFaceDown &&
      options.faceDown !== true &&
      (fromZone === 'battlefield' ||
        fromZone === 'stack' ||
        fromZone === 'graveyard' ||
        fromZone === 'exile' ||
        fromZone === 'command')
    ) {
      card.revealedTo = ['all'];
    }
  } else {
    if (options.faceDown !== undefined) {
      card.faceDown = options.faceDown;
      if (!options.faceDown) {
        card.visibleToPlayerIds = undefined;
      } else if (options.visibleToPlayerIds) {
        card.visibleToPlayerIds = Array.from(new Set(options.visibleToPlayerIds));
      }
    }
    if (options.revealTo && options.revealTo.length > 0 && (finalZone === 'hand' || finalZone === 'library')) {
      card.revealedTo = Array.from(new Set(options.revealTo));
    } else if (fromZone === 'library' && finalZone === 'library') {
      card.revealedTo = undefined;
      card.revealedToAll = false;
      card.visibleToPlayerIds = undefined;
      removeInternalTag(card, 'static_top_reveal');
    }
  }

  switch (finalZone) {
    case 'library': {
      const lib = state.zones.libraries[ownerZoneId] ?? (state.zones.libraries[ownerZoneId] = []);
      if (replacedPosition === 'bottom') {
        lib.push(instanceId);
      } else if (typeof replacedPosition === 'number') {
        const clamped = Math.max(0, Math.min(lib.length, replacedPosition));
        lib.splice(clamped, 0, instanceId);
      } else {
        lib.unshift(instanceId);
      }
      card.controllerId = card.ownerId;
      if (shouldShuffleOwnerLib) {
        shufflePlayerLibrary(state, ownerZoneId);
      }
      break;
    }
    case 'hand': {
      const hand = state.zones.hands[ownerZoneId] ?? (state.zones.hands[ownerZoneId] = []);
      hand.push(instanceId);
      card.controllerId = card.ownerId;
      break;
    }
    case 'battlefield': {
      const stayingOnBattlefield = fromZone === 'battlefield';
      state.zones.battlefield.push(instanceId);
      if (options.toOwnerId) {
        card.controllerId = options.toOwnerId;
      }
      if (stayingOnBattlefield) {
        if (options.tapped !== undefined) {
          card.tapped = options.tapped;
        }
        if (card.controllerId !== previousControllerId) {
          card.summoningSick = isCreature(card.card);
          removePermanentFromCombat(state, instanceId);
        }
      } else {
        card.tapped = Boolean(options.tapped);
        card.summoningSick = isCreature(card.card);
        card.damageMarked = 0;
        card.enteredBattlefieldTurn = state.turnNumber;
        if (card.card.name.trim().toLowerCase() === 'gisa, glorious resurrector') {
          setInternalTag(card, 'gisa_epoch', `${state.turnNumber}_${state.actionSequence}`);
        }
        if (card.card.name.trim().toLowerCase() === 'summon: esper valigarmanda') {
          const prevEpochNum =
            parseInt((getInternalTagValue(card, 'valigarmanda_epoch') ?? '0').split('_')[0] ?? '0', 10) || 0;
          setInternalTag(card, 'valigarmanda_epoch', `${prevEpochNum + 1}_${state.turnNumber}_${state.actionSequence}`);
        }
        setInternalTag(card, 'etb_seq', String(state.actionSequence));
        if (card.controllerId !== card.ownerId) {
          // Track direct entry under non-owner's control (e.g. reanimating opponent's creature -> CR 800.4a exile on leave)
          setInternalTag(card, 'entered_under_non_owner', '1');
        }
        // Clear any prior LKI snapshot and stale damage-source tags upon re-entering battlefield (CR 400.7 new game object)
        card.lastKnownInfo = undefined;
        clearCreatureDamagedByTags(card);
        removeInternalTag(card, 'lki_abilities_removed');
        removeInternalTag(card, 'left_bf_was_attacking');
        removeInternalTag(card, 'died_with_blitz');
        removeInternalTag(card, 'oko_elk');
        removeInternalTag(card, 'oko_elk_turn');
        removeInternalTag(card, 'oko_elk_seq');
        removeInternalTag(card, 'minas_morgul_wraith');
        removeInternalTag(card, 'cursed_mirror_copy_turn');
        removeInternalTag(card, 'animated_creature_turn');
        removeInternalTag(card, 'chosen_land_type');
        if (!card.attachedTo || !state.players.some((p) => p.id === card.attachedTo)) {
          removeInternalTag(card, 'enchanted_player');
        }
        removeInternalTag(card, 'room_door_0');
        removeInternalTag(card, 'room_door_1');
        removeInternalTag(card, 'imprinted_card_id');
        removeInternalTag(card, 'oring_exiled_id');
        removeInternalTag(card, 'sorceress_queen_eot');
        removeInternalTag(card, 'pupu_base_pow_eot');
        removeInternalTag(card, 'shadow_dragon_eot');
        removeInternalTag(card, 'weeping_angel_not_creature_eot');
        removeInternalTag(card, 'color_override_eot');
        removeInternalTag(card, 'sower_players');
        removeInternalTagsByPrefix(card, 'rose_room_res_t');
        removeInternalTagsByPrefix(card, 'teething_wurmlet_res_t');
        // CR 702.179a / 704.5z: "Start your engines!" sets controller's speed from 0 to 1 ONLY if not ability-stripped (Humility/Dress Down)
        if (permanentHasStartYourEngines(card)) {
          const etbLm = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
          if (!etbLm?.[card.instanceId]?.abilitiesRemoved) {
            ensureStartYourEnginesSpeed(state, card.controllerId);
          }
        }
        // Initialize starting loyalty counters on Planeswalkers entering battlefield (CR 306.5b + CR 614 Doubling Season / Vorinclex ETB!)
        const isActivePw = isActivePlaneswalker(card);
        const rawLoyalty = getActiveFaceLoyalty(card);
        if (!card.faceDown && isActivePw && rawLoyalty) {
          const parsedLoyalty = parseInt(rawLoyalty, 10);
          if (!Number.isNaN(parsedLoyalty) && parsedLoyalty > 0 && !card.counters['loyalty']) {
            if (options.isManualOverride || state.settings.rulesMode === 'full_manual') {
              card.counters['loyalty'] = parsedLoyalty;
            } else {
              const rep = applyCounterReplacements(state, instanceId, 'loyalty', parsedLoyalty, 'etb', {
                actingPlayerId: card.controllerId,
              });
              if (rep.finalAmount > 0) {
                card.counters['loyalty'] = rep.finalAmount;
              }
            }
          }
        }
        // CR 614.1c: Apply enters-with-counters & as-it-enters CDA replacements BEFORE ETB triggers and SBA!
        applyEntersWithCountersAndAsEntersReplacements(state, instanceId, options, fromZone);
      }
      break;
    }
    case 'graveyard': {
      const gy = state.zones.graveyards[ownerZoneId] ?? (state.zones.graveyards[ownerZoneId] = []);
      gy.push(instanceId);
      card.controllerId = card.ownerId;
      break;
    }
    case 'exile': {
      state.zones.exile.push(instanceId);
      card.controllerId = card.ownerId;
      if (kalitasVoidCounter) {
        card.counters['void'] = (card.counters['void'] ?? 0) + 1;
      }
      if (state.status === 'playing' && fromZone !== 'exile') {
        recordCardExiledThisTurn(state);
      }
      break;
    }
    case 'command': {
      const cmd = state.zones.command[ownerZoneId] ?? (state.zones.command[ownerZoneId] = []);
      cmd.push(instanceId);
      card.controllerId = card.ownerId;
      break;
    }
    case 'stack': {
      break;
    }
  }

  // Unconditionally clear stack cast-payment tags on every transition away from stack (preventing stale Verazol / Sunburst tags!)
  if (fromZone === 'stack' && finalZone !== 'stack') {
    removeInternalTag(card, 'cast_mana_spent');
    removeInternalTag(card, 'cast_colors_spent');
    removeInternalTag(card, 'cavern_uncounterable');
    removeInternalTag(card, 'mistrise_uncounterable');
    removeInternalTag(card, 'casting_adventure');
    removeInternalTag(card, 'aftermath_cast');
    if (finalZone !== 'battlefield') {
      removeInternalTag(card, 'cast_dash_turn');
      removeInternalTag(card, 'cast_blitz_turn');
      removeInternalTag(card, 'offspring_paid');
      removeInternalTag(card, 'squad_paid');
      removeInternalTag(card, 'gift_promised');
      removeInternalTag(card, 'gift_pending_kind');
      removeInternalTag(card, 'cast_from_hand');
      removeInternalTag(card, 'evoke_cast');
    }
  }

  if (fromZone === 'battlefield' && replacedZone !== 'battlefield' && !options.isManualOverride) {
    runLtbExileAndReanimateCleanup();
    zoneTriggerHooks?.onLeftBattlefield?.(
      state,
      instanceId,
      previousControllerId,
      options.events ?? [],
      previousActiveFaceIndex
    );
    // CR 400.7: Clear battlefield-only state tags AFTER LTB triggers snapshot/read them
    removeInternalTag(card, 'oko_elk');
    removeInternalTag(card, 'oko_elk_turn');
    removeInternalTag(card, 'oko_elk_seq');
    removeInternalTag(card, 'minas_morgul_wraith');
    removeInternalTag(card, 'cursed_mirror_copy_turn');
    removeInternalTag(card, 'room_door_0');
    removeInternalTag(card, 'room_door_1');
    removeInternalTag(card, 'imprinted_card_id');
  }
  if (
    state.status === 'playing' &&
    !card.isToken &&
    fromZone !== 'graveyard' &&
    replacedZone === 'graveyard' &&
    !options.isManualOverride
  ) {
    zoneTriggerHooks?.onEnteredGraveyard?.(state, instanceId, ownerZoneId, options.events ?? []);
  }
  if (fromZone === 'graveyard' && finalZone !== 'graveyard' && !options.isManualOverride) {
    zoneTriggerHooks?.onLeftGraveyard?.(
      state,
      instanceId,
      card.ownerId,
      options.events ?? [],
      options.batchedGyLeaveKeys
    );
  }
  if (
    (fromZone === 'library' || fromZone === 'graveyard') &&
    finalZone === 'exile' &&
    !options.isManualOverride
  ) {
    zoneTriggerHooks?.onExiledFromLibOrGy?.(
      state,
      card.ownerId,
      fromZone,
      options.events ?? [],
      options.batchedGyLeaveKeys
    );
  }
  if (diedFromBattlefield) {
    if (options.onDied) {
      options.onDied(instanceId, previousControllerId, previousActiveFaceIndex);
    } else if (!options.isManualOverride) {
      zoneTriggerHooks?.onDiedDefault?.(
        state,
        instanceId,
        previousControllerId,
        options.events ?? [],
        previousActiveFaceIndex
      );
    }
  }
  // CR 400.7: Always clear `lastKnownInfo` once a card has entered `hand` or `library` (after LTB hooks read it!)
  if (finalZone === 'hand' || finalZone === 'library') {
    card.lastKnownInfo = undefined;
  }
  if (finalZone === 'battlefield' && fromZone !== 'battlefield' && options.onEnteredBattlefield) {
    options.onEnteredBattlefield(instanceId);
  }
  // Persist (CR 702.79a): Return creature to battlefield under owner's control with a -1/-1 counter
  if (hadPersistEligible && card.zone === 'graveyard') {
    moveCardToZone(state, instanceId, 'battlefield', {
      toOwnerId: card.ownerId,
      events: options.events,
    });
    if (state.cards[instanceId]?.zone === 'battlefield') {
      card.counters['-1/-1'] = (card.counters['-1/-1'] ?? 0) + 1;
      options.events?.push(`${card.card.name} returns to the battlefield via Persist with a -1/-1 counter.`);
    }
  }
  } finally {
    if (shouldClearActiveFace && card.zone !== 'battlefield') {
      card.activeFaceIndex = undefined;
    }
  }
}

/** Deterministically shuffle `playerId`'s library using `state.rngSeed` and clear all library known-card reveals and library peeks. */
export function shufflePlayerLibrary(state: GameState, playerId: string): void {
  // CRITICAL PRIVACY INVARIANT: Any library shuffle closes active library peeks over that player's library
  // so automated shuffles (tutors, fetchlands, mulligans) never re-expose shuffled card positions!
  if (state.activePeeks && state.activePeeks.length > 0) {
    const keptPeeks = state.activePeeks.filter(
      (pk) => !(pk.targetPlayerId === playerId && pk.zone === 'library')
    );
    state.activePeeks = keptPeeks.length > 0 ? keptPeeks : undefined;
  }

  const lib = state.zones.libraries[playerId];
  if (!lib || lib.length === 0) return;

  // CRITICAL PRIVACY INVARIANT: Shuffling a library ALWAYS clears known/revealed memory for every card in it!
  for (const cid of lib) {
    const c = state.cards[cid];
    if (!c) continue;
    c.revealedTo = undefined;
    c.revealedToAll = false;
    c.visibleToPlayerIds = undefined;
    removeInternalTag(c, 'static_top_reveal');
  }

  if (lib.length <= 1) return;
  const { value, nextSeed } = shuffleArray(lib, state.rngSeed);
  state.zones.libraries[playerId] = value;
  state.rngSeed = nextSeed;
}

/** Eliminate a player, clean up their battlefield/stack safely while preserving card conservation (CR 800.4a). */
export function eliminatePlayer(
  state: GameState,
  player: PlayerState,
  reason: NonNullable<PlayerState['eliminatedReason']>,
  events: string[]
): void {
  if (player.eliminated) return;

  const alreadyEliminated = state.players.filter((p) => p.eliminated).length;
  player.eliminated = true;
  player.eliminatedReason = reason;
  player.eliminationOrder = alreadyEliminated + 1;

  const reasonLabel: Record<typeof reason, string> = {
    life: 'reaching 0 or less life',
    commander_damage: `taking ${state.settings.commanderDamageThreshold}+ commander combat damage`,
    poison: `reaching ${state.settings.poisonThreshold}+ poison counters`,
    deck_out: 'attempting to draw from an empty library',
    concede: 'conceding',
    effect: 'a game effect',
  };

  const msg = `${player.name} has been eliminated (${reasonLabel[reason]}).`;
  events.push(msg);
  appendLog(state, 'system', msg, { actorPlayerId: player.id });

  // Clean up stack items owned/controlled by eliminated player (preserving non-token card conservation)
  const keptStack = [];
  for (const item of state.stack) {
    if (item.controllerId === player.id) {
      if (item.kind === 'spell' && state.cards[item.sourceInstanceId]) {
        moveCardToZone(state, item.sourceInstanceId, 'exile', {
          skipCommanderReplacement: false,
          events,
        });
      }
    } else {
      keptStack.push(item);
    }
  }
  state.stack = keptStack;

  // Clean up pending trigger ordering / combat damage assignment owned by the eliminated player (CR 800.4a)
  if (state.pendingTriggerOrder) {
    const filterLiving = (items: StackItem[]) =>
      items.filter((item) => {
        if (item.controllerId === player.id) return false;
        const owner = state.players.find((pl) => pl.id === item.controllerId);
        return Boolean(owner && !owner.eliminated);
      });
    if (state.pendingTriggerOrder.controllerId === player.id) {
      const rem = filterLiving(state.pendingTriggerOrder.remainingQueue ?? []);
      state.pendingTriggerOrder = undefined;
      if (rem.length > 0) {
        flushTriggerQueueAPNAP(state, rem, events);
      }
    } else if (state.pendingTriggerOrder.remainingQueue) {
      const rem = filterLiving(state.pendingTriggerOrder.remainingQueue);
      state.pendingTriggerOrder.remainingQueue = rem.length > 0 ? rem : undefined;
    }
  }
  if (state.pendingDamageAssignment && state.pendingDamageAssignment.playerId === player.id) {
    state.pendingDamageAssignment = undefined;
  }
  if (state.pendingChoice && state.pendingChoice.playerId === player.id) {
    state.pendingChoice = null;
  }
  if (state.passedPriorityPlayerIds.length > 0) {
    state.passedPriorityPlayerIds = state.passedPriorityPlayerIds.filter((id) => id !== player.id);
  }

  // Remove any active combat attackers targeting the eliminated player (CR 800.4a)
  const removedAtkIds = new Set(
    state.combat.attackers
      .filter((a) => a.defendingPlayerId === player.id)
      .map((a) => a.attackerId)
  );
  if (removedAtkIds.size > 0) {
    state.combat.attackers = state.combat.attackers.filter((a) => a.defendingPlayerId !== player.id);
    state.combat.blockers = state.combat.blockers.filter((b) => !removedAtkIds.has(b.blockingAttackerId));
    if (state.combat.attackers.length === 0) {
      state.combat.active = false;
    }
  }

  // CR 800.4a: Clean up battlefield permanents owned or controlled by eliminated player.
  // Compute continuous layers ONCE and batch-remove eliminated player's tokens in O(N) so massive
  // token boards (e.g. 1,000+ Scute Swarms) never degrade into O(N^2) layer/array sweeps!
  const elimLayerMap =
    state.settings.rulesMode !== 'full_manual' && hasActiveLayerEffects(state)
      ? evaluateContinuousEffects(state, { battlefieldOnly: true })
      : null;

  const removedOwnedTokenIds = new Set<string>();
  const nonTokenToExileIds: string[] = [];
  const stolenToReturnIds: string[] = [];

  for (const id of state.zones.battlefield) {
    const inst = state.cards[id];
    if (!inst) continue;
    if (inst.ownerId === player.id) {
      if (inst.isToken) {
        removedOwnedTokenIds.add(id);
      } else {
        nonTokenToExileIds.push(id);
      }
    } else if (inst.controllerId === player.id) {
      if (hasInternalTag(inst, 'entered_under_non_owner')) {
        nonTokenToExileIds.push(id);
      } else {
        stolenToReturnIds.push(id);
      }
    }
  }

  // Fast O(N) batch cleanup for tokens owned by the eliminated player (CR 800.4a: leave game & cease to exist)
  if (removedOwnedTokenIds.size > 0) {
    state.zones.battlefield = state.zones.battlefield.filter((id) => !removedOwnedTokenIds.has(id));
    if (state.combat.attackers.length > 0) {
      state.combat.attackers = state.combat.attackers.filter((a) => !removedOwnedTokenIds.has(a.attackerId));
      for (const atk of state.combat.attackers) {
        if (atk.blockerIds.length > 0) {
          atk.blockerIds = atk.blockerIds.filter((bid) => !removedOwnedTokenIds.has(bid));
        }
      }
    }
    if (state.combat.blockers.length > 0) {
      state.combat.blockers = state.combat.blockers.filter(
        (b) => !removedOwnedTokenIds.has(b.blockerId) && !removedOwnedTokenIds.has(b.blockingAttackerId)
      );
    }
    if (state.combat.attackers.length === 0) {
      state.combat.active = false;
    }
    for (const bfId of state.zones.battlefield) {
      const other = state.cards[bfId];
      if (other && other.attachedTo && removedOwnedTokenIds.has(other.attachedTo)) {
        other.attachedTo = undefined;
      }
    }
    // Single O(E) sweep over exile: return any surviving player's permanent exiled "until leaves" by an eliminated player's token
    const tokenExileReturns: string[] = [];
    for (const exId of state.zones.exile) {
      const exCard = state.cards[exId];
      if (!exCard) continue;
      const exOwner = state.players.find((pl) => pl.id === exCard.ownerId);
      if (!exOwner || exOwner.eliminated) continue;
      const linkedSource = getInternalTagValue(exCard, 'exiled_until_leaves');
      if (linkedSource && removedOwnedTokenIds.has(linkedSource)) {
        tokenExileReturns.push(exId);
      }
    }
    // Build stack/triggerOrder/choice referenced-id set once so token pruning stays O(1) per token
    const referencedIds = new Set<string>();
    for (const item of state.stack) {
      if (item.sourceInstanceId) referencedIds.add(item.sourceInstanceId);
    }
    if (state.pendingTriggerOrder) {
      for (const item of state.pendingTriggerOrder.items) {
        if (item.sourceInstanceId) referencedIds.add(item.sourceInstanceId);
      }
      if (state.pendingTriggerOrder.remainingQueue) {
        for (const item of state.pendingTriggerOrder.remainingQueue) {
          if (item.sourceInstanceId) referencedIds.add(item.sourceInstanceId);
        }
      }
    }
    if (state.pendingChoice?.sourceInstanceId) {
      referencedIds.add(state.pendingChoice.sourceInstanceId);
    }
    for (const tokId of removedOwnedTokenIds) {
      const tok = state.cards[tokId];
      if (!tok) continue;
      if (state.status === 'playing' && !isPhasedOut(tok)) {
        const wasCrea = elimLayerMap?.[tokId]
          ? elimLayerMap[tokId].isCreature
          : isActiveCreature(tok, state.turnNumber);
        if (wasCrea) {
          recordTurnCreatureExiledFromBattlefield(state, tok.controllerId);
        }
      }
      tok.zone = 'exile';
      tok.tapped = false;
      tok.attachedTo = undefined;
      if (!referencedIds.has(tokId)) {
        delete state.cards[tokId];
      }
    }
    for (const exId of tokenExileReturns) {
      const exCard = state.cards[exId];
      if (exCard && exCard.zone === 'exile') {
        removeInternalTag(exCard, 'exiled_until_leaves');
        moveCardToZone(state, exId, 'battlefield', {
          toOwnerId: exCard.ownerId,
          events,
          onEnteredBattlefield: (enteredId) => {
            zoneTriggerHooks?.onEnteredBattlefield?.(state, enteredId, exCard.ownerId, events);
          },
        });
      }
    }
  }

  for (const id of nonTokenToExileIds) {
    if (!state.cards[id]) continue;
    moveCardToZone(state, id, 'exile', {
      skipCommanderReplacement: false,
      precomputedLayerMap: elimLayerMap,
      skipLki: true,
      events,
    });
  }

  for (const id of stolenToReturnIds) {
    const inst = state.cards[id];
    if (!inst || inst.zone !== 'battlefield') continue;
    // Control-changing effects end -> returns to owner's control with summoning sickness & removed from combat!
    inst.controllerId = inst.ownerId;
    inst.summoningSick = isCreature(inst.card);
    removePermanentFromCombat(state, id);
  }

  // CR 725.4: If the player who has the initiative leaves the game, the active player takes the initiative
  // (or the next player in turn order if the active player is the one leaving).
  const curInitId =
    state.markers?.initiativePlayerId ??
    state.players.find((pl) => {
      const a = getStablePlayerTagAnchor(state, pl.id);
      return Boolean(a && getInternalTagValue(a, 'player_initiative') === '1');
    })?.id;
  if (curInitId === player.id) {
    for (const pl of state.players) {
      const a = getStablePlayerTagAnchor(state, pl.id);
      if (a) removeInternalTag(a, 'player_initiative');
    }
    const activePl = state.players[state.activePlayerIndex];
    let nextInitPlayer: PlayerState | undefined =
      activePl && !activePl.eliminated ? activePl : undefined;
    if (!nextInitPlayer) {
      const n = state.players.length;
      for (let offset = 1; offset <= n; offset++) {
        const cand = state.players[(state.activePlayerIndex + offset) % n];
        if (cand && !cand.eliminated) {
          nextInitPlayer = cand;
          break;
        }
      }
    }
    if (nextInitPlayer) {
      if (!state.markers) state.markers = {};
      state.markers.initiativePlayerId = nextInitPlayer.id;
      const newAnchor = getStablePlayerTagAnchor(state, nextInitPlayer.id);
      if (newAnchor) setInternalTag(newAnchor, 'player_initiative', '1');
      events.push(`${nextInitPlayer.name} takes the initiative (CR 725.4).`);
    } else if (state.markers) {
      state.markers.initiativePlayerId = null;
    }
  }

  // Never leave priority pointing at an eliminated player (CR 800.4a / 800.4j)
  if (state.players[state.priorityPlayerIndex]?.eliminated) {
    const n = state.players.length;
    for (let offset = 1; offset <= n; offset++) {
      const idx = (state.priorityPlayerIndex + offset) % n;
      if (!state.players[idx]?.eliminated) {
        state.priorityPlayerIndex = idx;
        break;
      }
    }
  }
}

/** CR 101.2 / 104.3a: Check if `playerId` controls Herald of Eternal Dawn, Platinum Angel, or equipped Cloudsteel Kirin ("You can't lose the game"). */
export function playerCantLoseGame(
  state: GameState,
  playerId: string,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  const resolvedLm =
    layerMap !== undefined
      ? layerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  for (const bfId of state.zones.battlefield) {
    const inst = state.cards[bfId];
    if (!inst || isPhasedOut(inst) || inst.faceDown) continue;
    if (resolvedLm?.[bfId]?.abilitiesRemoved) continue;
    const low = (resolvedLm?.[bfId]?.activeName ?? inst.card.name).trim().toLowerCase();
    if ((low === 'herald of eternal dawn' || low === 'platinum angel') && inst.controllerId === playerId) {
      return true;
    }
    if (low === 'cloudsteel kirin' && inst.attachedTo) {
      const host = state.cards[inst.attachedTo];
      if (host && host.zone === 'battlefield' && !isPhasedOut(host) && host.controllerId === playerId) {
        return true;
      }
    }
  }
  return false;
}

/** CR 101.2: Check if any opponent of `playerId` controls Herald of Eternal Dawn, Platinum Angel, or equipped Cloudsteel Kirin ("your opponents can't win the game"). */
export function playerCantWinGame(
  state: GameState,
  playerId: string,
  layerMap?: ReturnType<typeof evaluateContinuousEffects> | null
): boolean {
  const resolvedLm =
    layerMap !== undefined
      ? layerMap
      : hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  for (const bfId of state.zones.battlefield) {
    const inst = state.cards[bfId];
    if (!inst || isPhasedOut(inst) || inst.faceDown) continue;
    if (resolvedLm?.[bfId]?.abilitiesRemoved) continue;
    const low = (resolvedLm?.[bfId]?.activeName ?? inst.card.name).trim().toLowerCase();
    if ((low === 'herald of eternal dawn' || low === 'platinum angel') && inst.controllerId !== playerId) {
      return true;
    }
    if (low === 'cloudsteel kirin' && inst.attachedTo) {
      const host = state.cards[inst.attachedTo];
      if (host && host.zone === 'battlefield' && !isPhasedOut(host) && host.controllerId !== playerId) {
        return true;
      }
    }
  }
  return false;
}

/** Check and apply win condition for multiplayer (2+ players) or solo concession/elimination. */
export function checkWinCondition(state: GameState, events: string[]): boolean {
  if (state.status === 'finished') return true;

  const alive = state.players.filter((p) => !p.eliminated);

  if (state.players.length === 1) {
    if (alive.length === 0) {
      state.status = 'finished';
      state.completedAt = new Date().toISOString();
      const msg = 'Solo Goldfish session ended.';
      events.push(msg);
      appendLog(state, 'system', msg);
      return true;
    }
    return false;
  }

  if (alive.length <= 1) {
    if (alive.length === 1 && playerCantWinGame(state, alive[0].id)) {
      return false;
    }
    state.status = 'finished';
    state.completedAt = new Date().toISOString();
    if (alive.length === 1) {
      state.winnerId = alive[0].id;
      state.winnerIds = [alive[0].id];
      const msg = `${alive[0].name} wins the game!`;
      events.push(msg);
      appendLog(state, 'system', msg, { actorPlayerId: alive[0].id });
    } else {
      state.winnerIds = [];
      const msg = 'The game ended in a draw!';
      events.push(msg);
      appendLog(state, 'system', msg);
    }
    return true;
  }

  return false;
}

/**
 * Run all MTG State-Based Actions in a fixed-point loop until no more SBAs apply (CR 704).
 */
export function runStateBasedActions(
  state: GameState,
  events: string[],
  onCreatureDied?: (instanceId: string, controllerId: string, previousActiveFaceIndex?: number) => void
): void {
  if (state.status === 'finished') return;

  for (let pass = 0; pass < 16; pass++) {
    let changed = false;

    // 1. Player elimination checks: life <= 0 (704.5a), deck-out (704.5b), poison >= threshold (704.5c), commander damage >= 21 (704.6c)
    for (const player of state.players) {
      if (player.eliminated) continue;
      if (playerCantLoseGame(state, player.id)) {
        if (player.eliminatedReason === 'deck_out') {
          player.eliminatedReason = undefined;
        }
        continue;
      }

      if (player.eliminatedReason === 'deck_out') {
        eliminatePlayer(state, player, 'deck_out', events);
        changed = true;
        continue;
      }

      if (player.life <= 0) {
        eliminatePlayer(state, player, 'life', events);
        changed = true;
        continue;
      }

      if (player.poison >= state.settings.poisonThreshold) {
        eliminatePlayer(state, player, 'poison', events);
        changed = true;
        continue;
      }

      let lethalCmdDmg = false;
      const cmdDmg = player.commanderDamageTaken;
      const cmdThresh = state.settings.commanderDamageThreshold;
      for (const k in cmdDmg) {
        if (cmdDmg[k] >= cmdThresh) {
          lethalCmdDmg = true;
          break;
        }
      }
      if (lethalCmdDmg) {
        eliminatePlayer(state, player, 'commander_damage', events);
        changed = true;
        continue;
      }
    }

    // 2. Creature lethal damage, <= 0 toughness, Planeswalker 0 loyalty, counter annihilation
    // Snapshot battlefield BEFORE simultaneous SBA deaths so Blood Artist / Zulaport see all dying creatures (CR 603.10a)!
    const bfSnapshot = state.zones.battlefield.slice();
    const sbaDyingIds: Array<{ id: string; msg: string; cardName: string; prevCtrl: string }> = [];

    // 2a. CR 704.5q: +1/+1 and -1/-1 counter annihilation first so layer evaluation sees final counters once
    for (let i = 0; i < bfSnapshot.length; i++) {
      const inst = state.cards[bfSnapshot[i]];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;
      const plus = inst.counters['+1/+1'] ?? 0;
      const minus = inst.counters['-1/-1'] ?? 0;
      if (plus > 0 && minus > 0) {
        const cancel = Math.min(plus, minus);
        inst.counters['+1/+1'] = plus - cancel;
        inst.counters['-1/-1'] = minus - cancel;
        if (inst.counters['+1/+1'] === 0) delete inst.counters['+1/+1'];
        if (inst.counters['-1/-1'] === 0) delete inst.counters['-1/-1'];
        changed = true;
      }
    }

    // Lazily evaluate CR 613 battlefield layers AT MOST ONCE per SBA pass (prevents O(B^3) on big boards!)
    let sbaLayerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
    const getSbaLayerMap = () => {
      if (sbaLayerMap === undefined) {
        sbaLayerMap = hasActiveSbaRelevantLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      }
      return sbaLayerMap;
    };

    const layerMap = bfSnapshot.length > 0 ? getSbaLayerMap() : null;
    // CR 704.5z: If a player has no speed and controls a permanent with "Start your engines!" (e.g. after stealing
    // The Speed Demon or after Humility/Dress Down leaves), that player's speed becomes 1 as a state-based action!
    for (let i = 0; i < bfSnapshot.length; i++) {
      const inst = state.cards[bfSnapshot[i]];
      if (!inst || !permanentHasStartYourEngines(inst)) continue;
      const ctrl = state.players.find((p) => p.id === inst.controllerId && !p.eliminated);
      if (!ctrl || (ctrl.playerCounters?.['speed'] ?? 0) >= 1) continue;
      const syeLayerMap =
        layerMap ?? (hasActiveLayerEffects(state) ? evaluateContinuousEffects(state, { battlefieldOnly: true }) : null);
      if (permanentHasStartYourEngines(inst, syeLayerMap)) {
        ensureStartYourEnginesSpeed(state, ctrl.id);
        changed = true;
      }
    }
    const sbaReadBatch = {};
    for (let i = 0; i < bfSnapshot.length; i++) {
      const id = bfSnapshot[i];
      const inst = state.cards[id];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst)) continue;

      // CR 704.5i: Planeswalker with 0 loyalty goes to owner's graveyard (respect Layer 4 type removal & active DFC face!)
      const isPwNow = layerMap?.[id] ? layerMap[id].isPlaneswalker : isActivePlaneswalker(inst);
      if (isPwNow && (inst.counters['loyalty'] ?? 0) <= 0) {
        sbaDyingIds.push({
          id,
          msg: `${inst.card.name} is put into its owner's graveyard (0 loyalty).`,
          cardName: inst.card.name,
          prevCtrl: inst.controllerId,
        });
        continue;
      }

      // CR 708.2 / 702.122: Check active creatures (respect Layer 4 type removal like Song of the Dryads / Imprisoned in the Moon)
      const isCreaNow = layerMap?.[id] ? layerMap[id].isCreature : isActiveCreature(inst, state.turnNumber);
      if (!isCreaNow) continue;

      const pt = getEffectivePowerToughness(state, id, layerMap, sbaReadBatch);
      if (!pt) continue;

      const tookDeathtouchDamage = Boolean(inst.notes && hasInternalTag(inst, 'deathtouch_damaged'));

      // CR 704.5f: 0 or less toughness ALWAYS puts creature into graveyard (ignores Indestructible!)
      if (pt.toughness <= 0) {
        sbaDyingIds.push({
          id,
          msg: `${inst.card.name} dies (0 toughness).`,
          cardName: inst.card.name,
          prevCtrl: inst.controllerId,
        });
        continue;
      }

      // CR 704.5g & 704.5h: Lethal damage or deathtouch damage since last SBA check (blocked by Indestructible)
      const hasLethalDamage =
        (inst.damageMarked > 0 && inst.damageMarked >= pt.toughness) ||
        (tookDeathtouchDamage && inst.damageMarked > 0);
      // CR 704.5h: Deathtouch lethality ONLY applies at the SBA check immediately after damage was dealt!
      if (tookDeathtouchDamage) {
        removeInternalTag(inst, 'deathtouch_damaged');
      }
      if (hasLethalDamage) {
        const keywords = getEffectiveKeywords(state, id, layerMap, sbaReadBatch);
        if (!hasKeyword(keywords, 'indestructible')) {
          // CR 702.89a: Umbra armor replaces destruction from lethal/deathtouch damage (NOT 0 toughness!)
          if (tryApplyUmbraArmor(state, id, events, onCreatureDied, layerMap)) {
            changed = true;
          } else {
            sbaDyingIds.push({
              id,
              msg: `${inst.card.name} dies from lethal damage.`,
              cardName: inst.card.name,
              prevCtrl: inst.controllerId,
            });
          }
        }
      }
    }

    if (sbaDyingIds.length > 0) {
      changed = true;
      const layerMap = getSbaLayerMap();
      // CR 608.2h / 704: Pre-snapshot LKI for ALL simultaneous dying permanents BEFORE moving any off the battlefield
      // so static anthems / tribal lords dying simultaneously still apply to every dying creature (e.g. Vampire Lord + Elenda)!
      const preDeathLkiMap = new Map<string, CardLastKnownInfo>();
      for (const d of sbaDyingIds) {
        const dyingInst = state.cards[d.id];
        if (!dyingInst || dyingInst.zone !== 'battlefield') continue;
        const layerEntry = layerMap?.[d.id];
        const activeCrea = layerEntry ? layerEntry.isCreature : isActiveCreature(dyingInst, state.turnNumber);
        const activeLand = layerEntry ? layerEntry.isLand : isActiveLand(dyingInst);
        const activeLeg = isActiveLegendary(dyingInst);
        const lkiPt = activeCrea ? getEffectivePowerToughness(state, d.id, layerMap) : null;
        const countersCopy: Record<string, number> = {};
        for (const [ck, cv] of Object.entries(dyingInst.counters)) {
          if (!ck.startsWith('__') && cv > 0) countersCopy[ck] = cv;
        }
        const preKws = getEffectiveKeywords(state, d.id, layerMap);
        const preEtbSeq = getInternalTagValue(dyingInst, 'etb_seq') ?? undefined;
        preDeathLkiMap.set(d.id, {
          power: lkiPt ? Math.max(0, lkiPt.power) : Math.max(0, parseStatNumber(dyingInst.card.power)),
          toughness: lkiPt ? Math.max(0, lkiPt.toughness) : Math.max(0, parseStatNumber(dyingInst.card.toughness)),
          manaValue: Math.max(0, dyingInst.card.cmc ?? 0),
          isCreature: activeCrea,
          isLand: activeLand,
          isLegendary: activeLeg,
          activeFaceIndex: dyingInst.activeFaceIndex ?? 0,
          controllerId: d.prevCtrl,
          counters: Object.keys(countersCopy).length > 0 ? countersCopy : undefined,
          keywords: preKws.length > 0 ? preKws : [],
          etbSeq: preEtbSeq,
        });
      }

      if (sbaDyingIds.length === 1) {
        const d = sbaDyingIds[0];
        const deadInst = state.cards[d.id];
        const deadBlocked = Boolean(deadInst?.faceDown || layerMap?.[d.id]?.abilitiesRemoved);
        events.push(d.msg);
        appendLog(state, 'zone', d.msg, { cardName: d.cardName, instanceId: d.id });
        moveCardToZone(state, d.id, 'graveyard', {
          precomputedLki: preDeathLkiMap.get(d.id),
          precomputedAbilitiesRemoved: deadBlocked,
          events,
          onDied: onCreatureDied
            ? (deadId, deadCtrl, prevFace) => {
                if ((deadBlocked || prevFace !== undefined) && zoneTriggerHooks?.onSimultaneousBatchDied) {
                  zoneTriggerHooks.onSimultaneousBatchDied(
                    state,
                    [
                      {
                        instanceId: deadId,
                        controllerId: deadCtrl,
                        abilitiesRemoved: deadBlocked || undefined,
                        previousActiveFaceIndex: prevFace,
                      },
                    ],
                    [],
                    events
                  );
                } else {
                  onCreatureDied(deadId, deadCtrl, prevFace);
                }
              }
            : undefined,
        });
      } else {
        // Compute pre-death observers ONCE filtering out phased-out, face-down, and Layer 6 abilitiesRemoved permanents!
        const preDeathObservers = bfSnapshot
          .map((id) => state.cards[id])
          .filter(
            (c): c is CardInstance =>
              Boolean(
                c &&
                  c.zone === 'battlefield' &&
                  !isPhasedOut(c) &&
                  !c.faceDown &&
                  !layerMap?.[c.instanceId]?.abilitiesRemoved
              )
          )
          .map((c) => ({
            instanceId: c.instanceId,
            controllerId: c.controllerId,
            activeFaceIndex: c.activeFaceIndex,
          }));
        const actuallyDied: Array<{
          instanceId: string;
          controllerId: string;
          abilitiesRemoved?: boolean;
          previousActiveFaceIndex?: number;
        }> = [];
        for (const d of sbaDyingIds) {
          events.push(d.msg);
          appendLog(state, 'zone', d.msg, { cardName: d.cardName, instanceId: d.id });
          const dyingInst = state.cards[d.id];
          const isTok = Boolean(dyingInst?.isToken);
          const abilitiesRemoved = Boolean(dyingInst?.faceDown || layerMap?.[d.id]?.abilitiesRemoved);
          moveCardToZone(state, d.id, 'graveyard', {
            precomputedLki: preDeathLkiMap.get(d.id),
            events,
            onDied: (deadId, deadCtrl, prevFace) => {
              if (isTok) {
                // Tokens cease to exist right after moveCardToZone returns; fire immediately for token
                if (onCreatureDied) {
                  if (zoneTriggerHooks?.onSimultaneousBatchDied) {
                    zoneTriggerHooks.onSimultaneousBatchDied(
                      state,
                      [
                        {
                          instanceId: deadId,
                          controllerId: deadCtrl,
                          abilitiesRemoved,
                          previousActiveFaceIndex: prevFace,
                        },
                      ],
                      preDeathObservers,
                      events
                    );
                  } else {
                    onCreatureDied(deadId, deadCtrl, prevFace);
                  }
                }
              } else {
                actuallyDied.push({
                  instanceId: deadId,
                  controllerId: deadCtrl,
                  abilitiesRemoved,
                  previousActiveFaceIndex: prevFace,
                });
              }
            },
          });
        }
        if (actuallyDied.length > 0 && onCreatureDied) {
          if (zoneTriggerHooks?.onSimultaneousBatchDied) {
            zoneTriggerHooks.onSimultaneousBatchDied(state, actuallyDied, preDeathObservers, events);
          } else {
            for (const d of actuallyDied) {
              onCreatureDied(d.instanceId, d.controllerId, d.previousActiveFaceIndex);
            }
          }
        }
      }
    }

    // 3. Legend rule (CR 704.5j): keep newest duplicate legendary permanent (honoring Clone copied names, Spark Double nonlegendary, Mirror Gallery & Sakashima of a Thousand Faces!)
    const bfForLegends = state.zones.battlefield;
    if (
      sbaLayerMap === undefined &&
      bfForLegends.length > 0 &&
      (hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state))
    ) {
      sbaLayerMap = evaluateContinuousEffects(state, { battlefieldOnly: true });
    }
    let mirrorGalleryActive = false;
    const sakashimaExemptControllers = new Set<string>();
    for (let i = 0; i < bfForLegends.length; i++) {
      const id = bfForLegends[i];
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst) || inst.faceDown) continue;
      if (sbaLayerMap?.[id]?.abilitiesRemoved) continue;
      const nLow = (sbaLayerMap?.[id]?.activeName ?? inst.card.name).trim().toLowerCase();
      const printedNameLow = inst.card.name.trim().toLowerCase();
      if (nLow === 'mirror gallery') {
        mirrorGalleryActive = true;
        break;
      }
      // Sakashima of a Thousand Faces & Mirror Box: "The 'legend rule' doesn't apply to permanents you control."
      if (
        nLow === 'sakashima of a thousand faces' ||
        printedNameLow === 'sakashima of a thousand faces' ||
        nLow === 'mirror box'
      ) {
        sakashimaExemptControllers.add(inst.controllerId);
      }
    }

    let legendsByControllerAndName: Map<string, string | string[]> | null = null;
    let hasDuplicateLegend = false;
    if (!mirrorGalleryActive) {
      for (let i = 0; i < bfForLegends.length; i++) {
        const id = bfForLegends[i];
        const inst = state.cards[id];
        if (!inst || isPhasedOut(inst) || inst.faceDown) continue;
        if (sakashimaExemptControllers.has(inst.controllerId)) continue;
        if (hasInternalTag(inst, 'nonlegendary_copy') || getInternalTagValue(inst, 'nonlegendary_clone') === '1') {
          continue;
        }
        const comp = sbaLayerMap?.[id];
        const isCloneActive = (inst.counters?.['__sakashima_clone_active'] ?? 0) > 0;
        const copyLegTag = isCloneActive ? getInternalTagValue(inst, 'sakashima_copy_legendary') : null;
        const isLeg = comp
          ? comp.supertypes.includes('Legendary')
          : copyLegTag !== null
            ? copyLegTag === '1'
            : isActiveLegendary(inst);
        if (!isLeg) continue;
        // Sakashima the Impostor keeps its own name ("except its name is Sakashima the Impostor"), avoiding Legend Rule collision with the copied creature!
        const isSakashimaImpostor = inst.card.name.trim().toLowerCase() === 'sakashima the impostor';
        const effectiveName = (
          isSakashimaImpostor
            ? inst.card.name
            : comp?.activeName !== undefined
              ? comp.activeName
              : (getInternalTagValue(inst, 'sakashima_copy_name') ?? inst.card.name)
        ).trim().toLowerCase();
        // Nameless permanents (e.g. clone of a face-down creature) cannot share a name for the Legend Rule (CR 201.2a).
        if (!effectiveName) continue;
        const key = `${inst.controllerId}::${effectiveName}`;
        if (!legendsByControllerAndName) {
          legendsByControllerAndName = new Map();
          legendsByControllerAndName.set(key, id);
        } else {
          const existing = legendsByControllerAndName.get(key);
          if (existing === undefined) {
            legendsByControllerAndName.set(key, id);
          } else if (typeof existing === 'string') {
            legendsByControllerAndName.set(key, [existing, id]);
            hasDuplicateLegend = true;
          } else {
            existing.push(id);
            hasDuplicateLegend = true;
          }
        }
      }
    }

    if (hasDuplicateLegend && legendsByControllerAndName) {
      for (const [, entry] of legendsByControllerAndName) {
        if (typeof entry === 'string') continue;
        for (let r = 0; r < entry.length - 1; r++) {
          const remId = entry[r];
          const inst = state.cards[remId];
          if (!inst) continue;
          const msg = `Legend rule: ${inst.card.name} is put into its owner's graveyard.`;
          events.push(msg);
          appendLog(state, 'zone', msg, {
            actorPlayerId: inst.controllerId,
            cardName: inst.card.name,
            instanceId: remId,
          });
          moveCardToZone(state, remId, 'graveyard', { events, onDied: onCreatureDied });
          changed = true;
        }
      }
    }

    // 4. CR 704.5m / 704.5n: Unattached/illegally-attached Auras go to graveyard; Equipment detaches from non-creatures
    // Reuse `sbaLayerMap` from step 2 if nothing changed in steps 2-3!
    let auraLayerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined =
      !changed && sbaLayerMap !== undefined ? sbaLayerMap : undefined;
    const bfForAuras = changed ? state.zones.battlefield.slice() : bfSnapshot;
    for (let i = 0; i < bfForAuras.length; i++) {
      const id = bfForAuras[i];
      const inst = state.cards[id];
      if (!inst || isPhasedOut(inst)) continue;
      if (isActiveAura(inst)) {
        const activeAuraTypeLine = getActiveFaceTypeLine(inst).toLowerCase();
        const activeAuraOracle =
          inst.activeFaceIndex !== undefined && inst.card.cardFaces?.[inst.activeFaceIndex]
            ? inst.card.cardFaces[inst.activeFaceIndex].oracleText ?? ''
            : inst.card.oracleText ?? '';
        const isAttachedToAlivePlayer = Boolean(
          inst.attachedTo &&
            state.players.some((p) => p.id === inst.attachedTo && !p.eliminated) &&
            (/enchant\s+(?:target\s+)?(?:player|opponent)/i.test(activeAuraOracle) ||
              activeAuraTypeLine.includes('curse'))
        );
        if (isAttachedToAlivePlayer) {
          continue;
        }
        const host = inst.attachedTo ? state.cards[inst.attachedTo] : undefined;
        if (host && auraLayerMap === undefined) {
          auraLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
        }
        if (
          !host ||
          !isLegalAuraHost(
            inst,
            host,
            auraLayerMap,
            state.turnNumber,
            getEffectiveKeywords(state, host.instanceId, auraLayerMap),
            state
          )
        ) {
          const auraNameLower = inst.card.name.trim().toLowerCase();
          const isGyReanimateAura =
            auraNameLower === 'animate dead' ||
            auraNameLower === 'dance of the dead' ||
            auraNameLower === 'necromancy' ||
            /enchant\s+creature\s+card\s+in\s+a\s+graveyard/i.test(inst.card.oracleText ?? '');
          const hasPendingEtbOnStack =
            isGyReanimateAura &&
            state.stack.some(
              (si) => si.kind === 'triggered_ability' && si.sourceInstanceId === id
            );
          if (hasPendingEtbOnStack) {
            continue;
          }
          // Preserve inst.attachedTo into moveCardToZone so Control Magic returns host control,
          // and pass onDied so Auras like Rancor fire their dies trigger (CR 704.5m)!
          moveCardToZone(state, id, 'graveyard', { events, onDied: onCreatureDied });
          auraLayerMap = undefined;
          changed = true;
        }
      } else if (inst.attachedTo) {
        const host = state.cards[inst.attachedTo];
        if (host && auraLayerMap === undefined) {
          auraLayerMap = hasActiveLayerEffects(state)
            ? evaluateContinuousEffects(state, { battlefieldOnly: true })
            : null;
        }
        const hostIsCreature = host
          ? auraLayerMap?.[host.instanceId]
            ? auraLayerMap[host.instanceId].isCreature
            : isActiveCreature(host, state.turnNumber)
          : false;
        if (!host || host.zone !== 'battlefield' || !hostIsCreature) {
          inst.attachedTo = undefined;
          changed = true;
        }
      }
    }

    // 5. CR 704.5d / CR 707.10f / CR 608.2h: Remove stray tokens outside battlefield, preserving ONLY
    //    tokens still actively referenced as `sourceInstanceId` by a live StackItem, pendingTriggerOrder, or pendingChoice (LKI)!
    let activeStackSourceIds: Set<string> | null = null;
    const getActiveStackSourceIds = (): Set<string> => {
      if (!activeStackSourceIds) {
        activeStackSourceIds = new Set<string>();
        for (let si = 0; si < state.stack.length; si++) {
          const sid = state.stack[si].sourceInstanceId;
          if (sid) activeStackSourceIds.add(sid);
        }
        if (state.pendingTriggerOrder) {
          for (const item of state.pendingTriggerOrder.items) {
            if (item.sourceInstanceId) activeStackSourceIds.add(item.sourceInstanceId);
          }
          if (state.pendingTriggerOrder.remainingQueue) {
            for (const item of state.pendingTriggerOrder.remainingQueue) {
              if (item.sourceInstanceId) activeStackSourceIds.add(item.sourceInstanceId);
            }
          }
        }
        if (state.pendingChoice?.sourceInstanceId) {
          activeStackSourceIds.add(state.pendingChoice.sourceInstanceId);
        }
      }
      return activeStackSourceIds;
    };
    for (const id in state.cards) {
      const inst = state.cards[id];
      if (!inst.isToken || inst.zone === 'battlefield') continue;
      if (getActiveStackSourceIds().has(id)) continue;
      removeCardFromAllZones(state, id);
      delete state.cards[id];
      changed = true;
    }

    // 5b. CR 603.8 Dark Depths state-triggered ability: when any battlefield permanent whose effective name is
    // "Dark Depths" (including Dark Depths under Solemnity OR Thespian's Stage copying Dark Depths!) has 0 ice
    // counters and its abilities are NOT removed (e.g. NOT under Blood Moon / Harbinger / Humility / face-down /
    // phased out), sacrifice it first (preventing infinite Marit Lage loops!) and create Marit Lage (20/20 flying indestructible)!
    const ddSnap = state.zones.battlefield.slice();
    for (let i = 0; i < ddSnap.length; i++) {
      const id = ddSnap[i];
      const inst = state.cards[id];
      if (!inst || inst.zone !== 'battlefield' || isPhasedOut(inst) || inst.faceDown) continue;
      if ((inst.counters['ice'] ?? 0) > 0) continue;
      const isPotentialDd =
        inst.card.name.trim().toLowerCase() === 'dark depths' ||
        (inst.counters?.['__sakashima_clone_active'] ?? 0) > 0 ||
        getInternalTagValue(inst, 'sakashima_copy_name')?.trim().toLowerCase() === 'dark depths' ||
        getInternalTagValue(inst, 'clone_name')?.trim().toLowerCase() === 'dark depths';
      if (!isPotentialDd) continue;
      const ddLayerMap =
        hasActiveLayerEffects(state) || boardMayHaveAbilityRemoval(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
      const lChars = ddLayerMap?.[id];
      const effName = (
        lChars?.activeName ??
        getInternalTagValue(inst, 'sakashima_copy_name') ??
        getInternalTagValue(inst, 'clone_name') ??
        inst.card.name
      )
        .trim()
        .toLowerCase();
      if (effName !== 'dark depths') continue;
      if (lChars?.abilitiesRemoved) continue;

      const ddCtrl = inst.controllerId;
      moveCardToZone(state, id, 'graveyard', { events });
      zoneTriggerHooks?.onSacrificed?.(state, id, ddCtrl, events);
      const tokRep = applyTokenReplacements(state, ddCtrl, 1, {
        isCreatureToken: true,
        tokenName: 'Marit Lage',
      });
      for (let ti = 0; ti < tokRep.finalCount; ti++) {
        const tokId = `tok_marit_${state.actionSequence}_${Object.keys(state.cards).length}`;
        const tok = createTokenCardInstance({
          instanceId: tokId,
          controllerId: ddCtrl,
          name: 'Marit Lage',
          power: 20,
          toughness: 20,
          colors: ['B'],
          typeLine: 'Legendary Token Creature — Avatar',
          keywords: ['Flying', 'Indestructible'],
          turnNumber: state.turnNumber,
        });
        state.cards[tokId] = tok;
        state.zones.battlefield.push(tokId);
        zoneTriggerHooks?.onEnteredBattlefield?.(state, tokId, ddCtrl, events);
      }
      const msg = `${inst.card.name} has no ice counters — sacrificed to create Marit Lage (20/20 flying indestructible Avatar)!`;
      events.push(msg);
      appendLog(state, 'ability', msg, { actorPlayerId: ddCtrl, cardName: inst.card.name, instanceId: id });
      changed = true;
    }

    // 6. Check win condition
    if (checkWinCondition(state, events)) break;

    if (!changed) break;
  }
}

/** Check if a target permanent can be legally targeted by `sourceControllerId` (enforces Phasing, Shroud & Hexproof). */
export function canTargetPermanent(
  state: GameState,
  targetInstanceId: string,
  sourceControllerId: string,
  precomputedLayerMap?: Record<string, { keywords: string[]; abilitiesRemoved: boolean; isCreature?: boolean }> | null,
  batchCacheKey?: object | null
): boolean {
  const target = state.cards[targetInstanceId];
  if (!target || target.zone !== 'battlefield' || isPhasedOut(target)) return false;

  let lm: Record<string, { keywords: string[]; abilitiesRemoved: boolean; isCreature?: boolean }> | null | undefined =
    precomputedLayerMap;
  const getLm = () => {
    if (lm === undefined) {
      lm =
        boardMayHaveAbilityRemoval(state) || hasActiveLayerEffects(state)
          ? evaluateContinuousEffects(state, { battlefieldOnly: true })
          : null;
    }
    return lm;
  };

  // Shielding Plax: "Enchanted creature can't be the target of spells or abilities your opponents control."
  // (NOT Hexproof — ignores Glaring Spotlight / Nowhere to Run and checks Shielding Plax's controller!)
  for (const bfId of state.zones.battlefield) {
    const att = state.cards[bfId];
    if (!att || isPhasedOut(att) || att.faceDown || att.attachedTo !== targetInstanceId) continue;
    if (att.card.name.trim().toLowerCase() !== 'shielding plax') continue;
    if (getLm()?.[bfId]?.abilitiesRemoved) continue;
    if (att.controllerId !== sourceControllerId) {
      return false;
    }
  }

  const kws = getEffectiveKeywords(state, targetInstanceId, lm, batchCacheKey);
  if (hasKeyword(kws, 'shroud')) return false;
  if (hasKeyword(kws, 'hexproof') && target.controllerId !== sourceControllerId) {
    // Glaring Spotlight (your spells/abilities) & Nowhere to Run (ANY player's spells/abilities against its controller's opponents' creatures)
    let hasBypassCandidate = false;
    for (const bfId of state.zones.battlefield) {
      const p = state.cards[bfId];
      if (!p || isPhasedOut(p) || p.faceDown) continue;
      const pLow = p.card.name.trim().toLowerCase();
      if (
        (pLow === 'glaring spotlight' && p.controllerId === sourceControllerId) ||
        (pLow === 'nowhere to run' && p.controllerId !== target.controllerId)
      ) {
        hasBypassCandidate = true;
        break;
      }
    }
    let hexproofBypassed = false;
    if (hasBypassCandidate) {
      const resolvedLm = getLm();
      const targetIsCrea = resolvedLm?.[targetInstanceId]?.isCreature ?? isActiveCreature(target, state.turnNumber);
      if (targetIsCrea) {
        hexproofBypassed = state.zones.battlefield.some((bfId) => {
          const p = state.cards[bfId];
          if (!p || isPhasedOut(p) || p.faceDown) return false;
          if (resolvedLm?.[bfId]?.abilitiesRemoved) return false;
          const pLow = p.card.name.trim().toLowerCase();
          if (pLow === 'glaring spotlight' && p.controllerId === sourceControllerId) return true;
          if (pLow === 'nowhere to run' && p.controllerId !== target.controllerId) return true;
          return false;
        });
      }
    }
    if (!hexproofBypassed) return false;
  }
  return true;
}

const PLAYER_SHROUD_NAMES = new Set(['solitary confinement', 'ivory mask', 'true believer']);
const PLAYER_HEXPROOF_NAMES = new Set([
  'leyline of sanctity',
  'witchbane orb',
  'aegis of the gods',
  'crystal barricade',
  'orbs of warding',
  'shalai, voice of plenty',
  'sigarda, font of blessings',
  'metropolis reformer',
  'imperial mask',
  'tamiyo, collector of tales',
]);

function permanentGrantsStaticPlayerProtection(
  perm: CardInstance,
  kind: 'shroud' | 'hexproof',
  activeNameOverride?: string
): boolean {
  const n = (activeNameOverride ?? perm.card.name).trim().toLowerCase();
  if (kind === 'shroud' && PLAYER_SHROUD_NAMES.has(n)) return true;
  if (kind === 'hexproof' && PLAYER_HEXPROOF_NAMES.has(n)) return true;
  const oracle = getActiveFaceOracleText(perm);
  if (!oracle) return false;
  const pat =
    kind === 'shroud'
      ? /\byou\s+have\s+shroud\b/i
      : /\byou\s+(?:and\s+[^.\n]+\s+)?have\s+hexproof\b/i;
  if (!pat.test(oracle)) return false;
  for (const rawLine of oracle.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!pat.test(line)) continue;
    // Ignore triggered, activated, or temporary EOT lines — match only static continuous abilities
    if (/^(?:when|whenever|at\s+the\s+beginning)\b/i.test(line)) continue;
    if (line.includes(':') || /\buntil\s+end\s+of\s+turn\b/i.test(line)) continue;
    if (/\bif\s+/i.test(line) && !/^as\s+long\s+as\b/i.test(line)) continue;
    return true;
  }
  return false;
}

/**
 * CR 702.18a / CR 702.11c: Check if `targetPlayerId` can be legally targeted by `sourceControllerId`
 * (enforcing elimination, player Shroud, and opponent-only player Hexproof such as Leyline of Sanctity /
 * Shalai / Crystal Barricade / Metropolis Reformer — including Clones! — respecting Layer 6 ability removal, face-down, and phasing).
 */
export function canTargetPlayer(
  state: GameState,
  targetPlayerId: string,
  sourceControllerId: string,
  precomputedLayerMap?: Record<string, { abilitiesRemoved: boolean; activeName?: string }> | null
): boolean {
  const player = state.players.find((p) => p.id === targetPlayerId && !p.eliminated);
  if (!player) return false;
  const isOpponentSource = targetPlayerId !== sourceControllerId;
  let hasCandidate = false;
  for (const bfId of state.zones.battlefield) {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== targetPlayerId) continue;
    if (
      (p.counters?.['__sakashima_clone_active'] ?? 0) > 0 ||
      permanentGrantsStaticPlayerProtection(p, 'shroud') ||
      (isOpponentSource && permanentGrantsStaticPlayerProtection(p, 'hexproof'))
    ) {
      hasCandidate = true;
      break;
    }
  }
  if (!hasCandidate) return true;
  const lm =
    precomputedLayerMap !== undefined
      ? precomputedLayerMap
      : boardMayHaveAbilityRemoval(state) || hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
  for (const bfId of state.zones.battlefield) {
    const p = state.cards[bfId];
    if (!p || isPhasedOut(p) || p.faceDown || p.controllerId !== targetPlayerId) continue;
    if (lm?.[bfId]?.abilitiesRemoved) continue;
    const effName = lm?.[bfId]?.activeName ?? p.card.name;
    if (permanentGrantsStaticPlayerProtection(p, 'shroud', effName)) return false;
    if (isOpponentSource && permanentGrantsStaticPlayerProtection(p, 'hexproof', effName)) return false;
  }
  return true;
}
