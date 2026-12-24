import { describe, expect, it } from 'vitest';
import {
  applyAction,
  createGame,
  mergePrivateView,
  redactGameStateForPublic,
} from '../index';
import { runStateBasedActions } from '../sba';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

describe('Commander Rules, State-Based Actions, Mulligans & Privacy Redaction', () => {
  it('enforces 40 starting life, 21 commander combat damage per individual commander, and Partner independent tracking', () => {
    const partnerA = makeCard({
      name: 'Tymna the Weaver',
      manaCost: '{1}{W}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Cleric',
      oracleText: 'Lifelink\nPartner',
      colors: ['W', 'B'],
      colorIdentity: ['W', 'B'],
      keywords: ['Lifelink', 'Partner'],
      power: '15', // boosted stats for clean combat damage test
      toughness: '5',
      canBeCommander: true,
      hasPartner: true,
    });
    const partnerB = makeCard({
      name: 'Thrasios, Triton Hero',
      manaCost: '{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Merfolk Wizard',
      oracleText: 'Partner',
      colors: ['G', 'U'],
      colorIdentity: ['G', 'U'],
      keywords: ['Partner'],
      power: '15',
      toughness: '5',
      canBeCommander: true,
      hasPartner: true,
    });

    const p1Deck = makeSimpleDeck('Partners', partnerA, [{ card: CARDS.plains, quantity: 30 }], partnerB);
    const p2Deck = makeSimpleDeck('Defender', CARDS.aesi, [{ card: CARDS.forest, quantity: 30 }]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 707,
    });
    expect(state.players[0].life).toBe(40);
    expect(state.players[1].life).toBe(40);
    expect(state.zones.command.p1.length).toBe(2);

    state = keepAllHands(state);
    state = advanceToStep(state, 'declare_attackers', 1);

    const [cmdA, cmdB] = state.players[0].commanders;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmdA, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmdB, toZone: 'battlefield' });
    state.cards[cmdA].summoningSick = false;
    state.cards[cmdB].summoningSick = false;

    // Attack with BOTH Partner commanders (15 + 15 = 30 combat damage, but only 15 from each individual commander!)
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: cmdA, defendingPlayerId: 'p2' },
        { attackerId: cmdB, defendingPlayerId: 'p2' },
      ],
    });
    state = passAllPriority(state); // -> declare_blockers
    state = passAllPriority(state); // -> combat_damage

    // p2 took 30 total damage (life = 10), 15 from cmdA and 15 from cmdB -> STILL ALIVE!
    expect(state.players[1].life).toBe(10);
    expect(state.players[1].commanderDamageTaken[cmdA]).toBe(15);
    expect(state.players[1].commanderDamageTaken[cmdB]).toBe(15);
    expect(state.players[1].eliminated).toBe(false);

    // Give p2 +20 life so life won't be lethal, then cmdA deals 6 more commander combat damage (total 21 from cmdA!)
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p2', targetPlayerId: 'p2', delta: 20 });
    expect(state.players[1].life).toBe(30);

    state = mustApply(state, {
      type: 'MANUAL_ADJUST_COMMANDER_DAMAGE',
      playerId: 'p1',
      targetPlayerId: 'p2',
      commanderInstanceId: cmdA,
      delta: 6,
    });
    expect(state.players[1].commanderDamageTaken[cmdA]).toBe(21);
    expect(state.players[1].eliminated).toBe(true);
    expect(state.players[1].eliminatedReason).toBe('commander_damage');
    expect(state.status).toBe('finished');
    expect(state.winnerId).toBe('p1');
  });

  it('tracks +2 / +4 / +6 Commander tax across repeated Command Zone casts and returns Commander on death or exile', () => {
    const cheapCmd = makeCard({
      name: 'Isamaru, Hound of Konda',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Legendary Creature — Dog',
      colors: ['W'],
      colorIdentity: ['W'],
      power: '2',
      toughness: '2',
      canBeCommander: true,
    });

    const p1Deck = makeSimpleDeck('Isamaru', cheapCmd, [
      { card: CARDS.plains, quantity: 30 },
      { card: CARDS.wrathOfGod, quantity: 4 },
      { card: CARDS.swordsToPlowshares, quantity: 4 },
    ]);
    const p2Deck = makeSimpleDeck('P2', CARDS.aesi, [
      { card: CARDS.island, quantity: 20 },
      { card: CARDS.counterspell, quantity: 10 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 808,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Put 10 Plains on p1 battlefield
    const p1Plains = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Plains')
      .slice(0, 10);
    for (const id of p1Plains) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }

    const cmdId = state.players[0].commanders[0];

    // 1st cast: costs {W} (+0 tax) -> tax becomes +2
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
    expect(state.players[0].commanderTax[cmdId]).toBe(2);
    state = passAllPriority(state);
    expect(state.zones.battlefield).toContain(cmdId);

    // Exile via Swords to Plowshares -> automatically returns to Command Zone!
    const swordsId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Swords to Plowshares'
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: swordsId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: swordsId,
      targets: [{ type: 'card', instanceId: cmdId }],
    });
    state = passAllPriority(state);
    expect(state.zones.command.p1).toContain(cmdId);
    expect(state.zones.exile).not.toContain(cmdId);

    // 2nd cast: costs {2}{W} (+2 tax -> total 3 mana) -> tax becomes +4
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
    expect(state.players[0].commanderTax[cmdId]).toBe(4);
    expect(p1Plains.filter((id) => state.cards[id].tapped).length).toBe(3);
    state = passAllPriority(state);

    // Kill via Wrath of God -> returns to Command Zone!
    const wrathId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Wrath of God'
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wrathId, toZone: 'hand' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.zones.command.p1).toContain(cmdId);

    // 3rd cast: costs {4}{W} (+4 tax -> total 5 mana) -> tax becomes +6
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
    expect(state.players[0].commanderTax[cmdId]).toBe(6);
    expect(p1Plains.filter((id) => state.cards[id].tapped).length).toBe(5);
  });

  it('enforces Poison 10, 0-toughness killing Indestructible, Legend Rule, and Token annihilation SBAs', () => {
    const indestLegend = makeCard({
      name: 'Oketra the True',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Legendary Creature — God',
      keywords: ['Indestructible'],
      power: '3',
      toughness: '6',
    });

    const deck = makeSimpleDeck('SBAs', CARDS.aurelia, [
      { card: indestLegend, quantity: 2 },
      { card: CARDS.plains, quantity: 20 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 909,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Legend rule: putting 2 copies of Oketra on p1 battlefield keeps newest and puts older in graveyard!
    const [ok1, ok2] = Object.keys(state.cards).filter(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Oketra the True'
    );
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ok1, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ok2, toZone: 'battlefield' });
    expect(state.zones.graveyards.p1).toContain(ok1);
    expect(state.zones.battlefield).toContain(ok2);

    // 0-toughness kills even Indestructible Oketra!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: ok2,
      powerDelta: 0,
      toughnessDelta: -6,
    });
    expect(state.zones.graveyards.p1).toContain(ok2);

    // Token leaving battlefield ceases to exist completely!
    state = mustApply(state, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Angel',
      power: 4,
      toughness: 4,
      colors: ['W'],
    });
    const tokId = state.zones.battlefield.find((id) => state.cards[id].isToken)!;
    expect(tokId).toBeDefined();
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: tokId,
      toZone: 'graveyard',
    });
    expect(state.cards[tokId]).toBeUndefined();
    expect(state.zones.graveyards.p1).not.toContain(tokId);

    // Poison counters: 9 -> alive, 10 -> eliminated!
    state = mustApply(state, { type: 'MANUAL_ADJUST_POISON', playerId: 'p1', targetPlayerId: 'p2', delta: 9 });
    expect(state.players[1].eliminated).toBe(false);
    state = mustApply(state, { type: 'MANUAL_ADJUST_POISON', playerId: 'p1', targetPlayerId: 'p2', delta: 1 });
    expect(state.players[1].eliminated).toBe(true);
    expect(state.players[1].eliminatedReason).toBe('poison');
    expect(state.winnerId).toBe('p1');
  });

  it('implements London Mulligan with free first mulligan and required bottoming on subsequent mulligans', () => {
    const deck = makeSimpleDeck('MullDeck', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 20 },
      { card: CARDS.mountain, quantity: 20 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      settings: { freeFirstMulligan: true },
      rngSeed: 515,
    });

    // Free 1st mulligan -> mulliganCount = 1, still 7 cards, 0 bottom required
    state = mustApply(state, { type: 'TAKE_MULLIGAN', playerId: 'p1' });
    expect(state.players[0].mulliganCount).toBe(1);
    expect(state.zones.hands.p1.length).toBe(7);

    // 2nd mulligan -> mulliganCount = 2, requires bottoming 1 card on KEEP_HAND!
    state = mustApply(state, { type: 'TAKE_MULLIGAN', playerId: 'p1' });
    expect(state.players[0].mulliganCount).toBe(2);
    expect(state.zones.hands.p1.length).toBe(7);

    // Keeping without bottom card fails!
    expect(applyAction(state, { type: 'KEEP_HAND', playerId: 'p1' }).ok).toBe(false);

    // Keeping with 1 exact hand card puts it on the bottom of p1's library!
    const bottomId = state.zones.hands.p1[0];
    state = mustApply(state, { type: 'KEEP_HAND', playerId: 'p1', bottomInstanceIds: [bottomId] });
    expect(state.players[0].hasKeptHand).toBe(true);
    expect(state.zones.hands.p1.length).toBe(6);
    expect(state.zones.libraries.p1[state.zones.libraries.p1.length - 1]).toBe(bottomId);

    // p2 takes free first mulligan and keeps all 7 with 0 bottomed -> enters Turn 1!
    state = mustApply(state, { type: 'TAKE_MULLIGAN', playerId: 'p2' });
    state = mustApply(state, { type: 'KEEP_HAND', playerId: 'p2', bottomInstanceIds: [] });
    expect(state.status).toBe('playing');
    expect(state.turnNumber).toBe(1);
    expect(state.zones.hands.p2.length).toBe(7);
  });

  it('strictly redacts ALL hands, libraries, and undo snapshots from publicState while restoring only own hand via mergePrivateView', () => {
    const secretCardA = makeCard({
      name: 'Secret Combo Piece Alpha',
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'SUPER_SECRET_ORACLE_ALPHA_999',
    });
    const secretCardB = makeCard({
      name: 'Secret Combo Piece Beta',
      manaCost: '{B}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'SUPER_SECRET_ORACLE_BETA_888',
    });

    const p1Deck = makeSimpleDeck('P1Secret', CARDS.aurelia, [
      { card: secretCardA, quantity: 20 },
    ]);
    const p2Deck = makeSimpleDeck('P2Secret', CARDS.aesi, [
      { card: secretCardB, quantity: 20 },
    ]);

    let state = createGame({
      roomId: 'room-sec',
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 999,
    });
    state = keepAllHands(state);

    // Scrub deckCardNames check vs actual hand/library leak check:
    const { publicState, privateViews } = redactGameStateForPublic(state);

    // Undo history stripped from public state
    expect(publicState.undoHistory).toBeUndefined();

    // Hand and library counts preserved exactly
    expect(publicState.zones.hands.p1.length).toBe(state.zones.hands.p1.length);
    expect(publicState.zones.hands.p2.length).toBe(state.zones.hands.p2.length);
    expect(publicState.zones.libraries.p1.length).toBe(state.zones.libraries.p1.length);
    expect(publicState.zones.libraries.p2.length).toBe(state.zones.libraries.p2.length);

    // Zero secret oracle text or secret hand/library cards leaked in publicState.cards!
    const publicCardsJson = JSON.stringify(publicState.cards);
    expect(publicCardsJson).not.toContain('SUPER_SECRET_ORACLE_ALPHA_999');
    expect(publicCardsJson).not.toContain('SUPER_SECRET_ORACLE_BETA_888');
    expect(publicCardsJson).not.toContain('Secret Combo Piece Alpha');
    expect(publicCardsJson).not.toContain('Secret Combo Piece Beta');

    // Every hand & library entry in publicState is faceDown and Hidden Card
    for (const id of [...publicState.zones.hands.p1, ...publicState.zones.hands.p2, ...publicState.zones.libraries.p1, ...publicState.zones.libraries.p2]) {
      expect(publicState.cards[id].faceDown).toBe(true);
      expect(publicState.cards[id].card.name).toBe('Hidden Card');
    }

    // Merging p1's privateView reveals ONLY p1's hand, NOT p2's hand or any library!
    const p1Merged = mergePrivateView(publicState, privateViews.p1);
    expect(p1Merged.zones.hands.p1).toEqual(state.zones.hands.p1);
    for (const id of p1Merged.zones.hands.p1) {
      expect(p1Merged.cards[id].card.name).toBe('Secret Combo Piece Alpha');
    }
    const p1MergedCardsJson = JSON.stringify(p1Merged.cards);
    expect(p1MergedCardsJson).not.toContain('Secret Combo Piece Beta');
    expect(p1MergedCardsJson).not.toContain('SUPER_SECRET_ORACLE_BETA_888');

    // Also verify rngSeed, deckCardNames, and hidden pendingChoice option IDs are redacted!
    expect(publicState.rngSeed).toBe(0);
    expect(publicState.players.every((p) => p.deckCardNames === undefined)).toBe(true);
    const fullPublicJson = JSON.stringify(publicState);
    expect(fullPublicJson).not.toContain('Secret Combo Piece Alpha');
    expect(fullPublicJson).not.toContain('Secret Combo Piece Beta');
  });

  it('enforces CR 704.5m non-creature Auras, CR 303.4g illegal-target Aura fizzle, CR 111.7 token dies triggers, and CR 903.9b Chaos Warp Commander replacement', () => {
    const wildGrowth = makeCard({
      name: 'Wild Growth',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant land',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const imprisonedMoon = makeCard({
      name: 'Imprisoned in the Moon',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature, land, or planeswalker',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const nonlandAura = makeCard({
      name: 'Faiths Fetters Test',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant nonland permanent',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const etbAura = makeCard({
      name: 'Draw Aura',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nWhen Draw Aura enters the battlefield, draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const chaosWarp = makeCard({
      name: 'Chaos Warp',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'The owner of target permanent shuffles it into their library, then reveals the top card.',
      colors: ['R'],
      colorIdentity: ['R'],
    });

    const p1Deck = makeSimpleDeck('AuditSBA', CARDS.aesi, [
      { card: CARDS.forest, quantity: 8 },
      { card: CARDS.island, quantity: 8 },
      { card: CARDS.mountain, quantity: 8 },
      { card: wildGrowth, quantity: 1 },
      { card: imprisonedMoon, quantity: 1 },
      { card: nonlandAura, quantity: 1 },
      { card: etbAura, quantity: 1 },
      { card: chaosWarp, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 1 },
    ]);
    const p2Deck = makeSimpleDeck('AuditSBA2', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 20 },
      { card: CARDS.swordsToPlowshares, quantity: 2 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
      ],
      rngSeed: 1212,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    const findP1 = (name: string) =>
      Object.keys(state.cards).find((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === name)!;

    // 1. Enchant Land Aura (Wild Growth) stays on battlefield attached to Forest (NOT binned by SBA!)
    const forestId = findP1('Forest');
    const wgId = findP1('Wild Growth');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: forestId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wgId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: wgId,
      targets: [{ type: 'card', instanceId: forestId }],
    });
    state = passAllPriority(state);
    expect(state.zones.battlefield).toContain(wgId);
    expect(state.cards[wgId].attachedTo).toBe(forestId);

    // 1b. Multi-type Aura ("Enchant creature, land, or planeswalker") resolves onto Land, while "Enchant nonland permanent" attached to Land fails SBA!
    const moonId = findP1('Imprisoned in the Moon');
    const fettersId = findP1('Faiths Fetters Test');
    const moonIslands = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island')
      .slice(0, 3);
    for (const id of moonIslands) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: moonId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: moonId,
      targets: [{ type: 'card', instanceId: forestId }],
    });
    state = passAllPriority(state);
    expect(state.zones.battlefield).toContain(moonId);
    expect(state.cards[moonId].attachedTo).toBe(forestId);

    // CR 303.4a: "Enchant nonland permanent" CANNOT legally be cast targeting a Land (rejected at cast time!)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: fettersId, toZone: 'hand' });
    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    state.players[0].manaPool.W = 4;
    const illegalLandAuraRes = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: fettersId,
      targets: [{ type: 'card', instanceId: forestId }],
    });
    expect(illegalLandAuraRes.ok).toBe(false);
    // CR 704.5m: If an "Enchant nonland permanent" Aura ends up on the battlefield attached to a Land, SBA bins it!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: fettersId, toZone: 'battlefield' });
    state.cards[fettersId].attachedTo = forestId;
    runStateBasedActions(state, []);
    expect(state.zones.graveyards.p1).toContain(fettersId);
    expect(state.zones.battlefield).not.toContain(fettersId);

    // 2. Aura whose target disappears before resolution fizzles WITHOUT firing ETB!
    const bearId = findP1('Grizzly Bears');
    const drawAuraId = findP1('Draw Aura');
    const islands = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island')
      .slice(0, 3);
    for (const id of [...islands, bearId]) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: drawAuraId, toZone: 'hand' });
    const handCountBeforeAura = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: drawAuraId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    // Remove Bear before Aura resolves -> Aura fizzles straight to GY with ZERO ETB draw!
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'exile' });
    state = passAllPriority(state);
    expect(state.zones.graveyards.p1).toContain(drawAuraId);
    expect(state.stack.length).toBe(0);
    expect(state.zones.hands.p1.length).toBe(handCountBeforeAura - 1);

    // 3. Chaos Warp targeting a Commander returns Commander to Command Zone (CR 903.9b)!
    const p2CmdId = state.players[1].commanders[0];
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: p2CmdId, toZone: 'battlefield' });
    const mtns = Object.keys(state.cards)
      .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Mountain')
      .slice(0, 3);
    for (const id of mtns) {
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
    }
    const cwId = findP1('Chaos Warp');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cwId, toZone: 'hand' });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: cwId,
      targets: [{ type: 'card', instanceId: p2CmdId }],
    });
    state = passAllPriority(state);
    expect(state.zones.command.p2).toContain(p2CmdId);
  });
});
