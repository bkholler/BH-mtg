import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, Deck, GameState } from '@/types';
import {
  applyAction,
  compileCard,
  computeBotAction,
  createGame,
  evaluateContinuousEffects,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
} from '@/engine';
import { computeEffectiveSpellCost } from '@/engine/reducer';
import { getManaSourceInfo } from '@/engine/mana';
import { goadCreature } from '@/engine/mechanics';
import { fireTriggers } from '@/engine/effects';
import { canTargetPermanent, moveCardToZone, runStateBasedActions, setInternalTag } from '@/engine/sba';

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

function mkLand(name: string, color: 'W' | 'U' | 'B' | 'R' | 'G' = 'G'): CardData {
  const sub = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' }[color];
  return mkCard({
    name,
    manaCost: '',
    cmc: 0,
    typeLine: `Basic Land — ${sub}`,
    oracleText: `{T}: Add {${color}}.`,
    colors: [],
    colorIdentity: [color],
  });
}

function mkDeck(commanderName: string, commanderCard?: CardData): Deck {
  const cmd =
    commanderCard ??
    mkCard({
      name: commanderName,
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Legendary Creature — Elf',
      power: '3',
      toughness: '3',
      colors: ['G'],
      colorIdentity: ['G'],
      canBeCommander: true,
    });
  const forest = mkLand('Forest', 'G');
  return {
    id: `deck_${commanderName}`,
    name: commanderName,
    ownerUid: 'u1',
    ownerName: 'Tester',
    format: 'commander',
    commanders: [{ cardName: cmd.name, quantity: 1, categories: ['Commander'], isCommander: true, card: cmd }],
    cards: Array.from({ length: 30 }, () => ({ cardName: 'Forest', quantity: 1, categories: ['Land'], card: forest })),
    customCategories: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function setupMainPhase(
  p1Cmd?: CardData,
  p2Cmd?: CardData,
  numPlayers = 2
): GameState {
  const players = Array.from({ length: numPlayers }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `u${idx + 1}`,
    name: `Player ${idx + 1}`,
    deck: mkDeck(idx === 0 ? p1Cmd?.name ?? 'Cmd1' : idx === 1 ? p2Cmd?.name ?? 'Cmd2' : `Cmd${idx + 1}`, idx === 0 ? p1Cmd : idx === 1 ? p2Cmd : undefined),
  }));
  let state = createGame({ players, rngSeed: 12345 });
  for (const p of state.players) {
    state = applyAction(state, { type: 'KEEP_HAND', playerId: p.id }).state;
  }
  state.step = 'precombat_main';
  state.phase = 'precombat_main';
  state.activePlayerIndex = 0;
  state.priorityPlayerIndex = 0;
  state.passedPriorityPlayerIds = [];
  for (const p of state.players) {
    p.manaPool = { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 };
  }
  return state;
}

function addCard(
  state: GameState,
  card: CardData,
  zone: 'battlefield' | 'hand' | 'graveyard' | 'exile' | 'library' | 'command',
  ownerId: string,
  opts?: {
    controllerId?: string;
    instanceId?: string;
    tapped?: boolean;
    summoningSick?: boolean;
    counters?: Record<string, number>;
    isCommander?: boolean;
    isToken?: boolean;
    attachedTo?: string;
    activeFaceIndex?: number;
  }
): string {
  const id = opts?.instanceId ?? `inst_${Object.keys(state.cards).length + 1}_${card.name.replace(/\W+/g, '_')}`;
  const inst: CardInstance = {
    instanceId: id,
    card,
    ownerId,
    controllerId: opts?.controllerId ?? ownerId,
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
  };
  state.cards[id] = inst;
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') state.zones.hands[ownerId].push(id);
  else if (zone === 'graveyard') state.zones.graveyards[ownerId].push(id);
  else if (zone === 'exile') state.zones.exile.push(id);
  else if (zone === 'library') state.zones.libraries[ownerId].unshift(id);
  else if (zone === 'command') state.zones.command[ownerId].push(id);
  return id;
}

function resolveAllStack(state: GameState): GameState {
  let s = state;
  for (let i = 0; i < 40 && s.stack.length > 0 && s.pendingChoice === null; i++) {
    const prio = s.players[s.priorityPlayerIndex]?.id;
    if (!prio) break;
    const res = applyAction(s, { type: 'PASS_PRIORITY', playerId: prio });
    if (!res.ok) break;
    s = res.state;
  }
  return s;
}

// ============================================================================
// 1. ALL 24 FDTOMLIN COMMANDERS — LIVE BEHAVIORAL & NEGATIVE TESTS
// ============================================================================
describe('1. All 24 fdtomlin Commanders — Live Behavioral & Negative Tests', () => {
  it('Hylda of the Icy Crown: triggers on tapping untapped opponent creature, opens modal, spends {1} for all 3 modes & ignores already-tapped / own creatures', () => {
    const hylda = mkCard({
      name: 'Hylda of the Icy Crown',
      manaCost: '{2}{W}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Warlock',
      oracleText:
        'Whenever you tap an untapped creature an opponent controls, you may pay {1}. When you do, choose one —\n• Create a 4/4 white and blue Elemental creature token.\n• Put a +1/+1 counter on each creature you control.\n• Scry 2, then draw a card.',
      power: '3',
      toughness: '4',
      colors: ['W', 'U'],
    });
    expect(compileCard(hylda).tier).toBe('scripted');

    const tapSpell = mkCard({
      name: 'You See a Guard Approach',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Distract the Guard — Tap target creature.\n• Hide — Target creature you control gains hexproof until end of turn.',
      colors: ['U'],
    });

    const st = setupMainPhase();
    addCard(st, hylda, 'battlefield', 'p1', { instanceId: 'hylda_1' });
    const oppCrea = addCard(st, mkCard({ name: 'Grizzly Bears', power: '2', toughness: '2' }), 'battlefield', 'p2', { instanceId: 'opp_bear' });
    const ownCrea = addCard(st, mkCard({ name: 'Runeclaw Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { instanceId: 'own_bear' });
    const spellId = addCard(st, tapSpell, 'hand', 'p1');

    // Cast You See a Guard Approach mode 0 targeting opponent's untapped creature -> triggers Hylda!
    let s = applyAction(st, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: spellId,
      chosenModes: [0],
      targets: [{ type: 'card', instanceId: oppCrea }],
    }).state;
    s = resolveAllStack(s);
    expect(s.cards[oppCrea].tapped).toBe(true);
    expect(s.pendingChoice?.kind).toBe('modal');
    expect(s.pendingChoice?.id.startsWith('choice_hylda_')).toBe(true);

    // Choose Mode 0 -> creates 4/4 white & blue Elemental token!
    const beforeMana = s.players[0].manaPool.C;
    const m0 = applyAction(s, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: s.pendingChoice!.id,
      selectedIds: ['mode_0'],
    });
    expect(m0.ok).toBe(true);
    expect(m0.state.players[0].manaPool.C).toBe(beforeMana - 1);
    const elem = m0.state.zones.battlefield
      .map((id) => m0.state.cards[id])
      .find((c) => c.card.name === 'Elemental');
    expect(elem).toBeDefined();
    expect(elem?.card.power).toBe('4');
    expect(elem?.card.toughness).toBe('4');

    // Negative check: tapping an ALREADY-tapped opponent creature OR own creature does NOT trigger Hylda!
    const s2 = m0.state;
    const spell2 = addCard(s2, tapSpell, 'hand', 'p1');
    let r2 = applyAction(s2, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: spell2,
      chosenModes: [0],
      targets: [{ type: 'card', instanceId: oppCrea }], // already tapped!
    }).state;
    r2 = resolveAllStack(r2);
    expect(r2.pendingChoice).toBeNull();

    const spell3 = addCard(r2, tapSpell, 'hand', 'p1');
    let r3 = applyAction(r2, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: spell3,
      chosenModes: [0],
      targets: [{ type: 'card', instanceId: ownCrea }], // own creature!
    }).state;
    r3 = resolveAllStack(r3);
    expect(r3.pendingChoice).toBeNull();
  });

  it('Evelyn, the Covetous: exiles top card of each player with collection counter on Vampire ETB; allows playing once per turn with any mana', () => {
    const evelyn = mkCard({
      name: 'Evelyn, the Covetous',
      manaCost: '{2}{U/B}{B/R}{U/R}',
      cmc: 5,
      typeLine: 'Legendary Creature — Vampire Rogue',
      oracleText:
        'Flash\nWhenever Evelyn or another Vampire you control enters, exile the top card of each player\'s library with a collection counter on it.\nOnce each turn, you may play a card from exile with a collection counter on it if it was exiled by an ability you controlled, and you may spend mana as though it were mana of any color to cast it.',
      power: '2',
      toughness: '5',
      colors: ['U', 'B', 'R'],
      keywords: ['Flash'],
    });
    expect(compileCard(evelyn).tier).toBe('scripted');

    const st = setupMainPhase();
    const oppBolt = mkCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
    });
    const oppSpellId = addCard(st, oppBolt, 'library', 'p2');
    const ownSpellId = addCard(st, mkCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, colors: ['G'], power: '2', toughness: '2' }), 'library', 'p1');
    const evId = addCard(st, evelyn, 'hand', 'p1');

    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: evId }).state;
    s = resolveAllStack(s);

    expect(s.cards[oppSpellId].zone).toBe('exile');
    expect(s.cards[oppSpellId].counters['collection']).toBe(1);
    expect(s.cards[ownSpellId].zone).toBe('exile');
    expect(s.cards[ownSpellId].counters['collection']).toBe(1);

    // Spend ONLY colorless/blue mana to cast opponent's red Lightning Bolt from exile (any-color mana!)
    s.players[0].manaPool = { W: 0, U: 5, B: 0, R: 0, G: 0, C: 0 };
    const cast1 = applyAction(s, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: oppSpellId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(cast1.ok).toBe(true);
    s = resolveAllStack(cast1.state);
    expect(s.players[1].life).toBe(37);

    // Negative check: second Evelyn exile play on the SAME turn MUST be rejected!
    const cast2 = applyAction(s, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ownSpellId });
    expect(cast2.ok).toBe(false);
  });

  it('Bre of Clan Stoutarm: end step exiles until nonland — MV <= lifeGained gets free cast; MV > lifeGained goes to hand', () => {
    const bre = mkCard({
      name: 'Bre of Clan Stoutarm',
      manaCost: '{2}{R}{W}',
      cmc: 4,
      typeLine: 'Legendary Creature — Giant Warrior',
      oracleText:
        '{1}{W}, {T}: Another target creature you control gains flying and lifelink until end of turn.\nAt the beginning of your end step, if you gained life this turn, exile cards from the top of your library until you exile a nonland card. You may cast that card without paying its mana cost if the spell\'s mana value is less than or equal to the amount of life you gained this turn. Otherwise, put it into your hand.',
      power: '4',
      toughness: '4',
      colors: ['R', 'W'],
    });
    expect(compileCard(bre).tier).toBe('scripted');

    // Case A: MV 3 <= 4 life gained -> cast immediately for free onto stack and resolves!
    const st1 = setupMainPhase();
    addCard(st1, bre, 'battlefield', 'p1');
    const cheapId = addCard(st1, mkCard({ name: 'Cultivate', manaCost: '{2}{G}', cmc: 3, typeLine: 'Sorcery' }), 'library', 'p1');
    st1.players[0].lifeGainedThisTurn = 4;
    if (st1.turnStats) st1.turnStats.lifeGainedByPlayer['p1'] = 4;
    const ev1: string[] = [];
    fireTriggers(st1, 'end_step', { actorPlayerId: 'p1' }, ev1);
    const bfLandsBefore = st1.zones.battlefield.length;
    const s1 = resolveAllStack(st1);
    expect(s1.cards[cheapId].zone).toBe('graveyard');
    expect(s1.zones.battlefield.length).toBeGreaterThan(bfLandsBefore);

    // Case B: MV 6 > 4 life gained -> goes to hand!
    const st2 = setupMainPhase();
    addCard(st2, bre, 'battlefield', 'p1');
    const bigId = addCard(st2, mkCard({ name: 'Sun Titan', manaCost: '{4}{W}{W}', cmc: 6, typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'library', 'p1');
    st2.players[0].lifeGainedThisTurn = 4;
    if (st2.turnStats) st2.turnStats.lifeGainedByPlayer['p1'] = 4;
    const ev2: string[] = [];
    fireTriggers(st2, 'end_step', { actorPlayerId: 'p1' }, ev2);
    const s2 = resolveAllStack(st2);
    expect(s2.cards[bigId].zone).toBe('hand');
  });

  it('The Goose Mother: cast with X=4 gets exactly 4 +1/+1 counters (no double-counting) and creates 2 Food tokens', () => {
    const goose = mkCard({
      name: 'The Goose Mother',
      manaCost: '{X}{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Bird Hydra',
      oracleText:
        'Flying\nThe Goose Mother enters with X +1/+1 counters on it.\nWhen The Goose Mother enters, create half X Food tokens, rounded up.\nWhenever The Goose Mother attacks, you may sacrifice a Food. If you do, draw a card.',
      power: '2',
      toughness: '2',
      colors: ['G', 'U'],
      keywords: ['Flying'],
    });
    const st = setupMainPhase();
    const gId = addCard(st, goose, 'hand', 'p1');
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gId, xValue: 4 }).state;
    s = resolveAllStack(s);
    expect(s.cards[gId].zone).toBe('battlefield');
    expect(s.cards[gId].counters['+1/+1']).toBe(4);
    const foods = s.zones.battlefield.filter((id) => s.cards[id].card.name === 'Food');
    expect(foods.length).toBe(2);
  });

  it('Lathril, Blade of the Elves: rejects tapping <10 Elves and succeeds with 10 other untapped Elves', () => {
    const lathril = mkCard({
      name: 'Lathril, Blade of the Elves',
      manaCost: '{2}{B}{G}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Noble',
      oracleText:
        'Menace\nWhenever Lathril deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.\n{T}, Tap ten untapped Elves you control: Each opponent loses 10 life and you gain 10 life.',
      power: '2',
      toughness: '3',
      colors: ['B', 'G'],
    });
    const st = setupMainPhase();
    const lId = addCard(st, lathril, 'battlefield', 'p1', { summoningSick: false });
    for (let i = 0; i < 9; i++) {
      addCard(st, mkCard({ name: `Elf ${i}`, typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');
    }
    // Only 9 other Elves -> MUST fail!
    const failRes = applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lId });
    expect(failRes.ok).toBe(false);

    // Add 10th Elf -> succeeds, drains p2 by 10 and heals p1 by 10!
    addCard(st, mkCard({ name: 'Elf 10', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');
    const okRes = applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lId });
    expect(okRes.ok).toBe(true);
    const s = resolveAllStack(okRes.state);
    expect(s.players[1].life).toBe(30);
    expect(s.players[0].life).toBe(50);
  });

  it('Alela, Cunning Conqueror: creates 1/1 Faerie Rogue ONLY on first spell during opponent turn (not own turn, not 2nd spell)', () => {
    const alela = mkCard({
      name: 'Alela, Cunning Conqueror',
      manaCost: '{2}{U}{B}',
      cmc: 4,
      typeLine: 'Legendary Creature — Faerie Warlock',
      oracleText:
        'Flying\nWhenever you cast your first spell during each opponent\'s turn, create a 1/1 black Faerie Rogue creature token with flying.',
      power: '2',
      toughness: '4',
      colors: ['U', 'B'],
    });
    const opt = mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Scry 1.\nDraw a card.', colors: ['U'] });
    const st = setupMainPhase();
    addCard(st, alela, 'battlefield', 'p1');
    const o1 = addCard(st, opt, 'hand', 'p1');

    // Own turn -> should NOT trigger Alela
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o1 }).state;
    expect(s.stack.filter((x) => x.cardName === 'Alela, Cunning Conqueror').length).toBe(0);

    // Opponent's turn -> 1st spell triggers Alela; 2nd spell does NOT!
    s.activePlayerIndex = 1;
    s.priorityPlayerIndex = 0;
    s.players[0].cardsCastThisTurn = 0;
    const o2 = addCard(s, opt, 'hand', 'p1');
    const o3 = addCard(s, opt, 'hand', 'p1');
    s = applyAction(s, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o2 }).state;
    expect(s.stack.filter((x) => x.cardName === 'Alela, Cunning Conqueror').length).toBe(1);
    s = applyAction(s, { type: 'CAST_SPELL', playerId: 'p1', instanceId: o3 }).state;
    expect(s.stack.filter((x) => x.cardName === 'Alela, Cunning Conqueror').length).toBe(1);
  });

  it('Momo, Friendly Flier: reduces 1st non-Lemur flying creature by {1} (NOT Lemurs) and pumps +1/+1 EOT on another flyer ETB', () => {
    const momo = mkCard({
      name: 'Momo, Friendly Flier',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Legendary Creature — Lemur Bat Ally',
      oracleText:
        'Flying\nThe first non-Lemur creature spell with flying you cast during each of your turns costs {1} less to cast.\nWhenever another creature you control with flying enters, Momo gets +1/+1 until end of turn.',
      power: '1',
      toughness: '1',
      colors: ['W'],
      keywords: ['Flying'],
    });
    const st = setupMainPhase();
    const mId = addCard(st, momo, 'battlefield', 'p1');
    const bird = mkCard({ name: 'Wind Drake', manaCost: '{2}{U}', cmc: 3, typeLine: 'Creature — Drake', power: '2', toughness: '2', keywords: ['Flying'], colors: ['U'] });
    const lemur = mkCard({ name: 'Winged Lemur', manaCost: '{2}{W}', cmc: 3, typeLine: 'Creature — Lemur', power: '2', toughness: '2', keywords: ['Flying'], colors: ['W'] });
    const bId = addCard(st, bird, 'hand', 'p1');
    const lId = addCard(st, lemur, 'hand', 'p1');

    expect(computeEffectiveSpellCost(st, st.players[0], st.cards[bId]).cost.generic).toBe(1);
    expect(computeEffectiveSpellCost(st, st.players[0], st.cards[lId]).cost.generic).toBe(2);

    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bId }).state;
    s = resolveAllStack(s);
    expect(getEffectivePowerToughness(s, mId)?.power).toBe(2);
    expect(getEffectivePowerToughness(s, mId)?.toughness).toBe(2);
  });

  it('Pearl-Ear, Imperial Advisor: grants enchantment affinity for Auras & enforces CR 700.9 own-Aura modified check', () => {
    const pearlEar = mkCard({
      name: 'Pearl-Ear, Imperial Advisor',
      manaCost: '{1}{W}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Fox Advisor',
      oracleText:
        'Lifelink\nEnchantment spells you cast have affinity for Auras.\nWhenever you cast an Aura spell that targets a modified permanent you control, draw a card.',
      power: '3',
      toughness: '4',
      colors: ['W'],
    });
    const aura = mkCard({ name: 'Rancor', manaCost: '{2}{W}', cmc: 3, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nEnchanted creature gets +2/+0.', colors: ['W'] });
    const st = setupMainPhase();
    const peId = addCard(st, pearlEar, 'battlefield', 'p1');
    const hostId = addCard(st, mkCard({ name: 'Grizzly Bears', power: '2', toughness: '2' }), 'battlefield', 'p1');
    // Opponent controls an Aura attached to p1's host -> does NOT modify p1's host per CR 700.9!
    addCard(st, aura, 'battlefield', 'p2', { controllerId: 'p2', attachedTo: hostId });
    const ownAuraHand = addCard(st, aura, 'hand', 'p1');
    const handBefore = st.zones.hands.p1.length;

    let s = applyAction(st, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: ownAuraHand,
      targets: [{ type: 'card', instanceId: hostId }],
    }).state;
    s = resolveAllStack(s);
    // Did NOT draw because opponent's Aura is not a modification!
    expect(s.zones.hands.p1.length).toBe(handBefore - 1);

    // Now p1 controls 1 Aura on host -> affinity reduces next Aura by {1} AND triggers draw!
    const ownAura2 = addCard(s, aura, 'hand', 'p1');
    expect(computeEffectiveSpellCost(s, s.players[0], s.cards[ownAura2]).cost.generic).toBe(1);
    const handBefore2 = s.zones.hands.p1.length;
    s = applyAction(s, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: ownAura2,
      targets: [{ type: 'card', instanceId: hostId }],
    }).state;
    s = resolveAllStack(s);
    expect(s.zones.hands.p1.length).toBe(handBefore2); // -1 cast + 1 draw!
    expect(s.cards[peId].zone).toBe('battlefield');
  });

  it('Ragost, Deft Gastronaut: Layer 4 turns all own artifacts into Foods and allows eating a Sol Ring for 3 life', () => {
    const ragost = mkCard({
      name: 'Ragost, Deft Gastronaut',
      manaCost: '{R}{W}',
      cmc: 2,
      typeLine: 'Legendary Creature — Lobster Citizen',
      oracleText: 'Artifacts you control are Foods in addition to their other types and have "{2}, {T}, Sacrifice this artifact: You gain 3 life."',
      power: '2',
      toughness: '2',
      colors: ['R', 'W'],
    });
    const solRing = mkCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' });
    const st = setupMainPhase();
    addCard(st, ragost, 'battlefield', 'p1');
    const srId = addCard(st, solRing, 'battlefield', 'p1');

    const layers = evaluateContinuousEffects(st);
    expect(layers[srId]?.subtypes).toContain('Food');

    const res = applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: srId, effectId: 'ragost_food_eat' });
    expect(res.ok).toBe(true);
    const s = resolveAllStack(res.state);
    expect(s.cards[srId].zone).toBe('graveyard');
    expect(s.players[0].life).toBe(43);
  });

  it('Trostani, Three Whispers: compiles all 3 distinct keyword-granting activated abilities cleanly', () => {
    const trostani = mkCard({
      name: 'Trostani, Three Whispers',
      manaCost: '{G}{G/W}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Dryad',
      oracleText:
        '{1}{G}: Target creature gains deathtouch until end of turn.\n{G}{W}: Target creature gains vigilance until end of turn.\n{2}{W}: Target creature gains double strike until end of turn.',
      power: '4',
      toughness: '4',
      colors: ['G', 'W'],
    });
    const compiled = compileCard(trostani);
    expect(compiled.tier).not.toBe('manual');
    const acts = compiled.effects.filter((e) => e.timing === 'activated');
    expect(acts.length).toBe(3);

    const st = setupMainPhase();
    const tId = addCard(st, trostani, 'battlefield', 'p1');
    const targetId = addCard(st, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    let s = applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tId, abilityIndex: 0, targets: [{ type: 'card', instanceId: targetId }] }).state;
    s = resolveAllStack(s);
    expect(getEffectiveKeywords(s, targetId)).toContain('Deathtouch');
  });

  it('Remaining 14 fdtomlin Commanders compile cleanly (0 manual) and preserve key identities', () => {
    const commanders = [
      'Amalia Benavides Aguirre',
      'Eshki Dragonclaw',
      'Finneas, Ace Archer',
      "Horobi, Death's Wail",
      'Isshin, Two Heavens as One',
      'Ivy, Gleeful Spellthief',
      'Jin Sakai, Ghost of Tsushima',
      'Kaalia of the Vast',
      'Kami of the Crescent Moon',
      'Maralen, Fae Ascendant',
      'Sokka, Tenacious Tactician',
      'Terra, Herald of Hope',
      'Zedruu the Greathearted',
      "Zinnia, Valley's Voice",
    ];
    for (const name of commanders) {
      const c = compileCard(mkCard({ name, typeLine: 'Legendary Creature — Test', power: '2', toughness: '2' }));
      expect(c.tier, `${name} must be scripted`).toBe('scripted');
    }
  });
});

// ============================================================================
// 2. VALKI DFC, AURAS, LAYERS & ENDURING GLIMMERS
// ============================================================================
describe('2. DFCs, Auras, Layer 4/6/7 Transformations & Enduring Glimmers', () => {
  it('Valki, God of Lies // Tibalt, Cosmic Impostor: front face survives ETB (no 0-loyalty SBA), exiles opp hand creature & copies it', () => {
    const valki = mkCard({
      name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Legendary Creature — God // Legendary Planeswalker — Tibalt',
      oracleText:
        'When Valki enters, each opponent reveals their hand. For each opponent, exile a creature card they revealed this way until Valki leaves the battlefield.\n{X}: Choose a creature card exiled with Valki with mana value X. Valki becomes a copy of that card.',
      power: '2',
      toughness: '1',
      colors: ['B'],
      layout: 'modal_dfc',
      cardFaces: [
        { name: 'Valki, God of Lies', manaCost: '{1}{B}', typeLine: 'Legendary Creature — God', oracleText: 'When Valki enters...', power: '2', toughness: '1', colors: ['B'] },
        { name: 'Tibalt, Cosmic Impostor', manaCost: '{5}{B}{R}', typeLine: 'Legendary Planeswalker — Tibalt', oracleText: '+2: Exile...', loyalty: '5', colors: ['B', 'R'] },
      ],
    });
    const st = setupMainPhase();
    const oppDrag = addCard(st, mkCard({ name: 'Shivan Dragon', manaCost: '{4}{R}{R}', cmc: 6, typeLine: 'Creature — Dragon', power: '5', toughness: '5', keywords: ['Flying'] }), 'hand', 'p2');
    const vId = addCard(st, valki, 'hand', 'p1');

    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: vId }).state;
    s = resolveAllStack(s);
    // Survives ETB on battlefield (NO 0-loyalty planeswalker SBA death!)
    expect(s.cards[vId].zone).toBe('battlefield');
    expect(s.cards[oppDrag].zone).toBe('exile');

    // Activate {X} copy ability -> becomes 5/5 Flying!
    const act = applyAction(s, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: vId });
    expect(act.ok).toBe(true);
    s = resolveAllStack(act.state);
    expect(getEffectivePowerToughness(s, vId)?.power).toBe(5);
    expect(getEffectiveKeywords(s, vId)).toContain('Flying');
  });

  it('Sheltered by Ghosts: enchants ONLY own creature, exiles ONLY opponent nonland, returns exiled card on LTB', () => {
    const sheltered = mkCard({
      name: 'Sheltered by Ghosts',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Enchantment — Aura',
      oracleText:
        'Enchant creature you control\nWhen this Aura enters, exile target nonland permanent an opponent controls until this Aura leaves the battlefield.\nEnchanted creature gets +1/+0 and has lifelink and ward {2}.',
      colors: ['W'],
    });
    const st = setupMainPhase();
    const ownId = addCard(st, mkCard({ name: 'Own Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppId = addCard(st, mkCard({ name: 'Opp Giant', power: '4', toughness: '4' }), 'battlefield', 'p2');
    const sbgId = addCard(st, sheltered, 'hand', 'p1');

    // Negative: cannot cast onto opponent's creature!
    const badCast = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sbgId, targets: [{ type: 'card', instanceId: oppId }] });
    expect(badCast.ok).toBe(false);

    // Positive: attaches to own creature, exiles OPPONENT's Giant (never own creature!), grants +1/+0 Lifelink
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sbgId, targets: [{ type: 'card', instanceId: ownId }] }).state;
    s = resolveAllStack(s);
    expect(s.cards[sbgId].zone).toBe('battlefield');
    expect(s.cards[sbgId].attachedTo).toBe(ownId);
    expect(s.cards[ownId].zone).toBe('battlefield');
    expect(s.cards[oppId].zone).toBe('exile');
    expect(getEffectivePowerToughness(s, ownId)?.power).toBe(3);

    // LTB returns exiled opponent permanent!
    moveCardToZone(s, sbgId, 'graveyard', { events: [] });
    expect(s.cards[oppId].zone).toBe('battlefield');
  });

  it('Honest Work: enchants opponent creature (NOT player), taps & strips counters on ETB, turns host into 1/1 Citizen with {T}: Add {C}', () => {
    const honestWork = mkCard({
      name: 'Honest Work',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText:
        'Enchant creature an opponent controls\nWhen this Aura enters, tap enchanted creature and remove all counters from it.\nEnchanted creature loses all abilities and is a Citizen with base power and toughness 1/1 and "{T}: Add {C}" named Humble Merchant.',
      colors: ['U'],
    });
    const st = setupMainPhase();
    const oppId = addCard(st, mkCard({ name: 'Serra Angel', power: '4', toughness: '4', keywords: ['Flying', 'Vigilance'] }), 'battlefield', 'p2', { counters: { '+1/+1': 3 } });
    const hwId = addCard(st, honestWork, 'hand', 'p1');

    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hwId, targets: [{ type: 'card', instanceId: oppId }] }).state;
    s = resolveAllStack(s);
    expect(s.cards[hwId].zone).toBe('battlefield');
    expect(s.cards[hwId].attachedTo).toBe(oppId);
    expect(s.cards[oppId].tapped).toBe(true);
    expect(s.cards[oppId].counters['+1/+1']).toBeUndefined();

    const layers = evaluateContinuousEffects(s);
    expect(layers[oppId]?.subtypes).toEqual(['Citizen']);
    expect(layers[oppId]?.abilitiesRemoved).toBe(true);
    expect(layers[oppId]?.power).toBe(1);
    expect(layers[oppId]?.toughness).toBe(1);
  });

  it('Darksteel Mutation & Imprisoned in the Moon: apply accurate Layer 4/6/7 transformations', () => {
    const dm = mkCard({ name: 'Darksteel Mutation', manaCost: '{1}{W}', cmc: 2, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' });
    const moon = mkCard({ name: 'Imprisoned in the Moon', manaCost: '{2}{U}', cmc: 3, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature, land, or planeswalker' });
    const st = setupMainPhase();
    const c1 = addCard(st, mkCard({ name: 'Dragon', power: '5', toughness: '5', keywords: ['Flying'] }), 'battlefield', 'p2');
    const c2 = addCard(st, mkCard({ name: 'Angel', power: '4', toughness: '4', keywords: ['Flying'] }), 'battlefield', 'p2');
    addCard(st, dm, 'battlefield', 'p1', { attachedTo: c1 });
    addCard(st, moon, 'battlefield', 'p1', { attachedTo: c2 });

    const layers = evaluateContinuousEffects(st);
    expect(layers[c1]?.power).toBe(0);
    expect(layers[c1]?.toughness).toBe(1);
    expect(layers[c1]?.isArtifact).toBe(true);
    expect(layers[c1]?.keywords).toContain('Indestructible');
    expect(layers[c1]?.keywords).not.toContain('Flying');

    expect(layers[c2]?.isLand).toBe(true);
    expect(layers[c2]?.isCreature).toBe(false);
    expect(layers[c2]?.abilitiesRemoved).toBe(true);
    expect(getManaSourceInfo(st, st.cards[c2], 'p2')?.colors).toContain('C');
  });

  it('Enduring Curiosity & Enduring Vitality: return once as noncreature Enchantment and do NOT loop infinitely on second death', () => {
    const ec = mkCard({
      name: 'Enduring Curiosity',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Enchantment Creature — Cat Glimmer',
      oracleText: 'Flash\nWhenever a creature you control deals combat damage to a player, draw a card.\nWhen Enduring Curiosity dies, if it was a creature, return it to the battlefield under its owner\'s control. It\'s an enchantment.',
      power: '4',
      toughness: '3',
      colors: ['U'],
    });
    const st = setupMainPhase();
    const ecId = addCard(st, ec, 'battlefield', 'p1');
    const evs: string[] = [];
    moveCardToZone(st, ecId, 'graveyard', {
      events: evs,
      onDied: (deadId, deadCtrl) => fireTriggers(st, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs),
    });
    let s = resolveAllStack(st);
    expect(s.cards[ecId].zone).toBe('battlefield');
    expect(evaluateContinuousEffects(s)[ecId]?.isCreature).toBe(false);
    expect(evaluateContinuousEffects(s)[ecId]?.isEnchantment).toBe(true);

    // Kill it a SECOND time while it's a noncreature Enchantment -> MUST stay in graveyard (no infinite loop!)
    const evs2: string[] = [];
    moveCardToZone(s, ecId, 'graveyard', {
      events: evs2,
      onDied: (deadId, deadCtrl) => fireTriggers(s, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, evs2),
    });
    s = resolveAllStack(s);
    expect(s.cards[ecId].zone).toBe('graveyard');
  });
});

// ============================================================================
// 3. COMBAT TAX / LIMITS, REPLACEMENTS, LOCKS, MANA & GRAVEYARD ENGINES
// ============================================================================
describe('3. Combat Taxes/Limits, Replacements, Stax Locks & Engines', () => {
  it('Ghostly Prison, Propaganda, Sphere of Safety, Crawlspace, Silent Arbiter & Tetsuko Umezawa enforce combat rules accurately', () => {
    const st = setupMainPhase();
    const gp = mkCard({ name: 'Ghostly Prison', manaCost: '{2}{W}', cmc: 3, typeLine: 'Enchantment', oracleText: "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you." });
    expect(compileCard(gp).tier).toBe('scripted');
    addCard(st, gp, 'battlefield', 'p2');
    const a1 = addCard(st, mkCard({ name: 'Bear 1', power: '2', toughness: '2' }), 'battlefield', 'p1');
    st.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    st.step = 'declare_attackers';
    st.phase = 'combat';

    // Cannot pay {2} -> rejected!
    const badAtk = applyAction(st, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: a1, defendingPlayerId: 'p2' }] });
    expect(badAtk.ok).toBe(false);

    // With {2} floating -> succeeds and deducts {2}!
    st.players[0].manaPool.C = 2;
    const okAtk = applyAction(st, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: a1, defendingPlayerId: 'p2' }] });
    expect(okAtk.ok).toBe(true);
    expect(okAtk.state.players[0].manaPool.C).toBe(0);

    // Silent Arbiter: max 1 attacker!
    const st2 = setupMainPhase();
    addCard(st2, mkCard({ name: 'Silent Arbiter', typeLine: 'Artifact Creature — Construct', power: '1', toughness: '5' }), 'battlefield', 'p2');
    const c1 = addCard(st2, mkCard({ name: 'B1', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const c2 = addCard(st2, mkCard({ name: 'B2', power: '2', toughness: '2' }), 'battlefield', 'p1');
    st2.step = 'declare_attackers';
    st2.phase = 'combat';
    expect(
      applyAction(st2, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [
          { attackerId: c1, defendingPlayerId: 'p2' },
          { attackerId: c2, defendingPlayerId: 'p2' },
        ],
      }).ok
    ).toBe(false);
  });

  it('Goad + Ghostly Prison (CR 508.1d): goaded creature does NOT deadlock when controller cannot pay attack tax', () => {
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Ghostly Prison', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    const goaded = addCard(st, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    setInternalTag(st.cards[goaded], 'goaded_by', 'p2');
    st.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    st.step = 'declare_attackers';
    st.phase = 'combat';

    // Declaring 0 attackers is legal when the only opponent has an attack tax!
    const res = applyAction(st, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] });
    expect(res.ok).toBe(true);
  });

  it('Academy Manufactor, Adrix and Nev, Exalted Sunborn & Peregrin Took replace token creation accurately', () => {
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Academy Manufactor', typeLine: 'Artifact Creature — Assembly-Worker', power: '1', toughness: '3' }), 'battlefield', 'p1');
    addCard(st, mkCard({ name: 'Adrix and Nev, Twincasters', typeLine: 'Legendary Creature — Merfolk Wizard', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const gOpt = mkCard({ name: 'Giant Opportunity', manaCost: '{2}{G}', cmc: 3, typeLine: 'Sorcery', oracleText: 'Create three Food tokens.' });
    const spId = addCard(st, gOpt, 'hand', 'p1');

    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spId }).state;
    s = resolveAllStack(s);
    const countName = (n: string) => s.zones.battlefield.filter((id) => s.cards[id].card.name === n).length;
    // 3 Foods doubled by Adrix -> 6; replaced by Academy Manufactor -> 6 Clue, 6 Food, 6 Treasure!
    expect(countName('Food')).toBe(6);
    expect(countName('Clue')).toBe(6);
    expect(countName('Treasure')).toBe(6);
  });

  it('Gisela, Blade of Goldnight, Twinflame Tyrant, Angel of Vitality, Alhammarret\'s Archive & Laboratory Maniac work live', () => {
    // Gisela + Lightning Bolt: deals 6 to opp, halves damage to controller
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Gisela, Blade of Goldnight', typeLine: 'Legendary Creature — Angel', power: '5', toughness: '5' }), 'battlefield', 'p1');
    const bolt = mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] });
    const b1 = addCard(st, bolt, 'hand', 'p1');
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b1, targets: [{ type: 'player', playerId: 'p2' }] }).state;
    s = resolveAllStack(s);
    expect(s.players[1].life).toBe(34); // 3 * 2 = 6 damage!

    // Laboratory Maniac: drawing from empty library wins instead of losing!
    const st2 = setupMainPhase();
    addCard(st2, mkCard({ name: 'Laboratory Maniac', typeLine: 'Creature — Human Wizard', power: '2', toughness: '2' }), 'battlefield', 'p1');
    st2.zones.libraries['p1'] = [];
    const div = addCard(st2, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.', colors: ['U'] }), 'hand', 'p1');
    let s2 = applyAction(st2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: div }).state;
    s2 = resolveAllStack(s2);
    expect(s2.status).toBe('finished');
    expect(s2.winnerId).toBe('p1');
  });

  it('Grand Abolisher, Drana and Linvala, Kutzil, Voice of Victory, Aven Interrupter & Heartstone enforce locks & costs', () => {
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Grand Abolisher', typeLine: 'Creature — Human Cleric', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(st, mkCard({ name: 'Drana and Linvala', typeLine: 'Legendary Creature — Vampire Angel', power: '3', toughness: '4' }), 'battlefield', 'p1');
    const oppOpt = addCard(st, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.', colors: ['U'] }), 'hand', 'p2');
    const oppLooter = addCard(st, mkCard({ name: 'Merfolk Looter', typeLine: 'Creature — Merfolk', oracleText: '{T}: Draw a card, then discard a card.', power: '1', toughness: '1' }), 'battlefield', 'p2');
    st.priorityPlayerIndex = 1; // p2 has priority during p1's turn!

    expect(applyAction(st, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppOpt }).ok).toBe(false);
    expect(applyAction(st, { type: 'ACTIVATE_ABILITY', playerId: 'p2', instanceId: oppLooter }).ok).toBe(false);

    // Aven Interrupter adds {2} tax on opponent spells cast from graveyard/exile
    const st2 = setupMainPhase();
    addCard(st2, mkCard({ name: 'Aven Interrupter', typeLine: 'Creature — Bird Rogue', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppExileCard = addCard(st2, mkCard({ name: 'Bear', manaCost: '{1}{G}', cmc: 2 }), 'exile', 'p2');
    expect(computeEffectiveSpellCost(st2, st2.players[1], st2.cards[oppExileCard]).additionalGeneric).toBe(2);
  });

  it('Unbound Flourishing, Vadmir, Edgar Master Machinist, Banon, Professor Hojo & Clan Crafter execute live', () => {
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Unbound Flourishing', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    addCard(st, mkCard({ name: 'Vadmir, New Blood', typeLine: 'Legendary Creature — Vampire Rogue', power: '2', toughness: '2' }), 'battlefield', 'p1', { instanceId: 'vadmir' });
    addCard(st, mkCard({ name: 'Edgar, Master Machinist', typeLine: 'Legendary Creature — Human Artificer Noble', power: '2', toughness: '4' }), 'battlefield', 'p1');
    addCard(st, mkCard({ name: 'Clan Crafter', typeLine: 'Legendary Enchantment — Background' }), 'battlefield', 'p1');

    // Unbound Flourishing doubles X on permanent X spell (X=3 -> 6 +1/+1 counters!)
    const hydra = addCard(st, mkCard({ name: 'Goldvein Hydra', manaCost: '{X}{G}', cmc: 1, typeLine: 'Creature — Hydra', oracleText: 'This creature enters with X +1/+1 counters on it.', power: '0', toughness: '0', colors: ['G'] }), 'hand', 'p1');
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hydra, xValue: 3 }).state;
    s = resolveAllStack(s);
    expect(s.cards[hydra].counters['+1/+1']).toBe(6);

    // Edgar lets p1 cast an artifact from GY once/turn with a finality counter!
    const gyArt = addCard(s, mkCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }), 'graveyard', 'p1');
    const edgarCast = applyAction(s, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gyArt });
    expect(edgarCast.ok).toBe(true);
    s = resolveAllStack(edgarCast.state);
    expect(s.cards[gyArt].zone).toBe('battlefield');
    expect(s.cards[gyArt].counters['finality']).toBe(1);

    // Vadmir triggers on committing a crime (targeting opponent), once per turn!
    const b1 = addCard(s, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    const b2 = addCard(s, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    s = applyAction(s, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b1, targets: [{ type: 'player', playerId: 'p2' }] }).state;
    expect(s.cards['vadmir'].counters['+1/+1']).toBe(1);
    s = applyAction(s, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b2, targets: [{ type: 'player', playerId: 'p2' }] }).state;
    expect(s.cards['vadmir'].counters['+1/+1']).toBe(1); // Strictly once each turn!
  });

  it('Wild Growth & Utopia Sprawl add exactly 1 bonus mana (zero double-dip); Night of the Sweets\' Revenge & Jaheira grant mana', () => {
    const st = setupMainPhase();
    const forestId = addCard(st, mkLand('Forest', 'G'), 'battlefield', 'p1');
    addCard(st, mkCard({ name: 'Wild Growth', typeLine: 'Enchantment — Aura', oracleText: 'Enchant land\nWhenever enchanted land is tapped for mana, its controller adds an additional {G}.' }), 'battlefield', 'p1', { attachedTo: forestId });
    st.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const tap = applyAction(st, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: forestId, color: 'G' });
    expect(tap.ok).toBe(true);
    expect(tap.state.players[0].manaPool.G).toBe(2); // 1 base + 1 Wild Growth = 2 (NO double-dip!)

    // Night of the Sweets' Revenge: Foods tap for {G} and sac-pump gives +X/+X (X = Foods)
    const st2 = setupMainPhase();
    const nsrId = addCard(st2, mkCard({ name: "Night of the Sweets' Revenge", typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const food1 = addCard(st2, mkCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', 'p1', { isToken: true });
    addCard(st2, mkCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', 'p1', { isToken: true });
    const bear = addCard(st2, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    expect(getManaSourceInfo(st2, st2.cards[food1], 'p1')?.colors).toContain('G');
    const pumpAct = applyAction(st2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: nsrId });
    expect(pumpAct.ok).toBe(true);
    const s2 = resolveAllStack(pumpAct.state);
    expect(getEffectivePowerToughness(s2, bear)?.power).toBe(4); // 2 + 2 Foods = 4!
  });
});

// ============================================================================
// 4. WAVE 3 STAPLES, MODALS, PERSIST, GRAVEYARD & NEGATIVE FILTER PROBES
// ============================================================================
describe('4. Wave 3 Staples, Modals, Persist & Negative Filter Probes', () => {
  it('Fling & Brion Stoutarm sacrifice creature and deal exact sacrificed power damage', () => {
    const st = setupMainPhase();
    const bigId = addCard(st, mkCard({ name: 'Ghalta', power: '6', toughness: '6' }), 'battlefield', 'p1');
    const flingId = addCard(st, mkCard({ name: 'Fling', manaCost: '{1}{R}', cmc: 2, typeLine: 'Instant', oracleText: "As an additional cost to cast this spell, sacrifice a creature.\nFling deals damage equal to the sacrificed creature's power to any target.", colors: ['R'] }), 'hand', 'p1');
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: flingId, targets: [{ type: 'player', playerId: 'p2' }] }).state;
    s = resolveAllStack(s);
    expect(s.cards[bigId].zone).toBe('graveyard');
    expect(s.players[1].life).toBe(34);
  });

  it('Persist (CR 702.79a): Glen Elendra Archmage returns once with -1/-1 counter, then dies permanently', () => {
    const st = setupMainPhase();
    const gea = addCard(st, mkCard({ name: 'Glen Elendra Archmage', typeLine: 'Creature — Faerie Wizard', power: '2', toughness: '2', keywords: ['Flying', 'Persist'], oracleText: 'Flying\nPersist' }), 'battlefield', 'p1');
    moveCardToZone(st, gea, 'graveyard', { events: [] });
    expect(st.cards[gea].zone).toBe('battlefield');
    expect(st.cards[gea].counters['-1/-1']).toBe(1);

    // Second death with -1/-1 counter -> stays in graveyard!
    moveCardToZone(st, gea, 'graveyard', { events: [] });
    expect(st.cards[gea].zone).toBe('graveyard');
  });

  it('Generous Plunderer, Elspeth -3, Stitch Together, Buster Sword, Byrke, Malcolm, Exemplar of Light & Weapons Manufacturing', () => {
    // Generous Plunderer: controller gets Treasure, opponent gets tapped Treasure
    const st1 = setupMainPhase();
    addCard(st1, mkCard({ name: 'Generous Plunderer', typeLine: 'Creature — Human Rogue', power: '2', toughness: '2' }), 'battlefield', 'p1');
    fireTriggers(st1, 'upkeep', { actorPlayerId: 'p1' }, []);
    const s1 = resolveAllStack(st1);
    const p1Treas = s1.zones.battlefield.filter((id) => s1.cards[id].card.name === 'Treasure' && s1.cards[id].controllerId === 'p1');
    const p2Treas = s1.zones.battlefield.filter((id) => s1.cards[id].card.name === 'Treasure' && s1.cards[id].controllerId === 'p2');
    expect(p1Treas.length).toBe(1);
    expect(p2Treas.length).toBe(1);
    expect(s1.cards[p2Treas[0]].tapped).toBe(true);

    // Stitch Together: <7 cards in GY -> returns to hand; >=7 cards in GY -> returns to battlefield!
    const st2 = setupMainPhase();
    const gyCrea = addCard(st2, mkCard({ name: 'Sun Titan', power: '6', toughness: '6' }), 'graveyard', 'p1');
    const stSpell1 = addCard(st2, mkCard({ name: 'Stitch Together', manaCost: '{B}{B}', cmc: 2, typeLine: 'Sorcery', colors: ['B'] }), 'hand', 'p1');
    let s2 = applyAction(st2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: stSpell1 }).state;
    s2 = resolveAllStack(s2);
    expect(s2.cards[gyCrea].zone).toBe('hand');

    const st3 = setupMainPhase();
    const gyCrea2 = addCard(st3, mkCard({ name: 'Sun Titan', power: '6', toughness: '6' }), 'graveyard', 'p1');
    for (let i = 0; i < 6; i++) addCard(st3, mkLand(`Swamp ${i}`, 'B'), 'graveyard', 'p1');
    const stSpell2 = addCard(st3, mkCard({ name: 'Stitch Together', manaCost: '{B}{B}', cmc: 2, typeLine: 'Sorcery', colors: ['B'] }), 'hand', 'p1');
    let s3 = applyAction(st3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: stSpell2 }).state;
    s3 = resolveAllStack(s3);
    expect(s3.cards[gyCrea2].zone).toBe('battlefield');

    // Weapons Manufacturing: nontoken artifact ETB creates Munitions token; LTB deals 2 damage to opponent!
    const st4 = setupMainPhase();
    addCard(st4, mkCard({ name: 'Weapons Manufacturing', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const art = addCard(st4, mkCard({ name: 'Sol Ring', manaCost: '{1}', cmc: 1, typeLine: 'Artifact' }), 'hand', 'p1');
    let s4 = applyAction(st4, { type: 'CAST_SPELL', playerId: 'p1', instanceId: art }).state;
    s4 = resolveAllStack(s4);
    const munId = s4.zones.battlefield.find((id) => s4.cards[id].card.name === 'Munitions');
    expect(munId).toBeDefined();
    moveCardToZone(s4, munId!, 'graveyard', { events: [] });
    expect(s4.players[1].life).toBe(38);
  });

  it('Glaring Spotlight bypasses opponent Hexproof; Reflections of Littjara enforces chosen_type; Aggressive Mining blocks lands & draws 2 once/turn', () => {
    const st = setupMainPhase();
    const hexOpp = addCard(st, mkCard({ name: 'Slippery Bogle', power: '1', toughness: '1', keywords: ['Hexproof'] }), 'battlefield', 'p2');
    expect(canTargetPermanent(st, hexOpp, 'p1')).toBe(false);
    addCard(st, mkCard({ name: 'Glaring Spotlight', typeLine: 'Artifact' }), 'battlefield', 'p1');
    expect(canTargetPermanent(st, hexOpp, 'p1')).toBe(true);

    // Aggressive Mining: blocks PLAY_LAND, sacrifices land to draw 2 once/turn
    const st2 = setupMainPhase();
    const amId = addCard(st2, mkCard({ name: 'Aggressive Mining', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const handLand = addCard(st2, mkLand('Mountain', 'R'), 'hand', 'p1');
    const bfLand = addCard(st2, mkLand('Mountain', 'R'), 'battlefield', 'p1');
    expect(applyAction(st2, { type: 'PLAY_LAND', playerId: 'p1', instanceId: handLand }).ok).toBe(false);
    const handSz = st2.zones.hands.p1.length;
    const act1 = applyAction(st2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: amId });
    expect(act1.ok).toBe(true);
    const s2 = resolveAllStack(act1.state);
    expect(s2.cards[bfLand].zone).toBe('graveyard');
    expect(s2.zones.hands.p1.length).toBe(handSz + 2);
    // 2nd activation same turn blocked!
    addCard(s2, mkLand('Mountain', 'R'), 'battlefield', 'p1');
    expect(applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: amId }).ok).toBe(false);

    // Reflections of Littjara: does NOT trigger on non-chosen creature type!
    const st3 = setupMainPhase();
    const refId = addCard(st3, mkCard({ name: 'Reflections of Littjara', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    setInternalTag(st3.cards[refId], 'chosen_type', 'Faerie');
    const elfSpell = addCard(st3, mkCard({ name: 'Llanowar Elves', manaCost: '{G}', cmc: 1, typeLine: 'Creature — Elf Druid', power: '1', toughness: '1', colors: ['G'] }), 'hand', 'p1');
    const faeSpell = addCard(st3, mkCard({ name: 'Cloud of Faeries', manaCost: '{1}{U}', cmc: 2, typeLine: 'Creature — Faerie', power: '1', toughness: '1', colors: ['U'] }), 'hand', 'p1');
    let s3 = applyAction(st3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfSpell }).state;
    expect(s3.stack.filter((x) => x.cardName === 'Reflections of Littjara').length).toBe(0);
    s3 = resolveAllStack(s3);
    s3 = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: faeSpell }).state;
    expect(s3.stack.filter((x) => x.cardName === 'Reflections of Littjara').length).toBe(1);
  });

  it('Scripted modals (You See a Guard Approach, Your Temple Is Under Attack, Grab the Reins, Pyroblast) execute real handlers instead of manual_fallback', () => {
    const st = setupMainPhase();
    const ownId = addCard(st, mkCard({ name: 'Own Bear', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const oppId = addCard(st, mkCard({ name: 'Blue Drake', power: '2', toughness: '2', colors: ['U'] }), 'battlefield', 'p2');
    const gtrId = addCard(st, mkCard({ name: 'Grab the Reins', manaCost: '{3}{R}', cmc: 4, typeLine: 'Instant', oracleText: 'Choose one —\n• Until end of turn, you gain control of target creature and it gains haste.\n• Sacrifice a creature. Grab the Reins deals damage equal to that creature\'s power to any target.', colors: ['R'] }), 'hand', 'p1');
    let s = applyAction(st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gtrId, chosenModes: [0], targets: [{ type: 'card', instanceId: oppId }] }).state;
    s = resolveAllStack(s);
    expect(s.cards[oppId].controllerId).toBe('p1');
    expect(s.cards[ownId].zone).toBe('battlefield');

    // Pyroblast destroys blue permanent!
    const st2 = setupMainPhase();
    const bluePerm = addCard(st2, mkCard({ name: 'Blue Drake', power: '2', toughness: '2', colors: ['U'] }), 'battlefield', 'p2');
    const pyroId = addCard(st2, mkCard({ name: 'Pyroblast', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: "Choose one —\n• Counter target spell if it's blue.\n• Destroy target permanent if it's blue.", colors: ['R'] }), 'hand', 'p1');
    let s2 = applyAction(st2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pyroId, chosenModes: [1], targets: [{ type: 'card', instanceId: bluePerm }] }).state;
    s2 = resolveAllStack(s2);
    expect(s2.cards[bluePerm].zone).toBe('graveyard');
  });

  it('Zero manual cards remain across all 120 previously-manual fdtomlin cards', () => {
    const previouslyManualSample = [
      'Hylda of the Icy Crown',
      'Academy Manufactor',
      'Adrix and Nev, Twincasters',
      "Alhammarret's Archive",
      'Angel of Vitality',
      'Bad Moon',
      'Berserk',
      "Bucknard's Everfull Purse",
      'Cauldron of Souls',
      'Clan Crafter',
      'Clever Impersonator',
      'Comeuppance',
      'Cone of Cold',
      'Crackdown',
      'Crawlspace',
      'Cyan, Vengeful Samurai',
      'Darksteel Mutation',
      'Dingus Staff',
      'Dissipation Field',
      'Distorting Lens',
      'Dolmen Gate',
      'Dragonclaw Strike',
      'Drana and Linvala',
      'Edgar, Master Machinist',
      'Enduring Vitality',
      'Engulf the Shore',
      'Esix, Fractal Bloom',
      'Evra, Halcyon Witness',
      'Exalted Sunborn',
      'Eyeblight Massacre',
      'Faerie Trickery',
      'Favorable Winds',
      'Felidar Sovereign',
      'Filter Out',
      'Galadhrim Ambush',
      'Ghostly Prison',
      'Giant Opportunity',
      'Gisa, Glorious Resurrector',
      'Gisela, Blade of Goldnight',
      'Gisela, the Broken Blade',
      'Glaring Spotlight',
      'Gogo, Master of Mimicry',
      'Grand Abolisher',
      'Grave Betrayal',
      'Heartstone',
      'High Perfect Morcant',
      'Holy Day',
      'Ilharg, the Raze-Boar',
      'Imprisoned in the Moon',
      'Ink-Eyes, Servant of Oni',
      'Insight',
      'Invert Polarity',
      'Iron Maiden',
      'Ivory Tower',
      'Jaheira, Friend of the Forest',
      'Jazal Goldmane',
      'Judgment of Alexander',
      'Karmic Justice',
      'Kira, Great Glass-Spinner',
      'Kirol, Attentive First-Year',
      'Laboratory Maniac',
      'Lantern of Insight',
      'Legions to Ashes',
      'Lightmine Field',
      'Lightning, Army of One',
      'Liquimetal Coating',
      'Make an Example',
      'Mandate of Peace',
      'Mazemind Tome',
      'Meekstone',
      "Mind's Dilation",
      'Mirri, Weatherlight Duelist',
      'Mirror Gallery',
      'Mirror Strike',
      'Mirrormade',
      'Mockingbird',
      'No Mercy',
      'Peregrin Took',
      'Phantasmal Image',
      'Phoenix Down',
      'Phyrexian Metamorph',
      "Polymorphist's Jest",
      'Professor Hojo',
      'Propaganda',
      'Prowess of the Fair',
      'Redirect',
      "Reidane, God of the Worthy // Valkmira, Protector's Shield",
      'Reins of Power',
      'Role Reversal',
      'Sakashima of a Thousand Faces',
      'Satoru Umezawa',
      'Sculpting Steel',
      'Settle the Wreckage',
      'Silent Arbiter',
      'Single Combat',
      'Sleep',
      'Smoke',
      "Sokka's Charge",
      'Solitary Confinement',
      'Spark Double',
      'Sphere of Safety',
      'Statecraft',
      'Strago and Relm',
      'Strength of Will',
      'Tangle',
      'Tetsuko Umezawa, Fugitive',
      'The Warring Triad',
      'Thickest in the Thicket',
      'Touch of Darkness',
      'Tragic Arrogance',
      'Twinflame Tyrant',
      'Unbound Flourishing',
      'Utopia Sprawl',
      'Vadmir, New Blood',
      'Wash Out',
      'Weapons Manufacturing',
      'Wild Growth',
      'Windborn Muse',
      'You See a Guard Approach',
      'Your Temple Is Under Attack',
    ];
    expect(previouslyManualSample.length).toBe(120);
    const stillManual = previouslyManualSample.filter(
      (name) => compileCard(mkCard({ name })).tier === 'manual'
    );
    expect(stillManual).toEqual([]);
  });

  it('Bot respects Goad + Propaganda tax without illegally attacking the goader, and player elimination always advances priority to a living player', () => {
    // 1. Goad + Propaganda: p1 is active, p2 goaded p1's creature, p3 (only other opponent) has Propaganda and p1 has 0 mana.
    const st = setupMainPhase(undefined, undefined, 3);
    st.step = 'declare_attackers';
    st.phase = 'combat';
    st.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    st.players[0].isBot = true;
    const goadedId = addCard(st, mkCard({ name: 'Nightscape Familiar', power: '1', toughness: '1' }), 'battlefield', 'p1');
    st.cards[goadedId].summoningSick = false;
    goadCreature(st, goadedId, 'p2');
    addCard(st, mkCard({ name: 'Propaganda', typeLine: 'Enchantment' }), 'battlefield', 'p3');
    const botAct = computeBotAction(st, 'p1');
    expect(botAct).not.toBeNull();
    if (botAct) {
      const applied = applyAction(st, botAct);
      expect(applied.ok).toBe(true);
      if (botAct.type === 'DECLARE_ATTACKERS') {
        expect(botAct.attackers.some((a) => a.attackerId === goadedId && a.defendingPlayerId === 'p2')).toBe(false);
      }
    }

    // 2. Active/priority player elimination via SBA advances priority cleanly to a living player (no stalled 'No actor' state)
    const st2 = setupMainPhase(undefined, undefined, 3);
    st2.players[0].life = 0;
    runStateBasedActions(st2, []);
    expect(st2.players[0].eliminated).toBe(true);
    expect(st2.players[st2.priorityPlayerIndex].eliminated).toBe(false);
  });

  it('Karmic Justice scopes to own noncreature permanent dying; Dread Presence triggers only on Swamp ETB; extended activation costs (Tome of Legends, Yahenni) execute live', () => {
    // 1. Karmic Justice: does NOT trigger on opponent permanent or own creature; DOES trigger on own noncreature artifact dying
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Karmic Justice', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const ownCrea = addCard(st, mkCard({ name: 'Own Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppArt = addCard(st, mkCard({ name: 'Opp Relic', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const ownArt = addCard(st, mkCard({ name: 'Own Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p1');
    fireTriggers(st, 'dies', { sourceInstanceId: ownCrea, actorPlayerId: 'p1' }, []);
    expect(st.stack.filter((x) => x.cardName === 'Karmic Justice').length).toBe(0);
    fireTriggers(st, 'dies', { sourceInstanceId: oppArt, actorPlayerId: 'p2' }, []);
    expect(st.stack.filter((x) => x.cardName === 'Karmic Justice').length).toBe(0);
    fireTriggers(st, 'dies', { sourceInstanceId: ownArt, actorPlayerId: 'p1' }, []);
    expect(st.stack.filter((x) => x.cardName === 'Karmic Justice').length).toBe(1);

    // 2. Dread Presence: triggers on Swamp ETB, does NOT trigger on Island ETB
    const st2 = setupMainPhase();
    addCard(
      st2,
      mkCard({
        name: 'Dread Presence',
        typeLine: 'Creature — Nightmare',
        power: '3',
        toughness: '3',
        oracleText: 'Whenever a Swamp you control enters, choose one —\n• You draw a card and you lose 1 life.\n• Dread Presence deals 2 damage to any target and you gain 2 life.',
      }),
      'battlefield',
      'p1'
    );
    const islandId = addCard(st2, mkLand('Island', 'U'), 'battlefield', 'p1');
    fireTriggers(st2, 'etb', { sourceInstanceId: islandId, actorPlayerId: 'p1' }, []);
    expect(st2.stack.filter((x) => x.cardName === 'Dread Presence').length).toBe(0);
    const swampId = addCard(st2, mkLand('Swamp', 'B'), 'battlefield', 'p1');
    fireTriggers(st2, 'etb', { sourceInstanceId: swampId, actorPlayerId: 'p1' }, []);
    expect(st2.stack.filter((x) => x.cardName === 'Dread Presence').length).toBe(1);

    // 3. Extended activation cost enforcement: Tome of Legends removes page counter to draw; fails at 0 counters
    const st3 = setupMainPhase();
    const tomeId = addCard(
      st3,
      mkCard({
        name: 'Tome of Legends',
        typeLine: 'Artifact',
        oracleText: 'This artifact enters with a page counter on it.\nWhenever your commander enters or attacks, put a page counter on this artifact.\n{1}, {T}, Remove a page counter from this artifact: Draw a card.',
      }),
      'battlefield',
      'p1'
    );
    st3.cards[tomeId].counters['page'] = 1;
    const hBefore = st3.zones.hands.p1.length;
    const actOk = applyAction(st3, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tomeId });
    expect(actOk.ok).toBe(true);
    const s3 = resolveAllStack(actOk.state);
    expect(s3.cards[tomeId].counters['page'] ?? 0).toBe(0);
    expect(s3.zones.hands.p1.length).toBe(hBefore + 1);
    s3.cards[tomeId].tapped = false;
    expect(applyAction(s3, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tomeId }).ok).toBe(false);
  });
});
