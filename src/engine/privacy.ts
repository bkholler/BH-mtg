import type { CardData, CardInstance, GameState, PlayerPrivateView } from '@/types';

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
      // Remove real hand card from publicState and substitute opaque redacted placeholder
      delete publicState.cards[realId];
      const placeholderId = `hidden_hand_${pid}_${i}`;
      redactedHandIds.push(placeholderId);
      publicState.cards[placeholderId] = makeRedactedInstance(placeholderId, pid, 'hand');
    }
    publicState.zones.hands[pid] = redactedHandIds;

    // Replace library cards with opaque index placeholders so order & identity cannot be inferred
    const redactedLibIds: string[] = [];
    for (let i = 0; i < realLibIds.length; i++) {
      const realId = realLibIds[i];
      delete publicState.cards[realId];
      const placeholderId = `hidden_lib_${pid}_${i}`;
      redactedLibIds.push(placeholderId);
      publicState.cards[placeholderId] = makeRedactedInstance(placeholderId, pid, 'library');
    }
    publicState.zones.libraries[pid] = redactedLibIds;

    // Collect revealed cards for private pending choices owned by this player (scry / tutor / discard)
    const revealedCards: CardInstance[] = [];
    if (state.pendingChoice && state.pendingChoice.playerId === pid) {
      const candidateIds = state.pendingChoice.candidateInstanceIds ?? [];
      for (const cid of candidateIds) {
        const c = state.cards[cid];
        if (c && !handCards.some((hc) => hc.instanceId === cid)) {
          revealedCards.push(deepClone(c));
        }
      }
      for (const opt of state.pendingChoice.options) {
        if (opt.instanceId) {
          const c = state.cards[opt.instanceId];
          if (
            c &&
            !handCards.some((hc) => hc.instanceId === opt.instanceId) &&
            !revealedCards.some((rc) => rc.instanceId === opt.instanceId)
          ) {
            revealedCards.push(deepClone(c));
          }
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
      updatedAt: timestamp,
    };
  }

  // Defensive sweep: redact any remaining hand, library, or faceDown card in publicState.cards
  for (const [cid, inst] of Object.entries(publicState.cards)) {
    if (
      cid.startsWith('hidden_hand_') ||
      cid.startsWith('hidden_lib_')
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
 */
export function mergePrivateView(
  publicState: GameState,
  view: PlayerPrivateView | null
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

  // Restore privately revealed cards (e.g. during scry / tutor)
  if (view.revealedCards) {
    for (const card of view.revealedCards) {
      merged.cards[card.instanceId] = deepClone(card);
    }
  }

  // Restore private choice labels and real IDs if the pendingChoice belongs to this player
  if (merged.pendingChoice && merged.pendingChoice.playerId === pid) {
    if (merged.pendingChoice.kind === 'scry' || merged.pendingChoice.kind === 'tutor') {
      const revealed = view.revealedCards ?? [];
      if (revealed.length > 0) {
        merged.pendingChoice.candidateInstanceIds = revealed.map((c) => c.instanceId);
        merged.pendingChoice.options = revealed.map((c) => ({
          id: c.instanceId,
          label: c.card.name,
          description: c.card.typeLine,
          instanceId: c.instanceId,
        }));
      }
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
