import type { CardData, CardInstance, GameState, PeekSession, PlayerPrivateView } from '@/types';
import {
  boardMayHaveAbilityRemoval,
  effectBelongsToActiveFace,
  getActiveFaceName,
  getActiveFaceOracleText,
  hasActiveLayerEffects,
  isActiveCreature,
  isActiveLand,
} from './cardUtils';
import { compileCard } from './compiler';
import { evaluateContinuousEffects } from './layers';
import { isPhasedOut } from './replacements';
import { hasInternalTag, removeInternalTag, setInternalTag } from './sba';

const HIDDEN_CARD_DATA: CardData = {
  id: 'hidden',
  oracleId: 'hidden',
  name: 'Hidden Card',
  manaCost: '',
  cmc: 0,
  typeLine: 'Hidden',
  oracleText: '',
  colors: [],
  colorIdentity: [],
  keywords: [],
  legalities: {},
  set: '',
  collectorNumber: '',
  layout: 'normal',
};

const OPPONENTS_REVEAL_HAND_NAMES = new Set<string>([
  'telepathy',
  "seer's vision",
]);

const ALL_PLAYERS_REVEAL_HAND_NAMES = new Set<string>([
  'revelation',
  "zur's weirding",
  'wandering eye',
]);

const OWN_TOP_LIB_REVEALED_NAMES = new Set<string>([
  'courser of kruphix',
  'oracle of mul daya',
  'future sight',
  'magus of the future',
  "garruk's horde",
  'melek, izzet paragon',
]);

const ALL_TOP_LIB_REVEALED_NAMES = new Set<string>([
  'lantern of insight',
  'field of dreams',
  'wizened snitches',
]);

const OWN_TOP_LIB_LOOK_NAMES = new Set<string>([
  "bolas's citadel",
  'experimental frenzy',
  'vizier of the menagerie',
  'realmwalker',
  'mystic forge',
  'augur of autumn',
  'elsha of the infinite',
  'radha, heart of keld',
  'galea, kindler of hope',
  'the reality chip',
]);

/**
 * Normalize an active-face Oracle line for static reveal detection:
 * strips parenthetical reminder text and optional ability-word prefixes (e.g. "Radar Sense — ")
 * while preserving condition/trigger prefixes ("Whenever ", "Solved — ", "As long as ", "{T}:")
 * so non-static abilities NEVER falsely match as unconditional static reveals!
 */
function normalizeStaticAbilityLine(rawLine: string): string {
  const noReminder = rawLine.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!noReminder) return '';
  // Do NOT strip "solved —" / "metalcraft —" / "delirium —" / "threshold —" conditional gates!
  const awMatch = noReminder.match(/^([a-z0-9'\s-]{2,28})\s+—\s+(.+)$/);
  if (awMatch) {
    const prefix = awMatch[1].trim();
    if (
      prefix === 'solved' ||
      prefix === 'to solve' ||
      prefix === 'metalcraft' ||
      prefix === 'delirium' ||
      prefix === 'threshold' ||
      prefix === 'ferocious' ||
      prefix === 'formidable' ||
      prefix === 'coven' ||
      prefix === 'descend' ||
      prefix === 'max speed'
    ) {
      return noReminder;
    }
    return awMatch[2].trim();
  }
  return noReminder;
}

function makeRedactedInstance(
  instanceId: string,
  ownerId: string,
  zone: 'hand' | 'library'
): CardInstance {
  return {
    instanceId,
    card: { ...HIDDEN_CARD_DATA, colors: [], colorIdentity: [], keywords: [], legalities: {} },
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: {},
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: false,
    automationTier: 'manual',
    grantedKeywords: [],
    tempGrantedKeywords: [],
    faceDown: true,
  };
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface StaticRevealExposure {
  /** Hand cards currently exposed to all players via active battlefield permanents (e.g. Telepathy, Revelation). */
  publicHandCardIds: Set<string>;
  /** Top-of-library cards currently exposed to all players via active battlefield permanents (e.g. Courser of Kruphix). */
  publicTopLibraryCardIds: Set<string>;
  /** Top-of-library cards viewable ONLY by their controller (e.g. Bolas's Citadel, Mystic Forge). */
  privateLibraryByPlayer: Map<string, Set<string>>;
}

const cardMayRevealCache = new WeakMap<CardData, { name: string; oracleText: string | undefined; cardFaces: CardData['cardFaces']; mayReveal: boolean }>();

function cardMayRevealStatically(card: CardData): boolean {
  const cached = cardMayRevealCache.get(card);
  if (
    cached &&
    cached.name === card.name &&
    cached.oracleText === card.oracleText &&
    cached.cardFaces === card.cardFaces
  ) {
    return cached.mayReveal;
  }
  let mayReveal = false;
  const checkText = (name: string, oracle: string | undefined): boolean => {
    const lowName = name.toLowerCase();
    if (
      OPPONENTS_REVEAL_HAND_NAMES.has(lowName) ||
      ALL_PLAYERS_REVEAL_HAND_NAMES.has(lowName) ||
      OWN_TOP_LIB_REVEALED_NAMES.has(lowName) ||
      ALL_TOP_LIB_REVEALED_NAMES.has(lowName) ||
      OWN_TOP_LIB_LOOK_NAMES.has(lowName) ||
      lowName === 'case of the locked hothouse'
    ) {
      return true;
    }
    if (!oracle) return false;
    const low = oracle.toLowerCase();
    return (
      low.includes('hands revealed') ||
      low.includes('hand revealed') ||
      low.includes('top card of') ||
      low.includes('library')
    );
  };
  if (checkText(card.name, card.oracleText)) {
    mayReveal = true;
  } else if (card.cardFaces && card.cardFaces.length > 0) {
    for (const face of card.cardFaces) {
      if (checkText(face.name ?? '', face.oracleText)) {
        mayReveal = true;
        break;
      }
    }
  }
  cardMayRevealCache.set(card, {
    name: card.name,
    oracleText: card.oracleText,
    cardFaces: card.cardFaces,
    mayReveal,
  });
  return mayReveal;
}

/**
 * Inspect active battlefield permanents (honoring phased-out, face-down, and Layer 6 ability removal)
 * to determine which hand/top-of-library cards are currently exposed by static abilities such as
 * *Telepathy*, *Revelation*, *Courser of Kruphix*, *Future Sight*, or *Lantern of Insight*.
 */
export function computeStaticRevealExposure(state: GameState): StaticRevealExposure {
  const publicHandCardIds = new Set<string>();
  const publicTopLibraryCardIds = new Set<string>();
  const privateLibraryByPlayer = new Map<string, Set<string>>();

  let layerMap: ReturnType<typeof evaluateContinuousEffects> | null | undefined;
  const mayRemoveAbilities = boardMayHaveAbilityRemoval(state);
  const hasAbilitiesRemoved = (permId: string): boolean => {
    if (!mayRemoveAbilities) return false;
    if (layerMap === undefined) {
      layerMap = hasActiveLayerEffects(state)
        ? evaluateContinuousEffects(state, { battlefieldOnly: true })
        : null;
    }
    return Boolean(layerMap?.[permId]?.abilitiesRemoved);
  };

  const addPrivateTopFor = (playerId: string) => {
    const topId = state.zones.libraries[playerId]?.[0];
    if (!topId) return;
    let set = privateLibraryByPlayer.get(playerId);
    if (!set) {
      set = new Set<string>();
      privateLibraryByPlayer.set(playerId, set);
    }
    set.add(topId);
  };

  for (const bfId of state.zones.battlefield) {
    const perm = state.cards[bfId];
    if (!perm || perm.faceDown || isPhasedOut(perm)) continue;
    if (!cardMayRevealStatically(perm.card)) continue;

    const pName = getActiveFaceName(perm).toLowerCase();
    const activeOracleRaw = getActiveFaceOracleText(perm);
    const oracle = activeOracleRaw.toLowerCase();

    const maybeRevealsHands =
      OPPONENTS_REVEAL_HAND_NAMES.has(pName) ||
      ALL_PLAYERS_REVEAL_HAND_NAMES.has(pName) ||
      oracle.includes('hands revealed') ||
      oracle.includes('hand revealed');
    const maybeRevealsTop =
      OWN_TOP_LIB_REVEALED_NAMES.has(pName) ||
      ALL_TOP_LIB_REVEALED_NAMES.has(pName) ||
      OWN_TOP_LIB_LOOK_NAMES.has(pName) ||
      pName === 'case of the locked hothouse' ||
      oracle.includes('top card of') ||
      oracle.includes('library');

    if (!maybeRevealsHands && !maybeRevealsTop) continue;
    if (hasAbilitiesRemoved(bfId)) continue;

    // Split active-face Oracle into static ability lines so triggered ("Whenever Gwenom attacks, until end of turn,
    // you may look at the top card..."), activated ("{T}: ..."), unattached equipment ("Equipped creature has ..."),
    // and unsolved Case ("Solved — ...") lines NEVER leak hidden cards when inactive!
    const staticLines = activeOracleRaw
      .split(/\r?\n/)
      .map(normalizeStaticAbilityLine)
      .filter((line) => line.length > 0 && !line.startsWith('when ') && !line.startsWith('whenever ') && !line.startsWith('at the beginning of ') && !line.includes(':'));

    // 1. All players play with hands revealed (Revelation, Zur's Weirding)
    if (
      ALL_PLAYERS_REVEAL_HAND_NAMES.has(pName) ||
      staticLines.some((line) =>
        /^(?:each\s+player|all\s+players|players)\s+plays?\s+with\s+(?:their|his\s+or\s+her)\s+hands?\s+revealed\.?$/.test(
          line
        )
      )
    ) {
      for (const p of state.players) {
        for (const hid of state.zones.hands[p.id] ?? []) {
          publicHandCardIds.add(hid);
        }
      }
    } else if (
      // 2. Opponents play with hands revealed (Telepathy, Seer's Vision)
      OPPONENTS_REVEAL_HAND_NAMES.has(pName) ||
      staticLines.some((line) =>
        /^(?:your\s+)?opponents\s+play\s+with\s+their\s+hands?\s+revealed\.?$/.test(line)
      )
    ) {
      for (const p of state.players) {
        if (p.id === perm.controllerId) continue;
        for (const hid of state.zones.hands[p.id] ?? []) {
          publicHandCardIds.add(hid);
        }
      }
    }

    // 3. All players play with the top card of their libraries revealed (Lantern of Insight, Field of Dreams)
    if (
      ALL_TOP_LIB_REVEALED_NAMES.has(pName) ||
      staticLines.some((line) =>
        /^(?:each\s+player|players)\s+plays?\s+with\s+the\s+top\s+card\s+of\s+(?:their|each\s+player's|his\s+or\s+her)\s+librar(?:y|ies)\s+revealed\.?$/.test(
          line
        )
      )
    ) {
      for (const p of state.players) {
        const topId = state.zones.libraries[p.id]?.[0];
        if (topId) publicTopLibraryCardIds.add(topId);
      }
    } else if (
      // 4. Controller plays with the top card of their library revealed (Courser of Kruphix, Future Sight, Oracle of Mul Daya)
      OWN_TOP_LIB_REVEALED_NAMES.has(pName) ||
      staticLines.some((line) =>
        /^play\s+with\s+the\s+top\s+card\s+of\s+your\s+library\s+revealed\.?$/.test(line)
      )
    ) {
      const topId = state.zones.libraries[perm.controllerId]?.[0];
      if (topId) publicTopLibraryCardIds.add(topId);
    } else if (
      // 5a. Case of the Locked Hothouse: ONLY active once solved (controller controls 7+ lands)
      pName === 'case of the locked hothouse'
    ) {
      let ownLands = 0;
      for (const bid of state.zones.battlefield) {
        const b = state.cards[bid];
        if (b && !b.faceDown && !isPhasedOut(b) && b.controllerId === perm.controllerId && isActiveLand(b)) {
          ownLands += 1;
        }
      }
      if (ownLands >= 7 || (perm.counters['solved'] ?? 0) > 0) {
        addPrivateTopFor(perm.controllerId);
      }
    } else if (
      // 5b. Attached Equipment/Aura granting "Equipped/Enchanted creature has 'You may look at the top card...'" (Glowcap Lantern)
      staticLines.some((line) =>
        /^(?:equipped|enchanted)\s+creature\s+has\s+["“]you\s+may\s+look\s+at\s+the\s+top\s+card\s+of\s+your\s+library\s+any\s+time\.?["”]/.test(
          line
        )
      )
    ) {
      const host = perm.attachedTo ? state.cards[perm.attachedTo] : undefined;
      if (
        host &&
        host.zone === 'battlefield' &&
        !isPhasedOut(host) &&
        isActiveCreature(host, state.turnNumber) &&
        !hasAbilitiesRemoved(host.instanceId)
      ) {
        addPrivateTopFor(host.controllerId);
      }
    } else if (
      // 5c. Controller may unconditionally look at top card of their library any time (private to controller only!)
      OWN_TOP_LIB_LOOK_NAMES.has(pName) ||
      staticLines.some((line) =>
        /^you\s+may\s+look\s+at\s+the\s+top\s+card\s+of\s+your\s+library\s+any\s+time\.?$/.test(line)
      ) ||
      (() => {
        const compiled = compileCard(perm.card);
        return compiled.effects.some(
          (eff) =>
            eff.timing === 'static' &&
            effectBelongsToActiveFace(perm, eff, compiled.effects) &&
            eff.actions.some(
              (act) =>
                act.type === 'scripted_handler' &&
                act.scriptId === 'v4:static:ability:look_top_of_library'
            )
        );
      })()
    ) {
      addPrivateTopFor(perm.controllerId);
    }
  }

  return { publicHandCardIds, publicTopLibraryCardIds, privateLibraryByPlayer };
}

/**
 * Synchronize `card.revealedTo` on hand & top-of-library cards for static continuous reveal
 * permanents (*Telepathy*, *Courser of Kruphix*, *Future Sight*, *Lantern of Insight*).
 *
 * - Cards seen in an opponent's hand under *Telepathy* get `revealedTo: ['all']` (and remain
 *   remembered in hand until they leave hand, just like MTG Arena).
 * - Top-of-library cards exposed purely by *Courser of Kruphix* are tagged internally so if
 *   the card moves deeper into the library or *Courser* leaves the battlefield, the static
 *   top-library reveal is cleanly cleared without ever leaking unrevealed library slots.
 */
export function syncStaticRevealState(state: GameState): void {
  const exposure = computeStaticRevealExposure(state);

  // Clear expired static-only top-of-library reveals (e.g. buried card or Courser removed)
  for (const libIds of Object.values(state.zones.libraries)) {
    for (const cid of libIds) {
      const card = state.cards[cid];
      if (!card) continue;
      if (hasInternalTag(card, 'static_top_reveal') && !exposure.publicTopLibraryCardIds.has(cid)) {
        removeInternalTag(card, 'static_top_reveal');
        card.revealedTo = undefined;
        card.revealedToAll = false;
      }
    }
  }

  // Apply active public hand reveals (Telepathy / Revelation)
  for (const hid of exposure.publicHandCardIds) {
    const card = state.cards[hid];
    if (!card || card.zone !== 'hand') continue;
    if (!card.revealedTo?.includes('all')) {
      card.revealedTo = ['all'];
    }
  }

  // Apply active public top-of-library reveals (Courser of Kruphix / Future Sight / Lantern)
  for (const tid of exposure.publicTopLibraryCardIds) {
    const card = state.cards[tid];
    if (!card || card.zone !== 'library') continue;
    const alreadyExplicit =
      Boolean(card.revealedToAll || card.revealedTo?.includes('all')) &&
      !hasInternalTag(card, 'static_top_reveal');
    if (!alreadyExplicit) {
      card.revealedTo = ['all'];
      setInternalTag(card, 'static_top_reveal', '1');
    }
  }
}

/** Return true when `card` is publicly revealed to every player at the table. */
export function isCardRevealedToAll(state: GameState, card: CardInstance): boolean {
  if (card.revealedToAll || card.revealedTo?.includes('all')) return true;
  if (card.zone === 'hand' || card.zone === 'library') {
    const exposure = computeStaticRevealExposure(state);
    if (card.zone === 'hand' && exposure.publicHandCardIds.has(card.instanceId)) return true;
    if (card.zone === 'library' && exposure.publicTopLibraryCardIds.has(card.instanceId)) return true;
    const peeks = state.activePeeks ?? [];
    for (const pk of peeks) {
      if (pk.revealToAll && pk.cardInstanceIds.includes(card.instanceId)) return true;
    }
  }
  return false;
}

/** Return true when `viewerPlayerId` has genuine visibility of hidden card `card` (hand/library/face-down). */
export function isCardRevealedToPlayer(
  state: GameState,
  card: CardInstance,
  viewerPlayerId: string
): boolean {
  if (isCardRevealedToAll(state, card)) return true;
  if (card.revealedTo?.includes(viewerPlayerId)) return true;
  if (card.visibleToPlayerIds?.includes(viewerPlayerId)) return true;

  if (card.zone === 'library') {
    const exposure = computeStaticRevealExposure(state);
    if (exposure.privateLibraryByPlayer.get(viewerPlayerId)?.has(card.instanceId)) {
      return true;
    }
  }

  const peeks = state.activePeeks ?? [];
  for (const pk of peeks) {
    if (
      (pk.viewerPlayerId === viewerPlayerId || pk.revealToAll) &&
      pk.cardInstanceIds.includes(card.instanceId)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Canonical face-down visibility check for both host-unredacted and redacted client states:
 * - Face-up cards are visible (true).
 * - Redacted placeholders (`Hidden Card`) are never visible (false).
 * - Battlefield face-down permanents are visible to their current controller (CR 708.5).
 * - Otherwise visible strictly when `isCardRevealedToPlayer` is true (e.g. `visibleToPlayerIds`, `revealedTo`, active peek).
 */
export function canPlayerSeeFaceDownCard(
  state: GameState,
  card: CardInstance,
  viewerPlayerId: string
): boolean {
  if (!card.faceDown) return true;
  if (card.card.name === 'Hidden Card') return false;
  if (card.zone === 'battlefield' && card.controllerId === viewerPlayerId) return true;
  return isCardRevealedToPlayer(state, card, viewerPlayerId);
}

/**
 * Return true when at least one player OTHER than `card.ownerId` currently knows/sees this card
 * (used to display the `👁 Known` badge on your own hand/library cards).
 */
export function isCardKnownToOpponents(state: GameState, card: CardInstance): boolean {
  if (isCardRevealedToAll(state, card)) return true;
  if (card.revealedTo?.some((id) => id === 'all' || id !== card.ownerId)) return true;
  if (card.visibleToPlayerIds?.some((id) => id !== card.ownerId)) return true;
  const peeks = state.activePeeks ?? [];
  for (const pk of peeks) {
    if (pk.viewerPlayerId !== card.ownerId && pk.cardInstanceIds.includes(card.instanceId)) {
      return true;
    }
  }
  return false;
}

/**
 * Return all genuinely known/revealed hand cards of `targetPlayerId` visible to `viewerPlayerId`.
 * Safe even on the host client (where `hostFullState` contains unredacted opponent hands) because
 * it strictly filters through `isCardRevealedToPlayer` and never returns unrevealed cards!
 */
export function getKnownHandCardsForViewer(
  state: GameState,
  targetPlayerId: string,
  viewerPlayerId: string
): CardInstance[] {
  const handIds = state.zones.hands[targetPlayerId] ?? [];
  const known: CardInstance[] = [];
  for (const cid of handIds) {
    const card = state.cards[cid];
    if (!card || card.card.name === 'Hidden Card') continue;
    if (targetPlayerId === viewerPlayerId || isCardRevealedToPlayer(state, card, viewerPlayerId)) {
      known.push(card);
    }
  }
  return known;
}

/**
 * Return the top card of `targetPlayerId`'s library ONLY if it is genuinely revealed to `viewerPlayerId`
 * (e.g. *Courser of Kruphix*, *Future Sight*, revealed tutor to top, or manual top reveal).
 */
export function getKnownTopLibraryCardForViewer(
  state: GameState,
  targetPlayerId: string,
  viewerPlayerId: string
): CardInstance | null {
  const topId = state.zones.libraries[targetPlayerId]?.[0];
  if (!topId) return null;
  const card = state.cards[topId];
  if (!card || card.card.name === 'Hidden Card') return null;
  if (isCardRevealedToPlayer(state, card, viewerPlayerId)) {
    return card;
  }
  return null;
}

/**
 * Redact hidden zones (every player's hand and library, decklists, PRNG seed,
 * undo snapshots, and private pending-choice details) before publishing `publicState`
 * to Firestore or sharing across clients. Emits exact per-player `PlayerPrivateView` slices.
 */
export function redactGameStateForPublic(state: GameState): {
  publicState: GameState;
  privateViews: Record<string, PlayerPrivateView>;
} {
  const publicState = deepClone(state);
  const privateViews: Record<string, PlayerPrivateView> = {};
  const timestamp = new Date().toISOString();

  // Never expose full undo snapshots or PRNG seed in public state
  delete publicState.undoHistory;
  publicState.rngSeed = 0;

  // Strip deckCardNames so opponents cannot inspect full 100-card decklists from publicState
  for (const p of publicState.players) {
    delete p.deckCardNames;
  }

  // Evaluate live static reveal permanents (Telepathy, Courser of Kruphix, Bolas's Citadel, etc.)
  const staticExposure = computeStaticRevealExposure(state);

  // Collect cards publicly visible via `revealedToAll`, `revealedTo: ['all']`, static reveal permanents,
  // or an active public peek session.
  const publiclyRevealedIds = new Set<string>();
  for (const [cid, inst] of Object.entries(state.cards)) {
    if (inst.revealedToAll || inst.revealedTo?.includes('all')) {
      publiclyRevealedIds.add(cid);
    }
  }
  for (const hid of staticExposure.publicHandCardIds) {
    publiclyRevealedIds.add(hid);
  }
  for (const tid of staticExposure.publicTopLibraryCardIds) {
    publiclyRevealedIds.add(tid);
  }
  const allPeeks = state.activePeeks ?? [];
  for (const pk of allPeeks) {
    if (pk.revealToAll) {
      for (const cid of pk.cardInstanceIds) {
        publiclyRevealedIds.add(cid);
      }
    }
  }

  // Redact private activePeeks in publicState (clear cardInstanceIds unless revealToAll!)
  if (publicState.activePeeks) {
    publicState.activePeeks = publicState.activePeeks.map((pk) =>
      pk.revealToAll ? pk : { ...pk, cardInstanceIds: [] }
    );
  }

  // Track placeholder IDs assigned to redacted hand & library slots so private reveals
  // (`revealedTo: ['p2']` or `visibleToPlayerIds: ['p2']`) can be mapped cleanly into ONLY `p2`'s view!
  const handSlotPlaceholderByCardId = new Map<string, string>();
  const libSlotPlaceholderByCardId = new Map<string, string>();

  // Pass 1: Redact hands & libraries in `publicState`
  for (const player of state.players) {
    const pid = player.id;
    const realHandIds = state.zones.hands[pid] ?? [];
    const realLibIds = state.zones.libraries[pid] ?? [];

    const redactedHandIds: string[] = [];
    for (let i = 0; i < realHandIds.length; i++) {
      const realId = realHandIds[i];
      const realCard = state.cards[realId];
      if (publiclyRevealedIds.has(realId) && realCard) {
        // Publicly revealed hand card (bounced, revealed tutor, Telepathy, MANUAL_REVEAL_CARDS to all) stays unredacted!
        const cloned = deepClone(realCard);
        if (!cloned.revealedTo?.includes('all')) {
          cloned.revealedTo = ['all'];
        }
        redactedHandIds.push(realId);
        publicState.cards[realId] = cloned;
      } else {
        // Remove real hand card from publicState and substitute opaque redacted placeholder
        delete publicState.cards[realId];
        const placeholderId = `hidden_hand_${pid}_${i}`;
        redactedHandIds.push(placeholderId);
        handSlotPlaceholderByCardId.set(realId, placeholderId);
        publicState.cards[placeholderId] = makeRedactedInstance(placeholderId, pid, 'hand');
      }
    }
    publicState.zones.hands[pid] = redactedHandIds;

    // Replace unrevealed library cards with opaque index placeholders so order & identity cannot be inferred
    const redactedLibIds: string[] = [];
    for (let i = 0; i < realLibIds.length; i++) {
      const realId = realLibIds[i];
      const realCard = state.cards[realId];
      if (publiclyRevealedIds.has(realId) && realCard) {
        // Publicly revealed library card (Courser of Kruphix, Future Sight, revealed top tutor, public peek) stays unredacted!
        const cloned = deepClone(realCard);
        if (!cloned.revealedTo?.includes('all')) {
          cloned.revealedTo = ['all'];
        }
        redactedLibIds.push(realId);
        publicState.cards[realId] = cloned;
      } else {
        delete publicState.cards[realId];
        const placeholderId = `hidden_lib_${pid}_${i}`;
        redactedLibIds.push(placeholderId);
        libSlotPlaceholderByCardId.set(realId, placeholderId);
        publicState.cards[placeholderId] = makeRedactedInstance(placeholderId, pid, 'library');
      }
    }
    publicState.zones.libraries[pid] = redactedLibIds;
  }

  // Pass 2: Build exact per-player `PlayerPrivateView` slices
  for (const player of state.players) {
    const pid = player.id;
    const realHandIds = state.zones.hands[pid] ?? [];

    const handCards: CardInstance[] = [];
    for (const realId of realHandIds) {
      const realCard = state.cards[realId];
      if (!realCard) continue;
      const cloned = deepClone(realCard);
      // Reflect live static public exposure (e.g. opponent's Telepathy) on owner's hand card so they see `👁 Known`!
      if (staticExposure.publicHandCardIds.has(realId) && !cloned.revealedTo?.includes('all')) {
        cloned.revealedTo = ['all'];
      }
      handCards.push(cloned);
    }

    // Collect privately revealed cards for `pid`:
    // 1. Private pending choices (scry / tutor / discard)
    // 2. Face-down permanents on the battlefield controlled by `pid` (CR 708.5: Morph/Disguise/Manifest/Cloak)
    // 3. Cards explicitly visible to `pid` via `revealedTo` or `visibleToPlayerIds`
    // 4. Cards viewable privately via static "look at top of your library" (e.g. Bolas's Citadel)
    // 5. Cards inside active peek sessions owned by `pid` (or public peeks)
    const revealedCards: CardInstance[] = [];
    const knownHandSlotMap: Record<string, string> = {};
    const knownLibrarySlotMap: Record<string, string> = {};
    const handIdSet = new Set(handCards.map((hc) => hc.instanceId));
    const revealedIdSet = new Set<string>();
    const pushRevealed = (cid: string, mapZoneSlot = false) => {
      const c = state.cards[cid];
      if (!c) return;
      if (mapZoneSlot) {
        const handPh = handSlotPlaceholderByCardId.get(cid);
        if (handPh && c.ownerId !== pid) {
          knownHandSlotMap[handPh] = cid;
        }
        const libPh = libSlotPlaceholderByCardId.get(cid);
        if (libPh) {
          knownLibrarySlotMap[libPh] = cid;
        }
      }
      if (handIdSet.has(cid) || revealedIdSet.has(cid)) return;
      revealedIdSet.add(cid);
      revealedCards.push(deepClone(c));
    };

    const pendingChoiceCardIds: string[] = [];
    const isPrivateChoice = Boolean(
      state.pendingChoice &&
        state.pendingChoice.playerId === pid &&
        (state.pendingChoice.kind === 'scry' ||
          state.pendingChoice.kind === 'tutor' ||
          state.pendingChoice.kind === 'discard' ||
          state.pendingChoice.kind === 'mulligan_bottom')
    );

    if (state.pendingChoice && state.pendingChoice.playerId === pid) {
      const choiceIdSet = new Set<string>();
      const pushChoiceId = (cid: string) => {
        if (!state.cards[cid] || choiceIdSet.has(cid)) return;
        choiceIdSet.add(cid);
        pendingChoiceCardIds.push(cid);
        pushRevealed(cid, false);
      };
      const candidateIds = state.pendingChoice.candidateInstanceIds ?? [];
      for (const cid of candidateIds) {
        pushChoiceId(cid);
      }
      for (const opt of state.pendingChoice.options) {
        if (opt.instanceId) {
          pushChoiceId(opt.instanceId);
        }
      }
    }

    for (const [cid, c] of Object.entries(state.cards)) {
      if (c.zone === 'battlefield' && c.faceDown && c.controllerId === pid) {
        pushRevealed(cid, false);
      } else if (
        (c.revealedTo && c.revealedTo.includes(pid)) ||
        (c.visibleToPlayerIds && c.visibleToPlayerIds.includes(pid))
      ) {
        pushRevealed(cid, true);
      }
    }

    const privateTopLib = staticExposure.privateLibraryByPlayer.get(pid);
    if (privateTopLib) {
      for (const cid of privateTopLib) {
        pushRevealed(cid, true);
      }
    }

    const playerActivePeeks: PeekSession[] = [];
    for (const pk of allPeeks) {
      if (pk.viewerPlayerId === pid || pk.revealToAll) {
        playerActivePeeks.push(deepClone(pk));
        for (const cid of pk.cardInstanceIds) {
          pushRevealed(cid, false);
        }
      }
    }

    privateViews[pid] = {
      roomId: state.roomId ?? '',
      playerId: pid,
      actionSequence: state.actionSequence,
      handCards,
      handOrder: [...realHandIds],
      revealedCards: revealedCards.length > 0 ? revealedCards : undefined,
      knownHandSlotMap: Object.keys(knownHandSlotMap).length > 0 ? knownHandSlotMap : undefined,
      knownLibrarySlotMap: Object.keys(knownLibrarySlotMap).length > 0 ? knownLibrarySlotMap : undefined,
      pendingChoiceCardIds: isPrivateChoice ? pendingChoiceCardIds : undefined,
      activePeeks: playerActivePeeks.length > 0 ? playerActivePeeks : undefined,
      updatedAt: timestamp,
    };
  }

  // Defensive sweep: redact any remaining unrevealed hand, library, or faceDown card in publicState.cards
  for (const [cid, inst] of Object.entries(publicState.cards)) {
    if (
      cid.startsWith('hidden_hand_') ||
      cid.startsWith('hidden_lib_') ||
      publiclyRevealedIds.has(cid)
    ) {
      continue;
    }
    if (!inst.isToken && (inst.zone === 'hand' || inst.zone === 'library')) {
      publicState.cards[cid] = makeRedactedInstance(cid, inst.ownerId, inst.zone);
    } else if (inst.faceDown) {
      publicState.cards[cid] = {
        ...inst,
        note: undefined,
        card: { ...HIDDEN_CARD_DATA, colors: [], colorIdentity: [], keywords: [], legalities: {} },
      };
    }
  }

  // Redact private pending choice options (scry, tutor, discard, mulligan_bottom) in publicState
  // so neither labels NOR real hidden instanceIds leak!
  if (
    publicState.pendingChoice &&
    (publicState.pendingChoice.kind === 'scry' ||
      publicState.pendingChoice.kind === 'tutor' ||
      publicState.pendingChoice.kind === 'discard' ||
      publicState.pendingChoice.kind === 'mulligan_bottom')
  ) {
    publicState.pendingChoice = {
      ...publicState.pendingChoice,
      options: publicState.pendingChoice.options.map((_opt, idx) => ({
        id: `hidden_opt_${idx}`,
        label: `Hidden Option ${idx + 1}`,
      })),
      candidateInstanceIds: undefined,
    };
  }

  return { publicState, privateViews };
}

/**
 * Merge a single player's `PlayerPrivateView` back into a redacted `publicState`
 * so that player sees their real hand and any privately revealed cards while
 * opponents' unrevealed hand cards and all unrevealed library cards remain redacted.
 *
 * When `options.handOnly` is `true` (Spectator Mode with opt-in hand view),
 * ONLY `handCards` and `handOrder` are merged — private scry/tutor candidates,
 * face-down Morph/Disguise/Cloak identities, private exile cards, private hand/library
 * known-slot maps, and active peeks remain strictly stripped/redacted.
 */
export function mergePrivateView(
  publicState: GameState,
  view: PlayerPrivateView | null,
  options?: { handOnly?: boolean }
): GameState {
  const merged = deepClone(publicState);
  if (!view) return merged;

  const pid = view.playerId;

  // Remove old redacted hand placeholders for this player
  const existingHandIds = merged.zones.hands[pid] ?? [];
  for (const placeholderId of existingHandIds) {
    if (placeholderId.startsWith(`hidden_hand_${pid}_`)) {
      delete merged.cards[placeholderId];
    }
  }

  // Restore real hand cards and hand ordering
  for (const card of view.handCards) {
    merged.cards[card.instanceId] = deepClone(card);
  }
  merged.zones.hands[pid] = [...view.handOrder];

  // Spectator hand-only opt-in stops here: NEVER merge revealedCards, private known-slot maps, activePeeks, or private pendingChoices
  if (options?.handOnly) {
    return merged;
  }

  // Restore privately revealed cards (scry / tutor / controller's face-down permanents / face-down exile / active peeks / private hand reveals)
  if (view.revealedCards) {
    for (const card of view.revealedCards) {
      merged.cards[card.instanceId] = deepClone(card);
    }
  }

  // Swap privately revealed opponent hand slots into `merged.zones.hands` ONLY for this viewer
  if (view.knownHandSlotMap) {
    for (const [ownerId, slotIds] of Object.entries(merged.zones.hands)) {
      if (ownerId === pid) continue;
      merged.zones.hands[ownerId] = slotIds.map((slotId) => {
        const realId = view.knownHandSlotMap?.[slotId];
        if (realId && merged.cards[realId]) {
          delete merged.cards[slotId];
          return realId;
        }
        return slotId;
      });
    }
  }

  // Swap privately revealed library slots (e.g. Bolas's Citadel top card or private top reveal) ONLY for this viewer
  if (view.knownLibrarySlotMap) {
    for (const [ownerId, slotIds] of Object.entries(merged.zones.libraries)) {
      merged.zones.libraries[ownerId] = slotIds.map((slotId) => {
        const realId = view.knownLibrarySlotMap?.[slotId];
        if (realId && merged.cards[realId]) {
          delete merged.cards[slotId];
          return realId;
        }
        return slotId;
      });
    }
  }

  // Restore full activePeek cardInstanceIds for peek sessions visible to this player
  if (view.activePeeks && view.activePeeks.length > 0) {
    const mergedPeeks = merged.activePeeks ? [...merged.activePeeks] : [];
    for (const pk of view.activePeeks) {
      const idx = mergedPeeks.findIndex((existing) => existing.id === pk.id);
      if (idx !== -1) {
        mergedPeeks[idx] = deepClone(pk);
      } else {
        mergedPeeks.push(deepClone(pk));
      }
    }
    merged.activePeeks = mergedPeeks;
  }

  // Restore private choice labels and real IDs if the pendingChoice belongs to this player
  if (merged.pendingChoice && merged.pendingChoice.playerId === pid) {
    if (merged.pendingChoice.kind === 'scry' || merged.pendingChoice.kind === 'tutor') {
      const choiceIds =
        view.pendingChoiceCardIds !== undefined
          ? view.pendingChoiceCardIds
          : (view.revealedCards ?? []).map((c) => c.instanceId);
      const choiceCards = choiceIds
        .map((id) => merged.cards[id])
        .filter((c): c is CardInstance => Boolean(c));
      merged.pendingChoice.candidateInstanceIds = choiceCards.map((c) => c.instanceId);
      merged.pendingChoice.options = choiceCards.map((c) => ({
        id: c.instanceId,
        label: c.card.name,
        description: c.card.typeLine,
        instanceId: c.instanceId,
      }));
    } else if (
      merged.pendingChoice.kind === 'discard' ||
      merged.pendingChoice.kind === 'mulligan_bottom'
    ) {
      merged.pendingChoice.candidateInstanceIds = [...view.handOrder];
      merged.pendingChoice.options = view.handCards.map((c) => ({
        id: c.instanceId,
        label: c.card.name,
        description: c.card.typeLine,
        instanceId: c.instanceId,
      }));
    }
  }

  return merged;
}
