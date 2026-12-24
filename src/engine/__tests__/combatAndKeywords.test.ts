import { describe, expect, it } from 'vitest';
import {
  applyAction,
  canCreatureBlockAttacker,
  computeBotAction,
  createGame,
  getAttackablePlaneswalkers,
  getBlockIneligibilityReason,
  getEffectivePowerToughness,
  getPlayerBoardPower,
  goadCreature,
  phaseInPlayerBoard,
  phaseOutPermanent,
} from '../index';
import { getEligibleBlockers } from '../combat';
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

  it('handles 4-player split attacks, APNAP blocker order, 0-attacker CR 508.8 skip, and Commander 21 damage (excluding Planeswalkers)', () => {
    const jace = makeCard({
      name: 'Jace Beleren',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '5',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const voltronCmd = makeCard({
      name: 'Rafiq, Test Voltron',
      manaCost: '{1}{G}{W}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Knight',
      colors: ['G', 'W', 'U'],
      colorIdentity: ['G', 'W', 'U'],
      power: '11',
      toughness: '11',
      canBeCommander: true,
    });
    const bearA = makeCard({ name: 'Alpha Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' });
    const bearB = makeCard({ name: 'Beta Bear', typeLine: 'Creature — Bear', power: '3', toughness: '3' });
    const guard = makeCard({ name: 'Silver Guard', typeLine: 'Creature — Soldier', power: '2', toughness: '2' });

    const p1Deck = makeSimpleDeck('P1Four', voltronCmd, [
      { card: bearA, quantity: 1 },
      { card: bearB, quantity: 1 },
      { card: CARDS.plains, quantity: 20 },
    ]);
    const p2Deck = makeSimpleDeck('P2Four', CARDS.aesi, [{ card: CARDS.forest, quantity: 20 }]);
    const p3Deck = makeSimpleDeck('P3Four', CARDS.meren, [
      { card: jace, quantity: 1 },
      { card: guard, quantity: 1 },
      { card: CARDS.swamp, quantity: 20 },
    ]);
    const p4Deck = makeSimpleDeck('P4Four', CARDS.nivMizzet, [{ card: CARDS.island, quantity: 20 }]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck: p3Deck },
        { id: 'p4', uid: 'u4', name: 'Dave', deck: p4Deck },
      ],
      rngSeed: 4001,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'declare_attackers', 1);

    // CR 508.8: Declaring 0 attackers skips declare_blockers & damage straight to end_of_combat!
    const skipped = mustApply(state, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] });
    expect(skipped.step).toBe('end_of_combat');

    // Now place commander + 2 bears on p1, Jace + guard on p3
    const cmdId = state.players[0].commanders[0];
    const bearAId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Alpha Bear')!;
    const bearBId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Beta Bear')!;
    const jaceId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Jace Beleren')!;
    const guardId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Silver Guard')!;

    for (const [pid, id] of [
      ['p1', cmdId],
      ['p1', bearAId],
      ['p1', bearBId],
      ['p3', jaceId],
      ['p3', guardId],
    ] as const) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: pid, instanceId: id, toZone: 'battlefield' });
      state.cards[id].summoningSick = false;
    }

    // getAttackablePlaneswalkers discovers p3's Jace for p1
    expect(getAttackablePlaneswalkers(state, 'p1')).toContain(jaceId);

    // Split attack across all 3 opponents (Commander -> Jace on p3, BearA -> p2, BearB -> p4)
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: bearAId, defendingPlayerId: 'p2' },
        { attackerId: cmdId, defendingPlayerId: 'p3', defendingPlaneswalkerId: jaceId },
        { attackerId: bearBId, defendingPlayerId: 'p4' },
      ],
    });
    state = passAllPriority(state);
    expect(state.step).toBe('declare_blockers');

    // APNAP order: p2 gets first blocker priority
    expect(state.players[state.priorityPlayerIndex].id).toBe('p2');
    // p2 passing priority directly cleanly logs "declares no blockers" and passes to p3 (no loop back!)
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p3');

    // p3 declares 0 blockers (letting Commander kill Jace) -> priority advances to p4
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p3', blockers: [] });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p4');

    // p4 declares 0 blockers -> priority returns to active player p1
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p4', blockers: [] });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p1');

    // Resolve combat damage
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(38); // p2 took 2
    expect(state.players[2].life).toBe(40); // p3 took 0 (Commander hit Jace!)
    expect(state.players[2].commanderDamageTaken[cmdId] ?? 0).toBe(0); // Hitting Planeswalker is NOT commander damage to player!
    expect(state.zones.graveyards.p3).toContain(jaceId);
    expect(state.players[3].life).toBe(37); // p4 took 3

    // Verify 21 lethal Commander combat damage directly to p2 eliminates p2 even at > 21 life!
    state.players[1].commanderDamageTaken[cmdId] = 10; // + 11 on next swing = 21 lethal!
    state.players[1].life = 40;
    state = advanceToStep(state, 'declare_attackers', 5); // Back to p1's next turn
    state.cards[cmdId].tapped = false;
    state.cards[cmdId].summoningSick = false;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: cmdId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state);
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    state = passAllPriority(state);
    expect(state.players[1].commanderDamageTaken[cmdId]).toBe(21);
    expect(state.players[1].eliminated).toBe(true);
    expect(state.players[1].eliminatedReason).toBe('commander_damage');
  });

  it('enforces Goad across DECLARE_ATTACKERS, PASS_PRIORITY, ADVANCE_STEP, and AI Bot decisions', () => {
    const goadedBeast = makeCard({
      name: 'Goaded Rhino',
      typeLine: 'Creature — Rhino',
      power: '4',
      toughness: '4',
    });
    const p1Deck = makeSimpleDeck('P1Goad', CARDS.aurelia, [
      { card: goadedBeast, quantity: 1 },
      { card: CARDS.plains, quantity: 20 },
    ]);
    const p2Deck = makeSimpleDeck('P2Goad', CARDS.aesi, [{ card: CARDS.forest, quantity: 20 }]);
    const p3Deck = makeSimpleDeck('P3Goad', CARDS.meren, [{ card: CARDS.swamp, quantity: 20 }]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck: p3Deck },
      ],
      rngSeed: 4002,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'declare_attackers', 1);

    const rhinoId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Goaded Rhino')!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: rhinoId, toZone: 'battlefield' });
    state.cards[rhinoId].summoningSick = false;
    // Mark Goaded by p2 via canonical goadCreature API
    goadCreature(state, rhinoId, 'p2');

    // Cannot bypass Goad by passing priority, advancing step, or declaring 0 attackers!
    expect(applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).ok).toBe(false);
    expect(applyAction(state, { type: 'ADVANCE_STEP', playerId: 'p1' }).ok).toBe(false);
    expect(applyAction(state, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] }).ok).toBe(false);

    // Cannot attack p2 (the goader) while p3 is available!
    expect(
      applyAction(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: rhinoId, defendingPlayerId: 'p2' }],
      }).ok
    ).toBe(false);

    // AI bot automatically obeys Goad and attacks p3 (not p2)!
    const botAct = computeBotAction(state, 'p1');
    expect(botAct?.type).toBe('DECLARE_ATTACKERS');
    if (botAct?.type === 'DECLARE_ATTACKERS') {
      expect(botAct.attackers).toEqual([{ attackerId: rhinoId, defendingPlayerId: 'p3' }]);
    }

    // Attacking p3 succeeds cleanly!
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: rhinoId, defendingPlayerId: 'p3' }],
    });
    state = passAllPriority(state);
    expect(state.step).toBe('declare_blockers');

    // AI bot defending with 0 blockers emits DECLARE_BLOCKERS { blockers: [] } cleanly!
    const botBlock = computeBotAction(state, 'p3');
    expect(botBlock).toEqual({ type: 'DECLARE_BLOCKERS', playerId: 'p3', blockers: [] });
  });

  it('enforces full evasion matrix: Unblockable, Phased-out, Decayed, Fear, Intimidate, Skulk, Shadow, Horsemanship, Landwalk+Urborg, Protection, Questing Beast, and lone-blocker Menace', () => {
    const unblockableKw = makeCard({
      name: 'Invisible Stalker Test',
      typeLine: 'Creature — Human Rogue',
      keywords: ['Unblockable'],
      power: '1',
      toughness: '1',
    });
    const fearAtk = makeCard({
      name: 'Severed Legion',
      typeLine: 'Creature — Zombie',
      colors: ['B'],
      keywords: ['Fear'],
      power: '2',
      toughness: '2',
    });
    const intimidateAtk = makeCard({
      name: 'Boggart Intimidator',
      typeLine: 'Creature — Goblin',
      colors: ['R'],
      keywords: ['Intimidate'],
      power: '3',
      toughness: '2',
    });
    const skulkAtk = makeCard({
      name: 'Farbog Revenant',
      typeLine: 'Creature — Spirit',
      colors: ['B'],
      keywords: ['Skulk'],
      power: '1',
      toughness: '3',
    });
    const shadowAtk = makeCard({
      name: 'Dauthi Slayer',
      typeLine: 'Creature — Dauthi Soldier',
      colors: ['B'],
      keywords: ['Shadow'],
      power: '2',
      toughness: '2',
    });
    const horseAtk = makeCard({
      name: 'Sun Quan Rider',
      typeLine: 'Creature — Human Soldier',
      colors: ['U'],
      keywords: ['Horsemanship'],
      power: '3',
      toughness: '3',
    });
    const swampwalkAtk = makeCard({
      name: 'Bog Wraith',
      typeLine: 'Creature — Wraith',
      colors: ['B'],
      keywords: ['Swampwalk'],
      power: '3',
      toughness: '3',
    });
    const proRedAtk = makeCard({
      name: 'White Knight Test',
      typeLine: 'Creature — Human Knight',
      colors: ['W'],
      oracleText: 'Protection from red',
      keywords: ['Protection'],
      power: '2',
      toughness: '2',
    });
    const questingAtk = makeCard({
      name: 'Questing Beast',
      typeLine: 'Legendary Creature — Beast',
      colors: ['G'],
      oracleText: "Questing Beast can't be blocked by creatures with power 2 or less.",
      power: '4',
      toughness: '4',
    });
    const menaceAtk = makeCard({
      name: 'Menace Raider',
      typeLine: 'Creature — Orc',
      colors: ['R'],
      keywords: ['Menace'],
      power: '3',
      toughness: '2',
    });

    // Blockers for p2
    const greenBear = makeCard({ name: 'Green Bear', typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' });
    const blackZombie = makeCard({ name: 'Black Zombie', typeLine: 'Creature — Zombie', colors: ['B'], power: '2', toughness: '2' });
    const redGoblin = makeCard({ name: 'Red Goblin', typeLine: 'Creature — Goblin', colors: ['R'], power: '3', toughness: '3' });
    const artifactGolem = makeCard({ name: 'Iron Golem', typeLine: 'Artifact Creature — Golem', colors: [], power: '1', toughness: '4' });
    const shadowBlk = makeCard({ name: 'Soltari Monk', typeLine: 'Creature — Soltari', colors: ['W'], keywords: ['Shadow'], power: '2', toughness: '1' });
    const horseBlk = makeCard({ name: 'Shu Cavalry', typeLine: 'Creature — Human Soldier', colors: ['W'], keywords: ['Horsemanship'], power: '2', toughness: '2' });
    const decayedBlk = makeCard({ name: 'Decayed Zombie', typeLine: 'Creature — Zombie', colors: ['B'], keywords: ['Decayed'], power: '2', toughness: '2' });
    const urborg = makeCard({
      name: 'Urborg, Tomb of Yawgmoth',
      typeLine: 'Legendary Land',
      oracleText: 'Each land is a Swamp in addition to its other land types.',
    });

    const { state, p1Ids, p2Ids } = setupCombatSandbox(
      [unblockableKw, fearAtk, intimidateAtk, skulkAtk, shadowAtk, horseAtk, swampwalkAtk, proRedAtk, questingAtk, menaceAtk],
      [greenBear, blackZombie, redGoblin, artifactGolem, shadowBlk, horseBlk, decayedBlk, urborg, CARDS.plains],
    );
    const [unblkId, fearId, intimId, skulkId, shadowId, horseId, swalkId, proRedId, qbId, menaceId] = p1Ids;
    const [greenId, blackId, redId, artId, shadowBlkId, horseBlkId, decayedId, urborgId, plainsId] = p2Ids;

    // Move Urborg off battlefield first so p2 has only a Plains (no Swamp)
    const stateNoUrborg = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: urborgId, toZone: 'hand' });

    // Unblockable keyword cannot be blocked by anyone
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, unblkId)).toBe(false);
    expect(getBlockIneligibilityReason(stateNoUrborg, greenId, unblkId)).toMatch(/unblockable/i);

    // Decayed creature cannot block
    expect(canCreatureBlockAttacker(stateNoUrborg, decayedId, fearId)).toBe(false);
    expect(getBlockIneligibilityReason(stateNoUrborg, decayedId, fearId)).toMatch(/can't block|decayed/i);

    // Phased-out blocker cannot block
    phaseOutPermanent(stateNoUrborg, greenId);
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, qbId)).toBe(false);
    expect(getBlockIneligibilityReason(stateNoUrborg, greenId, qbId)).toMatch(/phased out/i);
    phaseInPlayerBoard(stateNoUrborg, 'p2');

    // Fear: green blocked -> false; black OR artifact -> true
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, fearId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, blackId, fearId)).toBe(true);
    expect(canCreatureBlockAttacker(stateNoUrborg, artId, fearId)).toBe(true);

    // Intimidate (Red): green/black -> false; red OR artifact -> true
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, intimId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, redId, intimId)).toBe(true);
    expect(canCreatureBlockAttacker(stateNoUrborg, artId, intimId)).toBe(true);

    // Skulk (1 power): 2-power greenBear -> false; 1-power artifactGolem -> true
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, skulkId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, artId, skulkId)).toBe(true);

    // Shadow: non-Shadow -> false; Shadow -> true; Shadow blocker cannot block non-Shadow attacker!
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, shadowId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, shadowBlkId, shadowId)).toBe(true);
    expect(canCreatureBlockAttacker(stateNoUrborg, shadowBlkId, qbId)).toBe(false);

    // Horsemanship: non-Horsemanship -> false; Horsemanship -> true
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, horseId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, horseBlkId, horseId)).toBe(true);

    // Swampwalk: p2 only has Plains -> CAN block; with Urborg on battlefield -> Plains is a Swamp -> CANNOT block!
    expect(stateNoUrborg.cards[plainsId].zone).toBe('battlefield');
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, swalkId)).toBe(true);
    expect(canCreatureBlockAttacker(state, greenId, swalkId)).toBe(false);

    // Protection from red: redGoblin -> false; greenBear -> true
    expect(canCreatureBlockAttacker(stateNoUrborg, redId, proRedId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, proRedId)).toBe(true);

    // Questing Beast ("power 2 or less"): 2/2 greenBear -> false; 3/3 redGoblin -> true
    expect(canCreatureBlockAttacker(stateNoUrborg, greenId, qbId)).toBe(false);
    expect(canCreatureBlockAttacker(stateNoUrborg, redId, qbId)).toBe(true);

    // Lone-blocker Menace check: if p2 only has 1 untapped creature, getEligibleBlockers returns []!
    let menaceState = mustApply(stateNoUrborg, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: menaceId, defendingPlayerId: 'p2' }],
    });
    menaceState = passAllPriority(menaceState);
    for (const id of [blackId, redId, artId, shadowBlkId, horseBlkId, decayedId]) {
      menaceState.cards[id].tapped = true;
    }
    expect(getEligibleBlockers(menaceState, 'p2')).toEqual([]);
    // Untap 1 more legal blocker -> now BOTH are eligible!
    menaceState.cards[blackId].tapped = false;
    expect(getEligibleBlockers(menaceState, 'p2')).toEqual(expect.arrayContaining([greenId, blackId]));
  });

  it('enforces CR 510.4 mid-combat First Strike changes, CR 702.19d Trample over removed Planeswalker, and simultaneous Lifelink survival', () => {
    const fsKnight = makeCard({
      name: 'First Strike Knight',
      typeLine: 'Creature — Knight',
      keywords: ['First strike'],
      power: '3',
      toughness: '3',
    });
    const regularBear = makeCard({
      name: 'Regular Bear',
      typeLine: 'Creature — Bear',
      power: '2',
      toughness: '2',
    });

    let { state, p1Ids } = setupCombatSandbox([fsKnight, regularBear], []);
    const [fsId, regId] = p1Ids;

    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: fsId, defendingPlayerId: 'p2' },
        { attackerId: regId, defendingPlayerId: 'p2' },
      ],
    });
    state = passAllPriority(state);
    state = mustApply(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    // Advance into first_strike_damage: fsKnight deals 3 -> p2 at 37
    state = passAllPriority(state);
    expect(state.step).toBe('first_strike_damage');
    expect(state.players[1].life).toBe(37);

    // CR 510.4 edge case:
    // - fsKnight LOSES First strike before regular damage -> still MUST NOT deal damage again!
    // - regularBear GAINS First strike after first_strike_damage -> STILL deals damage in regular step!
    state.cards[fsId].card = { ...state.cards[fsId].card, keywords: [] };
    state.cards[regId].grantedKeywords = ['First strike'];

    state = passAllPriority(state);
    expect(state.step).toBe('combat_damage');
    // Only regularBear's 2 damage is dealt (37 - 2 = 35, NOT 37 - 5 or 37 - 0)!
    expect(state.players[1].life).toBe(35);

    // Now test CR 702.19d: Trample attacking a Planeswalker that leaves battlefield before combat damage
    const trampler = makeCard({
      name: 'Colossal Dreadmaw',
      typeLine: 'Creature — Dinosaur',
      keywords: ['Trample'],
      power: '6',
      toughness: '6',
    });
    const pw = makeCard({
      name: 'Chandra, Torch of Defiance',
      typeLine: 'Legendary Planeswalker — Chandra',
      loyalty: '4',
    });
    let s2 = setupCombatSandbox([trampler], [pw]);
    const [trampId] = s2.p1Ids;
    const [pwId] = s2.p2Ids;
    s2.state = mustApply(s2.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: trampId, defendingPlayerId: 'p2', defendingPlaneswalkerId: pwId }],
    });
    s2.state = passAllPriority(s2.state);
    s2.state = mustApply(s2.state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    // Remove Planeswalker before damage
    s2.state = mustApply(s2.state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: pwId, toZone: 'graveyard' });
    s2.state = passAllPriority(s2.state);
    // Trample deals full 6 damage to defending player p2!
    expect(s2.state.players[1].life).toBe(34);

    // Lifelink simultaneous survival: defender at 2 life takes 4 unblocked while blocking with 3/3 Lifelink -> survives at 1 life!
    const atkA = makeCard({ name: 'Unblocked Brute', typeLine: 'Creature — Ogre', power: '4', toughness: '4' });
    const atkB = makeCard({ name: 'Blocked Brute', typeLine: 'Creature — Ogre', power: '2', toughness: '2' });
    const lifeBlk = makeCard({
      name: 'Vampire Nighthawk Test',
      typeLine: 'Creature — Vampire',
      keywords: ['Lifelink'],
      power: '3',
      toughness: '3',
    });
    let s3 = setupCombatSandbox([atkA, atkB], [lifeBlk]);
    s3.state.players[1].life = 2;
    s3.state = mustApply(s3.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: s3.p1Ids[0], defendingPlayerId: 'p2' },
        { attackerId: s3.p1Ids[1], defendingPlayerId: 'p2' },
      ],
    });
    s3.state = passAllPriority(s3.state);
    s3.state = mustApply(s3.state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: s3.p2Ids[0], blockingAttackerId: s3.p1Ids[1] }],
    });
    s3.state = passAllPriority(s3.state);
    expect(s3.state.players[1].life).toBe(1);
    expect(s3.state.players[1].eliminated).toBe(false);
  });

  it('triggers Aurelia + Isshin (2 extra combats), Lathril (actual damage tokens), Kaalia (cheats Angel tapped & attacking, skips PW), Edric (opponent draws!), and Toski', () => {
    const isshin = makeCard({
      name: 'Isshin, Two Heavens as One',
      manaCost: '{R}{W}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Samurai',
      oracleText: 'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
      colors: ['R', 'W', 'B'],
      power: '3',
      toughness: '4',
    });

    // 1. Aurelia + Isshin -> 2 extra combats on the same turn!
    let aur = setupCombatSandbox([CARDS.aurelia, isshin, CARDS.grizzlyBears], []);
    const [aureliaId, , bearId] = aur.p1Ids;
    aur.state = mustApply(aur.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: aureliaId, defendingPlayerId: 'p2' },
        { attackerId: bearId, defendingPlayerId: 'p2' },
      ],
    });
    // Isshin doubles Aurelia's attack trigger -> 2 Aurelia triggers on stack!
    expect(aur.state.stack.filter((s) => s.cardName === 'Aurelia, the Warleader').length).toBe(2);
    // Resolve both triggers -> bear untaps!
    aur.state = passAllPriority(aur.state);
    aur.state = passAllPriority(aur.state);
    expect(aur.state.cards[bearId].tapped).toBe(false);
    // Finish Combat 1 -> should enter Extra Combat #1 (beginning_of_combat)
    aur.state = advanceToStep(aur.state, 'end_of_combat', 1);
    aur.state = passAllPriority(aur.state);
    expect(aur.state.step).toBe('beginning_of_combat');
    // Attack in Extra Combat #1 -> Aurelia should NOT re-trigger for a second time this turn!
    aur.state = advanceToStep(aur.state, 'declare_attackers', 1);
    aur.state = mustApply(aur.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: aureliaId, defendingPlayerId: 'p2' }],
    });
    expect(aur.state.stack.filter((s) => s.cardName === 'Aurelia, the Warleader').length).toBe(0);
    // Finish Extra Combat #1 -> enters Extra Combat #2 (from Isshin's doubled trigger!)
    aur.state = advanceToStep(aur.state, 'end_of_combat', 1);
    aur.state = passAllPriority(aur.state);
    expect(aur.state.step).toBe('beginning_of_combat');
    // Skip attacks in Extra Combat #2 -> moves cleanly to postcombat_main!
    aur.state = advanceToStep(aur.state, 'declare_attackers', 1);
    aur.state = mustApply(aur.state, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] });
    aur.state = passAllPriority(aur.state);
    expect(aur.state.step).toBe('postcombat_main');

    // 2. Lathril with Trample: 5/5 blocked by 2/2 deals 3 combat damage -> creates EXACTLY 3 Elf Warriors!
    const lathril = makeCard({
      name: 'Lathril, Blade of the Elves',
      manaCost: '{2}{B}{G}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Noble',
      oracleText: 'Menace\nWhenever Lathril, Blade of the Elves deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.',
      keywords: ['Trample'],
      colors: ['B', 'G'],
      power: '5',
      toughness: '5',
    });
    let lat = setupCombatSandbox([lathril], [CARDS.grizzlyBears]);
    const [lathrilId] = lat.p1Ids;
    const [p2BearId] = lat.p2Ids;
    lat.state = mustApply(lat.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: lathrilId, defendingPlayerId: 'p2' }],
    });
    lat.state = passAllPriority(lat.state);
    lat.state = mustApply(lat.state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: p2BearId, blockingAttackerId: lathrilId }],
    });
    lat.state = passAllPriority(lat.state); // Combat damage: 2 to bear, 3 trample to p2
    expect(lat.state.players[1].life).toBe(37);
    lat.state = passAllPriority(lat.state); // Resolve Lathril trigger
    const elfTokens = lat.state.zones.battlefield
      .map((id) => lat.state.cards[id])
      .filter((c) => c?.isToken && c.card.name === 'Elf Warrior');
    expect(elfTokens.length).toBe(3);

    // 3. Kaalia of the Vast: puts Angel from hand tapped & attacking opponent; does NOT trigger on Planeswalker!
    const kaalia = makeCard({
      name: 'Kaalia of the Vast',
      manaCost: '{1}{R}{W}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Cleric',
      oracleText: 'Flying\nWhenever Kaalia of the Vast attacks an opponent, you may put an Angel, Demon, or Dragon creature card from your hand onto the battlefield tapped and attacking that opponent.',
      keywords: ['Flying'],
      colors: ['R', 'W', 'B'],
      power: '2',
      toughness: '2',
    });
    const bigDragon = makeCard({
      name: 'Balefire Dragon',
      manaCost: '{5}{R}{R}',
      cmc: 7,
      typeLine: 'Creature — Dragon',
      keywords: ['Flying'],
      colors: ['R'],
      power: '6',
      toughness: '6',
    });
    const jace = makeCard({
      name: 'Jace, Mind Sculptor Test',
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '4',
    });
    let kaa = setupCombatSandbox([kaalia, bigDragon], [jace]);
    const [kaaliaId, dragonId] = kaa.p1Ids;
    const [jaceId] = kaa.p2Ids;
    // Move Balefire Dragon to p1's hand
    kaa.state = mustApply(kaa.state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dragonId, toZone: 'hand' });

    // Attacking a Planeswalker -> Kaalia trigger MUST NOT fire!
    const kaaPw = mustApply(kaa.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: kaaliaId, defendingPlayerId: 'p2', defendingPlaneswalkerId: jaceId }],
    });
    expect(kaaPw.stack.filter((s) => s.cardName === 'Kaalia of the Vast').length).toBe(0);

    // Attacking opponent p2 -> Kaalia cheats Balefire Dragon onto battlefield tapped & attacking p2!
    kaa.state = mustApply(kaa.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: kaaliaId, defendingPlayerId: 'p2' }],
    });
    expect(kaa.state.stack.some((s) => s.cardName === 'Kaalia of the Vast')).toBe(true);
    kaa.state = passAllPriority(kaa.state); // Resolve Kaalia trigger
    expect(kaa.state.cards[dragonId].zone).toBe('battlefield');
    expect(kaa.state.cards[dragonId].tapped).toBe(true);
    expect(kaa.state.combat.attackers.some((a) => a.attackerId === dragonId && a.defendingPlayerId === 'p2')).toBe(true);

    // 4. Edric, Spymaster of Trest (3-player pod) & Toski, Bearer of Secrets
    const edric = makeCard({
      name: 'Edric, Spymaster of Trest',
      manaCost: '{1}{G}{U}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Rogue',
      oracleText: 'Whenever a creature deals combat damage to one of your opponents, its controller may draw a card.',
      colors: ['G', 'U'],
      power: '2',
      toughness: '2',
    });
    const toski = makeCard({
      name: 'Toski, Bearer of Secrets',
      manaCost: '{3}{G}',
      cmc: 4,
      typeLine: 'Legendary Creature — Squirrel',
      oracleText: 'Indestructible\nWhenever a creature you control deals combat damage to a player, draw a card.',
      keywords: ['Indestructible'],
      colors: ['G'],
      power: '1',
      toughness: '1',
    });

    const p1Deck = makeSimpleDeck('P1Edric', edric, [
      { card: toski, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 1 },
      { card: CARDS.forest, quantity: 20 },
    ]);
    const p2Deck = makeSimpleDeck('P2Edric', CARDS.aurelia, [
      { card: CARDS.serraAngel, quantity: 1 },
      { card: CARDS.plains, quantity: 20 },
    ]);
    const p3Deck = makeSimpleDeck('P3Edric', CARDS.meren, [{ card: CARDS.swamp, quantity: 20 }]);

    let edState = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck: p3Deck },
      ],
      rngSeed: 4009,
    });
    edState = keepAllHands(edState);
    edState = advanceToStep(edState, 'declare_attackers', 1);

    const edricId = edState.players[0].commanders[0];
    const toskiId = Object.keys(edState.cards).find((id) => edState.cards[id].card.name === 'Toski, Bearer of Secrets')!;
    const p1BearId = Object.keys(edState.cards).find((id) => edState.cards[id].card.name === 'Grizzly Bears')!;
    const p2AngelId = Object.keys(edState.cards).find((id) => edState.cards[id].card.name === 'Serra Angel')!;

    for (const [pid, id] of [
      ['p1', edricId],
      ['p1', toskiId],
      ['p1', p1BearId],
      ['p2', p2AngelId],
    ] as const) {
      edState = mustApply(edState, { type: 'MANUAL_MOVE_CARD', playerId: pid, instanceId: id, toZone: 'battlefield' });
      edState.cards[id].summoningSick = false;
    }

    // p1 attacks p2 with Grizzly Bears -> both Edric AND Toski trigger for p1 (+2 cards!)
    const p1HandBefore = edState.zones.hands.p1.length;
    edState = mustApply(edState, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: p1BearId, defendingPlayerId: 'p2' }],
    });
    edState = passAllPriority(edState);
    edState = mustApply(edState, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    edState = passAllPriority(edState); // Combat damage triggers Edric + Toski
    while (edState.stack.length > 0) {
      edState = passAllPriority(edState);
    }
    expect(edState.zones.hands.p1.length).toBe(p1HandBefore + 2);

    // Advance to p2's turn (Turn 2): p2 attacks p3 (an opponent of Edric's controller p1) -> p2 draws 1 card, p1 draws 0!
    edState = advanceToStep(edState, 'declare_attackers', 2);
    expect(edState.players[edState.activePlayerIndex].id).toBe('p2');
    edState.cards[p2AngelId].summoningSick = false;
    const p1HandBeforeP2Swing = edState.zones.hands.p1.length;
    const p2HandBeforeP2Swing = edState.zones.hands.p2.length;

    edState = mustApply(edState, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [{ attackerId: p2AngelId, defendingPlayerId: 'p3' }],
    });
    edState = passAllPriority(edState);
    edState = mustApply(edState, { type: 'DECLARE_BLOCKERS', playerId: 'p3', blockers: [] });
    edState = passAllPriority(edState); // Combat damage
    while (edState.stack.length > 0) {
      edState = passAllPriority(edState);
    }
    expect(edState.zones.hands.p2.length).toBe(p2HandBeforeP2Swing + 1);
    expect(edState.zones.hands.p1.length).toBe(p1HandBeforeP2Swing);
  });

  it('batches "one or more creatures deal combat damage to a player" per damaged player (Grazilaxx vs Toski) and fires combat-damage triggers BEFORE lethal combat SBAs remove dying creatures', () => {
    const grazilaxx = makeCard({
      name: 'Grazilaxx, Illithid Scholar',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Creature — Horror',
      oracleText:
        'Whenever a creature you control becomes blocked, you may return it to its owner\'s hand.\nWhenever one or more creatures you control deal combat damage to a player, draw a card.',
      colors: ['U'],
      power: '3',
      toughness: '2',
    });
    const toski = makeCard({
      name: 'Toski, Bearer of Secrets',
      manaCost: '{3}{G}',
      cmc: 4,
      typeLine: 'Legendary Creature — Squirrel',
      oracleText: 'Indestructible\nWhenever a creature you control deals combat damage to a player, draw a card.',
      keywords: ['Indestructible'],
      colors: ['G'],
      power: '1',
      toughness: '1',
    });
    const bear1 = makeCard({ name: 'Combat Bear 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' });
    const bear2 = makeCard({ name: 'Combat Bear 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' });
    const bear3 = makeCard({ name: 'Combat Bear 3', typeLine: 'Creature — Bear', power: '2', toughness: '2' });
    const fsKnight = makeCard({
      name: 'First Strike Scout',
      typeLine: 'Creature — Knight',
      keywords: ['First strike'],
      power: '2',
      toughness: '2',
    });

    // 1. 3-player pod: 3 creatures hitting p2 -> Grazilaxx triggers ONCE (1 card), Toski triggers 3x (3 cards)!
    const p1Deck = makeSimpleDeck('P1Batch', grazilaxx, [
      { card: toski, quantity: 1 },
      { card: bear1, quantity: 1 },
      { card: bear2, quantity: 1 },
      { card: bear3, quantity: 1 },
      { card: fsKnight, quantity: 1 },
      { card: CARDS.island, quantity: 20 },
    ]);
    const p2Deck = makeSimpleDeck('P2Batch', CARDS.aesi, [{ card: CARDS.forest, quantity: 20 }]);
    const p3Deck = makeSimpleDeck('P3Batch', CARDS.meren, [{ card: CARDS.swamp, quantity: 20 }]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
        { id: 'p3', uid: 'u3', name: 'Carol', deck: p3Deck },
      ],
      rngSeed: 5101,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'declare_attackers', 1);

    const grazId = state.players[0].commanders[0];
    const toskiId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Toski, Bearer of Secrets')!;
    const b1Id = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Combat Bear 1')!;
    const b2Id = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Combat Bear 2')!;
    const b3Id = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Combat Bear 3')!;
    const fsId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'First Strike Scout')!;

    for (const id of [grazId, toskiId, b1Id, b2Id, b3Id, fsId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
      state.cards[id].summoningSick = false;
    }

    // Swing all 3 bears at p2 (same player) -> Grazilaxx = 1 trigger, Toski = 3 triggers!
    let sameTargetState = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: b1Id, defendingPlayerId: 'p2' },
        { attackerId: b2Id, defendingPlayerId: 'p2' },
        { attackerId: b3Id, defendingPlayerId: 'p2' },
      ],
    });
    sameTargetState = passAllPriority(sameTargetState);
    sameTargetState = mustApply(sameTargetState, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    sameTargetState = passAllPriority(sameTargetState); // Combat damage!
    expect(sameTargetState.stack.filter((s) => s.cardName === 'Grazilaxx, Illithid Scholar').length).toBe(1);
    expect(sameTargetState.stack.filter((s) => s.cardName === 'Toski, Bearer of Secrets').length).toBe(3);

    // Split attack across TWO opponents (2 bears -> p2, 1 bear -> p3) -> Grazilaxx triggers TWICE (once per damaged player)!
    let splitTargetState = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: b1Id, defendingPlayerId: 'p2' },
        { attackerId: b2Id, defendingPlayerId: 'p2' },
        { attackerId: b3Id, defendingPlayerId: 'p3' },
      ],
    });
    splitTargetState = passAllPriority(splitTargetState);
    splitTargetState = mustApply(splitTargetState, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    splitTargetState = mustApply(splitTargetState, { type: 'DECLARE_BLOCKERS', playerId: 'p3', blockers: [] });
    splitTargetState = passAllPriority(splitTargetState); // Combat damage!
    expect(splitTargetState.stack.filter((s) => s.cardName === 'Grazilaxx, Illithid Scholar').length).toBe(2);
    expect(splitTargetState.stack.filter((s) => s.cardName === 'Toski, Bearer of Secrets').length).toBe(3);

    // First Strike + Regular combat damage steps hitting the SAME player -> Grazilaxx triggers ONCE in First Strike and ONCE in Regular Damage!
    let fsSplitState = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: fsId, defendingPlayerId: 'p2' },
        { attackerId: b1Id, defendingPlayerId: 'p2' },
      ],
    });
    fsSplitState = passAllPriority(fsSplitState);
    fsSplitState = mustApply(fsSplitState, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    fsSplitState = passAllPriority(fsSplitState); // First strike damage
    expect(fsSplitState.step).toBe('first_strike_damage');
    expect(fsSplitState.stack.filter((s) => s.cardName === 'Grazilaxx, Illithid Scholar').length).toBe(1);
    while (fsSplitState.stack.length > 0) fsSplitState = passAllPriority(fsSplitState);
    fsSplitState = passAllPriority(fsSplitState); // Regular combat damage
    expect(fsSplitState.step).toBe('combat_damage');
    expect(fsSplitState.stack.filter((s) => s.cardName === 'Grazilaxx, Illithid Scholar').length).toBe(1);

    // 2. Pre-SBA combat-damage trigger firing:
    // Lathril (5/5 Trample) trades with a 5/2 blocker AND tramples 3 combat damage to p2 ->
    // Lathril DIES via SBA, yet her deals_combat_damage_to_player trigger STILL fires and creates 3 Elf Warriors!
    // Simultaneously, Grazilaxx (3/2) is blocked and killed by a 2/2 blocker while Bear 1 hits p2 ->
    // Grazilaxx DIES via SBA, yet STILL triggers and draws 1 card!
    const lathril = makeCard({
      name: 'Lathril, Blade of the Elves',
      manaCost: '{2}{B}{G}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Noble',
      oracleText: 'Whenever Lathril, Blade of the Elves deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.',
      keywords: ['Trample'],
      colors: ['B', 'G'],
      power: '5',
      toughness: '5',
    });
    const lethalBlocker = makeCard({
      name: 'Glass Cannon Blocker',
      typeLine: 'Creature — Giant',
      power: '5',
      toughness: '2',
    });
    const bearBlocker = makeCard({
      name: 'Trading Bear',
      typeLine: 'Creature — Bear',
      power: '2',
      toughness: '2',
    });

    let trade = setupCombatSandbox([lathril, grazilaxx, bear1], [lethalBlocker, bearBlocker]);
    const [lathrilId, grazTradeId, unblockedBearId] = trade.p1Ids;
    const [cannonId, tradeBearId] = trade.p2Ids;
    const handBeforeTrade = trade.state.zones.hands.p1.length;

    trade.state = mustApply(trade.state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: lathrilId, defendingPlayerId: 'p2' },
        { attackerId: grazTradeId, defendingPlayerId: 'p2' },
        { attackerId: unblockedBearId, defendingPlayerId: 'p2' },
      ],
    });
    trade.state = passAllPriority(trade.state);
    trade.state = mustApply(trade.state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: cannonId, blockingAttackerId: lathrilId },
        { blockerId: tradeBearId, blockingAttackerId: grazTradeId },
      ],
    });
    trade.state = passAllPriority(trade.state); // Combat damage!

    // Both Lathril AND Grazilaxx died to lethal combat damage!
    expect(trade.state.zones.graveyards.p1).toContain(lathrilId);
    expect(trade.state.zones.graveyards.p1).toContain(grazTradeId);
    // Yet BOTH combat-damage triggers fired onto the stack BEFORE SBAs removed them!
    expect(trade.state.stack.some((s) => s.cardName === 'Lathril, Blade of the Elves')).toBe(true);
    expect(trade.state.stack.some((s) => s.cardName === 'Grazilaxx, Illithid Scholar')).toBe(true);

    // Resolve triggers -> 3 Elf Warriors created AND 1 card drawn!
    while (trade.state.stack.length > 0) {
      trade.state = passAllPriority(trade.state);
    }
    const elves = trade.state.zones.battlefield
      .map((id) => trade.state.cards[id])
      .filter((c) => c?.isToken && c.card.name === 'Elf Warrior');
    expect(elves.length).toBe(3);
    expect(trade.state.zones.hands.p1.length).toBe(handBeforeTrade + 1);
  });
});
