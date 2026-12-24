import { describe, expect, it } from 'vitest';
import type { CardData, Deck, DeckCardEntry, GameState } from '@/types';
import {
  applyAction,
  createSandboxGame,
  getKnownHandCardsForViewer,
  getKnownTopLibraryCardForViewer,
  isCardKnownToOpponents,
  mergePrivateView,
  redactGameStateForPublic,
} from '@/engine';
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
});
