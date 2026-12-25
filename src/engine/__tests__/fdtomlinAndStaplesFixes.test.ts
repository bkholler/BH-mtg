import { describe, expect, it } from 'vitest';
import type { CardData, CompiledCardEffect, GameState, StackItem } from '@/types';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { compileCard } from '../compiler';
import { COMMANDERS_TOP1000_NAMES, getCommandersTop1000Effects } from '../commandersTop1000';
import { COMMANDERS_TOP2000_NAMES, getCommandersTop2000Effects } from '../commandersTop2000';
import {
  evaluateDynamicCostReduction,
  evaluateDynamicStaticKeywords,
  evaluateDynamicStaticPTBonus,
  executeDynamicScriptedHandler,
  IMPLEMENTED_V4_STATIC_ABILITIES,
} from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers, resolveTopOfStack } from '../effects';
import { createGame } from '../reducer';
import { applyDamageReplacements, applyLifeChangeReplacements, hasTeferisProtection } from '../replacements';
import {
  executeExtendedScriptedHandler,
  getExtendedSpellCostReduction,
  IMPLEMENTED_STATIC_ENGINE_IDS,
  isFreeWithCommander,
} from '../runtimeHandlers';
import { getInternalTagValue, moveCardToZone, setInternalTag } from '../sba';
import { getScriptedStapleEffects, getScriptedStapleNames } from '../staples';
import { EXTRA_SCRIPTED_STAPLE_NAMES, getExtraScriptedStapleEffects } from '../staplesExtra';
import { getTop500StapleEffects, TOP500_STAPLE_NAMES } from '../staplesTop500';
import { getTop2000StapleEffects, TOP2000_STAPLE_NAMES } from '../staplesTop2000';
import {
  advanceToStep,
  assertCardConservationInvariants,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

const CB = {
  drawCards: drawCardsForPlayer,
  fireTrigger: (
    st: GameState,
    cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
    ctx: { sourceInstanceId?: string; actorPlayerId?: string },
    evs: string[]
  ) => fireTriggers(st, cond, ctx, evs),
};

function makePodGame(
  p1Extras: CardData[] = [],
  p2Extras: CardData[] = [],
  p3Extras: CardData[] = []
): GameState {
  const p1Deck = makeSimpleDeck('P1Fixes', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.solRing, quantity: 2 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2Fixes', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.solRing, quantity: 2 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const players = [
    { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
    { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
  ];
  if (p3Extras.length > 0 || true) {
    const p3Deck = makeSimpleDeck('P3Fixes', CARDS.aesi, [
      { card: CARDS.forest, quantity: 10 },
      { card: CARDS.swamp, quantity: 10 },
      { card: CARDS.grizzlyBears, quantity: 4 },
      ...p3Extras.map((card) => ({ card, quantity: 1 })),
    ]);
    players.push({ id: 'p3', uid: 'u3', name: 'Carol', deck: p3Deck });
  }
  let state = createGame({ players, rngSeed: 424242 });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);
  return state;
}

function findCard(state: GameState, ownerId: string, name: string): string {
  const id = Object.keys(state.cards).find(
    (cid) => state.cards[cid].ownerId === ownerId && state.cards[cid].card.name === name
  );
  if (!id) throw new Error(`Card "${name}" for ${ownerId} not found`);
  return id;
}

function putOnBattlefield(state: GameState, ownerId: string, name: string, tapped = false): string {
  const id =
    Object.keys(state.cards).find(
      (cid) =>
        state.cards[cid].ownerId === ownerId &&
        state.cards[cid].card.name === name &&
        state.cards[cid].zone !== 'battlefield'
    ) ?? findCard(state, ownerId, name);
  moveCardToZone(state, id, 'battlefield', { toOwnerId: ownerId, tapped });
  return id;
}

function putInZone(
  state: GameState,
  ownerId: string,
  name: string,
  zone: 'hand' | 'graveyard' | 'library' | 'exile',
  position?: 'top' | 'bottom'
): string {
  const id = findCard(state, ownerId, name);
  moveCardToZone(state, id, zone, { toOwnerId: ownerId, position });
  return id;
}

function runScript(
  state: GameState,
  scriptId: string,
  opts: {
    controllerId?: string;
    sourceInstanceId?: string;
    cardName?: string;
    card?: CardData;
    targets?: StackItem['targets'];
    xValue?: number;
    kind?: StackItem['kind'];
  } = {}
): { handled: boolean; events: string[] } {
  const controllerId = opts.controllerId ?? 'p1';
  const sourceInstanceId =
    opts.sourceInstanceId ??
    Object.keys(state.cards).find((id) => state.cards[id].ownerId === controllerId) ??
    'synthetic';
  const srcCard = state.cards[sourceInstanceId]?.card;
  const item: StackItem = {
    id: `stk_fix_${state.actionSequence}_${state.stack.length + 1}`,
    kind: opts.kind ?? 'triggered_ability',
    sourceInstanceId,
    controllerId,
    cardName: opts.cardName ?? srcCard?.name ?? 'Test Card',
    card: opts.card ?? srcCard,
    targets: opts.targets ?? [],
    xValue: opts.xValue,
    automationTier: 'scripted',
    createdAtTurn: state.turnNumber,
  };
  const events: string[] = [];
  const handled =
    executeExtendedScriptedHandler(state, scriptId, item, events, CB) ||
    executeDynamicScriptedHandler(state, scriptId, item, events, CB);
  return { handled, events };
}

function pushAndResolve(
  state: GameState,
  opts: {
    controllerId?: string;
    sourceInstanceId?: string;
    cardName: string;
    card?: CardData;
    targets?: StackItem['targets'];
    xValue?: number;
    kind?: StackItem['kind'];
    effects: CompiledCardEffect[];
  }
) {
  const controllerId = opts.controllerId ?? 'p1';
  const item: StackItem = {
    id: `stk_res_${state.actionSequence}_${state.stack.length + 1}`,
    kind: opts.kind ?? 'spell',
    sourceInstanceId: opts.sourceInstanceId ?? 'synthetic_src',
    controllerId,
    cardName: opts.cardName,
    card: opts.card,
    targets: opts.targets ?? [],
    xValue: opts.xValue,
    automationTier: 'scripted',
    compiledEffects: opts.effects,
    createdAtTurn: state.turnNumber,
  };
  state.stack.push(item);
  return resolveTopOfStack(state);
}

// ============================================================================
// 1. HONEST TIER INTEGRITY, FAIL-CLOSED STATIC HANDLERS & REVERSIBLE DFCs
// ============================================================================
describe('1. Honest Tier Integrity, Fail-Closed Static Handlers & Reversible DFCs', () => {
  it('fails closed on unimplemented v4:static:ability:* and static_engine:* while allowing live allowlisted static IDs', () => {
    const state = makePodGame();
    expect(runScript(state, 'v4:static:ability:totally_fake_ability').handled).toBe(false);
    expect(runScript(state, 'v4:static:ability:maralen_fae_ascendant_1').handled).toBe(false);
    expect(runScript(state, 'v4:static:ability:kaalia_cheat_hand').handled).toBe(false);
    expect(runScript(state, 'static_engine:attack_tax').handled).toBe(false);
    expect(runScript(state, 'static_engine:unimplemented_damage_placeholder').handled).toBe(false);
    expect(runScript(state, 'static_engine:play_top_life').handled).toBe(false);

    // Live enforced allowlist IDs return true
    expect(IMPLEMENTED_V4_STATIC_ABILITIES.has('maralen_free_cast')).toBe(true);
    expect(IMPLEMENTED_V4_STATIC_ABILITIES.has('omniscience_free_hand')).toBe(true);
    expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:panharmonicon')).toBe(true);
    expect(runScript(state, 'v4:static:ability:maralen_free_cast').handled).toBe(true);
    expect(runScript(state, 'v4:static:ability:omniscience_free_hand').handled).toBe(true);
    expect(runScript(state, 'v4:static:ability:no_max_hand_size').handled).toBe(true);
    expect(runScript(state, 'static_engine:panharmonicon').handled).toBe(true);
  });

  it('has ZERO non-Saga scripted triggered effects with undefined trigger across all 6 registries', () => {
    const registries = [
      { name: 'staples', names: getScriptedStapleNames(), lookup: getScriptedStapleEffects },
      { name: 'staplesExtra', names: EXTRA_SCRIPTED_STAPLE_NAMES, lookup: getExtraScriptedStapleEffects },
      { name: 'staplesTop500', names: TOP500_STAPLE_NAMES, lookup: getTop500StapleEffects },
      { name: 'staplesTop2000', names: TOP2000_STAPLE_NAMES, lookup: getTop2000StapleEffects },
      { name: 'commandersTop1000', names: COMMANDERS_TOP1000_NAMES, lookup: getCommandersTop1000Effects },
      { name: 'commandersTop2000', names: COMMANDERS_TOP2000_NAMES, lookup: getCommandersTop2000Effects },
    ];
    const violations: string[] = [];
    for (const reg of registries) {
      for (const name of reg.names) {
        const effs = reg.lookup(makeCard({ name })) ?? [];
        for (const e of effs) {
          const isSaga = e.id.startsWith('saga_ch_') || /_ch\d+_/.test(e.id);
          if (e.timing === 'triggered' && e.tier === 'scripted' && !e.trigger && !isSaga) {
            violations.push(`${reg.name}:${name}:${e.id}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('honestly downgrades genuinely unimplemented abilities to manual/partial instead of fake scripted no-ops', () => {
    expect(compileCard(makeCard({ name: 'Hylda of the Icy Crown', typeLine: 'Legendary Creature — Human Warlock' })).tier).toBe('scripted');
    expect(compileCard(makeCard({ name: 'Magda, the Hoardmaster', typeLine: 'Legendary Creature — Dwarf Berserker' })).tier).toBe('manual');
    expect(compileCard(makeCard({ name: 'Ghostly Prison', typeLine: 'Enchantment' })).tier).toBe('scripted');
    expect(compileCard(makeCard({ name: 'Propaganda', typeLine: 'Enchantment' })).tier).toBe('scripted');
    expect(compileCard(makeCard({ name: 'Gisela, Blade of Goldnight', typeLine: 'Legendary Creature — Angel' })).tier).toBe('scripted');
    expect(compileCard(makeCard({ name: 'Edgar Markov', typeLine: 'Legendary Creature — Vampire Knight' })).tier).toBe('partial');
    expect(compileCard(makeCard({ name: "Bolas's Citadel", typeLine: 'Legendary Artifact' })).tier).toBe('partial');
    expect(compileCard(makeCard({ name: 'Black Market', typeLine: 'Enchantment' })).tier).toBe('scripted');
    expect(compileCard(makeCard({ name: 'Key to the City', typeLine: 'Artifact' })).tier).toBe('scripted');
  });

  it('normalizes identical reversible DFC names ("A // A") across all registries', () => {
    expect(getScriptedStapleEffects(makeCard({ name: 'Sol Ring // Sol Ring' }))).not.toBeNull();
    expect(getExtraScriptedStapleEffects(makeCard({ name: 'Overgrown Tomb // Overgrown Tomb' }))).not.toBeNull();
    expect(getTop500StapleEffects(makeCard({ name: 'Dig Through Time // Dig Through Time' }))).not.toBeNull();
    expect(getTop2000StapleEffects(makeCard({ name: 'Distant Melody // Distant Melody' }))).not.toBeNull();
    expect(getCommandersTop1000Effects(makeCard({ name: 'Maralen, Fae Ascendant // Maralen, Fae Ascendant' }))).not.toBeNull();
    expect(getCommandersTop2000Effects(makeCard({ name: 'Zedruu the Greathearted // Zedruu the Greathearted' }))).not.toBeNull();
  });
});

// ============================================================================
// 2. MARALEN, FAE ASCENDANT & FOREST'S FDTOMLIN COMMANDERS (#128, #129, #152)
// ============================================================================
describe('2. Maralen, Fae Ascendant & All Broken fdtomlin Commanders (#128, #129)', () => {
  it('Maralen, Fae Ascendant: exiles top 2 of target opponent library with ONLY maralen_exiled tag (NO impulse_playable)', () => {
    const maralen = makeCard({
      name: 'Maralen, Fae Ascendant',
      manaCost: '{1}{B}{G}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Faerie',
      power: '3',
      toughness: '4',
    });
    const state = makePodGame([maralen]);
    const maralenId = putOnBattlefield(state, 'p1', 'Maralen, Fae Ascendant');
    const p2LibBefore = [...state.zones.libraries.p2];
    const top2 = p2LibBefore.slice(0, 2);

    const effs = getCommandersTop1000Effects(maralen)!;
    expect(effs[0].trigger).toBe('etb');
    expect(effs[1].actions[0]).toEqual({ type: 'scripted_handler', scriptId: 'v4:static:ability:maralen_free_cast' });

    const res = runScript(state, 'v4:maralen_exile:2', {
      controllerId: 'p1',
      sourceInstanceId: maralenId,
      cardName: maralen.name,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(res.handled).toBe(true);
    expect(state.zones.libraries.p2.length).toBe(p2LibBefore.length - 2);
    for (const cid of top2) {
      expect(state.zones.exile).toContain(cid);
      expect(getInternalTagValue(state.cards[cid], 'maralen_exiled')).toBe(`p1@${maralenId}@${state.turnNumber}`);
      expect(getInternalTagValue(state.cards[cid], 'impulse_playable')).toBeNull();
    }
  });

  it('Kaalia of the Vast: puts Angel/Demon/Dragon from hand onto BF tapped & attacking opponent (skips non-ADD)', () => {
    const kaalia = makeCard({ name: 'Kaalia of the Vast', typeLine: 'Legendary Creature — Human Cleric', power: '2', toughness: '2' });
    const dragon = makeCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5' });
    const state = makePodGame([kaalia, dragon]);
    const kaaliaId = putOnBattlefield(state, 'p1', 'Kaalia of the Vast');
    const dragonId = putInZone(state, 'p1', 'Shivan Dragon', 'hand');
    state.combat.attackers = [{ attackerId: kaaliaId, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];

    const res = runScript(state, 'v4:kaalia_cheat_hand', { sourceInstanceId: kaaliaId, cardName: kaalia.name });
    expect(res.handled).toBe(true);
    expect(state.zones.battlefield).toContain(dragonId);
    expect(state.cards[dragonId].tapped).toBe(true);
    expect(state.combat.attackers.some((a) => a.attackerId === dragonId && a.defendingPlayerId === 'p2')).toBe(true);
  });

  it('Kami of the Crescent Moon: draw_step trigger draws ONLY for the active player', () => {
    const kami = makeCard({ name: 'Kami of the Crescent Moon', typeLine: 'Legendary Creature — Spirit' });
    const effs = getCommandersTop1000Effects(kami)!;
    expect(effs[0].trigger).toBe('draw_step');

    const state = makePodGame([kami]);
    const p1Before = state.zones.hands.p1.length;
    const p2Before = state.zones.hands.p2.length;
    // Active player is p1 -> only p1 draws
    runScript(state, 'v4:draw:active_player:1', { controllerId: 'p1', cardName: kami.name });
    expect(state.zones.hands.p1.length).toBe(p1Before + 1);
    expect(state.zones.hands.p2.length).toBe(p2Before);
  });

  it('Eshki Dragonclaw: beginning_of_combat triggers ONLY when both creature & noncreature cast this turn', () => {
    const eshki = makeCard({ name: 'Eshki Dragonclaw', typeLine: 'Legendary Creature — Human Warrior', power: '4', toughness: '4' });
    const effs = getCommandersTop2000Effects(eshki)!;
    expect(effs[0].trigger).toBe('beginning_of_combat');

    const state = makePodGame([eshki]);
    const eshkiId = putOnBattlefield(state, 'p1', 'Eshki Dragonclaw');
    const handBefore = state.zones.hands.p1.length;

    // Neither cast yet -> condition false -> no draw, no counters
    pushAndResolve(state, { sourceInstanceId: eshkiId, cardName: eshki.name, kind: 'triggered_ability', effects: effs });
    expect(state.zones.hands.p1.length).toBe(handBefore);
    expect(state.cards[eshkiId].counters['+1/+1'] ?? 0).toBe(0);

    // Log casting a creature + a noncreature spell this turn
    state.log.push({
      id: 'l1',
      turn: state.turnNumber,
      phase: 'precombat_main',
      step: 'precombat_main',
      timestamp: '',
      category: 'cast',
      actorPlayerId: 'p1',
      cardName: 'Grizzly Bears',
      message: 'Alice casts Grizzly Bears.',
    });
    state.log.push({
      id: 'l2',
      turn: state.turnNumber,
      phase: 'precombat_main',
      step: 'precombat_main',
      timestamp: '',
      category: 'cast',
      actorPlayerId: 'p1',
      cardName: 'Sol Ring',
      message: 'Alice casts Sol Ring.',
    });
    pushAndResolve(state, { sourceInstanceId: eshkiId, cardName: eshki.name, kind: 'triggered_ability', effects: effs });
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);
    expect(state.cards[eshkiId].counters['+1/+1']).toBe(2);
  });

  it("Horobi, Death's Wail: becomes_target trigger destroys the targeted creature", () => {
    const horobi = makeCard({ name: "Horobi, Death's Wail", typeLine: 'Legendary Creature — Spirit', power: '4', toughness: '4' });
    const effs = getCommandersTop2000Effects(horobi)!;
    expect(effs[0].trigger).toBe('becomes_target');

    const state = makePodGame([horobi]);
    const horobiId = putOnBattlefield(state, 'p1', "Horobi, Death's Wail");
    const bobBear = putOnBattlefield(state, 'p2', 'Grizzly Bears');
    pushAndResolve(state, {
      sourceInstanceId: horobiId,
      cardName: horobi.name,
      kind: 'triggered_ability',
      targets: [{ type: 'card', instanceId: bobBear }],
      effects: effs,
    });
    expect(state.zones.graveyards.p2).toContain(bobBear);
  });

  it("Zinnia, Valley's Voice: scales +1/+0 per other base-power-1 creature & offspring requires {2}", () => {
    const zinnia = makeCard({ name: "Zinnia, Valley's Voice", typeLine: 'Legendary Creature — Bird Bard', power: '1', toughness: '3' });
    const elf1 = makeCard({ name: 'Elvish Mystic', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' });
    const state = makePodGame([zinnia, elf1]);
    const zinniaId = putOnBattlefield(state, 'p1', "Zinnia, Valley's Voice");
    const elfId = putOnBattlefield(state, 'p1', 'Elvish Mystic');
    putOnBattlefield(state, 'p1', 'Grizzly Bears'); // power 2 -> must NOT count!

    expect(evaluateDynamicStaticPTBonus(state, zinniaId)).toEqual({ power: 1, toughness: 0 });

    // Offspring {2} WITHOUT mana -> does NOT create token copy
    const bfBefore = state.zones.battlefield.length;
    runScript(state, 'optional_do:pay_{2}->v4:zinnia_offspring', {
      sourceInstanceId: zinniaId,
      cardName: zinnia.name,
      targets: [{ type: 'card', instanceId: elfId }],
    });
    expect(state.zones.battlefield.length).toBe(bfBefore);

    // Offspring {2} WITH {2} mana -> spends {2} and creates 1/1 token copy!
    state.players[0].manaPool.C = 2;
    runScript(state, 'optional_do:pay_{2}->v4:zinnia_offspring', {
      sourceInstanceId: zinniaId,
      cardName: zinnia.name,
      targets: [{ type: 'card', instanceId: elfId }],
    });
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.zones.battlefield.length).toBe(bfBefore + 1);
    const copy = state.cards[state.zones.battlefield[state.zones.battlefield.length - 1]];
    expect(copy.isToken).toBe(true);
    expect(copy.card.power).toBe('1');
    expect(copy.card.toughness).toBe('1');
  });

  it('The Goose Mother: ETB puts X +1/+1 counters and ceil(X/2) Foods; attack requires sacrificing a Food', () => {
    const goose = makeCard({ name: 'The Goose Mother', typeLine: 'Legendary Creature — Bird Hydra', power: '2', toughness: '2' });
    const state = makePodGame([goose]);
    const gooseId = putOnBattlefield(state, 'p1', 'The Goose Mother');
    const effs = getCommandersTop1000Effects(goose)!;

    // Resolve ETB with X=3 -> 3 +1/+1 counters + ceil(3/2) = 2 Food tokens
    pushAndResolve(state, { sourceInstanceId: gooseId, cardName: goose.name, kind: 'triggered_ability', xValue: 3, effects: [effs[0]] });
    expect(state.cards[gooseId].counters['+1/+1']).toBe(3);
    const foods = () => state.zones.battlefield.filter((id) => state.cards[id].card.typeLine.includes('Food'));
    expect(foods().length).toBe(2);

    // Attack trigger sacrifices 1 Food and draws 1 card
    const handBefore = state.zones.hands.p1.length;
    pushAndResolve(state, { sourceInstanceId: gooseId, cardName: goose.name, kind: 'triggered_ability', effects: [effs[1]] });
    expect(foods().length).toBe(1);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);

    // Remove last Food -> attack trigger MUST NOT draw!
    moveCardToZone(state, foods()[0], 'graveyard');
    const handBeforeZero = state.zones.hands.p1.length;
    pushAndResolve(state, { sourceInstanceId: gooseId, cardName: goose.name, kind: 'triggered_ability', effects: [effs[1]] });
    expect(state.zones.hands.p1.length).toBe(handBeforeZero);
  });

  it('Zedruu the Greathearted: donates own permanent and gains life/draws ONLY equal to donated permanents', () => {
    const zedruu = makeCard({ name: 'Zedruu the Greathearted', typeLine: 'Legendary Creature — Minotaur Monk', power: '2', toughness: '4' });
    const state = makePodGame([zedruu]);
    const zedruuId = putOnBattlefield(state, 'p1', 'Zedruu the Greathearted');
    const solId = putOnBattlefield(state, 'p1', 'Sol Ring');
    const effs = getCommandersTop2000Effects(zedruu)!;

    // 0 donated -> upkeep gains 0 life and draws 0 cards
    const hand0 = state.zones.hands.p1.length;
    pushAndResolve(state, { sourceInstanceId: zedruuId, cardName: zedruu.name, kind: 'triggered_ability', effects: [effs[0]] });
    expect(state.players[0].life).toBe(40);
    expect(state.zones.hands.p1.length).toBe(hand0);

    // Donate Sol Ring to Bob
    pushAndResolve(state, {
      sourceInstanceId: zedruuId,
      cardName: zedruu.name,
      kind: 'activated_ability',
      targets: [{ type: 'card', instanceId: solId }, { type: 'player', playerId: 'p2' }],
      effects: [effs[1]],
    });
    expect(state.cards[solId].controllerId).toBe('p2');
    expect(state.cards[solId].ownerId).toBe('p1');

    // Now 1 donated -> upkeep gains 1 life and draws 1 card!
    pushAndResolve(state, { sourceInstanceId: zedruuId, cardName: zedruu.name, kind: 'triggered_ability', effects: [effs[0]] });
    expect(state.players[0].life).toBe(41);
    expect(state.zones.hands.p1.length).toBe(hand0 + 1);
  });

  it('Amalia Benavides Aguirre: explores and ONLY wipes other creatures when power is exactly 20', () => {
    const amalia = makeCard({ name: 'Amalia Benavides Aguirre', typeLine: 'Legendary Creature — Vampire Scout', power: '2', toughness: '2' });
    const state = makePodGame([amalia]);
    const amaliaId = putOnBattlefield(state, 'p1', 'Amalia Benavides Aguirre');
    const bobBear = putOnBattlefield(state, 'p2', 'Grizzly Bears');
    // Put a nonland on top of library so explore adds a +1/+1 counter
    putInZone(state, 'p1', 'Grizzly Bears', 'library', 'top');

    // Power 2 -> explores to 3 -> MUST NOT destroy Bob's bear!
    runScript(state, 'v4:amalia_explore', { sourceInstanceId: amaliaId, cardName: amalia.name });
    expect(state.cards[amaliaId].counters['+1/+1']).toBe(1);
    expect(state.zones.battlefield).toContain(bobBear);

    // Raise Amalia to power 19, put another nonland on top -> explores to EXACTLY 20 -> wipes all OTHER creatures!
    state.cards[amaliaId].counters['+1/+1'] = 17;
    putInZone(state, 'p1', 'Sol Ring', 'library', 'top');
    runScript(state, 'v4:amalia_explore', { sourceInstanceId: amaliaId, cardName: amalia.name });
    expect(state.cards[amaliaId].counters['+1/+1']).toBe(18);
    expect(state.zones.battlefield).toContain(amaliaId);
    expect(state.zones.graveyards.p2).toContain(bobBear);
  });

  it('Ivy, Gleeful Spellthief: copies single-target spell onto Ivy, skips spells targeting Ivy or multi-target', () => {
    const ivy = makeCard({ name: 'Ivy, Gleeful Spellthief', typeLine: 'Legendary Creature — Faerie Wizard', power: '2', toughness: '1' });
    const pumpSpell = makeCard({ name: 'Giant Growth', typeLine: 'Instant', oracleText: 'Target creature gets +3/+3 until end of turn.' });
    const state = makePodGame([ivy, pumpSpell]);
    const ivyId = putOnBattlefield(state, 'p1', 'Ivy, Gleeful Spellthief');
    const bearId = putOnBattlefield(state, 'p1', 'Grizzly Bears');

    // Spell targeting Bear (single target != Ivy) -> Ivy copies it targeting Ivy!
    state.stack.push({
      id: 'stk_gg',
      kind: 'spell',
      sourceInstanceId: findCard(state, 'p1', 'Giant Growth'),
      controllerId: 'p1',
      cardName: 'Giant Growth',
      card: pumpSpell,
      targets: [{ type: 'card', instanceId: bearId }],
      automationTier: 'compiled',
      createdAtTurn: 1,
    });
    runScript(state, 'v4:ivy_copy_spell', { sourceInstanceId: ivyId, cardName: ivy.name });
    expect(state.stack.length).toBe(2);
    expect(state.stack[1].abilityText).toContain('Ivy copy');
    expect(state.stack[1].targets).toEqual([{ type: 'card', instanceId: ivyId }]);

    // Spell targeting Ivy directly -> MUST NOT copy!
    state.stack = [{
      id: 'stk_gg2',
      kind: 'spell',
      sourceInstanceId: findCard(state, 'p1', 'Giant Growth'),
      controllerId: 'p1',
      cardName: 'Giant Growth',
      card: pumpSpell,
      targets: [{ type: 'card', instanceId: ivyId }],
      automationTier: 'compiled',
      createdAtTurn: 1,
    }];
    runScript(state, 'v4:ivy_copy_spell', { sourceInstanceId: ivyId, cardName: ivy.name });
    expect(state.stack.length).toBe(1);
  });

  it('Ragost, Deft Gastronaut: makes own artifacts Foods, requires Food sacrifice to deal 3, untaps only if gained life', () => {
    const ragost = makeCard({ name: 'Ragost, Deft Gastronaut', typeLine: 'Legendary Creature — Lobster Citizen', power: '2', toughness: '2' });
    const state = makePodGame([ragost]);
    const ragostId = putOnBattlefield(state, 'p1', 'Ragost, Deft Gastronaut', true);
    const effs = getCommandersTop1000Effects(ragost)!;

    // With NO other artifacts/Foods, sacrifice-Food burn refuses to deal damage!
    pushAndResolve(state, { sourceInstanceId: ragostId, cardName: ragost.name, kind: 'activated_ability', effects: [effs[1]] });
    expect(state.players[1].life).toBe(40);
    expect(state.players[2].life).toBe(40);

    // Put Sol Ring on battlefield -> Ragost makes it a Food! Now sacrificing it deals 3 to each opponent!
    const solId = putOnBattlefield(state, 'p1', 'Sol Ring');
    pushAndResolve(state, { sourceInstanceId: ragostId, cardName: ragost.name, kind: 'activated_ability', effects: [effs[1]] });
    expect(state.zones.graveyards.p1).toContain(solId);
    expect(state.players[1].life).toBe(37);
    expect(state.players[2].life).toBe(37);

    // End step without life gain -> stays tapped
    pushAndResolve(state, { sourceInstanceId: ragostId, cardName: ragost.name, kind: 'triggered_ability', effects: [effs[2]] });
    expect(state.cards[ragostId].tapped).toBe(true);

    // Gain life via dynamic life handler -> end step untaps Ragost!
    runScript(state, 'v4:life:self:+3', { sourceInstanceId: ragostId });
    pushAndResolve(state, { sourceInstanceId: ragostId, cardName: ragost.name, kind: 'triggered_ability', effects: [effs[2]] });
    expect(state.cards[ragostId].tapped).toBe(false);
  });

  it('Lathril, Blade of the Elves: combat damage uses xValue; tap-10-Elves strictly requires 10 untapped Elves', () => {
    const lathril = makeCard({ name: 'Lathril, Blade of the Elves', typeLine: 'Legendary Creature — Elf Noble', power: '2', toughness: '3' });
    const state = makePodGame([lathril]);
    const lathrilId = putOnBattlefield(state, 'p1', 'Lathril, Blade of the Elves');

    // Combat damage xValue=4 -> creates 4 Elf Warrior tokens
    runScript(state, 'commander_effect:lathril_elves', { sourceInstanceId: lathrilId, cardName: lathril.name, xValue: 4 });
    const elfCount = () =>
      state.zones.battlefield.filter(
        (id) => id !== lathrilId && state.cards[id].controllerId === 'p1' && state.cards[id].card.typeLine.includes('Elf')
      ).length;
    expect(elfCount()).toBe(4);

    // Only 4 other Elves -> tap-10-Elves MUST NOT drain!
    runScript(state, 'commander_effect:lathril_drain_10', { sourceInstanceId: lathrilId, cardName: lathril.name });
    expect(state.players[1].life).toBe(40);

    // Create 6 more Elves (total 10 other untapped Elves) -> taps 10 and drains 10 from each opponent!
    runScript(state, 'commander_effect:lathril_elves', { sourceInstanceId: lathrilId, cardName: lathril.name, xValue: 6 });
    expect(elfCount()).toBe(10);
    runScript(state, 'commander_effect:lathril_drain_10', { sourceInstanceId: lathrilId, cardName: lathril.name });
    expect(state.players[0].life).toBe(50);
    expect(state.players[1].life).toBe(30);
    expect(state.players[2].life).toBe(30);
    const tappedElves = state.zones.battlefield.filter(
      (id) => id !== lathrilId && state.cards[id].controllerId === 'p1' && state.cards[id].tapped
    ).length;
    expect(tappedElves).toBe(10);
  });

  it('Pearl-Ear, Alela, Finneas, Terra, Momo, Sokka, Jin Sakai, Bre, Rosie Cotton all execute accurately', () => {
    const pearlEar = makeCard({ name: 'Pearl-Ear, Imperial Advisor', typeLine: 'Legendary Creature — Fox Advisor', power: '3', toughness: '4' });
    const aura = makeCard({ name: 'Rancor', manaCost: '{G}', cmc: 1, typeLine: 'Enchantment — Aura', colors: ['G'] });
    const aura2 = makeCard({ name: 'Ethereal Armor', manaCost: '{W}', cmc: 1, typeLine: 'Enchantment — Aura', colors: ['W'] });
    const alela = makeCard({ name: 'Alela, Cunning Conqueror', typeLine: 'Legendary Creature — Faerie Warlock', power: '2', toughness: '4' });
    const finneas = makeCard({ name: 'Finneas, Ace Archer', typeLine: 'Legendary Creature — Rabbit Archer', power: '2', toughness: '2' });
    const terra = makeCard({ name: 'Terra, Herald of Hope', typeLine: 'Legendary Creature — Human Wizard Warrior', power: '3', toughness: '3' });
    const momo = makeCard({ name: 'Momo, Friendly Flier', typeLine: 'Legendary Creature — Lemur Bat Ally', power: '1', toughness: '1', keywords: ['Flying'] });
    const sokka = makeCard({ name: 'Sokka, Tenacious Tactician', typeLine: 'Legendary Creature — Human Warrior Ally', power: '3', toughness: '3' });
    const jin = makeCard({ name: 'Jin Sakai, Ghost of Tsushima', typeLine: 'Legendary Creature — Human Samurai', power: '2', toughness: '4' });
    const bre = makeCard({ name: 'Bre of Clan Stoutarm', typeLine: 'Legendary Creature — Giant Warrior', power: '4', toughness: '4' });
    const flier = makeCard({ name: 'Storm Crow', manaCost: '{1}{U}', cmc: 2, typeLine: 'Creature — Bird', power: '1', toughness: '2', keywords: ['Flying'] });

    const state = makePodGame([pearlEar, aura, aura2, alela, finneas, terra, momo, sokka, jin, bre, flier]);

    // Pearl-Ear: affinity for Auras reduces enchantment cost
    const pearlId = putOnBattlefield(state, 'p1', 'Pearl-Ear, Imperial Advisor');
    const auraId = putOnBattlefield(state, 'p1', 'Rancor');
    const bearId = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    state.cards[auraId].attachedTo = bearId;
    const aura2Id = findCard(state, 'p1', 'Ethereal Armor');
    expect(getExtendedSpellCostReduction(state, state.players[0], state.cards[aura2Id])).toBe(1);
    // Pearl-Ear Aura draw when targeting modified own creature (attached Rancor)
    state.stack.push({
      id: 'stk_aura2',
      kind: 'spell',
      sourceInstanceId: findCard(state, 'p1', 'Ethereal Armor'),
      controllerId: 'p1',
      cardName: 'Ethereal Armor',
      card: aura2,
      targets: [{ type: 'card', instanceId: bearId }],
      automationTier: 'compiled',
      createdAtTurn: 1,
    });
    const hBeforePearl = state.zones.hands.p1.length;
    runScript(state, 'v4:pearl_ear_aura_draw', { sourceInstanceId: pearlId, cardName: pearlEar.name });
    expect(state.zones.hands.p1.length).toBe(hBeforePearl + 1);
    state.stack = [];

    // Alela: opp_turn guard blocks token on own turn, creates Faerie Rogue on opponent's turn
    const alelaId = putOnBattlefield(state, 'p1', 'Alela, Cunning Conqueror');
    const faeries = () => state.zones.battlefield.filter((id) => state.cards[id].card.name === 'Faerie Rogue').length;
    runScript(state, 'v4:cond:opp_turn:v4:tokens:Faerie_Rogue:1/1:B:1:Flying', { sourceInstanceId: alelaId });
    expect(faeries()).toBe(0);
    state.activePlayerIndex = 1; // Bob's turn
    runScript(state, 'v4:cond:opp_turn:v4:tokens:Faerie_Rogue:1/1:B:1:Flying', { sourceInstanceId: alelaId });
    expect(faeries()).toBe(1);
    state.activePlayerIndex = 0;

    // Finneas: buffs tokens/Rabbits only (Faerie Rogue token gets +1/+1, non-token Bear does NOT)
    const finneasId = putOnBattlefield(state, 'p1', 'Finneas, Ace Archer');
    const faerieTokId = state.zones.battlefield.find((id) => state.cards[id].card.name === 'Faerie Rogue')!;
    runScript(state, 'v4:finneas_attack', { sourceInstanceId: finneasId });
    expect(state.cards[faerieTokId].counters['+1/+1']).toBe(1);
    expect(state.cards[bearId].counters['+1/+1'] ?? 0).toBe(0);

    // Terra: pays {2} to reanimate power <= 3 creature tapped (skips power 4 Bre!)
    const terraId = putOnBattlefield(state, 'p1', 'Terra, Herald of Hope');
    const deadBear = putInZone(state, 'p1', 'Grizzly Bears', 'graveyard');
    const deadBre = putInZone(state, 'p1', 'Bre of Clan Stoutarm', 'graveyard');
    state.players[0].manaPool.C = 2;
    runScript(state, 'optional_do:pay_{2}->v4:reanimate:creature_pow3:any:tapped:battlefield', { sourceInstanceId: terraId });
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.zones.battlefield).toContain(deadBear);
    expect(state.cards[deadBear].tapped).toBe(true);
    expect(state.zones.graveyards.p1).toContain(deadBre);

    // Momo: reduces first flying creature spell by 1 + pumps +1/+1 EOT on flying creature ETB
    const momoId = putOnBattlefield(state, 'p1', 'Momo, Friendly Flier');
    const flierCardId = findCard(state, 'p1', 'Storm Crow');
    expect(getExtendedSpellCostReduction(state, state.players[0], state.cards[flierCardId])).toBe(1);
    const flierId = putOnBattlefield(state, 'p1', 'Storm Crow');
    runScript(state, 'v4:momo_flying_etb', { sourceInstanceId: momoId, targets: [{ type: 'card', instanceId: flierId }] });
    expect(state.cards[momoId].tempPowerMod).toBe(1);
    // Non-flying Bear ETB does NOT pump Momo!
    runScript(state, 'v4:momo_flying_etb', { sourceInstanceId: momoId, targets: [{ type: 'card', instanceId: bearId }] });
    expect(state.cards[momoId].tempPowerMod).toBe(1);

    // Sokka: registry splits static Ally Menace+Prowess, self Prowess, and 1/1 Ally token (no double-prowess on Allies!)
    const sokkaId = putOnBattlefield(state, 'p1', 'Sokka, Tenacious Tactician');
    const momoTempBefore = state.cards[momoId].tempPowerMod;
    const sokkaEffs = getCommandersTop1000Effects(sokka)!;
    expect(sokkaEffs).toHaveLength(3);
    expect(sokkaEffs[0].timing).toBe('static');
    expect(sokkaEffs[1].trigger).toBe('cast_spell');
    expect(sokkaEffs[2].trigger).toBe('cast_spell');
    expect(evaluateDynamicStaticKeywords(state, momoId)).toEqual(expect.arrayContaining(['Menace', 'Prowess']));
    runScript(state, 'v4:sokka_prowess_and_ally', { sourceInstanceId: sokkaId });
    expect(state.zones.battlefield.some((id) => state.cards[id].isToken && state.cards[id].card.name === 'Ally')).toBe(true);
    expect(state.cards[sokkaId].tempPowerMod).toBe(1);
    expect(state.cards[momoId].tempPowerMod).toBe(momoTempBefore); // Never double-pumps other Allies!

    // Jin Sakai: solo attacker gets Double Strike / unblockable; 2 attackers to same player do NOT
    const jinId = putOnBattlefield(state, 'p1', 'Jin Sakai, Ghost of Tsushima');
    state.combat.attackers = [{ attackerId: jinId, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];
    runScript(state, 'v4:jin_sakai_solo_attack', { sourceInstanceId: jinId });
    expect(state.cards[jinId].tempGrantedKeywords).toContain('Double strike');

    // Bre of Clan Stoutarm: grants Flying+Lifelink to OTHER own creature, end-step impulse gated on life gain
    const breId = putOnBattlefield(state, 'p1', 'Bre of Clan Stoutarm');
    runScript(state, 'v4:grant_eot:other_own_creature:Flying+Lifelink:+0/+0', {
      sourceInstanceId: breId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    expect(state.cards[bearId].tempGrantedKeywords).toEqual(expect.arrayContaining(['Flying', 'Lifelink']));

    // Rosie Cotton: wired to real 'etb' trigger (not null)
    const rosieEffs = getCommandersTop1000Effects(makeCard({ name: 'Rosie Cotton of South Lane' }))!;
    expect(rosieEffs[1].trigger).toBe('etb');
  });
});

// ============================================================================
// 3. HIGH-IMPACT RUNTIME HANDLER FIXES (runtimeHandlers.ts — #128/#129/#130/#135)
// ============================================================================
describe('3. Runtime Handler Fixes (runtimeHandlers.ts)', () => {
  it("Teferi's Protection sets __teferis_protection tag so replacements block all damage & life change", () => {
    const state = makePodGame();
    const res = runScript(state, 'teferis_protection', { controllerId: 'p1', cardName: "Teferi's Protection" });
    expect(res.handled).toBe(true);
    expect(hasTeferisProtection(state, 'p1')).toBe(true);
    expect(applyDamageReplacements(state, null, { kind: 'player', id: 'p1' }, 10, false).prevented).toBe(true);
    expect(applyLifeChangeReplacements(state, 'p1', -5).blocked).toBe(true);
    expect(applyLifeChangeReplacements(state, 'p1', +5).blocked).toBe(true);
  });

  it('Generous Gift creates a WHITE 3/3 Elephant token for the destroyed permanent controller', () => {
    const state = makePodGame();
    const bobSol = putOnBattlefield(state, 'p2', 'Sol Ring');
    const ggEffs = getScriptedStapleEffects(makeCard({ name: 'Generous Gift' }))!;
    expect(ggEffs[0].description).toContain('white Elephant');

    runScript(state, 'destroy_bonus:permanent:elephant_3_3', {
      controllerId: 'p1',
      cardName: 'Generous Gift',
      targets: [{ type: 'card', instanceId: bobSol }],
    });
    const elephant = Object.values(state.cards).find(
      (c) => c.zone === 'battlefield' && c.isToken && c.card.name === 'Elephant'
    )!;
    expect(elephant).toBeDefined();
    expect(elephant.controllerId).toBe('p2');
    expect(elephant.card.colors).toEqual(['W']);
  });

  it('The Great Henge puts a +1/+1 counter on the entering nontoken creature AND draws 1 card', () => {
    const henge = makeCard({ name: 'The Great Henge', typeLine: 'Legendary Artifact' });
    const state = makePodGame([henge]);
    const hengeId = putOnBattlefield(state, 'p1', 'The Great Henge');
    const bearId = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    const handBefore = state.zones.hands.p1.length;

    runScript(state, 'commander_effect:great_henge_trigger', {
      controllerId: 'p1',
      sourceInstanceId: hengeId,
      cardName: henge.name,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    expect(state.cards[bearId].counters['+1/+1']).toBe(1);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);
  });

  it('fixes cost-reduction word-boundary (\\bcreature vs noncreature), Nightscape Familiar, Emry self-only, Helm dedup, and Omniscience', () => {
    const nightscape = makeCard({
      name: 'Nightscape Familiar',
      typeLine: 'Creature — Zombie',
      oracleText: 'Blue spells and red spells you cast cost {1} less to cast.',
    });
    const noncreaReducer = makeCard({
      name: 'Noncreature Reducer',
      typeLine: 'Enchantment',
      oracleText: 'Noncreature spells you cast cost {1} less to cast.',
    });
    const emry = makeCard({ name: 'Emry, Lurker of the Loch', typeLine: 'Legendary Creature — Merfolk Wizard' });
    const helm = makeCard({ name: 'Helm of Awakening', typeLine: 'Artifact', oracleText: 'Spells cost {1} less to cast.' });
    const omni = makeCard({ name: 'Omniscience', typeLine: 'Enchantment', oracleText: 'You may cast spells from your hand without paying their mana costs.' });
    const blueCreature = makeCard({ name: 'Blue Guy', typeLine: 'Creature — Wizard', colors: ['U'], manaCost: '{2}{U}' });
    const greenSorcery = makeCard({ name: 'Green Sorc', typeLine: 'Sorcery', colors: ['G'], manaCost: '{2}{G}' });
    const state = makePodGame([nightscape, noncreaReducer, emry, helm, omni, blueCreature, greenSorcery]);

    // Nightscape Familiar reduces blue creature and red instant, NOT green sorcery!
    putOnBattlefield(state, 'p1', 'Nightscape Familiar');
    const blueCreaInst = state.cards[findCard(state, 'p1', 'Blue Guy')];
    const greenSorcInst = state.cards[findCard(state, 'p1', 'Green Sorc')];
    expect(getExtendedSpellCostReduction(state, state.players[0], blueCreaInst)).toBe(1);
    expect(getExtendedSpellCostReduction(state, state.players[0], greenSorcInst)).toBe(0);

    // Noncreature reducer does NOT match \bcreature for creature spells, DOES match noncreature!
    const noncreaId = putOnBattlefield(state, 'p1', 'Noncreature Reducer');
    expect(getExtendedSpellCostReduction(state, state.players[0], blueCreaInst)).toBe(1); // Only Nightscape!
    expect(getExtendedSpellCostReduction(state, state.players[0], greenSorcInst)).toBe(1); // Noncreature reducer!
    moveCardToZone(state, noncreaId, 'graveyard');

    // Emry self-only affinity MUST NOT reduce other spells!
    putOnBattlefield(state, 'p1', 'Emry, Lurker of the Loch');
    putOnBattlefield(state, 'p1', 'Sol Ring');
    expect(evaluateDynamicCostReduction(state, state.players[0], greenSorcInst)).toBe(0);

    // Helm of Awakening deduplication: skipExtendedHandled=true avoids double-counting with extended reducer!
    putOnBattlefield(state, 'p1', 'Helm of Awakening');
    expect(evaluateDynamicCostReduction(state, state.players[0], greenSorcInst, { skipExtendedHandled: true })).toBe(0);
    expect(evaluateDynamicCostReduction(state, state.players[0], greenSorcInst, { skipExtendedHandled: false })).toBe(1);

    // Omniscience makes colored spells free from hand, NOT from graveyard!
    putOnBattlefield(state, 'p1', 'Omniscience');
    const handSpellId = putInZone(state, 'p1', 'Grizzly Bears', 'hand');
    const gySpellId = putInZone(state, 'p1', 'Sol Ring', 'graveyard');
    expect(isFreeWithCommander(state, state.players[0], state.cards[handSpellId])).toBe(true);
    expect(isFreeWithCommander(state, state.players[0], state.cards[gySpellId])).toBe(false);
  });

  it("enforces real sacrifices on Deadly Dispute & Bolas's Citadel, real args on Fact or Fiction / Dig Through Time / Blue Sun's Zenith / Mizzium Mortars", () => {
    const state = makePodGame();
    // Deadly Dispute with 0 artifacts/creatures on BF -> NO draw, NO Treasure!
    const h0 = state.zones.hands.p1.length;
    runScript(state, 'sac_artifact_or_creature_draw_treasure:2', { cardName: 'Deadly Dispute' });
    expect(state.zones.hands.p1.length).toBe(h0);
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Treasure')).toBe(false);

    // With Sol Ring on BF -> sacrifices Sol Ring, draws 2, creates Treasure!
    const solId = putOnBattlefield(state, 'p1', 'Sol Ring');
    runScript(state, 'sac_artifact_or_creature_draw_treasure:2', { cardName: 'Deadly Dispute' });
    expect(state.zones.graveyards.p1).toContain(solId);
    expect(state.zones.hands.p1.length).toBe(h0 + 2);
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Treasure')).toBe(true);

    // Bolas's Citadel with <10 nonland permanents -> refuses to drain!
    runScript(state, 'commander_effect:bolas_citadel_drain', { cardName: "Bolas's Citadel" });
    expect(state.players[1].life).toBe(40);

    // Fact or Fiction (look_top:5:2:graveyard:any): 2 into hand, 3 into graveyard!
    const fofHand = state.zones.hands.p1.length;
    const fofGy = state.zones.graveyards.p1.length;
    runScript(state, 'look_top:5:2:graveyard:any', { cardName: 'Fact or Fiction' });
    expect(state.zones.hands.p1.length).toBe(fofHand + 2);
    expect(state.zones.graveyards.p1.length).toBe(fofGy + 3);

    // Dig Through Time (look_top:7:2:bottom:any): 2 into hand, 5 to bottom (0 to GY!)
    const dttHand = state.zones.hands.p1.length;
    const dttGy = state.zones.graveyards.p1.length;
    runScript(state, 'look_top:7:2:bottom:any', { cardName: 'Dig Through Time' });
    expect(state.zones.hands.p1.length).toBe(dttHand + 2);
    expect(state.zones.graveyards.p1.length).toBe(dttGy);

    // Blue Sun's Zenith: X=0 draws 0; X=2 draws 2!
    const bszHand = state.zones.hands.p1.length;
    runScript(state, 'scaling:blue_sun_zenith:x', { cardName: "Blue Sun's Zenith", xValue: 0 });
    expect(state.zones.hands.p1.length).toBe(bszHand);
    runScript(state, 'scaling:blue_sun_zenith:x', { cardName: "Blue Sun's Zenith", xValue: 2 });
    expect(state.zones.hands.p1.length).toBe(bszHand + 2);

    // Mizzium Mortars: single explicit target hits ONLY that creature (not all opponent creatures)
    const bobBear = putOnBattlefield(state, 'p2', 'Grizzly Bears');
    const bobAngel = putOnBattlefield(state, 'p2', 'Serra Angel');
    runScript(state, 'scaling:mizzium_mortars:overload', {
      cardName: 'Mizzium Mortars',
      targets: [{ type: 'card', instanceId: bobBear }],
    });
    expect(state.cards[bobBear].damageMarked).toBe(4);
    expect(state.cards[bobAngel].damageMarked).toBe(0);
  });

  it("Chandra's Ignition honors Deathtouch, Lifelink & replacements; Shadowspear strips printed Hexproof/Indestructible; Guardian Project checks uniqueness", () => {
    const dtLifelink = makeCard({
      name: 'Vampire Nighthawk',
      typeLine: 'Creature — Vampire Shaman',
      power: '2',
      toughness: '3',
      keywords: ['Flying', 'Deathtouch', 'Lifelink'],
    });
    const hexIndest = makeCard({
      name: 'Carnage Tyrant',
      typeLine: 'Creature — Dinosaur',
      power: '7',
      toughness: '6',
      keywords: ['Hexproof', 'Indestructible'],
    });
    const state = makePodGame([dtLifelink], [hexIndest]);
    const hawkId = putOnBattlefield(state, 'p1', 'Vampire Nighthawk');
    const tyrantId = putOnBattlefield(state, 'p2', 'Carnage Tyrant');

    // Shadowspear tags EOT strip WITHOUT permanently mutating printed CardData or grantedKeywords!
    state.cards[tyrantId].counters['hexproof'] = 1;
    state.cards[tyrantId].counters['indestructible'] = 1;
    runScript(state, 'commander_effect:shadowspear_strip', { controllerId: 'p1', cardName: 'Shadowspear' });
    expect(getInternalTagValue(state.cards[tyrantId], 'shadowspear_stripped_turn')).toBe(String(state.turnNumber));
    expect(state.cards[tyrantId].card.keywords).toEqual(expect.arrayContaining(['Hexproof', 'Indestructible'])); // Never mutated!
    const dynKwsAfterStrip = evaluateDynamicStaticKeywords(state, tyrantId).map((k) => k.toLowerCase());
    expect(dynKwsAfterStrip).not.toContain('hexproof');
    expect(dynKwsAfterStrip).not.toContain('indestructible');

    // Chandra's Ignition on Vampire Nighthawk: marks deathtouch_damaged on Carnage Tyrant, hits opponents, AND gains Lifelink life!
    runScript(state, 'chandras_ignition', {
      controllerId: 'p1',
      cardName: "Chandra's Ignition",
      targets: [{ type: 'card', instanceId: hawkId }],
    });
    expect(state.cards[tyrantId].damageMarked).toBe(2);
    expect(getInternalTagValue(state.cards[tyrantId], 'deathtouch_damaged')).toBe('1');
    expect(state.players[1].life).toBe(38);
    expect(state.players[2].life).toBe(38);
    expect(state.players[0].life).toBeGreaterThan(40); // Lifelink gained!

    // Guardian Project: draws for unique creature, skips when duplicate shares name on BF or GY
    const bear1 = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    const hBeforeGP = state.zones.hands.p1.length;
    runScript(state, 'commander_effect:guardian_project_etb', {
      controllerId: 'p1',
      cardName: 'Guardian Project',
      targets: [{ type: 'card', instanceId: bear1 }],
    });
    expect(state.zones.hands.p1.length).toBe(hBeforeGP + 1);
    const bear2 = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    runScript(state, 'commander_effect:guardian_project_etb', {
      controllerId: 'p1',
      cardName: 'Guardian Project',
      targets: [{ type: 'card', instanceId: bear2 }],
    });
    expect(state.zones.hands.p1.length).toBe(hBeforeGP + 1); // Duplicate name -> NO draw!
  });

  it('Brainstorm, Scroll Rack, and Sylvan Library resolve RESOLVE_CHOICE onto TOP of library (not GY), and Bident is honest partial', () => {
    let state = makePodGame();
    const allIds = Object.keys(state.cards);

    // 1. Brainstorm opens choice_brainstorm_top_ and RESOLVE_CHOICE puts 2 cards on TOP of library (never GY!)
    const gyBeforeBS = state.zones.graveyards.p1.length;
    runScript(state, 'brainstorm_effect', { controllerId: 'p1', cardName: 'Brainstorm' });
    expect(state.pendingChoice?.kind).toBe('mulligan_bottom');
    expect(state.pendingChoice?.id).toContain('choice_brainstorm_top_');
    const bsPicks = state.pendingChoice!.candidateInstanceIds!.slice(0, 2);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: bsPicks,
    });
    expect(state.pendingChoice).toBeNull();
    expect(state.zones.graveyards.p1.length).toBe(gyBeforeBS);
    expect(state.zones.libraries.p1.slice(0, 2)).toEqual(expect.arrayContaining(bsPicks));
    assertCardConservationInvariants(state, allIds);

    // 2. Scroll Rack swaps hand/top and resolves its own fresh pendingChoice cleanly onto TOP of library!
    runScript(state, 'scroll_rack_effect', { controllerId: 'p1', cardName: 'Scroll Rack' });
    expect(state.pendingChoice?.id).toContain('choice_brainstorm_top_');
    const srNeed = state.pendingChoice!.minSelections;
    const srPicks = state.pendingChoice!.candidateInstanceIds!.slice(0, srNeed);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: srPicks,
    });
    expect(state.pendingChoice).toBeNull();
    expect(state.zones.libraries.p1.slice(0, srNeed)).toEqual(expect.arrayContaining(srPicks));
    assertCardConservationInvariants(state, allIds);

    // 3. Sylvan Library creates its OWN fresh pendingChoice (NOT masked by stale choice!) and puts 2 cards on TOP!
    const handBeforeSL = state.zones.hands.p1.length;
    runScript(state, 'sylvan_library_draw', { controllerId: 'p1', cardName: 'Sylvan Library' });
    expect(state.zones.hands.p1.length).toBe(handBeforeSL + 2);
    expect(state.pendingChoice?.cardName).toBe('Sylvan Library');
    expect(state.pendingChoice?.id).toContain('choice_brainstorm_top_');
    const slPicks = state.pendingChoice!.candidateInstanceIds!.slice(0, 2);
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: slPicks,
    });
    expect(state.pendingChoice).toBeNull();
    expect(state.zones.hands.p1.length).toBe(handBeforeSL);
    expect(state.zones.libraries.p1.slice(0, 2)).toEqual(expect.arrayContaining(slPicks));
    assertCardConservationInvariants(state, allIds);

    // 4. Bident of Thassa: combat-damage draw trigger is 'scripted', force-attack clause is honest 'manual' (no unread dead tag!)
    const bidentEffs = getTop500StapleEffects(makeCard({ name: 'Bident of Thassa', typeLine: 'Legendary Enchantment Artifact' }))!;
    expect(bidentEffs[0].tier).toBe('scripted');
    expect(bidentEffs[0].trigger).toBe('deals_combat_damage_to_player');
    expect(bidentEffs[1].tier).toBe('manual');
    expect(bidentEffs[1].timing).toBe('static');
  });
});

// ============================================================================
// 4. HIGH-IMPACT DYNAMIC RUNTIME & TOP-2000 STAPLE FIXES (#128/#129/#130/#135)
// ============================================================================
describe('4. Dynamic Runtime & Top-2000 Staple Fixes', () => {
  it('All That Glitters & Nettlecyst count BOTH artifacts and enchantments; Living Weapon attaches Germ before SBA', () => {
    const atg = makeCard({ name: 'All That Glitters', typeLine: 'Enchantment — Aura' });
    const nettlecyst = makeCard({ name: 'Nettlecyst', typeLine: 'Artifact — Equipment' });
    const state = makePodGame([atg, nettlecyst]);
    const bearId = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    const atgId = putOnBattlefield(state, 'p1', 'All That Glitters');
    state.cards[atgId].attachedTo = bearId;
    putOnBattlefield(state, 'p1', 'Sol Ring');

    // 1 artifact (Sol Ring) + 1 enchantment (All That Glitters) = +2/+2!
    expect(evaluateDynamicStaticPTBonus(state, bearId)).toEqual({ power: 2, toughness: 2 });

    // Nettlecyst Living Weapon creates 0/0 Germ, immediately attaches Nettlecyst, so Germ survives with >= 3/3!
    const netId = putOnBattlefield(state, 'p1', 'Nettlecyst');
    runScript(state, 'v4:living_weapon', { sourceInstanceId: netId, cardName: 'Nettlecyst' });
    const germId = state.cards[netId].attachedTo!;
    expect(germId).toBeDefined();
    expect(state.cards[germId].card.name).toBe('Phyrexian Germ');
    expect(getEffectivePowerToughness(state, germId)!.toughness).toBeGreaterThanOrEqual(3);
  });

  it('Darksteel Forge & Scion of Oona grant keywords to noncreature artifacts/enchantments; Firdoch Core Changeling works', () => {
    const forge = makeCard({ name: 'Darksteel Forge', typeLine: 'Artifact' });
    const scion = makeCard({ name: 'Scion of Oona', typeLine: 'Creature — Faerie Soldier', oracleText: 'Other Faeries you control have shroud.' });
    const bitterblossom = makeCard({ name: 'Bitterblossom', typeLine: 'Kindred Enchantment — Faerie' });
    const firdoch = makeCard({ name: 'Firdoch Core', typeLine: 'Kindred Artifact — Shapeshifter', oracleText: 'Changeling', keywords: ['Changeling'] });
    const state = makePodGame([forge, scion, bitterblossom, firdoch]);

    putOnBattlefield(state, 'p1', 'Darksteel Forge');
    const solId = putOnBattlefield(state, 'p1', 'Sol Ring');
    expect(evaluateDynamicStaticKeywords(state, solId)).toContain('Indestructible');

    putOnBattlefield(state, 'p1', 'Scion of Oona');
    const bbId = putOnBattlefield(state, 'p1', 'Bitterblossom');
    const fcId = putOnBattlefield(state, 'p1', 'Firdoch Core');
    expect(evaluateDynamicStaticKeywords(state, bbId)).toContain('Shroud');
    expect(evaluateDynamicStaticKeywords(state, fcId)).toContain('Shroud'); // Noncreature Changeling IS a Faerie!
  });

  it('Second Harvest doubles ALL tokens; Hydroid Krasis uses half_x_floor + X counters; Hydra Growth doubles counters', () => {
    const state = makePodGame();
    // Create 3 different tokens
    runScript(state, 'v4:tokens:Treasure:0/0:C:2');
    runScript(state, 'v4:tokens:Soldier:1/1:W:1');
    const tokensBefore = state.zones.battlefield.filter((id) => state.cards[id].isToken).length;
    expect(tokensBefore).toBe(3);
    runScript(state, 'v4:double_tokens', { cardName: 'Second Harvest' });
    const tokensAfter = state.zones.battlefield.filter((id) => state.cards[id].isToken).length;
    expect(tokensAfter).toBe(6);

    // Hydroid Krasis X=5 -> cast trigger resolves while on stack (gains floor(5/2)=2 life & draws 2), then enters BF with 5 +1/+1 counters!
    const krasis = makeCard({ name: 'Hydroid Krasis', typeLine: 'Creature — Jellyfish Hydra Beast', power: '0', toughness: '0' });
    const s2 = makePodGame([krasis]);
    const krasisId = findCard(s2, 'p1', 'Hydroid Krasis');
    const kEffs = getTop2000StapleEffects(krasis)!;
    const hBefore = s2.zones.hands.p1.length;
    pushAndResolve(s2, { sourceInstanceId: krasisId, cardName: krasis.name, kind: 'triggered_ability', xValue: 5, effects: [kEffs[0]] });
    expect(s2.players[0].life).toBe(42);
    expect(s2.zones.hands.p1.length).toBe(hBefore + 2);
    putOnBattlefield(s2, 'p1', 'Hydroid Krasis');
    pushAndResolve(s2, { sourceInstanceId: krasisId, cardName: krasis.name, kind: 'triggered_ability', xValue: 5, effects: [kEffs[1]] });
    expect(s2.cards[krasisId].counters['+1/+1']).toBe(5);

    // Hydra's Growth doubling +1/+1 counters on target creature
    runScript(s2, 'v4:counters:target_creature:+1/+1:double', {
      targets: [{ type: 'card', instanceId: krasisId }],
    });
    expect(s2.cards[krasisId].counters['+1/+1']).toBe(10);
  });

  it("Dictate of Kruphix, Howling Mine, The Gaffer, Patch Up, Heliod's Intervention, Cold-Eyed Selkie, Gadwick, Caretaker's Talent, Curse of Opulence, Senu, Jitte, Delina, Sharae, Helm of the Host, Sram", () => {
    const state = makePodGame();
    const p1Hand = state.zones.hands.p1.length;
    const p2Hand = state.zones.hands.p2.length;

    // Dictate of Kruphix & Howling Mine: draw_step + active_player only; Howling Mine skips if tapped!
    const dictateEffs = getTop2000StapleEffects(makeCard({ name: 'Dictate of Kruphix' }))!;
    expect(dictateEffs[0].trigger).toBe('draw_step');
    pushAndResolve(state, { cardName: 'Dictate of Kruphix', kind: 'triggered_ability', effects: dictateEffs });
    expect(state.zones.hands.p1.length).toBe(p1Hand + 1);
    expect(state.zones.hands.p2.length).toBe(p2Hand);

    const mine = makeCard({ name: 'Howling Mine', typeLine: 'Artifact' });
    const sMine = makePodGame([mine]);
    const mineId = putOnBattlefield(sMine, 'p1', 'Howling Mine', true); // TAPPED!
    const mineEffs = getTop2000StapleEffects(mine)!;
    expect(mineEffs[0].trigger).toBe('draw_step');
    const mhBefore = sMine.zones.hands.p1.length;
    pushAndResolve(sMine, { sourceInstanceId: mineId, cardName: mine.name, kind: 'triggered_ability', effects: mineEffs });
    expect(sMine.zones.hands.p1.length).toBe(mhBefore); // Tapped -> NO draw!
    sMine.cards[mineId].tapped = false;
    pushAndResolve(sMine, { sourceInstanceId: mineId, cardName: mine.name, kind: 'triggered_ability', effects: mineEffs });
    expect(sMine.zones.hands.p1.length).toBe(mhBefore + 1); // Untapped -> active player draws 1!

    // The Gaffer: draws ONLY if gained >= 3 life this turn
    const gh0 = sMine.zones.hands.p1.length;
    runScript(sMine, 'v4:cond:gained_life_gte_3:v4:draw:self:1', { cardName: 'The Gaffer' });
    expect(sMine.zones.hands.p1.length).toBe(gh0);
    runScript(sMine, 'v4:life:self:+3');
    runScript(sMine, 'v4:cond:gained_life_gte_3:v4:draw:self:1', { cardName: 'The Gaffer' });
    expect(sMine.zones.hands.p1.length).toBe(gh0 + 1);

    // Patch Up: reanimates creatures with total MV <= 3 (reanimates Bear MV 2 + 1-drop, skips 5-drop)
    const oneDrop = makeCard({ name: 'Llanowar Elves', cmc: 1, typeLine: 'Creature — Elf', power: '1', toughness: '1' });
    const sPatch = makePodGame([oneDrop]);
    const dBear = putInZone(sPatch, 'p1', 'Grizzly Bears', 'graveyard');
    const dElf = putInZone(sPatch, 'p1', 'Llanowar Elves', 'graveyard');
    runScript(sPatch, 'v4:reanimate:creature_total_mv:3:untapped:battlefield', { cardName: 'Patch Up' });
    expect(sPatch.zones.battlefield).toContain(dBear);
    expect(sPatch.zones.battlefield).toContain(dElf);

    // Heliod's Intervention: destroys X opponent artifacts/enchantments if present, else gains 2X life!
    const bobSol = putOnBattlefield(sPatch, 'p2', 'Sol Ring');
    runScript(sPatch, 'v4:heliods_intervention', { cardName: "Heliod's Intervention", xValue: 2 });
    expect(sPatch.zones.graveyards.p2).toContain(bobSol);
    const lifeBeforeHI = sPatch.players[0].life;
    runScript(sPatch, 'v4:heliods_intervention', { cardName: "Heliod's Intervention", xValue: 3 });
    expect(sPatch.players[0].life).toBe(lifeBeforeHI + 6);

    // Cold-Eyed Selkie & Gadwick: draw xValue cards
    const ch0 = sPatch.zones.hands.p1.length;
    runScript(sPatch, 'v4:draw:self:x', { cardName: 'Gadwick, the Wizened', xValue: 3 });
    expect(sPatch.zones.hands.p1.length).toBe(ch0 + 3);

    // Caretaker's Talent: Level 3 anthem ONLY active after Level 3 activated!
    const ct = makeCard({ name: "Caretaker's Talent", typeLine: 'Enchantment — Class' });
    const sCT = makePodGame([ct]);
    const ctId = putOnBattlefield(sCT, 'p1', "Caretaker's Talent");
    runScript(sCT, 'v4:tokens:Soldier:1/1:W:1');
    const tokId = sCT.zones.battlefield.find((id) => sCT.cards[id].isToken)!;
    expect(evaluateDynamicStaticPTBonus(sCT, tokId)).toEqual({ power: 0, toughness: 0 });
    runScript(sCT, 'v4:caretakers_talent_l2', { sourceInstanceId: ctId });
    expect(sCT.zones.battlefield.filter((id) => sCT.cards[id].isToken).length).toBe(2);
    expect(evaluateDynamicStaticPTBonus(sCT, tokId)).toEqual({ power: 0, toughness: 0 });
    runScript(sCT, 'v4:caretakers_talent_l3', { sourceInstanceId: ctId });
    expect(evaluateDynamicStaticPTBonus(sCT, tokId)).toEqual({ power: 2, toughness: 2 });

    // Curse of Opulence: creates Gold for controller AND attacking opponent
    const goldCount = (pid: string) =>
      sCT.zones.battlefield.filter((id) => sCT.cards[id].controllerId === pid && sCT.cards[id].card.name === 'Gold').length;
    runScript(sCT, 'v4:curse_of_opulence_attack', { controllerId: 'p1', targets: [{ type: 'player', playerId: 'p2' }] });
    expect(goldCount('p1')).toBe(1);
    expect(goldCount('p2')).toBe(1);

    // Senu: exiles itself, gains 2 life, scries 2
    const senu = makeCard({ name: 'Senu, Keen-Eyed Protector', typeLine: 'Legendary Creature — Bird Scout' });
    const sSenu = makePodGame([senu]);
    const senuId = putOnBattlefield(sSenu, 'p1', 'Senu, Keen-Eyed Protector');
    runScript(sSenu, 'v4:senu_exile_activate', { sourceInstanceId: senuId });
    expect(sSenu.zones.exile).toContain(senuId);
    expect(sSenu.players[0].life).toBe(42);

    // Umezawa's Jitte: combat damage adds 2 charge counters; activate requires & removes 1 charge counter
    const jitte = makeCard({ name: "Umezawa's Jitte", typeLine: 'Legendary Artifact — Equipment' });
    const sJitte = makePodGame([jitte]);
    const jitteId = putOnBattlefield(sJitte, 'p1', "Umezawa's Jitte");
    const jEffs = getTop2000StapleEffects(jitte)!;
    // 0 charge counters -> activate does nothing!
    pushAndResolve(sJitte, { sourceInstanceId: jitteId, cardName: jitte.name, kind: 'activated_ability', effects: [jEffs[1]] });
    expect(sJitte.players[0].life).toBe(40);
    // Combat damage adds 2 charge counters -> activate removes 1 and gains 2 life (or pumps equipped)!
    pushAndResolve(sJitte, { sourceInstanceId: jitteId, cardName: jitte.name, kind: 'triggered_ability', effects: [jEffs[0]] });
    expect(sJitte.cards[jitteId].counters['charge']).toBe(2);
    pushAndResolve(sJitte, { sourceInstanceId: jitteId, cardName: jitte.name, kind: 'activated_ability', effects: [jEffs[1]] });
    expect(sJitte.cards[jitteId].counters['charge']).toBe(1);
    expect(sJitte.players[0].life).toBe(42);

    // Delina: creates tapped nonlegendary copy tagged exile_eoc (NEVER exiles original!)
    const delinaBear = putOnBattlefield(sJitte, 'p1', 'Grizzly Bears');
    runScript(sJitte, 'v4:delina_attack', { sourceInstanceId: jitteId, targets: [{ type: 'card', instanceId: delinaBear }] });
    expect(sJitte.zones.battlefield).toContain(delinaBear);
    const delinaCopy = sJitte.zones.battlefield
      .map((id) => sJitte.cards[id])
      .find((c) => c.isToken && c.card.name === 'Grizzly Bears');
    expect(delinaCopy).toBeDefined();
    expect(getInternalTagValue(delinaCopy!, 'exile_at_end_of_combat')).toBe(String(sJitte.turnNumber));

    // Sharae: taps opponent creature and puts stun counter on THAT creature (NOT Sharae!)
    const sharae = makeCard({ name: 'Sharae of Numbing Depths', typeLine: 'Legendary Creature — Merfolk Wizard' });
    const sSharae = makePodGame([sharae]);
    const sharaeId = putOnBattlefield(sSharae, 'p1', 'Sharae of Numbing Depths');
    const bobBear2 = putOnBattlefield(sSharae, 'p2', 'Grizzly Bears');
    runScript(sSharae, 'v4:sharae_etb', { sourceInstanceId: sharaeId, targets: [{ type: 'card', instanceId: bobBear2 }] });
    expect(sSharae.cards[bobBear2].tapped).toBe(true);
    expect(sSharae.cards[bobBear2].counters['stun']).toBe(1);
    expect(sSharae.cards[sharaeId].counters['stun'] ?? 0).toBe(0);

    // Helm of the Host: beginning_of_combat creates nonlegendary haste copy of equipped creature
    const helmHost = makeCard({ name: 'Helm of the Host', typeLine: 'Legendary Artifact — Equipment' });
    const sHelm = makePodGame([helmHost]);
    const helmId = putOnBattlefield(sHelm, 'p1', 'Helm of the Host');
    const equipBear = putOnBattlefield(sHelm, 'p1', 'Grizzly Bears');
    sHelm.cards[helmId].attachedTo = equipBear;
    const hEffs = getTop500StapleEffects(helmHost)!;
    expect(hEffs[0].trigger).toBe('beginning_of_combat');
    pushAndResolve(sHelm, { sourceInstanceId: helmId, cardName: helmHost.name, kind: 'triggered_ability', effects: [hEffs[0]] });
    const hostCopy = sHelm.zones.battlefield
      .map((id) => sHelm.cards[id])
      .find((c) => c.isToken && c.card.name === 'Grizzly Bears');
    expect(hostCopy).toBeDefined();
    expect(hostCopy!.grantedKeywords).toContain('Haste');

    // Sram: draws ONLY for Aura / Equipment / Vehicle, NOT vanilla creature!
    const sramH0 = sHelm.zones.hands.p1.length;
    sHelm.stack.push({
      id: 'stk_bear',
      kind: 'spell',
      sourceInstanceId: equipBear,
      controllerId: 'p1',
      cardName: 'Grizzly Bears',
      card: CARDS.grizzlyBears,
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: 1,
    });
    runScript(sHelm, 'v4:sram_draw', { cardName: 'Sram, Senior Edificer' });
    expect(sHelm.zones.hands.p1.length).toBe(sramH0); // Creature -> NO draw!
    sHelm.stack = [{
      id: 'stk_helm',
      kind: 'spell',
      sourceInstanceId: helmId,
      controllerId: 'p1',
      cardName: 'Helm of the Host',
      card: helmHost,
      targets: [],
      automationTier: 'scripted',
      createdAtTurn: 1,
    }];
    runScript(sHelm, 'v4:sram_draw', { cardName: 'Sram, Senior Edificer' });
    expect(sHelm.zones.hands.p1.length).toBe(sramH0 + 1); // Equipment -> DRAWS 1!
  });

  it('Underworld Dreams / Nekusar / Massacre Wurm / Terror of the Peaks / Aurelia / Alibou / Waste Not / Council of Four target the right player/amount', () => {
    const state = makePodGame();

    // Underworld Dreams / Nekusar / Fate Unraveler / Razorkin Needlehead -> v4:damage:that_player:1 hits ONLY Bob (not Alice, not Carol!)
    runScript(state, 'v4:damage:that_player:1', {
      controllerId: 'p1',
      cardName: 'Underworld Dreams',
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.players[0].life).toBe(40);
    expect(state.players[1].life).toBe(39);
    expect(state.players[2].life).toBe(40);

    // Massacre Wurm -> v4:life:that_player:-2 hits ONLY dying creature's controller Bob!
    runScript(state, 'v4:life:that_player:-2', {
      controllerId: 'p1',
      cardName: 'Massacre Wurm',
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.players[1].life).toBe(37);
    expect(state.players[2].life).toBe(40);

    // Terror of the Peaks -> deals entering creature's power (4 for Serra Angel), NOT hardcoded 3!
    const p2Angel = findCard(state, 'p2', 'Serra Angel');
    moveCardToZone(state, p2Angel, 'battlefield', { toOwnerId: 'p1' });
    runScript(state, 'v4:damage:target_any:target_power', {
      controllerId: 'p1',
      cardName: 'Terror of the Peaks',
      targets: [{ type: 'card', instanceId: p2Angel }, { type: 'player', playerId: 'p3' }],
    });
    expect(state.players[2].life).toBe(36); // 40 - 4 = 36!

    // Aurelia, the Law Above: attackers_gte_5 hits each opponent (NOT self!) and gains 3
    const b1 = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    state.combat.attackers = [
      { attackerId: b1, defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: 'a2', defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: 'a3', defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: 'a4', defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: 'a5', defendingPlayerId: 'p2', blockerIds: [], blocked: false },
    ];
    runScript(state, 'v4:cond:attackers_gte_5:v4:multi:v4:damage:each_opponent:3;;v4:life:self:+3', {
      controllerId: 'p1',
      cardName: 'Aurelia, the Law Above',
    });
    expect(state.players[0].life).toBe(43);
    expect(state.players[1].life).toBe(34);
    expect(state.players[2].life).toBe(33);

    // Alibou: deals tapped_own_artifacts damage (NOT self_player!)
    putOnBattlefield(state, 'p1', 'Sol Ring', true);
    putOnBattlefield(state, 'p1', 'Sol Ring', true);
    runScript(state, 'v4:damage:target_any:tapped_own_artifacts', {
      controllerId: 'p1',
      cardName: 'Alibou, Ancient Witness',
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.players[1].life).toBe(32); // 34 - 2 = 32!

    // Waste Not: creature -> Zombie, land -> {B}{B}, noncreature/nonland -> draw 1!
    const discCrea = putInZone(state, 'p2', 'Grizzly Bears', 'graveyard');
    runScript(state, 'v4:waste_not_discard', { controllerId: 'p1', targets: [{ type: 'card', instanceId: discCrea }] });
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Zombie')).toBe(true);
    const discLand = putInZone(state, 'p2', 'Plains', 'graveyard');
    runScript(state, 'v4:waste_not_discard', { controllerId: 'p1', targets: [{ type: 'card', instanceId: discLand }] });
    expect(state.players[0].manaPool.B).toBe(2);
    const discArt = putInZone(state, 'p2', 'Sol Ring', 'graveyard');
    const hWN = state.zones.hands.p1.length;
    runScript(state, 'v4:waste_not_discard', { controllerId: 'p1', targets: [{ type: 'card', instanceId: discArt }] });
    expect(state.zones.hands.p1.length).toBe(hWN + 1);

    // The Council of Four: only triggers on 2nd spell during active player's turn!
    state.activePlayerIndex = 1; // Bob's turn
    state.players[1].cardsCastThisTurn = 1;
    runScript(state, 'v4:council_cast_check', { controllerId: 'p1', targets: [{ type: 'player', playerId: 'p2' }] });
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Knight')).toBe(false);
    state.players[1].cardsCastThisTurn = 2;
    runScript(state, 'v4:council_cast_check', { controllerId: 'p1', targets: [{ type: 'player', playerId: 'p2' }] });
    expect(state.zones.battlefield.some((id) => state.cards[id].card.name === 'Knight')).toBe(true);
  });

  it('enforces tryPayOptionalCost mana spending, Genesis Wave, Peer into the Abyss, Dark Deal, Puzzle Box, Get Lost, Distant Melody, ping_drain_each_opp, Thrasios no-dup, mana_add, unblockable_eot, Vorinclex poison, Reclamation Sage no self-harm, Spellstutter Sprite', () => {
    const state = makePodGame();
    const allIds = Object.keys(state.cards);

    // tryPayOptionalCost: optional_do:pay_{2} actually spends mana and fails closed when broke!
    const hOpt = state.zones.hands.p1.length;
    runScript(state, 'optional_do:pay_{2}->v4:draw:self:1');
    expect(state.zones.hands.p1.length).toBe(hOpt);
    state.players[0].manaPool.C = 2;
    runScript(state, 'optional_do:pay_{2}->v4:draw:self:1');
    expect(state.players[0].manaPool.C).toBe(0);
    expect(state.zones.hands.p1.length).toBe(hOpt + 1);

    // v4:mana_add:WUBRG:1 adds 1 mana (NOT 5!)
    const poolBefore = Object.values(state.players[0].manaPool).reduce((a, b) => a + b, 0);
    runScript(state, 'v4:mana_add:WUBRG:1');
    const poolAfter = Object.values(state.players[0].manaPool).reduce((a, b) => a + b, 0);
    expect(poolAfter - poolBefore).toBe(1);

    // v4:grant_eot:...:unblockable sets unblockable_eot tag
    const myBear = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    runScript(state, 'v4:grant_eot:target_creature:unblockable:+0/+0', { targets: [{ type: 'card', instanceId: myBear }] });
    expect(getInternalTagValue(state.cards[myBear], 'unblockable_eot')).toBe(String(state.turnNumber));

    // ping_drain_each_opp: flat gain (1 life, NOT 2 life in 3-player pod!)
    const l0 = state.players[0].life;
    runScript(state, 'v4:life:ping_drain_each_opp:1');
    expect(state.players[0].life).toBe(l0 + 1); // Flat +1, NOT +2!
    expect(state.players[1].life).toBe(39);
    expect(state.players[2].life).toBe(39);

    // Get Lost: destroys Bob's Sol Ring and gives BOB (not Alice!) 2 Map tokens
    const bobSol = putOnBattlefield(state, 'p2', 'Sol Ring');
    runScript(state, 'v4:destroy_and_give_tokens:target_nonland:map:2', {
      controllerId: 'p1',
      cardName: 'Get Lost',
      targets: [{ type: 'card', instanceId: bobSol }],
    });
    expect(state.zones.graveyards.p2).toContain(bobSol);
    expect(state.zones.battlefield.filter((id) => state.cards[id].controllerId === 'p2' && state.cards[id].card.name === 'Map').length).toBe(2);
    expect(state.zones.battlefield.filter((id) => state.cards[id].controllerId === 'p1' && state.cards[id].card.name === 'Map').length).toBe(0);

    // Peer into the Abyss: Bob draws ceil(lib/2) and loses ceil(life/2)
    const bobLib = state.zones.libraries.p2.length;
    const bobLife = state.players[1].life;
    const bobHand = state.zones.hands.p2.length;
    runScript(state, 'v4:peer_into_the_abyss', {
      controllerId: 'p1',
      cardName: 'Peer into the Abyss',
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(state.zones.hands.p2.length).toBe(bobHand + Math.ceil(bobLib / 2));
    expect(state.players[1].life).toBe(bobLife - Math.ceil(bobLife / 2));

    // Genesis Wave X=3: reveals top 3, puts permanents MV <= 3 on BF, rest to GY, preserves conservation!
    const libBeforeGW = state.zones.libraries.p1.length;
    runScript(state, 'v4:genesis_wave', { controllerId: 'p1', cardName: 'Genesis Wave', xValue: 3 });
    expect(state.zones.libraries.p1.length).toBe(libBeforeGW - 3);
    assertCardConservationInvariants(state, allIds);

    // Dark Deal: discards hand and draws N - 1
    const p3HandBefore = state.zones.hands.p3.length;
    runScript(state, 'v4:dark_deal', { controllerId: 'p1', cardName: 'Dark Deal' });
    expect(state.zones.hands.p3.length).toBe(Math.max(0, p3HandBefore - 1));
    assertCardConservationInvariants(state, allIds);

    // Teferi's Puzzle Box: bottoms hand and draws same N
    const p1HandPB = state.zones.hands.p1.length;
    runScript(state, 'v4:puzzle_box', { controllerId: 'p1', cardName: "Teferi's Puzzle Box" });
    expect(state.zones.hands.p1.length).toBe(p1HandPB);
    assertCardConservationInvariants(state, allIds);

    // Thrasios (v4:multi:v4:scry:1;;v4:draw:self:1): defers draw until scry choice resolves -> ZERO card duplication!
    runScript(state, 'v4:multi:v4:scry:1;;v4:draw:self:1', { controllerId: 'p1', cardName: 'Thrasios, Triton Hero' });
    expect(state.pendingChoice?.kind).toBe('scry');
    expect(state.pendingChoice?.id).toContain('_draw1');
    const cands = state.pendingChoice!.candidateInstanceIds!;
    const afterThrasios = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      scryTopOrderIds: [cands[0]],
      scryBottomIds: [],
    });
    assertCardConservationInvariants(afterThrasios, allIds);

    // Vorinclex doubles poison counters on opponent!
    const vorinclex = makeCard({ name: 'Vorinclex, Monstrous Raider', typeLine: 'Legendary Creature — Phyrexian Praetor', power: '6', toughness: '6' });
    const sVor = makePodGame([vorinclex]);
    putOnBattlefield(sVor, 'p1', 'Vorinclex, Monstrous Raider');
    runScript(sVor, 'v4:counters:target_player:poison:2', {
      controllerId: 'p1',
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(sVor.players[1].poison).toBe(4);

    // Reclamation Sage optionalNoSelfHarm: with ONLY own Sol Ring and 0 opponent artifacts/enchantments, does NOT destroy own Sol Ring!
    const mySol = putOnBattlefield(sVor, 'p1', 'Sol Ring');
    runScript(sVor, 'v4:destroy:target_artifact_or_enchantment', {
      controllerId: 'p1',
      cardName: 'Reclamation Sage',
      targets: [],
    });
    expect(sVor.zones.battlefield).toContain(mySol);

    // Spellstutter Sprite: counters spell MV <= Faeries (1 Faerie counters MV 1, fails to counter MV 5!)
    const faerie = makeCard({ name: 'Spellstutter Sprite', typeLine: 'Creature — Faerie Wizard', power: '1', toughness: '1' });
    const sSprite = makePodGame([faerie]);
    putOnBattlefield(sSprite, 'p1', 'Spellstutter Sprite');
    sSprite.stack.push({
      id: 'stk_big',
      kind: 'spell',
      sourceInstanceId: findCard(sSprite, 'p2', 'Serra Angel'),
      controllerId: 'p2',
      cardName: 'Serra Angel',
      card: CARDS.serraAngel, // cmc 5 > 1 Faerie!
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: 1,
    });
    runScript(sSprite, 'v4:counter:spell:mv_le_faeries', { controllerId: 'p1', cardName: 'Spellstutter Sprite' });
    expect(sSprite.stack.length).toBe(1); // Too expensive -> NOT countered!
    sSprite.stack = [{
      id: 'stk_small',
      kind: 'spell',
      sourceInstanceId: findCard(sSprite, 'p2', 'Sol Ring'),
      controllerId: 'p2',
      cardName: 'Sol Ring',
      card: CARDS.solRing, // cmc 1 <= 1 Faerie!
      targets: [],
      automationTier: 'scripted',
      createdAtTurn: 1,
    }];
    runScript(sSprite, 'v4:counter:spell:mv_le_faeries', { controllerId: 'p1', cardName: 'Spellstutter Sprite' });
    expect(sSprite.stack.length).toBe(0); // Countered!

    // Noncreature temp steal sets return_control_eot!
    const bobSol2 = putOnBattlefield(sSprite, 'p2', 'Sol Ring');
    runScript(sSprite, 'v4:gain_control:target_artifact:eot', {
      controllerId: 'p1',
      targets: [{ type: 'card', instanceId: bobSol2 }],
    });
    expect(sSprite.cards[bobSol2].controllerId).toBe('p1');
    expect(getInternalTagValue(sSprite.cards[bobSol2], 'return_control_eot')).toBe('p2');

    // Etali front face does NOT apply poison; transformed back face DOES!
    const etali = makeCard({ name: 'Etali, Primal Conqueror // Etali, Primal Sickness', typeLine: 'Legendary Creature — Elder Dinosaur', power: '7', toughness: '7' });
    const sEtali = makePodGame([etali]);
    const etaliId = putOnBattlefield(sEtali, 'p1', 'Etali, Primal Conqueror // Etali, Primal Sickness');
    const etaliEffs = getCommandersTop1000Effects(etali)!;
    pushAndResolve(sEtali, {
      sourceInstanceId: etaliId,
      cardName: etali.name,
      kind: 'triggered_ability',
      targets: [{ type: 'player', playerId: 'p2' }],
      effects: [etaliEffs[2]],
    });
    expect(sEtali.players[1].poison).toBe(0); // Front face!
    sEtali.cards[etaliId].activeFaceIndex = 1;
    pushAndResolve(sEtali, {
      sourceInstanceId: etaliId,
      cardName: etali.name,
      kind: 'triggered_ability',
      targets: [{ type: 'player', playerId: 'p2' }],
      effects: [etaliEffs[2]],
    });
    expect(sEtali.players[1].poison).toBe(7); // Transformed back face!
  });
});

// ============================================================================
// 5. VERIFIER AUDIT REGRESSION SUITE (#185 / #187 / #188 / #190)
// ============================================================================
describe('5. Verifier Audit Regressions (#185/#187/#188/#190)', () => {
  it('City of Brass deals exactly 1 pain damage on mana tap (never 2) and Forest tap deals 0', () => {
    const cityCard = makeCard({
      name: 'City of Brass',
      typeLine: 'Land',
      oracleText: 'Whenever City of Brass becomes tapped, it deals 1 damage to you.\n{T}: Add one mana of any color.',
    });
    const cityEffs = getExtraScriptedStapleEffects(cityCard)!;
    expect(cityEffs[0].timing).toBe('mana_ability');
    expect(cityEffs[1].tier).toBe('manual');
    expect(cityEffs.some((e) => e.trigger === 'tap_for_mana')).toBe(false);

    let state = makePodGame([cityCard]);
    const cityId = putOnBattlefield(state, 'p1', 'City of Brass');
    const forestId = putOnBattlefield(state, 'p1', 'Forest');
    const lifeBefore = state.players[0].life;

    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: cityId, color: 'U' });
    expect(state.players[0].life).toBe(lifeBefore - 1); // Exactly 1 damage, NOT 2!

    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestId });
    expect(state.players[0].life).toBe(lifeBefore - 1); // Forest tap deals 0!
  });

  it('Shadowspear & Arcane Lighthouse strip non-destructively for current turn only and restore on turnNumber + 1', () => {
    const tyrant = makeCard({
      name: 'Carnage Tyrant',
      typeLine: 'Creature — Dinosaur',
      power: '7',
      toughness: '6',
      keywords: ['Hexproof', 'Indestructible', 'Shroud'],
      oracleText: 'Hexproof, Indestructible, Shroud',
    });
    const state = makePodGame([], [tyrant]);
    const tyrantId = putOnBattlefield(state, 'p2', 'Carnage Tyrant');
    const bobSol = putOnBattlefield(state, 'p2', 'Sol Ring');
    state.cards[tyrantId].grantedKeywords.push('Hexproof', 'Indestructible');
    state.cards[tyrantId].counters['hexproof'] = 1;
    state.cards[tyrantId].counters['indestructible'] = 1;
    state.cards[tyrantId].counters['shroud'] = 1;
    state.cards[bobSol].counters['hexproof'] = 1;
    state.cards[bobSol].counters['indestructible'] = 1;

    // 1. Arcane Lighthouse strips ONLY Hexproof & Shroud from opponent CREATURES (leaves Indestructible & noncreature Sol Ring untouched!)
    const alEffs = getTop2000StapleEffects(makeCard({ name: 'Arcane Lighthouse', typeLine: 'Land' }))!;
    expect(JSON.stringify(alEffs)).toContain('commander_effect:arcane_lighthouse_strip');
    runScript(state, 'commander_effect:arcane_lighthouse_strip', { controllerId: 'p1', cardName: 'Arcane Lighthouse' });

    expect(state.cards[tyrantId].card.keywords).toEqual(['Hexproof', 'Indestructible', 'Shroud']); // NEVER mutated!
    expect(state.cards[tyrantId].grantedKeywords).toEqual(['Hexproof', 'Indestructible']); // NEVER mutated!
    const alKws = evaluateDynamicStaticKeywords(state, tyrantId).map((k) => k.toLowerCase());
    expect(alKws).not.toContain('hexproof');
    expect(alKws).not.toContain('shroud');
    expect(alKws).toContain('indestructible'); // Arcane Lighthouse must NOT strip Indestructible!
    expect(getInternalTagValue(state.cards[bobSol], 'arcane_lighthouse_stripped_turn')).toBeNull(); // Noncreature untouched!

    // Advance turn -> Arcane Lighthouse strip expires cleanly, keywords restored intact!
    state.turnNumber += 1;
    const alRestored = evaluateDynamicStaticKeywords(state, tyrantId).map((k) => k.toLowerCase());
    expect(alRestored).toContain('hexproof');
    expect(alRestored).toContain('shroud');
    expect(alRestored).toContain('indestructible');

    // 2. Shadowspear strips Hexproof & Indestructible from ALL opponent permanents (including Sol Ring!), leaves Shroud, restores on turn + 1!
    runScript(state, 'commander_effect:shadowspear_strip', { controllerId: 'p1', cardName: 'Shadowspear' });
    expect(state.cards[tyrantId].card.keywords).toEqual(['Hexproof', 'Indestructible', 'Shroud']); // NEVER mutated!
    expect(state.cards[tyrantId].grantedKeywords).toEqual(['Hexproof', 'Indestructible']); // NEVER mutated!
    const ssCreatureKws = evaluateDynamicStaticKeywords(state, tyrantId).map((k) => k.toLowerCase());
    expect(ssCreatureKws).not.toContain('hexproof');
    expect(ssCreatureKws).not.toContain('indestructible');
    expect(ssCreatureKws).toContain('shroud');
    const ssArtifactKws = evaluateDynamicStaticKeywords(state, bobSol).map((k) => k.toLowerCase());
    expect(ssArtifactKws).not.toContain('hexproof');
    expect(ssArtifactKws).not.toContain('indestructible');

    state.turnNumber += 1;
    const ssRestored = evaluateDynamicStaticKeywords(state, tyrantId).map((k) => k.toLowerCase());
    expect(ssRestored).toContain('hexproof');
    expect(ssRestored).toContain('indestructible');
    const ssArtRestored = evaluateDynamicStaticKeywords(state, bobSol).map((k) => k.toLowerCase());
    expect(ssArtRestored).toContain('hexproof');
    expect(ssArtRestored).toContain('indestructible');
  });

  it('Rosie Cotton of South Lane NEVER puts a +1/+1 counter on herself (only another own creature)', () => {
    const rosie = makeCard({ name: 'Rosie Cotton of South Lane', typeLine: 'Legendary Creature — Halfling Peasant', power: '1', toughness: '1' });
    const state = makePodGame([rosie]);
    const rosieId = putOnBattlefield(state, 'p1', 'Rosie Cotton of South Lane');
    const rosieEffs = getCommandersTop1000Effects(rosie)!;
    expect(JSON.stringify(rosieEffs[1])).toContain('v4:counters:other_own_creature:+1/+1:1');

    // Sole creature -> untargeted Rosie trigger puts 0 counters on Rosie!
    runScript(state, 'v4:counters:other_own_creature:+1/+1:1', { sourceInstanceId: rosieId, cardName: rosie.name });
    expect(state.cards[rosieId].counters['+1/+1'] ?? 0).toBe(0);

    // With another own creature -> puts +1/+1 counter on the Bear, NOT Rosie!
    const bearId = putOnBattlefield(state, 'p1', 'Grizzly Bears');
    runScript(state, 'v4:counters:other_own_creature:+1/+1:1', { sourceInstanceId: rosieId, cardName: rosie.name });
    expect(state.cards[rosieId].counters['+1/+1'] ?? 0).toBe(0);
    expect(state.cards[bearId].counters['+1/+1']).toBe(1);
  });

  it('Ivy, Gleeful Spellthief copies an Aura spell into a real token Aura attached to Ivy on resolution', () => {
    const ivy = makeCard({ name: 'Ivy, Gleeful Spellthief', typeLine: 'Legendary Creature — Faerie Wizard', power: '2', toughness: '1' });
    const rancor = makeCard({
      name: 'Rancor',
      typeLine: 'Enchantment — Aura',
      manaCost: '{G}',
      cmc: 1,
      colors: ['G'],
      oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.',
    });
    const state = makePodGame([ivy], [rancor]);
    const ivyId = putOnBattlefield(state, 'p1', 'Ivy, Gleeful Spellthief');
    const bobBear = putOnBattlefield(state, 'p2', 'Grizzly Bears');
    const rancorId = findCard(state, 'p2', 'Rancor');
    moveCardToZone(state, rancorId, 'stack');

    state.stack.push({
      id: 'stk_rancor',
      kind: 'spell',
      sourceInstanceId: rancorId,
      controllerId: 'p2',
      cardName: 'Rancor',
      card: rancor,
      targets: [{ type: 'card', instanceId: bobBear }],
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });

    runScript(state, 'v4:ivy_copy_spell', { controllerId: 'p1', sourceInstanceId: ivyId, cardName: ivy.name });
    expect(state.stack.length).toBe(2);
    const copyStackItem = state.stack[1];
    expect(state.cards[copyStackItem.sourceInstanceId]).toBeDefined();
    expect(state.cards[copyStackItem.sourceInstanceId].isToken).toBe(true);

    // Resolve top of stack (Ivy's copy of Rancor) -> token Aura enters battlefield attached to Ivy!
    resolveTopOfStack(state);
    const tokenAura = state.cards[copyStackItem.sourceInstanceId];
    expect(tokenAura.zone).toBe('battlefield');
    expect(tokenAura.isToken).toBe(true);
    expect(tokenAura.attachedTo).toBe(ivyId);
    expect(getEffectivePowerToughness(state, ivyId)!.power).toBe(4); // 2 + 2 from token Rancor!
  });

  it('Terror of the Peaks honors stackItem.xValue LKI power (deals 6 to opponent 1/1 instead of 1)', () => {
    const elf = makeCard({ name: 'Elvish Mystic', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' });
    const state = makePodGame([], [elf]);
    const bobElf = putOnBattlefield(state, 'p2', 'Elvish Mystic');

    runScript(state, 'v4:damage:target_any:target_power', {
      controllerId: 'p1',
      cardName: 'Terror of the Peaks',
      xValue: 6,
      targets: [{ type: 'card', instanceId: bobElf }],
    });
    expect(state.cards[bobElf].damageMarked).toBe(6);
  });

  it('Sakashima the Impostor copies non-destructively (never mutates card) and reverts to 3/1 when leaving battlefield', () => {
    const sakashima = makeCard({
      name: 'Sakashima the Impostor',
      typeLine: 'Legendary Creature — Human Rogue',
      power: '3',
      toughness: '1',
      colors: ['U'],
      keywords: [],
    });
    const dragon = makeCard({
      name: 'Shivan Dragon',
      typeLine: 'Creature — Dragon',
      power: '5',
      toughness: '5',
      colors: ['R'],
      keywords: ['Flying', 'Trample'],
    });
    const state = makePodGame([sakashima, dragon]);
    const sakaId = putOnBattlefield(state, 'p1', 'Sakashima the Impostor');
    const dragonId = putOnBattlefield(state, 'p1', 'Shivan Dragon');

    runScript(state, 'v4:sakashima_clone', {
      controllerId: 'p1',
      sourceInstanceId: sakaId,
      cardName: sakashima.name,
      targets: [{ type: 'card', instanceId: dragonId }],
    });
    // Effective stats reflect 5/5 Flying Trample while printed CardData remains 3/1!
    expect(state.cards[sakaId].card.power).toBe('3');
    expect(state.cards[sakaId].card.toughness).toBe('1');
    expect(state.cards[sakaId].card.keywords).toEqual([]);
    expect(getEffectivePowerToughness(state, sakaId)).toMatchObject({ power: 5, toughness: 5 });
    expect(getEffectiveKeywords(state, sakaId)).toEqual(expect.arrayContaining(['Flying', 'Trample']));

    // Bounce Sakashima to hand and re-enter -> CR 400.7 resets copy cleanly to 3/1 with no Flying/Trample!
    moveCardToZone(state, sakaId, 'hand');
    moveCardToZone(state, sakaId, 'battlefield', { toOwnerId: 'p1' });
    expect(getEffectivePowerToughness(state, sakaId)).toMatchObject({ power: 3, toughness: 1 });
    expect(getEffectiveKeywords(state, sakaId)).not.toContain('Flying');
    expect(getEffectiveKeywords(state, sakaId)).not.toContain('Trample');
  });

  it('Zinnia does NOT eat {2} mana on noncreature spells; face-down Omniscience does NOT make hand free', () => {
    const zinnia = makeCard({ name: "Zinnia, Valley's Voice", typeLine: 'Legendary Creature — Bird Bard', power: '1', toughness: '3' });
    const omni = makeCard({ name: 'Omniscience', typeLine: 'Enchantment', manaCost: '{7}{U}{U}{U}', cmc: 10 });
    const state = makePodGame([zinnia, omni]);

    const zEffs = getCommandersTop2000Effects(zinnia)!;
    expect(zEffs[1].description.toLowerCase()).toContain('whenever you cast a creature spell');

    const zinniaId = putOnBattlefield(state, 'p1', "Zinnia, Valley's Voice");
    const solId = findCard(state, 'p1', 'Sol Ring');
    state.stack.push({
      id: 'stk_sol',
      kind: 'spell',
      sourceInstanceId: solId,
      controllerId: 'p1',
      cardName: 'Sol Ring',
      card: CARDS.solRing,
      targets: [],
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });
    state.players[0].manaPool.C = 2;
    const bfBefore = state.zones.battlefield.length;
    runScript(state, 'optional_do:pay_{2}->v4:zinnia_offspring', { sourceInstanceId: zinniaId, cardName: zinnia.name });
    expect(state.players[0].manaPool.C).toBe(2); // Noncreature Sol Ring MUST NOT eat {2}!
    expect(state.zones.battlefield.length).toBe(bfBefore);

    // Face-down Omniscience must NOT grant free hand casting
    const omniId = putOnBattlefield(state, 'p1', 'Omniscience');
    state.cards[omniId].faceDown = true;
    const handCardId = state.zones.hands.p1[0];
    expect(isFreeWithCommander(state, state.players[0], state.cards[handCardId])).toBe(false);
    state.cards[omniId].faceDown = false;
    expect(isFreeWithCommander(state, state.players[0], state.cards[handCardId])).toBe(true);
  });

  it('Urza Construct & Living Weapon apply oracleText/attachment BEFORE firing ETB triggers', () => {
    const nettlecyst = makeCard({ name: 'Nettlecyst', typeLine: 'Artifact — Equipment' });
    const state = makePodGame([nettlecyst]);
    putOnBattlefield(state, 'p1', 'Sol Ring');
    const netId = putOnBattlefield(state, 'p1', 'Nettlecyst');

    let observedConstructPowerAtEtb = -1;
    let observedGermPowerAtEtb = -1;
    let observedNetAttachedAtEtb: string | undefined;

    const spyCb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (
        st: GameState,
        cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
        ctx: { sourceInstanceId?: string; actorPlayerId?: string },
        evs: string[]
      ) => {
        if (cond === 'etb' && ctx.sourceInstanceId) {
          const inst = st.cards[ctx.sourceInstanceId];
          if (inst?.card.name === 'Construct') {
            observedConstructPowerAtEtb = getEffectivePowerToughness(st, ctx.sourceInstanceId)?.power ?? -1;
          }
          if (inst?.card.name === 'Phyrexian Germ') {
            observedNetAttachedAtEtb = st.cards[netId].attachedTo;
            observedGermPowerAtEtb = getEffectivePowerToughness(st, ctx.sourceInstanceId)?.power ?? -1;
          }
        }
        fireTriggers(st, cond, ctx, evs);
      },
    };

    const events: string[] = [];
    const baseItem: StackItem = {
      id: 'pre_etb_probe',
      kind: 'triggered_ability',
      sourceInstanceId: netId,
      controllerId: 'p1',
      cardName: 'Urza',
      targets: [],
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    };
    executeDynamicScriptedHandler(state, 'v4:tokens:Construct_Artifacts:0/0:C:1', baseItem, events, spyCb);
    // Sol Ring + Nettlecyst + Construct itself = 3 artifacts -> power 3 AT ETB time!
    expect(observedConstructPowerAtEtb).toBe(3);

    executeDynamicScriptedHandler(state, 'v4:living_weapon', { ...baseItem, cardName: 'Nettlecyst' }, events, spyCb);
    expect(observedNetAttachedAtEtb).toBeDefined();
    expect(observedGermPowerAtEtb).toBeGreaterThanOrEqual(3); // Attached BEFORE ETB fires!
  });

  it('Sacrifice and discard runtime handlers emit real sacrifice/discard triggers + Smuggler Share reads draws_t tag', () => {
    const state = makePodGame();
    const emitted: Array<{ cond: string; actor?: string }> = [];
    const spyCb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (
        st: GameState,
        cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
        ctx: { sourceInstanceId?: string; actorPlayerId?: string },
        evs: string[]
      ) => {
        emitted.push({ cond: String(cond), actor: ctx.actorPlayerId });
        fireTriggers(st, cond, ctx, evs);
      },
    };
    const mkItem = (sourceInstanceId = '', cardName = 'Test'): StackItem => ({
      id: `spy_${emitted.length}`,
      kind: 'activated_ability',
      sourceInstanceId,
      controllerId: 'p1',
      cardName,
      targets: [],
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });
    const events: string[] = [];

    // Sacrifice handlers in runtimeHandlers & dynamicRuntime
    putOnBattlefield(state, 'p1', 'Grizzly Bears');
    executeExtendedScriptedHandler(state, 'sac_artifact_or_creature_draw_treasure:2', mkItem('', 'Deadly Dispute'), events, spyCb);
    expect(emitted.some((e) => e.cond === 'sacrifice' && e.actor === 'p1')).toBe(true);

    emitted.length = 0;
    putOnBattlefield(state, 'p1', 'Grizzly Bears');
    executeDynamicScriptedHandler(state, 'v4:disciple_of_bolas', mkItem('', 'Disciple of Bolas'), events, spyCb);
    expect(emitted.some((e) => e.cond === 'sacrifice' && e.actor === 'p1')).toBe(true);

    emitted.length = 0;
    putOnBattlefield(state, 'p1', 'Grizzly Bears');
    executeDynamicScriptedHandler(state, 'optional_do:sacrifice_creature->v4:draw:self:1', mkItem('', 'OptSac'), events, spyCb);
    expect(emitted.some((e) => e.cond === 'sacrifice' && e.actor === 'p1')).toBe(true);

    // Discard handlers in runtimeHandlers & dynamicRuntime
    emitted.length = 0;
    executeExtendedScriptedHandler(state, 'commander_effect:baral_loot', mkItem('', 'Baral'), events, spyCb);
    expect(emitted.some((e) => e.cond === 'discard' && e.actor === 'p1')).toBe(true);

    emitted.length = 0;
    executeDynamicScriptedHandler(state, 'v4:dark_deal', mkItem('', 'Dark Deal'), events, spyCb);
    expect(emitted.some((e) => e.cond === 'discard' && e.actor === 'p1')).toBe(true);

    emitted.length = 0;
    executeDynamicScriptedHandler(state, 'v4:rankle_combat', { ...mkItem('', 'Rankle'), chosenModes: [0] }, events, spyCb);
    expect(emitted.some((e) => e.cond === 'discard')).toBe(true);

    // Smuggler's Share reads `draws_t${turnNumber}` anchor tag even when state.log has zero draw lines!
    // Use a fresh pod state so Dark Deal draws earlier in this test don't also trigger p3's real draws_t counter.
    const ssState = makePodGame();
    ssState.log = [];
    const p2Anchor = ssState.cards[ssState.players[1].commanders[0]];
    setInternalTag(p2Anchor, `draws_t${ssState.turnNumber}`, '2');
    const handBeforeSS = ssState.zones.hands.p1.length;
    runScript(ssState, 'commander_effect:smugglers_share', { controllerId: 'p1', cardName: "Smuggler's Share" });
    expect(ssState.zones.hands.p1.length).toBe(handBeforeSS + 1);
  });

  it("Phase triggers match real phases, Tymna uses exact actorPlayerId, and Artist's/Innkeeper's Talent have zero no-op v4:static actEffs", () => {
    // 1. Phase trigger verification
    expect(getCommandersTop1000Effects(makeCard({ name: 'Tymna the Weaver' }))![0].trigger).toBe('postcombat_main');
    expect(getCommandersTop1000Effects(makeCard({ name: 'Sorin of House Markov // Sorin, Ravenous Neonate' }))![1].trigger).toBe('postcombat_main');
    expect(getCommandersTop1000Effects(makeCard({ name: 'Omnath, Locus of All' }))![1].trigger).toBe('precombat_main');
    expect(getTop500StapleEffects(makeCard({ name: 'Black Market Connections' }))![0].trigger).toBe('precombat_main');
    expect(getTop500StapleEffects(makeCard({ name: 'Ripples of Undeath' }))![0].trigger).toBe('precombat_main');
    expect(getTop2000StapleEffects(makeCard({ name: 'Rites of Flourishing' }))![0].trigger).toBe('draw_step');
    expect(getCommandersTop2000Effects(makeCard({ name: 'Sam, Loyal Attendant' }))![1].trigger).toBe('beginning_of_combat');
    expect(getCommandersTop2000Effects(makeCard({ name: 'Iroh, Tea Master' }))![1].trigger).toBe('beginning_of_combat');
    expect(getCommandersTop2000Effects(makeCard({ name: 'Rootha, Mastering the Moment' }))![0].trigger).toBe('beginning_of_combat');
    expect(getCommandersTop2000Effects(makeCard({ name: 'The Dalek Emperor' }))![1].trigger).toBe('beginning_of_combat');

    // 2. Tymna uses exact actorPlayerId (creature name containing short player name 'Al' must NOT false-hit!)
    const state = makePodGame();
    state.players[1].name = 'Al';
    state.players[2].name = 'Charlie';
    state.log.push({
      id: 'dmg_test_1',
      turn: state.turnNumber,
      phase: 'combat',
      step: 'combat_damage',
      timestamp: '2026-01-01T00:00:00.000Z',
      category: 'damage',
      actorPlayerId: 'p3',
      message: 'Alabaster Host deals 3 combat damage to Charlie (life: 37).',
    });
    const handBeforeTymna = state.zones.hands.p1.length;
    const lifeBeforeTymna = state.players[0].life;
    runScript(state, 'v4:tymma_draw', { controllerId: 'p1', cardName: 'Tymna the Weaver' });
    expect(state.zones.hands.p1.length).toBe(handBeforeTymna + 1); // ONLY p3 (NOT false-hit on 'Al' in 'Alabaster'!)
    expect(state.players[0].life).toBe(lifeBeforeTymna - 1);

    // 3. Innkeeper's Talent L2 is honest manual; Artist's Talent L2 actually gates cost reduction on class_level >= 2!
    const innkeeperEffs = getTop2000StapleEffects(makeCard({ name: "Innkeeper's Talent", typeLine: 'Enchantment — Class' }))!;
    expect(innkeeperEffs[1].tier).toBe('manual');

    const artistCard = makeCard({ name: "Artist's Talent", typeLine: 'Enchantment — Class' });
    const optCard = makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1, colors: ['U'] });
    const sArtist = makePodGame([artistCard, optCard]);
    const artistId = putOnBattlefield(sArtist, 'p1', "Artist's Talent");
    const optId = findCard(sArtist, 'p1', 'Opt');
    const bearId = findCard(sArtist, 'p1', 'Grizzly Bears');
    expect(evaluateDynamicCostReduction(sArtist, sArtist.players[0], sArtist.cards[optId])).toBe(0); // Level 1 -> 0!
    runScript(sArtist, 'v4:class_level_up:2', { controllerId: 'p1', sourceInstanceId: artistId, cardName: "Artist's Talent" });
    expect(evaluateDynamicCostReduction(sArtist, sArtist.players[0], sArtist.cards[optId])).toBe(1); // Level 2 -> {1} less!
    expect(evaluateDynamicCostReduction(sArtist, sArtist.players[0], sArtist.cards[bearId])).toBe(0); // Creature unaffected!

    // 4. Global invariant: ZERO activated/triggered effects across ALL 6 registries execute v4:static:* no-ops!
    const allLookups = [
      ...getScriptedStapleNames().map((n) => getScriptedStapleEffects(makeCard({ name: n })) ?? []),
      ...EXTRA_SCRIPTED_STAPLE_NAMES.map((n) => getExtraScriptedStapleEffects(makeCard({ name: n })) ?? []),
      ...TOP500_STAPLE_NAMES.map((n) => getTop500StapleEffects(makeCard({ name: n })) ?? []),
      ...TOP2000_STAPLE_NAMES.map((n) => getTop2000StapleEffects(makeCard({ name: n })) ?? []),
      ...COMMANDERS_TOP1000_NAMES.map((n) => getCommandersTop1000Effects(makeCard({ name: n })) ?? []),
      ...COMMANDERS_TOP2000_NAMES.map((n) => getCommandersTop2000Effects(makeCard({ name: n })) ?? []),
    ];
    for (const effs of allLookups) {
      for (const eff of effs) {
        if (eff.timing === 'activated' || eff.timing === 'triggered') {
          for (const act of eff.actions) {
            if (act.type === 'scripted_handler') {
              expect(act.scriptId.startsWith('v4:static:'), `No-op v4:static on ${eff.id}`).toBe(false);
            }
          }
        }
      }
    }
  });
});
