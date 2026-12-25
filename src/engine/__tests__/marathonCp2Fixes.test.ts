import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import { computeBotAction } from '../bot';
import {
  createTokenCardInstance,
  effectBelongsToActiveFace,
  getEffectiveKeywords,
  hasActiveSbaRelevantLayerEffects,
  isActiveLand,
  stripTransformDestinationNames,
} from '../cardUtils';
import { compileCard } from '../compiler';
import { fireTriggers, matchesScriptedTrigger } from '../effects';
import { evaluateContinuousEffects } from '../layers';
import {
  computeStaticRevealExposure,
  getKnownTopLibraryCardForViewer,
  mergePrivateView,
  redactGameStateForPublic,
} from '../privacy';
import { applyAction, createSandboxGame, getLegalActions } from '../reducer';
import { eliminatePlayer, getInternalTagValue, runStateBasedActions, setInternalTag } from '../sba';
import {
  advanceToStep,
  CARDS,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function makePodSandbox(
  p1Placements: Array<{
    card: CardData;
    zone: 'hand' | 'battlefield' | 'graveyard' | 'library' | 'command';
    count?: number;
    tapped?: boolean;
    summoningSick?: boolean;
  }> = [],
  p2Placements: Array<{
    card: CardData;
    zone: 'hand' | 'battlefield' | 'graveyard' | 'library' | 'command';
    count?: number;
    tapped?: boolean;
    summoningSick?: boolean;
  }> = [],
  options?: {
    p1Mana?: Partial<Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>>;
    p2Mana?: Partial<Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>>;
    startingStep?: GameState['step'];
    p1Bot?: boolean;
    p2Bot?: boolean;
    p3?: boolean;
  }
): GameState {
  const mkDeck = (label: string) =>
    makeSimpleDeck(label, CARDS.aesi, [
      { card: CARDS.plains, quantity: 8 },
      { card: CARDS.island, quantity: 8 },
      { card: CARDS.swamp, quantity: 8 },
      { card: CARDS.mountain, quantity: 8 },
      { card: CARDS.forest, quantity: 8 },
      { card: CARDS.grizzlyBears, quantity: 6 },
    ]);

  const players: Parameters<typeof createSandboxGame>[0]['players'] = [
    {
      id: 'p1',
      uid: 'u1',
      name: 'Alice',
      isBot: options?.p1Bot ?? false,
      botDifficulty: 'competitive',
      deck: mkDeck('P1'),
      clearOpeningHand: true,
      startingMana: options?.p1Mana,
      placements: p1Placements,
    },
    {
      id: 'p2',
      uid: 'u2',
      name: 'Bob',
      isBot: options?.p2Bot ?? false,
      botDifficulty: 'competitive',
      deck: mkDeck('P2'),
      clearOpeningHand: true,
      startingMana: options?.p2Mana,
      placements: p2Placements,
    },
  ];
  if (options?.p3) {
    players.push({
      id: 'p3',
      uid: 'u3',
      name: 'Carol',
      isBot: false,
      deck: mkDeck('P3'),
      clearOpeningHand: true,
    });
  }

  return createSandboxGame({
    players,
    startingStep: options?.startingStep ?? 'precombat_main',
    rngSeed: 100530,
  });
}

function findInstances(
  state: GameState,
  pred: (inst: GameState['cards'][string]) => boolean
): GameState['cards'][string][] {
  return Object.values(state.cards).filter(pred);
}

function resolveAllStack(state: GameState, maxSteps = 30): GameState {
  let cur = state;
  for (let i = 0; i < maxSteps && cur.stack.length > 0 && cur.status === 'playing'; i++) {
    cur = passAllPriority(cur);
  }
  return cur;
}

// ============================================================================
// Card Fixtures (exact Scryfall oracle text)
// ============================================================================

const CHARISMATIC_CONQUEROR = makeCard({
  name: 'Charismatic Conqueror',
  manaCost: '{1}{W}',
  cmc: 2,
  typeLine: 'Creature — Vampire Soldier',
  oracleText:
    "Vigilance\nWhenever an artifact or creature an opponent controls enters untapped, they may tap that permanent. If they don't, you create a 1/1 white Vampire creature token with lifelink.",
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Vigilance'],
  power: '2',
  toughness: '2',
});

const CYCLONIC_RIFT = makeCard({
  name: 'Cyclonic Rift',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText:
    "Return target nonland permanent you don't control to its owner's hand.\nOverload {6}{U} (You may cast this spell for its overload cost. If you do, change \"target\" in its text to \"each\".)",
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Overload'],
});

const VANDALBLAST = makeCard({
  name: 'Vandalblast',
  manaCost: '{R}',
  cmc: 1,
  typeLine: 'Sorcery',
  oracleText:
    "Destroy target artifact you don't control.\nOverload {4}{R} (You may cast this spell for its overload cost. If you do, change \"target\" in its text to \"each\".)",
  colors: ['R'],
  colorIdentity: ['R'],
  keywords: ['Overload'],
});

const MIZZIUM_MORTARS = makeCard({
  name: 'Mizzium Mortars',
  manaCost: '{1}{R}',
  cmc: 2,
  typeLine: 'Sorcery',
  oracleText:
    "Mizzium Mortars deals 4 damage to target creature you don't control.\nOverload {3}{R}{R}{R} (You may cast this spell for its overload cost. If you do, change \"target\" in its text to \"each\".)",
  colors: ['R'],
  colorIdentity: ['R'],
  keywords: ['Overload'],
});

const MIZZIXS_MASTERY = makeCard({
  name: "Mizzix's Mastery",
  manaCost: '{3}{R}',
  cmc: 4,
  typeLine: 'Sorcery',
  oracleText:
    'Exile target card that\'s an instant or sorcery from your graveyard. For each card exiled this way, copy it, and you may cast the copy without paying its mana cost. Exile Mizzix\'s Mastery.\nOverload {5}{R}{R}{R} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each".)',
  colors: ['R'],
  colorIdentity: ['R'],
  keywords: ['Overload'],
});

const RISE_AND_SHINE = makeCard({
  name: 'Rise and Shine',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Sorcery',
  oracleText:
    'Target noncreature artifact becomes a 0/0 artifact creature. Put four +1/+1 counters on each artifact that became a creature this way.\nOverload {4}{U}{U} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each".)',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Overload'],
});

const GWENOM_REMORSELESS = makeCard({
  name: 'Gwenom, Remorseless',
  manaCost: '{3}{B}{B}',
  cmc: 5,
  typeLine: 'Legendary Creature — Symbiote Spider Hero',
  oracleText:
    'Deathtouch, lifelink\nWhenever Gwenom attacks, until end of turn, you may look at the top card of your library any time and you may play cards from the top of your library. If you cast a spell this way, pay life equal to its mana value rather than pay its mana cost.',
  colors: ['B'],
  colorIdentity: ['B'],
  keywords: ['Deathtouch', 'Lifelink'],
  power: '4',
  toughness: '4',
});

const THE_BELLIGERENT = makeCard({
  name: 'The Belligerent',
  manaCost: '{2}{U}{R}',
  cmc: 4,
  typeLine: 'Legendary Artifact — Vehicle',
  oracleText:
    'Whenever The Belligerent attacks, create a Treasure token. Until end of turn, you may look at the top card of your library any time, and you may play lands and cast spells from the top of your library.\nCrew 3',
  colors: ['U', 'R'],
  colorIdentity: ['U', 'R'],
  keywords: ['Crew'],
  power: '5',
  toughness: '5',
});

const GLOWCAP_LANTERN = makeCard({
  name: 'Glowcap Lantern',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Artifact — Equipment',
  oracleText:
    'Equipped creature has "You may look at the top card of your library any time" and "Whenever this creature attacks, it explores."\nEquip {2}',
  colors: ['G'],
  colorIdentity: ['G'],
  keywords: ['Equip'],
});

const CASE_OF_THE_LOCKED_HOTHOUSE = makeCard({
  name: 'Case of the Locked Hothouse',
  manaCost: '{3}{G}',
  cmc: 4,
  typeLine: 'Enchantment — Case',
  oracleText:
    'You may play an additional land on each of your turns.\nTo solve — You control seven or more lands.\nSolved — You may look at the top card of your library any time, and you may play lands and cast creature and enchantment spells from the top of your library.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const MMMENON = makeCard({
  name: "Mm'menon, the Right Hand",
  manaCost: '{3}{U}{U}',
  cmc: 5,
  typeLine: 'Legendary Creature — Jellyfish Advisor',
  oracleText:
    'Flying\nYou may look at the top card of your library any time.\nYou may cast artifact spells from the top of your library.\nArtifacts you control have "{T}: Add {U}. Spend this mana only to cast spells from anywhere other than your hand."',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Flying'],
  power: '3',
  toughness: '4',
});

const MELEK = makeCard({
  name: 'Melek, Izzet Paragon',
  manaCost: '{4}{U}{R}',
  cmc: 6,
  typeLine: 'Legendary Creature — Weird Wizard',
  oracleText:
    'Play with the top card of your library revealed.\nYou may cast instant and sorcery spells from the top of your library.\nWhenever you cast an instant or sorcery spell from your library, copy it. You may choose new targets for the copy.',
  colors: ['U', 'R'],
  colorIdentity: ['U', 'R'],
  power: '2',
  toughness: '4',
});

const HUMILITY = makeCard({
  name: 'Humility',
  manaCost: '{2}{W}{W}',
  cmc: 4,
  typeLine: 'Enchantment',
  oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
  colors: ['W'],
  colorIdentity: ['W'],
});

const NISSA_DFC: CardData = {
  ...makeCard({
    name: 'Nissa, Vastwood Seer // Nissa, Sage Animist',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Legendary Creature — Elf Scout // Legendary Planeswalker — Nissa',
    oracleText:
      "When Nissa enters, you may search your library for a basic Forest card, reveal it, put it into your hand, then shuffle.\nWhenever a land you control enters, if you control seven or more lands, exile Nissa, then return her to the battlefield transformed under her owner's control. // +1: Reveal the top card of your library. If it's a land card, put it onto the battlefield. Otherwise, put it into your hand.\n−2: Create Ashaya, the Awoken World, a legendary 4/4 green Elemental creature token.\n−7: Untap up to six target lands. They become 6/6 Elemental creatures. They're still lands.",
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '2',
    layout: 'transform',
  }),
  cardFaces: [
    {
      name: 'Nissa, Vastwood Seer',
      manaCost: '{2}{G}',
      typeLine: 'Legendary Creature — Elf Scout',
      oracleText:
        "When Nissa enters, you may search your library for a basic Forest card, reveal it, put it into your hand, then shuffle.\nWhenever a land you control enters, if you control seven or more lands, exile Nissa, then return her to the battlefield transformed under her owner's control.",
      colors: ['G'],
      power: '2',
      toughness: '2',
    },
    {
      name: 'Nissa, Sage Animist',
      manaCost: '',
      typeLine: 'Legendary Planeswalker — Nissa',
      oracleText:
        "+1: Reveal the top card of your library. If it's a land card, put it onto the battlefield. Otherwise, put it into your hand.\n−2: Create Ashaya, the Awoken World, a legendary 4/4 green Elemental creature token.\n−7: Untap up to six target lands. They become 6/6 Elemental creatures. They're still lands.",
      colors: ['G'],
      loyalty: '3',
    },
  ],
};

const POPPET_STITCHER_DFC: CardData = {
  ...makeCard({
    name: 'Poppet Stitcher // Poppet Factory',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Creature — Human Wizard // Artifact',
    oracleText:
      'Whenever you cast an instant or sorcery spell, create a 2/2 black Zombie creature token with decayed.\nAt the beginning of your upkeep, if you control three or more creature tokens, you may transform this creature.\n//\nCreature tokens you control lose all abilities and have base power and toughness 3/3.\nAt the beginning of your upkeep, you may transform this artifact.',
    colors: ['U'],
    colorIdentity: ['U'],
    power: '2',
    toughness: '3',
    layout: 'transform',
  }),
  cardFaces: [
    {
      name: 'Poppet Stitcher',
      manaCost: '{2}{U}',
      typeLine: 'Creature — Human Wizard',
      oracleText:
        'Whenever you cast an instant or sorcery spell, create a 2/2 black Zombie creature token with decayed.\nAt the beginning of your upkeep, if you control three or more creature tokens, you may transform this creature.',
      colors: ['U'],
      power: '2',
      toughness: '3',
    },
    {
      name: 'Poppet Factory',
      manaCost: '',
      typeLine: 'Artifact',
      oracleText:
        'Creature tokens you control lose all abilities and have base power and toughness 3/3.\nAt the beginning of your upkeep, you may transform this artifact.',
      colors: [],
    },
  ],
};

const HAVI_ALL_FATHER = makeCard({
  name: 'Havi, the All-Father',
  manaCost: '{3}{R}{G}{W}',
  cmc: 6,
  typeLine: 'Legendary Creature — God',
  oracleText:
    'Indestructible\nHistoric spells you cast cost {1} less to cast.\nWhenever a Saga you control is sacrificed, Havi deals 1 damage to any target.\nWhenever another legendary creature you control dies, return target legendary creature card with lesser mana value from your graveyard to the battlefield tapped.',
  colors: ['R', 'G', 'W'],
  colorIdentity: ['R', 'G', 'W'],
  keywords: ['Indestructible'],
  power: '6',
  toughness: '6',
});

const HAJAR = makeCard({
  name: 'Hajar, Loyal Bodyguard',
  manaCost: '{R}{G}',
  cmc: 2,
  typeLine: 'Legendary Creature — Human Soldier',
  oracleText:
    'Sacrifice Hajar: Legendary creatures you control get +1/+0 and gain indestructible until end of turn.',
  colors: ['R', 'G'],
  colorIdentity: ['R', 'G'],
  power: '3',
  toughness: '3',
});

const LEGEND_MV4 = makeCard({
  name: 'Cadric, Soul Kindler',
  manaCost: '{2}{R}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Dwarf Wizard',
  oracleText: 'The "legend rule" doesn\'t apply to tokens you control.',
  colors: ['R', 'W'],
  colorIdentity: ['R', 'W'],
  power: '4',
  toughness: '3',
});

const LEGEND_MV4_B = makeCard({
  name: 'Gerrard, Weatherlight Hero',
  manaCost: '{2}{R}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Human Soldier',
  oracleText: 'First strike',
  colors: ['R', 'W'],
  colorIdentity: ['R', 'W'],
  keywords: ['First strike'],
  power: '3',
  toughness: '3',
});

const URBORG = makeCard({
  name: 'Urborg, Tomb of Yawgmoth',
  typeLine: 'Legendary Land',
  oracleText: 'Each land is a Swamp in addition to its other land types.',
});

const YAVIMAYA = makeCard({
  name: 'Yavimaya, Cradle of Growth',
  typeLine: 'Legendary Land',
  oracleText: 'Each land is a Forest in addition to its other land types.',
});

const BLOOD_MOON = makeCard({
  name: 'Blood Moon',
  manaCost: '{2}{R}',
  cmc: 3,
  typeLine: 'Enchantment',
  oracleText: 'Nonbasic lands are Mountains.',
  colors: ['R'],
  colorIdentity: ['R'],
});

// ============================================================================
// Cluster 1: Charismatic Conqueror Infinite Loop & Large-Board Performance
// ============================================================================

describe('Marathon CP2 Cluster 1 — Charismatic Conqueror & Large-Board Performance', () => {
  it('Charismatic Conqueror does NOT trigger on its own controller permanents or its own Vampire tokens, nor on tapped opposing permanents or lands', () => {
    let state = makePodSandbox(
      [
        { card: CHARISMATIC_CONQUEROR, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'hand' },
        { card: CARDS.solRing, zone: 'hand' },
      ],
      [{ card: CARDS.solRing, zone: 'hand' }],
      { p1Mana: { G: 2, C: 2 } }
    );

    // 1. P1 casts own creature & own artifact -> Conqueror must NOT trigger!
    const p1Bear = findInstances(state, (c) => c.ownerId === 'p1' && c.card.name === 'Grizzly Bears' && c.zone === 'hand')[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: p1Bear.instanceId, targets: [] });
    state = resolveAllStack(state);
    expect(findInstances(state, (c) => c.isToken && c.card.name === 'Vampire').length).toBe(0);

    const p1Ring = findInstances(state, (c) => c.ownerId === 'p1' && c.card.name === 'Sol Ring' && c.zone === 'hand')[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: p1Ring.instanceId, targets: [] });
    state = resolveAllStack(state);
    expect(findInstances(state, (c) => c.isToken && c.card.name === 'Vampire').length).toBe(0);

    // 2. Opponent's TAPPED creature enters (with triggerEtb: true!) -> must NOT trigger!
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: CARDS.grizzlyBears,
      zone: 'battlefield',
      tapped: true,
      triggerEtb: true,
    });
    expect(state.stack.length).toBe(0);

    // 3. Opponent's untapped LAND enters (with triggerEtb: true!) -> must NOT trigger!
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: CARDS.forest,
      zone: 'battlefield',
      tapped: false,
      triggerEtb: true,
    });
    expect(state.stack.length).toBe(0);

    // 3b. Positive control: opponent's untapped creature via SANDBOX_SPAWN_CARD(triggerEtb: true) DOES trigger!
    const controlRes = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: CARDS.grizzlyBears,
      zone: 'battlefield',
      tapped: false,
      triggerEtb: true,
    });
    expect(controlRes.stack.some((s) => s.cardName === 'Charismatic Conqueror')).toBe(true);

    // 4. Opponent's untapped ARTIFACT enters via spell -> triggers EXACTLY ONCE, spawns 1 Vampire with lifelink, does NOT self-loop!
    state = advanceToStep(state, 'precombat_main', 2);
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_MANA',
      playerId: 'p2',
      targetPlayerId: 'p2',
      color: 'C',
      delta: 2,
    });
    const p2Ring = findInstances(state, (c) => c.ownerId === 'p2' && c.card.name === 'Sol Ring' && c.zone === 'hand')[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2Ring.instanceId, targets: [] });
    // Resolve Sol Ring spell -> puts Conqueror trigger on stack
    state = passAllPriority(state);
    expect(state.stack.length).toBe(1);
    expect(state.stack[0].cardName).toBe('Charismatic Conqueror');
    // Resolve Conqueror trigger -> creates 1/1 white Vampire with Lifelink, stack becomes empty (no self-loop!)
    state = passAllPriority(state);
    expect(state.stack.length).toBe(0);
    const vampires = findInstances(state, (c) => c.isToken && c.card.name === 'Vampire' && c.zone === 'battlefield');
    expect(vampires.length).toBe(1);
    expect(vampires[0].controllerId).toBe('p1');
    expect(vampires[0].card.keywords).toContain('Lifelink');
  });

  it('Mirror-match Charismatic Conqueror vs Charismatic Conqueror terminates cleanly without infinite ping-pong', () => {
    let state = makePodSandbox(
      [{ card: CHARISMATIC_CONQUEROR, zone: 'battlefield' }],
      [
        { card: CHARISMATIC_CONQUEROR, zone: 'battlefield' },
        { card: CARDS.solRing, zone: 'hand' },
      ]
    );
    state = advanceToStep(state, 'precombat_main', 2);
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_MANA',
      playerId: 'p2',
      targetPlayerId: 'p2',
      color: 'C',
      delta: 2,
    });
    const p2Ring = findInstances(state, (c) => c.ownerId === 'p2' && c.card.name === 'Sol Ring' && c.zone === 'hand')[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2Ring.instanceId, targets: [] });
    state = resolveAllStack(state, 20);
    expect(state.stack.length).toBe(0);
    // Ping-pong halted cleanly via the legal "may tap that permanent" choice on the summoning-sick Vampire token
    const vampires = findInstances(state, (c) => c.isToken && c.card.name === 'Vampire' && c.zone === 'battlefield');
    expect(vampires.length).toBeGreaterThanOrEqual(1);
    expect(vampires.length).toBeLessThanOrEqual(2);
    expect(vampires.some((v) => v.tapped)).toBe(true);
  });

  it('Charismatic Conqueror (CR 608.2d): if entering permanent is already tapped before resolution, still creates a 1/1 Vampire', () => {
    let state = makePodSandbox(
      [{ card: CHARISMATIC_CONQUEROR, zone: 'battlefield' }],
      [
        { card: CHARISMATIC_CONQUEROR, zone: 'battlefield' },
        { card: CARDS.solRing, zone: 'hand' },
      ]
    );
    state = advanceToStep(state, 'precombat_main', 2);
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_MANA',
      playerId: 'p2',
      targetPlayerId: 'p2',
      color: 'C',
      delta: 2,
    });
    const p2Ring = findInstances(state, (c) => c.ownerId === 'p2' && c.card.name === 'Sol Ring' && c.zone === 'hand')[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2Ring.instanceId, targets: [] });
    // Resolve Sol Ring -> Conqueror trigger goes on stack
    state = passAllPriority(state);
    expect(state.stack.length).toBe(1);
    // Tap Sol Ring for mana in response BEFORE Conqueror trigger resolves!
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p2', instanceId: p2Ring.instanceId });
    expect(state.cards[p2Ring.instanceId].tapped).toBe(true);
    // Now resolve Conqueror trigger -> p2 cannot tap an already-tapped Sol Ring -> p1 MUST get 1/1 Vampire token!
    state = passAllPriority(state);
    const p1Vampires = findInstances(
      state,
      (c) => c.isToken && c.card.name === 'Vampire' && c.controllerId === 'p1' && c.zone === 'battlefield'
    );
    expect(p1Vampires.length).toBe(1);
  });

  it('CR 613.8 dependency preserved for Blood Moon + Urborg, and large-board eliminatePlayer + SBA stay fast', () => {
    let state = makePodSandbox(
      [
        { card: URBORG, zone: 'battlefield' },
        { card: YAVIMAYA, zone: 'battlefield' },
        { card: CARDS.commandTower, zone: 'battlefield' },
        { card: BLOOD_MOON, zone: 'battlefield' },
      ],
      []
    );
    const tower = findInstances(state, (c) => c.card.name === 'Command Tower')[0];
    const layerMap = evaluateContinuousEffects(state, { battlefieldOnly: true });
    // Blood Moon MUST take dependency priority over Urborg & Yavimaya (CR 613.8): Command Tower is Mountain ONLY!
    expect(layerMap[tower.instanceId].subtypes).toContain('Mountain');
    expect(layerMap[tower.instanceId].subtypes).not.toContain('Swamp');
    expect(layerMap[tower.instanceId].subtypes).not.toContain('Forest');

    // Pure Urborg + Yavimaya board with NO Blood Moon and NO Auras skips SBA layer eval cleanly
    let bigState = makePodSandbox(
      [
        { card: URBORG, zone: 'battlefield' },
        { card: YAVIMAYA, zone: 'battlefield' },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }]
    );
    expect(hasActiveSbaRelevantLayerEffects(bigState)).toBe(false);

    // Spawn 250 Scute Swarm tokens for p2 and verify eliminatePlayer cleans them up cleanly and quickly
    const p2BfBear = findInstances(
      bigState,
      (c) => c.ownerId === 'p2' && c.card.name === 'Grizzly Bears' && c.zone === 'battlefield'
    )[0];
    expect(p2BfBear).toBeDefined();
    for (let i = 0; i < 250; i++) {
      const id = `scute_tok_${i}`;
      bigState.cards[id] = createTokenCardInstance({
        instanceId: id,
        controllerId: 'p2',
        name: 'Scute Swarm',
        power: 1,
        toughness: 1,
        colors: ['G'],
        typeLine: 'Token Creature — Insect',
        turnNumber: bigState.turnNumber,
      });
      bigState.zones.battlefield.push(id);
    }
    const t0 = performance.now();
    const evs: string[] = [];
    eliminatePlayer(bigState, bigState.players[1], 'deck_out', evs);
    runStateBasedActions(bigState, evs);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(500);
    // All 250 p2 tokens must be gone from battlefield and state.cards
    expect(bigState.zones.battlefield.some((id) => id.startsWith('scute_tok_'))).toBe(false);
    expect(Object.keys(bigState.cards).some((id) => id.startsWith('scute_tok_'))).toBe(false);
    // p2's non-token battlefield Grizzly Bears was exiled
    expect(bigState.cards[p2BfBear.instanceId].zone).toBe('exile');
  });

  it('PASS_PRIORITY fast path still honors autoPass on the next player', () => {
    let state = makePodSandbox([], [], { p3: true });
    // Enable autoPass for p2 (not p3)
    state = mustApply(state, { type: 'TOGGLE_AUTO_PASS', playerId: 'p2', enabled: true });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p1');
    // When p1 passes priority in precombat_main, p2 has autoPass ON and no instant responses, so priority must skip p2 -> p3!
    state = mustApply(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(state.players[state.priorityPlayerIndex].id).toBe('p3');
    expect(state.passedPriorityPlayerIds).toContain('p1');
    expect(state.passedPriorityPlayerIds).toContain('p2');
  });
});

// ============================================================================
// Cluster 2: Generic Overload Bot Casting
// ============================================================================

describe('Marathon CP2 Cluster 2 — Generic Overload Bot Logic', () => {
  it('Cyclonic Rift: casts single-target with {1}{U}, casts Overloaded with {6}{U} vs 2+ threats, skips with 0 targets', () => {
    // Case A: Only {1}{U} available on opponent's end_step, opponent has a high-threat creature + artifact -> MUST cast single-target (NOT Overload!)
    let stateSingle = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [
        { card: CARDS.aurelia, zone: 'battlefield' },
        { card: CARDS.solRing, zone: 'battlefield' },
      ],
      { p1Bot: true }
    );
    stateSingle = advanceToStep(stateSingle, 'end_step', 2);
    stateSingle = mustApply(stateSingle, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const actSingle = computeBotAction(stateSingle, 'p1');
    expect(actSingle).not.toBeNull();
    expect(actSingle!.type).toBe('CAST_SPELL');
    if (actSingle!.type === 'CAST_SPELL') {
      expect((actSingle!.targets ?? []).length).toBe(1);
    }
    const resSingle = applyAction(stateSingle, actSingle!);
    expect(resSingle.ok, resSingle.error).toBe(true);

    // Case B: {6}{U} available, 2+ opponent nonland permanents -> casts Overloaded (`targets: []`) cleanly!
    const stateOverload = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 7 },
      ],
      [
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: CARDS.solRing, zone: 'battlefield' },
      ],
      { p1Bot: true }
    );
    const actOverload = computeBotAction(stateOverload, 'p1');
    expect(actOverload).not.toBeNull();
    expect(actOverload!.type).toBe('CAST_SPELL');
    if (actOverload!.type === 'CAST_SPELL') {
      expect(actOverload!.targets ?? []).toEqual([]);
    }
    const resOverload = applyAction(stateOverload, actOverload!);
    expect(resOverload.ok, resOverload.error).toBe(true);
    const afterResolve = resolveAllStack(resOverload.state);
    // Both opponent nonland permanents bounced to p2's hand!
    const p2BfNonlands = findInstances(
      afterResolve,
      (c) => c.controllerId === 'p2' && c.zone === 'battlefield' && !c.card.typeLine.includes('Land')
    );
    expect(p2BfNonlands.length).toBe(0);

    // Case C: 0 opponent nonland permanents, only {1}{U} -> MUST NOT cast Cyclonic Rift!
    let stateEmpty = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [{ card: CARDS.forest, zone: 'battlefield' }],
      { p1Bot: true }
    );
    stateEmpty = advanceToStep(stateEmpty, 'end_step', 2);
    stateEmpty = mustApply(stateEmpty, { type: 'PASS_PRIORITY', playerId: 'p2' });
    const actEmpty = computeBotAction(stateEmpty, 'p1');
    expect(actEmpty).not.toBeNull();
    expect(actEmpty!.type).not.toBe('CAST_SPELL');
  });

  it("Mizzium Mortars, Mizzix's Mastery, Rise and Shine, and Vandalblast obey Overload vs single-target mana cleanly", () => {
    // 1. Mizzium Mortars: {1}{R} -> single target; {3}{R}{R}{R} -> Overloaded
    const mortarsSingle = makePodSandbox(
      [
        { card: MIZZIUM_MORTARS, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 2 },
      ],
      [
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: CARDS.llanowarElves, zone: 'battlefield' },
      ],
      { p1Bot: true }
    );
    const mSingleAct = computeBotAction(mortarsSingle, 'p1')!;
    expect(mSingleAct.type).toBe('CAST_SPELL');
    if (mSingleAct.type === 'CAST_SPELL') expect((mSingleAct.targets ?? []).length).toBe(1);
    expect(applyAction(mortarsSingle, mSingleAct).ok).toBe(true);

    const mortarsOv = makePodSandbox(
      [
        { card: MIZZIUM_MORTARS, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 6 },
      ],
      [
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
        { card: CARDS.llanowarElves, zone: 'battlefield' },
      ],
      { p1Bot: true }
    );
    const mOvAct = computeBotAction(mortarsOv, 'p1')!;
    expect(mOvAct.type).toBe('CAST_SPELL');
    if (mOvAct.type === 'CAST_SPELL') expect(mOvAct.targets ?? []).toEqual([]);
    expect(applyAction(mortarsOv, mOvAct).ok).toBe(true);

    // 2. Mizzix's Mastery: {3}{R} + 1 spell in GY -> single target; 0 spells in GY -> skip; {5}{R}{R}{R} + 2 spells -> Overload
    const bolt = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const divination = makeCard({
      name: 'Divination',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    const masteryEmpty = makePodSandbox(
      [
        { card: MIZZIXS_MASTERY, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 4 },
      ],
      [],
      { p1Bot: true }
    );
    expect(computeBotAction(masteryEmpty, 'p1')!.type).not.toBe('CAST_SPELL');

    const masterySingle = makePodSandbox(
      [
        { card: MIZZIXS_MASTERY, zone: 'hand' },
        { card: bolt, zone: 'graveyard' },
        { card: divination, zone: 'graveyard' },
        { card: CARDS.mountain, zone: 'battlefield', count: 4 },
      ],
      [],
      { p1Bot: true }
    );
    const msAct = computeBotAction(masterySingle, 'p1')!;
    expect(msAct.type).toBe('CAST_SPELL');
    if (msAct.type === 'CAST_SPELL') expect((msAct.targets ?? []).length).toBe(1);
    expect(applyAction(masterySingle, msAct).ok).toBe(true);

    const masteryOv = makePodSandbox(
      [
        { card: MIZZIXS_MASTERY, zone: 'hand' },
        { card: bolt, zone: 'graveyard' },
        { card: divination, zone: 'graveyard' },
        { card: CARDS.mountain, zone: 'battlefield', count: 8 },
      ],
      [],
      { p1Bot: true }
    );
    const moAct = computeBotAction(masteryOv, 'p1')!;
    expect(moAct.type).toBe('CAST_SPELL');
    if (moAct.type === 'CAST_SPELL') expect(moAct.targets ?? []).toEqual([]);
    expect(applyAction(masteryOv, moAct).ok).toBe(true);

    // 3. Rise and Shine: {1}{U} -> single target; {4}{U}{U} + 2 artifacts -> Overload; 0 artifacts -> skip
    const riseEmpty = makePodSandbox(
      [
        { card: RISE_AND_SHINE, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [],
      { p1Bot: true }
    );
    expect(computeBotAction(riseEmpty, 'p1')!.type).not.toBe('CAST_SPELL');

    const riseSingle = makePodSandbox(
      [
        { card: RISE_AND_SHINE, zone: 'hand' },
        { card: CARDS.solRing, zone: 'battlefield' },
        { card: CARDS.arcaneSignet, zone: 'battlefield' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [],
      { p1Bot: true }
    );
    const rsAct = computeBotAction(riseSingle, 'p1')!;
    expect(rsAct.type).toBe('CAST_SPELL');
    if (rsAct.type === 'CAST_SPELL') expect((rsAct.targets ?? []).length).toBe(1);
    expect(applyAction(riseSingle, rsAct).ok).toBe(true);

    const riseOv = makePodSandbox(
      [
        { card: RISE_AND_SHINE, zone: 'hand' },
        { card: CARDS.solRing, zone: 'battlefield' },
        { card: CARDS.arcaneSignet, zone: 'battlefield' },
        { card: CARDS.island, zone: 'battlefield', count: 6 },
      ],
      [],
      { p1Bot: true }
    );
    const roAct = computeBotAction(riseOv, 'p1')!;
    expect(roAct.type).toBe('CAST_SPELL');
    if (roAct.type === 'CAST_SPELL') expect(roAct.targets ?? []).toEqual([]);
    expect(applyAction(riseOv, roAct).ok).toBe(true);

    // 4. Vandalblast: {R} -> single target; {4}{R} + 2 opponent artifacts -> Overload
    const vbSingle = makePodSandbox(
      [
        { card: VANDALBLAST, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 1 },
      ],
      [
        { card: CARDS.solRing, zone: 'battlefield' },
        { card: CARDS.arcaneSignet, zone: 'battlefield' },
      ],
      { p1Bot: true }
    );
    const vbsAct = computeBotAction(vbSingle, 'p1')!;
    expect(vbsAct.type).toBe('CAST_SPELL');
    if (vbsAct.type === 'CAST_SPELL') expect((vbsAct.targets ?? []).length).toBe(1);
    expect(applyAction(vbSingle, vbsAct).ok).toBe(true);

    const vbOv = makePodSandbox(
      [
        { card: VANDALBLAST, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 5 },
      ],
      [
        { card: CARDS.solRing, zone: 'battlefield' },
        { card: CARDS.arcaneSignet, zone: 'battlefield' },
      ],
      { p1Bot: true }
    );
    const vboAct = computeBotAction(vbOv, 'p1')!;
    expect(vboAct.type).toBe('CAST_SPELL');
    if (vboAct.type === 'CAST_SPELL') expect(vboAct.targets ?? []).toEqual([]);
    expect(applyAction(vbOv, vboAct).ok).toBe(true);
  });
});

// ============================================================================
// Cluster 3: Privacy Redaction, Triggered/Equipment/Case Static Reveals & Undo
// ============================================================================

describe('Marathon CP2 Cluster 3 — Privacy Redaction & Static Reveal Boundaries', () => {
  it('Triggered attack-only look cards (Gwenom, Remorseless & The Belligerent) do NOT leak library[0] statically', () => {
    const state = makePodSandbox(
      [{ card: GWENOM_REMORSELESS, zone: 'battlefield' }],
      [{ card: THE_BELLIGERENT, zone: 'battlefield' }]
    );
    const exp = computeStaticRevealExposure(state);
    expect(exp.privateLibraryByPlayer.get('p1')?.size ?? 0).toBe(0);
    expect(exp.privateLibraryByPlayer.get('p2')?.size ?? 0).toBe(0);
    expect(exp.publicTopLibraryCardIds.size).toBe(0);

    const { publicState, privateViews } = redactGameStateForPublic(state);
    const p1Top = state.zones.libraries.p1[0];
    const p2Top = state.zones.libraries.p2[0];
    expect(publicState.cards[p1Top]).toBeUndefined();
    expect(publicState.cards[p2Top]).toBeUndefined();
    expect(mergePrivateView(publicState, privateViews.p1).cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(publicState, privateViews.p2).cards[p2Top]).toBeUndefined();
    expect(getKnownTopLibraryCardForViewer(state, 'p1', 'p1')).toBeNull();
    expect(getKnownTopLibraryCardForViewer(state, 'p2', 'p2')).toBeNull();
  });

  it('Glowcap Lantern exposes library[0] ONLY when equipped to an active creature without abilities removed', () => {
    let state = makePodSandbox(
      [
        { card: GLOWCAP_LANTERN, zone: 'battlefield' },
        { card: CARDS.grizzlyBears, zone: 'battlefield' },
      ],
      [{ card: CARDS.llanowarElves, zone: 'battlefield' }]
    );
    const p1Top = state.zones.libraries.p1[0];
    const p2Top = state.zones.libraries.p2[0];
    const lantern = findInstances(state, (c) => c.card.name === 'Glowcap Lantern')[0];
    const bear = findInstances(state, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];

    // 1. Unequipped -> zero exposure
    let redacted = redactGameStateForPublic(state);
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p1).cards[p1Top]).toBeUndefined();

    // 2. Equipped to p1's Grizzly Bears -> ONLY p1 sees p1's library[0]; publicState & p2 stay redacted!
    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: lantern.instanceId,
      targetId: bear.instanceId,
    });
    redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p2).cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p1).cards[p1Top]?.card.name).toBe(
      state.cards[p1Top].card.name
    );

    // 3. Under Humility -> equipped creature loses all abilities -> exposure disappears!
    const withHumility = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: HUMILITY,
      zone: 'battlefield',
    });
    const humRedacted = redactGameStateForPublic(withHumility);
    expect(mergePrivateView(humRedacted.publicState, humRedacted.privateViews.p1).cards[p1Top]).toBeUndefined();

    // 4. Equipped to p2's creature -> exposes ONLY p2's library[0] to p2, NOT p1!
    const elf = findInstances(state, (c) => c.ownerId === 'p2' && c.card.name === 'Llanowar Elves')[0];
    const attachedToP2 = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: lantern.instanceId,
      targetId: elf.instanceId,
    });
    const p2Redacted = redactGameStateForPublic(attachedToP2);
    expect(mergePrivateView(p2Redacted.publicState, p2Redacted.privateViews.p1).cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(p2Redacted.publicState, p2Redacted.privateViews.p1).cards[p2Top]).toBeUndefined();
    expect(mergePrivateView(p2Redacted.publicState, p2Redacted.privateViews.p2).cards[p2Top]?.card.name).toBe(
      attachedToP2.cards[p2Top].card.name
    );
  });

  it('Case of the Locked Hothouse exposes library[0] ONLY when solved (7+ lands)', () => {
    let state = makePodSandbox([
      { card: CASE_OF_THE_LOCKED_HOTHOUSE, zone: 'battlefield' },
      { card: CARDS.forest, zone: 'battlefield', count: 6 },
    ]);
    const p1Top = state.zones.libraries.p1[0];
    let redacted = redactGameStateForPublic(state);
    // 6 lands -> NOT solved -> hidden!
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p1).cards[p1Top]).toBeUndefined();

    // Add 7th land -> Solved -> visible ONLY to controller!
    state = mustApply(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: CARDS.forest,
      zone: 'battlefield',
    });
    redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p2).cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p1).cards[p1Top]?.card.name).toBe(
      state.cards[p1Top].card.name
    );
  });

  it("Mm'menon private look & Melek public reveal stay strictly bounded and clear cleanly on removal and Undo", () => {
    // 1. Mm'menon: private to controller only; cleared when removed
    let state = makePodSandbox([{ card: MMMENON, zone: 'battlefield' }]);
    const p1Top = state.zones.libraries.p1[0];
    let r = redactGameStateForPublic(state);
    expect(r.publicState.cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(r.publicState, r.privateViews.p2).cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(r.publicState, r.privateViews.p1).cards[p1Top]?.card.name).toBe(
      state.cards[p1Top].card.name
    );

    const mmmenon = findInstances(state, (c) => c.card.name === "Mm'menon, the Right Hand")[0];
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: mmmenon.instanceId,
      toZone: 'graveyard',
    });
    r = redactGameStateForPublic(state);
    expect(mergePrivateView(r.publicState, r.privateViews.p1).cards[p1Top]).toBeUndefined();

    // 2. Melek public reveal clears cleanly after RESPOND_UNDO rolls back casting Melek!
    let melekState = makePodSandbox([{ card: MELEK, zone: 'hand' }], [], {
      p1Mana: { C: 4, U: 1, R: 1 },
    });
    const mTop = melekState.zones.libraries.p1[0];
    expect(redactGameStateForPublic(melekState).publicState.cards[mTop]).toBeUndefined();

    const melekCard = findInstances(melekState, (c) => c.card.name === 'Melek, Izzet Paragon')[0];
    melekState = mustApply(melekState, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: melekCard.instanceId,
      targets: [],
    });
    melekState = resolveAllStack(melekState);
    // Melek is on battlefield -> top of p1 library is legally public
    expect(redactGameStateForPublic(melekState).publicState.cards[mTop]?.card.name).toBe(
      melekState.cards[mTop].card.name
    );

    // Request and approve Undo -> rolls back before Melek cast -> top of library MUST be redacted again!
    melekState = mustApply(melekState, { type: 'REQUEST_UNDO', playerId: 'p1' });
    expect(melekState.pendingChoice?.kind).toBe('undo_approval');
    melekState = mustApply(melekState, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: melekState.pendingChoice!.id,
      approved: true,
    });
    const afterUndo = redactGameStateForPublic(melekState);
    expect(afterUndo.publicState.cards[mTop]).toBeUndefined();
    expect(mergePrivateView(afterUndo.publicState, afterUndo.privateViews.p2).cards[mTop]).toBeUndefined();
  });
});

// ============================================================================
// Cluster 4: Nissa, Poppet Stitcher & Havi, the All-Father
// ============================================================================

describe('Marathon CP2 Cluster 4 — Nissa, Poppet Stitcher & Havi, the All-Father', () => {
  it('Nissa, Vastwood Seer front-face landfall trigger stays on Face 0 and transforms into Nissa, Sage Animist at 7+ lands', () => {
    const compiled = compileCard(NISSA_DFC);
    const landfallEff = compiled.effects.find((e) => e.timing === 'triggered' && e.trigger === 'landfall');
    expect(landfallEff).toBeDefined();

    let state = makePodSandbox([
      { card: NISSA_DFC, zone: 'battlefield' },
      { card: CARDS.forest, zone: 'battlefield', count: 6 },
      { card: CARDS.forest, zone: 'hand' },
    ]);
    const nissa = findInstances(state, (c) => c.card.name.startsWith('Nissa, Vastwood Seer'))[0];
    expect(effectBelongsToActiveFace(nissa, landfallEff!)).toBe(true);

    // Play the 7th Forest -> fires Nissa's landfall trigger!
    const handForest = findInstances(state, (c) => c.ownerId === 'p1' && c.card.name === 'Forest' && c.zone === 'hand')[0];
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: handForest.instanceId });
    expect(state.stack.some((s) => s.sourceInstanceId === nissa.instanceId)).toBe(true);

    // Resolve landfall trigger -> Nissa transforms to Face 1 (Nissa, Sage Animist) with 3 starting loyalty!
    state = resolveAllStack(state);
    const updatedNissa = state.cards[nissa.instanceId];
    expect(updatedNissa.zone).toBe('battlefield');
    expect(updatedNissa.activeFaceIndex).toBe(1);
    expect(updatedNissa.counters['loyalty']).toBe(3);

    // Back-face loyalty abilities are now activatable!
    const legal = getLegalActions(state, 'p1');
    expect(legal.activatablePermanentIds).toContain(nissa.instanceId);

    // Front-face-only vs back-face gating check: Fable Chapter III ("transformed as Reflection of Kiki-Jiki") stays Face 0!
    const fableCard: CardData = {
      ...makeCard({
        name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
        oracleText:
          '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this creature attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.\n//\n{1}, {T}: Create a token that\'s a copy of another target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.',
        colors: ['R'],
        colorIdentity: ['R'],
        layout: 'transform',
      }),
      cardFaces: [
        {
          name: 'Fable of the Mirror-Breaker',
          manaCost: '{2}{R}',
          typeLine: 'Enchantment — Saga',
          oracleText:
            'I — Create a 2/2 red Goblin Shaman creature token.\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed as Reflection of Kiki-Jiki.',
          colors: ['R'],
        },
        {
          name: 'Reflection of Kiki-Jiki',
          manaCost: '',
          typeLine: 'Enchantment Creature — Goblin Shaman',
          oracleText:
            "{1}, {T}: Create a token that's a copy of another target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.",
          colors: ['R'],
          power: '2',
          toughness: '2',
        },
      ],
    };
    const fableState = makePodSandbox([{ card: fableCard, zone: 'battlefield' }]);
    const fableInst = findInstances(fableState, (c) => c.card.name.startsWith('Fable of the Mirror-Breaker'))[0];
    expect(
      effectBelongsToActiveFace(fableInst, {
        id: 'saga_ch_3_fable',
        timing: 'triggered',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:transform_self' }],
        description: 'III — Exile Fable of the Mirror-Breaker, then return it transformed as Reflection of Kiki-Jiki.',
        tier: 'scripted',
      })
    ).toBe(true);
    expect(
      effectBelongsToActiveFace(fableInst, {
        id: 'back_face_kiki',
        timing: 'activated',
        actions: [{ type: 'scripted_handler', scriptId: 'v4:copy_creature' }],
        description: "Reflection of Kiki-Jiki: {1}, {T}: Create a token copy of another target nonlegendary creature.",
        tier: 'scripted',
      })
    ).toBe(false);
  });

  it('Poppet Stitcher compiles Face 0 upkeep creature_tokens_gte_3 condition and transforms ONLY at 3+ creature tokens', () => {
    const compiled = compileCard(POPPET_STITCHER_DFC);
    const face0Upkeep = compiled.effects.find(
      (e) =>
        e.timing === 'triggered' &&
        e.trigger === 'upkeep' &&
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.includes('creature_tokens_gte_3'))
    );
    expect(face0Upkeep).toBeDefined();

    // Case A: Only 2 creature tokens + 1 Treasure artifact token (3 total tokens, < 3 creature tokens!) -> MUST NOT transform!
    let stateTwo = makePodSandbox(
      [{ card: POPPET_STITCHER_DFC, zone: 'battlefield' }],
      [],
      { startingStep: 'end_step' }
    );
    for (let i = 0; i < 2; i++) {
      const tid = `zomb_two_${i}`;
      stateTwo.cards[tid] = createTokenCardInstance({
        instanceId: tid,
        controllerId: 'p1',
        name: 'Zombie',
        power: 2,
        toughness: 2,
        colors: ['B'],
        typeLine: 'Token Creature — Zombie',
        turnNumber: stateTwo.turnNumber,
      });
      stateTwo.zones.battlefield.push(tid);
    }
    stateTwo.cards['treas_noncrea_0'] = createTokenCardInstance({
      instanceId: 'treas_noncrea_0',
      controllerId: 'p1',
      name: 'Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Treasure',
      turnNumber: stateTwo.turnNumber,
    });
    stateTwo.zones.battlefield.push('treas_noncrea_0');
    const stitcherTwo = findInstances(stateTwo, (c) => c.card.name.startsWith('Poppet Stitcher'))[0];
    stateTwo = advanceToStep(stateTwo, 'precombat_main', 3); // cycles through p2's turn -> p1's T3 upkeep!
    expect(stateTwo.cards[stitcherTwo.instanceId].activeFaceIndex ?? 0).toBe(0);

    // Case B: 3 creature tokens -> transforms into Poppet Factory (Face 1) on p1's upkeep!
    let stateThree = makePodSandbox(
      [{ card: POPPET_STITCHER_DFC, zone: 'battlefield' }],
      [],
      { startingStep: 'end_step' }
    );
    for (let i = 0; i < 3; i++) {
      const tid = `zomb_three_${i}`;
      stateThree.cards[tid] = createTokenCardInstance({
        instanceId: tid,
        controllerId: 'p1',
        name: 'Zombie',
        power: 2,
        toughness: 2,
        colors: ['B'],
        typeLine: 'Token Creature — Zombie',
        turnNumber: stateThree.turnNumber,
      });
      stateThree.zones.battlefield.push(tid);
    }
    const stitcherThree = findInstances(stateThree, (c) => c.card.name.startsWith('Poppet Stitcher'))[0];
    stateThree = advanceToStep(stateThree, 'precombat_main', 3);
    expect(stateThree.cards[stitcherThree.instanceId].activeFaceIndex).toBe(1);
  });

  it('Havi, the All-Father returns ONLY a legendary creature with STRICTLY LESSER mana value (breaks Hajar/Cadric loop)', () => {
    // Case A: MV 4 legendary dies; GY has non-legendary MV 1, legendary MV 4 (equal!), and legendary MV 2 (lesser!)
    let state = makePodSandbox([
      { card: HAVI_ALL_FATHER, zone: 'battlefield' },
      { card: LEGEND_MV4, zone: 'battlefield' }, // MV 4
      { card: CARDS.llanowarElves, zone: 'graveyard' }, // MV 1 non-legendary -> MUST NOT return
      { card: LEGEND_MV4_B, zone: 'graveyard' }, // MV 4 legendary (equal MV!) -> MUST NOT return
      { card: HAJAR, zone: 'graveyard' }, // MV 2 legendary (< 4) -> MUST return tapped!
    ]);
    const cadric = findInstances(state, (c) => c.card.name === 'Cadric, Soul Kindler')[0];
    const hajar = findInstances(state, (c) => c.card.name === 'Hajar, Loyal Bodyguard')[0];
    const gerrard = findInstances(state, (c) => c.card.name === 'Gerrard, Weatherlight Hero')[0];
    const elf = findInstances(state, (c) => c.card.name === 'Llanowar Elves')[0];

    // Kill Cadric via lethal damage SBA
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: cadric.instanceId,
      toughnessDelta: -10,
    });
    // Resolve Havi's dies trigger
    state = resolveAllStack(state);
    expect(state.cards[hajar.instanceId].zone).toBe('battlefield');
    expect(state.cards[hajar.instanceId].tapped).toBe(true);
    expect(state.cards[gerrard.instanceId].zone).toBe('graveyard');
    expect(state.cards[elf.instanceId].zone).toBe('graveyard');

    // Case B (Loop breaker): Hajar (MV 2) dies while GY only contains non-legendary MV 1 & Hajar itself (MV 2) -> MUST return NOTHING!
    let loopState = makePodSandbox([
      { card: HAVI_ALL_FATHER, zone: 'battlefield' },
      { card: HAJAR, zone: 'battlefield' },
      { card: CARDS.llanowarElves, zone: 'graveyard' }, // MV 1 non-legendary
    ]);
    const hajarLoop = findInstances(loopState, (c) => c.card.name === 'Hajar, Loyal Bodyguard')[0];
    const elfLoop = findInstances(loopState, (c) => c.card.name === 'Llanowar Elves')[0];
    loopState = mustApply(loopState, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: hajarLoop.instanceId,
      toughnessDelta: -10,
    });
    loopState = resolveAllStack(loopState, 15);
    expect(loopState.stack.length).toBe(0);
    // Hajar MUST remain in graveyard (equal MV 2 is NOT strictly lesser!) and non-legendary Elf MUST remain in graveyard!
    expect(loopState.cards[hajarLoop.instanceId].zone).toBe('graveyard');
    expect(loopState.cards[elfLoop.instanceId].zone).toBe('graveyard');
  });
});

// ============================================================================
// Round 2 Adversarial Review Hardening (Items 1–9)
// ============================================================================

describe('Marathon CP2 Round 2 Review Hardening — Layer-4 Conqueror, DFC Attribution, CR 800.4a & CR 708.2', () => {
  it('Charismatic Conqueror honors Layer-4 Mycosynth Lattice, active DFC/MDFC faces, face-down 2/2s, and generic plural opponents ETB', () => {
    const mycosynthLattice = makeCard({
      name: 'Mycosynth Lattice',
      manaCost: '{6}',
      cmc: 6,
      typeLine: 'Artifact',
      oracleText: 'All permanents are artifacts in addition to their other types.',
    });
    const mdfcSpellLand: CardData = {
      ...makeCard({
        name: 'Kazandu Mammoth // Kazandu Valley',
        manaCost: '{1}{G}{G}',
        cmc: 3,
        typeLine: 'Creature — Elephant // Land',
        oracleText: 'Landfall — Whenever a land enters, Kazandu Mammoth gets +2/+2.\n//\nKazandu Valley enters tapped.\n{T}: Add {G}.',
        colors: ['G'],
        power: '3',
        toughness: '3',
        layout: 'modal_dfc',
      }),
      cardFaces: [
        { name: 'Kazandu Mammoth', manaCost: '{1}{G}{G}', typeLine: 'Creature — Elephant', oracleText: '', colors: ['G'], power: '3', toughness: '3' },
        { name: 'Kazandu Valley', manaCost: '', typeLine: 'Land', oracleText: '{T}: Add {G}.', colors: [] },
      ],
    };

    // 1. With Mycosynth Lattice, opponent's untapped Forest IS an Artifact in Layer 4 -> triggers Conqueror!
    let latticeState = makePodSandbox(
      [
        { card: CHARISMATIC_CONQUEROR, zone: 'battlefield' },
        { card: mycosynthLattice, zone: 'battlefield' },
      ],
      []
    );
    latticeState = mustApply(latticeState, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: CARDS.forest,
      zone: 'battlefield',
      tapped: false,
      triggerEtb: true,
    });
    expect(latticeState.stack.some((s) => s.cardName === 'Charismatic Conqueror')).toBe(true);

    // 2. Without Lattice: MDFC back-face Land (activeFaceIndex = 1) does NOT trigger Conqueror; face-down land (2/2 Creature) DOES!
    const baseState = makePodSandbox([{ card: CHARISMATIC_CONQUEROR, zone: 'battlefield' }], []);
    const conq = findInstances(baseState, (c) => c.card.name === 'Charismatic Conqueror')[0];
    const conqEff = compileCard(CHARISMATIC_CONQUEROR).effects.find((e) => e.timing === 'triggered')!;

    const valleyId = 'test_mdfc_valley';
    baseState.cards[valleyId] = {
      ...createTokenCardInstance({
        instanceId: valleyId,
        controllerId: 'p2',
        name: mdfcSpellLand.name,
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: mdfcSpellLand.typeLine,
        turnNumber: 1,
      }),
      card: mdfcSpellLand,
      isToken: false,
      activeFaceIndex: 1,
      tapped: false,
    };
    baseState.zones.battlefield.push(valleyId);
    expect(matchesScriptedTrigger(baseState, conq, conqEff, 'etb', { sourceInstanceId: valleyId, actorPlayerId: 'p2' })).toBe(false);

    // Transformed Nissa (Face 1 Planeswalker) does NOT trigger Conqueror!
    const nissaPwId = 'test_nissa_pw';
    baseState.cards[nissaPwId] = {
      ...baseState.cards[valleyId],
      instanceId: nissaPwId,
      card: NISSA_DFC,
      activeFaceIndex: 1,
      tapped: false,
    };
    baseState.zones.battlefield.push(nissaPwId);
    expect(matchesScriptedTrigger(baseState, conq, conqEff, 'etb', { sourceInstanceId: nissaPwId, actorPlayerId: 'p2' })).toBe(false);

    // Face-down manifested Forest (2/2 Creature per CR 708.2) DOES trigger Conqueror!
    const morphForestId = 'test_morph_forest';
    baseState.cards[morphForestId] = {
      ...baseState.cards[valleyId],
      instanceId: morphForestId,
      card: CARDS.forest,
      activeFaceIndex: undefined,
      faceDown: true,
      tapped: false,
    };
    baseState.zones.battlefield.push(morphForestId);
    expect(matchesScriptedTrigger(baseState, conq, conqEff, 'etb', { sourceInstanceId: morphForestId, actorPlayerId: 'p2' })).toBe(true);

    // 3. Generic ETB fallback handles plural "opponents" + "enters untapped" in verbClauseMatch!
    const pluralWatcher = makeCard({
      name: 'Plural Untapped Watcher',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an artifact your opponents control enters untapped, draw a card.',
    });
    const watcherState = makePodSandbox([{ card: pluralWatcher, zone: 'battlefield' }], []);
    const watcherInst = findInstances(watcherState, (c) => c.card.name === 'Plural Untapped Watcher')[0];
    const watcherEff = {
      id: 'custom_plural_untapped',
      timing: 'triggered' as const,
      trigger: 'etb' as const,
      actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
      description: 'Whenever an artifact your opponents control enters untapped, draw a card.',
      tier: 'scripted' as const,
    };
    const oppUntappedArt = 'opp_untapped_art';
    const oppTappedArt = 'opp_tapped_art';
    const ownUntappedArt = 'own_untapped_art';
    watcherState.cards[oppUntappedArt] = createTokenCardInstance({
      instanceId: oppUntappedArt,
      controllerId: 'p2',
      name: 'Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Treasure',
      tapped: false,
      turnNumber: 1,
    });
    watcherState.cards[oppTappedArt] = createTokenCardInstance({
      instanceId: oppTappedArt,
      controllerId: 'p2',
      name: 'Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Treasure',
      tapped: true,
      turnNumber: 1,
    });
    watcherState.cards[ownUntappedArt] = createTokenCardInstance({
      instanceId: ownUntappedArt,
      controllerId: 'p1',
      name: 'Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Treasure',
      tapped: false,
      turnNumber: 1,
    });
    expect(matchesScriptedTrigger(watcherState, watcherInst, watcherEff, 'etb', { sourceInstanceId: oppUntappedArt, actorPlayerId: 'p2' })).toBe(true);
    expect(matchesScriptedTrigger(watcherState, watcherInst, watcherEff, 'etb', { sourceInstanceId: oppTappedArt, actorPlayerId: 'p2' })).toBe(false);
    expect(matchesScriptedTrigger(watcherState, watcherInst, watcherEff, 'etb', { sourceInstanceId: ownUntappedArt, actorPlayerId: 'p1' })).toBe(false);

    // 4. Mirror-match Conqueror with non-Vampire Haste token (e.g. Chatterfang + Concordant Crossroads Squirrel!) terminates via `enteredPerm.isToken` tap!
    const crossroads = makeCard({
      name: 'Concordant Crossroads',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'World Enchantment',
      oracleText: 'All creatures have haste.',
      colors: ['G'],
    });
    let mirrorSquirrel = makePodSandbox(
      [
        { card: CHARISMATIC_CONQUEROR, zone: 'battlefield' },
        { card: crossroads, zone: 'battlefield' },
      ],
      [{ card: CHARISMATIC_CONQUEROR, zone: 'battlefield' }]
    );
    const sqTok = createTokenCardInstance({
      instanceId: 'sq_haste_tok',
      controllerId: 'p2',
      name: 'Squirrel',
      power: 1,
      toughness: 1,
      colors: ['G'],
      typeLine: 'Token Creature — Squirrel',
      keywords: ['Haste'],
      turnNumber: 1,
    });
    mirrorSquirrel.cards[sqTok.instanceId] = sqTok;
    mirrorSquirrel.zones.battlefield.push(sqTok.instanceId);
    // Fire ETB trigger directly for the non-Vampire Haste Squirrel token -> Conqueror mirror taps the Squirrel token cleanly (0 Vampires spawned, 0 loop)!
    fireTriggers(mirrorSquirrel, 'etb', { sourceInstanceId: sqTok.instanceId, actorPlayerId: 'p2' }, []);
    expect(mirrorSquirrel.stack.some((s) => s.cardName === 'Charismatic Conqueror')).toBe(true);
    mirrorSquirrel = resolveAllStack(mirrorSquirrel, 20);
    expect(mirrorSquirrel.stack.length).toBe(0);
    expect(mirrorSquirrel.cards[sqTok.instanceId].tapped).toBe(true);
    expect(findInstances(mirrorSquirrel, (c) => c.isToken && c.card.name === 'Vampire' && c.zone === 'battlefield').length).toBe(0);
  });

  it('DFC face attribution preserves back-face "transforms into" headers (Ashling) and back-to-front subjects (Ravager -> Huntmaster)', () => {
    const ashlingCard: CardData = {
      ...makeCard({
        name: 'Ashling, Rekindled // Ashling, Rimebound',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Legendary Creature — Elemental // Legendary Creature — Elemental',
        oracleText: 'Discard a card: Transform Ashling.\n//\nWhen this creature transforms into Ashling, Rimebound, put a +1/+1 counter on each Elemental.',
        layout: 'transform',
      }),
      cardFaces: [
        { name: 'Ashling, Rekindled', manaCost: '{1}{R}', typeLine: 'Legendary Creature — Elemental', oracleText: 'Discard a card: Transform Ashling.', colors: ['R'], power: '2', toughness: '2' },
        { name: 'Ashling, Rimebound', manaCost: '', typeLine: 'Legendary Creature — Elemental', oracleText: 'When this creature transforms into Ashling, Rimebound, put a +1/+1 counter on each Elemental.', colors: ['U'], power: '3', toughness: '3' },
      ],
    };
    const huntmasterCard: CardData = {
      ...makeCard({
        name: 'Huntmaster of the Fells // Ravager of the Fells',
        manaCost: '{2}{R}{G}',
        cmc: 4,
        typeLine: 'Creature — Human Werewolf // Creature — Werewolf',
        oracleText: 'At the beginning of each upkeep, if no spells were cast last turn, transform Huntmaster of the Fells.\n//\nAt the beginning of each upkeep, if a player cast two or more spells last turn, transform Ravager of the Fells.',
        layout: 'transform',
      }),
      cardFaces: [
        { name: 'Huntmaster of the Fells', manaCost: '{2}{R}{G}', typeLine: 'Creature — Human Werewolf', oracleText: 'At the beginning of each upkeep, if no spells were cast last turn, transform Huntmaster of the Fells.', colors: ['R', 'G'], power: '2', toughness: '2' },
        { name: 'Ravager of the Fells', manaCost: '', typeLine: 'Creature — Werewolf', oracleText: 'At the beginning of each upkeep, if a player cast two or more spells last turn, transform Ravager of the Fells.', colors: ['R', 'G'], power: '4', toughness: '4' },
      ],
    };

    // stripTransformDestinationNames MUST preserve "when ... transforms into" AND keep owning subject before "into"
    expect(
      stripTransformDestinationNames(
        'when this creature transforms into ashling, rimebound, draw a card.',
        ['ashling, rekindled', 'ashling, rimebound']
      )
    ).toContain('ashling, rimebound');
    const ravagerClean = stripTransformDestinationNames(
      'at the beginning of each upkeep, transform ravager of the fells into huntmaster of the fells, then deal 2 damage.',
      ['huntmaster of the fells', 'ravager of the fells']
    );
    expect(ravagerClean).toContain('ravager of the fells');
    expect(ravagerClean).not.toContain('huntmaster of the fells');
    expect(ravagerClean).toContain('then deal 2 damage');

    const st = makePodSandbox([
      { card: ashlingCard, zone: 'battlefield' },
      { card: huntmasterCard, zone: 'battlefield' },
    ]);
    const ashInst = findInstances(st, (c) => c.card.name.startsWith('Ashling,'))[0];
    const huntInst = findInstances(st, (c) => c.card.name.startsWith('Huntmaster'))[0];

    const ashBackTrig = {
      id: 'ash_back_trig',
      timing: 'triggered' as const,
      actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
      description: 'When this creature transforms into Ashling, Rimebound, draw a card.',
      tier: 'scripted' as const,
    };
    expect(effectBelongsToActiveFace({ ...ashInst, activeFaceIndex: 0 }, ashBackTrig)).toBe(false);
    expect(effectBelongsToActiveFace({ ...ashInst, activeFaceIndex: 1 }, ashBackTrig)).toBe(true);

    const ravagerBackTrig = {
      id: 'ravager_back_trig',
      timing: 'triggered' as const,
      actions: [{ type: 'scripted_handler' as const, scriptId: 'v4:transform_self' }],
      description: 'At the beginning of each upkeep, if a player cast two or more spells last turn, transform Ravager of the Fells into Huntmaster of the Fells.',
      tier: 'scripted' as const,
    };
    expect(effectBelongsToActiveFace({ ...huntInst, activeFaceIndex: 0 }, ravagerBackTrig)).toBe(false);
    expect(effectBelongsToActiveFace({ ...huntInst, activeFaceIndex: 1 }, ravagerBackTrig)).toBe(true);
  });

  it('hasActiveSbaRelevantLayerEffects inspects transformed DFC active faces while keeping simple MDFC Lands fast', () => {
    const weddingDfc: CardData = {
      ...makeCard({
        name: 'Wedding Announcement // Wedding Festivity',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Enchantment // Enchantment',
        oracleText: 'At the beginning of your end step, create a 1/1 Human.\n//\nCreatures you control get +1/+1.',
        colors: ['W'],
        layout: 'transform',
      }),
      cardFaces: [
        { name: 'Wedding Announcement', manaCost: '{2}{W}', typeLine: 'Enchantment', oracleText: 'At the beginning of your end step, create a 1/1 Human.', colors: ['W'] },
        { name: 'Wedding Festivity', manaCost: '', typeLine: 'Enchantment', oracleText: 'Creatures you control get +1/+1.', colors: ['W'] },
      ],
    };
    const mdfcLand: CardData = {
      ...makeCard({
        name: 'Malakir Rebirth // Malakir Mire',
        manaCost: '{B}',
        cmc: 1,
        typeLine: 'Instant // Land',
        oracleText: 'Choose target creature.\n//\nMalakir Mire enters tapped.\n{T}: Add {B}.',
        colors: ['B'],
        layout: 'modal_dfc',
      }),
      cardFaces: [
        { name: 'Malakir Rebirth', manaCost: '{B}', typeLine: 'Instant', oracleText: 'Choose target creature.', colors: ['B'] },
        { name: 'Malakir Mire', manaCost: '', typeLine: 'Land', oracleText: 'Malakir Mire enters tapped.\n{T}: Add {B}.', colors: [] },
      ],
    };

    const stWedding = makePodSandbox([{ card: weddingDfc, zone: 'battlefield' }]);
    const wedInst = findInstances(stWedding, (c) => c.card.name.startsWith('Wedding'))[0];
    wedInst.activeFaceIndex = 1;
    expect(hasActiveSbaRelevantLayerEffects(stWedding)).toBe(true);

    const stMdfc = makePodSandbox([{ card: mdfcLand, zone: 'battlefield' }]);
    const mireInst = findInstances(stMdfc, (c) => c.card.name.startsWith('Malakir'))[0];
    mireInst.activeFaceIndex = 1;
    expect(hasActiveSbaRelevantLayerEffects(stMdfc)).toBe(false);
  });

  it('eliminatePlayer O(N) token cleanup prunes atk.blockerIds, returns exiled_until_leaves cards, and preserves pendingTriggerOrder LKI tokens', () => {
    const state = makePodSandbox(
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
      [],
      { p3: true }
    );
    const p1Bear = findInstances(state, (c) => c.ownerId === 'p1' && c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];

    // Spawn 2 tokens owned by p2: one blocking p1's attacker, one holding a p3 permanent in exile + referenced in pendingTriggerOrder!
    const blkTokId = 'p2_blk_tok';
    const exTokId = 'p2_exile_tok';
    state.cards[blkTokId] = createTokenCardInstance({
      instanceId: blkTokId,
      controllerId: 'p2',
      name: 'Soldier',
      power: 1,
      toughness: 1,
      colors: ['W'],
      typeLine: 'Token Creature — Soldier',
      turnNumber: 1,
    });
    state.cards[exTokId] = createTokenCardInstance({
      instanceId: exTokId,
      controllerId: 'p2',
      name: 'Banishing Token',
      power: 0,
      toughness: 0,
      colors: ['W'],
      typeLine: 'Token Enchantment',
      turnNumber: 1,
    });
    state.zones.battlefield.push(blkTokId, exTokId);

    // Put p1's Bear attacking p3, blocked by p2's token
    state.combat = {
      active: true,
      damageAssigned: false,
      attackers: [
        {
          attackerId: p1Bear.instanceId,
          defendingPlayerId: 'p3',
          blocked: true,
          blockerIds: [blkTokId],
        },
      ],
      blockers: [{ blockerId: blkTokId, blockingAttackerId: p1Bear.instanceId }],
    };

    // Put a p3 permanent in exile linked to `exTokId` via `__exiled_until_leaves`
    const p3Card = findInstances(state, (c) => c.ownerId === 'p3' && c.card.name === 'Grizzly Bears')[0];
    state.zones.libraries.p3 = state.zones.libraries.p3.filter((id) => id !== p3Card.instanceId);
    p3Card.zone = 'exile';
    state.zones.exile.push(p3Card.instanceId);
    setInternalTag(p3Card, 'exiled_until_leaves', exTokId);

    // Put `exTokId` as a sourceInstanceId in p1's pendingTriggerOrder so LKI is preserved
    state.pendingTriggerOrder = {
      id: 'trig_ord_test',
      controllerId: 'p1',
      items: [
        {
          id: 'stk_lki_tok',
          kind: 'triggered_ability',
          sourceInstanceId: exTokId,
          controllerId: 'p1',
          cardName: 'Banishing Token',
          targets: [],
          automationTier: 'compiled',
          createdAtTurn: 1,
        },
      ],
    };

    const evs: string[] = [];
    eliminatePlayer(state, state.players[1], 'life', evs);

    // 7a: Blocker token pruned from surviving attacker's `blockerIds`!
    expect(state.combat.attackers.length).toBe(1);
    expect(state.combat.attackers[0].blockerIds).toEqual([]);
    expect(state.combat.blockers).toEqual([]);
    // 7b: p3's permanent exiled by p2's token returned to battlefield!
    expect(state.cards[p3Card.instanceId].zone).toBe('battlefield');
    expect(state.zones.battlefield).toContain(p3Card.instanceId);
    expect(getInternalTagValue(state.cards[p3Card.instanceId], 'exiled_until_leaves')).toBeNull();
    // 7c: `blkTokId` deleted, while `exTokId` preserved for pendingTriggerOrder LKI!
    expect(state.cards[blkTokId]).toBeUndefined();
    expect(state.cards[exTokId]).toBeDefined();
  });

  it('CR 708.2 face-down Forest is NOT an active land (no Case of the Locked Hothouse privacy leak), getInternalTagValue requires exact TAG_SEP, and interned tokens are frozen', () => {
    const state = makePodSandbox([
      { card: CASE_OF_THE_LOCKED_HOTHOUSE, zone: 'battlefield' },
      { card: CARDS.forest, zone: 'battlefield', count: 7 },
    ]);
    const forests = findInstances(state, (c) => c.ownerId === 'p1' && c.card.name === 'Forest' && c.zone === 'battlefield');
    expect(forests.length).toBe(7);
    // Turn the 7th Forest face-down (Manifested 2/2 creature — NOT a land per CR 708.2!)
    forests[6].faceDown = true;
    expect(isActiveLand(forests[6])).toBe(false);
    expect(isActiveLand(forests[0])).toBe(true);

    // Only 6 face-up lands -> Case of the Locked Hothouse MUST NOT be solved -> library[0] strictly hidden!
    const p1Top = state.zones.libraries.p1[0];
    const r = redactGameStateForPublic(state);
    expect(r.publicState.cards[p1Top]).toBeUndefined();
    expect(mergePrivateView(r.publicState, r.privateViews.p1).cards[p1Top]).toBeUndefined();

    // Polish 1: getInternalTagValue requires exact ' | ' boundary (never matches bare '|' or ' ' inside another tag value!)
    const probeCard = forests[0];
    probeCard.notes = '__sakashima_copy_kws:Flying|__spoof:1 __also_spoof:2 | __real_tag:ok';
    expect(getInternalTagValue(probeCard, 'spoof')).toBeNull();
    expect(getInternalTagValue(probeCard, 'also_spoof')).toBeNull();
    expect(getInternalTagValue(probeCard, 'real_tag')).toBe('ok');

    // Polish 2: Interned token CardData and its arrays are frozen
    const tokA = createTokenCardInstance({
      instanceId: 'frz_a',
      controllerId: 'p1',
      name: 'Vampire',
      power: 1,
      toughness: 1,
      colors: ['W'],
      typeLine: 'Token Creature — Vampire',
      keywords: ['Lifelink'],
      turnNumber: 1,
    });
    const tokB = createTokenCardInstance({
      instanceId: 'frz_b',
      controllerId: 'p1',
      name: 'Vampire',
      power: 1,
      toughness: 1,
      colors: ['W'],
      typeLine: 'Token Creature — Vampire',
      keywords: ['Lifelink'],
      turnNumber: 1,
    });
    expect(tokA.card).toBe(tokB.card);
    expect(Object.isFrozen(tokA.card)).toBe(true);
    expect(Object.isFrozen(tokA.card.keywords)).toBe(true);
    expect(Object.isFrozen(tokA.card.colors)).toBe(true);

    // Polish 3: Glowcap Lantern regex allows trailing period inside quotes
    const lanternPeriod = makeCard({
      name: 'Glowcap Lantern Variant',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has "You may look at the top card of your library any time."',
    });
    let lState = makePodSandbox([
      { card: lanternPeriod, zone: 'battlefield' },
      { card: CARDS.grizzlyBears, zone: 'battlefield' },
    ]);
    const lInst = findInstances(lState, (c) => c.card.name === 'Glowcap Lantern Variant')[0];
    const bInst = findInstances(lState, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    lState = mustApply(lState, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: lInst.instanceId,
      targetId: bInst.instanceId,
    });
    const lTop = lState.zones.libraries.p1[0];
    const lr = redactGameStateForPublic(lState);
    expect(mergePrivateView(lr.publicState, lr.privateViews.p1).cards[lTop]?.card.name).toBe(lState.cards[lTop].card.name);
  });

  it('evaluates Elspeth Indestructible emblem and Anger graveyard Haste even when battlefield kwSources is empty (batchCacheKey)', () => {
    // 1. Elspeth, Knight-Errant emblem grants Indestructible on a board with ZERO battlefield keyword sources
    const elspethState = makePodSandbox([{ card: CARDS.grizzlyBears, zone: 'battlefield' }]);
    const p1Anchor = elspethState.cards[elspethState.players[0].commanders[0]];
    setInternalTag(p1Anchor, 'player_emblems', 'elspeth_knight_errant');
    const bear = findInstances(elspethState, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    expect(getEffectiveKeywords(elspethState, bear.instanceId, null, {})).toContain('Indestructible');
    // SBA with 5 lethal damage marked on 2/2 Bear MUST leave Bear alive on battlefield!
    bear.damageMarked = 5;
    runStateBasedActions(elspethState, []);
    expect(elspethState.zones.battlefield).toContain(bear.instanceId);
    expect(bear.zone).toBe('battlefield');

    // 2. Anger in graveyard + Mountain on battlefield grants Haste even when batchCacheKey has 0 kwSources
    const angerCard = makeCard({
      name: 'Anger',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Creature — Incarnation',
      oracleText: 'Haste\nAs long as Anger is in your graveyard and you control a Mountain, creatures you control have haste.',
      power: '2',
      toughness: '2',
      colors: ['R'],
      keywords: ['Haste'],
    });
    const angerState = makePodSandbox([
      { card: angerCard, zone: 'graveyard' },
      { card: CARDS.mountain, zone: 'battlefield' },
      { card: CARDS.grizzlyBears, zone: 'battlefield' },
    ]);
    const angerBear = findInstances(angerState, (c) => c.card.name === 'Grizzly Bears' && c.zone === 'battlefield')[0];
    expect(getEffectiveKeywords(angerState, angerBear.instanceId, null, {})).toContain('Haste');
  });

  it('guards targeted-only Overload spells like Damn in getLegalActions and bot decisions (never advertises unpayable Overload)', () => {
    const damn = makeCard({
      name: 'Damn',
      manaCost: '{B}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: "Destroy target creature. It can't be regenerated.\nOverload {2}{W}{W}",
      colors: ['B'],
      colorIdentity: ['W', 'B'],
    });

    // 4 Plains & 0 Swamps + opponent creature -> Damn MUST NOT be in castableSpellIds and bot MUST NOT emit illegal cast
    const plainsOnly = makePodSandbox(
      [
        { card: damn, zone: 'hand' },
        { card: CARDS.plains, zone: 'battlefield', count: 4 },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }],
      { p1Bot: true }
    );
    const damnId = findInstances(plainsOnly, (c) => c.card.name === 'Damn')[0].instanceId;
    expect(getLegalActions(plainsOnly, 'p1').castableSpellIds).not.toContain(damnId);
    const botAct = computeBotAction(plainsOnly, 'p1');
    expect(botAct?.type === 'CAST_SPELL' && botAct.instanceId === damnId).toBe(false);

    // 2 Swamps + opponent creature -> Damn IS castable for its base {B}{B} cost
    const swampsOk = makePodSandbox(
      [
        { card: damn, zone: 'hand' },
        { card: CARDS.swamp, zone: 'battlefield', count: 2 },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }]
    );
    const damnOkId = findInstances(swampsOk, (c) => c.card.name === 'Damn')[0].instanceId;
    expect(getLegalActions(swampsOk, 'p1').castableSpellIds).toContain(damnOkId);
  });

  it('enforces CR 601.2c single-target legality for base-only Overload spells (Cyclonic Rift & Vandalblast) while allowing targetless Overload', () => {
    const hexproofBear = makeCard({
      name: 'Gladecover Scout',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Creature — Elf Scout',
      oracleText: 'Hexproof',
      power: '1',
      toughness: '1',
      colors: ['G'],
      keywords: ['Hexproof'],
    });

    // 1a. Base-only Cyclonic Rift (2 Islands) vs opponent with ONLY basic Forest -> NOT castable!
    const riftNoTgt = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [{ card: CARDS.forest, zone: 'battlefield' }]
    );
    const riftNoTgtId = findInstances(riftNoTgt, (c) => c.card.name === 'Cyclonic Rift')[0].instanceId;
    expect(getLegalActions(riftNoTgt, 'p1').castableSpellIds).not.toContain(riftNoTgtId);

    // 1b. Base-only Cyclonic Rift (2 Islands) vs opponent with Hexproof creature + Forest -> NOT castable!
    const riftHex = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [
        { card: CARDS.forest, zone: 'battlefield' },
        { card: hexproofBear, zone: 'battlefield' },
      ]
    );
    const riftHexId = findInstances(riftHex, (c) => c.card.name === 'Cyclonic Rift')[0].instanceId;
    expect(getLegalActions(riftHex, 'p1').castableSpellIds).not.toContain(riftHexId);

    // 1c. Base-only Cyclonic Rift (2 Islands) vs opponent with targetable Grizzly Bears -> IS castable!
    const riftWithTgt = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 2 },
      ],
      [{ card: CARDS.grizzlyBears, zone: 'battlefield' }]
    );
    const riftWithTgtId = findInstances(riftWithTgt, (c) => c.card.name === 'Cyclonic Rift')[0].instanceId;
    expect(getLegalActions(riftWithTgt, 'p1').castableSpellIds).toContain(riftWithTgtId);

    // 1d. Overloaded Cyclonic Rift (7 Islands) vs opponent with ONLY Forest -> IS castable (CR 702.96a: 0 targets needed)!
    const riftOverload = makePodSandbox(
      [
        { card: CYCLONIC_RIFT, zone: 'hand' },
        { card: CARDS.island, zone: 'battlefield', count: 7 },
      ],
      [{ card: CARDS.forest, zone: 'battlefield' }]
    );
    const riftOvId = findInstances(riftOverload, (c) => c.card.name === 'Cyclonic Rift')[0].instanceId;
    expect(getLegalActions(riftOverload, 'p1').castableSpellIds).toContain(riftOvId);

    // 2a. Base-only Vandalblast (1 Mountain) vs opponent with ONLY Forest -> NOT castable!
    const vbNoTgt = makePodSandbox(
      [
        { card: VANDALBLAST, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 1 },
      ],
      [{ card: CARDS.forest, zone: 'battlefield' }]
    );
    const vbNoTgtId = findInstances(vbNoTgt, (c) => c.card.name === 'Vandalblast')[0].instanceId;
    expect(getLegalActions(vbNoTgt, 'p1').castableSpellIds).not.toContain(vbNoTgtId);

    // 2b. Base-only Vandalblast (1 Mountain) vs opponent with Sol Ring -> IS castable!
    const vbWithTgt = makePodSandbox(
      [
        { card: VANDALBLAST, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 1 },
      ],
      [{ card: CARDS.solRing, zone: 'battlefield' }]
    );
    const vbWithTgtId = findInstances(vbWithTgt, (c) => c.card.name === 'Vandalblast')[0].instanceId;
    expect(getLegalActions(vbWithTgt, 'p1').castableSpellIds).toContain(vbWithTgtId);

    // 2c. Overloaded Vandalblast (5 Mountains) vs opponent with ONLY Forest -> IS castable!
    const vbOverload = makePodSandbox(
      [
        { card: VANDALBLAST, zone: 'hand' },
        { card: CARDS.mountain, zone: 'battlefield', count: 5 },
      ],
      [{ card: CARDS.forest, zone: 'battlefield' }]
    );
    const vbOvId = findInstances(vbOverload, (c) => c.card.name === 'Vandalblast')[0].instanceId;
    expect(getLegalActions(vbOverload, 'p1').castableSpellIds).toContain(vbOvId);
  });
});
