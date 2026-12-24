import type { CardData, CardInstance, GameState, PeekSession, PlayerPrivateView } from '@/types';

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

  // Collect cards publicly visible via `revealedToAll` or an active public peek session
  const publiclyRevealedIds = new Set<string>();
  for (const [cid, inst] of Object.entries(state.cards)) {
    if (inst.revealedToAll) {
      publiclyRevealedIds.add(cid);
    }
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

  for (const player of state.players) {
    const pid = player.id;
    const realHandIds = state.zones.hands[pid] ?? [];
    const realLibIds = state.zones.libraries[pid] ?? [];

    const handCards: CardInstance[] = [];
    const redactedHandIds: string[] = [];

    for (let i = 0; i < realHandIds.length; i++) {
      const realId = realHandIds[i];
      const realCard = state.cards[realId];
      if (realCard) {
        handCards.push(deepClone(realCard));
      }
      if (publiclyRevealedIds.has(realId) && realCard) {
        // Publicly revealed hand card (e.g. Telepathy / MANUAL_REVEAL_CARDS to all) stays unredacted!
        redactedHandIds.push(realId);
        publicState.cards[realId] = deepClone(realCard);
      } else {
        // Remove real hand card from publicState and substitute opaque redacted placeholder
        delete publicState.cards[realId];
        const placeholderId = `hidden_hand_${pid}_${i}`;
        redactedHandIds.push(placeholderId);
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
        // Publicly revealed library card (e.g. Courser of Kruphix / Future Sight / public peek) stays unredacted!
        redactedLibIds.push(realId);
        publicState.cards[realId] = deepClone(realCard);
      } else {
        delete publicState.cards[realId];
        const placeholderId = `hidden_lib_${pid}_${i}`;
        redactedLibIds.push(placeholderId);
        publicState.cards[placeholderId] = makeRedactedInstance(placeholderId, pid, 'library');
      }
    }
    publicState.zones.libraries[pid] = redactedLibIds;

    // Collect privately revealed cards for `pid`:
    // 1. Private pending choices (scry / tutor / discard)
    // 2. Face-down permanents on the battlefield controlled by `pid` (CR 708.5: Morph/Disguise/Manifest/Cloak)
    // 3. Cards explicitly visible to `pid` via `visibleToPlayerIds` (face-down exile like Evelyn/Gonti, private hand reveals)
    // 4. Cards inside active peek sessions owned by `pid` (or public peeks)
    const revealedCards: CardInstance[] = [];
    const handIdSet = new Set(handCards.map((hc) => hc.instanceId));
    const revealedIdSet = new Set<string>();
    const pushRevealed = (cid: string) => {
      if (handIdSet.has(cid) || revealedIdSet.has(cid)) return;
      const c = state.cards[cid];
      if (!c) return;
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
        pushRevealed(cid);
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
        pushRevealed(cid);
      } else if (c.visibleToPlayerIds && c.visibleToPlayerIds.includes(pid)) {
        pushRevealed(cid);
      }
    }

    const playerActivePeeks: PeekSession[] = [];
    for (const pk of allPeeks) {
      if (pk.viewerPlayerId === pid || pk.revealToAll) {
        playerActivePeeks.push(deepClone(pk));
        for (const cid of pk.cardInstanceIds) {
          pushRevealed(cid);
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
    if (inst.zone === 'hand' || inst.zone === 'library') {
      publicState.cards[cid] = makeRedactedInstance(cid, inst.ownerId, inst.zone);
    } else if (inst.faceDown) {
      publicState.cards[cid] = {
        ...inst,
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
 * opponents' hands and all libraries remain redacted.
 *
 * When `options.handOnly` is `true` (Spectator Mode with opt-in hand view),
 * ONLY `handCards` and `handOrder` are merged — private scry/tutor candidates,
 * face-down Morph/Disguise/Cloak identities, private exile cards, and active peeks
 * remain strictly stripped/redacted.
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

  // Spectator hand-only opt-in stops here: NEVER merge revealedCards, activePeeks, or private pendingChoices
  if (options?.handOnly) {
    return merged;
  }

  // Restore privately revealed cards (scry / tutor / controller's face-down permanents / face-down exile / active peeks)
  if (view.revealedCards) {
    for (const card of view.revealedCards) {
      merged.cards[card.instanceId] = deepClone(card);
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
