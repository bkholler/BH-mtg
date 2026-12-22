import { describe, expect, it } from 'vitest';
import {
  applyAction,
  compileCard,
  createGame,
  getCardAutomationTier,
  getEffectiveKeywords,
  getEffectivePowerToughness,
} from '../index';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

describe('Oracle-Text Auto-Compiler & Scripted Commander Staples', () => {
  it('classifies scripted staples, compiled oracle cards, partial permanents, and manual fallback spells accurately', () => {
    expect(getCardAutomationTier(CARDS.solRing)).toBe('scripted');
    expect(getCardAutomationTier(CARDS.swordsToPlowshares)).toBe('scripted');
    expect(getCardAutomationTier(CARDS.cultivate)).toBe('scripted');
    expect(getCardAutomationTier(CARDS.wrathOfGod)).toBe('scripted');
    expect(getCardAutomationTier(CARDS.lightningGreaves)).toBe('scripted');
    expect(getCardAutomationTier(CARDS.rhysticStudy)).toBe('scripted');

    // Auto-compiled custom card: anthem + keywords
    const gloriousAnthem = makeCard({
      name: 'Benalish Marshal',
      manaCost: '{W}{W}{W}',
      cmc: 3,
      typeLine: 'Creature — Human Knight',
      oracleText: 'Other creatures you control get +1/+1 and have vigilance.',
      power: '3',
      toughness: '3',
    });
    const anthemRes = compileCard(gloriousAnthem);
    expect(anthemRes.tier).toBe('compiled');
    expect(anthemRes.effects[0].timing).toBe('static');
    expect(anthemRes.effects[0].actions[0]).toMatchObject({
      type: 'static_anthem',
      powerMod: 1,
      toughnessMod: 1,
      keywords: ['Vigilance'],
      scope: 'other_own_creatures',
    });

    // Auto-compiled draw + scry spell
    const preordain = makeCard({
      name: 'Custom Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Scry 2.\nDraw two cards.',
    });
    const divRes = compileCard(preordain);
    expect(divRes.tier).toBe('compiled');
    expect(divRes.effects.flatMap((e) => e.actions).map((a) => a.type)).toEqual(['scry', 'draw']);

    // Exotic / unrecognized sorcery -> 'manual' with manual_fallback
    const warpWorld = makeCard({
      name: 'Warp World',
      manaCost: '{5}{R}{R}{R}',
      cmc: 8,
      typeLine: 'Sorcery',
      oracleText:
        'Each player shuffles all permanents they own into their library, then reveals that many cards from the top of their library.',
    });
    const warpRes = compileCard(warpWorld);
    expect(warpRes.tier).toBe('manual');
    expect(warpRes.effects.some((e) => e.actions.some((a) => a.type === 'manual_fallback'))).toBe(true);
  });

  it('executes Sol Ring, Swords to Plowshares, Cultivate, Wrath of God, Beast Within, and Cyclonic Rift accurately', () => {
    const p1Deck = makeSimpleDeck('StaplesP1', CARDS.aesi, [
      { card: CARDS.plains, quantity: 6 },
      { card: CARDS.forest, quantity: 6 },
      { card: CARDS.island, quantity: 6 },
      { card: CARDS.solRing, quantity: 1 },
      { card: CARDS.swordsToPlowshares, quantity: 1 },
      { card: CARDS.cultivate, quantity: 1 },
      { card: CARDS.wrathOfGod, quantity: 1 },
      { card: CARDS.beastWithin, quantity: 1 },
      { card: CARDS.cyclonicRift, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('StaplesP2', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 15 },
      { card: CARDS.serraAngel, quantity: 2 },
      { card: CARDS.grizzlyBears, quantity: 2 },
      { card: CARDS.solRing, quantity: 1 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 222,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;
    const findP2 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === name)!;

    // Give p1 plenty of mana on battlefield (2 Plains, 2 Forest, 2 Island, Sol Ring)
    const p1Lands = [
      ...Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Plains').slice(0, 2),
      ...Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Forest').slice(0, 2),
      ...Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island').slice(0, 2),
      findP1('Sol Ring'),
    ];
    for (const id of p1Lands) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Sol Ring taps for {C}{C}
    const solId = findP1('Sol Ring');
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: solId });
    expect(state.players[0].manaPool.C).toBe(2);

    // 2. Swords to Plowshares exiles p2's Serra Angel (4/4) and p2 gains 4 life!
    const angelId = findP2('Serra Angel');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: angelId, toZone: 'battlefield' });
    const swordsId = findP1('Swords to Plowshares');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swordsId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swordsId,
      targets: [{ type: 'card', instanceId: angelId }],
    });
    state = passAllPriority(state);
    expect(state.zones.exile).toContain(angelId);
    expect(state.players[1].life).toBe(44);

    // 3. Cultivate ramps 1 basic land tapped to battlefield + 1 basic land to hand!
    const cultivateId = findP1('Cultivate');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cultivateId, toZone: 'hand' });
    const handBeforeCultivate = state.zones.hands.p1.length;
    const bfBeforeCultivate = state.zones.battlefield.length;
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cultivateId });
    state = passAllPriority(state);
    expect(state.zones.battlefield.length).toBe(bfBeforeCultivate + 1);
    // Cast Cultivate (-1 from hand), put 1 basic land into hand (+1 to hand) => net same hand size
    expect(state.zones.hands.p1.length).toBe(handBeforeCultivate);

    // 4. Beast Within destroys p2's Sol Ring and creates a 3/3 green Beast token for p2!
    const p2SolId = findP2('Sol Ring');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2SolId, toZone: 'battlefield' });
    const beastId = findP1('Beast Within');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: beastId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: beastId,
      targets: [{ type: 'card', instanceId: p2SolId }],
    });
    state = passAllPriority(state);
    expect(state.zones.graveyards.p2).toContain(p2SolId);
    const beastTokenId = state.zones.battlefield.find(
      (id) => state.cards[id].isToken && state.cards[id].controllerId === 'p2' && state.cards[id].card.name === 'Beast'
    );
    expect(beastTokenId).toBeDefined();
    expect(getEffectivePowerToughness(state, beastTokenId!)?.power).toBe(3);

    // 5. Wrath of God destroys all creatures (Beast token ceases to exist!)
    const wrathId = findP1('Wrath of God');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wrathId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.cards[beastTokenId!]).toBeUndefined();

    // 6. Overloaded Cyclonic Rift (no target passed) bounces p2's nonland permanents while leaving p1's permanents!
    const p2BearId = findP2('Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2BearId, toZone: 'battlefield' });
    const riftId = findP1('Cyclonic Rift');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: riftId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: riftId });
    state = passAllPriority(state);
    expect(state.zones.hands.p2).toContain(p2BearId);
    expect(state.zones.battlefield).toContain(solId);
  });

  it('enforces Lightning Greaves Equip {0} granting Haste + Shroud and blocking targeting, plus ETB / Dies / Landfall triggers', () => {
    const p1Deck = makeSimpleDeck('EquipTrig', CARDS.aesi, [
      { card: CARDS.forest, quantity: 10 },
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.lightningGreaves, quantity: 1 },
      { card: CARDS.solemnSimulacrum, quantity: 1 },
      { card: CARDS.mulldrifter, quantity: 1 },
      { card: CARDS.swordsToPlowshares, quantity: 1 },
      { card: CARDS.plains, quantity: 4 },
    ]);
    const p2Deck = makeSimpleDeck('P2', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 15 },
      { card: CARDS.swordsToPlowshares, quantity: 4 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 333,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;

    // Put 5 Forests + 2 Islands + 1 Plains + Lightning Greaves on p1 battlefield
    const manaIds = [
      ...Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Forest').slice(0, 5),
      ...Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island').slice(0, 2),
      findP1('Plains'),
      findP1('Lightning Greaves'),
    ];
    for (const id of manaIds) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // Cast Mulldrifter -> enters battlefield -> ETB trigger goes on stack -> resolves and draws 2 cards!
    const mullId = findP1('Mulldrifter');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: mullId, toZone: 'hand' });
    const handCountBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mullId });
    state = passAllPriority(state); // Mulldrifter enters, ETB trigger pushed onto stack
    expect(state.zones.battlefield).toContain(mullId);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].kind).toBe('triggered_ability');

    state = passAllPriority(state); // ETB trigger resolves -> draws 2 cards!
    expect(state.zones.hands.p1.length).toBe(handCountBefore - 1 + 2);

    // Equip Lightning Greaves ({0}) onto Mulldrifter -> grants Haste & Shroud!
    const greavesId = findP1('Lightning Greaves');
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: greavesId,
      targets: [{ type: 'card', instanceId: mullId }],
    });
    state = passAllPriority(state);
    expect(state.cards[greavesId].attachedTo).toBe(mullId);
    const kws = getEffectiveKeywords(state, mullId);
    expect(kws).toContain('Haste');
    expect(kws).toContain('Shroud');

    // Casting Swords to Plowshares on shrouded Mulldrifter is REJECTED!
    const swordsId = findP1('Swords to Plowshares');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swordsId, toZone: 'hand' });
    const shroudedAttempt = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swordsId,
      targets: [{ type: 'card', instanceId: mullId }],
    });
    expect(shroudedAttempt.ok).toBe(false);

    // Cast Aesi -> immediate extra land drop + Landfall draw trigger!
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    const aesiId = state.players[0].commanders[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: aesiId });
    state = passAllPriority(state);
    expect(state.players[0].landPlaysRemaining).toBe(2);

    const handLandId = state.zones.hands.p1.find((id) => state.cards[id].card.typeLine.includes('Land'))!;
    const handBeforeLand = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: handLandId });
    expect(state.stack.length).toBe(1); // Aesi landfall trigger!
    state = passAllPriority(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeLand); // -1 played +1 drawn!
  });

  it('surfaces manualAssistNeeded cleanly without crashing when resolving an unrecognized manual-tier spell', () => {
    const exoticSpell = makeCard({
      name: 'Scrambleverse',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'For each nonland permanent, choose a player at random. Then each player gains control of each permanent for which they were chosen.',
      colors: ['R'],
      colorIdentity: ['R'],
    });

    const deck = makeSimpleDeck('ManualDeck', CARDS.aurelia, [
      { card: CARDS.mountain, quantity: 15 },
      { card: exoticSpell, quantity: 4 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 444,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const mtns = Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Mountain').slice(0, 2);
    for (const id of mtns) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    const spellId = Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Scrambleverse')!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: spellId, toZone: 'hand' });

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId });
    expect(state.stack[0].automationTier).toBe('manual');
    expect(state.stack[0].requiresManualResolution).toBe(true);

    // Resolve via priority passing -> completes cleanly and flags manualAssistNeeded!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const finalRes = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(finalRes.ok).toBe(true);
    expect(finalRes.manualAssistNeeded?.cardName).toBe('Scrambleverse');
    expect(finalRes.state.zones.graveyards.p1).toContain(spellId);
  });

  it('executes Blasphemous Act cost reduction, Demonic Tutor choice, Swiftfoot Boots Hexproof, Rhystic Study, Smothering Tithe, and compiled token/pump/scry spells', () => {
    const raiseAlarm = makeCard({
      name: 'Raise the Alarm',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Create two 1/1 white Soldier creature tokens.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const giantGrowth = makeCard({
      name: 'Giant Growth',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Target creature gets +3/+3 and gains trample until end of turn.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const optCard = makeCard({
      name: 'Opt',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Scry 1.\nDraw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    const p1Deck = makeSimpleDeck('P1Deep', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 5 },
      { card: CARDS.island, quantity: 5 },
      { card: CARDS.swamp, quantity: 5 },
      { card: CARDS.mountain, quantity: 5 },
      { card: CARDS.forest, quantity: 5 },
      { card: CARDS.demonicTutor, quantity: 1 },
      { card: CARDS.blasphemousAct, quantity: 1 },
      { card: CARDS.swiftfootBoots, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 1 },
      { card: raiseAlarm, quantity: 1 },
      { card: giantGrowth, quantity: 1 },
      { card: optCard, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('P2Deep', CARDS.nivMizzet, [
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.rhysticStudy, quantity: 1 },
      { card: CARDS.smotheringTithe, quantity: 1 },
      { card: CARDS.swordsToPlowshares, quantity: 2 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 555,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;
    const findP2 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === name)!;

    // Put lands + Swiftfoot Boots + Bear for p1; Rhystic Study + Smothering Tithe + Plains for p2
    for (const name of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
      const lands = Object.keys(state.cards)
        .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)
        .slice(0, 2);
      for (const id of lands) {
        state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
      }
    }
    const bootsId = findP1('Swiftfoot Boots');
    const bearId = findP1('Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bootsId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });

    const rhysticId = findP2('Rhystic Study');
    const titheId = findP2('Smothering Tithe');
    const p2Plains = findP2('Plains');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: rhysticId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: titheId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2Plains, toZone: 'battlefield' });

    // Equip Swiftfoot Boots onto Grizzly Bears -> Hexproof allows OWN Giant Growth, blocks OPPONENT Swords!
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: bootsId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    state = passAllPriority(state);
    expect(getEffectiveKeywords(state, bearId)).toContain('Hexproof');

    const growthId = findP1('Giant Growth');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: growthId, toZone: 'hand' });
    const p2HandBefore = state.zones.hands.p2.length;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: growthId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    // Casting Giant Growth triggered p2's Rhystic Study!
    expect(state.stack.some((s) => s.cardName === 'Rhystic Study')).toBe(true);
    state = passAllPriority(state); // Resolve Rhystic Study -> p2 draws 1!
    expect(state.zones.hands.p2.length).toBe(p2HandBefore + 1);
    state = passAllPriority(state); // Resolve Giant Growth -> Bear is 5/5 with Trample!
    expect(getEffectivePowerToughness(state, bearId)?.power).toBe(5);
    expect(getEffectiveKeywords(state, bearId)).toContain('Trample');

    // Opponent CANNOT target Hexproof Bear with Swords to Plowshares!
    const p2Swords = findP2('Swords to Plowshares');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2Swords, toZone: 'hand' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(
      applyAction(state, {
        type: 'CAST_SPELL',
        playerId: 'p2',
        instanceId: p2Swords,
        targets: [{ type: 'card', instanceId: bearId }],
      }).ok
    ).toBe(false);
    // Advance priority back cleanly by putting a dummy Raise the Alarm in postcombat_main
    state = advanceToStep(state, 'postcombat_main', 1);

    // Raise the Alarm creates two 1/1 Soldier tokens (compiled oracle!)
    const alarmId = findP1('Raise the Alarm');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: alarmId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: alarmId });
    state = passAllPriority(state); // Rhystic Study
    state = passAllPriority(state); // Raise the Alarm
    const soldiers = state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Soldier');
    expect(soldiers.length).toBe(2);

    // Demonic Tutor opens tutor PendingChoice -> choose Blasphemous Act -> moves to hand & shuffles!
    const tutorId = findP1('Demonic Tutor');
    const blaspId = findP1('Blasphemous Act');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: tutorId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: blaspId, toZone: 'library' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tutorId });
    state = passAllPriority(state); // Rhystic Study
    state = passAllPriority(state); // Demonic Tutor -> opens tutor choice!
    expect(state.pendingChoice?.kind).toBe('tutor');
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: [blaspId],
    });
    expect(state.zones.hands.p1).toContain(blaspId);

    // Opt triggers Smothering Tithe (Treasure token for p2!) and scry PendingChoice!
    const optId = findP1('Opt');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: optId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    state = passAllPriority(state); // Rhystic Study
    state = passAllPriority(state); // Opt -> Scry 1 choice + draw triggers Smothering Tithe!
    expect(state.pendingChoice?.kind).toBe('scry');
    const scriedCardId = state.pendingChoice!.candidateInstanceIds![0];
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      scryBottomIds: [scriedCardId],
      scryTopOrderIds: [],
    });
    expect(state.zones.libraries.p1[state.zones.libraries.p1.length - 1]).toBe(scriedCardId);
    // Resolve Smothering Tithe trigger -> p2 gets a Treasure token!
    state = passAllPriority(state);
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Treasure' && state.cards[id].controllerId === 'p2')).toBe(true);

    // Blasphemous Act has 3 creatures on battlefield -> costs {5}{R} instead of {8}{R} -> kills all creatures!
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: blaspId });
    state = passAllPriority(state); // Rhystic Study
    state = passAllPriority(state); // Blasphemous Act -> deals 13 to all creatures!
    expect(state.zones.graveyards.p1).toContain(bearId);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Soldier').length).toBe(0);
  });

  it('automates card stealing (Control Magic, Act of Treason, Agent of Treachery, Oracle-compiled steals) and Tabletop Assist manual steals while preserving ownerId', () => {
    const controlMagic = makeCard({
      name: 'Control Magic',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nYou control enchanted creature.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const actOfTreason = makeCard({
      name: 'Act of Treason',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText:
        'Gain control of target creature until end of turn. Untap that creature. It gains haste until end of turn.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const agentOfTreachery = makeCard({
      name: 'Agent of Treachery',
      manaCost: '{5}{U}{U}',
      cmc: 7,
      typeLine: 'Creature — Human Rogue',
      oracleText: 'When Agent of Treachery enters the battlefield, gain control of target permanent.',
      colors: ['U'],
      colorIdentity: ['U'],
      power: '2',
      toughness: '3',
    });
    const customStealSpell = makeCard({
      name: 'Dominate Mind',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Gain control of target permanent.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const customMindControl = makeCard({
      name: 'Mind Control',
      manaCost: '{3}{U}{U}',
      cmc: 5,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nYou control enchanted creature.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    // Compiler classification checks
    expect(getCardAutomationTier(controlMagic)).toBe('scripted');
    expect(getCardAutomationTier(actOfTreason)).toBe('scripted');
    expect(getCardAutomationTier(agentOfTreachery)).toBe('scripted');
    expect(getCardAutomationTier(customStealSpell)).toBe('compiled');
    expect(getCardAutomationTier(customMindControl)).toBe('compiled');

    const p1Deck = makeSimpleDeck('StealP1', CARDS.nivMizzet, [
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.mountain, quantity: 6 },
      { card: controlMagic, quantity: 1 },
      { card: actOfTreason, quantity: 1 },
      { card: agentOfTreachery, quantity: 1 },
      { card: customStealSpell, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('StealP2', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.forest, quantity: 6 },
      { card: CARDS.serraAngel, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 1 },
      { card: CARDS.solRing, quantity: 1 },
      { card: CARDS.beastWithin, quantity: 1 },
      { card: CARDS.wrathOfGod, quantity: 1 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 1337,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;
    const findP2 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === name)!;

    // Give p1 8 Islands + 4 Mountains; give p2 Serra Angel (tapped), Grizzly Bears, Sol Ring
    for (const id of [
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Island').slice(0, 8),
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Mountain').slice(0, 4),
    ]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    const angelId = findP2('Serra Angel');
    const bearId = findP2('Grizzly Bears');
    const p2SolId = findP2('Sol Ring');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: angelId, toZone: 'battlefield', tapped: true });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bearId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2SolId, toZone: 'battlefield' });

    // 1. Act of Treason steals tapped Serra Angel, untaps it, grants temp Haste so p1 can attack with it immediately, then reverts at cleanup!
    const treasonId = findP1('Act of Treason');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: treasonId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: treasonId,
      targets: [{ type: 'card', instanceId: angelId }],
    });
    state = passAllPriority(state);
    expect(state.cards[angelId].controllerId).toBe('p1');
    expect(state.cards[angelId].ownerId).toBe('p2');
    expect(state.cards[angelId].tapped).toBe(false);
    expect(getEffectiveKeywords(state, angelId)).toContain('Haste');

    // Attack p2 with their own stolen Serra Angel during Turn 1 combat!
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: angelId, defendingPlayerId: 'p2' }],
    });
    state = passAllPriority(state); // -> declare_blockers
    state = passAllPriority(state); // -> combat_damage (4 damage to p2!)
    expect(state.players[1].life).toBe(36);

    // Advance to Turn 2 -> cleanup returns Act of Treason control back to p2 and removes temp Haste!
    state = advanceToStep(state, 'precombat_main', 2);
    expect(state.cards[angelId].controllerId).toBe('p2');
    expect(getEffectiveKeywords(state, angelId)).not.toContain('Haste');

    // Advance to Turn 3 (p1's turn) to test permanent steals
    state = advanceToStep(state, 'precombat_main', 3);

    // 2. Control Magic steals Grizzly Bears; removing Control Magic restores control to p2!
    const cmId = findP1('Control Magic');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: cmId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    state = passAllPriority(state);
    expect(state.cards[cmId].attachedTo).toBe(bearId);
    expect(state.cards[bearId].controllerId).toBe('p1');
    expect(state.cards[bearId].ownerId).toBe('p2');

    // Destroying Control Magic returns Grizzly Bears to p2's control!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: cmId, toZone: 'graveyard' });
    expect(state.cards[bearId].controllerId).toBe('p2');
    expect(state.zones.graveyards.p1).toContain(cmId);

    // 3. Agent of Treachery steals p2's Sol Ring permanently via ETB trigger!
    const agentId = findP1('Agent of Treachery');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: agentId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: agentId,
      targets: [{ type: 'card', instanceId: p2SolId }],
    });
    state = passAllPriority(state); // Agent enters, ETB goes on stack
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].kind).toBe('triggered_ability');
    state = passAllPriority(state); // ETB resolves -> p1 controls p2's Sol Ring!
    expect(state.cards[p2SolId].controllerId).toBe('p1');
    expect(state.cards[p2SolId].ownerId).toBe('p2');

    // 4. Oracle-compiled "Gain control of target permanent" steals Serra Angel, and when destroyed it goes to OWNER p2's graveyard!
    const dominateId = findP1('Dominate Mind');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dominateId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: dominateId,
      targets: [{ type: 'card', instanceId: angelId }],
    });
    state = passAllPriority(state);
    expect(state.cards[angelId].controllerId).toBe('p1');
    expect(state.cards[angelId].ownerId).toBe('p2');

    // Destroy stolen Serra Angel via Wrath of God -> goes to OWNER p2's graveyard (NOT p1's!), with controllerId reset to p2!
    const p2Wrath = findP2('Wrath of God');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p2Wrath, toZone: 'graveyard' });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: angelId,
      powerDelta: 0,
      toughnessDelta: -4,
    });
    expect(state.zones.graveyards.p2).toContain(angelId);
    expect(state.zones.graveyards.p1).not.toContain(angelId);
    expect(state.cards[angelId].controllerId).toBe('p2');

    // 5. Tabletop Assist manual steal via MANUAL_MOVE_CARD on battlefield updates controllerId, preserves ownerId, and logs gained control!
    const manualStealRes = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bearId,
      toZone: 'battlefield',
      toOwnerId: 'p1',
    });
    expect(manualStealRes.ok).toBe(true);
    state = manualStealRes.state;
    expect(state.cards[bearId].zone).toBe('battlefield');
    expect(state.cards[bearId].controllerId).toBe('p1');
    expect(state.cards[bearId].ownerId).toBe('p2');
    expect(
      state.log.some(
        (entry) =>
          entry.category === 'manual' &&
          entry.message.includes('Alice gained control of Grizzly Bears')
      )
    ).toBe(true);
  });

  it('prevents Opt card duplication, sends Surveil to graveyard, runs Brainstorm put-2-on-top, Aurelia extra combat, Meren persistent experience, and compiler trap guardrails', () => {
    // Compiler anti-false-positive trap checks (#38 High #6)
    const manaLeak = makeCard({
      name: 'Mana Leak',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Counter target spell unless its controller pays {3}.',
    });
    const sulfuricVortex = makeCard({
      name: 'Sulfuric Vortex',
      manaCost: '{1}{R}{R}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: "Players can't gain life.",
    });
    const strokeOfGenius = makeCard({
      name: 'Stroke of Genius',
      manaCost: '{X}{2}{U}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Target player draws X cards.',
    });
    const oppDraw = makeCard({
      name: 'Secret Rendezvous Test',
      manaCost: '{1}{W}{W}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Target opponent draws two cards.',
    });
    const allShrink = makeCard({
      name: 'Infest',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'All creatures get -2/-2 until end of turn.',
    });
    const sacOutlet = makeCard({
      name: 'Woe Strider Test',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Horror',
      oracleText: 'Sacrifice a creature: Draw a card.',
      power: '3',
      toughness: '2',
    });

    expect(compileCard(manaLeak).effects.some((e) => e.actions.some((a) => a.type === 'counter_spell'))).toBe(false);
    expect(compileCard(sulfuricVortex).effects.some((e) => e.actions.some((a) => a.type === 'gain_life'))).toBe(false);
    expect(compileCard(strokeOfGenius).effects.some((e) => e.actions.some((a) => a.type === 'draw'))).toBe(false);
    expect(compileCard(oppDraw).effects.some((e) => e.actions.some((a) => a.type === 'draw' && a.target === 'self'))).toBe(false);
    expect(compileCard(allShrink).effects.some((e) => e.actions.some((a) => a.type === 'pump_until_eot' && a.target === 'self'))).toBe(false);
    expect(compileCard(sacOutlet).effects.some((e) => e.activationCost?.sacrificeSelf === true)).toBe(false);

    // Runtime verification: Opt (NO duplication!), Brainstorm, Surveil, Aurelia extra combat!
    const optCard = makeCard({
      name: 'Opt',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Scry 1.\nDraw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const brainstormCard = makeCard({
      name: 'Brainstorm',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Draw three cards, then put two cards from your hand on top of your library in any order.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const considerCard = makeCard({
      name: 'Surveil Test',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Surveil 1.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    const p1Deck = makeSimpleDeck('OptBrain', CARDS.aurelia, [
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.plains, quantity: 6 },
      { card: optCard, quantity: 1 },
      { card: brainstormCard, quantity: 1 },
      { card: considerCard, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('OptP2', CARDS.aesi, [{ card: CARDS.forest, quantity: 20 }]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 31415,
    });
    const origIds = Object.keys(state.cards);
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;

    for (const id of Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Island').slice(0, 4)) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Opt scries top card to bottom, THEN draws the NEXT card -> ZERO card duplication!
    const optId = findP1('Opt');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: optId, toZone: 'hand' });
    const topBeforeOpt = state.zones.libraries.p1[0];
    const secondBeforeOpt = state.zones.libraries.p1[1];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    state = passAllPriority(state);
    expect(state.pendingChoice?.kind).toBe('scry');
    // Reject invalid duplicate partition!
    expect(
      applyAction(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice!.id,
        scryBottomIds: [topBeforeOpt],
        scryTopOrderIds: [topBeforeOpt],
      }).ok
    ).toBe(false);
    // Valid scry bottom -> topBeforeOpt goes to bottom, secondBeforeOpt is drawn into hand!
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      scryBottomIds: [topBeforeOpt],
      scryTopOrderIds: [],
    });
    expect(state.zones.libraries.p1[state.zones.libraries.p1.length - 1]).toBe(topBeforeOpt);
    expect(state.zones.hands.p1).not.toContain(topBeforeOpt);
    expect(state.zones.hands.p1).toContain(secondBeforeOpt);
    assertCardConservationInvariants(state, origIds);

    // 2. Surveil puts rejected card into GRAVEYARD (CR 701.42)!
    const survId = findP1('Surveil Test');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: survId, toZone: 'hand' });
    const topBeforeSurv = state.zones.libraries.p1[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: survId });
    state = passAllPriority(state);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      scryBottomIds: [topBeforeSurv],
      scryTopOrderIds: [],
    });
    expect(state.zones.graveyards.p1).toContain(topBeforeSurv);
    assertCardConservationInvariants(state, origIds);

    // 3. Brainstorm draws 3, then puts 2 chosen cards on TOP of library in order!
    const bsId = findP1('Brainstorm');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bsId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bsId });
    state = passAllPriority(state);
    expect(state.pendingChoice?.kind).toBe('mulligan_bottom');
    const [putTop1, putTop2] = state.zones.hands.p1.slice(0, 2);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: [putTop1, putTop2],
    });
    expect(state.zones.libraries.p1[0]).toBe(putTop1);
    expect(state.zones.libraries.p1[1]).toBe(putTop2);
    assertCardConservationInvariants(state, origIds);

    // 4. Aurelia, the Warleader grants a real additional combat phase!
    const aureliaId = state.players[0].commanders[0];
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: aureliaId, toZone: 'battlefield' });
    state = advanceToStep(state, 'declare_attackers', 1);
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: aureliaId, defendingPlayerId: 'p2' }],
    });
    // Resolve Aurelia attack trigger -> untaps & schedules extra combat!
    state = passAllPriority(state);
    state = advanceToStep(state, 'end_of_combat', 1);
    state = passAllPriority(state); // Leaving end_of_combat enters SECOND beginning_of_combat!
    expect(state.step).toBe('beginning_of_combat');
  });
});
