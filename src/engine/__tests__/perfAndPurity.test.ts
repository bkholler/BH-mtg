import { describe, expect, it } from 'vitest';
import type { CardData, GameAction, GameState } from '@/types';
import {
  applyAction,
  computeBotAction,
  createGame,
  createSandboxGame,
  evaluateContinuousEffects,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  hasDefenderDeclaredBlockers,
  resolvePopulate,
} from '../index';
import { hasActiveLayerEffects } from '../cardUtils';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeFull100CardDeck,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function deepFreezeCardData(card: CardData): CardData {
  if (card.colors) Object.freeze(card.colors);
  if (card.colorIdentity) Object.freeze(card.colorIdentity);
  if (card.keywords) Object.freeze(card.keywords);
  if (card.producedMana) Object.freeze(card.producedMana);
  if (card.legalities) Object.freeze(card.legalities);
  if (card.imageUris) Object.freeze(card.imageUris);
  if (card.cardFaces) {
    for (const face of card.cardFaces) {
      if (face.colors) Object.freeze(face.colors);
      if (face.imageUris) Object.freeze(face.imageUris);
      Object.freeze(face);
    }
    Object.freeze(card.cardFaces);
  }
  return Object.freeze(card);
}

describe('Engine Hot-Path Performance, Determinism & Snapshot/CardData Purity', () => {
  it('shares immutable CardData references across actions while strictly isolating Undo snapshots and all mutable state containers', () => {
    const frozenCommander = deepFreezeCardData(makeCard({ ...CARDS.aurelia }));
    const frozenPlains = deepFreezeCardData(makeCard({ ...CARDS.plains }));
    const frozenMountain = deepFreezeCardData(makeCard({ ...CARDS.mountain }));
    const frozenBear = deepFreezeCardData(makeCard({ ...CARDS.grizzlyBears }));
    const frozenAngel = deepFreezeCardData(makeCard({ ...CARDS.serraAngel }));

    const deck = makeSimpleDeck('PurityDeck', frozenCommander, [
      { card: frozenPlains, quantity: 15 },
      { card: frozenMountain, quantity: 15 },
      { card: frozenBear, quantity: 10 },
      { card: frozenAngel, quantity: 10 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Host Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      settings: { allowUndo: true },
      rngSeed: 9001,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // 1. Play a land and create a creature token so we have mutable battlefield permanents
    const landId = state.zones.hands.p1.find((id) => state.cards[id].card.typeLine.includes('Land'))!;
    const beforeLandState = state;
    const afterLandState = mustApply(beforeLandState, {
      type: 'PLAY_LAND',
      playerId: 'p1',
      instanceId: landId,
    });

    // Verify immutable CardData reference sharing (zero per-action CardData deep-cloning!)
    for (const id of Object.keys(beforeLandState.cards)) {
      expect(afterLandState.cards[id].card).toBe(beforeLandState.cards[id].card);
      expect(afterLandState.cards[id]).not.toBe(beforeLandState.cards[id]);
    }
    expect(afterLandState.log).not.toBe(beforeLandState.log);
    if (beforeLandState.log.length > 0) {
      expect(afterLandState.log[0]).toBe(beforeLandState.log[0]);
    }

    // Create a token and record a snapshot right before a reversible action
    state = mustApply(afterLandState, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Angel',
      power: 4,
      toughness: 4,
      colors: ['W'],
      keywords: ['Flying', 'Vigilance'],
      oracleText: 'Flying, vigilance',
      count: 1,
    });
    const tokenId = state.zones.battlefield.find((id) => state.cards[id].isToken)!;

    // Populate and face-down clone MUST NOT mutate frozen source CardData
    const expectedLandCard = state.cards[landId].card;
    const popCopy = resolvePopulate(state, 'p1');
    expect(popCopy.populated).toBe(true);
    state = mustApply(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      instanceId: landId,
      count: 1,
    });
    expect(state.cards[landId].card).toBe(expectedLandCard);

    // Snapshot pre-action state and execute a reversible life adjustment (pushing onto Undo stack)
    const preUndoSnapshot = state;
    const preBfLen = preUndoSnapshot.zones.battlefield.length;
    const preHandLen = preUndoSnapshot.zones.hands.p1.length;
    const preLogLen = preUndoSnapshot.log.length;
    const preLifeP2 = preUndoSnapshot.players[1].life;
    const preTokenTapped = preUndoSnapshot.cards[tokenId].tapped;
    const preTokenCounters = { ...preUndoSnapshot.cards[tokenId].counters };
    const preTokenGranted = [...preUndoSnapshot.cards[tokenId].grantedKeywords];

    const postActionState = mustApply(preUndoSnapshot, {
      type: 'MANUAL_ADJUST_LIFE',
      playerId: 'p2',
      targetPlayerId: 'p2',
      delta: -12,
    });
    expect(postActionState.players[1].life).toBe(preLifeP2 - 12);

    // Fork a separate post-action branch and aggressively mutate EVERY mutable container on it
    const mutatedBranch = mustApply(postActionState, {
      type: 'PASS_PRIORITY',
      playerId: postActionState.players[postActionState.priorityPlayerIndex].id,
    });
    mutatedBranch.cards[tokenId].tapped = !preTokenTapped;
    mutatedBranch.cards[tokenId].damageMarked = 99;
    mutatedBranch.cards[tokenId].counters['+1/+1'] = 777;
    mutatedBranch.cards[tokenId].grantedKeywords.push('Indestructible');
    mutatedBranch.cards[tokenId].tempGrantedKeywords = [
      ...(mutatedBranch.cards[tokenId].tempGrantedKeywords ?? []),
      'Haste',
    ];
    mutatedBranch.zones.battlefield.push('corrupted_bf_id');
    mutatedBranch.zones.hands.p1.push('corrupted_hand_id');
    mutatedBranch.players[0].life = -999;
    mutatedBranch.players[0].manaPool.G = 999;
    mutatedBranch.players[0].commanderDamageTaken['fake_cmd'] = 21;
    mutatedBranch.players[0].commanderTax['fake_cmd'] = 10;
    mutatedBranch.log.push({
      id: 'corrupted_log',
      turn: 99,
      phase: 'ending',
      step: 'cleanup',
      timestamp: '2026-01-01T00:00:00.000Z',
      category: 'system',
      message: 'corrupted entry',
    });
    mutatedBranch.combat.attackers.push({
      attackerId: 'corrupted_atk',
      defendingPlayerId: 'p2',
      blocked: false,
      blockerIds: [],
    });

    // Verify BOTH `preUndoSnapshot` AND `postActionState` are 100% uncorrupted!
    expect(preUndoSnapshot.cards[tokenId].tapped).toBe(preTokenTapped);
    expect(preUndoSnapshot.cards[tokenId].damageMarked).toBe(0);
    expect(preUndoSnapshot.cards[tokenId].counters).toEqual(preTokenCounters);
    expect(preUndoSnapshot.cards[tokenId].grantedKeywords).toEqual(preTokenGranted);
    expect(preUndoSnapshot.zones.battlefield.length).toBe(preBfLen);
    expect(preUndoSnapshot.zones.hands.p1.length).toBe(preHandLen);
    expect(preUndoSnapshot.players[0].life).toBe(40);
    expect(preUndoSnapshot.players[0].manaPool.G).toBe(0);
    expect(preUndoSnapshot.players[0].commanderDamageTaken['fake_cmd']).toBeUndefined();
    expect(preUndoSnapshot.players[0].commanderTax['fake_cmd']).toBeUndefined();
    expect(preUndoSnapshot.log.length).toBe(preLogLen);
    expect(preUndoSnapshot.combat.attackers.length).toBe(0);

    expect(postActionState.cards[tokenId].tapped).toBe(preTokenTapped);
    expect(postActionState.cards[tokenId].counters['+1/+1']).toBeUndefined();
    expect(postActionState.zones.battlefield).not.toContain('corrupted_bf_id');
    expect(postActionState.players[0].manaPool.G).toBe(0);

    // Host-approved Undo rolls back cleanly from `postActionState` with zero cross-branch leakage
    let undoState = mustApply(postActionState, {
      type: 'REQUEST_UNDO',
      playerId: 'p2',
      reason: 'Undo isolation check',
    });
    expect(undoState.pendingChoice?.kind).toBe('undo_approval');
    undoState = mustApply(undoState, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: undoState.pendingChoice!.id,
      approved: true,
    });
    expect(undoState.players[1].life).toBe(preLifeP2);
    expect(undoState.cards[tokenId].tapped).toBe(preTokenTapped);
    expect(undoState.cards[tokenId].counters).toEqual(preTokenCounters);
    expect(undoState.zones.battlefield.length).toBe(preBfLen);
  });

  it('executes late-game bf=55+ DECLARE_BLOCKERS bot computation with active CR 613 layers in under 50ms', () => {
    // Build realistic late-game Commander staples & active layer continuous effects
    const mirarisWake = deepFreezeCardData(
      makeCard({
        name: "Mirari's Wake",
        manaCost: '{3}{G}{W}',
        cmc: 5,
        typeLine: 'Enchantment',
        oracleText:
          'Creatures you control get +1/+1.\nWhenever you tap a land for mana, add one mana of any type that land produced.',
        colors: ['G', 'W'],
        colorIdentity: ['G', 'W'],
      })
    );
    const eleshNorn = deepFreezeCardData(
      makeCard({
        name: 'Elesh Norn, Grand Cenobite',
        manaCost: '{5}{W}{W}',
        cmc: 7,
        typeLine: 'Legendary Creature — Phyrexian Praetor',
        oracleText: 'Vigilance\nOther creatures you control get +2/+2.\nCreatures your opponents control get -2/-2.',
        colors: ['W'],
        colorIdentity: ['W'],
        keywords: ['Vigilance'],
        power: '4',
        toughness: '7',
      })
    );
    const lightningGreaves = deepFreezeCardData(
      makeCard({
        name: 'Lightning Greaves',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature has haste and shroud.\nEquip {0}',
        keywords: ['Equip'],
      })
    );
    const swiftfootBoots = deepFreezeCardData(
      makeCard({
        name: 'Swiftfoot Boots',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
        keywords: ['Equip'],
      })
    );
    const chromaticLantern = deepFreezeCardData(
      makeCard({
        name: 'Chromatic Lantern',
        manaCost: '{3}',
        cmc: 3,
        typeLine: 'Artifact',
        oracleText: 'Lands you control have "{T}: Add one mana of any color."\n{T}: Add one mana of any color.',
      })
    );
    const levitation = deepFreezeCardData(
      makeCard({
        name: 'Levitation',
        manaCost: '{2}{U}{U}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'Creatures you control have flying.',
        colors: ['U'],
        colorIdentity: ['U'],
      })
    );

    const attackerBlueprints: CardData[] = [
      makeCard({
        name: 'Skybreaker Dragon',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        typeLine: 'Creature — Dragon',
        oracleText: 'Flying, trample',
        colors: ['R'],
        keywords: ['Flying', 'Trample'],
        power: '6',
        toughness: '6',
      }),
      makeCard({
        name: 'Menacing Ravager',
        manaCost: '{3}{B}{R}',
        cmc: 5,
        typeLine: 'Creature — Demon',
        oracleText: 'Menace, deathtouch',
        colors: ['B', 'R'],
        keywords: ['Menace', 'Deathtouch'],
        power: '5',
        toughness: '5',
      }),
      makeCard({
        name: 'First Strike Knight',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Creature — Knight',
        oracleText: 'First strike, vigilance, lifelink',
        colors: ['W'],
        keywords: ['First strike', 'Vigilance', 'Lifelink'],
        power: '4',
        toughness: '4',
      }),
      makeCard({
        name: 'Shadow Stalker',
        manaCost: '{2}{B}',
        cmc: 3,
        typeLine: 'Creature — Rogue',
        oracleText: 'Skulk, deathtouch',
        colors: ['B'],
        keywords: ['Skulk', 'Deathtouch'],
        power: '3',
        toughness: '4',
      }),
      makeCard({
        name: 'Trampling Behemoth',
        manaCost: '{4}{G}{G}',
        cmc: 6,
        typeLine: 'Creature — Beast',
        oracleText: 'Trample, menace',
        colors: ['G'],
        keywords: ['Trample', 'Menace'],
        power: '7',
        toughness: '7',
      }),
      makeCard({
        name: 'Armored Angel',
        manaCost: '{3}{W}{W}',
        cmc: 5,
        typeLine: 'Creature — Angel',
        oracleText: 'Flying, double strike',
        colors: ['W'],
        keywords: ['Flying', 'Double strike'],
        power: '4',
        toughness: '5',
      }),
    ].map(deepFreezeCardData);

    const blockerBlueprints: CardData[] = [
      makeCard({
        name: 'Canopy Guardian',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Creature — Spider',
        oracleText: 'Reach, deathtouch',
        colors: ['G'],
        keywords: ['Reach', 'Deathtouch'],
        power: '3',
        toughness: '5',
      }),
      makeCard({
        name: 'Aegis Sentinel',
        manaCost: '{3}{W}',
        cmc: 4,
        typeLine: 'Creature — Angel',
        oracleText: 'Flying, indestructible',
        colors: ['W'],
        keywords: ['Flying', 'Indestructible'],
        power: '4',
        toughness: '5',
      }),
      makeCard({
        name: 'Stonewall Golem',
        manaCost: '{4}',
        cmc: 4,
        typeLine: 'Artifact Creature — Golem',
        oracleText: 'Defender, reach',
        keywords: ['Defender', 'Reach'],
        power: '3',
        toughness: '8',
      }),
      makeCard({
        name: 'Valiant Defender',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Creature — Soldier',
        oracleText: 'First strike, lifelink',
        colors: ['W'],
        keywords: ['First strike', 'Lifelink'],
        power: '4',
        toughness: '5',
      }),
      makeCard({
        name: 'Sky Warden',
        manaCost: '{3}{U}',
        cmc: 4,
        typeLine: 'Creature — Bird Wizard',
        oracleText: 'Flying, vigilance',
        colors: ['U'],
        keywords: ['Flying', 'Vigilance'],
        power: '4',
        toughness: '5',
      }),
      makeCard({
        name: 'Ironbark Hydra',
        manaCost: '{4}{G}',
        cmc: 5,
        typeLine: 'Creature — Hydra',
        oracleText: 'Trample',
        colors: ['G'],
        keywords: ['Trample'],
        power: '6',
        toughness: '7',
      }),
    ].map(deepFreezeCardData);

    const baseDeck = makeSimpleDeck('BenchFiller', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.forest, quantity: 10 },
    ]);

    const p1Placements = [
      { card: mirarisWake, zone: 'battlefield' as const },
      { card: eleshNorn, zone: 'battlefield' as const },
      { card: lightningGreaves, zone: 'battlefield' as const },
      { card: chromaticLantern, zone: 'battlefield' as const },
      ...Array.from({ length: 16 }, (_, i) => ({
        card: attackerBlueprints[i % attackerBlueprints.length],
        zone: 'battlefield' as const,
        summoningSick: false,
      })),
      { card: CARDS.plains, zone: 'battlefield' as const, count: 6 },
    ];

    const p2Placements = [
      { card: mirarisWake, zone: 'battlefield' as const },
      { card: levitation, zone: 'battlefield' as const },
      { card: swiftfootBoots, zone: 'battlefield' as const },
      ...Array.from({ length: 16 }, (_, i) => ({
        card: blockerBlueprints[i % blockerBlueprints.length],
        zone: 'battlefield' as const,
        summoningSick: false,
      })),
      { card: CARDS.forest, zone: 'battlefield' as const, count: 6 },
    ];

    const p3Placements = [
      { card: CARDS.solRing, zone: 'battlefield' as const },
      { card: CARDS.arcaneSignet, zone: 'battlefield' as const },
      { card: CARDS.island, zone: 'battlefield' as const, count: 5 },
      { card: CARDS.serraAngel, zone: 'battlefield' as const, summoningSick: false },
    ];

    const p4Placements = [
      { card: CARDS.commandTower, zone: 'battlefield' as const },
      { card: CARDS.swamp, zone: 'battlefield' as const, count: 4 },
      { card: CARDS.grizzlyBears, zone: 'battlefield' as const, summoningSick: false },
    ];

    let state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Attacker Bot', isBot: true, life: 36, deck: baseDeck, placements: p1Placements },
        { id: 'p2', uid: 'u2', name: 'Defender Bot', isBot: true, life: 24, deck: baseDeck, placements: p2Placements },
        { id: 'p3', uid: 'u3', name: 'Seat 3 Bot', isBot: true, life: 32, deck: baseDeck, placements: p3Placements },
        { id: 'p4', uid: 'u4', name: 'Seat 4 Bot', isBot: true, life: 28, deck: baseDeck, placements: p4Placements },
      ],
      startingStep: 'declare_attackers',
      rngSeed: 424242,
    });

    // Attach Lightning Greaves to one attacker and Swiftfoot Boots to one defender to exercise attachment layers
    const p1Creatures = state.zones.battlefield.filter(
      (id) =>
        state.cards[id].controllerId === 'p1' &&
        state.cards[id].card.typeLine.includes('Creature') &&
        state.cards[id].card.name !== 'Elesh Norn, Grand Cenobite'
    );
    const p2Creatures = state.zones.battlefield.filter(
      (id) => state.cards[id].controllerId === 'p2' && state.cards[id].card.typeLine.includes('Creature')
    );
    const greavesId = state.zones.battlefield.find(
      (id) => state.cards[id].card.name === 'Lightning Greaves'
    )!;
    const bootsId = state.zones.battlefield.find(
      (id) => state.cards[id].card.name === 'Swiftfoot Boots'
    )!;
    state.cards[greavesId].attachedTo = p1Creatures[0];
    state.cards[bootsId].attachedTo = p2Creatures[0];

    expect(state.zones.battlefield.length).toBeGreaterThanOrEqual(55);
    expect(hasActiveLayerEffects(state)).toBe(true);

    // Sanity-check CR 613 layers are genuinely active on this board
    const layers = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(getEffectiveKeywords(state, p1Creatures[0], layers)).toContain('Shroud');
    expect(getEffectivePowerToughness(state, p1Creatures[0], layers)!.power).toBeGreaterThanOrEqual(6);

    // Declare 16 attackers at p2, then pass priority round to advance into `declare_blockers`
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: p1Creatures.map((attackerId) => ({
        attackerId,
        defendingPlayerId: 'p2',
      })),
    });
    state = passAllPriority(state);
    expect(state.step).toBe('declare_blockers');
    expect(state.combat.attackers.length).toBe(16);

    // Measure `computeBotAction` during `declare_blockers` (formerly 1,906ms on bf=57 boards!)
    const startMs = performance.now();
    const blockAction = computeBotAction(state, 'p2');
    const elapsedMs = performance.now() - startMs;

    expect(blockAction).not.toBeNull();
    expect(blockAction!.type).toBe('DECLARE_BLOCKERS');
    expect(elapsedMs).toBeLessThan(50);

    // Confirm the chosen blocks are 100% legal and accepted by the rules engine
    const applied = applyAction(state, blockAction!);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.state.combat.blockers.length).toBeGreaterThan(0);
    }
  });

  it('completes a full 4-player 20-turn 100-card Commander pod quickly with 100% bit-for-bit determinism', () => {
    const runPod = (seed: number) => {
      const decks = [
        makeFull100CardDeck('Boros Aggro', CARDS.aurelia, CARDS.plains, CARDS.mountain, [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.swordsToPlowshares,
          CARDS.lightningGreaves,
          CARDS.serraAngel,
        ]),
        makeFull100CardDeck('Golgari Midrange', CARDS.meren, CARDS.swamp, CARDS.forest, [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.cultivate,
          CARDS.llanowarElves,
        ]),
        makeFull100CardDeck('Izzet Tempo', CARDS.nivMizzet, CARDS.island, CARDS.mountain, [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.rhysticStudy,
          CARDS.lightningGreaves,
        ]),
        makeFull100CardDeck('Simic Ramp', CARDS.aesi, CARDS.island, CARDS.forest, [
          CARDS.solRing,
          CARDS.arcaneSignet,
          CARDS.commandTower,
          CARDS.cultivate,
          CARDS.llanowarElves,
        ]),
      ];
      // Freeze every CardData object in all 4 decks to prove ZERO in-place CardData mutation during gameplay!
      for (const d of decks) {
        for (const c of d.commanders) if (c.card) deepFreezeCardData(c.card);
        for (const c of d.cards) if (c.card) deepFreezeCardData(c.card);
      }

      let state: GameState = createGame({
        players: [
          { id: 'p1', uid: 'u1', name: 'Bot 1', deck: decks[0], isBot: true },
          { id: 'p2', uid: 'u2', name: 'Bot 2', deck: decks[1], isBot: true },
          { id: 'p3', uid: 'u3', name: 'Bot 3', deck: decks[2], isBot: true },
          { id: 'p4', uid: 'u4', name: 'Bot 4', deck: decks[3], isBot: true },
        ],
        rngSeed: seed,
      });

      const originalIds = Object.keys(state.cards);
      const trace: string[] = [];
      const t0 = performance.now();

      for (let i = 0; i < 1500; i++) {
        if (state.status === 'finished' || state.turnNumber >= 20) break;

        let actorId: string | undefined;
        if (state.status === 'mulligan') {
          actorId = state.players.find((p) => !p.hasKeptHand)?.id;
        } else if (state.pendingChoice) {
          actorId = state.pendingChoice.playerId;
        } else if (state.step === 'declare_blockers' && state.combat.active) {
          const pendingDefender = state.combat.attackers.find(
            (a) =>
              !state.players.find((p) => p.id === a.defendingPlayerId)?.eliminated &&
              !hasDefenderDeclaredBlockers(state, a.defendingPlayerId)
          )?.defendingPlayerId;
          actorId = pendingDefender ?? state.players[state.priorityPlayerIndex]?.id;
        } else {
          actorId = state.players[state.priorityPlayerIndex]?.id;
        }
        if (!actorId) break;

        let action: GameAction | null = computeBotAction(state, actorId);
        if (!action) {
          action = { type: 'PASS_PRIORITY', playerId: actorId };
        }
        const res = applyAction(state, action);
        expect(res.ok).toBe(true);
        if (!res.ok) break;
        state = res.state;
        trace.push(`${state.actionSequence}:${action.type}:${action.playerId}`);
      }

      const elapsedMs = performance.now() - t0;
      assertCardConservationInvariants(state, originalIds);

      return {
        elapsedMs,
        turnNumber: state.turnNumber,
        status: state.status,
        actionSequence: state.actionSequence,
        rngSeed: state.rngSeed,
        lives: state.players.map((p) => ({ id: p.id, life: p.life, eliminated: p.eliminated })),
        battlefield: state.zones.battlefield.map((id) => ({
          id,
          name: state.cards[id]?.card.name,
          tapped: state.cards[id]?.tapped,
        })),
        trace,
      };
    };

    const run1 = runPod(20260401);
    const run2 = runPod(20260401);

    // Must reach Turn 20 or finish decisively, and stay fast (< 3s)
    expect(run1.turnNumber >= 20 || run1.status === 'finished').toBe(true);
    expect(run1.elapsedMs).toBeLessThan(3000);
    expect(run2.elapsedMs).toBeLessThan(3000);

    // Bit-for-bit deterministic parity across independent executions!
    expect(run2.turnNumber).toBe(run1.turnNumber);
    expect(run2.status).toBe(run1.status);
    expect(run2.actionSequence).toBe(run1.actionSequence);
    expect(run2.rngSeed).toBe(run1.rngSeed);
    expect(run2.lives).toEqual(run1.lives);
    expect(run2.battlefield).toEqual(run1.battlefield);
    expect(run2.trace).toEqual(run1.trace);
  });
});
