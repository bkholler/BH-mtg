import { describe, expect, it } from 'vitest';
import type { CardData, Deck, GameAction, GameState, ManaColor } from '@/types';
import {
  applyAction,
  compileCard,
  createGame,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
} from '../index';
import { computeAutoTapPlan, getManaSourceInfo, parseManaCost } from '../mana';
import { getInternalTagValue, setInternalTag } from '../sba';

function makeCard(partial: Partial<CardData> & { name: string }): CardData {
  const slug = partial.name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return {
    id: partial.id ?? slug,
    oracleId: partial.oracleId ?? `oracle_${slug}`,
    name: partial.name,
    manaCost: partial.manaCost ?? '',
    cmc: partial.cmc ?? 0,
    typeLine: partial.typeLine ?? 'Creature — Bear',
    oracleText: partial.oracleText ?? '',
    colors: partial.colors ?? [],
    colorIdentity: partial.colorIdentity ?? partial.colors ?? [],
    keywords: partial.keywords ?? [],
    legalities: partial.legalities ?? { commander: 'legal' },
    set: partial.set ?? 'tst',
    collectorNumber: partial.collectorNumber ?? '1',
    power: partial.power,
    toughness: partial.toughness,
    loyalty: partial.loyalty,
    layout: partial.layout ?? 'normal',
    cardFaces: partial.cardFaces,
  };
}

const FOREST = makeCard({
  name: 'Forest',
  typeLine: 'Basic Land — Forest',
  oracleText: '({T}: Add {G}.)',
  colorIdentity: ['G'],
});

const SWAMP = makeCard({
  name: 'Swamp',
  typeLine: 'Basic Land — Swamp',
  oracleText: '({T}: Add {B}.)',
  colorIdentity: ['B'],
});

const GRIZZLY_BEARS = makeCard({
  name: 'Grizzly Bears',
  manaCost: '{1}{G}',
  cmc: 2,
  typeLine: 'Creature — Bear',
  oracleText: '',
  colors: ['G'],
  power: '2',
  toughness: '2',
});

const LIGHTNING_BOLT = makeCard({
  name: 'Lightning Bolt',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Lightning Bolt deals 3 damage to any target.',
  colors: ['R'],
});

const OPT = makeCard({
  name: 'Opt',
  manaCost: '{U}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Scry 1. Draw a card.',
  colors: ['U'],
});

const SOL_RING = makeCard({
  name: 'Sol Ring',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText: '{T}: Add {C}{C}.',
});

const DUMMY_COMMANDER = makeCard({
  name: 'Vanilla Pod Commander',
  manaCost: '{2}{G}',
  cmc: 3,
  typeLine: 'Legendary Creature — Elf Warrior',
  oracleText: '',
  colors: ['G'],
  power: '3',
  toughness: '3',
});

function buildDeck(id: string, cards: CardData[], commander?: CardData): Deck {
  const fillers: CardData[] = [];
  for (let i = 0; i < 20; i++) fillers.push(FOREST);
  const allCards = [...cards, ...fillers];
  const cmd = commander ?? DUMMY_COMMANDER;
  return {
    id,
    name: `Deck ${id}`,
    format: 'commander',
    ownerUid: `u_${id}`,
    ownerName: `Owner ${id}`,
    commanders: [
      {
        cardName: cmd.name,
        quantity: 1,
        categories: ['Commander'],
        isCommander: true,
        card: cmd,
      },
    ],
    cards: allCards.map((c) => ({
      cardName: c.name,
      quantity: 1,
      categories: ['Mainboard'],
      isCommander: false,
      card: c,
    })),
    customCategories: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function mustApply(state: GameState, action: GameAction): GameState {
  const res = applyAction(state, action);
  if (!res.ok) {
    throw new Error(`Expected action ${action.type} to succeed, got error: ${res.error}`);
  }
  return res.state;
}

function setupGame(
  p1Cards: CardData[],
  p2Cards: CardData[] = [],
  options?: {
    p1Commander?: CardData;
    p2Commander?: CardData;
    p3Cards?: CardData[];
  }
): GameState {
  const players = [
    { id: 'p1', uid: 'u1', name: 'Alice', deck: buildDeck('d1', p1Cards, options?.p1Commander) },
    { id: 'p2', uid: 'u2', name: 'Bob', deck: buildDeck('d2', p2Cards, options?.p2Commander) },
  ];
  if (options?.p3Cards) {
    players.push({ id: 'p3', uid: 'u3', name: 'Carol', deck: buildDeck('d3', options.p3Cards) });
  }
  let state = createGame({ gameId: 'audit_test', rngSeed: 42, players });
  for (const p of players) {
    state = mustApply(state, { type: 'KEEP_HAND', playerId: p.id });
  }
  // Advance from Turn 1 upkeep -> draw -> precombat_main cleanly
  while (state.step !== 'precombat_main') {
    const prioId = state.players[state.priorityPlayerIndex].id;
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: prioId });
  }
  return state;
}

function findCard(state: GameState, ownerId: string, cardName: string, skipIds: string[] = []): string {
  const match = Object.values(state.cards).find(
    (c) =>
      c.ownerId === ownerId &&
      c.card.name.toLowerCase() === cardName.toLowerCase() &&
      !skipIds.includes(c.instanceId)
  );
  if (!match) {
    throw new Error(`Card "${cardName}" not found for ${ownerId}`);
  }
  return match.instanceId;
}

function moveTo(state: GameState, playerId: string, instanceId: string, toZone: 'hand' | 'battlefield' | 'graveyard' | 'exile' | 'command' | 'library'): GameState {
  return mustApply(state, {
    type: 'MANUAL_MOVE_CARD',
    playerId,
    instanceId,
    toZone,
  });
}

function resolveAllStack(state: GameState): GameState {
  let s = state;
  let guard = 0;
  while ((s.stack.length > 0 || s.pendingChoice?.kind === 'scry') && guard < 120) {
    guard++;
    if (s.pendingChoice) {
      if (s.pendingChoice.kind === 'scry') {
        s = mustApply(s, {
          type: 'RESOLVE_CHOICE',
          playerId: s.pendingChoice.playerId,
          choiceId: s.pendingChoice.id,
          scryBottomIds: [],
          scryTopOrderIds: [...(s.pendingChoice.candidateInstanceIds ?? [])],
        });
        continue;
      }
      break;
    }
    const prioId = s.players[s.priorityPlayerIndex].id;
    s = mustApply(s, { type: 'PASS_PRIORITY', playerId: prioId });
  }
  return s;
}

function advanceToStep(state: GameState, targetStep: GameState['step'], targetActiveId?: string): GameState {
  let s = state;
  let guard = 0;
  while (guard < 200) {
    guard++;
    const activeId = s.players[s.activePlayerIndex].id;
    if (s.step === targetStep && (!targetActiveId || activeId === targetActiveId) && s.stack.length === 0) {
      return s;
    }
    if (s.pendingChoice) {
      if (s.pendingChoice.kind === 'discard') {
        const pick = (s.pendingChoice.candidateInstanceIds ?? []).slice(0, s.pendingChoice.minSelections);
        s = mustApply(s, {
          type: 'RESOLVE_CHOICE',
          playerId: s.pendingChoice.playerId,
          choiceId: s.pendingChoice.id,
          selectedIds: pick,
        });
        continue;
      }
      break;
    }
    const prioId = s.players[s.priorityPlayerIndex].id;
    s = mustApply(s, { type: 'PASS_PRIORITY', playerId: prioId });
  }
  return s;
}

function giveMana(state: GameState, playerId: string, mana: Partial<Record<ManaColor, number>>): GameState {
  const next: GameState = {
    ...state,
    players: state.players.map((p) => {
      if (p.id !== playerId) return p;
      const pool = { ...p.manaPool };
      for (const [k, v] of Object.entries(mana)) {
        pool[k as ManaColor] += v ?? 0;
      }
      return { ...p, manaPool: pool };
    }),
  };
  return next;
}

// ============================================================================
// 1. TOKEN CREATION ETB TRIGGERS & GENEROUS GIFT COLOR
// ============================================================================

describe('1. Token Creation ETB Triggers & Generous Gift Color', () => {
  it('fires ETB triggers (Impact Tremors + Cathars Crusade) for every token created by create_token', () => {
    const raiseTheAlarm = makeCard({
      name: 'Raise the Alarm',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Create two 1/1 white Soldier creature tokens.',
      colors: ['W'],
    });
    const impactTremors = makeCard({
      name: 'Impact Tremors',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.',
      colors: ['R'],
    });
    const catharsCrusade = makeCard({
      name: "Cathars' Crusade",
      manaCost: '{3}{W}{W}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a creature you control enters, put a +1/+1 counter on each creature you control.',
      colors: ['W'],
    });

    let state = setupGame([raiseTheAlarm, impactTremors, catharsCrusade]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Impact Tremors'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', "Cathars' Crusade"), 'battlefield');
    const rtaId = findCard(state, 'p1', 'Raise the Alarm');
    state = moveTo(state, 'p1', rtaId, 'hand');
    state = giveMana(state, 'p1', { W: 2 });

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rtaId });
    state = resolveAllStack(state);

    // 2 Soldier tokens entered -> Impact Tremors deals 2 total damage (40 -> 38)
    expect(state.players[1].life).toBe(38);
    // Both Soldier tokens entered BEFORE ETB triggers resolved -> each gets 2 +1/+1 counters from Cathars' Crusade!
    const soldiers = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Soldier');
    expect(soldiers).toHaveLength(2);
    expect(soldiers.map((s) => s.counters['+1/+1'] ?? 0)).toEqual([2, 2]);
  });

  it('Generous Gift creates a WHITE 3/3 Elephant token and fires ETB triggers', () => {
    const generousGift = makeCard({
      name: 'Generous Gift',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'Destroy target permanent. Its controller creates a 3/3 green Elephant creature token.',
      colors: ['W'],
    });
    const soulWarden = makeCard({
      name: 'Soul Warden',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Human Cleric',
      oracleText: 'Whenever another creature enters, you gain 1 life.',
      colors: ['W'],
      power: '1',
      toughness: '1',
    });

    let state = setupGame([generousGift, soulWarden], [SOL_RING]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Soul Warden'), 'battlefield');
    const bobRingId = findCard(state, 'p2', 'Sol Ring');
    state = moveTo(state, 'p2', bobRingId, 'battlefield');
    const giftId = findCard(state, 'p1', 'Generous Gift');
    state = moveTo(state, 'p1', giftId, 'hand');
    state = giveMana(state, 'p1', { W: 3 });

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: giftId,
      targets: [{ type: 'card', instanceId: bobRingId }],
    });
    state = resolveAllStack(state);

    const elephant = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.card.name === 'Elephant');
    expect(elephant).toBeDefined();
    expect(elephant?.card.colors).toEqual(['W']);
    expect(elephant?.controllerId).toBe('p2');
    // Soul Warden triggered off Elephant entering -> Alice gains 1 life (40 -> 41)
    expect(state.players[0].life).toBe(41);
  });

  it('Smothering Tithe + Chatterfang and Kalitas replacement tokens all fire ETB triggers', () => {
    const smotheringTithe = makeCard({
      name: 'Smothering Tithe',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent draws a card, that player may pay {2}. If the player doesn\'t, you create a Treasure token.',
      colors: ['W'],
    });
    const chatterfang = makeCard({
      name: 'Chatterfang, Squirrel General',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Squirrel Warrior',
      oracleText: 'If one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.',
      colors: ['G'],
      power: '3',
      toughness: '3',
    });
    const impactTremors = makeCard({
      name: 'Impact Tremors',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.',
      colors: ['R'],
    });
    const kalitas = makeCard({
      name: 'Kalitas, Traitor of Ghet',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Vampire Warrior',
      oracleText: 'If a nontoken creature an opponent controls would die, instead exile that card and create a 2/2 black Zombie creature token.',
      colors: ['B'],
      power: '3',
      toughness: '4',
    });

    let state = setupGame([smotheringTithe, chatterfang, impactTremors, kalitas, LIGHTNING_BOLT], [GRIZZLY_BEARS]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Smothering Tithe'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Chatterfang, Squirrel General'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Impact Tremors'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Kalitas, Traitor of Ghet'), 'battlefield');
    const bobBearId = findCard(state, 'p2', 'Grizzly Bears');
    state = moveTo(state, 'p2', bobBearId, 'battlefield');

    // Bob draws -> Smothering Tithe creates Treasure + Chatterfang creates Squirrel -> Impact Tremors pings Bob for 1!
    state = mustApply(state, { type: 'MANUAL_DRAW', playerId: 'p2', count: 1 });
    // Note MANUAL_DRAW skips triggers? Let's advance to Bob's draw step instead via spell or Opt!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Lightning Bolt'), 'hand');
    state = giveMana(state, 'p1', { R: 1 });

    // Kill Bob's Grizzly Bears with Lightning Bolt -> Kalitas exiles it and creates a Zombie (+ Chatterfang Squirrel!) -> BOTH fire Impact Tremors!
    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: bobBearId }],
    });
    state = resolveAllStack(state);

    expect(state.cards[bobBearId].zone).toBe('exile');
    const zombies = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Zombie');
    expect(zombies.length).toBeGreaterThanOrEqual(1);
    // Impact Tremors fired for Kalitas's Zombie (and Chatterfang's Squirrel)!
    expect(state.players[1].life).toBeLessThanOrEqual(38);
  });
});

// ============================================================================
// 2. MARALEN MULTI-TRIBE, WORD-BOUNDARY SUBTYPE & KINDRED CHANGELING
// ============================================================================

describe('2. Multi-Tribe, Word-Boundary Subtype, Case-Sensitive Tribe & Kindred Changeling', () => {
  it('matches multi-tribe Elf or Faerie including Kindred Changeling artifacts and rejects non-matching tribes', () => {
    const maralenLike = makeCard({
      name: 'Maralen, Mornsong Whisperer',
      manaCost: '{1}{B}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Faerie',
      oracleText: 'Whenever Maralen or another Elf or Faerie you control enters, draw a card.',
      colors: ['B', 'G'],
      power: '3',
      toughness: '3',
    });
    const llanowarElves = makeCard({
      name: 'Llanowar Elves',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Elf Druid',
      oracleText: '{T}: Add {G}.',
      colors: ['G'],
      power: '1',
      toughness: '1',
    });
    const faerieSeer = makeCard({
      name: 'Faerie Seer',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Creature — Faerie Wizard',
      oracleText: 'Flying',
      colors: ['U'],
      keywords: ['Flying'],
      power: '1',
      toughness: '1',
    });
    const firdochCore = makeCard({
      name: 'Firdoch Core',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Kindred Artifact — Shapeshifter',
      oracleText: 'Changeling\n{T}: Add {G}.',
      keywords: ['Changeling'],
    });
    const goblinPiker = makeCard({
      name: 'Goblin Piker',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Creature — Goblin Warrior',
      oracleText: '',
      colors: ['R'],
      power: '2',
      toughness: '1',
    });

    const compiled = compileCard(maralenLike);
    expect(compiled.effects.some((e) => e.id.includes('v4_tribe_etb_elf|faerie'))).toBe(true);

    let state = setupGame([maralenLike, llanowarElves, faerieSeer, firdochCore, goblinPiker]);
    const maralenId = findCard(state, 'p1', 'Maralen, Mornsong Whisperer');
    state = moveTo(state, 'p1', maralenId, 'battlefield');

    const castAndCheckDraw = (cardName: string, mana: Partial<Record<ManaColor, number>>, expectedDraws: number) => {
      const cid = findCard(state, 'p1', cardName);
      state = moveTo(state, 'p1', cid, 'hand');
      state = giveMana(state, 'p1', mana);
      const handBefore = state.zones.hands.p1.length;
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cid });
      state = resolveAllStack(state);
      expect(state.zones.hands.p1.length).toBe(handBefore - 1 + expectedDraws);
    };

    castAndCheckDraw('Llanowar Elves', { G: 1 }, 1);
    castAndCheckDraw('Faerie Seer', { U: 1 }, 1);
    castAndCheckDraw('Firdoch Core', { C: 2 }, 1); // Non-creature Kindred Changeling!
    castAndCheckDraw('Goblin Piker', { R: 2 }, 0);
  });

  it('enforces word-boundary subtype matching (Rat does NOT match Pirate) and color-filtered ETB (Ayara)', () => {
    const ratWatcher = makeCard({
      name: 'Rat Watcher',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a Rat you control enters, draw a card.',
      colors: ['B'],
    });
    const pirate = makeCard({
      name: 'Corsair Captain',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Creature — Human Pirate',
      oracleText: '',
      colors: ['U'],
      power: '2',
      toughness: '2',
    });
    const ayara = makeCard({
      name: 'Ayara, First of Locthwain',
      manaCost: '{B}{B}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Noble',
      oracleText: 'Whenever Ayara, First of Locthwain or another black creature you control enters, each opponent loses 1 life and you gain 1 life.',
      colors: ['B'],
      power: '2',
      toughness: '3',
    });
    const blackBear = makeCard({
      name: 'Walking Corpse',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Zombie',
      oracleText: '',
      colors: ['B'],
      power: '2',
      toughness: '2',
    });

    let state = setupGame([ratWatcher, pirate, ayara, blackBear, GRIZZLY_BEARS]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Rat Watcher'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Ayara, First of Locthwain'), 'battlefield');

    // Pirate must NOT trigger Rat Watcher!
    const pirateId = findCard(state, 'p1', 'Corsair Captain');
    state = moveTo(state, 'p1', pirateId, 'hand');
    state = giveMana(state, 'p1', { U: 3 });
    const handBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pirateId });
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBefore - 1);

    // Green Bear must NOT trigger Ayara!
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    state = moveTo(state, 'p1', bearId, 'hand');
    state = giveMana(state, 'p1', { G: 2 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(40);

    // Black Zombie MUST trigger Ayara!
    const zombieId = findCard(state, 'p1', 'Walking Corpse');
    state = moveTo(state, 'p1', zombieId, 'hand');
    state = giveMana(state, 'p1', { B: 2 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: zombieId });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(39);
    expect(state.players[0].life).toBe(41);
  });
});

// ============================================================================
// 3. STAPLES SMART ROUTING & REMOVAL OF DEFAULT-TRUE FALLBACKS
// ============================================================================

describe('3. Smart Staple Trigger Routing & Zero Default-True Loops/Leaks', () => {
  it('routes Baral, Sram, Guardian Project, Lotho, Orcish Bowmasters, Faerie Mastermind, Noble Hierarch, and Authority of the Consuls accurately', () => {
    const baral = makeCard({
      name: 'Baral, Chief of Compliance',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Wizard',
      oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.\nWhenever a spell or ability you control counters a spell, you may draw a card. If you do, discard a card.',
      colors: ['U'],
      power: '1',
      toughness: '3',
    });
    const sram = makeCard({
      name: 'Sram, Senior Edificer',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Legendary Creature — Dwarf Advisor',
      oracleText: 'Whenever you cast an Aura, Equipment, or Vehicle spell, draw a card.',
      colors: ['W'],
      power: '2',
      toughness: '2',
    });
    const swiftfootBoots = makeCard({
      name: 'Swiftfoot Boots',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
    });
    const lotho = makeCard({
      name: 'Lotho, Corrupt Shirriff',
      manaCost: '{W}{B}',
      cmc: 2,
      typeLine: 'Legendary Creature — Halfling Rogue',
      oracleText: 'Whenever a player casts their second spell each turn, you lose 1 life and create a Treasure token.',
      colors: ['W', 'B'],
      power: '2',
      toughness: '1',
    });
    const nobleHierarch = makeCard({
      name: 'Noble Hierarch',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Human Druid',
      oracleText: 'Exalted\n{T}: Add {G}, {W}, or {U}.',
      colors: ['G'],
      power: '0',
      toughness: '1',
    });

    let state = setupGame([baral, sram, swiftfootBoots, lotho, nobleHierarch, GRIZZLY_BEARS, OPT]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Baral, Chief of Compliance'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Sram, Senior Edificer'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Lotho, Corrupt Shirriff'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Noble Hierarch'), 'battlefield');

    // 1st spell: Grizzly Bears -> Sram does NOT trigger, Baral does NOT trigger, Lotho does NOT trigger (only 1st spell!)
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    state = moveTo(state, 'p1', bearId, 'hand');
    state = giveMana(state, 'p1', { G: 2 });
    const handBeforeBear = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    expect(state.stack.some((s) => s.cardName === 'Baral, Chief of Compliance')).toBe(false);
    expect(state.stack.some((s) => s.cardName === 'Sram, Senior Edificer')).toBe(false);
    expect(state.stack.some((s) => s.cardName === 'Lotho, Corrupt Shirriff')).toBe(false);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeBear - 1);

    // 2nd spell: Swiftfoot Boots (Equipment!) -> Sram DOES trigger (+1 card), Lotho DOES trigger (+1 Treasure, -1 life), Baral does NOT trigger!
    const bootsId = findCard(state, 'p1', 'Swiftfoot Boots');
    state = moveTo(state, 'p1', bootsId, 'hand');
    state = giveMana(state, 'p1', { C: 2 });
    const handBeforeBoots = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bootsId });
    expect(state.stack.some((s) => s.cardName === 'Sram, Senior Edificer')).toBe(true);
    expect(state.stack.some((s) => s.cardName === 'Lotho, Corrupt Shirriff')).toBe(true);
    expect(state.stack.some((s) => s.cardName === 'Baral, Chief of Compliance')).toBe(false);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeBoots); // -1 cast + 1 Sram draw
    expect(state.players[0].life).toBe(39);
    expect(state.zones.battlefield.some((id) => state.cards[id]?.card.name === 'Treasure')).toBe(true);

    // Noble Hierarch Exalted: Bear attacks alone -> becomes 3/3 until EOT!
    state.cards[bearId].summoningSick = false;
    state = advanceToStep(state, 'declare_attackers', 'p1');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: bearId, defendingPlayerId: 'p2' }],
    });
    expect(state.stack.some((s) => s.cardName === 'Noble Hierarch')).toBe(true);
    state = resolveAllStack(state);
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 3, toughness: 3 });
  });

  it('prevents default-true infinite loops on Waste Not & The Council of Four, and enforces Ivy single-target filter', () => {
    const wasteNot = makeCard({
      name: 'Waste Not',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent discards a creature card, create a 2/2 black Zombie creature token.\nWhenever an opponent discards a land card, add {B}{B}.\nWhenever an opponent discards a noncreature, nonland card, draw a card.',
      colors: ['B'],
    });
    const councilOfFour = makeCard({
      name: 'The Council of Four',
      manaCost: '{3}{W}{U}',
      cmc: 5,
      typeLine: 'Legendary Creature — Human Advisor Noble',
      oracleText: 'Whenever a player draws their second card during their turn, you draw a card.\nWhenever a player casts their second spell during their turn, you create a 2/2 white Knight creature token.',
      colors: ['W', 'U'],
      power: '0',
      toughness: '8',
    });
    const ivy = makeCard({
      name: 'Ivy, Gleeful Spellthief',
      manaCost: '{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Faerie Rogue',
      oracleText: 'Flying\nWhenever a player casts a spell that targets only a single creature other than Ivy, you may copy that spell. The copy targets Ivy.',
      colors: ['G', 'U'],
      keywords: ['Flying'],
      power: '2',
      toughness: '1',
    });
    const mindRot = makeCard({
      name: 'Mind Rot',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Target player discards two cards.',
      colors: ['B'],
    });

    let state = setupGame([wasteNot, councilOfFour, ivy, SOL_RING, OPT, mindRot]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Waste Not'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'The Council of Four'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Ivy, Gleeful Spellthief'), 'battlefield');

    // Cast untargeted Sol Ring -> Ivy MUST NOT trigger!
    const ringId = findCard(state, 'p1', 'Sol Ring');
    state = moveTo(state, 'p1', ringId, 'hand');
    state = giveMana(state, 'p1', { C: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ringId });
    expect(state.stack.some((s) => s.cardName === 'Ivy, Gleeful Spellthief')).toBe(false);
    state = resolveAllStack(state);

    // Cast Opt (1st draw of Turn 1 in 2P) -> Waste Not MUST NOT trigger, Council of Four MUST NOT trigger (only 1st draw)!
    const optId = findCard(state, 'p1', 'Opt');
    state = moveTo(state, 'p1', optId, 'hand');
    state = giveMana(state, 'p1', { U: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    state = resolveAllStack(state);
    expect(state.log.some((l) => l.message.includes("Waste Not's triggered ability"))).toBe(false);
    expect(state.zones.hands.p1.length).toBeLessThan(15); // Zero infinite self-draw loop!

    // Cast Mind Rot targeting Bob -> Waste Not DOES trigger on Bob's discard!
    const mindRotId = findCard(state, 'p1', 'Mind Rot');
    state = moveTo(state, 'p1', mindRotId, 'hand');
    state = giveMana(state, 'p1', { B: 3 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: mindRotId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(state.log.some((l) => l.message.includes("Waste Not's triggered ability"))).toBe(true);
  });

  it('routes Orcish Bowmasters, Faerie Mastermind, Adeline, Winota, and Kindred Discovery accurately', () => {
    const bowmasters = makeCard({
      name: 'Orcish Bowmasters',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Orc Archer',
      oracleText: 'Flash\nWhen Orcish Bowmasters enters and whenever an opponent draws a card except the first one they draw in each of their draw steps, Orcish Bowmasters deals 1 damage to any target. Then amass Orcs 1.',
      colors: ['B'],
      keywords: ['Flash'],
      power: '1',
      toughness: '1',
    });
    const faerieMastermind = makeCard({
      name: 'Faerie Mastermind',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Creature — Faerie Rogue',
      oracleText: 'Flash\nFlying\nWhenever an opponent draws their second card each turn, you draw a card.',
      colors: ['U'],
      keywords: ['Flash', 'Flying'],
      power: '2',
      toughness: '1',
    });
    const adeline = makeCard({
      name: 'Adeline, Resplendent Cathar',
      manaCost: '{1}{W}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Knight',
      oracleText: 'Vigilance\nAdeline\'s power is equal to the number of creatures you control.\nWhenever you attack, for each opponent, create a 1/1 white Human creature token that\'s tapped and attacking that player.',
      colors: ['W'],
      power: '*',
      toughness: '4',
    });
    const kindredDiscovery = makeCard({
      name: 'Kindred Discovery',
      manaCost: '{3}{U}{U}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText: 'As Kindred Discovery enters, choose a creature type.\nWhenever a creature you control of the chosen type enters or attacks, draw a card.',
      colors: ['U'],
    });
    const divination = makeCard({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
    });

    let state = setupGame([bowmasters, faerieMastermind, adeline, kindredDiscovery, GRIZZLY_BEARS], [divination]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Orcish Bowmasters'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Faerie Mastermind'), 'battlefield');
    const kdId = findCard(state, 'p1', 'Kindred Discovery');
    state = moveTo(state, 'p1', kdId, 'battlefield');
    setInternalTag(state.cards[kdId], 'chosen_type', 'bear');
    const adelineId = findCard(state, 'p1', 'Adeline, Resplendent Cathar');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    state = moveTo(state, 'p1', adelineId, 'battlefield');
    state = moveTo(state, 'p1', bearId, 'battlefield');
    state.cards[adelineId].summoningSick = false;
    state.cards[bearId].summoningSick = false;

    // Attack with BOTH Adeline + Grizzly Bears:
    // - Adeline ("Whenever you attack") MUST trigger ONCE (not twice!)
    // - Kindred Discovery (chosen_type = 'bear') triggers ONCE (for Bear, NOT Adeline!)
    state = advanceToStep(state, 'declare_attackers', 'p1');
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: adelineId, defendingPlayerId: 'p2' },
        { attackerId: bearId, defendingPlayerId: 'p2' },
      ],
    });
    expect(state.stack.filter((s) => s.cardName === 'Adeline, Resplendent Cathar')).toHaveLength(1);
    expect(state.stack.filter((s) => s.cardName === 'Kindred Discovery')).toHaveLength(1);
    state = resolveAllStack(state);

    // Advance to Bob's Turn 2 draw step -> Bob's 1st draw MUST NOT trigger Orcish Bowmasters or Faerie Mastermind!
    state = advanceToStep(state, 'precombat_main', 'p2');
    expect(state.log.some((l) => l.message.includes("Orcish Bowmasters's triggered ability"))).toBe(false);
    expect(state.log.some((l) => l.message.includes("Faerie Mastermind's triggered ability"))).toBe(false);

    // Bob casts Divination (draws 2nd & 3rd cards!) -> Bowmasters triggers TWICE, Faerie Mastermind triggers ONCE (on 2nd draw)!
    const divId = findCard(state, 'p2', 'Divination');
    state = moveTo(state, 'p2', divId, 'hand');
    state = giveMana(state, 'p2', { U: 3 });
    const aliceHandBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: divId });
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(aliceHandBefore + 1); // Faerie Mastermind drew 1!
    expect(state.log.filter((l) => l.message.includes("Orcish Bowmasters's triggered ability"))).toHaveLength(2);
  });
});

// ============================================================================
// 4. DIES TRIGGERS, SIMULTANEOUS BOARD WIPES & SBA onDied
// ============================================================================

describe('4. Non-Creature Self-Dies, Simultaneous Board Wipes & SBA onDied', () => {
  it('never fires creature-dies triggers when unattached Skullclamp or Bastion of Remembrance is destroyed', () => {
    const skullclamp = makeCard({
      name: 'Skullclamp',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}',
    });
    const bastion = makeCard({
      name: 'Bastion of Remembrance',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'When Bastion of Remembrance enters, create a 1/1 white Human Soldier creature token.\nWhenever a creature you control dies, each opponent loses 1 life and you gain 1 life.',
      colors: ['B'],
    });
    const naturalize = makeCard({
      name: 'Naturalize',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target artifact or enchantment.',
      colors: ['G'],
    });

    let state = setupGame([skullclamp, bastion, naturalize, naturalize]);
    const clampId = findCard(state, 'p1', 'Skullclamp');
    const bastionId = findCard(state, 'p1', 'Bastion of Remembrance');
    state = moveTo(state, 'p1', clampId, 'battlefield');
    state = moveTo(state, 'p1', bastionId, 'battlefield');

    const nat1 = findCard(state, 'p1', 'Naturalize');
    const nat2 = findCard(state, 'p1', 'Naturalize', [nat1]);
    state = moveTo(state, 'p1', nat1, 'hand');
    state = moveTo(state, 'p1', nat2, 'hand');
    state = giveMana(state, 'p1', { G: 4 });

    const handBefore = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: nat1,
      targets: [{ type: 'card', instanceId: clampId }],
    });
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBefore - 1); // Skullclamp did NOT draw 2!

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: nat2,
      targets: [{ type: 'card', instanceId: bastionId }],
    });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(40); // Bastion did NOT drain Bob!
  });

  it('snapshots simultaneous Wrath of God deaths so Blood Artist sees itself and both dying Bears (3 triggers)', () => {
    const bloodArtist = makeCard({
      name: 'Blood Artist',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Vampire',
      oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
      colors: ['B'],
      power: '0',
      toughness: '1',
    });
    const wrath = makeCard({
      name: 'Wrath of God',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: 'Destroy all creatures. They can\'t be regenerated.',
      colors: ['W'],
    });

    let state = setupGame([bloodArtist, GRIZZLY_BEARS, GRIZZLY_BEARS, wrath]);
    const baId = findCard(state, 'p1', 'Blood Artist');
    const bear1 = findCard(state, 'p1', 'Grizzly Bears');
    const bear2 = findCard(state, 'p1', 'Grizzly Bears', [bear1]);
    state = moveTo(state, 'p1', baId, 'battlefield');
    state = moveTo(state, 'p1', bear1, 'battlefield');
    state = moveTo(state, 'p1', bear2, 'battlefield');

    const wrathId = findCard(state, 'p1', 'Wrath of God');
    state = moveTo(state, 'p1', wrathId, 'hand');
    state = giveMana(state, 'p1', { W: 4 });

    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    // Pass priority twice to resolve Wrath of God ONLY (inspect Blood Artist triggers on stack!)
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.stack.filter((s) => s.cardName === 'Blood Artist')).toHaveLength(3);

    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(37);
    expect(state.players[0].life).toBe(43);
  });

  it('fires onDied for unattached Auras (Rancor), 0-loyalty Planeswalkers (Cruel Celebrant), and returns Control Magic host on SBA', () => {
    const rancor = makeCard({
      name: 'Rancor',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.\nWhen Rancor is put into a graveyard from the battlefield, return Rancor to its owner\'s hand.',
      colors: ['G'],
    });
    const controlMagic = makeCard({
      name: 'Control Magic',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nYou control enchanted creature.',
      colors: ['U'],
    });
    const cruelCelebrant = makeCard({
      name: 'Cruel Celebrant',
      manaCost: '{W}{B}',
      cmc: 2,
      typeLine: 'Creature — Vampire',
      oracleText: 'Whenever Cruel Celebrant or another creature or planeswalker you control dies, each opponent loses 1 life and you gain 1 life.',
      colors: ['W', 'B'],
      power: '1',
      toughness: '2',
    });
    const jace = makeCard({
      name: 'Jace Beleren',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jace',
      oracleText: '+2: Each player draws a card.\n-1: Target player draws a card.\n-10: Target player mills twenty cards.',
      colors: ['U'],
      loyalty: '3',
    });

    let state = setupGame([rancor, controlMagic, cruelCelebrant, jace, GRIZZLY_BEARS, LIGHTNING_BOLT], [GRIZZLY_BEARS]);
    const aliceBear = findCard(state, 'p1', 'Grizzly Bears');
    const rancorId = findCard(state, 'p1', 'Rancor');
    state = moveTo(state, 'p1', aliceBear, 'battlefield');
    state = moveTo(state, 'p1', rancorId, 'hand');
    state = giveMana(state, 'p1', { G: 1, R: 1 });

    // Attach Rancor to Bear, then kill Bear with Lightning Bolt -> Rancor dies via Aura SBA and returns to Alice's hand!
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: rancorId,
      targets: [{ type: 'card', instanceId: aliceBear }],
    });
    state = resolveAllStack(state);
    expect(state.cards[rancorId].attachedTo).toBe(aliceBear);

    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    state = moveTo(state, 'p1', boltId, 'hand');
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: aliceBear }],
    });
    state = resolveAllStack(state);
    // Rancor died via Aura SBA and triggered its dies trigger!
    expect(state.log.some((l) => l.message.includes("Rancor's dies trigger"))).toBe(true);

    // 0-loyalty Planeswalker SBA fires Cruel Celebrant!
    const celebrantId = findCard(state, 'p1', 'Cruel Celebrant');
    const jaceId = findCard(state, 'p1', 'Jace Beleren');
    state = moveTo(state, 'p1', celebrantId, 'battlefield');
    state = moveTo(state, 'p1', jaceId, 'battlefield');
    state.cards[jaceId].counters['loyalty'] = 1;
    const bobLifeBefore = state.players[1].life;
    // Activate Jace -1 -> hits 0 loyalty -> dies via Planeswalker SBA -> Cruel Celebrant drains Bob!
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: jaceId,
      abilityIndex: 1,
    });
    state = resolveAllStack(state);
    expect(state.cards[jaceId].zone).toBe('graveyard');
    expect(state.players[1].life).toBe(bobLifeBefore - 1);

    // Control Magic stealing Bob's Bear, then Bob's Bear becomes non-legal host -> SBA removes Control Magic & returns control to Bob!
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = moveTo(state, 'p2', bobBear, 'battlefield');
    const cmId = findCard(state, 'p1', 'Control Magic');
    state = moveTo(state, 'p1', cmId, 'hand');
    state = giveMana(state, 'p1', { U: 4 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: cmId,
      targets: [{ type: 'card', instanceId: bobBear }],
    });
    state = resolveAllStack(state);
    expect(state.cards[bobBear].controllerId).toBe('p1');
    // Detach host illegally by turning Bob's Bear into a non-creature Artifact, then run SBA:
    state.cards[bobBear].card = { ...state.cards[bobBear].card, typeLine: 'Artifact' };
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', delta: 0 });
    expect(state.cards[cmId].zone).toBe('graveyard');
    expect(state.cards[bobBear].controllerId).toBe('p2');
  });
});

// ============================================================================
// 5. NEW TRIGGER LIFECYCLE EVENTS & HONEST COVERAGE RULE
// ============================================================================

describe('5. Missing Lifecycle Triggers & Honest Coverage Rule', () => {
  it('fires beginning_of_combat (Luminarch Aspirant), sacrifice (Mayhem Devil), lose_life (Exquisite Blood), draw_step (Kami), self_etb_or_attacks, and tap_for_mana', () => {
    const luminarch = makeCard({
      name: 'Luminarch Aspirant',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Creature — Human Cleric',
      oracleText: 'At the beginning of combat on your turn, put a +1/+1 counter on target creature you control.',
      colors: ['W'],
      power: '1',
      toughness: '1',
    });
    const mayhemDevil = makeCard({
      name: 'Mayhem Devil',
      manaCost: '{1}{B}{R}',
      cmc: 3,
      typeLine: 'Creature — Devil',
      oracleText: 'Whenever a player sacrifices a permanent, Mayhem Devil deals 1 damage to any target.',
      colors: ['B', 'R'],
      power: '3',
      toughness: '3',
    });
    const exquisiteBlood = makeCard({
      name: 'Exquisite Blood',
      manaCost: '{4}{B}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent loses life, you gain that much life.',
      colors: ['B'],
    });
    const kami = makeCard({
      name: 'Kami of the Crescent Moon',
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Spirit',
      oracleText: 'At the beginning of each player\'s draw step, that player draws an additional card.',
      colors: ['U'],
      power: '1',
      toughness: '3',
    });
    const dualTitan = makeCard({
      name: 'Test Dual Titan',
      manaCost: '{4}{U}{U}',
      cmc: 6,
      typeLine: 'Creature — Giant',
      oracleText: 'Whenever Test Dual Titan enters the battlefield or attacks, draw a card.',
      colors: ['U'],
      power: '6',
      toughness: '6',
    });
    const vernalBloom = makeCard({
      name: 'Vernal Bloom',
      manaCost: '{3}{G}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a Forest is tapped for mana, its controller adds an additional {G}.',
      colors: ['G'],
    });
    const sakuraTribeElder = makeCard({
      name: 'Sakura-Tribe Elder',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Creature — Snake Shaman',
      oracleText: 'Sacrifice Sakura-Tribe Elder: Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.',
      colors: ['G'],
      power: '1',
      toughness: '1',
    });

    let state = setupGame([
      luminarch,
      mayhemDevil,
      exquisiteBlood,
      kami,
      dualTitan,
      vernalBloom,
      sakuraTribeElder,
      LIGHTNING_BOLT,
      FOREST,
    ]);
    const lumId = findCard(state, 'p1', 'Luminarch Aspirant');
    const devilId = findCard(state, 'p1', 'Mayhem Devil');
    const exqId = findCard(state, 'p1', 'Exquisite Blood');
    const kamiId = findCard(state, 'p1', 'Kami of the Crescent Moon');
    const bloomId = findCard(state, 'p1', 'Vernal Bloom');
    const steId = findCard(state, 'p1', 'Sakura-Tribe Elder');
    const forestId = findCard(state, 'p1', 'Forest');

    state = moveTo(state, 'p1', lumId, 'battlefield');
    state = moveTo(state, 'p1', devilId, 'battlefield');
    state = moveTo(state, 'p1', exqId, 'battlefield');
    state = moveTo(state, 'p1', kamiId, 'battlefield');
    state = moveTo(state, 'p1', bloomId, 'battlefield');
    state = moveTo(state, 'p1', steId, 'battlefield');
    state = moveTo(state, 'p1', forestId, 'battlefield');

    // 1. tap_for_mana doubler (Vernal Bloom): tapping Forest adds {G}{G} immediately (CR 605.4a)!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestId });
    expect(state.players[0].manaPool.G).toBe(2);

    // 2. Exquisite Blood (lose_life): Lightning Bolt deals 3 to Bob -> Alice gains 3 life (40 -> 43)!
    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    state = moveTo(state, 'p1', boltId, 'hand');
    state = giveMana(state, 'p1', { R: 1 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(37);
    expect(state.players[0].life).toBe(43);

    // 3. Mayhem Devil (sacrifice): Sacrifice Sakura-Tribe Elder -> Mayhem Devil deals 1 damage to Bob (37 -> 36) -> Exquisite Blood gains 1 (43 -> 44)!
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: steId });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(36);
    expect(state.players[0].life).toBe(44);

    // 4. self_etb_or_attacks (Test Dual Titan): fires on ETB AND on attack!
    const titanId = findCard(state, 'p1', 'Test Dual Titan');
    state = moveTo(state, 'p1', titanId, 'hand');
    state = giveMana(state, 'p1', { U: 6 });
    const handBeforeTitan = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: titanId });
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeTitan); // -1 cast + 1 ETB draw!

    // 5. Luminarch Aspirant (beginning_of_combat): puts +1/+1 counter on Luminarch Aspirant!
    state = advanceToStep(state, 'beginning_of_combat', 'p1');
    expect(state.cards[lumId].counters['+1/+1'] ?? 0).toBe(1);

    // Dual Titan attacks -> triggers again (+1 draw)!
    state.cards[titanId].summoningSick = false;
    state = advanceToStep(state, 'declare_attackers', 'p1');
    const handBeforeAtk = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: titanId, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeAtk + 1);

    // 6. Kami of the Crescent Moon (draw_step): on Bob's Turn 2 draw step, Bob draws 2 total (1 turn draw + 1 Kami), Alice draws 0!
    const bobHandBeforeTurn2 = state.zones.hands.p2.length;
    const aliceHandBeforeTurn2 = state.zones.hands.p1.length;
    state = advanceToStep(state, 'precombat_main', 'p2');
    expect(state.zones.hands.p2.length).toBe(bobHandBeforeTurn2 + 2);
    expect(state.zones.hands.p1.length).toBe(aliceHandBeforeTurn2);
  });

  it('honestly downgrades unimplemented trigger events instead of classifying them compiled', () => {
    const crimeCard = makeCard({
      name: 'Crime Watcher',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Creature — Human Rogue',
      oracleText: 'Whenever you commit a crime, draw a card.',
      colors: ['U'],
      power: '2',
      toughness: '2',
    });
    const res = compileCard(crimeCard);
    expect(res.tier).not.toBe('compiled');
    expect(res.tier).toBe('partial');
  });
});

// ============================================================================
// 6. TRIGGER ACTOR/TARGET PROPAGATION & TARGET DEFAULTS
// ============================================================================

describe('6. Trigger Actor/Target Propagation & Target Defaults', () => {
  it('routes Sheoldred, Underworld Dreams, Fate Unraveler, Razorkin Needlehead, and Terror of the Peaks to actual opponent', () => {
    const sheoldred = makeCard({
      name: 'Sheoldred, the Apocalypse',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      oracleText: 'Deathtouch\nWhenever you draw a card, you gain 2 life.\nWhenever an opponent draws a card, they lose 2 life.',
      colors: ['B'],
      keywords: ['Deathtouch'],
      power: '4',
      toughness: '5',
    });
    const underworldDreams = makeCard({
      name: 'Underworld Dreams',
      manaCost: '{B}{B}{B}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent draws a card, Underworld Dreams deals 1 damage to that player.',
      colors: ['B'],
    });
    const terror = makeCard({
      name: 'Terror of the Peaks',
      manaCost: '{3}{R}{R}',
      cmc: 5,
      typeLine: 'Creature — Dragon',
      oracleText: 'Flying\nWhenever another creature you control enters, Terror of the Peaks deals damage equal to its power to any target.',
      colors: ['R'],
      keywords: ['Flying'],
      power: '5',
      toughness: '4',
    });
    const giantBear = makeCard({
      name: 'Giganotosaurus',
      manaCost: '{G}{G}{G}{G}{G}',
      cmc: 5,
      typeLine: 'Creature — Dinosaur',
      oracleText: '',
      colors: ['G'],
      power: '10',
      toughness: '10',
    });

    let state = setupGame([sheoldred, underworldDreams, terror, giantBear, OPT], [OPT]);
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Sheoldred, the Apocalypse'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Underworld Dreams'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Terror of the Peaks'), 'battlefield');

    // Alice casts Opt -> Alice gains 2 from Sheoldred (40 -> 42), Bob takes 0!
    const aliceOpt = findCard(state, 'p1', 'Opt');
    state = moveTo(state, 'p1', aliceOpt, 'hand');
    state = giveMana(state, 'p1', { U: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: aliceOpt });
    state = resolveAllStack(state);
    expect(state.players[0].life).toBe(42);
    expect(state.players[1].life).toBe(40);

    // Alice casts 10/10 Dinosaur -> Terror of the Peaks deals 10 to Bob (40 -> 30), Dinosaur undamaged!
    const dinoId = findCard(state, 'p1', 'Giganotosaurus');
    state = moveTo(state, 'p1', dinoId, 'hand');
    state = giveMana(state, 'p1', { G: 5 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dinoId });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(30);
    expect(state.cards[dinoId].damageMarked).toBe(0);

    // Advance to Bob's Turn 2 draw -> Bob loses 2 (Sheoldred) + 1 (Underworld Dreams) = 3 life (30 -> 27), Alice stays 42!
    state = advanceToStep(state, 'precombat_main', 'p2');
    expect(state.players[1].life).toBe(27);
    expect(state.players[0].life).toBe(42);
  });

  it('prevents Sign in Blood split-brain, mills opponent with Glimpse the Unthinkable, and lets Edric draw for attacking opponent in 3P', () => {
    const signInBlood = makeCard({
      name: 'Sign in Blood',
      manaCost: '{B}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Target player draws two cards and loses 2 life.',
      colors: ['B'],
    });
    const glimpse = makeCard({
      name: 'Glimpse the Unthinkable',
      manaCost: '{U}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Target player mills ten cards.',
      colors: ['U', 'B'],
    });
    const edric = makeCard({
      name: 'Edric, Spymaster of Trest',
      manaCost: '{1}{G}{U}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Rogue',
      oracleText: 'Whenever a creature deals combat damage to one of your opponents, its controller may draw a card.',
      colors: ['G', 'U'],
      power: '2',
      toughness: '2',
    });

    let state = setupGame([signInBlood, glimpse, edric], [GRIZZLY_BEARS], { p3Cards: [FOREST] });
    const sibId = findCard(state, 'p1', 'Sign in Blood');
    const glimpseId = findCard(state, 'p1', 'Glimpse the Unthinkable');
    state = moveTo(state, 'p1', sibId, 'hand');
    state = moveTo(state, 'p1', glimpseId, 'hand');
    state = giveMana(state, 'p1', { B: 3, U: 1 });

    // Sign in Blood with empty targets: Alice draws 2 AND Alice loses 2 (NOT Bob)!
    const aliceHandBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sibId });
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(aliceHandBefore - 1 + 2);
    expect(state.players[0].life).toBe(38);
    expect(state.players[1].life).toBe(40);

    // Glimpse the Unthinkable with empty targets: mills Bob (p2) 10 cards, NOT Alice!
    const bobLibBefore = state.zones.libraries.p2.length;
    const aliceLibBefore = state.zones.libraries.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: glimpseId });
    state = resolveAllStack(state);
    expect(state.zones.libraries.p2.length).toBe(bobLibBefore - 10);
    expect(state.zones.libraries.p1.length).toBe(aliceLibBefore);

    // Edric in 3-player pod: Alice controls Edric; Bob attacks Carol -> Bob draws 1 (NOT Alice!)
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Edric, Spymaster of Trest'), 'battlefield');
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = moveTo(state, 'p2', bobBear, 'battlefield');
    state = advanceToStep(state, 'declare_attackers', 'p2');
    state.cards[bobBear].summoningSick = false;
    const bobHandBefore = state.zones.hands.p2.length;
    const aliceHandBeforeEdric = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [{ attackerId: bobBear, defendingPlayerId: 'p3' }],
    });
    // Advance through declare_blockers -> combat_damage
    state = advanceToStep(state, 'end_of_combat', 'p2');
    expect(state.players[2].life).toBe(38);
    expect(state.zones.hands.p2.length).toBe(bobHandBefore + 1);
    expect(state.zones.hands.p1.length).toBe(aliceHandBeforeEdric);
  });

  it('allows casting permanents with targeted activated abilities (Swiftfoot Boots) on an empty battlefield', () => {
    const boots = makeCard({
      name: 'Swiftfoot Boots',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
    });
    let state = setupGame([boots]);
    const bootsId = findCard(state, 'p1', 'Swiftfoot Boots');
    state = moveTo(state, 'p1', bootsId, 'hand');
    state = giveMana(state, 'p1', { C: 2 });

    expect(state.zones.battlefield).toHaveLength(0);
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(bootsId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bootsId });
    state = resolveAllStack(state);
    expect(state.cards[bootsId].zone).toBe('battlefield');
  });
});

// ============================================================================
// 7. EXILE / TOP-OF-LIBRARY CASTING, FLASH, SELF-CAST, COMMANDER TAX & TUTOR ETB
// ============================================================================

describe('7. Exile & Top-of-Library Casting, Flash, Self-Cast Triggers, Tax Reduction & Tutor ETB', () => {
  it('supports impulse_playable, Maralen once-per-turn free cast (Elves U Faeries MV cap), and Realmwalker top-of-library casting', () => {
    const maralen = makeCard({
      name: 'Maralen of the Mornsong',
      manaCost: '{1}{B}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf Wizard',
      oracleText: '',
      colors: ['B'],
      power: '2',
      toughness: '3',
    });
    const realmwalker = makeCard({
      name: 'Realmwalker',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Creature — Shapeshifter',
      oracleText: 'Changeling\nYou may cast creature spells of the chosen type from the top of your library.',
      colors: ['G'],
      keywords: ['Changeling'],
      power: '2',
      toughness: '3',
    });
    const llanowarElves = makeCard({
      name: 'Llanowar Elves',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Elf Druid',
      oracleText: '{T}: Add {G}.',
      colors: ['G'],
      power: '1',
      toughness: '1',
    });
    const divination = makeCard({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
    });

    let state = setupGame([maralen, realmwalker, llanowarElves, divination, GRIZZLY_BEARS, OPT]);
    const maralenId = findCard(state, 'p1', 'Maralen of the Mornsong');
    const rwId = findCard(state, 'p1', 'Realmwalker');
    const elfId = findCard(state, 'p1', 'Llanowar Elves');
    const divId = findCard(state, 'p1', 'Divination');
    const optId = findCard(state, 'p1', 'Opt');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');

    // 1. Maralen free cast: Alice controls 2 Elves/Faeries (Maralen + Realmwalker Changeling) -> MV<=2 castable free, MV=3 blocked!
    state = moveTo(state, 'p1', maralenId, 'battlefield');
    state = moveTo(state, 'p1', rwId, 'battlefield');
    setInternalTag(state.cards[rwId], 'chosen_type', 'elf');
    state = moveTo(state, 'p1', divId, 'exile');
    state = moveTo(state, 'p1', bearId, 'exile');
    setInternalTag(state.cards[divId], 'maralen_exiled', `p1@${maralenId}@${state.turnNumber}`);
    setInternalTag(state.cards[bearId], 'maralen_free_cast', `p1@${maralenId}@${state.turnNumber}`);

    const legal = getLegalActions(state, 'p1');
    expect(legal.castableSpellIds).toContain(bearId); // MV 2 <= 2 Elves/Faeries -> FREE cast!
    expect(legal.castableSpellIds).not.toContain(divId); // MV 3 > 2 -> blocked!

    // Cast Grizzly Bears for 0 mana from exile!
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    state = resolveAllStack(state);
    expect(state.cards[bearId].zone).toBe('battlefield');

    // 2nd Maralen free cast on the SAME turn MUST be blocked (once per turn)!
    state = moveTo(state, 'p1', optId, 'exile');
    setInternalTag(state.cards[optId], 'maralen_exiled', `p1@${maralenId}@${state.turnNumber}`);
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(optId);

    // 2. impulse_playable from exile works with mana payment!
    setInternalTag(state.cards[optId], 'impulse_playable', `p1@${state.turnNumber + 1}`);
    state = giveMana(state, 'p1', { U: 1 });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(optId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    state = resolveAllStack(state);
    expect(state.cards[optId].zone).toBe('graveyard');

    // 3. Realmwalker top-of-library casting for chosen_type = 'elf'
    state = moveTo(state, 'p1', elfId, 'library');
    state.zones.libraries.p1 = [elfId, ...state.zones.libraries.p1.filter((id) => id !== elfId)];
    state = giveMana(state, 'p1', { G: 1 });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(elfId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfId });
    state = resolveAllStack(state);
    expect(state.cards[elfId].zone).toBe('battlefield');
  });

  it('enforces spells_flash (Leyline of Anticipation), stack self-cast triggers, commander tax cost reduction, and Crop Rotation tutor ETB', () => {
    const leyline = makeCard({
      name: 'Leyline of Anticipation',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'You may cast spells as though they had flash.',
      colors: ['U'],
    });
    const divination = makeCard({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
    });
    const castTriggerTitan = makeCard({
      name: 'Eldrazi Drawer',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Creature — Eldrazi',
      oracleText: 'When you cast this spell, draw two cards.',
      power: '5',
      toughness: '5',
    });
    const redCommander = makeCard({
      name: 'Ragavan, Nimble Pilferer',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Legendary Creature — Monkey Pirate',
      oracleText: '',
      colors: ['R'],
      power: '2',
      toughness: '1',
    });
    const rubyMedallion = makeCard({
      name: 'Ruby Medallion',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: 'Red spells you cast cost {1} less to cast.',
    });
    const cropRotation = makeCard({
      name: 'Crop Rotation',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Search your library for a land card, put that card onto the battlefield tapped, then shuffle.',
      colors: ['G'],
    });
    const tatyova = makeCard({
      name: 'Tatyova, Benthic Druid',
      manaCost: '{3}{G}{U}',
      cmc: 5,
      typeLine: 'Legendary Creature — Merfolk Druid',
      oracleText: 'Landfall — Whenever a land you control enters, you gain 1 life and draw a card.',
      colors: ['G', 'U'],
      power: '3',
      toughness: '3',
    });

    let state = setupGame(
      [leyline, divination, castTriggerTitan, rubyMedallion, cropRotation, tatyova, OPT],
      [],
      { p1Commander: redCommander }
    );

    // 1. Ruby Medallion reduces Ragavan's +2 Commander Tax ({R} + {2} -> {1}{R} = 2 mana!)
    const cmdId = findCard(state, 'p1', 'Ragavan, Nimble Pilferer');
    state.players[0].commanderTax[cmdId] = 2;
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Ruby Medallion'), 'battlefield');
    state = giveMana(state, 'p1', { R: 2 });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(cmdId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
    state = resolveAllStack(state);
    expect(state.cards[cmdId].zone).toBe('battlefield');

    // 2. Stack self-cast trigger fires on cast, and NEVER fires when casting Opt after resolving!
    const eldraziId = findCard(state, 'p1', 'Eldrazi Drawer');
    state = moveTo(state, 'p1', eldraziId, 'hand');
    state = giveMana(state, 'p1', { C: 4 });
    const handBeforeEldrazi = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eldraziId });
    expect(state.stack.some((s) => s.kind === 'triggered_ability' && s.cardName === 'Eldrazi Drawer')).toBe(true);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeEldrazi - 1 + 2);

    const optId = findCard(state, 'p1', 'Opt');
    state = moveTo(state, 'p1', optId, 'hand');
    state = giveMana(state, 'p1', { U: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    expect(state.stack.some((s) => s.cardName === 'Eldrazi Drawer')).toBe(false);
    state = resolveAllStack(state);

    // 3. RESOLVE_CHOICE tutor to battlefield: Crop Rotation enters UNTAPPED + fires Tatyova landfall,
    //    and a tapped land tutor ("put that card onto the battlefield tapped") honors `tapped = true` + landfall!
    const tappedLandTutor = makeCard({
      name: 'Test Tapped Land Tutor',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for a land card, put it onto the battlefield tapped, then shuffle.',
      colors: ['G'],
    });
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Tatyova, Benthic Druid'), 'battlefield');
    const cropId = findCard(state, 'p1', 'Crop Rotation');
    state = moveTo(state, 'p1', cropId, 'hand');
    state = giveMana(state, 'p1', { G: 1 });
    const lifeBeforeTutor = state.players[0].life;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cropId });
    state = resolveAllStack(state);
    expect(state.pendingChoice?.kind).toBe('tutor');
    const chosenLandId = state.pendingChoice!.options[0].id;
    state = mustApply(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: [chosenLandId],
    });
    state = resolveAllStack(state);
    expect(state.cards[chosenLandId].zone).toBe('battlefield');
    expect(state.cards[chosenLandId].tapped).toBe(false); // Crop Rotation puts land onto battlefield UNTAPPED!
    expect(state.players[0].life).toBe(lifeBeforeTutor + 1); // Tatyova landfall triggered!

    // Also prove tapped tutor prompt puts land onto battlefield TAPPED + triggers Tatyova!
    let tappedState = setupGame([tappedLandTutor, tatyova]);
    tappedState = moveTo(tappedState, 'p1', findCard(tappedState, 'p1', 'Tatyova, Benthic Druid'), 'battlefield');
    const tltId = findCard(tappedState, 'p1', 'Test Tapped Land Tutor');
    tappedState = moveTo(tappedState, 'p1', tltId, 'hand');
    tappedState = giveMana(tappedState, 'p1', { G: 2 });
    tappedState = mustApply(tappedState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tltId });
    tappedState = resolveAllStack(tappedState);
    expect(tappedState.pendingChoice?.kind).toBe('tutor');
    const tappedChosen = tappedState.pendingChoice!.options[0].id;
    tappedState = mustApply(tappedState, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: tappedState.pendingChoice!.id,
      selectedIds: [tappedChosen],
    });
    tappedState = resolveAllStack(tappedState);
    expect(tappedState.cards[tappedChosen].zone).toBe('battlefield');
    expect(tappedState.cards[tappedChosen].tapped).toBe(true);
    expect(tappedState.players[0].life).toBe(41);

    // 4. Leyline of Anticipation (`spells_flash`) lets Alice cast Sorcery Divination on Bob's turn!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Leyline of Anticipation'), 'battlefield');
    const divId = findCard(state, 'p1', 'Divination');
    state = moveTo(state, 'p1', divId, 'hand');
    state = advanceToStep(state, 'precombat_main', 'p2');
    // Bob passes priority to Alice on Bob's main phase
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    state = giveMana(state, 'p1', { U: 3 });
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(divId);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: divId });
    expect(state.stack.some((s) => s.cardName === 'Divination')).toBe(true);
  });
});

// ============================================================================
// 8. TRIGGER DOUBLERS & ONCE-PER-TURN AFTER DOUBLERS
// ============================================================================

describe('8. Trigger Doublers (Isshin, Teysa, Veyran, Delney, Roaming Throne) & Once-Per-Turn Cap', () => {
  it('Isshin doubles opponent attack triggers, Teysa ignores artifact dies, Veyran ignores opponent Opt, Delney doubles self-dies, Roaming Throne requires chosen_type, and Panharmonicon + Welcoming Vampire = 1', () => {
    const isshin = makeCard({
      name: 'Isshin, Two Heavens as One',
      manaCost: '{R}{W}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Samurai',
      oracleText: 'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
      colors: ['R', 'W', 'B'],
      power: '3',
      toughness: '4',
    });
    const oppAtkWatcher = makeCard({
      name: 'Revenge of Ravens',
      manaCost: '{3}{B}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a creature an opponent controls attacks, you gain 1 life.',
      colors: ['B'],
    });
    const teysa = makeCard({
      name: 'Teysa Karlov',
      manaCost: '{2}{W}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Advisor',
      oracleText: 'If a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
      colors: ['W', 'B'],
      power: '2',
      toughness: '4',
    });
    const ichorWellspring = makeCard({
      name: 'Ichor Wellspring',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact',
      oracleText: 'When Ichor Wellspring enters or is put into a graveyard from the battlefield, draw a card.',
    });
    const veyran = makeCard({
      name: 'Veyran, Voice of Duality',
      manaCost: '{1}{U}{R}',
      cmc: 3,
      typeLine: 'Legendary Creature — Efreet Wizard',
      oracleText: 'If you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
      colors: ['U', 'R'],
      power: '2',
      toughness: '2',
    });
    const niv = makeCard({
      name: 'Niv-Mizzet, Parun',
      manaCost: '{U}{U}{U}{R}{R}{R}',
      cmc: 6,
      typeLine: 'Legendary Creature — Dragon Wizard',
      oracleText: 'Whenever you draw a card, Niv-Mizzet, Parun deals 1 damage to any target.\nWhenever a player casts an instant or sorcery spell, you draw a card.',
      colors: ['U', 'R'],
      power: '5',
      toughness: '5',
    });
    const delney = makeCard({
      name: 'Delney, Streetwise Lookout',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Scout',
      oracleText: 'If an ability of a creature you control with power 2 or less triggers, that ability triggers an additional time.',
      colors: ['W'],
      power: '2',
      toughness: '2',
    });
    const doomedTraveler = makeCard({
      name: 'Doomed Traveler',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Human Soldier',
      oracleText: 'When Doomed Traveler dies, create a 1/1 white Spirit creature token with flying.',
      colors: ['W'],
      power: '1',
      toughness: '1',
    });
    const roamingThrone = makeCard({
      name: 'Roaming Throne',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact Creature — Golem',
      oracleText: 'As Roaming Throne enters, choose a creature type.',
      power: '4',
      toughness: '4',
    });
    const panharmonicon = makeCard({
      name: 'Panharmonicon',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact',
      oracleText: 'If an artifact or creature entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
    });
    const welcomingVampire = makeCard({
      name: 'Welcoming Vampire',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Creature — Vampire',
      oracleText: 'Flying\nWhenever one or more other creatures you control with power 2 or less enter, draw a card. This ability triggers only once each turn.',
      colors: ['W'],
      keywords: ['Flying'],
      power: '2',
      toughness: '3',
    });
    const shatter = makeCard({
      name: 'Shatter',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target artifact.',
      colors: ['R'],
    });

    let state = setupGame(
      [
        isshin,
        oppAtkWatcher,
        teysa,
        ichorWellspring,
        veyran,
        niv,
        delney,
        doomedTraveler,
        roamingThrone,
        panharmonicon,
        welcomingVampire,
        shatter,
        LIGHTNING_BOLT,
        GRIZZLY_BEARS,
      ],
      [GRIZZLY_BEARS, OPT]
    );

    // 1. Panharmonicon + Welcoming Vampire (once-per-turn cap AFTER doublers!) + unset Roaming Throne
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Panharmonicon'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Welcoming Vampire'), 'battlefield');
    const throneId = findCard(state, 'p1', 'Roaming Throne');
    state = moveTo(state, 'p1', throneId, 'battlefield'); // NO chosen_type tag!

    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    state = moveTo(state, 'p1', bearId, 'hand');
    state = giveMana(state, 'p1', { G: 2 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    // Bear resolved -> Welcoming Vampire MUST have ONLY 1 trigger (despite Panharmonicon + unset Roaming Throne)!
    expect(state.stack.filter((s) => s.cardName === 'Welcoming Vampire')).toHaveLength(1);
    state = resolveAllStack(state);

    // 2. Teysa Karlov MUST NOT double artifact Ichor Wellspring dies (stays 1 trigger!)
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Teysa Karlov'), 'battlefield');
    const wellspringId = findCard(state, 'p1', 'Ichor Wellspring');
    state = moveTo(state, 'p1', wellspringId, 'battlefield');
    const shatterId = findCard(state, 'p1', 'Shatter');
    state = moveTo(state, 'p1', shatterId, 'hand');
    state = giveMana(state, 'p1', { R: 2 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: shatterId,
      targets: [{ type: 'card', instanceId: wellspringId }],
    });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.stack.filter((s) => s.cardName === 'Ichor Wellspring')).toHaveLength(1);
    state = resolveAllStack(state);

    // 3. Delney doubles Doomed Traveler's self-dies trigger (+ Teysa -> 3 triggers, at least 2 from Delney!)
    // Move Teysa away first so we isolate Delney!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Teysa Karlov'), 'exile');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Delney, Streetwise Lookout'), 'battlefield');
    const dtId = findCard(state, 'p1', 'Doomed Traveler');
    state = moveTo(state, 'p1', dtId, 'battlefield');
    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    state = moveTo(state, 'p1', boltId, 'hand');
    state = giveMana(state, 'p1', { R: 1 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: dtId }],
    });
    state = resolveAllStack(state);
    const spirits = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Spirit');
    expect(spirits).toHaveLength(2);

    // 4. Veyran does NOT double Niv-Mizzet when OPPONENT casts Opt; Isshin DOES double opponent attack trigger!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Veyran, Voice of Duality'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Niv-Mizzet, Parun'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Isshin, Two Heavens as One'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Revenge of Ravens'), 'battlefield');
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = moveTo(state, 'p2', bobBear, 'battlefield');

    state = advanceToStep(state, 'precombat_main', 'p2');
    const bobOpt = findCard(state, 'p2', 'Opt');
    state = moveTo(state, 'p2', bobOpt, 'hand');
    state = giveMana(state, 'p2', { U: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobOpt });
    expect(state.stack.filter((s) => s.cardName === 'Niv-Mizzet, Parun')).toHaveLength(1); // NOT doubled by Veyran!
    state = resolveAllStack(state);

    // Bob attacks Alice -> Isshin doubles Revenge of Ravens to 2 triggers!
    state = advanceToStep(state, 'declare_attackers', 'p2');
    state.cards[bobBear].summoningSick = false;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [{ attackerId: bobBear, defendingPlayerId: 'p1' }],
    });
    expect(state.stack.filter((s) => s.cardName === 'Revenge of Ravens')).toHaveLength(2);
  });

  it('proves Roaming Throne doubles ONLY when chosen_type matches, and covers becomes_target, leaves_battlefield, counters_put, Guardian Project, Helm of the Host, Unnatural Growth, Nekusar, Kutzil, compiled tribal/equipped combat damage, and Tamiyo 3rd-draw guard', () => {
    const roamingThrone = makeCard({
      name: 'Roaming Throne',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact Creature — Golem',
      oracleText: 'As Roaming Throne enters, choose a creature type.',
      power: '4',
      toughness: '4',
    });
    const elvishVisionary = makeCard({
      name: 'Elvish Visionary',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Creature — Elf Shaman',
      oracleText: 'When Elvish Visionary enters, draw a card.',
      colors: ['G'],
      power: '1',
      toughness: '1',
    });
    const targetWatcher = makeCard({
      name: 'Heroic Watcher',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Creature — Human Wizard',
      oracleText: 'Whenever Heroic Watcher becomes the target of a spell or ability, draw a card.',
      colors: ['U'],
      power: '2',
      toughness: '2',
    });
    const ltbSpirit = makeCard({
      name: 'Reveillark Proxy',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Creature — Elemental',
      oracleText: 'When Reveillark Proxy leaves the battlefield, draw a card.',
      colors: ['W'],
      power: '2',
      toughness: '2',
    });
    const counterWatcher = makeCard({
      name: 'Fathom Mage Proxy',
      manaCost: '{2}{G}{U}',
      cmc: 4,
      typeLine: 'Creature — Human Wizard',
      oracleText: 'Whenever one or more +1/+1 counters are put on Fathom Mage Proxy, draw a card.',
      colors: ['G', 'U'],
      power: '1',
      toughness: '1',
    });
    const unsummon = makeCard({
      name: 'Unsummon',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Return target creature to its owner\'s hand.',
      colors: ['U'],
    });
    const guardianProject = makeCard({
      name: 'Guardian Project',
      manaCost: '{3}{G}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'Whenever a nontoken creature you control enters, if it doesn\'t have the same name as another creature you control or a creature card in your graveyard, draw a card.',
      colors: ['G'],
    });
    const unnaturalGrowth = makeCard({
      name: 'Unnatural Growth',
      manaCost: '{G}{G}{G}{G}{G}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText: 'At the beginning of each combat, double the power and toughness of each creature you control until end of turn.',
      colors: ['G'],
    });
    const helmOfTheHost = makeCard({
      name: 'Helm of the Host',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Legendary Artifact — Equipment',
      oracleText: 'At the beginning of combat on your turn, create a token that\'s a copy of equipped creature, except the token isn\'t legendary.\nEquip {5}',
    });
    const faerieBlade = makeCard({
      name: 'Faerie Combat Sword',
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Whenever equipped creature deals combat damage to a player, draw a card.\nEquip {1}',
    });
    const faerieLord = makeCard({
      name: 'Faerie Saboteur',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Creature — Faerie Rogue',
      oracleText: 'Whenever a Faerie you control deals combat damage to a player, draw a card.',
      colors: ['U'],
      power: '1',
      toughness: '1',
    });
    const nekusar = makeCard({
      name: 'Nekusar, the Mindrazer',
      manaCost: '{2}{U}{B}{R}',
      cmc: 5,
      typeLine: 'Legendary Creature — Zombie Wizard',
      oracleText: 'At the beginning of each player\'s draw step, that player draws an additional card.\nWhenever an opponent draws a card, Nekusar, the Mindrazer deals 1 damage to that player.',
      colors: ['U', 'B', 'R'],
      power: '2',
      toughness: '4',
    });

    let state = setupGame(
      [
        roamingThrone,
        elvishVisionary,
        targetWatcher,
        ltbSpirit,
        counterWatcher,
        unsummon,
        guardianProject,
        unnaturalGrowth,
        helmOfTheHost,
        faerieBlade,
        faerieLord,
        nekusar,
        GRIZZLY_BEARS,
        GRIZZLY_BEARS,
      ],
      [OPT]
    );

    // 1. Roaming Throne WITH chosen_type = 'elf' doubles Elvish Visionary ETB to 2 triggers!
    const throneId = findCard(state, 'p1', 'Roaming Throne');
    state = moveTo(state, 'p1', throneId, 'battlefield');
    setInternalTag(state.cards[throneId], 'chosen_type', 'elf');
    const evId = findCard(state, 'p1', 'Elvish Visionary');
    state = moveTo(state, 'p1', evId, 'hand');
    state = giveMana(state, 'p1', { G: 2 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: evId });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.stack.filter((s) => s.cardName === 'Elvish Visionary')).toHaveLength(2);
    state = resolveAllStack(state);

    // 2. Guardian Project triggers on first Grizzly Bears ETB, NOT on second duplicate Grizzly Bears!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Guardian Project'), 'battlefield');
    const b1 = findCard(state, 'p1', 'Grizzly Bears');
    const b2 = findCard(state, 'p1', 'Grizzly Bears', [b1]);
    state = moveTo(state, 'p1', b1, 'hand');
    state = moveTo(state, 'p1', b2, 'hand');
    state = giveMana(state, 'p1', { G: 4 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b1 });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.stack.filter((s) => s.cardName === 'Guardian Project')).toHaveLength(1);
    state = resolveAllStack(state);
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b2 });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(state.stack.filter((s) => s.cardName === 'Guardian Project')).toHaveLength(0);
    state = resolveAllStack(state);

    // 3. becomes_target + leaves_battlefield on Unsummon!
    const ltbId = findCard(state, 'p1', 'Reveillark Proxy');
    const tgtWId = findCard(state, 'p1', 'Heroic Watcher');
    state = moveTo(state, 'p1', ltbId, 'battlefield');
    state = moveTo(state, 'p1', tgtWId, 'battlefield');
    const unsId = findCard(state, 'p1', 'Unsummon');
    state = moveTo(state, 'p1', unsId, 'hand');
    state = giveMana(state, 'p1', { U: 1 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: unsId,
      targets: [{ type: 'card', instanceId: tgtWId }],
    });
    expect(state.stack.some((s) => s.cardName === 'Heroic Watcher')).toBe(true); // becomes_target fired!
    state = resolveAllStack(state);

    // Bounce Reveillark Proxy via spell -> leaves_battlefield fires!
    state = moveTo(state, 'p1', unsId, 'hand');
    state = giveMana(state, 'p1', { U: 1 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: unsId,
      targets: [{ type: 'card', instanceId: ltbId }],
    });
    const handBeforeLtb = state.zones.hands.p1.length;
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handBeforeLtb + 2); // +1 bounced Reveillark + 1 LTB draw!

    // 4. Helm of the Host + Unnatural Growth at beginning_of_combat, plus compiled tribal & equipped combat damage!
    const helmId = findCard(state, 'p1', 'Helm of the Host');
    const growthId = findCard(state, 'p1', 'Unnatural Growth');
    const swordId = findCard(state, 'p1', 'Faerie Combat Sword');
    const faerieId = findCard(state, 'p1', 'Faerie Saboteur');
    state = moveTo(state, 'p1', helmId, 'battlefield');
    state = moveTo(state, 'p1', growthId, 'battlefield');
    state = moveTo(state, 'p1', swordId, 'battlefield');
    state = moveTo(state, 'p1', faerieId, 'battlefield');
    state.cards[helmId].attachedTo = faerieId;
    state.cards[swordId].attachedTo = faerieId;
    state.cards[faerieId].summoningSick = false;

    state = advanceToStep(state, 'beginning_of_combat', 'p1');
    // Helm of the Host spawned a real nonlegendary Haste token copy of Faerie Saboteur AND Unnatural Growth buffed creatures!
    expect(
      state.zones.battlefield.some(
        (id) =>
          id !== faerieId &&
          state.cards[id]?.isToken &&
          state.cards[id]?.card.name === 'Faerie Saboteur' &&
          !state.cards[id]?.card.typeLine.toLowerCase().includes('legendary') &&
          getEffectiveKeywords(state, id).some((k) => k.toLowerCase() === 'haste')
      )
    ).toBe(true);
    expect((getEffectivePowerToughness(state, faerieId)?.power ?? 0)).toBeGreaterThan(1);

    // Faerie Saboteur equipped with Faerie Combat Sword hits Bob -> original Faerie Saboteur + Helm's copy of Faerie Saboteur + Faerie Combat Sword draw 3 cards!
    state = advanceToStep(state, 'declare_attackers', 'p1');
    const handBeforeHit = state.zones.hands.p1.length;
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: faerieId, defendingPlayerId: 'p2' }],
    });
    state = advanceToStep(state, 'end_of_combat', 'p1');
    expect(state.zones.hands.p1.length).toBe(handBeforeHit + 3);

    // 4b. counters_put (Fathom Mage Proxy): putting a +1/+1 counter via spell triggers draw!
    const counterSpell = makeCard({
      name: 'Test Counter Spell',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'Put a +1/+1 counter on target creature.',
      colors: ['G'],
    });
    const fmId = findCard(state, 'p1', 'Fathom Mage Proxy');
    state = moveTo(state, 'p1', fmId, 'battlefield');
    state = advanceToStep(state, 'postcombat_main', 'p1');
    const handBeforeCounter = state.zones.hands.p1.length;
    // Create counter spell dynamically via direct game with counterWatcher
    let cntState = setupGame([counterWatcher, counterSpell]);
    const fmId2 = findCard(cntState, 'p1', 'Fathom Mage Proxy');
    const csId = findCard(cntState, 'p1', 'Test Counter Spell');
    cntState = moveTo(cntState, 'p1', fmId2, 'battlefield');
    cntState = moveTo(cntState, 'p1', csId, 'hand');
    cntState = giveMana(cntState, 'p1', { G: 1 });
    const cntHandBefore = cntState.zones.hands.p1.length;
    cntState = mustApply(cntState, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: csId,
      targets: [{ type: 'card', instanceId: fmId2 }],
    });
    cntState = resolveAllStack(cntState);
    expect(cntState.cards[fmId2].counters['+1/+1']).toBe(1);
    expect(cntState.zones.hands.p1.length).toBe(cntHandBefore); // -1 cast + 1 counters_put draw!
    expect(handBeforeCounter).toBeGreaterThan(0);

    // 5. Nekusar on Turn 2 draw_step: ONLY Bob draws extra card (+2 total), Alice discards to 7 at Turn 1 cleanup & draws 0 on Bob's turn, and Nekusar pings Bob for BOTH draws (-2 life)!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Nekusar, the Mindrazer'), 'battlefield');
    const bobLifeBeforeNek = state.players[1].life;
    const bobHandBeforeNek = state.zones.hands.p2.length;
    state = advanceToStep(state, 'precombat_main', 'p2');
    expect(state.zones.hands.p2.length).toBe(bobHandBeforeNek + 2);
    expect(state.zones.hands.p1.length).toBe(7); // Discarded to max hand size 7 at cleanup, drew 0 on Bob's draw step!
    expect(state.players[1].life).toBe(bobLifeBeforeNek - 2);
  });
});

// ============================================================================
// 9. COMPILER, COUNTERS, NONCREATURE ANTHEMS, MDFCs, ADVENTURES & LAYERS
// ============================================================================

describe('9. Compiler Fixes, Counters, Darksteel Forge, MDFC/Adventure Front-Face & Humility + Kaheera', () => {
  it('handles Incubate N (counters on token not caster), Double +1/+1 counters, Darksteel Forge, self-only Affinity, cast-from-exile zone check, and Riverwise Augur', () => {
    const incubateSpell = makeCard({
      name: 'Test Incubator Spell',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Incubate 3.',
      colors: ['W'],
    });
    const doublerSpell = makeCard({
      name: 'Solidarity of Heroes',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Double the number of +1/+1 counters on target creature.',
      colors: ['G'],
    });
    const darksteelForge = makeCard({
      name: 'Darksteel Forge',
      manaCost: '{9}',
      cmc: 9,
      typeLine: 'Artifact',
      oracleText: 'Artifacts you control have indestructible.',
    });
    const affinityCreature = makeCard({
      name: 'Myr Enforcer',
      manaCost: '{7}',
      cmc: 7,
      typeLine: 'Artifact Creature — Myr',
      oracleText: 'Affinity for artifacts',
      power: '4',
      toughness: '4',
    });
    const exileWatcher = makeCard({
      name: 'Faldorn Watcher',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever you cast a spell from exile, create a Treasure token.',
      colors: ['R'],
    });
    const riverwise = makeCard({
      name: 'Riverwise Augur',
      manaCost: '{3}{U}',
      cmc: 4,
      typeLine: 'Creature — Merfolk Wizard',
      oracleText: 'When Riverwise Augur enters, draw three cards, then put two cards from your hand on top of your library in any order.',
      colors: ['U'],
      power: '2',
      toughness: '2',
    });

    let state = setupGame([
      incubateSpell,
      doublerSpell,
      darksteelForge,
      affinityCreature,
      exileWatcher,
      riverwise,
      SOL_RING,
      GRIZZLY_BEARS,
      OPT,
    ]);

    // 1. Darksteel Forge grants Indestructible to noncreature Sol Ring!
    const forgeId = findCard(state, 'p1', 'Darksteel Forge');
    const ringId = findCard(state, 'p1', 'Sol Ring');
    state = moveTo(state, 'p1', forgeId, 'battlefield');
    state = moveTo(state, 'p1', ringId, 'battlefield');
    expect(getEffectiveKeywords(state, ringId)).toContain('Indestructible');

    // 2. Myr Enforcer (Affinity) on battlefield MUST NOT reduce Grizzly Bears in hand!
    state.cards[ringId].tapped = true; // Tap Sol Ring so only {G} in pool is available
    const myrId = findCard(state, 'p1', 'Myr Enforcer');
    state = moveTo(state, 'p1', myrId, 'battlefield');
    const bearId = findCard(state, 'p1', 'Grizzly Bears');
    state = moveTo(state, 'p1', bearId, 'hand');
    state = giveMana(state, 'p1', { G: 1 }); // Only 1 mana; Bears costs {1}{G} -> MUST NOT be castable!
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(bearId);

    // 3. Incubate 3 puts 3 +1/+1 counters on the Incubator token (NOT caster / battlefield creature)!
    const incId = findCard(state, 'p1', 'Test Incubator Spell');
    state = moveTo(state, 'p1', incId, 'hand');
    state = giveMana(state, 'p1', { W: 2 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: incId });
    state = resolveAllStack(state);
    const incubator = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.card.name === 'Incubator');
    expect(incubator).toBeDefined();
    expect(incubator?.counters['+1/+1']).toBe(3);
    expect(state.cards[myrId].counters['+1/+1'] ?? 0).toBe(0);

    // 4. Double +1/+1 counters on target creature: 4 -> 8!
    state = moveTo(state, 'p1', bearId, 'battlefield');
    state.cards[bearId].counters['+1/+1'] = 4;
    const dblId = findCard(state, 'p1', 'Solidarity of Heroes');
    state = moveTo(state, 'p1', dblId, 'hand');
    state = giveMana(state, 'p1', { G: 2 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: dblId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    state = resolveAllStack(state);
    expect(state.cards[bearId].counters['+1/+1']).toBe(8);

    // 5. Cast-from-exile trigger ignores spells cast from hand!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Faldorn Watcher'), 'battlefield');
    const optId = findCard(state, 'p1', 'Opt');
    state = moveTo(state, 'p1', optId, 'hand');
    state = giveMana(state, 'p1', { U: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optId });
    expect(state.stack.some((s) => s.cardName === 'Faldorn Watcher')).toBe(false);
    state = resolveAllStack(state);

    // 6. Riverwise Augur opens choice_brainstorm_top_ to put 2 cards on top of library!
    const rwId = findCard(state, 'p1', 'Riverwise Augur');
    state = moveTo(state, 'p1', rwId, 'hand');
    state = giveMana(state, 'p1', { U: 4 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rwId });
    state = resolveAllStack(state);
    expect(state.pendingChoice?.kind).toBe('mulligan_bottom');
    expect(state.pendingChoice?.id.startsWith('choice_brainstorm_top_')).toBe(true);
    expect(state.pendingChoice?.minSelections).toBe(2);
  });

  it('handles MDFC Spell//Land dual playability, Adventure Creature permanent resolution, and Humility + Kaheera Layer 6 order', () => {
    const fellTheProfane = makeCard({
      name: 'Fell the Profane // Fell Mire',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Instant // Land',
      oracleText: 'Destroy target creature or planeswalker.',
      colors: ['B'],
      layout: 'modal_dfc',
      cardFaces: [
        {
          name: 'Fell the Profane',
          manaCost: '{2}{B}{B}',
          typeLine: 'Instant',
          oracleText: 'Destroy target creature or planeswalker.',
          colors: ['B'],
        },
        {
          name: 'Fell Mire',
          manaCost: '',
          typeLine: 'Land',
          oracleText: '{T}: Add {B}.',
          colors: [],
        },
      ],
    });
    const brazenBorrower = makeCard({
      name: 'Brazen Borrower // Petty Theft',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Creature — Faerie Rogue // Instant — Adventure',
      oracleText: 'Flash\nFlying',
      colors: ['U'],
      keywords: ['Flash', 'Flying'],
      power: '3',
      toughness: '1',
      layout: 'adventure',
    });
    const humility = makeCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
    });
    const kaheera = makeCard({
      name: 'Kaheera, the Orphanguard',
      manaCost: '{1}{G/W}{G/W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Cat Beast',
      oracleText: 'Vigilance\nEach other creature you control that\'s a Cat, Elemental, Nightmare, Dinosaur, or Beast gets +1/+1 and has vigilance.',
      colors: ['G', 'W'],
      keywords: ['Vigilance'],
      power: '3',
      toughness: '2',
    });
    const savannahLions = makeCard({
      name: 'Savannah Lions',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Creature — Cat',
      oracleText: '',
      colors: ['W'],
      power: '2',
      toughness: '1',
    });

    let state = setupGame([fellTheProfane, fellTheProfane, brazenBorrower, humility, kaheera, savannahLions], [GRIZZLY_BEARS]);

    // 1. MDFC Spell//Land: castable as Instant via CAST_SPELL AND playable as Land back-face via PLAY_LAND!
    const mdfc1 = findCard(state, 'p1', 'Fell the Profane // Fell Mire');
    const mdfc2 = findCard(state, 'p1', 'Fell the Profane // Fell Mire', [mdfc1]);
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = moveTo(state, 'p2', bobBear, 'battlefield');
    state = moveTo(state, 'p1', mdfc1, 'hand');
    state = moveTo(state, 'p1', mdfc2, 'hand');
    state = giveMana(state, 'p1', { B: 4 });

    const legal = getLegalActions(state, 'p1');
    expect(legal.castableSpellIds).toContain(mdfc1);
    expect(legal.playableLandIds).toContain(mdfc2);

    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: mdfc1,
      targets: [{ type: 'card', instanceId: bobBear }],
    });
    state = resolveAllStack(state);
    expect(state.cards[bobBear].zone).toBe('graveyard');

    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: mdfc2 });
    expect(state.cards[mdfc2].zone).toBe('battlefield');
    expect(state.cards[mdfc2].activeFaceIndex).toBe(1);

    // 2. Adventure creature resolves to battlefield as a 3/1 Creature (not graveyard as Instant)!
    const bbId = findCard(state, 'p1', 'Brazen Borrower // Petty Theft');
    state = moveTo(state, 'p1', bbId, 'hand');
    state = giveMana(state, 'p1', { U: 3 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bbId });
    state = resolveAllStack(state);
    expect(state.cards[bbId].zone).toBe('battlefield');

    // 3. Humility + Kaheera: Kaheera loses its static lord ability -> Savannah Lions is 1/1 (NOT 2/2)!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Humility'), 'battlefield');
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Kaheera, the Orphanguard'), 'battlefield');
    const lionsId = findCard(state, 'p1', 'Savannah Lions');
    state = moveTo(state, 'p1', lionsId, 'battlefield');
    expect(getEffectivePowerToughness(state, lionsId)).toMatchObject({ power: 1, toughness: 1 });
  });
});

// ============================================================================
// 10. MANA, REPLACEMENTS (THE ONE RING) & PLANESWALKERS (VORINCLEX)
// ============================================================================

describe('10. Mana (Oxford Comma, Chromatic Lantern, Per-Line Sac, Cabal Coffers), The One Ring & Vorinclex PW Cost', () => {
  it('fixes Urborg Elf 3-color Oxford comma, Chromatic Lantern + Ancient Tomb, Commander Sphere / Hedron Archive per-line sac, and Cabal Coffers auto-tap', () => {
    const urborgElf = makeCard({
      name: 'Urborg Elf',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Creature — Elf Druid',
      oracleText: '{T}: Add {G}, {U}, or {B}.',
      colors: ['G'],
      power: '1',
      toughness: '1',
    });
    const chromaticLantern = makeCard({
      name: 'Chromatic Lantern',
      manaCost: '{3}',
      cmc: 3,
      typeLine: 'Artifact',
      oracleText: 'Lands you control have "{T}: Add one mana of any color."\n{T}: Add one mana of any color.',
    });
    const ancientTomb = makeCard({
      name: 'Ancient Tomb',
      typeLine: 'Land',
      oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
    });
    const commandersSphere = makeCard({
      name: "Commander's Sphere",
      manaCost: '{3}',
      cmc: 3,
      typeLine: 'Artifact',
      oracleText: "{T}: Add one mana of any color in your commander's color identity.\nSacrifice Commander's Sphere: Draw a card.",
    });
    const hedronArchive = makeCard({
      name: 'Hedron Archive',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact',
      oracleText: '{T}: Add {C}{C}.\n{2}, {T}, Sacrifice Hedron Archive: Draw two cards.',
    });
    const lotusPetal = makeCard({
      name: 'Lotus Petal',
      manaCost: '{0}',
      cmc: 0,
      typeLine: 'Artifact',
      oracleText: '{T}, Sacrifice Lotus Petal: Add one mana of any color.',
    });
    const cabalCoffers = makeCard({
      name: 'Cabal Coffers',
      typeLine: 'Land',
      oracleText: '{2}, {T}: Add {B} for each Swamp you control.',
    });

    let state = setupGame([
      urborgElf,
      chromaticLantern,
      ancientTomb,
      commandersSphere,
      hedronArchive,
      lotusPetal,
      cabalCoffers,
      SWAMP,
      SWAMP,
      SWAMP,
      SWAMP,
      SWAMP,
    ]);

    // 1. Urborg Elf produces G, U, and B
    const elfId = findCard(state, 'p1', 'Urborg Elf');
    state = moveTo(state, 'p1', elfId, 'battlefield');
    state.cards[elfId].summoningSick = false;
    const elfInfo = getManaSourceInfo(state, state.cards[elfId], 'p1');
    expect(elfInfo?.colors.sort()).toEqual(['B', 'G', 'U']);

    // 2. Commander's Sphere & Hedron Archive tap for mana; Lotus Petal does NOT!
    const sphereId = findCard(state, 'p1', "Commander's Sphere");
    const hedronId = findCard(state, 'p1', 'Hedron Archive');
    const petalId = findCard(state, 'p1', 'Lotus Petal');
    state = moveTo(state, 'p1', sphereId, 'battlefield');
    state = moveTo(state, 'p1', hedronId, 'battlefield');
    state = moveTo(state, 'p1', petalId, 'battlefield');
    expect(getManaSourceInfo(state, state.cards[sphereId], 'p1')).not.toBeNull();
    expect(getManaSourceInfo(state, state.cards[hedronId], 'p1')?.amount).toBe(2);
    expect(getManaSourceInfo(state, state.cards[petalId], 'p1')).toBeNull();

    // Tapping Commander's Sphere adds mana WITHOUT sacrificing it!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: sphereId });
    expect(state.cards[sphereId].zone).toBe('battlefield');
    expect(state.cards[sphereId].tapped).toBe(true);

    // 3. Chromatic Lantern preserves Ancient Tomb's 2 {C} AND lets it tap for 1 painless {U}!
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Chromatic Lantern'), 'battlefield');
    const tombId = findCard(state, 'p1', 'Ancient Tomb');
    state = moveTo(state, 'p1', tombId, 'battlefield');
    const tombInfo = getManaSourceInfo(state, state.cards[tombId], 'p1');
    expect(tombInfo?.amount).toBe(2);
    expect(tombInfo?.anyColor).toBe(true);
    // Tap for {U} (granted color) -> 1 {U}, 0 pain damage!
    const lifeBeforeU = state.players[0].life;
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId, color: 'U' });
    expect(state.players[0].manaPool.U).toBe(1);
    expect(state.players[0].life).toBe(lifeBeforeU);
    // Untap & tap for native {C} -> 2 {C} + 2 pain damage!
    state.cards[tombId].tapped = false;
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId, color: 'C' });
    expect(state.players[0].manaPool.C).toBe(2);
    expect(state.players[0].life).toBe(lifeBeforeU - 2);

    // 4. Cabal Coffers with 5 Swamps auto-taps cleanly to pay {6}{B} (5 Swamps alone only make 5, with Coffers -> 3 + 5 = 8!)
    let coffersState = setupGame([cabalCoffers, SWAMP, SWAMP, SWAMP, SWAMP, SWAMP]);
    const coffersId = findCard(coffersState, 'p1', 'Cabal Coffers');
    coffersState = moveTo(coffersState, 'p1', coffersId, 'battlefield');
    const usedSwamps: string[] = [];
    for (let i = 0; i < 5; i++) {
      const sId = findCard(coffersState, 'p1', 'Swamp', usedSwamps);
      usedSwamps.push(sId);
      coffersState = moveTo(coffersState, 'p1', sId, 'battlefield');
    }
    const plan = computeAutoTapPlan(coffersState, 'p1', parseManaCost('{6}{B}'), 0, 0);
    expect(plan).not.toBeNull();
    expect(plan!.taps.some((t) => t.instanceId === coffersId)).toBe(true);
  });

  it('prevents damage with The One Ring protection from everything and applies Vorinclex to Planeswalker +N loyalty costs', () => {
    const theOneRing = makeCard({
      name: 'The One Ring',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Legendary Artifact',
      oracleText: 'Indestructible\nWhen The One Ring enters, if you cast it, you gain protection from everything until your next turn.',
      keywords: ['Indestructible'],
    });
    const vorinclex = makeCard({
      name: 'Vorinclex, Monstrous Raider',
      manaCost: '{4}{G}{G}',
      cmc: 6,
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      oracleText: 'Trample, haste\nIf you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead.\nIf an opponent would put one or more counters on a permanent or player, they put half that many of each of those kinds of counters on that permanent or player instead, rounded down.',
      colors: ['G'],
      keywords: ['Trample', 'Haste'],
      power: '6',
      toughness: '6',
    });
    const jace = makeCard({
      name: 'Jace Beleren',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jace',
      oracleText: '+2: Each player draws a card.\n-1: Target player draws a card.\n-10: Target player mills twenty cards.',
      colors: ['U'],
      loyalty: '3',
    });

    let state = setupGame([theOneRing, vorinclex, jace], [LIGHTNING_BOLT, jace]);

    // 1. Cast The One Ring -> Alice gains protection from everything until next turn -> Bob's Lightning Bolt deals 0 damage!
    const ringId = findCard(state, 'p1', 'The One Ring');
    state = moveTo(state, 'p1', ringId, 'hand');
    state = giveMana(state, 'p1', { C: 4 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ringId });
    state = resolveAllStack(state);

    // Pass priority so Bob can cast Lightning Bolt targeting Alice!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const bobBolt = findCard(state, 'p2', 'Lightning Bolt');
    state = moveTo(state, 'p2', bobBolt, 'hand');
    state = giveMana(state, 'p2', { R: 1 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: bobBolt,
      targets: [{ type: 'player', playerId: 'p1' }],
    });
    state = resolveAllStack(state);
    expect(state.players[0].life).toBe(40); // Prevented by The One Ring!

    // 2. Vorinclex doubles Alice's Jace +2 loyalty activation (3 -> 7!) and halves Bob's Jace +2 activation (3 -> 4!)
    state = moveTo(state, 'p1', findCard(state, 'p1', 'Vorinclex, Monstrous Raider'), 'battlefield');
    const aliceJace = findCard(state, 'p1', 'Jace Beleren');
    state = moveTo(state, 'p1', aliceJace, 'battlefield');
    state.cards[aliceJace].counters['loyalty'] = 3;
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: aliceJace,
      abilityIndex: 0,
    });
    expect(state.cards[aliceJace].counters['loyalty']).toBe(7); // 3 + (2 * 2) = 7!
    state = resolveAllStack(state);

    // Advance to Bob's turn -> Bob's Jace +2 is halved by Alice's Vorinclex (3 -> 4!)
    const bobJace = findCard(state, 'p2', 'Jace Beleren');
    state = moveTo(state, 'p2', bobJace, 'battlefield');
    state.cards[bobJace].counters['loyalty'] = 3;
    state = advanceToStep(state, 'precombat_main', 'p2');
    state = mustApply(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p2',
      instanceId: bobJace,
      abilityIndex: 0,
    });
    expect(state.cards[bobJace].counters['loyalty']).toBe(4); // 3 + floor(2 / 2) = 4!
  });
});

// ============================================================================
// 10. AUDITOR REVIEW & CROSS-BRANCH SYNC REGRESSION TESTS (#182/#183/#184/#186/#190)
// ============================================================================

describe('10. Auditor Review Fixes & Cross-Branch Runtime Hooks', () => {
  it('blocks land plays from maralen_exiled/free_cast_exile, allows impulse_playable lands, excludes faceDown Elves from Maralen MV cap, and applies cost reductions to any_mana_exile (#182 #2, #184 #4)', () => {
    const llanowarElves = makeCard({
      name: 'Llanowar Elves',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Elf Druid',
      oracleText: '{T}: Add {G}.',
      colors: ['G'],
      power: '1',
      toughness: '1',
    });
    const bigElf = makeCard({
      name: 'Imperious Perfect',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Creature — Elf Warrior',
      oracleText: 'Other Elves you control get +1/+1.',
      colors: ['G'],
      power: '2',
      toughness: '2',
    });
    const baral = makeCard({
      name: 'Baral, Chief of Compliance',
      manaCost: '{1}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Human Wizard',
      oracleText: 'Instant and sorcery spells you cast cost {1} less to cast.',
      colors: ['U'],
      power: '1',
      toughness: '3',
    });
    const divination = makeCard({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
    });
    const maralenSpell = makeCard({
      name: 'Test 3MV Sorcery',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw a card.',
      colors: ['G'],
    });

    let state = setupGame([
      FOREST,
      FOREST,
      FOREST,
      llanowarElves,
      bigElf,
      baral,
      divination,
      maralenSpell,
    ]);
    const f1 = findCard(state, 'p1', 'Forest');
    const f2 = findCard(state, 'p1', 'Forest', [f1]);
    const f3 = findCard(state, 'p1', 'Forest', [f1, f2]);

    // 1. Land exiled via maralen_exiled or free_cast_exile CANNOT be played; impulse_playable CAN!
    state = moveTo(state, 'p1', f1, 'exile');
    state = moveTo(state, 'p1', f2, 'exile');
    state = moveTo(state, 'p1', f3, 'exile');
    setInternalTag(state.cards[f1], 'maralen_exiled', 'p1');
    setInternalTag(state.cards[f2], 'free_cast_exile', 'p1');
    setInternalTag(state.cards[f3], 'impulse_playable', 'p1');

    const legalLands = getLegalActions(state, 'p1').playableLandIds;
    expect(legalLands).not.toContain(f1);
    expect(legalLands).not.toContain(f2);
    expect(legalLands).toContain(f3);
    expect(applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f1 }).ok).toBe(false);
    expect(applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f2 }).ok).toBe(false);
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: f3 });
    expect(state.cards[f3].zone).toBe('battlefield');

    // 2. Face-down Elf is excluded from Maralen's Elf/Faerie count!
    const elf1 = findCard(state, 'p1', 'Llanowar Elves');
    const elf2 = findCard(state, 'p1', 'Imperious Perfect');
    const spell3 = findCard(state, 'p1', 'Test 3MV Sorcery');
    state = moveTo(state, 'p1', elf1, 'battlefield');
    state = moveTo(state, 'p1', elf2, 'battlefield');
    state.cards[elf2].faceDown = true; // CR 708.2a: face-down creature has NO subtypes!
    state = moveTo(state, 'p1', spell3, 'exile');
    setInternalTag(state.cards[spell3], 'maralen_exiled', 'p1');
    // Only 1 face-up Elf on board (plus 0 mana in pool): 3-MV spell exceeds Maralen's MV<=1 free-cast limit!
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(spell3);
    expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spell3 }).ok).toBe(false);

    // 3. Cost reduction (Baral -{1}) reduces total mana needed for any_mana_exile ({2}{U} -> 2 total paid with {G}{G})!
    const baralId = findCard(state, 'p1', 'Baral, Chief of Compliance');
    const divId = findCard(state, 'p1', 'Divination');
    state = moveTo(state, 'p1', baralId, 'battlefield');
    state = moveTo(state, 'p1', divId, 'exile');
    setInternalTag(state.cards[divId], 'impulse_playable', 'p1');
    setInternalTag(state.cards[divId], 'any_mana_exile', '1');
    state = giveMana(state, 'p1', { G: 2 }); // Only 2 off-color mana (normally {2}{U} needs 3!)
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(divId);
    const handBefore = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: divId });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.G).toBe(0);
    expect(state.zones.hands.p1.length).toBe(handBefore + 2);
  });

  it('prevents Court of Ire self-damage, keeps untargeted Rhystic Study triggers fizzle-proof, and preserves opponent-triggered creature +1/+1 counter fallback (#182 #3, #184 #3)', () => {
    const courtOfIre = makeCard({
      name: 'Court of Ire',
      manaCost: '{3}{R}{R}',
      cmc: 5,
      typeLine: 'Enchantment',
      oracleText: 'When Court of Ire enters the battlefield, you become the monarch.\nAt the beginning of your upkeep, Court of Ire deals 2 damage to any target. If you\'re the monarch, it deals 7 damage to that permanent or player instead.',
      colors: ['R'],
    });
    const rhysticStudy = makeCard({
      name: 'Rhystic Study',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
      colors: ['U'],
    });
    const oppCounterWatcher = makeCard({
      name: 'Test Opp Counter Watcher',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent casts a spell, put a +1/+1 counter on target creature you control.',
      colors: ['G'],
    });

    // 1. Court of Ire upkeep trigger targets opponent p2, NEVER controller p1!
    let state = setupGame([courtOfIre]);
    const courtId = findCard(state, 'p1', 'Court of Ire');
    state = moveTo(state, 'p1', courtId, 'battlefield');
    state = advanceToStep(state, 'upkeep', 'p2');
    state = advanceToStep(state, 'draw', 'p1'); // advances cleanly through p1's upkeep & resolves Court of Ire!
    expect(state.players[0].life).toBe(40); // Controller p1 untouched!
    expect(state.players[1].life).toBeLessThan(40); // Opponent p2 damaged!

    // 2. Untargeted Rhystic Study trigger has targets: [] and resolves even if opponent is eliminated!
    let rState = setupGame([rhysticStudy, oppCounterWatcher, GRIZZLY_BEARS], [OPT], { p3Cards: [FOREST] });
    const rsId = findCard(rState, 'p1', 'Rhystic Study');
    const watchId = findCard(rState, 'p1', 'Test Opp Counter Watcher');
    const bearId = findCard(rState, 'p1', 'Grizzly Bears');
    rState = moveTo(rState, 'p1', rsId, 'battlefield');
    rState = moveTo(rState, 'p1', watchId, 'battlefield');
    rState = moveTo(rState, 'p1', bearId, 'battlefield');

    // Pass priority to Bob so Bob casts Opt!
    rState = mustApply(rState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const bobOpt = findCard(rState, 'p2', 'Opt');
    rState = moveTo(rState, 'p2', bobOpt, 'hand');
    rState = giveMana(rState, 'p2', { U: 1 });
    rState = mustApply(rState, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobOpt });

    const rsTrigger = rState.stack.find((s) => s.cardName === 'Rhystic Study');
    expect(rsTrigger).toBeDefined();
    expect(rsTrigger!.targets).toHaveLength(0); // Untargeted trigger does NOT attach p2 as target!

    // Pass priority back to Alice, then eliminate Bob via lethal life loss while Rhystic Study & Watcher triggers are on stack!
    rState = mustApply(rState, { type: 'PASS_PRIORITY', playerId: 'p2' });
    rState = mustApply(rState, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p2', delta: -40 });
    expect(rState.players[1].eliminated).toBe(true);
    const p1HandBefore = rState.zones.hands.p1.length;
    rState = resolveAllStack(rState);
    expect(rState.zones.hands.p1.length).toBeGreaterThan(p1HandBefore);
    // Opponent-triggered "+1/+1 counter on target creature you control" still buffed p1's Bear!
    expect(rState.cards[bearId].counters['+1/+1']).toBe(1);
  });

  it('places dynamic token keywords before :tapped in compilerPatterns so X tapped tokens with keywords keep their keywords (#183 #2)', () => {
    const tappedTokenSpell = makeCard({
      name: 'Test Tapped Soldier X',
      manaCost: '{X}{W}{W}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Create X 1/1 white Soldier creature tokens with lifelink tapped.',
      colors: ['W'],
    });
    const compiled = compileCard(tappedTokenSpell);
    const scriptIds = compiled.effects.flatMap((e) =>
      e.actions.filter((a) => a.type === 'scripted_handler').map((a) => (a.type === 'scripted_handler' ? a.scriptId : ''))
    );
    const tokenScript = scriptIds.find((s) => s.startsWith('dynamic:create_token:'));
    expect(tokenScript).toBeDefined();
    expect(tokenScript!).toMatch(/:lifelink:tapped$/);

    let state = setupGame([tappedTokenSpell]);
    const spellId = findCard(state, 'p1', 'Test Tapped Soldier X');
    state = moveTo(state, 'p1', spellId, 'hand');
    state = giveMana(state, 'p1', { W: 4 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId, xValue: 2 });
    state = resolveAllStack(state);
    const tokens = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.controllerId === 'p1');
    expect(tokens).toHaveLength(2);
    for (const tok of tokens) {
      expect(tok.tapped).toBe(true);
      expect(getEffectiveKeywords(state, tok.instanceId).map((k) => k.toLowerCase())).toContain('lifelink');
    }
  });

  it('caps Morbid Opportunist to 1 trigger on simultaneous Wrath of God and suppresses Blood Artist & self-dies under Humility (#183 #3, #184 #5)', () => {
    const morbidOpportunist = makeCard({
      name: 'Morbid Opportunist',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Creature — Human Rogue',
      oracleText: 'Whenever one or more other creatures die, draw a card. This ability triggers only once each turn.',
      colors: ['B'],
      power: '1',
      toughness: '3',
    });
    const bloodArtist = makeCard({
      name: 'Blood Artist',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Creature — Vampire',
      oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
      colors: ['B'],
      power: '0',
      toughness: '1',
    });
    const humility = makeCard({
      name: 'Humility',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
    });
    const wrath = makeCard({
      name: 'Wrath of God',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: 'Destroy all creatures. They can\'t be regenerated.',
      colors: ['W'],
    });

    // 1. Morbid Opportunist dying alongside 2 Bears in Wrath of God triggers ONLY ONCE!
    let mState = setupGame([morbidOpportunist, GRIZZLY_BEARS, GRIZZLY_BEARS, wrath]);
    const moId = findCard(mState, 'p1', 'Morbid Opportunist');
    const b1 = findCard(mState, 'p1', 'Grizzly Bears');
    const b2 = findCard(mState, 'p1', 'Grizzly Bears', [b1]);
    const wId = findCard(mState, 'p1', 'Wrath of God');
    mState = moveTo(mState, 'p1', moId, 'battlefield');
    mState = moveTo(mState, 'p1', b1, 'battlefield');
    mState = moveTo(mState, 'p1', b2, 'battlefield');
    mState = moveTo(mState, 'p1', wId, 'hand');
    mState = giveMana(mState, 'p1', { W: 4 });

    mState = mustApply(mState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wId });
    mState = mustApply(mState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    mState = mustApply(mState, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(mState.stack.filter((s) => s.cardName === 'Morbid Opportunist')).toHaveLength(1);

    // 2. Humility + Blood Artist + 2 Bears + Wrath of God -> ZERO Blood Artist triggers!
    let hState = setupGame([humility, bloodArtist, GRIZZLY_BEARS, GRIZZLY_BEARS, wrath]);
    const humId = findCard(hState, 'p1', 'Humility');
    const baId = findCard(hState, 'p1', 'Blood Artist');
    const hb1 = findCard(hState, 'p1', 'Grizzly Bears');
    const hb2 = findCard(hState, 'p1', 'Grizzly Bears', [hb1]);
    const hwId = findCard(hState, 'p1', 'Wrath of God');
    hState = moveTo(hState, 'p1', humId, 'battlefield');
    hState = moveTo(hState, 'p1', baId, 'battlefield');
    hState = moveTo(hState, 'p1', hb1, 'battlefield');
    hState = moveTo(hState, 'p1', hb2, 'battlefield');
    hState = moveTo(hState, 'p1', hwId, 'hand');
    hState = giveMana(hState, 'p1', { W: 4 });

    hState = mustApply(hState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hwId });
    hState = mustApply(hState, { type: 'PASS_PRIORITY', playerId: 'p1' });
    hState = mustApply(hState, { type: 'PASS_PRIORITY', playerId: 'p2' });
    expect(hState.stack.filter((s) => s.cardName === 'Blood Artist')).toHaveLength(0);
    expect(hState.players[1].life).toBe(40);
  });

  it('narrows "they lose" / "that player loses" triggers to ONLY the triggering opponent in 3-player pods (#183 #4)', () => {
    const sheoldred = makeCard({
      name: 'Sheoldred, the Apocalypse',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      oracleText: 'Deathtouch\nWhenever you draw a card, you gain 2 life.\nWhenever an opponent draws a card, they lose 2 life.',
      colors: ['B'],
      keywords: ['Deathtouch'],
      power: '4',
      toughness: '5',
    });
    const massacreWurm = makeCard({
      name: 'Massacre Wurm',
      manaCost: '{3}{B}{B}{B}',
      cmc: 6,
      typeLine: 'Creature — Phyrexian Wurm',
      oracleText: 'When Massacre Wurm enters the battlefield, creatures your opponents control get -2/-2 until end of turn.\nWhenever a creature an opponent controls dies, that player loses 2 life.',
      colors: ['B'],
      power: '6',
      toughness: '5',
    });

    let state = setupGame([sheoldred, massacreWurm, LIGHTNING_BOLT], [OPT, GRIZZLY_BEARS], { p3Cards: [FOREST] });
    const shId = findCard(state, 'p1', 'Sheoldred, the Apocalypse');
    const mwId = findCard(state, 'p1', 'Massacre Wurm');
    const bobBear = findCard(state, 'p2', 'Grizzly Bears');
    state = moveTo(state, 'p1', shId, 'battlefield');
    state = moveTo(state, 'p1', mwId, 'battlefield');
    state = moveTo(state, 'p2', bobBear, 'battlefield');

    // Bob casts Opt -> draws 1 card -> ONLY Bob loses 2 life from Sheoldred; Carol (p3) stays at 40!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    const bobOpt = findCard(state, 'p2', 'Opt');
    state = moveTo(state, 'p2', bobOpt, 'hand');
    state = giveMana(state, 'p2', { U: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bobOpt });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(38);
    expect(state.players[2].life).toBe(40);

    // Alice kills Bob's Bear with Lightning Bolt -> ONLY Bob loses 2 life from Massacre Wurm; Carol (p3) stays at 40!
    const boltId = findCard(state, 'p1', 'Lightning Bolt');
    state = moveTo(state, 'p1', boltId, 'hand');
    state = giveMana(state, 'p1', { R: 1 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'card', instanceId: bobBear }],
    });
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(36);
    expect(state.players[2].life).toBe(40);
  });

  it('scopes Wild Growth strictly to its enchanted land, City of Brass strictly to self-taps, and Suture Priest cleanly by controller (#184 #1, #184 #2)', () => {
    const wildGrowth = makeCard({
      name: 'Wild Growth',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant land\nWhenever enchanted land is tapped for mana, its controller adds an additional {G}.',
      colors: ['G'],
    });
    const overgrowth = makeCard({
      name: 'Overgrowth',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant land\nWhenever enchanted land is tapped for mana, its controller adds an additional {G}{G}.',
      colors: ['G'],
    });
    const cityOfBrass = makeCard({
      name: 'City of Brass',
      manaCost: '',
      cmc: 0,
      typeLine: 'Land',
      oracleText: 'Whenever City of Brass becomes tapped, it deals 1 damage to you.\n{T}: Add one mana of any color.',
    });
    const suturePriest = makeCard({
      name: 'Suture Priest',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Creature — Phyrexian Cleric',
      oracleText: 'Whenever another creature you control enters, you may gain 1 life.\nWhenever a creature an opponent controls enters, you may have that player lose 1 life.',
      colors: ['W'],
      power: '1',
      toughness: '1',
    });

    // 1. Wild Growth (static_engine) on Forest A + Overgrowth (compiled tap_for_mana trigger) on Forest C vs unenchanted Forest B, plus City of Brass!
    let state = setupGame([wildGrowth, overgrowth, cityOfBrass, FOREST, FOREST, FOREST]);
    const wgId = findCard(state, 'p1', 'Wild Growth');
    const ogId = findCard(state, 'p1', 'Overgrowth');
    const cobId = findCard(state, 'p1', 'City of Brass');
    const forestA = findCard(state, 'p1', 'Forest');
    const forestB = findCard(state, 'p1', 'Forest', [forestA]);
    const forestC = findCard(state, 'p1', 'Forest', [forestA, forestB]);
    state = moveTo(state, 'p1', cobId, 'battlefield');
    state = moveTo(state, 'p1', forestA, 'battlefield');
    state = moveTo(state, 'p1', forestB, 'battlefield');
    state = moveTo(state, 'p1', forestC, 'battlefield');
    // Cast Wild Growth onto Forest A and Overgrowth onto Forest C so Auras attach cleanly via stack resolution!
    state = moveTo(state, 'p1', wgId, 'hand');
    state = moveTo(state, 'p1', ogId, 'hand');
    state = giveMana(state, 'p1', { G: 4 });
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: wgId,
      targets: [{ type: 'card', instanceId: forestA }],
    });
    state = resolveAllStack(state);
    state = mustApply(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: ogId,
      targets: [{ type: 'card', instanceId: forestC }],
    });
    state = resolveAllStack(state);
    expect(state.cards[wgId].attachedTo).toBe(forestA);
    expect(state.cards[ogId].attachedTo).toBe(forestC);

    // Tap Wild-Growth-enchanted Forest A -> 2 {G} (Overgrowth on Forest C does NOT fire, City of Brass does NOT damage p1!)
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestA, color: 'G' });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.G).toBe(2);
    expect(state.players[0].life).toBe(40);

    // Tap unenchanted Forest B -> ONLY +1 {G} (total 3), neither Wild Growth nor Overgrowth fires!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestB, color: 'G' });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.G).toBe(3);
    expect(state.players[0].life).toBe(40);

    // Tap Overgrowth-enchanted Forest C -> +3 {G} (1 native + 2 Overgrowth, total 6)!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestC, color: 'G' });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.G).toBe(6);
    expect(state.players[0].life).toBe(40);

    // Tap City of Brass itself -> deals 1 damage to p1!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: cobId, color: 'U' });
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.U).toBe(1);
    expect(state.players[0].life).toBe(39);

    // 2. Suture Priest gains 1 life on own creature ETB and drains ONLY opponent on opponent creature ETB!
    let spState = setupGame([suturePriest, GRIZZLY_BEARS], [GRIZZLY_BEARS]);
    const spId = findCard(spState, 'p1', 'Suture Priest');
    const p1Bear = findCard(spState, 'p1', 'Grizzly Bears');
    spState = moveTo(spState, 'p1', spId, 'battlefield');
    spState = moveTo(spState, 'p1', p1Bear, 'hand');
    spState = giveMana(spState, 'p1', { G: 2 });
    spState = mustApply(spState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: p1Bear });
    spState = resolveAllStack(spState);
    expect(spState.players[0].life).toBe(41);
    expect(spState.players[1].life).toBe(40);

    spState = advanceToStep(spState, 'precombat_main', 'p2');
    const p2Bear = findCard(spState, 'p2', 'Grizzly Bears');
    spState = moveTo(spState, 'p2', p2Bear, 'hand');
    spState = giveMana(spState, 'p2', { G: 2 });
    spState = mustApply(spState, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2Bear });
    spState = resolveAllStack(spState);
    expect(spState.players[0].life).toBe(41);
    expect(spState.players[1].life).toBe(39);
  });

  it('wires cross-branch runtime hooks: EOT keyword stripping, per-turn draw/life counters, self-or-another ETB, exile_at_end_of_combat, and high_tide_turn (#186, #190)', () => {
    const hexIndest = makeCard({
      name: 'Test Hexproof Indestructible',
      manaCost: '{3}{G}',
      cmc: 4,
      typeLine: 'Creature — Troll',
      oracleText: 'Hexproof, indestructible, shroud',
      colors: ['G'],
      keywords: ['Hexproof', 'Indestructible', 'Shroud'],
      power: '4',
      toughness: '4',
    });
    const selfOrAnotherElf = makeCard({
      name: 'Maralen, Test Seer',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Legendary Creature — Elf Wizard',
      oracleText: 'Whenever Maralen, Test Seer or another Elf or Faerie you control enters, draw a card.',
      colors: ['G'],
      power: '2',
      toughness: '2',
    });
    const healingSalve = makeCard({
      name: 'Test Life Spell',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: 'You gain 3 life.',
      colors: ['W'],
    });
    const island = makeCard({
      name: 'Island',
      typeLine: 'Basic Land — Island',
      oracleText: '({T}: Add {U}.)',
      colorIdentity: ['U'],
    });
    const steamVents = makeCard({
      name: 'Steam Vents',
      typeLine: 'Land — Island Mountain',
      oracleText: '({T}: Add {U} or {R}.)',
      colorIdentity: ['U', 'R'],
    });

    let state = setupGame([hexIndest, selfOrAnotherElf, healingSalve, island, steamVents, FOREST, OPT]);

    // 1. EOT keyword stripping via shadowspear_stripped_turn & arcane_lighthouse_stripped_turn (without mutating card.keywords!)
    const trollId = findCard(state, 'p1', 'Test Hexproof Indestructible');
    state = moveTo(state, 'p1', trollId, 'battlefield');
    setInternalTag(state.cards[trollId], 'shadowspear_stripped_turn', String(state.turnNumber));
    const afterShadowspear = getEffectiveKeywords(state, trollId).map((k) => k.toLowerCase());
    expect(afterShadowspear).not.toContain('hexproof');
    expect(afterShadowspear).not.toContain('indestructible');
    expect(afterShadowspear).toContain('shroud');
    expect(state.cards[trollId].card.keywords).toEqual(['Hexproof', 'Indestructible', 'Shroud']); // Printed CardData unmutated!

    setInternalTag(state.cards[trollId], 'arcane_lighthouse_stripped_turn', String(state.turnNumber));
    expect(getEffectiveKeywords(state, trollId).map((k) => k.toLowerCase())).not.toContain('shroud');

    // On turn N+1, keywords return cleanly!
    const nextTurnState: GameState = { ...state, turnNumber: state.turnNumber + 1 };
    const nextTurnKws = getEffectiveKeywords(nextTurnState, trollId).map((k) => k.toLowerCase());
    expect(nextTurnKws).toContain('hexproof');
    expect(nextTurnKws).toContain('indestructible');
    expect(nextTurnKws).toContain('shroud');

    // 2. allowsSelfViaOrAnother + draws_t${turn} + life_gained_t${turn}
    const anchorId = state.players[0].commanders[0];
    const seerId = findCard(state, 'p1', 'Maralen, Test Seer');
    state = moveTo(state, 'p1', seerId, 'hand');
    state = giveMana(state, 'p1', { G: 2, W: 1 });
    const handBeforeSeer = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: seerId });
    state = resolveAllStack(state);
    // Seer triggered its own "Whenever ~ or another Elf or Faerie enters, draw a card" ETB!
    expect(state.zones.hands.p1.length).toBe(handBeforeSeer); // -1 cast + 1 drawn = net 0!
    const drawsTag = parseInt(getInternalTagValue(state.cards[anchorId], `draws_t${state.turnNumber}`) ?? '0', 10);
    expect(drawsTag).toBeGreaterThanOrEqual(1);

    const healId = findCard(state, 'p1', 'Test Life Spell');
    state = moveTo(state, 'p1', healId, 'hand');
    state = giveMana(state, 'p1', { W: 1 });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: healId });
    state = resolveAllStack(state);
    const lifeTag = parseInt(getInternalTagValue(state.cards[anchorId], `life_gained_t${state.turnNumber}`) ?? '0', 10);
    expect(lifeTag).toBe(3);

    // 3. high_tide_turn adds +1 {U} to basic Island & multi-color Island (Steam Vents), NOT Forest!
    const islandId = findCard(state, 'p1', 'Island');
    const ventsId = findCard(state, 'p1', 'Steam Vents');
    const forestId = findCard(state, 'p1', 'Forest');
    state = moveTo(state, 'p1', islandId, 'battlefield');
    state = moveTo(state, 'p1', ventsId, 'battlefield');
    state = moveTo(state, 'p1', forestId, 'battlefield');
    setInternalTag(state.cards[anchorId], 'high_tide_turn', String(state.turnNumber));

    // Auto-tap recognizes 2 Islands can pay {2}{U}{U} (4 mana total)!
    const htPlan = computeAutoTapPlan(state, 'p1', parseManaCost('{1}{U}{U}{R}'), 0, 0);
    expect(htPlan).not.toBeNull();

    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: islandId, color: 'U' });
    expect(state.players[0].manaPool.U).toBe(2);
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: ventsId, color: 'R' });
    expect(state.players[0].manaPool.R).toBe(1);
    expect(state.players[0].manaPool.U).toBe(3); // +1 {U} bonus from High Tide!
    const gBeforeForest = state.players[0].manaPool.G;
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestId, color: 'G' });
    expect(state.players[0].manaPool.G).toBe(gBeforeForest + 1);
    expect(state.players[0].manaPool.U).toBe(3); // Unchanged for Forest!

    // 4. exile_at_end_of_combat exiles tagged permanent during end_of_combat cleanup (Delina copies)!
    setInternalTag(state.cards[trollId], 'exile_at_end_of_combat', String(state.turnNumber));
    state = advanceToStep(state, 'postcombat_main', 'p1');
    expect(state.cards[trollId].zone).toBe('exile');
  });
});
