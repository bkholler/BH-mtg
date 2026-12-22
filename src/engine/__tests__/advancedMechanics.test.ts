import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, GameState } from '@/types';
import { resolveCombatDamage } from '../combat';
import { createTokenCardInstance } from '../cardUtils';
import { resolveTopOfStack } from '../effects';
import {
  activateCycling,
  activateStandardTokenAbility,
  applyOverloadText,
  buildModalPendingChoice,
  canActivateCycling,
  canCastWithEscape,
  canCastWithFlashback,
  castWithFlashback,
  clearExpiredGoadsForPlayer,
  computeKickedManaCost,
  countSpellsCastThisTurn,
  createEvokeSacrificeTrigger,
  createStandardArtifactToken,
  createStormCopies,
  exileIfFlashback,
  getGoadConstraints,
  getMonarch,
  getSelectedModeClauses,
  goadCreature,
  handleMonarchCombatTransfer,
  handleMonarchEndStepDraw,
  handleMonarchPlayerLeftGame,
  isIndirectlyPhasedOut,
  isPhasedOut,
  parseAlternateCosts,
  parseCyclingCost,
  parseModalChoices,
  phaseInPlayerBoard,
  phaseOutPermanent,
  phaseOutPlayerBoard,
  resolveBlink,
  resolveCascade,
  resolveEvokeSacrifice,
  resolveFight,
  resolvePopulate,
  resolveProliferate,
  setMonarch,
  validateGoadAttackDeclarations,
} from '../mechanics';
import {
  activateLoyaltyAbility,
  canActivateLoyaltyAbility,
  checkPlaneswalkerSBA,
  damagePlaneswalker,
  getCurrentLoyalty,
  getStartingLoyalty,
  initPlaneswalkerCounters,
  LOYALTY_ACTIVATED_TURN_KEY,
  parseLoyaltyAbilities,
} from '../planeswalkers';
import { createGame } from '../reducer';
import { getInternalTagValue, hasInternalTag, moveCardToZone, setInternalTag } from '../sba';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
} from './testHelpers';

// ============================================================================
// Test Fixtures & Helpers
// ============================================================================

function createPlayingState(playerCount: 2 | 3 | 4 = 2, seed = 4242): GameState {
  const players = Array.from({ length: playerCount }, (_, idx) => {
    const pid = `p${idx + 1}`;
    const cmd = makeCard({
      name: `Commander ${idx + 1}`,
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Warrior',
      colors: ['G'],
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      power: '3',
      toughness: '3',
      canBeCommander: true,
    });
    const deck = makeSimpleDeck(`Deck ${idx + 1}`, cmd, [
      { card: CARDS.forest, quantity: 10 },
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.plains, quantity: 10 },
      { card: CARDS.grizzlyBears, quantity: 10 },
    ]);
    return {
      id: pid,
      uid: `u${idx + 1}`,
      name: `Player ${idx + 1}`,
      isBot: false,
      deck,
    };
  });

  const initial = createGame({ players, rngSeed: seed });
  const kept = keepAllHands(initial);
  return advanceToStep(kept, 'precombat_main', 1);
}

function addCardToZone(
  state: GameState,
  card: CardData,
  ownerId: string,
  zone: CardInstance['zone'],
  overrides?: Partial<CardInstance>
): CardInstance {
  const instanceId = overrides?.instanceId ?? `test_${Object.keys(state.cards).length + 1}`;
  const inst: CardInstance = {
    instanceId,
    card,
    ownerId,
    controllerId: overrides?.controllerId ?? ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: {},
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: false,
    automationTier: 'compiled',
    grantedKeywords: [],
    tempGrantedKeywords: [],
    enteredBattlefieldTurn: state.turnNumber,
    ...overrides,
  };
  state.cards[instanceId] = inst;
  if (zone === 'battlefield') {
    state.zones.battlefield.push(instanceId);
  } else if (zone === 'hand') {
    state.zones.hands[ownerId].push(instanceId);
  } else if (zone === 'graveyard') {
    state.zones.graveyards[ownerId].push(instanceId);
  } else if (zone === 'library') {
    state.zones.libraries[ownerId].unshift(instanceId);
  } else if (zone === 'exile') {
    state.zones.exile.push(instanceId);
  } else if (zone === 'command') {
    state.zones.command[ownerId].push(instanceId);
  }
  return inst;
}

const JACE_TMS = makeCard({
  name: 'Jace, the Mind Sculptor',
  manaCost: '{2}{U}{U}',
  cmc: 4,
  typeLine: 'Legendary Planeswalker — Jace',
  loyalty: '3',
  colors: ['U'],
  oracleText: [
    '+2: Look at the top card of target player\'s library. You may put that card on the bottom of that player\'s library.',
    '0: Draw three cards, then put two cards from your hand on top of your library in any order.',
    '−1: Return target creature to its owner\'s hand.',
    '−12: Exile all cards from target player\'s library, then that player shuffles their hand into their library.',
  ].join('\n'),
});

const LILIANA_X = makeCard({
  name: 'Liliana, Dreadhorde General Mock',
  manaCost: '{3}{B}{B}',
  cmc: 5,
  typeLine: 'Legendary Planeswalker — Liliana',
  loyalty: '4',
  colors: ['B'],
  oracleText: [
    'Whenever a creature you control dies, draw a card.',
    '+1: Create a 2/2 black Zombie creature token.',
    '-X: Target creature gets -X/-X until end of turn.',
    '-4: Each player sacrifices two creatures.',
  ].join('\n'),
});

const TEFERI_TIME_RAVELER = makeCard({
  name: 'Teferi, Time Raveler',
  manaCost: '{1}{W}{U}',
  cmc: 3,
  typeLine: 'Legendary Planeswalker — Teferi',
  loyalty: '4',
  colors: ['W', 'U'],
  oracleText: [
    'Each opponent can cast spells only any time they could cast a sorcery.',
    '+1: Until your next turn, you may cast sorcery spells as though they had flash.',
    '−3: Return up to one target artifact, creature, or enchantment to its owner\'s hand. Draw a card.',
  ].join('\n'),
});

// ============================================================================
// 1. Planeswalkers (CR 306 & CR 606)
// ============================================================================

describe('Planeswalkers (CR 306 & CR 606)', () => {
  it('parses +N, 0, -N, Unicode minus −N, and -X loyalty abilities cleanly while skipping static abilities', () => {
    const jaceAbilities = parseLoyaltyAbilities(JACE_TMS);
    expect(jaceAbilities).toHaveLength(4);
    expect(jaceAbilities.map((a) => ({ idx: a.index, delta: a.delta, isX: a.isX, raw: a.rawCost }))).toEqual([
      { idx: 0, delta: 2, isX: false, raw: '+2' },
      { idx: 1, delta: 0, isX: false, raw: '0' },
      { idx: 2, delta: -1, isX: false, raw: '-1' },
      { idx: 3, delta: -12, isX: false, raw: '-12' },
    ]);

    const lilianaAbilities = parseLoyaltyAbilities(LILIANA_X);
    expect(lilianaAbilities).toHaveLength(3);
    expect(lilianaAbilities[0]).toMatchObject({ index: 0, delta: 1, isX: false, rawCost: '+1' });
    expect(lilianaAbilities[1]).toMatchObject({ index: 1, delta: 0, isX: true, xSign: -1, rawCost: '-X' });
    expect(lilianaAbilities[2]).toMatchObject({ index: 2, delta: -4, isX: false, rawCost: '-4' });

    const teferiAbilities = parseLoyaltyAbilities(TEFERI_TIME_RAVELER);
    expect(teferiAbilities).toHaveLength(2);
    expect(teferiAbilities[0].delta).toBe(1);
    expect(teferiAbilities[1].delta).toBe(-3);
  });

  it('parses starting loyalty and initializes ETB counters with replacement multiplier support (Doubling Season / Vorinclex)', () => {
    expect(getStartingLoyalty(JACE_TMS)).toBe(3);
    expect(getStartingLoyalty(CARDS.grizzlyBears)).toBe(0);

    const state = createPlayingState(2);
    const pw = addCardToZone(state, TEFERI_TIME_RAVELER, 'p1', 'battlefield');

    const normal = initPlaneswalkerCounters(pw);
    expect(getCurrentLoyalty(normal)).toBe(4);
    expect(getCurrentLoyalty(pw)).toBe(0); // Pure: original not mutated

    // Doubling Season (2x) applies to ETB starting loyalty (CR 306.5b / 122.6)
    const doubled = initPlaneswalkerCounters(pw, { multiplier: 2 });
    expect(getCurrentLoyalty(doubled)).toBe(8);

    // Opponent's Vorinclex halves rounded down: floor(3 * 0.5) = 1; floor(1 * 0.5) = 0
    const jace = addCardToZone(state, JACE_TMS, 'p1', 'battlefield');
    expect(getCurrentLoyalty(initPlaneswalkerCounters(jace, { multiplier: 0.5 }))).toBe(1);

    const oneLoyaltyPw = addCardToZone(
      state,
      makeCard({ name: 'Fragile Walker', typeLine: 'Legendary Planeswalker', loyalty: '1' }),
      'p1',
      'battlefield'
    );
    const halvedToZero = initPlaneswalkerCounters(oneLoyaltyPw, { multiplier: 0.5 });
    expect(getCurrentLoyalty(halvedToZero)).toBe(0);
    expect(halvedToZero.counters['loyalty']).toBeUndefined();
  });

  it('enforces sorcery speed, priority, controller, once-per-turn, and sufficient loyalty (CR 306.5d / 606.3 / 606.6)', () => {
    const state = createPlayingState(2);
    const jace = addCardToZone(state, JACE_TMS, 'p1', 'battlefield');
    state.cards[jace.instanceId] = initPlaneswalkerCounters(jace);

    // Legal in active player's precombat_main with empty stack & priority
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(true); // +2
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 1)).toBe(true); // 0
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 2)).toBe(true); // -1 (3 >= 1)

    // Rejected: insufficient loyalty (-12 with only 3 loyalty)
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 3)).toBe(false);

    // Rejected: non-controller trying to activate
    expect(canActivateLoyaltyAbility(state, 'p2', jace.instanceId, 0)).toBe(false);

    // Rejected: non-main phase (combat)
    state.step = 'declare_attackers';
    state.phase = 'combat';
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(false);

    // Allowed in postcombat_main
    state.step = 'postcombat_main';
    state.phase = 'postcombat_main';
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(true);

    // Rejected when stack is non-empty
    state.stack.push({
      id: 'dummy_stk',
      kind: 'spell',
      sourceInstanceId: 'dummy',
      controllerId: 'p2',
      cardName: 'Opt',
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: state.turnNumber,
    });
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(false);
    state.stack.pop();

    // Rejected when active player does not hold priority
    state.priorityPlayerIndex = 1;
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(false);
    state.priorityPlayerIndex = 0;

    // Rejected on opponent's turn even during opponent's main phase
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 1;
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(false);
    state.activePlayerIndex = 0;
    state.priorityPlayerIndex = 0;

    // Activate +2: loyalty goes from 3 -> 5 (cost is exact, NEVER doubled, and does NOT pollute card.counters!)
    const act1 = activateLoyaltyAbility(state, 'p1', jace.instanceId, 0);
    expect(act1.ok).toBe(true);
    expect(act1.newLoyalty).toBe(5);
    expect(getCurrentLoyalty(state.cards[jace.instanceId])).toBe(5);
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0].kind).toBe('activated_ability');
    expect(hasInternalTag(state.cards[jace.instanceId], LOYALTY_ACTIVATED_TURN_KEY)).toBe(true);
    expect(Object.keys(state.cards[jace.instanceId].counters)).toEqual(['loyalty']);

    // Pop stack so stack is empty again — still blocked because already activated this turn!
    state.stack.pop();
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 1)).toBe(false);
    const secondAttempt = activateLoyaltyAbility(state, 'p1', jace.instanceId, 1);
    expect(secondAttempt.ok).toBe(false);
    expect(getCurrentLoyalty(state.cards[jace.instanceId])).toBe(5);

    // Next turn: once-per-turn resets automatically
    state.turnNumber += 1;
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 2)).toBe(true);

    // Same-turn bounce & recast (CR 400.7): initPlaneswalkerCounters clears stale loyalty_activated_turn tag
    const act2 = activateLoyaltyAbility(state, 'p1', jace.instanceId, 0);
    expect(act2.ok).toBe(true);
    state.stack = [];
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(false);
    moveCardToZone(state, jace.instanceId, 'hand');
    moveCardToZone(state, jace.instanceId, 'battlefield', { toOwnerId: 'p1' });
    state.cards[jace.instanceId] = initPlaneswalkerCounters(state.cards[jace.instanceId]);
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(true);
  });

  it('handles -X loyalty validation and moves Planeswalker to owner GY on 0 loyalty while keeping ability on stack (CR 113.7a / 704.5i)', () => {
    const state = createPlayingState(2);
    const liliana = addCardToZone(state, LILIANA_X, 'p1', 'battlefield');
    state.cards[liliana.instanceId] = initPlaneswalkerCounters(liliana); // 4 loyalty

    // -X with X = 5 (> 4) or X = -1 rejected
    expect(canActivateLoyaltyAbility(state, 'p1', liliana.instanceId, 1, 5)).toBe(false);
    expect(canActivateLoyaltyAbility(state, 'p1', liliana.instanceId, 1, -1)).toBe(false);
    // -X with X = 0 is legal
    expect(canActivateLoyaltyAbility(state, 'p1', liliana.instanceId, 1, 0)).toBe(true);
    // -X with X = 4 (exact loyalty) is legal -> drops to 0 loyalty, dies via SBA, ability stays on stack!
    const res = activateLoyaltyAbility(state, 'p1', liliana.instanceId, 1, 4);
    expect(res.ok).toBe(true);
    expect(res.newLoyalty).toBe(0);
    expect(state.cards[liliana.instanceId].zone).toBe('graveyard');
    expect(state.zones.graveyards['p1']).toContain(liliana.instanceId);
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0].xValue).toBe(4);
  });

  it('damagePlaneswalker removes loyalty, sends stolen 0-loyalty walker to OWNER graveyard, and ignores Indestructible (CR 120.3c / 704.5i)', () => {
    const state = createPlayingState(2);
    const stolenWalker = addCardToZone(state, TEFERI_TIME_RAVELER, 'p1', 'battlefield', {
      controllerId: 'p2',
      grantedKeywords: ['Indestructible'],
    });
    state.cards[stolenWalker.instanceId] = initPlaneswalkerCounters(stolenWalker); // 4 loyalty

    // 2 damage -> survives at 2 loyalty
    const hit1 = damagePlaneswalker(state, stolenWalker.instanceId, 2);
    expect(hit1.damaged).toBe(true);
    expect(hit1.newLoyalty).toBe(2);
    expect(hit1.sentToGraveyard).toBe(false);
    expect(state.cards[stolenWalker.instanceId].zone).toBe('battlefield');

    // 5 more damage -> clamped to 0, goes to OWNER p1's graveyard despite Indestructible!
    const hit2 = damagePlaneswalker(state, stolenWalker.instanceId, 5);
    expect(hit2.newLoyalty).toBe(0);
    expect(hit2.sentToGraveyard).toBe(true);
    expect(state.cards[stolenWalker.instanceId].zone).toBe('graveyard');
    expect(state.zones.graveyards['p1']).toContain(stolenWalker.instanceId);
    expect(state.zones.graveyards['p2']).not.toContain(stolenWalker.instanceId);

    // 0-loyalty Commander Planeswalker goes to owner's Command Zone via checkPlaneswalkerSBA
    const cmdWalker = addCardToZone(state, JACE_TMS, 'p1', 'battlefield', { isCommander: true });
    const removed = checkPlaneswalkerSBA(state);
    expect(removed).toContain(cmdWalker.instanceId);
    expect(state.cards[cmdWalker.instanceId].zone).toBe('command');
    expect(state.zones.command['p1']).toContain(cmdWalker.instanceId);
  });
});

// ============================================================================
// 2. Modal Spells (CR 700.2)
// ============================================================================

describe('Modal Spells (CR 700.2)', () => {
  const borosCharmOracle = [
    'Choose one —',
    '• Boros Charm deals 4 damage to target player or planeswalker.',
    '• Permanents you control gain indestructible until end of turn.',
    '• Target creature gains double strike until end of turn.',
  ].join('\n');

  const farewellOracle = [
    'Choose one or more —',
    '• Exile all artifacts.',
    '• Exile all creatures.',
    '• Exile all enchantments.',
    '• Exile all graveyards.',
  ].join('\n');

  const austereCommandOracle = [
    'Choose two —',
    '• Destroy all artifacts.',
    '• Destroy all enchantments.',
    '• Destroy all creatures with mana value 3 or less.',
    '• Destroy all creatures with mana value 4 or greater.',
  ].join('\n');

  const upToTwoOracle = [
    'Choose up to two —',
    '• Draw a card.',
    '• Create a Treasure token.',
    '• Gain 3 life.',
  ].join('\n');

  const mysticConfluenceOracle = [
    'Choose three. You may choose the same mode more than once.',
    '• Counter target spell unless its controller pays {3}.',
    '• Return target creature to its owner\'s hand.',
    '• Draw a card.',
  ].join('\n');

  const demonicPactOracle = [
    'At the beginning of your upkeep, choose one that hasn\'t been chosen —',
    '• Demonic Pact deals 4 damage to any target and you gain 4 life.',
    '• Target opponent discards two cards.',
    '• Draw two cards.',
    '• You lose the game.',
  ].join('\n');

  it('parses Boros Charm, Farewell, Austere Command, and Choose-up-to-two cleanly', () => {
    const boros = parseModalChoices(borosCharmOracle)!;
    expect(boros.minSelections).toBe(1);
    expect(boros.maxSelections).toBe(1);
    expect(boros.modes).toHaveLength(3);

    const farewell = parseModalChoices(farewellOracle)!;
    expect(farewell.minSelections).toBe(1);
    expect(farewell.maxSelections).toBe(4);
    expect(farewell.modes).toHaveLength(4);

    const austere = parseModalChoices(austereCommandOracle)!;
    expect(austere.minSelections).toBe(2);
    expect(austere.maxSelections).toBe(2);

    const upToTwo = parseModalChoices(upToTwoOracle)!;
    expect(upToTwo.minSelections).toBe(0);
    expect(upToTwo.maxSelections).toBe(2);

    // Non-modal card returns null
    expect(parseModalChoices(CARDS.swordsToPlowshares.oracleText)).toBeNull();
  });

  it('builds a clean PendingChoice (kind: modal) and resolves selected modes in printed card order (CR 608.2c)', () => {
    const state = createPlayingState(2);
    const choice = buildModalPendingChoice({
      state,
      playerId: 'p1',
      cardName: 'Farewell',
      oracleText: farewellOracle,
      sourceInstanceId: 'fw_1',
    });

    expect(choice).not.toBeNull();
    expect(choice!.kind).toBe('modal');
    expect(choice!.minSelections).toBe(1);
    expect(choice!.maxSelections).toBe(4);
    expect(choice!.options).toHaveLength(4);

    // Selecting [3, 0, 3] deduplicates and sorts into printed order [0, 3]
    const clauses = getSelectedModeClauses(farewellOracle, [3, 0, 3]);
    expect(clauses).toEqual(['Exile all artifacts.', 'Exile all graveyards.']);

    // Boros Charm caps at 1 mode
    expect(getSelectedModeClauses(borosCharmOracle, [2, 0])).toEqual([
      'Boros Charm deals 4 damage to target player or planeswalker.',
    ]);

    // Duplicate-mode card (real Scryfall Mystic Confluence with NO dash!) allows repeating a mode
    const confluence = parseModalChoices(mysticConfluenceOracle)!;
    expect(confluence).not.toBeNull();
    expect(confluence.allowDuplicates).toBe(true);
    expect(confluence.minSelections).toBe(3);
    expect(confluence.maxSelections).toBe(3);
    expect(getSelectedModeClauses(mysticConfluenceOracle, [2, 2, 2])).toEqual([
      'Draw a card.',
      'Draw a card.',
      'Draw a card.',
    ]);

    // Real Scryfall Demonic Pact ("choose one that hasn't been chosen —")
    const pact = parseModalChoices(demonicPactOracle)!;
    expect(pact).not.toBeNull();
    expect(pact.minSelections).toBe(1);
    expect(pact.maxSelections).toBe(1);
    expect(pact.modes).toHaveLength(4);
  });
});

// ============================================================================
// 3. Storm (CR 702.40)
// ============================================================================

describe('Storm (CR 702.40)', () => {
  it('counts spells cast by ALL players this turn (not just active player) and pushes max(0, count - 1) copies above original', () => {
    const state = createPlayingState(4);
    // Active player p1 cast 2 spells (including Grapeshot), p2 cast 1 spell, p3 cast 2 spells, p4 cast 0 -> total 5!
    state.players[0].cardsCastThisTurn = 2;
    state.players[1].cardsCastThisTurn = 1;
    state.players[2].cardsCastThisTurn = 2;
    state.players[3].cardsCastThisTurn = 0;

    expect(countSpellsCastThisTurn(state)).toBe(5);

    const grapeshot = makeCard({
      name: 'Grapeshot',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Sorcery',
      colors: ['R'],
      keywords: ['Storm'],
      oracleText: 'Grapeshot deals 1 damage to any target.\nStorm',
    });
    const inst = addCardToZone(state, grapeshot, 'p1', 'stack');
    const originalItem = {
      id: 'stk_grapeshot',
      kind: 'spell' as const,
      sourceInstanceId: inst.instanceId,
      controllerId: 'p1',
      cardName: 'Grapeshot',
      card: grapeshot,
      targets: [{ type: 'player' as const, playerId: 'p2' }],
      automationTier: 'compiled' as const,
      createdAtTurn: state.turnNumber,
    };
    state.stack.push(originalItem);

    const copies = createStormCopies(state, originalItem);
    expect(copies).toHaveLength(4);
    expect(state.stack).toHaveLength(5);
    // Original is at bottom (index 0); 4 Storm copies sit ABOVE it (indices 1..4)
    expect(state.stack[0].id).toBe('stk_grapeshot');
    expect(state.stack[4].id).toBe('stk_grapeshot_storm_4');

    // Storm copies are NOT cast — must NOT increment cardsCastThisTurn!
    expect(countSpellsCastThisTurn(state)).toBe(5);

    // Resolving all 5 stack items deals 5 total damage to p2 and leaves original card cleanly in p1's graveyard!
    const lifeBefore = state.players[1].life;
    while (state.stack.length > 0) {
      resolveTopOfStack(state);
    }
    expect(state.players[1].life).toBe(lifeBefore - 5);
    expect(state.cards[inst.instanceId].zone).toBe('graveyard');
    expect(state.zones.graveyards['p1']).toContain(inst.instanceId);
  });

  it('creates 0 copies when the Storm spell is the first spell cast this turn', () => {
    const state = createPlayingState(2);
    state.players[0].cardsCastThisTurn = 1;
    state.players[1].cardsCastThisTurn = 0;

    const item = {
      id: 'stk_first',
      kind: 'spell' as const,
      sourceInstanceId: 'src_1',
      controllerId: 'p1',
      cardName: 'Tendrils of Agony',
      targets: [],
      automationTier: 'compiled' as const,
      createdAtTurn: state.turnNumber,
    };
    state.stack.push(item);

    const copies = createStormCopies(state, item);
    expect(copies).toHaveLength(0);
    expect(state.stack).toHaveLength(1);
  });
});

// ============================================================================
// 4. Cascade (CR 702.85)
// ============================================================================

describe('Cascade (CR 702.85)', () => {
  it('skips lands and >= MV spells, casts strictly < MV nonland onto stack, and puts rest on bottom deterministically', () => {
    const state = createPlayingState(2, 9999);
    const origIds = Object.keys(state.cards);

    // Place deterministic sequence at TOP of p1's library (index 0 = top)
    const untouchedCard = makeCard({ name: 'Bottom Keeper', manaCost: '{1}', cmc: 1, typeLine: 'Artifact' });
    const hitCard = makeCard({ name: 'Shardless Target', manaCost: '{2}{G}', cmc: 3, typeLine: 'Creature — Elf', power: '2', toughness: '2' });
    const equalCmc = makeCard({ name: 'Wrath Same MV', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Sorcery' });
    const higherCmc = makeCard({ name: 'Huge Dragon', manaCost: '{4}{R}{R}', cmc: 6, typeLine: 'Creature — Dragon', power: '6', toughness: '6' });
    const landCard = CARDS.forest;

    // Unshift in reverse order so index 0..4 are: landCard, higherCmc, equalCmc, hitCard, untouchedCard
    const untouched = addCardToZone(state, untouchedCard, 'p1', 'library');
    const hit = addCardToZone(state, hitCard, 'p1', 'library');
    const eq = addCardToZone(state, equalCmc, 'p1', 'library');
    const hi = addCardToZone(state, higherCmc, 'p1', 'library');
    const land = addCardToZone(state, landCard, 'p1', 'library');
    const allIds = [...origIds, untouched.instanceId, hit.instanceId, eq.instanceId, hi.instanceId, land.instanceId];

    const seedBefore = state.rngSeed;
    const castBefore = state.players[0].cardsCastThisTurn ?? 0;

    // Cascade from a MV 4 spell (e.g. Bloodbraid Elf)
    const res = resolveCascade(state, 'p1', 4);

    // Must skip land (MV 0), Huge Dragon (MV 6), and Wrath Same MV (MV 4 == 4), hitting Shardless Target (MV 3 < 4)!
    expect(res.hitInstanceId).toBe(hit.instanceId);
    expect(res.exiledInstanceIds).toEqual([
      land.instanceId,
      hi.instanceId,
      eq.instanceId,
      hit.instanceId,
    ]);
    expect(res.castStackItem).not.toBeNull();
    expect(res.castStackItem!.sourceInstanceId).toBe(hit.instanceId);
    expect(state.stack[state.stack.length - 1].sourceInstanceId).toBe(hit.instanceId);
    expect(state.cards[hit.instanceId].zone).toBe('stack');
    expect(state.players[0].cardsCastThisTurn).toBe(castBefore + 1);

    // Remaining 3 exiled cards go to BOTTOM of library; untouched card is now TOP (index 0)
    expect(res.bottomedInstanceIds).toHaveLength(3);
    expect(new Set(res.bottomedInstanceIds)).toEqual(new Set([land.instanceId, hi.instanceId, eq.instanceId]));
    const lib = state.zones.libraries['p1'];
    expect(lib[0]).toBe(untouched.instanceId);
    expect(lib.slice(-3)).toEqual(res.bottomedInstanceIds);
    expect(state.rngSeed).not.toBe(seedBefore);
    expect(state.zones.exile).toHaveLength(0);

    assertCardConservationInvariants(state, allIds);
  });

  it('puts all exiled cards (including hit) on bottom when player declines Cascade or when source MV is 0', () => {
    const state = createPlayingState(2, 1234);
    const zeroMvSpell = makeCard({ name: 'Ancestral Vision', manaCost: '', cmc: 0, typeLine: 'Sorcery' });
    const av = addCardToZone(state, zeroMvSpell, 'p1', 'library');

    // Declining Cascade on MV 1 -> finds Ancestral Vision (0 < 1), declines, puts on bottom
    const declined = resolveCascade(state, 'p1', 1, { acceptCast: false });
    expect(declined.hitInstanceId).toBe(av.instanceId);
    expect(declined.castStackItem).toBeNull();
    expect(state.stack).toHaveLength(0);
    expect(state.zones.libraries['p1'][state.zones.libraries['p1'].length - 1]).toBe(av.instanceId);

    // Source MV 0 -> no card has MV < 0; exiles entire library and puts all back in random order
    const libSizeBefore = state.zones.libraries['p1'].length;
    const miss = resolveCascade(state, 'p1', 0);
    expect(miss.hitInstanceId).toBeNull();
    expect(miss.castStackItem).toBeNull();
    expect(miss.bottomedInstanceIds).toHaveLength(libSizeBefore);
    expect(state.zones.libraries['p1']).toHaveLength(libSizeBefore);
    // Cascade fires cast_spell triggers (e.g. opponent's Rhystic Study)!
    const rhystic = addCardToZone(state, CARDS.rhysticStudy, 'p2', 'battlefield');
    const hit2Card = makeCard({ name: 'Sol Trigger Test', manaCost: '{1}', cmc: 1, typeLine: 'Artifact' });
    const hit2 = addCardToZone(state, hit2Card, 'p1', 'library');
    const res2 = resolveCascade(state, 'p1', 3);
    expect(res2.hitInstanceId).toBe(hit2.instanceId);
    expect(
      state.stack.some(
        (s) => s.kind === 'triggered_ability' && s.sourceInstanceId === rhystic.instanceId
      )
    ).toBe(true);
  });
});

// ============================================================================
// 5. Cycling (CR 702.29)
// ============================================================================

describe('Cycling (CR 702.29)', () => {
  const sharkTyphoon = makeCard({
    name: 'Shark Typhoon',
    manaCost: '{5}{U}',
    cmc: 6,
    typeLine: 'Enchantment',
    oracleText: 'Whenever you cast a noncreature spell, create an X/X blue Shark creature token with flying.\nCycling {X}{1}{U} ({X}{1}{U}, Discard this card: Draw a card.)',
  });

  const decreeOfPain = makeCard({
    name: 'Complicate Mock',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Instant',
    oracleText: 'Counter target spell unless its controller pays {3}.\nCycling {2} ({2}, Discard this card: Draw a card.)',
  });

  it('parses Cycling costs accurately and ignores Typecycling / reminder text', () => {
    expect(parseCyclingCost(decreeOfPain.oracleText)).toBe('{2}');
    expect(parseCyclingCost(sharkTyphoon.oracleText)).toBe('{X}{1}{U}');
    expect(parseCyclingCost('Plainscycling {2} ({2}, Discard this card: Search your library for a Plains card.)')).toBeNull();
    expect(parseCyclingCost('Whenever you cycle a card, draw a card.')).toBeNull();
  });

  it('pays cycling mana cost at instant speed, discards card to graveyard, and draws 1 card', () => {
    const state = createPlayingState(2);
    const card = addCardToZone(state, decreeOfPain, 'p1', 'hand');

    // No mana -> cannot cycle
    expect(canActivateCycling(state, 'p1', card.instanceId)).toBe(false);

    // Instant speed: works even on opponent's combat step with a spell on stack, as long as p1 has priority!
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 0;
    state.step = 'declare_attackers';
    state.players[0].manaPool.C = 2;

    expect(canActivateCycling(state, 'p1', card.instanceId)).toBe(true);

    const handBefore = state.zones.hands['p1'].length;
    const libBefore = state.zones.libraries['p1'].length;
    const res = activateCycling(state, 'p1', card.instanceId);

    expect(res.ok).toBe(true);
    expect(res.costPaid).toBe('{2}');
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.cards[card.instanceId].zone).toBe('graveyard');
    expect(state.zones.graveyards['p1']).toContain(card.instanceId);
    // Discarded 1, drew 1 -> net hand size unchanged, library decreased by 1
    expect(state.zones.hands['p1']).toHaveLength(handBefore);
    expect(state.zones.libraries['p1']).toHaveLength(libBefore - 1);
  });
});

// ============================================================================
// 6. Alternate & Additional Costs (Kicker, Overload, Evoke, Flashback, Escape)
// ============================================================================

describe('Alternate & Additional Costs (Kicker, Overload, Evoke, Flashback, Escape)', () => {
  it('parses Kicker/Multikicker and computes combined kicked mana cost', () => {
    const rite = parseAlternateCosts(
      'Kicker {5} (You may pay an additional {5} as you cast this spell.)\nCreate a token that\'s a copy of target creature.'
    );
    expect(rite.kicker).toEqual({ cost: '{5}', raw: 'Kicker {5}', isMultikicker: false });

    const combined = computeKickedManaCost('{2}{U}{U}', rite.kicker!.cost);
    expect(combined.generic).toBe(7);
    expect(combined.U).toBe(2);
    expect(combined.cmc).toBe(9);

    const multi = parseAlternateCosts('Multikicker {1}{G}\nPut a +1/+1 counter on target creature for each time it was kicked.');
    expect(multi.kicker?.isMultikicker).toBe(true);
    expect(computeKickedManaCost('{G}', multi.kicker!.cost, 3).cmc).toBe(7);
  });

  it('parses Overload and transforms "target" into "each" cleanly (Cyclonic Rift)', () => {
    const cycRiftText =
      'Return target nonland permanent you don\'t control to its owner\'s hand.\nOverload {6}{U} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each".)';
    const alt = parseAlternateCosts(cycRiftText);
    expect(alt.overload?.cost).toBe('{6}{U}');

    const overloaded = applyOverloadText(cycRiftText);
    expect(overloaded).toBe('Return each nonland permanent you don\'t control to its owner\'s hand.');
    expect(overloaded).not.toMatch(/\btarget\b/i);
  });

  it('parses Evoke and queues & resolves ETB sacrifice trigger (Mulldrifter)', () => {
    const state = createPlayingState(2);
    const mull = makeCard({
      ...CARDS.mulldrifter,
      oracleText: 'Flying\nWhen Mulldrifter enters the battlefield, draw two cards.\nEvoke {2}{U} (You may cast this spell for its evoke cost. If you do, it\'s sacrificed when it enters the battlefield.)',
    });

    const alt = parseAlternateCosts(mull.oracleText);
    expect(alt.evoke?.cost).toBe('{2}{U}');

    const land = addCardToZone(state, CARDS.island, 'p1', 'battlefield');
    const inst = addCardToZone(state, mull, 'p1', 'battlefield');
    const trigger = createEvokeSacrificeTrigger(state, inst.instanceId, 'p1');
    expect(trigger).not.toBeNull();
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0].kind).toBe('triggered_ability');
    expect(state.stack[0].compiledEffects?.[0].actions[0]).toEqual({
      type: 'scripted_handler',
      scriptId: 'evoke_sacrifice',
    });

    // CR 400.7: Blinking Mulldrifter in response to its Evoke trigger creates a new object -> stays alive!
    resolveBlink(state, inst.instanceId);
    expect(resolveEvokeSacrifice(state, inst.instanceId)).toBe(false);
    expect(state.cards[inst.instanceId].zone).toBe('battlefield');
    expect(state.cards[land.instanceId].zone).toBe('battlefield');

    // Without blinking, resolveEvokeSacrifice sacrifices Mulldrifter itself (NEVER the Island at battlefield[0]!)
    const inst2 = addCardToZone(state, mull, 'p1', 'battlefield');
    createEvokeSacrificeTrigger(state, inst2.instanceId, 'p1');
    const sacrificed = resolveEvokeSacrifice(state, inst2.instanceId);
    expect(sacrificed).toBe(true);
    expect(state.cards[inst2.instanceId].zone).toBe('graveyard');
    expect(state.zones.graveyards['p1']).toContain(inst2.instanceId);
    expect(state.cards[land.instanceId].zone).toBe('battlefield');
  });

  it('parses Flashback (including life cost & non-mana), casts from graveyard, and exiles instead of GY', () => {
    const state = createPlayingState(2);
    const faithless = makeCard({
      name: 'Faithless Looting',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards, then discard two cards.\nFlashback {2}{R} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
    });
    const deepAnalysis = makeCard({
      name: 'Deep Analysis',
      manaCost: '{3}{U}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: 'Target player draws two cards.\nFlashback—{1}{U}, Pay 3 life.',
    });
    const dreadReturn = makeCard({
      name: 'Dread Return',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: 'Return target creature card from your graveyard to the battlefield.\nFlashback—Sacrifice three creatures.',
    });
    const conflagrate = makeCard({
      name: 'Conflagrate',
      manaCost: '{X}{X}{R}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Conflagrate deals X damage divided as you choose among any number of targets.\nFlashback—{R}{R}, Discard X cards.',
    });
    const flashOfInsight = makeCard({
      name: 'Flash of Insight',
      manaCost: '{X}{1}{U}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Look at the top X cards of your library.\nFlashback—{1}{U}, Exile X blue cards from your graveyard.',
    });

    expect(parseAlternateCosts(faithless.oracleText).flashback).toMatchObject({ cost: '{2}{R}' });
    expect(parseAlternateCosts(deepAnalysis.oracleText).flashback).toMatchObject({ cost: '{1}{U}', lifeCost: 3 });
    expect(parseAlternateCosts(dreadReturn.oracleText).flashback).toMatchObject({ isNonManaCost: true });
    expect(parseAlternateCosts(conflagrate.oracleText).flashback).toMatchObject({ isNonManaCost: true });
    expect(parseAlternateCosts(flashOfInsight.oracleText).flashback).toMatchObject({ isNonManaCost: true });

    const flInst = addCardToZone(state, faithless, 'p1', 'graveyard');
    expect(canCastWithFlashback(state, 'p1', flInst.instanceId)).toBe(false); // No mana

    state.players[0].manaPool.R = 1;
    state.players[0].manaPool.C = 2;
    expect(canCastWithFlashback(state, 'p1', flInst.instanceId)).toBe(true);

    // Blocked while pendingChoice is open
    state.pendingChoice = {
      id: 'pc_block',
      kind: 'modal',
      playerId: 'p1',
      prompt: 'test',
      minSelections: 1,
      maxSelections: 1,
      options: [],
    };
    expect(canCastWithFlashback(state, 'p1', flInst.instanceId)).toBe(false);
    state.pendingChoice = null;

    // Fires cast_spell triggers (e.g. opponent's Rhystic Study)
    const rhystic = addCardToZone(state, CARDS.rhysticStudy, 'p2', 'battlefield');
    const castRes = castWithFlashback(state, 'p1', flInst.instanceId);
    expect(castRes.ok).toBe(true);
    expect(state.cards[flInst.instanceId].zone).toBe('stack');
    expect(
      state.stack.some(
        (s) => s.kind === 'triggered_ability' && s.sourceInstanceId === rhystic.instanceId
      )
    ).toBe(true);

    // Leaving stack (resolved or countered) exiles it instead of returning to graveyard!
    const exiled = exileIfFlashback(state, flInst.instanceId);
    expect(exiled).toBe(true);
    expect(state.cards[flInst.instanceId].zone).toBe('exile');
    expect(state.zones.exile).toContain(flInst.instanceId);
    expect(state.zones.graveyards['p1']).not.toContain(flInst.instanceId);

    // Non-mana / multi-part Flashback (Dread Return, Conflagrate, Flash of Insight) cannot be cast via simple mana-only path
    const drInst = addCardToZone(state, dreadReturn, 'p1', 'graveyard');
    const cfInst = addCardToZone(state, conflagrate, 'p1', 'graveyard');
    const fiInst = addCardToZone(state, flashOfInsight, 'p1', 'graveyard');
    state.players[0].manaPool.R = 4;
    state.players[0].manaPool.U = 4;
    expect(canCastWithFlashback(state, 'p1', drInst.instanceId)).toBe(false);
    expect(canCastWithFlashback(state, 'p1', cfInst.instanceId)).toBe(false);
    expect(canCastWithFlashback(state, 'p1', fiInst.instanceId)).toBe(false);

    // Exact life payment allowed per CR 119.4 (3 life for Deep Analysis's "Pay 3 life")
    const daInst = addCardToZone(state, deepAnalysis, 'p1', 'graveyard');
    state.stack = [];
    state.players[0].life = 3;
    state.players[0].manaPool.U = 2;
    expect(canCastWithFlashback(state, 'p1', daInst.instanceId)).toBe(true);
    state.players[0].life = 2;
    expect(canCastWithFlashback(state, 'p1', daInst.instanceId)).toBe(false);
  });

  it('parses Escape and requires N OTHER cards in graveyard (CR 702.138)', () => {
    const state = createPlayingState(2);
    const uro = makeCard({
      name: 'Uro, Titan of Nature\'s Wrath',
      manaCost: '{1}{G}{U}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elder Giant',
      power: '6',
      toughness: '6',
      oracleText: 'Escape—{G}{G}{U}{U}, Exile five other cards from your graveyard.',
    });

    const alt = parseAlternateCosts(uro.oracleText);
    expect(alt.escape).toMatchObject({ cost: '{G}{G}{U}{U}', exileCount: 5 });

    const uroInst = addCardToZone(state, uro, 'p1', 'graveyard');
    state.players[0].manaPool.G = 2;
    state.players[0].manaPool.U = 2;

    // Only 4 other cards in GY -> rejected!
    for (let i = 0; i < 4; i++) {
      addCardToZone(state, CARDS.forest, 'p1', 'graveyard');
    }
    expect(canCastWithEscape(state, 'p1', uroInst.instanceId)).toBe(false);

    // Add 5th other card -> legal! (and blocked when pendingChoice is open)
    addCardToZone(state, CARDS.forest, 'p1', 'graveyard');
    expect(canCastWithEscape(state, 'p1', uroInst.instanceId)).toBe(true);
    state.pendingChoice = {
      id: 'pc_esc',
      kind: 'modal',
      playerId: 'p1',
      prompt: 'test',
      minSelections: 1,
      maxSelections: 1,
      options: [],
    };
    expect(canCastWithEscape(state, 'p1', uroInst.instanceId)).toBe(false);
    state.pendingChoice = null;
  });
});

// ============================================================================
// 7. Proliferate (CR 701.27)
// ============================================================================

describe('Proliferate (CR 701.27)', () => {
  it('adds +1 only to existing real counters & poisoned players, ignores Shroud, skips 0-counter permanents & internal keys', () => {
    const state = createPlayingState(3);

    // Creature with Shroud owned by surviving opponent p3, with TWO counter types (+1/+1 and shield) + legacy internal key
    const shrouded = addCardToZone(state, CARDS.grizzlyBears, 'p3', 'battlefield', {
      grantedKeywords: ['Shroud'],
      counters: { '+1/+1': 2, shield: 1, '__legacy_flag': 1 },
    });
    // Planeswalker with loyalty + loyalty_activated_turn metadata
    const walker = addCardToZone(state, JACE_TMS, 'p1', 'battlefield', {
      counters: { loyalty: 3, [LOYALTY_ACTIVATED_TURN_KEY]: 1 },
    });
    // Creature with NO counters
    const vanilla = addCardToZone(state, CARDS.grizzlyBears, 'p1', 'battlefield');
    // Phased-out creature with counters (must be skipped!)
    const phased = addCardToZone(state, CARDS.grizzlyBears, 'p1', 'battlefield', {
      counters: { '+1/+1': 3 },
    });
    phaseOutPermanent(state, phased.instanceId);

    // Player poison states: p1 = 0, p2 = 9 (proliferate -> 10 lethal!), p3 = 2
    state.players[0].poison = 0;
    state.players[1].poison = 9;
    state.players[2].poison = 2;

    // Intentionally pass duplicate IDs to verify deduplication
    const res = resolveProliferate(
      state,
      'p1',
      [shrouded.instanceId, shrouded.instanceId, walker.instanceId, vanilla.instanceId, phased.instanceId],
      ['p1', 'p2', 'p2', 'p3']
    );

    // Shroud permanent was proliferated (Proliferate does NOT target!) — only real counters incremented
    expect(state.cards[shrouded.instanceId].counters['+1/+1']).toBe(3);
    expect(state.cards[shrouded.instanceId].counters['shield']).toBe(2);
    expect(state.cards[shrouded.instanceId].counters['__legacy_flag']).toBe(1); // Internal key untouched!

    // Planeswalker loyalty incremented, internal loyalty_activated_turn untouched!
    expect(state.cards[walker.instanceId].counters['loyalty']).toBe(4);
    expect(state.cards[walker.instanceId].counters[LOYALTY_ACTIVATED_TURN_KEY]).toBe(1);

    // 0-counter permanent untouched
    expect(Object.keys(state.cards[vanilla.instanceId].counters)).toHaveLength(0);

    // Phased-out permanent untouched
    expect(state.cards[phased.instanceId].counters['+1/+1']).toBe(3);

    // Poison: p1 (0) stayed 0! p2 (9 -> 10) eliminated by SBA! p3 (2 -> 3)!
    expect(state.players[0].poison).toBe(0);
    expect(state.players[1].poison).toBe(10);
    expect(state.players[1].eliminated).toBe(true);
    expect(state.players[1].eliminatedReason).toBe('poison');
    expect(state.players[2].poison).toBe(3);
    expect(res.proliferatedPlayers).toEqual(['p2', 'p3']);

    // Interop: counterType passed to applyCounterReplacement (Hardened Scales +1/+1 only) & applyPlayerCounterReplacement (Vorinclex 2x poison)
    resolveProliferate(state, 'p1', [shrouded.instanceId], ['p3'], {
      applyCounterReplacement: (base, _card, counterType) => (counterType === '+1/+1' ? base + 1 : base),
      applyPlayerCounterReplacement: (base, _pid, counterType) => (counterType === 'poison' ? base * 2 : base),
    });
    expect(state.cards[shrouded.instanceId].counters['+1/+1']).toBe(5); // 3 + 2
    expect(state.cards[shrouded.instanceId].counters['shield']).toBe(3); // 2 + 1
    expect(state.players[2].poison).toBe(5); // 3 + 2
  });
});

// ============================================================================
// 8. Fight (CR 701.12)
// ============================================================================

describe('Fight (CR 701.12)', () => {
  it('deals simultaneous effective-power damage respecting Deathtouch, Lifelink, and Indestructible (clearing deathtouch flag per CR 704.5h)', () => {
    const state = createPlayingState(2);

    const viper = addCardToZone(
      state,
      makeCard({
        name: 'Viper',
        typeLine: 'Creature — Snake',
        power: '1',
        toughness: '1',
        keywords: ['Deathtouch', 'Lifelink'],
      }),
      'p1',
      'battlefield'
    );
    const giant = addCardToZone(
      state,
      makeCard({
        name: 'Hill Giant',
        typeLine: 'Creature — Giant',
        power: '3',
        toughness: '5',
      }),
      'p2',
      'battlefield'
    );

    const p1LifeBefore = state.players[0].life;
    const res = resolveFight(state, viper.instanceId, giant.instanceId);
    expect(res.fought).toBe(true);
    expect(res.damageDealtByA).toBe(1);
    expect(res.damageDealtByB).toBe(3);
    // Lifelink granted 1 life to p1, Deathtouch killed 3/5 giant, 3 damage killed 1/1 viper!
    expect(state.players[0].life).toBe(p1LifeBefore + 1);
    expect(state.cards[viper.instanceId].zone).toBe('graveyard');
    expect(state.cards[giant.instanceId].zone).toBe('graveyard');

    // Deathtouch vs Indestructible: Indestructible survives AND __deathtouch_damaged cleared after SBA
    const viper2 = addCardToZone(
      state,
      makeCard({ name: 'Viper 2', typeLine: 'Creature — Snake', power: '1', toughness: '1', keywords: ['Deathtouch'] }),
      'p1',
      'battlefield'
    );
    const god = addCardToZone(
      state,
      makeCard({ name: 'Indestructible God', typeLine: 'Creature — God', power: '5', toughness: '5', keywords: ['Indestructible'] }),
      'p2',
      'battlefield'
    );
    resolveFight(state, viper2.instanceId, god.instanceId);
    expect(state.cards[viper2.instanceId].zone).toBe('graveyard');
    expect(state.cards[god.instanceId].zone).toBe('battlefield');
    expect(state.cards[god.instanceId].damageMarked).toBe(1);
    expect(hasInternalTag(state.cards[god.instanceId], 'deathtouch_damaged')).toBe(false);
    expect(Object.keys(state.cards[god.instanceId].counters)).toEqual([]);
  });

  it('0-power Deathtouch does not kill, non-battlefield creature aborts fight, and self-fight deals 2x power (CR 701.12b–d)', () => {
    const state = createPlayingState(2);

    const zeroDt = addCardToZone(
      state,
      makeCard({ name: 'Zero DT', typeLine: 'Creature', power: '0', toughness: '4', keywords: ['Deathtouch'] }),
      'p1',
      'battlefield'
    );
    const bear = addCardToZone(state, CARDS.grizzlyBears, 'p2', 'battlefield');

    resolveFight(state, zeroDt.instanceId, bear.instanceId);
    expect(state.cards[bear.instanceId].zone).toBe('battlefield');
    expect(state.cards[bear.instanceId].damageMarked).toBe(0);
    expect(state.cards[zeroDt.instanceId].damageMarked).toBe(2);

    // Non-battlefield creature aborts fight completely (neither deals damage)
    const deadCard = addCardToZone(state, CARDS.grizzlyBears, 'p1', 'graveyard');
    const abortRes = resolveFight(state, deadCard.instanceId, bear.instanceId);
    expect(abortRes.fought).toBe(false);
    expect(state.cards[bear.instanceId].damageMarked).toBe(0);

    // Self-fight deals 2x power (2/2 deals 4 damage to itself and dies!)
    const selfRes = resolveFight(state, bear.instanceId, bear.instanceId);
    expect(selfRes.fought).toBe(true);
    expect(state.cards[bear.instanceId].zone).toBe('graveyard');
  });
});

// ============================================================================
// 9. Blink / Flicker (CR 400.7) & Populate (CR 701.30)
// ============================================================================

describe('Blink / Flicker (CR 400.7) & Populate (CR 701.30)', () => {
  it('returns stolen creature under OWNER control, clears all counters/mods/damage, and re-triggers ETB', () => {
    const state = createPlayingState(2);
    // Wall of Omens owned by p1, stolen by p2, with counters, damage, mods, and goad
    const wall = addCardToZone(state, CARDS.wallOfOmens, 'p1', 'battlefield', {
      controllerId: 'p2',
      counters: { '+1/+1': 3 },
      damageMarked: 2,
      powerMod: 2,
      toughnessMod: 2,
      tempPowerMod: 4,
      grantedKeywords: ['Flying'],
      tapped: true,
    });
    goadCreature(state, wall.instanceId, 'p1');

    const res = resolveBlink(state, wall.instanceId, false);
    expect(res.blinked).toBe(true);
    expect(res.returnedToBattlefield).toBe(true);
    expect(res.newControllerId).toBe('p1');

    const after = state.cards[wall.instanceId];
    expect(after.zone).toBe('battlefield');
    expect(after.controllerId).toBe('p1'); // Returned under OWNER p1's control!
    expect(after.counters).toEqual({});
    expect(after.damageMarked).toBe(0);
    expect(after.powerMod).toBe(0);
    expect(after.toughnessMod).toBe(0);
    expect(after.tempPowerMod).toBe(0);
    expect(after.grantedKeywords).toEqual([]);
    expect(after.tapped).toBe(false);
    expect(after.summoningSick).toBe(true);
    expect(getGoadConstraints(state, wall.instanceId).isGoaded).toBe(false);

    // Wall of Omens ETB trigger fired onto stack!
    expect(state.stack.some((s) => s.kind === 'triggered_ability' && s.sourceInstanceId === wall.instanceId)).toBe(true);
  });

  it('ceases tokens to exist when blinked, resets Planeswalker loyalty & turn limit, and preserves Commanders', () => {
    const state = createPlayingState(2);

    // Blinking a Token causes it to cease to exist in exile (CR 111.7)
    const token = createTokenCardInstance({
      instanceId: 'tok_soldier',
      controllerId: 'p1',
      name: 'Soldier',
      power: 1,
      toughness: 1,
      colors: ['W'],
      turnNumber: state.turnNumber,
    });
    state.cards[token.instanceId] = token;
    state.zones.battlefield.push(token.instanceId);

    const tokRes = resolveBlink(state, token.instanceId);
    expect(tokRes.tokenCeasedToExist).toBe(true);
    expect(tokRes.returnedToBattlefield).toBe(false);
    expect(state.cards[token.instanceId]).toBeUndefined();

    // Blinking a Planeswalker resets loyalty to starting loyalty AND resets once-per-turn activation!
    const jace = addCardToZone(state, JACE_TMS, 'p1', 'battlefield');
    state.cards[jace.instanceId] = initPlaneswalkerCounters(jace);
    activateLoyaltyAbility(state, 'p1', jace.instanceId, 0); // +2 -> 5 loyalty, marked activated
    state.stack = [];
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(false);

    resolveBlink(state, jace.instanceId);
    expect(getCurrentLoyalty(state.cards[jace.instanceId])).toBe(3); // Reset to printed 3!
    expect(canActivateLoyaltyAbility(state, 'p1', jace.instanceId, 0)).toBe(true); // New object!

    // Blinking a Commander returns it to battlefield (does NOT maroon it in Command Zone)
    const cmdId = state.players[0].commanders[0];
    moveCardToZone(state, cmdId, 'battlefield', { toOwnerId: 'p1' });
    // Also verify player-scoped `player_experience` tag (Meren) survives blink!
    setInternalTag(state.cards[cmdId], 'player_experience', '4');
    const cmdBlink = resolveBlink(state, cmdId, true);
    expect(cmdBlink.returnedToBattlefield).toBe(true);
    expect(state.cards[cmdId].zone).toBe('battlefield');
    expect(state.cards[cmdId].tapped).toBe(true);
    expect(getInternalTagValue(state.cards[cmdId], 'player_experience')).toBe('4');
  });

  it('Populate creates a fresh token copy of a creature token without copying counters or damage (CR 701.30 / 707.2)', () => {
    const state = createPlayingState(2);
    const rhino = createTokenCardInstance({
      instanceId: 'tok_rhino',
      controllerId: 'p1',
      name: 'Rhino',
      power: 4,
      toughness: 4,
      colors: ['G'],
      typeLine: 'Token Creature — Rhino',
      keywords: ['Trample'],
      turnNumber: state.turnNumber,
    });
    rhino.counters['+1/+1'] = 3;
    rhino.damageMarked = 2;
    state.cards[rhino.instanceId] = rhino;
    state.zones.battlefield.push(rhino.instanceId);

    const res = resolvePopulate(state, 'p1', rhino.instanceId);
    expect(res.populated).toBe(true);
    expect(res.createdInstanceId).toBeDefined();
    const copy = state.cards[res.createdInstanceId!]!;
    expect(copy.isToken).toBe(true);
    expect(copy.card.name).toBe('Rhino');
    expect(copy.card.power).toBe('4');
    expect(copy.card.toughness).toBe('4');
    expect(copy.card.keywords).toContain('Trample');
    expect(copy.counters).toEqual({});
    expect(copy.damageMarked).toBe(0);
  });
});

// ============================================================================
// 10. Phasing (CR 702.26 — Teferi's Protection)
// ============================================================================

describe('Phasing (CR 702.26)', () => {
  it('Teferi\'s Protection phases out board + tokens + opponent Aura indirectly, preserves counters, fires 0 ETB/LTB, and phases back in on owner untap', () => {
    const state = createPlayingState(2);

    const wall = addCardToZone(state, CARDS.wallOfOmens, 'p1', 'battlefield', {
      counters: { '+1/+1': 4 },
      summoningSick: false,
      tapped: true,
    });
    const token = createTokenCardInstance({
      instanceId: 'tok_angel',
      controllerId: 'p1',
      name: 'Angel',
      power: 4,
      toughness: 4,
      colors: ['W'],
      keywords: ['Flying'],
      turnNumber: state.turnNumber,
    });
    token.counters['+1/+1'] = 2;
    state.cards[token.instanceId] = token;
    state.zones.battlefield.push(token.instanceId);

    // Opponent p2's Pacifism Aura attached to p1's Wall of Omens
    const pacifism = addCardToZone(
      state,
      makeCard({ name: 'Pacifism', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }),
      'p2',
      'battlefield',
      { attachedTo: wall.instanceId }
    );

    // Put wall in combat to verify CR 506.4 removal on phasing out
    state.combat.active = true;
    state.combat.attackers.push({
      attackerId: wall.instanceId,
      defendingPlayerId: 'p2',
      blockerIds: [],
      blocked: false,
    });

    const stackBefore = state.stack.length;
    const out = phaseOutPlayerBoard(state, 'p1');

    expect(out.phasedOutIds).toContain(wall.instanceId);
    expect(out.phasedOutIds).toContain(token.instanceId);
    expect(out.indirectlyPhasedOutIds).toContain(pacifism.instanceId);

    expect(isPhasedOut(state.cards[wall.instanceId])).toBe(true);
    expect(isPhasedOut(state.cards[token.instanceId])).toBe(true);
    expect(isPhasedOut(state.cards[pacifism.instanceId])).toBe(true);
    expect(isIndirectlyPhasedOut(state.cards[pacifism.instanceId])).toBe(true);

    // Removed from combat, NO ETB/LTB triggers fired, tokens still exist on battlefield, counters preserved!
    expect(state.combat.attackers).toHaveLength(0);
    expect(state.stack).toHaveLength(stackBefore);
    expect(state.cards[token.instanceId]).toBeDefined();
    expect(state.cards[wall.instanceId].counters['+1/+1']).toBe(4);
    expect(state.cards[token.instanceId].counters['+1/+1']).toBe(2);

    // On p2's untap step: p2's indirectly phased-out Pacifism MUST NOT phase in yet (CR 702.26g)!
    const p2Untap = phaseInPlayerBoard(state, 'p2');
    expect(p2Untap.phasedInIds).not.toContain(pacifism.instanceId);
    expect(isPhasedOut(state.cards[pacifism.instanceId])).toBe(true);

    // On p1's untap step: p1's board AND p2's attached Pacifism phase in together with 0 ETB triggers!
    const p1Untap = phaseInPlayerBoard(state, 'p1');
    expect(p1Untap.phasedInIds).toContain(wall.instanceId);
    expect(p1Untap.phasedInIds).toContain(token.instanceId);
    expect(p1Untap.phasedInIds).toContain(pacifism.instanceId);

    expect(isPhasedOut(state.cards[wall.instanceId])).toBe(false);
    expect(isPhasedOut(state.cards[token.instanceId])).toBe(false);
    expect(isPhasedOut(state.cards[pacifism.instanceId])).toBe(false);
    expect(state.cards[wall.instanceId].counters['+1/+1']).toBe(4);
    expect(state.cards[wall.instanceId].summoningSick).toBe(false); // Never left battlefield!
    expect(state.cards[pacifism.instanceId].attachedTo).toBe(wall.instanceId);
    expect(state.stack).toHaveLength(stackBefore); // Zero ETB triggers!
  });

  it('toggles permanents with the Phasing keyword on each untap step simultaneously (CR 702.26a)', () => {
    const state = createPlayingState(2);
    const imp = addCardToZone(
      state,
      makeCard({ name: 'Teferi\'s Imp', typeLine: 'Creature — Imp', power: '1', toughness: '1', keywords: ['Phasing'] }),
      'p1',
      'battlefield'
    );

    const turn1 = phaseInPlayerBoard(state, 'p1');
    expect(turn1.phasedOutKeywordIds).toContain(imp.instanceId);
    expect(isPhasedOut(state.cards[imp.instanceId])).toBe(true);

    const turn2 = phaseInPlayerBoard(state, 'p1');
    expect(turn2.phasedInIds).toContain(imp.instanceId);
    expect(isPhasedOut(state.cards[imp.instanceId])).toBe(false);
  });

  it('phasing out a chump blocker preserves attacker blocked status so non-Trample attacker deals 0 damage to player (CR 509.1h / 510.1c)', () => {
    const state = createPlayingState(2);
    const attacker = addCardToZone(
      state,
      makeCard({ name: 'Giant Beast', typeLine: 'Creature — Beast', power: '5', toughness: '5' }),
      'p1',
      'battlefield'
    );
    const blocker = addCardToZone(state, CARDS.grizzlyBears, 'p2', 'battlefield');

    state.combat = {
      active: true,
      attackers: [
        {
          attackerId: attacker.instanceId,
          defendingPlayerId: 'p2',
          blockerIds: [blocker.instanceId],
          blocked: true,
        },
      ],
      blockers: [{ blockerId: blocker.instanceId, blockingAttackerId: attacker.instanceId }],
      damageAssigned: false,
    };

    phaseOutPermanent(state, blocker.instanceId);

    expect(state.combat.attackers[0].blockerIds).toEqual([]);
    expect(state.combat.attackers[0].blocked).toBe(true); // MUST stay blocked!

    const p2LifeBefore = state.players[1].life;
    resolveCombatDamage(state, false, []);
    expect(state.players[1].life).toBe(p2LifeBefore); // 0 damage to player!
  });
});

// ============================================================================
// 11. Artifact Token Abilities (CR 111.10: Treasure, Clue, Food, Blood)
// ============================================================================

describe('Standard Artifact Token Abilities (CR 111.10)', () => {
  it('Treasure: {T}, Sacrifice adds 1 colored mana (rejects C and tapped Treasure)', () => {
    const state = createPlayingState(2);
    const treasure = createStandardArtifactToken(state, 'p1', 'treasure');

    // Rejects colorless 'C' (CR 106.1a: "any color" = W/U/B/R/G)
    const badColor = activateStandardTokenAbility(state, 'p1', treasure.instanceId, { manaColorChoice: 'C' });
    expect(badColor.ok).toBe(false);
    expect(state.cards[treasure.instanceId]).toBeDefined();

    // Tapped treasure cannot be activated
    treasure.tapped = true;
    expect(activateStandardTokenAbility(state, 'p1', treasure.instanceId, { manaColorChoice: 'U' }).ok).toBe(false);

    // Untapped treasure sacrifices to add {U}
    treasure.tapped = false;
    const res = activateStandardTokenAbility(state, 'p1', treasure.instanceId, { manaColorChoice: 'U' });
    expect(res.ok).toBe(true);
    expect(res.manaAdded).toBe('U');
    expect(state.players[0].manaPool.U).toBe(1);
    expect(state.cards[treasure.instanceId]).toBeUndefined(); // Token ceased to exist!
  });

  it('Clue: {2}, Sacrifice draws 1 card even when tapped (does NOT require {T})', () => {
    const state = createPlayingState(2);
    const clue = createStandardArtifactToken(state, 'p1', 'clue', { tapped: true });

    // Fails without {2}
    expect(activateStandardTokenAbility(state, 'p1', clue.instanceId).ok).toBe(false);

    state.players[0].manaPool.C = 2;
    const handBefore = state.zones.hands['p1'].length;
    const res = activateStandardTokenAbility(state, 'p1', clue.instanceId);
    expect(res.ok).toBe(true);
    expect(res.cardsDrawn).toBe(1);
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.zones.hands['p1']).toHaveLength(handBefore + 1);
    expect(state.cards[clue.instanceId]).toBeUndefined();
  });

  it('Food: {2}, {T}, Sacrifice gains 3 life (requires untapped Food)', () => {
    const state = createPlayingState(2);
    const food = createStandardArtifactToken(state, 'p1', 'food', { tapped: true });
    state.players[0].manaPool.C = 2;

    // Tapped Food rejected!
    expect(activateStandardTokenAbility(state, 'p1', food.instanceId).ok).toBe(false);

    food.tapped = false;
    const lifeBefore = state.players[0].life;
    const res = activateStandardTokenAbility(state, 'p1', food.instanceId);
    expect(res.ok).toBe(true);
    expect(res.lifeGained).toBe(3);
    expect(state.players[0].life).toBe(lifeBefore + 3);
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.cards[food.instanceId]).toBeUndefined();
  });

  it('Blood: {1}, {T}, Discard, Sacrifice draws 1 card (rejects empty hand / missing discard)', () => {
    const state = createPlayingState(2);
    const blood = createStandardArtifactToken(state, 'p1', 'blood');
    state.players[0].manaPool.C = 1;

    // Missing discardInstanceId -> rejected
    expect(activateStandardTokenAbility(state, 'p1', blood.instanceId).ok).toBe(false);

    const discardId = state.zones.hands['p1'][0];
    const handBefore = state.zones.hands['p1'].length;
    const libBefore = state.zones.libraries['p1'].length;

    const res = activateStandardTokenAbility(state, 'p1', blood.instanceId, {
      discardInstanceId: discardId,
    });
    expect(res.ok).toBe(true);
    expect(res.cardsDrawn).toBe(1);
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.cards[discardId].zone).toBe('graveyard');
    expect(state.zones.hands['p1']).toHaveLength(handBefore); // -1 discard + 1 draw
    expect(state.zones.libraries['p1']).toHaveLength(libBefore - 1);
    expect(state.cards[blood.instanceId]).toBeUndefined();
  });
});

// ============================================================================
// 12. Goad (CR 701.38)
// ============================================================================

describe('Goad (CR 701.38)', () => {
  it('enforces must-attack & avoid-goader in 4-player pods, stacks multiple goaders, and clears on goader\'s next turn', () => {
    const state = createPlayingState(4);
    const bear = addCardToZone(state, CARDS.grizzlyBears, 'p1', 'battlefield', { summoningSick: false });

    goadCreature(state, bear.instanceId, 'p2');
    const c1 = getGoadConstraints(state, bear.instanceId);
    expect(c1.isGoaded).toBe(true);
    expect(c1.mustAttack).toBe(true);
    expect(c1.forbiddenDefendingPlayerIds).toEqual(['p2']);
    expect(c1.requiredDefendingPlayerIds).toEqual(['p3', 'p4']);
    expect(c1.mustAttackPlayerNotPlaneswalker).toBe(true);

    // Reject not attacking, attacking goader p2, or attacking a planeswalker
    expect(validateGoadAttackDeclarations(state, 'p1', []).ok).toBe(false);
    expect(validateGoadAttackDeclarations(state, 'p1', [{ attackerId: bear.instanceId, defendingPlayerId: 'p2' }]).ok).toBe(false);
    expect(
      validateGoadAttackDeclarations(state, 'p1', [
        { attackerId: bear.instanceId, defendingPlayerId: 'p3', defendingPlaneswalkerId: 'pw_1' },
      ]).ok
    ).toBe(false);
    // Legal: attacking p3 directly
    expect(validateGoadAttackDeclarations(state, 'p1', [{ attackerId: bear.instanceId, defendingPlayerId: 'p3' }]).ok).toBe(true);

    // p3 ALSO goads bear -> must attack p4!
    goadCreature(state, bear.instanceId, 'p3');
    const c2 = getGoadConstraints(state, bear.instanceId);
    expect(c2.requiredDefendingPlayerIds).toEqual(['p4']);
    expect(validateGoadAttackDeclarations(state, 'p1', [{ attackerId: bear.instanceId, defendingPlayerId: 'p3' }]).ok).toBe(false);
    expect(validateGoadAttackDeclarations(state, 'p1', [{ attackerId: bear.instanceId, defendingPlayerId: 'p4' }]).ok).toBe(true);

    // Unable to attack (tapped) -> mustAttack becomes false
    bear.tapped = true;
    expect(getGoadConstraints(state, bear.instanceId).mustAttack).toBe(false);
    bear.tapped = false;

    // Goad expires on goader's next turn
    clearExpiredGoadsForPlayer(state, 'p2');
    clearExpiredGoadsForPlayer(state, 'p3');
    expect(getGoadConstraints(state, bear.instanceId).isGoaded).toBe(false);
  });

  it('in 1v1 (no other opponent), goaded creature MUST still attack the sole opponent (CR 508.1d / 701.38b)', () => {
    const state = createPlayingState(2);
    const bear = addCardToZone(state, CARDS.grizzlyBears, 'p1', 'battlefield', { summoningSick: false });

    goadCreature(state, bear.instanceId, 'p2');
    const c = getGoadConstraints(state, bear.instanceId);
    expect(c.mustAttack).toBe(true);
    expect(c.forbiddenDefendingPlayerIds).toEqual([]);
    expect(c.requiredDefendingPlayerIds).toEqual(['p2']);
    expect(c.mustAttackPlayerNotPlaneswalker).toBe(false);

    expect(validateGoadAttackDeclarations(state, 'p1', []).ok).toBe(false);
    expect(validateGoadAttackDeclarations(state, 'p1', [{ attackerId: bear.instanceId, defendingPlayerId: 'p2' }]).ok).toBe(true);
  });
});

// ============================================================================
// 13. The Monarch (CR 722)
// ============================================================================

describe('The Monarch (CR 722)', () => {
  it('tracks single Monarch, draws only on Monarch\'s end step, transfers on combat damage to Monarch, and handles elimination (CR 722.1–722.4)', () => {
    const state = createPlayingState(3);
    expect(getMonarch(state)).toBeNull();

    // Combat damage when no Monarch exists does NOT introduce Monarch
    const noMonarchCombat = handleMonarchCombatTransfer(state, 'p1', 'p2');
    expect(noMonarchCombat.transferred).toBe(false);
    expect(getMonarch(state)).toBeNull();

    // p1 becomes the Monarch
    setMonarch(state, 'p1');
    expect(getMonarch(state)).toBe('p1');

    // End step of p2 -> p1 does NOT draw
    const p1HandBefore = state.zones.hands['p1'].length;
    const p2HandBefore = state.zones.hands['p2'].length;
    const endP2 = handleMonarchEndStepDraw(state, 'p2');
    expect(endP2.drew).toBe(false);
    expect(state.zones.hands['p1']).toHaveLength(p1HandBefore);
    expect(state.zones.hands['p2']).toHaveLength(p2HandBefore);

    // End step of p1 (the Monarch) -> p1 draws 1 card!
    const endP1 = handleMonarchEndStepDraw(state, 'p1');
    expect(endP1.drew).toBe(true);
    expect(state.zones.hands['p1']).toHaveLength(p1HandBefore + 1);

    // Combat damage to non-Monarch p3 does NOT transfer Monarch
    expect(handleMonarchCombatTransfer(state, 'p2', 'p3').transferred).toBe(false);
    expect(getMonarch(state)).toBe('p1');

    // Combat damage by p2's creature to Monarch p1 transfers Monarch to p2 (CR 722.2–722.3)
    const steal = handleMonarchCombatTransfer(state, 'p2', 'p1');
    expect(steal.transferred).toBe(true);
    expect(steal.newMonarchId).toBe('p2');
    expect(getMonarch(state)).toBe('p2');

    // CR 722.4: If Monarch (p2) leaves the game during p1's turn, active player (p1) becomes Monarch!
    state.activePlayerIndex = 0; // p1 is active
    state.players[1].eliminated = true;
    const nextMonarch = handleMonarchPlayerLeftGame(state, 'p2');
    expect(nextMonarch).toBe('p1');
    expect(getMonarch(state)).toBe('p1');

    // If active player (p1) is Monarch and leaves the game, next alive player in turn order (p3) becomes Monarch!
    state.players[0].eliminated = true;
    const nextMonarch2 = handleMonarchPlayerLeftGame(state, 'p1');
    expect(nextMonarch2).toBe('p3');
    expect(getMonarch(state)).toBe('p3');
  });
});
