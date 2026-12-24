import { describe, expect, it } from 'vitest';
import type { CardData, Deck, GameAction, GameState, ManaColor, StackItem } from '@/types';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { compileCard } from '../compiler';
import {
  evaluateDynamicCostReduction,
  evaluateDynamicStaticPTBonus,
  executeDynamicScriptedHandler,
  getPlayerEnergy,
  setPlayerEnergy,
} from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers } from '../effects';
import { getManaSourceInfo } from '../mana';
import { applyAction, createGame, getLegalActions } from '../reducer';
import { getExtendedSpellCostReduction } from '../runtimeHandlers';
import { moveCardToZone, runStateBasedActions } from '../sba';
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

function makeDeck(
  name: string,
  commander: CardData,
  cards: Array<{ card: CardData; quantity: number }>
): Deck {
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
  name: 'Generic Commander',
  manaCost: '{3}',
  cmc: 3,
  typeLine: 'Legendary Creature — Human',
  colors: ['W', 'U', 'B', 'R', 'G'],
  colorIdentity: ['W', 'U', 'B', 'R', 'G'],
  power: '3',
  toughness: '3',
});

function mustApply(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action);
  if (!res.ok) {
    throw new Error(`Action ${action.type} failed: ${res.error ?? 'unknown error'}`);
  }
  return res.state;
}

function createMainPhaseGame(
  p1Cmd: CardData = DEFAULT_CMD,
  p1Extra: Array<{ card: CardData; quantity: number }> = [],
  numPlayers = 2,
  p2Extra: Array<{ card: CardData; quantity: number }> = []
): GameState {
  const p1Deck = makeDeck('P1Deck', p1Cmd, [
    { card: PLAINS, quantity: 8 },
    { card: ISLAND, quantity: 8 },
    { card: SWAMP, quantity: 8 },
    { card: MOUNTAIN, quantity: 8 },
    { card: FOREST, quantity: 8 },
    ...p1Extra,
  ]);
  const p2Deck = makeDeck('P2Deck', DEFAULT_CMD, [
    { card: PLAINS, quantity: 20 },
    { card: BEAR, quantity: 10 },
    ...p2Extra,
  ]);

  const players = [
    { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
    { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
  ];
  if (numPlayers >= 3) {
    players.push({ id: 'p3', uid: 'u3', name: 'Charlie', deck: p2Deck });
  }

  let state = createGame({ players, rngSeed: 4242 });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);
  return state;
}

function resolveEntireStack(state: GameState): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && cur.status === 'playing' && guard++ < 80) {
    const prio = cur.players[cur.priorityPlayerIndex];
    if (!prio) break;
    const res = applyAction(cur, { type: 'PASS_PRIORITY', playerId: prio.id });
    if (!res.ok) break;
    cur = res.state;
  }
  return cur;
}

let testCardSeq = 1;
function addCardToZone(
  state: GameState,
  ownerId: string,
  card: CardData,
  zone: 'battlefield' | 'hand' | 'graveyard' | 'library' | 'command' | 'exile',
  opts?: {
    tapped?: boolean;
    summoningSick?: boolean;
    isCommander?: boolean;
    isToken?: boolean;
    counters?: Record<string, number>;
    activeFaceIndex?: number;
    attachedTo?: string;
    libraryTop?: boolean;
  }
): string {
  const id = `t1k_${testCardSeq++}_${card.name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12)}`;
  state.cards[id] = {
    instanceId: id,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: opts?.tapped ?? false,
    summoningSick: opts?.summoningSick ?? false,
    damageMarked: 0,
    counters: { ...(opts?.counters ?? {}) },
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    attachedTo: opts?.attachedTo,
    isCommander: opts?.isCommander ?? false,
    isToken: opts?.isToken ?? false,
    automationTier: compileCard(card).tier,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    activeFaceIndex: opts?.activeFaceIndex,
    enteredBattlefieldTurn: zone === 'battlefield' ? 0 : undefined,
  };
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') state.zones.hands[ownerId].push(id);
  else if (zone === 'graveyard') state.zones.graveyards[ownerId].push(id);
  else if (zone === 'command') {
    state.zones.command[ownerId].push(id);
    if (opts?.isCommander && !state.players.find((p) => p.id === ownerId)!.commanders.includes(id)) {
      state.players.find((p) => p.id === ownerId)!.commanders.push(id);
    }
  } else if (zone === 'exile') state.zones.exile.push(id);
  else if (zone === 'library') {
    if (opts?.libraryTop) state.zones.libraries[ownerId].unshift(id);
    else state.zones.libraries[ownerId].push(id);
  }
  return id;
}

function addMana(state: GameState, playerId: string, pool: Partial<Record<ManaColor, number>>): void {
  const p = state.players.find((pl) => pl.id === playerId)!;
  for (const [k, v] of Object.entries(pool)) {
    p.manaPool[k as ManaColor] += v ?? 0;
  }
}

function totalCostReduction(state: GameState, playerId: string, cardInstId: string): number {
  const p = state.players.find((pl) => pl.id === playerId)!;
  const inst = state.cards[cardInstId];
  return (
    getExtendedSpellCostReduction(state, p, inst) +
    evaluateDynamicCostReduction(state, p, inst, { skipExtendedHandled: true })
  );
}

// ============================================================================
// PILLAR 1: DFC Active-Face Scoping & Planeswalker Transform Survival
// ============================================================================

describe('Pillar 1 — DFC Active-Face Scoping & Planeswalker Transform Survival', () => {
  it('Creature//Planeswalker DFCs (Nicol Bolas, Ral, Sorin, Chandra) survive cast/ETB on front face without 0-loyalty SBA death', () => {
    const nicolBolas = makeCard({
      name: 'Nicol Bolas, the Ravager // Nicol Bolas, the Arisen',
      manaCost: '{1}{U}{B}{R}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elder Dragon // Legendary Planeswalker — Bolas',
      oracleText:
        'Flying\nWhen Nicol Bolas, the Ravager enters, each opponent discards a card.\n{4}{U}{B}{R}: Exile Nicol Bolas, the Ravager, then return him to the battlefield transformed under his owner\'s control. Activate only as a sorcery.\n//\n+2: Draw two cards.\n−3: Nicol Bolas, the Arisen deals 10 damage to target creature or planeswalker.',
      colors: ['U', 'B', 'R'],
      power: '4',
      toughness: '4',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Nicol Bolas, the Ravager',
          manaCost: '{1}{U}{B}{R}',
          typeLine: 'Legendary Creature — Elder Dragon',
          oracleText:
            'Flying\nWhen Nicol Bolas, the Ravager enters, each opponent discards a card.\n{4}{U}{B}{R}: Exile Nicol Bolas, the Ravager, then return him to the battlefield transformed under his owner\'s control. Activate only as a sorcery.',
          colors: ['U', 'B', 'R'],
          power: '4',
          toughness: '4',
        },
        {
          name: 'Nicol Bolas, the Arisen',
          typeLine: 'Legendary Planeswalker — Bolas',
          oracleText:
            '+2: Draw two cards.\n−3: Nicol Bolas, the Arisen deals 10 damage to target creature or planeswalker.',
          colors: ['U', 'B', 'R'],
          loyalty: '7',
        },
      ],
    });

    const ral = makeCard({
      name: 'Ral, Monsoon Mage // Ral, Leyline Prodigy',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Wizard // Legendary Planeswalker — Ral',
      oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.\n//\n+1: Until your next turn, instant and sorcery spells you cast cost {1} less to cast.',
      colors: ['R'],
      power: '1',
      toughness: '3',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Ral, Monsoon Mage',
          manaCost: '{1}{R}',
          typeLine: 'Legendary Creature — Human Wizard',
          oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.',
          colors: ['R'],
          power: '1',
          toughness: '3',
        },
        {
          name: 'Ral, Leyline Prodigy',
          typeLine: 'Legendary Planeswalker — Ral',
          oracleText: '+1: Until your next turn, instant and sorcery spells you cast cost {1} less to cast.',
          colors: ['U', 'R'],
          loyalty: '2',
        },
      ],
    });

    const sorin = makeCard({
      name: 'Sorin of House Markov // Sorin, Ravenous Neonate',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Noble // Legendary Planeswalker — Sorin',
      oracleText: 'Lifelink\n//\n+2: Create a Food token.',
      colors: ['B'],
      power: '1',
      toughness: '4',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Sorin of House Markov',
          manaCost: '{1}{B}',
          typeLine: 'Legendary Creature — Human Noble',
          oracleText: 'Lifelink',
          colors: ['B'],
          power: '1',
          toughness: '4',
        },
        {
          name: 'Sorin, Ravenous Neonate',
          typeLine: 'Legendary Planeswalker — Sorin',
          oracleText: '+2: Create a Food token.',
          colors: ['W', 'B'],
          loyalty: '3',
        },
      ],
    });

    let state = createMainPhaseGame();
    const bolasId = addCardToZone(state, 'p1', nicolBolas, 'hand');
    const ralId = addCardToZone(state, 'p1', ral, 'hand');
    const sorinId = addCardToZone(state, 'p1', sorin, 'hand');
    addMana(state, 'p1', { U: 1, B: 2, R: 2, C: 3 });

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolasId });
    state = resolveEntireStack(state);
    expect(state.cards[bolasId].zone).toBe('battlefield');
    expect(state.cards[bolasId].activeFaceIndex ?? 0).toBe(0);

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ralId });
    state = resolveEntireStack(state);
    expect(state.cards[ralId].zone).toBe('battlefield');

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sorinId });
    state = resolveEntireStack(state);
    expect(state.cards[sorinId].zone).toBe('battlefield');

    // Now activate Nicol Bolas's front-face transform ability -> must survive on battlefield as Planeswalker with 7 loyalty!
    addMana(state, 'p1', { U: 1, B: 1, R: 1, C: 4 });
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: bolasId });
    state = resolveEntireStack(state);
    expect(state.cards[bolasId].zone).toBe('battlefield');
    expect(state.cards[bolasId].activeFaceIndex).toBe(1);
    expect(state.cards[bolasId].counters['loyalty']).toBe(7);

    // Back-face +2 loyalty ability draws 2 cards and raises loyalty to 9!
    const handBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: bolasId, abilityIndex: 0 });
    state = resolveEntireStack(state);
    expect(state.cards[bolasId].counters['loyalty']).toBe(9);
    expect(state.zones.hands.p1.length).toBe(handBefore + 2);
  });

  it('Liliana & Tamiyo survive v4:transform_self into Planeswalker face with proper starting loyalty', () => {
    const liliana = makeCard({
      name: 'Liliana, Heretical Healer // Liliana, Defiant Necromancer',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Cleric // Legendary Planeswalker — Liliana',
      oracleText: 'Lifelink\n//\n+2: Each player discards a card.',
      colors: ['B'],
      power: '2',
      toughness: '3',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Liliana, Heretical Healer',
          manaCost: '{1}{B}{B}',
          typeLine: 'Legendary Creature — Human Cleric',
          oracleText: 'Lifelink',
          colors: ['B'],
          power: '2',
          toughness: '3',
        },
        {
          name: 'Liliana, Defiant Necromancer',
          typeLine: 'Legendary Planeswalker — Liliana',
          oracleText: '+2: Each player discards a card.',
          colors: ['B'],
          loyalty: '3',
        },
      ],
    });

    const tamiyo = makeCard({
      name: 'Tamiyo, Inquisitive Student // Tamiyo, Seasoned Scholar',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Legendary Creature — Moonfolk Wizard // Legendary Planeswalker — Tamiyo',
      oracleText: 'Flying\n//\n+2: Until your next turn, whenever a creature attacks you or a planeswalker you control, it gets -1/-0 until end of turn.',
      colors: ['U'],
      power: '0',
      toughness: '3',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Tamiyo, Inquisitive Student',
          manaCost: '{U}',
          typeLine: 'Legendary Creature — Moonfolk Wizard',
          oracleText: 'Flying',
          colors: ['U'],
          power: '0',
          toughness: '3',
        },
        {
          name: 'Tamiyo, Seasoned Scholar',
          typeLine: 'Legendary Planeswalker — Tamiyo',
          oracleText: '+2: Draw a card.',
          colors: ['G', 'U'],
          loyalty: '2',
        },
      ],
    });

    const state = createMainPhaseGame();
    const liliId = addCardToZone(state, 'p1', liliana, 'battlefield', { activeFaceIndex: 0 });
    const tamiyoId = addCardToZone(state, 'p1', tamiyo, 'battlefield', { activeFaceIndex: 0 });
    const events: string[] = [];
    const cb = { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers };

    const makeItem = (id: string, card: CardData): StackItem => ({
      id: `stk_${id}`,
      kind: 'triggered_ability',
      sourceInstanceId: id,
      controllerId: 'p1',
      cardName: card.name,
      card,
      targets: [],
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });

    executeDynamicScriptedHandler(state, 'v4:transform_self', makeItem(liliId, liliana), events, cb);
    executeDynamicScriptedHandler(state, 'v4:transform_self', makeItem(tamiyoId, tamiyo), events, cb);
    runStateBasedActions(state, events);

    expect(state.cards[liliId].zone).toBe('battlefield');
    expect(state.cards[liliId].activeFaceIndex).toBe(1);
    expect(state.cards[liliId].counters['loyalty']).toBe(3);

    expect(state.cards[tamiyoId].zone).toBe('battlefield');
    expect(state.cards[tamiyoId].activeFaceIndex).toBe(1);
    expect(state.cards[tamiyoId].counters['loyalty']).toBe(2);
  });

  it('DFC active-face gating: Esika front face does NOT fire Prismatic Bridge upkeep; Heliod front face does NOT grant Flash', () => {
    const esika = makeCard({
      name: 'Esika, God of the Tree // The Prismatic Bridge',
      manaCost: '{1}{G}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — God // Legendary Enchantment',
      oracleText:
        'Vigilance\n{T}: Add one mana of any color.\nOther legendary creatures you control have vigilance and "{T}: Add one mana of any color."\n//\nAt the beginning of your upkeep, reveal cards from the top of your library until you reveal a creature or planeswalker card. Put that card onto the battlefield and the rest on the bottom of your library in a random order.',
      colors: ['G'],
      colorIdentity: ['W', 'U', 'B', 'R', 'G'],
      power: '1',
      toughness: '4',
      layout: 'modal_dfc',
      cardFaces: [
        {
          name: 'Esika, God of the Tree',
          manaCost: '{1}{G}{G}',
          typeLine: 'Legendary Creature — God',
          oracleText:
            'Vigilance\n{T}: Add one mana of any color.\nOther legendary creatures you control have vigilance and "{T}: Add one mana of any color."',
          colors: ['G'],
          power: '1',
          toughness: '4',
        },
        {
          name: 'The Prismatic Bridge',
          manaCost: '{W}{U}{B}{R}{G}',
          typeLine: 'Legendary Enchantment',
          oracleText:
            'At the beginning of your upkeep, reveal cards from the top of your library until you reveal a creature or planeswalker card. Put that card onto the battlefield and the rest on the bottom of your library in a random order.',
          colors: ['W', 'U', 'B', 'R', 'G'],
        },
      ],
    });

    const heliod = makeCard({
      name: 'Heliod, the Radiant Dawn // Heliod, the Warped Eclipse',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Legendary Enchantment Creature — God // Legendary Enchantment Creature — Phyrexian God',
      oracleText:
        'When Heliod, the Radiant Dawn enters, return target enchantment card that isn\'t a God from your graveyard to your hand.\n{3}{U/P}: Transform Heliod, the Radiant Dawn. Activate only as a sorcery.\n//\nYou may cast spells as though they had flash.\nSpells you cast cost {1} less to cast for each card your opponents have drawn this turn.',
      colors: ['W'],
      colorIdentity: ['W', 'U'],
      power: '4',
      toughness: '4',
      layout: 'transform',
      cardFaces: [
        {
          name: 'Heliod, the Radiant Dawn',
          manaCost: '{2}{W}{W}',
          typeLine: 'Legendary Enchantment Creature — God',
          oracleText:
            'When Heliod, the Radiant Dawn enters, return target enchantment card that isn\'t a God from your graveyard to your hand.\n{3}{U/P}: Transform Heliod, the Radiant Dawn. Activate only as a sorcery.',
          colors: ['W'],
          power: '4',
          toughness: '4',
        },
        {
          name: 'Heliod, the Warped Eclipse',
          typeLine: 'Legendary Enchantment Creature — Phyrexian God',
          oracleText:
            'You may cast spells as though they had flash.\nSpells you cast cost {1} less to cast for each card your opponents have drawn this turn.',
          colors: ['W', 'U'],
          power: '4',
          toughness: '6',
        },
      ],
    });

    const state = createMainPhaseGame();
    const esikaId = addCardToZone(state, 'p1', esika, 'battlefield', { activeFaceIndex: 0 });
    const otherLeg = addCardToZone(
      state,
      'p1',
      makeCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', colors: ['W'], power: '2', toughness: '2' }),
      'battlefield'
    );

    // Front face Esika: grants other legendary creature mana ability, does NOT fire Prismatic Bridge on upkeep!
    expect(getManaSourceInfo(state, state.cards[otherLeg], 'p1')?.anyColor).toBe(true);
    const events: string[] = [];
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, events);
    expect(state.stack.length).toBe(0);

    // Back face The Prismatic Bridge: DOES fire upkeep trigger!
    state.cards[esikaId].activeFaceIndex = 1;
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, events);
    expect(state.stack.length).toBe(1);

    // Heliod front face must NOT grant Flash during opponent's turn; back face MUST grant Flash!
    const heliodId = addCardToZone(state, 'p1', heliod, 'battlefield', { activeFaceIndex: 0 });
    const bearHandId = addCardToZone(state, 'p1', BEAR, 'hand');
    addMana(state, 'p1', { G: 2 });
    state.activePlayerIndex = 1; // Bob's turn
    state.priorityPlayerIndex = 0;
    state.stack = [];
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(bearHandId);

    state.cards[heliodId].activeFaceIndex = 1;
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(bearHandId);
  });
});

// ============================================================================
// PILLAR 2: Cost-Reduction De-Duplication, Self-Exclusion, First-Spell & Altars
// ============================================================================

describe('Pillar 2 — Cost-Reduction De-Duplication, Self-Exclusion, First-Spell & Altar Guard', () => {
  it('eliminates double/triple cost reduction on Urza Chief Artificer, GAA4, Ral, Millicent, Magnus, and Hamza', () => {
    const state = createMainPhaseGame();

    // 1. Urza, Chief Artificer: Affinity for artifact creatures -> with 1 Sol Ring + 1 Myr = -1 (NOT -4!)
    const urzaChief = makeCard({
      name: 'Urza, Chief Artificer',
      manaCost: '{3}{W}{U}{B}',
      cmc: 6,
      typeLine: 'Legendary Creature — Human Artificer',
      oracleText: 'Affinity for artifact creatures (This spell costs {1} less to cast for each artifact creature you control.)',
      colors: ['W', 'U', 'B'],
      power: '4',
      toughness: '5',
    });
    const solRing = makeCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' });
    const myr = makeCard({ name: 'Ornithopter', manaCost: '{0}', cmc: 0, typeLine: 'Artifact Creature — Thopter', power: '0', toughness: '2' });
    addCardToZone(state, 'p1', solRing, 'battlefield');
    addCardToZone(state, 'p1', myr, 'battlefield');
    const urzaHandId = addCardToZone(state, 'p1', urzaChief, 'hand');
    expect(totalCostReduction(state, 'p1', urzaHandId)).toBe(1);

    // 2. Millicent: Affinity for Spirits with 2 Spirits -> -2 (NOT -4 from reminder text!)
    const millicent = makeCard({
      name: 'Millicent, Restless Revenant',
      manaCost: '{5}{W}{U}',
      cmc: 7,
      typeLine: 'Legendary Creature — Spirit Soldier',
      oracleText: 'Affinity for Spirits (This spell costs {1} less to cast for each Spirit you control.)',
      colors: ['W', 'U'],
      power: '4',
      toughness: '4',
    });
    const spiritCard = makeCard({ name: 'Spirit Token', typeLine: 'Token Creature — Spirit', colors: ['W'], power: '1', toughness: '1' });
    addCardToZone(state, 'p1', spiritCard, 'battlefield', { isToken: true });
    addCardToZone(state, 'p1', spiritCard, 'battlefield', { isToken: true });
    const millicentId = addCardToZone(state, 'p1', millicent, 'hand');
    expect(totalCostReduction(state, 'p1', millicentId)).toBe(2);

    // 3. Grand Arbiter Augustin IV: White=-1, Blue=-1, Azorius(W+U)=-2 (NEVER -3!)
    const gaa4 = makeCard({
      name: 'Grand Arbiter Augustin IV',
      manaCost: '{2}{W}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Advisor',
      oracleText: 'White spells you cast cost {1} less to cast.\nBlue spells you cast cost {1} less to cast.',
      colors: ['W', 'U'],
      power: '2',
      toughness: '3',
    });
    const gaaId = addCardToZone(state, 'p1', gaa4, 'battlefield');
    const whiteSpell = addCardToZone(state, 'p1', makeCard({ name: 'W Spell', manaCost: '{2}{W}', cmc: 3, typeLine: 'Sorcery', colors: ['W'] }), 'hand');
    const blueSpell = addCardToZone(state, 'p1', makeCard({ name: 'U Spell', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery', colors: ['U'] }), 'hand');
    const azoriusSpell = addCardToZone(state, 'p1', makeCard({ name: 'WU Spell', manaCost: '{2}{W}{U}', cmc: 4, typeLine: 'Sorcery', colors: ['W', 'U'] }), 'hand');
    expect(totalCostReduction(state, 'p1', whiteSpell)).toBe(1);
    expect(totalCostReduction(state, 'p1', blueSpell)).toBe(1);
    expect(totalCostReduction(state, 'p1', azoriusSpell)).toBe(2);
    moveCardToZone(state, gaaId, 'graveyard');

    // 4. Ral, Monsoon Mage (front face): Instant/Sorcery = -1 (NEVER -2!); back face = 0!
    const ral = makeCard({
      name: 'Ral, Monsoon Mage // Ral, Leyline Prodigy',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Wizard // Legendary Planeswalker — Ral',
      oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.\n//\n+1: Draw a card.',
      colors: ['R'],
      power: '1',
      toughness: '3',
      layout: 'transform',
      cardFaces: [
        { name: 'Ral, Monsoon Mage', typeLine: 'Legendary Creature — Human Wizard', oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.', colors: ['R'], power: '1', toughness: '3' },
        { name: 'Ral, Leyline Prodigy', typeLine: 'Legendary Planeswalker — Ral', oracleText: '+1: Draw a card.', colors: ['U', 'R'], loyalty: '2' },
      ],
    });
    const ralId = addCardToZone(state, 'p1', ral, 'battlefield', { activeFaceIndex: 0 });
    const redInst = addCardToZone(state, 'p1', makeCard({ name: 'Lightning Strike', manaCost: '{1}{R}', cmc: 2, typeLine: 'Instant', colors: ['R'] }), 'hand');
    expect(totalCostReduction(state, 'p1', redInst)).toBe(1);
    state.cards[ralId].activeFaceIndex = 1;
    expect(totalCostReduction(state, 'p1', redInst)).toBe(0);
    moveCardToZone(state, ralId, 'graveyard');

    // 5. Magnus the Red: counts ONLY creature tokens (0 with 0 tokens, 0 with 2 Treasures, 2 with 2 Goblin creature tokens!)
    const state2 = createMainPhaseGame();
    const magnus = makeCard({
      name: 'Magnus the Red',
      manaCost: '{3}{U}{R}',
      cmc: 5,
      typeLine: 'Legendary Creature — Demon Primarch',
      oracleText: 'Instant and sorcery spells you cast cost {1} less to cast for each creature token you control.',
      colors: ['U', 'R'],
      power: '4',
      toughness: '5',
    });
    addCardToZone(state2, 'p1', magnus, 'battlefield');
    const bolt2 = addCardToZone(state2, 'p1', makeCard({ name: 'Fireball', manaCost: '{4}{R}', cmc: 5, typeLine: 'Sorcery', colors: ['R'] }), 'hand');
    expect(totalCostReduction(state2, 'p1', bolt2)).toBe(0);

    const treasure = makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure', oracleText: '{T}, Sacrifice this artifact: Add one mana of any color.' });
    addCardToZone(state2, 'p1', treasure, 'battlefield', { isToken: true });
    addCardToZone(state2, 'p1', treasure, 'battlefield', { isToken: true });
    expect(totalCostReduction(state2, 'p1', bolt2)).toBe(0);

    const gobTok = makeCard({ name: 'Goblin', typeLine: 'Token Creature — Goblin', colors: ['R'], power: '1', toughness: '1' });
    addCardToZone(state2, 'p1', gobTok, 'battlefield', { isToken: true });
    addCardToZone(state2, 'p1', gobTok, 'battlefield', { isToken: true });
    expect(totalCostReduction(state2, 'p1', bolt2)).toBe(2);

    // 6. Hamza, Guardian of Arashin: 0 at 0 creatures with +1/+1 counters (NEVER flat -1!), 2 with 2!
    const state3 = createMainPhaseGame();
    const hamza = makeCard({
      name: 'Hamza, Guardian of Arashin',
      manaCost: '{4}{G}{W}',
      cmc: 6,
      typeLine: 'Legendary Creature — Elephant Warrior',
      oracleText: 'This spell costs {1} less to cast for each creature you control with a +1/+1 counter on it.\nCreature spells you cast cost {1} less to cast for each creature you control with a +1/+1 counter on it.',
      colors: ['G', 'W'],
      power: '5',
      toughness: '5',
    });
    addCardToZone(state3, 'p1', hamza, 'battlefield');
    const bearHand = addCardToZone(state3, 'p1', BEAR, 'hand');
    expect(totalCostReduction(state3, 'p1', bearHand)).toBe(0);
    addCardToZone(state3, 'p1', BEAR, 'battlefield', { counters: { '+1/+1': 1 } });
    addCardToZone(state3, 'p1', BEAR, 'battlefield', { counters: { '+1/+1': 2 } });
    expect(totalCostReduction(state3, 'p1', bearHand)).toBe(2);
  });

  it('The Ur-Dragon Eminence excludes itself (0 self-discount) while discounting other Dragon spells by {1}', () => {
    const urDragon = makeCard({
      name: 'The Ur-Dragon',
      manaCost: '{4}{W}{U}{B}{R}{G}',
      cmc: 9,
      typeLine: 'Legendary Creature — Dragon Avatar',
      oracleText: 'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.',
      colors: ['W', 'U', 'B', 'R', 'G'],
      power: '10',
      toughness: '10',
    });
    const shivanDragon = makeCard({
      name: 'Shivan Dragon',
      manaCost: '{4}{R}{R}',
      cmc: 6,
      typeLine: 'Creature — Dragon',
      colors: ['R'],
      power: '5',
      toughness: '5',
    });

    const state = createMainPhaseGame(urDragon);
    const urId = state.zones.command.p1[0];
    const shivanId = addCardToZone(state, 'p1', shivanDragon, 'hand');

    expect(totalCostReduction(state, 'p1', urId)).toBe(0);
    expect(totalCostReduction(state, 'p1', shivanId)).toBe(1);
  });

  it('First-spell-per-turn reducers & Flash: Radagast of Rhosgobel & Acolyte of Bahamut', () => {
    const radagast = makeCard({
      name: 'Radagast of Rhosgobel',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Avatar Wizard',
      oracleText: 'The first creature spell you cast each turn costs {2} less to cast and can be cast as though it had flash.',
      colors: ['G'],
      power: '2',
      toughness: '4',
    });

    let state = createMainPhaseGame();
    addCardToZone(state, 'p1', radagast, 'battlefield');
    const bear1 = addCardToZone(state, 'p1', makeCard({ name: 'Runeclaw Bear', manaCost: '{2}{G}', cmc: 3, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'hand');
    const bear2 = addCardToZone(state, 'p1', makeCard({ name: 'Alpine Grizzly', manaCost: '{2}{G}', cmc: 3, typeLine: 'Creature — Bear', colors: ['G'], power: '4', toughness: '2' }), 'hand');

    // First creature spell gets -2 AND Flash on opponent's turn!
    expect(totalCostReduction(state, 'p1', bear1)).toBe(2);
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 0;
    addMana(state, 'p1', { G: 1 });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(bear1);

    // Cast first creature spell paying only {G} (3 -> 1)!
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bear1 });
    state = resolveEntireStack(state);

    // Second creature spell gets 0 reduction and NO Flash!
    expect(totalCostReduction(state, 'p1', bear2)).toBe(0);
    addMana(state, 'p1', { G: 3 });
    state.priorityPlayerIndex = 0;
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(bear2);

    // Acolyte of Bahamut: requires commander on battlefield, discounts ONLY first Dragon spell by {2}
    const state2 = createMainPhaseGame();
    const acolyte = makeCard({
      name: 'Acolyte of Bahamut',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Legendary Enchantment — Background',
      oracleText: 'Commander creatures you own have "The first Dragon spell you cast each turn costs {2} less to cast."',
      colors: ['G'],
      isBackground: true,
    });
    addCardToZone(state2, 'p1', acolyte, 'battlefield');
    const dragon1 = addCardToZone(state2, 'p1', makeCard({ name: 'Dragon One', manaCost: '{3}{R}', cmc: 4, typeLine: 'Creature — Dragon', colors: ['R'], power: '4', toughness: '4' }), 'hand');
    const dragon2 = addCardToZone(state2, 'p1', makeCard({ name: 'Dragon Two', manaCost: '{3}{R}', cmc: 4, typeLine: 'Creature — Dragon', colors: ['R'], power: '4', toughness: '4' }), 'hand');
    // Without commander on battlefield -> 0
    expect(totalCostReduction(state2, 'p1', dragon1)).toBe(0);
    // Move commander onto battlefield -> -2 for first Dragon
    const cmdId = state2.zones.command.p1[0];
    moveCardToZone(state2, cmdId, 'battlefield', { toOwnerId: 'p1' });
    expect(totalCostReduction(state2, 'p1', dragon1)).toBe(2);
    // Cast Dragon One for {1}{R}
    addMana(state2, 'p1', { R: 2 });
    const afterDrag1 = resolveEntireStack(mustApply(state2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dragon1 }));
    expect(totalCostReduction(afterDrag1, 'p1', dragon2)).toBe(0);
  });

  it('Non-tap sacrifice mana altars (Ashnods Altar, Phyrexian Altar, KCI) NEVER register as free {T} mana sources', () => {
    const state = createMainPhaseGame();
    const ashnod = addCardToZone(
      state,
      'p1',
      makeCard({
        name: "Ashnod's Altar",
        manaCost: '{3}',
        cmc: 3,
        typeLine: 'Artifact',
        oracleText: 'Sacrifice a creature: Add {C}{C}.',
        producedMana: ['C'],
      }),
      'battlefield'
    );
    const phyrexian = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Phyrexian Altar',
        manaCost: '{3}',
        cmc: 3,
        typeLine: 'Artifact',
        oracleText: 'Sacrifice a creature: Add one mana of any color.',
        producedMana: ['W', 'U', 'B', 'R', 'G'],
      }),
      'battlefield'
    );
    const kci = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Krark-Clan Ironworks',
        manaCost: '{4}',
        cmc: 4,
        typeLine: 'Artifact',
        oracleText: 'Sacrifice an artifact: Add {C}{C}.',
        producedMana: ['C'],
      }),
      'battlefield'
    );

    expect(getManaSourceInfo(state, state.cards[ashnod], 'p1')).toBeNull();
    expect(getManaSourceInfo(state, state.cards[phyrexian], 'p1')).toBeNull();
    expect(getManaSourceInfo(state, state.cards[kci], 'p1')).toBeNull();
  });
});

// ============================================================================
// PILLAR 3: Extended Activated Costs, Restrictions & Scaled/Special Mana
// ============================================================================

describe('Pillar 3 — Extended Activated Costs, Restrictions & Non-Tap / Scaled Mana Abilities', () => {
  it('unblocks and enforces real costs on Ghave, Yawgmoth, Dr. Madison Li, Kykar, Ramos, Azami, Meria, and Borborygmos Enraged', () => {
    // 1. Ghave: remove +1/+1 counter -> Saproling; sacrifice creature -> +1/+1 counter
    let state = createMainPhaseGame();
    const ghave = makeCard({
      name: 'Ghave, Guru of Spores',
      manaCost: '{2}{W}{B}{G}',
      cmc: 5,
      typeLine: 'Legendary Creature — Fungus Shaman',
      oracleText:
        '{1}, Remove a +1/+1 counter from a creature you control: Create a 1/1 green Saproling creature token.\n{1}, Sacrifice a creature: Put a +1/+1 counter on target creature.',
      colors: ['W', 'B', 'G'],
      power: '0',
      toughness: '0',
    });
    const ghaveId = addCardToZone(state, 'p1', ghave, 'battlefield', { counters: { '+1/+1': 5 } });
    addMana(state, 'p1', { C: 2 });
    const ghaveEffs = compileCard(ghave).effects.filter((e) => e.timing === 'activated');
    const remCounterEff = ghaveEffs.find((e) => e.description.toLowerCase().includes('remove'))!;
    const sacCreaEff = ghaveEffs.find((e) => e.description.toLowerCase().includes('sacrifice'))!;

    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ghaveId, effectId: remCounterEff.id });
    state = resolveEntireStack(state);
    expect(state.cards[ghaveId].counters['+1/+1']).toBe(4);
    const saprolings = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Saproling');
    expect(saprolings.length).toBe(1);

    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: ghaveId,
      effectId: sacCreaEff.id,
      targets: [{ type: 'card', instanceId: ghaveId }],
    });
    state = resolveEntireStack(state);
    expect(state.cards[ghaveId].counters['+1/+1']).toBe(5);
    expect(state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Saproling').length).toBe(0);

    // 2. Yawgmoth: Pay 1 life + Sacrifice ANOTHER creature -> draws 1 card & puts -1/-1 counter on opp creature
    let sYawg = createMainPhaseGame();
    const yawgmoth = makeCard({
      name: 'Yawgmoth, Thran Physician',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Phyrexian Human Cleric',
      oracleText: 'Pay 1 life, Sacrifice another creature: Put a -1/-1 counter on up to one target creature and draw a card.',
      colors: ['B'],
      power: '2',
      toughness: '4',
    });
    const yawgId = addCardToZone(sYawg, 'p1', yawgmoth, 'battlefield');
    // Fails with no other creature!
    expect(applyAction(sYawg, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: yawgId }).ok).toBe(false);
    const fodderId = addCardToZone(sYawg, 'p1', BEAR, 'battlefield');
    const oppCreaId = addCardToZone(sYawg, 'p2', BEAR, 'battlefield');
    const lifeBefore = sYawg.players[0].life;
    const handBefore = sYawg.zones.hands.p1.length;
    sYawg = mustApply(sYawg, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: yawgId,
      targets: [{ type: 'card', instanceId: oppCreaId }],
    });
    sYawg = resolveEntireStack(sYawg);
    expect(sYawg.players[0].life).toBe(lifeBefore - 1);
    expect(sYawg.cards[fodderId].zone).toBe('graveyard');
    expect(sYawg.cards[yawgId].zone).toBe('battlefield');
    expect(sYawg.cards[oppCreaId].counters['-1/-1']).toBe(1);
    expect(sYawg.zones.hands.p1.length).toBe(handBefore + 1);

    // 3. Dr. Madison Li: {T}, Pay {E}{E}{E}: Draw a card -> checks & deducts real energy!
    let sMad = createMainPhaseGame();
    const madison = makeCard({
      name: 'Dr. Madison Li',
      manaCost: '{U}{R}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Scientist',
      oracleText: '{T}, Pay {E}{E}{E}: Draw a card.',
      colors: ['U', 'R', 'W'],
      power: '2',
      toughness: '3',
    });
    const madId = addCardToZone(sMad, 'p1', madison, 'battlefield');
    expect(applyAction(sMad, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: madId }).ok).toBe(false);
    setPlayerEnergy(sMad, 'p1', 4);
    const madHandBefore = sMad.zones.hands.p1.length;
    sMad = mustApply(sMad, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: madId });
    sMad = resolveEntireStack(sMad);
    expect(getPlayerEnergy(sMad, 'p1')).toBe(1);
    expect(sMad.zones.hands.p1.length).toBe(madHandBefore + 1);

    // 4. Kykar: Sacrifice a Spirit: Add {R} (immediate mana ability, fails with 0 Spirits)
    let sKykar = createMainPhaseGame();
    const kykar = makeCard({
      name: "Kykar, Wind's Fury",
      manaCost: '{1}{U}{R}{W}',
      cmc: 4,
      typeLine: 'Legendary Creature — Bird Wizard',
      oracleText: 'Sacrifice a Spirit: Add {R}.',
      colors: ['U', 'R', 'W'],
      power: '3',
      toughness: '3',
    });
    const kykarId = addCardToZone(sKykar, 'p1', kykar, 'battlefield');
    expect(applyAction(sKykar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: kykarId }).ok).toBe(false);
    const spId = addCardToZone(sKykar, 'p1', makeCard({ name: 'Spirit', typeLine: 'Token Creature — Spirit', colors: ['W'], power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    sKykar = mustApply(sKykar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: kykarId });
    expect(sKykar.players[0].manaPool.R).toBe(1);
    expect(sKykar.stack.length).toBe(0);
    expect(sKykar.zones.battlefield).not.toContain(spId);

    // 5. Ramos, Dragon Engine: Remove five +1/+1 counters -> adds {W}{W}{U}{U}{B}{B}{R}{R}{G}{G}, once per turn!
    let sRamos = createMainPhaseGame();
    const ramos = makeCard({
      name: 'Ramos, Dragon Engine',
      manaCost: '{6}',
      cmc: 6,
      typeLine: 'Legendary Artifact Creature — Dragon',
      oracleText: 'Remove five +1/+1 counters from Ramos, Dragon Engine: Add {W}{W}{U}{U}{B}{B}{R}{R}{G}{G}. Activate only once each turn.',
      power: '4',
      toughness: '4',
    });
    const ramosId = addCardToZone(sRamos, 'p1', ramos, 'battlefield', { counters: { '+1/+1': 10 } });
    sRamos = mustApply(sRamos, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ramosId });
    expect(sRamos.cards[ramosId].counters['+1/+1']).toBe(5);
    expect(sRamos.players[0].manaPool.W).toBe(2);
    expect(sRamos.players[0].manaPool.G).toBe(2);
    // Second activation same turn must be blocked!
    expect(applyAction(sRamos, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ramosId }).ok).toBe(false);

    // 6. Azami: Tap an untapped Wizard (even summoning sick!) -> Draw a card
    let sAzami = createMainPhaseGame();
    const azami = makeCard({
      name: 'Azami, Lady of Scrolls',
      manaCost: '{2}{U}{U}{U}',
      cmc: 5,
      typeLine: 'Legendary Creature — Human Wizard',
      oracleText: 'Tap an untapped Wizard you control: Draw a card.',
      colors: ['U'],
      power: '0',
      toughness: '2',
    });
    const azamiId = addCardToZone(sAzami, 'p1', azami, 'battlefield', { summoningSick: true });
    const azHandBefore = sAzami.zones.hands.p1.length;
    sAzami = mustApply(sAzami, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: azamiId });
    sAzami = resolveEntireStack(sAzami);
    expect(sAzami.cards[azamiId].tapped).toBe(true);
    expect(sAzami.zones.hands.p1.length).toBe(azHandBefore + 1);

    // 7. Meria: Tap an untapped nontoken artifact -> Add {G} (ignores tokens!)
    let sMeria = createMainPhaseGame();
    const meria = makeCard({
      name: 'Meria, Scholar of Antiquity',
      manaCost: '{1}{R}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Artificer',
      oracleText: 'Tap an untapped nontoken artifact you control: Add {G}.',
      colors: ['R', 'G'],
      power: '3',
      toughness: '3',
    });
    const meriaId = addCardToZone(sMeria, 'p1', meria, 'battlefield');
    addCardToZone(sMeria, 'p1', makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
    expect(applyAction(sMeria, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: meriaId }).ok).toBe(false);
    const nontokArt = addCardToZone(sMeria, 'p1', makeCard({ name: 'Ornithopter', typeLine: 'Artifact Creature — Thopter', power: '0', toughness: '2' }), 'battlefield', { summoningSick: true });
    sMeria = mustApply(sMeria, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: meriaId });
    expect(sMeria.cards[nontokArt].tapped).toBe(true);
    expect(sMeria.players[0].manaPool.G).toBe(1);

    // 8. Borborygmos Enraged: Discard a land card -> deals 3 damage (fails when hand has no land!)
    let sBorb = createMainPhaseGame();
    sBorb.zones.hands.p1 = [];
    const borb = makeCard({
      name: 'Borborygmos Enraged',
      manaCost: '{4}{R}{R}{G}{G}',
      cmc: 8,
      typeLine: 'Legendary Creature — Cyclops',
      oracleText: 'Discard a land card: Borborygmos Enraged deals 3 damage to any target.',
      colors: ['R', 'G'],
      power: '7',
      toughness: '6',
    });
    const borbId = addCardToZone(sBorb, 'p1', borb, 'battlefield');
    addCardToZone(sBorb, 'p1', BEAR, 'hand');
    expect(applyAction(sBorb, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: borbId }).ok).toBe(false);
    const mtnHand = addCardToZone(sBorb, 'p1', MOUNTAIN, 'hand');
    const oppLifeBefore = sBorb.players[1].life;
    sBorb = mustApply(sBorb, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: borbId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    sBorb = resolveEntireStack(sBorb);
    expect(sBorb.cards[mtnHand].zone).toBe('graveyard');
    expect(sBorb.players[1].life).toBe(oppLifeBefore - 3);

    // 9. Sorcery-speed activation restriction: blocked during combat / opponent's turn, allowed on empty-stack main phase!
    let sSorc = createMainPhaseGame();
    const sorcCard = makeCard({
      name: 'Sorcery Activator',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: '{1}: Draw a card. Activate only as a sorcery.',
    });
    const sorcId = addCardToZone(sSorc, 'p1', sorcCard, 'battlefield');
    addMana(sSorc, 'p1', { C: 2 });
    expect(getLegalActions(sSorc, 'p1').activatablePermanentIds).toContain(sorcId);
    sSorc = advanceToStep(sSorc, 'declare_attackers', 1);
    addMana(sSorc, 'p1', { C: 2 });
    expect(getLegalActions(sSorc, 'p1').activatablePermanentIds).not.toContain(sorcId);
    expect(applyAction(sSorc, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: sorcId }).ok).toBe(false);
  });

  it('produces scaled & special mana accurately for Marwyn, Selvala, Vivi, Baylen, Urza LHA, Hazel, Galazeth, and Cormela', () => {
    let state = createMainPhaseGame();

    // Marwyn, the Nurturer: {T}: Add {G} equal to Marwyn's power (1 + 3 counters = 4 {G})
    const marwynId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Marwyn, the Nurturer',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Legendary Creature — Elf Druid',
        oracleText: '{T}: Add an amount of {G} equal to Marwyn, the Nurturer\'s power.',
        colors: ['G'],
        power: '1',
        toughness: '1',
      }),
      'battlefield',
      { counters: { '+1/+1': 3 } }
    );
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: marwynId });
    expect(state.players[0].manaPool.G).toBe(4);

    // Selvala, Heart of the Wilds: {G}, {T}: Add X mana (greatest power = 5) in any color!
    addCardToZone(state, 'p1', makeCard({ name: 'Big Beast', typeLine: 'Creature — Beast', power: '5', toughness: '5' }), 'battlefield');
    const selvalaId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Selvala, Heart of the Wilds',
        manaCost: '{1}{G}{G}',
        cmc: 3,
        typeLine: 'Legendary Creature — Elf Scout',
        oracleText: '{G}, {T}: Add X mana in any combination of colors, where X is the greatest power among creatures you control.',
        colors: ['G'],
        power: '2',
        toughness: '3',
      }),
      'battlefield'
    );
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: selvalaId, color: 'U' });
    expect(state.players[0].manaPool.G).toBe(3); // Paid {G}
    expect(state.players[0].manaPool.U).toBe(5);

    // Vivi Ornitier: {0} without tapping Vivi, adds power in {U}/{R}, once per turn!
    const viviId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Vivi Ornitier',
        manaCost: '{1}{U}{R}',
        cmc: 3,
        typeLine: 'Legendary Creature — Wizard',
        oracleText: '{0}: Add X mana in any combination of {U} and/or {R}, where X is Vivi Ornitier\'s power. Activate only during your turn and only once each turn.',
        colors: ['U', 'R'],
        power: '0',
        toughness: '3',
      }),
      'battlefield',
      { counters: { '+1/+1': 3 } }
    );
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: viviId, manaColorChoice: 'R' });
    expect(state.cards[viviId].tapped).toBe(false);
    expect(state.players[0].manaPool.R).toBe(3);
    expect(applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: viviId, manaColorChoice: 'U' }).ok).toBe(false);

    // Baylen, the Haymaker: taps 2 untapped tokens (without tapping Baylen) for 1 mana of chosen color
    const baylenId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Baylen, the Haymaker',
        manaCost: '{R}{G}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Rabbit Warrior',
        oracleText: 'Tap two untapped tokens you control: Add one mana of any color.',
        colors: ['R', 'G', 'W'],
        power: '4',
        toughness: '3',
      }),
      'battlefield'
    );
    const t1 = addCardToZone(state, 'p1', makeCard({ name: 'Rabbit', typeLine: 'Token Creature — Rabbit', power: '1', toughness: '1' }), 'battlefield', { isToken: true, summoningSick: true });
    const t2 = addCardToZone(state, 'p1', makeCard({ name: 'Rabbit', typeLine: 'Token Creature — Rabbit', power: '1', toughness: '1' }), 'battlefield', { isToken: true, summoningSick: true });
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: baylenId, manaColorChoice: 'W' });
    expect(state.cards[baylenId].tapped).toBe(false);
    expect(state.cards[t1].tapped && state.cards[t2].tapped).toBe(true);
    expect(state.players[0].manaPool.W).toBe(1);

    // Urza, Lord High Artificer: taps 1 untapped artifact (NOT Urza) for {U}
    const urzaLhaId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Urza, Lord High Artificer',
        manaCost: '{2}{U}{U}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Artificer',
        oracleText: 'Tap an untapped artifact you control: Add {U}.',
        colors: ['U'],
        power: '1',
        toughness: '4',
      }),
      'battlefield'
    );
    const art1 = addCardToZone(state, 'p1', makeCard({ name: 'Darksteel Relic', typeLine: 'Artifact' }), 'battlefield');
    const uBefore = state.players[0].manaPool.U;
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: urzaLhaId, abilityIndex: 0 });
    expect(state.cards[urzaLhaId].tapped).toBe(false);
    expect(state.cards[art1].tapped).toBe(true);
    expect(state.players[0].manaPool.U).toBe(uBefore + 1);

    // Hazel of the Rootbloom: {T}, Pay 2 life, Tap X untapped tokens -> +X mana!
    const hazelId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Hazel of the Rootbloom',
        manaCost: '{2}{B}{G}',
        cmc: 4,
        typeLine: 'Legendary Creature — Squirrel Druid',
        oracleText: '{T}, Pay 2 life, Tap X untapped tokens you control: Add X mana in any combination of colors.',
        colors: ['B', 'G'],
        power: '3',
        toughness: '5',
      }),
      'battlefield'
    );
    addCardToZone(state, 'p1', makeCard({ name: 'Squirrel', typeLine: 'Token Creature — Squirrel', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    addCardToZone(state, 'p1', makeCard({ name: 'Squirrel', typeLine: 'Token Creature — Squirrel', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    const bBefore = state.players[0].manaPool.B;
    const hLifeBefore = state.players[0].life;
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hazelId, manaColorChoice: 'B' });
    expect(state.cards[hazelId].tapped).toBe(true);
    expect(state.players[0].life).toBe(hLifeBefore - 2);
    expect(state.players[0].manaPool.B).toBe(bBefore + 2);

    // Galazeth Prismari: grants artifacts {T}: Add any color!
    addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Galazeth Prismari',
        manaCost: '{2}{U}{R}',
        cmc: 4,
        typeLine: 'Legendary Creature — Elder Dragon',
        oracleText: 'Artifacts you control have "{T}: Add one mana of any color. Spend this mana only to cast an instant or sorcery spell."',
        colors: ['U', 'R'],
        power: '3',
        toughness: '4',
      }),
      'battlefield'
    );
    const relic2 = addCardToZone(state, 'p1', makeCard({ name: 'Relic Two', typeLine: 'Artifact' }), 'battlefield');
    expect(getManaSourceInfo(state, state.cards[relic2], 'p1')?.anyColor).toBe(true);

    // Cormela, Glamour Thief: {1}, {T}: Add {U}{B}{R}
    const cormelaId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Cormela, Glamour Thief',
        manaCost: '{1}{U}{B}{R}',
        cmc: 4,
        typeLine: 'Legendary Creature — Vampire Rogue',
        oracleText: '{1}, {T}: Add {U}{B}{R}. Spend this mana only to cast instant and sorcery spells.',
        colors: ['U', 'B', 'R'],
        power: '2',
        toughness: '4',
      }),
      'battlefield'
    );
    addMana(state, 'p1', { C: 1 });
    const poolBeforeCorm = { ...state.players[0].manaPool };
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: cormelaId });
    expect(state.players[0].manaPool.U).toBe(poolBeforeCorm.U + 1);
    expect(state.players[0].manaPool.B).toBe(poolBeforeCorm.B + 1);
    expect(state.players[0].manaPool.R).toBe(poolBeforeCorm.R + 1);
  });
});

// ============================================================================
// PILLAR 4: Trigger LKI, gain_life xValue, Target Wiring, Batching & Korvold
// ============================================================================

describe('Pillar 4 — Trigger LKI, gain_life xValue, Target Wiring, Batching & Korvold Dedup', () => {
  it('snapshots pre-death LKI power on Elenda (5 tokens) and Juri (4 dmg) and propagates gain_life xValue for Vito', () => {
    let state = createMainPhaseGame();

    // Elenda, the Dusk Rose (1/1 + 4 +1/+1 counters = 5/5) dies -> 5 Vampire tokens!
    const elendaId = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Elenda, the Dusk Rose',
        manaCost: '{2}{W}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Vampire Knight',
        oracleText: 'When Elenda, the Dusk Rose dies, create X 1/1 white Vampire creature tokens with lifelink, where X is Elenda\'s power.',
        colors: ['W', 'B'],
        power: '1',
        toughness: '1',
      }),
      'battlefield',
      { counters: { '+1/+1': 4 } }
    );
    const events: string[] = [];
    moveCardToZone(state, elendaId, 'graveyard', {
      events,
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events),
    });
    state = resolveEntireStack(state);
    const vampires = state.zones.battlefield.filter((id) => state.cards[id]?.card.typeLine.includes('Vampire'));
    expect(vampires.length).toBe(5);

    // Juri, Master of the Revue (1/1 + 3 +1/+1 counters = 4/4) dies -> deals 4 damage!
    let sJuri = createMainPhaseGame();
    const juriId = addCardToZone(
      sJuri,
      'p1',
      makeCard({
        name: 'Juri, Master of the Revue',
        manaCost: '{B}{R}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Shaman',
        oracleText: 'When Juri, Master of the Revue dies, it deals damage equal to its power to any target.',
        colors: ['B', 'R'],
        power: '1',
        toughness: '1',
      }),
      'battlefield',
      { counters: { '+1/+1': 3 } }
    );
    const jLifeBefore = sJuri.players[1].life;
    const jEvents: string[] = [];
    moveCardToZone(sJuri, juriId, 'graveyard', {
      events: jEvents,
      onDied: (deadId, deadCtrl) => fireTriggers(sJuri, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, jEvents),
    });
    sJuri = resolveEntireStack(sJuri);
    expect(sJuri.players[1].life).toBe(jLifeBefore - 4);

    // Vito, Thorn of the Dusk Rose: gaining 5 life makes opponent lose 5 life (NOT 1!)
    let sVito = createMainPhaseGame();
    addCardToZone(
      sVito,
      'p1',
      makeCard({
        name: 'Vito, Thorn of the Dusk Rose',
        manaCost: '{2}{B}',
        cmc: 3,
        typeLine: 'Legendary Creature — Vampire Cleric',
        oracleText: 'Whenever you gain life, target opponent loses that much life.',
        colors: ['B'],
        power: '1',
        toughness: '3',
      }),
      'battlefield'
    );
    const gainSpellId = addCardToZone(
      sVito,
      'p1',
      makeCard({
        name: 'Rest for the Weary',
        manaCost: '{W}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'You gain 5 life.',
        colors: ['W'],
      }),
      'hand'
    );
    addMana(sVito, 'p1', { W: 1 });
    const vOppLifeBefore = sVito.players[1].life;
    sVito = mustApply(sVito, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gainSpellId });
    sVito = resolveEntireStack(sVito);
    expect(sVito.players[1].life).toBe(vOppLifeBefore - 5);
  });

  it('wires entering/cast LKI for Pantlaza, Miirym, Be\'lakor, Ramos, Saruman, and Ovika', () => {
    // Pantlaza, Sun-Favored: Dinosaur (4/6) entering triggers Discover with xValue = toughness (6)!
    const sPant = createMainPhaseGame();
    addCardToZone(
      sPant,
      'p1',
      makeCard({
        name: 'Pantlaza, Sun-Favored',
        manaCost: '{2}{R}{G}{W}',
        cmc: 5,
        typeLine: 'Legendary Creature — Dinosaur',
        oracleText: 'Whenever Pantlaza, Sun-Favored or another Dinosaur you control enters, you may discover X, where X is that creature\'s toughness. Do this only once each turn.',
        colors: ['R', 'G', 'W'],
        power: '4',
        toughness: '4',
      }),
      'battlefield'
    );
    const bigDinoId = addCardToZone(
      sPant,
      'p1',
      makeCard({ name: 'Colossal Dreadmaw', manaCost: '{4}{G}{G}', cmc: 6, typeLine: 'Creature — Dinosaur', colors: ['G'], power: '6', toughness: '6' }),
      'battlefield'
    );
    fireTriggers(sPant, 'etb', { sourceInstanceId: bigDinoId, actorPlayerId: 'p1' }, []);
    expect(sPant.stack.length).toBe(1);
    expect(sPant.stack[0].xValue).toBe(6);

    // Miirym + another Dragon entering -> copies the ENTERING Dragon (not Miirym!)
    let sMiirym = createMainPhaseGame();
    addCardToZone(
      sMiirym,
      'p1',
      makeCard({
        name: 'Miirym, Sentinel Wyrm',
        manaCost: '{3}{G}{U}{R}',
        cmc: 6,
        typeLine: 'Legendary Creature — Dragon Spirit',
        oracleText: 'Whenever another nontoken Dragon you control enters, create a token that\'s a copy of it, except the token isn\'t legendary.',
        colors: ['G', 'U', 'R'],
        power: '6',
        toughness: '6',
      }),
      'battlefield'
    );
    const dragonHand = addCardToZone(
      sMiirym,
      'p1',
      makeCard({
        name: 'Shivan Dragon',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        typeLine: 'Creature — Dragon',
        colors: ['R'],
        power: '5',
        toughness: '5',
      }),
      'hand'
    );
    addMana(sMiirym, 'p1', { R: 6 });
    sMiirym = mustApply(sMiirym, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dragonHand });
    sMiirym = resolveEntireStack(sMiirym);
    const shivanCopies = sMiirym.zones.battlefield.filter(
      (id) => sMiirym.cards[id]?.card.name === 'Shivan Dragon' && sMiirym.cards[id]?.isToken
    );
    expect(shivanCopies.length).toBe(1);

    // Be'lakor + 6/6 Demon entering -> deals 6 damage!
    let sBel = createMainPhaseGame();
    addCardToZone(
      sBel,
      'p1',
      makeCard({
        name: "Be'lakor, the Dark Master",
        manaCost: '{3}{U}{B}{R}',
        cmc: 6,
        typeLine: 'Legendary Creature — Demon Noble',
        oracleText: 'Prince of Chaos — Whenever another Demon you control enters, it deals damage equal to its power to any target.',
        colors: ['U', 'B', 'R'],
        power: '6',
        toughness: '5',
      }),
      'battlefield'
    );
    const demonHand = addCardToZone(
      sBel,
      'p1',
      makeCard({ name: 'Bloodgift Demon', manaCost: '{3}{B}{B}', cmc: 5, typeLine: 'Creature — Demon', colors: ['B'], power: '6', toughness: '4' }),
      'hand'
    );
    addMana(sBel, 'p1', { B: 5 });
    const belLifeBefore = sBel.players[1].life;
    sBel = mustApply(sBel, { type: 'CAST_SPELL', playerId: 'p1', instanceId: demonHand });
    sBel = resolveEntireStack(sBel);
    expect(sBel.players[1].life).toBe(belLifeBefore - 6);

    // Ramos (3-color spell -> 3 +1/+1 counters), Saruman (4-MV noncreature -> Amass Orcs 4), Ovika (4-MV noncreature -> 4 Goblins)
    let sCast = createMainPhaseGame();
    const ramosId = addCardToZone(
      sCast,
      'p1',
      makeCard({
        name: 'Ramos, Dragon Engine',
        manaCost: '{6}',
        cmc: 6,
        typeLine: 'Legendary Artifact Creature — Dragon',
        oracleText: 'Whenever you cast a spell, put a +1/+1 counter on Ramos, Dragon Engine for each of that spell\'s colors.',
        power: '4',
        toughness: '4',
      }),
      'battlefield'
    );
    addCardToZone(
      sCast,
      'p1',
      makeCard({
        name: 'Saruman, the White Hand',
        manaCost: '{1}{U}{B}{R}',
        cmc: 4,
        typeLine: 'Legendary Creature — Avatar Wizard',
        oracleText: 'Whenever you cast a noncreature spell, amass Orcs X, where X is that spell\'s mana value.',
        colors: ['U', 'B', 'R'],
        power: '2',
        toughness: '5',
      }),
      'battlefield'
    );
    addCardToZone(
      sCast,
      'p1',
      makeCard({
        name: 'Ovika, Enigma Goliath',
        manaCost: '{5}{U}{R}',
        cmc: 7,
        typeLine: 'Legendary Creature — Phyrexian Nightmare',
        oracleText: 'Whenever you cast a noncreature spell, create X 1/1 red Phyrexian Goblin creature tokens, where X is the mana value of that spell.',
        colors: ['U', 'R'],
        power: '6',
        toughness: '6',
      }),
      'battlefield'
    );
    const triColorSpell = addCardToZone(
      sCast,
      'p1',
      makeCard({
        name: 'Grixis Charm',
        manaCost: '{1}{U}{B}{R}',
        cmc: 4,
        typeLine: 'Instant',
        oracleText: 'Draw a card.',
        colors: ['U', 'B', 'R'],
      }),
      'hand'
    );
    addMana(sCast, 'p1', { C: 1, U: 1, B: 1, R: 1 });
    sCast = mustApply(sCast, { type: 'CAST_SPELL', playerId: 'p1', instanceId: triColorSpell });
    sCast = resolveEntireStack(sCast);

    expect(sCast.cards[ramosId].counters['+1/+1']).toBe(3);
    const army = sCast.zones.battlefield
      .map((id) => sCast.cards[id])
      .find((c) => c?.card.typeLine.toLowerCase().includes('army'));
    expect(army?.counters['+1/+1']).toBe(4);
    const goblins = sCast.zones.battlefield.filter((id) => sCast.cards[id]?.card.typeLine.includes('Goblin'));
    expect(goblins.length).toBe(4);
  });

  it('fixes Aurelia the Law Above batching, Gonti & Kediss combat target wiring, and Korvold single-trigger dedup', () => {
    // 1. Aurelia, the Law Above: 5 attackers triggers BOTH draw (3+) AND 3 damage (5+)!
    let sAur = createMainPhaseGame();
    addCardToZone(
      sAur,
      'p1',
      makeCard({
        name: 'Aurelia, the Law Above',
        manaCost: '{3}{R}{W}',
        cmc: 5,
        typeLine: 'Legendary Creature — Angel',
        oracleText:
          'Whenever a player attacks with three or more creatures, you draw a card.\nWhenever a player attacks with five or more creatures, Aurelia deals 3 damage to each of your opponents and you gain 3 life.',
        colors: ['R', 'W'],
        power: '4',
        toughness: '4',
      }),
      'battlefield'
    );
    const atks: string[] = [];
    for (let i = 0; i < 5; i++) {
      atks.push(addCardToZone(sAur, 'p1', BEAR, 'battlefield'));
    }
    // Advance to declare_attackers
    sAur = advanceToStep(sAur, 'declare_attackers', 1);
    const aurHandBefore = sAur.zones.hands.p1.length;
    const aurOppLifeBefore = sAur.players[1].life;
    sAur = mustApply(sAur, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: atks.map((id) => ({ attackerId: id, defendingPlayerId: 'p2' })),
    });
    expect(sAur.stack.length).toBe(2);
    sAur = resolveEntireStack(sAur);
    expect(sAur.zones.hands.p1.length).toBe(aurHandBefore + 1);
    expect(sAur.players[1].life).toBe(aurOppLifeBefore - 3);

    // 2. Gonti, Night Minister & Kediss, Emberclaw Familiar in a 3-player pod
    let sPod = createMainPhaseGame(DEFAULT_CMD, [], 3);
    addCardToZone(
      sPod,
      'p1',
      makeCard({
        name: 'Gonti, Night Minister',
        manaCost: '{2}{B}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Aetherborn Rogue',
        oracleText: 'Whenever a creature deals combat damage to one of your opponents, its controller looks at the top card of that player\'s library and exiles it face down.',
        colors: ['B'],
        power: '3',
        toughness: '4',
      }),
      'battlefield'
    );
    addCardToZone(
      sPod,
      'p1',
      makeCard({
        name: 'Kediss, Emberclaw Familiar',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Legendary Creature — Elemental Lizard',
        oracleText: 'Whenever a commander you control deals combat damage to an opponent, it deals that much damage to each other opponent.',
        colors: ['R'],
        power: '1',
        toughness: '1',
      }),
      'battlefield'
    );
    const cmdAtkId = addCardToZone(
      sPod,
      'p1',
      makeCard({ name: 'Commander Attacker', typeLine: 'Legendary Creature — Warrior', colors: ['R'], power: '4', toughness: '4' }),
      'battlefield',
      { isCommander: true }
    );
    const p1LibBefore = sPod.zones.libraries.p1.length;
    const p2LibBefore = sPod.zones.libraries.p2.length;
    const p2LifeBefore = sPod.players[1].life;
    const p3LifeBefore = sPod.players[2].life;

    const cEvents: string[] = [];
    fireTriggers(
      sPod,
      'deals_combat_damage_to_player',
      { sourceInstanceId: cmdAtkId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 4 },
      cEvents
    );
    sPod = resolveEntireStack(sPod);

    // Gonti exiled from P2's library (NOT P1's!)
    expect(sPod.zones.libraries.p1.length).toBe(p1LibBefore);
    expect(sPod.zones.libraries.p2.length).toBe(p2LibBefore - 1);
    // Kediss hit P3 for 4 and did NOT double-hit P2!
    expect(sPod.players[1].life).toBe(p2LifeBefore);
    expect(sPod.players[2].life).toBe(p3LifeBefore - 4);

    // 3. Korvold, Fae-Cursed King: ETB sacrifices 1 permanent -> EXACTLY 1 +1/+1 counter & 1 card drawn (NOT 2!)
    let sKorv = createMainPhaseGame();
    const korvold = makeCard({
      name: 'Korvold, Fae-Cursed King',
      manaCost: '{2}{B}{R}{G}',
      cmc: 5,
      typeLine: 'Legendary Creature — Dragon Noble',
      oracleText:
        'Flying\nWhenever Korvold, Fae-Cursed King enters or attacks, sacrifice another permanent.\nWhenever you sacrifice a permanent, put a +1/+1 counter on Korvold and draw a card.',
      colors: ['B', 'R', 'G'],
      power: '4',
      toughness: '4',
    });
    addCardToZone(sKorv, 'p1', BEAR, 'battlefield');
    const korvHandId = addCardToZone(sKorv, 'p1', korvold, 'hand');
    addMana(sKorv, 'p1', { C: 2, B: 1, R: 1, G: 1 });
    const kHandBeforeCast = sKorv.zones.hands.p1.length - 1; // after casting Korvold
    sKorv = mustApply(sKorv, { type: 'CAST_SPELL', playerId: 'p1', instanceId: korvHandId });
    sKorv = resolveEntireStack(sKorv);
    expect(sKorv.cards[korvHandId].counters['+1/+1']).toBe(1);
    expect(sKorv.zones.hands.p1.length).toBe(kHandBeforeCast + 1);
  });
});

// ============================================================================
// PILLAR 5: Trigger Filters (Tribal/Noncreature dies, Counter-Type, Cascade, Cast)
// ============================================================================

describe('Pillar 5 — Trigger Filters (Tribal/Noncreature Dies, Counter-Type, Multi-Cascade, Cast Filters)', () => {
  it('enforces tribal/legendary/noncreature dies triggers on Tegwyll, Titania, Ratadrabik, and Sarulf', () => {
    let state = createMainPhaseGame();

    // Tegwyll: another Faerie dies -> draw 1, lose 1 life; Goblin dies -> 0 triggers!
    addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Tegwyll, Duke of Splendor',
        manaCost: '{1}{U}{B}',
        cmc: 3,
        typeLine: 'Legendary Creature — Faerie Noble',
        oracleText: 'Whenever another Faerie you control dies, you draw a card and you lose 1 life.',
        colors: ['U', 'B'],
        power: '2',
        toughness: '3',
      }),
      'battlefield'
    );
    const faerieId = addCardToZone(state, 'p1', makeCard({ name: 'Cloud of Faeries', typeLine: 'Creature — Faerie', colors: ['U'], power: '1', toughness: '1' }), 'battlefield');
    const goblinId = addCardToZone(state, 'p1', makeCard({ name: 'Goblin Piker', typeLine: 'Creature — Goblin', colors: ['R'], power: '2', toughness: '1' }), 'battlefield');

    const evs: string[] = [];
    moveCardToZone(state, goblinId, 'graveyard', { events: evs });
    expect(state.stack.length).toBe(0);
    moveCardToZone(state, faerieId, 'graveyard', { events: evs });
    expect(state.stack.length).toBe(1);
    state = resolveEntireStack(state);

    // Titania, Protector of Argoth: land put into GY -> creates 5/3 Elemental!
    let sTit = createMainPhaseGame();
    addCardToZone(
      sTit,
      'p1',
      makeCard({
        name: 'Titania, Protector of Argoth',
        manaCost: '{3}{G}{G}',
        cmc: 5,
        typeLine: 'Legendary Creature — Elemental',
        oracleText: 'Whenever a land you control is put into a graveyard from the battlefield, create a 5/3 green Elemental creature token.',
        colors: ['G'],
        power: '5',
        toughness: '3',
      }),
      'battlefield'
    );
    const forId = addCardToZone(sTit, 'p1', FOREST, 'battlefield');
    moveCardToZone(sTit, forId, 'graveyard', { events: [] });
    expect(sTit.stack.length).toBe(1);
    sTit = resolveEntireStack(sTit);
    expect(sTit.zones.battlefield.some((id) => sTit.cards[id]?.card.typeLine.includes('Elemental') && sTit.cards[id]?.isToken)).toBe(true);

    // Ratadrabik of Urborg: legendary dies -> 2/2 nonlegendary black Zombie token copy; nonlegendary dies -> 0!
    let sRata = createMainPhaseGame();
    addCardToZone(
      sRata,
      'p1',
      makeCard({
        name: 'Ratadrabik of Urborg',
        manaCost: '{2}{W}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Zombie Wizard',
        oracleText: 'Whenever another legendary creature you control dies, create a token that\'s a copy of that creature, except it\'s not legendary and it\'s a 2/2 black Zombie in addition to its other colors and types.',
        colors: ['W', 'B'],
        power: '3',
        toughness: '3',
      }),
      'battlefield'
    );
    const nonLegId = addCardToZone(sRata, 'p1', BEAR, 'battlefield');
    const legId = addCardToZone(
      sRata,
      'p1',
      makeCard({ name: 'Thalia, Guardian of Thraben', typeLine: 'Legendary Creature — Human Soldier', colors: ['W'], power: '2', toughness: '1' }),
      'battlefield'
    );
    moveCardToZone(sRata, nonLegId, 'graveyard', { events: [] });
    expect(sRata.stack.length).toBe(0);
    moveCardToZone(sRata, legId, 'graveyard', { events: [] });
    expect(sRata.stack.length).toBe(1);
    sRata = resolveEntireStack(sRata);
    const zTok = sRata.zones.battlefield
      .map((id) => sRata.cards[id])
      .find((c) => c?.isToken && c.card.name === 'Thalia, Guardian of Thraben');
    expect(zTok).toBeDefined();
    expect(zTok?.card.typeLine).toContain('Zombie');
    expect(zTok?.card.typeLine).not.toContain('Legendary');
    expect(zTok?.card.power).toBe('2');
    expect(zTok?.card.toughness).toBe('2');

    // Sarulf, Realm Eater: opponent's noncreature permanent (Sol Ring) put into GY -> triggers Sarulf!
    const sSar = createMainPhaseGame();
    const sarulfId = addCardToZone(
      sSar,
      'p1',
      makeCard({
        name: 'Sarulf, Realm Eater',
        manaCost: '{1}{B}{G}',
        cmc: 3,
        typeLine: 'Legendary Creature — Wolf',
        oracleText: 'Whenever a permanent an opponent controls is put into a graveyard from the battlefield, put a +1/+1 counter on Sarulf, Realm Eater.',
        colors: ['B', 'G'],
        power: '3',
        toughness: '3',
      }),
      'battlefield'
    );
    const oppSol = addCardToZone(sSar, 'p2', makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield');
    moveCardToZone(sSar, oppSol, 'graveyard', { events: [] });
    expect(sSar.stack.length).toBe(1);
    const sSarDone = resolveEntireStack(sSar);
    expect(sSarDone.cards[sarulfId].counters['+1/+1']).toBe(1);
  });

  it('distinguishes counter types in counters_put triggers (Shalai and Hallar vs stun; Hapatra vs +1/+1)', () => {
    let state = createMainPhaseGame();
    addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Shalai and Hallar',
        manaCost: '{1}{R}{G}{W}',
        cmc: 4,
        typeLine: 'Legendary Creature — Angel Elf',
        oracleText: 'Whenever one or more +1/+1 counters are put on a creature you control, Shalai and Hallar deals that much damage to target opponent.',
        colors: ['R', 'G', 'W'],
        power: '3',
        toughness: '3',
      }),
      'battlefield'
    );
    addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Hapatra, Vizier of Poisons',
        manaCost: '{B}{G}',
        cmc: 2,
        typeLine: 'Legendary Creature — Human Cleric',
        oracleText: 'Whenever you put one or more -1/-1 counters on a creature, create a 1/1 green Snake creature token with deathtouch.',
        colors: ['B', 'G'],
        power: '2',
        toughness: '2',
      }),
      'battlefield'
    );
    const bearId = addCardToZone(state, 'p1', BEAR, 'battlefield');

    // Stun counter -> NEITHER Shalai nor Hapatra triggers!
    fireTriggers(state, 'counters_put', { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: 'stun', counterAmount: 1, xValue: 1 }, []);
    expect(state.stack.length).toBe(0);

    // +1/+1 counters (2) -> ONLY Shalai triggers (NOT Hapatra!), dealing 2 damage!
    const oppLifeBefore = state.players[1].life;
    fireTriggers(state, 'counters_put', { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: '+1/+1', counterAmount: 2, xValue: 2 }, []);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].cardName).toBe('Shalai and Hallar');
    state = resolveEntireStack(state);
    expect(state.players[1].life).toBe(oppLifeBefore - 2);

    // -1/-1 counter -> ONLY Hapatra triggers (NOT Shalai!), creating 1 Snake token!
    fireTriggers(state, 'counters_put', { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: '-1/-1', counterAmount: 1, xValue: 1 }, []);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].cardName).toBe('Hapatra, Vizier of Poisons');
    state = resolveEntireStack(state);
    expect(state.zones.battlefield.some((id) => sNameEq(state.cards[id]?.card.typeLine, 'Snake'))).toBe(true);
  });

  it('executes double Cascade (Maelstrom Wanderer & Zhulodok) and conjunctive cast_spell/attacks filters (Helga, Y\'shtola, K\'rrik, Ardbert, Najeela, Volo)', () => {
    // 1. Maelstrom Wanderer cascades TWICE!
    let sMw = createMainPhaseGame();
    sMw.zones.libraries.p1 = [];
    const hit1 = addCardToZone(sMw, 'p1', makeCard({ name: 'Cascaded Bear 1', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'library', { libraryTop: true });
    const hit2 = addCardToZone(sMw, 'p1', makeCard({ name: 'Cascaded Bear 2', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', colors: ['G'], power: '2', toughness: '2' }), 'library', { libraryTop: true });
    const mwHand = addCardToZone(
      sMw,
      'p1',
      makeCard({
        name: 'Maelstrom Wanderer',
        manaCost: '{5}{G}{U}{R}',
        cmc: 8,
        typeLine: 'Legendary Creature — Elemental',
        oracleText: 'Creatures you control have haste.\nCascade\nCascade',
        colors: ['G', 'U', 'R'],
        keywords: ['Cascade', 'Cascade'],
        power: '7',
        toughness: '5',
      }),
      'hand'
    );
    addMana(sMw, 'p1', { C: 5, G: 1, U: 1, R: 1 });
    sMw = mustApply(sMw, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mwHand });
    sMw = resolveEntireStack(sMw);
    expect(sMw.cards[hit1].zone).toBe('battlefield');
    expect(sMw.cards[hit2].zone).toBe('battlefield');

    // 2. Zhulodok: colorless MV >= 7 from hand triggers double cascade; 6-MV or colored does NOT!
    let sZhu = createMainPhaseGame();
    addCardToZone(
      sZhu,
      'p1',
      makeCard({
        name: 'Zhulodok, Void Gorger',
        manaCost: '{5}{C}',
        cmc: 6,
        typeLine: 'Legendary Creature — Eldrazi',
        oracleText: 'Colorless spells you cast from your hand with mana value 7 or greater have "Cascade, cascade."',
        colors: [],
        power: '7',
        toughness: '4',
      }),
      'battlefield'
    );
    const sixMv = addCardToZone(sZhu, 'p1', makeCard({ name: 'Six Drop', manaCost: '{6}', cmc: 6, typeLine: 'Artifact', colors: [] }), 'hand');
    const sevenMv = addCardToZone(sZhu, 'p1', makeCard({ name: 'Seven Drop', manaCost: '{7}', cmc: 7, typeLine: 'Artifact', colors: [] }), 'hand');
    fireTriggers(sZhu, 'cast_spell', { actorPlayerId: 'p1', spellCard: sZhu.cards[sixMv], castFromZone: 'hand' }, []);
    expect(sZhu.stack.length).toBe(0);
    fireTriggers(sZhu, 'cast_spell', { actorPlayerId: 'p1', spellCard: sZhu.cards[sevenMv], castFromZone: 'hand' }, []);
    expect(sZhu.stack.length).toBe(1);
    expect(sZhu.stack[0].xValue).toBe(7);

    // 3. Conjunctive cast_spell filters: Helga (creature && MV >= 4), Y'shtola (noncreature && MV >= 3), K'rrik (black), Ardbert (W or B), Volo (unique subtype)
    const sFilt = createMainPhaseGame();
    addCardToZone(sFilt, 'p1', makeCard({ name: 'Helga, Skittish Seer', manaCost: '{G}{W}{U}', cmc: 3, typeLine: 'Legendary Creature — Frog Druid', oracleText: 'Whenever you cast a creature spell with mana value 4 or greater, you draw a card, gain 1 life, and put a +1/+1 counter on Helga, Skittish Seer.', colors: ['G', 'W', 'U'], power: '1', toughness: '3' }), 'battlefield');
    addCardToZone(sFilt, 'p1', makeCard({ name: "Y'shtola, Night's Blessed", manaCost: '{1}{W}{U}{B}', cmc: 4, typeLine: 'Legendary Creature — Cat Warlock', oracleText: 'Whenever you cast a noncreature spell with mana value 3 or greater, Y\'shtola deals 2 damage to each opponent and you gain 2 life.', colors: ['W', 'U', 'B'], power: '2', toughness: '4' }), 'battlefield');
    addCardToZone(sFilt, 'p1', makeCard({ name: "K'rrik, Son of Yawgmoth", manaCost: '{4}{B}{B}{B}', cmc: 7, typeLine: 'Legendary Creature — Phyrexian Horror Minion', oracleText: 'Whenever you cast a black spell, put a +1/+1 counter on K\'rrik, Son of Yawgmoth.', colors: ['B'], power: '2', toughness: '2' }), 'battlefield');
    addCardToZone(sFilt, 'p1', makeCard({ name: 'Ardbert, Warrior of Darkness', manaCost: '{1}{W}{B}', cmc: 3, typeLine: 'Legendary Creature — Human Warrior', oracleText: 'Whenever you cast a white or black spell, put a +1/+1 counter on each legendary creature you control.', colors: ['W', 'B'], power: '3', toughness: '3' }), 'battlefield');
    addCardToZone(sFilt, 'p1', makeCard({ name: 'Volo, Guide to Monsters', manaCost: '{2}{G}{U}', cmc: 4, typeLine: 'Legendary Creature — Human Wizard', oracleText: 'Whenever you cast a creature spell that doesn\'t share a creature type with a creature you control or a creature card in your graveyard, copy that spell.', colors: ['G', 'U'], power: '3', toughness: '2' }), 'battlefield');

    // Cast a 2-MV green Bear -> ONLY Volo triggers (Bear is unique; NOT Helga MV<4, NOT Y'shtola creature, NOT K'rrik/Ardbert color!)
    const smallGreenBear = addCardToZone(sFilt, 'p1', BEAR, 'hand');
    fireTriggers(sFilt, 'cast_spell', { actorPlayerId: 'p1', spellCard: sFilt.cards[smallGreenBear], castFromZone: 'hand' }, []);
    expect(sFilt.stack.map((s) => s.cardName)).toEqual(['Volo, Guide to Monsters']);
    sFilt.stack = [];

    // Put a Bear on BF -> casting a 4-MV green Bear triggers ONLY Helga (Volo now sees Bear on BF!)
    addCardToZone(sFilt, 'p1', BEAR, 'battlefield');
    const bigGreenBear = addCardToZone(sFilt, 'p1', makeCard({ name: 'Big Bear', manaCost: '{3}{G}', cmc: 4, typeLine: 'Creature — Bear', colors: ['G'], power: '4', toughness: '4' }), 'hand');
    fireTriggers(sFilt, 'cast_spell', { actorPlayerId: 'p1', spellCard: sFilt.cards[bigGreenBear], castFromZone: 'hand' }, []);
    expect(sFilt.stack.map((s) => s.cardName)).toEqual(['Helga, Skittish Seer']);
    sFilt.stack = [];

    // Cast a 3-MV black Sorcery -> triggers Y'shtola, K'rrik, AND Ardbert (NOT Helga, NOT Volo!)
    const blackSorc3 = addCardToZone(sFilt, 'p1', makeCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', colors: ['B'] }), 'hand');
    fireTriggers(sFilt, 'cast_spell', { actorPlayerId: 'p1', spellCard: sFilt.cards[blackSorc3], castFromZone: 'hand' }, []);
    expect(sFilt.stack.map((s) => s.cardName).sort()).toEqual([
      'Ardbert, Warrior of Darkness',
      "K'rrik, Son of Yawgmoth",
      "Y'shtola, Night's Blessed",
    ]);

    // Najeela: triggers on Warrior attacking, NOT on Bear attacking!
    const sNaj = createMainPhaseGame();
    addCardToZone(sNaj, 'p1', makeCard({ name: 'Najeela, the Blade-Blossom', manaCost: '{2}{R}', cmc: 3, typeLine: 'Legendary Creature — Human Warrior', oracleText: 'Whenever a Warrior attacks, you may have its controller create a 1/1 white Warrior creature token that\'s tapped and attacking.', colors: ['R'], power: '3', toughness: '2' }), 'battlefield');
    const bearAtk = addCardToZone(sNaj, 'p1', BEAR, 'battlefield');
    const warAtk = addCardToZone(sNaj, 'p1', makeCard({ name: 'Elite Warrior', typeLine: 'Creature — Elf Warrior', colors: ['G'], power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(sNaj, 'attacks', { sourceInstanceId: bearAtk, actorPlayerId: 'p1' }, []);
    expect(sNaj.stack.length).toBe(0);
    fireTriggers(sNaj, 'attacks', { sourceInstanceId: warAtk, actorPlayerId: 'p1' }, []);
    expect(sNaj.stack.length).toBe(1);
  });
});

function sNameEq(tl: string | undefined, sub: string): boolean {
  return Boolean(tl && tl.toLowerCase().includes(sub.toLowerCase()));
}

// ============================================================================
// PILLAR 6: Reanimate Prefix Strip, optional_do, Aura Auto-Attach, Koma, Bruenor, Vehicles & Allowlist
// ============================================================================

describe('Pillar 6 — Reanimate Normalization, optional_do, Aura Auto-Attach, Koma, Bruenor, Vehicles & Static Allowlist', () => {
  it('normalizes target_/own_/_card suffixes in executeReanimate for Orah, Greasefang, Ghen, and Lord Windgrace', () => {
    const state = createMainPhaseGame();
    const cb = { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers };
    const mkItem = (name: string, xValue?: number): StackItem => ({
      id: `stk_${name}`,
      kind: 'triggered_ability',
      sourceInstanceId: state.zones.command.p1[0],
      controllerId: 'p1',
      cardName: name,
      targets: [],
      xValue,
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });

    // Orah: target_cleric_card_with_lesser_mana_value (dying Cleric MV=4 -> returns 2-MV Cleric, skips 5-MV Cleric!)
    const bigCleric = addCardToZone(state, 'p1', makeCard({ name: 'Big Cleric', cmc: 5, typeLine: 'Creature — Cleric', power: '3', toughness: '3' }), 'graveyard');
    const smallCleric = addCardToZone(state, 'p1', makeCard({ name: 'Small Cleric', cmc: 2, typeLine: 'Creature — Cleric', power: '2', toughness: '2' }), 'graveyard');
    executeDynamicScriptedHandler(state, 'reanimate:your:target_cleric_card_with_lesser_mana_value:untapped', mkItem('Orah, Skyclave Hierophant', 4), [], cb);
    expect(state.cards[smallCleric].zone).toBe('battlefield');
    expect(state.cards[bigCleric].zone).toBe('graveyard');

    // Greasefang: target_vehicle_card -> returns Vehicle from GY to battlefield!
    const parhelion = addCardToZone(state, 'p1', makeCard({ name: 'Parhelion II', cmc: 8, typeLine: 'Artifact — Vehicle', power: '5', toughness: '5' }), 'graveyard');
    executeDynamicScriptedHandler(state, 'reanimate:your:target_vehicle_card:untapped', mkItem('Greasefang, Okiba Boss'), [], cb);
    expect(state.cards[parhelion].zone).toBe('battlefield');

    // Lord Windgrace: up_to_two_target_land_cards -> returns BOTH lands!
    const l1 = addCardToZone(state, 'p1', FOREST, 'graveyard');
    const l2 = addCardToZone(state, 'p1', MOUNTAIN, 'graveyard');
    executeDynamicScriptedHandler(state, 'reanimate:your:up_to_two_target_land_cards:untapped', mkItem('Lord Windgrace'), [], cb);
    expect(state.cards[l1].zone).toBe('battlefield');
    expect(state.cards[l2].zone).toBe('battlefield');
  });

  it('parses compact optional_do mana slugs (Riku pay_u_r), creates Serpent Koma\'s Coil, and auto-attaches tutored Auras (Zur & Light-Paws)', () => {
    const state = createMainPhaseGame();
    const cb = { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers };

    // 1. Riku of Two Reflections: optional_do:pay_u_r->v4:spell_copy:top_spell pays {U}{R} and copies spell on stack!
    const boltId = addCardToZone(state, 'p1', makeCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand');
    state.stack.push({
      id: 'stk_bolt',
      kind: 'spell',
      sourceInstanceId: boltId,
      controllerId: 'p1',
      cardName: 'Lightning Bolt',
      card: state.cards[boltId].card,
      targets: [{ type: 'player', playerId: 'p2' }],
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    });
    const rikuItem: StackItem = {
      id: 'stk_riku',
      kind: 'triggered_ability',
      sourceInstanceId: state.zones.command.p1[0],
      controllerId: 'p1',
      cardName: 'Riku of Two Reflections',
      abilityText: 'Whenever you cast an instant or sorcery spell, you may pay {U}{R}. If you do, copy that spell.',
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: state.turnNumber,
    };
    // Without {U}{R} in pool -> does NOT copy!
    executeDynamicScriptedHandler(state, 'optional_do:pay_u_r->scripted_handler', rikuItem, [], cb);
    expect(state.stack.length).toBe(1);
    // With {U}{R} in pool -> pays {U}{R} and puts copy on stack!
    addMana(state, 'p1', { U: 1, R: 1 });
    executeDynamicScriptedHandler(state, 'optional_do:pay_u_r->scripted_handler', rikuItem, [], cb);
    expect(state.players[0].manaPool.U).toBe(0);
    expect(state.players[0].manaPool.R).toBe(0);
    expect(state.stack.length).toBe(2);

    // 2. Koma's Coil token has Serpent subtype!
    executeDynamicScriptedHandler(state, 'v4:tokens:Komas_Coil:3/3:U:1', rikuItem, [], cb);
    const coil = state.zones.battlefield.map((id) => state.cards[id]).find((c) => c?.card.name === "Koma's Coil");
    expect(coil).toBeDefined();
    expect(coil?.card.typeLine).toBe('Token Creature — Serpent');

    // 3. Light-Paws / Zur tutoring Aura onto battlefield auto-attaches Aura so it survives SBA 704.5m!
    const lpId = addCardToZone(
      state,
      'p1',
      makeCard({ name: "Light-Paws, Emperor's Voice", manaCost: '{1}{W}', cmc: 2, typeLine: 'Legendary Creature — Fox Advisor', colors: ['W'], power: '2', toughness: '2' }),
      'battlefield'
    );
    const auraInLib = addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Ethereal Armor',
        manaCost: '{W}',
        cmc: 1,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant creature\nEnchanted creature gets +1/+1 for each enchantment you control and has first strike.',
        colors: ['W'],
      }),
      'library',
      { libraryTop: true }
    );
    const lpItem: StackItem = {
      id: 'stk_lp',
      kind: 'triggered_ability',
      sourceInstanceId: lpId,
      controllerId: 'p1',
      cardName: "Light-Paws, Emperor's Voice",
      abilityText: 'Search your library for an Aura card and put it onto the battlefield attached to Light-Paws.',
      targets: [],
      xValue: 2,
      automationTier: 'scripted',
      createdAtTurn: state.turnNumber,
    };
    executeDynamicScriptedHandler(state, 'v4:tutor:aura:battlefield:untapped:1:3', lpItem, [], cb);
    runStateBasedActions(state, []);
    expect(state.cards[auraInLib].zone).toBe('battlefield');
    expect(state.cards[auraInLib].attachedTo).toBe(lpId);
  });

  it('fixes Bruenor Battlehammer equipped scaling, Balthier and Fran crewed Vehicles, tribe_<subtype> filter, and static allowlist slugs', () => {
    const state = createMainPhaseGame();
    const cb = { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers };

    // 1. Bruenor Battlehammer: +2/+0 per Equipment attached to each creature you control!
    addCardToZone(
      state,
      'p1',
      makeCard({
        name: 'Bruenor Battlehammer',
        manaCost: '{2}{R}{W}',
        cmc: 4,
        typeLine: 'Legendary Creature — Dwarf Warrior',
        oracleText: 'Each creature you control gets +2/+0 for each Equipment attached to it.',
        colors: ['R', 'W'],
        power: '5',
        toughness: '3',
      }),
      'battlefield'
    );
    const bearId = addCardToZone(state, 'p1', BEAR, 'battlefield');
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 2, toughness: 2 });

    const eq1 = addCardToZone(state, 'p1', makeCard({ name: 'Short Sword', typeLine: 'Artifact — Equipment', oracleText: 'Equip {1}' }), 'battlefield', { attachedTo: bearId });
    const eq2 = addCardToZone(state, 'p1', makeCard({ name: 'Bone Saw', typeLine: 'Artifact — Equipment', oracleText: 'Equip {1}' }), 'battlefield', { attachedTo: bearId });
    expect(state.cards[eq1].attachedTo).toBe(bearId);
    expect(state.cards[eq2].attachedTo).toBe(bearId);
    expect(evaluateDynamicStaticPTBonus(state, bearId)).toEqual({ power: 4, toughness: 0 });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 6, toughness: 2 });

    // 2. Balthier and Fran: crewed Vehicle receives +1/+1 & Vigilance & Reach!
    const sVeh = createMainPhaseGame();
    addCardToZone(
      sVeh,
      'p1',
      makeCard({
        name: 'Balthier and Fran',
        manaCost: '{1}{R}{G}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human Rabbit',
        oracleText: 'Vehicles you control get +1/+1 and have vigilance and reach.',
        colors: ['R', 'G'],
        power: '4',
        toughness: '3',
      }),
      'battlefield'
    );
    const vehId = addCardToZone(
      sVeh,
      'p1',
      makeCard({ name: 'Smuggler\'s Copter', manaCost: '{2}', cmc: 2, typeLine: 'Artifact — Vehicle', oracleText: 'Flying\nCrew 1', power: '3', toughness: '3' }),
      'battlefield'
    );
    addCardToZone(sVeh, 'p1', BEAR, 'battlefield');
    // Crew the Vehicle!
    const crewItem: StackItem = {
      id: 'stk_crew',
      kind: 'activated_ability',
      sourceInstanceId: vehId,
      controllerId: 'p1',
      cardName: "Smuggler's Copter",
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: sVeh.turnNumber,
    };
    executeDynamicScriptedHandler(sVeh, 'crew_vehicle:1', crewItem, [], cb);
    expect(evaluateDynamicStaticPTBonus(sVeh, vehId)).toEqual({ power: 1, toughness: 1 });
    expect(getEffectiveKeywords(sVeh, vehId)).toContain('Vigilance');

    // 3. `tribe_<subtype>` in matchesPermanentFilter (buffs ONLY Dragons!)
    const dragonId = addCardToZone(sVeh, 'p1', makeCard({ name: 'Red Dragon', typeLine: 'Creature — Dragon', colors: ['R'], power: '4', toughness: '4' }), 'battlefield');
    const bearOnlyId = addCardToZone(sVeh, 'p1', BEAR, 'battlefield');
    executeDynamicScriptedHandler(sVeh, 'v4:counters:own_tribe_dragon:+1/+1:1', crewItem, [], cb);
    expect(sVeh.cards[dragonId].counters['+1/+1']).toBe(1);
    expect(sVeh.cards[bearOnlyId].counters['+1/+1']).toBeUndefined();

    // 4. Static allowlist slugs & cost_reduce_first return true (NOT downgraded to manual!)
    const staticSlugs = [
      'v4:static:ability:self_cost_reduction',
      'v4:static:ability:partner_father_son',
      'v4:static:ability:partner_friends_forever',
      'v4:static:ability:partner_survivors',
      'v4:static:ability:look_top_of_library',
      'v4:static:ability:mana_spend_restriction',
      'v4:static:cost_reduce_first:dragon:2',
    ];
    for (const slug of staticSlugs) {
      expect(executeDynamicScriptedHandler(sVeh, slug, crewItem, [], cb), slug).toBe(true);
    }
  });
});
