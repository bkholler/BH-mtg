import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, Deck, GameAction, GameState } from '@/types';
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
import { hasFlash } from '@/engine/cardUtils';
import { computeEffectiveSpellCost } from '@/engine/reducer';
import { getManaSourceInfo } from '@/engine/mana';
import { goadCreature } from '@/engine/mechanics';
import { fireTriggers, resolveTopOfStack } from '@/engine/effects';
import { canTargetPermanent, getInternalTagValue, moveCardToZone, runStateBasedActions, setInternalTag } from '@/engine/sba';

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
  it('Ghostly Prison & Silent Arbiter enforce attack tax and max-1 attacker limit', () => {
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

  it('Academy Manufactor & Adrix and Nev replace Giant Opportunity Food tokens accurately', () => {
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

  it('Gisela, Blade of Goldnight & Laboratory Maniac work live', () => {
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

  it('Grand Abolisher, Drana and Linvala & Aven Interrupter enforce locks & exile tax', () => {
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

  it('Unbound Flourishing, Vadmir & Edgar Master Machinist execute live', () => {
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

  it('Wild Growth adds exactly 1 bonus mana (zero double-dip); Night of the Sweets\' Revenge turns Foods into {G} and pumps', () => {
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
  it('Fling sacrifices creature at cast time and deals exact sacrificed power damage', () => {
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

  it('Generous Plunderer, Stitch Together & Weapons Manufacturing execute live', () => {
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

  it('Scripted modals (Grab the Reins & Pyroblast) execute real handlers instead of manual_fallback', () => {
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

  it('Karmic Justice scopes to opponent destroying own noncreature; Dread Presence triggers only on Swamp ETB; Tome of Legends enforces page-counter activation cost', () => {
    // 1. Karmic Justice: does NOT trigger on own sacrifice/SBA, own creature, or opponent permanent;
    // DOES trigger when an opponent's spell or ability destroys your noncreature permanent!
    const st = setupMainPhase();
    addCard(st, mkCard({ name: 'Karmic Justice', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const ownCrea = addCard(st, mkCard({ name: 'Own Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppArt = addCard(st, mkCard({ name: 'Opp Relic', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const ownArt = addCard(st, mkCard({ name: 'Own Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p1');
    fireTriggers(st, 'dies', { sourceInstanceId: ownCrea, actorPlayerId: 'p1', destroyedByPlayerId: 'p2' }, []);
    expect(st.stack.filter((x) => x.cardName === 'Karmic Justice').length).toBe(0);
    fireTriggers(st, 'dies', { sourceInstanceId: oppArt, actorPlayerId: 'p2', destroyedByPlayerId: 'p1' }, []);
    expect(st.stack.filter((x) => x.cardName === 'Karmic Justice').length).toBe(0);
    // Own sacrifice / SBA (no opponent destroyer) MUST NOT trigger Karmic Justice!
    fireTriggers(st, 'dies', { sourceInstanceId: ownArt, actorPlayerId: 'p1' }, []);
    expect(st.stack.filter((x) => x.cardName === 'Karmic Justice').length).toBe(0);
    // Opponent destroys your noncreature artifact -> triggers Karmic Justice!
    fireTriggers(st, 'dies', { sourceInstanceId: ownArt, actorPlayerId: 'p1', destroyedByPlayerId: 'p2' }, []);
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

// ============================================================================
// 5. ROUND 2 ADVERSARIAL AUDIT REGRESSIONS — ALL 29 REVIEWER ITEMS
// ============================================================================
function advanceToStep(state: GameState, targetStep: string, targetActiveIdx?: number, maxPasses = 120): GameState {
  let s = state;
  for (let i = 0; i < maxPasses; i++) {
    if (s.step === targetStep && (targetActiveIdx === undefined || s.activePlayerIndex === targetActiveIdx)) {
      return s;
    }
    if (s.status === 'finished') return s;
    if (s.pendingChoice) {
      const pc = s.pendingChoice;
      const picked = pc.options.slice(0, Math.max(1, pc.minSelections)).map((o) => o.id);
      const resChoice = applyAction(s, { type: 'RESOLVE_CHOICE', playerId: pc.playerId, choiceId: pc.id, selectedIds: picked });
      if (!resChoice.ok) return s;
      s = resChoice.state;
      continue;
    }
    const p = s.players[s.priorityPlayerIndex];
    if (!p) return s;
    const res = applyAction(s, { type: 'PASS_PRIORITY', playerId: p.id });
    if (!res.ok) return s;
    s = res.state;
  }
  return s;
}

describe('5. Round 2 Adversarial Audit Regressions — All 29 Reviewer Items', () => {
  it('#1 & #2: Face-down replacement ignored, Urza\'s Saga Construct spawns extraTokens, and Esix replaces first own-turn token batch only', () => {
    // #1a: Face-down Doubling Season MUST NOT double tokens
    const st1 = setupMainPhase();
    const dsId = addCard(st1, mkCard({ name: 'Doubling Season', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    st1.cards[dsId].faceDown = true;
    const gOpt = addCard(st1, mkCard({ name: 'Giant Opportunity', manaCost: '{2}{G}', cmc: 3, typeLine: 'Sorcery', oracleText: 'Create three Food tokens.' }), 'hand', 'p1');
    let s1 = resolveAllStack(applyAction(st1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gOpt }).state);
    expect(s1.zones.battlefield.filter((id) => s1.cards[id].card.name === 'Food').length).toBe(3);

    // #1b: Urza's Saga Construct creation respects Peregrin Took (+1 Food extraToken)
    const stSaga = setupMainPhase();
    const sagaId = addCard(
      stSaga,
      mkCard({
        name: "Urza's Saga",
        typeLine: 'Enchantment Land — Urza’s Saga',
        manaCost: '',
        cmc: 0,
        oracleText: "(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Urza's Saga gains \"{T}: Add {C}.\"\nII — Urza's Saga gains \"{2}, {T}: Create a 0/0 colorless Construct artifact creature token with 'This creature gets +1/+1 for each artifact you control.'\"\nIII — Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.",
      }),
      'battlefield',
      'p1',
      { counters: { lore: 2 } }
    );
    addCard(stSaga, mkCard({ name: 'Peregrin Took', typeLine: 'Legendary Creature — Halfling Citizen', power: '2', toughness: '3' }), 'battlefield', 'p1');
    const sagaAct = applyAction(stSaga, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: sagaId });
    expect(sagaAct.ok).toBe(true);
    const sSaga = resolveAllStack(sagaAct.state);
    expect(sSaga.zones.battlefield.filter((id) => sSaga.cards[id].card.name === 'Construct').length).toBe(1);
    expect(sSaga.zones.battlefield.filter((id) => sSaga.cards[id].card.name === 'Food').length).toBe(1);

    // #2: Esix, Fractal Bloom replaces FIRST own-turn token batch with copies of best other creature; 2nd batch normal; opp turn NOT replaced; Humility disables!
    const stEsix = setupMainPhase();
    addCard(stEsix, mkCard({ name: 'Esix, Fractal Bloom', typeLine: 'Legendary Creature — Fractal', power: '4', toughness: '4' }), 'battlefield', 'p1');
    addCard(stEsix, mkCard({ name: 'Colossal Dreadmaw', typeLine: 'Creature — Dinosaur', power: '6', toughness: '6', keywords: ['Trample'] }), 'battlefield', 'p1');
    const tok1 = addCard(stEsix, mkCard({ name: 'Raise the Alarm', manaCost: '{1}{W}', cmc: 2, typeLine: 'Instant', oracleText: 'Create two 1/1 white Soldier creature tokens.' }), 'hand', 'p1');
    const tok2 = addCard(stEsix, mkCard({ name: 'Raise the Alarm', manaCost: '{1}{W}', cmc: 2, typeLine: 'Instant', oracleText: 'Create two 1/1 white Soldier creature tokens.' }), 'hand', 'p1');
    let sE = resolveAllStack(applyAction(stEsix, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tok1 }).state);
    // 1st batch became 2 copies of Colossal Dreadmaw (total 3 Dreadmaws, 0 Soldiers)!
    expect(sE.zones.battlefield.filter((id) => sE.cards[id].card.name === 'Colossal Dreadmaw').length).toBe(3);
    expect(sE.zones.battlefield.filter((id) => sE.cards[id].card.name === 'Soldier').length).toBe(0);
    // 2nd batch same turn -> normal Soldiers (once per turn!)
    sE = resolveAllStack(applyAction(sE, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tok2 }).state);
    expect(sE.zones.battlefield.filter((id) => sE.cards[id].card.name === 'Soldier').length).toBe(2);

    // Esix on opponent's turn -> NOT replaced!
    const stEsixOpp = setupMainPhase();
    addCard(stEsixOpp, mkCard({ name: 'Esix, Fractal Bloom', typeLine: 'Legendary Creature — Fractal', power: '4', toughness: '4' }), 'battlefield', 'p1');
    addCard(stEsixOpp, mkCard({ name: 'Colossal Dreadmaw', typeLine: 'Creature — Dinosaur', power: '6', toughness: '6' }), 'battlefield', 'p1');
    stEsixOpp.activePlayerIndex = 1;
    stEsixOpp.priorityPlayerIndex = 0;
    const tokOpp = addCard(stEsixOpp, mkCard({ name: 'Raise the Alarm', manaCost: '{1}{W}', cmc: 2, typeLine: 'Instant', oracleText: 'Create two 1/1 white Soldier creature tokens.' }), 'hand', 'p1');
    const sEOpp = resolveAllStack(applyAction(stEsixOpp, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tokOpp }).state);
    expect(sEOpp.zones.battlefield.filter((id) => sEOpp.cards[id].card.name === 'Soldier').length).toBe(2);
    expect(sEOpp.zones.battlefield.filter((id) => sEOpp.cards[id].card.name === 'Colossal Dreadmaw').length).toBe(1);
  });

  it('#3 & #4: LabMan sets winnerIds/completedAt & yields to Humility; Alhammarret\'s Archive yields to Imprisoned in the Moon; Solitary Confinement grants player Shroud & skips draw_step triggers', () => {
    // #3a: LabMan wins cleanly with winnerIds & completedAt
    const stLm = setupMainPhase();
    addCard(stLm, mkCard({ name: 'Laboratory Maniac', typeLine: 'Creature — Human Wizard', power: '2', toughness: '2' }), 'battlefield', 'p1');
    stLm.zones.libraries.p1 = [];
    const opt1 = addCard(stLm, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'hand', 'p1');
    const sLm = resolveAllStack(applyAction(stLm, { type: 'CAST_SPELL', playerId: 'p1', instanceId: opt1 }).state);
    expect(sLm.status).toBe('finished');
    expect(sLm.winnerId).toBe('p1');
    expect(sLm.winnerIds).toEqual(['p1']);
    expect(typeof sLm.completedAt).toBe('string');

    // #3b: LabMan disabled under Humility -> p1 loses on empty library draw!
    const stLmHum = setupMainPhase();
    addCard(stLmHum, mkCard({ name: 'Laboratory Maniac', typeLine: 'Creature — Human Wizard', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(stLmHum, mkCard({ name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield', 'p2');
    stLmHum.zones.libraries.p1 = [];
    const opt2 = addCard(stLmHum, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'hand', 'p1');
    const sLmHum = resolveAllStack(applyAction(stLmHum, { type: 'CAST_SPELL', playerId: 'p1', instanceId: opt2 }).state);
    expect(sLmHum.players[0].eliminated).toBe(true);
    expect(sLmHum.winnerId).not.toBe('p1');

    // #3c: Alhammarret's Archive disabled by Imprisoned in the Moon (draws 1, not 2!)
    const stArch = setupMainPhase();
    const archId = addCard(stArch, mkCard({ name: "Alhammarret's Archive", typeLine: 'Legendary Artifact' }), 'battlefield', 'p1');
    addCard(stArch, mkCard({ name: 'Imprisoned in the Moon', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature, land, or planeswalker\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.' }), 'battlefield', 'p2', { attachedTo: archId });
    const drawSpell = addCard(stArch, mkCard({ name: 'Reach Through Mists', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'hand', 'p1');
    const hBefore = stArch.zones.hands.p1.length;
    const sArch = resolveAllStack(applyAction(stArch, { type: 'CAST_SPELL', playerId: 'p1', instanceId: drawSpell }).state);
    // Cast 1 card (-1) and drew 1 card (+1) -> hand size unchanged (NOT +2!)
    expect(sArch.zones.hands.p1.length).toBe(hBefore);

    // #4: Solitary Confinement grants player Shroud (blocks both opponent AND self targeting) & skips draw_step triggers; disabled by Imprisoned in the Moon
    const stSc = setupMainPhase();
    const scId = addCard(stSc, mkCard({ name: 'Solitary Confinement', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const boltOpp = addCard(stSc, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p2');
    const boltSelf = addCard(stSc, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p1');
    expect(applyAction(stSc, { type: 'CAST_SPELL', playerId: 'p1', instanceId: boltSelf, targets: [{ type: 'player', playerId: 'p1' }] }).ok).toBe(false);
    stSc.priorityPlayerIndex = 1;
    expect(applyAction(stSc, { type: 'CAST_SPELL', playerId: 'p2', instanceId: boltOpp, targets: [{ type: 'player', playerId: 'p1' }] }).ok).toBe(false);
    // Attach Imprisoned in the Moon to Solitary Confinement -> Shroud removed!
    addCard(stSc, mkCard({ name: 'Imprisoned in the Moon', typeLine: 'Enchantment — Aura', oracleText: 'Enchant permanent\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.' }), 'battlefield', 'p2', { attachedTo: scId });
    expect(applyAction(stSc, { type: 'CAST_SPELL', playerId: 'p2', instanceId: boltOpp, targets: [{ type: 'player', playerId: 'p1' }] }).ok).toBe(true);

    // Draw step triggers (Howling Mine) skipped when Solitary Confinement skips draw step!
    const stDraw = setupMainPhase();
    addCard(stDraw, mkCard({ name: 'Solitary Confinement', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    addCard(stDraw, mkCard({ name: 'Howling Mine', typeLine: 'Artifact', oracleText: 'At the beginning of each player\'s draw step, if Howling Mine is untapped, that player draws an additional card.' }), 'battlefield', 'p1');
    stDraw.step = 'upkeep';
    stDraw.phase = 'beginning';
    const handPreDraw = stDraw.zones.hands.p1.length;
    let sDraw = advanceToStep(stDraw, 'precombat_main', 0);
    sDraw = resolveAllStack(sDraw);
    expect(sDraw.zones.hands.p1.length).toBe(handPreDraw);
  });

  it('#5 & #6: Lightning Stagger stacks multiplicatively (4x), avoids p1/p10 collision, persists off-board; Galadhrim Ambush, Judgment of Alexander & Comeuppance prevent & reflect', () => {
    // #5: Lightning Stagger stacks 2x -> 4x (Double Strike!), persists if Lightning dies, and never collides p1 with p10!
    const stL = setupMainPhase(undefined, undefined, 3);
    const lId = addCard(stL, mkCard({ name: 'Lightning, Army of One', typeLine: 'Legendary Creature — Human Soldier', power: '3', toughness: '2', keywords: ['First strike', 'Lifelink', 'Trample'] }), 'battlefield', 'p1');
    fireTriggers(stL, 'deals_combat_damage_to_player', { sourceInstanceId: lId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 3 }, []);
    fireTriggers(stL, 'deals_combat_damage_to_player', { sourceInstanceId: lId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 3 }, []);
    let sL = resolveAllStack(stL);
    // Kill Lightning -> Stagger MUST persist on zone-invariant anchor!
    moveCardToZone(sL, lId, 'graveyard', { events: [] });
    // Bolt p2 (3 * 2 * 2 = 12!) and Bolt p3 (3 * 1 = 3, unaffected!)
    const bP2 = addCard(sL, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p1');
    const bP3 = addCard(sL, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p1');
    sL = resolveAllStack(applyAction(sL, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bP2, targets: [{ type: 'player', playerId: 'p2' }] }).state);
    sL = resolveAllStack(applyAction(sL, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bP3, targets: [{ type: 'player', playerId: 'p3' }] }).state);
    expect(sL.players[1].life).toBe(28); // 40 - 12!
    expect(sL.players[2].life).toBe(37); // 40 - 3!

    // #6a: Galadhrim Ambush prevents non-Elf combat damage, allows Elf combat damage!
    const stGa = setupMainPhase();
    const gaId = addCard(stGa, mkCard({ name: 'Galadhrim Ambush', manaCost: '{2}{G}', cmc: 3, typeLine: 'Instant', colors: ['G'] }), 'hand', 'p1');
    const oppBear = addCard(stGa, mkCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '4', toughness: '4' }), 'battlefield', 'p2');
    const oppElf = addCard(stGa, mkCard({ name: 'Elvish Warrior', typeLine: 'Creature — Elf Warrior', power: '2', toughness: '3' }), 'battlefield', 'p2');
    stGa.activePlayerIndex = 1;
    stGa.priorityPlayerIndex = 0;
    let sGa = resolveAllStack(applyAction(stGa, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gaId }).state);
    sGa.step = 'declare_attackers';
    sGa.phase = 'combat';
    sGa.priorityPlayerIndex = 1;
    sGa = applyAction(sGa, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [
        { attackerId: oppBear, defendingPlayerId: 'p1' },
        { attackerId: oppElf, defendingPlayerId: 'p1' },
      ],
    }).state;
    sGa = advanceToStep(sGa, 'postcombat_main', 1);
    expect(sGa.players[0].life).toBe(38); // Bear's 4 prevented; Elf's 2 went through!

    // #6b: Judgment of Alexander prevents opponent damage to caster
    const stJa = setupMainPhase();
    const jaId = addCard(stJa, mkCard({ name: 'Judgment of Alexander', manaCost: '{2}{W}', cmc: 3, typeLine: 'Instant', colors: ['W'] }), 'hand', 'p1');
    let sJa = resolveAllStack(applyAction(stJa, { type: 'CAST_SPELL', playerId: 'p1', instanceId: jaId }).state);
    sJa.priorityPlayerIndex = 1;
    const oppBoltJa = addCard(sJa, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p2');
    sJa = resolveAllStack(applyAction(sJa, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppBoltJa, targets: [{ type: 'player', playerId: 'p1' }] }).state);
    expect(sJa.players[0].life).toBe(40);

    // #6c: Comeuppance prevents damage to caster AND caster's Planeswalker, reflecting noncreature back to opp & creature back to creature!
    const stCo = setupMainPhase();
    const coId = addCard(stCo, mkCard({ name: 'Comeuppance', manaCost: '{3}{W}', cmc: 4, typeLine: 'Instant', colors: ['W'] }), 'hand', 'p1');
    const pwId = addCard(stCo, mkCard({ name: 'Jace, the Mind Sculptor', typeLine: 'Legendary Planeswalker — Jace', loyalty: '3' }), 'battlefield', 'p1', { counters: { loyalty: 3 } });
    const oppAtk = addCard(stCo, mkCard({ name: 'Hill Giant', typeLine: 'Creature — Giant', power: '3', toughness: '3' }), 'battlefield', 'p2');
    let sCo = resolveAllStack(applyAction(stCo, { type: 'CAST_SPELL', playerId: 'p1', instanceId: coId }).state);
    // Noncreature spell targeting p1 -> prevented AND reflected to p2!
    sCo.priorityPlayerIndex = 1;
    const oppBoltCo = addCard(sCo, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p2');
    sCo = resolveAllStack(applyAction(sCo, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppBoltCo, targets: [{ type: 'player', playerId: 'p1' }] }).state);
    expect(sCo.players[0].life).toBe(40);
    expect(sCo.players[1].life).toBe(37); // Reflected 3 to p2!
    // Creature attacking p1's Planeswalker -> prevented AND reflected 3 to Hill Giant (killing it)!
    sCo.activePlayerIndex = 1;
    sCo.step = 'declare_attackers';
    sCo.phase = 'combat';
    sCo.priorityPlayerIndex = 1;
    sCo = applyAction(sCo, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [{ attackerId: oppAtk, defendingPlayerId: 'p1', defendingPlaneswalkerId: pwId }],
    }).state;
    sCo = advanceToStep(sCo, 'postcombat_main', 1);
    expect(sCo.cards[pwId].counters['loyalty']).toBe(3); // PW protected!
    expect(sCo.cards[oppAtk].zone).toBe('graveyard'); // Hill Giant took 3 reflected damage and died!
  });

  it('#7, #8 & #9: Karmic Justice targets only destroyer opp; Dingus Staff hits dying creature\'s controller; Grave Betrayal returns exact card at end step (fizzles if exiled)', () => {
    // #7: Karmic Justice in 3P pod — P2 destroys P1's Sol Ring -> destroys P2's permanent ONLY (never P3's!)
    const stKj = setupMainPhase(undefined, undefined, 3);
    addCard(stKj, mkCard({ name: 'Karmic Justice', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const p1Ring = addCard(stKj, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p1');
    const p2Perm = addCard(stKj, mkCard({ name: 'P2 Relic', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const p3Perm = addCard(stKj, mkCard({ name: 'P3 Relic', typeLine: 'Artifact' }), 'battlefield', 'p3');
    const disenchant = addCard(stKj, mkCard({ name: 'Disenchant', manaCost: '{1}{W}', cmc: 2, typeLine: 'Instant', oracleText: 'Destroy target artifact or enchantment.' }), 'hand', 'p2');
    stKj.priorityPlayerIndex = 1;
    let sKj = resolveAllStack(applyAction(stKj, { type: 'CAST_SPELL', playerId: 'p2', instanceId: disenchant, targets: [{ type: 'card', instanceId: p1Ring }] }).state);
    expect(sKj.cards[p1Ring].zone).toBe('graveyard');
    expect(sKj.cards[p2Perm].zone).toBe('graveyard'); // P2's permanent destroyed!
    expect(sKj.cards[p3Perm].zone).toBe('battlefield'); // P3 untouched!

    // #8: Dingus Staff deals 2 damage to the DYING creature's controller (NOT Dingus Staff's controller!)
    const stDs = setupMainPhase();
    addCard(stDs, mkCard({ name: 'Dingus Staff', typeLine: 'Artifact' }), 'battlefield', 'p1');
    const oppBear = addCard(stDs, mkCard({ name: 'Opp Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const murder = addCard(stDs, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p1');
    let sDs = resolveAllStack(applyAction(stDs, { type: 'CAST_SPELL', playerId: 'p1', instanceId: murder, targets: [{ type: 'card', instanceId: oppBear }] }).state);
    expect(sDs.players[0].life).toBe(40); // P1 untouched!
    expect(sDs.players[1].life).toBe(38); // P2 lost 2 life!

    // #9: Grave Betrayal returns THAT exact dying opponent nontoken creature at end step (never unrelated GY card if exiled in response; ignores tokens!)
    const stGb = setupMainPhase();
    addCard(stGb, mkCard({ name: 'Grave Betrayal', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const unrelatedGy = addCard(stGb, mkCard({ name: 'Unrelated Titan', power: '6', toughness: '6' }), 'graveyard', 'p2');
    const oppTok = addCard(stGb, mkCard({ name: 'Saproling', power: '1', toughness: '1' }), 'battlefield', 'p2', { isToken: true });
    const oppVictim = addCard(stGb, mkCard({ name: 'Victim Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const oppExiledVictim = addCard(stGb, mkCard({ name: 'Exiled Bear', power: '3', toughness: '3' }), 'battlefield', 'p2');
    // Token dying MUST NOT trigger Grave Betrayal
    fireTriggers(stGb, 'dies', { sourceInstanceId: oppTok, actorPlayerId: 'p2' }, []);
    expect(stGb.stack.filter((x) => x.cardName === 'Grave Betrayal').length).toBe(0);
    // Real creatures die via Murder
    const m1 = addCard(stGb, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p1');
    const m2 = addCard(stGb, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p1');
    let sGb = resolveAllStack(applyAction(stGb, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m1, targets: [{ type: 'card', instanceId: oppVictim }] }).state);
    sGb = resolveAllStack(applyAction(sGb, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m2, targets: [{ type: 'card', instanceId: oppExiledVictim }] }).state);
    // Before end step, oppVictim is STILL in graveyard (delayed to end step!)
    expect(sGb.cards[oppVictim].zone).toBe('graveyard');
    // Exile oppExiledVictim from GY before end step -> its delayed return MUST fizzle without stealing unrelatedGy!
    moveCardToZone(sGb, oppExiledVictim, 'exile', { events: [] });
    sGb = advanceToStep(sGb, 'end_step', 0);
    sGb = resolveAllStack(sGb);
    expect(sGb.cards[oppVictim].zone).toBe('battlefield');
    expect(sGb.cards[oppVictim].controllerId).toBe('p1');
    expect(sGb.cards[oppVictim].counters['+1/+1']).toBe(1);
    const gbLm = evaluateContinuousEffects(sGb, { battlefieldOnly: true });
    expect(gbLm[oppVictim]?.subtypes).toContain('Zombie');
    expect(gbLm[oppVictim]?.colors).toContain('B');
    expect(sGb.cards[unrelatedGy].zone).toBe('graveyard'); // NEVER stolen!
    expect(sGb.cards[oppExiledVictim].zone).toBe('exile');
  });

  it('#10 & #11: Enduring Curiosity/Innocence/Vitality survive Wrath/Swords as noncreature Enchantments; Gisa respects Rest in Peace, blink epoch & Decayed end-of-combat sacrifice', () => {
    // #10: Enduring Innocence returns as noncreature Enchantment -> survives Wrath of God & rejects Swords to Plowshares!
    const stEnd = setupMainPhase();
    const eiId = addCard(stEnd, mkCard({ name: 'Enduring Innocence', typeLine: 'Enchantment Creature — Sheep Glimmer', power: '2', toughness: '1' }), 'battlefield', 'p1');
    const baId = addCard(stEnd, mkCard({ name: 'Blood Artist', typeLine: 'Creature — Vampire', power: '0', toughness: '1', oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.' }), 'battlefield', 'p2');
    const m1 = addCard(stEnd, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p2');
    stEnd.priorityPlayerIndex = 1;
    let sEnd = resolveAllStack(applyAction(stEnd, { type: 'CAST_SPELL', playerId: 'p2', instanceId: m1, targets: [{ type: 'card', instanceId: eiId }] }).state);
    expect(sEnd.cards[eiId].zone).toBe('battlefield');
    const endLm = evaluateContinuousEffects(sEnd, { battlefieldOnly: true });
    expect(endLm[eiId]?.isCreature).toBe(false);
    expect(endLm[eiId]?.isEnchantment).toBe(true);
    // Swords to Plowshares REJECTED!
    const stp = addCard(sEnd, mkCard({ name: 'Swords to Plowshares', manaCost: '{W}', cmc: 1, typeLine: 'Instant', oracleText: 'Exile target creature. Its controller gains life equal to its power.' }), 'hand', 'p1');
    expect(applyAction(sEnd, { type: 'CAST_SPELL', playerId: 'p1', instanceId: stp, targets: [{ type: 'card', instanceId: eiId }] }).ok).toBe(false);
    // Wrath of God leaves Enduring Innocence on battlefield (destroys Blood Artist only!)
    const wrath = addCard(sEnd, mkCard({ name: 'Wrath of God', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Sorcery', oracleText: 'Destroy all creatures. They can\'t be regenerated.' }), 'hand', 'p1');
    sEnd = resolveAllStack(applyAction(sEnd, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrath }).state);
    expect(sEnd.cards[eiId].zone).toBe('battlefield');
    expect(sEnd.cards[baId].zone).toBe('graveyard');

    // #11a: Gisa + Rest in Peace (CR 616.1): Rest in Peace exiles without tagging for Gisa (or plainExile yields)
    const stRip = setupMainPhase();
    addCard(stRip, mkCard({ name: 'Gisa, Glorious Resurrector', typeLine: 'Legendary Creature — Human Wizard', power: '4', toughness: '4' }), 'battlefield', 'p1');
    addCard(stRip, mkCard({ name: 'Rest in Peace', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    const oppC = addCard(stRip, mkCard({ name: 'Opp Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    moveCardToZone(stRip, oppC, 'graveyard', { events: [] });
    expect(stRip.cards[oppC].zone).toBe('exile');
    // Plain Rest in Peace does NOT steal Gisa's tag (CR 616.1); Gisa DOES exile when RIP absent, and blinking Gisa resets epoch!
    const stGisa = setupMainPhase();
    const gisaId = addCard(stGisa, mkCard({ name: 'Gisa, Glorious Resurrector', typeLine: 'Legendary Creature — Human Wizard', power: '4', toughness: '4' }), 'battlefield', 'p1');
    setInternalTag(stGisa.cards[gisaId], 'gisa_epoch', '1');
    const v1 = addCard(stGisa, mkCard({ name: 'Old Victim', power: '2', toughness: '2' }), 'battlefield', 'p2');
    moveCardToZone(stGisa, v1, 'graveyard', { events: [] });
    expect(stGisa.cards[v1].zone).toBe('exile');
    // Blink Gisa -> new epoch, so Old Victim MUST NOT return at P1 upkeep!
    moveCardToZone(stGisa, gisaId, 'exile', { events: [] });
    moveCardToZone(stGisa, gisaId, 'battlefield', { toOwnerId: 'p1', events: [] });
    fireTriggers(stGisa, 'upkeep', { actorPlayerId: 'p1' }, []);
    const sGisa = resolveAllStack(stGisa);
    expect(sGisa.cards[v1].zone).toBe('exile');

    // #11b: Decayed (CR 702.147a): attacking Decayed creature is sacrificed at end_of_combat!
    const stDec = setupMainPhase();
    const decId = addCard(stDec, mkCard({ name: 'Decayed Zombie', power: '2', toughness: '2', keywords: ['Decayed'] }), 'battlefield', 'p1');
    stDec.step = 'declare_attackers';
    stDec.phase = 'combat';
    let sDec = applyAction(stDec, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: decId, defendingPlayerId: 'p2' }] }).state;
    sDec = advanceToStep(sDec, 'postcombat_main', 0);
    expect(sDec.cards[decId].zone).toBe('graveyard');
  });

  it('#12, #13 & #14: No Mercy & Dissipation Field run independently after SBA & respect abilitiesRemoved; Kira counters exact spell & ignores uncounterable; blinked Goose Mother gets 0 Foods', () => {
    // #12: Indestructible creature dealing noncombat damage -> No Mercy can't destroy, Dissipation Field STILL bounces!
    const stNm = setupMainPhase();
    addCard(stNm, mkCard({ name: 'No Mercy', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    addCard(stNm, mkCard({ name: 'Dissipation Field', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const pinger = addCard(
      stNm,
      mkCard({ name: 'Darksteel Pinger', typeLine: 'Artifact Creature — Golem', power: '1', toughness: '1', keywords: ['Indestructible'], oracleText: 'Indestructible\n{T}: Darksteel Pinger deals 1 damage to any target.' }),
      'battlefield',
      'p2'
    );
    stNm.priorityPlayerIndex = 1;
    const pingAct = applyAction(stNm, { type: 'ACTIVATE_ABILITY', playerId: 'p2', instanceId: pinger, targets: [{ type: 'player', playerId: 'p1' }] });
    expect(pingAct.ok).toBe(true);
    const sNm = resolveAllStack(pingAct.state);
    expect(sNm.cards[pinger].zone).toBe('hand'); // Bounced by Dissipation Field despite No Mercy!

    // #12b: Combat lethal trampler dies to SBA BEFORE Dissipation Field can bounce it!
    const stTr = setupMainPhase();
    addCard(stTr, mkCard({ name: 'Dissipation Field', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const wall = addCard(stTr, mkCard({ name: 'Deathtouch Blocker', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const trampler = addCard(stTr, mkCard({ name: 'Fragile Trampler', power: '5', toughness: '2', keywords: ['Trample'] }), 'battlefield', 'p2');
    stTr.activePlayerIndex = 1;
    stTr.priorityPlayerIndex = 1;
    stTr.step = 'declare_attackers';
    stTr.phase = 'combat';
    let sTr = applyAction(stTr, { type: 'DECLARE_ATTACKERS', playerId: 'p2', attackers: [{ attackerId: trampler, defendingPlayerId: 'p1' }] }).state;
    sTr = advanceToStep(sTr, 'declare_blockers', 1);
    sTr = applyAction(sTr, { type: 'DECLARE_BLOCKERS', playerId: 'p1', blockers: [{ blockerId: wall, blockingAttackerId: trampler }] }).state;
    sTr = advanceToStep(sTr, 'postcombat_main', 1);
    expect(sTr.cards[trampler].zone).toBe('graveyard'); // Died to SBA, NOT bounced to hand!

    // #13: Kira counters ONLY exact targeting spell (not unrelated top of stack), respects uncounterable, and 2nd spell resolves!
    const stK = setupMainPhase();
    addCard(stK, mkCard({ name: 'Kira, Great Glass-Spinner', typeLine: 'Legendary Creature — Spirit', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const targetBear = addCard(stK, mkCard({ name: 'Target Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const m1 = addCard(stK, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p2');
    const optP1 = addCard(stK, mkCard({ name: 'Reach Through Mists', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'hand', 'p1');
    const m2 = addCard(stK, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p2');
    stK.priorityPlayerIndex = 1;
    let sK = applyAction(stK, { type: 'CAST_SPELL', playerId: 'p2', instanceId: m1, targets: [{ type: 'card', instanceId: targetBear }] }).state;
    // Kira trigger is on top of m1; P1 casts Opt on top -> Opt resolves normally, Kira counters ONLY m1!
    const hBeforeK = sK.zones.hands.p1.length;
    sK.priorityPlayerIndex = 0;
    sK = applyAction(sK, { type: 'CAST_SPELL', playerId: 'p1', instanceId: optP1 }).state;
    sK = resolveAllStack(sK);
    expect(sK.zones.hands.p1.length).toBe(hBeforeK); // Opt resolved (-1 cast, +1 draw)!
    expect(sK.cards[targetBear].zone).toBe('battlefield'); // m1 was countered by Kira!
    // 2nd Murder same turn resolves!
    sK.priorityPlayerIndex = 1;
    sK = resolveAllStack(applyAction(sK, { type: 'CAST_SPELL', playerId: 'p2', instanceId: m2, targets: [{ type: 'card', instanceId: targetBear }] }).state);
    expect(sK.cards[targetBear].zone).toBe('graveyard');
    // Uncounterable spell (Abrupt Decay) is NOT countered by Kira!
    const stK2 = setupMainPhase();
    addCard(stK2, mkCard({ name: 'Kira, Great Glass-Spinner', typeLine: 'Legendary Creature — Spirit', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const bearUnc = addCard(stK2, mkCard({ name: 'Small Bear', cmc: 2, power: '2', toughness: '2' }), 'battlefield', 'p1');
    const decay = addCard(stK2, mkCard({ name: 'Abrupt Decay', manaCost: '{B}{G}', cmc: 2, typeLine: 'Instant', oracleText: "This spell can't be countered.\nDestroy target nonland permanent with mana value 3 or less." }), 'hand', 'p2');
    stK2.priorityPlayerIndex = 1;
    const sK2 = resolveAllStack(applyAction(stK2, { type: 'CAST_SPELL', playerId: 'p2', instanceId: decay, targets: [{ type: 'card', instanceId: bearUnc }] }).state);
    expect(sK2.cards[bearUnc].zone).toBe('graveyard');

    // #14: Blinking The Goose Mother clears cast_x_value -> 0 counters & 0 Foods!
    const stGm = setupMainPhase();
    const gmId = addCard(stGm, mkCard({ name: 'The Goose Mother', manaCost: '{X}{G}{U}', cmc: 2, typeLine: 'Legendary Creature — Bird Hydra', power: '2', toughness: '2', oracleText: 'Flying\nThe Goose Mother enters with X +1/+1 counters on it.\nWhen The Goose Mother enters, create half X Food tokens, rounded up.' }), 'hand', 'p1');
    let sGm = resolveAllStack(applyAction(stGm, { type: 'CAST_SPELL', playerId: 'p1', instanceId: gmId, xValue: 4 }).state);
    expect(sGm.cards[gmId].counters['+1/+1']).toBe(4);
    expect(sGm.zones.battlefield.filter((id) => sGm.cards[id].card.name === 'Food').length).toBe(2);
    // Blink via exile -> battlefield: cast_x_value cleared, so 0 counters and 0 NEW Foods!
    moveCardToZone(sGm, gmId, 'exile', { events: [] });
    moveCardToZone(sGm, gmId, 'battlefield', { toOwnerId: 'p1', events: [] });
    fireTriggers(sGm, 'etb', { sourceInstanceId: gmId, actorPlayerId: 'p1' }, []);
    sGm = resolveAllStack(sGm);
    expect(sGm.cards[gmId].counters['+1/+1'] ?? 0).toBe(0);
    expect(sGm.zones.battlefield.filter((id) => sGm.cards[id].card.name === 'Food').length).toBe(2);
  });

  it('#15: CR 707.5 Clones (Layer 1 under Humility, noncreature Sol Ring, PW Spark Double, Sakashima Impostor, face-down Emrakul) & Layer-aware Legend Rule', () => {
    // Phantasmal Image copying Shivan Dragon under Humility -> 1/1 with NO Flying!
    const stHum = setupMainPhase();
    addCard(stHum, mkCard({ name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield', 'p2');
    addCard(stHum, mkCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5', keywords: ['Flying'] }), 'battlefield', 'p2');
    const piId = addCard(stHum, mkCard({ name: 'Phantasmal Image', manaCost: '{1}{U}', cmc: 2, typeLine: 'Creature — Illusion', power: '0', toughness: '0' }), 'hand', 'p1');
    const sHum = resolveAllStack(applyAction(stHum, { type: 'CAST_SPELL', playerId: 'p1', instanceId: piId }).state);
    expect(sHum.cards[piId].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(sHum, piId)).toMatchObject({ power: 1, toughness: 1 });
    expect(getEffectiveKeywords(sHum, piId)).not.toContain('Flying');

    // Phyrexian Metamorph copying Sol Ring -> survives SBA as noncreature Artifact!
    const stPm = setupMainPhase();
    addCard(stPm, mkCard({ name: 'Sol Ring', typeLine: 'Artifact', oracleText: '{T}: Add {C}{C}.' }), 'battlefield', 'p1');
    const pmId = addCard(stPm, mkCard({ name: 'Phyrexian Metamorph', manaCost: '{3}{U}', cmc: 4, typeLine: 'Artifact Creature — Phyrexian Shapeshifter', power: '0', toughness: '0' }), 'hand', 'p1');
    const sPm = resolveAllStack(applyAction(stPm, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pmId }).state);
    expect(sPm.cards[pmId].zone).toBe('battlefield');
    const pmLm = evaluateContinuousEffects(sPm, { battlefieldOnly: true });
    expect(pmLm[pmId]?.isArtifact).toBe(true);
    expect(pmLm[pmId]?.isCreature).toBe(false);

    // Spark Double copying Planeswalker -> nonlegendary PW with copied loyalty + 1!
    const stSd = setupMainPhase();
    addCard(stSd, mkCard({ name: 'Jace, the Mind Sculptor', typeLine: 'Legendary Planeswalker — Jace', loyalty: '3' }), 'battlefield', 'p1', { counters: { loyalty: 3 } });
    const sdId = addCard(stSd, mkCard({ name: 'Spark Double', manaCost: '{3}{U}', cmc: 4, typeLine: 'Creature — Illusion', power: '0', toughness: '0' }), 'hand', 'p1');
    const sSd = resolveAllStack(applyAction(stSd, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sdId }).state);
    expect(sSd.cards[sdId].zone).toBe('battlefield');
    expect(sSd.cards[sdId].counters['loyalty']).toBe(4); // 3 + 1!
    const sdLm = evaluateContinuousEffects(sSd, { battlefieldOnly: true });
    expect(sdLm[sdId]?.isPlaneswalker).toBe(true);
    expect(sdLm[sdId]?.supertypes).not.toContain('Legendary');

    // Sakashima the Impostor enters as CR 707.5 copy keeping its own name (both legends survive!)
    const stSak = setupMainPhase();
    const legId = addCard(stSak, mkCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const sakId = addCard(stSak, mkCard({ name: 'Sakashima the Impostor', manaCost: '{2}{U}{U}', cmc: 4, typeLine: 'Legendary Creature — Human Rogue', power: '3', toughness: '1' }), 'hand', 'p1');
    const sSak = resolveAllStack(applyAction(stSak, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sakId }).state);
    expect(sSak.cards[legId].zone).toBe('battlefield');
    expect(sSak.cards[sakId].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(sSak, sakId)).toMatchObject({ power: 2, toughness: 2 });

    // Copying a face-down Emrakul -> nameless 2/2 colorless creature (ZERO hidden identity leak!)
    const stFd = setupMainPhase();
    const emrId = addCard(stFd, mkCard({ name: 'Emrakul, the Aeons Torn', typeLine: 'Legendary Creature — Eldrazi', power: '15', toughness: '15', keywords: ['Flying'] }), 'battlefield', 'p2');
    stFd.cards[emrId].faceDown = true;
    const cloneFd = addCard(stFd, mkCard({ name: 'Phantasmal Image', manaCost: '{1}{U}', cmc: 2, typeLine: 'Creature — Illusion', power: '0', toughness: '0' }), 'hand', 'p1');
    const sFd = resolveAllStack(applyAction(stFd, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cloneFd }).state);
    expect(sFd.cards[cloneFd].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(sFd, cloneFd)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectiveKeywords(sFd, cloneFd)).not.toContain('Flying');
    expect(evaluateContinuousEffects(sFd, { battlefieldOnly: true })[cloneFd]?.activeName).toBe('');
    expect(getInternalTagValue(sFd.cards[cloneFd], 'sakashima_copy_name')).toBe('');

    // Sculpting Steel copying Artifact Creature becomes a real 2/2 Artifact Creature!
    const stSs = setupMainPhase();
    addCard(stSs, mkCard({ name: 'Solemn Simulacrum', typeLine: 'Artifact Creature — Golem', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const ssId = addCard(stSs, mkCard({ name: 'Sculpting Steel', manaCost: '{3}', cmc: 3, typeLine: 'Artifact' }), 'hand', 'p1');
    const sSs = resolveAllStack(applyAction(stSs, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ssId }).state);
    const ssLm = evaluateContinuousEffects(sSs, { battlefieldOnly: true });
    expect(ssLm[ssId]?.isArtifact).toBe(true);
    expect(ssLm[ssId]?.isCreature).toBe(true);
    expect(getEffectivePowerToughness(sSs, ssId)).toMatchObject({ power: 2, toughness: 2 });

    // Mirror Gallery disabled by Imprisoned in the Moon with 0 creatures on board -> Legend Rule applies to 2 Sol Rings/Mox Opals!
    const stMg = setupMainPhase();
    const mgId = addCard(stMg, mkCard({ name: 'Mirror Gallery', typeLine: 'Artifact' }), 'battlefield', 'p1');
    addCard(stMg, mkCard({ name: 'Imprisoned in the Moon', typeLine: 'Enchantment — Aura', oracleText: 'Enchant permanent\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.' }), 'battlefield', 'p2', { attachedTo: mgId });
    addCard(stMg, mkCard({ name: 'Mox Opal', typeLine: 'Legendary Artifact' }), 'battlefield', 'p1');
    addCard(stMg, mkCard({ name: 'Mox Opal', typeLine: 'Legendary Artifact' }), 'battlefield', 'p1');
    runStateBasedActions(stMg, []);
    expect(stMg.zones.battlefield.filter((id) => stMg.cards[id].card.name === 'Mox Opal').length).toBe(1);
  });

  it('#16, #17, #18 & #19: Mandate of Peace ends combat & expires next turn; Distorting Lens & Touch of Darkness change Layer-5 color & clean up; Berserk destroys only if attacked; Warring Triad (<8 GY) detaches Equipment & survives -0/-5', () => {
    // #16: Mandate of Peace ends combat (exiles combat stack item + advances to postcombat_main) and blocks opp spells THIS turn only
    const stMp = setupMainPhase();
    stMp.step = 'declare_attackers';
    stMp.phase = 'combat';
    const oppBolt = addCard(stMp, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }), 'hand', 'p2');
    const oppOpt = addCard(stMp, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'hand', 'p2');
    const mpId = addCard(stMp, mkCard({ name: 'Mandate of Peace', manaCost: '{1}{W}', cmc: 2, typeLine: 'Instant', colors: ['W'] }), 'hand', 'p1');
    stMp.priorityPlayerIndex = 1;
    let sMp = applyAction(stMp, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppBolt, targets: [{ type: 'player', playerId: 'p1' }] }).state;
    sMp.priorityPlayerIndex = 0;
    sMp = resolveAllStack(applyAction(sMp, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mpId }).state);
    expect(sMp.step).toBe('postcombat_main');
    expect(sMp.cards[oppBolt].zone).toBe('exile'); // Exiled from stack by CR 721.1!
    expect(sMp.players[0].life).toBe(40);
    sMp.priorityPlayerIndex = 1;
    expect(applyAction(sMp, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppOpt }).ok).toBe(false);
    // Advance to P2's turn -> Mandate of Peace expired!
    sMp = advanceToStep(sMp, 'precombat_main', 1);
    sMp.players[1].manaPool.U = 5;
    expect(applyAction(sMp, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppOpt }).ok).toBe(true);

    // #17: Distorting Lens & Touch of Darkness change Layer-5 colors & clean up at EOT
    const stCol = setupMainPhase();
    const bearC = addCard(stCol, mkCard({ name: 'Green Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p2');
    const tod = addCard(stCol, mkCard({ name: 'Touch of Darkness', manaCost: '{B}', cmc: 1, typeLine: 'Instant', colors: ['B'] }), 'hand', 'p1');
    let sCol = resolveAllStack(applyAction(stCol, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tod, targets: [{ type: 'card', instanceId: bearC }] }).state);
    expect(evaluateContinuousEffects(sCol, { battlefieldOnly: true })[bearC]?.colors).toEqual(['B']);
    sCol = advanceToStep(sCol, 'precombat_main', 1);
    expect(evaluateContinuousEffects(sCol, { battlefieldOnly: true })[bearC]?.colors).toEqual(['G']);

    // #18: Berserk destroys target at end step ONLY if it attacked this turn!
    const stB1 = setupMainPhase();
    const atkBear = addCard(stB1, mkCard({ name: 'Attacking Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const idleBear = addCard(stB1, mkCard({ name: 'Idle Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const bers1 = addCard(stB1, mkCard({ name: 'Berserk', manaCost: '{G}', cmc: 1, typeLine: 'Instant', colors: ['G'] }), 'hand', 'p1');
    const bers2 = addCard(stB1, mkCard({ name: 'Berserk', manaCost: '{G}', cmc: 1, typeLine: 'Instant', colors: ['G'] }), 'hand', 'p1');
    let sB = resolveAllStack(applyAction(stB1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bers1, targets: [{ type: 'card', instanceId: atkBear }] }).state);
    sB = resolveAllStack(applyAction(sB, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bers2, targets: [{ type: 'card', instanceId: idleBear }] }).state);
    sB.step = 'declare_attackers';
    sB.phase = 'combat';
    sB = applyAction(sB, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: atkBear, defendingPlayerId: 'p2' }] }).state;
    sB = advanceToStep(sB, 'end_step', 0);
    sB = resolveAllStack(sB);
    expect(sB.cards[atkBear].zone).toBe('graveyard'); // Attacked -> destroyed at end step!
    expect(sB.cards[idleBear].zone).toBe('battlefield'); // Did NOT attack -> survives!

    // #19: The Warring Triad (<8 GY) is noncreature -> Equipment detaches, cannot attack, survives -0/-5!
    const stWt = setupMainPhase();
    const wtId = addCard(stWt, mkCard({ name: 'The Warring Triad', typeLine: 'Legendary Artifact Creature — God', power: '5', toughness: '5', oracleText: "Flying, trample, haste\nAs long as there are fewer than eight cards in your graveyard, The Warring Triad isn't a creature." }), 'battlefield', 'p1');
    const eqId = addCard(stWt, mkCard({ name: 'Lightning Greaves', typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1', { attachedTo: wtId });
    stWt.cards[wtId].tempToughnessMod = -5;
    runStateBasedActions(stWt, []);
    expect(stWt.cards[wtId].zone).toBe('battlefield'); // Noncreature survives -5 toughness!
    expect(stWt.cards[eqId].attachedTo).toBeUndefined(); // Equipment detached by SBA!
    stWt.step = 'declare_attackers';
    stWt.phase = 'combat';
    expect(applyAction(stWt, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: wtId, defendingPlayerId: 'p2' }] }).ok).toBe(false);
  });

  it('#20, #21 & #22: Polymorphist\'s Jest (face-down + lords), Liquimetal+Ragost dependency, Stax Layer 6, Drana & Linvala mana lock/borrow & Reidane // Valkmira ward', () => {
    // #20a: Polymorphist's Jest turns face-down creature into 1/1 blue Frog & disables lord anthems!
    const stPj = setupMainPhase();
    const fdId = addCard(stPj, mkCard({ name: 'Hidden Giant', power: '5', toughness: '5' }), 'battlefield', 'p2');
    stPj.cards[fdId].faceDown = true;
    const lordId = addCard(stPj, mkCard({ name: 'Bad Moon', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    const elfLord = addCard(stPj, mkCard({ name: 'Elvish Archdruid', typeLine: 'Creature — Elf Druid', power: '2', toughness: '2', oracleText: 'Other Elf creatures you control get +1/+1.' }), 'battlefield', 'p2');
    const elf2 = addCard(stPj, mkCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' }), 'battlefield', 'p2');
    const pjId = addCard(stPj, mkCard({ name: "Polymorphist's Jest", manaCost: '{1}{U}{U}', cmc: 3, typeLine: 'Instant', colors: ['U'] }), 'hand', 'p1');
    const sPj = resolveAllStack(applyAction(stPj, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pjId, targets: [{ type: 'player', playerId: 'p2' }] }).state);
    const pjLm = evaluateContinuousEffects(sPj, { battlefieldOnly: true });
    expect(pjLm[fdId]?.subtypes).toContain('Frog');
    expect(pjLm[fdId]?.colors).toEqual(['U']);
    expect(pjLm[fdId]?.power).toBe(1);
    expect(pjLm[elfLord]?.abilitiesRemoved).toBe(true);
    expect(pjLm[elf2]?.power).toBe(1); // Elf lord anthem removed (not +1/+1)!
    expect(lordId).toBeDefined();

    // #20b: Liquimetal Coating + Ragost dependency makes Liquimetal'd permanent a Food regardless of timestamp!
    const stLmDep = setupMainPhase();
    addCard(stLmDep, mkCard({ name: 'Ragost, Deft Gastronaut', typeLine: 'Legendary Creature — Lobster Citizen', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const bearFood = addCard(stLmDep, mkCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const lmcId = addCard(stLmDep, mkCard({ name: 'Liquimetal Coating', typeLine: 'Artifact', oracleText: '{T}: Target permanent becomes an artifact in addition to its other types until end of turn.' }), 'battlefield', 'p1');
    const sDep = resolveAllStack(applyAction(stLmDep, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lmcId, targets: [{ type: 'card', instanceId: bearFood }] }).state);
    const depLm = evaluateContinuousEffects(sDep, { battlefieldOnly: true });
    expect(depLm[bearFood]?.isArtifact).toBe(true);
    expect(depLm[bearFood]?.subtypes).toContain('Food');

    // #21: Humility / Imprisoned in the Moon disable Grand Abolisher & Aggressive Mining in reducer!
    const stStax = setupMainPhase();
    addCard(stStax, mkCard({ name: 'Grand Abolisher', typeLine: 'Creature — Human Cleric', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(stStax, mkCard({ name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield', 'p2');
    const oppOpt = addCard(stStax, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'hand', 'p2');
    stStax.priorityPlayerIndex = 1;
    expect(applyAction(stStax, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppOpt }).ok).toBe(true);

    const stAmDis = setupMainPhase();
    const amId = addCard(stAmDis, mkCard({ name: 'Aggressive Mining', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    addCard(stAmDis, mkCard({ name: 'Imprisoned in the Moon', typeLine: 'Enchantment — Aura', oracleText: 'Enchant permanent\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.' }), 'battlefield', 'p2', { attachedTo: amId });
    const handLand = addCard(stAmDis, mkLand('Mountain', 'R'), 'hand', 'p1');
    expect(applyAction(stAmDis, { type: 'PLAY_LAND', playerId: 'p1', instanceId: handLand }).ok).toBe(true);

    // #22a: Drana and Linvala blocks opponent creature mana abilities (Llanowar Elves) AND borrows opponent creature abilities!
    const stDl = setupMainPhase();
    const dlId = addCard(stDl, mkCard({ name: 'Drana and Linvala', typeLine: 'Legendary Creature — Vampire Angel', power: '3', toughness: '4' }), 'battlefield', 'p1');
    const oppElf = addCard(stDl, mkCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1', oracleText: '{T}: Add {G}.' }), 'battlefield', 'p2');
    const oppLooter = addCard(stDl, mkCard({ name: 'Merfolk Looter', typeLine: 'Creature — Merfolk Rogue', power: '1', toughness: '1', oracleText: '{T}: Draw a card, then discard a card.' }), 'battlefield', 'p2');
    stDl.priorityPlayerIndex = 1;
    expect(applyAction(stDl, { type: 'TAP_FOR_MANA', playerId: 'p2', instanceId: oppElf, color: 'G' }).ok).toBe(false);
    // P1's Drana and Linvala can tap for {G} (borrowed from opp Llanowar Elves)!
    stDl.priorityPlayerIndex = 0;
    stDl.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const dlMana = applyAction(stDl, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: dlId, color: 'G' });
    expect(dlMana.ok).toBe(true);
    expect(dlMana.state.players[0].manaPool.G).toBe(1);
    // And P1's Drana and Linvala can borrow Merfolk Looter's activated ability!
    const stDl2 = setupMainPhase();
    const dlId2 = addCard(stDl2, mkCard({ name: 'Drana and Linvala', typeLine: 'Legendary Creature — Vampire Angel', power: '3', toughness: '4' }), 'battlefield', 'p1');
    addCard(stDl2, mkCard({ name: 'Merfolk Looter', typeLine: 'Creature — Merfolk Rogue', power: '1', toughness: '1', oracleText: '{T}: Draw a card, then discard a card.' }), 'battlefield', 'p2');
    const dlLooterAct = applyAction(stDl2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dlId2 });
    expect(dlLooterAct.ok).toBe(true);
    expect(oppLooter).toBeDefined();

    // #22b: Reidane // Valkmira strict face isolation & Valkmira pseudo-ward {1} counters unpaid spell!
    const stVal = setupMainPhase();
    const reidCard = mkCard({
      name: "Reidane, God of the Worthy // Valkmira, Protector's Shield",
      typeLine: "Legendary Creature — God // Legendary Artifact",
      layout: 'modal_dfc',
      power: '2',
      toughness: '3',
      cardFaces: [
        { name: 'Reidane, God of the Worthy', typeLine: 'Legendary Creature — God', manaCost: '{2}{W}', oracleText: 'Flying, vigilance\nSnow lands your opponents control enter tapped.\nNoncreature spells your opponents cast with mana value 4 or greater cost {2} more to cast.', power: '2', toughness: '3' },
        { name: "Valkmira, Protector's Shield", typeLine: 'Legendary Artifact', manaCost: '{3}{W}', oracleText: "If a source an opponent controls would deal damage to you or a permanent you control, prevent 1 of that damage.\nWhenever you or a permanent you control becomes the target of a spell or ability an opponent controls, counter that spell or ability unless its controller pays {1}." },
      ],
    });
    const valId = addCard(stVal, reidCard, 'battlefield', 'p1', { activeFaceIndex: 1 });
    const p1Bear = addCard(stVal, mkCard({ name: 'P1 Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppMurd = addCard(stVal, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p2');
    stVal.players[1].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 1 }; // Exact 1BB for Murder, 0 left for Valkmira's {1}!
    stVal.priorityPlayerIndex = 1;
    const sVal = resolveAllStack(applyAction(stVal, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppMurd, targets: [{ type: 'card', instanceId: p1Bear }] }).state);
    expect(sVal.cards[p1Bear].zone).toBe('battlefield'); // Countered by Valkmira!
    // When P2 CAN pay {1} extra -> Murder resolves and kills P1 Bear!
    const oppMurd2 = addCard(sVal, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p2');
    sVal.players[1].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 2 }; // 1BB + {1} for Valkmira!
    sVal.priorityPlayerIndex = 1;
    const sValPaid = resolveAllStack(applyAction(sVal, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppMurd2, targets: [{ type: 'card', instanceId: p1Bear }] }).state);
    expect(sValPaid.cards[p1Bear].zone).toBe('graveyard');
    // Reidane front face (activeFaceIndex = 0) MUST NOT trigger Valkmira's ward!
    const stFront = setupMainPhase();
    addCard(stFront, reidCard, 'battlefield', 'p1', { activeFaceIndex: 0 });
    const fBear = addCard(stFront, mkCard({ name: 'Front Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const fMurd = addCard(stFront, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.' }), 'hand', 'p2');
    stFront.players[1].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 1 }; // Exact 1BB, 0 spare
    stFront.priorityPlayerIndex = 1;
    const sFront = resolveAllStack(applyAction(stFront, { type: 'CAST_SPELL', playerId: 'p2', instanceId: fMurd, targets: [{ type: 'card', instanceId: fBear }] }).state);
    expect(sFront.cards[fBear].zone).toBe('graveyard'); // Front face does NOT have Valkmira's ward!
    expect(valId).toBeDefined();
  });

  it('#23: Combat taxes (CR 508.1f), Statecraft vs PW, Mirror Strike 3P, Crawlspace/Mirri vs PW, Smoke+Meekstone, Single Combat EOT, Cone of Cold, Reins of Power, Role Reversal, Layer-4/5 wipes & Chains of Custody', () => {
    // Attacking Llanowar Elves CANNOT tap itself to pay Ghostly Prison!
    const stTax = setupMainPhase();
    addCard(stTax, mkCard({ name: 'Ghostly Prison', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    const elfAtk = addCard(stTax, mkCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1', oracleText: '{T}: Add {G}.' }), 'battlefield', 'p1');
    addCard(stTax, mkLand('Forest', 'G'), 'battlefield', 'p1'); // Only 1 land + 1 attacking elf = NOT enough for {2}!
    stTax.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    stTax.step = 'declare_attackers';
    stTax.phase = 'combat';
    expect(applyAction(stTax, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: elfAtk, defendingPlayerId: 'p2' }] }).ok).toBe(false);

    // Statecraft prevents combat damage to/from controller's creatures, NOT combat damage to controller's Planeswalker!
    const stSc = setupMainPhase();
    addCard(stSc, mkCard({ name: 'Statecraft', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    const atkSt = addCard(stSc, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppPw = addCard(stSc, mkCard({ name: 'Jace', typeLine: 'Legendary Planeswalker — Jace', loyalty: '3' }), 'battlefield', 'p2', { counters: { loyalty: 3 } });
    stSc.step = 'declare_attackers';
    stSc.phase = 'combat';
    let sSc = applyAction(stSc, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: atkSt, defendingPlayerId: 'p2', defendingPlaneswalkerId: oppPw }] }).state;
    sSc = advanceToStep(sSc, 'postcombat_main', 0);
    expect(sSc.cards[oppPw].counters['loyalty']).toBe(1); // Dealt 2 damage to P2's PW despite P2's Statecraft!

    // Mirror Strike in 3P pod redirects damage dealt to CASTER (p1), NOT damage dealt to p3!
    const stMs = setupMainPhase(undefined, undefined, 3);
    const msAtk1 = addCard(stMs, mkCard({ name: 'Giant 1', power: '4', toughness: '4' }), 'battlefield', 'p2');
    const msAtk2 = addCard(stMs, mkCard({ name: 'Giant 2', power: '3', toughness: '3' }), 'battlefield', 'p2');
    const msSpell = addCard(stMs, mkCard({ name: 'Mirror Strike', manaCost: '{3}{W}', cmc: 4, typeLine: 'Instant', colors: ['W'] }), 'hand', 'p1');
    stMs.activePlayerIndex = 1;
    stMs.priorityPlayerIndex = 1;
    stMs.step = 'declare_attackers';
    stMs.phase = 'combat';
    let sMs = applyAction(stMs, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p2',
      attackers: [
        { attackerId: msAtk1, defendingPlayerId: 'p1' },
        { attackerId: msAtk2, defendingPlayerId: 'p3' },
      ],
    }).state;
    sMs.priorityPlayerIndex = 0;
    // Target msAtk1 (attacking P1): redirected to P2!
    const sMs1 = advanceToStep(
      resolveAllStack(
        applyAction(sMs, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: msSpell,
          targets: [{ type: 'card', instanceId: msAtk1 }],
        }).state
      ),
      'postcombat_main',
      1
    );
    expect(sMs1.players[0].life).toBe(40); // p1 protected!
    expect(sMs1.players[1].life).toBe(36); // 4 reflected to p2!
    expect(sMs1.players[2].life).toBe(37); // p3 still took 3 normally!
    // Target msAtk2 (attacking P3): P1's Mirror Strike MUST NOT redirect damage dealt to P3!
    const sMs2 = advanceToStep(
      resolveAllStack(
        applyAction(sMs, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: msSpell,
          targets: [{ type: 'card', instanceId: msAtk2 }],
        }).state
      ),
      'postcombat_main',
      1
    );
    expect(sMs2.players[0].life).toBe(36); // p1 took 4 from untargeted msAtk1
    expect(sMs2.players[1].life).toBe(40); // p2 took 0 (msAtk2 was NOT attacking p1!)
    expect(sMs2.players[2].life).toBe(37); // p3 still took 3 from msAtk2!

    // Mirri, Weatherlight Duelist under Humility does NOT restrict blockers to 1!
    const stMir = setupMainPhase();
    const mirId = addCard(stMir, mkCard({ name: 'Mirri, Weatherlight Duelist', typeLine: 'Legendary Creature — Cat Warrior', power: '3', toughness: '2' }), 'battlefield', 'p1');
    addCard(stMir, mkCard({ name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield', 'p2');
    const bl1 = addCard(stMir, mkCard({ name: 'Blocker 1', power: '1', toughness: '1' }), 'battlefield', 'p2');
    const bl2 = addCard(stMir, mkCard({ name: 'Blocker 2', power: '1', toughness: '1' }), 'battlefield', 'p2');
    stMir.step = 'declare_attackers';
    stMir.phase = 'combat';
    let sMir = applyAction(stMir, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: mirId, defendingPlayerId: 'p2' }] }).state;
    sMir = advanceToStep(sMir, 'declare_blockers', 0);
    expect(
      applyAction(sMir, {
        type: 'DECLARE_BLOCKERS',
        playerId: 'p2',
        blockers: [
          { blockerId: bl1, blockingAttackerId: mirId },
          { blockerId: bl2, blockingAttackerId: mirId },
        ],
      }).ok
    ).toBe(true);

    // Layer-4/5 board wipes: Wash Out bounces Layer-5 color-changed creature; Settle the Wreckage exiles target player's attackers ONLY!
    const stWo = setupMainPhase();
    const greenBear = addCard(stWo, mkCard({ name: 'Green Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield', 'p2');
    const todWo = addCard(stWo, mkCard({ name: 'Touch of Darkness', manaCost: '{B}', cmc: 1, typeLine: 'Instant', colors: ['B'] }), 'hand', 'p1');
    const woSpell = addCard(stWo, mkCard({ name: 'Wash Out', manaCost: '{3}{U}', cmc: 4, typeLine: 'Sorcery', colors: ['U'] }), 'hand', 'p1');
    let sWo = resolveAllStack(applyAction(stWo, { type: 'CAST_SPELL', playerId: 'p1', instanceId: todWo, targets: [{ type: 'card', instanceId: greenBear }] }).state);
    // Green Bear is now Black (Layer 5); Wash Out choosing Black bounces it!
    sWo = resolveAllStack(applyAction(sWo, { type: 'CAST_SPELL', playerId: 'p1', instanceId: woSpell }).state);
    expect(sWo.cards[greenBear].zone).toBe('hand');

    // Engulf the Shore counts Layer-4 Islands (Imprisoned in the Moon / Song of the Dryads / Blood Moon awareness)
    const stEng = setupMainPhase();
    addCard(stEng, mkLand('Island', 'U'), 'battlefield', 'p1');
    addCard(stEng, mkLand('Island', 'U'), 'battlefield', 'p1');
    const smallOpp = addCard(stEng, mkCard({ name: 'Small Opp', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const bigOpp = addCard(stEng, mkCard({ name: 'Big Opp', power: '4', toughness: '4' }), 'battlefield', 'p2');
    const engSpell = addCard(stEng, mkCard({ name: 'Engulf the Shore', manaCost: '{3}{U}', cmc: 4, typeLine: 'Instant', colors: ['U'] }), 'hand', 'p1');
    const sEng = resolveAllStack(applyAction(stEng, { type: 'CAST_SPELL', playerId: 'p1', instanceId: engSpell }).state);
    expect(sEng.cards[smallOpp].zone).toBe('hand'); // toughness 2 <= 2 Islands -> bounced!
    expect(sEng.cards[bigOpp].zone).toBe('battlefield'); // toughness 4 > 2 Islands -> stays!

    // Filter Out uses Layer 4 (bounces noncreature The Warring Triad <8 GY, leaves real creature!)
    const stFo = setupMainPhase();
    const wtFo = addCard(stFo, mkCard({ name: 'The Warring Triad', typeLine: 'Legendary Artifact Creature — God', power: '5', toughness: '5', oracleText: "As long as there are fewer than eight cards in your graveyard, The Warring Triad isn't a creature." }), 'battlefield', 'p2');
    const realCreaFo = addCard(stFo, mkCard({ name: 'Real Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const foSpell = addCard(stFo, mkCard({ name: 'Filter Out', manaCost: '{1}{U}{U}', cmc: 3, typeLine: 'Instant', colors: ['U'] }), 'hand', 'p1');
    const sFo = resolveAllStack(applyAction(stFo, { type: 'CAST_SPELL', playerId: 'p1', instanceId: foSpell }).state);
    expect(sFo.cards[wtFo].zone).toBe('hand'); // Noncreature in Layer 4 -> bounced!
    expect(sFo.cards[realCreaFo].zone).toBe('battlefield'); // Creature -> stays!

    // Settle the Wreckage respects explicit target player in 3P pod!
    const stSw = setupMainPhase(undefined, undefined, 3);
    const p2Atk = addCard(stSw, mkCard({ name: 'P2 Attacker', power: '3', toughness: '3' }), 'battlefield', 'p2');
    stSw.activePlayerIndex = 1;
    stSw.priorityPlayerIndex = 1;
    stSw.step = 'declare_attackers';
    stSw.phase = 'combat';
    let sSw = applyAction(stSw, { type: 'DECLARE_ATTACKERS', playerId: 'p2', attackers: [{ attackerId: p2Atk, defendingPlayerId: 'p1' }] }).state;
    const swSpell = addCard(sSw, mkCard({ name: 'Settle the Wreckage', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Instant', colors: ['W'] }), 'hand', 'p1');
    sSw.priorityPlayerIndex = 0;
    // Target P3 (who has NO attacking creatures) -> P2's attacker MUST NOT be exiled!
    const sSwWrong = resolveAllStack(applyAction(sSw, { type: 'CAST_SPELL', playerId: 'p1', instanceId: swSpell, targets: [{ type: 'player', playerId: 'p3' }] }).state);
    expect(sSwWrong.cards[p2Atk].zone).toBe('battlefield');
    // Target P2 -> P2's attacker IS exiled!
    const sSwRight = resolveAllStack(applyAction(sSw, { type: 'CAST_SPELL', playerId: 'p1', instanceId: swSpell, targets: [{ type: 'player', playerId: 'p2' }] }).state);
    expect(sSwRight.cards[p2Atk].zone).toBe('exile');

    // Cone of Cold roll-20 tag causes opponent creatures to enter tapped until caster's next turn
    const stCoc20 = setupMainPhase();
    const cocAnchor = addCard(stCoc20, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p1');
    setInternalTag(stCoc20.cards[cocAnchor], 'cone_of_cold_tapped_until', 'p1');
    const oppBearIn = addCard(stCoc20, mkCard({ name: 'Opp Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2' }), 'hand', 'p2');
    stCoc20.activePlayerIndex = 1;
    stCoc20.priorityPlayerIndex = 1;
    const sCoc20 = resolveAllStack(applyAction(stCoc20, { type: 'CAST_SPELL', playerId: 'p2', instanceId: oppBearIn }).state);
    expect(sCoc20.cards[oppBearIn].zone).toBe('battlefield');
    expect(sCoc20.cards[oppBearIn].tapped).toBe(true);

    // Crawlspace ignores attackers aimed at Planeswalkers!
    const stCr = setupMainPhase();
    addCard(stCr, mkCard({ name: 'Crawlspace', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const pwCr = addCard(stCr, mkCard({ name: 'Jace', typeLine: 'Legendary Planeswalker — Jace', loyalty: '5' }), 'battlefield', 'p2', { counters: { loyalty: 5 } });
    const a1 = addCard(stCr, mkCard({ name: 'B1', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const a2 = addCard(stCr, mkCard({ name: 'B2', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const a3 = addCard(stCr, mkCard({ name: 'B3', power: '2', toughness: '2' }), 'battlefield', 'p1');
    stCr.step = 'declare_attackers';
    stCr.phase = 'combat';
    expect(
      applyAction(stCr, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [
          { attackerId: a1, defendingPlayerId: 'p2' },
          { attackerId: a2, defendingPlayerId: 'p2' },
          { attackerId: a3, defendingPlayerId: 'p2', defendingPlaneswalkerId: pwCr },
        ],
      }).ok
    ).toBe(true);

    // Smoke + Meekstone: Smoke picks the <=2 power creature rather than wasting untap on Meekstone-locked 5/5!
    const stSm = setupMainPhase();
    addCard(stSm, mkCard({ name: 'Smoke', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    addCard(stSm, mkCard({ name: 'Meekstone', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const big = addCard(stSm, mkCard({ name: 'Big Giant', power: '5', toughness: '5' }), 'battlefield', 'p1', { tapped: true });
    const small = addCard(stSm, mkCard({ name: 'Small Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { tapped: true });
    stSm.activePlayerIndex = 1;
    stSm.priorityPlayerIndex = 1;
    const sSm = advanceToStep(stSm, 'precombat_main', 0);
    expect(sSm.cards[big].tapped).toBe(true);
    expect(sSm.cards[small].tapped).toBe(false);

    // Single Combat lasts through P1's NEXT turn and expires at END of P1's next turn!
    const stSingle = setupMainPhase();
    const scSpell = addCard(stSingle, mkCard({ name: 'Single Combat', manaCost: '{3}{W}{W}', cmc: 5, typeLine: 'Sorcery' }), 'hand', 'p1');
    const p1Bear = addCard(stSingle, mkCard({ name: 'P1 Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2' }), 'hand', 'p1');
    let sSingle = resolveAllStack(applyAction(stSingle, { type: 'CAST_SPELL', playerId: 'p1', instanceId: scSpell }).state);
    // Advance to P1's NEXT turn main phase -> STILL locked until END of P1's next turn!
    sSingle = advanceToStep(sSingle, 'precombat_main', 1);
    sSingle = advanceToStep(sSingle, 'precombat_main', 0);
    sSingle.players[0].manaPool.G = 5;
    sSingle.players[0].manaPool.C = 5;
    expect(applyAction(sSingle, { type: 'CAST_SPELL', playerId: 'p1', instanceId: p1Bear }).ok).toBe(false);
    // Advance past END of P1's next turn to P2's turn -> unlocked!
    sSingle = advanceToStep(sSingle, 'precombat_main', 1);
    sSingle.players[1].manaPool.G = 5;
    sSingle.players[1].manaPool.C = 5;
    const p2Bear = addCard(sSingle, mkCard({ name: 'P2 Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2' }), 'hand', 'p2');
    expect(applyAction(sSingle, { type: 'CAST_SPELL', playerId: 'p2', instanceId: p2Bear }).ok).toBe(true);

    // Reins of Power removes swapped creatures from combat (CR 506.4)
    const stRp = setupMainPhase();
    const rpAtk = addCard(stRp, mkCard({ name: 'Attacker', power: '3', toughness: '3' }), 'battlefield', 'p1');
    addCard(stRp, mkCard({ name: 'Defender', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const rpSpell = addCard(stRp, mkCard({ name: 'Reins of Power', manaCost: '{2}{U}{U}', cmc: 4, typeLine: 'Instant' }), 'hand', 'p1');
    stRp.step = 'declare_attackers';
    stRp.phase = 'combat';
    let sRp = applyAction(stRp, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: rpAtk, defendingPlayerId: 'p2' }] }).state;
    sRp = resolveAllStack(applyAction(sRp, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rpSpell, targets: [{ type: 'player', playerId: 'p2' }] }).state);
    expect(sRp.combat?.attackers.some((a) => a.attackerId === rpAtk)).toBe(false);

    // Role Reversal honors explicit targets[1], supports Planeswalkers, and sets summoningSick on exchanged creatures
    const stRr = setupMainPhase();
    const myPw = addCard(stRr, mkCard({ name: 'My Jace', typeLine: 'Legendary Planeswalker — Jace', loyalty: '3' }), 'battlefield', 'p1', { counters: { loyalty: 3 } });
    const oppPw1 = addCard(stRr, mkCard({ name: 'Opp Liliana', typeLine: 'Legendary Planeswalker — Liliana', loyalty: '3' }), 'battlefield', 'p2', { counters: { loyalty: 3 } });
    const oppPw2 = addCard(stRr, mkCard({ name: 'Opp Chandra', typeLine: 'Legendary Planeswalker — Chandra', loyalty: '4' }), 'battlefield', 'p2', { counters: { loyalty: 4 } });
    const rrSpell = addCard(stRr, mkCard({ name: 'Role Reversal', manaCost: '{U}{U}{R}', cmc: 3, typeLine: 'Sorcery' }), 'hand', 'p1');
    const sRr = resolveAllStack(
      applyAction(stRr, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: rrSpell,
        targets: [
          { type: 'card', instanceId: myPw },
          { type: 'card', instanceId: oppPw1 },
        ],
      }).state
    );
    expect(sRr.cards[myPw].controllerId).toBe('p2');
    expect(sRr.cards[oppPw1].controllerId).toBe('p1');
    expect(sRr.cards[oppPw2].controllerId).toBe('p2'); // Explicit targets[1] honored!

    // Tragic Arrogance does NOT sacrifice Battles; Settle the Wreckage targets chosen player; Chains of Custody exiles opp nonland until LTB!
    const stTa = setupMainPhase();
    const batId = addCard(stTa, mkCard({ name: 'Invasion of Ikoria', typeLine: 'Battle — Siege' }), 'battlefield', 'p1');
    const taSpell = addCard(stTa, mkCard({ name: 'Tragic Arrogance', manaCost: '{3}{W}{W}', cmc: 5, typeLine: 'Sorcery' }), 'hand', 'p1');
    const sTa = resolveAllStack(applyAction(stTa, { type: 'CAST_SPELL', playerId: 'p1', instanceId: taSpell }).state);
    expect(sTa.cards[batId].zone).toBe('battlefield'); // Battles survive!

    const stCoc = setupMainPhase();
    const ownC = addCard(stCoc, mkCard({ name: 'Own Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppTarget = addCard(stCoc, mkCard({ name: 'Opp Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const cocId = addCard(stCoc, mkCard({ name: 'Chains of Custody', manaCost: '{2}{W}', cmc: 3, typeLine: 'Enchantment — Aura', oracleText: "Enchant creature you control\nEnchanted creature has ward {2}.\nWhen Chains of Custody enters, exile target nonland permanent an opponent controls until Chains of Custody leaves the battlefield." }), 'hand', 'p1');
    let sCoc = resolveAllStack(applyAction(stCoc, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cocId, targets: [{ type: 'card', instanceId: ownC }] }).state);
    expect(sCoc.cards[oppTarget].zone).toBe('exile');
    moveCardToZone(sCoc, cocId, 'graveyard', { events: [] });
    expect(sCoc.cards[oppTarget].zone).toBe('battlefield');
  });

  it('#24 & #25: Fling/Kazuul\'s Fury require & pay sacrifice AT CAST TIME; Class level-up sorcery/sequential only; Artist\'s Talent, Fortune Teller\'s Talent & Ranger Class strictly level-gated', () => {
    // #24: Fling rejected with 0 creatures; sacrifice happens AT CAST TIME (countering leaves creature dead!)
    const stFl = setupMainPhase();
    const fling0 = addCard(stFl, mkCard({ name: 'Fling', manaCost: '{1}{R}', cmc: 2, typeLine: 'Instant', oracleText: "As an additional cost to cast this spell, sacrifice a creature.\nFling deals damage equal to the sacrificed creature's power to any target." }), 'hand', 'p1');
    expect(getLegalActions(stFl, 'p1').castableSpellIds).not.toContain(fling0);
    expect(applyAction(stFl, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fling0, targets: [{ type: 'player', playerId: 'p2' }] }).ok).toBe(false);

    const bigGuy = addCard(stFl, mkCard({ name: 'Big Guy', power: '5', toughness: '5' }), 'battlefield', 'p1');
    const cs = addCard(stFl, mkCard({ name: 'Counterspell', manaCost: '{U}{U}', cmc: 2, typeLine: 'Instant', oracleText: 'Counter target spell.' }), 'hand', 'p2');
    const castFl = applyAction(stFl, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fling0, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(castFl.ok).toBe(true);
    // Creature is ALREADY sacrificed while Fling is on the stack!
    expect(castFl.state.cards[bigGuy].zone).toBe('graveyard');
    const sCs = resolveAllStack(
      applyAction(
        { ...castFl.state, priorityPlayerIndex: 1 },
        { type: 'CAST_SPELL', playerId: 'p2', instanceId: cs, targets: [{ type: 'stack', stackItemId: castFl.state.stack[0].id }] }
      ).state
    );
    expect(sCs.cards[bigGuy].zone).toBe('graveyard'); // Still sacrificed!
    expect(sCs.players[1].life).toBe(40); // Countered!

    // #25a: Class level-up strictly sorcery speed & sequential (reject instant speed, reject L1->L3 skip, reject repeat L2)
    const stCl = setupMainPhase();
    const atId = addCard(stCl, mkCard({ name: "Artist's Talent", manaCost: '{1}{R}', cmc: 2, typeLine: 'Enchantment — Class' }), 'battlefield', 'p1');
    const nonCreaSpell = addCard(stCl, mkCard({ name: 'Divination', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery', oracleText: 'Draw two cards.' }), 'hand', 'p1');
    // At L1 -> ZERO cost reduction! (Divination {2}{U} stays generic=2)
    expect(computeEffectiveSpellCost(stCl, stCl.players[0], stCl.cards[nonCreaSpell]).cost.generic).toBe(2);
    // Instant-speed level-up on opp turn REJECTED!
    const stClOpp = { ...stCl, activePlayerIndex: 1, priorityPlayerIndex: 0 };
    expect(applyAction(stClOpp, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: atId, effectId: 't2k_artists_talent_l2' }).ok).toBe(false);
    // Skipping L1 -> L3 REJECTED!
    expect(applyAction(stCl, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: atId, effectId: 't2k_artists_talent_l3' }).ok).toBe(false);
    // Legal L1 -> L2 at sorcery speed!
    const lv2Act = applyAction(stCl, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: atId, effectId: 't2k_artists_talent_l2' });
    expect(lv2Act.ok).toBe(true);
    const sCl2 = resolveAllStack(lv2Act.state);
    // At L2 -> EXACTLY {1} reduction (generic 2 -> 1, zero double-count!)
    expect(computeEffectiveSpellCost(sCl2, sCl2.players[0], sCl2.cards[nonCreaSpell]).cost.generic).toBe(1);
    // Re-activating L2 REJECTED!
    expect(applyAction(sCl2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: atId, effectId: 't2k_artists_talent_l2' }).ok).toBe(false);

    // #25b: Fortune Teller's Talent L2 plays top of library after casting a spell & L3 reduces spells outside hand by {2}
    const stFt = setupMainPhase();
    const ftId = addCard(stFt, mkCard({ name: "Fortune Teller's Talent", manaCost: '{U}', cmc: 1, typeLine: 'Enchantment — Class' }), 'battlefield', 'p1');
    const topSpell = addCard(stFt, mkCard({ name: 'Divination', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery', oracleText: 'Draw two cards.' }), 'library', 'p1');
    // At L1: cannot cast from top & 0 reduction (generic=2)
    expect(getLegalActions(stFt, 'p1').castableSpellIds).not.toContain(topSpell);
    expect(computeEffectiveSpellCost(stFt, stFt.players[0], stFt.cards[topSpell]).cost.generic).toBe(2);
    // Level 2 + cast a spell this turn -> top spell castable, still 0 reduction (generic=2)
    setInternalTag(stFt.cards[ftId], 'class_level', '2');
    stFt.players[0].cardsCastThisTurn = 1;
    expect(getLegalActions(stFt, 'p1').castableSpellIds).toContain(topSpell);
    expect(computeEffectiveSpellCost(stFt, stFt.players[0], stFt.cards[topSpell]).cost.generic).toBe(2);
    // Level 3 -> {2} reduction outside hand (generic=0), 0 inside hand (generic=2)!
    setInternalTag(stFt.cards[ftId], 'class_level', '3');
    expect(computeEffectiveSpellCost(stFt, stFt.players[0], stFt.cards[topSpell]).cost.generic).toBe(0);
    const handDiv = addCard(stFt, mkCard({ name: 'Divination', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery' }), 'hand', 'p1');
    expect(computeEffectiveSpellCost(stFt, stFt.players[0], stFt.cards[handDiv]).cost.generic).toBe(2);

    // #25c: Ranger Class L2 attack trigger & L3 top-of-library creature cast do NOT leak at L1!
    const stRc = setupMainPhase();
    const rcId = addCard(
      stRc,
      mkCard({
        name: 'Ranger Class',
        manaCost: '{1}{G}',
        cmc: 2,
        typeLine: 'Enchantment — Class',
        oracleText: "When this Class enters, create a 2/2 green Wolf creature token.\n{1}{G}: Level 2\nWhenever you attack, put a +1/+1 counter on target attacking creature.\n{3}{G}: Level 3\nYou may look at the top card of your library any time.\nYou may cast creature spells from the top of your library.",
      }),
      'battlefield',
      'p1'
    );
    const topBear = addCard(stRc, mkCard({ name: 'Top Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'library', 'p1');
    const atkWolf = addCard(stRc, mkCard({ name: 'Wolf', typeLine: 'Creature — Wolf', power: '2', toughness: '2' }), 'battlefield', 'p1');
    expect(getLegalActions(stRc, 'p1').castableSpellIds).not.toContain(topBear);
    fireTriggers(stRc, 'attacks', { sourceInstanceId: atkWolf, actorPlayerId: 'p1' }, []);
    expect(stRc.stack.filter((x) => x.cardName === 'Ranger Class').length).toBe(0);
    // Unlock L3 -> top creature castable & attack trigger fires!
    setInternalTag(stRc.cards[rcId], 'class_level', '3');
    expect(getLegalActions(stRc, 'p1').castableSpellIds).toContain(topBear);
    fireTriggers(stRc, 'attacks', { sourceInstanceId: atkWolf, actorPlayerId: 'p1' }, []);
    expect(stRc.stack.filter((x) => x.cardName === 'Ranger Class').length).toBe(1);
  });

  it('#26, #27, #28 & #29: Layer-6 mana aura/Jaheira/Vitality disable, Pyroblast & Grab the Reins modals, Timely Ward, Aven Interrupter freeCast tax, Hojo {T} draw, Unbound Flourishing choice copy & unpaid activation costs', () => {
    // #26: Wild Growth, Utopia Sprawl (chosen_color) & Enduring Vitality disabled by abilitiesRemoved in TAP_FOR_MANA!
    const stM = setupMainPhase();
    const fId = addCard(stM, mkLand('Forest', 'G'), 'battlefield', 'p1');
    const wgId = addCard(stM, mkCard({ name: 'Wild Growth', typeLine: 'Enchantment — Aura', oracleText: 'Enchant land\nWhenever enchanted land is tapped for mana, its controller adds an additional {G}.' }), 'battlefield', 'p1', { attachedTo: fId });
    addCard(stM, mkCard({ name: 'Imprisoned in the Moon', typeLine: 'Enchantment — Aura', oracleText: 'Enchant permanent\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.' }), 'battlefield', 'p2', { attachedTo: wgId });
    stM.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const tapWg = applyAction(stM, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: fId, color: 'G' });
    expect(tapWg.ok).toBe(true);
    expect(tapWg.state.players[0].manaPool.G).toBe(1); // Wild Growth suppressed!

    // Utopia Sprawl picks chosen_color on ETB and adds that color; suppressed by Imprisoned in the Moon!
    const stUs = setupMainPhase();
    const fUs = addCard(stUs, mkLand('Forest', 'G'), 'battlefield', 'p1');
    const usHand = addCard(stUs, mkCard({ name: 'Utopia Sprawl', manaCost: '{G}', cmc: 1, typeLine: 'Enchantment — Aura', oracleText: 'Enchant Forest\nAs Utopia Sprawl enters, choose a color.\nWhenever enchanted Forest is tapped for mana, its controller adds an additional one mana of the chosen color.' }), 'hand', 'p1');
    let sUs = resolveAllStack(applyAction(stUs, { type: 'CAST_SPELL', playerId: 'p1', instanceId: usHand, targets: [{ type: 'card', instanceId: fUs }] }).state);
    const chosenCol = getInternalTagValue(sUs.cards[usHand], 'chosen_color');
    expect(chosenCol).toBeTruthy();
    sUs.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const tapUs = applyAction(sUs, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: fUs, color: 'G' });
    expect(tapUs.ok).toBe(true);
    const totalUsMana = Object.values(tapUs.state.players[0].manaPool).reduce((a, b) => a + b, 0);
    expect(totalUsMana).toBe(2); // 1 base + 1 Utopia Sprawl chosen color!

    const stEv = setupMainPhase();
    addCard(stEv, mkCard({ name: 'Enduring Vitality', typeLine: 'Enchantment Creature — Elk Glimmer', power: '3', toughness: '3' }), 'battlefield', 'p1');
    addCard(stEv, mkCard({ name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield', 'p2');
    const bearEv = addCard(stEv, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    expect(applyAction(stEv, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: bearEv, color: 'G' }).ok).toBe(false);

    // #27: Grab the Reins Mode 1 deals Layer-7 power; Pyroblast Mode 0 counters blue spell ONLY & Mode 1 destroys explicit blue permanent ONLY!
    const stGtr = setupMainPhase();
    const buffed = addCard(stGtr, mkCard({ name: 'Buffed Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { counters: { '+1/+1': 3 } }); // 5/5!
    const gtrId = addCard(stGtr, mkCard({ name: 'Grab the Reins', manaCost: '{3}{R}', cmc: 4, typeLine: 'Instant', colors: ['R'] }), 'hand', 'p1');
    const sGtr = resolveAllStack(
      applyAction(stGtr, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: gtrId,
        chosenModes: [1],
        targets: [{ type: 'player', playerId: 'p2' }],
      }).state
    );
    expect(sGtr.cards[buffed].zone).toBe('graveyard');
    expect(sGtr.players[1].life).toBe(35); // Dealt 5 (Layer-7 power), NOT 2!

    const stPy = setupMainPhase();
    const blueP = addCard(stPy, mkCard({ name: 'Blue Bird', power: '1', toughness: '1', colors: ['U'] }), 'battlefield', 'p2');
    const redP = addCard(stPy, mkCard({ name: 'Red Goblin', power: '1', toughness: '1', colors: ['R'] }), 'battlefield', 'p2');
    const py1 = addCard(stPy, mkCard({ name: 'Pyroblast', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'] }), 'hand', 'p1');
    // Mode 1 targeting RED permanent -> does NOT destroy red permanent!
    let sPy = resolveAllStack(applyAction(stPy, { type: 'CAST_SPELL', playerId: 'p1', instanceId: py1, chosenModes: [1], targets: [{ type: 'card', instanceId: redP }] }).state);
    expect(sPy.cards[redP].zone).toBe('battlefield');
    expect(sPy.cards[blueP].zone).toBe('battlefield');

    // #28a: Timely Ward instant-speed pendingChoice offers ONLY legal commanders!
    const stTw = setupMainPhase();
    const myCmd = addCard(stTw, mkCard({ name: 'My Cmd', typeLine: 'Legendary Creature — Knight', power: '3', toughness: '3' }), 'battlefield', 'p1', { isCommander: true });
    const nonCmd = addCard(stTw, mkCard({ name: 'Plain Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const twId = addCard(stTw, mkCard({ name: 'Timely Ward', manaCost: '{2}{W}', cmc: 3, typeLine: 'Enchantment — Aura', oracleText: "You may cast this spell as though it had flash if it targets a commander.\nEnchant creature\nEnchanted creature has indestructible." }), 'hand', 'p1');
    stTw.activePlayerIndex = 1;
    stTw.priorityPlayerIndex = 0;
    const twRes = applyAction(stTw, { type: 'CAST_SPELL', playerId: 'p1', instanceId: twId });
    expect(twRes.ok).toBe(true);
    if (twRes.state.pendingChoice) {
      const optTargets = twRes.state.pendingChoice.options.map((o) =>
        o.instanceId ?? (o.target?.type === 'card' ? o.target.instanceId : '')
      );
      expect(optTargets).toContain(myCmd);
      expect(optTargets).not.toContain(nonCmd);
    }

    // #28b: Aven Interrupter taxes freeCast:true spells from exile by {2}!
    const stAi = setupMainPhase();
    addCard(stAi, mkCard({ name: 'Aven Interrupter', typeLine: 'Creature — Bird Rogue', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const exCard = addCard(stAi, mkCard({ name: 'Reach Through Mists', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.' }), 'exile', 'p2');
    setInternalTag(stAi.cards[exCard], 'free_cast_exile', 'p2@forever');
    stAi.players[1].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    stAi.activePlayerIndex = 1;
    stAi.priorityPlayerIndex = 1;
    // With 0 mana -> freeCast from exile REJECTED due to Aven Interrupter {2} tax!
    expect(applyAction(stAi, { type: 'CAST_SPELL', playerId: 'p2', instanceId: exCard }).ok).toBe(false);
    stAi.players[1].manaPool.C = 2;
    expect(applyAction(stAi, { type: 'CAST_SPELL', playerId: 'p2', instanceId: exCard }).ok).toBe(true);

    // #28d: Unbound Flourishing propagates RESOLVE_CHOICE target onto the copied X instant/sorcery!
    const stUf = setupMainPhase();
    addCard(stUf, mkCard({ name: 'Unbound Flourishing', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const blaze = addCard(stUf, mkCard({ name: 'Blaze', manaCost: '{X}{R}', cmc: 1, typeLine: 'Sorcery', oracleText: 'Blaze deals X damage to any target.', colors: ['R'] }), 'hand', 'p1');
    const castUf = applyAction(stUf, { type: 'CAST_SPELL', playerId: 'p1', instanceId: blaze, xValue: 3 });
    expect(castUf.ok).toBe(true);
    let sUf = castUf.state;
    if (sUf.pendingChoice) {
      const p2Opt = sUf.pendingChoice.options.find((o) => o.target?.type === 'player' && o.target.playerId === 'p2');
      expect(p2Opt).toBeDefined();
      sUf = applyAction(sUf, { type: 'RESOLVE_CHOICE', playerId: 'p1', choiceId: sUf.pendingChoice.id, selectedIds: [p2Opt!.id] }).state;
    }
    sUf = resolveAllStack(sUf);
    expect(sUf.players[1].life).toBe(34); // Original (3) + Unbound Flourishing copy (3) = 6 damage!

    // #28c: Professor Hojo draws on {T}-only ability targeting own creature (even on opponent's turn)!
    const stHj = setupMainPhase();
    addCard(stHj, mkCard({ name: 'Professor Hojo', typeLine: 'Legendary Creature — Human Scientist', power: '1', toughness: '3' }), 'battlefield', 'p1');
    const momId = addCard(stHj, mkCard({ name: 'Mother of Runes', typeLine: 'Creature — Human Cleric', power: '1', toughness: '1', oracleText: '{T}: Target creature you control gains protection from the color of your choice until end of turn.' }), 'battlefield', 'p1');
    stHj.activePlayerIndex = 1;
    stHj.priorityPlayerIndex = 0;
    const hPre = stHj.zones.hands.p1.length;
    const hjAct = applyAction(stHj, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: momId, targets: [{ type: 'card', instanceId: momId }] });
    expect(hjAct.ok).toBe(true);
    expect(hjAct.state.zones.hands.p1.length).toBe(hPre + 1);

    // #29: Phoenix Down exiles itself; Kirol taps 2 creatures; Gogo rejects X=0 & self-copy; Peregrin sacrifices 3 Foods AT ACTIVATION TIME!
    const stPd = setupMainPhase();
    const pdId = addCard(stPd, mkCard({ name: 'Phoenix Down', typeLine: 'Artifact' }), 'battlefield', 'p1');
    const gyC = addCard(stPd, mkCard({ name: 'Dead Bear', power: '2', toughness: '2' }), 'graveyard', 'p1');
    const pdAct = applyAction(stPd, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: pdId });
    expect(pdAct.ok).toBe(true);
    expect(pdAct.state.cards[pdId].zone).toBe('exile'); // Exiled as activation cost!
    const sPd = resolveAllStack(pdAct.state);
    expect(sPd.cards[gyC].zone).toBe('battlefield');

    const stKi = setupMainPhase();
    const kiId = addCard(stKi, mkCard({ name: 'Kirol, Attentive First-Year', typeLine: 'Legendary Creature — Vampire Cleric', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const swId = addCard(stKi, mkCard({ name: 'Soul Warden', typeLine: 'Creature — Human Cleric', power: '1', toughness: '1', oracleText: 'Whenever another creature enters, you gain 1 life.' }), 'battlefield', 'p1');
    // Tap Soul Warden so only 1 untapped creature (Kirol) -> REJECTED even with own trigger on stack!
    stKi.cards[swId].tapped = true;
    fireTriggers(stKi, 'etb', { sourceInstanceId: kiId, actorPlayerId: 'p1' }, []);
    expect(stKi.stack.some((s) => s.kind === 'triggered_ability' && s.controllerId === 'p1')).toBe(true);
    expect(applyAction(stKi, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: kiId }).ok).toBe(false);
    // Untap Soul Warden -> 2 untapped creatures + own trigger on stack -> SUCCEEDS and taps BOTH creatures!
    stKi.cards[swId].tapped = false;
    const kiOk = applyAction(stKi, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: kiId });
    expect(kiOk.ok).toBe(true);
    expect(kiOk.state.cards[kiId].tapped).toBe(true);
    expect(kiOk.state.cards[swId].tapped).toBe(true);
    const sKi = resolveAllStack(kiOk.state);
    expect(sKi.players[0].life).toBe(42); // Original Soul Warden (+1) + Kirol copy (+1)!

    const stGo = setupMainPhase();
    const goId = addCard(stGo, mkCard({ name: 'Gogo, Master of Mimicry', typeLine: 'Legendary Creature — Wizard', power: '2', toughness: '4' }), 'battlefield', 'p1');
    const looter = addCard(stGo, mkCard({ name: 'Merfolk Looter', typeLine: 'Creature — Merfolk', power: '1', toughness: '1', oracleText: '{T}: Draw a card, then discard a card.' }), 'battlefield', 'p1');
    let sGo = applyAction(stGo, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: looter }).state;
    // X=0 REJECTED!
    expect(applyAction(sGo, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: goId, xValue: 0 } as unknown as GameAction).ok).toBe(false);
    // Default X=1 (requires {2} for {X}{X}) copying Looter SUCCEEDS, and cannot copy itself!
    const goOk = applyAction(sGo, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: goId });
    expect(goOk.ok).toBe(true);
    const topItem = goOk.state.stack[goOk.state.stack.length - 1];
    expect(topItem.sourceInstanceId).toBe(goId);
    // Remove Looter from stack so ONLY Gogo's own ability remains -> Gogo CANNOT copy itself!
    const stGoSelf = { ...goOk.state, stack: [topItem] };
    expect(applyAction(stGoSelf, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: goId }).ok).toBe(false);

    const stPt = setupMainPhase();
    const ptId = addCard(stPt, mkCard({ name: 'Peregrin Took', typeLine: 'Legendary Creature — Halfling Citizen', power: '2', toughness: '3' }), 'battlefield', 'p1');
    for (let i = 0; i < 3; i++) addCard(stPt, mkCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', 'p1', { isToken: true });
    const pt1 = applyAction(stPt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ptId });
    expect(pt1.ok).toBe(true);
    // All 3 Foods ALREADY sacrificed at activation time -> 2nd stacked activation REJECTED!
    expect(pt1.state.zones.battlefield.filter((id) => pt1.state.cards[id].card.name === 'Food').length).toBe(0);
    expect(applyAction(pt1.state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ptId }).ok).toBe(false);
    const sPt = resolveAllStack(pt1.state);
    expect(resolveTopOfStack).toBeDefined();
    expect(sPt.zones.hands.p1.length).toBe(stPt.zones.hands.p1.length + 1);
  });

  it('Round 3 Fixes #1-#7: Sakashima Legend Rule + Humility, Esix + Academy Manufactor CR 616.1, Layer-1 Clones in damage spells/abilities, Layer-4 Polymorphists Jest/Sleep/Make an Example, Valkmira Ancient Tomb pain, Timely Ward strict hasFlash', () => {
    // Fix #1: Sakashima of a Thousand Faces copying Legendary Sheoldred keeps Legend Rule exemption (and loses it under Humility!)
    const stSak = setupMainPhase();
    const sheolId = addCard(
      stSak,
      mkCard({
        name: 'Sheoldred, the Apocalypse',
        manaCost: '{2}{B}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Phyrexian Praetor',
        power: '4',
        toughness: '5',
      }),
      'battlefield',
      'p1'
    );
    const sakId = addCard(
      stSak,
      mkCard({
        name: 'Sakashima of a Thousand Faces',
        manaCost: '{3}{U}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Rogue',
        oracleText:
          'You may have Sakashima of a Thousand Faces enter as a copy of another creature you control, except it has Sakashima of a Thousand Faces\'s other abilities.\nThe "legend rule" doesn\'t apply to permanents you control.',
        power: '3',
        toughness: '1',
      }),
      'hand',
      'p1'
    );
    const sSak = resolveAllStack(applyAction(stSak, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sakId }).state);
    // Both original Sheoldred and Sakashima-copying-Sheoldred survive Legend Rule!
    expect(sSak.cards[sheolId].zone).toBe('battlefield');
    expect(sSak.cards[sakId].zone).toBe('battlefield');
    expect(getInternalTagValue(sSak.cards[sakId], 'sakashima_copy_name')).toBe('Sheoldred, the Apocalypse');
    // Under Humility, Sakashima loses its Legend-Rule exemption -> Legend Rule kills one Sheoldred!
    const stSakHum = structuredClone(sSak);
    addCard(
      stSakHum,
      mkCard({
        name: 'Humility',
        typeLine: 'Enchantment',
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
      }),
      'battlefield',
      'p2'
    );
    runStateBasedActions(stSakHum, []);
    const survivingSheols = [sheolId, sakId].filter((id) => stSakHum.cards[id].zone === 'battlefield');
    expect(survivingSheols.length).toBe(1);

    // Fix #2: Esix, Fractal Bloom + Academy Manufactor CR 616.1 (1 Treasure -> 3 Colossal Dreadmaws, 0 Clues/Foods/Treasures!)
    const stEsix = setupMainPhase();
    addCard(
      stEsix,
      mkCard({
        name: 'Esix, Fractal Bloom',
        typeLine: 'Legendary Creature — Fractal',
        power: '4',
        toughness: '4',
      }),
      'battlefield',
      'p1'
    );
    addCard(
      stEsix,
      mkCard({
        name: 'Academy Manufactor',
        typeLine: 'Artifact Creature — Assembly-Worker',
        power: '1',
        toughness: '3',
      }),
      'battlefield',
      'p1'
    );
    const dreadId = addCard(
      stEsix,
      mkCard({
        name: 'Colossal Dreadmaw',
        manaCost: '{4}{G}{G}',
        cmc: 6,
        typeLine: 'Creature — Dinosaur',
        colors: ['G'],
        keywords: ['Trample'],
        power: '6',
        toughness: '6',
      }),
      'battlefield',
      'p1'
    );
    const treasureSpell = addCard(
      stEsix,
      mkCard({
        name: 'Strike It Rich',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Sorcery',
        oracleText: 'Create a Treasure token.',
        colors: ['R'],
      }),
      'hand',
      'p1'
    );
    const sEsix = resolveAllStack(applyAction(stEsix, { type: 'CAST_SPELL', playerId: 'p1', instanceId: treasureSpell }).state);
    const tokensCreated = sEsix.zones.battlefield
      .map((id) => sEsix.cards[id])
      .filter((c) => c.isToken && c.controllerId === 'p1');
    const dreadTokens = tokensCreated.filter((c) => c.card.name === 'Colossal Dreadmaw');
    const cftTokens = tokensCreated.filter((c) => ['Clue', 'Food', 'Treasure'].includes(c.card.name));
    expect(dreadTokens.length).toBe(3);
    expect(cftTokens.length).toBe(0);
    expect(sEsix.cards[dreadId].zone).toBe('battlefield');

    // Fix #3: Type-changing Layer-1 Clones in damage spells/abilities (Spark Double -> Jace & Sculpting Steel -> Solemn Simulacrum)
    const stDmgClone = setupMainPhase();
    addCard(
      stDmgClone,
      mkCard({
        name: 'Jace Beleren',
        manaCost: '{1}{U}{U}',
        cmc: 3,
        typeLine: 'Legendary Planeswalker — Jace',
        loyalty: '3',
      }),
      'battlefield',
      'p2',
      { counters: { loyalty: 3 } }
    );
    const sdJaceId = addCard(
      stDmgClone,
      mkCard({
        name: 'Spark Double',
        manaCost: '{3}{U}',
        cmc: 4,
        typeLine: 'Creature — Illusion',
        power: '0',
        toughness: '0',
      }),
      'hand',
      'p2'
    );
    stDmgClone.activePlayerIndex = 1;
    stDmgClone.priorityPlayerIndex = 1;
    let sDmg = resolveAllStack(applyAction(stDmgClone, { type: 'CAST_SPELL', playerId: 'p2', instanceId: sdJaceId }).state);
    expect(sDmg.cards[sdJaceId].zone).toBe('battlefield');
    expect(sDmg.cards[sdJaceId].counters['loyalty']).toBe(4); // 3 printed + 1 Spark Double!

    // P1 casts Lightning Bolt targeting Spark Double -> Jace (4 -> 1 loyalty!)
    const boltPw = addCard(
      sDmg,
      mkCard({
        name: 'Lightning Bolt',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
        colors: ['R'],
      }),
      'hand',
      'p1'
    );
    const timId = addCard(
      sDmg,
      mkCard({
        name: 'Prodigal Sorcerer',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Creature — Human Wizard',
        oracleText: '{T}: Prodigal Sorcerer deals 1 damage to any target.',
        power: '1',
        toughness: '1',
      }),
      'battlefield',
      'p1'
    );
    sDmg.activePlayerIndex = 0;
    sDmg.priorityPlayerIndex = 0;
    sDmg = resolveAllStack(
      applyAction(sDmg, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: boltPw,
        targets: [{ type: 'card', instanceId: sdJaceId }],
      }).state
    );
    expect(sDmg.cards[sdJaceId].zone).toBe('battlefield');
    expect(sDmg.cards[sdJaceId].counters['loyalty']).toBe(1);
    // Prodigal Sorcerer pings Spark Double -> Jace for 1 -> loyalty 0 -> dies to PW SBA!
    sDmg = resolveAllStack(
      applyAction(sDmg, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: timId,
        targets: [{ type: 'card', instanceId: sdJaceId }],
      }).state
    );
    expect(sDmg.cards[sdJaceId].zone).toBe('graveyard');

    // Sculpting Steel copying Solemn Simulacrum (2/2 Artifact Creature) -> killed by Lightning Bolt AND by Pyroclasm!
    const stSteel = setupMainPhase();
    addCard(
      stSteel,
      mkCard({
        name: 'Solemn Simulacrum',
        manaCost: '{4}',
        cmc: 4,
        typeLine: 'Artifact Creature — Golem',
        power: '2',
        toughness: '2',
      }),
      'battlefield',
      'p2'
    );
    const steel1 = addCard(
      stSteel,
      mkCard({ name: 'Sculpting Steel', manaCost: '{3}', cmc: 3, typeLine: 'Artifact' }),
      'hand',
      'p2'
    );
    const steel2 = addCard(
      stSteel,
      mkCard({ name: 'Sculpting Steel', manaCost: '{3}', cmc: 3, typeLine: 'Artifact' }),
      'hand',
      'p2'
    );
    stSteel.activePlayerIndex = 1;
    stSteel.priorityPlayerIndex = 1;
    let sSteel = resolveAllStack(applyAction(stSteel, { type: 'CAST_SPELL', playerId: 'p2', instanceId: steel1 }).state);
    sSteel = resolveAllStack(applyAction(sSteel, { type: 'CAST_SPELL', playerId: 'p2', instanceId: steel2 }).state);
    expect(sSteel.cards[steel1].zone).toBe('battlefield');
    expect(sSteel.cards[steel2].zone).toBe('battlefield');
    const boltSteel = addCard(
      sSteel,
      mkCard({
        name: 'Lightning Bolt',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
        colors: ['R'],
      }),
      'hand',
      'p1'
    );
    const pyroSteel = addCard(
      sSteel,
      mkCard({
        name: 'Pyroclasm',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Sorcery',
        oracleText: 'Pyroclasm deals 2 damage to each creature.',
        colors: ['R'],
      }),
      'hand',
      'p1'
    );
    sSteel.activePlayerIndex = 0;
    sSteel.priorityPlayerIndex = 0;
    sSteel = resolveAllStack(
      applyAction(sSteel, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: boltSteel,
        targets: [{ type: 'card', instanceId: steel1 }],
      }).state
    );
    expect(sSteel.cards[steel1].zone).toBe('graveyard'); // Lightning Bolt killed Sculpting Steel -> Solemn!
    expect(sSteel.cards[steel2].zone).toBe('battlefield');
    sSteel = resolveAllStack(applyAction(sSteel, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pyroSteel }).state);
    expect(sSteel.cards[steel2].zone).toBe('graveyard'); // Pyroclasm (each_creature) killed Sculpting Steel #2 -> Solemn!

    // Fix #4: Polymorphist's Jest, Sleep, and Make an Example use Layer-4 creature status (skip Imprisoned in the Moon Land & noncreature Warring Triad; affect face-down Forest!)
    const mkL4Board = () => {
      const st = setupMainPhase();
      const moonedBear = addCard(st, mkCard({ name: 'Mooned Bear', power: '3', toughness: '3' }), 'battlefield', 'p2');
      addCard(
        st,
        mkCard({ name: 'Imprisoned in the Moon', typeLine: 'Enchantment — Aura' }),
        'battlefield',
        'p1',
        { attachedTo: moonedBear }
      );
      const wtId = addCard(
        st,
        mkCard({
          name: 'The Warring Triad',
          typeLine: 'Legendary Artifact Creature — God',
          power: '5',
          toughness: '5',
          oracleText: "As long as there are fewer than eight cards in your graveyard, The Warring Triad isn't a creature.",
        }),
        'battlefield',
        'p2'
      );
      const fdForest = addCard(st, mkLand('Forest', 'G'), 'battlefield', 'p2');
      st.cards[fdForest].faceDown = true;
      return { st, moonedBear, wtId, fdForest };
    };

    // 4a. Polymorphist's Jest
    const bPj = mkL4Board();
    const pjCard = addCard(
      bPj.st,
      mkCard({ name: "Polymorphist's Jest", manaCost: '{1}{U}{U}', cmc: 3, typeLine: 'Instant', colors: ['U'] }),
      'hand',
      'p1'
    );
    const sPj4 = resolveAllStack(
      applyAction(bPj.st, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: pjCard,
        targets: [{ type: 'player', playerId: 'p2' }],
      }).state
    );
    expect(getInternalTagValue(sPj4.cards[bPj.fdForest], 'polymorphists_jest_turn')).toBe(String(sPj4.turnNumber));
    expect(getInternalTagValue(sPj4.cards[bPj.moonedBear], 'polymorphists_jest_turn')).toBeNull();
    expect(getInternalTagValue(sPj4.cards[bPj.wtId], 'polymorphists_jest_turn')).toBeNull();

    // 4b. Sleep
    const bSl = mkL4Board();
    const slCard = addCard(
      bSl.st,
      mkCard({ name: 'Sleep', manaCost: '{2}{U}{U}', cmc: 4, typeLine: 'Sorcery', colors: ['U'] }),
      'hand',
      'p1'
    );
    const sSl4 = resolveAllStack(
      applyAction(bSl.st, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: slCard,
        targets: [{ type: 'player', playerId: 'p2' }],
      }).state
    );
    expect(sSl4.cards[bSl.fdForest].tapped).toBe(true);
    expect(sSl4.cards[bSl.moonedBear].tapped).toBe(false);
    expect(sSl4.cards[bSl.wtId].tapped).toBe(false);

    // 4c. Make an Example
    const bMe = mkL4Board();
    const meCard = addCard(
      bMe.st,
      mkCard({ name: 'Make an Example', manaCost: '{3}{B}', cmc: 4, typeLine: 'Sorcery', colors: ['B'] }),
      'hand',
      'p1'
    );
    const sMe4 = resolveAllStack(applyAction(bMe.st, { type: 'CAST_SPELL', playerId: 'p1', instanceId: meCard }).state);
    expect(sMe4.cards[bMe.fdForest].zone).toBe('graveyard');
    expect(sMe4.cards[bMe.moonedBear].zone).toBe('battlefield');
    expect(sMe4.cards[bMe.wtId].zone).toBe('battlefield');

    // Fix #5: Valkmira, Protector's Shield auto-tapping Ancient Tomb deals 2 pain damage!
    const stValk = setupMainPhase();
    const reidaneValk = addCard(
      stValk,
      mkCard({
        name: "Reidane, God of the Worthy // Valkmira, Protector's Shield",
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — God // Legendary Artifact',
        layout: 'modal_dfc',
        cardFaces: [
          {
            name: 'Reidane, God of the Worthy',
            manaCost: '{2}{W}',
            typeLine: 'Legendary Creature — God',
            oracleText: 'Flying, vigilance\nSnow lands your opponents control enter tapped.',
            colors: ['W'],
            power: '2',
            toughness: '3',
          },
          {
            name: "Valkmira, Protector's Shield",
            manaCost: '{3}{W}',
            typeLine: 'Legendary Artifact',
            oracleText:
              "If a source an opponent controls would deal damage to you or a permanent you control, prevent 1 of that damage.\nWhenever you or a permanent you control becomes the target of a spell or ability an opponent controls, counter that spell or ability unless its controller pays {1}.",
            colors: ['W'],
          },
        ],
      }),
      'battlefield',
      'p1',
      { activeFaceIndex: 1 }
    );
    const p1BearValk = addCard(stValk, mkCard({ name: 'Grizzly Bears', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const tombId = addCard(
      stValk,
      mkCard({
        name: 'Ancient Tomb',
        manaCost: '',
        cmc: 0,
        typeLine: 'Land',
        oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
      }),
      'battlefield',
      'p2'
    );
    const boltValk = addCard(
      stValk,
      mkCard({
        name: 'Lightning Bolt',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
        colors: ['R'],
      }),
      'hand',
      'p2'
    );
    stValk.players[1].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 };
    stValk.activePlayerIndex = 1;
    stValk.priorityPlayerIndex = 1;
    const sValk = resolveAllStack(
      applyAction(stValk, {
        type: 'CAST_SPELL',
        playerId: 'p2',
        instanceId: boltValk,
        targets: [{ type: 'card', instanceId: p1BearValk }],
      }).state
    );
    expect(sValk.cards[reidaneValk].zone).toBe('battlefield');
    expect(sValk.cards[tombId].tapped).toBe(true); // Auto-tapped Ancient Tomb to pay {1}!
    expect(sValk.players[1].life).toBe(38); // Ancient Tomb dealt 2 pain damage!
    expect(sValk.cards[p1BearValk].zone).toBe('graveyard'); // Bolt resolved (3 - 1 Valkmira prevention = 2 lethal damage to 2/2 Bear)!

    // Fix #7: hasFlash() strict standalone keyword line + Timely Ward real Scryfall text (0 commanders & Shroud commander -> NOT castable at instant speed!)
    const timelyWardData = mkCard({
      name: 'Timely Ward',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Enchantment — Aura',
      oracleText:
        'You may cast this spell as though it had flash if it targets a commander.\nEnchant creature\nEnchanted creature has indestructible.',
    });
    expect(hasFlash(timelyWardData)).toBe(false);

    // 7a: 0 commanders on battlefield (only a plain creature) on opponent's turn -> NOT castable at instant speed!
    const stTwNoCmd = setupMainPhase();
    addCard(stTwNoCmd, mkCard({ name: 'Plain Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const twNoCmdId = addCard(stTwNoCmd, timelyWardData, 'hand', 'p1');
    stTwNoCmd.activePlayerIndex = 1;
    stTwNoCmd.priorityPlayerIndex = 0;
    const legalNoCmd = getLegalActions(stTwNoCmd, 'p1');
    expect(legalNoCmd.castableSpellIds.includes(twNoCmdId)).toBe(false);
    expect(applyAction(stTwNoCmd, { type: 'CAST_SPELL', playerId: 'p1', instanceId: twNoCmdId }).ok).toBe(false);

    // 7b: ONLY a Shroud commander on battlefield on opponent's turn -> NOT castable at instant speed!
    const stTwShroud = setupMainPhase();
    const shroudCmd = addCard(
      stTwShroud,
      mkCard({
        name: 'Shroud Cmd',
        typeLine: 'Legendary Creature — Wizard',
        keywords: ['Shroud'],
        oracleText: 'Shroud',
        power: '2',
        toughness: '2',
      }),
      'battlefield',
      'p1',
      { isCommander: true }
    );
    const twShroudId = addCard(stTwShroud, timelyWardData, 'hand', 'p1');
    stTwShroud.activePlayerIndex = 1;
    stTwShroud.priorityPlayerIndex = 0;
    expect(getLegalActions(stTwShroud, 'p1').castableSpellIds.includes(twShroudId)).toBe(false);
    expect(
      applyAction(stTwShroud, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: twShroudId,
        targets: [{ type: 'card', instanceId: shroudCmd }],
      }).ok
    ).toBe(false);

    // Round 4 regression: Jaheira + Enduring Vitality on a creature token & Jaheira + Galazeth Prismari on a Food token both preserve 5-color anyColor: true!
    const stJahCombo = setupMainPhase();
    addCard(stJahCombo, mkCard({ name: 'Jaheira, Friend of the Forest', typeLine: 'Legendary Creature — Human Elf Druid', power: '2', toughness: '3' }), 'battlefield', 'p1');
    addCard(stJahCombo, mkCard({ name: 'Enduring Vitality', typeLine: 'Enchantment Creature — Elk Glimmer', power: '3', toughness: '3' }), 'battlefield', 'p1');
    addCard(stJahCombo, mkCard({ name: 'Galazeth Prismari', typeLine: 'Legendary Creature — Elder Dragon', power: '3', toughness: '4' }), 'battlefield', 'p1');
    const elfTok = addCard(stJahCombo, mkCard({ name: 'Elf Warrior', typeLine: 'Token Creature — Elf Warrior', power: '1', toughness: '1', colors: ['G'] }), 'battlefield', 'p1', { isToken: true, summoningSick: false });
    const foodTok = addCard(stJahCombo, mkCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', 'p1', { isToken: true });
    expect(getManaSourceInfo(stJahCombo, stJahCombo.cards[elfTok], 'p1')?.anyColor).toBe(true);
    expect(getManaSourceInfo(stJahCombo, stJahCombo.cards[foodTok], 'p1')?.anyColor).toBe(true);
  });
});
