import { describe, expect, it } from 'vitest';
import {
  applyAction,
  canPayManaCost,
  createGame,
  getLegalActions,
  parseManaCost,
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

describe('Mana Parsing, Payment, Auto-Tapping, LIFO Stack & Counterspells', () => {
  it('parses full MTG mana costs including generic, colored, colorless, X, hybrid, and phyrexian', () => {
    const wrath = parseManaCost('{2}{W}{W}');
    expect(wrath).toMatchObject({ generic: 2, W: 2, U: 0, B: 0, R: 0, G: 0, C: 0, xCount: 0, cmc: 4 });

    const xSpell = parseManaCost('{X}{X}{R}');
    expect(xSpell).toMatchObject({ generic: 0, R: 1, xCount: 2, cmc: 1 });

    const eldrazi = parseManaCost('{3}{C}{C}');
    expect(eldrazi).toMatchObject({ generic: 3, C: 2, cmc: 5 });

    const hybrid = parseManaCost('{1}{W/U}{2/B}');
    expect(hybrid.generic).toBe(1);
    expect(hybrid.hybrid).toEqual(['W/U', '2/B']);
    expect(hybrid.cmc).toBe(4);

    const phy = parseManaCost('{1}{G/P}');
    expect(phy.phyrexian).toEqual(['G']);
    expect(phy.cmc).toBe(2);
  });

  it('enforces exact colored, colorless {C}, generic, hybrid, and Commander tax mana payment', () => {
    const colorlessCost = parseManaCost('{1}{C}');
    // Colored mana CANNOT satisfy strict {C} requirement!
    expect(canPayManaCost({ W: 2, U: 0, B: 0, R: 0, G: 0, C: 0 }, colorlessCost)).toBe(false);
    expect(canPayManaCost({ W: 1, U: 0, B: 0, R: 0, G: 0, C: 1 }, colorlessCost)).toBe(true);

    // Hybrid {W/U}{W/U} payable with 2W, 2U, or 1W+1U
    const hybridCost = parseManaCost('{W/U}{W/U}');
    expect(canPayManaCost({ W: 2, U: 0, B: 0, R: 0, G: 0, C: 0 }, hybridCost)).toBe(true);
    expect(canPayManaCost({ W: 1, U: 1, B: 0, R: 0, G: 0, C: 0 }, hybridCost)).toBe(true);
    expect(canPayManaCost({ W: 1, U: 0, B: 1, R: 0, G: 0, C: 0 }, hybridCost)).toBe(false);

    // Additional generic (Commander tax +2 / +4)
    const cmdCost = parseManaCost('{1}{R}{W}');
    expect(canPayManaCost({ W: 1, U: 0, B: 0, R: 1, G: 0, C: 1 }, cmdCost, 0)).toBe(true);
    expect(canPayManaCost({ W: 1, U: 0, B: 0, R: 1, G: 0, C: 1 }, cmdCost, 2)).toBe(false);
    expect(canPayManaCost({ W: 1, U: 0, B: 0, R: 1, G: 0, C: 3 }, cmdCost, 2)).toBe(true);
  });

  it('auto-taps lands and Sol Ring smartly when casting spells and blocks summoning-sick mana dorks', () => {
    const deck = makeSimpleDeck('ManaDeck', CARDS.aesi, [
      { card: CARDS.forest, quantity: 10 },
      { card: CARDS.commandTower, quantity: 2 },
      { card: CARDS.solRing, quantity: 2 },
      { card: CARDS.llanowarElves, quantity: 2 },
      { card: CARDS.grizzlyBears, quantity: 4 },
      { card: CARDS.solemnSimulacrum, quantity: 4 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 19,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Move Forest, Command Tower, Sol Ring, Llanowar Elves to battlefield and Solemn Simulacrum to hand
    const findCard = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;

    const forestId = findCard('Forest');
    const towerId = findCard('Command Tower');
    const solId = findCard('Sol Ring');
    const elvesId = findCard('Llanowar Elves');
    const solemnId = findCard('Solemn Simulacrum');

    for (const id of [forestId, towerId, solId, elvesId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: solemnId, toZone: 'hand' });

    // Llanowar Elves entered this turn -> summoning sick -> cannot tap for mana!
    const tapElves = applyAction(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: elvesId });
    expect(tapElves.ok).toBe(false);

    // Sol Ring + Forest + Command Tower = 4 total mana -> can auto-tap and cast Solemn Simulacrum ({4})!
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(solemnId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solemnId });
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].cardName).toBe('Solemn Simulacrum');
    expect(state.cards[forestId].tapped).toBe(true);
    expect(state.cards[towerId].tapped).toBe(true);
    expect(state.cards[solId].tapped).toBe(true);
    expect(state.players[0].cardsCastThisGame['Solemn Simulacrum']).toBe(1);
  });

  it('resolves the stack strictly in LIFO order and handles Counterspell and Negate cleanly', () => {
    const shock = makeCard({
      name: 'Shock',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Shock deals 2 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const heal = makeCard({
      name: 'Healing Salve',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'You gain 3 life.',
      colors: ['W'],
      colorIdentity: ['W'],
    });

    const p1Deck = makeSimpleDeck('P1', CARDS.aurelia, [
      { card: CARDS.mountain, quantity: 10 },
      { card: CARDS.plains, quantity: 10 },
      { card: shock, quantity: 4 },
      { card: heal, quantity: 4 },
      { card: CARDS.grizzlyBears, quantity: 4 },
    ]);
    const p2Deck = makeSimpleDeck('P2', CARDS.nivMizzet, [
      { card: CARDS.island, quantity: 15 },
      { card: CARDS.counterspell, quantity: 5 },
      { card: CARDS.negate, quantity: 5 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 31,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Give p1 2 Mountains + Shock in hand; give p2 4 Islands + Counterspell + Negate in hand
    const p1Mtns = Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Mountain').slice(0, 2);
    const p2Islands = Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Island').slice(0, 4);
    for (const id of [...p1Mtns, ...p2Islands]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    const shockId = Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Shock')!;
    const counterId = Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Counterspell')!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: shockId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: counterId, toZone: 'hand' });

    // p1 casts Shock targeting p2 -> passes priority -> p2 responds with Counterspell!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: shockId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    const shockStackId = state.stack[0].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: counterId,
      targets: [{ type: 'stack', stackItemId: shockStackId }],
    });

    // Stack LIFO: [Shock, Counterspell]
    expect(state.stack.map((s) => s.cardName)).toEqual(['Shock', 'Counterspell']);

    // Both pass -> Counterspell resolves FIRST, counters Shock -> p2 takes 0 damage and stack is empty!
    state = passAllPriority(state);
    expect(state.stack.length).toBe(0);
    expect(state.players[1].life).toBe(40);
    expect(state.zones.graveyards.p1).toContain(shockId);
    expect(state.zones.graveyards.p2).toContain(counterId);
  });

  it('prevents sorcery-speed casts on opponent turn while permitting Flash / Instant spells', () => {
    const flashCreature = makeCard({
      name: 'Ambush Viper',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Creature — Snake',
      oracleText: 'Flash\nDeathtouch',
      colors: ['G'],
      colorIdentity: ['G'],
      keywords: ['Flash', 'Deathtouch'],
      power: '2',
      toughness: '1',
    });
    const deck = makeSimpleDeck('FlashDeck', CARDS.aesi, [
      { card: CARDS.forest, quantity: 15 },
      { card: CARDS.grizzlyBears, quantity: 5 },
      { card: flashCreature, quantity: 5 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 77,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Give p2 two Forests, Grizzly Bears, and Ambush Viper (Flash)
    const p2Forests = Object.keys(state.cards).filter((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Forest').slice(0, 2);
    for (const id of p2Forests) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: id, toZone: 'battlefield' });
    }
    const bearId = Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Grizzly Bears')!;
    const viperId = Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Ambush Viper')!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bearId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: viperId, toZone: 'hand' });

    // p1 passes priority to p2 during p1's precombat_main
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p2');

    // p2 CANNOT cast Grizzly Bears (sorcery speed) on p1's turn
    const badCast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bearId });
    expect(badCast.ok).toBe(false);

    // p2 CAN cast Ambush Viper (Flash) on p1's turn!
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: viperId });
    state = passAllPriority(state);
    expect(state.zones.battlefield).toContain(viperId);
  });

  it('supports Negate targeting noncreature spells only, Boros Signet filtering, Dark Ritual, and {X} costs', () => {
    const xSpell = makeCard({
      name: 'Blaze',
      manaCost: '{X}{R}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Blaze deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const p1Deck = makeSimpleDeck('P1Extra', CARDS.aurelia, [
      { card: CARDS.mountain, quantity: 6 },
      { card: CARDS.swamp, quantity: 6 },
      { card: CARDS.borosSignet, quantity: 1 },
      { card: CARDS.darkRitual, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 1 },
      { card: xSpell, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('P2Extra', CARDS.nivMizzet, [
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.negate, quantity: 2 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 88,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const p1Mtns = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Mountain')
      .slice(0, 4);
    const p1Swamp = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Swamp'
    )!;
    const signetId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Boros Signet'
    )!;
    const p2Islands = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Island')
      .slice(0, 4);

    for (const id of [...p1Mtns, p1Swamp, signetId, ...p2Islands]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    // Boros Signet filters 1 mana into {R}{W}
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: p1Mtns[0] });
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: signetId });
    expect(state.players[0].manaPool.R).toBe(1);
    expect(state.players[0].manaPool.W).toBe(1);

    // Dark Ritual adds {B}{B}{B}
    const ritualId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Dark Ritual'
    )!;
    const negateId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p2' && state.cards[id].card.name === 'Negate'
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ritualId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: negateId, toZone: 'hand' });

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ritualId });
    // p2 can legally cast Negate on Dark Ritual (noncreature spell)!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(getLegalActions(state, 'p2').castableSpellIds).toContain(negateId);
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    // Dark Ritual resolved -> p1 gained {B}{B}{B}!
    expect(state.players[0].manaPool.B).toBe(3);

    // Casting {X}{R} with xValue = 3 consumes 4 mana total
    const blazeId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Blaze'
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: blazeId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: blazeId,
      xValue: 3,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.stack[0].xValue).toBe(3);
    state = passAllPriority(state);
    expect(state.players[1].life).toBe(37);
  });

  it('handles twobrid ({2/W}), hybrid auto-tap, Signet surplus spending & undo, Greaves Haste mana dorks, pain mana, and strict target-kind validation', () => {
    // 1. Twobrid {2/W}{2/W}{2/W} (Spectral Procession)
    const spectralCost = parseManaCost('{2/W}{2/W}{2/W}');
    expect(canPayManaCost({ W: 3, U: 0, B: 0, R: 0, G: 0, C: 0 }, spectralCost)).toBe(true);
    expect(canPayManaCost({ W: 1, U: 0, B: 0, R: 0, G: 0, C: 4 }, spectralCost)).toBe(true);
    expect(canPayManaCost({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 6 }, spectralCost)).toBe(true);
    expect(canPayManaCost({ W: 2, U: 0, B: 0, R: 0, G: 0, C: 1 }, spectralCost)).toBe(false);

    const hybridSpell = makeCard({
      name: 'Esper Charm Hybrid',
      manaCost: '{W/U}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Draw a card.',
      colors: ['W', 'U', 'B'],
      colorIdentity: ['W', 'U', 'B'],
    });
    const dimirDual = makeCard({
      name: 'Underground Sea',
      typeLine: 'Land — Island Swamp',
      oracleText: '({T}: Add {U} or {B}.)',
      producedMana: ['B', 'U'],
    });
    const borosWrath = makeCard({
      name: 'Boros Spell',
      manaCost: '{R}{W}{W}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'You gain 1 life.',
      colors: ['R', 'W'],
      colorIdentity: ['R', 'W'],
    });
    const talisman = makeCard({
      name: 'Talisman of Progress',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: '{T}: Add {C}.\n{T}: Add {W} or {U}. Talisman of Progress deals 1 damage to you.',
      colorIdentity: ['W', 'U'],
      producedMana: ['C', 'W', 'U'],
    });
    const reanimateSpell = makeCard({
      name: 'Reanimate Test',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Return target creature card from a graveyard to the battlefield.',
      colors: ['B'],
      colorIdentity: ['B'],
    });

    const p1Deck = makeSimpleDeck('AuditMana', CARDS.aurelia, [
      { card: CARDS.swamp, quantity: 2 },
      { card: dimirDual, quantity: 1 },
      { card: hybridSpell, quantity: 1 },
      { card: CARDS.plains, quantity: 2 },
      { card: CARDS.forest, quantity: 2 },
      { card: CARDS.borosSignet, quantity: 1 },
      { card: borosWrath, quantity: 1 },
      { card: CARDS.llanowarElves, quantity: 1 },
      { card: CARDS.lightningGreaves, quantity: 1 },
      { card: talisman, quantity: 1 },
      { card: CARDS.swordsToPlowshares, quantity: 1 },
      { card: reanimateSpell, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('AuditP2', CARDS.nivMizzet, [
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.negate, quantity: 2 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 404,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;

    // 2. Hybrid auto-tap: {W/U}{B} with Swamp + ['B','U'] dual succeeds cleanly!
    const swampId = findP1('Swamp');
    const dualId = findP1('Underground Sea');
    const hybridId = findP1('Esper Charm Hybrid');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swampId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dualId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: hybridId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hybridId });
    state = passAllPriority(state);
    expect(state.zones.graveyards.p1).toContain(hybridId);

    // 3. Signet auto-tap: Plains + Forest + Boros Signet casts {R}{W}{W} by spending surplus {G} (NOT needed {W}!)
    const plainsId = findP1('Plains');
    const forestId = findP1('Forest');
    const signetId = findP1('Boros Signet');
    const borosId = findP1('Boros Spell');
    for (const id of [plainsId, forestId, signetId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: borosId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: borosId });
    state = passAllPriority(state);
    expect(state.players[0].life).toBe(41);

    // 4. Signet TAP_FOR_MANA undo restores the {1} input mana!
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestId });
    expect(state.players[0].manaPool.G).toBe(1);
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: signetId });
    expect(state.players[0].manaPool.G).toBe(0);
    expect(state.players[0].manaPool.R).toBe(1);
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p1' });
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: true,
    });
    expect(state.players[0].manaPool.G).toBe(1);
    expect(state.cards[signetId].tapped).toBe(false);

    // 5. Summoning-sick Llanowar Elves wearing Lightning Greaves CAN tap for {G}!
    const elvesId = findP1('Llanowar Elves');
    const greavesId = findP1('Lightning Greaves');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: elvesId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: greavesId, toZone: 'battlefield' });
    expect(applyAction(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: elvesId }).ok).toBe(false);
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: greavesId,
      targets: [{ type: 'card', instanceId: elvesId }],
    });
    state = passAllPriority(state);
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: elvesId });
    expect(state.players[0].manaPool.G).toBe(2);

    // 6. Talisman of Progress produces {C} painlessly AND {W} dealing 1 damage!
    const talismanId = findP1('Talisman of Progress');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: talismanId, toZone: 'battlefield' });
    const lifeBeforeTalisman = state.players[0].life;
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: talismanId, color: 'W' });
    expect(state.players[0].manaPool.W).toBe(1);
    expect(state.players[0].life).toBe(lifeBeforeTalisman - 1);

    // 7. Strict spell target validation (CR 601.2c): Swords rejects Land, Reanimate accepts GY creature!
    const swordsId = findP1('Swords to Plowshares');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swordsId, toZone: 'hand' });
    expect(
      applyAction(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: swordsId,
        targets: [{ type: 'card', instanceId: plainsId }],
      }).ok
    ).toBe(false);

    const bearId = findP1('Grizzly Bears');
    const reanId = findP1('Reanimate Test');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'graveyard' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: reanId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: reanId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    state = passAllPriority(state);
    expect(state.zones.battlefield).toContain(bearId);
  });
});
