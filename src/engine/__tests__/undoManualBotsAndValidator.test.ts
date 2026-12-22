import { describe, expect, it } from 'vitest';
import {
  applyAction,
  buildMatchRecordFromGame,
  createGame,
  getEffectivePowerToughness,
  runBotLoop,
  validateDeck,
} from '../index';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeFull100CardDeck,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

describe('Host-Approved Undo, Tabletop Assist, Deck Validator, Match Record & 4-Player AI Bot Simulation', () => {
  it('supports host-approved Undo rollback with deny/approve paths and strictly monotonic actionSequence', () => {
    const deck = makeSimpleDeck('UndoDeck', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 20 },
      { card: CARDS.mountain, quantity: 10 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Host Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      settings: { allowUndo: true },
      rngSeed: 606,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // p1 plays a land and adjusts life by -10
    const landId = state.zones.hands.p1.find((id) => state.cards[id].card.typeLine.includes('Land'))!;
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: landId });
    const seqAfterLand = state.actionSequence;

    state = mustApply(state, {
      type: 'MANUAL_ADJUST_LIFE',
      playerId: 'p2',
      targetPlayerId: 'p2',
      delta: -10,
    });
    expect(state.players[1].life).toBe(30);

    // Bob requests undo -> pendingChoice assigned to Host (p1)
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p2', reason: 'Misclick' });
    expect(state.pendingChoice?.kind).toBe('undo_approval');
    expect(state.pendingChoice?.playerId).toBe('p1');

    // Non-host Bob CANNOT self-approve undo (strict authorization!)
    expect(
      applyAction(state, {
        type: 'RESPOND_UNDO',
        playerId: 'p2',
        choiceId: state.pendingChoice!.id,
        approved: true,
      }).ok
    ).toBe(false);

    // Cannot clobber active pendingChoice with another REQUEST_UNDO
    expect(applyAction(state, { type: 'REQUEST_UNDO', playerId: 'p1' }).ok).toBe(false);

    // Host denies -> life stays 30
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: false,
    });
    expect(state.pendingChoice).toBeNull();
    expect(state.players[1].life).toBe(30);

    // Bob requests undo again -> Host approves -> life restored to 40 and actionSequence strictly increased!
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p2' });
    const seqBeforeApprove = state.actionSequence;
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: true,
    });
    expect(state.players[1].life).toBe(40);
    expect(state.zones.battlefield).toContain(landId);
    expect(state.actionSequence).toBeGreaterThan(seqBeforeApprove);
    expect(state.actionSequence).toBeGreaterThan(seqAfterLand);
  });

  it('executes all Tabletop Assist manual actions cleanly (mill, counters, P/T, custom groups, stack override, shuffle)', () => {
    const deck = makeSimpleDeck('ManualAll', CARDS.aurelia, [
      { card: CARDS.plains, quantity: 20 },
      { card: CARDS.grizzlyBears, quantity: 10 },
    ]);

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck },
      ],
      rngSeed: 777,
    });
    state = keepAllHands(state);
    state = advanceToStep(state, 'precombat_main', 1);

    // Mill 3 cards
    const libBefore = state.zones.libraries.p1.length;
    state = mustApply(state, { type: 'MANUAL_MILL', playerId: 'p1', count: 3 });
    expect(state.zones.libraries.p1.length).toBe(libBefore - 3);
    expect(state.zones.graveyards.p1.length).toBe(3);

    // Create token, tap it, add +1/+1 counters, assign custom group, untap all
    state = mustApply(state, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Soldier',
      power: 1,
      toughness: 1,
      colors: ['W'],
      count: 2,
    });
    const tokens = state.zones.battlefield.filter((id) => state.cards[id].isToken);
    expect(tokens.length).toBe(2);

    state = mustApply(state, { type: 'MANUAL_TOGGLE_TAP', playerId: 'p1', instanceId: tokens[0] });
    expect(state.cards[tokens[0]].tapped).toBe(true);

    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: tokens[0],
      counterType: '+1/+1',
      delta: 2,
    });
    expect(getEffectivePowerToughness(state, tokens[0])?.power).toBe(3);

    state = mustApply(state, {
      type: 'SET_CUSTOM_GROUP',
      playerId: 'p1',
      instanceId: tokens[0],
      customGroup: 'Combo Tokens',
    });
    expect(state.cards[tokens[0]].customGroup).toBe('Combo Tokens');

    state = mustApply(state, { type: 'UNTAP_ALL', playerId: 'p1' });
    expect(state.cards[tokens[0]].tapped).toBe(false);

    // Shuffle library & Chat
    state = mustApply(state, { type: 'MANUAL_SHUFFLE_LIBRARY', playerId: 'p1' });
    state = mustApply(state, { type: 'SEND_CHAT', playerId: 'p1', message: 'Good game!' });
    expect(state.log.some((l) => l.category === 'chat' && l.message.includes('Good game!'))).toBe(true);

    // Concede -> builds accurate MatchRecord
    state = mustApply(state, { type: 'CONCEDE', playerId: 'p2' });
    expect(state.status).toBe('finished');
    expect(state.winnerId).toBe('p1');

    const matchRecord = buildMatchRecordFromGame(state, 'u1', 'Friday Pod');
    expect(matchRecord.winnerUid).toBe('u1');
    expect(matchRecord.winnerName).toBe('Alice');
    expect(matchRecord.playerCount).toBe(2);
    expect(matchRecord.players[0]).toMatchObject({ placement: 1, isWinner: true, displayName: 'Alice' });
    expect(matchRecord.players[1]).toMatchObject({ placement: 2, isWinner: false, eliminatedReason: 'concede' });
  });

  it('validates Commander deck legality rules (100 cards, Partners, Backgrounds, color identity, singleton, banlist)', () => {
    // 1. Fully legal 100-card deck
    const legalDeck = makeFull100CardDeck('LegalBoros', CARDS.aurelia, CARDS.plains, CARDS.mountain, [
      CARDS.solRing,
      CARDS.arcaneSignet,
      CARDS.commandTower,
      CARDS.swordsToPlowshares,
      CARDS.wrathOfGod,
    ]);
    const legalRes = validateDeck(legalDeck);
    expect(legalRes.isLegal).toBe(true);
    expect(legalRes.totalCards).toBe(100);
    expect(legalRes.commanderCount).toBe(1);
    expect(legalRes.colorIdentity).toEqual(['W', 'R']);

    // 2. Legal Partner pair (2 commanders + 98 cards = 100)
    const pA = makeCard({
      name: 'Kraum',
      typeLine: 'Legendary Creature — Zombie Horror',
      colorIdentity: ['U', 'R'],
      keywords: ['Partner'],
      hasPartner: true,
    });
    const pB = makeCard({
      name: 'Tymna',
      typeLine: 'Legendary Creature — Human Cleric',
      colorIdentity: ['W', 'B'],
      keywords: ['Partner'],
      hasPartner: true,
    });
    const partnerDeck = makeSimpleDeck('PartnerDeck', pA, [{ card: CARDS.plains, quantity: 98 }], pB);
    const partnerRes = validateDeck(partnerDeck);
    expect(partnerRes.isLegal).toBe(true);
    expect(partnerRes.colorIdentity).toEqual(['W', 'U', 'B', 'R']);

    // 3. Legal Choose a Background + Legendary Background pair
    const bgCommander = makeCard({
      name: 'Wilson, Refined Grizzly',
      typeLine: 'Legendary Creature — Bear Warrior',
      oracleText: 'Choose a Background',
      colorIdentity: ['G'],
      hasChooseABackground: true,
    });
    const bgEnchantment = makeCard({
      name: 'Raised by Giants',
      typeLine: 'Legendary Enchantment — Background',
      colorIdentity: ['G'],
      isBackground: true,
    });
    const bgDeck = makeSimpleDeck('BGDeck', bgCommander, [{ card: CARDS.forest, quantity: 98 }], bgEnchantment);
    expect(validateDeck(bgDeck).isLegal).toBe(true);

    // 4. Relentless Rats allowed in multiples!
    const rats = makeCard({
      name: 'Relentless Rats',
      manaCost: '{1}{B}{B}',
      typeLine: 'Creature — Rat',
      oracleText: 'A deck can have any number of cards named Relentless Rats.',
      colorIdentity: ['B'],
    });
    const ratDeck = makeSimpleDeck('Rats', CARDS.meren, [
      { card: rats, quantity: 60 },
      { card: CARDS.swamp, quantity: 39 },
    ]);
    expect(validateDeck(ratDeck).isLegal).toBe(true);

    // 5. Violations: wrong size, banned cards, off-color identity, duplicate non-basic, invalid partner
    const manaCrypt = makeCard({ name: 'Mana Crypt', manaCost: '{0}', typeLine: 'Artifact', colorIdentity: [] });
    const nadu = makeCard({ name: 'Nadu, Winged Wisdom', typeLine: 'Legendary Creature — Bird Wizard', colorIdentity: ['G', 'U'] });
    const illegalDeck = makeSimpleDeck(
      'BrokenDeck',
      CARDS.aurelia,
      [
        { card: manaCrypt, quantity: 1 },
        { card: nadu, quantity: 1 }, // banned!
        { card: CARDS.darkRitual, quantity: 1 }, // off-color {B} outside W/U/R/G!
        { card: CARDS.solRing, quantity: 2 }, // duplicate non-basic!
        { card: CARDS.plains, quantity: 40 },
      ],
      CARDS.aesi // invalid partner (neither has Partner!)
    );

    const badRes = validateDeck(illegalDeck);
    expect(badRes.isLegal).toBe(false);
    const codes = new Set(badRes.warnings.map((w) => w.code));
    expect(codes.has('DECK_SIZE')).toBe(true);
    expect(codes.has('INVALID_PARTNER')).toBe(true);
    expect(codes.has('BANNED_CARD')).toBe(true);
    expect(codes.has('COLOR_IDENTITY')).toBe(true);
    expect(codes.has('DUPLICATE_CARD')).toBe(true);

    // 6. Edge-case validator hardening (#38 High #5):
    // 6a. Partner With legendary names containing commas (Pir + Toothy) -> LEGAL
    const pir = makeCard({
      name: 'Pir, Imaginative Rascal',
      typeLine: 'Legendary Creature — Human',
      oracleText: 'Partner with Toothy, Imaginary Friend',
      colorIdentity: ['G'],
    });
    const toothy = makeCard({
      name: 'Toothy, Imaginary Friend',
      typeLine: 'Legendary Creature — Illusion',
      oracleText: 'Partner with Pir, Imaginative Rascal',
      colorIdentity: ['U'],
    });
    expect(
      validateDeck(makeSimpleDeck('PirToothy', pir, [{ card: CARDS.forest, quantity: 98 }], toothy)).isLegal
    ).toBe(true);

    // 6b. Solo Background even with canBeCommander: true -> ILLEGAL
    const soloBg = makeCard({
      name: 'Raised by Giants',
      typeLine: 'Legendary Enchantment — Background',
      colorIdentity: ['G'],
      canBeCommander: true,
      isBackground: true,
    });
    expect(
      validateDeck(makeSimpleDeck('SoloBG', soloBg, [{ card: CARDS.forest, quantity: 99 }])).isLegal
    ).toBe(false);

    // 6c. Extort reminder text ({W/B}) does NOT violate Mono-White identity (CR 903.4c)
    const monoWCmd = makeCard({
      name: 'Isamaru, Hound of Konda',
      typeLine: 'Legendary Creature — Dog',
      colorIdentity: ['W'],
    });
    const blindObedience = makeCard({
      name: 'Blind Obedience',
      manaCost: '{1}{W}',
      typeLine: 'Enchantment',
      oracleText: 'Extort (Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.)',
      colors: ['W'],
      colorIdentity: [], // force deriveCardColorIdentity to inspect oracle text!
    });
    expect(
      validateDeck(
        makeSimpleDeck('ExtortWhite', monoWCmd, [
          { card: blindObedience, quantity: 1 },
          { card: CARDS.plains, quantity: 98 },
        ])
      ).isLegal
    ).toBe(true);

    // 6d. Transform card with non-creature front face (Elbrus // Withengar) -> ILLEGAL as Commander
    const elbrus = makeCard({
      name: 'Elbrus, the Binding Blade // Withengar Unbound',
      typeLine: 'Legendary Artifact — Equipment // Legendary Creature — Demon',
      colorIdentity: ['B'],
    });
    expect(
      validateDeck(makeSimpleDeck('ElbrusCmd', elbrus, [{ card: CARDS.swamp, quantity: 99 }])).isLegal
    ).toBe(false);
  });

  it('simulates a full 4-player 100-card AI Commander pod across 20+ turns with strict card conservation invariants and zero crashes', () => {
    const deck1 = makeFull100CardDeck('BorosAggro', CARDS.aurelia, CARDS.plains, CARDS.mountain, [
      CARDS.solRing,
      CARDS.arcaneSignet,
      CARDS.commandTower,
      CARDS.swordsToPlowshares,
      CARDS.pathToExile,
      CARDS.wrathOfGod,
      CARDS.lightningGreaves,
      CARDS.swiftfootBoots,
      CARDS.smotheringTithe,
      CARDS.solemnSimulacrum,
    ]);
    const deck2 = makeFull100CardDeck('SimicRamp', CARDS.aesi, CARDS.forest, CARDS.island, [
      CARDS.solRing,
      CARDS.arcaneSignet,
      CARDS.commandTower,
      CARDS.cultivate,
      CARDS.beastWithin,
      CARDS.cyclonicRift,
      CARDS.counterspell,
      CARDS.rhysticStudy,
      CARDS.mulldrifter,
      CARDS.eternalWitness,
    ]);
    const deck3 = makeFull100CardDeck('GolgariGY', CARDS.meren, CARDS.swamp, CARDS.forest, [
      CARDS.solRing,
      CARDS.arcaneSignet,
      CARDS.commandTower,
      CARDS.cultivate,
      CARDS.beastWithin,
      CARDS.darkRitual,
      CARDS.demonicTutor,
      CARDS.solemnSimulacrum,
      CARDS.eternalWitness,
      CARDS.llanowarElves,
    ]);
    const deck4 = makeFull100CardDeck('IzzetSpells', CARDS.nivMizzet, CARDS.island, CARDS.mountain, [
      CARDS.solRing,
      CARDS.arcaneSignet,
      CARDS.commandTower,
      CARDS.counterspell,
      CARDS.negate,
      CARDS.blasphemousAct,
      CARDS.cyclonicRift,
      CARDS.rhysticStudy,
      CARDS.mulldrifter,
      CARDS.lightningGreaves,
    ]);

    // Verify all 4 simulation decks are Commander-legal 100-card decks!
    for (const d of [deck1, deck2, deck3, deck4]) {
      expect(validateDeck(d).isLegal).toBe(true);
    }

    let state = createGame({
      gameId: 'sim-4p',
      players: [
        { id: 'bot1', uid: 'b1', name: 'Bot Aurelia', isBot: true, botDifficulty: 'standard', deck: deck1 },
        { id: 'bot2', uid: 'b2', name: 'Bot Aesi', isBot: true, botDifficulty: 'standard', deck: deck2 },
        { id: 'bot3', uid: 'b3', name: 'Bot Meren', isBot: true, botDifficulty: 'standard', deck: deck3 },
        { id: 'bot4', uid: 'b4', name: 'Bot Niv', isBot: true, botDifficulty: 'standard', deck: deck4 },
      ],
      rngSeed: 20261222,
    });

    const originalCardIds = Object.keys(state.cards);
    expect(originalCardIds.length).toBe(400);
    assertCardConservationInvariants(state, originalCardIds);

    let totalActions = 0;
    const maxBatches = 90;
    for (let batch = 0; batch < maxBatches; batch++) {
      const res = runBotLoop(state, 50);
      state = res.state;
      totalActions += res.actionsExecuted;

      // Assert card conservation & strict zone consistency after EVERY batch!
      assertCardConservationInvariants(state, originalCardIds);

      if (state.status === 'finished' || state.turnNumber >= 32 || res.actionsExecuted === 0) {
        break;
      }
    }

    // Bots actually played a real multi-turn game!
    expect(totalActions).toBeGreaterThan(200);
    expect(state.turnNumber).toBeGreaterThanOrEqual(24);

    const totalSpellsCast = state.players.reduce(
      (sum, p) => sum + Object.values(p.cardsCastThisGame).reduce((a, b) => a + b, 0),
      0
    );
    expect(totalSpellsCast).toBeGreaterThan(20);

    // Check life totals actually changed through combat / spells
    const lifeChanged = state.players.some((p) => p.life !== 40);
    expect(lifeChanged).toBe(true);

    // Final invariant verification
    assertCardConservationInvariants(state, originalCardIds);

    // Verify match record can be cleanly built from the simulated game
    const record = buildMatchRecordFromGame(state, 'b1', 'Bot Sim');
    expect(record.players.length).toBe(4);
    expect(record.turnsPlayed).toBe(state.turnNumber);
  });
});
