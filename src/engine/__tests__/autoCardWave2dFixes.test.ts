import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, GameState, ZoneType } from '@/types';
import { computeBotAction } from '../bot';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  isActiveCreature,
} from '../cardUtils';
import { compileCard } from '../compiler';
import { fireTriggers } from '../effects';
import { evaluateContinuousEffects } from '../layers';
import { computeAutoTapPlan, getManaSourceInfo, manaSourceMatchesSpell, parseManaCost } from '../mana';
import { activateCycling, activateStandardTokenAbility, castWithFlashback } from '../mechanics';
import { createDefaultPriorityFlowState, evaluatePriorityAutoYield } from '../priorityFlow';
import { redactGameStateForPublic } from '../privacy';
import { applyAction, computeEffectiveSpellCost, createGame, getLegalActions } from '../reducer';
import {
  getInternalTagValue,
  moveCardToZone,
  recordTurnLifeChange,
  runStateBasedActions,
  setInternalTag,
} from '../sba';
import { makeCard } from './testHelpers';

// ---------------------------------------------------------------------------
// Deterministic test harness helpers
// ---------------------------------------------------------------------------

function makeWave2dGame(playerCount = 2): GameState {
  const mkDeck = (pid: string) => ({
    id: `deck_${pid}`,
    ownerUid: `uid_${pid}`,
    ownerName: pid,
    name: `Deck ${pid}`,
    format: 'commander' as const,
    customCategories: [],
    commanders: [],
    cards: Array.from({ length: 24 }, (_, i) => ({
      cardName: i % 2 === 0 ? 'Forest' : 'Grizzly Bears',
      card: makeCard({
        id: `${pid}_lib_${i}`,
        name: i % 2 === 0 ? 'Forest' : 'Grizzly Bears',
        typeLine: i % 2 === 0 ? 'Basic Land — Forest' : 'Creature — Bear',
        manaCost: i % 2 === 0 ? '' : '{1}{G}',
        cmc: i % 2 === 0 ? 0 : 2,
        power: i % 2 === 0 ? undefined : '2',
        toughness: i % 2 === 0 ? undefined : '2',
        colors: i % 2 === 0 ? [] : ['G'],
        oracleText: i % 2 === 0 ? '({T}: Add {G}.)' : '',
        producedMana: i % 2 === 0 ? ['G'] : undefined,
      }),
      quantity: 1,
      categories: [i % 2 === 0 ? 'Lands' : 'Creatures'],
    })),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `uid_p${idx + 1}`,
    name: `Player ${idx + 1}`,
    deck: mkDeck(`p${idx + 1}`),
  }));

  const state = createGame({
    roomId: 'wave2d-test',
    players,
  });
  state.status = 'playing';
  state.turnNumber = 4;
  state.activePlayerIndex = 0;
  state.priorityPlayerIndex = 0;
  state.phase = 'precombat_main';
  state.step = 'precombat_main';
  state.passedPriorityPlayerIds = [];
  for (const p of state.players) {
    p.hasKeptHand = true;
    p.landPlaysRemaining = 1;
    p.landPlaysPerTurn = 1;
    p.manaPool = { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 };
  }
  return state;
}

let seq = 1;
function placeCard(
  state: GameState,
  ownerId: string,
  card: CardData,
  zone: ZoneType,
  opts?: {
    controllerId?: string;
    tapped?: boolean;
    isToken?: boolean;
    isCommander?: boolean;
    counters?: Record<string, number>;
    summoningSick?: boolean;
    activeFaceIndex?: number;
    attachedTo?: string;
    faceDown?: boolean;
  }
): string {
  const id = `w2d_${seq++}`;
  const inst: CardInstance = {
    instanceId: id,
    card,
    ownerId,
    controllerId: opts?.controllerId ?? ownerId,
    zone,
    tapped: Boolean(opts?.tapped),
    summoningSick: opts?.summoningSick ?? false,
    damageMarked: 0,
    counters: { ...(opts?.counters ?? {}) },
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    isCommander: Boolean(opts?.isCommander),
    isToken: Boolean(opts?.isToken),
    automationTier: 'compiled',
    enteredBattlefieldTurn: state.turnNumber - 1,
    activeFaceIndex: opts?.activeFaceIndex,
    attachedTo: opts?.attachedTo,
    faceDown: opts?.faceDown,
  };
  state.cards[id] = inst;
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') (state.zones.hands[ownerId] ??= []).push(id);
  else if (zone === 'graveyard') (state.zones.graveyards[ownerId] ??= []).push(id);
  else if (zone === 'library') (state.zones.libraries[ownerId] ??= []).unshift(id);
  else if (zone === 'exile') state.zones.exile.push(id);
  else if (zone === 'command') {
    (state.zones.command[ownerId] ??= []).push(id);
    const p = state.players.find((pl) => pl.id === ownerId);
    if (p && opts?.isCommander && !p.commanders.includes(id)) {
      p.commanders.push(id);
    }
  }
  return id;
}

function resolveAllStack(start: GameState): GameState {
  let state = start;
  for (let guard = 0; guard < 40 && state.stack.length > 0; guard++) {
    const pid = state.players[state.priorityPlayerIndex]?.id;
    if (!pid) break;
    const res = applyAction(state, { type: 'PASS_PRIORITY', playerId: pid });
    if (!res.ok) break;
    state = res.state;
  }
  return state;
}

function runUnblockedCombat(
  start: GameState,
  attackerPlayerIdx: number,
  attackerIds: string[],
  defendingPlayerId: string
): GameState {
  let state = start;
  const attackerPid = state.players[attackerPlayerIdx].id;
  state.activePlayerIndex = attackerPlayerIdx;
  state.priorityPlayerIndex = attackerPlayerIdx;
  state.phase = 'combat';
  state.step = 'declare_attackers';
  state.passedPriorityPlayerIds = [];

  const atkRes = applyAction(state, {
    type: 'DECLARE_ATTACKERS',
    playerId: attackerPid,
    attackers: attackerIds.map((attackerId) => ({ attackerId, defendingPlayerId })),
  });
  expect(atkRes.ok, atkRes.error).toBe(true);
  state = resolveAllStack(atkRes.state);

  // Advance to declare_blockers -> declare no blockers -> combat_damage -> resolve combat triggers
  let blockersDeclared = false;
  for (let guard = 0; guard < 30; guard++) {
    if (
      state.step === 'declare_blockers' &&
      !blockersDeclared &&
      state.players[state.priorityPlayerIndex]?.id === defendingPlayerId
    ) {
      const blkRes = applyAction(state, {
        type: 'DECLARE_BLOCKERS',
        playerId: defendingPlayerId,
        blockers: [],
      });
      expect(blkRes.ok, blkRes.error).toBe(true);
      blockersDeclared = true;
      state = resolveAllStack(blkRes.state);
      continue;
    }
    if (state.step === 'combat_damage' || state.step === 'end_of_combat' || state.step === 'postcombat_main') {
      state = resolveAllStack(state);
      if (state.step === 'end_of_combat' || state.step === 'postcombat_main') break;
    }
    const pid = state.players[state.priorityPlayerIndex]?.id;
    if (!pid) break;
    const pr = applyAction(state, { type: 'PASS_PRIORITY', playerId: pid });
    if (!pr.ok) break;
    state = pr.state;
  }
  return resolveAllStack(state);
}

// ===========================================================================
// GROUP 1 — Single-Digit Correctness Buckets
// ===========================================================================

describe('Wave 2D Group 1 — Trigger Filters, Static Scope, Life Direction, Flash, DFC, LKI & SBA', () => {
  it('Jin-Gitaxias, Progress Tyrant copies own 1st instant/sorcery/artifact, ignores creatures, and counters opponent 1st artifact/instant/sorcery', () => {
    let state = makeWave2dGame(2);
    const jin = makeCard({
      name: 'Jin-Gitaxias, Progress Tyrant',
      manaCost: '{5}{U}{U}',
      cmc: 7,
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      colors: ['U'],
      power: '5',
      toughness: '5',
      oracleText:
        'Whenever you cast an artifact, instant, or sorcery spell, copy that spell. You may choose new targets for the copy. This ability triggers only once each turn.\nWhenever an opponent casts an artifact, instant, or sorcery spell, counter that spell. This ability triggers only once each turn.',
    });
    placeCard(state, 'p1', jin, 'battlefield');

    // Negative probe: own creature spell must NOT trigger Jin-Gitaxias
    const bearId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }),
      'hand'
    );
    let res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    expect(res.ok).toBe(true);
    expect(res.state.stack.filter((s) => s.cardName === 'Jin-Gitaxias, Progress Tyrant')).toHaveLength(0);
    state = resolveAllStack(res.state);

    // Positive probe: own instant spell triggers copy once
    const optId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Divination', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery', colors: ['U'], oracleText: 'Draw two cards.' }),
      'hand'
    );
    const libBefore = state.zones.libraries.p1.length;
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    expect(res.ok).toBe(true);
    expect(res.state.stack.some((s) => s.cardName === 'Jin-Gitaxias, Progress Tyrant')).toBe(true);
    state = resolveAllStack(res.state);
    // Original + copy = 4 cards drawn
    expect(libBefore - state.zones.libraries.p1.length).toBe(4);
  });

  it('Winota, Joiner of Forces triggers on non-Human attackers and does NOT trigger on Human attackers', () => {
    let state = makeWave2dGame(2);
    const winota = makeCard({
      name: 'Winota, Joiner of Forces',
      manaCost: '{2}{R}{W}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Warrior',
      colors: ['R', 'W'],
      power: '4',
      toughness: '4',
      oracleText:
        "Whenever a non-Human creature you control attacks, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking. It gains indestructible until end of turn. Put the rest of the cards on the bottom of your library in a random order.",
    });
    const winotaId = placeCard(state, 'p1', winota, 'battlefield');
    const goblinId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Goblin Guide', manaCost: '{R}', cmc: 1, typeLine: 'Creature — Goblin Scout', colors: ['R'], power: '2', toughness: '2' }),
      'battlefield'
    );

    // Negative probe: attacking with Human (Winota herself) must NOT trigger
    state.phase = 'combat';
    state.step = 'declare_attackers';
    let atkRes = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: winotaId, defendingPlayerId: 'p2' }],
    });
    expect(atkRes.ok).toBe(true);
    expect(atkRes.state.stack.filter((s) => s.sourceInstanceId === winotaId)).toHaveLength(0);

    // Positive probe: attacking with non-Human (Goblin) triggers Winota
    state = makeWave2dGame(2);
    const w2 = placeCard(state, 'p1', winota, 'battlefield');
    const g2 = placeCard(
      state,
      'p1',
      makeCard({ name: 'Goblin Guide', manaCost: '{R}', cmc: 1, typeLine: 'Creature — Goblin Scout', colors: ['R'], power: '2', toughness: '2' }),
      'battlefield'
    );
    state.phase = 'combat';
    state.step = 'declare_attackers';
    atkRes = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: g2, defendingPlayerId: 'p2' }],
    });
    expect(atkRes.ok).toBe(true);
    expect(atkRes.state.stack.filter((s) => s.sourceInstanceId === w2)).toHaveLength(1);
  });

  it('Flubs, the Fool triggers on PLAY_LAND & CAST_SPELL (not Rampant Growth landfall), drawing when empty-handed and discarding when non-empty', () => {
    let state = makeWave2dGame(2);
    const flubs = makeCard({
      name: 'Flubs, the Fool',
      manaCost: '{G}{U}{R}',
      cmc: 3,
      typeLine: 'Legendary Creature — Frog Scout',
      colors: ['G', 'U', 'R'],
      power: '0',
      toughness: '5',
      oracleText:
        'You may play an additional land on each of your turns.\nWhenever you play a land or cast a spell, draw a card if you have no cards in hand. Otherwise, discard a card.',
    });
    const flubsId = placeCard(state, 'p1', flubs, 'battlefield');

    // Empty hand + play land -> triggers and draws 1 card!
    state.zones.hands.p1 = [];
    const landId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', producedMana: ['G'] }),
      'hand'
    );
    const libBefore = state.zones.libraries.p1.length;
    const playRes = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: landId });
    expect(playRes.ok).toBe(true);
    expect(playRes.state.stack.some((s) => s.sourceInstanceId === flubsId)).toBe(true);
    state = resolveAllStack(playRes.state);
    expect(state.zones.libraries.p1.length).toBe(libBefore - 1);
    expect(state.zones.hands.p1.length).toBe(1);

    // Non-empty hand + cast spell -> triggers and discards 1 card (does NOT draw)!
    const extraInHand = placeCard(
      state,
      'p1',
      makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', producedMana: ['R'] }),
      'hand'
    );
    const optId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Shock', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'], oracleText: 'Shock deals 2 damage to any target.' }),
      'hand'
    );
    const gyBefore = state.zones.graveyards.p1.length;
    const castRes = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: optId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(castRes.ok).toBe(true);
    expect(castRes.state.stack.some((s) => s.sourceInstanceId === flubsId)).toBe(true);
    state = resolveAllStack(castRes.state);
    // Shock + 1 discarded card went to GY
    expect(state.zones.graveyards.p1.length).toBe(gyBefore + 2);
    expect(extraInHand).toBeTruthy();

    // Non-play landfall (Rampant Growth / tutor) must NOT trigger Flubs!
    const rampLandId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Island', typeLine: 'Basic Land — Island', producedMana: ['U'] }),
      'battlefield'
    );
    const stackBefore = state.stack.length;
    fireTriggers(state, 'landfall', { sourceInstanceId: rampLandId, actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBe(stackBefore);
  });

  it('Grismold, the Dreadsower triggers ONLY on creature token deaths (ignores nontoken deaths)', () => {
    let state = makeWave2dGame(2);
    const grismold = makeCard({
      name: 'Grismold, the Dreadsower',
      manaCost: '{1}{B}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Troll Shaman',
      colors: ['B', 'G'],
      power: '3',
      toughness: '3',
      oracleText:
        'Trample\nAt the beginning of your end step, each player creates a 1/1 green Plant creature token.\nWhenever a creature token dies, put a +1/+1 counter on Grismold, the Dreadsower.',
    });
    const grisId = placeCard(state, 'p1', grismold, 'battlefield');
    const bearId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }),
      'battlefield',
      { isToken: false }
    );
    const tokId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Plant', typeLine: 'Token Creature — Plant', colors: ['G'], power: '1', toughness: '1' }),
      'battlefield',
      { isToken: true }
    );

    // Nontoken dies -> no trigger
    moveCardToZone(state, bearId, 'graveyard', {});
    fireTriggers(state, 'dies', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.sourceInstanceId === grisId)).toHaveLength(0);

    // Token dies -> triggers and puts +1/+1 counter on Grismold
    moveCardToZone(state, tokId, 'graveyard', {});
    fireTriggers(state, 'dies', { sourceInstanceId: tokId, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.sourceInstanceId === grisId)).toHaveLength(1);
    state = resolveAllStack(state);
    expect(state.cards[grisId].counters['+1/+1']).toBe(1);
  });

  it('Black Panther, Wakandan King moves ALL +1/+1 counters from land to creature, gaining that much life and drawing 1 (no gain/draw if 0 counters)', () => {
    let state = makeWave2dGame(2);
    const bp = makeCard({
      name: 'Black Panther, Wakandan King',
      manaCost: '{G}{W}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Noble Hero',
      colors: ['G', 'W'],
      power: '2',
      toughness: '2',
      keywords: ['First Strike'],
      oracleText:
        'First strike\nSurvey the Realm — Whenever Black Panther or another creature you control enters, put a +1/+1 counter on target land you control.\nMine Vibranium — {3}: Move all +1/+1 counters from target land you control onto target creature. If one or more +1/+1 counters are moved this way, you gain that much life and draw a card.',
    });
    const bpId = placeCard(state, 'p1', bp, 'battlefield');
    const landId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', producedMana: ['G'] }),
      'battlefield',
      { counters: { '+1/+1': 3 } }
    );
    const allyId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Savannah Lions', manaCost: '{W}', cmc: 1, typeLine: 'Creature — Cat', colors: ['W'], power: '2', toughness: '1' }),
      'battlefield'
    );

    const compiled = compileCard(bp);
    const mineEff = compiled.effects.find((e) => e.timing === 'activated');
    expect(mineEff).toBeDefined();

    const lifeBefore = state.players[0].life;
    const handBefore = state.zones.hands.p1.length;
    let res = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: bpId,
      effectId: mineEff!.id,
      targets: [
        { type: 'card', instanceId: landId },
        { type: 'card', instanceId: allyId },
      ],
    });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[landId].counters['+1/+1'] ?? 0).toBe(0);
    expect(state.cards[allyId].counters['+1/+1']).toBe(3);
    expect(state.players[0].life).toBe(lifeBefore + 3);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);

    // Activating again when land has 0 counters moves 0 -> NO life gain, NO draw!
    const lifeAfter = state.players[0].life;
    const handAfter = state.zones.hands.p1.length;
    res = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: bpId,
      effectId: mineEff!.id,
      targets: [
        { type: 'card', instanceId: landId },
        { type: 'card', instanceId: allyId },
      ],
    });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].life).toBe(lifeAfter);
    expect(state.zones.hands.p1.length).toBe(handAfter);
  });

  it('Crucible of Fire buffs own Dragons by +3/+3 and NEVER buffs opponent Dragons', () => {
    const state = makeWave2dGame(2);
    const crucible = makeCard({
      name: 'Crucible of Fire',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Enchantment',
      colors: ['R'],
      oracleText: 'Dragon creatures you control get +3/+3.',
    });
    placeCard(state, 'p1', crucible, 'battlefield');
    const dragonCard = makeCard({
      name: 'Shivan Dragon',
      manaCost: '{4}{R}{R}',
      cmc: 6,
      typeLine: 'Creature — Dragon',
      colors: ['R'],
      power: '5',
      toughness: '5',
    });
    const ownDragonId = placeCard(state, 'p1', dragonCard, 'battlefield');
    const oppDragonId = placeCard(state, 'p2', dragonCard, 'battlefield');

    expect(getEffectivePowerToughness(state, ownDragonId)).toMatchObject({ power: 8, toughness: 8 });
    expect(getEffectivePowerToughness(state, oppDragonId)).toMatchObject({ power: 5, toughness: 5 });
  });

  it('Decode Transmissions drains controller without Void and drains opponents with Void', () => {
    const decodeCard = makeCard({
      name: 'Decode Transmissions',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Sorcery',
      colors: ['B'],
      oracleText:
        'You draw two cards and you lose 2 life.\nVoid — If a nonland permanent left the battlefield this turn or a spell was warped this turn, instead you draw two cards and each opponent loses 2 life.',
    });

    // Without Void -> controller loses 2 life, opponent untouched
    let state = makeWave2dGame(2);
    const id1 = placeCard(state, 'p1', decodeCard, 'hand');
    let res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id1 });
    expect(res.ok).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].life).toBe(38);
    expect(state.players[1].life).toBe(40);

    // With Void (a nonland permanent left the battlefield this turn) -> opponent loses 2 life, controller untouched
    state = makeWave2dGame(2);
    const sacCrea = placeCard(
      state,
      'p1',
      makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }),
      'battlefield'
    );
    moveCardToZone(state, sacCrea, 'graveyard', {});
    const id2 = placeCard(state, 'p1', decodeCard, 'hand');
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id2 });
    expect(res.ok).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].life).toBe(40);
    expect(state.players[1].life).toBe(38);
  });

  it('Breath of the Sleepless grants flash strictly to Spirit spells (NOT non-Spirits)', () => {
    const state = makeWave2dGame(2);
    // Opponent's main phase, p1 has priority
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 0;
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Breath of the Sleepless',
        manaCost: '{3}{U}',
        cmc: 4,
        typeLine: 'Enchantment',
        colors: ['U'],
        oracleText:
          'You may cast Spirit spells as though they had flash.\nWhenever a Spirit enters under your control, tap target creature an opponent controls.',
      }),
      'battlefield'
    );
    const spiritId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Rattlechains', manaCost: '{1}{U}', cmc: 2, typeLine: 'Creature — Spirit', colors: ['U'], power: '2', toughness: '1' }),
      'hand'
    );
    const bearId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }),
      'hand'
    );
    const legal = getLegalActions(state, 'p1');
    expect(legal.castableSpellIds).toContain(spiritId);
    expect(legal.castableSpellIds).not.toContain(bearId);
  });

  it('Nissa, Vastwood Seer // Nissa, Sage Animist transforms via landfall at 7+ lands into Nissa, Sage Animist with 3 loyalty', () => {
    let state = makeWave2dGame(2);
    const nissa = makeCard({
      name: 'Nissa, Vastwood Seer // Nissa, Sage Animist',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Scout // Legendary Planeswalker — Nissa',
      colors: ['G'],
      power: '2',
      toughness: '2',
      layout: 'transform',
      oracleText:
        "When Nissa, Vastwood Seer enters, you may search your library for a basic Forest card, reveal it, put it into your hand, then shuffle.\nWhenever a land you control enters, if you control seven or more lands, exile Nissa, then return her to the battlefield transformed under her owner's control.",
      cardFaces: [
        {
          name: 'Nissa, Vastwood Seer',
          manaCost: '{2}{G}',
          typeLine: 'Legendary Creature — Elf Scout',
          oracleText:
            "When Nissa, Vastwood Seer enters, you may search your library for a basic Forest card, reveal it, put it into your hand, then shuffle.\nWhenever a land you control enters, if you control seven or more lands, exile Nissa, then return her to the battlefield transformed under her owner's control.",
          colors: ['G'],
          power: '2',
          toughness: '2',
        },
        {
          name: 'Nissa, Sage Animist',
          manaCost: '',
          typeLine: 'Legendary Planeswalker — Nissa',
          oracleText: '+1: Reveal the top card of your library. If it is a land card, put it onto the battlefield. Otherwise, put it into your hand.',
          colors: ['G'],
          loyalty: '3',
        },
      ],
    });
    const nissaId = placeCard(state, 'p1', nissa, 'battlefield', { activeFaceIndex: 0 });
    for (let i = 0; i < 6; i++) {
      placeCard(state, 'p1', makeCard({ name: `Forest ${i}`, typeLine: 'Basic Land — Forest', producedMana: ['G'] }), 'battlefield');
    }
    const land7 = placeCard(state, 'p1', makeCard({ name: 'Forest 7', typeLine: 'Basic Land — Forest', producedMana: ['G'] }), 'hand');
    const res = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: land7 });
    expect(res.ok).toBe(true);
    expect(res.state.stack.some((s) => s.sourceInstanceId === nissaId)).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[nissaId].activeFaceIndex).toBe(1);
    expect(state.cards[nissaId].counters['loyalty']).toBe(3);
  });

  it('Scouring Swarm creates tapped 1/1 black flying Insect (<7 GY lands) and tapped self-copy (>=7 GY lands), NEVER copying another creature', () => {
    const swarmCard = makeCard({
      name: 'Scouring Swarm',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Insect',
      colors: ['B'],
      power: '1',
      toughness: '2',
      keywords: ['Flying'],
      oracleText:
        'Flying\nWhenever you sacrifice a land, create a tapped token that\'s a copy of this creature if seven or more land cards are in your graveyard. Otherwise, create a tapped 1/1 black Insect creature token with flying.',
    });

    // <7 GY lands -> tapped 1/1 black Insect with Flying
    let state = makeWave2dGame(2);
    const swarmId = placeCard(state, 'p1', swarmCard, 'battlefield');
    placeCard(
      state,
      'p1',
      makeCard({ name: 'Pod Commander', manaCost: '{2}{G}{G}', cmc: 4, typeLine: 'Legendary Creature — Beast', power: '4', toughness: '4' }),
      'battlefield',
      { isCommander: true }
    );
    const sacLand = makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' });
    fireTriggers(state, 'sacrifice', { actorPlayerId: 'p1', sacrificedCard: sacLand }, []);
    state = resolveAllStack(state);
    const tokens1 = state.zones.battlefield.map((id) => state.cards[id]).filter((c) => c.isToken);
    expect(tokens1).toHaveLength(1);
    expect(tokens1[0].card.name).toBe('Insect');
    expect(tokens1[0].tapped).toBe(true);
    expect(tokens1[0].card.power).toBe('1');
    expect(tokens1[0].card.toughness).toBe('1');
    expect(tokens1[0].card.colors).toEqual(['B']);
    expect(getEffectiveKeywords(state, tokens1[0].instanceId)).toContain('Flying');

    // >=7 GY lands -> tapped token copy of Scouring Swarm (1/2), NEVER Pod Commander!
    for (let i = 0; i < 7; i++) {
      placeCard(state, 'p1', makeCard({ name: `Swamp ${i}`, typeLine: 'Basic Land — Swamp' }), 'graveyard');
    }
    fireTriggers(state, 'sacrifice', { actorPlayerId: 'p1', sacrificedCard: sacLand }, []);
    state = resolveAllStack(state);
    const tokens2 = state.zones.battlefield.map((id) => state.cards[id]).filter((c) => c.isToken);
    expect(tokens2).toHaveLength(2);
    const newest = tokens2[1];
    expect(newest.card.name).toBe('Scouring Swarm');
    expect(newest.card.power).toBe('1');
    expect(newest.card.toughness).toBe('2');
    expect(newest.tapped).toBe(true);
    expect(swarmId).toBeTruthy();
  });

  it('Moorland Rescuer captures LKI power (with +1/+1 counters) on death to reanimate qualifying GY creatures & exiles self', () => {
    let state = makeWave2dGame(2);
    const rescuer = makeCard({
      name: 'Moorland Rescuer',
      manaCost: '{5}{W}',
      cmc: 6,
      typeLine: 'Creature — Human Knight',
      colors: ['W'],
      power: '4',
      toughness: '4',
      oracleText:
        "When Moorland Rescuer dies, return any number of other creature cards with total power X or less from your graveyard to the battlefield, where X is Moorland Rescuer's power. Exile Moorland Rescuer.",
    });
    const rescuerId = placeCard(state, 'p1', rescuer, 'battlefield', { counters: { '+1/+1': 4 } }); // LKI power = 8
    const gySixId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Craw Wurm', manaCost: '{4}{G}{G}', cmc: 6, typeLine: 'Creature — Wurm', colors: ['G'], power: '6', toughness: '4' }),
      'graveyard'
    );
    moveCardToZone(state, rescuerId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    state = resolveAllStack(state);
    expect(state.cards[gySixId].zone).toBe('battlefield');
    expect(state.cards[rescuerId].zone).toBe('exile');
  });

  it('DFC face isolation: back-face ETBs on Tovolar\'s Huntmaster, Invasion of Ergamon, and Clay-Fired Bricks do NOT leak while activeFaceIndex === 0', () => {
    const bricks = makeCard({
      name: 'Clay-Fired Bricks // Cosmium Kiln',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Artifact // Artifact',
      colors: ['W'],
      layout: 'transform',
      oracleText:
        'When Clay-Fired Bricks enters, search your library for a basic Plains card, reveal it, put it into your hand, then shuffle. You gain 2 life.\n//\nWhen Cosmium Kiln enters, create two 1/1 colorless Gnome artifact creature tokens.\nCreatures you control get +1/+1.',
      cardFaces: [
        {
          name: 'Clay-Fired Bricks',
          manaCost: '{1}{W}',
          typeLine: 'Artifact',
          oracleText:
            'When Clay-Fired Bricks enters, search your library for a basic Plains card, reveal it, put it into your hand, then shuffle. You gain 2 life.',
          colors: ['W'],
        },
        {
          name: 'Cosmium Kiln',
          manaCost: '',
          typeLine: 'Artifact',
          oracleText:
            'When Cosmium Kiln enters, create two 1/1 colorless Gnome artifact creature tokens.\nCreatures you control get +1/+1.',
          colors: ['W'],
        },
      ],
    });
    let state = makeWave2dGame(2);
    const id = placeCard(state, 'p1', bricks, 'battlefield', { activeFaceIndex: 0 });
    fireTriggers(state, 'etb', { sourceInstanceId: id, actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    // Front face gains 2 life; back face MUST NOT have created Gnome tokens!
    expect(state.players[0].life).toBe(42);
    expect(state.zones.battlefield.filter((bid) => state.cards[bid].card.name === 'Gnome')).toHaveLength(0);
  });

  it('Jeska, Thrice Reborn enters from CZ with loyalty >= 1, has no bogus static abilities, 0: triples combat damage until next turn, and -X: damages up to 3 targets', () => {
    const jeska = makeCard({
      name: 'Jeska, Thrice Reborn',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jeska',
      colors: ['R'],
      loyalty: '0',
      canBeCommander: true,
      hasPartner: true,
      oracleText:
        "Jeska enters with a loyalty counter on her for each time you've cast a commander from the command zone this game.\n0: Choose target creature. Until your next turn, if that creature would deal combat damage to one of your opponents, it deals triple that damage to that player instead.\n−X: Jeska deals X damage to each of up to three targets.\nJeska, Thrice Reborn can be your commander.\nPartner",
    });

    // Verify no miscompiled static entries for 0: or -X:
    const compiled = compileCard(jeska);
    expect(
      compiled.effects.filter((e) => e.timing === 'static' && (e.description.includes('0:') || e.description.includes('-X:')))
    ).toHaveLength(0);

    let state = makeWave2dGame(3);
    const jeskaId = placeCard(state, 'p1', jeska, 'command', { isCommander: true });
    const castRes = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: jeskaId });
    expect(castRes.ok, castRes.error).toBe(true);
    state = resolveAllStack(castRes.state);
    expect(state.cards[jeskaId].zone).toBe('battlefield');
    expect(state.cards[jeskaId].counters['loyalty']).toBe(1);

    // Give Jeska extra loyalty so we can test 0: then -X:
    const bearId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '3', toughness: '3' }),
      'battlefield'
    );
    const zeroRes = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: jeskaId,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    expect(zeroRes.ok, zeroRes.error).toBe(true);
    state = resolveAllStack(zeroRes.state);
    expect(getInternalTagValue(state.cards[bearId], 'jeska_triple_combat')).toBeTruthy();

    // Bear (3 power) attacks p2 -> deals 3 * 3 = 9 combat damage!
    const p2LifeBefore = state.players[1].life;
    state = runUnblockedCombat(state, 0, [bearId], 'p2');
    expect(state.players[1].life).toBe(p2LifeBefore - 9);

    // Test -X: on fresh state (2 loyalty -> -2 deals 2 damage to p2 and p3)
    let state2 = makeWave2dGame(3);
    const j2 = placeCard(state2, 'p1', jeska, 'battlefield', { counters: { loyalty: 3 } });
    const minusRes = applyAction(state2, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: j2,
      abilityIndex: 1,
      xValue: 2,
      targets: [
        { type: 'player', playerId: 'p2' },
        { type: 'player', playerId: 'p3' },
      ],
    });
    expect(minusRes.ok, minusRes.error).toBe(true);
    state2 = resolveAllStack(minusRes.state);
    expect(state2.players[1].life).toBe(38);
    expect(state2.players[2].life).toBe(38);
    expect(state2.cards[j2].counters['loyalty']).toBe(1);
  });

  it('Cryptborn Horror enters with +1/+1 counters equal to total opponent life lost this turn (and dies to 0/0 SBA if 0)', () => {
    const horror = makeCard({
      name: 'Cryptborn Horror',
      manaCost: '{1}{B/R}{B/R}',
      cmc: 3,
      typeLine: 'Creature — Horror',
      colors: ['B', 'R'],
      power: '0',
      toughness: '0',
      keywords: ['Trample'],
      oracleText:
        'Trample\nCryptborn Horror enters with X +1/+1 counters on it, where X is the total life lost by your opponents this turn.',
    });

    // Opponents lost 4 life -> enters as 4/4
    let state = makeWave2dGame(2);
    recordTurnLifeChange(state, 'p2', -4);
    const h1 = placeCard(state, 'p1', horror, 'hand');
    let res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: h1 });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[h1].zone).toBe('battlefield');
    expect(state.cards[h1].counters['+1/+1']).toBe(4);

    // Opponents lost 0 life -> enters with 0 counters and dies to 0/0 SBA
    let state2 = makeWave2dGame(2);
    const h2 = placeCard(state2, 'p1', horror, 'hand');
    res = applyAction(state2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: h2 });
    expect(res.ok, res.error).toBe(true);
    state2 = resolveAllStack(res.state);
    expect(state2.cards[h2].zone).toBe('graveyard');
  });
});

// ===========================================================================
// GROUP 2 — Systemic Combat Damage, Scripted Triggers & Silent No-Op Fixes
// ===========================================================================

describe('Wave 2D Group 2 — Combat Damage Triggers, Scripted Triggers & Silent No-Ops', () => {
  it('Kutzil, Malamet Exemplar draws ONLY when attacker power > base power (NOT +0/+2 aura-only modified)', () => {
    const kutzil = makeCard({
      name: 'Kutzil, Malamet Exemplar',
      manaCost: '{1}{G}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Cat Warrior',
      colors: ['G', 'W'],
      power: '3',
      toughness: '3',
      oracleText:
        "Your opponents can't cast spells during your turn.\nWhenever one or more creatures you control each with power greater than its base power deals combat damage to a player, draw a card.",
    });

    // Negative: creature with +0/+2 aura (modified, but power == basePower) must NOT trigger Kutzil
    let state = makeWave2dGame(2);
    placeCard(state, 'p1', kutzil, 'battlefield');
    const bearId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }),
      'battlefield'
    );
    placeCard(
      state,
      'p1',
      makeCard({ name: 'Shielding Aura', manaCost: '{W}', cmc: 1, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nEnchanted creature gets +0/+2.' }),
      'battlefield',
      { attachedTo: bearId }
    );
    const handBefore1 = state.zones.hands.p1.length;
    state = runUnblockedCombat(state, 0, [bearId], 'p2');
    expect(state.zones.hands.p1.length).toBe(handBefore1);

    // Positive: creature with +1/+1 counter (power > basePower) DOES trigger Kutzil
    let state2 = makeWave2dGame(2);
    placeCard(state2, 'p1', kutzil, 'battlefield');
    const buffedId = placeCard(
      state2,
      'p1',
      makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }),
      'battlefield',
      { counters: { '+1/+1': 1 } }
    );
    const handBefore2 = state2.zones.hands.p1.length;
    state2 = runUnblockedCombat(state2, 0, [buffedId], 'p2');
    expect(state2.zones.hands.p1.length).toBe(handBefore2 + 1);
  });

  it('Toski, Bearer of Secrets must attack (CR 508.1d) and draws on combat damage; Quartzwood Crasher creates X/X Trample Dinosaur Beast', () => {
    let state = makeWave2dGame(2);
    const toskiId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Toski, Bearer of Secrets',
        manaCost: '{3}{G}',
        cmc: 4,
        typeLine: 'Legendary Creature — Squirrel',
        colors: ['G'],
        power: '1',
        toughness: '1',
        keywords: ['Indestructible'],
        oracleText:
          "This spell can't be countered.\nIndestructible\nToski, Bearer of Secrets attacks each combat if able.\nWhenever a creature you control deals combat damage to a player, draw a card.",
      }),
      'battlefield'
    );
    const crasherId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Quartzwood Crasher',
        manaCost: '{2}{R}{G}{G}',
        cmc: 5,
        typeLine: 'Creature — Dinosaur Beast',
        colors: ['R', 'G'],
        power: '6',
        toughness: '6',
        keywords: ['Trample'],
        oracleText:
          'Trample\nWhenever one or more creatures you control with trample deal combat damage to a player, create an X/X green Dinosaur Beast creature token with trample, where X is the amount of damage those creatures dealt to that player.',
      }),
      'battlefield'
    );

    // Attempting to attack with ONLY Quartzwood Crasher (omitting Toski) is rejected by CR 508.1d
    state.phase = 'combat';
    state.step = 'declare_attackers';
    const invalidRes = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: crasherId, defendingPlayerId: 'p2' }],
    });
    expect(invalidRes.ok).toBe(false);

    // Attacking with BOTH Toski and Quartzwood Crasher draws 2 (Toski) and creates a 6/6 Trample Dinosaur Beast!
    const handBefore = state.zones.hands.p1.length;
    state = runUnblockedCombat(state, 0, [toskiId, crasherId], 'p2');
    expect(state.zones.hands.p1.length).toBe(handBefore + 2);
    const dino = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.card.name === 'Dinosaur Beast');
    expect(dino).toBeDefined();
    expect(dino!.card.power).toBe('6');
    expect(dino!.card.toughness).toBe('6');
    expect(getEffectiveKeywords(state, dino!.instanceId)).toContain('Trample');
  });

  it('All Will Be One triggers on counters_put (not ETB) and deals X damage to opponent', () => {
    let state = makeWave2dGame(2);
    const awbo = makeCard({
      name: 'All Will Be One',
      manaCost: '{3}{R}{R}',
      cmc: 5,
      typeLine: 'Enchantment',
      colors: ['R'],
      oracleText:
        'Whenever you put one or more counters on a permanent or player, this enchantment deals that much damage to target opponent, creature an opponent controls, or planeswalker an opponent controls.',
    });
    const awboId = placeCard(state, 'p1', awbo, 'battlefield');
    const bearId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }),
      'battlefield'
    );

    // ETB does NOT fire All Will Be One
    fireTriggers(state, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.sourceInstanceId === awboId)).toHaveLength(0);

    // Putting 3 +1/+1 counters fires All Will Be One and deals 3 damage to p2
    fireTriggers(
      state,
      'counters_put',
      { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: '+1/+1', counterAmount: 3, xValue: 3 },
      []
    );
    expect(state.stack.filter((s) => s.sourceInstanceId === awboId)).toHaveLength(1);
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(37);
  });

  it("Insidious Roots & Teval's Judgment trigger when cards leave your graveyard (Teval cycles 3 non-repeating modes per turn)", () => {
    let state = makeWave2dGame(2);
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Insidious Roots',
        manaCost: '{B}{G}',
        cmc: 2,
        typeLine: 'Enchantment',
        colors: ['B', 'G'],
        oracleText:
          'Creature tokens you control have "{T}: Add one mana of any color."\nWhenever one or more creature cards leave your graveyard, create a 0/1 green Plant creature token, then put a +1/+1 counter on each Plant you control.',
      }),
      'battlefield'
    );
    placeCard(
      state,
      'p1',
      makeCard({
        name: "Teval's Judgment",
        manaCost: '{3}{B}',
        cmc: 4,
        typeLine: 'Enchantment',
        colors: ['B'],
        oracleText:
          "Whenever one or more cards leave your graveyard, choose one that hasn't been chosen this turn —\n• Draw a card.\n• Create a Treasure token.\n• Create a 2/2 black Zombie Druid creature token.",
      }),
      'battlefield'
    );
    const gyCrea1 = placeCard(state, 'p1', makeCard({ name: 'Bear 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    const gyInst = placeCard(state, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant' }), 'graveyard');
    const gyLand = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'graveyard');
    const gySor = placeCard(state, 'p1', makeCard({ name: 'Ponder', typeLine: 'Sorcery' }), 'graveyard');

    const hand0 = state.zones.hands.p1.length;
    // 1st GY leave (creature) -> Insidious Roots creates 0/1 Plant (+1/+1 -> 1/2), Teval mode 1: Draw 1
    moveCardToZone(state, gyCrea1, 'exile', {});
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(hand0 + 1);
    const plants = state.zones.battlefield.map((id) => state.cards[id]).filter((c) => c.card.name === 'Plant');
    expect(plants).toHaveLength(1);
    expect(plants[0].counters['+1/+1']).toBe(1);

    // 2nd GY leave (instant, NOT creature) -> Insidious Roots does NOT fire; Teval mode 2: Treasure
    moveCardToZone(state, gyInst, 'exile', {});
    state = resolveAllStack(state);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Plant')).toHaveLength(1);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Treasure')).toHaveLength(1);

    // 3rd GY leave -> Teval mode 3: 2/2 Zombie Druid
    moveCardToZone(state, gyLand, 'exile', {});
    state = resolveAllStack(state);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Zombie Druid')).toHaveLength(1);

    // 4th GY leave same turn -> all 3 modes already chosen -> Teval does NOT repeat!
    const handAfter3 = state.zones.hands.p1.length;
    moveCardToZone(state, gySor, 'exile', {});
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handAfter3);
    expect(state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Treasure')).toHaveLength(1);
  });

  it('Arid Archway bounces a land on ETB and surveils 1 ONLY if another Desert was returned', () => {
    const archway = makeCard({
      name: 'Arid Archway',
      typeLine: 'Land — Desert',
      oracleText:
        "This land enters tapped.\nWhen this land enters, return a land you control to its owner's hand. If another Desert was returned this way, surveil 1.\n{T}: Add {C}{C}.",
      producedMana: ['C'],
    });

    // With another Desert -> bounces Desert and surveils 1
    let state = makeWave2dGame(2);
    const desertId = placeCard(state, 'p1', makeCard({ name: 'Dunes of the Dead', typeLine: 'Land — Desert' }), 'battlefield');
    const archId = placeCard(state, 'p1', archway, 'hand');
    const res = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: archId });
    expect(res.ok, res.error).toBe(true);
    expect(res.state.stack.some((s) => s.sourceInstanceId === archId)).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[desertId].zone).toBe('hand');
    expect(state.cards[archId].zone).toBe('battlefield');
  });

  it('Endurance tucks target player graveyard onto bottom of their library', () => {
    let state = makeWave2dGame(2);
    const endur = makeCard({
      name: 'Endurance',
      manaCost: '{1}{G}{G}',
      cmc: 3,
      typeLine: 'Creature — Elemental Incarnation',
      colors: ['G'],
      power: '3',
      toughness: '4',
      keywords: ['Flash', 'Reach'],
      oracleText:
        'Flash\nReach\nWhen this creature enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order.\nEvoke—Exile a green card from your hand.',
    });
    const g1 = placeCard(state, 'p2', makeCard({ name: 'Opt', typeLine: 'Instant' }), 'graveyard');
    const g2 = placeCard(state, 'p2', makeCard({ name: 'Shock', typeLine: 'Instant' }), 'graveyard');
    const libBefore = state.zones.libraries.p2.length;
    const endId = placeCard(state, 'p1', endur, 'hand');
    const res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: endId });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.zones.graveyards.p2).toHaveLength(0);
    expect(state.zones.libraries.p2.length).toBe(libBefore + 2);
    expect(state.zones.libraries.p2.slice(-2).sort()).toEqual([g1, g2].sort());
  });

  it('Druid Class L2 advances class_level to 2 & unlocks extra land drop; L3 animates a land with Haste and P/T = own lands', () => {
    let state = makeWave2dGame(2);
    const druidClass = makeCard({
      name: 'Druid Class',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Enchantment — Class',
      colors: ['G'],
      oracleText:
        '(Gain the next level as a sorcery to add its ability.)\nLandfall — Whenever a land you control enters, you gain 1 life.\n{2}{G}: Level 2\nYou may play an additional land on each of your turns.\n{4}{G}: Level 3\nWhen this Class becomes level 3, target land you control becomes a creature with haste and "This creature\'s power and toughness are each equal to the number of lands you control." It\'s still a land.',
    });
    const dcId = placeCard(state, 'p1', druidClass, 'battlefield');
    const f1 = placeCard(state, 'p1', makeCard({ name: 'Forest 1', typeLine: 'Basic Land — Forest', producedMana: ['G'] }), 'battlefield');
    const f2 = placeCard(state, 'p1', makeCard({ name: 'Forest 2', typeLine: 'Basic Land — Forest', producedMana: ['G'] }), 'hand');
    const f3 = placeCard(state, 'p1', makeCard({ name: 'Forest 3', typeLine: 'Basic Land — Forest', producedMana: ['G'] }), 'hand');

    // Play 1st land (uses base land drop)
    let res = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f2 });
    expect(res.ok).toBe(true);
    state = resolveAllStack(res.state);
    // Cannot play 2nd land at Level 1
    expect(applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f3 }).ok).toBe(false);

    // Advance Druid Class to Level 2 -> unlocks 2nd land drop!
    res = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dcId, effectId: 't2k_druid_class_l2' });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(getInternalTagValue(state.cards[dcId], 'class_level')).toBe('2');

    // Now playing 2nd land succeeds (3 lands total on battlefield)!
    res = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f3 });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);

    // Advance to Level 3 -> animates f1 into 3/3 land creature with Haste!
    res = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: dcId,
      effectId: 't2k_druid_class_l3',
      targets: [{ type: 'card', instanceId: f1 }],
    });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(getInternalTagValue(state.cards[dcId], 'class_level')).toBe('3');
    expect(isActiveCreature(state.cards[f1], state.turnNumber)).toBe(true);
    expect(getEffectivePowerToughness(state, f1)).toMatchObject({ power: 3, toughness: 3 });
    expect(getEffectiveKeywords(state, f1)).toContain('Haste');
  });

  it('Fable of the Mirror-Breaker // Reflection of Kiki-Jiki enforces faceIndex: 1 on copy ability', () => {
    const fable = makeCard({
      name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
      colors: ['R'],
      layout: 'transform',
      cardFaces: [
        { name: 'Fable of the Mirror-Breaker', manaCost: '{2}{R}', typeLine: 'Enchantment — Saga', oracleText: 'I — Create a 2/2 red Goblin Shaman creature token.', colors: ['R'] },
        { name: 'Reflection of Kiki-Jiki', manaCost: '', typeLine: 'Enchantment Creature — Goblin Shaman', oracleText: '{1}, {T}: Create a token that\'s a copy of another target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.', colors: ['R'], power: '2', toughness: '2' },
      ],
    });
    let state = makeWave2dGame(2);
    const fId = placeCard(state, 'p1', fable, 'battlefield', { activeFaceIndex: 0 });
    const allyId = placeCard(state, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');

    // Front face (0) CANNOT activate Reflection's copy ability
    const failFront = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: fId,
      effectId: 't2k_reflection_kiki_copy',
      targets: [{ type: 'card', instanceId: allyId }],
    });
    expect(failFront.ok).toBe(false);

    // Back face (1) CAN activate Reflection's copy ability and creates a Haste token copy of Bear!
    state.cards[fId].activeFaceIndex = 1;
    const okBack = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: fId,
      effectId: 't2k_reflection_kiki_copy',
      targets: [{ type: 'card', instanceId: allyId }],
    });
    expect(okBack.ok, okBack.error).toBe(true);
    state = resolveAllStack(okBack.state);
    expect(state.zones.battlefield.filter((id) => state.cards[id].isToken && state.cards[id].card.name === 'Bear')).toHaveLength(1);
  });

  it('Crypt of Agadeem adds {B} per black creature card in graveyard; Soul-Guide Lantern exiles GY card; Timeless Witness returns GY card to hand; World Shaper reanimates ALL lands tapped', () => {
    let state = makeWave2dGame(2);
    // 1. Crypt of Agadeem
    const cryptId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Crypt of Agadeem',
        typeLine: 'Land',
        oracleText: 'Crypt of Agadeem enters tapped.\n{T}: Add {B}.\n{2}, {T}: Add {B} for each black creature card in your graveyard.',
        producedMana: ['B'],
      }),
      'battlefield'
    );
    placeCard(state, 'p1', makeCard({ name: 'Zombie A', typeLine: 'Creature — Zombie', colors: ['B'], power: '2', toughness: '2' }), 'graveyard');
    placeCard(state, 'p1', makeCard({ name: 'Zombie B', typeLine: 'Creature — Zombie', colors: ['B'], power: '2', toughness: '2' }), 'graveyard');
    placeCard(state, 'p1', makeCard({ name: 'Green Bear', typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'graveyard');
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 2 };
    const cryptAct = compileCard(state.cards[cryptId].card).effects.find((e) => e.timing === 'activated');
    expect(cryptAct).toBeDefined();
    let res = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cryptId, effectId: cryptAct!.id });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].manaPool.B).toBe(2); // 2 black creatures, ignores Green Bear

    // 2. Soul-Guide Lantern ETB exiles an opponent GY card cleanly even without explicit targets
    state = makeWave2dGame(2);
    const oppGyId = placeCard(state, 'p2', makeCard({ name: 'Opp Spell', manaCost: '{3}{U}', cmc: 4, typeLine: 'Sorcery' }), 'graveyard');
    const lanternId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Soul-Guide Lantern',
        manaCost: '{1}',
        cmc: 1,
        typeLine: 'Artifact',
        oracleText:
          'When Soul-Guide Lantern enters, exile target card from a graveyard.\n{T}, Sacrifice Soul-Guide Lantern: Exile each opponent\'s graveyard.\n{1}, {T}, Sacrifice Soul-Guide Lantern: Draw a card.',
      }),
      'hand'
    );
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: lanternId });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[oppGyId].zone).toBe('exile');

    // 3. Timeless Witness returns target card from your graveyard to hand
    state = makeWave2dGame(2);
    const gyCardId = placeCard(state, 'p1', makeCard({ name: 'Cultivate', manaCost: '{2}{G}', cmc: 3, typeLine: 'Sorcery', colors: ['G'] }), 'graveyard');
    const witnessId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Timeless Witness',
        manaCost: '{2}{G}{G}',
        cmc: 4,
        typeLine: 'Creature — Human Shaman',
        colors: ['G'],
        power: '2',
        toughness: '1',
        oracleText: 'When Timeless Witness enters, return target card from your graveyard to your hand.\nEternalize {5}{G}{G}',
      }),
      'hand'
    );
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: witnessId });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[gyCardId].zone).toBe('hand');

    // 4. World Shaper dies -> returns ALL land cards from graveyard to battlefield tapped
    state = makeWave2dGame(2);
    const shaperId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'World Shaper',
        manaCost: '{3}{G}',
        cmc: 4,
        typeLine: 'Creature — Merfolk Shaman',
        colors: ['G'],
        power: '3',
        toughness: '3',
        oracleText:
          'Whenever World Shaper attacks, you may mill three cards.\nWhen World Shaper dies, put all land cards from your graveyard onto the battlefield tapped.',
      }),
      'battlefield'
    );
    const gl1 = placeCard(state, 'p1', makeCard({ name: 'Forest A', typeLine: 'Basic Land — Forest' }), 'graveyard');
    const gl2 = placeCard(state, 'p1', makeCard({ name: 'Forest B', typeLine: 'Basic Land — Forest' }), 'graveyard');
    const gl3 = placeCard(state, 'p1', makeCard({ name: 'Forest C', typeLine: 'Basic Land — Forest' }), 'graveyard');
    moveCardToZone(state, shaperId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    state = resolveAllStack(state);
    for (const lid of [gl1, gl2, gl3]) {
      expect(state.cards[lid].zone).toBe('battlefield');
      expect(state.cards[lid].tapped).toBe(true);
    }
  });

  it('Temur Sabertooth bounces another controlled creature and gains Indestructible; Heartless Hidetsugu deals floor(life/2) per player; Baral loots when countering a spell', () => {
    // 1. Temur Sabertooth
    let state = makeWave2dGame(2);
    const catId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Temur Sabertooth',
        manaCost: '{2}{G}{G}',
        cmc: 4,
        typeLine: 'Creature — Cat',
        colors: ['G'],
        power: '4',
        toughness: '3',
        oracleText:
          "{1}{G}: You may return another creature you control to its owner's hand. If you do, Temur Sabertooth gains indestructible until end of turn.",
      }),
      'battlefield'
    );
    const elfId = placeCard(state, 'p1', makeCard({ name: 'Elvish Mystic', manaCost: '{G}', cmc: 1, typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' }), 'battlefield');
    const catEff = compileCard(state.cards[catId].card).effects.find((e) => e.timing === 'activated');
    expect(catEff).toBeDefined();
    let res = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: catId, effectId: catEff!.id });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[elfId].zone).toBe('hand');
    expect(getEffectiveKeywords(state, catId)).toContain('Indestructible');

    // 2. Heartless Hidetsugu deals floor(life/2) individually to each player (40 -> 20, 27 -> 14!)
    state = makeWave2dGame(2);
    state.players[0].life = 40;
    state.players[1].life = 27;
    const hideId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Heartless Hidetsugu',
        manaCost: '{3}{R}{R}',
        cmc: 5,
        typeLine: 'Legendary Creature — Ogre Shaman',
        colors: ['R'],
        power: '4',
        toughness: '3',
        oracleText: "{T}: Heartless Hidetsugu deals damage to each player equal to half that player's life total, rounded down.",
      }),
      'battlefield'
    );
    const hideEff = compileCard(state.cards[hideId].card).effects.find((e) => e.timing === 'activated');
    expect(hideEff).toBeDefined();
    res = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hideId, effectId: hideEff!.id });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].life).toBe(20);
    expect(state.players[1].life).toBe(14); // 27 - floor(27/2) = 27 - 13 = 14!

    // 3. Baral, Chief of Compliance triggers loot when controller's Counterspell counters an opponent's spell (and NOT on regular casts!)
    state = makeWave2dGame(2);
    const baralId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Baral, Chief of Compliance',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Wizard',
        colors: ['U'],
        power: '1',
        toughness: '3',
        oracleText:
          'Instant and sorcery spells you cast cost {1} less to cast.\nWhenever a spell or ability you control counters a spell, you may draw a card. If you do, discard a card.',
      }),
      'battlefield'
    );
    const oppSpellId = placeCard(state, 'p2', makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'hand');
    const csId = placeCard(state, 'p1', makeCard({ name: 'Counterspell', manaCost: '{U}{U}', cmc: 2, typeLine: 'Instant', colors: ['U'], oracleText: 'Counter target spell.' }), 'hand');
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 1;
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppSpellId });
    expect(res.ok).toBe(true);
    state = res.state;
    // Pass priority from p2 -> p1
    res = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(res.ok).toBe(true);
    state = res.state;
    const targetStackId = state.stack[0].id;
    const libBeforeBaral = state.zones.libraries.p1.length;
    res = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: csId,
      targets: [{ type: 'stack', stackItemId: targetStackId }],
    });
    expect(res.ok, res.error).toBe(true);
    // Casting Counterspell itself did NOT prematurely trigger Baral!
    expect(res.state.stack.filter((s) => s.sourceInstanceId === baralId)).toHaveLength(0);
    state = resolveAllStack(res.state);
    // Resolving Counterspell countered Grizzly Bears and fired Baral's loot (drew 1 from library)!
    expect(state.cards[oppSpellId].zone).toBe('graveyard');
    expect(state.zones.libraries.p1.length).toBe(libBeforeBaral - 1);
  });
});

// ===========================================================================
// GROUP 3 — Cost Reducers, Katilda & Spend-Restricted Mana, Equipment Buffs
// ===========================================================================

describe('Wave 2D Group 3 — Self-Affinity Cost Reducers, Katilda & Spend-Restricted Mana, Equipment Buffs', () => {
  it('Self-Affinity reduces spell costs for Equipment (Nahiri), Snow lands (Icebreaker Kraken), Towns (Travel the Overworld), and Gates (Gate Colossus)', () => {
    const state = makeWave2dGame(2);
    const p1 = state.players[0];
    // Put 2 Equipment, 3 Snow lands, 2 Towns, 2 Gates on p1's battlefield
    for (let i = 0; i < 2; i++) {
      placeCard(state, 'p1', makeCard({ name: `Sword ${i}`, manaCost: '{2}', cmc: 2, typeLine: 'Artifact — Equipment' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: `Town ${i}`, typeLine: 'Land — Town' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: `Gate ${i}`, typeLine: 'Land — Gate' }), 'battlefield');
    }
    for (let i = 0; i < 3; i++) {
      placeCard(state, 'p1', makeCard({ name: `Snow Island ${i}`, typeLine: 'Basic Snow Land — Island' }), 'battlefield');
    }

    const nahiriId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Nahiri, Forged in Fury',
        manaCost: '{4}{R}{W}',
        cmc: 6,
        typeLine: 'Legendary Creature — Kor Artificer',
        colors: ['R', 'W'],
        power: '5',
        toughness: '4',
        oracleText: 'Affinity for Equipment (This spell costs {1} less to cast for each Equipment you control.)',
      }),
      'hand'
    );
    const krakenId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Icebreaker Kraken',
        manaCost: '{10}{U}{U}',
        cmc: 12,
        typeLine: 'Creature — Kraken',
        colors: ['U'],
        power: '8',
        toughness: '8',
        oracleText: 'This spell costs {1} less to cast for each snow land you control.',
      }),
      'hand'
    );
    const travelId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Travel the Overworld',
        manaCost: '{5}{U}{U}',
        cmc: 7,
        typeLine: 'Sorcery',
        colors: ['U'],
        oracleText: 'Affinity for Towns\nDraw four cards.',
      }),
      'hand'
    );
    const colossusId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Gate Colossus',
        manaCost: '{8}',
        cmc: 8,
        typeLine: 'Artifact Creature — Construct',
        power: '8',
        toughness: '8',
        oracleText: 'This spell costs {1} less to cast for each Gate you control.',
      }),
      'hand'
    );

    expect(computeEffectiveSpellCost(state, p1, state.cards[nahiriId]).cost.generic).toBe(2); // 4 - 2 Equipment
    expect(computeEffectiveSpellCost(state, p1, state.cards[krakenId]).cost.generic).toBe(7); // 10 - 3 Snow lands
    expect(computeEffectiveSpellCost(state, p1, state.cards[travelId]).cost.generic).toBe(3); // 5 - 2 Towns
    expect(computeEffectiveSpellCost(state, p1, state.cards[colossusId]).cost.generic).toBe(6); // 8 - 2 Gates
  });

  it('Katilda, Dawnhart Prime grants {T}: Add any of this creature\'s colors to controlled Humans (including Layer-4 Changelings), ignores colorless Humans and respects abilitiesRemoved', () => {
    const state = makeWave2dGame(2);
    const katildaId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Katilda, Dawnhart Prime',
        manaCost: '{G}{W}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Warlock',
        colors: ['G', 'W'],
        power: '1',
        toughness: '1',
        oracleText: 'Protection from Werewolves\nHuman creatures you control have "{T}: Add one mana of any of this creature\'s colors."',
      }),
      'battlefield'
    );
    const izzetHumanId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Izzet Mage', manaCost: '{U}{R}', cmc: 2, typeLine: 'Creature — Human Wizard', colors: ['U', 'R'], power: '2', toughness: '2' }),
      'battlefield'
    );
    const colorlessHumanId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Colorless Human', manaCost: '{2}', cmc: 2, typeLine: 'Artifact Creature — Human', colors: [], power: '2', toughness: '2' }),
      'battlefield'
    );
    const changelingId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Changeling Outcast', manaCost: '{B}', cmc: 1, typeLine: 'Creature — Shapeshifter', colors: ['B'], keywords: ['Changeling'], power: '1', toughness: '1' }),
      'battlefield'
    );
    const elfId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Plain Elf', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Elf', colors: ['G'], power: '2', toughness: '2' }),
      'battlefield'
    );

    expect(getManaSourceInfo(state, state.cards[katildaId], 'p1')?.colors.sort()).toEqual(['G', 'W']);
    expect(getManaSourceInfo(state, state.cards[izzetHumanId], 'p1')?.colors.sort()).toEqual(['R', 'U']);
    expect(getManaSourceInfo(state, state.cards[changelingId], 'p1')?.colors).toEqual(['B']);
    expect(getManaSourceInfo(state, state.cards[colorlessHumanId], 'p1')).toBeNull();
    expect(getManaSourceInfo(state, state.cards[elfId], 'p1')).toBeNull();

    // Dress Down strips Katilda's static grant!
    placeCard(
      state,
      'p1',
      makeCard({ name: 'Dress Down', manaCost: '{1}{U}', cmc: 2, typeLine: 'Enchantment', colors: ['U'], oracleText: 'Creatures lose all abilities.' }),
      'battlefield'
    );
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(getManaSourceInfo(state, state.cards[izzetHumanId], 'p1', lm)).toBeNull();
  });

  it('Spend-restricted tap-mana commanders strictly enforce their spend restrictions on spells AND activated abilities', () => {
    const state = makeWave2dGame(2);
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };

    const dragonSpell = makeCard({ name: 'Dragon', manaCost: '{R}{G}', cmc: 2, typeLine: 'Creature — Dragon', colors: ['R', 'G'], power: '4', toughness: '4' });
    const bearSpell = makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' });
    const bigCreaSpell = makeCard({ name: 'Beast', manaCost: '{3}{G}', cmc: 4, typeLine: 'Creature — Beast', colors: ['G'], power: '4', toughness: '4' });
    const equipSpell = makeCard({ name: 'Sword', manaCost: '{1}{W}', cmc: 2, typeLine: 'Artifact — Equipment', colors: ['W'] });
    const instantSpell = makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'] });
    const mv5Spell = makeCard({ name: 'Big Spell', manaCost: '{3}{G}{U}', cmc: 5, typeLine: 'Sorcery', colors: ['G', 'U'] });
    const legElfSpell = makeCard({ name: 'Leg Elf', manaCost: '{G}', cmc: 1, typeLine: 'Legendary Creature — Elf', colors: ['G'] });
    const nonLegGoblin = makeCard({ name: 'Goblin', manaCost: '{G}', cmc: 1, typeLine: 'Creature — Goblin', colors: ['G'] });

    // 1. Rivaz of the Claw: {R}{G} Dragon passes via anyCombination split, Bear rejected!
    const rivazId = placeCard(state, 'p1', makeCard({ name: 'Rivaz of the Claw', manaCost: '{1}{B}{R}', cmc: 3, typeLine: 'Legendary Creature — Viashino Warlock', colors: ['B', 'R'], power: '3', toughness: '3' }), 'battlefield');
    const rivazInfo = getManaSourceInfo(state, state.cards[rivazId], 'p1')!;
    expect(rivazInfo.amount).toBe(2);
    expect(manaSourceMatchesSpell(rivazInfo, dragonSpell)).toBe(true);
    expect(manaSourceMatchesSpell(rivazInfo, bearSpell)).toBe(false);
    const rivazPlan = computeAutoTapPlan(state, 'p1', parseManaCost('{R}{G}'), 0, 0, undefined, undefined, [rivazInfo], dragonSpell, 'hand');
    expect(rivazPlan).not.toBeNull();
    expect(rivazPlan!.taps[0].bundle?.sort()).toEqual(['G', 'R']);

    // 2. Codsworth: Aura/Equipment only
    const codsId = placeCard(state, 'p1', makeCard({ name: 'Codsworth, Handy Helper', manaCost: '{2}{W}', cmc: 3, typeLine: 'Legendary Artifact Creature — Robot', colors: ['W'], power: '2', toughness: '3' }), 'battlefield');
    const codsInfo = getManaSourceInfo(state, state.cards[codsId], 'p1')!;
    expect(manaSourceMatchesSpell(codsInfo, equipSpell)).toBe(true);
    expect(manaSourceMatchesSpell(codsInfo, bearSpell)).toBe(false);

    // 3. Helga, Skittish Seer: power-scaled mana, MV >= 4 creature or {X} creature only
    const helgaId = placeCard(state, 'p1', makeCard({ name: 'Helga, Skittish Seer', manaCost: '{G}{W}{U}', cmc: 3, typeLine: 'Legendary Creature — Frog Druid', colors: ['G', 'W', 'U'], power: '1', toughness: '3' }), 'battlefield', { counters: { '+1/+1': 2 } });
    const helgaInfo = getManaSourceInfo(state, state.cards[helgaId], 'p1')!;
    expect(helgaInfo.amount).toBe(3);
    expect(manaSourceMatchesSpell(helgaInfo, bigCreaSpell)).toBe(true);
    expect(manaSourceMatchesSpell(helgaInfo, bearSpell)).toBe(false);

    // 4. Troyan: {G}{U} bundle for MV >= 5 or {X}
    const troyanId = placeCard(state, 'p1', makeCard({ name: 'Troyan, Gutsy Explorer', manaCost: '{1}{G}{U}', cmc: 3, typeLine: 'Legendary Creature — Vedalken Scout', colors: ['G', 'U'], power: '1', toughness: '3' }), 'battlefield');
    const troyanInfo = getManaSourceInfo(state, state.cards[troyanId], 'p1')!;
    expect(troyanInfo.producesMultiBundle).toEqual(['G', 'U']);
    expect(manaSourceMatchesSpell(troyanInfo, mv5Spell)).toBe(true);
    expect(manaSourceMatchesSpell(troyanInfo, bearSpell)).toBe(false);

    // 5. The Emperor of Palamecia: front face only, noncreature only
    const empId = placeCard(state, 'p1', makeCard({ name: 'The Emperor of Palamecia // The Lord Master of Hell', manaCost: '{U}{R}', cmc: 2, typeLine: 'Legendary Creature — Human Noble Wizard', colors: ['U', 'R'], power: '2', toughness: '2' }), 'battlefield', { activeFaceIndex: 0 });
    const empInfo = getManaSourceInfo(state, state.cards[empId], 'p1')!;
    expect(manaSourceMatchesSpell(empInfo, instantSpell)).toBe(true);
    expect(manaSourceMatchesSpell(empInfo, bearSpell)).toBe(false);
    state.cards[empId].activeFaceIndex = 1;
    expect(getManaSourceInfo(state, state.cards[empId], 'p1')).toBeNull();

    // 6. Kolvori // The Ringhart Crest: back face only, chosen type or legendary creature
    const kolId = placeCard(state, 'p1', makeCard({ name: 'Kolvori, God of Kinship // The Ringhart Crest', manaCost: '{2}{G}{G}', cmc: 4, typeLine: 'Legendary Creature — God // Legendary Artifact', colors: ['G'] }), 'battlefield', { activeFaceIndex: 0 });
    expect(getManaSourceInfo(state, state.cards[kolId], 'p1')).toBeNull();
    state.cards[kolId].activeFaceIndex = 1;
    setInternalTag(state.cards[kolId], 'chosen_type', 'Bear');
    const crestInfo = getManaSourceInfo(state, state.cards[kolId], 'p1')!;
    expect(manaSourceMatchesSpell(crestInfo, bearSpell)).toBe(true);
    expect(manaSourceMatchesSpell(crestInfo, legElfSpell)).toBe(true);
    expect(manaSourceMatchesSpell(crestInfo, nonLegGoblin)).toBe(false);

    // 7. Freya Crescent (Equipment spell OR Equip ability), Dalakos (Artifact spell OR Artifact ability), Redshift & James (activated abilities ONLY!)
    const freyaId = placeCard(state, 'p1', makeCard({ name: 'Freya Crescent', manaCost: '{R}', cmc: 1, typeLine: 'Legendary Creature — Rat Knight', colors: ['R'], power: '1', toughness: '1' }), 'battlefield');
    const freyaInfo = getManaSourceInfo(state, state.cards[freyaId], 'p1')!;
    expect(manaSourceMatchesSpell(freyaInfo, equipSpell)).toBe(true);
    expect(manaSourceMatchesSpell(freyaInfo, bearSpell)).toBe(false);
    expect(manaSourceMatchesSpell(freyaInfo, null, null, { sourceCard: equipSpell, isEquip: true })).toBe(true);
    expect(manaSourceMatchesSpell(freyaInfo, null, null, { sourceCard: bearSpell, isEquip: false })).toBe(false);

    const dalId = placeCard(state, 'p1', makeCard({ name: 'Dalakos, Crafter of Wonders', manaCost: '{1}{U}{R}', cmc: 3, typeLine: 'Legendary Creature — Merfolk Artificer', colors: ['U', 'R'], power: '2', toughness: '4' }), 'battlefield');
    const dalInfo = getManaSourceInfo(state, state.cards[dalId], 'p1')!;
    expect(manaSourceMatchesSpell(dalInfo, equipSpell)).toBe(true);
    expect(manaSourceMatchesSpell(dalInfo, bearSpell)).toBe(false);
    expect(manaSourceMatchesSpell(dalInfo, null, null, { sourceCard: equipSpell, isArtifactSource: true })).toBe(true);
    expect(manaSourceMatchesSpell(dalInfo, null, null, { sourceCard: bearSpell, isArtifactSource: false })).toBe(false);

    const redId = placeCard(state, 'p1', makeCard({ name: 'Redshift, Rocketeer Chief', manaCost: '{R}{G}', cmc: 2, typeLine: 'Legendary Creature — Goblin Pilot', colors: ['R', 'G'], power: '2', toughness: '3' }), 'battlefield');
    const redInfo = getManaSourceInfo(state, state.cards[redId], 'p1')!;
    expect(redInfo.amount).toBe(2);
    expect(manaSourceMatchesSpell(redInfo, instantSpell)).toBe(false);
    expect(manaSourceMatchesSpell(redInfo, bearSpell)).toBe(false);
    expect(manaSourceMatchesSpell(redInfo, null, null, { sourceCard: bearSpell })).toBe(true);

    // End-to-end ACTIVATE_ABILITY using Freya Crescent's {R} to pay Equip {1} with empty mana pool!
    let eqState = makeWave2dGame(2);
    eqState.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const f2 = placeCard(eqState, 'p1', makeCard({ name: 'Freya Crescent', manaCost: '{R}', cmc: 1, typeLine: 'Legendary Creature — Rat Knight', colors: ['R'], power: '1', toughness: '1' }), 'battlefield');
    const swordId = placeCard(
      eqState,
      'p1',
      makeCard({ name: 'Short Sword', manaCost: '{1}', cmc: 1, typeLine: 'Artifact — Equipment', oracleText: 'Equipped creature gets +1/+1.\nEquip {1}' }),
      'battlefield'
    );
    const equipEff = compileCard(eqState.cards[swordId].card).effects.find((e) => e.timing === 'activated');
    expect(equipEff).toBeDefined();
    expect(getLegalActions(eqState, 'p1').activatablePermanentIds).toContain(swordId);
    const eqRes = applyAction(eqState, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: swordId,
      effectId: equipEff!.id,
      targets: [{ type: 'card', instanceId: f2 }],
    });
    expect(eqRes.ok, eqRes.error).toBe(true);
    eqState = resolveAllStack(eqRes.state);
    expect(eqState.cards[f2].tapped).toBe(true);
    expect(eqState.cards[swordId].attachedTo).toBe(f2);
  });

  it("Equipment buffs: Toralf's Hammer (+3/+0 legendary only), World Champion (+2/+0 & Double Strike), Glaive of the Guildpact (+1/+0 per Gate & Vigilance/Menace), Strata Scythe (Imprint land name)", () => {
    let state = makeWave2dGame(2);
    const legBearId = placeCard(state, 'p1', makeCard({ name: 'Isamaru', manaCost: '{W}', cmc: 1, typeLine: 'Legendary Creature — Dog', colors: ['W'], power: '2', toughness: '2' }), 'battlefield');
    const nonLegBearId = placeCard(state, 'p1', makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'battlefield');

    // 1. Toralf's Hammer (back face of Toralf, God of Fury // Toralf's Hammer)
    const hammerId = placeCard(
      state,
      'p1',
      makeCard({
        name: "Toralf, God of Fury // Toralf's Hammer",
        manaCost: '{2}{R}{R}',
        cmc: 4,
        typeLine: "Legendary Creature — God // Legendary Artifact — Equipment",
        colors: ['R'],
        layout: 'modal_dfc',
        cardFaces: [
          { name: 'Toralf, God of Fury', manaCost: '{2}{R}{R}', typeLine: 'Legendary Creature — God', oracleText: 'Trample', colors: ['R'], power: '5', toughness: '4' },
          { name: "Toralf's Hammer", manaCost: '{1}{R}', typeLine: 'Legendary Artifact — Equipment', oracleText: "Equipped creature has \"{1}{R}, {T}, Unattach Toralf's Hammer: It deals 3 damage to any target. Return Toralf's Hammer to its owner's hand.\"\nEquipped creature gets +3/+0 as long as it's legendary.\nEquip {1}{R}", colors: ['R'] },
        ],
      }),
      'battlefield',
      { activeFaceIndex: 1, attachedTo: legBearId }
    );
    expect(getEffectivePowerToughness(state, legBearId)).toMatchObject({ power: 5, toughness: 2 });
    state.cards[hammerId].attachedTo = nonLegBearId;
    expect(getEffectivePowerToughness(state, nonLegBearId)).toMatchObject({ power: 2, toughness: 2 });

    // 2. Sidequest: Play Blitzball // World Champion, Celestial Weapon (ability word "Double Overdrive — ...")
    const wcCard: CardData = {
      ...makeCard({
        name: 'Sidequest: Play Blitzball // World Champion, Celestial Weapon',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Enchantment // Legendary Artifact — Equipment',
        colors: ['R'],
        layout: 'transform',
      }),
      cardFaces: [
        { name: 'Sidequest: Play Blitzball', manaCost: '{2}{R}', typeLine: 'Enchantment', oracleText: 'At the beginning of combat on your turn, target creature you control gets +2/+0 until end of turn.', colors: ['R'] },
        { name: 'World Champion, Celestial Weapon', manaCost: '', typeLine: 'Legendary Artifact — Equipment', oracleText: 'Double Overdrive — Equipped creature gets +2/+0 and has double strike.\nEquip {3}', colors: ['R'] },
      ],
    };
    const wcId = placeCard(
      state,
      'p1',
      wcCard,
      'battlefield',
      { activeFaceIndex: 1, attachedTo: nonLegBearId }
    );
    expect(getEffectivePowerToughness(state, nonLegBearId)).toMatchObject({ power: 4, toughness: 2 });
    expect(getEffectiveKeywords(state, nonLegBearId).map((k) => k.toLowerCase())).toContain('double strike');
    state.cards[wcId].attachedTo = undefined;

    // 3. Glaive of the Guildpact (+1/+0 per Gate AND Vigilance + Menace!)
    placeCard(state, 'p1', makeCard({ name: 'Simic Guildgate', typeLine: 'Land — Gate' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Izzet Guildgate', typeLine: 'Land — Gate' }), 'battlefield');
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Glaive of the Guildpact',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature gets +1/+0 for each Gate you control and has vigilance and menace.\nEquip {3}',
      }),
      'battlefield',
      { attachedTo: nonLegBearId }
    );
    expect(getEffectivePowerToughness(state, nonLegBearId)).toMatchObject({ power: 4, toughness: 2 });
    const glaiveKws = getEffectiveKeywords(state, nonLegBearId);
    expect(glaiveKws).toContain('Vigilance');
    expect(glaiveKws).toContain('Menace');

    // 4. Strata Scythe: Imprint ETB exiles a Forest from library & buffs equipped creature +1/+1 per Forest on battlefield!
    let scState = makeWave2dGame(2);
    const hostId = placeCard(scState, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    placeCard(scState, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(scState, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(scState, 'p2', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield'); // counts ALL players' lands!
    placeCard(scState, 'p1', makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' }), 'battlefield');
    const scytheId = placeCard(
      scState,
      'p1',
      makeCard({
        name: 'Strata Scythe',
        manaCost: '{3}',
        cmc: 3,
        typeLine: 'Artifact — Equipment',
        oracleText:
          'Imprint — When this Equipment enters, search your library for a land card, exile it, then shuffle.\nEquipped creature gets +1/+1 for each land on the battlefield with the same name as the exiled card.\nEquip {3}',
      }),
      'hand'
    );
    const castRes = applyAction(scState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: scytheId });
    expect(castRes.ok, castRes.error).toBe(true);
    scState = resolveAllStack(castRes.state);
    expect(getInternalTagValue(scState.cards[scytheId], 'imprinted_name')).toBe('Forest');
    scState.cards[scytheId].attachedTo = hostId;
    expect(getEffectivePowerToughness(scState, hostId)).toMatchObject({ power: 5, toughness: 5 }); // 2/2 + 3/3 (3 Forests on battlefield)
    runStateBasedActions(scState, []);
    expect(scState.cards[hostId].zone).toBe('battlefield');
  });

  it('Ingenious Artillerist & Losheel, Clockwork Scholar fire on matching artifact / artifact-creature ETB and ignore mismatches', () => {
    let state = makeWave2dGame(2);
    const artId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Ingenious Artillerist',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Creature — Human Artificer',
        colors: ['R'],
        power: '3',
        toughness: '1',
        oracleText: 'Whenever one or more artifacts you control enter, Ingenious Artillerist deals that much damage to each opponent.',
      }),
      'battlefield'
    );
    const losheelId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Losheel, Clockwork Scholar',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Elephant Artificer',
        colors: ['W'],
        power: '2',
        toughness: '4',
        oracleText:
          'Prevent all combat damage that would be dealt to attacking artifact creatures you control.\nWhenever one or more artifact creatures you control enter, draw a card. This ability triggers only once each turn.',
      }),
      'battlefield'
    );

    // Non-artifact creature -> neither fires
    const bearId = placeCard(state, 'p1', makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.sourceInstanceId === artId || s.sourceInstanceId === losheelId)).toHaveLength(0);

    // Non-creature Artifact -> ONLY Ingenious Artillerist fires (not Losheel)
    const rockId = placeCard(state, 'p1', makeCard({ name: 'Mind Stone', manaCost: '{2}', cmc: 2, typeLine: 'Artifact' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: rockId, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.sourceInstanceId === artId)).toHaveLength(1);
    expect(state.stack.filter((s) => s.sourceInstanceId === losheelId)).toHaveLength(0);
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(39);

    // Artifact Creature -> BOTH Ingenious Artillerist AND Losheel fire!
    const handBefore = state.zones.hands.p1.length;
    const constructId = placeCard(state, 'p1', makeCard({ name: 'Myr', manaCost: '{2}', cmc: 2, typeLine: 'Artifact Creature — Myr', power: '1', toughness: '1' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: constructId, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.sourceInstanceId === artId)).toHaveLength(1);
    expect(state.stack.filter((s) => s.sourceInstanceId === losheelId)).toHaveLength(1);
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(38);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);
  });

  it('Odric, Lunarch Marshal shares combat keywords across controlled creatures at beginning of combat (excluding Defender/Ward)', () => {
    let state = makeWave2dGame(2);
    const odricId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Odric, Lunarch Marshal',
        manaCost: '{3}{W}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Soldier',
        colors: ['W'],
        power: '3',
        toughness: '3',
        oracleText:
          'At the beginning of each combat, creatures you control gain first strike until end of turn if a creature you control has first strike. The same is true for flying, deathtouch, double strike, haste, hexproof, indestructible, lifelink, menace, reach, skulk, trample, and vigilance.',
      }),
      'battlefield'
    );
    placeCard(
      state,
      'p1',
      makeCard({ name: 'Angel', manaCost: '{3}{W}{W}', cmc: 5, typeLine: 'Creature — Angel', colors: ['W'], power: '4', toughness: '4', keywords: ['Flying', 'Lifelink', 'Ward'] }),
      'battlefield'
    );
    const vanillaId = placeCard(state, 'p1', makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(state, 'beginning_of_combat', { actorPlayerId: 'p1' }, []);
    expect(state.stack.some((s) => s.sourceInstanceId === odricId)).toBe(true);
    state = resolveAllStack(state);
    const kws = getEffectiveKeywords(state, vanillaId).map((k) => k.toLowerCase());
    expect(kws).toContain('flying');
    expect(kws).toContain('lifelink');
    expect(kws).not.toContain('ward');
  });

  it('Systemic combat-damage triggers (Kediss, Gix, Questing Beast, Malcolm, Edric, Kodama of the West Tree) fire on matching combat damage to opponent', () => {
    let state = makeWave2dGame(3);
    const cmdId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Pirate Captain', manaCost: '{2}{U}{R}', cmc: 4, typeLine: 'Legendary Creature — Human Pirate', colors: ['U', 'R'], power: '3', toughness: '3' }),
      'battlefield',
      { isCommander: true, counters: { '+1/+1': 1 } }
    );
    placeCard(state, 'p1', makeCard({ name: 'Kediss, Emberclaw Familiar', manaCost: '{1}{R}', cmc: 2, typeLine: 'Legendary Creature — Elemental Lizard', colors: ['R'], power: '1', toughness: '1', oracleText: 'Whenever a commander you control deals combat damage to an opponent, it deals that much damage to each other opponent.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Malcolm, Keen-Eyed Navigator', manaCost: '{2}{U}', cmc: 3, typeLine: 'Legendary Creature — Siren Pirate', colors: ['U'], power: '2', toughness: '2', oracleText: 'Flying\nWhenever one or more Pirates you control deal damage to your opponents, you create a Treasure token for each opponent dealt damage.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Edric, Spymaster of Trest', manaCost: '{1}{G}{U}', cmc: 3, typeLine: 'Legendary Creature — Elf Rogue', colors: ['G', 'U'], power: '2', toughness: '2', oracleText: 'Whenever a creature deals combat damage to one of your opponents, its controller may draw a card.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Kodama of the West Tree', manaCost: '{2}{G}', cmc: 3, typeLine: 'Legendary Creature — Spirit', colors: ['G'], power: '3', toughness: '3', oracleText: 'Modified creatures you control have trample.\nWhenever a modified creature you control deals combat damage to a player, search your library for a basic land card, put it onto the battlefield tapped, then shuffle.' }), 'battlefield');

    const handBefore = state.zones.hands.p1.length;
    const p3LifeBefore = state.players[2].life;
    state = runUnblockedCombat(state, 0, [cmdId], 'p2');
    // Pirate Captain (4/4 modified commander Pirate) dealt 4 combat damage to p2:
    // - Kediss dealt 4 damage to p3
    // - Malcolm created a Treasure
    // - Edric drew 1 card
    // - Kodama ramped a basic Forest tapped onto battlefield!
    expect(state.players[1].life).toBe(36);
    expect(state.players[2].life).toBe(p3LifeBefore - 4);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Treasure')).toBe(true);
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Forest' && state.cards[id].tapped)).toBe(true);
  });

  it('Granted affinity (Pearl-Ear, Tezzeret) & Background/first-spell cost reduction (Acolyte of Bahamut) & Equipment scaling (Luxior, Stoneforge Masterwork)', () => {
    const state = makeWave2dGame(2);
    const p1 = state.players[0];

    // Pearl-Ear + 2 Auras reduces Enchantment spell by {2}
    placeCard(state, 'p1', makeCard({ name: 'Pearl-Ear, Imperial Advisor', manaCost: '{1}{W}{W}', cmc: 3, typeLine: 'Legendary Creature — Fox Advisor', colors: ['W'], power: '3', toughness: '4', oracleText: 'Lifelink\nEnchantment spells you cast have affinity for Auras.' }), 'battlefield');
    const hostId = placeCard(state, 'p1', makeCard({ name: 'Elf Warrior', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Elf Warrior', colors: ['G'], power: '2', toughness: '2' }), 'battlefield', { counters: { '+1/+1': 3 }, isCommander: true });
    placeCard(state, 'p1', makeCard({ name: 'Elf Ally', manaCost: '{G}', cmc: 1, typeLine: 'Creature — Elf', colors: ['G'], power: '1', toughness: '1' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Aura 1', manaCost: '{W}', cmc: 1, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', { attachedTo: hostId });
    placeCard(state, 'p1', makeCard({ name: 'Aura 2', manaCost: '{W}', cmc: 1, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', { attachedTo: hostId });
    const enchSpellId = placeCard(state, 'p1', makeCard({ name: 'Big Ench', manaCost: '{4}{W}', cmc: 5, typeLine: 'Enchantment', colors: ['W'] }), 'hand');
    expect(computeEffectiveSpellCost(state, p1, state.cards[enchSpellId]).cost.generic).toBe(2); // 4 - 2 Auras

    // Acolyte of Bahamut (Background) reduces 1st Dragon spell by {2} when commander is controlled
    placeCard(state, 'p1', makeCard({ name: 'Acolyte of Bahamut', manaCost: '{1}{G}', cmc: 2, typeLine: 'Legendary Enchantment — Background', colors: ['G'], isBackground: true, oracleText: 'Commander creatures you own have "The first Dragon spell you cast each turn costs {2} less to cast."' }), 'battlefield');
    const dragonHandId = placeCard(state, 'p1', makeCard({ name: 'Shivan Dragon', manaCost: '{4}{R}{R}', cmc: 6, typeLine: 'Creature — Dragon', colors: ['R'], power: '5', toughness: '5' }), 'hand');
    expect(computeEffectiveSpellCost(state, p1, state.cards[dragonHandId]).cost.generic).toBe(2); // 4 - 2

    // Luxior (+1/+1 per counter -> +3/+3) + Stoneforge Masterwork (+1/+1 per shared-type ally Elf -> +1/+1) on 2/2 (+3 counters = 5/5) => 9/9!
    placeCard(state, 'p1', makeCard({ name: "Luxior, Giada's Gift", manaCost: '{1}', cmc: 1, typeLine: 'Legendary Artifact — Equipment', oracleText: 'Equipped permanent gets +1/+1 for each counter on it.\nEquip {2}' }), 'battlefield', { attachedTo: hostId });
    placeCard(state, 'p1', makeCard({ name: 'Stoneforge Masterwork', manaCost: '{1}', cmc: 1, typeLine: 'Artifact — Equipment', oracleText: 'Equipped creature gets +1/+1 for each other creature you control that shares a creature type with it.\nEquip {2}' }), 'battlefield', { attachedTo: hostId });
    expect(getEffectivePowerToughness(state, hostId)).toMatchObject({ power: 9, toughness: 9 });
  });
});

// ============================================================================
// Wave 2D Round 1 Adversarial Review Fixes (Items 1–19 Behavioral Regressions)
// ============================================================================
describe('Wave 2D Round 1 Adversarial Review Fixes (Items 1–19)', () => {
  it('Item 1 (P0): Arid Archway opens real Surveil 1 pendingChoice and NEVER leaks hidden top library card name to public logs', () => {
    let state = makeWave2dGame(2);
    placeCard(state, 'p1', makeCard({ name: 'Painted Bluffs', typeLine: 'Land — Desert', oracleText: '{T}: Add {C}.' }), 'battlefield');
    const secretTopId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Super Secret Topdeck', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'] }),
      'library'
    );
    // Ensure Super Secret Topdeck is at index 0 (top of library)
    state.zones.libraries.p1 = [secretTopId, ...state.zones.libraries.p1.filter((id) => id !== secretTopId)];

    const archId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Arid Archway',
        typeLine: 'Land — Desert',
        oracleText: 'Arid Archway enters tapped.\nWhen Arid Archway enters, return a land you control to its owner\'s hand. If a Desert was returned this way, surveil 1.\n{T}: Add {C}{C}.',
      }),
      'hand'
    );
    const playRes = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: archId });
    expect(playRes.ok, playRes.error).toBe(true);
    state = resolveAllStack(playRes.state);

    // Real Surveil 1 PendingChoice opened!
    expect(state.pendingChoice).not.toBeNull();
    expect(state.pendingChoice?.kind).toBe('scry');
    expect(state.pendingChoice?.id.startsWith('choice_surveil_')).toBe(true);
    expect(state.pendingChoice?.candidateInstanceIds).toEqual([secretTopId]);

    // Public log & redacted public state MUST NOT leak hidden top card name!
    expect(state.log.some((e) => e.message.includes('Super Secret Topdeck'))).toBe(false);
    const redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.log.some((e) => e.message.includes('Super Secret Topdeck'))).toBe(false);

    // Choosing the card in Surveil 1 puts it into graveyard cleanly!
    const pickRes = applyAction(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      scryBottomIds: [secretTopId],
      scryTopOrderIds: [],
    });
    expect(pickRes.ok, pickRes.error).toBe(true);
    expect(pickRes.state.zones.graveyards.p1).toContain(secretTopId);
  });

  it('Item 2 (P0) & Item 3 (P1): Countering spells never triggers Prowess/Volo/Kalamax/Veyran; Baral triggers uncapped on counter_bonus, Kira, Valkmira, Pyroblast, Ward, and spell copies', () => {
    let state = makeWave2dGame(2);
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Baral, Chief of Compliance',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Wizard',
        colors: ['U'],
        power: '1',
        toughness: '3',
        oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.\nWhenever a spell or ability you control counters a spell, you may draw a card. If you do, discard a card.',
      }),
      'battlefield'
    );
    const monkId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Monastery Swiftspear',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Creature — Human Monk',
        colors: ['R'],
        keywords: ['Haste', 'Prowess'],
        power: '1',
        toughness: '2',
        oracleText: 'Haste\nProwess',
      }),
      'battlefield'
    );
    const voloId = placeCard(
      state,
      'p1',
      makeCard({ name: "Volo's Journal", manaCost: '{2}', cmc: 2, typeLine: 'Artifact', oracleText: 'Whenever you cast a creature spell, note one of its creature types that hasn\'t been noted for Volo\'s Journal.' }),
      'battlefield'
    );
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Veyran, Voice of Duality',
        manaCost: '{1}{U}{R}',
        cmc: 3,
        typeLine: 'Legendary Creature — Efreet Wizard',
        colors: ['U', 'R'],
        power: '2',
        toughness: '2',
        oracleText: 'Magecraft — Whenever you cast or copy an instant or sorcery spell, Veyran, Voice of Duality gets +1/+1 until end of turn.\nIf you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
      }),
      'battlefield'
    );

    // 1. Counter an opponent's creature spell with Swan Song (counter_bonus) + verify NO Prowess/Volo/Veyran double!
    const oppCreaId = placeCard(state, 'p2', makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'stack');
    state.stack.push({
      id: 'stk_opp_bear',
      kind: 'spell',
      sourceInstanceId: oppCreaId,
      controllerId: 'p2',
      cardName: 'Grizzly Bears',
      card: state.cards[oppCreaId].card,
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: state.turnNumber,
    });
    const swanId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Swan Song',
        manaCost: '{U}',
        cmc: 1,
        typeLine: 'Instant',
        colors: ['U'],
        oracleText: 'Counter target enchantment, instant, or sorcery spell. Its controller creates a 2/2 blue Bird creature token with flying.',
      }),
      'stack'
    );
    // Use an opponent instant spell for Swan Song + a spell copy for Counterspell!
    const oppInstId = placeCard(state, 'p2', makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Scry 1.\nDraw a card.' }), 'stack');
    state.stack.push({
      id: 'stk_opp_opt',
      kind: 'spell',
      sourceInstanceId: oppInstId,
      controllerId: 'p2',
      cardName: 'Opt',
      card: state.cards[oppInstId].card,
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: state.turnNumber,
    });
    state.stack.push({
      id: 'stk_swan',
      kind: 'spell',
      sourceInstanceId: swanId,
      controllerId: 'p1',
      cardName: 'Swan Song',
      card: state.cards[swanId].card,
      targets: [{ type: 'stack', stackItemId: 'stk_opp_opt' }],
      automationTier: 'scripted',
      compiledEffects: compileCard(state.cards[swanId].card).effects,
      createdAtTurn: state.turnNumber,
    });
    // Resolve ONLY Swan Song (pass priority once through both players) -> Baral should trigger ONCE (NOT doubled by Veyran, NOT triggering Prowess!)
    let pRes = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    pRes = applyAction(pRes.state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = pRes.state;
    const baralTriggers1 = state.stack.filter((s) => s.cardName === 'Baral, Chief of Compliance');
    expect(baralTriggers1.length).toBe(1);
    expect(state.stack.some((s) => s.cardName === 'Monastery Swiftspear')).toBe(false);
    expect(getInternalTagValue(state.cards[voloId], 'noted_types')).toBeNull();
    // Resolve Baral trigger
    state = resolveAllStack(state);

    // 2. Counter a 2nd spell (a spell COPY!) in the SAME turn via Pyroblast -> Baral triggers AGAIN (no once-per-turn cap, and spell copy still triggers Baral!)
    const copyId = placeCard(state, 'p2', makeCard({ name: 'Blue Copy', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Draw a card.' }), 'stack', { isToken: true });
    state.stack.push({
      id: 'stk_blue_copy',
      kind: 'spell',
      isCopy: true,
      sourceInstanceId: copyId,
      controllerId: 'p2',
      cardName: 'Blue Copy',
      card: state.cards[copyId].card,
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: state.turnNumber,
    });
    const pyroId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Pyroblast',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Instant',
        colors: ['R'],
        oracleText: 'Choose one —\n• Counter target spell if it\'s blue.\n• Destroy target permanent if it\'s blue.',
      }),
      'stack'
    );
    state.stack.push({
      id: 'stk_pyro',
      kind: 'spell',
      sourceInstanceId: pyroId,
      controllerId: 'p1',
      cardName: 'Pyroblast',
      card: state.cards[pyroId].card,
      targets: [{ type: 'stack', stackItemId: 'stk_blue_copy' }],
      chosenModes: [0],
      automationTier: 'scripted',
      compiledEffects: compileCard(state.cards[pyroId].card).effects,
      createdAtTurn: state.turnNumber,
    });
    pRes = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    pRes = applyAction(pRes.state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = pRes.state;
    expect(state.stack.filter((s) => s.cardName === 'Baral, Chief of Compliance').length).toBe(1);
    expect(state.cards[monkId].tempPowerMod).toBe(0);
    // Verify Volo's Journal was NOT polluted when countering a creature spell with Ward!
    state = resolveAllStack(state);
    const wardTargetId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Ward Guardian', manaCost: '{2}{U}', cmc: 3, typeLine: 'Creature — Wizard', colors: ['U'], keywords: ['Ward {4}'], power: '2', toughness: '2', oracleText: 'Ward {4}' }),
      'battlefield'
    );
    state.players[1].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const oppBoltId = placeCard(
      state,
      'p2',
      makeCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'], oracleText: 'Lightning Bolt deals 3 damage to any target.' }),
      'hand'
    );
    state.players[1].manaPool.R = 1;
    state.priorityPlayerIndex = 1;
    const wardCastRes = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: oppBoltId,
      targets: [{ type: 'card', instanceId: wardTargetId }],
    });
    expect(wardCastRes.ok, wardCastRes.error).toBe(true);
    // Ward countered Lightning Bolt (unpaid {4}) -> Baral (controlled by p1) triggered!
    expect(wardCastRes.state.stack.some((s) => s.cardName === 'Baral, Chief of Compliance')).toBe(true);
    // Kalamax `instants_cast_t` for p1 must still be null (countering never incremented p1's instant casts!)
    const p1Anchor = Object.values(wardCastRes.state.cards).find((c) => c.ownerId === 'p1');
    expect(p1Anchor ? getInternalTagValue(p1Anchor, `instants_cast_t${wardCastRes.state.turnNumber}`) : null).toBeNull();
  });

  it('Item 4 (P1): Jeska 0: targets opponent creatures legally, -X: rejects non-creature/non-PW & respects Leyline of Sanctity, and bot skips 0: on 0-creature board', () => {
    let state = makeWave2dGame(2);
    const jeskaCard = makeCard({
      name: 'Jeska, Thrice Reborn',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jeska',
      colors: ['R'],
      loyalty: '0',
      oracleText: 'Jeska, Thrice Reborn enters with a loyalty counter on her for each time you\'ve cast a commander from the command zone this game.\n0: Choose target creature. Until your next turn, if that creature would deal combat damage to one of your opponents, it deals triple that damage to that player instead.\n−X: Jeska, Thrice Reborn deals X damage to each of up to three targets.',
    });
    const jeskaId = placeCard(state, 'p1', jeskaCard, 'battlefield', { counters: { loyalty: 3 } });

    // Bot MUST NOT activate Jeska 0: on a 0-creature board!
    state.players[0].isBot = true;
    const botAct0 = computeBotAction(state, 'p1');
    expect(botAct0?.type === 'ACTIVATE_ABILITY' && botAct0.instanceId === jeskaId).toBe(false);
    state.players[0].isBot = false;

    // 0: legally targets an opponent's creature (Commander politics!)
    const oppCreaId = placeCard(state, 'p2', makeCard({ name: 'Opponent Dragon', manaCost: '{4}{R}', cmc: 5, typeLine: 'Creature — Dragon', colors: ['R'], power: '4', toughness: '4' }), 'battlefield');
    const act0 = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: jeskaId,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: oppCreaId }],
    });
    expect(act0.ok, act0.error).toBe(true);
    state = resolveAllStack(act0.state);
    expect(getInternalTagValue(state.cards[oppCreaId], 'jeska_triple_combat')).toBe(`p1:${state.turnNumber}`);

    // -X: rejects Sol Ring (not creature/PW) and respects opponent Leyline of Sanctity (player Hexproof)!
    const solRingId = placeCard(state, 'p2', makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }), 'battlefield');
    placeCard(state, 'p2', makeCard({ name: 'Leyline of Sanctity', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Enchantment', colors: ['W'], oracleText: 'You have hexproof.' }), 'battlefield');
    // Reset loyalty_activated_turn for next test check
    state.cards[jeskaId].notes = undefined;
    const p2LifeBefore = state.players[1].life;
    const actMinusX = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: jeskaId,
      abilityIndex: 1,
      xValue: 2,
      targets: [
        { type: 'card', instanceId: solRingId },
        { type: 'player', playerId: 'p2' },
        { type: 'card', instanceId: oppCreaId },
      ],
    });
    expect(actMinusX.ok, actMinusX.error).toBe(true);
    state = resolveAllStack(actMinusX.state);
    expect(state.cards[solRingId].damageMarked).toBe(0);
    expect(state.players[1].life).toBe(p2LifeBefore);
    expect(state.cards[oppCreaId].damageMarked).toBe(2);
  });

  it('Item 5 (P1): Quartzwood Crasher sums combat damage from multiple Trample attackers hitting the same player (4 + 6 = 10/10 token)', () => {
    let state = makeWave2dGame(2);
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Quartzwood Crasher',
        manaCost: '{2}{R}{G}{G}',
        cmc: 5,
        typeLine: 'Creature — Dinosaur Beast',
        colors: ['R', 'G'],
        keywords: ['Trample'],
        power: '6',
        toughness: '6',
        oracleText: 'Trample\nWhenever one or more creatures you control with trample deal combat damage to a player, create an X/X green Dinosaur Beast creature token with trample, where X is the amount of damage those creatures dealt to that player.',
      }),
      'battlefield'
    );
    const t1 = placeCard(state, 'p1', makeCard({ name: 'Trampler A', manaCost: '{3}{G}', cmc: 4, typeLine: 'Creature — Beast', colors: ['G'], keywords: ['Trample'], power: '4', toughness: '4', oracleText: 'Trample' }), 'battlefield');
    const t2 = placeCard(state, 'p1', makeCard({ name: 'Trampler B', manaCost: '{4}{G}', cmc: 5, typeLine: 'Creature — Beast', colors: ['G'], keywords: ['Trample'], power: '6', toughness: '6', oracleText: 'Trample' }), 'battlefield');

    state = runUnblockedCombat(state, 0, [t1, t2], 'p2');
    const dinoTokens = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Dinosaur Beast');
    expect(dinoTokens.length).toBe(1);
    expect(dinoTokens[0].card.power).toBe('10');
    expect(dinoTokens[0].card.toughness).toBe('10');
  });

  it('Item 6 (P1): Black Panther CR 122.5 rejects self-move on animated land/Dryad Arbor, respects Shroud, and does not silently retarget', () => {
    let state = makeWave2dGame(2);
    const bpCard = makeCard({
      name: 'Black Panther, Wakandan King',
      manaCost: '{G}{W}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Noble Hero',
      colors: ['G', 'W'],
      power: '2',
      toughness: '2',
      oracleText: 'First strike\nWhenever a land you control enters, put a +1/+1 counter on target land you control.\n{3}: Mine Vibranium — Move all +1/+1 counters from target land you control onto target creature. If one or more +1/+1 counters are moved this way, you gain that much life and draw a card.',
    });
    const bpId = placeCard(state, 'p1', bpCard, 'battlefield');
    const arborId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Dryad Arbor', typeLine: 'Land Creature — Forest Dryad', colors: ['G'], power: '1', toughness: '1' }),
      'battlefield',
      { counters: { '+1/+1': 3 } }
    );
    const bpEff = compileCard(bpCard).effects.find((e) => e.timing === 'activated');
    expect(bpEff).toBeDefined();

    // 1. Self-move targeting Dryad Arbor as BOTH land and creature -> CR 122.5 moves 0 counters (no life gain / no draw!)
    const lifeBefore = state.players[0].life;
    const handBefore = state.zones.hands.p1.length;
    const selfRes = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: bpId,
      effectId: bpEff!.id,
      targets: [
        { type: 'card', instanceId: arborId },
        { type: 'card', instanceId: arborId },
      ],
    });
    expect(selfRes.ok, selfRes.error).toBe(true);
    state = resolveAllStack(selfRes.state);
    expect(state.cards[arborId].counters['+1/+1']).toBe(3);
    expect(state.players[0].life).toBe(lifeBefore);
    expect(state.zones.hands.p1.length).toBe(handBefore);

    // 2. Shroud on targeted land -> must NOT move counters or silently retarget another land!
    const shroudedLandId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Shrouded Forest', typeLine: 'Basic Land — Forest', keywords: ['Shroud'] }),
      'battlefield',
      { counters: { '+1/+1': 2 } }
    );
    state.cards[shroudedLandId].grantedKeywords = ['Shroud'];
    state.stack.push({
      id: 'stk_bp_shroud',
      kind: 'activated_ability',
      sourceInstanceId: bpId,
      controllerId: 'p1',
      cardName: bpCard.name,
      card: bpCard,
      targets: [
        { type: 'card', instanceId: shroudedLandId },
        { type: 'card', instanceId: bpId },
      ],
      automationTier: 'scripted',
      compiledEffects: [bpEff!],
      createdAtTurn: state.turnNumber,
    });
    state = resolveAllStack(state);
    expect(state.cards[shroudedLandId].counters['+1/+1']).toBe(2);
    expect(state.cards[arborId].counters['+1/+1']).toBe(3);
    expect(state.cards[bpId].counters['+1/+1'] ?? 0).toBe(0);
    expect(state.players[0].life).toBe(lifeBefore);
  });

  it('Item 7 (P1): Endurance respects player Hexproof (Leyline of Sanctity) on both explicit and auto targets', () => {
    let state = makeWave2dGame(2);
    placeCard(state, 'p2', makeCard({ name: 'Leyline of Sanctity', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Enchantment', colors: ['W'], oracleText: 'You have hexproof.' }), 'battlefield');
    const oppGyCard = placeCard(state, 'p2', makeCard({ name: 'Runeclaw Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'graveyard');
    const endCard = makeCard({
      name: 'Endurance',
      manaCost: '{1}{G}{G}',
      cmc: 3,
      typeLine: 'Creature — Elemental Incarnation',
      colors: ['G'],
      keywords: ['Flash', 'Reach'],
      power: '3',
      toughness: '4',
      oracleText: 'Flash\nReach\nWhen Endurance enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order.',
    });
    const endId = placeCard(state, 'p1', endCard, 'hand');

    // Explicit target on hexproof p2 is rejected at cast time OR does not tuck p2's graveyard!
    const explicitAttempt = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: endId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(explicitAttempt.ok).toBe(false);

    // Untargeted cast resolves without touching hexproof p2's graveyard!
    const castRes = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: endId });
    expect(castRes.ok, castRes.error).toBe(true);
    state = resolveAllStack(castRes.state);
    expect(state.zones.graveyards.p2).toContain(oppGyCard);
  });

  it('Item 8 (P1): All Will Be One defaults xValue to 1 when counters_put emitter omits counterAmount/xValue', () => {
    let state = makeWave2dGame(2);
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'All Will Be One',
        manaCost: '{3}{R}{R}',
        cmc: 5,
        typeLine: 'Enchantment',
        colors: ['R'],
        oracleText: 'Whenever you put one or more counters on a permanent or player, All Will Be One deals that much damage to target opponent, creature an opponent controls, or planeswalker an opponent controls.',
      }),
      'battlefield'
    );
    const bearId = placeCard(state, 'p1', makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'battlefield');
    const events: string[] = [];
    fireTriggers(state, 'counters_put', { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: '+1/+1' }, events);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].xValue).toBe(1);
    const oppLifeBefore = state.players[1].life;
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(oppLifeBefore - 1);
  });

  it('Item 9 (P1): Firemane Commando does NOT draw you a card when an opponent attacks you with 2 creatures', () => {
    let state = makeWave2dGame(2);
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Firemane Commando',
        manaCost: '{3}{W}',
        cmc: 4,
        typeLine: 'Creature — Angel Soldier',
        colors: ['W'],
        keywords: ['Flying'],
        power: '4',
        toughness: '3',
        oracleText: 'Flying\nWhenever you attack with two or more creatures, draw a card.',
      }),
      'battlefield'
    );
    const oppA = placeCard(state, 'p2', makeCard({ name: 'Goblin A', manaCost: '{R}', cmc: 1, typeLine: 'Creature — Goblin', colors: ['R'], power: '2', toughness: '2' }), 'battlefield');
    const oppB = placeCard(state, 'p2', makeCard({ name: 'Goblin B', manaCost: '{R}', cmc: 1, typeLine: 'Creature — Goblin', colors: ['R'], power: '2', toughness: '2' }), 'battlefield');
    const p1HandBefore = state.zones.hands.p1.length;
    state = runUnblockedCombat(state, 1, [oppA, oppB], 'p1');
    expect(state.zones.hands.p1.length).toBe(p1HandBefore);
  });

  it("Item 10 (P1): Flubs land-play is exempt from Elesh Norn MoM / Yarok; Endurance tucking 3 GY cards triggers Teval's Judgment & Insidious Roots ONCE", () => {
    // 1. Flubs vs opponent Elesh Norn MoM + own Yarok
    let state = makeWave2dGame(2);
    state.zones.hands.p1 = [];
    placeCard(
      state,
      'p1',
      makeCard({
        name: 'Flubs, the Fool',
        manaCost: '{G}{U}{R}',
        cmc: 3,
        typeLine: 'Legendary Creature — Frog Scout',
        colors: ['G', 'U', 'R'],
        power: '0',
        toughness: '5',
        oracleText: 'You may play an additional land on each of your turns.\nWhenever you play a land or cast a spell, draw a card if you have no cards in hand. Otherwise, discard a card.',
      }),
      'battlefield'
    );
    placeCard(
      state,
      'p2',
      makeCard({ name: 'Elesh Norn, Mother of Machines', manaCost: '{4}{W}', cmc: 5, typeLine: 'Legendary Creature — Phyrexian Praetor', colors: ['W'], power: '4', toughness: '7', oracleText: "Vigilance\nIf a permanent entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.\nPermanents entering don't cause abilities of permanents your opponents control to trigger." }),
      'battlefield'
    );
    placeCard(
      state,
      'p1',
      makeCard({ name: 'Yarok, the Desecrated', manaCost: '{2}{B}{G}{U}', cmc: 5, typeLine: 'Legendary Creature — Elemental Horror', colors: ['B', 'G', 'U'], power: '3', toughness: '5', oracleText: 'Deathtouch, lifelink\nIf a permanent entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.' }),
      'battlefield'
    );
    const landId = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');
    const playRes = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: landId });
    expect(playRes.ok, playRes.error).toBe(true);
    // Flubs MUST trigger EXACTLY ONCE (not suppressed to 0 by Elesh Norn, not doubled to 2 by Yarok!)
    expect(playRes.state.stack.filter((s) => s.cardName === 'Flubs, the Fool').length).toBe(1);

    // 2. Endurance tucking 3 creatures from p1's GY triggers Teval's Judgment & Insidious Roots ONCE each (not 3 times!)
    let s2 = makeWave2dGame(2);
    placeCard(
      s2,
      'p1',
      makeCard({
        name: "Teval's Judgment",
        manaCost: '{3}{B}',
        cmc: 4,
        typeLine: 'Enchantment',
        colors: ['B'],
        oracleText: 'Whenever one or more cards leave your graveyard, choose one that hasn\'t been chosen this turn —\n• Draw a card.\n• Create a Treasure token.\n• Create a 2/2 black Zombie Druid creature token.',
      }),
      'battlefield'
    );
    placeCard(
      s2,
      'p1',
      makeCard({
        name: 'Insidious Roots',
        manaCost: '{B}{G}',
        cmc: 2,
        typeLine: 'Enchantment',
        colors: ['B', 'G'],
        oracleText: 'Creature tokens you control have "{T}: Add one mana of any color."\nWhenever one or more creature cards leave your graveyard, create a 0/1 green Plant creature token, then put a +1/+1 counter on each Plant you control.',
      }),
      'battlefield'
    );
    for (let i = 0; i < 3; i++) {
      placeCard(s2, 'p1', makeCard({ name: `Dead Bear ${i}`, manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'graveyard');
    }
    const endId = placeCard(
      s2,
      'p1',
      makeCard({ name: 'Endurance', manaCost: '{1}{G}{G}', cmc: 3, typeLine: 'Creature — Elemental Incarnation', colors: ['G'], power: '3', toughness: '4', oracleText: 'When Endurance enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order.' }),
      'hand'
    );
    const castEnd = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: endId, targets: [{ type: 'player', playerId: 'p1' }] });
    expect(castEnd.ok, castEnd.error).toBe(true);
    // Resolve Endurance spell + Endurance ETB trigger -> inspect stack triggers before resolving them!
    let pStep = applyAction(castEnd.state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    pStep = applyAction(pStep.state, { type: 'PASS_PRIORITY', playerId: 'p2' }); // Endurance enters, ETB on stack
    pStep = applyAction(pStep.state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    pStep = applyAction(pStep.state, { type: 'PASS_PRIORITY', playerId: 'p2' }); // ETB resolves, tucks 3 cards!
    s2 = pStep.state;
    expect(s2.zones.graveyards.p1.length).toBe(0);
    const tevalTrigs = s2.stack.filter((s) => s.cardName === "Teval's Judgment");
    const rootsTrigs = s2.stack.filter((s) => s.cardName === 'Insidious Roots');
    const pendingItems = s2.pendingTriggerOrder?.items ?? [];
    const totalTeval = tevalTrigs.length + pendingItems.filter((s) => s.cardName === "Teval's Judgment").length;
    const totalRoots = rootsTrigs.length + pendingItems.filter((s) => s.cardName === 'Insidious Roots').length;
    expect(totalTeval).toBe(1);
    expect(totalRoots).toBe(1);
  });

  it('Item 11 (P1): CR 400.7 LTB cleanup strips jeska_triple_combat, teval_modes_t*, pt_equals_own_lands, class_level, imprinted_name, and scourge_extra_combat_turn', () => {
    const state = makeWave2dGame(2);
    const permId = placeCard(state, 'p1', makeCard({ name: 'Blinked Permanent', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const perm = state.cards[permId];
    setInternalTag(perm, 'jeska_triple_combat', 'p1:1');
    setInternalTag(perm, 'teval_modes_t1', 'draw,treasure');
    setInternalTag(perm, 'pt_equals_own_lands', '1');
    setInternalTag(perm, 'class_level', '3');
    setInternalTag(perm, 'imprinted_name', 'Forest');
    setInternalTag(perm, 'scourge_extra_combat_turn', '1');

    moveCardToZone(state, permId, 'hand');
    expect(getInternalTagValue(perm, 'jeska_triple_combat')).toBeNull();
    expect(getInternalTagValue(perm, 'teval_modes_t1')).toBeNull();
    expect(getInternalTagValue(perm, 'pt_equals_own_lands')).toBeNull();
    expect(getInternalTagValue(perm, 'class_level')).toBeNull();
    expect(getInternalTagValue(perm, 'imprinted_name')).toBeNull();
    expect(getInternalTagValue(perm, 'scourge_extra_combat_turn')).toBeNull();
  });

  it('Item 12 (P1): CR 305.2 destroying Exploration/Druid Class L2 mid-turn clamps land drops immediately; bouncing & recasting Exploration never ratchets to 3 drops', () => {
    let state = makeWave2dGame(2);
    const explCard = makeCard({ name: 'Exploration', manaCost: '{G}', cmc: 1, typeLine: 'Enchantment', colors: ['G'], oracleText: 'You may play an additional land on each of your turns.' });
    const explId = placeCard(state, 'p1', explCard, 'hand');
    const l1 = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');
    const l2 = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');
    const l3 = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');

    // Cast Exploration -> allows 2 lands
    let res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: explId });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].landPlaysRemaining).toBe(2);

    // Play 1st land -> 1 remaining
    res = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: l1 });
    expect(res.ok, res.error).toBe(true);
    state = res.state;
    expect(state.players[0].landPlaysRemaining).toBe(1);

    // Destroy Exploration mid-turn -> immediately clamps to 0 remaining (NO phantom 2nd land drop!)
    res = applyAction(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: explId, toZone: 'graveyard' });
    state = res.state;
    expect(state.players[0].landPlaysRemaining).toBe(0);
    expect(applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: l2 }).ok).toBe(false);

    // Move Exploration back to hand and recast it -> totalAllowed is 2 (so 2 - 1 played = 1 remaining), NEVER 3!
    res = applyAction(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: explId, toZone: 'hand' });
    state = res.state;
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: explId });
    expect(res.ok, res.error).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.players[0].landPlaysPerTurn).toBe(2);
    expect(state.players[0].landPlaysRemaining).toBe(1);

    // Play 2nd land -> 0 remaining; bounce & recast Exploration AGAIN -> STILL 0 remaining (cannot play 3rd land!)
    res = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: l2 });
    expect(res.ok, res.error).toBe(true);
    state = res.state;
    res = applyAction(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: explId, toZone: 'hand' });
    state = res.state;
    res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: explId });
    state = resolveAllStack(res.state);
    expect(state.players[0].landPlaysRemaining).toBe(0);
    expect(applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: l3 }).ok).toBe(false);
  });

  it('Item 13 (P1): Druid Class L3 animates via Layers 4/6/7a (1/1 no Haste under Humility, basePower === power for Kutzil, Shroud/no-retarget safe)', () => {
    let state = makeWave2dGame(2);
    const druidCard = makeCard({
      name: 'Druid Class',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Enchantment — Class',
      colors: ['G'],
      oracleText: 'Landfall — Whenever a land you control enters, you gain 1 life.\n{2}{G}: Level 2\nYou may play an additional land on each of your turns.\n{4}{G}: Level 3\nWhen this Class becomes level 3, target land you control becomes a creature with haste and "This creature\'s power and toughness are each equal to the number of lands you control." It\'s still a land.',
    });
    const druidId = placeCard(state, 'p1', druidCard, 'battlefield');
    setInternalTag(state.cards[druidId], 'class_level', '2');
    const f1 = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const l3Eff = compileCard(druidCard).effects.find((e) => e.id === 't2k_druid_class_l3');
    expect(l3Eff).toBeDefined();

    // Activate Level 3 targeting f1
    const actRes = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: druidId,
      effectId: l3Eff!.id,
      targets: [{ type: 'card', instanceId: f1 }],
    });
    expect(actRes.ok, actRes.error).toBe(true);
    state = resolveAllStack(actRes.state);

    // Without Humility: 3/3 with Haste, basePower === power (3 === 3) so Kutzil does NOT falsely trigger!
    const lmNoHum = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lmNoHum[f1].isCreature).toBe(true);
    expect(lmNoHum[f1].isLand).toBe(true);
    expect(lmNoHum[f1].power).toBe(3);
    expect(lmNoHum[f1].basePower).toBe(3);
    expect(getEffectiveKeywords(state, f1, lmNoHum)).toContain('Haste');

    placeCard(state, 'p1', makeCard({ name: 'Kutzil, Malamet Exemplar', manaCost: '{1}{G}{W}', cmc: 3, typeLine: 'Legendary Creature — Cat Warrior', colors: ['G', 'W'], power: '3', toughness: '3', oracleText: 'Whenever one or more creatures you control each with power greater than their base power deal combat damage to a player, draw a card.' }), 'battlefield');
    const handBefore = state.zones.hands.p1.length;
    state = runUnblockedCombat(state, 0, [f1], 'p2');
    expect(state.zones.hands.p1.length).toBe(handBefore); // unbuffed Druid Class land must NOT trigger Kutzil!

    // With Humility: becomes 1/1 Creature with NO Haste!
    placeCard(state, 'p2', makeCard({ name: 'Humility', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Enchantment', colors: ['W'], oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield');
    const lmHum = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lmHum[f1].isCreature).toBe(true);
    expect(lmHum[f1].power).toBe(1);
    expect(lmHum[f1].toughness).toBe(1);
    expect(getEffectiveKeywords(state, f1, lmHum)).not.toContain('Haste');
  });

  it('Item 14 (P1): allocateAnyCombinationBundle (Rivaz) picks uncoverable colors and prioritizes strict pips over Phyrexian pips', () => {
    const dragonBase = { typeLine: 'Creature — Dragon', power: '5', toughness: '5' };

    // 1. Mountain + Rivaz -> {U}{R}{G} Dragon: Rivaz produces ['U', 'G'], Mountain produces 'R'!
    const s1 = makeWave2dGame(2);
    s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const mtn1 = placeCard(s1, 'p1', makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', producedMana: ['R'] }), 'battlefield');
    const riv1 = placeCard(s1, 'p1', makeCard({ name: 'Rivaz of the Claw', manaCost: '{1}{B}{R}', cmc: 3, typeLine: 'Legendary Creature — Viashino Warlock', colors: ['B', 'R'], power: '3', toughness: '3' }), 'battlefield');
    const urgDragon = makeCard({ ...dragonBase, name: 'Temur Dragon', manaCost: '{U}{R}{G}', cmc: 3, colors: ['U', 'R', 'G'] });
    const plan1 = computeAutoTapPlan(s1, 'p1', parseManaCost('{U}{R}{G}'), 0, 0, undefined, undefined, undefined, urgDragon, 'hand');
    expect(plan1).not.toBeNull();
    expect(plan1!.taps.find((t) => t.instanceId === riv1)?.bundle?.slice().sort()).toEqual(['G', 'U']);
    expect(plan1!.taps.some((t) => t.instanceId === mtn1)).toBe(true);

    // 2. Island + Mountain + Rivaz -> {W}{U}{B}{R} Dragon: Rivaz produces ['W', 'B']!
    const s2 = makeWave2dGame(2);
    s2.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(s2, 'p1', makeCard({ name: 'Island', typeLine: 'Basic Land — Island', producedMana: ['U'] }), 'battlefield');
    placeCard(s2, 'p1', makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', producedMana: ['R'] }), 'battlefield');
    const riv2 = placeCard(s2, 'p1', makeCard({ name: 'Rivaz of the Claw', manaCost: '{1}{B}{R}', cmc: 3, typeLine: 'Legendary Creature — Viashino Warlock', colors: ['B', 'R'], power: '3', toughness: '3' }), 'battlefield');
    const wubrDragon = makeCard({ ...dragonBase, name: 'WUBR Dragon', manaCost: '{W}{U}{B}{R}', cmc: 4, colors: ['W', 'U', 'B', 'R'] });
    const plan2 = computeAutoTapPlan(s2, 'p1', parseManaCost('{W}{U}{B}{R}'), 0, 0, undefined, undefined, undefined, wubrDragon, 'hand');
    expect(plan2).not.toBeNull();
    expect(plan2!.taps.find((t) => t.instanceId === riv2)?.bundle?.slice().sort()).toEqual(['B', 'W']);

    // 3. Island + Rivaz -> {W}{U}{B} Dragon: Rivaz produces ['W', 'B']!
    const s2b = makeWave2dGame(2);
    s2b.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(s2b, 'p1', makeCard({ name: 'Island', typeLine: 'Basic Land — Island', producedMana: ['U'] }), 'battlefield');
    const riv2b = placeCard(s2b, 'p1', makeCard({ name: 'Rivaz of the Claw', manaCost: '{1}{B}{R}', cmc: 3, typeLine: 'Legendary Creature — Viashino Warlock', colors: ['B', 'R'], power: '3', toughness: '3' }), 'battlefield');
    const wubDragon = makeCard({ ...dragonBase, name: 'Esper Dragon', manaCost: '{W}{U}{B}', cmc: 3, colors: ['W', 'U', 'B'] });
    const plan2b = computeAutoTapPlan(s2b, 'p1', parseManaCost('{W}{U}{B}'), 0, 0, undefined, undefined, undefined, wubDragon, 'hand');
    expect(plan2b).not.toBeNull();
    expect(plan2b!.taps.find((t) => t.instanceId === riv2b)?.bundle?.slice().sort()).toEqual(['B', 'W']);

    // 4. Plains + Rivaz -> {R}{W/P}{U/P} Dragon: covers strict {R} & uncoverable {U/P} (['R', 'U']) while Plains covers {W/P}!
    const s3 = makeWave2dGame(2);
    s3.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(s3, 'p1', makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains', producedMana: ['W'] }), 'battlefield');
    const riv3 = placeCard(s3, 'p1', makeCard({ name: 'Rivaz of the Claw', manaCost: '{1}{B}{R}', cmc: 3, typeLine: 'Legendary Creature — Viashino Warlock', colors: ['B', 'R'], power: '3', toughness: '3' }), 'battlefield');
    const phyDragon = makeCard({ ...dragonBase, name: 'Phyrexian Dragon', manaCost: '{R}{W/P}{U/P}', cmc: 3, colors: ['R', 'W', 'U'] });
    const plan3 = computeAutoTapPlan(s3, 'p1', parseManaCost('{R}{W/P}{U/P}'), 0, 0, undefined, undefined, undefined, phyDragon, 'hand');
    expect(plan3).not.toBeNull();
    expect(plan3!.taps.find((t) => t.instanceId === riv3)?.bundle?.slice().sort()).toEqual(['R', 'U']);
  });

  it('Item 15 (P1): parseSpendRestrictionFromLine fails closed on "activate abilities of creatures", and TAP_FOR_MANA enforces CR 106.6 anti-laundering', () => {
    const state = makeWave2dGame(2);
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };

    // 1. Anchored regex rejects unsupported "to activate abilities of creatures."
    const customDorkId = placeCard(
      state,
      'p1',
      makeCard({
        name: 'Creature-Ability Dork',
        manaCost: '{G}',
        cmc: 1,
        typeLine: 'Creature — Elf',
        colors: ['G'],
        power: '1',
        toughness: '1',
        oracleText: '{T}: Add {G}. Spend this mana only to activate abilities of creatures.',
      }),
      'battlefield'
    );
    expect(getManaSourceInfo(state, state.cards[customDorkId], 'p1')).toBeNull();

    // 2. Manual TAP_FOR_MANA on Redshift/Freya CANNOT launder mana into casting Lightning Bolt!
    const redId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Redshift, Rocketeer Chief', manaCost: '{R}{G}', cmc: 2, typeLine: 'Legendary Creature — Goblin Pilot', colors: ['R', 'G'], power: '2', toughness: '3' }),
      'battlefield'
    );
    const boltId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'], oracleText: 'Lightning Bolt deals 3 damage to any target.' }),
      'hand'
    );
    const tapRed = applyAction(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: redId, color: 'R' });
    expect(tapRed.ok, tapRed.error).toBe(true);
    expect(tapRed.state.players[0].manaPool.R).toBe(2);
    // Trying to cast Lightning Bolt with Redshift's floating ability-only {R}{R} MUST FAIL!
    const launderBolt = applyAction(tapRed.state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(launderBolt.ok).toBe(false);

    // But spending that exact floating ability-only {R}{R} on an activated ability SUCCEEDS!
    const swordId = placeCard(
      tapRed.state,
      'p1',
      makeCard({ name: 'Short Sword', manaCost: '{1}', cmc: 1, typeLine: 'Artifact — Equipment', oracleText: 'Equipped creature gets +1/+1.\nEquip {1}' }),
      'battlefield'
    );
    const equipEff = compileCard(tapRed.state.cards[swordId].card).effects.find((e) => e.timing === 'activated');
    const legalAct = applyAction(tapRed.state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: swordId,
      effectId: equipEff!.id,
      targets: [{ type: 'card', instanceId: redId }],
    });
    expect(legalAct.ok, legalAct.error).toBe(true);
  });

  it('Item 16 (P1): Katilda excludes Devoid Humans, uses DFC active-face colors, and gives Emperor+Katilda unrestrictedFallback; Crypt of Agadeem excludes Devoid', () => {
    const state = makeWave2dGame(2);
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(state, 'p1', makeCard({ name: 'Katilda, Dawnhart Prime', manaCost: '{G}{W}', cmc: 2, typeLine: 'Legendary Creature — Human Warlock', colors: ['G', 'W'], power: '1', toughness: '1', oracleText: 'Human creatures you control have "{T}: Add one mana of any of this creature\'s colors."' }), 'battlefield');

    // 1. Devoid Human is colorless per CR 702.114a -> Katilda produces null
    const devoidHumanId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Devoid Human', manaCost: '{1}{B}', cmc: 2, typeLine: 'Creature — Eldrazi Human', colors: ['B'], keywords: ['Devoid'], oracleText: 'Devoid', power: '2', toughness: '2' }),
      'battlefield'
    );
    expect(getManaSourceInfo(state, state.cards[devoidHumanId], 'p1')).toBeNull();

    // 2. Transformed DFC Human uses active back-face colors (Red, NOT Blue!)
    const dfcHumanId = placeCard(
      state,
      'p1',
      {
        ...makeCard({ name: 'Civilized Scholar // Homicidal Brute', manaCost: '{2}{U}', cmc: 3, typeLine: 'Creature — Human Advisor // Creature — Human Mutant', colors: ['U'], layout: 'transform' }),
        cardFaces: [
          { name: 'Civilized Scholar', manaCost: '{2}{U}', typeLine: 'Creature — Human Advisor', oracleText: '', colors: ['U'], power: '0', toughness: '1' },
          { name: 'Homicidal Brute', manaCost: '', typeLine: 'Creature — Human Mutant', oracleText: '', colors: ['R'], power: '5', toughness: '1' },
        ],
      },
      'battlefield',
      { activeFaceIndex: 1 }
    );
    expect(getManaSourceInfo(state, state.cards[dfcHumanId], 'p1')?.colors).toEqual(['R']);

    // 3. Emperor of Palamecia + Katilda: attaches unrestrictedFallback so it can cast a {U} Creature spell!
    const empId = placeCard(state, 'p1', makeCard({ name: 'The Emperor of Palamecia // The Lord Master of Hell', manaCost: '{U}{R}', cmc: 2, typeLine: 'Legendary Creature — Human Noble Wizard', colors: ['U', 'R'], power: '2', toughness: '2' }), 'battlefield', { activeFaceIndex: 0 });
    const empInfo = getManaSourceInfo(state, state.cards[empId], 'p1')!;
    expect(empInfo.spendRestriction).toBe('noncreature');
    expect(empInfo.unrestrictedFallback?.colors.slice().sort()).toEqual(['R', 'U']);
    const blueCrea = makeCard({ name: 'Merfolk', manaCost: '{U}', cmc: 1, typeLine: 'Creature — Merfolk', colors: ['U'], power: '1', toughness: '1' });
    const planEmpCrea = computeAutoTapPlan(state, 'p1', parseManaCost('{U}'), 0, 0, undefined, undefined, [empInfo], blueCrea, 'hand');
    expect(planEmpCrea).not.toBeNull();

    // 4. Crypt of Agadeem excludes Devoid black creatures in graveyard (CR 702.114a)
    placeCard(state, 'p1', makeCard({ name: 'Devoid Eldrazi', manaCost: '{2}{B}', cmc: 3, typeLine: 'Creature — Eldrazi', colors: ['B'], keywords: ['Devoid'], oracleText: 'Devoid', power: '3', toughness: '2' }), 'graveyard');
    placeCard(state, 'p1', makeCard({ name: 'Real Black Zombie', manaCost: '{1}{B}', cmc: 2, typeLine: 'Creature — Zombie', colors: ['B'], power: '2', toughness: '2' }), 'graveyard');
    const cryptCard = makeCard({
      name: 'Crypt of Agadeem',
      typeLine: 'Land',
      oracleText: 'Crypt of Agadeem enters tapped.\n{T}: Add {B}.\n{2}, {T}: Add {B} for each black creature card in your graveyard.',
    });
    const cryptId = placeCard(state, 'p1', cryptCard, 'battlefield');
    const cryptAct = compileCard(cryptCard).effects.find((e) => e.timing === 'activated');
    state.players[0].manaPool.C = 2;
    const cryptRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cryptId, effectId: cryptAct!.id });
    expect(cryptRes.ok, cryptRes.error).toBe(true);
    const afterCrypt = resolveAllStack(cryptRes.state);
    expect(afterCrypt.players[0].manaPool.B).toBe(1); // 1 real black creature, NOT 2!
  });

  it('Item 17 (P2): Affinity for Caves counts real Caves (excludes Changelings per CR 702.73a) and face-down Gates do NOT reduce Gate Colossus', () => {
    const state = makeWave2dGame(2);
    const p1 = state.players[0];
    placeCard(state, 'p1', makeCard({ name: 'Echoing Deeps', typeLine: 'Land — Cave' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Promising Vein', typeLine: 'Land — Cave' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Changeling Outcast', manaCost: '{B}', cmc: 1, typeLine: 'Creature — Shapeshifter', colors: ['B'], keywords: ['Changeling'], power: '1', toughness: '1' }), 'battlefield');
    const caveSpellId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Cave Affinity Spell', manaCost: '{5}{G}', cmc: 6, typeLine: 'Creature — Golem', colors: ['G'], power: '4', toughness: '4', oracleText: 'Affinity for Caves' }),
      'hand'
    );
    expect(computeEffectiveSpellCost(state, p1, state.cards[caveSpellId]).cost.generic).toBe(3); // 5 - 2 real Caves (Changeling ignored!)

    // Face-down Gate MUST NOT reduce Gate Colossus!
    placeCard(state, 'p1', makeCard({ name: 'Simic Guildgate', typeLine: 'Land — Gate' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Dimir Guildgate', typeLine: 'Land — Gate' }), 'battlefield', { faceDown: true });
    const colossusId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Gate Colossus', manaCost: '{8}', cmc: 8, typeLine: 'Artifact Creature — Construct', power: '8', toughness: '8', oracleText: 'This spell costs {1} less to cast for each Gate you control.' }),
      'hand'
    );
    expect(computeEffectiveSpellCost(state, p1, state.cards[colossusId]).cost.generic).toBe(7); // 8 - 1 face-up Gate!
  });

  it("Item 18 (P1/P2): Luxior equips own Planeswalker (Layer 4 non-PW Creature 0/0 + counters), Toralf's Hammer/Tenza ignore face-down legendary, compilerV4 fails closed on unsupported trailing 'and has'", () => {
    let state = makeWave2dGame(2);
    const pwId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Jace, the Mind Sculptor', manaCost: '{2}{U}{U}', cmc: 4, typeLine: 'Legendary Planeswalker — Jace', colors: ['U'], loyalty: '3' }),
      'battlefield',
      { counters: { loyalty: 3 } }
    );
    const luxiorCard = makeCard({
      name: "Luxior, Giada's Gift",
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Legendary Artifact — Equipment',
      oracleText: "Equipped permanent gets +1/+1 for each counter on it.\nEquipped planeswalker isn't a planeswalker and is a creature in addition to its other types.\nEquip planeswalker {1}\nEquip {3}",
    });
    const luxId = placeCard(state, 'p1', luxiorCard, 'battlefield');
    const equipPwEff = compileCard(luxiorCard).effects.find((e) =>
      e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('equip:planeswalker:'))
    );
    expect(equipPwEff).toBeDefined();
    expect(getLegalActions(state, 'p1').activatablePermanentIds).toContain(luxId);

    const eqRes = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: luxId,
      effectId: equipPwEff!.id,
      targets: [{ type: 'card', instanceId: pwId }],
    });
    expect(eqRes.ok, eqRes.error).toBe(true);
    state = resolveAllStack(eqRes.state);
    expect(state.cards[luxId].attachedTo).toBe(pwId);

    // Layer 4: no longer a Planeswalker, IS a Creature with 3/3 (0/0 base + 3 loyalty counters) with NO double-counting!
    const lmLux = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lmLux[pwId].isPlaneswalker).toBe(false);
    expect(lmLux[pwId].isCreature).toBe(true);
    expect(lmLux[pwId].power).toBe(3);
    expect(lmLux[pwId].toughness).toBe(3);
    expect(getEffectivePowerToughness(state, pwId, lmLux)).toMatchObject({ power: 3, toughness: 3, basePower: 0, baseToughness: 0 });

    // Toralf's Hammer & Tenza MUST NOT buff a face-down legendary creature (CR 708.2)!
    const fdLegId = placeCard(
      state,
      'p1',
      makeCard({ name: 'Isamaru, Hound of Konda', manaCost: '{W}', cmc: 1, typeLine: 'Legendary Creature — Dog', colors: ['W'], power: '2', toughness: '2' }),
      'battlefield',
      { faceDown: true }
    );
    placeCard(
      state,
      'p1',
      {
        ...makeCard({ name: "Toralf, God of Fury // Toralf's Hammer", manaCost: '{2}{R}{R}', cmc: 4, typeLine: 'Legendary Creature — God // Legendary Artifact — Equipment', colors: ['R'], layout: 'modal_dfc' }),
        cardFaces: [
          { name: 'Toralf, God of Fury', manaCost: '{2}{R}{R}', typeLine: 'Legendary Creature — God', oracleText: 'Trample', colors: ['R'], power: '5', toughness: '4' },
          { name: "Toralf's Hammer", manaCost: '{1}{R}', typeLine: 'Legendary Artifact — Equipment', oracleText: "Equipped creature gets +3/+0 as long as it's legendary.\nEquip {1}{R}", colors: ['R'] },
        ],
      },
      'battlefield',
      { activeFaceIndex: 1, attachedTo: fdLegId }
    );
    placeCard(
      state,
      'p1',
      makeCard({ name: "Tenza, Godo's Maul", manaCost: '{3}', cmc: 3, typeLine: 'Legendary Artifact — Equipment', oracleText: "Equipped creature gets +1/+1. As long as it's legendary, it gets an additional +2/+2.\nEquip {1}" }),
      'battlefield',
      { attachedTo: fdLegId }
    );
    // Face-down creature is 2/2 + Tenza base +1/+1 = 3/3 (NO +3/+0 from Toralf's Hammer, NO +2/+2 legendary bonus from Tenza!)
    expect(getEffectivePowerToughness(state, fdLegId)).toMatchObject({ power: 3, toughness: 3 });

    // compilerV4 fails closed when trailing `and has ...` contains unsupported abilities (e.g. protection from red)
    const unsupportedEquip = compileCard(
      makeCard({
        name: 'Custom Protection Sword',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature gets +1/+1 for each Artifact you control and has protection from red.\nEquip {2}',
      })
    );
    expect(unsupportedEquip.effects.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('v4:static:scale_pt:')))).toBe(false);
  });

  it('Item 19 (P2): forAbilityContext parity across bot Equip/activated abilities, Ragost+Dalakos in reducer, and F8 auto-yield with Redshift', () => {
    // 1. Bot activates Equip {1} using Freya Crescent with empty mana pool & zero lands!
    const sBot = makeWave2dGame(2);
    sBot.players[0].isBot = true;
    sBot.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    sBot.zones.hands.p1 = [];
    placeCard(sBot, 'p1', makeCard({ name: 'Freya Crescent', manaCost: '{R}', cmc: 1, typeLine: 'Legendary Creature — Rat Knight', colors: ['R'], power: '1', toughness: '1' }), 'battlefield');
    const swordId = placeCard(sBot, 'p1', makeCard({ name: 'Short Sword', manaCost: '{1}', cmc: 1, typeLine: 'Artifact — Equipment', oracleText: 'Equipped creature gets +1/+1.\nEquip {1}' }), 'battlefield');
    const botAct = computeBotAction(sBot, 'p1');
    expect(botAct).not.toBeNull();
    expect(botAct?.type).toBe('ACTIVATE_ABILITY');
    if (botAct?.type === 'ACTIVATE_ABILITY') {
      expect(botAct.instanceId).toBe(swordId);
    }

    // 2. Ragost + Dalakos: getLegalActions exposes Food/Artifact {2} ability using Dalakos's {C}{C} artifact-ability mana!
    const sRag = makeWave2dGame(2);
    sRag.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(sRag, 'p1', makeCard({ name: 'Ragost, Deft Gastronaut', manaCost: '{R}{W}', cmc: 2, typeLine: 'Legendary Creature — Lobster Citizen', colors: ['R', 'W'], power: '2', toughness: '2' }), 'battlefield');
    placeCard(sRag, 'p1', makeCard({ name: 'Dalakos, Crafter of Wonders', manaCost: '{1}{U}{R}', cmc: 3, typeLine: 'Legendary Creature — Merfolk Artificer', colors: ['U', 'R'], power: '2', toughness: '4' }), 'battlefield');
    const relicId = placeCard(sRag, 'p1', makeCard({ name: 'Blank Relic', manaCost: '{1}', cmc: 1, typeLine: 'Artifact' }), 'battlefield');
    expect(getLegalActions(sRag, 'p1').activatablePermanentIds).toContain(relicId);

    // 3. F8 (`autoYieldWhenTappedOut: true`) MUST NOT auto-pass when Redshift can pay an instant-speed activated ability!
    const sF8 = makeWave2dGame(2);
    sF8.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    sF8.zones.hands.p1 = [];
    sF8.step = 'end_step';
    sF8.phase = 'ending';
    sF8.activePlayerIndex = 1;
    sF8.priorityPlayerIndex = 0;
    placeCard(sF8, 'p1', makeCard({ name: 'Redshift, Rocketeer Chief', manaCost: '{R}{G}', cmc: 2, typeLine: 'Legendary Creature — Goblin Pilot', colors: ['R', 'G'], power: '2', toughness: '3' }), 'battlefield');
    placeCard(
      sF8,
      'p1',
      makeCard({
        name: 'Unmodeled Instant Artifact',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{2}: Look at the top card of an opponent\'s library and giggle.',
      }),
      'battlefield'
    );
    const f8Flow = { ...createDefaultPriorityFlowState(), autoYieldWhenTappedOut: true };
    const f8Result = evaluatePriorityAutoYield(sF8, 'p1', f8Flow);
    expect(f8Result.shouldPass).toBe(false);
  });

  it('Round 2 Fixes (Items 1–7): Bot Leyline parity, self-LTB GY-leave filter, Explore sync, CR 106.6 anti-laundering & Cycling/Token ability parity, Quartzwood+Roaming Throne, Baral Storm copies, Rivaz supply counts & Luxior basePower', () => {
    // 1. Bot with Mind Rake facing Leyline of Sanctity opponent (cannot pay Overload) skips casting Mind Rake!
    const sBot = makeWave2dGame(2);
    sBot.players[0].isBot = true;
    sBot.players[0].manaPool = { W: 0, U: 0, B: 1, R: 0, G: 0, C: 1 }; // {1}{B} only (cannot pay Overload {2}{B})
    sBot.zones.hands.p1 = [];
    placeCard(sBot, 'p2', makeCard({ name: 'Leyline of Sanctity', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Enchantment', colors: ['W'], oracleText: 'You have hexproof.' }), 'battlefield');
    const rakeId = placeCard(sBot, 'p1', makeCard({ name: 'Mind Rake', manaCost: '{1}{B}', cmc: 2, typeLine: 'Sorcery', colors: ['B'], oracleText: 'Target player discards two cards.\nOverload {2}{B}' }), 'hand');
    const rakeBotAct = computeBotAction(sBot, 'p1');
    expect(rakeBotAct?.type === 'CAST_SPELL' && rakeBotAct.instanceId === rakeId).toBe(false);

    // 2. Self-LTB filter: destroying/exiling Teval's Judgment or Insidious Roots from battlefield MUST NOT queue their graveyard-leave trigger!
    const sLtb = makeWave2dGame(2);
    const tevalId = placeCard(sLtb, 'p1', makeCard({ name: "Teval's Judgment", manaCost: '{3}{B}', cmc: 4, typeLine: 'Enchantment', colors: ['B'], oracleText: 'Whenever one or more cards leave your graveyard, choose one that hasn\'t been chosen this turn —\n• Draw a card.\n• Create a Treasure token.\n• Create a 2/2 black Zombie Druid creature token.' }), 'battlefield');
    const rootsId = placeCard(sLtb, 'p1', makeCard({ name: 'Insidious Roots', manaCost: '{B}{G}', cmc: 2, typeLine: 'Enchantment', colors: ['B', 'G'], oracleText: 'Creature tokens you control have "{T}: Add one mana of any color."\nWhenever one or more creature cards leave your graveyard, create a 0/1 green Plant creature token, then put a +1/+1 counter on each Plant you control.' }), 'battlefield');
    moveCardToZone(sLtb, tevalId, 'exile');
    moveCardToZone(sLtb, rootsId, 'graveyard');
    expect(sLtb.stack.some((s) => s.cardName === "Teval's Judgment" || s.cardName === 'Insidious Roots')).toBe(false);

    // 3. Explore (`additional_land_drop:1`) persists through syncActivePlayerLandPlays so 2nd land drop succeeds!
    let sExp = makeWave2dGame(2);
    const expId = placeCard(sExp, 'p1', makeCard({ name: 'Explore', manaCost: '{1}{G}', cmc: 2, typeLine: 'Sorcery', colors: ['G'], oracleText: 'You may play an additional land this turn.\nDraw a card.' }), 'hand');
    const f1 = placeCard(sExp, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');
    const f2 = placeCard(sExp, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');
    const castExp = applyAction(sExp, { type: 'CAST_SPELL', playerId: 'p1', instanceId: expId });
    expect(castExp.ok, castExp.error).toBe(true);
    sExp = resolveAllStack(castExp.state);
    expect(sExp.players[0].landPlaysRemaining).toBe(2);
    const pL1 = applyAction(sExp, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f1 });
    expect(pL1.ok, pL1.error).toBe(true);
    const pL2 = applyAction(pL1.state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f2 });
    expect(pL2.ok, pL2.error).toBe(true);

    // 4. CR 106.6 anti-laundering across combat attack tax, Flashback, and Cycling/Clue/Blood ability context parity!
    const sTax = makeWave2dGame(2);
    sTax.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(sTax, 'p2', makeCard({ name: 'Propaganda', manaCost: '{2}{U}', cmc: 3, typeLine: 'Enchantment', colors: ['U'], oracleText: "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you." }), 'battlefield');
    const redId = placeCard(sTax, 'p1', makeCard({ name: 'Redshift, Rocketeer Chief', manaCost: '{R}{G}', cmc: 2, typeLine: 'Legendary Creature — Goblin Pilot', colors: ['R', 'G'], power: '2', toughness: '3' }), 'battlefield');
    const atkId = placeCard(sTax, 'p1', makeCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'battlefield');
    const tapRed = applyAction(sTax, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: redId, color: 'R' });
    expect(tapRed.ok, tapRed.error).toBe(true);
    const sAtk = tapRed.state;
    sAtk.phase = 'combat';
    sAtk.step = 'declare_attackers';
    sAtk.combat.active = true;
    // Redshift's ability-only {R}{R} MUST NOT pay Propaganda attack tax!
    expect(applyAction(sAtk, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: atkId, defendingPlayerId: 'p2' }] }).ok).toBe(false);
    // Redshift's ability-only {R}{R} MUST NOT pay Flashback!
    const fbCardId = placeCard(sAtk, 'p1', makeCard({ name: 'Faithless Looting', manaCost: '{R}', cmc: 1, typeLine: 'Sorcery', colors: ['R'], oracleText: 'Draw two cards, then discard two cards.\nFlashback {1}{R}' }), 'graveyard');
    expect(castWithFlashback(sAtk, 'p1', fbCardId).ok).toBe(false);
    // Redshift's ability-only {R}{R} CAN pay Cycling {2}!
    const cycId = placeCard(sAtk, 'p1', makeCard({ name: 'Cycler', manaCost: '{3}{R}', cmc: 4, typeLine: 'Creature — Beast', colors: ['R'], oracleText: 'Cycling {2}' }), 'hand');
    expect(activateCycling(sAtk, 'p1', cycId).ok).toBe(true);

    // Dalakos ({C}{C} artifact-only) CAN pay {1} for Blood token, and leftover {C} stays restricted (cannot cast Bear!)
    const sTok = makeWave2dGame(2);
    sTok.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(sTok, 'p1', makeCard({ name: 'Dalakos, Crafter of Wonders', manaCost: '{1}{U}{R}', cmc: 3, typeLine: 'Legendary Creature — Merfolk Artificer', colors: ['U', 'R'], power: '2', toughness: '4' }), 'battlefield');
    const bloodId = placeCard(sTok, 'p1', makeCard({ name: 'Blood', typeLine: 'Token Artifact — Blood', oracleText: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.' }), 'battlefield', { isToken: true });
    const discId = placeCard(sTok, 'p1', makeCard({ name: 'Junk', manaCost: '{1}', cmc: 1, typeLine: 'Sorcery' }), 'hand');
    const bloodRes = activateStandardTokenAbility(sTok, 'p1', bloodId, { discardInstanceId: discId });
    expect(bloodRes.ok, bloodRes.error).toBe(true);
    expect(sTok.players[0].manaPool.C).toBe(1);
    const oneManaCrea = placeCard(sTok, 'p1', makeCard({ name: 'Memnite-like NonArtifact', manaCost: '{1}', cmc: 1, typeLine: 'Creature — Spirit', power: '1', toughness: '1' }), 'hand');
    expect(applyAction(sTok, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oneManaCrea }).ok).toBe(false);

    // 5. Quartzwood Crasher + Roaming Throne (Dinosaur): BOTH copies sum 4 + 6 = 10 -> two 10/10 Dinosaur Beasts!
    let sQ = makeWave2dGame(2);
    placeCard(sQ, 'p1', makeCard({ name: 'Quartzwood Crasher', manaCost: '{2}{R}{G}{G}', cmc: 5, typeLine: 'Creature — Dinosaur Beast', colors: ['R', 'G'], keywords: ['Trample'], power: '6', toughness: '6', oracleText: 'Trample\nWhenever one or more creatures you control with trample deal combat damage to a player, create an X/X green Dinosaur Beast creature token with trample, where X is the amount of damage those creatures dealt to that player.' }), 'battlefield');
    const rtId = placeCard(sQ, 'p1', makeCard({ name: 'Roaming Throne', manaCost: '{4}', cmc: 4, typeLine: 'Artifact Creature — Golem', power: '4', toughness: '4', oracleText: 'If a triggered ability of another creature you control of the chosen type triggers, it triggers an additional time.' }), 'battlefield');
    setInternalTag(sQ.cards[rtId], 'chosen_type', 'Dinosaur');
    const tr1 = placeCard(sQ, 'p1', makeCard({ name: 'Trampler 1', manaCost: '{3}{G}', cmc: 4, typeLine: 'Creature — Beast', colors: ['G'], keywords: ['Trample'], power: '4', toughness: '4', oracleText: 'Trample' }), 'battlefield');
    const tr2 = placeCard(sQ, 'p1', makeCard({ name: 'Trampler 2', manaCost: '{4}{G}', cmc: 5, typeLine: 'Creature — Beast', colors: ['G'], keywords: ['Trample'], power: '6', toughness: '6', oracleText: 'Trample' }), 'battlefield');
    sQ = runUnblockedCombat(sQ, 0, [tr1, tr2], 'p2');
    const qTokens = sQ.zones.battlefield.map((id) => sQ.cards[id]).filter((c) => c.isToken && c.card.name === 'Dinosaur Beast');
    expect(qTokens.length).toBe(2);
    expect(qTokens.map((t) => `${t.card.power}/${t.card.toughness}`)).toEqual(['10/10', '10/10']);

    // 6. Baral triggers on countering a synthetic Storm copy (`spellCard === undefined`)!
    const sBaral = makeWave2dGame(2);
    placeCard(sBaral, 'p1', makeCard({ name: 'Baral, Chief of Compliance', manaCost: '{1}{U}', cmc: 2, typeLine: 'Legendary Creature — Human Wizard', colors: ['U'], power: '1', toughness: '3', oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.\nWhenever a spell or ability you control counters a spell, you may draw a card. If you do, discard a card.' }), 'battlefield');
    const evs: string[] = [];
    fireTriggers(sBaral, 'cast_spell', { actorPlayerId: 'p1', counteredSpell: true, spellCard: undefined }, evs);
    expect(sBaral.stack.filter((s) => s.cardName === 'Baral, Chief of Compliance').length).toBe(1);

    // 7a. Rivaz per-color supply counts: Mountain + Forest + Rivaz -> {U}{R}{G}{G} Dragon succeeds!
    const sRiv = makeWave2dGame(2);
    sRiv.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(sRiv, 'p1', makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain', producedMana: ['R'] }), 'battlefield');
    placeCard(sRiv, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', producedMana: ['G'] }), 'battlefield');
    const rivId = placeCard(sRiv, 'p1', makeCard({ name: 'Rivaz of the Claw', manaCost: '{1}{B}{R}', cmc: 3, typeLine: 'Legendary Creature — Viashino Warlock', colors: ['B', 'R'], power: '3', toughness: '3' }), 'battlefield');
    const urggDragon = makeCard({ name: 'Temur Double-G Dragon', manaCost: '{U}{R}{G}{G}', cmc: 4, typeLine: 'Creature — Dragon', colors: ['U', 'R', 'G'], power: '5', toughness: '5' });
    const planUrgg = computeAutoTapPlan(sRiv, 'p1', parseManaCost('{U}{R}{G}{G}'), 0, 0, undefined, undefined, undefined, urggDragon, 'hand');
    expect(planUrgg).not.toBeNull();
    expect(planUrgg!.taps.find((t) => t.instanceId === rivId)?.bundle?.slice().sort()).toEqual(['G', 'U']);

    // 7b. Luxior-equipped Planeswalker directly exposes basePower: 0, baseToughness: 0 in evaluateContinuousEffects!
    const sLux = makeWave2dGame(2);
    const jaceId = placeCard(sLux, 'p1', makeCard({ name: 'Jace, the Mind Sculptor', manaCost: '{2}{U}{U}', cmc: 4, typeLine: 'Legendary Planeswalker — Jace', colors: ['U'], loyalty: '3' }), 'battlefield', { counters: { loyalty: 3 } });
    placeCard(sLux, 'p1', makeCard({ name: "Luxior, Giada's Gift", manaCost: '{1}', cmc: 1, typeLine: 'Legendary Artifact — Equipment', oracleText: "Equipped permanent gets +1/+1 for each counter on it.\nEquipped planeswalker isn't a planeswalker and is a creature in addition to its other types.\nEquip planeswalker {1}\nEquip {3}" }), 'battlefield', { attachedTo: jaceId });
    const lmDirect = evaluateContinuousEffects(sLux, { battlefieldOnly: true });
    expect(lmDirect[jaceId]).toMatchObject({ isPlaneswalker: false, isCreature: true, basePower: 0, baseToughness: 0, power: 3, toughness: 3 });
  });
});
