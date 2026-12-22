import { describe, expect, it } from 'vitest';
import {
  applyAction,
  compileCard,
  createGame,
  getCardAutomationTier,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
  getPlayerBoardPower,
  phaseOutPlayerBoard,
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

describe('Full Cross-Module Engine Integration (Layers, Replacements, Planeswalkers, Mechanics, StaplesExtra & Compiler v2)', () => {
  it('exercises Doubling Season (tokens & PW ETB vs loyalty cost), Planeswalker activation & combat damage, Humility + +1/+1 counters, and Blood Moon live via applyAction', () => {
    const doublingSeason = makeCard({
      name: 'Doubling Season',
      manaCost: '{4}{G}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const raiseTheAlarm = makeCard({
      name: 'Raise the Alarm',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Create two 1/1 white Soldier creature tokens.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const jaceBeleren = makeCard({
      name: 'Jace Beleren',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '3',
      oracleText:
        '+2: Each player draws a card.\n-1: Target player draws a card.\n-10: Target player mills twenty cards.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const humility = makeCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const bloodMoon = makeCard({
      name: 'Blood Moon',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Nonbasic lands are Mountains.',
      colors: ['R'],
      colorIdentity: ['R'],
    });

    const p1Deck = makeSimpleDeck('IntP1', CARDS.aesi, [
      { card: CARDS.plains, quantity: 5 },
      { card: CARDS.island, quantity: 5 },
      { card: CARDS.forest, quantity: 5 },
      { card: CARDS.commandTower, quantity: 1 },
      { card: doublingSeason, quantity: 1 },
      { card: raiseTheAlarm, quantity: 1 },
      { card: jaceBeleren, quantity: 1 },
      { card: CARDS.serraAngel, quantity: 1 },
      { card: CARDS.llanowarElves, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('IntP2', CARDS.aurelia, [
      { card: CARDS.mountain, quantity: 8 },
      { card: CARDS.plains, quantity: 8 },
      { card: humility, quantity: 1 },
      { card: bloodMoon, quantity: 1 },
      { card: CARDS.serraAngel, quantity: 1 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 9001,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;
    const findP2 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === name)!;

    // Setup p1 lands + Doubling Season
    for (const id of [
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Plains').slice(0, 2),
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Island').slice(0, 3),
      findP1('Command Tower'),
      findP1('Doubling Season'),
    ]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Doubling Season doubles Raise the Alarm tokens (2 -> 4 Soldier tokens!)
    const alarmId = findP1('Raise the Alarm');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: alarmId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: alarmId });
    state = passAllPriority(state);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Soldier').length).toBe(4);

    // 2. Doubling Season doubles Jace Beleren's ETB loyalty (3 -> 6), while activating +2 loyalty cost adds ONLY +2 (6 -> 8, NOT 10)!
    const jaceId = findP1('Jace Beleren');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: jaceId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: jaceId });
    state = passAllPriority(state);
    expect(state.cards[jaceId].counters['loyalty']).toBe(6);

    // Activate Jace +2 via ACTIVATE_ABILITY (abilityIndex 0): loyalty becomes 8 (cost NOT doubled!), once-per-turn enforced!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).toContain(jaceId);
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: jaceId,
      abilityIndex: 0,
    });
    expect(state.cards[jaceId].counters['loyalty']).toBe(8);
    state = passAllPriority(state);
    // Second loyalty activation same turn rejected (CR 606.3)!
    expect(
      applyAction(state, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: jaceId,
        abilityIndex: 1,
      }).ok
    ).toBe(false);

    // 3. Humility + two +1/+1 counters on Serra Angel -> Layer 6 removes Flying/Vigilance, Layer 7b sets 1/1, Layer 7c adds +2/+2 = 3/3!
    const angelId = findP1('Serra Angel');
    const elvesId = findP1('Llanowar Elves');
    const humilityId = findP2('Humility');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: elvesId, toZone: 'battlefield' });
    state.cards[elvesId].summoningSick = false;
    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: angelId,
      counterType: '+1/+1',
      delta: 2,
    });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: humilityId, toZone: 'battlefield' });

    const angelPt = getEffectivePowerToughness(state, angelId);
    expect(angelPt?.power).toBe(3);
    expect(angelPt?.toughness).toBe(3);
    expect(getEffectiveKeywords(state, angelId)).toEqual([]);
    // Humility strips Llanowar Elves' mana ability!
    expect(applyAction(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: elvesId }).ok).toBe(false);

    // Remove Humility so p2's Serra Angel has 4 power on Turn 2 to attack Jace!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: humilityId, toZone: 'graveyard' });

    // 4. Blood Moon live mana check: p1's Command Tower produces ONLY {R} under Blood Moon!
    const moonId = findP2('Blood Moon');
    const towerId = findP1('Command Tower');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: moonId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: towerId, color: 'U' });
    // Under Blood Moon, Command Tower only produces {R} (ignores requested 'U')!
    expect(state.players[0].manaPool.R).toBe(1);
    expect(state.players[0].manaPool.U).toBe(0);

    // 5. Turn 2: Bob attacks Jace (loyalty 8) with Serra Angel (4/4) -> Jace drops to 4 loyalty!
    state = advanceToStep(state, 'declare_attackers', 2);
    const p2AngelId = findP2('Serra Angel');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2AngelId, toZone: 'battlefield' });
    state.cards[p2AngelId].summoningSick = false;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [{ attackerId: p2AngelId, defendingPlayerId: 'p1', defendingPlaneswalkerId: jaceId }],
    });
    state = passAllPriority(state);
    state = passAllPriority(state);
    expect(state.cards[jaceId].counters['loyalty']).toBe(4);
    expect(state.players[0].life).toBe(40);
  });

  it('exercises Storm (with cross-turn reset), Cascade, staplesExtra cards, compilerPatterns triggers & cost guards, Rest in Peace, Cycling, and Phasing end-to-end', () => {
    const grapeshot = makeCard({
      name: 'Grapeshot',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Grapeshot deals 1 damage to any target.\nStorm',
      colors: ['R'],
      colorIdentity: ['R'],
      keywords: ['Storm'],
    });
    const bloodbraidElf = makeCard({
      name: 'Bloodbraid Elf',
      manaCost: '{2}{R}{G}',
      cmc: 4,
      typeLine: 'Creature — Elf Berserker',
      oracleText: 'Haste\nCascade',
      colors: ['R', 'G'],
      colorIdentity: ['R', 'G'],
      keywords: ['Haste', 'Cascade'],
      power: '3',
      toughness: '2',
    });
    const lightningBolt = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const ancientTomb = makeCard({
      name: 'Ancient Tomb',
      typeLine: 'Land',
      oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
      producedMana: ['C'],
    });
    const soulWarden = makeCard({
      name: 'Soul Warden',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Human Cleric',
      oracleText: 'Whenever another creature enters the battlefield, you gain 1 life.',
      colors: ['W'],
      colorIdentity: ['W'],
      power: '1',
      toughness: '1',
    });
    const sacOutlet = makeCard({
      name: 'Custom Sac Outlet',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Horror',
      oracleText: 'Sacrifice a creature: Draw a card.',
      colors: ['B'],
      colorIdentity: ['B'],
      power: '2',
      toughness: '2',
    });
    const cyclingCard = makeCard({
      name: 'Lonely Sandbar',
      typeLine: 'Land',
      oracleText: 'Lonely Sandbar enters tapped.\n{T}: Add {U}.\nCycling {U}',
      colorIdentity: ['U'],
      producedMana: ['U'],
    });
    const restInPeace = makeCard({
      name: 'Rest in Peace',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText:
        'If a card or token would be put into a graveyard from anywhere, exile it instead.',
      colors: ['W'],
      colorIdentity: ['W'],
    });

    // Verify staplesExtra & compilerPatterns are wired live into compileCard!
    expect(getCardAutomationTier(lightningBolt)).toBe('scripted');
    expect(compileCard(ancientTomb).effects.some((e) => e.id.includes('ancient_tomb'))).toBe(true);
    expect(compileCard(soulWarden).tier).toBe('compiled');
    expect(compileCard(soulWarden).effects.some((e) => e.id.startsWith('ext_trig:other_creature_etb'))).toBe(true);

    const p1Deck = makeSimpleDeck('MechP1', CARDS.aurelia, [
      { card: CARDS.mountain, quantity: 6 },
      { card: CARDS.forest, quantity: 4 },
      { card: CARDS.plains, quantity: 4 },
      { card: CARDS.island, quantity: 4 },
      { card: ancientTomb, quantity: 1 },
      { card: lightningBolt, quantity: 1 },
      { card: grapeshot, quantity: 1 },
      { card: bloodbraidElf, quantity: 1 },
      { card: soulWarden, quantity: 1 },
      { card: sacOutlet, quantity: 1 },
      { card: cyclingCard, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 2 },
    ]);
    const p2Deck = makeSimpleDeck('MechP2', CARDS.aesi, [
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.wrathOfGod, quantity: 2 },
      { card: restInPeace, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 4 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 7777,
    });
    const origIds = Object.keys(state.cards);
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;
    const findP2 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === name)!;

    // Put lands + Ancient Tomb + Soul Warden + Sac Outlet on p1 battlefield
    const mtns = Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Mountain').slice(0, 4);
    const forests = Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Forest').slice(0, 2);
    const island = findP1('Island');
    const tombId = findP1('Ancient Tomb');
    const wardenId = findP1('Soul Warden');
    const sacId = findP1('Custom Sac Outlet');
    for (const id of [...mtns, ...forests, island, tombId, wardenId, sacId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Extended activation cost guardrail (#63): Custom Sac Outlet (`ext_act:sac_other:...`) CANNOT be activated for free!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).not.toContain(sacId);
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: sacId }).ok).toBe(false);

    // 2. Ancient Tomb (staplesExtra) adds {C}{C} and deals 2 damage to Alice!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId });
    expect(state.players[0].manaPool.C).toBe(2);
    expect(state.players[0].life).toBe(38);

    // 3. Cycling from hand via ACTIVATE_ABILITY!
    const cycleId = findP1('Lonely Sandbar');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cycleId, toZone: 'hand' });
    const handBeforeCycle = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cycleId });
    expect(state.zones.graveyards.p1).toContain(cycleId);
    expect(state.zones.hands.p1.length).toBe(handBeforeCycle);

    // 4. Lightning Bolt (staplesExtra) + Grapeshot (Storm): Bolt resolves (3 dmg), then Grapeshot pushes 1 Storm copy -> 2 total Grapeshot resolutions (2 more dmg -> Bob at 35)!
    const boltId = findP1('Lightning Bolt');
    const grapeId = findP1('Grapeshot');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: boltId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: grapeId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(37);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: grapeId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    // Storm pushed 1 copy above original -> 2 items on stack!
    expect(state.stack.length).toBe(2);
    state = passAllPriority(state);
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(35);

    // 5. Cascade (Bloodbraid Elf, MV 4): place a Grizzly Bears (MV 2) on top of p1 library -> casts it onto stack & triggers Soul Warden (+1 life per creature!)
    const bbeId = findP1('Bloodbraid Elf');
    const bearId = findP1('Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bbeId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'library', position: 'top' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    const lifeBeforeBbe = state.players[0].life;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bbeId });
    // Stack has [Bloodbraid Elf, cascaded Grizzly Bears]!
    expect(state.stack.map((s) => s.cardName)).toEqual(['Bloodbraid Elf', 'Grizzly Bears']);
    // Resolve Bear -> Soul Warden triggers -> resolve Warden -> resolve BBE -> Soul Warden triggers -> resolve Warden!
    while (state.stack.length > 0) {
      state = passAllPriority(state);
    }
    expect(state.zones.battlefield).toContain(bearId);
    expect(state.zones.battlefield).toContain(bbeId);
    expect(state.players[0].life).toBe(lifeBeforeBbe + 2);
    assertCardConservationInvariants(state, origIds);

    // 6. Rest in Peace + Phasing: phase out Alice's board, put Rest in Peace on Bob's board, Bob casts Wrath -> Alice's phased-out creatures SURVIVE, Bob's Grizzly Bears is EXILED (not GY), and Turn 3 untap phases Alice's board back in!
    const p2BearId = findP2('Grizzly Bears');
    const ripId = findP2('Rest in Peace');
    const wrathId = findP2('Wrath of God');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2BearId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: ripId, toZone: 'battlefield' });
    phaseOutPlayerBoard(state, 'p1');

    state = advanceToStep(state, 'precombat_main', 2);
    // Confirm Storm count reset to 0 for ALL players on Turn 2!
    expect(state.players.every((p) => (p.cardsCastThisTurn ?? 0) === 0)).toBe(true);

    const p2Plains = Object.keys(state.cards)
      .filter((i) => state.cards[i].ownerId === 'p2' && state.cards[i].card.name === 'Plains')
      .slice(0, 4);
    for (const id of p2Plains) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: wrathId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: wrathId });
    state = passAllPriority(state);

    // Bob's Bear was exiled by Rest in Peace!
    expect(state.zones.exile).toContain(p2BearId);
    expect(state.zones.graveyards.p2).not.toContain(p2BearId);
    // Alice's phased-out Bloodbraid Elf & Bear survived Wrath of God!
    expect(state.zones.battlefield).toContain(bbeId);
    expect(state.zones.battlefield).toContain(bearId);

    // Advance to Turn 3 (Alice's untap phases her board back in automatically!)
    state = advanceToStep(state, 'precombat_main', 3);
    expect(getEffectivePowerToughness(state, bbeId)?.power).toBe(3);
    assertCardConservationInvariants(state, origIds);
  });

  it('enforces #68 #1 zone-change replacement ordering (Rest in Peace self-exile CR 614.4, Blightsteel under Humility CR 614.10a, Kalitas + Doubling Season) and face-down creature SBAs (CR 708.2)', () => {
    const restInPeace = makeCard({
      name: 'Rest in Peace',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText:
        'When Rest in Peace enters the battlefield, exile all cards from all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const blightsteel = makeCard({
      name: 'Blightsteel Colossus',
      manaCost: '{12}',
      cmc: 12,
      typeLine: 'Artifact Creature — Phyrexian Golem',
      oracleText:
        'Trample, infect, indestructible\nIf Blightsteel Colossus would be put into a graveyard from anywhere, reveal Blightsteel Colossus and shuffle it into its owner\'s library instead.',
      keywords: ['Trample', 'Infect', 'Indestructible'],
      power: '11',
      toughness: '11',
    });
    const humility = makeCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const kalitas = makeCard({
      name: 'Kalitas, Traitor of Ghet',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Vampire Warrior',
      oracleText:
        'Lifelink\nIf a nontoken creature an opponent controls would die, instead exile that card and create a 2/2 black Zombie creature token.',
      keywords: ['Lifelink'],
      colors: ['B'],
      colorIdentity: ['B'],
      power: '3',
      toughness: '4',
    });
    const doublingSeason = makeCard({
      name: 'Doubling Season',
      manaCost: '{4}{G}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const murder = makeCard({
      name: 'Murder',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target creature.',
      colors: ['B'],
      colorIdentity: ['B'],
    });
    const lightningBolt = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });

    const p1Deck = makeSimpleDeck('ZRepP1', CARDS.aesi, [
      { card: CARDS.forest, quantity: 5 },
      { card: CARDS.swamp, quantity: 5 },
      { card: CARDS.mountain, quantity: 5 },
      { card: CARDS.beastWithin, quantity: 1 },
      { card: murder, quantity: 2 },
      { card: lightningBolt, quantity: 1 },
      { card: kalitas, quantity: 1 },
      { card: doublingSeason, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('ZRepP2', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 10 },
      { card: restInPeace, quantity: 1 },
      { card: blightsteel, quantity: 1 },
      { card: humility, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 2 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 1001,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findCard = (owner: string, name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === owner && state.cards[id].card.name === name)!;

    // Give Alice plenty of mana
    for (const id of [
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Forest').slice(0, 3),
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Swamp').slice(0, 4),
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Mountain').slice(0, 2),
    ]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. CR 614.4: Rest in Peace destroyed by Beast Within exiles ITSELF (does NOT go to graveyard!)
    const ripId = findCard('p2', 'Rest in Peace');
    const bwId = findCard('p1', 'Beast Within');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: ripId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bwId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bwId,
      targets: [{ type: 'card', instanceId: ripId }],
    });
    state = passAllPriority(state);
    expect(state.zones.exile).toContain(ripId);
    expect(state.zones.graveyards.p2).not.toContain(ripId);

    // 2. CR 614.10a: Blightsteel Colossus dying under Humility loses its replacement ability -> goes to GRAVEYARD (not library!)
    const blightId = findCard('p2', 'Blightsteel Colossus');
    const humId = findCard('p2', 'Humility');
    const murderIds = Object.keys(state.cards).filter(
      (i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Murder'
    );
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: blightId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: humId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: murderIds[0], toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murderIds[0],
      targets: [{ type: 'card', instanceId: blightId }],
    });
    state = passAllPriority(state);
    expect(state.zones.graveyards.p2).toContain(blightId);
    expect(state.zones.libraries.p2).not.toContain(blightId);

    // Remove Humility so Kalitas has its ability active
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: humId, toZone: 'graveyard' });

    // 3. Kalitas + Doubling Season: killing Bob's nontoken creature exiles it and spawns 2 Zombie tokens!
    const kalitasId = findCard('p1', 'Kalitas, Traitor of Ghet');
    const dsId = findCard('p1', 'Doubling Season');
    const bobBearId = findCard('p2', 'Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: kalitasId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dsId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobBearId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: murderIds[1], toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murderIds[1],
      targets: [{ type: 'card', instanceId: bobBearId }],
    });
    state = passAllPriority(state);
    expect(state.zones.exile).toContain(bobBearId);
    expect(state.zones.graveyards.p2).not.toContain(bobBearId);
    expect(
      state.zones.battlefield.filter(
        (id) => state.cards[id].controllerId === 'p1' && state.cards[id].card.name === 'Zombie'
      ).length
    ).toBe(2);

    // 4. CR 708.2: Face-down 2/2 noncreature (Plains manifested/faceDown) dies to lethal damage in SBAs!
    const faceDownLandId = findCard('p2', 'Plains');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: faceDownLandId,
      toZone: 'battlefield',
    });
    state.cards[faceDownLandId].faceDown = true;
    state.cards[faceDownLandId].damageMarked = 2;
    // Trigger SBA via pass priority (after removing Kalitas so it goes to graveyard normally)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: kalitasId, toZone: 'exile' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(state.zones.graveyards.p2).toContain(faceDownLandId);
  });

  it('enforces #68 #2 hardened Compiler v2 primary path (zero unhardened v1 false-positive bypasses)', () => {
    // 1. "Flying creatures get +1/+1." must NOT miscompile to tier 'compiled' with empty effects
    const favorableWinds = makeCard({
      name: 'Favorable Winds Clone',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Flying creatures get +1/+1.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    expect(compileCard(favorableWinds).tier).not.toBe('compiled');

    // 2. Conditional draw "If you control an artifact, draw a card." must NOT emit unconditional draw
    const condDraw = makeCard({
      name: 'Conditional Draw Test',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'If you control an artifact, draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const condRes = compileCard(condDraw);
    expect(condRes.tier).not.toBe('compiled');
    expect(condRes.effects.some((e) => e.actions.some((a) => a.type === 'draw'))).toBe(false);

    // 3. "{1}, Tap an untapped creature you control: Draw a card." must NOT drop tap-untapped cost (blocked from free activation!)
    const tapCreatureDraw = makeCard({
      name: 'Tap Creature Draw Test',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: '{1}, Tap an untapped creature you control: Draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const tapRes = compileCard(tapCreatureDraw);
    expect(tapRes.effects.every((e) => !e.id.startsWith('activated_') && (e.timing !== 'activated' || e.id.startsWith('ext_act:')))).toBe(true);

    // 4. Extract ("Search your library for a card, exile it, then shuffle.") must NOT compile to tutor-to-hand!
    const extract = makeCard({
      name: 'Extract Test',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for a card, exile it, then shuffle.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const extRes = compileCard(extract);
    expect(extRes.effects.some((e) => e.actions.some((a) => a.type === 'search_library'))).toBe(false);
    expect(
      extRes.effects.some((e) =>
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.includes(':exile'))
      )
    ).toBe(true);

    // Filtered tutor ("Search your library for a green creature card with mana value X or less...") preserves filters (no unqualified search_library!)
    const gszClone = makeCard({
      name: 'Green Tutor X Test',
      manaCost: '{X}{G}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText:
        'Search your library for a green creature card with mana value X or less, put it onto the battlefield, then shuffle.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const gszRes = compileCard(gszClone);
    expect(gszRes.effects.some((e) => e.actions.some((a) => a.type === 'search_library'))).toBe(false);
    expect(
      gszRes.effects.some((e) =>
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('dynamic:search_library:'))
      )
    ).toBe(true);

    // 5. Color-restricted cast trigger must NOT compile to trigger on all spells
    const greenCastTrig = makeCard({
      name: 'Green Cast Trigger Test',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever you cast a green spell, draw a card.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    expect(compileCard(greenCastTrig).tier).not.toBe('compiled');

    // 6. Conditional keyword grant must NOT compile as unconditional flying
    const condFly = makeCard({
      name: 'Conditional Flying Test',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Creatures you control have flying as long as you control an artifact.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    expect(compileCard(condFly).tier).not.toBe('compiled');

    // 7. "{T}: Add {U}{B}." produces BOTH {U} and {B} (not 2 {U}!)
    const dimirFilter = makeCard({
      name: 'Dimir Dual Tap Test',
      typeLine: 'Land',
      oracleText: '{T}: Add {U}{B}.',
      colorIdentity: ['U', 'B'],
      producedMana: ['U', 'B'],
    });
    const p1Deck = makeSimpleDeck('CompP1', CARDS.aesi, [
      { card: CARDS.island, quantity: 10 },
      { card: tapCreatureDraw, quantity: 1 },
      { card: dimirFilter, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('CompP2', CARDS.aurelia, [{ card: CARDS.mountain, quantity: 15 }]);
    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 2002,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const islandId = Object.keys(state.cards).find((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Island')!;
    const tapDrawId = Object.keys(state.cards).find((i) => state.cards[i].card.name === 'Tap Creature Draw Test')!;
    const dualId = Object.keys(state.cards).find((i) => state.cards[i].card.name === 'Dimir Dual Tap Test')!;
    for (const id of [islandId, tapDrawId, dualId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    // Tap Creature Draw Test CANNOT be activated for {1} alone!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).not.toContain(tapDrawId);
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tapDrawId }).ok).toBe(false);
    // Dimir Dual Tap Test adds 1 {U} + 1 {B}!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: dualId });
    expect(state.players[0].manaPool.U).toBe(1);
    expect(state.players[0].manaPool.B).toBe(1);
  });

  it('enforces #68 #3 exhaustive ext_trig & staplesExtra trigger scopes (own vs opponent ETB/draw/upkeep/end-step/cast/dies + self-dies exclusion)', () => {
    const ownEtbLife = makeCard({
      name: 'Own ETB Cleric',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Creature — Human Cleric',
      oracleText: 'Whenever another creature you control enters the battlefield, you gain 1 life.',
      colors: ['W'],
      colorIdentity: ['W'],
      power: '1',
      toughness: '2',
    });
    const oppDrawTrigger = makeCard({
      name: 'Opp Draw Watcher',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent draws a card, draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const oppTurnTrigger = makeCard({
      name: 'Opp Turn Beacon',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText:
        "At the beginning of each opponent's upkeep, you gain 1 life.\nAt the beginning of each opponent's end step, you gain 2 life.",
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const artifactCastTrigger = makeCard({
      name: 'Artificer Scribe',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever you cast an artifact spell, draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const oppNoncreatureTrigger = makeCard({
      name: 'Spell Taxer',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent casts a noncreature spell, draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const oppDiesWatcher = makeCard({
      name: 'Opp Dies Watcher',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Horror',
      oracleText: 'Whenever a creature an opponent controls dies, draw a card.',
      colors: ['B'],
      colorIdentity: ['B'],
      power: '2',
      toughness: '2',
    });
    const otherOwnDiesWatcher = makeCard({
      name: 'Other Own Dies Watcher',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Zombie',
      oracleText: 'Whenever another creature you control dies, draw a card.',
      colors: ['B'],
      colorIdentity: ['B'],
      power: '2',
      toughness: '2',
    });
    const bloodArtist = makeCard({
      name: 'Blood Artist',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Vampire',
      oracleText:
        'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
      colors: ['B'],
      colorIdentity: ['B'],
      power: '0',
      toughness: '1',
    });
    const zulaport = makeCard({
      name: 'Zulaport Cutthroat',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Human Rogue Ally',
      oracleText:
        'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
      colors: ['B'],
      colorIdentity: ['B'],
      power: '1',
      toughness: '1',
    });
    const murder = makeCard({
      name: 'Murder',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target creature.',
      colors: ['B'],
      colorIdentity: ['B'],
    });

    const p1Deck = makeSimpleDeck('TrigP1', CARDS.aesi, [
      { card: CARDS.forest, quantity: 6 },
      { card: CARDS.swamp, quantity: 6 },
      { card: CARDS.island, quantity: 6 },
      { card: CARDS.solRing, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 2 },
      { card: ownEtbLife, quantity: 1 },
      { card: oppDrawTrigger, quantity: 1 },
      { card: oppTurnTrigger, quantity: 1 },
      { card: artifactCastTrigger, quantity: 1 },
      { card: oppNoncreatureTrigger, quantity: 1 },
      { card: oppDiesWatcher, quantity: 1 },
      { card: otherOwnDiesWatcher, quantity: 1 },
      { card: bloodArtist, quantity: 1 },
      { card: zulaport, quantity: 1 },
      { card: murder, quantity: 4 },
    ]);
    const p2Deck = makeSimpleDeck('TrigP2', CARDS.aurelia, [
      { card: CARDS.mountain, quantity: 8 },
      { card: CARDS.forest, quantity: 8 },
      { card: CARDS.solRing, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 3 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 3003,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findCard = (owner: string, name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === owner && state.cards[id].card.name === name)!;

    // Put lands & trigger permanents on Alice's board
    for (const id of [
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Forest').slice(0, 3),
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Swamp').slice(0, 4),
      ...Object.keys(state.cards).filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Island').slice(0, 2),
      findCard('p1', 'Own ETB Cleric'),
      findCard('p1', 'Opp Draw Watcher'),
      findCard('p1', 'Opp Turn Beacon'),
      findCard('p1', 'Artificer Scribe'),
      findCard('p1', 'Spell Taxer'),
    ]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // 1. Own ETB Cleric: Alice casts Grizzly Bears -> +1 life, NO artifact cast trigger, NO opp noncreature trigger!
    const p1BearId = findCard('p1', 'Grizzly Bears');
    const p1HandBeforeBear = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1BearId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: p1BearId });
    // Stack should ONLY contain Grizzly Bears (neither Artificer Scribe nor Spell Taxer triggered!)
    expect(state.stack.length).toBe(1);
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.players[0].life).toBe(41);
    expect(state.zones.hands.p1.length).toBe(p1HandBeforeBear);

    // 2. Artificer Scribe + Opp Draw Watcher: Alice casts Sol Ring -> Artificer Scribe draws 1, Opp Draw Watcher does NOT infinite-loop on Alice's own draw!
    const p1SolId = findCard('p1', 'Sol Ring');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1SolId, toZone: 'hand' });
    const handBeforeSol = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: p1SolId });
    expect(state.stack.some((s) => s.cardName === 'Artificer Scribe')).toBe(true);
    expect(state.stack.some((s) => s.cardName === 'Spell Taxer')).toBe(false);
    while (state.stack.length > 0) state = passAllPriority(state);
    // Cast Sol Ring (-1), drew exactly 1 from Artificer Scribe (+1), zero self-draw triggers from Opp Draw Watcher!
    expect(state.zones.hands.p1.length).toBe(handBeforeSol);

    // 3. Opp Turn Beacon does NOT trigger on Alice's Turn 1 end step, DOES trigger on Bob's Turn 2 upkeep (+1) and Bob's draw triggers Opp Draw Watcher (+1 card)!
    const handBeforeT2 = state.zones.hands.p1.length;
    state = advanceToStep(state, 'precombat_main', 2);
    // Alice's end step gave 0; Bob's upkeep gave +1 (41 -> 42); Bob's draw triggered Opp Draw Watcher (+1 card)!
    expect(state.players[0].life).toBe(42);
    expect(state.zones.hands.p1.length).toBe(handBeforeT2 + 1);

    // 4. On Bob's turn: Bob casts Grizzly Bears -> Own ETB Cleric does NOT trigger (Bob's creature!), Spell Taxer does NOT trigger!
    for (const id of Object.keys(state.cards)
      .filter((i) => state.cards[i].ownerId === 'p2' && state.cards[i].card.name === 'Forest')
      .slice(0, 4)) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: id, toZone: 'battlefield' });
    }
    const p2BearId = findCard('p2', 'Grizzly Bears');
    const p2SolId = findCard('p2', 'Sol Ring');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2BearId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2BearId });
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.players[0].life).toBe(42); // Own ETB Cleric did NOT trigger on Bob's creature!

    // Bob casts Sol Ring -> Spell Taxer DOES trigger (Alice draws 1), Artificer Scribe does NOT!
    const handBeforeBobSol = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2SolId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2SolId });
    expect(state.stack.some((s) => s.cardName === 'Spell Taxer')).toBe(true);
    expect(state.stack.some((s) => s.cardName === 'Artificer Scribe')).toBe(false);
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeBobSol + 1);

    // Advance to Turn 3 Alice's precombat_main -> Bob's Turn 2 end step fired Opp Turn Beacon (+2 life -> 44)
    state = advanceToStep(state, 'precombat_main', 3);
    expect(state.players[0].life).toBe(44);

    // 5. Blood Artist & Zulaport Cutthroat (staplesExtra) + self-dies exclusion!
    const baId = findCard('p1', 'Blood Artist');
    const zulaId = findCard('p1', 'Zulaport Cutthroat');
    const oppDiesId = findCard('p1', 'Opp Dies Watcher');
    const otherOwnDiesId = findCard('p1', 'Other Own Dies Watcher');
    for (const id of [baId, zulaId, oppDiesId, otherOwnDiesId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    const murders = Object.keys(state.cards).filter(
      (i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Murder'
    );

    // Kill Bob's Bear -> Blood Artist triggers (Bob -1, Alice +1), Opp Dies Watcher triggers (+1 card), Zulaport & Other Own Dies do NOT!
    const aliceLifeBeforeBobDie = state.players[0].life;
    const bobLifeBeforeBobDie = state.players[1].life;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: murders[0], toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murders[0],
      targets: [{ type: 'card', instanceId: p2BearId }],
    });
    const aliceHandAfterBobCast = state.zones.hands.p1.length;
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.players[0].life).toBe(aliceLifeBeforeBobDie + 1);
    expect(state.players[1].life).toBe(bobLifeBeforeBobDie - 1);
    expect(state.zones.hands.p1.length).toBe(aliceHandAfterBobCast + 1);

    // Kill Alice's own Bear -> Blood Artist (+1/-1), Zulaport (+1/-1), Other Own Dies (+1 card), Opp Dies Watcher does NOT!
    const aliceLifeBeforeOwnDie = state.players[0].life;
    const bobLifeBeforeOwnDie = state.players[1].life;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: murders[1], toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murders[1],
      targets: [{ type: 'card', instanceId: p1BearId }],
    });
    const aliceHandAfterOwnCast = state.zones.hands.p1.length;
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.players[0].life).toBe(aliceLifeBeforeOwnDie + 2);
    expect(state.players[1].life).toBe(bobLifeBeforeOwnDie - 2);
    expect(state.zones.hands.p1.length).toBe(aliceHandAfterOwnCast + 1);

    // Self-dies exclusion: remove Blood Artist & Zulaport, then kill Opp Dies Watcher & Other Own Dies Watcher themselves -> NEITHER triggers its own draw!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: baId, toZone: 'exile' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: zulaId, toZone: 'exile' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: otherOwnDiesId, toZone: 'exile' });

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: murders[2], toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murders[2],
      targets: [{ type: 'card', instanceId: oppDiesId }],
    });
    const handAfterSelfCast1 = state.zones.hands.p1.length;
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.zones.hands.p1.length).toBe(handAfterSelfCast1);

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: otherOwnDiesId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: murders[3], toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: murders[3],
      targets: [{ type: 'card', instanceId: otherOwnDiesId }],
    });
    const handAfterSelfCast2 = state.zones.hands.p1.length;
    while (state.stack.length > 0) state = passAllPriority(state);
    expect(state.zones.hands.p1.length).toBe(handAfterSelfCast2);
  });

  it('enforces #68 #4-#7 (Urborg/Yavimaya/phased Chromatic Lantern, PW any-target & phased PW attack, Modal validation & targeting, CR 119.4 Platinum Emperion & replacement routing)', () => {
    const urborg = makeCard({
      name: 'Urborg, Tomb of Yawgmoth',
      typeLine: 'Legendary Land',
      oracleText: 'Each land is a Swamp in addition to its other land types.',
    });
    const yavimaya = makeCard({
      name: 'Yavimaya, Cradle of Growth',
      typeLine: 'Legendary Land',
      oracleText: 'Each land is a Forest in addition to its other land types.',
    });
    const chromaticLantern = makeCard({
      name: 'Chromatic Lantern',
      manaCost: '{3}',
      cmc: 3,
      typeLine: 'Artifact',
      oracleText:
        'Lands you control have "{T}: Add one mana of any color."\n{T}: Add one mana of any color.',
    });
    const lightningBolt = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const jace = makeCard({
      name: 'Jace Beleren',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '3',
      oracleText: '+2: Each player draws a card.\n-1: Target player draws a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const chandra = makeCard({
      name: 'Chandra, Torch of Defiance',
      manaCost: '{2}{R}{R}',
      cmc: 4,
      typeLine: 'Legendary Planeswalker — Chandra',
      loyalty: '4',
      oracleText: '+1: Add {R}{R}.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const abrade = makeCard({
      name: 'Abrade',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const commandModal = makeCard({
      name: 'Test Command',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Choose two —\n• Draw a card.\n• You gain 2 life.\n• Scry 2.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const platinumEmperion = makeCard({
      name: 'Platinum Emperion',
      manaCost: '{8}',
      cmc: 8,
      typeLine: 'Artifact Creature — Golem',
      oracleText: "Your life total can't change.",
      power: '8',
      toughness: '8',
    });
    const payLifeDrawer = makeCard({
      name: 'Blood Bargainer',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Pay 2 life: Draw a card.',
      colors: ['B'],
      colorIdentity: ['B'],
    });
    const ancientTomb = makeCard({
      name: 'Ancient Tomb',
      typeLine: 'Land',
      oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
      producedMana: ['C'],
    });
    const doublingSeason = makeCard({
      name: 'Doubling Season',
      manaCost: '{4}{G}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText:
        'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const exploration = makeCard({
      name: 'Exploration',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment',
      oracleText: 'You may play an additional land on each of your turns.',
      colors: ['G'],
      colorIdentity: ['G'],
    });

    const p1Deck = makeSimpleDeck('HiFixP1', CARDS.aesi, [
      { card: CARDS.plains, quantity: 4 },
      { card: CARDS.island, quantity: 4 },
      { card: CARDS.mountain, quantity: 4 },
      { card: CARDS.forest, quantity: 4 },
      { card: urborg, quantity: 1 },
      { card: yavimaya, quantity: 1 },
      { card: chromaticLantern, quantity: 1 },
      { card: lightningBolt, quantity: 1 },
      { card: abrade, quantity: 1 },
      { card: commandModal, quantity: 1 },
      { card: platinumEmperion, quantity: 1 },
      { card: payLifeDrawer, quantity: 1 },
      { card: ancientTomb, quantity: 1 },
      { card: doublingSeason, quantity: 1 },
      { card: exploration, quantity: 1 },
      { card: CARDS.swordsToPlowshares, quantity: 1 },
      { card: CARDS.beastWithin, quantity: 1 },
      { card: CARDS.smotheringTithe, quantity: 1 },
      { card: CARDS.serraAngel, quantity: 2 },
    ]);
    const p2Deck = makeSimpleDeck('HiFixP2', CARDS.aurelia, [
      { card: CARDS.island, quantity: 6 },
      { card: CARDS.mountain, quantity: 6 },
      { card: jace, quantity: 1 },
      { card: chandra, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 2 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 4004,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findCard = (owner: string, name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === owner && state.cards[id].card.name === name)!;

    // 1. #4: Urborg makes Plains tap for {B}; Yavimaya makes Island tap for {G}; phased-out Chromatic Lantern stops fixing!
    const plainsId = findCard('p1', 'Plains');
    const islandId = findCard('p1', 'Island');
    const urborgId = findCard('p1', 'Urborg, Tomb of Yawgmoth');
    const yavimayaId = findCard('p1', 'Yavimaya, Cradle of Growth');
    const lanternId = findCard('p1', 'Chromatic Lantern');
    for (const id of [plainsId, islandId, urborgId, yavimayaId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: plainsId, color: 'B' });
    expect(state.players[0].manaPool.B).toBe(1);
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: islandId, color: 'G' });
    expect(state.players[0].manaPool.G).toBe(1);

    // Remove Urborg/Yavimaya, put Chromatic Lantern on board, phase ONLY Chromatic Lantern out -> Plains cannot tap for {U}
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: urborgId, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: yavimayaId, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: lanternId, toZone: 'battlefield' });
    state.cards[lanternId].counters['__phased_out'] = 1;
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    const uBefore = state.players[0].manaPool.U;
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: plainsId, color: 'U' });
    expect(state.players[0].manaPool.U).toBe(uBefore);
    expect(state.players[0].manaPool.W).toBeGreaterThanOrEqual(1);
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: lanternId, toZone: 'exile' });

    // 2. #5: Lightning Bolt legally targets Bob's Jace Beleren (3 loyalty) -> kills Jace via 0-loyalty SBA!
    const mtns = Object.keys(state.cards)
      .filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Mountain')
      .slice(0, 3);
    const forests = Object.keys(state.cards)
      .filter((i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Forest')
      .slice(0, 3);
    for (const id of [...mtns, ...forests]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    const jaceId = findCard('p2', 'Jace Beleren');
    const boltId = findCard('p1', 'Lightning Bolt');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: jaceId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: boltId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: jaceId }],
    });
    state = passAllPriority(state);
    expect(state.zones.graveyards.p2).toContain(jaceId);

    // 3. #6: Modal RESOLVE_CHOICE rejects wrong count (0 or 2 on Choose one) & opens targeting choice for targeted mode!
    const abradeId = findCard('p1', 'Abrade');
    const bobBearId = findCard('p2', 'Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bobBearId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: abradeId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: abradeId });
    expect(state.pendingChoice?.kind).toBe('modal');
    // 0 modes rejected
    expect(applyAction(state, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: state.pendingChoice!.id, selectedIds: [] }).ok).toBe(false);
    // 2 modes rejected on "Choose one —"
    expect(
      applyAction(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice!.id,
        selectedIds: ['mode_0', 'mode_1'],
      }).ok
    ).toBe(false);
    // Choosing mode_0 ("Abrade deals 3 damage to target creature.") transitions to targeting PendingChoice!
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: ['mode_0'],
    });
    expect(state.pendingChoice?.kind).toBe('targeting');
    const bearOpt = state.pendingChoice!.options.find((o) => o.instanceId === bobBearId)!;
    expect(bearOpt).toBeTruthy();
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: [bearOpt.id],
    });
    state = passAllPriority(state);
    expect(state.zones.graveyards.p2).toContain(bobBearId);

    // Duplicate modes rejected on "Choose two —"
    const cmdModalId = findCard('p1', 'Test Command');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmdModalId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdModalId });
    expect(state.pendingChoice?.kind).toBe('modal');
    expect(
      applyAction(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice!.id,
        selectedIds: ['mode_0', 'mode_0'],
      }).ok
    ).toBe(false);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: ['mode_0', 'mode_1'],
    });
    state = passAllPriority(state);

    // 4. #7: Platinum Emperion enforces CR 119.4 (blocks Pay 2 life activation!) + blocks Ancient Tomb & Swords life changes!
    const empId = findCard('p1', 'Platinum Emperion');
    const bargainerId = findCard('p1', 'Blood Bargainer');
    const tombId = findCard('p1', 'Ancient Tomb');
    const angelId = findCard('p1', 'Serra Angel');
    const swordsId = findCard('p1', 'Swords to Plowshares');
    for (const id of [empId, bargainerId, tombId, angelId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    const lifeWithEmp = state.players[0].life;
    // CR 119.4: Cannot pay 2 life while life total can't change!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).not.toContain(bargainerId);
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: bargainerId }).ok).toBe(false);
    // Ancient Tomb adds {C}{C} but Platinum Emperion prevents life loss!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId });
    expect(state.players[0].manaPool.C).toBe(2);
    expect(state.players[0].life).toBe(lifeWithEmp);
    // Swords to Plowshares exiles Serra Angel, but Platinum Emperion prevents life gain!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swordsId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swordsId,
      targets: [{ type: 'card', instanceId: angelId }],
    });
    state = passAllPriority(state);
    expect(state.zones.exile).toContain(angelId);
    expect(state.players[0].life).toBe(lifeWithEmp);

    // 5. #7: Doubling Season doubles Beast Within (2 Beast tokens) & Smothering Tithe (2 Treasure tokens)!
    const dsId = findCard('p1', 'Doubling Season');
    const titheId = findCard('p1', 'Smothering Tithe');
    const bwId = findCard('p1', 'Beast Within');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dsId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: titheId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bwId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: bwId,
      targets: [{ type: 'card', instanceId: bargainerId }],
    });
    state = passAllPriority(state);
    expect(
      state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Beast').length
    ).toBe(2);

    // 6. #5 phased-out Planeswalker attack rejection (CR 702.26b) & Low #2 phased-out Exploration check
    const chandraId = findCard('p2', 'Chandra, Torch of Defiance');
    const attackerId = Object.keys(state.cards).find(
      (i) => state.cards[i].ownerId === 'p1' && state.cards[i].card.name === 'Serra Angel' && i !== angelId
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: chandraId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: attackerId, toZone: 'battlefield' });
    state.cards[attackerId].summoningSick = false;
    phaseOutPlayerBoard(state, 'p2');
    state = advanceToStep(state, 'declare_attackers', 1);
    expect(
      applyAction(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId, defendingPlayerId: 'p2', defendingPlaneswalkerId: chandraId }],
      }).ok
    ).toBe(false);

    // Low #1 & #2: counters['__switch_pt'] switches P/T via Layer 7d, counters['__phased_out'] excludes creature from board power & stops Exploration extra land drop!
    const explId = findCard('p1', 'Exploration');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: explId, toZone: 'battlefield' });
    state.cards[explId].counters['__phased_out'] = 1;
    state = advanceToStep(state, 'precombat_main', 2);
    expect(
      state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Treasure').length
    ).toBe(2);
    // Low #1: __switch_pt switches 4/4 Serra Angel with +0/+2 temp mod -> 6/4; __phased_out drops it from getPlayerBoardPower!
    const powerBeforePhase = getPlayerBoardPower(state, 'p1');
    state.cards[attackerId].tempToughnessMod = 2;
    state.cards[attackerId].counters['__switch_pt'] = 1;
    expect(getEffectivePowerToughness(state, attackerId)?.power).toBe(6);
    expect(getEffectivePowerToughness(state, attackerId)?.toughness).toBe(4);
    state.cards[attackerId].counters['__phased_out'] = 1;
    expect(getPlayerBoardPower(state, 'p1')).toBe(powerBeforePhase - 4);
    delete state.cards[attackerId].counters['__phased_out'];
    // Low #2: On Turn 3, Exploration phased out via counters['__phased_out'] stays phased out -> Alice gets only 1 land drop (NOT 2)!
    state = advanceToStep(state, 'precombat_main', 3);
    expect(state.players[0].landPlaysRemaining).toBe(1);
  });
});
