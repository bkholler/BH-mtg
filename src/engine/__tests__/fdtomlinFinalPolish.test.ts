import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, Deck, GameAction, GameState } from '@/types';
import {
  applyAction,
  canCreatureBlockAttacker,
  compileCard,
  createGame,
  getEffectiveKeywords,
  getEffectivePowerToughness,
} from '@/engine';
import { compileModalModeClauses } from '@/engine/compiler';
import { parseModalChoices } from '@/engine/cardUtils';
import { getRequiredTargetKind } from '@/engine/effects';
import { getLegalModalModeIndices } from '@/engine/reducer';
import { moveCardToZone, runStateBasedActions, setInternalTag } from '@/engine/sba';

function mkCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    id: overrides.id ?? `id_${overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    oracleId: overrides.oracleId ?? `oid_${overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    name: overrides.name,
    manaCost: overrides.manaCost ?? '{2}',
    cmc: overrides.cmc ?? 2,
    typeLine: overrides.typeLine ?? 'Creature — Bear',
    oracleText: overrides.oracleText ?? '',
    colors: overrides.colors ?? [],
    colorIdentity: overrides.colorIdentity ?? [],
    keywords: overrides.keywords ?? [],
    power: overrides.power,
    toughness: overrides.toughness,
    loyalty: overrides.loyalty,
    layout: overrides.layout ?? 'normal',
    cardFaces: overrides.cardFaces,
    canBeCommander: overrides.canBeCommander ?? false,
    legalities: overrides.legalities ?? { commander: 'legal' },
    set: overrides.set ?? 'TST',
    collectorNumber: overrides.collectorNumber ?? '1',
  };
}

function mkLand(name: string, color: 'W' | 'U' | 'B' | 'R' | 'G' = 'W'): CardData {
  const sub = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' }[color];
  return mkCard({
    name,
    manaCost: '',
    cmc: 0,
    typeLine: `Basic Land — ${sub}`,
    oracleText: `{T}: Add {${color}}.`,
    colors: [],
    colorIdentity: [color],
    producedMana: [color],
  });
}

function mkDeck(name: string, cmd?: CardData): Deck {
  const commander =
    cmd ??
    mkCard({
      name: `${name} Commander`,
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Knight',
      power: '3',
      toughness: '3',
      colors: ['W'],
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      canBeCommander: true,
    });
  const plains = mkLand('Plains', 'W');
  return {
    id: `deck_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    name,
    ownerUid: 'u1',
    ownerName: 'Tester',
    format: 'commander',
    commanders: [{ cardName: commander.name, quantity: 1, categories: ['Commander'], isCommander: true, card: commander }],
    cards: Array.from({ length: 30 }, () => ({ cardName: 'Plains', quantity: 1, categories: ['Land'], card: plains })),
    customCategories: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function setupMainPhase(p1Cmd?: CardData, p2Cmd?: CardData): GameState {
  let state = createGame({
    roomId: 'polish_test',
    rngSeed: 1337,
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: mkDeck('P1', p1Cmd), isBot: false },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: mkDeck('P2', p2Cmd), isBot: false },
    ],
  });
  for (const p of state.players) {
    state = mustAct(state, { type: 'KEEP_HAND', playerId: p.id });
  }
  state = {
    ...state,
    status: 'playing',
    turnNumber: 4,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    phase: 'precombat_main',
    step: 'precombat_main',
    passedPriorityPlayerIds: [],
    stack: [],
    pendingChoice: null,
  };
  for (const p of state.players) {
    p.manaPool = { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 };
  }
  return state;
}

function mustAct(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action);
  if (!res.ok) {
    throw new Error(`Action ${action.type} failed: ${res.error}`);
  }
  expect(res.manualAssistNeeded, `Unexpected manualAssistNeeded on ${action.type}`).toBeUndefined();
  return res.state;
}

function resolveAllStackStrict(state: GameState): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && guard < 40) {
    guard++;
    const prioPlayer = cur.players[cur.priorityPlayerIndex];
    const res = applyAction(cur, { type: 'PASS_PRIORITY', playerId: prioPlayer.id });
    if (!res.ok) {
      throw new Error(`PASS_PRIORITY failed: ${res.error}`);
    }
    expect(
      res.manualAssistNeeded,
      `Unexpected manualAssistNeeded while resolving stack: ${JSON.stringify(res.manualAssistNeeded)}`
    ).toBeUndefined();
    cur = res.state;
  }
  expect(cur.stack.length).toBe(0);
  return cur;
}

function advanceToNextTurn(state: GameState, targetActiveIndex?: number): GameState {
  let cur = state;
  const startTurn = cur.turnNumber;
  let guard = 0;
  while (guard < 80) {
    guard++;
    if (
      cur.turnNumber > startTurn &&
      cur.step === 'precombat_main' &&
      (targetActiveIndex === undefined || cur.activePlayerIndex === targetActiveIndex)
    ) {
      return cur;
    }
    if (cur.pendingChoice) {
      const ch = cur.pendingChoice;
      const picked = ch.options.slice(0, ch.minSelections).map((o) => o.id);
      cur = mustAct(cur, { type: 'RESOLVE_CHOICE', playerId: ch.playerId, choiceId: ch.id, selectedIds: picked });
      continue;
    }
    const prio = cur.players[cur.priorityPlayerIndex];
    const res = applyAction(cur, { type: 'PASS_PRIORITY', playerId: prio.id });
    if (!res.ok) throw new Error(`Advance turn PASS_PRIORITY failed: ${res.error}`);
    expect(res.manualAssistNeeded).toBeUndefined();
    cur = res.state;
  }
  throw new Error('Failed to advance to next turn within 80 steps');
}

function addCard(
  state: GameState,
  card: CardData,
  zone: 'battlefield' | 'hand' | 'library' | 'graveyard',
  ownerId: 'p1' | 'p2',
  extra?: Partial<CardInstance>
): string {
  const id = `test_${ownerId}_${Object.keys(state.cards).length + 1}_${card.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
  const inst: CardInstance = {
    instanceId: id,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    counters: {},
    damageMarked: 0,
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    isCommander: false,
    isToken: false,
    automationTier: 'compiled',
    enteredBattlefieldTurn: zone === 'battlefield' ? state.turnNumber : undefined,
    notes: '',
    ...extra,
  };
  state.cards[id] = inst;
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') state.zones.hands[ownerId].push(id);
  else if (zone === 'library') state.zones.libraries[ownerId].unshift(id);
  else if (zone === 'graveyard') state.zones.graveyards[ownerId].push(id);
  return id;
}

const DIHADA_CARD = mkCard({
  name: 'Dihada, Binder of Wills',
  manaCost: '{1}{R}{W}{B}',
  cmc: 4,
  typeLine: 'Legendary Planeswalker — Dihada',
  loyalty: '5',
  oracleText:
    '+2: Up to one target legendary creature gains vigilance, lifelink, and indestructible until your next turn.\n−3: Reveal the top four cards of your library. Put any number of legendary cards from among them into your hand and the rest into your graveyard. Create a Treasure token for each card put into your graveyard this way.\n−11: Gain control of all nonland permanents until end of turn. Untap them. They gain haste until end of turn.\nDihada, Binder of Wills can be your commander.',
  colors: ['W', 'B', 'R'],
  colorIdentity: ['W', 'B', 'R'],
  canBeCommander: true,
});

const ELSPETH_CARD = mkCard({
  name: "Elspeth, Sun's Champion",
  manaCost: '{4}{W}{W}',
  cmc: 6,
  typeLine: 'Legendary Planeswalker — Elspeth',
  loyalty: '4',
  oracleText:
    '+1: Create three 1/1 white Soldier creature tokens.\n−3: Destroy all creatures with power 4 or greater.\n−7: You get an emblem with "Creatures you control get +2/+2 and have flying."',
  colors: ['W'],
  colorIdentity: ['W'],
});

describe('Dihada, Binder of Wills — All 3 Loyalty Abilities (Full CR Fidelity)', () => {
  it('compiles cleanly with can_be_commander and no stale static loyalty entries', () => {
    const comp = compileCard(DIHADA_CARD);
    expect(comp.tier).toBe('scripted');
    expect(comp.effects).toHaveLength(1);
    expect(comp.effects[0].actions).toEqual([
      { type: 'scripted_handler', scriptId: 'v4:static:ability:can_be_commander' },
    ]);
  });

  it('+2 grants Vigilance, Lifelink, and Indestructible until next turn, survives opponent turn, expires on own next turn, and rejects non-legendary targets', () => {
    let state = setupMainPhase();
    const dihadaId = addCard(state, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    const legCreaId = addCard(
      state,
      mkCard({ name: 'Thalia, Guardian of Thraben', typeLine: 'Legendary Creature — Human Soldier', power: '2', toughness: '1', colors: ['W'] }),
      'battlefield',
      'p1'
    );
    const nonLegId = addCard(
      state,
      mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }),
      'battlefield',
      'p1'
    );

    // 1. Explicit non-legendary target fizzles cleanly (CR 608.2b) without buffing anything
    let fizzleState = mustAct(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: dihadaId,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: nonLegId }],
    });
    fizzleState = resolveAllStackStrict(fizzleState);
    expect(fizzleState.cards[dihadaId].counters.loyalty).toBe(7);
    expect(getEffectiveKeywords(fizzleState, nonLegId)).not.toContain('Indestructible');
    expect(getEffectiveKeywords(fizzleState, legCreaId)).not.toContain('Indestructible');

    // 2. Explicit legal legendary creature gains Vigilance, Lifelink, Indestructible until controller's next turn
    state = mustAct(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: dihadaId,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: legCreaId }],
    });
    state = resolveAllStackStrict(state);
    expect(state.cards[dihadaId].counters.loyalty).toBe(7);
    const kwsNow = getEffectiveKeywords(state, legCreaId);
    expect(kwsNow).toEqual(expect.arrayContaining(['Vigilance', 'Lifelink', 'Indestructible']));

    // Advance to Bob's turn -> keywords STILL active (survives lethal damage SBA!)
    state = advanceToNextTurn(state, 1);
    const kwsOppTurn = getEffectiveKeywords(state, legCreaId);
    expect(kwsOppTurn).toEqual(expect.arrayContaining(['Vigilance', 'Lifelink', 'Indestructible']));
    state.cards[legCreaId].damageMarked = 5;
    runStateBasedActions(state, []);
    expect(state.cards[legCreaId].zone).toBe('battlefield');
    state.cards[legCreaId].damageMarked = 0;

    // Advance to Alice's next turn -> keywords EXPIRE cleanly!
    state = advanceToNextTurn(state, 0);
    const kwsNextOwnTurn = getEffectiveKeywords(state, legCreaId);
    expect(kwsNextOwnTurn).not.toContain('Vigilance');
    expect(kwsNextOwnTurn).not.toContain('Lifelink');
    expect(kwsNextOwnTurn).not.toContain('Indestructible');
  });

  it('+2 respects CR 613.7 Layer 6 timestamp ordering vs earlier Humility and clears on LTB (CR 400.7)', () => {
    let state = setupMainPhase();
    addCard(
      state,
      mkCard({
        name: 'Humility',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
        colors: ['W'],
      }),
      'battlefield',
      'p2',
      { enteredBattlefieldTurn: 2, notes: '__etb_seq:1' }
    );
    const dihadaId = addCard(state, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    const legCreaId = addCard(
      state,
      mkCard({ name: 'Yoshimaru, Ever Faithful', typeLine: 'Legendary Creature — Dog', power: '1', toughness: '1', colors: ['W'] }),
      'battlefield',
      'p1',
      { enteredBattlefieldTurn: 2, notes: '__etb_seq:2' }
    );

    state = mustAct(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: dihadaId,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: legCreaId }],
    });
    state = resolveAllStackStrict(state);
    expect(getEffectiveKeywords(state, legCreaId)).toEqual(
      expect.arrayContaining(['Vigilance', 'Lifelink', 'Indestructible'])
    );

    // CR 400.7: Leaving battlefield clears the tag cleanly
    moveCardToZone(state, legCreaId, 'graveyard');
    moveCardToZone(state, legCreaId, 'battlefield');
    expect(getEffectiveKeywords(state, legCreaId)).not.toContain('Indestructible');
  });

  it('-3 reveals top 4, puts legendaries to hand, non-legendaries to graveyard, creates exact Treasure count, and honors Rest in Peace & Doubling Season', () => {
    let state = setupMainPhase();
    const dihadaId = addCard(state, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    // Stack top 4 cards: 2 legendary, 2 non-legendary
    const nl1 = addCard(state, mkCard({ name: 'Lightning Bolt', typeLine: 'Instant', colors: ['R'] }), 'library', 'p1');
    const lg1 = addCard(state, mkCard({ name: 'Mox Amber', typeLine: 'Legendary Artifact' }), 'library', 'p1');
    const nl2 = addCard(state, mkCard({ name: 'Dark Ritual', typeLine: 'Instant', colors: ['B'] }), 'library', 'p1');
    const lg2 = addCard(state, mkCard({ name: 'Ragavan, Nimble Pilferer', typeLine: 'Legendary Creature — Monkey Pirate', power: '2', toughness: '1', colors: ['R'] }), 'library', 'p1');
    // Put [lg2, nl2, lg1, nl1] at top of library
    state.zones.libraries.p1 = [
      lg2,
      nl2,
      lg1,
      nl1,
      ...state.zones.libraries.p1.filter((id) => ![lg2, nl2, lg1, nl1].includes(id)),
    ];

    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dihadaId, abilityIndex: 1 });
    state = resolveAllStackStrict(state);
    expect(state.cards[dihadaId].counters.loyalty).toBe(2);
    expect(state.cards[lg1].zone).toBe('hand');
    expect(state.cards[lg2].zone).toBe('hand');
    expect(state.cards[nl1].zone).toBe('graveyard');
    expect(state.cards[nl2].zone).toBe('graveyard');
    const treasures = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Treasure');
    expect(treasures).toHaveLength(2);

    // Now test with Rest in Peace on board: cards go to exile instead of graveyard -> 0 Treasures!
    let ripState = setupMainPhase();
    const ripDihada = addCard(ripState, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    addCard(
      ripState,
      mkCard({
        name: 'Rest in Peace',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Enchantment',
        oracleText: 'When Rest in Peace enters, exile all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.',
        colors: ['W'],
      }),
      'battlefield',
      'p2'
    );
    const ripNl1 = addCard(ripState, mkCard({ name: 'Path to Exile', typeLine: 'Instant', colors: ['W'] }), 'library', 'p1');
    const ripNl2 = addCard(ripState, mkCard({ name: 'Swords to Plowshares', typeLine: 'Instant', colors: ['W'] }), 'library', 'p1');
    ripState.zones.libraries.p1 = [ripNl1, ripNl2]; // Also tests < 4 cards in library!

    ripState = mustAct(ripState, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ripDihada, abilityIndex: 1 });
    ripState = resolveAllStackStrict(ripState);
    expect(ripState.cards[ripNl1].zone).toBe('exile');
    expect(ripState.cards[ripNl2].zone).toBe('exile');
    expect(ripState.zones.battlefield.filter((id) => ripState.cards[id]?.card.name === 'Treasure')).toHaveLength(0);

    // Test with Doubling Season: 2 cards to GY -> 4 Treasures!
    let dsState = setupMainPhase();
    const dsDihada = addCard(dsState, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    addCard(
      dsState,
      mkCard({
        name: 'Doubling Season',
        manaCost: '{4}{G}',
        cmc: 5,
        typeLine: 'Enchantment',
        oracleText: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
        colors: ['G'],
      }),
      'battlefield',
      'p1'
    );
    const d1 = addCard(dsState, mkCard({ name: 'Shock', typeLine: 'Instant', colors: ['R'] }), 'library', 'p1');
    const d2 = addCard(dsState, mkCard({ name: 'Opt', typeLine: 'Instant', colors: ['U'] }), 'library', 'p1');
    dsState.zones.libraries.p1 = [d1, d2];
    dsState = mustAct(dsState, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dsDihada, abilityIndex: 1 });
    dsState = resolveAllStackStrict(dsState);
    expect(dsState.zones.battlefield.filter((id) => dsState.cards[id]?.card.name === 'Treasure')).toHaveLength(4);
  });

  it('-11 steals all nonland permanents until EOT, leaves lands untouched, untaps them, grants Haste, and returns control at EOT', () => {
    let state = setupMainPhase();
    const dihadaId = addCard(state, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 12 } });
    const ownTappedBear = addCard(state, mkCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { tapped: true });
    const oppCrea = addCard(state, mkCard({ name: 'Opp Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5', colors: ['R'] }), 'battlefield', 'p2', { tapped: true });
    const oppArt = addCard(state, mkCard({ name: 'Sol Ring', typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }), 'battlefield', 'p2', { tapped: true });
    const oppLand = addCard(state, mkLand('Mountain', 'R'), 'battlefield', 'p2', { tapped: true });

    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dihadaId, abilityIndex: 2 });
    state = resolveAllStackStrict(state);

    expect(state.cards[dihadaId].counters.loyalty).toBe(1);
    // Opponent nonlands stolen, untapped, and granted Haste
    expect(state.cards[oppCrea].controllerId).toBe('p1');
    expect(state.cards[oppCrea].tapped).toBe(false);
    expect(getEffectiveKeywords(state, oppCrea)).toContain('Haste');
    expect(state.cards[oppArt].controllerId).toBe('p1');
    expect(state.cards[oppArt].tapped).toBe(false);
    // Own nonland untapped & granted Haste without return_control_eot
    expect(state.cards[ownTappedBear].controllerId).toBe('p1');
    expect(state.cards[ownTappedBear].tapped).toBe(false);
    expect(getEffectiveKeywords(state, ownTappedBear)).toContain('Haste');
    // Opponent land untouched!
    expect(state.cards[oppLand].controllerId).toBe('p2');
    expect(state.cards[oppLand].tapped).toBe(true);

    // Advance to next turn -> control returns to p2 and Haste expires!
    state = advanceToNextTurn(state, 1);
    expect(state.cards[oppCrea].controllerId).toBe('p2');
    expect(state.cards[oppArt].controllerId).toBe('p2');
    expect(getEffectiveKeywords(state, oppCrea)).not.toContain('Haste');
    expect(state.cards[ownTappedBear].controllerId).toBe('p1');
  });
});

describe("Elspeth, Sun's Champion — -7 Stackable Emblem & Layer 6/7c Fidelity", () => {
  it('persists after Elspeth dies to 0 loyalty, grants Flying & +2/+2 to own creatures (including newly entered), ignores opponent creatures, and stacks on second activation', () => {
    let state = setupMainPhase();
    const elspethId = addCard(state, ELSPETH_CARD, 'battlefield', 'p1', { counters: { loyalty: 7 } });
    const ownBear = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p1');
    const oppBear = addCard(state, mkCard({ name: 'Runeclaw Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p2');

    // Activate -7 -> Elspeth hits 0 loyalty and goes to graveyard via SBA; ability resolves on stack!
    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethId, abilityIndex: 2 });
    expect(state.cards[elspethId].zone).toBe('graveyard');
    state = resolveAllStackStrict(state);

    // Emblem persists even with Elspeth in graveyard!
    expect(getEffectivePowerToughness(state, ownBear)?.power).toBe(4);
    expect(getEffectivePowerToughness(state, ownBear)?.toughness).toBe(4);
    expect(getEffectiveKeywords(state, ownBear)).toContain('Flying');
    // Opponent creature unaffected!
    expect(getEffectivePowerToughness(state, oppBear)?.power).toBe(2);
    expect(getEffectiveKeywords(state, oppBear)).not.toContain('Flying');

    // Second Elspeth -7 stacks (+4/+4 and Flying)!
    const elspeth2 = addCard(state, ELSPETH_CARD, 'battlefield', 'p1', { counters: { loyalty: 7 } });
    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspeth2, abilityIndex: 2 });
    state = resolveAllStackStrict(state);
    expect(getEffectivePowerToughness(state, ownBear)?.power).toBe(6);
    expect(getEffectivePowerToughness(state, ownBear)?.toughness).toBe(6);
    expect(getEffectiveKeywords(state, ownBear)).toContain('Flying');

    // Newly entering creature automatically gets +4/+4 and Flying!
    const newToken = addCard(state, mkCard({ name: 'Soldier', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1', colors: ['W'] }), 'battlefield', 'p1', { isToken: true });
    expect(getEffectivePowerToughness(state, newToken)?.power).toBe(5);
    expect(getEffectivePowerToughness(state, newToken)?.toughness).toBe(5);
    expect(getEffectiveKeywords(state, newToken)).toContain('Flying');
  });

  it('Elspeth +1 creates three 1/1 white Soldier tokens and -3 wipes power 4+ creatures with 0 manualAssistNeeded', () => {
    let state = setupMainPhase();
    const elspethId = addCard(state, ELSPETH_CARD, 'battlefield', 'p1', { counters: { loyalty: 4 } });
    const bigOpp = addCard(state, mkCard({ name: 'Ghalta', typeLine: 'Creature — Dinosaur', power: '6', toughness: '6' }), 'battlefield', 'p2');
    const smallOwn = addCard(state, mkCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');

    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethId, abilityIndex: 0 });
    state = resolveAllStackStrict(state);
    expect(state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Soldier')).toHaveLength(3);

    // Next own turn: activate -3 -> wipes Ghalta (6/6), spares Elves (1/1) and Soldiers (1/1)!
    state = advanceToNextTurn(state, 0);
    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethId, abilityIndex: 1 });
    state = resolveAllStackStrict(state);
    expect(state.cards[bigOpp].zone).toBe('graveyard');
    expect(state.cards[smallOwn].zone).toBe('battlefield');
  });

  it('obeys CR 613.7 Layer 6 timestamp ordering vs Humility while always granting Layer 7c +2/+2', () => {
    // Case A: Humility enters BEFORE Elspeth emblem -> creatures are 3/3 WITH Flying!
    let stA = setupMainPhase();
    addCard(
      stA,
      mkCard({
        name: 'Humility',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
        colors: ['W'],
      }),
      'battlefield',
      'p2',
      { enteredBattlefieldTurn: 2, notes: '__etb_seq:1' }
    );
    const bearA = addCard(stA, mkCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { enteredBattlefieldTurn: 2, notes: '__etb_seq:2' });
    const elspethA = addCard(stA, ELSPETH_CARD, 'battlefield', 'p1', { counters: { loyalty: 7 }, enteredBattlefieldTurn: 4, notes: '__etb_seq:5' });
    stA = mustAct(stA, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethA, abilityIndex: 2 });
    stA = resolveAllStackStrict(stA);
    expect(getEffectivePowerToughness(stA, bearA)?.power).toBe(3);
    expect(getEffectivePowerToughness(stA, bearA)?.toughness).toBe(3);
    expect(getEffectiveKeywords(stA, bearA)).toContain('Flying');

    // Case B: Humility enters AFTER Elspeth emblem -> creatures are 3/3 WITHOUT Flying!
    let stB = setupMainPhase();
    const bearB = addCard(stB, mkCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { enteredBattlefieldTurn: 2, notes: '__etb_seq:1' });
    const elspethB = addCard(stB, ELSPETH_CARD, 'battlefield', 'p1', { counters: { loyalty: 7 }, enteredBattlefieldTurn: 2, notes: '__etb_seq:2' });
    stB = mustAct(stB, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethB, abilityIndex: 2 });
    stB = resolveAllStackStrict(stB);
    addCard(
      stB,
      mkCard({
        name: 'Humility',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
        colors: ['W'],
      }),
      'battlefield',
      'p2',
      { enteredBattlefieldTurn: stB.turnNumber + 1, notes: `__etb_seq:${stB.actionSequence + 50}` }
    );
    expect(getEffectivePowerToughness(stB, bearB)?.power).toBe(3);
    expect(getEffectivePowerToughness(stB, bearB)?.toughness).toBe(3);
    expect(getEffectiveKeywords(stB, bearB)).not.toContain('Flying');
  });
});

describe('Interactive Modal Choice Parity — All 11 fdtomlin Modal Spells (0 manualAssistNeeded)', () => {
  it("Kayla's Command: empty board allows all 4 modes; Mode 0 + Mode 1 creates 2/2 Construct, puts +1/+1 counter on it, and grants Double strike", () => {
    const kaylaCard = mkCard({
      name: "Kayla's Command",
      manaCost: '{1}{W}{W}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText:
        'Choose two —\n• Create a 2/2 colorless Construct artifact creature token.\n• Put a +1/+1 counter on a creature you control. It gains double strike until end of turn.\n• Search your library for a basic Plains card, reveal it, put it into your hand, then shuffle.\n• You gain 2 life and scry 2.',
      colors: ['W'],
    });
    let state = setupMainPhase();
    const spellId = addCard(state, kaylaCard, 'hand', 'p1');

    // Verify all 4 modes legal on completely empty board (Mode 1 says "a creature you control", NOT "target"!)
    const modalSpec = parseModalChoices(kaylaCard.oracleText, kaylaCard.typeLine)!;
    expect(getLegalModalModeIndices(state, 'p1', kaylaCard, modalSpec)).toEqual([0, 1, 2, 3]);

    // Interactive CAST_SPELL -> RESOLVE_CHOICE (mode_0 + mode_1) -> resolution (0 manualAssistNeeded!)
    state = mustAct(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId });
    expect(state.pendingChoice?.kind).toBe('modal');
    state = mustAct(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: ['mode_0', 'mode_1'],
    });
    expect(state.pendingChoice).toBeNull();
    state = resolveAllStackStrict(state);

    const constructId = state.zones.battlefield.find((id) => state.cards[id]?.card.name === 'Construct');
    expect(constructId).toBeDefined();
    expect(state.cards[constructId!].counters['+1/+1']).toBe(1);
    expect(getEffectivePowerToughness(state, constructId!)?.power).toBe(3);
    expect(getEffectivePowerToughness(state, constructId!)?.toughness).toBe(3);
    expect(getEffectiveKeywords(state, constructId!)).toContain('Double strike');
  });

  it('Over the Edge (exact Scryfall text "...explores, then it explores again.") explores twice interactively with 0 manualAssistNeeded', () => {
    const overTheEdge = mkCard({
      name: 'Over the Edge',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText:
        'Choose one —\n• Destroy target artifact or enchantment.\n• Target creature you control explores, then it explores again. (Reveal the top card of your library. Put that card into your hand if it\'s a land. Otherwise, put a +1/+1 counter on that creature, then put the card back or put it into your graveyard. Then repeat this process.)',
      colors: ['G'],
    });
    let state = setupMainPhase();
    const spellId = addCard(state, overTheEdge, 'hand', 'p1');
    const bearId = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p1');
    const top1 = addCard(state, mkCard({ name: 'Opt', typeLine: 'Instant', cmc: 1, colors: ['U'] }), 'library', 'p1');
    const top2 = addCard(state, mkCard({ name: 'Ponder', typeLine: 'Sorcery', cmc: 1, colors: ['U'] }), 'library', 'p1');
    state.zones.libraries.p1 = [top1, top2, ...state.zones.libraries.p1.filter((id) => id !== top1 && id !== top2)];

    state = mustAct(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId });
    expect(state.pendingChoice?.kind).toBe('modal');
    expect(state.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_1']);

    state = mustAct(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: ['mode_1'],
    });
    expect(state.pendingChoice?.kind).toBe('targeting');
    state = mustAct(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: [state.pendingChoice!.options[0].id],
    });
    state = resolveAllStackStrict(state);
    expect(state.cards[bearId].counters['+1/+1']).toBe(2);
  });

  it('Your Temple Is Under Attack: both flavor-prefixed modes resolve interactively with 0 manualAssistNeeded', () => {
    const templeCard = mkCard({
      name: 'Your Temple Is Under Attack',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Pray for Protection — Creatures you control gain indestructible until end of turn.\n• Strike a Deal — You and target opponent each draw two cards.',
      colors: ['W'],
    });

    // Mode 0: Pray for Protection
    let st0 = setupMainPhase();
    const bearId = addCard(st0, mkCard({ name: 'Guard', typeLine: 'Creature — Soldier', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const sp0 = addCard(st0, templeCard, 'hand', 'p1');
    st0 = mustAct(st0, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp0 });
    st0 = mustAct(st0, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st0.pendingChoice!.id, selectedIds: ['mode_0'] });
    st0 = resolveAllStackStrict(st0);
    expect(getEffectiveKeywords(st0, bearId)).toContain('Indestructible');

    // Mode 1: Strike a Deal
    let st1 = setupMainPhase();
    const sp1 = addCard(st1, templeCard, 'hand', 'p1');
    const p1Before = st1.zones.hands.p1.length - 1;
    const p2Before = st1.zones.hands.p2.length;
    st1 = mustAct(st1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp1 });
    st1 = mustAct(st1, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st1.pendingChoice!.id, selectedIds: ['mode_1'] });
    expect(st1.pendingChoice?.kind).toBe('targeting');
    const oppOpt = st1.pendingChoice!.options.find((o) => o.target?.type === 'player' && o.target.playerId === 'p2')!;
    st1 = mustAct(st1, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st1.pendingChoice!.id, selectedIds: [oppOpt.id] });
    st1 = resolveAllStackStrict(st1);
    expect(st1.zones.hands.p1.length).toBe(p1Before + 2);
    expect(st1.zones.hands.p2.length).toBe(p2Before + 2);
  });

  it('Dawn Charm Mode #0 prevents combat damage interactively with 0 manualAssistNeeded', () => {
    const dawnCharm = mkCard({
      name: 'Dawn Charm',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Prevent all combat damage that would be dealt this turn.\n• Regenerate target creature.\n• Counter target spell that targets you.',
      colors: ['W'],
    });
    let state = setupMainPhase();
    const sp = addCard(state, dawnCharm, 'hand', 'p1');
    state = mustAct(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp });
    state = mustAct(state, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: state.pendingChoice!.id, selectedIds: ['mode_0'] });
    state = resolveAllStackStrict(state);
    expect(state.cards[sp].notes).toContain(`__fog_turn:${state.turnNumber}`);
  });

  it("Untimely Malfunction Mode #2 prevents blocking until EOT interactively with 0 manualAssistNeeded", () => {
    const untimely = mkCard({
      name: 'Untimely Malfunction',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        "Choose one —\n• Destroy target artifact.\n• Change the target of target spell or ability with a single target.\n• One or two target creatures can't block this turn.",
      colors: ['R'],
    });
    let state = setupMainPhase();
    const atkId = addCard(state, mkCard({ name: 'Goblin', typeLine: 'Creature — Goblin', power: '2', toughness: '2', colors: ['R'] }), 'battlefield', 'p1');
    const blkId = addCard(state, mkCard({ name: 'Wall', typeLine: 'Creature — Soldier', power: '2', toughness: '4', colors: ['W'] }), 'battlefield', 'p2');
    const sp = addCard(state, untimely, 'hand', 'p1');

    state = mustAct(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp });
    state = mustAct(state, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: state.pendingChoice!.id, selectedIds: ['mode_2'] });
    expect(state.pendingChoice?.kind).toBe('targeting');
    const blkOpt = state.pendingChoice!.options.find((o) => o.instanceId === blkId)!;
    state = mustAct(state, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: state.pendingChoice!.id, selectedIds: [blkOpt.id] });
    state = resolveAllStackStrict(state);

    expect(canCreatureBlockAttacker(state, blkId, atkId)).toBe(false);
    // Expires at EOT!
    state = advanceToNextTurn(state, 1);
    expect(canCreatureBlockAttacker(state, blkId, atkId)).toBe(true);
  });

  it('Return of the Wildspeaker: Mode #0 draws max non-Human power & Mode #1 pumps non-Humans +3/+3 (excluding Humans & Changelings)', () => {
    const wildspeaker = mkCard({
      name: 'Return of the Wildspeaker',
      manaCost: '{4}{G}',
      cmc: 5,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Draw cards equal to the greatest power among non-Human creatures you control.\n• Non-Human creatures you control get +3/+3 until end of turn.',
      colors: ['G'],
    });

    // Mode 1: Non-Human creatures get +3/+3
    let st1 = setupMainPhase();
    const beastId = addCard(st1, mkCard({ name: 'Beast', typeLine: 'Creature — Beast', power: '4', toughness: '4', colors: ['G'] }), 'battlefield', 'p1');
    const humanId = addCard(st1, mkCard({ name: 'Giant Human', typeLine: 'Creature — Human', power: '9', toughness: '9', colors: ['W'] }), 'battlefield', 'p1');
    const changelingId = addCard(st1, mkCard({ name: 'Shapeshifter', typeLine: 'Creature — Shapeshifter', power: '2', toughness: '2', keywords: ['Changeling'], oracleText: 'Changeling' }), 'battlefield', 'p1');
    const sp1 = addCard(st1, wildspeaker, 'hand', 'p1');
    st1 = mustAct(st1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp1 });
    st1 = mustAct(st1, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st1.pendingChoice!.id, selectedIds: ['mode_1'] });
    st1 = resolveAllStackStrict(st1);
    expect(getEffectivePowerToughness(st1, beastId)?.power).toBe(7);
    expect(getEffectivePowerToughness(st1, beastId)?.toughness).toBe(7);
    expect(getEffectivePowerToughness(st1, humanId)?.power).toBe(9);
    expect(getEffectivePowerToughness(st1, changelingId)?.power).toBe(2);

    // Mode 0: Draw equal to max power among non-Human creatures (4, NOT 9!)
    let st0 = setupMainPhase();
    addCard(st0, mkCard({ name: 'Beast', typeLine: 'Creature — Beast', power: '4', toughness: '4', colors: ['G'] }), 'battlefield', 'p1');
    addCard(st0, mkCard({ name: 'Giant Human', typeLine: 'Creature — Human', power: '9', toughness: '9', colors: ['W'] }), 'battlefield', 'p1');
    const sp0 = addCard(st0, wildspeaker, 'hand', 'p1');
    const handBefore = st0.zones.hands.p1.length - 1;
    st0 = mustAct(st0, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp0 });
    st0 = mustAct(st0, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st0.pendingChoice!.id, selectedIds: ['mode_0'] });
    st0 = resolveAllStackStrict(st0);
    expect(st0.zones.hands.p1.length).toBe(handBefore + 4);
  });

  it('Pyroblast, Grab the Reins, Heliods Intervention (including X=0), Rakdos Charm #2, and You See a Guard Approach all resolve interactively with 0 manualAssistNeeded', () => {
    // 1. Pyroblast Mode #1 destroys blue permanent interactively
    const pyroblast = mkCard({
      name: 'Pyroblast',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: "Choose one —\n• Counter target spell if it's blue.\n• Destroy target permanent if it's blue.",
      colors: ['R'],
    });
    let stPy = setupMainPhase();
    const bluePerm = addCard(stPy, mkCard({ name: 'Rhystic Study', typeLine: 'Enchantment', colors: ['U'] }), 'battlefield', 'p2');
    const pyId = addCard(stPy, pyroblast, 'hand', 'p1');
    stPy = mustAct(stPy, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pyId });
    expect(stPy.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_1']); // Mode 0 illegal on empty stack!
    stPy = mustAct(stPy, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stPy.pendingChoice!.id, selectedIds: ['mode_1'] });
    const blueOpt = stPy.pendingChoice!.options.find((o) => o.instanceId === bluePerm)!;
    stPy = mustAct(stPy, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stPy.pendingChoice!.id, selectedIds: [blueOpt.id] });
    stPy = resolveAllStackStrict(stPy);
    expect(stPy.cards[bluePerm].zone).toBe('graveyard');

    // 2. Grab the Reins Mode #0 steals target creature + grants Haste until EOT
    const grabCard = mkCard({
      name: 'Grab the Reins',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Instant',
      oracleText:
        "Choose one —\n• Until end of turn, you gain control of target creature and it gains haste.\n• Sacrifice a creature. Grab the Reins deals damage equal to that creature's power to any target.\nEntwine {2}{R}",
      colors: ['R'],
    });
    let stGr = setupMainPhase();
    const oppTitan = addCard(stGr, mkCard({ name: 'Titan', typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'battlefield', 'p2');
    const grId = addCard(stGr, grabCard, 'hand', 'p1');
    stGr = mustAct(stGr, { type: 'CAST_SPELL', playerId: 'p1', instanceId: grId });
    stGr = mustAct(stGr, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stGr.pendingChoice!.id, selectedIds: ['mode_0'] });
    const titanOpt = stGr.pendingChoice!.options.find((o) => o.instanceId === oppTitan)!;
    stGr = mustAct(stGr, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stGr.pendingChoice!.id, selectedIds: [titanOpt.id] });
    stGr = resolveAllStackStrict(stGr);
    expect(stGr.cards[oppTitan].controllerId).toBe('p1');
    expect(getEffectiveKeywords(stGr, oppTitan)).toContain('Haste');

    // 3. Heliod's Intervention: X=0 works cleanly on empty board; X=2 Mode #0 destroys 2 artifacts & Mode #1 gains 4 life!
    const heliodCard = mkCard({
      name: "Heliod's Intervention",
      manaCost: '{X}{W}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Destroy X target artifacts and/or enchantments.\n• Target player gains twice X life.',
      colors: ['W'],
    });
    let stH0 = setupMainPhase();
    const h0Id = addCard(stH0, heliodCard, 'hand', 'p1');
    stH0 = mustAct(stH0, { type: 'CAST_SPELL', playerId: 'p1', instanceId: h0Id, xValue: 0 });
    expect(stH0.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_0', 'mode_1']);
    stH0 = mustAct(stH0, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stH0.pendingChoice!.id, selectedIds: ['mode_0'] });
    stH0 = resolveAllStackStrict(stH0);

    let stH2 = setupMainPhase();
    const art1 = addCard(stH2, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const art2 = addCard(stH2, mkCard({ name: 'Arcane Signet', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const h2Id = addCard(stH2, heliodCard, 'hand', 'p1');
    stH2 = mustAct(stH2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: h2Id, xValue: 2 });
    stH2 = mustAct(stH2, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stH2.pendingChoice!.id, selectedIds: ['mode_0'] });
    stH2 = resolveAllStackStrict(stH2);
    expect(stH2.cards[art1].zone).toBe('graveyard');
    expect(stH2.cards[art2].zone).toBe('graveyard');

    let stHLife = setupMainPhase();
    const hLifeId = addCard(stHLife, heliodCard, 'hand', 'p1');
    stHLife = mustAct(stHLife, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hLifeId, xValue: 3 });
    stHLife = mustAct(stHLife, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stHLife.pendingChoice!.id, selectedIds: ['mode_1'] });
    const selfOpt = stHLife.pendingChoice!.options.find((o) => o.target?.type === 'player' && o.target.playerId === 'p1')!;
    stHLife = mustAct(stHLife, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stHLife.pendingChoice!.id, selectedIds: [selfOpt.id] });
    stHLife = resolveAllStackStrict(stHLife);
    expect(stHLife.players[0].life).toBe(46);

    // 4. Rakdos Charm Mode #2: each creature deals 1 damage to its controller
    const rakdosCharm = mkCard({
      name: 'Rakdos Charm',
      manaCost: '{B}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: "Choose one —\n• Exile target player's graveyard.\n• Destroy target artifact.\n• Each creature deals 1 damage to its controller.",
      colors: ['B', 'R'],
    });
    let stRc = setupMainPhase();
    addCard(stRc, mkCard({ name: 'P1 Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(stRc, mkCard({ name: 'P2 Elf 1', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p2');
    addCard(stRc, mkCard({ name: 'P2 Elf 2', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p2');
    addCard(stRc, mkCard({ name: 'P2 Elf 3', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p2');
    const rcId = addCard(stRc, rakdosCharm, 'hand', 'p1');
    stRc = mustAct(stRc, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rcId });
    stRc = mustAct(stRc, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stRc.pendingChoice!.id, selectedIds: ['mode_2'] });
    stRc = resolveAllStackStrict(stRc);
    expect(stRc.players[0].life).toBe(39);
    expect(stRc.players[1].life).toBe(37);

    // 5. You See a Guard Approach Mode #0 (tap) and Mode #1 (hexproof)
    const guardCard = mkCard({
      name: 'You See a Guard Approach',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText:
        "Choose one —\n• Distract the Guard — Tap target creature.\n• Hide — Target creature you control gains hexproof until end of turn. (It can't be the target of spells or abilities your opponents control.)",
      colors: ['U'],
    });
    let stG0 = setupMainPhase();
    const oppGuardTarget = addCard(stG0, mkCard({ name: 'Sentry', typeLine: 'Creature — Soldier', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const g0Id = addCard(stG0, guardCard, 'hand', 'p1');
    stG0 = mustAct(stG0, { type: 'CAST_SPELL', playerId: 'p1', instanceId: g0Id });
    stG0 = mustAct(stG0, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stG0.pendingChoice!.id, selectedIds: ['mode_0'] });
    const g0Opt = stG0.pendingChoice!.options.find((o) => o.instanceId === oppGuardTarget)!;
    stG0 = mustAct(stG0, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stG0.pendingChoice!.id, selectedIds: [g0Opt.id] });
    stG0 = resolveAllStackStrict(stG0);
    expect(stG0.cards[oppGuardTarget].tapped).toBe(true);

    let stG1 = setupMainPhase();
    const ownHideTarget = addCard(stG1, mkCard({ name: 'Rogue', typeLine: 'Creature — Rogue', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const g1Id = addCard(stG1, guardCard, 'hand', 'p1');
    stG1 = mustAct(stG1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: g1Id });
    stG1 = mustAct(stG1, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stG1.pendingChoice!.id, selectedIds: ['mode_1'] });
    const g1Opt = stG1.pendingChoice!.options.find((o) => o.instanceId === ownHideTarget)!;
    stG1 = mustAct(stG1, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stG1.pendingChoice!.id, selectedIds: [g1Opt.id] });
    stG1 = resolveAllStackStrict(stG1);
    expect(getEffectiveKeywords(stG1, ownHideTarget)).toContain('Hexproof');

    // Sanity check: compileModalModeClauses has 0 manual_fallback across all 11 cards' bullets!
    for (const c of [pyroblast, grabCard, heliodCard, rakdosCharm, guardCard]) {
      const mSpec = parseModalChoices(c.oracleText, c.typeLine)!;
      for (const m of mSpec.modes) {
        const effs = compileModalModeClauses(c, [m.text]);
        expect(
          effs.some((e) => e.actions.some((a) => a.type === 'manual_fallback')),
          `Unexpected manual_fallback on ${c.name} #${m.index}`
        ).toBe(false);
      }
    }
  });
});

describe('Round 2 Adversarial Review Regression Suite (All 7 P0/P1 & 5 P2 Items)', () => {
  it('[P0 #1] Dihada (-3) obeys CR 712.8a front-face-only Legendary check for DFC/MDFC cards & logs post-replacement Treasure count', () => {
    let state = setupMainPhase();
    const dihadaId = addCard(state, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    // Non-legendary front face / Legendary back face -> MUST go to graveyard and create 1 Treasure!
    const westvale = addCard(
      state,
      mkCard({
        name: 'Westvale Abbey // Ormendahl, Profane Prince',
        typeLine: 'Land // Legendary Creature — Demon',
        layout: 'transform',
        cardFaces: [
          { name: 'Westvale Abbey', manaCost: '', typeLine: 'Land', oracleText: '{T}: Add {C}.', colors: [] },
          { name: 'Ormendahl, Profane Prince', manaCost: '', typeLine: 'Legendary Creature — Demon', oracleText: 'Flying, lifelink, indestructible, haste', colors: ['B'], power: '9', toughness: '7' },
        ],
      }),
      'library',
      'p1'
    );
    // Legendary front face / Non-legendary back face -> MUST go to hand and create 0 Treasures!
    const extus = addCard(
      state,
      mkCard({
        name: 'Extus, Oriq Overlord // Awaken the Blood Avatar',
        typeLine: 'Legendary Creature — Human Warlock // Sorcery',
        layout: 'modal_dfc',
        cardFaces: [
          { name: 'Extus, Oriq Overlord', manaCost: '{1}{W}{B}{B}', typeLine: 'Legendary Creature — Human Warlock', oracleText: 'Double strike', colors: ['W', 'B'], power: '2', toughness: '4' },
          { name: 'Awaken the Blood Avatar', manaCost: '{6}{B}{R}', typeLine: 'Sorcery', oracleText: 'Each opponent sacrifices a creature.', colors: ['B', 'R'] },
        ],
      }),
      'library',
      'p1'
    );
    addCard(
      state,
      mkCard({
        name: 'Doubling Season',
        manaCost: '{4}{G}',
        cmc: 5,
        typeLine: 'Enchantment',
        oracleText: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
        colors: ['G'],
      }),
      'battlefield',
      'p1'
    );
    state.zones.libraries.p1 = [westvale, extus];

    state = mustAct(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dihadaId, abilityIndex: 1 });
    state = resolveAllStackStrict(state);

    expect(state.cards[westvale].zone).toBe('graveyard');
    expect(state.cards[extus].zone).toBe('hand');
    // 1 card in GY * Doubling Season = 2 Treasures, and log reports actual 2 Treasures!
    expect(state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Treasure')).toHaveLength(2);
    expect(state.log.some((e) => e.message.includes('creates 2 Treasure token(s)'))).toBe(true);
  });

  it('[P0 #2] Untimely Malfunction Mode #1 compiles to real deflecting_swat: illegal on empty stack, redirects Lightning Bolt away from own creature', () => {
    const untimely = mkCard({
      name: 'Untimely Malfunction',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        "Choose one —\n• Destroy target artifact.\n• Change the target of target spell or ability with a single target.\n• One or two target creatures can't block this turn.",
      colors: ['R'],
    });
    const mode1Effs = compileModalModeClauses(untimely, [
      'Change the target of target spell or ability with a single target.',
    ]);
    expect(mode1Effs.flatMap((e) => e.actions)).toEqual([
      { type: 'scripted_handler', scriptId: 'deflecting_swat' },
    ]);
    expect(getRequiredTargetKind(mode1Effs)).toBe('spell_or_ability');

    // Empty board & empty stack -> NO legal modes -> cast rejected!
    let emptySt = setupMainPhase();
    const emptySp = addCard(emptySt, untimely, 'hand', 'p1');
    const modalSpec = parseModalChoices(untimely.oracleText, untimely.typeLine)!;
    expect(getLegalModalModeIndices(emptySt, 'p1', untimely, modalSpec)).toEqual([]);
    expect(applyAction(emptySt, { type: 'CAST_SPELL', playerId: 'p1', instanceId: emptySp }).ok).toBe(false);

    // Bob casts Lightning Bolt targeting Alice's Bear -> Alice casts Untimely Malfunction Mode #1 to redirect Bolt!
    let st = setupMainPhase();
    const aliceBear = addCard(st, mkCard({ name: 'Alice Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p1');
    const bobBear = addCard(st, mkCard({ name: 'Bob Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p2');
    const boltCard = mkCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
    });
    const boltId = addCard(st, boltCard, 'hand', 'p2');
    const umId = addCard(st, untimely, 'hand', 'p1');

    // Give priority to p2 to cast Bolt on Alice's Bear
    st.priorityPlayerIndex = 1;
    st = mustAct(st, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: aliceBear }],
    });
    st = mustAct(st, { type: 'PASS_PRIORITY', playerId: 'p2' }); // Priority passes to p1
    const boltStackId = st.stack[0].id;

    // Alice responds with Untimely Malfunction interactively -> Mode #1 -> targets Bolt!
    st = mustAct(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: umId });
    expect(st.pendingChoice!.options.map((o) => o.id)).toContain('mode_1');
    st = mustAct(st, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: st.pendingChoice!.id,
      selectedIds: ['mode_1'],
    });
    expect(st.pendingChoice?.kind).toBe('targeting');
    const boltOpt = st.pendingChoice!.options.find((o) => o.target?.type === 'stack' && o.target.stackItemId === boltStackId)!;
    expect(boltOpt).toBeDefined();
    st = mustAct(st, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: st.pendingChoice!.id,
      selectedIds: [boltOpt.id],
    });
    st = resolveAllStackStrict(st);
    // Bolt was redirected away from Alice's Bear (so Alice's Bear survives, and Bob's Bear or Bob took the 3 damage!)
    expect(st.cards[aliceBear].zone).toBe('battlefield');
    expect(st.cards[bobBear].zone === 'graveyard' || st.players[1].life === 37).toBe(true);
  });

  it('[P0 #3] Pyroblast uses isSpellUncounterable (Lier on stack countered; Cavern of Souls blue creature uncounterable) and respects protection from red', () => {
    const pyroblast = mkCard({
      name: 'Pyroblast',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: "Choose one —\n• Counter target spell if it's blue.\n• Destroy target permanent if it's blue.",
      colors: ['R'],
    });

    // 1. Lier, Disciple of the Drowned ON THE STACK CAN be countered by Pyroblast!
    let stLier = setupMainPhase();
    const lierCard = mkCard({
      name: 'Lier, Disciple of the Drowned',
      manaCost: '{3}{U}{U}',
      cmc: 5,
      typeLine: 'Legendary Creature — Human Wizard',
      power: '3',
      toughness: '4',
      oracleText: "Spells can't be countered.\nEach instant and sorcery card in your graveyard has flashback.",
      colors: ['U'],
    });
    const lierId = addCard(stLier, lierCard, 'hand', 'p2');
    const pyro1 = addCard(stLier, pyroblast, 'hand', 'p1');
    stLier.activePlayerIndex = 1;
    stLier.priorityPlayerIndex = 1;
    stLier = mustAct(stLier, { type: 'CAST_SPELL', playerId: 'p2', instanceId: lierId });
    stLier = mustAct(stLier, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const lierStackId = stLier.stack[0].id;
    stLier = mustAct(stLier, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: pyro1,
      chosenModes: [0],
      targets: [{ type: 'stack', stackItemId: lierStackId }],
    });
    stLier = resolveAllStackStrict(stLier);
    expect(stLier.cards[lierId].zone).toBe('graveyard');

    // 2. Blue creature cast with Cavern of Souls (`__cavern_uncounterable:1`) CANNOT be countered by Pyroblast!
    let stCav = setupMainPhase();
    const blueCrea = addCard(
      stCav,
      mkCard({ name: 'Azure Drake', manaCost: '{3}{U}', cmc: 4, typeLine: 'Creature — Drake', power: '2', toughness: '4', colors: ['U'] }),
      'hand',
      'p2'
    );
    const pyro2 = addCard(stCav, pyroblast, 'hand', 'p1');
    stCav.activePlayerIndex = 1;
    stCav.priorityPlayerIndex = 1;
    stCav = mustAct(stCav, { type: 'CAST_SPELL', playerId: 'p2', instanceId: blueCrea });
    setInternalTag(stCav.cards[blueCrea], 'cavern_uncounterable', '1');
    stCav = mustAct(stCav, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const drakeStackId = stCav.stack[0].id;
    stCav = mustAct(stCav, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: pyro2,
      chosenModes: [0],
      targets: [{ type: 'stack', stackItemId: drakeStackId }],
    });
    stCav = resolveAllStackStrict(stCav);
    expect(stCav.cards[blueCrea].zone).toBe('battlefield');

    // 3. Protection from red blue permanent is NOT targetable at cast time AND NOT auto-picked on resolution!
    let stProt = setupMainPhase();
    const proRedBlue = addCard(
      stProt,
      mkCard({
        name: 'Master of Waves',
        typeLine: 'Creature — Merfolk Wizard',
        power: '2',
        toughness: '1',
        colors: ['U'],
        keywords: ['Protection from red'],
        oracleText: 'Protection from red',
      }),
      'battlefield',
      'p2'
    );
    const pyro3 = addCard(stProt, pyroblast, 'hand', 'p1');
    // Only Pro-Red permanent on board -> cast rejected (no legal target)!
    expect(applyAction(stProt, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pyro3, chosenModes: [1] }).ok).toBe(false);
    // Add a non-blue permanent so cast is legal -> targeting prompt MUST exclude Master of Waves, and auto-pick on resolution MUST also skip it!
    const redPerm = addCard(stProt, mkCard({ name: 'Goblin Guide', typeLine: 'Creature — Goblin', power: '2', toughness: '2', colors: ['R'] }), 'battlefield', 'p2');
    stProt = mustAct(stProt, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pyro3, chosenModes: [1] });
    expect(stProt.pendingChoice?.kind).toBe('targeting');
    expect(stProt.pendingChoice!.options.map((o) => o.instanceId)).toEqual([redPerm]);
    // Verify resolution auto-pick path with empty targets ALSO skips Pro-Red Master of Waves!
    stProt.pendingChoice = null;
    stProt = resolveAllStackStrict(stProt);
    expect(stProt.cards[proRedBlue].zone).toBe('battlefield');
    expect(stProt.cards[redPerm].zone).toBe('battlefield');
  });

  it("[P0 #4] Heliod's Intervention honors Layer-4 Mycosynth Lattice artifacts and NEVER silently retargets an unselected Sol Ring", () => {
    const heliodCard = mkCard({
      name: "Heliod's Intervention",
      manaCost: '{X}{W}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Destroy X target artifacts and/or enchantments.\n• Target player gains twice X life.',
      colors: ['W'],
    });
    let st = setupMainPhase();
    addCard(
      st,
      mkCard({
        name: 'Mycosynth Lattice',
        manaCost: '{6}',
        cmc: 6,
        typeLine: 'Artifact',
        oracleText: 'All permanents are artifacts in addition to their other types.',
      }),
      'battlefield',
      'p1'
    );
    const oppBear = addCard(st, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p2');
    const oppRing = addCard(st, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const hId = addCard(st, heliodCard, 'hand', 'p1');

    st = mustAct(st, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: hId,
      xValue: 1,
      chosenModes: [0],
      targets: [{ type: 'card', instanceId: oppBear }],
    });
    st = resolveAllStackStrict(st);
    expect(st.cards[oppBear].zone).toBe('graveyard');
    expect(st.cards[oppRing].zone).toBe('battlefield');
  });

  it('[P0 #5] Return of the Wildspeaker obeys CR 613.3: Changeling under Humility is STILL Human (Mode #0 draws 0, Mode #1 keeps it 1/1)', () => {
    const wildspeaker = mkCard({
      name: 'Return of the Wildspeaker',
      manaCost: '{4}{G}',
      cmc: 5,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Draw cards equal to the greatest power among non-Human creatures you control.\n• Non-Human creatures you control get +3/+3 until end of turn.',
      colors: ['G'],
    });
    const humilityCard = mkCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
    });
    const changelingCard = mkCard({
      name: 'Universal Automaton',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact Creature — Shapeshifter',
      power: '1',
      toughness: '1',
      keywords: ['Changeling'],
      oracleText: 'Changeling (This card is every creature type.)',
    });

    // Mode #0 under Humility: Changeling is still Human -> draws 0!
    let st0 = setupMainPhase();
    addCard(st0, humilityCard, 'battlefield', 'p2');
    addCard(st0, changelingCard, 'battlefield', 'p1');
    const sp0 = addCard(st0, wildspeaker, 'hand', 'p1');
    const handBefore = st0.zones.hands.p1.length - 1;
    st0 = mustAct(st0, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp0 });
    st0 = mustAct(st0, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st0.pendingChoice!.id, selectedIds: ['mode_0'] });
    st0 = resolveAllStackStrict(st0);
    expect(st0.zones.hands.p1.length).toBe(handBefore);

    // Mode #1 under Humility: Changeling is still Human -> stays 1/1!
    let st1 = setupMainPhase();
    addCard(st1, humilityCard, 'battlefield', 'p2');
    const chId = addCard(st1, changelingCard, 'battlefield', 'p1');
    const sp1 = addCard(st1, wildspeaker, 'hand', 'p1');
    st1 = mustAct(st1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sp1 });
    st1 = mustAct(st1, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: st1.pendingChoice!.id, selectedIds: ['mode_1'] });
    st1 = resolveAllStackStrict(st1);
    expect(getEffectivePowerToughness(st1, chId)?.power).toBe(1);
    expect(getEffectivePowerToughness(st1, chId)?.toughness).toBe(1);
  });

  it('[P1 #6] Grab the Reins does NOT untap stolen tapped creature AND interactive Entwine chains Mode 0 + Mode 1 target prompts cleanly', () => {
    const grabCard = mkCard({
      name: 'Grab the Reins',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Instant',
      oracleText:
        "Choose one —\n• Until end of turn, you gain control of target creature and it gains haste.\n• Sacrifice a creature. Grab the Reins deals damage equal to that creature's power to any target.\nEntwine {2}{R}",
      colors: ['R'],
    });

    // 1. Stealing a TAPPED creature leaves it TAPPED!
    let stTap = setupMainPhase();
    const tappedOpp = addCard(stTap, mkCard({ name: 'Tapped Giant', typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'battlefield', 'p2', { tapped: true });
    const grTap = addCard(stTap, grabCard, 'hand', 'p1');
    stTap = mustAct(stTap, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: grTap,
      chosenModes: [0],
      targets: [{ type: 'card', instanceId: tappedOpp }],
    });
    stTap = resolveAllStackStrict(stTap);
    expect(stTap.cards[tappedOpp].controllerId).toBe('p1');
    expect(stTap.cards[tappedOpp].tapped).toBe(true);
    expect(getEffectiveKeywords(stTap, tappedOpp)).toContain('Haste');

    // 2. Interactive Entwine (`['mode_0', 'mode_1']`): prompts creature target for Mode 0, THEN chains 'any' target for Mode 1!
    let stEnt = setupMainPhase();
    const oppGiant = addCard(stEnt, mkCard({ name: 'Opp Giant', typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'battlefield', 'p2');
    const grEnt = addCard(stEnt, grabCard, 'hand', 'p1');
    stEnt = mustAct(stEnt, { type: 'CAST_SPELL', playerId: 'p1', instanceId: grEnt });
    expect(stEnt.pendingChoice?.kind).toBe('modal');
    stEnt = mustAct(stEnt, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: stEnt.pendingChoice!.id,
      selectedIds: ['mode_0', 'mode_1'],
    });
    // Prompt 1: creature target for Mode 0
    expect(stEnt.pendingChoice?.kind).toBe('targeting');
    const giantOpt = stEnt.pendingChoice!.options.find((o) => o.instanceId === oppGiant)!;
    expect(giantOpt).toBeDefined();
    stEnt = mustAct(stEnt, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: stEnt.pendingChoice!.id,
      selectedIds: [giantOpt.id],
    });
    // Prompt 2 (chained!): 'any' target for Mode 1 -> pick Bob's face (p2)!
    expect(stEnt.pendingChoice?.kind).toBe('targeting');
    const bobOpt = stEnt.pendingChoice!.options.find((o) => o.target?.type === 'player' && o.target.playerId === 'p2')!;
    expect(bobOpt).toBeDefined();
    stEnt = mustAct(stEnt, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: stEnt.pendingChoice!.id,
      selectedIds: [bobOpt.id],
    });
    expect(stEnt.pendingChoice).toBeNull();
    stEnt = resolveAllStackStrict(stEnt);
    expect(stEnt.cards[oppGiant].zone).toBe('graveyard');
    expect(stEnt.players[1].life).toBe(34);
  });

  it('[P1 #7] Your Temple Is Under Attack Mode #1 strictly requires opponent target (rejects self, offers only opponents, blocked by Leyline of Sanctity)', () => {
    const templeCard = mkCard({
      name: 'Your Temple Is Under Attack',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Pray for Protection — Creatures you control gain indestructible until end of turn.\n• Strike a Deal — You and target opponent each draw two cards.',
      colors: ['W'],
    });

    // 1. Self-targeting Mode #1 is rejected!
    let stSelf = setupMainPhase();
    const spSelf = addCard(stSelf, templeCard, 'hand', 'p1');
    const selfCast = applyAction(stSelf, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: spSelf,
      chosenModes: [1],
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    expect(selfCast.ok).toBe(false);

    // 2. Interactive Mode #1 targeting prompt offers ONLY opponent p2 (never p1)!
    let stInt = setupMainPhase();
    const spInt = addCard(stInt, templeCard, 'hand', 'p1');
    stInt = mustAct(stInt, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spInt });
    stInt = mustAct(stInt, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: stInt.pendingChoice!.id, selectedIds: ['mode_1'] });
    expect(stInt.pendingChoice?.kind).toBe('targeting');
    const offeredPlayerIds = stInt.pendingChoice!.options.map((o) => (o.target?.type === 'player' ? o.target.playerId : null));
    expect(offeredPlayerIds).toEqual(['p2']);

    // 3. With Leyline of Sanctity on Bob -> Mode #1 is NOT legal!
    let stLey = setupMainPhase();
    addCard(
      stLey,
      mkCard({
        name: 'Leyline of Sanctity',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'You have hexproof.',
        colors: ['W'],
      }),
      'battlefield',
      'p2'
    );
    const modalSpec = parseModalChoices(templeCard.oracleText, templeCard.typeLine)!;
    expect(getLegalModalModeIndices(stLey, 'p1', templeCard, modalSpec)).toEqual([0]);
  });

  it('[P2 #9-#12] Flavor guard, Rakdos Charm #0 player target, Dawn Charm #2 targets-you filter, Dihada +2 vs later Final Showdown, and Elspeth -3 Umbra Armor', () => {
    // P2 #9: Mechanical gating prefix ("Threshold — ") is NOT stripped!
    const threshCard = mkCard({ name: 'Test Modal', typeLine: 'Instant', oracleText: '' });
    const threshEffs = compileModalModeClauses(threshCard, ['Threshold — If seven or more cards are in your graveyard, draw three cards.']);
    expect(threshEffs.some((e) => e.actions.some((a) => a.type === 'manual_fallback'))).toBe(true);

    // P2 #10: Rakdos Charm Mode #0 requires 'player' target
    const rakdosCard = mkCard({ name: 'Rakdos Charm', typeLine: 'Instant', oracleText: '' });
    const rcMode0 = compileModalModeClauses(rakdosCard, ["Exile target player's graveyard."]);
    expect(getRequiredTargetKind(rcMode0)).toBe('player');

    // P2 #11: Dawn Charm Mode #2 counters Lightning Bolt targeting you, NOT Lightning Bolt targeting a creature!
    const dawnCharm = mkCard({
      name: 'Dawn Charm',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Prevent all combat damage that would be dealt this turn.\n• Regenerate target creature.\n• Counter target spell that targets you.',
      colors: ['W'],
    });
    const boltCard = mkCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
    });

    // Bolt targeting Alice -> Dawn Charm Mode #2 counters it!
    let stDcHit = setupMainPhase();
    const boltFace = addCard(stDcHit, boltCard, 'hand', 'p2');
    const dcHit = addCard(stDcHit, dawnCharm, 'hand', 'p1');
    stDcHit.priorityPlayerIndex = 1;
    stDcHit = mustAct(stDcHit, { type: 'CAST_SPELL', playerId: 'p2', instanceId: boltFace, targets: [{ type: 'player', playerId: 'p1' }] });
    stDcHit = mustAct(stDcHit, { type: 'PASS_PRIORITY', playerId: 'p2' });
    stDcHit = mustAct(stDcHit, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: dcHit,
      chosenModes: [2],
      targets: [{ type: 'stack', stackItemId: stDcHit.stack[0].id }],
    });
    stDcHit = resolveAllStackStrict(stDcHit);
    expect(stDcHit.players[0].life).toBe(40);

    // Bolt targeting a creature -> Dawn Charm Mode #2 does NOT counter it!
    let stDcMiss = setupMainPhase();
    const bearTgt = addCard(stDcMiss, mkCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const boltCrea = addCard(stDcMiss, boltCard, 'hand', 'p2');
    const dcMiss = addCard(stDcMiss, dawnCharm, 'hand', 'p1');
    stDcMiss.priorityPlayerIndex = 1;
    stDcMiss = mustAct(stDcMiss, { type: 'CAST_SPELL', playerId: 'p2', instanceId: boltCrea, targets: [{ type: 'card', instanceId: bearTgt }] });
    stDcMiss = mustAct(stDcMiss, { type: 'PASS_PRIORITY', playerId: 'p2' });
    stDcMiss = mustAct(stDcMiss, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: dcMiss,
      chosenModes: [2],
      targets: [{ type: 'stack', stackItemId: stDcMiss.stack[0].id }],
    });
    stDcMiss = resolveAllStackStrict(stDcMiss);
    expect(stDcMiss.cards[bearTgt].zone).toBe('graveyard');

    // P2 #12a: Dihada +2 vs later Final Showdown [0] (later Layer 6 ability removal strips Dihada's granted keywords!)
    let stFs = setupMainPhase();
    const dihadaFs = addCard(stFs, DIHADA_CARD, 'battlefield', 'p1', { counters: { loyalty: 5 } });
    const legFs = addCard(stFs, mkCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2', colors: ['W'] }), 'battlefield', 'p1');
    const finalShowdown = addCard(
      stFs,
      mkCard({
        name: 'Final Showdown',
        manaCost: '{W}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'Spree\n+ {1} — All creatures lose all abilities until end of turn.\n+ {1} — Choose a creature you control. It gains indestructible until end of turn.\n+ {3}{W}{W} — Destroy all creatures.',
        colors: ['W'],
      }),
      'hand',
      'p1'
    );
    stFs = mustAct(stFs, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: dihadaFs,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: legFs }],
    });
    stFs = resolveAllStackStrict(stFs);
    expect(getEffectiveKeywords(stFs, legFs)).toEqual(expect.arrayContaining(['Vigilance', 'Lifelink', 'Indestructible']));
    stFs = mustAct(stFs, { type: 'CAST_SPELL', playerId: 'p1', instanceId: finalShowdown, chosenModes: [0] });
    stFs = resolveAllStackStrict(stFs);
    expect(getEffectiveKeywords(stFs, legFs)).not.toContain('Indestructible');
    expect(getEffectiveKeywords(stFs, legFs)).not.toContain('Vigilance');
    expect(getEffectiveKeywords(stFs, legFs)).not.toContain('Lifelink');

    // P2 #12b: Elspeth -3 vs Umbra Armor -> Aura destroyed instead of 5/5 creature, creature survives, log reports 0 destroyed!
    let stUmbra = setupMainPhase();
    const elspethUmbra = addCard(stUmbra, ELSPETH_CARD, 'battlefield', 'p1', { counters: { loyalty: 4 } });
    const bigCrea = addCard(stUmbra, mkCard({ name: 'Craw Wurm', typeLine: 'Creature — Wurm', power: '6', toughness: '4', colors: ['G'] }), 'battlefield', 'p2');
    const hyenaUmbra = addCard(
      stUmbra,
      mkCard({
        name: 'Hyena Umbra',
        manaCost: '{W}',
        cmc: 1,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant creature\nEnchanted creature gets +1/+1 and has first strike.\nUmbra armor',
        keywords: ['Umbra armor'],
        colors: ['W'],
      }),
      'battlefield',
      'p2',
      { attachedTo: bigCrea }
    );
    stUmbra = mustAct(stUmbra, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethUmbra, abilityIndex: 1 });
    stUmbra = resolveAllStackStrict(stUmbra);
    expect(stUmbra.cards[bigCrea].zone).toBe('battlefield');
    expect(stUmbra.cards[hyenaUmbra].zone).toBe('graveyard');
  });
});
