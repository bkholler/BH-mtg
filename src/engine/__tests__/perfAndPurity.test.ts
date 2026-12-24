import { describe, expect, it } from 'vitest';
import type { CardData, GameAction, GameState } from '@/types';
import {
  applyAction,
  canCreatureBlockAttacker,
  computeBotAction,
  createGame,
  createSandboxGame,
  evaluateContinuousEffects,
  evaluateEnteredTapped,
  getBlockIneligibilityReason,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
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

  it('prevents face-down WeakMap cache poisoning and enforces CR 708.2 zero static abilities across face-down <-> face-up and Undo', () => {
    const baseSetterCard = deepFreezeCardData(
      makeCard({
        name: 'Titan Sculptor',
        manaCost: '{3}{G}',
        cmc: 4,
        typeLine: 'Creature — Elf',
        oracleText: 'Other creatures you control have base power and toughness 5/5.',
        colors: ['G'],
        power: '2',
        toughness: '2',
      })
    );
    const oppDebuffCard = deepFreezeCardData(
      makeCard({
        name: 'Plague Shroud',
        manaCost: '{2}{B}{B}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'Creatures your opponents control get -1/-1.',
        colors: ['B'],
      })
    );
    const ptSwitcherEquip = deepFreezeCardData(
      makeCard({
        name: 'About Face Blade',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: "Switch equipped creature's power and toughness.\nEquip {1}",
        keywords: ['Equip'],
      })
    );
    const highToughnessCreature = deepFreezeCardData(
      makeCard({
        name: 'Stalwart Wall',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Creature — Soldier',
        oracleText: '',
        colors: ['W'],
        power: '1',
        toughness: '5',
      })
    );
    const fillerDeck = makeSimpleDeck('FaceDownDeck', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.forest, quantity: 10 },
    ]);

    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Host Alice',
          deck: fillerDeck,
          placements: [
            { card: baseSetterCard, zone: 'battlefield' },
            { card: oppDebuffCard, zone: 'battlefield' },
            { card: ptSwitcherEquip, zone: 'battlefield' },
            { card: CARDS.grizzlyBears, zone: 'battlefield' },
            { card: highToughnessCreature, zone: 'battlefield' },
          ],
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Bob',
          deck: fillerDeck,
          placements: [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
        },
      ],
      settings: { allowUndo: true },
      rngSeed: 7082,
    });

    const setterId = state.zones.battlefield.find((id) => state.cards[id].card.name === 'Titan Sculptor')!;
    const debuffId = state.zones.battlefield.find((id) => state.cards[id].card.name === 'Plague Shroud')!;
    const switcherId = state.zones.battlefield.find((id) => state.cards[id].card.name === 'About Face Blade')!;
    const p1BearId = state.zones.battlefield.find(
      (id) => state.cards[id].controllerId === 'p1' && state.cards[id].card.name === 'Grizzly Bears'
    )!;
    const wallId = state.zones.battlefield.find((id) => state.cards[id].card.name === 'Stalwart Wall')!;
    const p2BearId = state.zones.battlefield.find(
      (id) => state.cards[id].controllerId === 'p2' && state.cards[id].card.name === 'Grizzly Bears'
    )!;

    // Attach the P/T switcher to Wall, then start ALL 3 static sources FACE-DOWN (CR 708.2)
    state.cards[switcherId].attachedTo = wallId;
    state.cards[setterId].faceDown = true;
    state.cards[debuffId].faceDown = true;
    state.cards[switcherId].faceDown = true;

    // 1. Evaluate layers while face-down: ZERO static abilities should apply (and cache must NOT be poisoned!)
    const whileFaceDown = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(whileFaceDown[setterId].power).toBe(2);
    expect(whileFaceDown[setterId].toughness).toBe(2);
    expect(whileFaceDown[p1BearId].power).toBe(2);
    expect(whileFaceDown[p1BearId].toughness).toBe(2);
    expect(whileFaceDown[p2BearId].power).toBe(2);
    expect(whileFaceDown[p2BearId].toughness).toBe(2);
    expect(whileFaceDown[wallId].power).toBe(1);
    expect(whileFaceDown[wallId].toughness).toBe(5);

    // 2. Flip all 3 face-up via engine actions -> all Layer 7b/7c/7d static abilities MUST apply!
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: setterId });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: debuffId });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: switcherId });
    // Re-attach switcher if turning face-down/up cleared or preserved it
    state.cards[switcherId].attachedTo = wallId;

    const whileFaceUp = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(whileFaceUp[p1BearId].power).toBe(5);
    expect(whileFaceUp[p1BearId].toughness).toBe(5);
    expect(whileFaceUp[p2BearId].power).toBe(1);
    expect(whileFaceUp[p2BearId].toughness).toBe(1);
    // Wall has base 5/5 from Titan Sculptor (7b) -> switched 5/5; test un-sculpted 1/5 separately after flipping setter back face-down!
    expect(whileFaceUp[wallId].power).toBe(5);
    expect(whileFaceUp[wallId].toughness).toBe(5);

    // 3. Turn Titan Sculptor back face-down (CR 708.2) -> base P/T setter stops applying immediately,
    //    revealing Wall's 1/5 -> switched 5/1 via About Face Aura!
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: setterId });
    const afterReFlipDown = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(afterReFlipDown[p1BearId].power).toBe(2);
    expect(afterReFlipDown[p1BearId].toughness).toBe(2);
    expect(afterReFlipDown[wallId].power).toBe(5);
    expect(afterReFlipDown[wallId].toughness).toBe(1);

    // 4. Host-approved Undo restores Titan Sculptor face-up and re-enables its Layer 7b 5/5 static ability!
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p1', reason: 'Revert face-down flip' });
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: true,
    });
    expect(state.cards[setterId].faceDown).toBe(false);
    const afterUndo = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(afterUndo[p1BearId].power).toBe(5);
    expect(afterUndo[p1BearId].toughness).toBe(5);
  });

  it('detects per-permanent CR 613 layer triggers in board-wide hasActiveLayerEffects (Tarmogoyf, Layer 7d switcher, MDFC/manifested checkland, face-down combat)', () => {
    const tarmogoyf = deepFreezeCardData(
      makeCard({
        name: 'Tarmogoyf',
        manaCost: '{1}{G}',
        cmc: 2,
        typeLine: 'Creature — Lhurgoyf',
        oracleText:
          "Tarmogoyf's power is equal to the number of card types among cards in all graveyards and its toughness is equal to that number plus 1.",
        colors: ['G'],
        power: '*',
        toughness: '1+*',
      })
    );
    const skulkAttacker = deepFreezeCardData(
      makeCard({
        name: 'Sneaky Rogue',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Creature — Rogue',
        oracleText: 'Skulk',
        colors: ['U'],
        keywords: ['Skulk'],
        power: '2',
        toughness: '2',
      })
    );
    const fillerDeck = makeSimpleDeck('GoyfDeck', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.forest, quantity: 10 },
    ]);

    // --- Sub-case A: Tarmogoyf alone on board with 3 card types in graveyard (Land, Artifact, Instant -> 3/4) ---
    let goyfState = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Bot P1',
          isBot: true,
          deck: fillerDeck,
          placements: [
            { card: tarmogoyf, zone: 'battlefield', summoningSick: false },
            { card: CARDS.forest, zone: 'graveyard' },
            { card: CARDS.solRing, zone: 'graveyard' },
            { card: CARDS.swordsToPlowshares, zone: 'graveyard' },
          ],
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Bot P2',
          isBot: true,
          deck: fillerDeck,
          placements: [{ card: skulkAttacker, zone: 'battlefield', summoningSick: false }],
        },
      ],
      startingStep: 'declare_attackers',
      rngSeed: 10101,
    });

    const goyfId = goyfState.zones.battlefield.find((id) => goyfState.cards[id].card.name === 'Tarmogoyf')!;
    const skulkId = goyfState.zones.battlefield.find((id) => goyfState.cards[id].card.name === 'Sneaky Rogue')!;

    // Board-wide `hasActiveLayerEffects(state)` MUST be true with NO other layer permanents on board!
    expect(hasActiveLayerEffects(goyfState)).toBe(true);
    expect(getEffectivePowerToughness(goyfState, goyfId)).toMatchObject({ power: 3, toughness: 4 });

    // Skulk check: 3/4 Tarmogoyf has power 3 > 2, so it CANNOT block 2/2 Skulk attacker!
    expect(canCreatureBlockAttacker(goyfState, goyfId, skulkId)).toBe(false);
    expect(getBlockIneligibilityReason(goyfState, goyfId, skulkId)).toContain('Skulk');

    // Mark 1 damage on Tarmogoyf and run a priority-pass SBA check: SBA MUST keep it alive (toughness 4 > 1, NOT 0/1!)
    goyfState = mustApply(goyfState, {
      type: 'MANUAL_SET_DAMAGE',
      playerId: 'p1',
      instanceId: goyfId,
      amount: 1,
    });
    expect(goyfState.zones.battlefield).toContain(goyfId);

    // Bot chooses to attack with 3/4 Tarmogoyf (would never attack if seen as 0/1!) and deals 3 combat damage
    const botAtk = computeBotAction(goyfState, 'p1');
    expect(botAtk?.type).toBe('DECLARE_ATTACKERS');
    if (botAtk?.type === 'DECLARE_ATTACKERS') {
      expect(botAtk.attackers.some((a) => a.attackerId === goyfId)).toBe(true);
    }
    goyfState = mustApply(goyfState, botAtk!);
    goyfState = passAllPriority(goyfState); // -> declare_blockers
    goyfState = mustApply(goyfState, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    goyfState = passAllPriority(goyfState); // -> combat_damage (deals 3 damage!)
    expect(goyfState.players[1].life).toBe(37);

    // --- Sub-case B: Attached Layer 7d P/T switcher (`1/5` -> `5/1`) alone on board ---
    const switcherEquip = deepFreezeCardData(
      makeCard({
        name: 'Inverted Blade',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: "Switch equipped creature's power and toughness.\nEquip {1}",
        keywords: ['Equip'],
      })
    );
    const turtle = deepFreezeCardData(
      makeCard({
        name: 'Horned Turtle',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Creature — Turtle',
        oracleText: '',
        colors: ['U'],
        power: '1',
        toughness: '5',
      })
    );
    const switchState = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: fillerDeck,
          placements: [
            { card: turtle, zone: 'battlefield', summoningSick: false },
            { card: switcherEquip, zone: 'battlefield' },
          ],
        },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: fillerDeck },
      ],
      rngSeed: 20202,
    });
    const turtleId = switchState.zones.battlefield.find((id) => switchState.cards[id].card.name === 'Horned Turtle')!;
    const equipId = switchState.zones.battlefield.find((id) => switchState.cards[id].card.name === 'Inverted Blade')!;
    switchState.cards[equipId].attachedTo = turtleId;
    expect(hasActiveLayerEffects(switchState)).toBe(true);
    expect(getEffectivePowerToughness(switchState, turtleId)).toMatchObject({ power: 5, toughness: 1 });

    // --- Sub-case C: MDFC back-face land & manifested (face-down) Plains in `evaluateEnteredTapped` ---
    const glacialFortress = deepFreezeCardData(
      makeCard({
        name: 'Glacial Fortress',
        typeLine: 'Land',
        oracleText:
          'Glacial Fortress enters the battlefield tapped unless you control a Plains or an Island.\n{T}: Add {W} or {U}.',
        producedMana: ['W', 'U'],
      })
    );
    const mdfcIsland = deepFreezeCardData(
      makeCard({
        name: 'Sea Gate Restoration // Sea Gate, Reborn',
        manaCost: '{4}{U}{U}{U}',
        cmc: 7,
        typeLine: 'Sorcery // Land — Island',
        oracleText: 'Draw cards equal to the number of cards in your hand plus one.',
        colors: ['U'],
        layout: 'modal_dfc',
        cardFaces: [
          {
            name: 'Sea Gate Restoration',
            manaCost: '{4}{U}{U}{U}',
            typeLine: 'Sorcery',
            oracleText: 'Draw cards equal to the number of cards in your hand plus one.',
            colors: ['U'],
          },
          {
            name: 'Sea Gate, Reborn',
            manaCost: '',
            typeLine: 'Land — Island',
            oracleText: '{T}: Add {U}.',
            colors: [],
          },
        ],
      })
    );

    const manifestState = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: fillerDeck,
          placements: [
            { card: CARDS.plains, zone: 'battlefield' },
            { card: glacialFortress, zone: 'hand' },
          ],
        },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: fillerDeck },
      ],
      rngSeed: 30303,
    });
    const manPlainsId = manifestState.zones.battlefield.find((id) => manifestState.cards[id].card.name === 'Plains')!;
    const manCheckId = manifestState.zones.hands.p1.find(
      (id) => manifestState.cards[id].card.name === 'Glacial Fortress'
    )!;
    // Face-down manifested Plains is a 2/2 nameless creature -> Glacial Fortress MUST enter tapped!
    manifestState.cards[manPlainsId].faceDown = true;
    expect(hasActiveLayerEffects(manifestState)).toBe(true);
    expect(evaluateEnteredTapped(manifestState, manCheckId).entersTapped).toBe(true);

    const mdfcState = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: fillerDeck,
          placements: [
            { card: mdfcIsland, zone: 'battlefield' },
            { card: glacialFortress, zone: 'hand' },
          ],
        },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: fillerDeck },
      ],
      rngSeed: 40404,
    });
    const mdfcId = mdfcState.zones.battlefield.find(
      (id) => mdfcState.cards[id].card.name === 'Sea Gate Restoration // Sea Gate, Reborn'
    )!;
    const mdfcCheckId = mdfcState.zones.hands.p1.find(
      (id) => mdfcState.cards[id].card.name === 'Glacial Fortress'
    )!;
    // Active back face is `Land — Island` -> Glacial Fortress MUST enter UNTAPPED!
    mdfcState.cards[mdfcId].activeFaceIndex = 1;
    expect(hasActiveLayerEffects(mdfcState)).toBe(true);
    expect(evaluateEnteredTapped(mdfcState, mdfcCheckId).entersTapped).toBe(false);

    // Non-mana permanent with Treasure-derived Scryfall `producedMana` (Smothering Tithe) must NOT become tappable
    // for mana merely because an MDFC back-face land activates `evaluateContinuousEffects`!
    const smotheringTithe = deepFreezeCardData(
      makeCard({
        name: 'Smothering Tithe',
        manaCost: '{3}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText:
          'Whenever an opponent draws a card, that player may pay {2}. If the player doesn\'t, you create a Treasure token. (It\'s an artifact with "{T}, Sacrifice this artifact: Add one mana of any color.")',
        colors: ['W'],
        producedMana: ['W', 'U', 'B', 'R', 'G'],
      })
    );
    const titheState = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: fillerDeck,
          placements: [
            { card: mdfcIsland, zone: 'battlefield' },
            { card: smotheringTithe, zone: 'battlefield' },
          ],
        },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: fillerDeck },
      ],
      rngSeed: 40405,
    });
    const titheMdfcId = titheState.zones.battlefield.find(
      (id) => titheState.cards[id].card.name === 'Sea Gate Restoration // Sea Gate, Reborn'
    )!;
    const titheId = titheState.zones.battlefield.find((id) => titheState.cards[id].card.name === 'Smothering Tithe')!;
    titheState.cards[titheMdfcId].activeFaceIndex = 1;
    expect(getLegalActions(titheState, 'p1').canTapForManaIds).not.toContain(titheId);

    // --- Sub-case D: Face-down combat color & artifact isolation (Fear & Protection from white) ---
    const fearAttacker = deepFreezeCardData(
      makeCard({
        name: 'Dauthi Horror',
        manaCost: '{1}{B}',
        cmc: 2,
        typeLine: 'Creature — Horror',
        oracleText: 'Fear',
        colors: ['B'],
        keywords: ['Fear'],
        power: '2',
        toughness: '2',
      })
    );
    const protWhiteAttacker = deepFreezeCardData(
      makeCard({
        name: 'Black Knight',
        manaCost: '{B}{B}',
        cmc: 2,
        typeLine: 'Creature — Human Knight',
        oracleText: 'First strike, protection from white',
        colors: ['B'],
        keywords: ['First strike', 'Protection from white'],
        power: '2',
        toughness: '2',
      })
    );
    const blackArtifactBlocker = deepFreezeCardData(
      makeCard({
        name: 'Phyrexian Construct',
        manaCost: '{3}{B}',
        cmc: 4,
        typeLine: 'Artifact Creature — Construct',
        oracleText: '',
        colors: ['B'],
        power: '3',
        toughness: '3',
      })
    );
    const whiteBlocker = deepFreezeCardData(
      makeCard({
        name: 'White Knight',
        manaCost: '{W}{W}',
        cmc: 2,
        typeLine: 'Creature — Human Knight',
        oracleText: '',
        colors: ['W'],
        power: '2',
        toughness: '2',
      })
    );

    const fdCombatState = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: fillerDeck,
          placements: [
            { card: fearAttacker, zone: 'battlefield', summoningSick: false },
            { card: protWhiteAttacker, zone: 'battlefield', summoningSick: false },
          ],
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Bob',
          deck: fillerDeck,
          placements: [
            { card: blackArtifactBlocker, zone: 'battlefield', summoningSick: false },
            { card: whiteBlocker, zone: 'battlefield', summoningSick: false },
          ],
        },
      ],
      startingStep: 'declare_blockers',
      rngSeed: 50505,
    });
    const fearId = fdCombatState.zones.battlefield.find((id) => fdCombatState.cards[id].card.name === 'Dauthi Horror')!;
    const protWId = fdCombatState.zones.battlefield.find((id) => fdCombatState.cards[id].card.name === 'Black Knight')!;
    const blkArtId = fdCombatState.zones.battlefield.find(
      (id) => fdCombatState.cards[id].card.name === 'Phyrexian Construct'
    )!;
    const blkWId = fdCombatState.zones.battlefield.find((id) => fdCombatState.cards[id].card.name === 'White Knight')!;

    fdCombatState.cards[blkArtId].faceDown = true;
    fdCombatState.cards[blkWId].faceDown = true;

    expect(hasActiveLayerEffects(fdCombatState)).toBe(true);
    // Face-down Black Artifact Creature is colorless & non-artifact -> CANNOT block Fear!
    expect(canCreatureBlockAttacker(fdCombatState, blkArtId, fearId)).toBe(false);
    expect(getBlockIneligibilityReason(fdCombatState, blkArtId, fearId)).toBe('Fear');
    // Face-down White creature is colorless -> CAN block Protection from white!
    expect(canCreatureBlockAttacker(fdCombatState, blkWId, protWId)).toBe(true);
  });

  it('honors CR 613 layers in getLegalActions(state, defenderId).canBlockIds during declare_blockers while defender does not hold priority', () => {
    const archetypeOfImagination = deepFreezeCardData(
      makeCard({
        name: 'Archetype of Imagination',
        manaCost: '{4}{U}{U}',
        cmc: 6,
        typeLine: 'Enchantment Creature — Human Wizard',
        oracleText: "Creatures you control have flying.\nCreatures your opponents control lose flying and can't have or gain flying.",
        colors: ['U'],
        power: '3',
        toughness: '2',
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
      })
    );
    const humility = deepFreezeCardData(
      makeCard({
        name: 'Humility',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
        colors: ['W'],
      })
    );
    const fillerDeck = makeSimpleDeck('LegalBlockDeck', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.island, quantity: 10 },
    ]);

    // 1. 3-player pod: p1 attacks BOTH p2 and p3 with Archetype of Imagination on p1's board.
    //    p2 holds priority in `declare_blockers`, while defender `p3` has `!hasPriority`!
    let stateArch = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Attacker',
          deck: fillerDeck,
          placements: [
            { card: archetypeOfImagination, zone: 'battlefield', summoningSick: false },
            { card: CARDS.grizzlyBears, zone: 'battlefield', count: 2, summoningSick: false },
          ],
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Defender 1',
          deck: fillerDeck,
          placements: [{ card: CARDS.serraAngel, zone: 'battlefield', summoningSick: false }],
        },
        {
          id: 'p3',
          uid: 'u3',
          name: 'Defender 2',
          deck: fillerDeck,
          placements: [{ card: CARDS.serraAngel, zone: 'battlefield', summoningSick: false }],
        },
      ],
      startingStep: 'declare_attackers',
      rngSeed: 60606,
    });
    const archBearIds = stateArch.zones.battlefield.filter((id) => stateArch.cards[id].card.name === 'Grizzly Bears');
    stateArch = mustApply(stateArch, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: archBearIds[0], defendingPlayerId: 'p2' },
        { attackerId: archBearIds[1], defendingPlayerId: 'p3' },
      ],
    });
    stateArch = passAllPriority(stateArch);
    expect(stateArch.step).toBe('declare_blockers');
    expect(stateArch.players[stateArch.priorityPlayerIndex].id).not.toBe('p3'); // Defender p3 has !hasPriority!

    const archLegalP3 = getLegalActions(stateArch, 'p3');
    expect(archLegalP3.hasPriority).toBe(false);
    expect(archLegalP3.canBlockIds).toEqual([]); // Serra Angel lost Flying -> cannot block Flying Grizzly Bears!

    // 2. Levitation (p3) grants Flying to p3's Grizzly Bears so it CAN block p1's Serra Angel while !hasPriority
    let stateLev = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Attacker',
          deck: fillerDeck,
          placements: [{ card: CARDS.serraAngel, zone: 'battlefield', count: 2, summoningSick: false }],
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Defender 1',
          deck: fillerDeck,
          placements: [{ card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false }],
        },
        {
          id: 'p3',
          uid: 'u3',
          name: 'Defender 2',
          deck: fillerDeck,
          placements: [
            { card: levitation, zone: 'battlefield' },
            { card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false },
          ],
        },
      ],
      startingStep: 'declare_attackers',
      rngSeed: 70707,
    });
    const levAngelIds = stateLev.zones.battlefield.filter((id) => stateLev.cards[id].card.name === 'Serra Angel');
    const levP3BearId = stateLev.zones.battlefield.find(
      (id) => stateLev.cards[id].controllerId === 'p3' && stateLev.cards[id].card.name === 'Grizzly Bears'
    )!;
    stateLev = mustApply(stateLev, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: levAngelIds[0], defendingPlayerId: 'p2' },
        { attackerId: levAngelIds[1], defendingPlayerId: 'p3' },
      ],
    });
    stateLev = passAllPriority(stateLev);
    expect(stateLev.step).toBe('declare_blockers');
    expect(stateLev.players[stateLev.priorityPlayerIndex].id).not.toBe('p3');

    const levLegalP3 = getLegalActions(stateLev, 'p3');
    expect(levLegalP3.hasPriority).toBe(false);
    expect(levLegalP3.canBlockIds).toContain(levP3BearId);

    // 3. Humility strips Flying from p1's Serra Angels so p3's ground Bear CAN block while !hasPriority
    let stateHum = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Attacker',
          deck: fillerDeck,
          placements: [
            { card: humility, zone: 'battlefield' },
            { card: CARDS.serraAngel, zone: 'battlefield', count: 2, summoningSick: false },
          ],
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Defender 1',
          deck: fillerDeck,
          placements: [{ card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false }],
        },
        {
          id: 'p3',
          uid: 'u3',
          name: 'Defender 2',
          deck: fillerDeck,
          placements: [{ card: CARDS.grizzlyBears, zone: 'battlefield', summoningSick: false }],
        },
      ],
      startingStep: 'declare_attackers',
      rngSeed: 80808,
    });
    const humAngelIds = stateHum.zones.battlefield.filter((id) => stateHum.cards[id].card.name === 'Serra Angel');
    const humP3BearId = stateHum.zones.battlefield.find(
      (id) => stateHum.cards[id].controllerId === 'p3' && stateHum.cards[id].card.name === 'Grizzly Bears'
    )!;
    stateHum = mustApply(stateHum, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: humAngelIds[0], defendingPlayerId: 'p2' },
        { attackerId: humAngelIds[1], defendingPlayerId: 'p3' },
      ],
    });
    stateHum = passAllPriority(stateHum);
    expect(stateHum.step).toBe('declare_blockers');
    expect(stateHum.players[stateHum.priorityPlayerIndex].id).not.toBe('p3');

    const humLegalP3 = getLegalActions(stateHum, 'p3');
    expect(humLegalP3.hasPriority).toBe(false);
    expect(humLegalP3.canBlockIds).toContain(humP3BearId);
  });
});
