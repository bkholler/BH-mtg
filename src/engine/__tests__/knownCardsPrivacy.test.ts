import { describe, expect, it } from 'vitest';
import type { CardData, Deck, DeckCardEntry, GameAction, GameState, TableArrow } from '@/types';
import {
  applyAction,
  createSandboxGame,
  getKnownHandCardsForViewer,
  getKnownTopLibraryCardForViewer,
  isCardKnownToOpponents,
  mergePrivateView,
  redactGameStateForPublic,
} from '@/engine';
import {
  applyTableArrowMutation,
  getSeatArrowColor,
  roomService,
} from '@/services/roomService';
import { CARDS, makeCard } from './testHelpers';

function buildSmallDeck(id: string, commander: CardData, filler: CardData[]): Deck {
  const entries: DeckCardEntry[] = filler.map((card) => ({
    cardName: card.name,
    quantity: 1,
    categories: ['Main'],
    isCommander: false,
    card,
  }));
  return {
    id,
    name: `Test Deck ${id}`,
    ownerUid: id,
    ownerName: `Player ${id}`,
    format: 'commander',
    customCategories: ['Main'],
    commanders: [
      {
        cardName: commander.name,
        quantity: 1,
        categories: ['Commander'],
        isCommander: true,
        card: commander,
      },
    ],
    cards: entries,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const TELEPATHY_CARD = makeCard({
  name: 'Telepathy',
  manaCost: '{U}',
  cmc: 1,
  typeLine: 'Enchantment',
  oracleText: 'Your opponents play with their hands revealed.',
  colors: ['U'],
  colorIdentity: ['U'],
});

const COURSER_CARD = makeCard({
  name: 'Courser of Kruphix',
  manaCost: '{1}{G}{G}',
  cmc: 3,
  typeLine: 'Enchantment Creature — Centaur',
  oracleText:
    'Play with the top card of your library revealed.\nYou may play lands from the top of your library.\nLandfall — Whenever a land enters the battlefield under your control, you gain 1 life.',
  colors: ['G'],
  colorIdentity: ['G'],
  power: '2',
  toughness: '4',
});

const WORLDLY_TUTOR_CARD = makeCard({
  name: 'Worldly Tutor',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText:
    'Search your library for a creature card, reveal it, then shuffle and put the card on top.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const DEMONIC_TUTOR_CARD = makeCard({
  name: 'Demonic Tutor',
  manaCost: '{1}{B}',
  cmc: 2,
  typeLine: 'Sorcery',
  oracleText: 'Search your library for a card, put that card into your hand, then shuffle.',
  colors: ['B'],
  colorIdentity: ['B'],
});

const ELADAMRIS_CALL_CARD = makeCard({
  name: "Eladamri's Call",
  manaCost: '{G}{W}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText:
    'Search your library for a creature card, reveal that card, put it into your hand, then shuffle.',
  colors: ['G', 'W'],
  colorIdentity: ['G', 'W'],
});

function createThreePlayerSandbox(
  placementsBySeat?: [
    Array<{ card: CardData; zone: 'hand' | 'battlefield' | 'graveyard' | 'library' }>,
    Array<{ card: CardData; zone: 'hand' | 'battlefield' | 'graveyard' | 'library' }>,
    Array<{ card: CardData; zone: 'hand' | 'battlefield' | 'graveyard' | 'library' }>,
  ]
): GameState {
  const cmd1 = makeCard({
    name: 'Commander Alpha',
    manaCost: '{2}{G}{U}',
    cmc: 4,
    typeLine: 'Legendary Creature — Wizard',
    colors: ['G', 'U'],
    colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    power: '3',
    toughness: '3',
  });
  const cmd2 = makeCard({
    name: 'Commander Beta',
    manaCost: '{2}{R}{W}',
    cmc: 4,
    typeLine: 'Legendary Creature — Warrior',
    colors: ['R', 'W'],
    colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    power: '3',
    toughness: '3',
  });
  const cmd3 = makeCard({
    name: 'Commander Gamma',
    manaCost: '{2}{B}{G}',
    cmc: 4,
    typeLine: 'Legendary Creature — Shaman',
    colors: ['B', 'G'],
    colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    power: '3',
    toughness: '3',
  });

  const filler = [
    CARDS.forest,
    CARDS.island,
    CARDS.plains,
    CARDS.swamp,
    CARDS.mountain,
    CARDS.grizzlyBears,
    CARDS.serraAngel,
    CARDS.solRing,
    CARDS.llanowarElves,
    CARDS.giantSpider,
  ];

  const state = createSandboxGame({
    roomId: 'privacy-test-room',
    rngSeed: 1337,
    players: [
      {
        id: 'p1',
        uid: 'p1',
        name: 'Alice',
        deck: buildSmallDeck('d1', cmd1, filler),
        clearOpeningHand: true,
        startingMana: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
        placements: placementsBySeat?.[0] ?? [],
      },
      {
        id: 'p2',
        uid: 'p2',
        name: 'Bob',
        deck: buildSmallDeck('d2', cmd2, filler),
        clearOpeningHand: true,
        startingMana: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
        placements: placementsBySeat?.[1] ?? [],
      },
      {
        id: 'p3',
        uid: 'p3',
        name: 'Carol',
        deck: buildSmallDeck('d3', cmd3, filler),
        clearOpeningHand: true,
        startingMana: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
        placements: placementsBySeat?.[2] ?? [],
      },
    ],
  });
  // Clear test-setup `[Sandbox] Spawned ...` log entries so zero-leak checks test real gameplay state & logs!
  return { ...state, log: [] };
}

describe('Known / Revealed Hand & Library Card Privacy Invariants', () => {
  it('marks bounced battlefield permanent as revealedTo ["all"] while keeping other hand cards hidden', () => {
    const secretCard = makeCard({ name: 'Secret Counterspell', typeLine: 'Instant', manaCost: '{U}{U}', cmc: 2 });
    const bouncedBear = makeCard({ name: 'Bounced Bear', typeLine: 'Creature — Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2' });

    let state = createThreePlayerSandbox([
      [],
      [
        { card: secretCard, zone: 'hand' },
        { card: bouncedBear, zone: 'battlefield' },
      ],
      [],
    ]);

    const bearId = state.zones.battlefield.find((id) => state.cards[id]?.card.name === 'Bounced Bear')!;
    const secretId = state.zones.hands.p2.find((id) => state.cards[id]?.card.name === 'Secret Counterspell')!;

    // Bounce Bounced Bear from battlefield -> p2's hand
    const res = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bearId,
      toZone: 'hand',
    });
    expect(res.ok).toBe(true);
    state = res.state;

    // Bounced card has revealedTo: ['all']; untouched hand card stays unrevealed
    expect(state.cards[bearId].zone).toBe('hand');
    expect(state.cards[bearId].revealedTo).toEqual(['all']);
    expect(state.cards[secretId].revealedTo).toBeUndefined();

    // Redaction exposes ONLY Bounced Bear in publicState; Secret Counterspell MUST NOT leak!
    const { publicState, privateViews } = redactGameStateForPublic(state);
    expect(publicState.cards[bearId]?.card.name).toBe('Bounced Bear');
    expect(publicState.cards[secretId]).toBeUndefined();
    expect(JSON.stringify(publicState)).not.toContain('Secret Counterspell');

    // Alice (p1) merged view sees Bounced Bear in Bob's hand and NEVER Secret Counterspell
    const aliceView = mergePrivateView(publicState, privateViews.p1);
    const aliceKnownBob = getKnownHandCardsForViewer(aliceView, 'p2', 'p1');
    expect(aliceKnownBob.map((c) => c.card.name)).toEqual(['Bounced Bear']);

    // Host-safety check: even on unredacted host `state`, getKnownHandCardsForViewer NEVER leaks unrevealed cards!
    const hostKnownBob = getKnownHandCardsForViewer(state, 'p2', 'p1');
    expect(hostKnownBob.map((c) => c.card.name)).toEqual(['Bounced Bear']);

    // Bob (p2) sees his own Bounced Bear flagged as known to opponents, and Secret Counterspell as NOT known
    const bobView = mergePrivateView(publicState, privateViews.p2);
    expect(isCardKnownToOpponents(bobView, bobView.cards[bearId])).toBe(true);
    expect(isCardKnownToOpponents(bobView, bobView.cards[secretId])).toBe(false);
  });

  it('marks graveyard-to-hand and stack-to-hand returns as revealedTo ["all"]', () => {
    const gyCard = makeCard({ name: 'Regrown Artifact', typeLine: 'Artifact', manaCost: '{2}', cmc: 2 });
    const stackCard = makeCard({ name: 'Remanded Spell', typeLine: 'Sorcery', manaCost: '{1}{U}', cmc: 2 });

    let state = createThreePlayerSandbox([
      [
        { card: gyCard, zone: 'graveyard' },
        { card: stackCard, zone: 'hand' },
      ],
      [],
      [],
    ]);

    const gyId = state.zones.graveyards.p1.find((id) => state.cards[id]?.card.name === 'Regrown Artifact')!;
    const stackSrcId = state.zones.hands.p1.find((id) => state.cards[id]?.card.name === 'Remanded Spell')!;

    // Graveyard -> hand
    let res = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: gyId,
      toZone: 'hand',
    });
    expect(res.ok).toBe(true);
    state = res.state;
    expect(state.cards[gyId].revealedTo).toEqual(['all']);

    // Put spell on stack, then bounce from stack -> hand via MANUAL_RESOLVE_TOP_STACK(to_hand)
    res = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: stackSrcId,
      toZone: 'stack',
    });
    expect(res.ok).toBe(true);
    state = res.state;

    res = applyAction(state, {
      type: 'MANUAL_RESOLVE_TOP_STACK',
      playerId: 'p1',
      mode: 'to_hand',
    });
    expect(res.ok).toBe(true);
    state = res.state;
    expect(state.cards[stackSrcId].zone).toBe('hand');
    expect(state.cards[stackSrcId].revealedTo).toEqual(['all']);
  });

  it('clears revealedTo whenever a card leaves hand or library, and on library shuffle', () => {
    const knownHandCard = makeCard({ name: 'Known Giant', typeLine: 'Creature — Giant', manaCost: '{3}{R}', cmc: 4, power: '4', toughness: '4' });
    const topLibCard = makeCard({ name: 'Revealed Top Card', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 });

    let state = createThreePlayerSandbox([
      [
        { card: knownHandCard, zone: 'hand' },
        { card: topLibCard, zone: 'library' },
      ],
      [],
      [],
    ]);

    const handId = state.zones.hands.p1.find((id) => state.cards[id]?.card.name === 'Known Giant')!;
    const libTopId = state.zones.libraries.p1[0];

    // Explicitly reveal both cards
    let res = applyAction(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [handId, libTopId],
      toPlayers: 'all',
    });
    expect(res.ok).toBe(true);
    state = res.state;
    expect(state.cards[handId].revealedTo).toEqual(['all']);
    expect(state.cards[libTopId].revealedTo).toEqual(['all']);

    // 1. Moving known hand card to library clears revealedTo immediately!
    res = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: handId,
      toZone: 'library',
      position: 'top',
    });
    expect(res.ok).toBe(true);
    state = res.state;
    expect(state.cards[handId].revealedTo).toBeUndefined();
    expect(state.cards[handId].revealedToAll).toBe(false);

    // 2. Shuffling library clears revealedTo on EVERY card in library (including libTopId)!
    res = applyAction(state, {
      type: 'MANUAL_SHUFFLE_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p1',
    });
    expect(res.ok).toBe(true);
    state = res.state;
    for (const cid of state.zones.libraries.p1) {
      expect(state.cards[cid].revealedTo).toBeUndefined();
      expect(state.cards[cid].revealedToAll).toBe(false);
    }

    // Verify zero library leaks in publicState cards & zones after shuffle
    const { publicState } = redactGameStateForPublic(state);
    expect(publicState.cards[handId]).toBeUndefined();
    expect(publicState.cards[libTopId]).toBeUndefined();
    expect(JSON.stringify(publicState.cards)).not.toContain('Known Giant');
    expect(JSON.stringify(publicState.cards)).not.toContain('Revealed Top Card');
    expect(publicState.zones.libraries.p1.every((id) => id.startsWith('hidden_lib_p1_'))).toBe(true);

    // 3. Re-reveal hand card and move to graveyard -> revealedTo clears on leaving hand!
    const drawRes = applyAction(state, { type: 'MANUAL_DRAW', playerId: 'p1', count: 1 });
    state = drawRes.state;
    const drawnId = state.zones.hands.p1[0];
    state = applyAction(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [drawnId],
      toPlayers: 'all',
    }).state;
    expect(state.cards[drawnId].revealedTo).toEqual(['all']);

    state = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: drawnId,
      toZone: 'graveyard',
    }).state;
    expect(state.cards[drawnId].revealedTo).toBeUndefined();
  });

  it('enforces zero-leak private reveals: revealedTo ["p2"] is visible ONLY to p2, NEVER in publicState or to p3', () => {
    const privateCard = makeCard({ name: 'Private Pact', typeLine: 'Instant', manaCost: '{0}', cmc: 0 });
    const hiddenCard = makeCard({ name: 'Totally Hidden Card', typeLine: 'Sorcery', manaCost: '{3}', cmc: 3 });

    let state = createThreePlayerSandbox([
      [
        { card: privateCard, zone: 'hand' },
        { card: hiddenCard, zone: 'hand' },
      ],
      [],
      [],
    ]);

    const privateId = state.zones.hands.p1.find((id) => state.cards[id]?.card.name === 'Private Pact')!;
    const hiddenId = state.zones.hands.p1.find((id) => state.cards[id]?.card.name === 'Totally Hidden Card')!;

    // Alice privately reveals Private Pact ONLY to Bob (p2), NOT Carol (p3)
    const res = applyAction(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [privateId],
      toPlayers: ['p2'],
    });
    expect(res.ok).toBe(true);
    state = res.state;
    expect(state.cards[privateId].revealedTo).toEqual(['p2']);

    const { publicState, privateViews } = redactGameStateForPublic(state);

    // ZERO LEAK in publicState!
    expect(JSON.stringify(publicState)).not.toContain('Private Pact');
    expect(JSON.stringify(publicState)).not.toContain('Totally Hidden Card');

    // Bob (p2) sees Private Pact in Alice's hand, and NEVER Totally Hidden Card!
    const bobView = mergePrivateView(publicState, privateViews.p2);
    expect(getKnownHandCardsForViewer(bobView, 'p1', 'p2').map((c) => c.card.name)).toEqual(['Private Pact']);
    expect(JSON.stringify(bobView)).not.toContain('Totally Hidden Card');

    // Carol (p3) sees NEITHER Private Pact NOR Totally Hidden Card!
    const carolView = mergePrivateView(publicState, privateViews.p3);
    expect(getKnownHandCardsForViewer(carolView, 'p1', 'p3')).toEqual([]);
    expect(JSON.stringify(carolView)).not.toContain('Private Pact');
    expect(JSON.stringify(carolView)).not.toContain('Totally Hidden Card');

    // Alice (p1) sees her own Private Pact marked as known to opponents, and Totally Hidden Card as NOT known
    const aliceView = mergePrivateView(publicState, privateViews.p1);
    expect(isCardKnownToOpponents(aliceView, aliceView.cards[privateId])).toBe(true);
    expect(isCardKnownToOpponents(aliceView, aliceView.cards[hiddenId])).toBe(false);
  });

  it('reveals cards tutored by reveal-tutors (Eladamri\'s Call / Worldly Tutor) while keeping Demonic Tutor secret', () => {
    // 1. Eladamri's Call (reveals creature card put into hand)
    let state = createThreePlayerSandbox([
      [{ card: ELADAMRIS_CALL_CARD, zone: 'hand' }],
      [],
      [],
    ]);
    const callId = state.zones.hands.p1.find((id) => state.cards[id]?.card.name === "Eladamri's Call")!;
    state = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: callId }).state;
    // Pass all 3 players' priority to resolve Eladamri's Call
    for (let i = 0; i < 6 && state.stack.length > 0; i++) {
      const prio = state.players[state.priorityPlayerIndex].id;
      state = applyAction(state, { type: 'PASS_PRIORITY', playerId: prio }).state;
    }
    if (state.pendingChoice?.kind === 'tutor') {
      const chosenCreatureId = state.pendingChoice.options[0].instanceId!;
      state = applyAction(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice.id,
        selectedIds: [chosenCreatureId],
      }).state;
      expect(state.cards[chosenCreatureId].zone).toBe('hand');
      expect(state.cards[chosenCreatureId].revealedTo).toEqual(['all']);
    } else {
      // Dynamic runtime direct tutor fallback also sets revealedTo: ['all']
      const handKnown = state.zones.hands.p1
        .map((id) => state.cards[id])
        .filter((c) => c?.revealedTo?.includes('all'));
      expect(handKnown.length).toBeGreaterThanOrEqual(1);
    }

    // 2. Worldly Tutor (reveals creature card put on top of library)
    let wtState = createThreePlayerSandbox([
      [{ card: WORLDLY_TUTOR_CARD, zone: 'hand' }],
      [],
      [],
    ]);
    const wtId = wtState.zones.hands.p1.find((id) => wtState.cards[id]?.card.name === 'Worldly Tutor')!;
    wtState = applyAction(wtState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wtId }).state;
    for (let i = 0; i < 6 && wtState.stack.length > 0; i++) {
      const prio = wtState.players[wtState.priorityPlayerIndex].id;
      wtState = applyAction(wtState, { type: 'PASS_PRIORITY', playerId: prio }).state;
    }
    if (wtState.pendingChoice?.kind === 'tutor') {
      const chosenCreatureId = wtState.pendingChoice.options[0].instanceId!;
      wtState = applyAction(wtState, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: wtState.pendingChoice.id,
        selectedIds: [chosenCreatureId],
      }).state;
      expect(wtState.zones.libraries.p1[0]).toBe(chosenCreatureId);
      expect(wtState.cards[chosenCreatureId].revealedTo).toEqual(['all']);
    } else {
      const topCard = wtState.cards[wtState.zones.libraries.p1[0]];
      expect(topCard.revealedTo).toEqual(['all']);
    }

    // 3. Demonic Tutor (unrestricted secret tutor — MUST NOT reveal!)
    let dtState = createThreePlayerSandbox([
      [{ card: DEMONIC_TUTOR_CARD, zone: 'hand' }],
      [],
      [],
    ]);
    const dtId = dtState.zones.hands.p1.find((id) => dtState.cards[id]?.card.name === 'Demonic Tutor')!;
    dtState = applyAction(dtState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dtId }).state;
    for (let i = 0; i < 6 && dtState.stack.length > 0; i++) {
      const prio = dtState.players[dtState.priorityPlayerIndex].id;
      dtState = applyAction(dtState, { type: 'PASS_PRIORITY', playerId: prio }).state;
    }
    if (dtState.pendingChoice?.kind === 'tutor') {
      const chosenId = dtState.pendingChoice.options[0].instanceId!;
      dtState = applyAction(dtState, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: dtState.pendingChoice.id,
        selectedIds: [chosenId],
      }).state;
      expect(dtState.cards[chosenId].zone).toBe('hand');
      expect(dtState.cards[chosenId].revealedTo).toBeUndefined();
      const { publicState } = redactGameStateForPublic(dtState);
      expect(publicState.cards[chosenId]).toBeUndefined();
    }
  });

  it('exposes opponents hands under Telepathy while keeping Telepathy controller hand secret', () => {
    const aliceSecret = makeCard({ name: 'Alice Secret', typeLine: 'Instant', manaCost: '{U}', cmc: 1 });
    const bobExposed = makeCard({ name: 'Bob Exposed Bolt', typeLine: 'Instant', manaCost: '{R}', cmc: 1 });
    const carolExposed = makeCard({ name: 'Carol Exposed Ramp', typeLine: 'Sorcery', manaCost: '{1}{G}', cmc: 2 });

    const state = createThreePlayerSandbox([
      [
        { card: TELEPATHY_CARD, zone: 'battlefield' },
        { card: aliceSecret, zone: 'hand' },
      ],
      [{ card: bobExposed, zone: 'hand' }],
      [{ card: carolExposed, zone: 'hand' }],
    ]);

    const aliceSecretId = state.zones.hands.p1.find((id) => state.cards[id]?.card.name === 'Alice Secret')!;
    const bobId = state.zones.hands.p2.find((id) => state.cards[id]?.card.name === 'Bob Exposed Bolt')!;
    const carolId = state.zones.hands.p3.find((id) => state.cards[id]?.card.name === 'Carol Exposed Ramp')!;

    expect(state.cards[bobId].revealedTo).toEqual(['all']);
    expect(state.cards[carolId].revealedTo).toEqual(['all']);
    expect(state.cards[aliceSecretId].revealedTo).toBeUndefined();

    const { publicState } = redactGameStateForPublic(state);
    expect(publicState.cards[bobId]?.card.name).toBe('Bob Exposed Bolt');
    expect(publicState.cards[carolId]?.card.name).toBe('Carol Exposed Ramp');
    expect(publicState.cards[aliceSecretId]).toBeUndefined();
    expect(JSON.stringify(publicState)).not.toContain('Alice Secret');
  });

  it('exposes ONLY the top card of library under Courser of Kruphix and clears when Courser leaves', () => {
    const topCard = makeCard({ name: 'Courser Top Forest', typeLine: 'Basic Land — Forest' });
    const secondCard = makeCard({ name: 'Buried Secret Card', typeLine: 'Sorcery', manaCost: '{4}{G}', cmc: 5 });

    let state = createThreePlayerSandbox([
      [
        { card: COURSER_CARD, zone: 'battlefield' },
        { card: secondCard, zone: 'library' },
        { card: topCard, zone: 'library' },
      ],
      [],
      [],
    ]);

    // Ensure known top order: topCard at index 0, secondCard at index 1
    const lib = state.zones.libraries.p1;
    const topId = lib.find((id) => state.cards[id]?.card.name === 'Courser Top Forest')!;
    const buriedId = lib.find((id) => state.cards[id]?.card.name === 'Buried Secret Card')!;
    const others = lib.filter((id) => id !== topId && id !== buriedId);
    state = applyAction(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [topId, buriedId, ...others],
    }).state;

    // Top card is revealed; buried card is NOT leaked!
    expect(state.cards[topId].revealedTo).toEqual(['all']);
    expect(state.cards[buriedId].revealedTo).toBeUndefined();

    const { publicState: pubWithCourser } = redactGameStateForPublic(state);
    expect(pubWithCourser.cards[topId]?.card.name).toBe('Courser Top Forest');
    expect(pubWithCourser.cards[buriedId]).toBeUndefined();
    expect(JSON.stringify(pubWithCourser)).not.toContain('Buried Secret Card');
    expect(getKnownTopLibraryCardForViewer(pubWithCourser, 'p1', 'p2')?.card.name).toBe(
      'Courser Top Forest'
    );

    // Remove Courser from battlefield -> static top-library reveal clears cleanly!
    const courserId = state.zones.battlefield.find(
      (id) => state.cards[id]?.card.name === 'Courser of Kruphix'
    )!;
    state = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: courserId,
      toZone: 'graveyard',
    }).state;

    expect(state.cards[topId].revealedTo).toBeUndefined();
    const { publicState: pubAfterRemoval } = redactGameStateForPublic(state);
    expect(pubAfterRemoval.cards[topId]).toBeUndefined();
    expect(JSON.stringify(pubAfterRemoval)).not.toContain('Courser Top Forest');
  });

  it('never leaks hidden Morph/Manifest names on face-down bounce via MANUAL_MOVE_CARD or Cyclonic Rift', () => {
    const secretMorph = makeCard({
      name: 'Secret Morph Assassin',
      manaCost: '{3}{B}',
      cmc: 4,
      typeLine: 'Creature — Assassin',
      colors: ['B'],
      power: '3',
      toughness: '3',
    });
    const cyclonicRift = makeCard({
      name: 'Cyclonic Rift',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        "Return target nonland permanent you don't control to its owner's hand.\nOverload {6}{U}",
      colors: ['U'],
      colorIdentity: ['U'],
    });

    // 1. Face-down bounce via MANUAL_MOVE_CARD
    let state = createThreePlayerSandbox([
      [],
      [{ card: secretMorph, zone: 'hand' }],
      [],
    ]);
    const morphId = state.zones.hands.p2.find((id) => state.cards[id]?.card.name === 'Secret Morph Assassin')!;
    state = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: morphId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
      faceDown: true,
    }).state;
    expect(state.cards[morphId].faceDown).toBe(true);

    state = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: morphId,
      toZone: 'hand',
    }).state;
    expect(state.cards[morphId].zone).toBe('hand');
    expect(state.cards[morphId].revealedTo).toBeUndefined();
    const { publicState: pubManual } = redactGameStateForPublic(state);
    expect(JSON.stringify(pubManual)).not.toContain('Secret Morph Assassin');

    // 2. Face-down bounce via single-target Cyclonic Rift
    let riftState = createThreePlayerSandbox([
      [{ card: cyclonicRift, zone: 'hand' }],
      [{ card: secretMorph, zone: 'hand' }],
      [],
    ]);
    const morph2Id = riftState.zones.hands.p2.find((id) => riftState.cards[id]?.card.name === 'Secret Morph Assassin')!;
    riftState = applyAction(riftState, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: morph2Id,
      toZone: 'battlefield',
      toOwnerId: 'p2',
      faceDown: true,
    }).state;
    const riftId = riftState.zones.hands.p1.find((id) => riftState.cards[id]?.card.name === 'Cyclonic Rift')!;
    const castRes = applyAction(riftState, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: riftId,
      targets: [{ type: 'card', instanceId: morph2Id }],
    });
    expect(castRes.ok).toBe(true);
    riftState = castRes.state;
    for (let i = 0; i < 6 && riftState.stack.length > 0; i++) {
      const prio = riftState.players[riftState.priorityPlayerIndex].id;
      riftState = applyAction(riftState, { type: 'PASS_PRIORITY', playerId: prio }).state;
    }

    expect(riftState.cards[morph2Id].zone).toBe('hand');
    expect(riftState.cards[morph2Id].revealedTo).toBeUndefined();
    const { publicState: pubRift } = redactGameStateForPublic(riftState);
    expect(pubRift.cards[morph2Id]).toBeUndefined();
    expect(JSON.stringify(pubRift)).not.toContain('Secret Morph Assassin');
    expect(pubRift.log.some((entry) => entry.message.includes('a face-down permanent'))).toBe(true);
  });

  it('distinguishes Vampiric Tutor (secret) vs Cultivate & Enlightened Tutor (revealed)', () => {
    const vampiricTutor = makeCard({
      name: 'Vampiric Tutor',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Search your library for a card, then shuffle and put that card on top. You lose 2 life.',
      colors: ['B'],
    });
    const cultivate = makeCard({
      name: 'Cultivate',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText:
        'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.',
      colors: ['G'],
    });
    const enlightenedTutor = makeCard({
      name: 'Enlightened Tutor',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText:
        'Search your library for an artifact or enchantment card, reveal it, then shuffle and put that card on top.',
      colors: ['W'],
    });

    // 1. Vampiric Tutor -> secret top of library (NEVER revealed!)
    let vampState = createThreePlayerSandbox([[{ card: vampiricTutor, zone: 'hand' }], [], []]);
    const vampId = vampState.zones.hands.p1.find((id) => vampState.cards[id]?.card.name === 'Vampiric Tutor')!;
    vampState = applyAction(vampState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: vampId }).state;
    for (let i = 0; i < 6 && vampState.stack.length > 0; i++) {
      vampState = applyAction(vampState, {
        type: 'PASS_PRIORITY',
        playerId: vampState.players[vampState.priorityPlayerIndex].id,
      }).state;
    }
    if (vampState.pendingChoice?.kind === 'tutor') {
      const chosenId = vampState.pendingChoice.options[0].instanceId!;
      vampState = applyAction(vampState, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: vampState.pendingChoice.id,
        selectedIds: [chosenId],
      }).state;
    }
    const vampTopId = vampState.zones.libraries.p1[0];
    expect(vampState.cards[vampTopId].revealedTo).toBeUndefined();
    const { publicState: pubVamp } = redactGameStateForPublic(vampState);
    expect(pubVamp.cards[vampTopId]).toBeUndefined();

    // 2. Cultivate -> basic land put into hand IS revealedTo: ['all']
    let cultState = createThreePlayerSandbox([[{ card: cultivate, zone: 'hand' }], [], []]);
    const cultId = cultState.zones.hands.p1.find((id) => cultState.cards[id]?.card.name === 'Cultivate')!;
    cultState = applyAction(cultState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cultId }).state;
    for (let i = 0; i < 6 && cultState.stack.length > 0; i++) {
      cultState = applyAction(cultState, {
        type: 'PASS_PRIORITY',
        playerId: cultState.players[cultState.priorityPlayerIndex].id,
      }).state;
    }
    const cultHandKnown = cultState.zones.hands.p1
      .map((id) => cultState.cards[id])
      .filter((c) => c?.revealedTo?.includes('all'));
    expect(cultHandKnown.length).toBeGreaterThanOrEqual(1);

    // 3. Enlightened Tutor (typed_search reveal-tutor) -> top of library IS revealedTo: ['all']
    let etState = createThreePlayerSandbox([[{ card: enlightenedTutor, zone: 'hand' }], [], []]);
    const etId = etState.zones.hands.p1.find((id) => etState.cards[id]?.card.name === 'Enlightened Tutor')!;
    etState = applyAction(etState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: etId }).state;
    for (let i = 0; i < 6 && etState.stack.length > 0; i++) {
      etState = applyAction(etState, {
        type: 'PASS_PRIORITY',
        playerId: etState.players[etState.priorityPlayerIndex].id,
      }).state;
    }
    if (etState.pendingChoice?.kind === 'tutor') {
      const chosenId = etState.pendingChoice.options[0].instanceId!;
      etState = applyAction(etState, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: etState.pendingChoice.id,
        selectedIds: [chosenId],
      }).state;
    }
    const etTopId = etState.zones.libraries.p1[0];
    expect(etState.cards[etTopId].revealedTo).toEqual(['all']);
    const { publicState: pubEt } = redactGameStateForPublic(etState);
    expect(pubEt.cards[etTopId]?.card.name).toBe(etState.cards[etTopId].card.name);
  });

  it("keeps Bolas's Citadel private to controller while Future Sight is public, and Wandering Eye exposes ALL hands", () => {
    const citadel = makeCard({
      name: "Bolas's Citadel",
      manaCost: '{3}{B}{B}{B}',
      cmc: 6,
      typeLine: 'Legendary Artifact',
      oracleText: 'You may look at the top card of your library any time.\nYou may play lands and cast spells from the top of your library.',
      colors: ['B'],
    });
    const futureSight = makeCard({
      name: 'Future Sight',
      manaCost: '{2}{U}{U}{U}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText: 'Play with the top card of your library revealed.',
      colors: ['U'],
    });
    const wanderingEye = makeCard({
      name: 'Wandering Eye',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Creature — Illusion',
      oracleText: 'Flying\nAll players play with their hands revealed.',
      colors: ['U'],
      power: '1',
      toughness: '3',
    });
    const citadelTop = makeCard({ name: 'Citadel Secret Top', typeLine: 'Sorcery', manaCost: '{2}{B}', cmc: 3 });
    const futureTop = makeCard({ name: 'Future Public Top', typeLine: 'Instant', manaCost: '{U}', cmc: 1 });
    const aliceHand = makeCard({ name: 'Alice Exposed Eye Card', typeLine: 'Instant', manaCost: '{U}', cmc: 1 });
    const bobHand = makeCard({ name: 'Bob Exposed Eye Card', typeLine: 'Instant', manaCost: '{R}', cmc: 1 });

    // 1. Bolas's Citadel -> private top-look ONLY for controller (p1), NEVER in publicState or p2!
    let citState = createThreePlayerSandbox([
      [
        { card: citadel, zone: 'battlefield' },
        { card: citadelTop, zone: 'library' },
      ],
      [],
      [],
    ]);
    const citTopId = citState.zones.libraries.p1.find((id) => citState.cards[id]?.card.name === 'Citadel Secret Top')!;
    citState = applyAction(citState, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [citTopId],
    }).state;

    // Bolas's Citadel grants private top-of-library look ONLY to p1 (never publicly revealed or known to opponents!)
    expect(citState.cards[citTopId].revealedTo).toBeUndefined();
    expect(isCardKnownToOpponents(citState, citState.cards[citTopId])).toBe(false);
    const { publicState: pubCit, privateViews: privCit } = redactGameStateForPublic(citState);
    expect(JSON.stringify(pubCit)).not.toContain('Citadel Secret Top');
    const p1CitView = mergePrivateView(pubCit, privCit.p1);
    const p2CitView = mergePrivateView(pubCit, privCit.p2);
    expect(getKnownTopLibraryCardForViewer(p1CitView, 'p1', 'p1')?.card.name).toBe('Citadel Secret Top');
    expect(getKnownTopLibraryCardForViewer(p2CitView, 'p1', 'p2')).toBeNull();
    expect(JSON.stringify(p2CitView)).not.toContain('Citadel Secret Top');

    // 2. Future Sight -> public top-library reveal visible to everyone
    let fsState = createThreePlayerSandbox([
      [
        { card: futureSight, zone: 'battlefield' },
        { card: futureTop, zone: 'library' },
      ],
      [],
      [],
    ]);
    const fsTopId = fsState.zones.libraries.p1.find((id) => fsState.cards[id]?.card.name === 'Future Public Top')!;
    fsState = applyAction(fsState, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [fsTopId],
    }).state;
    expect(fsState.cards[fsTopId].revealedTo).toEqual(['all']);
    const { publicState: pubFs } = redactGameStateForPublic(fsState);
    expect(getKnownTopLibraryCardForViewer(pubFs, 'p1', 'p2')?.card.name).toBe('Future Public Top');

    // 3. Wandering Eye -> exposes ALL players' hands including controller p1!
    const eyeState = createThreePlayerSandbox([
      [
        { card: wanderingEye, zone: 'battlefield' },
        { card: aliceHand, zone: 'hand' },
      ],
      [{ card: bobHand, zone: 'hand' }],
      [],
    ]);
    const aliceHandId = eyeState.zones.hands.p1.find((id) => eyeState.cards[id]?.card.name === 'Alice Exposed Eye Card')!;
    const bobHandId = eyeState.zones.hands.p2.find((id) => eyeState.cards[id]?.card.name === 'Bob Exposed Eye Card')!;
    expect(eyeState.cards[aliceHandId].revealedTo).toEqual(['all']);
    expect(eyeState.cards[bobHandId].revealedTo).toEqual(['all']);
  });

  it('clears revealedTo on same-zone library tuck, Scry 2, MANUAL_REORDER_LIBRARY_TOP, and closes activePeeks on shuffle', () => {
    const topA = makeCard({ name: 'Revealed Top Alpha', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 });
    const topB = makeCard({ name: 'Revealed Top Beta', typeLine: 'Artifact', manaCost: '{2}', cmc: 2 });

    let state = createThreePlayerSandbox([
      [
        { card: topA, zone: 'library' },
        { card: topB, zone: 'library' },
      ],
      [],
      [],
    ]);

    const idA = state.zones.libraries.p1.find((id) => state.cards[id]?.card.name === 'Revealed Top Alpha')!;
    const idB = state.zones.libraries.p1.find((id) => state.cards[id]?.card.name === 'Revealed Top Beta')!;

    // Order [idA, idB] on top, then explicitly reveal both
    state = applyAction(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [idA, idB],
    }).state;
    state = applyAction(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [idA, idB],
      toPlayers: 'all',
    }).state;
    expect(state.cards[idA].revealedTo).toEqual(['all']);
    expect(state.cards[idB].revealedTo).toEqual(['all']);

    // 1. Same-zone library tuck (library -> library bottom) clears revealedTo on idA
    state = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: idA,
      toZone: 'library',
      position: 'bottom',
    }).state;
    expect(state.cards[idA].revealedTo).toBeUndefined();
    expect(state.cards[idA].revealedToAll).toBe(false);

    // 2. MANUAL_REORDER_LIBRARY_TOP clears revealedTo on idB
    state = applyAction(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [idB],
    }).state;
    expect(state.cards[idB].revealedTo).toBeUndefined();
    expect(state.cards[idB].revealedToAll).toBe(false);

    // 3. Scry 2 clears revealedTo on all scried candidates
    state = applyAction(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [idA, idB],
    }).state;
    state = applyAction(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [idA, idB],
      toPlayers: 'all',
    }).state;
    state = {
      ...state,
      pendingChoice: {
        id: 'choice_scry_test_1',
        kind: 'scry',
        playerId: 'p1',
        prompt: 'Scry 2',
        minSelections: 0,
        maxSelections: 2,
        options: [
          { id: idA, label: 'Revealed Top Alpha', instanceId: idA },
          { id: idB, label: 'Revealed Top Beta', instanceId: idB },
        ],
        candidateInstanceIds: [idA, idB],
      },
    };
    const scryRes = applyAction(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: 'choice_scry_test_1',
      selectedIds: [idA],
      scryTopOrderIds: [idB],
      scryBottomIds: [idA],
    });
    expect(scryRes.ok).toBe(true);
    state = scryRes.state;
    expect(state.cards[idA].revealedTo).toBeUndefined();
    expect(state.cards[idB].revealedTo).toBeUndefined();

    // 4. Open a public library peek, then cast Demonic Tutor (automated shufflePlayerLibrary) -> activePeeks MUST close!
    state = applyAction(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p1',
      zone: 'library',
      count: 3,
      from: 'top',
      revealToAll: true,
    }).state;
    expect(state.activePeeks?.length).toBe(1);

    // Spawn and resolve Demonic Tutor to trigger automated shufflePlayerLibrary
    const dtSpawn = createThreePlayerSandbox([[{ card: DEMONIC_TUTOR_CARD, zone: 'hand' }], [], []]);
    let peekShuffleState = applyAction(dtSpawn, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p1',
      zone: 'library',
      count: 3,
      from: 'top',
      revealToAll: true,
    }).state;
    expect(peekShuffleState.activePeeks?.length).toBe(1);
    const dtId = peekShuffleState.zones.hands.p1.find((id) => peekShuffleState.cards[id]?.card.name === 'Demonic Tutor')!;
    peekShuffleState = applyAction(peekShuffleState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dtId }).state;
    for (let i = 0; i < 6 && peekShuffleState.stack.length > 0; i++) {
      peekShuffleState = applyAction(peekShuffleState, {
        type: 'PASS_PRIORITY',
        playerId: peekShuffleState.players[peekShuffleState.priorityPlayerIndex].id,
      }).state;
    }
    if (peekShuffleState.pendingChoice?.kind === 'tutor') {
      const pick = peekShuffleState.pendingChoice.options[0].instanceId!;
      peekShuffleState = applyAction(peekShuffleState, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: peekShuffleState.pendingChoice.id,
        selectedIds: [pick],
      }).state;
    }
    expect(peekShuffleState.activePeeks).toBeUndefined();
    const { publicState: pubAfterShuffle } = redactGameStateForPublic(peekShuffleState);
    expect(pubAfterShuffle.activePeeks).toBeUndefined();
    expect(pubAfterShuffle.zones.libraries.p1.every((id) => id.startsWith('hidden_lib_p1_'))).toBe(true);
  });

  it('hardens TABLE_ARROW against non-string DoS payloads, 100KB labels, seat/color spoofing, and cross-author ID collisions', async () => {
    // 1. Non-string id / label / playerId / authorName MUST NOT throw TypeError
    const malformedAction = {
      type: 'TABLE_ARROW',
      playerId: { evil: true } as unknown as string,
      op: 'add',
      arrow: {
        id: 12345 as unknown as string,
        from: { kind: 'card', id: 'c1' },
        to: { kind: 'player', id: 'p2' },
        label: ['not', 'a', 'string'] as unknown as string,
        color: '#ff00ff',
        pinned: true,
      },
    } as Extract<GameAction, { type: 'TABLE_ARROW' }>;

    expect(() =>
      applyTableArrowMutation([], malformedAction, null as unknown as string, 2, 10_000)
    ).not.toThrow();

    const parsed = applyTableArrowMutation([], malformedAction, null as unknown as string, 2, 10_000);
    expect(parsed.length).toBe(1);
    expect(parsed[0].color).toBe(getSeatArrowColor(2)); // Untrusted #ff00ff overridden!
    expect(parsed[0].label).toBeUndefined();

    // 2. 100KB label truncated cleanly to <= 48 chars
    const hugeLabel = 'A'.repeat(100_000);
    const truncArrows = applyTableArrowMutation(
      [],
      {
        type: 'TABLE_ARROW',
        playerId: 'p1',
        op: 'add',
        arrow: {
          id: 'arr-huge',
          from: { kind: 'card', id: 'c1' },
          to: { kind: 'player', id: 'p2' },
          label: hugeLabel,
          color: '#000000',
          pinned: true,
        },
      },
      'Alice',
      0,
      10_001
    );
    expect(truncArrows[0].label?.length).toBeLessThanOrEqual(48);
    expect(truncArrows[0].color).toBe(getSeatArrowColor(0));

    // 3. Cross-author arrow.id collision regenerates ID and NEVER overwrites another author's arrow!
    const existingByAlice: TableArrow[] = [
      {
        id: 'shared-id-1',
        authorPlayerId: 'p1',
        authorName: 'Alice',
        color: getSeatArrowColor(0),
        from: { kind: 'card', id: 'c1' },
        to: { kind: 'player', id: 'p2' },
        label: 'Alice arrow',
        pinned: true,
        createdAt: 10_000,
        expiresAt: null,
      },
    ];
    const afterCollision = applyTableArrowMutation(
      existingByAlice,
      {
        type: 'TABLE_ARROW',
        playerId: 'p2',
        op: 'add',
        arrow: {
          id: 'shared-id-1',
          from: { kind: 'card', id: 'c2' },
          to: { kind: 'player', id: 'p1' },
          label: 'Bob spoof attempt',
          pinned: true,
        },
      },
      'Bob',
      1,
      10_005
    );
    expect(afterCollision.length).toBe(2);
    expect(afterCollision.find((a) => a.authorPlayerId === 'p1')?.id).toBe('shared-id-1');
    expect(afterCollision.find((a) => a.authorPlayerId === 'p2')?.id).not.toBe('shared-id-1');
    expect(afterCollision.find((a) => a.authorPlayerId === 'p2')?.color).toBe(getSeatArrowColor(1));

    // 4. applyHostTableArrowAction strictly rejects unseated / bot authors
    const room = await roomService.createRoom({
      host: {
        uid: 'host-u1',
        email: 'host@test.local',
        displayName: 'Host Alice',
        createdAt: '2026-01-01T00:00:00.000Z',
        lastSeenAt: '2026-01-01T00:00:00.000Z',
      },
      name: 'Arrow Security Room',
      maxPlayers: 4,
    });
    await roomService.addBotToRoom(room.id, 'Bot Bob');
    const updatedRooms = await roomService.listActiveRooms();
    const freshRoom = updatedRooms.find((r) => r.id === room.id)!;
    const botSeat = freshRoom.seats.find((s) => s.isBot)!;

    // Unseated intruder rejected
    const afterIntruder = await roomService.applyHostTableArrowAction(room.id, {
      type: 'TABLE_ARROW',
      playerId: 'unseated-hacker',
      op: 'add',
      arrow: {
        id: 'hack-1',
        from: { kind: 'card', id: 'c1' },
        to: { kind: 'player', id: 'host-u1' },
        pinned: true,
      },
    });
    expect(afterIntruder).toEqual([]);

    // Bot seat spoof rejected
    const afterBotSpoof = await roomService.applyHostTableArrowAction(room.id, {
      type: 'TABLE_ARROW',
      playerId: botSeat.playerId,
      op: 'add',
      arrow: {
        id: 'hack-bot',
        from: { kind: 'card', id: 'c1' },
        to: { kind: 'player', id: 'host-u1' },
        pinned: true,
      },
    });
    expect(afterBotSpoof).toEqual([]);

    // Seated human succeeds and pins seat color
    const afterHost = await roomService.applyHostTableArrowAction(room.id, {
      type: 'TABLE_ARROW',
      playerId: 'host-u1',
      op: 'add',
      arrow: {
        id: 'legit-1',
        from: { kind: 'card', id: 'c1' },
        to: { kind: 'player', id: botSeat.playerId },
        color: '#123456',
        pinned: true,
      },
    });
    expect(afterHost.length).toBe(1);
    expect(afterHost[0].authorName).toBe('Host Alice');
    expect(afterHost[0].color).toBe(getSeatArrowColor(0));
  });
});
