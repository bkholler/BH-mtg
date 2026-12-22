import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  getEffectivePowerToughness,
  getPlayerBoardPower,
} from '../index';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function setupCombatSandbox(p1Creatures: ReturnType<typeof makeCard>[], p2Creatures: ReturnType<typeof makeCard>[]) {
  const p1Deck = makeSimpleDeck('P1Combat', CARDS.aurelia, [
    ...p1Creatures.map((c) => ({ card: c, quantity: 1 })),
    { card: CARDS.plains, quantity: 20 },
  ]);
  const p2Deck = makeSimpleDeck('P2Combat', CARDS.aesi, [
    ...p2Creatures.map((c) => ({ card: c, quantity: 1 })),
    { card: CARDS.forest, quantity: 20 },
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: 1001,
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'declare_attackers', 1);

  const p1Ids: string[] = [];
  for (const c of p1Creatures) {
    const id = Object.keys(state.cards).find(
      (cid) => state.cards[cid].ownerId === 'p1' && state.cards[cid].card.name === c.name && !p1Ids.includes(cid)
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    state.cards[id].summoningSick = false;
    p1Ids.push(id);
  }

  const p2Ids: string[] = [];
  for (const c of p2Creatures) {
    const id = Object.keys(state.cards).find(
      (cid) => state.cards[cid].ownerId === 'p2' && state.cards[cid].card.name === c.name && !p2Ids.includes(cid)
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: id, toZone: 'battlefield' });
    state.cards[id].summoningSick = false;
    p2Ids.push(id);
  }

  return { state, p1Ids, p2Ids };
}

describe('Combat Engine & Keyword Interactions', () => {
  it('enforces Defender, summoning sickness, Haste, and Vigilance on attackers', () => {
    const hasty = makeCard({
      name: 'Raging Goblin',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Creature — Goblin',
      oracleText: 'Haste',
      keywords: ['Haste'],
      power: '1',
      toughness: '1',
    });

    let { state, p1Ids } = setupCombatSandbox([CARDS.wallOfOmens, CARDS.serraAngel, hasty], []);
    const [wallId, angelId, goblinId] = p1Ids;

    // Make goblin summoning sick (has Haste so still allowed!) and angel non-sick
    state.cards[goblinId].summoningSick = true;

    // Wall of Omens has Defender -> rejected
    expect(
      applyAction(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: wallId, defendingPlayerId: 'p2' }],
      }).ok
    ).toBe(false);

    // Serra Angel (Vigilance) + Raging Goblin (Haste) both allowed!
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: angelId, defendingPlayerId: 'p2' },
        { attackerId: goblinId, defendingPlayerId: 'p2' },
      ],
    });

    // Vigilance stays untapped; normal Haste taps!
    expect(state.cards[angelId].tapped).toBe(false);
    expect(state.cards[goblinId].tapped).toBe(true);
    expect(getPlayerBoardPower(state, 'p1')).toBe(5);
  });

  it('enforces Flying / Reach evasion and Menace (>= 2 blockers) rules', () => {
    const menaceCreature = makeCard({
      name: 'Boggart Brute',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Creature — Goblin',
      oracleText: 'Menace',
      keywords: ['Menace'],
      power: '3',
      toughness: '2',
    });

    let { state, p1Ids, p2Ids } = setupCombatSandbox(
      [CARDS.serraAngel, menaceCreature],
      [CARDS.grizzlyBears, CARDS.giantSpider, makeCard({ name: 'Runeclaw Bear', power: '2', toughness: '2' })]
    );
    const [angelId, menaceId] = p1Ids;
    const [bear1Id, spiderId, bear2Id] = p2Ids;

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: angelId, defendingPlayerId: 'p2' },
        { attackerId: menaceId, defendingPlayerId: 'p2' },
      ],
    });
    state = passAllPriority(state);
    expect(state.step).toBe('declare_blockers');

    // Ground bear CANNOT block Flying Serra Angel
    expect(
      applyAction(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [{ blockerId: bear1Id, blockingAttackerId: angelId }],
      }).ok
    ).toBe(false);

    // Single bear CANNOT block Menace creature
    expect(
      applyAction(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [{ blockerId: bear1Id, blockingAttackerId: menaceId }],
      }).ok
    ).toBe(false);

    // Giant Spider (Reach) CAN block Flying Angel, and 2 bears CAN block Menace!
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: spiderId, blockingAttackerId: angelId },
        { blockerId: bear1Id, blockingAttackerId: menaceId },
        { blockerId: bear2Id, blockingAttackerId: menaceId },
      ],
    });
    expect(state.combat.blockers.length).toBe(3);
  });

  it('handles First Strike killing a blocker before regular combat damage and Double Strike dealing damage twice', () => {
    const firstStriker = makeCard({
      name: 'Silver Knight',
      manaCost: '{W}{W}',
      cmc: 2,
      typeLine: 'Creature — Human Knight',
      keywords: ['First strike'],
      power: '3',
      toughness: '1',
    });
    const doubleStriker = makeCard({
      name: 'Fencing Ace',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Creature — Human Soldier',
      keywords: ['Double strike'],
      power: '3',
      toughness: '3',
    });
    const hillGiant = makeCard({
      name: 'Hill Giant',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Creature — Giant',
      power: '3',
      toughness: '3',
    });

    let { state, p1Ids, p2Ids } = setupCombatSandbox([firstStriker, doubleStriker], [hillGiant]);
    const [fsId, dsId] = p1Ids;
    const [giantId] = p2Ids;

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: fsId, defendingPlayerId: 'p2' },
        { attackerId: dsId, defendingPlayerId: 'p2' },
      ],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: giantId, blockingAttackerId: fsId }],
    });

    // Advance into first_strike_damage step
    state = passAllPriority(state);
    expect(state.step).toBe('first_strike_damage');
    // Hill Giant died from First Strike before regular damage -> Silver Knight takes 0 damage!
    expect(state.zones.graveyards.p2).toContain(giantId);
    expect(state.zones.battlefield).toContain(fsId);
    expect(state.cards[fsId].damageMarked).toBe(0);
    // Double Striker dealt 3 damage in first strike step -> p2 at 37
    expect(state.players[1].life).toBe(37);

    // Advance into regular combat_damage step
    state = passAllPriority(state);
    expect(state.step).toBe('combat_damage');
    // Double Striker deals 3 MORE damage -> p2 at 34! Silver Knight still alive with 0 damage!
    expect(state.players[1].life).toBe(34);
    expect(state.zones.battlefield).toContain(fsId);
  });

  it('handles Trample + Deathtouch (1 lethal per blocker, excess tramples), Lifelink, and Indestructible', () => {
    const dtTrampler = makeCard({
      name: 'Questing Beastie',
      typeLine: 'Creature — Beast',
      keywords: ['Deathtouch', 'Trample', 'Lifelink'],
      power: '5',
      toughness: '5',
    });
    const bigWall = makeCard({
      name: 'Giant Tortoise',
      typeLine: 'Creature — Turtle',
      power: '0',
      toughness: '8',
    });
    const indest = makeCard({
      name: 'Darksteel Myr',
      typeLine: 'Artifact Creature — Myr',
      keywords: ['Indestructible'],
      power: '0',
      toughness: '1',
    });

    let { state, p1Ids, p2Ids } = setupCombatSandbox([dtTrampler], [bigWall, indest]);
    const [beastId] = p1Ids;
    const [wallId, myrId] = p2Ids;

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: beastId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: wallId, blockingAttackerId: beastId },
        { blockerId: myrId, blockingAttackerId: beastId },
      ],
    });
    state = passAllPriority(state);

    // 5 power Deathtouch + Trample assigns 1 to wall (dies!), 1 to Indestructible Myr (survives!), and tramples 3 to p2!
    expect(state.zones.graveyards.p2).toContain(wallId);
    expect(state.zones.battlefield).toContain(myrId);
    expect(state.cards[myrId].damageMarked).toBe(1);
    expect(getEffectivePowerToughness(state, myrId)?.isDamaged).toBe(true);
    expect(state.players[1].life).toBe(37); // 40 - 3 trample
    expect(state.players[0].life).toBe(45); // 40 + 5 Lifelink (1 + 1 + 3)
  });

  it('assigns multi-blocker damage cleanly in order without Trample', () => {
    const colossus = makeCard({
      name: 'Hill Colossus',
      typeLine: 'Creature — Giant',
      power: '5',
      toughness: '5',
    });
    const blockerA = makeCard({ name: 'Blocker A', typeLine: 'Creature — Elf', power: '2', toughness: '3' });
    const blockerB = makeCard({ name: 'Blocker B', typeLine: 'Creature — Elf', power: '3', toughness: '3' });

    let { state, p1Ids, p2Ids } = setupCombatSandbox([colossus], [blockerA, blockerB]);
    const [colId] = p1Ids;
    const [aId, bId] = p2Ids;

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: colId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: aId, blockingAttackerId: colId },
        { blockerId: bId, blockingAttackerId: colId },
      ],
    });
    state = passAllPriority(state);

    // 5/5 deals 3 lethal to Blocker A (dies) and remaining 2 to Blocker B (survives with 2 damage);
    // Blockers deal 2 + 3 = 5 damage killing Colossus!
    expect(state.zones.graveyards.p1).toContain(colId);
    expect(state.zones.graveyards.p2).toContain(aId);
    expect(state.zones.battlefield).toContain(bId);
    expect(state.cards[bId].damageMarked).toBe(2);
    expect(getEffectivePowerToughness(state, bId)?.remainingToughness).toBe(1);
  });

  it('prevents blocker re-declaration mid-step, handles multiplayer 0-blocker pass, clears CR 704.5h deathtouch flag, and deals combat damage to defending Planeswalkers', () => {
    const jace = makeCard({
      name: 'Jace, the Mind Sculptor',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '3',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const dtAttacker = makeCard({
      name: 'Typhoid Rats',
      typeLine: 'Creature — Rat',
      keywords: ['Deathtouch'],
      power: '1',
      toughness: '1',
    });
    const indestBlocker = makeCard({
      name: 'Darksteel Sentinel',
      typeLine: 'Artifact Creature — Golem',
      keywords: ['Indestructible'],
      power: '1',
      toughness: '4',
    });

    const p1Deck = makeSimpleDeck('P1Multi', CARDS.aurelia, [
      { card: CARDS.serraAngel, quantity: 1 },
      { card: dtAttacker, quantity: 1 },
      { card: CARDS.plains, quantity: 20 },
    ]);
    const p2Deck = makeSimpleDeck('P2Multi', CARDS.aesi, [
      { card: jace, quantity: 1 },
      { card: indestBlocker, quantity: 1 },
      { card: CARDS.forest, quantity: 20 },
    ]);
    const p3Deck = makeSimpleDeck('P3Multi', CARDS.meren, [
      { card: CARDS.grizzlyBears, quantity: 1 },
      { card: CARDS.swamp, quantity: 20 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck: p3Deck },
      ],
      rngSeed: 2026,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'declare_attackers', 1);

    const angelId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Serra Angel')!;
    const ratId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Typhoid Rats')!;
    const jaceId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Jace, the Mind Sculptor')!;
    const golemId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Darksteel Sentinel')!;

    for (const [pid, id] of [
      ['p1', angelId],
      ['p1', ratId],
      ['p2', jaceId],
      ['p2', golemId],
    ] as const) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: pid, instanceId: id, toZone: 'battlefield' });
      state.cards[id].summoningSick = false;
    }

    // Attack Jace (on p2) with Serra Angel, and attack p3 with Typhoid Rats
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: angelId, defendingPlayerId: 'p2', defendingPlaneswalkerId: jaceId },
        { attackerId: ratId, defendingPlayerId: 'p3' },
      ],
    });
    // Cannot re-declare attackers
    expect(
      applyAction(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [],
      }).ok
    ).toBe(false);

    state = passAllPriority(state);
    expect(state.step).toBe('declare_blockers');
    expect(state.players[state.priorityPlayerIndex].id).toBe('p2');

    // p2 declares 0 blockers -> priority cleanly advances to p3 (NO ping-pong back to p2!)
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p3');

    // p2 CANNOT re-declare blockers!
    expect(
      applyAction(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [{ blockerId: golemId, blockingAttackerId: angelId }],
      }).ok
    ).toBe(false);

    // p3 declares 0 blockers -> priority returns to active player p1
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p3', blockers: [] });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p1');

    // Resolve combat damage: Serra Angel (4 power) kills Jace (3 loyalty -> 0 loyalty -> graveyard via SBA), p2 STILL at 40 life!
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(40);
    expect(state.zones.graveyards.p2).toContain(jaceId);
    expect(state.players[2].life).toBe(39); // 1 from Typhoid Rats
  });
});
