import { describe, expect, it } from 'vitest';
import type { GameState } from '@/types';
import {
  applyAction,
  createGame,
  getEffectiveKeywords,
  getLegalActions,
} from '../index';
import { getInternalTagValue } from '../sba';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

function resolvePendingIfAny(state: GameState): GameState {
  if (!state.pendingChoice) return state;
  const ch = state.pendingChoice;
  const minSel = ch.minSelections ?? 0;
  const selectedIds = (ch.options ?? []).slice(0, minSel).map((o) => o.id);
  return mustApply(state, {
    type: 'RESOLVE_CHOICE',
    playerId: ch.playerId,
    choiceId: ch.id,
    selectedIds,
    ...(ch.kind === 'scry'
      ? { scryTopOrderIds: ch.candidateInstanceIds ?? [], scryBottomIds: [] }
      : {}),
  });
}

function resolveAllStack(state: GameState): GameState {
  let curr = state;
  for (let i = 0; i < 60 && (curr.stack.length > 0 || curr.pendingChoice !== null); i++) {
    if (curr.pendingChoice) {
      curr = resolvePendingIfAny(curr);
      continue;
    }
    const prio = curr.players[curr.priorityPlayerIndex]?.id ?? 'p1';
    curr = mustApply(curr, { type: 'PASS_PRIORITY', playerId: prio });
  }
  return curr;
}

function makeCrossBranchGame(
  p1Extras: ReturnType<typeof makeCard>[] = [],
  p2Extras: ReturnType<typeof makeCard>[] = [],
  seed = 404
): GameState {
  const p1Deck = makeSimpleDeck('P1Stage2', CARDS.aesi, [
    { card: CARDS.island, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.grizzlyBears, quantity: 6 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2Stage2', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 10 },
    { card: CARDS.mountain, quantity: 10 },
    { card: CARDS.grizzlyBears, quantity: 6 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const state = createGame({
    gameId: `stage2-${seed}`,
    roomId: `room-stage2-${seed}`,
    rngSeed: seed,
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
  });
  return keepAllHands(state);
}

function advanceToNextTurnOf(state: GameState, targetPlayerId: string): GameState {
  let curr = state;
  const startTurn = curr.turnNumber;
  for (let i = 0; i < 100; i++) {
    if (curr.pendingChoice) {
      curr = resolvePendingIfAny(curr);
      continue;
    }
    if (
      curr.turnNumber > startTurn &&
      curr.players[curr.activePlayerIndex]?.id === targetPlayerId &&
      curr.step === 'precombat_main' &&
      curr.stack.length === 0
    ) {
      return curr;
    }
    const prio = curr.players[curr.priorityPlayerIndex]?.id ?? 'p1';
    curr = mustApply(curr, { type: 'PASS_PRIORITY', playerId: prio });
  }
  throw new Error(`Failed to reach next turn for ${targetPlayerId}`);
}

describe('Stage 2 Final Integration — Cross-Branch Engine Smoke Suite (fix-core-engine + fix-runtime-cards + Stage 1)', () => {
  it('(a) Maralen, Fae Ascendant full real flow: Elf/Faerie ETB exiles top 2 -> 0-mana cast once/turn -> blocks 2nd spell & exiled land', () => {
    const maralen = makeCard({
      name: 'Maralen, Fae Ascendant',
      manaCost: '{1}{B}{G}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Faerie',
      power: '3',
      toughness: '4',
      colors: ['B', 'G', 'U'],
      colorIdentity: ['B', 'G', 'U'],
    });
    const elvishMystic = makeCard({
      name: 'Elvish Mystic',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Elf Druid',
      oracleText: '{T}: Add {G}.',
      power: '1',
      toughness: '1',
      colors: ['G'],
      colorIdentity: ['G'],
    });
    const oppCheapSpell1 = makeCard({
      name: 'Opt',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Scry 1. Draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const oppCheapSpell2 = makeCard({
      name: 'Consider',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const oppExiledLand = makeCard({
      name: 'Exiled Plains Proxy',
      manaCost: '',
      cmc: 0,
      typeLine: 'Basic Land — Plains',
      oracleText: '{T}: Add {W}.',
    });

    let state = makeCrossBranchGame([maralen, elvishMystic], [oppCheapSpell1, oppCheapSpell2, oppExiledLand], 501);
    state = advanceToStep(state, 'precombat_main', 1);

    // Put Maralen onto p1's battlefield via sandbox spawn or move
    const maralenId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Maralen, Fae Ascendant')!;
    const elfId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Elvish Mystic')!;
    const optId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Opt')!;
    const considerId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Consider')!;
    const landId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Exiled Plains Proxy')!;

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: maralenId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: elfId, toZone: 'hand', toOwnerId: 'p1' });

    // Arrange p2's top 3 library cards: Opt (top 1), Consider (top 2), Exiled Plains Proxy (top 3)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: landId, toZone: 'library', toOwnerId: 'p2', position: 'top' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: considerId, toZone: 'library', toOwnerId: 'p2', position: 'top' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: optId, toZone: 'library', toOwnerId: 'p2', position: 'top' });

    // Cast Elvish Mystic -> resolves -> Elf ETB triggers Maralen -> exiles top 2 (Opt & Consider) with maralen_exiled!
    state = mustApply(state, { type: 'SANDBOX_ADD_MANA', playerId: 'p1', targetPlayerId: 'p1', mana: { G: 1 } });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfId });
    state = resolveAllStack(state);

    expect(state.zones.exile).toContain(optId);
    expect(state.zones.exile).toContain(considerId);
    expect(getInternalTagValue(state.cards[optId], 'maralen_exiled')).toBe(`p1@${maralenId}@${state.turnNumber}`);
    expect(getInternalTagValue(state.cards[considerId], 'maralen_exiled')).toBe(`p1@${maralenId}@${state.turnNumber}`);

    // Now cast Opt from exile for 0 mana via real CAST_SPELL (p1 has 0 floating mana, controls 2 Elves/Faeries >= MV 1)
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(optId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId, fromZone: 'exile' });
    state = resolveAllStack(state);
    // Opt resolved and went to owner's graveyard
    expect(state.zones.graveyards.p2).toContain(optId);

    // Attempting to cast 2nd maralen_exiled spell (Consider) on the SAME turn MUST be blocked!
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(considerId);
    const secondCast = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: considerId,
      fromZone: 'exile',
    });
    expect(secondCast.ok).toBe(false);

    // Trigger Maralen again on next turn with Exiled Plains Proxy on top of p2's library -> PLAY_LAND MUST be blocked!
    state = advanceToNextTurnOf(state, 'p1');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: landId, toZone: 'library', toOwnerId: 'p2', position: 'top' });
    const faerie = makeCard({
      name: 'Faerie Miscreant',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Creature — Faerie Rogue',
      power: '1',
      toughness: '1',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    state = mustApply(state, { type: 'SANDBOX_SPAWN_CARD', playerId: 'p1', targetPlayerId: 'p1', card: faerie, zone: 'hand' });
    const faerieId = state.zones.hands.p1.find((id) => state.cards[id].card.name === 'Faerie Miscreant')!;
    state = mustApply(state, { type: 'SANDBOX_ADD_MANA', playerId: 'p1', targetPlayerId: 'p1', mana: { U: 1 } });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: faerieId });
    state = resolveAllStack(state);

    expect(state.zones.exile).toContain(landId);
    expect(getInternalTagValue(state.cards[landId], 'maralen_exiled')).toBe(`p1@${maralenId}@${state.turnNumber}`);
    expect(getLegalActions(state, 'p1').playableLandIds).not.toContain(landId);
    const exiledLandPlay = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: landId });
    expect(exiledLandPlay.ok).toBe(false);
  });

  it('(b) Shadowspear strips opponent Hexproof/Indestructible on turn N and restores printed keywords on turn N+1 without mutating card.keywords', () => {
    const shadowspear = makeCard({
      name: 'Shadowspear',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+1 and has trample and lifelink.\n{1}: Permanents your opponents control lose hexproof and indestructible until end of turn.\nEquip {2}',
    });
    const hexIndest = makeCard({
      name: 'Armored Colossus Proxy',
      manaCost: '{6}',
      cmc: 6,
      typeLine: 'Artifact Creature — Golem',
      keywords: ['Hexproof', 'Indestructible'],
      power: '5',
      toughness: '5',
    });

    let state = makeCrossBranchGame([shadowspear], [hexIndest], 502);
    state = advanceToStep(state, 'precombat_main', 1);

    const spearId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Shadowspear')!;
    const golemId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Armored Colossus Proxy')!;

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: spearId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: golemId, toZone: 'battlefield', toOwnerId: 'p2' });

    expect(getEffectiveKeywords(state, golemId)).toEqual(expect.arrayContaining(['Hexproof', 'Indestructible']));

    // Activate Shadowspear's {1} strip ability via real ACTIVATE_ABILITY
    state = mustApply(state, { type: 'SANDBOX_ADD_MANA', playerId: 'p1', targetPlayerId: 'p1', mana: { C: 1 } });
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: spearId,
      effectId: 't5_shadowspear_strip',
    });
    state = resolveAllStack(state);

    // On turn N: Hexproof & Indestructible stripped from effective keywords, printed card.keywords UNMUTATED!
    const strippedKws = getEffectiveKeywords(state, golemId).map((k) => k.toLowerCase());
    expect(strippedKws).not.toContain('hexproof');
    expect(strippedKws).not.toContain('indestructible');
    expect(state.cards[golemId].card.keywords).toEqual(['Hexproof', 'Indestructible']);

    // Advance to Turn N+1: effective keywords restore cleanly!
    state = advanceToNextTurnOf(state, 'p2');
    const restoredKws = getEffectiveKeywords(state, golemId).map((k) => k.toLowerCase());
    expect(restoredKws).toContain('hexproof');
    expect(restoredKws).toContain('indestructible');
  });

  it('(c) High Tide adds +U on Island tap on turn N and returns to normal 1 U on turn N+1', () => {
    const highTide = makeCard({
      name: 'High Tide',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Until end of turn, whenever a player taps an Island for mana, that player adds an additional {U}.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    let state = makeCrossBranchGame([highTide], [], 503);
    state = advanceToStep(state, 'precombat_main', 1);

    const tideId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'High Tide')!;
    const islandId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Island'
    )!;

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: tideId, toZone: 'hand', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: islandId, toZone: 'battlefield', toOwnerId: 'p1' });

    // Cast & resolve High Tide on Turn N
    state = mustApply(state, { type: 'SANDBOX_ADD_MANA', playerId: 'p1', targetPlayerId: 'p1', mana: { U: 1 } });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tideId });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.U).toBe(0);

    // Tap Island on Turn N -> yields 2 {U}!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: islandId, color: 'U' });
    expect(state.players[0].manaPool.U).toBe(2);

    // Advance to p1's next turn (Turn N+2) -> Island untaps and yields normal 1 {U}!
    state = advanceToNextTurnOf(state, 'p1');
    expect(state.cards[islandId].tapped).toBe(false);
    expect(state.players[0].manaPool.U).toBe(0);
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: islandId, color: 'U' });
    expect(state.players[0].manaPool.U).toBe(1);
  });

  it('(d) Delina, Wild Mage copy token is automatically exiled at end_of_combat while original survives', () => {
    const delina = makeCard({
      name: 'Delina, Wild Mage',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Shaman',
      power: '3',
      toughness: '2',
      colors: ['R'],
      colorIdentity: ['R'],
    });

    let state = makeCrossBranchGame([delina], [], 504);
    state = advanceToStep(state, 'declare_attackers', 1);

    const delinaId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Delina, Wild Mage')!;
    const bearId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Grizzly Bears'
    )!;

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: delinaId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield', toOwnerId: 'p1' });
    state.cards[delinaId].summoningSick = false;
    state.cards[bearId].summoningSick = false;

    // Attack with Delina -> triggers v4:delina_attack -> creates tapped attacking copy token tagged exile_at_end_of_combat
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: delinaId, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(state);

    const delinaTokens = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c && c.isToken && getInternalTagValue(c, 'exile_at_end_of_combat') !== null);
    expect(delinaTokens.length).toBeGreaterThanOrEqual(1);
    const tokenIds = delinaTokens.map((t) => t.instanceId);

    // Advance cleanly past end_of_combat into postcombat_main -> Delina copy token(s) exiled (CR 704.5d: token ceases to exist after exile), original Bear stays on battlefield!
    state = advanceToStep(state, 'postcombat_main', 1);
    for (const tid of tokenIds) {
      expect(state.zones.battlefield).not.toContain(tid);
      expect(state.zones.graveyards.p1).not.toContain(tid);
      // Token was exiled at end of combat and purged by CR 704.5d SBA (or sits in exile before SBA)
      expect(!state.cards[tid] || state.cards[tid].zone === 'exile').toBe(true);
    }
    expect(state.zones.battlefield).toContain(bearId);
  });

  it('(e) Sakashima clone (__sakashima_clone_active internal counter) is NOT treated as modified by Kutzil until it has a real counter', () => {
    const sakashima = makeCard({
      name: 'Sakashima the Impostor',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Rogue',
      power: '3',
      toughness: '1',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const kutzil = makeCard({
      name: 'Kutzil, Malamet Exemplar',
      manaCost: '{1}{G}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Cat Warrior',
      oracleText: "Your opponents can't cast spells during your turn.\nWhenever one or more modified creatures you control deal combat damage to a player, draw a card.",
      power: '3',
      toughness: '3',
      colors: ['G', 'W'],
      colorIdentity: ['G', 'W'],
    });

    let state = makeCrossBranchGame([sakashima, kutzil], [], 505);
    state = advanceToStep(state, 'precombat_main', 1);

    const sakaId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Sakashima the Impostor')!;
    const kutzilId = Object.keys(state.cards).find((id) => state.cards[id].card.name === 'Kutzil, Malamet Exemplar')!;
    const bearId = Object.keys(state.cards).find(
      (id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Grizzly Bears'
    )!;

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: kutzilId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sakaId, toZone: 'hand', toOwnerId: 'p1' });

    // Cast Sakashima -> resolves -> ETB trigger v4:sakashima_clone sets __sakashima_clone_active: 1
    state = mustApply(state, { type: 'SANDBOX_ADD_MANA', playerId: 'p1', targetPlayerId: 'p1', mana: { C: 2, U: 2 } });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sakaId });
    state = resolveAllStack(state);

    expect(state.cards[sakaId].counters['__sakashima_clone_active']).toBe(1);
    state.cards[sakaId].summoningSick = false;

    // Attack with unmodified Sakashima clone -> deals combat damage -> Kutzil MUST NOT draw!
    state = advanceToStep(state, 'declare_attackers', 1);
    const handBeforeUnmod = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: sakaId, defendingPlayerId: 'p2' }],
    });
    state = advanceToStep(state, 'end_of_combat', 1);
    expect(state.zones.hands.p1.length).toBe(handBeforeUnmod);

    // Put a real +1/+1 counter on Sakashima -> next combat damage -> Kutzil DOES trigger & draws 1 card!
    state = advanceToNextTurnOf(state, 'p1');
    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: sakaId,
      counterType: '+1/+1',
      delta: 1,
    });
    state = advanceToStep(state, 'declare_attackers', state.turnNumber);
    const handBeforeMod = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: sakaId, defendingPlayerId: 'p2' }],
    });
    state = advanceToStep(state, 'end_of_combat', state.turnNumber);
    expect(state.zones.hands.p1.length).toBe(handBeforeMod + 1);
  });
});
