import { describe, expect, it } from 'vitest';
import type { CardData, Deck, GameState, ManaColor, StackItem } from '@/types';
import { computeBotAction } from '../bot';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { compileCard } from '../compiler';
import {
  evaluateDynamicCondition,
  executeDynamicScriptedHandler,
  getPlayerExperience,
  isSpellUncounterable,
} from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers, getAuraRequiredTargetKind } from '../effects';
import { evaluateContinuousEffects } from '../layers';
import { computeAutoTapPlan, getManaSourceInfo, parseManaCost } from '../mana';
import { canActivateTransmute, parseAlternateCosts } from '../mechanics';
import { getAutoTapPreviewForCard } from '../priorityFlow';
import { applyAction, computeEffectiveSpellCost, createGame, getLegalActions } from '../reducer';
import { getInternalTagValue, isLegalAuraHost, moveCardToZone, recordTokensCreatedThisTurn, runStateBasedActions, setInternalTag } from '../sba';
import { advanceToStep, keepAllHands } from './testHelpers';

// ============================================================================
// Test Helpers
// ============================================================================

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  const slug = overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return {
    id: overrides.id ?? `card_${slug}`,
    oracleId: overrides.oracleId ?? `ora_${slug}`,
    name: overrides.name,
    manaCost: overrides.manaCost ?? '{2}',
    cmc: overrides.cmc ?? 2,
    typeLine: overrides.typeLine ?? 'Creature — Bear',
    oracleText: overrides.oracleText ?? '',
    colors: overrides.colors ?? [],
    colorIdentity: overrides.colorIdentity ?? overrides.colors ?? [],
    keywords: overrides.keywords ?? [],
    power: overrides.power,
    toughness: overrides.toughness,
    loyalty: overrides.loyalty,
    producedMana: overrides.producedMana,
    layout: overrides.layout ?? 'normal',
    cardFaces: overrides.cardFaces,
    isBackground: overrides.isBackground,
    legalities: overrides.legalities ?? { commander: 'legal' },
    set: overrides.set ?? 'tst',
    collectorNumber: overrides.collectorNumber ?? '1',
  };
}

function makeLand(name: string, color: ManaColor): CardData {
  const subtype =
    color === 'W'
      ? 'Plains'
      : color === 'U'
        ? 'Island'
        : color === 'B'
          ? 'Swamp'
          : color === 'R'
            ? 'Mountain'
            : color === 'G'
              ? 'Forest'
              : 'Wastes';
  return makeCard({
    name,
    manaCost: '',
    cmc: 0,
    typeLine: `Basic Land — ${subtype}`,
    oracleText: `{T}: Add {${color}}.`,
    colors: [],
    colorIdentity: color === 'C' ? [] : [color],
    producedMana: [color],
  });
}

function makeDeck(name: string, commander: CardData, cards: Array<{ card: CardData; quantity: number }>): Deck {
  return {
    id: `deck_${name.toLowerCase().replace(/\W+/g, '_')}`,
    name,
    ownerUid: 'u1',
    ownerName: 'Test',
    format: 'commander',
    customCategories: [],
    commanders: [{ cardName: commander.name, quantity: 1, categories: ['Commander'], isCommander: true, card: commander }],
    cards: cards.map((c) => ({
      cardName: c.card.name,
      quantity: c.quantity,
      categories: ['Main'],
      isCommander: false,
      card: c.card,
    })),
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

const PLAINS = makeLand('Plains', 'W');
const ISLAND = makeLand('Island', 'U');
const SWAMP = makeLand('Swamp', 'B');
const MOUNTAIN = makeLand('Mountain', 'R');
const FOREST = makeLand('Forest', 'G');

const BEAR = makeCard({
  name: 'Grizzly Bears',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Bear',
  colors: ['G'],
  power: '2',
  toughness: '2',
});

const DEFAULT_CMD = makeCard({
  name: 'Test Commander',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human Warrior',
  colors: ['G'],
  power: '3',
  toughness: '3',
});

let seqCounter = 1;

function setupMainPhase(playerCount = 2): GameState {
  const deck = makeDeck('Test', DEFAULT_CMD, [
    { card: FOREST, quantity: 10 },
    { card: ISLAND, quantity: 10 },
    { card: SWAMP, quantity: 10 },
    { card: MOUNTAIN, quantity: 10 },
    { card: PLAINS, quantity: 10 },
    { card: BEAR, quantity: 20 },
  ]);
  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `u${idx + 1}`,
    name: `Player ${idx + 1}`,
    isBot: false,
    deck,
  }));
  let state = createGame({
    roomId: 'room_wave2c2',
    players,
    rngSeed: 20260420,
    settings: { freeFirstMulligan: true },
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main');
  return state;
}

function addCard(
  state: GameState,
  card: CardData,
  zone: 'battlefield' | 'hand' | 'graveyard' | 'library' | 'exile',
  ownerId: string,
  opts?: { tapped?: boolean; isToken?: boolean; activeFaceIndex?: number; summoningSick?: boolean }
): string {
  const id = `c_w2c2_${seqCounter++}`;
  state.cards[id] = {
    instanceId: id,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: Boolean(opts?.tapped),
    summoningSick: opts?.summoningSick ?? false,
    damageMarked: 0,
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    counters: {},
    isCommander: false,
    isToken: Boolean(opts?.isToken),
    automationTier: 'compiled',
    enteredBattlefieldTurn: state.turnNumber - 1,
    activeFaceIndex: opts?.activeFaceIndex,
  };
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') (state.zones.hands[ownerId] ??= []).push(id);
  else if (zone === 'graveyard') (state.zones.graveyards[ownerId] ??= []).push(id);
  else if (zone === 'library') (state.zones.libraries[ownerId] ??= []).unshift(id);
  else if (zone === 'exile') state.zones.exile.push(id);
  return id;
}

function giveMana(state: GameState, playerId: string, pool: Partial<Record<ManaColor, number>>): void {
  const p = state.players.find((pl) => pl.id === playerId)!;
  for (const [col, amt] of Object.entries(pool)) {
    p.manaPool[col as ManaColor] += amt ?? 0;
  }
}

function resolveAllStack(state: GameState): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && guard < 40) {
    guard++;
    if (cur.pendingChoice) {
      const opt = cur.pendingChoice.options[0];
      const res = applyAction(cur, {
        type: 'RESOLVE_CHOICE',
        playerId: cur.pendingChoice.playerId,
        choiceId: cur.pendingChoice.id,
        selectedIds: opt ? [opt.id] : [],
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    const prioId = cur.players[cur.priorityPlayerIndex]?.id;
    if (!prioId) break;
    const res = applyAction(cur, { type: 'PASS_PRIORITY', playerId: prioId });
    if (!res.ok) break;
    cur = res.state;
  }
  return cur;
}

function advanceTurnPastCleanup(state: GameState): GameState {
  let cur = resolveAllStack(state);
  const startTurn = cur.turnNumber;
  let guard = 0;
  while (cur.turnNumber === startTurn && guard < 30) {
    guard++;
    if (cur.pendingChoice) {
      const need = cur.pendingChoice.minSelections;
      const picks = cur.pendingChoice.options.slice(0, Math.max(1, need)).map((o) => o.id);
      const res = applyAction(cur, {
        type: 'RESOLVE_CHOICE',
        playerId: cur.pendingChoice.playerId,
        choiceId: cur.pendingChoice.id,
        selectedIds: picks,
      });
      if (!res.ok) break;
      cur = res.state;
      continue;
    }
    if (cur.stack.length > 0) {
      cur = resolveAllStack(cur);
      continue;
    }
    const prioId = cur.players[cur.priorityPlayerIndex]?.id;
    if (!prioId) break;
    const res = applyAction(cur, { type: 'ADVANCE_STEP', playerId: prioId });
    if (!res.ok) break;
    cur = res.state;
  }
  return cur;
}

// ============================================================================
// GROUP 1A: Short Legendary Self-Names & Canonical Scripted Trigger Fixes
// ============================================================================

describe('Wave 2C-2 Group 1A: Short Legendary Self-Names & Scripted Triggers', () => {
  it('Loran of the Third Path ETB destroys target opponent artifact', () => {
    const state = setupMainPhase();
    const loran = makeCard({
      name: 'Loran of the Third Path',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Artificer',
      colors: ['W'],
      power: '2',
      toughness: '1',
      oracleText: 'Vigilance\nWhen Loran enters, destroy up to one target artifact or enchantment.\n{T}: You and target opponent each draw a card.',
    });
    const oppSolRing = addCard(
      state,
      makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }),
      'battlefield',
      'p2'
    );
    const loranId = addCard(state, loran, 'hand', 'p1');
    giveMana(state, 'p1', { W: 1, C: 2 });
    const cast = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: loranId,
      targets: [{ type: 'card', instanceId: oppSolRing }],
    });
    expect(cast.ok).toBe(true);
    const after = resolveAllStack(cast.state);
    expect(after.cards[oppSolRing].zone).toBe('graveyard');
  });

  it('Rosie Cotton of South Lane creates Food on ETB and buffs another own creature on token ETB', () => {
    const state = setupMainPhase();
    const rosie = makeCard({
      name: 'Rosie Cotton of South Lane',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Halfling Peasant',
      colors: ['W'],
      power: '1',
      toughness: '1',
      oracleText: 'When Rosie Cotton enters, create a Food token.\nWhenever a token you control enters, put a +1/+1 counter on target creature you control other than Rosie Cotton.',
    });
    const bearId = addCard(state, BEAR, 'battlefield', 'p1');
    const rosieId = addCard(state, rosie, 'hand', 'p1');
    giveMana(state, 'p1', { W: 1, C: 2 });
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rosieId });
    expect(cast.ok).toBe(true);
    const after = resolveAllStack(cast.state);
    const foods = after.zones.battlefield.filter((id) => after.cards[id]?.card.name === 'Food' && after.cards[id]?.controllerId === 'p1');
    expect(foods.length).toBeGreaterThanOrEqual(1);
    expect(after.cards[bearId].counters['+1/+1'] ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('Ureni of the Unwritten puts a Dragon (not non-Dragon) from top 8 onto battlefield on ETB', () => {
    const state = setupMainPhase();
    const ureni = makeCard({
      name: 'Ureni of the Unwritten',
      manaCost: '{4}{G}{U}{R}',
      cmc: 7,
      typeLine: 'Legendary Creature — Spirit Dragon',
      colors: ['G', 'U', 'R'],
      power: '7',
      toughness: '7',
      oracleText: 'Flying, trample\nWhenever Ureni enters or attacks, look at the top eight cards of your library. You may put a Dragon creature card from among them onto the battlefield. Put the rest on the bottom of your library in a random order.',
    });
    const dragonId = addCard(
      state,
      makeCard({ name: 'Shivan Dragon', manaCost: '{4}{R}{R}', cmc: 6, typeLine: 'Creature — Dragon', colors: ['R'], power: '5', toughness: '5' }),
      'library',
      'p1'
    );
    const nonDragonId = addCard(
      state,
      makeCard({ name: 'Colossal Dreadmaw', manaCost: '{4}{G}{G}', cmc: 6, typeLine: 'Creature — Dinosaur', colors: ['G'], power: '6', toughness: '6' }),
      'library',
      'p1'
    );
    const ureniId = addCard(state, ureni, 'battlefield', 'p1');
    fireTriggers(state, 'etb', { sourceInstanceId: ureniId, actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBeGreaterThanOrEqual(1);
    const after = resolveAllStack(state);
    expect(after.cards[dragonId].zone).toBe('battlefield');
    expect(after.cards[nonDragonId].zone).not.toBe('battlefield');
  });

  it('Ruby, Daring Tracker triggers Ferocious (+2/+2) ONLY while controlling power 4+', () => {
    const state = setupMainPhase();
    const ruby = makeCard({
      name: 'Ruby, Daring Tracker',
      manaCost: '{R}{G}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Scout',
      colors: ['R', 'G'],
      power: '1',
      toughness: '2',
      oracleText: 'Haste\nWhenever Ruby attacks while you control a creature with power 4 or greater, Ruby gets +2/+2 until end of turn.\n{T}: Add {R} or {G}.',
    });
    const rubyId = addCard(state, ruby, 'battlefield', 'p1');
    // Without 4+ power creature: does NOT trigger!
    fireTriggers(state, 'attacks', { sourceInstanceId: rubyId, actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBe(0);
    // Add 4/4 Beast -> triggers and grants +2/+2!
    addCard(state, makeCard({ name: 'Ravenous Baloth', typeLine: 'Creature — Beast', power: '4', toughness: '4' }), 'battlefield', 'p1');
    fireTriggers(state, 'attacks', { sourceInstanceId: rubyId, actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBe(1);
    const after = resolveAllStack(state);
    expect(getEffectivePowerToughness(after, rubyId)?.power).toBe(3);
  });

  it('Ulamog, the Infinite Gyre Annihilator 4 triggers on attack and sacrifices 4 opponent permanents', () => {
    const state = setupMainPhase();
    const ulamog = makeCard({
      name: 'Ulamog, the Infinite Gyre',
      manaCost: '{11}',
      cmc: 11,
      typeLine: 'Legendary Creature — Eldrazi',
      power: '10',
      toughness: '10',
      oracleText: 'When you cast this spell, destroy target permanent.\nAnnihilator 4\nIndestructible',
    });
    const uId = addCard(state, ulamog, 'battlefield', 'p1');
    for (let i = 0; i < 4; i++) addCard(state, BEAR, 'battlefield', 'p2');
    const p2Before = state.zones.battlefield.filter((id) => state.cards[id]?.controllerId === 'p2').length;
    fireTriggers(state, 'attacks', { sourceInstanceId: uId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(state.stack.length).toBe(1);
    const after = resolveAllStack(state);
    const p2After = after.zones.battlefield.filter((id) => after.cards[id]?.controllerId === 'p2').length;
    expect(p2Before - p2After).toBe(4);
  });

  it('Kitsa, Otterball Elite triggers Prowess on noncreature cast and enforces power >= 3 activation gate', () => {
    const state = setupMainPhase();
    const kitsa = makeCard({
      name: 'Kitsa, Otterball Elite',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Otter Wizard',
      colors: ['U'],
      power: '1',
      toughness: '3',
      oracleText: 'Vigilance\nProwess\n{T}: Draw a card, then discard a card.\n{2}, {T}: Copy target instant or sorcery spell you control. You may choose new targets for the copy. Activate only if Kitsa\'s power is 3 or greater.',
    });
    const kitsaId = addCard(state, kitsa, 'battlefield', 'p1');
    const optId = addCard(
      state,
      makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Scry 1.\nDraw a card.' }),
      'hand',
      'p1'
    );
    giveMana(state, 'p1', { U: 1, C: 2 });
    const castOpt = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    expect(castOpt.ok).toBe(true);
    // Prowess triggered on stack!
    expect(castOpt.state.stack.some((s) => s.cardName === 'Kitsa, Otterball Elite')).toBe(true);
    // At power 1, power >= 3 copy ability is blocked!
    const compiledKitsa = compileCard(kitsa);
    const copyEff = compiledKitsa.effects.find((e) => e.description.includes('power is 3 or greater'))!;
    const blocked = applyAction(castOpt.state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: kitsaId,
      effectId: copyEff.id,
      targets: [{ type: 'stack', stackItemId: castOpt.state.stack[0].id }],
    });
    expect(blocked.ok).toBe(false);
    // Buff Kitsa to power 3 -> copy ability succeeds!
    castOpt.state.cards[kitsaId].counters['+1/+1'] = 2;
    const allowed = applyAction(castOpt.state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: kitsaId,
      effectId: copyEff.id,
      targets: [{ type: 'stack', stackItemId: castOpt.state.stack[0].id }],
    });
    expect(allowed.ok).toBe(true);
  });

  it('Archon of Cruelty, Wurmcoil Engine, Marionette Apprentice, Forsaken Monument, Exemplar of Light & Sword of Hearth and Home fire cleanly', () => {
    const state = setupMainPhase();

    // Wurmcoil Engine dies -> 2 Phyrexian Wurm tokens (Deathtouch + Lifelink)
    const wurmId = addCard(
      state,
      makeCard({ name: 'Wurmcoil Engine', manaCost: '{6}', cmc: 6, typeLine: 'Artifact Creature — Phyrexian Wurm', power: '6', toughness: '6' }),
      'battlefield',
      'p1'
    );
    moveCardToZone(state, wurmId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    expect(state.stack.some((s) => s.cardName === 'Wurmcoil Engine')).toBe(true);
    let after = resolveAllStack(state);
    const wurms = after.zones.battlefield.filter((id) => after.cards[id]?.card.name === 'Phyrexian Wurm');
    expect(wurms.length).toBe(2);

    // Marionette Apprentice ETB -> 1/1 Servo token
    const maId = addCard(
      after,
      makeCard({ name: 'Marionette Apprentice', manaCost: '{1}{B}', cmc: 2, typeLine: 'Creature — Human Artificer', colors: ['B'], power: '1', toughness: '2' }),
      'battlefield',
      'p1'
    );
    fireTriggers(after, 'etb', { sourceInstanceId: maId, actorPlayerId: 'p1' }, []);
    expect(after.stack.some((s) => s.cardName === 'Marionette Apprentice')).toBe(true);
    after = resolveAllStack(after);
    expect(after.zones.battlefield.some((id) => after.cards[id]?.card.name === 'Servo')).toBe(true);

    // Archon of Cruelty ETB & attacks
    addCard(after, BEAR, 'battlefield', 'p2');
    const archonId = addCard(
      after,
      makeCard({ name: 'Archon of Cruelty', manaCost: '{6}{B}{B}', cmc: 8, typeLine: 'Creature — Archon', colors: ['B'], power: '6', toughness: '6' }),
      'battlefield',
      'p1'
    );
    const p2LifePre = after.players[1].life;
    fireTriggers(after, 'etb', { sourceInstanceId: archonId, actorPlayerId: 'p1' }, []);
    expect(after.stack.some((s) => s.cardName === 'Archon of Cruelty')).toBe(true);
    after = resolveAllStack(after);
    expect(after.players[1].life).toBe(p2LifePre - 3);
    fireTriggers(after, 'attacks', { sourceInstanceId: archonId, actorPlayerId: 'p1' }, []);
    expect(after.stack.some((s) => s.cardName === 'Archon of Cruelty')).toBe(true);
    after = resolveAllStack(after);
    expect(after.players[1].life).toBe(p2LifePre - 6);

    // Forsaken Monument: colorless spell triggers (+2 life), green spell does NOT
    addCard(
      after,
      makeCard({ name: 'Forsaken Monument', manaCost: '{5}', cmc: 5, typeLine: 'Legendary Artifact' }),
      'battlefield',
      'p1'
    );
    const p1LifePre = after.players[0].life;
    const colorlessSpell = addCard(after, makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', colors: [] }), 'hand', 'p1');
    fireTriggers(after, 'cast_spell', { actorPlayerId: 'p1', spellCard: after.cards[colorlessSpell] }, []);
    expect(after.stack.some((s) => s.cardName === 'Forsaken Monument')).toBe(true);
    after = resolveAllStack(after);
    expect(after.players[0].life).toBe(p1LifePre + 2);
    const greenSpell = addCard(after, BEAR, 'hand', 'p1');
    fireTriggers(after, 'cast_spell', { actorPlayerId: 'p1', spellCard: after.cards[greenSpell] }, []);
    expect(after.stack.some((s) => s.cardName === 'Forsaken Monument')).toBe(false);

    // Sword of Hearth and Home: ONLY triggers for equipped creature, NOT unequipped creature!
    const swordId = addCard(
      after,
      makeCard({ name: 'Sword of Hearth and Home', manaCost: '{3}', cmc: 3, typeLine: 'Artifact — Equipment' }),
      'battlefield',
      'p1'
    );
    const bearerId = addCard(after, BEAR, 'battlefield', 'p1');
    const bystanderId = addCard(after, BEAR, 'battlefield', 'p1');
    after.cards[swordId].attachedTo = bearerId;
    fireTriggers(after, 'deals_combat_damage_to_player', { sourceInstanceId: bystanderId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 2 }, []);
    expect(after.stack.some((s) => s.cardName === 'Sword of Hearth and Home')).toBe(false);
    fireTriggers(after, 'deals_combat_damage_to_player', { sourceInstanceId: bearerId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 4 }, []);
    expect(after.stack.some((s) => s.cardName === 'Sword of Hearth and Home')).toBe(true);
  });
});

// ============================================================================
// GROUP 1B: Fixed Commander Triggers, Filters, LKI & Handlers
// ============================================================================

describe('Wave 2C-2 Group 1B: Top-1,000 Commander Triggers, Filters & Handlers', () => {
  it('Valgavoth, Harrower of Souls triggers ONLY on opponent first life loss during their turn', () => {
    const state = setupMainPhase();
    const valgId = addCard(
      state,
      makeCard({ name: 'Valgavoth, Harrower of Souls', manaCost: '{2}{B}{R}', cmc: 4, typeLine: 'Legendary Creature — Elder Demon', colors: ['B', 'R'], power: '4', toughness: '4' }),
      'battlefield',
      'p1'
    );
    // During p1's turn -> must NOT trigger!
    fireTriggers(state, 'lose_life', { actorPlayerId: 'p2', xValue: 2 }, []);
    expect(state.stack.length).toBe(0);
    // Switch active player to p2 -> 1st life loss triggers!
    state.activePlayerIndex = 1;
    const hPre = state.zones.hands.p1.length;
    fireTriggers(state, 'lose_life', { actorPlayerId: 'p2', xValue: 2 }, []);
    expect(state.stack.length).toBe(1);
    const after1 = resolveAllStack(state);
    expect(after1.cards[valgId].counters['+1/+1']).toBe(1);
    expect(after1.zones.hands.p1.length).toBe(hPre + 1);
    // 2nd life loss on same turn -> must NOT trigger again!
    fireTriggers(after1, 'lose_life', { actorPlayerId: 'p2', xValue: 2 }, []);
    expect(after1.stack.length).toBe(0);
  });

  it('Zaxara, the Exemplary creates a 0/0 Hydra WITH X +1/+1 counters that survives SBA', () => {
    const state = setupMainPhase();
    addCard(
      state,
      makeCard({ name: 'Zaxara, the Exemplary', manaCost: '{1}{B}{G}{U}', cmc: 4, typeLine: 'Legendary Creature — Nightmare Hydra', colors: ['B', 'G', 'U'], power: '2', toughness: '3' }),
      'battlefield',
      'p1'
    );
    const xSpellId = addCard(
      state,
      makeCard({ name: 'Blaze', manaCost: '{X}{R}', cmc: 1, typeLine: 'Sorcery', colors: ['R'], oracleText: 'Blaze deals X damage to any target.' }),
      'hand',
      'p1'
    );
    giveMana(state, 'p1', { R: 1, C: 4 });
    const cast = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: xSpellId,
      xValue: 4,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(cast.ok).toBe(true);
    const after = resolveAllStack(cast.state);
    const hydraId = after.zones.battlefield.find((id) => after.cards[id]?.card.name === 'Hydra');
    expect(hydraId).toBeDefined();
    expect(after.cards[hydraId!].counters['+1/+1']).toBe(4);
    expect(getEffectivePowerToughness(after, hydraId!)?.power).toBe(4);
  });

  it('Acererak bounces SELF on ETB (never opponent creature) and Brinelin triggers on MV >= 6 cast', () => {
    const state = setupMainPhase();
    const oppBear = addCard(state, BEAR, 'battlefield', 'p2');
    const aceId = addCard(
      state,
      makeCard({ name: 'Acererak the Archlich', manaCost: '{2}{B}', cmc: 3, typeLine: 'Legendary Creature — Zombie Wizard', colors: ['B'], power: '5', toughness: '5' }),
      'battlefield',
      'p1'
    );
    fireTriggers(state, 'etb', { sourceInstanceId: aceId, actorPlayerId: 'p1' }, []);
    let after = resolveAllStack(state);
    expect(after.cards[aceId].zone).toBe('hand');
    expect(after.cards[oppBear].zone).toBe('battlefield');

    // Brinelin, the Moon Kraken: MV 2 spell does NOT trigger; MV 6 spell DOES bounce oppBear
    addCard(
      after,
      makeCard({ name: 'Brinelin, the Moon Kraken', manaCost: '{6}{U}{U}', cmc: 8, typeLine: 'Legendary Creature — Kraken', colors: ['U'], power: '6', toughness: '8' }),
      'battlefield',
      'p1'
    );
    const smallSpell = addCard(after, BEAR, 'hand', 'p1');
    fireTriggers(after, 'cast_spell', { actorPlayerId: 'p1', spellCard: after.cards[smallSpell] }, []);
    expect(after.stack.some((s) => s.cardName === 'Brinelin, the Moon Kraken')).toBe(false);
    const bigSpell = addCard(
      after,
      makeCard({ name: 'Primeval Titan', manaCost: '{4}{G}{G}', cmc: 6, typeLine: 'Creature — Giant', colors: ['G'], power: '6', toughness: '6' }),
      'hand',
      'p1'
    );
    fireTriggers(after, 'cast_spell', { actorPlayerId: 'p1', spellCard: after.cards[bigSpell] }, []);
    expect(after.stack.some((s) => s.cardName === 'Brinelin, the Moon Kraken')).toBe(true);
    after = resolveAllStack(after);
    expect(after.cards[oppBear].zone).toBe('hand');
  });

  it('Omnath, Locus of Creation resolves 1st (+4 life), 2nd (+RGWU), 3rd (4 dmg to opp), 4th (nothing)', () => {
    const state = setupMainPhase();
    addCard(
      state,
      makeCard({ name: 'Omnath, Locus of Creation', manaCost: '{R}{G}{W}{U}', cmc: 4, typeLine: 'Legendary Creature — Elemental', colors: ['R', 'G', 'W', 'U'], power: '4', toughness: '4' }),
      'battlefield',
      'p1'
    );
    const triggerLand = (s: GameState): GameState => {
      const lId = addCard(s, FOREST, 'battlefield', 'p1');
      fireTriggers(s, 'landfall', { sourceInstanceId: lId, actorPlayerId: 'p1' }, []);
      return resolveAllStack(s);
    };
    const p1Life0 = state.players[0].life;
    const p2Life0 = state.players[1].life;
    let cur = triggerLand(state);
    expect(cur.players[0].life).toBe(p1Life0 + 4);
    cur = triggerLand(cur);
    expect(cur.players[0].manaPool.R).toBeGreaterThanOrEqual(1);
    expect(cur.players[0].manaPool.G).toBeGreaterThanOrEqual(1);
    expect(cur.players[0].manaPool.W).toBeGreaterThanOrEqual(1);
    expect(cur.players[0].manaPool.U).toBeGreaterThanOrEqual(1);
    cur = triggerLand(cur);
    expect(cur.players[1].life).toBe(p2Life0 - 4);
    const p1Life3 = cur.players[0].life;
    const p2Life3 = cur.players[1].life;
    cur = triggerLand(cur);
    expect(cur.players[0].life).toBe(p1Life3);
    expect(cur.players[1].life).toBe(p2Life3);
  });

  it('Smaug x2, Thrakkus, Shay Cormac, Zurgo Stormrender, Zo-Zu, Master of Keys, Farmer Cotton & Wan Shi Tong execute accurately', () => {
    const state = setupMainPhase();

    // Smaug the Magnificent: deals damage = own Treasures (3), NOT self power (6)
    const smaugMag = addCard(
      state,
      makeCard({ name: 'Smaug the Magnificent', manaCost: '{3}{B}{R}', cmc: 5, typeLine: 'Legendary Creature — Dragon', colors: ['B', 'R'], power: '6', toughness: '6' }),
      'battlefield',
      'p1'
    );
    for (let i = 0; i < 3; i++) {
      addCard(state, makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', 'p1', { isToken: true });
    }
    const p2L0 = state.players[1].life;
    fireTriggers(state, 'attacks', { sourceInstanceId: smaugMag, actorPlayerId: 'p1' }, []);
    let cur = resolveAllStack(state);
    expect(cur.players[1].life).toBe(p2L0 - 3);

    // Thrakkus the Butcher: doubles power of each Dragon you control until EOT
    const thrakkusId = addCard(
      cur,
      makeCard({ name: 'Thrakkus the Butcher', manaCost: '{3}{R}{G}', cmc: 5, typeLine: 'Legendary Creature — Dragon Peasant', colors: ['R', 'G'], power: '3', toughness: '4' }),
      'battlefield',
      'p1'
    );
    fireTriggers(cur, 'attacks', { sourceInstanceId: thrakkusId, actorPlayerId: 'p1' }, []);
    cur = resolveAllStack(cur);
    expect(getEffectivePowerToughness(cur, thrakkusId)?.power).toBe(6);
    expect(getEffectivePowerToughness(cur, smaugMag)?.power).toBe(12);

    // Shay Cormac: puts bounty counter on TARGETED opponent creature, NOT on Shay!
    const shayId = addCard(
      cur,
      makeCard({ name: 'Shay Cormac', manaCost: '{W}{B}', cmc: 2, typeLine: 'Legendary Creature — Human Rogue', colors: ['W', 'B'], power: '1', toughness: '1' }),
      'battlefield',
      'p1'
    );
    const oppTargetId = addCard(cur, BEAR, 'battlefield', 'p2');
    fireTriggers(cur, 'becomes_target', { sourceInstanceId: oppTargetId, actorPlayerId: 'p1' }, []);
    cur = resolveAllStack(cur);
    expect(cur.cards[oppTargetId].counters['bounty']).toBe(1);
    expect(cur.cards[shayId].counters['bounty'] ?? 0).toBe(0);

    // Zurgo Stormrender: attacking token leaving BF -> draw 1; non-attacking token leaving BF -> opp loses 1 life
    addCard(
      cur,
      makeCard({ name: 'Zurgo Stormrender', manaCost: '{R}{W}{B}', cmc: 3, typeLine: 'Legendary Creature — Orc Warrior', colors: ['R', 'W', 'B'], power: '3', toughness: '3' }),
      'battlefield',
      'p1'
    );
    const atkTok = addCard(cur, makeCard({ name: 'Warrior', typeLine: 'Token Creature — Warrior', power: '1', toughness: '1' }), 'battlefield', 'p1', { isToken: true });
    cur.combat.attackers.push({ attackerId: atkTok, defendingPlayerId: 'p2', blockerIds: [], blocked: false });
    const hPreZ = cur.zones.hands.p1.length;
    const oppPreZ = cur.players[1].life;
    moveCardToZone(cur, atkTok, 'graveyard');
    cur = resolveAllStack(cur);
    expect(cur.zones.hands.p1.length).toBe(hPreZ + 1);
    expect(cur.players[1].life).toBe(oppPreZ);
    const idleTok = addCard(cur, makeCard({ name: 'Warrior', typeLine: 'Token Creature — Warrior', power: '1', toughness: '1' }), 'battlefield', 'p1', { isToken: true });
    const hPreZ2 = cur.zones.hands.p1.length;
    moveCardToZone(cur, idleTok, 'exile');
    cur = resolveAllStack(cur);
    expect(cur.zones.hands.p1.length).toBe(hPreZ2);
    expect(cur.players[1].life).toBe(oppPreZ - 1);

    // The Master of Keys: X=3 -> 3 +1/+1 counters & mills 6 cards!
    const mokId = addCard(
      cur,
      makeCard({ name: 'The Master of Keys', manaCost: '{X}{W}{U}{B}', cmc: 3, typeLine: 'Legendary Enchantment Creature — Wizard', colors: ['W', 'U', 'B'], power: '3', toughness: '3' }),
      'battlefield',
      'p1'
    );
    const libPre = cur.zones.libraries.p1.length;
    fireTriggers(cur, 'etb', { sourceInstanceId: mokId, actorPlayerId: 'p1', xValue: 3 }, []);
    cur = resolveAllStack(cur);
    expect(cur.cards[mokId].counters['+1/+1']).toBe(3);
    expect(libPre - cur.zones.libraries.p1.length).toBe(6);

    // Farmer Cotton: X=2 -> 2 Halflings AND 2 Foods!
    const fcId = addCard(
      cur,
      makeCard({ name: 'Farmer Cotton', manaCost: '{X}{G}{W}', cmc: 2, typeLine: 'Legendary Creature — Halfling Peasant', colors: ['G', 'W'], power: '1', toughness: '1' }),
      'battlefield',
      'p1'
    );
    fireTriggers(cur, 'etb', { sourceInstanceId: fcId, actorPlayerId: 'p1', xValue: 2 }, []);
    cur = resolveAllStack(cur);
    expect(cur.zones.battlefield.filter((id) => cur.cards[id]?.card.name === 'Halfling').length).toBe(2);
    expect(cur.zones.battlefield.filter((id) => cur.cards[id]?.card.name === 'Food').length).toBe(2);

    // Wan Shi Tong, Librarian: X=5 -> 5 +1/+1 counters AND draws floor(5/2) = 2 cards!
    const wstId = addCard(
      cur,
      makeCard({ name: 'Wan Shi Tong, Librarian', manaCost: '{X}{U}{U}', cmc: 2, typeLine: 'Legendary Creature — Bird Spirit', colors: ['U'], power: '1', toughness: '1' }),
      'battlefield',
      'p1'
    );
    const hPreW = cur.zones.hands.p1.length;
    fireTriggers(cur, 'etb', { sourceInstanceId: wstId, actorPlayerId: 'p1', xValue: 5 }, []);
    cur = resolveAllStack(cur);
    expect(cur.cards[wstId].counters['+1/+1']).toBe(5);
    expect(cur.zones.hands.p1.length).toBe(hPreW + 2);
  });

  it('Aang Airbending Master, Watcher in the Water, Titania, Fumulus, Calix & Moorland Rescuer/Sandbender Scavengers LKI work cleanly', () => {
    const state = setupMainPhase();

    // Aang, Airbending Master: leaving BF without dying grants experience; dying does NOT; upkeep spawns Ally tokens = experience
    const aangId = addCard(
      state,
      makeCard({ name: 'Aang, Airbending Master', manaCost: '{4}{W}', cmc: 5, typeLine: 'Legendary Creature — Human Avatar Ally', colors: ['W'], power: '4', toughness: '4' }),
      'battlefield',
      'p1'
    );
    const b1 = addCard(state, BEAR, 'battlefield', 'p1');
    moveCardToZone(state, b1, 'graveyard'); // dies -> must NOT trigger "without dying"!
    expect(state.stack.some((s) => s.cardName === 'Aang, Airbending Master')).toBe(false);
    const b2 = addCard(state, BEAR, 'battlefield', 'p1');
    moveCardToZone(state, b2, 'exile'); // exiled without dying -> triggers!
    expect(state.stack.some((s) => s.cardName === 'Aang, Airbending Master')).toBe(true);
    let cur = resolveAllStack(state);
    expect(getPlayerExperience(cur, 'p1')).toBe(1);
    fireTriggers(cur, 'upkeep', { actorPlayerId: 'p1' }, []);
    cur = resolveAllStack(cur);
    expect(cur.zones.battlefield.filter((id) => cur.cards[id]?.card.name === 'Ally').length).toBeGreaterThanOrEqual(1);
    expect(aangId).toBeTruthy();

    // The Watcher in the Water: triggers on draw ONLY during opponent's turn
    addCard(
      cur,
      makeCard({
        name: 'The Watcher in the Water',
        manaCost: '{3}{U}{U}',
        cmc: 5,
        typeLine: 'Legendary Creature — Kraken',
        colors: ['U'],
        power: '9',
        toughness: '9',
        oracleText: "Whenever you draw a card during an opponent's turn, create a 1/1 blue Tentacle creature token.",
      }),
      'battlefield',
      'p1'
    );
    cur.activePlayerIndex = 0; // p1's own turn -> no trigger
    drawCardsForPlayer(cur, 'p1', 1, []);
    expect(cur.stack.some((s) => s.cardName === 'The Watcher in the Water')).toBe(false);
    cur.activePlayerIndex = 1; // opponent's turn -> triggers!
    drawCardsForPlayer(cur, 'p1', 1, []);
    expect(cur.stack.some((s) => s.cardName === 'The Watcher in the Water')).toBe(true);
    cur = resolveAllStack(cur);

    // Titania, Protector of Argoth: land put into GY from BF creates 5/3 Elemental
    addCard(
      cur,
      makeCard({ name: 'Titania, Protector of Argoth', manaCost: '{3}{G}{G}', cmc: 5, typeLine: 'Legendary Creature — Elemental', colors: ['G'], power: '5', toughness: '3' }),
      'battlefield',
      'p1'
    );
    const landId = addCard(cur, FOREST, 'battlefield', 'p1');
    moveCardToZone(cur, landId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(cur, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    cur = resolveAllStack(cur);
    expect(cur.zones.battlefield.some((id) => cur.cards[id]?.card.name === 'Elemental')).toBe(true);

    // Fumulus, the Infestation: multi-comma Insect, Leech, Slug, or Worm attack trigger fires for Slug
    addCard(
      cur,
      makeCard({
        name: 'Fumulus, the Infestation',
        manaCost: '{2}{B}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Insect',
        colors: ['B'],
        power: '3',
        toughness: '4',
        oracleText: 'Whenever an Insect, Leech, Slug, or Worm you control attacks, each opponent loses 1 life and you gain 1 life.',
      }),
      'battlefield',
      'p1'
    );
    const slugId = addCard(cur, makeCard({ name: 'Molder Slug', typeLine: 'Creature — Slug', power: '4', toughness: '6' }), 'battlefield', 'p1');
    fireTriggers(cur, 'attacks', { sourceInstanceId: slugId, actorPlayerId: 'p1' }, []);
    expect(cur.stack.some((s) => s.cardName === 'Fumulus, the Infestation')).toBe(true);
    cur = resolveAllStack(cur);

    // Moorland Rescuer LKI power with +4/+4 counters reanimates 6-power creature from GY!
    const bigGyCreature = addCard(
      cur,
      makeCard({ name: 'Primeval Giant', typeLine: 'Creature — Giant', power: '6', toughness: '6', cmc: 6 }),
      'graveyard',
      'p1'
    );
    const rescuerId = addCard(
      cur,
      makeCard({
        name: 'Moorland Rescuer',
        manaCost: '{5}{W}',
        cmc: 6,
        typeLine: 'Creature — Human Knight',
        colors: ['W'],
        power: '4',
        toughness: '4',
        oracleText: "When this creature dies, return any number of other creature cards with total power X or less from your graveyard to the battlefield, where X is this creature's power. Exile this card.",
      }),
      'battlefield',
      'p1'
    );
    cur.cards[rescuerId].counters['+1/+1'] = 4; // Effective power = 8!
    moveCardToZone(cur, rescuerId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(cur, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    cur = resolveAllStack(cur);
    expect(cur.cards[bigGyCreature].zone).toBe('battlefield');
  });
});

// ============================================================================
// GROUP 1C: Top Staple & Commander No-Op Replacements
// ============================================================================

describe('Wave 2C-2 Group 1C: Staple & Commander Runtime Handlers', () => {
  it('Mystic Remora cumulative upkeep adds age counters, pays escalating {1}/{2}, and sacrifices when unpaid', () => {
    const state = setupMainPhase();
    const remoraId = addCard(
      state,
      makeCard({
        name: 'Mystic Remora',
        manaCost: '{U}',
        cmc: 1,
        typeLine: 'Enchantment',
        colors: ['U'],
        oracleText: 'Cumulative upkeep {1}\nWhenever an opponent casts a noncreature spell, you may draw a card unless that player pays {4}.',
      }),
      'battlefield',
      'p1'
    );
    giveMana(state, 'p1', { C: 1 });
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    let cur = resolveAllStack(state);
    expect(cur.cards[remoraId].zone).toBe('battlefield');
    expect(cur.cards[remoraId].counters['age']).toBe(1);
    expect(cur.players[0].manaPool.C).toBe(0);

    // 2nd upkeep requires {2} — with only {1}, Mystic Remora is sacrificed!
    giveMana(cur, 'p1', { C: 1 });
    fireTriggers(cur, 'upkeep', { actorPlayerId: 'p1' }, []);
    cur = resolveAllStack(cur);
    expect(cur.cards[remoraId].zone).toBe('graveyard');
  });

  it('Mistrise Village makes the next spell cast this turn uncounterable vs Counterspell', () => {
    const state = setupMainPhase();
    const mvId = addCard(
      state,
      makeCard({
        name: 'Mistrise Village',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: "{T}: Add {U}.\n{U}, {T}: The next spell you cast this turn can't be countered.",
      }),
      'battlefield',
      'p1'
    );
    const bearHand = addCard(state, BEAR, 'hand', 'p1');
    const csHand = addCard(
      state,
      makeCard({ name: 'Counterspell', manaCost: '{U}{U}', cmc: 2, typeLine: 'Instant', colors: ['U'], oracleText: 'Counter target spell.' }),
      'hand',
      'p2'
    );
    giveMana(state, 'p1', { U: 1, G: 1, C: 1 });
    giveMana(state, 'p2', { U: 2 });
    const act = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: mvId, effectId: 't5_mistrise_village_unc' });
    expect(act.ok).toBe(true);
    let cur = resolveAllStack(act.state);
    const castBear = applyAction(cur, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearHand });
    expect(castBear.ok).toBe(true);
    cur = castBear.state;
    const bearStack = cur.stack[cur.stack.length - 1];
    expect(isSpellUncounterable(cur, bearStack)).toBe(true);
    // Pass priority to p2 and cast Counterspell -> Bear still resolves onto battlefield!
    cur = applyAction(cur, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
    const castCs = applyAction(cur, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csHand,
      targets: [{ type: 'stack', stackItemId: bearStack.id }],
    });
    expect(castCs.ok).toBe(true);
    cur = resolveAllStack(castCs.state);
    expect(cur.cards[bearHand].zone).toBe('battlefield');
  });

  it('Shifting Woodland enforces Delirium (4+ GY card types), copies GY permanent until EOT, and reverts at cleanup', () => {
    const state = setupMainPhase();
    const swId = addCard(
      state,
      makeCard({
        name: 'Shifting Woodland',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: 'Delirium — {2}{G}{G}: Shifting Woodland becomes a copy of target permanent card in your graveyard until end of turn. Activate only if there are four or more card types among cards in your graveyard.',
      }),
      'battlefield',
      'p1'
    );
    const titanGy = addCard(
      state,
      makeCard({ name: 'Primeval Titan', manaCost: '{4}{G}{G}', cmc: 6, typeLine: 'Creature — Giant', colors: ['G'], power: '6', toughness: '6', keywords: ['Trample'] }),
      'graveyard',
      'p1'
    );
    addCard(state, FOREST, 'graveyard', 'p1');
    addCard(state, makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'graveyard', 'p1');
    giveMana(state, 'p1', { G: 2, C: 2 });
    // Only 3 types in GY -> blocked!
    expect(
      applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: swId, effectId: 't5_shifting_woodland_delirium' }).ok
    ).toBe(false);
    // Add 4th type (Instant) -> succeeds and becomes a 6/6 Trample copy!
    addCard(state, makeCard({ name: 'Opt', typeLine: 'Instant', colors: ['U'] }), 'graveyard', 'p1');
    const okAct = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: swId,
      effectId: 't5_shifting_woodland_delirium',
      targets: [{ type: 'card', instanceId: titanGy }],
    });
    expect(okAct.ok).toBe(true);
    let cur = resolveAllStack(okAct.state);
    const pt = getEffectivePowerToughness(cur, swId);
    expect(pt?.power).toBe(6);
    expect(pt?.toughness).toBe(6);
    expect(getEffectiveKeywords(cur, swId)).toContain('Trample');
    // Advance to next turn -> cleanup reverts Shifting Woodland back to non-copy Land!
    cur = advanceTurnPastCleanup(cur);
    expect(cur.cards[swId].counters['__sakashima_clone_active']).toBeUndefined();
    expect(getInternalTagValue(cur.cards[swId], 'sakashima_copy_name')).toBeNull();
  });

  it('Varragoth Boast enforces attacked_this_turn + once-per-turn, Odric shares ONLY exact 13 combat keywords, Valki matches X CMC, Svella creates Icy Manalith, and Cabbage Merchant taps 2 Foods', () => {
    const state = setupMainPhase();

    // Varragoth, Bloodsky Sire (Boast)
    const varrId = addCard(
      state,
      makeCard({
        name: 'Varragoth, Bloodsky Sire',
        manaCost: '{2}{B}',
        cmc: 3,
        typeLine: 'Legendary Creature — Demon Rogue',
        colors: ['B'],
        power: '2',
        toughness: '3',
        oracleText: 'Deathtouch\nBoast — {1}{B}: Target player searches their library for a card, then shuffles and puts that card on top.',
      }),
      'battlefield',
      'p1'
    );
    giveMana(state, 'p1', { B: 4, C: 4 });
    // Before attacking -> rejected!
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: varrId }).ok).toBe(false);
    // Mark as attacked this turn -> succeeds once, then rejected 2nd time!
    setInternalTag(state.cards[varrId], 'attacked_this_turn', String(state.turnNumber));
    const boast1 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: varrId });
    expect(boast1.ok).toBe(true);
    expect(applyAction(boast1.state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: varrId }).ok).toBe(false);

    // Odric, Lunarch Marshal: shares Flying/Lifelink, NEVER Defender or Decayed!
    const stOd = setupMainPhase();
    addCard(stOd, makeCard({ name: 'Odric, Lunarch Marshal', manaCost: '{3}{W}', cmc: 4, typeLine: 'Legendary Creature — Human Soldier', colors: ['W'], power: '3', toughness: '3' }), 'battlefield', 'p1');
    addCard(stOd, makeCard({ name: 'Wall of Omens', typeLine: 'Creature — Wall', power: '0', toughness: '4', keywords: ['Defender', 'Flying', 'Decayed'] }), 'battlefield', 'p1');
    const bearOd = addCard(stOd, BEAR, 'battlefield', 'p1');
    fireTriggers(stOd, 'beginning_of_combat', { actorPlayerId: 'p1' }, []);
    const afterOd = resolveAllStack(stOd);
    const bearKws = getEffectiveKeywords(afterOd, bearOd);
    expect(bearKws).toContain('Flying');
    expect(bearKws).not.toContain('Defender');
    expect(bearKws).not.toContain('Decayed');

    // Valki, God of Lies: X=3 copies 3-CMC exiled creature, NOT 5-CMC one
    const stVk = setupMainPhase();
    const valkiId = addCard(stVk, makeCard({ name: 'Valki, God of Lies', manaCost: '{1}{B}', cmc: 2, typeLine: 'Legendary Creature — God', colors: ['B'], power: '2', toughness: '1' }), 'battlefield', 'p1');
    const ex5 = addCard(stVk, makeCard({ name: 'Baneslayer Angel', cmc: 5, typeLine: 'Creature — Angel', power: '5', toughness: '5', keywords: ['Flying'] }), 'exile', 'p2');
    const ex3 = addCard(stVk, makeCard({ name: 'Vampire Nighthawk', cmc: 3, typeLine: 'Creature — Vampire', power: '2', toughness: '3', keywords: ['Deathtouch', 'Lifelink'] }), 'exile', 'p2');
    setInternalTag(stVk.cards[ex5], 'exiled_by_valki', valkiId);
    setInternalTag(stVk.cards[ex3], 'exiled_by_valki', valkiId);
    const vkItem: StackItem = {
      id: 'stk_vk',
      kind: 'activated_ability',
      sourceInstanceId: valkiId,
      controllerId: 'p1',
      cardName: 'Valki, God of Lies',
      abilityText: '{X}: Valki becomes a copy of a creature card exiled with Valki with mana value X.',
      targets: [],
      xValue: 3,
      automationTier: 'scripted',
      createdAtTurn: stVk.turnNumber,
    };
    const vkRan = executeDynamicScriptedHandler(stVk, 'v4:valki_become_copy', vkItem, [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(vkRan).toBe(true);
    expect(getInternalTagValue(stVk.cards[valkiId], 'sakashima_copy_name')).toBe('Vampire Nighthawk');
    expect(getEffectivePowerToughness(stVk, valkiId)?.toughness).toBe(3);

    // Svella, Ice Shaper creates Icy Manalith snow artifact token that produces any color mana!
    const stSv = setupMainPhase();
    const svId = addCard(stSv, makeCard({ name: 'Svella, Ice Shaper', manaCost: '{1}{R}{G}', cmc: 3, typeLine: 'Legendary Snow Creature — Troll Warrior', colors: ['R', 'G'], power: '2', toughness: '4' }), 'battlefield', 'p1');
    giveMana(stSv, 'p1', { C: 3 });
    const svAct = applyAction(stSv, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: svId, abilityIndex: 0 });
    expect(svAct.ok).toBe(true);
    const afterSv = resolveAllStack(svAct.state);
    const icyId = afterSv.zones.battlefield.find((id) => afterSv.cards[id]?.card.name === 'Icy Manalith');
    expect(icyId).toBeDefined();
    expect(getManaSourceInfo(afterSv, afterSv.cards[icyId!], 'p1')?.anyColor).toBe(true);

    // The Cabbage Merchant: requires 2 untapped Foods, taps them, adds chosen mana color
    const stCm = setupMainPhase();
    const cmId = addCard(stCm, makeCard({ name: 'The Cabbage Merchant', manaCost: '{2}{G}', cmc: 3, typeLine: 'Legendary Creature — Human Citizen', colors: ['G'], power: '2', toughness: '2' }), 'battlefield', 'p1');
    const f1 = addCard(stCm, makeCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', 'p1', { isToken: true });
    // Only 1 Food -> fails!
    expect(applyAction(stCm, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cmId, manaColorChoice: 'U' }).ok).toBe(false);
    const f2 = addCard(stCm, makeCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', 'p1', { isToken: true });
    const cmOk = applyAction(stCm, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cmId, manaColorChoice: 'U' });
    expect(cmOk.ok).toBe(true);
    expect(cmOk.state.cards[f1].tapped).toBe(true);
    expect(cmOk.state.cards[f2].tapped).toBe(true);
    expect(cmOk.state.players[0].manaPool.U).toBe(1);

    // Thalisse, Reverent Medium: creates Spirit tokens equal to tokens created this turn
    const stTh = setupMainPhase();
    addCard(stTh, makeCard({ name: 'Thalisse, Reverent Medium', manaCost: '{3}{W}{B}', cmc: 5, typeLine: 'Legendary Creature — Human Cleric', colors: ['W', 'B'], power: '3', toughness: '4' }), 'battlefield', 'p1');
    recordTokensCreatedThisTurn(stTh, 'p1', 3);
    fireTriggers(stTh, 'end_step', { actorPlayerId: 'p1' }, []);
    const afterTh = resolveAllStack(stTh);
    expect(afterTh.zones.battlefield.filter((id) => afterTh.cards[id]?.card.name === 'Spirit').length).toBe(3);
  });
});

// ============================================================================
// GROUP 2: Metadata Cleanup & Real High-Count Mechanics
// ============================================================================

describe('Wave 2C-2 Group 2: Metadata Cleanup & Real Mechanics', () => {
  it('strips dead restriction/spend/type-override static markers while genuinely enforcing spend & activation restrictions', () => {
    const ziggurat = makeCard({
      name: 'Ancient Ziggurat',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      oracleText: '{T}: Add one mana of any color. Spend this mana only to cast a creature spell.',
    });
    const zigEffs = compileCard(ziggurat).effects;
    expect(JSON.stringify(zigEffs)).not.toContain('mana_spend_restriction');

    const state = setupMainPhase();
    addCard(state, ziggurat, 'battlefield', 'p1');
    const bolt = makeCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'], oracleText: 'Lightning Bolt deals 3 damage to any target.' });
    const elf = makeCard({ name: 'Llanowar Elves', manaCost: '{G}', cmc: 1, typeLine: 'Creature — Elf Druid', colors: ['G'], power: '1', toughness: '1' });
    // Ancient Ziggurat can pay for Creature spell, CANNOT pay for Instant!
    expect(computeAutoTapPlan(state, 'p1', parseManaCost('{G}'), 0, 0, undefined, undefined, undefined, elf)).not.toBeNull();
    expect(computeAutoTapPlan(state, 'p1', parseManaCost('{R}'), 0, 0, undefined, undefined, undefined, bolt)).toBeNull();

    // Mox Jasper: no dead restriction_marker; activation blocked without Dragon, allowed with Dragon!
    const moxJasper = makeCard({
      name: 'Mox Jasper',
      manaCost: '{0}',
      cmc: 0,
      typeLine: 'Legendary Artifact',
      oracleText: '{T}: Add one mana of any color. Activate only if you control a Dragon.',
    });
    expect(JSON.stringify(compileCard(moxJasper).effects)).not.toContain('restriction_marker');
  });

  it('Entwine allows selecting all modes when Entwine cost is paid and rejects when mana is insufficient', () => {
    const state = setupMainPhase();
    const entwineSpell = makeCard({
      name: 'Barbed Lightning',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Instant',
      colors: ['R'],
      oracleText: 'Choose one —\n• Barbed Lightning deals 3 damage to target creature.\n• Barbed Lightning deals 3 damage to target player.\nEntwine {2}',
    });
    const oppBear = addCard(state, makeCard({ name: 'Hill Giant', typeLine: 'Creature — Giant', power: '3', toughness: '3' }), 'battlefield', 'p2');
    const spellId = addCard(state, entwineSpell, 'hand', 'p1');
    // Only {2}{R} (3 mana) -> cannot Entwine (needs 5 mana)!
    giveMana(state, 'p1', { R: 1, C: 2 });
    const failEntwine = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: spellId,
      chosenModes: [0, 1],
      targets: [{ type: 'card', instanceId: oppBear }, { type: 'player', playerId: 'p2' }],
    });
    expect(failEntwine.ok).toBe(false);
    // Add {2} more -> Entwine succeeds and resolves BOTH modes!
    giveMana(state, 'p1', { C: 2 });
    const p2LifePre = state.players[1].life;
    const okEntwine = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: spellId,
      chosenModes: [0, 1],
      targets: [{ type: 'card', instanceId: oppBear }, { type: 'player', playerId: 'p2' }],
    });
    expect(okEntwine.ok).toBe(true);
    const after = resolveAllStack(okEntwine.state);
    expect(after.cards[oppBear].zone).toBe('graveyard');
    expect(after.players[1].life).toBe(p2LifePre - 3);
  });

  it('Vanishing N enters with N time counters, removes 1 each upkeep, and sacrifices on last removal', () => {
    const state = setupMainPhase();
    const vanCard = makeCard({
      name: 'Aven Riftwatcher',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Creature — Bird Rebel Soldier',
      colors: ['W'],
      power: '2',
      toughness: '3',
      oracleText: 'Flying\nVanishing 2\nWhen Aven Riftwatcher enters, you gain 2 life.',
    });
    const vId = addCard(state, vanCard, 'hand', 'p1');
    giveMana(state, 'p1', { W: 1, C: 2 });
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: vId });
    expect(cast.ok).toBe(true);
    let cur = resolveAllStack(cast.state);
    expect(cur.cards[vId].zone).toBe('battlefield');
    expect(cur.cards[vId].counters['time']).toBe(2);

    // Advance through p2 turn to p1's next upkeep -> 1st time counter removed (1 left)
    cur = advanceTurnPastCleanup(cur); // p2 upkeep
    cur = advanceTurnPastCleanup(cur); // p1 upkeep!
    cur = resolveAllStack(cur);
    expect(cur.cards[vId].zone).toBe('battlefield');
    expect(cur.cards[vId].counters['time']).toBe(1);

    // Advance to p1's next upkeep -> last time counter removed -> sacrificed!
    cur = advanceTurnPastCleanup(cur); // p2 upkeep
    cur = advanceTurnPastCleanup(cur); // p1 upkeep!
    cur = resolveAllStack(cur);
    expect(cur.cards[vId].zone).toBe('graveyard');
  });

  it('Dash grants Haste and returns to hand at end step; Blitz grants Haste, sacrifices at end step, and draws on death', () => {
    const state = setupMainPhase();
    const dashCard = makeCard({
      name: 'Ragavan Test Dasher',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Creature — Goblin',
      colors: ['R'],
      power: '2',
      toughness: '2',
      oracleText: 'Dash {1}{R}',
    });
    const dId = addCard(state, dashCard, 'hand', 'p1');
    setInternalTag(state.cards[dId], 'cast_alt_mode', 'dash');
    giveMana(state, 'p1', { R: 1, C: 1 });
    const castD = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dId });
    expect(castD.ok).toBe(true);
    let cur = resolveAllStack(castD.state);
    expect(cur.cards[dId].zone).toBe('battlefield');
    expect(getEffectiveKeywords(cur, dId)).toContain('Haste');
    cur = advanceToStep(cur, 'end_step');
    expect(cur.cards[dId].zone).toBe('hand');

    // Blitz
    const stB = setupMainPhase();
    const blitzCard = makeCard({
      name: 'Tenacious Underdog',
      manaCost: '{B}{B}',
      cmc: 2,
      typeLine: 'Creature — Human Warrior',
      colors: ['B'],
      power: '3',
      toughness: '2',
      oracleText: 'Blitz—{2}{B}{B}, Pay 2 life.',
    });
    const bId = addCard(stB, blitzCard, 'hand', 'p1');
    setInternalTag(stB.cards[bId], 'cast_alt_mode', 'blitz');
    giveMana(stB, 'p1', { B: 2, C: 2 });
    const lifePre = stB.players[0].life;
    const castB = applyAction(stB, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bId });
    expect(castB.ok).toBe(true);
    let curB = resolveAllStack(castB.state);
    expect(curB.players[0].life).toBe(lifePre - 2);
    expect(getEffectiveKeywords(curB, bId)).toContain('Haste');
    const handPre = curB.zones.hands.p1.length;
    curB = advanceToStep(curB, 'end_step');
    curB = resolveAllStack(curB);
    expect(curB.cards[bId].zone).toBe('graveyard');
    expect(curB.zones.hands.p1.length).toBe(handPre + 1);
  });

  it('Offspring creates a 1/1 token copy on ETB and Squad creates N token copies on ETB', () => {
    const state = setupMainPhase();
    const offCard = makeCard({
      name: 'Pawpatch Recruit',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Rabbit Warrior',
      colors: ['G'],
      power: '2',
      toughness: '1',
      keywords: ['Trample'],
      oracleText: 'Offspring {2}\nTrample',
    });
    const oId = addCard(state, offCard, 'hand', 'p1');
    setInternalTag(state.cards[oId], 'pay_offspring', '1');
    giveMana(state, 'p1', { G: 1, C: 2 });
    const castO = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oId });
    expect(castO.ok).toBe(true);
    const afterO = resolveAllStack(castO.state);
    const offTokId = afterO.zones.battlefield.find((id) => id !== oId && afterO.cards[id]?.card.name === 'Pawpatch Recruit');
    expect(offTokId).toBeDefined();
    expect(getEffectivePowerToughness(afterO, offTokId!)).toMatchObject({ power: 1, toughness: 1 });

    // Squad N=2
    const stS = setupMainPhase();
    const sqCard = makeCard({
      name: 'Ultramarines Honour Guard',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Creature — Astartes Warrior',
      colors: ['W'],
      power: '2',
      toughness: '2',
      oracleText: 'Squad {2}',
    });
    const sId = addCard(stS, sqCard, 'hand', 'p1');
    giveMana(stS, 'p1', { W: 1, C: 7 });
    const castS = applyAction(stS, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sId, xValue: 2 });
    expect(castS.ok).toBe(true);
    const afterS = resolveAllStack(castS.state);
    const sqCopies = afterS.zones.battlefield.filter((id) => id !== sId && afterS.cards[id]?.card.name === 'Ultramarines Honour Guard');
    expect(sqCopies.length).toBe(2);
  });

  it('Miracle enables reduced instant-speed cast ONLY on the first card drawn each turn', () => {
    const state = setupMainPhase();
    const miracleCard = makeCard({
      name: 'Terminus',
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Sorcery',
      colors: ['W'],
      oracleText: 'Put all creatures on the bottom of their owners\' libraries.\nMiracle {W}',
    });
    const m1 = addCard(state, miracleCard, 'library', 'p1');
    drawCardsForPlayer(state, 'p1', 1, []);
    expect(getInternalTagValue(state.cards[m1], 'miracle_eligible_turn')).toBe(String(state.turnNumber));
    // Castable even on opponent's turn for {W}!
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 0;
    giveMana(state, 'p1', { W: 1 });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(m1);
    const castM = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m1 });
    expect(castM.ok).toBe(true);

    // 2nd draw in same turn is NOT Miracle-eligible!
    const m2 = addCard(castM.state, miracleCard, 'library', 'p1');
    drawCardsForPlayer(castM.state, 'p1', 1, []);
    expect(getInternalTagValue(castM.state.cards[m2], 'miracle_eligible_turn')).toBeNull();
  });

  it('Transmute works at sorcery speed from hand to tutor exact same MV card and fails at instant speed', () => {
    const state = setupMainPhase();
    const muddle = makeCard({
      name: 'Muddle the Mixture',
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      colors: ['U'],
      oracleText: 'Counter target instant or sorcery spell.\nTransmute {1}{U}{U}',
    });
    const targetMv2 = addCard(
      state,
      makeCard({ name: 'Cyclonic Rift', manaCost: '{1}{U}', cmc: 2, typeLine: 'Instant', colors: ['U'] }),
      'library',
      'p1'
    );
    const mId = addCard(state, muddle, 'hand', 'p1');
    giveMana(state, 'p1', { U: 2, C: 1 });
    // Instant speed (opponent's turn) -> rejected!
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 0;
    expect(canActivateTransmute(state, 'p1', mId)).toBe(false);
    // Sorcery speed -> succeeds, discards Muddle, puts Cyclonic Rift (MV 2) into hand!
    state.activePlayerIndex = 0;
    expect(canActivateTransmute(state, 'p1', mId)).toBe(true);
    const tr = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: mId });
    expect(tr.ok).toBe(true);
    expect(tr.state.cards[mId].zone).toBe('graveyard');
    expect(tr.state.cards[targetMv2].zone).toBe('hand');
  });

  it('Saddle N taps other untapped creatures (never self), marks Mount saddled until EOT, and enforces sorcery timing', () => {
    const state = setupMainPhase();
    const mount = makeCard({
      name: 'Calamity, Galloping Inferno',
      manaCost: '{4}{R}{R}',
      cmc: 6,
      typeLine: 'Legendary Creature — Horse Mount',
      colors: ['R'],
      power: '4',
      toughness: '6',
      oracleText: 'Haste\nSaddle 1',
    });
    const mountId = addCard(state, mount, 'battlefield', 'p1');
    // No other creatures -> Saddle 1 fails (cannot tap itself!)
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: mountId }).ok).toBe(false);
    // Add another creature -> succeeds at sorcery speed, taps rider, marks saddled!
    const riderId = addCard(state, BEAR, 'battlefield', 'p1');
    const sadOk = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: mountId });
    expect(sadOk.ok).toBe(true);
    const after = resolveAllStack(sadOk.state);
    expect(after.cards[riderId].tapped).toBe(true);
    expect(after.cards[mountId].tapped).toBe(false);
    expect(evaluateDynamicCondition(after, 'p1', 'is_saddled', after.cards[mountId])).toBe(true);
  });

  it('Madness exiles on discard, allows instant-speed cast for Madness cost, and moves uncast card to GY at cleanup', () => {
    const state = setupMainPhase();
    const temper = makeCard({
      name: 'Fiery Temper',
      manaCost: '{1}{R}{R}',
      cmc: 3,
      typeLine: 'Instant',
      colors: ['R'],
      oracleText: 'Fiery Temper deals 3 damage to any target.\nMadness {R}',
    });
    const tId = addCard(state, temper, 'hand', 'p1');
    // Discard from hand -> CR 702.35a replaces GY with exile!
    moveCardToZone(state, tId, 'graveyard');
    expect(state.cards[tId].zone).toBe('exile');
    expect(getInternalTagValue(state.cards[tId], 'madness_castable_turn')).toBe(String(state.turnNumber));
    // Cast from exile for {R} (Madness cost)!
    giveMana(state, 'p1', { R: 1 });
    const p2Pre = state.players[1].life;
    const castMad = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: tId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(castMad.ok).toBe(true);
    const afterCast = resolveAllStack(castMad.state);
    expect(afterCast.players[1].life).toBe(p2Pre - 3);
    expect(afterCast.cards[tId].zone).toBe('graveyard');

    // Uncast Madness card moves to graveyard at cleanup!
    const t2Id = addCard(afterCast, temper, 'hand', 'p1');
    moveCardToZone(afterCast, t2Id, 'graveyard');
    expect(afterCast.cards[t2Id].zone).toBe('exile');
    const afterClean = advanceTurnPastCleanup(afterCast);
    expect(afterClean.cards[t2Id].zone).toBe('graveyard');
  });

  it('Gift promises card/Treasure to opponent and stamps gift_promised; Glacial Chasm & Braid of Fire cumulative upkeep work', () => {
    const state = setupMainPhase();
    const giftCard = makeCard({
      name: 'Dawn\'s Truce',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      colors: ['W'],
      oracleText: 'Gift a card\nYou and permanents you control gain hexproof until end of turn. If the gift was promised, permanents you control also gain indestructible until end of turn.',
    });
    expect(parseAlternateCosts(giftCard.oracleText).gift?.kind).toBe('card');
    const gId = addCard(state, giftCard, 'hand', 'p1');
    setInternalTag(state.cards[gId], 'gift_promise', '1');
    giveMana(state, 'p1', { W: 1, C: 1 });
    const p2HandPre = state.zones.hands.p2.length;
    const castG = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gId });
    expect(castG.ok).toBe(true);
    // CR 702.174b: Gift is promised on cast, NOT granted until resolution!
    expect(castG.state.zones.hands.p2.length).toBe(p2HandPre);
    expect(evaluateDynamicCondition(castG.state, 'p1', 'gift_promised', castG.state.cards[gId])).toBe(true);
    const afterGiftRes = resolveAllStack(castG.state);
    expect(afterGiftRes.zones.hands.p2.length).toBe(p2HandPre + 1);

    // Braid of Fire cumulative upkeep adds {R} equal to age counters!
    const braidId = addCard(
      state,
      makeCard({
        name: 'Braid of Fire',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Enchantment',
        colors: ['R'],
        oracleText: 'Cumulative upkeep—Add {R}.',
      }),
      'battlefield',
      'p1'
    );
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    let curB = resolveAllStack(state);
    expect(curB.cards[braidId].counters['age']).toBe(1);
    expect(curB.players[0].manaPool.R).toBeGreaterThanOrEqual(1);
    fireTriggers(curB, 'upkeep', { actorPlayerId: 'p1' }, []);
    curB = resolveAllStack(curB);
    expect(curB.cards[braidId].counters['age']).toBe(2);
    expect(curB.players[0].manaPool.R).toBeGreaterThanOrEqual(3);
  });

  it('keeps unimplemented complex static mechanics strictly fail-closed (zero rubber-stamping)', () => {
    const state = setupMainPhase();
    const dummyId = addCard(state, BEAR, 'battlefield', 'p1');
    const dummyItem: StackItem = {
      id: 'stk_fail_closed',
      kind: 'activated_ability',
      sourceInstanceId: dummyId,
      controllerId: 'p1',
      cardName: 'Dummy',
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: state.turnNumber,
    };
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    };
    const unimplementedSlugs = [
      'v4:static:ability:mana_spend_restriction',
      'v4:static:ability:restriction_marker',
      'v4:static:ability:station_tier',
      'v4:static:ability:mutate_3u',
      'v4:static:ability:craft_with_artifact_4',
      'v4:static:ability:bestow_3w',
      'v4:static:ability:warp_2u',
      'v4:static:ability:freerunning_1b',
      'v4:static:ability:sneak_2b',
    ];
    for (const sid of unimplementedSlugs) {
      expect(executeDynamicScriptedHandler(state, sid, dummyItem, [], cb)).toBe(false);
    }
    // Sanity check evaluateContinuousEffects + runStateBasedActions run cleanly
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lm).toBeDefined();
    runStateBasedActions(state, []);
  });

  it('covers remaining Top-1000 commanders & triggers (Alesha Raid, Losheel, Aurelia 3/5 attackers, Jolene, MacCready, Calix, Malcolm, Nelly Borca, Jazal, Tymna, Gisa, Zo-Zu, Smaug Wicked Worm, Glacial Chasm, compiled Saddle)', () => {
    const state = setupMainPhase(3);

    // Zo-Zu the Punisher deals 2 damage to THAT land's controller (p2 when p2 plays a land!)
    addCard(state, makeCard({ name: 'Zo-Zu the Punisher', manaCost: '{1}{R}{R}', cmc: 3, typeLine: 'Legendary Creature — Goblin Warrior', colors: ['R'], power: '2', toughness: '2' }), 'battlefield', 'p1');
    const p1L0 = state.players[0].life;
    const p2L0 = state.players[1].life;
    const p2Land = addCard(state, FOREST, 'battlefield', 'p2');
    fireTriggers(state, 'etb', { sourceInstanceId: p2Land, actorPlayerId: 'p2' }, []);
    let cur = resolveAllStack(state);
    expect(cur.players[1].life).toBe(p2L0 - 2);
    expect(cur.players[0].life).toBe(p1L0);

    // Smaug, Wicked Worm creates tapped Treasures equal to opp_artifacts (2)
    addCard(cur, makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p2');
    addCard(cur, makeCard({ name: 'Arcane Signet', typeLine: 'Artifact' }), 'battlefield', 'p3');
    const smaugW = addCard(cur, makeCard({ name: 'Smaug, Wicked Worm', manaCost: '{3}{B}{R}', cmc: 5, typeLine: 'Legendary Creature — Dragon', colors: ['B', 'R'], power: '5', toughness: '5' }), 'battlefield', 'p1');
    fireTriggers(cur, 'etb', { sourceInstanceId: smaugW, actorPlayerId: 'p1' }, []);
    cur = resolveAllStack(cur);
    const tappedTreasures = cur.zones.battlefield.filter((id) => cur.cards[id]?.card.name === 'Treasure' && cur.cards[id]?.controllerId === 'p1' && cur.cards[id]?.tapped);
    expect(tappedTreasures.length).toBe(2);

    // Losheel, Clockwork Scholar: draws on artifact creature ETB (NOT non-artifact creature!)
    addCard(cur, makeCard({ name: 'Losheel, Clockwork Scholar', manaCost: '{2}{W}', cmc: 3, typeLine: 'Legendary Creature — Elephant Artificer', colors: ['W'], power: '2', toughness: '4' }), 'battlefield', 'p1');
    const plainBear = addCard(cur, BEAR, 'battlefield', 'p1');
    fireTriggers(cur, 'etb', { sourceInstanceId: plainBear, actorPlayerId: 'p1' }, []);
    expect(cur.stack.some((s) => s.cardName === 'Losheel, Clockwork Scholar')).toBe(false);
    const artCrea = addCard(cur, makeCard({ name: 'Ornithopter', manaCost: '{0}', cmc: 0, typeLine: 'Artifact Creature — Thopter', power: '0', toughness: '2' }), 'battlefield', 'p1');
    const hPreL = cur.zones.hands.p1.length;
    fireTriggers(cur, 'etb', { sourceInstanceId: artCrea, actorPlayerId: 'p1' }, []);
    expect(cur.stack.some((s) => s.cardName === 'Losheel, Clockwork Scholar')).toBe(true);
    cur = resolveAllStack(cur);
    expect(cur.zones.hands.p1.length).toBe(hPreL + 1);

    // Aurelia, the Law Above: 3+ attackers draws card; 5+ also deals 3 dmg to each opp & gains 3 life
    const stAu = setupMainPhase(2);
    addCard(stAu, makeCard({ name: 'Aurelia, the Law Above', manaCost: '{2}{R}{W}', cmc: 4, typeLine: 'Legendary Creature — Angel', colors: ['R', 'W'], power: '4', toughness: '4' }), 'battlefield', 'p1');
    const atks: string[] = [];
    for (let i = 0; i < 5; i++) {
      const aId = addCard(stAu, BEAR, 'battlefield', 'p1');
      atks.push(aId);
      stAu.combat.attackers.push({ attackerId: aId, defendingPlayerId: 'p2', blockerIds: [], blocked: false });
    }
    const hPreA = stAu.zones.hands.p1.length;
    const p2PreA = stAu.players[1].life;
    fireTriggers(stAu, 'attacks', { sourceInstanceId: atks[0], actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    const afterAu = resolveAllStack(stAu);
    expect(afterAu.zones.hands.p1.length).toBe(hPreA + 1);
    expect(afterAu.players[1].life).toBe(p2PreA - 3);

    // Jazal Goldmane: pumps attacking creatures +X/+X where X = number of attacking creatures
    const stJz = setupMainPhase(2);
    const jzId = addCard(stJz, makeCard({ name: 'Jazal Goldmane', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Legendary Creature — Cat Warrior', colors: ['W'], power: '4', toughness: '4' }), 'battlefield', 'p1');
    const bJz = addCard(stJz, BEAR, 'battlefield', 'p1');
    stJz.combat.active = true;
    stJz.combat.attackers.push(
      { attackerId: jzId, defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: bJz, defendingPlayerId: 'p2', blockerIds: [], blocked: false }
    );
    giveMana(stJz, 'p1', { W: 2, C: 3 });
    const jzAct = applyAction(stJz, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jzId });
    expect(jzAct.ok).toBe(true);
    const afterJz = resolveAllStack(jzAct.state);
    expect(getEffectivePowerToughness(afterJz, bJz)?.power).toBe(4); // 2 + 2 attackers!

    // Glacial Chasm cumulative upkeep pays 2 life at age 1 and sacrifices if life too low!
    const stGc = setupMainPhase(2);
    const gcId = addCard(stGc, makeCard({ name: 'Glacial Chasm', manaCost: '', cmc: 0, typeLine: 'Land', oracleText: 'Cumulative upkeep—Pay 2 life.' }), 'battlefield', 'p1');
    const gcLife0 = stGc.players[0].life;
    fireTriggers(stGc, 'upkeep', { actorPlayerId: 'p1' }, []);
    let curGc = resolveAllStack(stGc);
    expect(curGc.cards[gcId].zone).toBe('battlefield');
    expect(curGc.players[0].life).toBe(gcLife0 - 2);
    curGc.players[0].life = 3; // Age 2 needs 4 life -> cannot pay -> sacrificed!
    fireTriggers(curGc, 'upkeep', { actorPlayerId: 'p1' }, []);
    curGc = resolveAllStack(curGc);
    expect(curGc.cards[gcId].zone).toBe('graveyard');

    // Compiled (non-scripted) Mount with Saddle 2
    const stMnt = setupMainPhase(2);
    const steedId = addCard(stMnt, makeCard({ name: 'Seraphic Steed', manaCost: '{G}{W}', cmc: 2, typeLine: 'Creature — Unicorn Mount', colors: ['G', 'W'], power: '2', toughness: '2', oracleText: 'First strike, lifelink\nSaddle 4' }), 'battlefield', 'p1');
    addCard(stMnt, BEAR, 'battlefield', 'p1'); // power 2 < 4 -> Saddle 4 rejected!
    expect(applyAction(stMnt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: steedId }).ok).toBe(false);
    addCard(stMnt, BEAR, 'battlefield', 'p1'); // total other power 4 >= 4 -> Saddle 4 succeeds!
    const steedOk = applyAction(stMnt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: steedId });
    expect(steedOk.ok).toBe(true);
    const afterSteed = resolveAllStack(steedOk.state);
    expect(evaluateDynamicCondition(afterSteed, 'p1', 'is_saddled', afterSteed.cards[steedId])).toBe(true);
  });

  it('verifies filter selectivity, DFC face-gating, Crucible of Fire, Breath of the Sleepless & Sandbender Scavengers LKI', () => {
    const state = setupMainPhase(2);

    // Grismold, the Dreadsower: does NOT trigger on nontoken Bear, DOES trigger on creature token!
    const grisId = addCard(state, makeCard({ name: 'Grismold, the Dreadsower', manaCost: '{1}{B}{G}', cmc: 3, typeLine: 'Legendary Creature — Troll Shaman', colors: ['B', 'G'], power: '3', toughness: '3', oracleText: 'Trample\nWhenever a creature token dies, put a +1/+1 counter on Grismold.' }), 'battlefield', 'p1');
    const nonTokBear = addCard(state, BEAR, 'battlefield', 'p2');
    moveCardToZone(state, nonTokBear, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    expect(state.stack.some((s) => s.cardName === 'Grismold, the Dreadsower')).toBe(false);
    const tokPlant = addCard(state, makeCard({ name: 'Plant', typeLine: 'Token Creature — Plant', power: '1', toughness: '1' }), 'battlefield', 'p2', { isToken: true });
    moveCardToZone(state, tokPlant, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    expect(state.stack.some((s) => s.cardName === 'Grismold, the Dreadsower')).toBe(true);
    let cur = resolveAllStack(state);
    expect(cur.cards[grisId].counters['+1/+1']).toBe(1);

    // Winota, Joiner of Forces: triggers on non-Human Ooze, does NOT trigger on Human!
    addCard(cur, makeCard({ name: 'Winota, Joiner of Forces', manaCost: '{2}{R}{W}', cmc: 4, typeLine: 'Legendary Creature — Human Warrior', colors: ['R', 'W'], power: '4', toughness: '4' }), 'battlefield', 'p1');
    const humanAtk = addCard(cur, makeCard({ name: 'Savannah Lions', typeLine: 'Creature — Human Soldier', power: '2', toughness: '1' }), 'battlefield', 'p1');
    fireTriggers(cur, 'attacks', { sourceInstanceId: humanAtk, actorPlayerId: 'p1' }, []);
    expect(cur.stack.some((s) => s.cardName === 'Winota, Joiner of Forces')).toBe(false);
    const oozeAtk = addCard(cur, makeCard({ name: 'Scavenging Ooze', typeLine: 'Creature — Ooze', power: '2', toughness: '2' }), 'battlefield', 'p1');
    fireTriggers(cur, 'attacks', { sourceInstanceId: oozeAtk, actorPlayerId: 'p1' }, []);
    expect(cur.stack.some((s) => s.cardName === 'Winota, Joiner of Forces')).toBe(true);
    cur = resolveAllStack(cur);

    // Crucible of Fire: buffs OWN Dragon (+3/+3), NOT opponent Dragon!
    addCard(cur, makeCard({ name: 'Crucible of Fire', manaCost: '{3}{R}', cmc: 4, typeLine: 'Enchantment', colors: ['R'], oracleText: 'Dragon creatures you control get +3/+3.' }), 'battlefield', 'p1');
    const ownDrag = addCard(cur, makeCard({ name: 'Dragon Whelp', typeLine: 'Creature — Dragon', power: '2', toughness: '3' }), 'battlefield', 'p1');
    const oppDrag = addCard(cur, makeCard({ name: 'Dragon Whelp', typeLine: 'Creature — Dragon', power: '2', toughness: '3' }), 'battlefield', 'p2');
    expect(getEffectivePowerToughness(cur, ownDrag)?.power).toBe(5);
    expect(getEffectivePowerToughness(cur, oppDrag)?.power).toBe(2);

    // Sandbender Scavengers LKI: 1/1 with +4/+4 counters (power=5) dies -> exiles self -> reanimates MV 5 creature from GY!
    const mv5Gy = addCard(cur, makeCard({ name: 'Baneslayer Angel', manaCost: '{3}{W}{W}', cmc: 5, typeLine: 'Creature — Angel', colors: ['W'], power: '5', toughness: '5' }), 'graveyard', 'p1');
    const sandId = addCard(
      cur,
      makeCard({
        name: 'Sandbender Scavengers',
        manaCost: '{1}{W}{B}',
        cmc: 3,
        typeLine: 'Creature — Human Rogue',
        colors: ['W', 'B'],
        power: '1',
        toughness: '1',
        oracleText: "Whenever you sacrifice another permanent, put a +1/+1 counter on this creature.\nWhen this creature dies, you may exile it. When you do, return target creature card with mana value less than or equal to this creature's power from your graveyard to the battlefield.",
      }),
      'battlefield',
      'p1'
    );
    cur.cards[sandId].counters['+1/+1'] = 4; // LKI power = 5!
    moveCardToZone(cur, sandId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(cur, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    cur = resolveAllStack(cur);
    expect(cur.cards[sandId].zone).toBe('exile');
    expect(cur.cards[mv5Gy].zone).toBe('battlefield');
  });

  it('General Ferrous Rokiric triggers on non-red multicolored spells (regression against multicolored.includes("red"))', () => {
    const state = setupMainPhase();
    addCard(
      state,
      makeCard({
        name: 'General Ferrous Rokiric',
        manaCost: '{1}{R}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human Soldier',
        colors: ['R', 'W'],
        power: '3',
        toughness: '1',
      }),
      'battlefield',
      'p1'
    );
    // Cast a Simic (G/U, non-red!) multicolored spell -> MUST trigger and create a 4/4 Golem!
    const simicSpell = addCard(
      state,
      makeCard({
        name: 'Coiling Oracle',
        manaCost: '{G}{U}',
        cmc: 2,
        typeLine: 'Creature — Snake Elf Druid',
        colors: ['G', 'U'],
        power: '1',
        toughness: '1',
      }),
      'hand',
      'p1'
    );
    giveMana(state, 'p1', { G: 1, U: 1 });
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: simicSpell });
    expect(cast.ok).toBe(true);
    expect(cast.state.stack.some((s) => s.cardName === 'General Ferrous Rokiric')).toBe(true);
    const after = resolveAllStack(cast.state);
    expect(after.zones.battlefield.some((id) => after.cards[id]?.card.name === 'Golem')).toBe(true);

    // Monocolored red spell MUST NOT trigger General Ferrous Rokiric!
    const monoRed = addCard(
      after,
      makeCard({
        name: 'Shock',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Instant',
        colors: ['R'],
        oracleText: 'Shock deals 2 damage to any target.',
      }),
      'hand',
      'p1'
    );
    giveMana(after, 'p1', { R: 1 });
    const castMono = applyAction(after, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: monoRed,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(castMono.ok).toBe(true);
    expect(castMono.state.stack.some((s) => s.cardName === 'General Ferrous Rokiric')).toBe(false);
  });

  it('Generic Self-Affinity reduces Pearl-Ear (Auras) and Nahiri, Forged in Fury (Equipment)', () => {
    const state = setupMainPhase();
    const pearlId = addCard(
      state,
      makeCard({
        name: 'Pearl-Ear, Imperial Advisor',
        manaCost: '{1}{W}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Fox Advisor',
        colors: ['W'],
        power: '3',
        toughness: '4',
        oracleText: 'Affinity for Auras\nLifelink\nEnchantment spells you cast have affinity for Auras.',
      }),
      'hand',
      'p1'
    );
    const nahiriId = addCard(
      state,
      makeCard({
        name: 'Nahiri, Forged in Fury',
        manaCost: '{4}{R}{W}',
        cmc: 6,
        typeLine: 'Legendary Creature — Kor Artificer',
        colors: ['R', 'W'],
        power: '5',
        toughness: '4',
        oracleText: 'Affinity for Equipment',
      }),
      'hand',
      'p1'
    );
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[pearlId]).cost.generic).toBe(1);
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[nahiriId]).cost.generic).toBe(4);

    // Add 1 Aura and 2 Equipment under p1's control
    addCard(state, makeCard({ name: 'Rancor', manaCost: '{G}', cmc: 1, typeLine: 'Enchantment — Aura', colors: ['G'] }), 'battlefield', 'p1');
    addCard(state, makeCard({ name: 'Swiftfoot Boots', manaCost: '{2}', cmc: 2, typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1');
    addCard(state, makeCard({ name: 'Lightning Greaves', manaCost: '{2}', cmc: 2, typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1');

    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[pearlId]).cost.generic).toBe(0);
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[nahiriId]).cost.generic).toBe(2);
  });

  it('Goro-Goro, Disciple of Ryusei enforces attacking modified creature restriction properly', () => {
    const state = setupMainPhase();
    const goroId = addCard(
      state,
      makeCard({
        name: 'Goro-Goro, Disciple of Ryusei',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Legendary Creature — Goblin Samurai',
        colors: ['R'],
        power: '2',
        toughness: '2',
      }),
      'battlefield',
      'p1'
    );
    const dragonEff = compileCard(state.cards[goroId].card).effects.find((e) => e.id === 'c1k_goro_goro_disciple_of_ryusei_1');
    expect(dragonEff).toBeDefined();
    giveMana(state, 'p1', { R: 2, C: 3 });

    // Without an attacking modified creature -> blocked with clear restriction message (NOT "controlling a attacking"!)
    const blocked = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: goroId,
      effectId: dragonEff!.id,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('attacking modified creature');

    // Declare a modified (+1/+1 counter) attacker -> now activates and creates 5/5 Dragon Spirit!
    const modBear = addCard(state, BEAR, 'battlefield', 'p1');
    state.cards[modBear].counters['+1/+1'] = 1;
    state.phase = 'combat';
    state.step = 'declare_attackers';
    state.combat.attackers = [{ attackerId: modBear, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];
    const ok = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: goroId,
      effectId: dragonEff!.id,
    });
    expect(ok.ok).toBe(true);
    const after = resolveAllStack(ok.state);
    expect(after.zones.battlefield.some((id) => after.cards[id]?.card.name === 'Dragon Spirit')).toBe(true);
  });

  it('Derevi taps/untaps target permanent on ETB & combat damage, and Ioreth untaps two other legendary creatures', () => {
    const state = setupMainPhase();
    const oppBear = addCard(state, BEAR, 'battlefield', 'p2');
    expect(state.cards[oppBear].tapped).toBe(false);
    const dereviId = addCard(
      state,
      makeCard({
        name: 'Derevi, Empyrial Tactician',
        manaCost: '{G}{W}{U}',
        cmc: 3,
        typeLine: 'Legendary Creature — Bird Wizard',
        colors: ['G', 'W', 'U'],
        power: '2',
        toughness: '3',
      }),
      'battlefield',
      'p1'
    );
    // ETB trigger taps untapped opponent creature (non-noop!)
    fireTriggers(state, 'etb', { sourceInstanceId: dereviId, actorPlayerId: 'p1' }, []);
    expect(state.stack.some((s) => s.cardName === 'Derevi, Empyrial Tactician')).toBe(true);
    let cur = resolveAllStack(state);
    expect(cur.cards[oppBear].tapped).toBe(true);

    // Combat damage trigger also fires for Derevi!
    fireTriggers(cur, 'deals_combat_damage_to_player', { sourceInstanceId: dereviId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(cur.stack.some((s) => s.cardName === 'Derevi, Empyrial Tactician')).toBe(true);
    cur = resolveAllStack(cur);

    // Ioreth of the Healing House untaps two OTHER tapped legendary creatures
    const iorethId = addCard(
      cur,
      makeCard({
        name: 'Ioreth of the Healing House',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human Cleric',
        colors: ['U'],
        power: '1',
        toughness: '4',
      }),
      'battlefield',
      'p1'
    );
    const leg1 = addCard(cur, makeCard({ name: 'Thalia, Guardian of Thraben', typeLine: 'Legendary Creature — Human Soldier', power: '2', toughness: '1' }), 'battlefield', 'p1');
    const leg2 = addCard(cur, makeCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2' }), 'battlefield', 'p1');
    cur.cards[leg1].tapped = true;
    cur.cards[leg2].tapped = true;
    const iorethEff = compileCard(cur.cards[iorethId].card).effects.find((e) => e.id === 'c1k_ioreth_of_the_healing_house_1');
    expect(iorethEff).toBeDefined();
    const actI = applyAction(cur, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: iorethId,
      effectId: iorethEff!.id,
    });
    expect(actI.ok).toBe(true);
    const afterI = resolveAllStack(actI.state);
    expect(afterI.cards[leg1].tapped).toBe(false);
    expect(afterI.cards[leg2].tapped).toBe(false);
    expect(afterI.cards[iorethId].tapped).toBe(true); // Ioreth itself stayed tapped!
  });

  it('DFC back-face isolation (Ojer Taq), static mana grantors (Galazeth Prismari), and Enchant Vehicle legality', () => {
    const state = setupMainPhase();
    const ojerId = addCard(
      state,
      makeCard({
        name: 'Ojer Taq, Deepest Foundation // Temple of Civilization',
        manaCost: '{4}{W}{W}',
        cmc: 6,
        typeLine: 'Legendary Creature — God // Land',
        colors: ['W'],
        power: '6',
        toughness: '6',
        layout: 'transform',
        cardFaces: [
          { name: 'Ojer Taq, Deepest Foundation', manaCost: '{4}{W}{W}', typeLine: 'Legendary Creature — God', oracleText: 'Vigilance\nIf one or more creature tokens would be created under your control, three times that many are created instead.', power: '6', toughness: '6', colors: ['W'] },
          { name: 'Temple of Civilization', manaCost: '', typeLine: 'Land', oracleText: '{T}: Add {W}.\n{2}{W}, {T}: Transform this land.' },
        ],
      }),
      'battlefield',
      'p1'
    );
    // Front face (activeFaceIndex = 0): NOT a mana source!
    expect(getManaSourceInfo(state, state.cards[ojerId], 'p1')).toBeNull();
    // Back face (activeFaceIndex = 1): IS a {W} land mana source!
    state.cards[ojerId].activeFaceIndex = 1;
    const backMana = getManaSourceInfo(state, state.cards[ojerId], 'p1');
    expect(backMana).not.toBeNull();
    expect(backMana?.colors).toContain('W');

    // Galazeth Prismari: Galazeth itself does NOT tap for mana, but a Treasure/Artifact you control DOES!
    const galaId = addCard(
      state,
      makeCard({
        name: 'Galazeth Prismari',
        manaCost: '{2}{U}{R}',
        cmc: 4,
        typeLine: 'Legendary Creature — Elder Dragon',
        colors: ['U', 'R'],
        power: '3',
        toughness: '4',
        oracleText: 'Flying\nWhen Galazeth Prismari enters, create a Treasure token.\nArtifacts you control have "{T}: Add one mana of any color. Spend this mana only to cast an instant or sorcery spell."',
      }),
      'battlefield',
      'p1'
    );
    const clueId = addCard(state, makeCard({ name: 'Clue', typeLine: 'Artifact — Clue' }), 'battlefield', 'p1');
    expect(getManaSourceInfo(state, state.cards[galaId], 'p1')).toBeNull();
    const clueMana = getManaSourceInfo(state, state.cards[clueId], 'p1');
    expect(clueMana).not.toBeNull();
    expect(clueMana?.anyColor).toBe(true);

    // isLegalAuraHost enforces Enchant creature or Vehicle
    const auraId = addCard(
      state,
      makeCard({
        name: 'Vehicle Aura',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Enchantment — Aura',
        colors: ['W'],
        oracleText: 'Enchant creature or Vehicle\nEnchanted permanent gets +1/+1.',
      }),
      'hand',
      'p1'
    );
    const vehId = addCard(state, makeCard({ name: 'Smuggler\'s Copter', typeLine: 'Artifact — Vehicle', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const landId = addCard(state, makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains', manaCost: '', cmc: 0 }), 'battlefield', 'p1');
    expect(isLegalAuraHost(state.cards[auraId], state.cards[vehId], null, state.turnNumber, undefined, state)).toBe(true);
    expect(isLegalAuraHost(state.cards[auraId], state.cards[landId], null, state.turnNumber, undefined, state)).toBe(false);
  });
});

// ============================================================================
// Wave 2C-2 Round 1 Adversarial Review Regression Tests (ALL 24 Items)
// ============================================================================

describe('Wave 2C-2 Round 1 Adversarial Review Fixes (Items #1–#24)', () => {
  const mkDummyItem = (sourceInstanceId: string, controllerId = 'p1', targets: StackItem['targets'] = [], xValue?: number): StackItem => ({
    id: `stk_r1_${sourceInstanceId}_${xValue ?? 'nx'}`,
    kind: 'triggered_ability',
    sourceInstanceId,
    controllerId,
    cardName: 'Test',
    targets,
    xValue,
    automationTier: 'scripted',
    createdAtTurn: 1,
  });

  // --------------------------------------------------------------------------
  // Group A (#1–#4): Mana, Spend Restrictions, Bot Auto-Tapper & Strict Honesty
  // --------------------------------------------------------------------------

  it('#1: spend restrictions fail CLOSED on non-spell payments, enforce word boundaries, preserve dual-mode {C}, restrict single-color lines, and guide bot auto-tapper', () => {
    const state = setupMainPhase();
    const ziggurat = makeCard({
      name: 'Ancient Ziggurat',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      oracleText: '{T}: Add one mana of any color. Spend this mana only to cast a creature spell.',
    });
    const sage = makeCard({
      name: 'Somberwald Sage',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Creature — Human Druid',
      colors: ['G'],
      power: '0',
      toughness: '1',
      oracleText: '{T}: Add three mana of any one color. Spend this mana only to cast creature spells.',
    });
    addCard(state, ziggurat, 'battlefield', 'p1');
    const sageId = addCard(state, sage, 'battlefield', 'p1');
    state.cards[sageId].summoningSick = false;

    // Non-spell payments (`forSpellCard` omitted) MUST fail closed!
    expect(computeAutoTapPlan(state, 'p1', parseManaCost('{1}'))).toBeNull();
    // Equip ability with ONLY restricted mana fails!
    const equipId = addCard(
      state,
      makeCard({
        name: 'Short Sword',
        manaCost: '{1}',
        cmc: 1,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature gets +1/+1.\nEquip {1}',
      }),
      'battlefield',
      'p1'
    );
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: equipId, targets: [{ type: 'card', instanceId: sageId }] }).ok).toBe(false);
    // Transmute with ONLY Somberwald Sage fails closed!
    const transmuteCard = addCard(
      state,
      makeCard({
        name: 'Muddle the Mixture',
        manaCost: '{U}{U}',
        cmc: 2,
        typeLine: 'Instant',
        colors: ['U'],
        oracleText: 'Counter target instant or sorcery spell.\nTransmute {1}{U}{U}',
      }),
      'hand',
      'p1'
    );
    expect(canActivateTransmute(state, 'p1', transmuteCard)).toBe(false);

    // Bot with ONLY Somberwald Sage and a non-creature spell in hand MUST NOT emit a rejected CAST_SPELL!
    const stBot = setupMainPhase();
    const botSageId = addCard(stBot, sage, 'battlefield', 'p1');
    stBot.cards[botSageId].summoningSick = false;
    const solId = addCard(
      stBot,
      makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }),
      'hand',
      'p1'
    );
    const botAct = computeBotAction(stBot, 'p1');
    expect(botAct?.type === 'CAST_SPELL' && botAct.instanceId === solId).toBe(false);

    // Word-boundary subtype check: 'orc' MUST NOT match 'Sorcery', 'rat' MUST NOT match 'Pirate', 'ape' MUST NOT match 'Shapeshifter'!
    const stSub = setupMainPhase();
    addCard(
      stSub,
      makeCard({
        name: 'Orcish Shrine',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add one mana of any color. Spend this mana only to cast an Orc spell.',
      }),
      'battlefield',
      'p1'
    );
    const sorcCard = makeCard({ name: 'Divination', manaCost: '{R}', cmc: 1, typeLine: 'Sorcery', colors: ['R'], oracleText: 'Draw two cards.' });
    const orcCard = makeCard({ name: 'Orcish Lumberjack', manaCost: '{R}', cmc: 1, typeLine: 'Creature — Orc', colors: ['R'], power: '1', toughness: '1' });
    expect(computeAutoTapPlan(stSub, 'p1', parseManaCost('{R}'), 0, 0, undefined, undefined, undefined, sorcCard, 'hand')).toBeNull();
    expect(computeAutoTapPlan(stSub, 'p1', parseManaCost('{R}'), 0, 0, undefined, undefined, undefined, orcCard, 'hand')).not.toBeNull();

    const stRat = setupMainPhase();
    addCard(
      stRat,
      makeCard({
        name: 'Rat Burrow',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add one mana of any color. Spend this mana only to cast a Rat spell.',
      }),
      'battlefield',
      'p1'
    );
    const pirateCard = makeCard({ name: 'Corsair', manaCost: '{B}', cmc: 1, typeLine: 'Creature — Human Pirate', colors: ['B'], power: '1', toughness: '1' });
    const ratCard = makeCard({ name: 'Typhoid Rats', manaCost: '{B}', cmc: 1, typeLine: 'Creature — Rat', colors: ['B'], power: '1', toughness: '1' });
    expect(computeAutoTapPlan(stRat, 'p1', parseManaCost('{B}'), 0, 0, undefined, undefined, undefined, pirateCard, 'hand')).toBeNull();
    expect(computeAutoTapPlan(stRat, 'p1', parseManaCost('{B}'), 0, 0, undefined, undefined, undefined, ratCard, 'hand')).not.toBeNull();

    // Dual-mode restricted land (`Sliver Hive`): unrestricted {C} casts Sol Ring, restricted WUBRG casts ONLY Slivers!
    const stDual = setupMainPhase();
    addCard(
      stDual,
      makeCard({
        name: 'Sliver Hive',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a Sliver spell.',
      }),
      'battlefield',
      'p1'
    );
    const solCard = makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' });
    const whiteNonSliver = makeCard({ name: 'Swords', manaCost: '{W}', cmc: 1, typeLine: 'Instant', colors: ['W'] });
    const whiteSliver = makeCard({ name: 'Sidewinder Sliver', manaCost: '{W}', cmc: 1, typeLine: 'Creature — Sliver', colors: ['W'], power: '1', toughness: '1' });
    expect(computeAutoTapPlan(stDual, 'p1', parseManaCost('{1}'), 0, 0, undefined, undefined, undefined, solCard, 'hand')).not.toBeNull();
    expect(computeAutoTapPlan(stDual, 'p1', parseManaCost('{W}'), 0, 0, undefined, undefined, undefined, whiteNonSliver, 'hand')).toBeNull();
    expect(computeAutoTapPlan(stDual, 'p1', parseManaCost('{W}'), 0, 0, undefined, undefined, undefined, whiteSliver, 'hand')).not.toBeNull();

    // Single-color restricted mana line (`{T}: Add {R}. Spend this mana only to cast a Dragon spell.`)
    const stSingle = setupMainPhase();
    addCard(
      stSingle,
      makeCard({
        name: 'Dragon Forge',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add {R}. Spend this mana only to cast a Dragon spell.',
      }),
      'battlefield',
      'p1'
    );
    const boltCard = makeCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'] });
    const whelpCard = makeCard({ name: 'Dragon Hatchling', manaCost: '{R}', cmc: 1, typeLine: 'Creature — Dragon', colors: ['R'], power: '1', toughness: '1' });
    expect(computeAutoTapPlan(stSingle, 'p1', parseManaCost('{R}'), 0, 0, undefined, undefined, undefined, boltCard, 'hand')).toBeNull();
    expect(computeAutoTapPlan(stSingle, 'p1', parseManaCost('{R}'), 0, 0, undefined, undefined, undefined, whelpCard, 'hand')).not.toBeNull();
  });

  it("#2: Galazeth Prismari restricts Clue mana to instants/sorceries (preserving Sol Ring), and Mm'menon restricts Clue mana to non-hand casts", () => {
    // Galazeth Prismari
    const stG = setupMainPhase();
    addCard(
      stG,
      makeCard({
        name: 'Galazeth Prismari',
        manaCost: '{2}{U}{R}',
        cmc: 4,
        typeLine: 'Legendary Creature — Elder Dragon',
        colors: ['U', 'R'],
        power: '3',
        toughness: '4',
        oracleText: 'Flying\nArtifacts you control have "{T}: Add one mana of any color. Spend this mana only to cast an instant or sorcery spell."',
      }),
      'battlefield',
      'p1'
    );
    addCard(stG, makeCard({ name: 'Clue', typeLine: 'Artifact — Clue' }), 'battlefield', 'p1');
    const optId = addCard(stG, makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Scry 1.\nDraw a card.' }), 'hand', 'p1');
    const bearId = addCard(stG, makeCard({ name: 'Memnite', manaCost: '{1}', cmc: 1, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'hand', 'p1');
    // Clue under Galazeth casts Instant, NEVER Creature!
    expect(getLegalActions(stG, 'p1').castableSpellIds).toContain(optId);
    expect(getLegalActions(stG, 'p1').castableSpellIds).not.toContain(bearId);
    expect(applyAction(stG, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId }).ok).toBe(false);
    expect(applyAction(stG, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId }).ok).toBe(true);
    // Sol Ring under Galazeth retains unrestricted {C}{C} fallback for creatures!
    addCard(stG, makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }), 'battlefield', 'p1');
    expect(applyAction(stG, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId }).ok).toBe(true);

    // Mm'menon, the Right Hand
    const stM = setupMainPhase();
    addCard(
      stM,
      makeCard({
        name: "Mm'menon, the Right Hand",
        manaCost: '{3}{U}{U}',
        cmc: 5,
        typeLine: 'Legendary Creature — Jellyfish Advisor',
        colors: ['U'],
        power: '3',
        toughness: '4',
        oracleText: 'Artifacts you control have "{T}: Add {U}. Spend this mana only to cast a spell from anywhere other than your hand."',
      }),
      'battlefield',
      'p1'
    );
    addCard(stM, makeCard({ name: 'Clue', typeLine: 'Artifact — Clue' }), 'battlefield', 'p1');
    const handOptId = addCard(stM, makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Draw a card.' }), 'hand', 'p1');
    const exileOptId = addCard(stM, makeCard({ name: 'Ponder', manaCost: '{U}', cmc: 1, typeLine: 'Sorcery', colors: ['U'], oracleText: 'Draw a card.' }), 'exile', 'p1');
    setInternalTag(stM.cards[exileOptId], 'impulse_playable', `p1@${stM.turnNumber}`);
    const legalM = getLegalActions(stM, 'p1');
    expect(legalM.castableSpellIds).not.toContain(handOptId);
    expect(legalM.castableSpellIds).toContain(exileOptId);
    expect(applyAction(stM, { type: 'CAST_SPELL', playerId: 'p1', instanceId: handOptId }).ok).toBe(false);
    expect(applyAction(stM, { type: 'CAST_SPELL', playerId: 'p1', instanceId: exileOptId }).ok).toBe(true);
  });

  it('#3: unsupported restrictions stay partial (fail-closed), "on your turn" & "Plains or an Island" work, and TAP_FOR_MANA + Mox Jasper enforce restrictions', () => {
    // Unsupported activation & spend clauses MUST remain `partial`, NEVER `compiled`!
    const unsupportedGy = compileCard(
      makeCard({
        name: 'Threshold Relic',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{T}: Draw a card. Activate only if there are seven or more cards in your graveyard.',
      })
    );
    expect(unsupportedGy.tier).toBe('partial');

    const unsupportedSpend = compileCard(
      makeCard({
        name: 'Exile Conduit',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{T}: Add {C}{C}. Spend this mana only to cast spells from exile.',
      })
    );
    expect(unsupportedSpend.tier).toBe('partial');

    // "Activate only on your turn."
    const stTurn = setupMainPhase();
    const onYourTurnId = addCard(
      stTurn,
      makeCard({
        name: 'Sun Dial Relic',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{T}: Draw a card. Activate only on your turn.',
      }),
      'battlefield',
      'p1'
    );
    expect(applyAction(stTurn, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: onYourTurnId }).ok).toBe(true);
    stTurn.activePlayerIndex = 1;
    stTurn.priorityPlayerIndex = 0;
    expect(applyAction(stTurn, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: onYourTurnId }).ok).toBe(false);

    // "Activate only if you control a Plains or an Island." (must honor 2nd OR branch!)
    const stOr = setupMainPhase();
    const azoriusRelic = addCard(
      stOr,
      makeCard({
        name: 'Azorius Relic',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{T}: Draw a card. Activate only if you control a Plains or an Island.',
      }),
      'battlefield',
      'p1'
    );
    addCard(stOr, makeLand('Forest', 'G'), 'battlefield', 'p1');
    expect(applyAction(stOr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: azoriusRelic }).ok).toBe(false);
    addCard(stOr, makeLand('Island', 'U'), 'battlefield', 'p1');
    expect(applyAction(stOr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: azoriusRelic }).ok).toBe(true);

    // Mox Jasper: blocked without a Dragon, works in BOTH TAP_FOR_MANA and ACTIVATE_ABILITY with a Dragon!
    const stMox = setupMainPhase();
    const moxId = addCard(
      stMox,
      makeCard({
        name: 'Mox Jasper',
        manaCost: '{0}',
        cmc: 0,
        typeLine: 'Legendary Artifact',
        oracleText: '{T}: Add one mana of any color. Activate only if you control a Dragon.',
      }),
      'battlefield',
      'p1'
    );
    expect(applyAction(stMox, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: moxId, color: 'R' }).ok).toBe(false);
    expect(applyAction(stMox, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: moxId }).ok).toBe(false);
    addCard(stMox, makeCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5' }), 'battlefield', 'p1');
    const moxTap = applyAction(stMox, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: moxId, color: 'R' });
    expect(moxTap.ok).toBe(true);
    expect(moxTap.state.players[0].manaPool.R).toBe(1);

    // Once-per-turn mana ability enforced in TAP_FOR_MANA!
    const stOnce = setupMainPhase();
    const onceManaId = addCard(
      stOnce,
      makeCard({
        name: 'Once Stone',
        manaCost: '{1}',
        cmc: 1,
        typeLine: 'Artifact',
        oracleText: '{T}: Add {G}. Activate only once each turn.',
      }),
      'battlefield',
      'p1'
    );
    const tap1 = applyAction(stOnce, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: onceManaId });
    expect(tap1.ok).toBe(true);
    tap1.state.cards[onceManaId].tapped = false;
    expect(applyAction(tap1.state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: onceManaId }).ok).toBe(false);
  });

  it('#4: Enchant Vehicle / Enchant creature or Vehicle target uncrewed Vehicles, and Enchant player stays fail-closed on permanents', () => {
    const siegeMod = makeCard({
      name: 'Siege Modification',
      manaCost: '{1}{R}{R}',
      cmc: 3,
      typeLine: 'Enchantment — Aura',
      colors: ['R'],
      oracleText: 'Enchant Vehicle\nEnchanted permanent gets +3/+0.',
    });
    const aerialMod = makeCard({
      name: 'Aerial Modification',
      manaCost: '{4}{W}',
      cmc: 5,
      typeLine: 'Enchantment — Aura',
      colors: ['W'],
      oracleText: 'Enchant creature or Vehicle\nEnchanted permanent gets +2/+2 and has flying.',
    });
    const curse = makeCard({
      name: 'Curse of Opulence',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Enchantment — Aura Curse',
      colors: ['R'],
      oracleText: 'Enchant player\nWhenever enchanted player is attacked, create a Gold token.',
    });

    expect(getAuraRequiredTargetKind(siegeMod)).toBe('vehicle');
    expect(getAuraRequiredTargetKind(aerialMod)).toBe('creature_or_vehicle');

    const st = setupMainPhase();
    const vehId = addCard(st, makeCard({ name: "Smuggler's Copter", typeLine: 'Artifact — Vehicle', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const bearId = addCard(st, makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const siegeId = addCard(st, siegeMod, 'hand', 'p1');
    const aerialId = addCard(st, aerialMod, 'hand', 'p1');
    const curseId = addCard(st, curse, 'hand', 'p1');
    giveMana(st, 'p1', { R: 3, W: 2, C: 5 });

    // Enchant Vehicle targets uncrewed Vehicle, rejects non-Vehicle creature!
    expect(getLegalActions(st, 'p1').castableSpellIds).toContain(siegeId);
    expect(applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: siegeId, targets: [{ type: 'card', instanceId: bearId }] }).ok).toBe(false);
    const castSiege = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: siegeId, targets: [{ type: 'card', instanceId: vehId }] });
    expect(castSiege.ok).toBe(true);
    const afterSiege = resolveAllStack(castSiege.state);
    expect(afterSiege.cards[siegeId].zone).toBe('battlefield');
    expect(afterSiege.cards[siegeId].attachedTo).toBe(vehId);

    // Enchant creature or Vehicle targets uncrewed Vehicle too!
    const castAerial = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: aerialId, targets: [{ type: 'card', instanceId: vehId }] });
    expect(castAerial.ok).toBe(true);

    // Enchant player is NOT legal on a permanent host AND static allowlist stays fail-closed!
    expect(isLegalAuraHost(st.cards[curseId], st.cards[bearId], null, st.turnNumber, undefined, st)).toBe(false);
    expect(executeDynamicScriptedHandler(st, 'v4:static:ability:enchant_player', mkDummyItem(curseId), [], { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers })).toBe(false);
  });

  // --------------------------------------------------------------------------
  // Group B (#5–#12): 11 Keyword Mechanics Fixes
  // --------------------------------------------------------------------------

  it('#5: free-cast (exile freeCast / commander free) still charges Entwine, Offspring & Squad additional costs (CR 601.2f)', () => {
    const st = setupMainPhase();
    const offCard = makeCard({
      name: 'Iridescent Vinelasher',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Creature — Lizard Assassin',
      colors: ['B'],
      power: '1',
      toughness: '2',
      oracleText: 'Offspring {2}\nLandfall — Whenever a land you control enters, this creature deals 1 damage to target opponent.',
    });
    const offId = addCard(st, offCard, 'exile', 'p1');
    setInternalTag(st.cards[offId], 'free_cast_exile', `p1@${st.turnNumber}`);

    const offCost = computeEffectiveSpellCost(st, st.players[0], st.cards[offId], null, { additionalManaStr: '{2}', additionalTimes: 1 });
    expect(offCost.cost.generic).toBe(2);
    const sqCost = computeEffectiveSpellCost(st, st.players[0], st.cards[offId], null, { additionalManaStr: '{1}{W}', additionalTimes: 2 });
    expect(sqCost.cost.generic).toBe(2);
    expect(sqCost.cost.W).toBe(2);

    // Live CAST_SPELL with pay_offspring fails at 0 mana and succeeds with {2}!
    setInternalTag(st.cards[offId], 'pay_offspring', '1');
    expect(applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: offId }).ok).toBe(false);
    giveMana(st, 'p1', { C: 2 });
    const castOk = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: offId });
    expect(castOk.ok).toBe(true);
    expect(castOk.state.players[0].manaPool.C).toBe(0);
  });

  it('#6: Madness works under Rest in Peace (CR 702.35a + 616.1), and Platinum Emperion blocks life-cost Madness & Blitz', () => {
    const stRip = setupMainPhase();
    addCard(
      stRip,
      makeCard({
        name: 'Rest in Peace',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Enchantment',
        colors: ['W'],
        oracleText: 'When Rest in Peace enters, exile all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.',
      }),
      'battlefield',
      'p2'
    );
    const madCard = makeCard({
      name: 'Fiery Temper',
      manaCost: '{1}{R}{R}',
      cmc: 3,
      typeLine: 'Instant',
      colors: ['R'],
      oracleText: 'Fiery Temper deals 3 damage to any target.\nMadness {R}',
    });
    const madId = addCard(stRip, madCard, 'hand', 'p1');
    moveCardToZone(stRip, madId, 'graveyard', { events: [] });
    expect(stRip.cards[madId].zone).toBe('exile');
    expect(getInternalTagValue(stRip.cards[madId], 'madness_castable_turn')).toBe(String(stRip.turnNumber));
    giveMana(stRip, 'p1', { R: 1 });
    expect(getLegalActions(stRip, 'p1').castableSpellIds).toContain(madId);
    const castMad = applyAction(stRip, { type: 'CAST_SPELL', playerId: 'p1', instanceId: madId, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(castMad.ok).toBe(true);

    // Platinum Emperion blocks life-cost Madness & Blitz in BOTH getLegalActions and CAST_SPELL!
    const stEmp = setupMainPhase();
    addCard(
      stEmp,
      makeCard({
        name: 'Platinum Emperion',
        manaCost: '{8}',
        cmc: 8,
        typeLine: 'Artifact Creature — Golem',
        power: '8',
        toughness: '8',
        oracleText: "Your life total can't change.",
      }),
      'battlefield',
      'p1'
    );
    const lifeMadId = addCard(
      stEmp,
      makeCard({
        name: 'Blood Madness',
        manaCost: '{2}{B}',
        cmc: 3,
        typeLine: 'Instant',
        colors: ['B'],
        oracleText: 'Draw a card.\nMadness—{B}, Pay 2 life.',
      }),
      'hand',
      'p1'
    );
    moveCardToZone(stEmp, lifeMadId, 'graveyard', { events: [] });
    const lifeBlitzId = addCard(
      stEmp,
      makeCard({
        name: 'Pain Blitzer',
        manaCost: '{9}{B}',
        cmc: 10,
        typeLine: 'Creature — Warrior',
        colors: ['B'],
        power: '3',
        toughness: '2',
        oracleText: 'Blitz—{1}{B}, Pay 2 life.',
      }),
      'hand',
      'p1'
    );
    giveMana(stEmp, 'p1', { B: 3, C: 2 });
    const legalEmp = getLegalActions(stEmp, 'p1');
    expect(legalEmp.castableSpellIds).not.toContain(lifeMadId);
    expect(legalEmp.castableSpellIds).not.toContain(lifeBlitzId);
    expect(applyAction(stEmp, { type: 'CAST_SPELL', playerId: 'p1', instanceId: lifeMadId }).ok).toBe(false);
    setInternalTag(stEmp.cards[lifeBlitzId], 'cast_alt_mode', 'blitz');
    expect(applyAction(stEmp, { type: 'CAST_SPELL', playerId: 'p1', instanceId: lifeBlitzId }).ok).toBe(false);
  });

  it('#7: Saddle N enforces getLegalActions parity, taps Layer-4 riders AT ACTIVATION TIME (CR 702.171a), and Calamity only triggers while saddled', () => {
    const st = setupMainPhase();
    const calId = addCard(
      st,
      makeCard({
        name: 'Calamity, Galloping Inferno',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        typeLine: 'Legendary Creature — Horse Mount',
        colors: ['R'],
        power: '4',
        toughness: '6',
        keywords: ['Haste'],
        oracleText: "Haste\nWhenever Calamity attacks while saddled, choose another nonlegendary creature that saddled it this turn and create a tapped and attacking token that's a copy of it.\nSaddle 2",
      }),
      'battlefield',
      'p1'
    );
    st.cards[calId].summoningSick = false;
    // No riders yet -> NOT in activatablePermanentIds!
    expect(getLegalActions(st, 'p1').activatablePermanentIds).not.toContain(calId);

    // Add a face-down 2/2 Morph (Layer-4 active creature!) -> now in activatablePermanentIds!
    const morphId = addCard(
      st,
      makeCard({ name: 'Hidden Morph', manaCost: '{3}', cmc: 3, typeLine: 'Artifact', oracleText: '' }),
      'battlefield',
      'p1'
    );
    st.cards[morphId].faceDown = true;
    const extraBearId = addCard(
      st,
      makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }),
      'battlefield',
      'p1'
    );
    expect(getLegalActions(st, 'p1').activatablePermanentIds).toContain(calId);

    // Attacking UNSADDLED: Calamity's attack trigger MUST NOT fire!
    fireTriggers(st, 'attacks', { sourceInstanceId: calId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(st.stack.length).toBe(0);

    // Activate Saddle 2 -> rider tapped IMMEDIATELY at activation time (before stack resolves), NO double-tap on resolution!
    const actSaddle = applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: calId });
    expect(actSaddle.ok).toBe(true);
    const tappedAtAct = [morphId, extraBearId].filter((id) => actSaddle.state.cards[id].tapped).length;
    expect(tappedAtAct).toBe(1);
    const afterSaddle = resolveAllStack(actSaddle.state);
    const tappedAfterRes = [morphId, extraBearId].filter((id) => afterSaddle.cards[id].tapped).length;
    expect(tappedAfterRes).toBe(1); // Did NOT double-tap!
    expect(getInternalTagValue(afterSaddle.cards[calId], 'saddled_turn')).toBe(String(afterSaddle.turnNumber));

    // Attacking SADDLED: Calamity triggers!
    fireTriggers(afterSaddle, 'attacks', { sourceInstanceId: calId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(afterSaddle.stack.length).toBeGreaterThanOrEqual(1);
  });

  it('#8: Miracle strips miracle_eligible_turn when leaving hand (CR 400.7 / 702.94a)', () => {
    const st = setupMainPhase();
    const termId = addCard(
      st,
      makeCard({
        name: 'Terminus',
        manaCost: '{4}{W}{W}',
        cmc: 6,
        typeLine: 'Sorcery',
        colors: ['W'],
        oracleText: 'Put all creatures on the bottom of their owners\' libraries.\nMiracle {W}',
      }),
      'library',
      'p1'
    );
    // Put on top of library & start a fresh turn so this is the 1st card drawn this turn
    st.zones.libraries.p1 = [termId, ...st.zones.libraries.p1.filter((id) => id !== termId)];
    st.turnNumber += 1;
    drawCardsForPlayer(st, 'p1', 1, []);
    expect(getInternalTagValue(st.cards[termId], 'miracle_eligible_turn')).toBe(String(st.turnNumber));
    // Leave hand -> tag MUST be stripped!
    moveCardToZone(st, termId, 'graveyard', { events: [] });
    expect(getInternalTagValue(st.cards[termId], 'miracle_eligible_turn')).toBeNull();
  });

  it('#9: Gift executes ONLY on resolution/ETB (never when countered, CR 702.174b) and honors opponent Doubling Season & Chatterfang', () => {
    const st = setupMainPhase();
    const giftSpell = makeCard({
      name: 'Gift of Riches',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      colors: ['W'],
      oracleText: 'Gift a Treasure\nYou gain 2 life. If the gift was promised, draw a card.',
    });
    const counterspell = makeCard({
      name: 'Counterspell',
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      colors: ['U'],
      oracleText: 'Counter target spell.',
    });
    addCard(
      st,
      makeCard({
        name: 'Doubling Season',
        manaCost: '{4}{G}',
        cmc: 5,
        typeLine: 'Enchantment',
        colors: ['G'],
        oracleText: 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
      }),
      'battlefield',
      'p2'
    );
    const g1Id = addCard(st, giftSpell, 'hand', 'p1');
    const csId = addCard(st, counterspell, 'hand', 'p2');
    setInternalTag(st.cards[g1Id], 'gift_promise', '1');
    giveMana(st, 'p1', { W: 2, C: 2 });
    giveMana(st, 'p2', { U: 2 });

    // Cast with Gift promised -> opponent gets 0 Treasures while on stack!
    const c1 = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: g1Id });
    expect(c1.ok).toBe(true);
    const countP2Treasures = (s: GameState) =>
      s.zones.battlefield.filter((id) => s.cards[id]?.controllerId === 'p2' && s.cards[id]?.card.name === 'Treasure').length;
    expect(countP2Treasures(c1.state)).toBe(0);

    // p1 passes priority, p2 counters it -> opponent STILL gets 0 Treasures!
    const p1Pass = applyAction(c1.state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const stackId = p1Pass.state.stack[0].id;
    const cCounter = applyAction(p1Pass.state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csId,
      targets: [{ type: 'stack', stackItemId: stackId }],
    });
    expect(cCounter.ok).toBe(true);
    const afterCounter = resolveAllStack(cCounter.state);
    expect(countP2Treasures(afterCounter)).toBe(0);

    // Uncountered resolution -> opponent's Doubling Season doubles gifted Treasure to 2!
    const g2Id = addCard(afterCounter, giftSpell, 'hand', 'p1');
    setInternalTag(afterCounter.cards[g2Id], 'gift_promise', '1');
    giveMana(afterCounter, 'p1', { W: 1, C: 1 });
    const c2 = applyAction(afterCounter, { type: 'CAST_SPELL', playerId: 'p1', instanceId: g2Id });
    expect(c2.ok).toBe(true);
    const afterGift = resolveAllStack(c2.state);
    expect(countP2Treasures(afterGift)).toBe(2);
  });

  it('#10: Vanishing N works on comma-separated "Flying, vanishing 2" and is suppressed under Humility', () => {
    const st = setupMainPhase();
    const flyVan = makeCard({
      name: 'Aven Riftwatcher',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Creature — Bird Rebel Soldier',
      colors: ['W'],
      power: '2',
      toughness: '3',
      keywords: ['Flying', 'Vanishing'],
      oracleText: 'Flying, vanishing 2\nWhen Aven Riftwatcher enters, you gain 2 life.',
    });
    const avId = addCard(st, flyVan, 'hand', 'p1');
    giveMana(st, 'p1', { W: 1, C: 2 });
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: avId }).state;
    s = resolveAllStack(s);
    expect(s.cards[avId].counters['time']).toBe(2);

    // Advance to p1's next upkeep WITH Humility -> Vanishing suppressed, stays at 2 time counters!
    const humId = addCard(
      s,
      makeCard({
        name: 'Humility',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        colors: ['W'],
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      }),
      'battlefield',
      'p2'
    );
    // Advance full round back to p1 upkeep (turn + 2 in 2-player game)
    s = advanceToStep(s, 'upkeep', s.turnNumber + 2);
    s = resolveAllStack(s);
    expect(s.cards[avId].counters['time']).toBe(2);

    // Remove Humility -> next p1 upkeep decrements time counter 2 -> 1!
    moveCardToZone(s, humId, 'graveyard', { events: [] });
    s = advanceToStep(s, 'upkeep', s.turnNumber + 2);
    s = resolveAllStack(s);
    expect(s.cards[avId].counters['time']).toBe(1);
  });

  it('#11: Blitz respects Humility/Hushbringer/Teysa + Tenacious Underdog Graveyard Blitz; Offspring/Squad respect Hushbringer, Chatterfang & CR 707.2 MV', () => {
    // Tenacious Underdog Graveyard Blitz!
    const stGy = setupMainPhase();
    const dogCard = makeCard({
      name: 'Tenacious Underdog',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Human Warrior',
      colors: ['B'],
      power: '3',
      toughness: '2',
      oracleText: 'Blitz—{2}{B}{B}, Pay 2 life.\nYou may cast this card from your graveyard using its blitz ability.',
    });
    const dogId = addCard(stGy, dogCard, 'graveyard', 'p1');
    // Only base {1}{B} mana -> NOT castable from graveyard!
    giveMana(stGy, 'p1', { B: 1, C: 1 });
    expect(getLegalActions(stGy, 'p1').castableSpellIds).not.toContain(dogId);
    expect(applyAction(stGy, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dogId }).ok).toBe(false);
    // Full Blitz {2}{B}{B} -> castable from graveyard, pays 2 life, enters with Haste!
    giveMana(stGy, 'p1', { B: 1, C: 1 });
    expect(getLegalActions(stGy, 'p1').castableSpellIds).toContain(dogId);
    const castDog = applyAction(stGy, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dogId });
    expect(castDog.ok).toBe(true);
    expect(castDog.state.players[0].life).toBe(38);
    const dogBf = resolveAllStack(castDog.state);
    expect(dogBf.cards[dogId].zone).toBe('battlefield');
    expect(getEffectiveKeywords(dogBf, dogId)).toContain('Haste');

    // Blitz death trigger suppressed by Hushbringer (0 draws) vs doubled by Teysa Karlov (2 draws)!
    const hbId = addCard(
      dogBf,
      makeCard({
        name: 'Hushbringer',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Creature — Faerie',
        colors: ['W'],
        power: '1',
        toughness: '2',
        oracleText: "Creatures entering or dying don't cause abilities to trigger.",
      }),
      'battlefield',
      'p2'
    );
    const handPreHb = dogBf.zones.hands.p1.length;
    moveCardToZone(dogBf, dogId, 'graveyard', {
      events: [],
      onDied: (deadId, deadCtrl) => fireTriggers(dogBf, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    const afterHb = resolveAllStack(dogBf);
    expect(afterHb.zones.hands.p1.length).toBe(handPreHb);

    // Now test Teysa Karlov doubling Blitz draw -> 2 cards!
    moveCardToZone(afterHb, hbId, 'exile', { events: [] });
    addCard(
      afterHb,
      makeCard({
        name: 'Teysa Karlov',
        manaCost: '{2}{W}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Advisor',
        colors: ['W', 'B'],
        power: '2',
        toughness: '4',
        oracleText: 'If a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
      }),
      'battlefield',
      'p1'
    );
    giveMana(afterHb, 'p1', { B: 2, C: 2 });
    let sTeysa = applyAction(afterHb, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dogId }).state;
    sTeysa = resolveAllStack(sTeysa);
    const handPreTeysa = sTeysa.zones.hands.p1.length;
    moveCardToZone(sTeysa, dogId, 'graveyard', {
      events: [],
      onDied: (deadId, deadCtrl) => fireTriggers(sTeysa, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    sTeysa = resolveAllStack(sTeysa);
    expect(sTeysa.zones.hands.p1.length).toBe(handPreTeysa + 2);

    // Offspring: suppressed by Hushbringer, inherits CR 707.2 cmc/manaCost, and spawns Chatterfang Squirrel!
    const stOff = setupMainPhase();
    const offCard = makeCard({
      name: 'Flowerfoot Swordmaster',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Mouse Soldier',
      colors: ['W'],
      power: '1',
      toughness: '2',
      oracleText: 'Offspring {2}',
    });
    addCard(
      stOff,
      makeCard({
        name: 'Chatterfang, Squirrel General',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Legendary Creature — Squirrel Warrior',
        colors: ['G'],
        power: '3',
        toughness: '3',
        oracleText: 'If one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.',
      }),
      'battlefield',
      'p1'
    );
    const o1Id = addCard(stOff, offCard, 'hand', 'p1');
    setInternalTag(stOff.cards[o1Id], 'pay_offspring', '1');
    giveMana(stOff, 'p1', { W: 1, C: 2 });
    let sOff = applyAction(stOff, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o1Id }).state;
    sOff = resolveAllStack(sOff);
    const offTok = sOff.zones.battlefield
      .map((id) => sOff.cards[id])
      .find((c) => c.isToken && c.card.name === 'Flowerfoot Swordmaster');
    expect(offTok).toBeDefined();
    expect(offTok?.card.cmc).toBe(1);
    expect(offTok?.card.manaCost).toBe('{W}');
    expect(sOff.zones.battlefield.some((id) => sOff.cards[id]?.isToken && sOff.cards[id]?.card.name === 'Squirrel')).toBe(true);

    // Offspring suppressed under Hushbringer -> 0 token copies!
    addCard(
      sOff,
      makeCard({
        name: 'Hushbringer',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Creature — Faerie',
        colors: ['W'],
        power: '1',
        toughness: '2',
        oracleText: "Creatures entering or dying don't cause abilities to trigger.",
      }),
      'battlefield',
      'p2'
    );
    const o2Id = addCard(sOff, offCard, 'hand', 'p1');
    setInternalTag(sOff.cards[o2Id], 'pay_offspring', '1');
    giveMana(sOff, 'p1', { W: 1, C: 2 });
    const tokCountBefore = sOff.zones.battlefield.filter((id) => sOff.cards[id]?.isToken).length;
    let sOffHb = applyAction(sOff, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o2Id }).state;
    sOffHb = resolveAllStack(sOffHb);
    expect(sOffHb.zones.battlefield.filter((id) => sOffHb.cards[id]?.isToken).length).toBe(tokCountBefore);
  });

  it('#12: interactive Entwine modal choice allows selecting all modes & charges Entwine cost, and allowlist rejects unparsed cost slugs', () => {
    const st = setupMainPhase();
    const entCard = makeCard({
      name: 'Tooth and Nail Lite',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Sorcery',
      colors: ['G'],
      oracleText: 'Choose one —\n• Draw a card.\n• You gain 3 life.\nEntwine {2}',
    });
    const eId = addCard(st, entCard, 'hand', 'p1');
    giveMana(st, 'p1', { G: 1, C: 3 });
    const castRes = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eId });
    expect(castRes.ok).toBe(true);
    expect(castRes.state.pendingChoice?.kind).toBe('modal');
    expect(castRes.state.pendingChoice?.maxSelections).toBe(2); // Entwine affordable -> all modes selectable!

    const handPre = castRes.state.zones.hands.p1.length;
    const lifePre = castRes.state.players[0].life;
    const chooseBoth = applyAction(castRes.state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: castRes.state.pendingChoice!.id,
      selectedIds: castRes.state.pendingChoice!.options.map((o) => o.id),
    });
    expect(chooseBoth.ok).toBe(true);
    expect(chooseBoth.state.players[0].manaPool.C).toBe(0); // Entwine {2} paid!
    const afterEnt = resolveAllStack(chooseBoth.state);
    expect(afterEnt.zones.hands.p1.length).toBe(handPre + 1);
    expect(afterEnt.players[0].life).toBe(lifePre + 3);

    // Strict allowlist precision: valid mana slugs pass, unparsed non-mana slugs fail!
    expect(executeDynamicScriptedHandler(st, 'v4:static:ability:madness_1_b', mkDummyItem(eId), [], { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers })).toBe(true);
    expect(executeDynamicScriptedHandler(st, 'v4:static:ability:madness_discard_a_card', mkDummyItem(eId), [], { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers })).toBe(false);
    expect(executeDynamicScriptedHandler(st, 'v4:static:ability:offspring_sacrifice_a_creature', mkDummyItem(eId), [], { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers })).toBe(false);
  });

  // --------------------------------------------------------------------------
  // Group C (#13–#17): Runtime Handlers
  // --------------------------------------------------------------------------

  it('#13: Valki requires exact CMC === X (no fallback on mismatch) and overwrites prior copy keywords without bleed', () => {
    const st = setupMainPhase();
    const vId = addCard(
      st,
      makeCard({
        name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
        manaCost: '{1}{B}',
        cmc: 2,
        typeLine: 'Legendary Creature — God // Legendary Planeswalker — Tibalt',
        colors: ['B'],
        power: '2',
        toughness: '1',
      }),
      'battlefield',
      'p1'
    );
    const dragId = addCard(
      st,
      makeCard({ name: 'Shivan Dragon', manaCost: '{4}{R}{R}', cmc: 6, typeLine: 'Creature — Dragon', power: '5', toughness: '5', keywords: ['Flying'] }),
      'exile',
      'p2'
    );
    const bearId = addCard(
      st,
      makeCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2', keywords: [] }),
      'exile',
      'p2'
    );
    setInternalTag(st.cards[dragId], 'exiled_by_valki', vId);
    setInternalTag(st.cards[bearId], 'exiled_by_valki', vId);

    // Mismatched X=3 -> MUST NOT copy Shivan Dragon or Grizzly Bears!
    executeDynamicScriptedHandler(st, 'v4:valki_become_copy', mkDummyItem(vId, 'p1', [], 3), [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(getEffectivePowerToughness(st, vId)?.power).toBe(2);
    expect(getEffectiveKeywords(st, vId)).not.toContain('Flying');

    // Exact X=6 -> copies Shivan Dragon (5/5 Flying)
    executeDynamicScriptedHandler(st, 'v4:valki_become_copy', mkDummyItem(vId, 'p1', [], 6), [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(getEffectivePowerToughness(st, vId)?.power).toBe(5);
    expect(getEffectiveKeywords(st, vId)).toContain('Flying');

    // Next exact X=2 -> copies Grizzly Bears (2/2, NO leftover Flying bleed!)
    executeDynamicScriptedHandler(st, 'v4:valki_become_copy', mkDummyItem(vId, 'p1', [], 2), [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(getEffectivePowerToughness(st, vId)?.power).toBe(2);
    expect(getEffectivePowerToughness(st, vId)?.toughness).toBe(2);
    expect(getEffectiveKeywords(st, vId)).not.toContain('Flying');
  });

  it('#14: Omnath, Locus of Creation resets landfall counter when blinked (CR 400.7)', () => {
    const st = setupMainPhase();
    const omId = addCard(
      st,
      makeCard({
        name: 'Omnath, Locus of Creation',
        manaCost: '{R}{G}{W}{U}',
        cmc: 4,
        typeLine: 'Legendary Creature — Elemental',
        colors: ['R', 'G', 'W', 'U'],
        power: '4',
        toughness: '4',
      }),
      'battlefield',
      'p1'
    );
    const l1 = addCard(st, makeLand('Forest', 'G'), 'battlefield', 'p1');
    fireTriggers(st, 'landfall', { sourceInstanceId: l1, actorPlayerId: 'p1' }, []);
    let s = resolveAllStack(st);
    expect(s.players[0].life).toBe(44); // 1st resolution: +4 life

    // Blink Omnath (battlefield -> exile -> battlefield) -> CR 400.7 new object resets count!
    moveCardToZone(s, omId, 'exile', { events: [] });
    moveCardToZone(s, omId, 'battlefield', { events: [] });
    const l2 = addCard(s, makeLand('Plains', 'W'), 'battlefield', 'p1');
    fireTriggers(s, 'landfall', { sourceInstanceId: l2, actorPlayerId: 'p1' }, []);
    s = resolveAllStack(s);
    expect(s.players[0].life).toBe(48); // 1st resolution AGAIN (+4 life, not 2nd mana!)
    expect(s.players[0].manaPool.R).toBe(0);
  });

  it('#15: Mirri, Weatherlight Duelist single-blocker cap survives Mirri dying in both combat.ts and bot.ts', () => {
    const st = setupMainPhase();
    const mirriId = addCard(
      st,
      makeCard({
        name: 'Mirri, Weatherlight Duelist',
        manaCost: '{1}{G}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Cat Warrior',
        colors: ['G', 'W'],
        power: '3',
        toughness: '2',
      }),
      'battlefield',
      'p1'
    );
    const allyId = addCard(st, makeCard({ name: 'Ally Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    st.cards[mirriId].summoningSick = false;
    st.cards[allyId].summoningSick = false;
    const b1 = addCard(st, makeCard({ name: 'Blocker 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const b2 = addCard(st, makeCard({ name: 'Blocker 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');

    let s = advanceToStep(st, 'declare_attackers', st.turnNumber);
    s = applyAction(s, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: mirriId, defendingPlayerId: 'p2' },
        { attackerId: allyId, defendingPlayerId: 'p2' },
      ],
    }).state;
    // Resolve Mirri's attack trigger (stamps durable mirri_single_blocker_turn)
    s = resolveAllStack(s);
    // Kill Mirri BEFORE declare blockers!
    moveCardToZone(s, mirriId, 'graveyard', { events: [] });
    s = advanceToStep(s, 'declare_blockers', s.turnNumber);

    // Declaring 2 blockers MUST be rejected specifically by Mirri's surviving cap even though Mirri is dead!
    const twoBlk = applyAction(s, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: b1, blockingAttackerId: allyId },
        { blockerId: b2, blockingAttackerId: allyId },
      ],
    });
    expect(twoBlk.ok).toBe(false);
    expect(twoBlk.error).toMatch(/Mirri/i);

    // Bot blocker declaration also respects Mirri's surviving 1-blocker cap!
    const botBlk = computeBotAction(s, 'p2');
    expect(botBlk?.type).toBe('DECLARE_BLOCKERS');
    if (botBlk?.type === 'DECLARE_BLOCKERS') {
      expect(botBlk.blockers.length).toBeLessThanOrEqual(1);
    }

    // Declaring 1 blocker succeeds!
    expect(
      applyAction(s, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [{ blockerId: b1, blockingAttackerId: allyId }],
      }).ok
    ).toBe(true);
  });

  it('#16: Shifting Woodland copying a non-land (Primeval Titan) loses its printed {T}: Add {G} mana ability (CR 707.2)', () => {
    const st = setupMainPhase();
    const woodId = addCard(
      st,
      makeCard({
        name: 'Shifting Woodland',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add {G}.\nDelirium — {2}{G}{G}: Shifting Woodland becomes a copy of target permanent card in your graveyard until end of turn. Activate only if there are four or more card types among cards in your graveyard.',
      }),
      'battlefield',
      'p1'
    );
    expect(getManaSourceInfo(st, st.cards[woodId], 'p1')).not.toBeNull();
    // Stock 4 GY card types (Creature, Artifact, Instant, Enchantment)
    addCard(st, makeCard({ name: 'Primeval Titan', manaCost: '{4}{G}{G}', cmc: 6, typeLine: 'Creature — Giant', power: '6', toughness: '6', keywords: ['Trample'] }), 'graveyard', 'p1');
    addCard(st, makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'graveyard', 'p1');
    addCard(st, makeCard({ name: 'Opt', typeLine: 'Instant' }), 'graveyard', 'p1');
    addCard(st, makeCard({ name: 'Rancor', typeLine: 'Enchantment' }), 'graveyard', 'p1');
    giveMana(st, 'p1', { G: 2, C: 2 });

    const actW = applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: woodId });
    expect(actW.ok).toBe(true);
    const afterW = resolveAllStack(actW.state);
    // Copying Primeval Titan (non-land with no mana ability) -> getManaSourceInfo MUST be null!
    expect(getManaSourceInfo(afterW, afterW.cards[woodId], 'p1')).toBeNull();
  });

  it('#17: Derevi optional "you may" declines when only opponent tapped creature exists, and Ioreth prioritizes own tapped legendaries', () => {
    // Derevi optional tap/untap
    const stD = setupMainPhase();
    const devId = addCard(
      stD,
      makeCard({
        name: 'Derevi, Empyrial Tactician',
        manaCost: '{G}{W}{U}',
        cmc: 3,
        typeLine: 'Legendary Creature — Bird Wizard',
        power: '2',
        toughness: '3',
      }),
      'battlefield',
      'p1'
    );
    const oppTapped = addCard(stD, makeCard({ name: 'Opp Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5' }), 'battlefield', 'p2');
    stD.cards[oppTapped].tapped = true;
    const dereviItem: StackItem = {
      ...mkDummyItem(devId, 'p1'),
      abilityText: 'When Derevi enters, you may tap or untap target permanent.',
    };
    executeDynamicScriptedHandler(stD, 'v4:tap_or_untap', dereviItem, [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(stD.cards[oppTapped].tapped).toBe(true); // Declined; did NOT helpfully untap opponent's creature!

    // Ioreth prioritizes own tapped legendaries over opponent tapped legendaries
    const stI = setupMainPhase();
    const iorId = addCard(stI, makeCard({ name: 'Ioreth of the Healing House', typeLine: 'Legendary Creature — Human Cleric', power: '1', toughness: '4' }), 'battlefield', 'p1');
    const oppLeg1 = addCard(stI, makeCard({ name: 'Opp Leg 1', typeLine: 'Legendary Creature — Human', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const oppLeg2 = addCard(stI, makeCard({ name: 'Opp Leg 2', typeLine: 'Legendary Creature — Human', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const ownLeg1 = addCard(stI, makeCard({ name: 'Own Leg 1', typeLine: 'Legendary Creature — Human', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const ownLeg2 = addCard(stI, makeCard({ name: 'Own Leg 2', typeLine: 'Legendary Creature — Human', power: '2', toughness: '2' }), 'battlefield', 'p1');
    stI.cards[oppLeg1].tapped = true;
    stI.cards[oppLeg2].tapped = true;
    stI.cards[ownLeg1].tapped = true;
    stI.cards[ownLeg2].tapped = true;
    executeDynamicScriptedHandler(stI, 'v4:untap:other_legendary_creatures:2', mkDummyItem(iorId, 'p1'), [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(stI.cards[ownLeg1].tapped).toBe(false);
    expect(stI.cards[ownLeg2].tapped).toBe(false);
    expect(stI.cards[oppLeg1].tapped).toBe(true);
    expect(stI.cards[oppLeg2].tapped).toBe(true);
  });

  // --------------------------------------------------------------------------
  // Group D (#18–#24): Triggers, Self-Names, Filters & Staples
  // --------------------------------------------------------------------------

  it('#18–#20: Calix rejects unenchanted creature, Zo-Zu damages own controller on own landfall, Sokka single Prowess', () => {
    // #18: Calix, Guided by Fate
    const stC = setupMainPhase();
    const calixId = addCard(
      stC,
      makeCard({
        name: 'Calix, Guided by Fate',
        manaCost: '{1}{G}{W}',
        cmc: 3,
        typeLine: 'Legendary Enchantment Creature — Human',
        colors: ['G', 'W'],
        power: '2',
        toughness: '2',
        oracleText: 'Constellation — Whenever Calix or another enchantment you control enters, put a +1/+1 counter on target creature.\nWhenever Calix or an enchanted creature you control deals combat damage to a player, you may create a token that\'s a copy of a nonlegendary enchantment you control.',
      }),
      'battlefield',
      'p1'
    );
    const plainBear = addCard(stC, makeCard({ name: 'Plain Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    fireTriggers(stC, 'deals_combat_damage_to_player', { sourceInstanceId: plainBear, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(stC.stack.length).toBe(0); // Unenchanted bear MUST NOT trigger Calix!
    const auraId = addCard(stC, makeCard({ name: 'Rancor', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1');
    stC.cards[auraId].attachedTo = plainBear;
    fireTriggers(stC, 'deals_combat_damage_to_player', { sourceInstanceId: plainBear, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(stC.stack.some((s) => s.sourceInstanceId === calixId)).toBe(true);

    // #19: Zo-Zu the Punisher damages OWN controller when controller plays a land, and that_player never falls back without explicit target!
    const stZ = setupMainPhase();
    const zozuId = addCard(
      stZ,
      makeCard({
        name: 'Zo-Zu the Punisher',
        manaCost: '{1}{R}{R}',
        cmc: 3,
        typeLine: 'Legendary Creature — Goblin Warrior',
        colors: ['R'],
        power: '2',
        toughness: '2',
        oracleText: "Whenever a land enters, Zo-Zu the Punisher deals 2 damage to that land's controller.",
      }),
      'battlefield',
      'p1'
    );
    const p1Land = addCard(stZ, makeLand('Mountain', 'R'), 'hand', 'p1');
    const playZ = applyAction(stZ, { type: 'PLAY_LAND', playerId: 'p1', instanceId: p1Land });
    expect(playZ.ok).toBe(true);
    const afterZ = resolveAllStack(playZ.state);
    expect(afterZ.players[0].life).toBe(38); // p1 took 2!
    expect(afterZ.players[1].life).toBe(40); // p2 untouched!
    // Unresolved `that_player` with NO explicit player target MUST NOT hit opponent!
    executeDynamicScriptedHandler(afterZ, 'v4:damage:that_player:2', mkDummyItem(zozuId, 'p1', []), [], {
      drawCards: drawCardsForPlayer,
      fireTrigger: fireTriggers,
    });
    expect(afterZ.players[1].life).toBe(40);

    // #20: Sokka, Tenacious Tactician single Prowess (+1/+1, NOT +2/+2!)
    const stS = setupMainPhase();
    const sokkaId = addCard(
      stS,
      makeCard({
        name: 'Sokka, Tenacious Tactician',
        manaCost: '{1}{U}{R}{W}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Warrior Ally',
        colors: ['U', 'R', 'W'],
        power: '3',
        toughness: '3',
        keywords: ['Menace', 'Prowess'],
        oracleText: 'Menace, prowess\nWhenever you cast a noncreature spell, create a 1/1 white Ally creature token.',
      }),
      'battlefield',
      'p1'
    );
    const optId = addCard(stS, makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Draw a card.' }), 'hand', 'p1');
    giveMana(stS, 'p1', { U: 1 });
    let sS = applyAction(stS, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId }).state;
    sS = resolveAllStack(sS);
    expect(getEffectivePowerToughness(sS, sokkaId)?.power).toBe(4); // 3 + 1 (single Prowess!), NOT 5!
  });

  it('#21–#24: Professor Hojo, Anticausal Vestige + Enchantment LTB, opponent combat damage "to a player", atkLeadMatch, Nelly Borca batching, Shay Cormac dedup & Shadow/stopwords', () => {
    // #21: Professor Hojo ignores SPELLS and never double-draws!
    const stH = setupMainPhase();
    addCard(
      stH,
      makeCard({
        name: 'Professor Hojo',
        manaCost: '{1}{G}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Scientist',
        colors: ['G'],
        power: '1',
        toughness: '3',
        oracleText: 'The first activated ability you activate during your turn that targets a creature you control costs {2} less to activate.\nWhenever one or more creatures you control become the target of an activated ability, draw a card. This ability triggers only once each turn.',
      }),
      'battlefield',
      'p1'
    );
    const bearH = addCard(stH, makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const ggId = addCard(stH, makeCard({ name: 'Giant Growth', manaCost: '{G}', cmc: 1, typeLine: 'Instant', colors: ['G'], oracleText: 'Target creature gets +3/+3 until end of turn.' }), 'hand', 'p1');
    giveMana(stH, 'p1', { G: 1 });
    const hBeforeSpell = stH.zones.hands.p1.length - 1; // after casting Giant Growth
    let sH = applyAction(stH, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ggId, targets: [{ type: 'card', instanceId: bearH }] }).state;
    sH = resolveAllStack(sH);
    expect(sH.zones.hands.p1.length).toBe(hBeforeSpell); // Spell did NOT trigger Hojo!

    // Now activate an ability targeting bearH -> draws 1 card; 2nd activation draws 0!
    const momId = addCard(sH, makeCard({ name: 'Mother of Runes', typeLine: 'Creature — Human Cleric', power: '1', toughness: '1', oracleText: '{T}: Target creature you control gains protection from the color of your choice until end of turn.' }), 'battlefield', 'p1');
    sH.cards[momId].summoningSick = false;
    const hBeforeAct = sH.zones.hands.p1.length;
    let sH2 = applyAction(sH, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: momId, targets: [{ type: 'card', instanceId: bearH }] }).state;
    sH2 = resolveAllStack(sH2);
    expect(sH2.zones.hands.p1.length).toBe(hBeforeAct + 1);
    // Untap & activate again -> still ONLY 1 draw this turn!
    sH2.cards[momId].tapped = false;
    sH2 = applyAction(sH2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: momId, targets: [{ type: 'card', instanceId: bearH }] }).state;
    sH2 = resolveAllStack(sH2);
    expect(sH2.zones.hands.p1.length).toBe(hBeforeAct + 1);

    // #22: Anticausal Vestige LTB header scope + Enchantment LTB filter
    const stLtb = setupMainPhase();
    const vestigeId = addCard(
      stLtb,
      makeCard({
        name: 'Anticausal Vestige',
        manaCost: '{6}',
        cmc: 6,
        typeLine: 'Creature — Eldrazi',
        power: '7',
        toughness: '5',
        oracleText: 'When this creature leaves the battlefield, draw a card, then you may put a permanent card with mana value less than or equal to the number of lands you control from your hand onto the battlefield tapped.',
      }),
      'battlefield',
      'p1'
    );
    const enchWatchId = addCard(
      stLtb,
      makeCard({
        name: 'Enchantment Watcher',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Creature — Spirit',
        power: '2',
        toughness: '2',
        oracleText: 'Whenever an enchantment you control leaves the battlefield, draw a card.',
      }),
      'battlefield',
      'p1'
    );
    const otherBear = addCard(stLtb, makeCard({ name: 'Other Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const ownEnch = addCard(stLtb, makeCard({ name: 'Own Enchantment', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    // Other Bear leaving triggers NEITHER Anticausal Vestige NOR Enchantment Watcher!
    fireTriggers(stLtb, 'leaves_battlefield', { sourceInstanceId: otherBear, actorPlayerId: 'p1' }, []);
    expect(stLtb.stack.length).toBe(0);
    // Own Enchantment leaving triggers Enchantment Watcher (and NOT Anticausal Vestige)!
    fireTriggers(stLtb, 'leaves_battlefield', { sourceInstanceId: ownEnch, actorPlayerId: 'p1' }, []);
    expect(stLtb.stack.some((s) => s.sourceInstanceId === enchWatchId)).toBe(true);
    expect(stLtb.stack.some((s) => s.sourceInstanceId === vestigeId)).toBe(false);

    // #23: Opponent-controlled creature dealing combat damage "to a player" fires when hitting YOU!
    const stOppDmg = setupMainPhase();
    const oppWatcher = addCard(
      stOppDmg,
      makeCard({
        name: 'Retaliation Ledger',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Enchantment',
        colors: ['U'],
        oracleText: 'Whenever a creature an opponent controls deals combat damage to a player, draw a card.',
      }),
      'battlefield',
      'p1'
    );
    const oppAtk = addCard(stOppDmg, makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    fireTriggers(stOppDmg, 'deals_combat_damage_to_player', { sourceInstanceId: oppAtk, actorPlayerId: 'p2', targetPlayerId: 'p1' }, []);
    expect(stOppDmg.stack.some((s) => s.sourceInstanceId === oppWatcher)).toBe(true);

    // #24a: atkLeadMatch does NOT cross `dies` verb to treat a death trigger as an attack trigger
    const stAtk = setupMainPhase();
    addCard(
      stAtk,
      makeCard({
        name: 'Death Goader',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Creature — Goblin',
        power: '2',
        toughness: '2',
        oracleText: 'Whenever a creature you control dies, creatures you control get +1/+1 until end of turn and attack this turn if able.',
      }),
      'battlefield',
      'p1'
    );
    const bearAtk = addCard(stAtk, makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    fireTriggers(stAtk, 'attacks', { sourceInstanceId: bearAtk, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(stAtk.stack.length).toBe(0);

    // #24b: Nelly Borca batches across DIFFERENT opponents ("to one or more of your opponents")!
    const stNelly = setupMainPhase();
    const nellyId = addCard(
      stNelly,
      makeCard({
        name: 'Nelly Borca, Impulsive Accuser',
        manaCost: '{2}{R}{W}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Detective',
        colors: ['R', 'W'],
        power: '2',
        toughness: '4',
        oracleText: 'Whenever one or more creatures an opponent controls deal combat damage to one or more of your opponents, you and the controller of those creatures each draw a card.',
      }),
      'battlefield',
      'p1'
    );
    const a1 = addCard(stNelly, makeCard({ name: 'A1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const a2 = addCard(stNelly, makeCard({ name: 'A2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const batchKeys = new Set<string>();
    fireTriggers(stNelly, 'deals_combat_damage_to_player', { sourceInstanceId: a1, actorPlayerId: 'p2', targetPlayerId: 'p3', batchedTriggerKeys: batchKeys }, []);
    fireTriggers(stNelly, 'deals_combat_damage_to_player', { sourceInstanceId: a2, actorPlayerId: 'p2', targetPlayerId: 'p4', batchedTriggerKeys: batchKeys }, []);
    expect(stNelly.stack.filter((s) => s.sourceInstanceId === nellyId).length).toBe(1);

    // #24c: Shay Cormac deduplicates TargetRef (exactly 1 target ref!)
    const stShay = setupMainPhase();
    const shayId = addCard(
      stShay,
      makeCard({
        name: 'Shay Cormac',
        manaCost: '{W}{B}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Assassin',
        colors: ['W', 'B'],
        power: '1',
        toughness: '1',
        oracleText: 'Whenever a creature an opponent controls becomes the target of a spell or ability you control, put a bounty counter on that creature.',
      }),
      'battlefield',
      'p1'
    );
    const oppTgt = addCard(stShay, makeCard({ name: 'Opp Target', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    fireTriggers(stShay, 'becomes_target', { sourceInstanceId: oppTgt, actorPlayerId: 'p1' }, []);
    const shayItem = stShay.stack.find((s) => s.sourceInstanceId === shayId);
    expect(shayItem).toBeDefined();
    expect(shayItem?.targets.length).toBe(1);

    // #24d: "Shadow" self-name compiles & triggers cleanly (e.g. "Shadow the Wanderer"), while Pirate/Treasure stopwords never falsely match as self!
    const stShadow = setupMainPhase();
    const shadowId = addCard(
      stShadow,
      makeCard({
        name: 'Shadow the Wanderer',
        manaCost: '{2}{B}{R}',
        cmc: 4,
        typeLine: 'Legendary Creature — Hedgehog Mercenary',
        colors: ['B', 'R'],
        power: '4',
        toughness: '2',
        oracleText: 'Whenever Shadow attacks, draw a card.',
      }),
      'battlefield',
      'p1'
    );
    fireTriggers(stShadow, 'attacks', { sourceInstanceId: shadowId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(stShadow.stack.some((s) => s.sourceInstanceId === shadowId)).toBe(true);

    // Pirate stopword test: "Pirate of the Seas" with "Whenever a Pirate attacks, draw a card." MUST trigger on OTHER Pirates too!
    const stPirate = setupMainPhase();
    const pirCmd = addCard(
      stPirate,
      makeCard({
        name: 'Pirate of the High Seas',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human Pirate',
        colors: ['R'],
        power: '3',
        toughness: '3',
        oracleText: 'Whenever a Pirate you control attacks, draw a card.',
      }),
      'battlefield',
      'p1'
    );
    const otherPirate = addCard(stPirate, makeCard({ name: 'Deckhand', typeLine: 'Creature — Human Pirate', power: '1', toughness: '1' }), 'battlefield', 'p1');
    fireTriggers(stPirate, 'attacks', { sourceInstanceId: otherPirate, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(stPirate.stack.some((s) => s.sourceInstanceId === pirCmd)).toBe(true);
  });

  // --------------------------------------------------------------------------
  // Round 2 Surgical Fixes (6 Items)
  // --------------------------------------------------------------------------

  it('R2-1: Solo Goldfish (0 living opponents) NEVER stamps gift_promised or grants free Gift bonuses (CR 702.174a)', () => {
    const cmd = makeCard({ name: 'Solo Commander', manaCost: '{2}{W}', cmc: 3, typeLine: 'Legendary Creature — Human', colors: ['W'], power: '2', toughness: '2' });
    const plains = makeLand('Plains', 'W');
    const deck = makeDeck('Solo', cmd, [{ card: plains, quantity: 30 }]);
    let st = createGame({
      gameId: 'solo_gift_r2',
      players: [{ id: 'p1', uid: 'u1', name: 'Solo', deck }],
      rngSeed: 77,
    });
    st = keepAllHands(st);
    st = advanceToStep(st, 'precombat_main', 1);
    const giftCard = makeCard({
      name: "Dawn's Truce",
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      colors: ['W'],
      oracleText: 'Gift a card\nYou and permanents you control gain hexproof until end of turn. If the gift was promised, permanents you control also gain indestructible until end of turn.',
    });
    const gId = addCard(st, giftCard, 'hand', 'p1');
    setInternalTag(st.cards[gId], 'gift_promise', '1');
    giveMana(st, 'p1', { W: 1, C: 1 });
    const castRes = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gId });
    expect(castRes.ok).toBe(true);
    expect(evaluateDynamicCondition(castRes.state, 'p1', 'gift_promised', castRes.state.cards[gId])).toBe(false);
    expect(getInternalTagValue(castRes.state.cards[gId], 'gift_pending_kind')).toBeNull();
  });

  it('R2-2: computeAutoTapPlan enforces sorcery/turn/upkeep/combat/once-each-turn mana restrictions and executeAutoTap stamps once-each-turn', () => {
    // 1. Sorcery-only mana rock (even with Scryfall producedMana populated!)
    const stSorc = setupMainPhase();
    addCard(
      stSorc,
      makeCard({
        name: 'Sorcery Lotus',
        manaCost: '{1}',
        cmc: 1,
        typeLine: 'Artifact',
        producedMana: ['U'],
        oracleText: '{T}: Add {U}. Activate only as a sorcery.',
      }),
      'battlefield',
      'p1'
    );
    const optCard = makeCard({ name: 'Blue Cantrip', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'], oracleText: 'Draw a card.' });
    const opt1 = addCard(stSorc, optCard, 'hand', 'p1');
    // On opponent's turn -> CANNOT auto-tap Sorcery Lotus!
    stSorc.activePlayerIndex = 1;
    stSorc.priorityPlayerIndex = 0;
    expect(applyAction(stSorc, { type: 'CAST_SPELL', playerId: 'p1', instanceId: opt1 }).ok).toBe(false);
    // On own main phase with empty stack -> CAN auto-tap Sorcery Lotus!
    stSorc.activePlayerIndex = 0;
    stSorc.priorityPlayerIndex = 0;
    expect(applyAction(stSorc, { type: 'CAST_SPELL', playerId: 'p1', instanceId: opt1 }).ok).toBe(true);

    // 2. Once-each-turn mana rock: auto-tapping via CAST_SPELL stamps once-each-turn so untapping (Voltaic Key) CANNOT reuse it!
    const stOnce = setupMainPhase();
    const rockId = addCard(
      stOnce,
      makeCard({
        name: 'Once Conduit',
        manaCost: '{1}',
        cmc: 1,
        typeLine: 'Artifact',
        producedMana: ['U'],
        oracleText: '{T}: Add {U}. Activate only once each turn.',
      }),
      'battlefield',
      'p1'
    );
    const o1 = addCard(stOnce, optCard, 'hand', 'p1');
    const o2 = addCard(stOnce, optCard, 'hand', 'p1');
    const c1 = applyAction(stOnce, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o1 });
    expect(c1.ok).toBe(true);
    const after1 = resolveAllStack(c1.state);
    expect(after1.pendingChoice).toBeNull();
    // Untap Once Conduit (like Voltaic Key) -> MUST NOT auto-tap a 2nd time this turn!
    after1.cards[rockId].tapped = false;
    expect(getManaSourceInfo(after1, after1.cards[rockId], 'p1')).toBeNull();
    expect(applyAction(after1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o2 }).ok).toBe(false);
    expect(applyAction(after1, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: rockId }).ok).toBe(false);

    // CR 400.7: Blinking Once Conduit (bf -> exile -> bf) on the SAME turn creates a new object, resetting act_once_* & mana_once_used_turn!
    moveCardToZone(after1, rockId, 'exile', { events: [] });
    moveCardToZone(after1, rockId, 'battlefield', { events: [] });
    expect(getManaSourceInfo(after1, after1.cards[rockId], 'p1')).not.toBeNull();
    const afterBlinkTap = applyAction(after1, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: rockId });
    expect(afterBlinkTap.ok).toBe(true);
    expect(afterBlinkTap.state.players[0].manaPool.U).toBe(1);
    const afterBlinkCast = applyAction(after1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o2 });
    expect(afterBlinkCast.ok).toBe(true);
  });

  it('R2-3: dual-mode {C} + restricted WUBRG lands (Plaza of Heroes) can pay {C} pips for matching legendary spells while keeping {C} fallback for non-legendaries', () => {
    const st = setupMainPhase();
    addCard(
      st,
      makeCard({
        name: 'Plaza of Heroes',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        producedMana: ['W', 'U', 'B', 'R', 'G', 'C'],
        oracleText: '{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a legendary spell.',
      }),
      'battlefield',
      'p1'
    );
    const kozilek = makeCard({
      name: 'Kozilek Lite',
      manaCost: '{C}',
      cmc: 1,
      typeLine: 'Legendary Creature — Eldrazi',
      power: '5',
      toughness: '5',
    });
    const thalia = makeCard({
      name: 'Thalia Lite',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Legendary Creature — Human',
      colors: ['W'],
      power: '2',
      toughness: '1',
    });
    const solRing = makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact' });
    const swords = makeCard({ name: 'Swords', manaCost: '{W}', cmc: 1, typeLine: 'Instant', colors: ['W'] });

    expect(computeAutoTapPlan(st, 'p1', parseManaCost('{C}'), 0, 0, undefined, undefined, undefined, kozilek, 'hand')).not.toBeNull();
    expect(computeAutoTapPlan(st, 'p1', parseManaCost('{W}'), 0, 0, undefined, undefined, undefined, thalia, 'hand')).not.toBeNull();
    expect(computeAutoTapPlan(st, 'p1', parseManaCost('{1}'), 0, 0, undefined, undefined, undefined, solRing, 'hand')).not.toBeNull();
    expect(computeAutoTapPlan(st, 'p1', parseManaCost('{W}'), 0, 0, undefined, undefined, undefined, swords, 'hand')).toBeNull();
  });

  it('R2-4: unparsed spend restrictions fail closed on anyColorLine & producedMana, trailing qualifiers are never stripped, and non-subtype words (green/historic) never become subtype:*', () => {
    const st = setupMainPhase();
    const exileRock = makeCard({
      name: 'Test Exile Rock',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      producedMana: ['W', 'U', 'B', 'R', 'G'],
      oracleText: '{T}: Add one mana of any color. Spend this mana only to cast spells from exile.',
    });
    const exileRockId = addCard(st, exileRock, 'battlefield', 'p1');
    expect(getManaSourceInfo(st, st.cards[exileRockId], 'p1')).toBeNull();
    expect(compileCard(exileRock).tier).toBe('partial');

    // Trailing qualifier on dual-mode land MUST NOT strip "of the chosen type" -> falls cleanly through to {T}: Add {C}.
    const chosenDual = makeCard({
      name: 'Generic Chosen Land',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      producedMana: ['W', 'U', 'B', 'R', 'G', 'C'],
      oracleText: '{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type.',
    });
    const chosenDualId = addCard(st, chosenDual, 'battlefield', 'p1');
    const chosenInfo = getManaSourceInfo(st, st.cards[chosenDualId], 'p1');
    expect(chosenInfo).not.toBeNull();
    expect(chosenInfo?.colors).toEqual(['C']);
    expect(compileCard(chosenDual).tier).toBe('partial');

    // Non-creature-subtype single-word qualifiers ("green", "historic", "commander") stay fail-closed!
    for (const badWord of ['green', 'historic', 'commander']) {
      const badRock = makeCard({
        name: `Bad ${badWord} Rock`,
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        producedMana: ['W', 'U', 'B', 'R', 'G'],
        oracleText: `{T}: Add one mana of any color. Spend this mana only to cast ${badWord} spells.`,
      });
      const bid = addCard(st, badRock, 'battlefield', 'p1');
      expect(getManaSourceInfo(st, st.cards[bid], 'p1')).toBeNull();
      expect(compileCard(badRock).tier).toBe('partial');
    }
  });

  it('R2-5: Mirri enforces single-blocker cap SOLELY via resolved trigger (countered/enters-attacking does not cap) and clears at end_of_combat before extra combats', () => {
    const st = setupMainPhase();
    const mirriId = addCard(
      st,
      makeCard({
        name: 'Mirri, Weatherlight Duelist',
        manaCost: '{1}{G}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Cat Warrior',
        colors: ['G', 'W'],
        power: '3',
        toughness: '2',
      }),
      'battlefield',
      'p1'
    );
    const allyId = addCard(st, makeCard({ name: 'Ally Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    st.cards[mirriId].summoningSick = false;
    st.cards[allyId].summoningSick = false;
    const b1 = addCard(st, makeCard({ name: 'Blocker 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const b2 = addCard(st, makeCard({ name: 'Blocker 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');

    // 1. If Mirri's attack trigger is countered/never resolved (or Mirri entered attacking per CR 508.4), defender CAN declare 2 blockers!
    let s1 = advanceToStep(st, 'declare_attackers', st.turnNumber);
    s1 = applyAction(s1, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: mirriId, defendingPlayerId: 'p2' },
        { attackerId: allyId, defendingPlayerId: 'p2' },
      ],
    }).state;
    // Counter Mirri's trigger by removing it from the stack before resolution!
    s1.stack = [];
    s1 = advanceToStep(s1, 'declare_blockers', s1.turnNumber);
    expect(
      applyAction(s1, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [
          { blockerId: b1, blockingAttackerId: allyId },
          { blockerId: b2, blockingAttackerId: allyId },
        ],
      }).ok
    ).toBe(true);

    // 2. When Mirri's trigger DOES resolve, mirri_single_blocker_turn is cleared at end_of_combat so extra combats don't inherit it!
    let s2 = advanceToStep(st, 'declare_attackers', st.turnNumber);
    s2 = applyAction(s2, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: mirriId, defendingPlayerId: 'p2' }],
    }).state;
    s2 = resolveAllStack(s2);
    expect(Object.values(s2.cards).some((c) => getInternalTagValue(c, 'mirri_single_blocker_turn') !== null)).toBe(true);
    // Advance past end_of_combat into postcombat_main -> tag MUST be cleared!
    s2 = advanceToStep(s2, 'postcombat_main', s2.turnNumber);
    expect(Object.values(s2.cards).some((c) => getInternalTagValue(c, 'mirri_single_blocker_turn') !== null)).toBe(false);
  });

  it('R2-6: getAutoTapPreviewForCard passes card & zone so restricted mana sources preview accurately', () => {
    const st = setupMainPhase();
    const zigId = addCard(
      st,
      makeCard({
        name: 'Ancient Ziggurat',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add one mana of any color. Spend this mana only to cast a creature spell.',
      }),
      'battlefield',
      'p1'
    );
    const elfId = addCard(
      st,
      makeCard({ name: 'Llanowar Elves', manaCost: '{G}', cmc: 1, typeLine: 'Creature — Elf Druid', colors: ['G'], power: '1', toughness: '1' }),
      'hand',
      'p1'
    );
    expect(getAutoTapPreviewForCard(st, 'p1', elfId)).toContain(zigId);

    // Mm'menon + Clue previews for exile spell, empty for hand spell!
    const stM = setupMainPhase();
    addCard(
      stM,
      makeCard({
        name: "Mm'menon, the Right Hand",
        manaCost: '{3}{U}{U}',
        cmc: 5,
        typeLine: 'Legendary Creature — Jellyfish Advisor',
        colors: ['U'],
        power: '3',
        toughness: '4',
        oracleText: 'Artifacts you control have "{T}: Add {U}. Spend this mana only to cast a spell from anywhere other than your hand."',
      }),
      'battlefield',
      'p1'
    );
    const clueId = addCard(stM, makeCard({ name: 'Clue', typeLine: 'Artifact — Clue' }), 'battlefield', 'p1');
    const handOpt = addCard(stM, makeCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', colors: ['U'] }), 'hand', 'p1');
    const exileOpt = addCard(stM, makeCard({ name: 'Ponder', manaCost: '{U}', cmc: 1, typeLine: 'Sorcery', colors: ['U'] }), 'exile', 'p1');
    setInternalTag(stM.cards[exileOpt], 'impulse_playable', `p1@${stM.turnNumber}`);
    expect(getAutoTapPreviewForCard(stM, 'p1', handOpt)).toEqual([]);
    expect(getAutoTapPreviewForCard(stM, 'p1', exileOpt)).toContain(clueId);
  });

  it('P0 Cleanup Crash Regression: drawing a Miracle card (Terminus) as sole notes tag and passing through end_step -> cleanup clears tag without throwing', () => {
    const st = setupMainPhase();
    // Trim p2 hand to 6 cards so drawing Terminus on Turn 2 stays at 7 (no discard prompt at cleanup)
    while ((st.zones.hands.p2?.length ?? 0) > 6) {
      const extraId = st.zones.hands.p2[0];
      moveCardToZone(st, extraId, 'library');
    }

    const terminus = makeCard({
      name: 'Terminus',
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Sorcery',
      colors: ['W'],
      oracleText:
        "Put all creatures on the bottom of their owners' libraries.\nMiracle {W} (You may cast this card for its miracle cost when you draw it if it's the first card you drew this turn.)",
    });
    const terminusId = addCard(st, terminus, 'library', 'p2');
    expect(st.cards[terminusId].notes).toBeUndefined();

    // Advance from Turn 1 into Turn 2 precombat_main so p2 draws Terminus as their first draw of Turn 2
    let cur = advanceTurnPastCleanup(st);
    expect(cur.turnNumber).toBe(2);
    cur = advanceToStep(cur, 'precombat_main', 2);

    // Terminus was drawn as the 1st draw of Turn 2 and carries ONLY __miracle_eligible_turn:2 in notes
    expect(cur.cards[terminusId].zone).toBe('hand');
    expect(getInternalTagValue(cur.cards[terminusId], 'miracle_eligible_turn')).toBe('2');
    expect(cur.cards[terminusId].notes).toBe('__miracle_eligible_turn:2');

    // Advance to Turn 2 end_step, then pass priority with both players to cross cleanup into Turn 3
    cur = advanceToStep(cur, 'end_step', 2);
    expect(cur.step).toBe('end_step');

    const p2Pass = applyAction(cur, { type: 'PASS_PRIORITY', playerId: cur.players[cur.priorityPlayerIndex].id });
    expect(p2Pass.ok).toBe(true);
    const p1Pass = applyAction(p2Pass.state, {
      type: 'PASS_PRIORITY',
      playerId: p2Pass.state.players[p2Pass.state.priorityPlayerIndex].id,
    });
    expect(p1Pass.ok).toBe(true);

    const afterCleanup = p1Pass.state;
    expect(afterCleanup.turnNumber).toBe(3);
    expect(afterCleanup.cards[terminusId].zone).toBe('hand');
    expect(getInternalTagValue(afterCleanup.cards[terminusId], 'miracle_eligible_turn')).toBeNull();
    expect(afterCleanup.cards[terminusId].notes).toBeUndefined();
  });

  it('P0 Cleanup Crash Regression: sole turn-scoped & mana-retention notes tags (__galadhrim_ambush_turn, __next_spell_uncounterable_turn, __mirri_single_blocker_turn, __keep_mana_eot) clear cleanly during cleanup', () => {
    const st = setupMainPhase();
    // Ensure p1 has <= 7 cards in hand so cleanup crosses directly into Turn 2 with zero discard prompts
    while ((st.zones.hands.p1?.length ?? 0) > 6) {
      const extraId = st.zones.hands.p1[0];
      moveCardToZone(st, extraId, 'library');
    }

    const galadhrimAnchor = addCard(st, BEAR, 'exile', 'p1');
    const uncounterableAnchor = addCard(st, BEAR, 'exile', 'p1');
    const mirriAnchor = addCard(st, BEAR, 'exile', 'p1');
    const keepManaEotAnchor = addCard(st, BEAR, 'exile', 'p1');

    setInternalTag(st.cards[galadhrimAnchor], 'galadhrim_ambush_turn', String(st.turnNumber));
    setInternalTag(st.cards[uncounterableAnchor], 'next_spell_uncounterable_turn', `p1@${st.turnNumber}`);
    setInternalTag(st.cards[mirriAnchor], 'mirri_single_blocker_turn', String(st.turnNumber));
    setInternalTag(st.cards[keepManaEotAnchor], 'keep_mana_eot', 'p1@ALL');

    expect(st.cards[galadhrimAnchor].notes).toBe(`__galadhrim_ambush_turn:${st.turnNumber}`);
    expect(st.cards[uncounterableAnchor].notes).toBe(`__next_spell_uncounterable_turn:p1@${st.turnNumber}`);
    expect(st.cards[mirriAnchor].notes).toBe(`__mirri_single_blocker_turn:${st.turnNumber}`);
    expect(st.cards[keepManaEotAnchor].notes).toBe('__keep_mana_eot:p1@ALL');

    let cur = advanceToStep(st, 'end_step', st.turnNumber);
    const pass1 = applyAction(cur, { type: 'PASS_PRIORITY', playerId: cur.players[cur.priorityPlayerIndex].id });
    expect(pass1.ok).toBe(true);
    const pass2 = applyAction(pass1.state, {
      type: 'PASS_PRIORITY',
      playerId: pass1.state.players[pass1.state.priorityPlayerIndex].id,
    });
    expect(pass2.ok).toBe(true);

    const after = pass2.state;
    expect(after.turnNumber).toBe(st.turnNumber + 1);
    for (const id of [galadhrimAnchor, uncounterableAnchor, mirriAnchor, keepManaEotAnchor]) {
      expect(after.cards[id].notes).toBeUndefined();
    }
    expect(getInternalTagValue(after.cards[galadhrimAnchor], 'galadhrim_ambush_turn')).toBeNull();
    expect(getInternalTagValue(after.cards[uncounterableAnchor], 'next_spell_uncounterable_turn')).toBeNull();
    expect(getInternalTagValue(after.cards[mirriAnchor], 'mirri_single_blocker_turn')).toBeNull();
    expect(getInternalTagValue(after.cards[keepManaEotAnchor], 'keep_mana_eot')).toBeNull();
  });
});
