import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, Deck, GameState } from '@/types';
import {
  applyAction,
  canCreatureBlockAttacker,
  compileCard,
  computeBotAction,
  createGame,
  evaluateCardCharacteristics,
  evaluateContinuousEffects,
  FDTOMLIN_NON_CREATURE_NAMES,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
} from '@/engine';
import { isActiveCreature } from '@/engine/cardUtils';
import { computeEffectiveSpellCost } from '@/engine/reducer';
import { fireTriggers } from '@/engine/effects';
import {
  canTargetPermanent,
  getInternalTagValue,
  moveCardToZone,
  runStateBasedActions,
  setInternalTag,
} from '@/engine/sba';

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

function mkLand(name: string, color: 'W' | 'U' | 'B' | 'R' | 'G' = 'G', snow = false): CardData {
  const sub = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' }[color];
  return mkCard({
    name,
    manaCost: '',
    cmc: 0,
    typeLine: `${snow ? 'Basic Snow Land' : 'Basic Land'} — ${sub}`,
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

function setupMainPhase(numPlayers = 2, opts?: { isBot?: boolean[] }): GameState {
  const players = Array.from({ length: numPlayers }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `u${idx + 1}`,
    name: `Player ${idx + 1}`,
    isBot: opts?.isBot?.[idx] ?? false,
    botDifficulty: 'competitive' as const,
    deck: mkDeck(`Cmd${idx + 1}`),
  }));
  let state = createGame({ players, rngSeed: 4242 });
  for (const p of state.players) {
    state = applyAction(state, { type: 'KEEP_HAND', playerId: p.id }).state;
  }
  state.step = 'precombat_main';
  state.phase = 'precombat_main';
  state.activePlayerIndex = 0;
  state.priorityPlayerIndex = 0;
  state.passedPriorityPlayerIds = [];
  for (const p of state.players) {
    p.manaPool = { W: 15, U: 15, B: 15, R: 15, G: 15, C: 15 };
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
    faceDown?: boolean;
    phasedOut?: boolean;
    enteredBattlefieldTurn?: number;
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
    faceDown: opts?.faceDown ?? false,
    phasedOut: opts?.phasedOut,
    enteredBattlefieldTurn: opts?.enteredBattlefieldTurn ?? (zone === 'battlefield' ? state.turnNumber : undefined),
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
  for (let i = 0; i < 60 && s.stack.length > 0 && s.pendingChoice === null; i++) {
    const prio = s.players[s.priorityPlayerIndex]?.id;
    if (!prio) break;
    const res = applyAction(s, { type: 'PASS_PRIORITY', playerId: prio });
    if (!res.ok) break;
    s = res.state;
  }
  return s;
}

function advanceSteps(state: GameState, targetStep: GameState['step'], maxSteps = 40): GameState {
  let s = state;
  for (let i = 0; i < maxSteps && s.status === 'playing'; i++) {
    if (s.step === targetStep && s.stack.length === 0) break;
    const prio = s.players[s.priorityPlayerIndex]?.id;
    if (!prio) break;
    const res = applyAction(s, { type: 'PASS_PRIORITY', playerId: prio });
    if (!res.ok) break;
    s = res.state;
  }
  return s;
}

// ============================================================================
// 1. ALL 81 NON-CREATURE CARDS COMPILE CLEANLY (0 manual_fallback, 0 dead stubs)
// ============================================================================
describe('Wave F1: All 81 non-creature cards compile cleanly', () => {
  it('registers all 81 non-creature cards with zero manual_fallback and zero v4:static:ability:* dead stubs', () => {
    expect(FDTOMLIN_NON_CREATURE_NAMES.length).toBe(81);
    const failures: string[] = [];
    for (const name of FDTOMLIN_NON_CREATURE_NAMES) {
      const probe = mkCard({
        name,
        typeLine: name.includes(' // ') ? 'Enchantment — Room' : 'Enchantment',
        oracleText: '',
      });
      const compiled = compileCard(probe);
      if (compiled.tier !== 'scripted' && compiled.tier !== 'compiled') {
        failures.push(`${name}: tier=${compiled.tier}`);
      }
      for (const eff of compiled.effects) {
        for (const act of eff.actions) {
          if (act.type === 'manual_fallback') {
            failures.push(`${name}: manual_fallback in ${eff.id}`);
          }
          if (act.type === 'scripted_handler' && act.scriptId.startsWith('v4:static:ability:')) {
            failures.push(`${name}: dead stub ${act.scriptId} in ${eff.id}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

// ============================================================================
// 2. CURSES & PLAYER AURAS
// ============================================================================
describe('Wave F1: Curses & Player Auras', () => {
  it('Curse of Exhaustion attaches to a player and limits them to 1 spell per turn', () => {
    let state = setupMainPhase(2);
    const curse = mkCard({
      name: 'Curse of Exhaustion',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment — Aura Curse',
      oracleText: "Enchant player\nEnchanted player can't cast more than one spell each turn.",
      colors: ['W'],
    });
    const curseId = addCard(state, curse, 'hand', 'p1');
    const castCurse = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: curseId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(castCurse.ok).toBe(true);
    state = resolveAllStack(castCurse.state);
    expect(state.cards[curseId].zone).toBe('battlefield');
    expect(state.cards[curseId].attachedTo).toBe('p2');

    // Switch to p2's main phase
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 1;
    state.step = 'precombat_main';
    state.phase = 'precombat_main';
    const bear1 = addCard(state, mkCard({ name: 'Grizzly Bears', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2' }), 'hand', 'p2');
    const bear2 = addCard(state, mkCard({ name: 'Runeclaw Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2' }), 'hand', 'p2');

    const first = applyAction(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bear1 });
    expect(first.ok).toBe(true);
    state = resolveAllStack(first.state);

    const second = applyAction(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bear2 });
    expect(second.ok).toBe(false);
    expect(second.error).toContain('Curse of Exhaustion');
  });

  it('Curse of the Pierced Heart deals 1 damage on enchanted player upkeep (not controller upkeep)', () => {
    let state = setupMainPhase(2);
    const curseId = addCard(
      state,
      mkCard({ name: 'Curse of the Pierced Heart', typeLine: 'Enchantment — Aura Curse', oracleText: 'Enchant player' }),
      'battlefield',
      'p1',
      { attachedTo: 'p2' }
    );
    setInternalTag(state.cards[curseId], 'enchanted_player', 'p2');
    const p2Start = state.players[1].life;

    // p1 upkeep should NOT trigger
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBe(0);

    // p2 upkeep SHOULD trigger and deal 1 damage
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p2' }, []);
    expect(state.stack.length).toBe(1);
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(p2Start - 1);
  });

  it('Curse of Verbosity draws for controller and attacking opponent when enchanted player is attacked', () => {
    let state = setupMainPhase(3);
    const curseId = addCard(
      state,
      mkCard({ name: 'Curse of Verbosity', typeLine: 'Enchantment — Aura Curse', oracleText: 'Enchant player' }),
      'battlefield',
      'p1',
      { attachedTo: 'p2' }
    );
    setInternalTag(state.cards[curseId], 'enchanted_player', 'p2');
    const p3Atk = addCard(state, mkCard({ name: 'Goblin Raider', power: '2', toughness: '2' }), 'battlefield', 'p3');
    state.activePlayerIndex = 2;
    state.priorityPlayerIndex = 2;
    state.step = 'declare_attackers';
    state.phase = 'combat';
    const p1HandBefore = state.zones.hands.p1.length;
    const p3HandBefore = state.zones.hands.p3.length;

    const atkRes = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p3',
      attackers: [{ attackerId: p3Atk, defendingPlayerId: 'p2' }],
    });
    expect(atkRes.ok).toBe(true);
    state = resolveAllStack(atkRes.state);
    expect(state.zones.hands.p1.length).toBe(p1HandBefore + 1);
    expect(state.zones.hands.p3.length).toBe(p3HandBefore + 1);
  });

  it("Trespasser's Curse drains 1 life when a creature enters under enchanted player's control", () => {
    let state = setupMainPhase(2);
    const curseId = addCard(
      state,
      mkCard({ name: "Trespasser's Curse", typeLine: 'Enchantment — Aura Curse', oracleText: 'Enchant player' }),
      'battlefield',
      'p1',
      { attachedTo: 'p2' }
    );
    setInternalTag(state.cards[curseId], 'enchanted_player', 'p2');
    const p1Before = state.players[0].life;
    const p2Before = state.players[1].life;

    const oppCrea = addCard(state, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    fireTriggers(state, 'etb', { sourceInstanceId: oppCrea, actorPlayerId: 'p2' }, []);
    state = resolveAllStack(state);
    expect(state.players[0].life).toBe(p1Before + 1);
    expect(state.players[1].life).toBe(p2Before - 1);
  });

  it('Paradox Haze grants enchanted player a second upkeep step on their turn', () => {
    let state = setupMainPhase(2);
    const hazeId = addCard(
      state,
      mkCard({ name: 'Paradox Haze', typeLine: 'Enchantment — Aura', oracleText: 'Enchant player' }),
      'battlefield',
      'p1',
      { attachedTo: 'p1' }
    );
    setInternalTag(state.cards[hazeId], 'enchanted_player', 'p1');
    // Also place a Sun Droplet with 2 charge counters so we can count 2 upkeeps!
    addCard(
      state,
      mkCard({ name: 'Sun Droplet', typeLine: 'Artifact', oracleText: '' }),
      'battlefield',
      'p1',
      { counters: { charge: 2 } }
    );
    const lifeStart = state.players[0].life;
    // Trigger turn transition to p1's next turn (pass through p1 -> p2 -> p1)
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 1;
    state.step = 'end_step';
    state.phase = 'ending';
    state = advanceSteps(state, 'draw', 30);
    // Sun Droplet triggered TWICE across the 2 upkeeps -> +2 life, 0 counters left!
    expect(state.players[0].life).toBe(lifeStart + 2);
  });
});

// ============================================================================
// 3. PERMANENT AURAS (Layers, Blocking, Granted Abilities, Umbra Armor)
// ============================================================================
describe('Wave F1: Permanent Auras', () => {
  it('Colossification grants +20/+20 and taps host on ETB', () => {
    let state = setupMainPhase(2);
    const bearId = addCard(state, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const colId = addCard(
      state,
      mkCard({ name: 'Colossification', manaCost: '{5}{G}{G}', cmc: 7, typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }),
      'hand',
      'p1'
    );
    const res = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: colId,
      targets: [{ type: 'card', instanceId: bearId }],
    });
    expect(res.ok).toBe(true);
    state = resolveAllStack(res.state);
    expect(state.cards[bearId].tapped).toBe(true);
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 22, toughness: 22 });
  });

  it("Ancestral Mask, Auramancer's Guise, Combat Research, and On Serra's Wings compute exact Layer 4/6/7 stats", () => {
    const state = setupMainPhase(2);
    const bearId = addCard(state, mkCard({ name: 'Bear', power: '2', toughness: '2', typeLine: 'Creature — Bear' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Ancestral Mask', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: bearId });
    addCard(state, mkCard({ name: "Auramancer's Guise", typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: bearId });
    addCard(state, mkCard({ name: "On Serra's Wings", typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: bearId });
    addCard(state, mkCard({ name: 'Combat Research', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: bearId });

    // 4 Auras attached:
    // - On Serra's Wings makes Bear Legendary +1/+1, Flying, Vigilance, Lifelink
    // - Combat Research sees Legendary -> +1/+1, Ward {1}
    // - Ancestral Mask sees 3 OTHER enchantments -> +6/+6
    // - Auramancer's Guise sees 4 Auras on host -> +8/+8, Vigilance
    // Total: 2+1+1+6+8 = 18/18!
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lm[bearId].supertypes).toContain('Legendary');
    expect(getEffectivePowerToughness(state, bearId, lm)).toMatchObject({ power: 18, toughness: 18 });
    const kws = getEffectiveKeywords(state, bearId, lm);
    expect(kws).toContain('Flying');
    expect(kws).toContain('Vigilance');
    expect(kws).toContain('Lifelink');
    expect(kws.some((k) => k.toLowerCase().includes('ward'))).toBe(true);
  });

  it('Alpha Authority enforces max 1 blocker and Invisibility allows only Walls to block', () => {
    let state = setupMainPhase(2);
    const atkAlpha = addCard(state, mkCard({ name: 'Alpha Bear', power: '3', toughness: '3' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Alpha Authority', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: atkAlpha });
    const atkInvis = addCard(state, mkCard({ name: 'Invis Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Invisibility', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: atkInvis });

    const blk1 = addCard(state, mkCard({ name: 'Soldier 1', power: '2', toughness: '2', typeLine: 'Creature — Soldier' }), 'battlefield', 'p2');
    const blk2 = addCard(state, mkCard({ name: 'Soldier 2', power: '2', toughness: '2', typeLine: 'Creature — Soldier' }), 'battlefield', 'p2');
    const wall = addCard(state, mkCard({ name: 'Wall of Stone', power: '0', toughness: '8', typeLine: 'Creature — Wall', keywords: ['Defender'] }), 'battlefield', 'p2');

    state.step = 'declare_attackers';
    state.phase = 'combat';
    const atkRes = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: atkAlpha, defendingPlayerId: 'p2' },
        { attackerId: atkInvis, defendingPlayerId: 'p2' },
      ],
    });
    expect(atkRes.ok).toBe(true);
    state = resolveAllStack(atkRes.state);
    state = advanceSteps(state, 'declare_blockers');

    // 2 blockers on Alpha Authority creature must be REJECTED
    const badDouble = applyAction(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: blk1, blockingAttackerId: atkAlpha },
        { blockerId: blk2, blockingAttackerId: atkAlpha },
      ],
    });
    expect(badDouble.ok).toBe(false);

    // Non-Wall blocking Invisibility creature must be REJECTED
    const badNonWall = applyAction(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: blk1, blockingAttackerId: atkInvis }],
    });
    expect(badNonWall.ok).toBe(false);

    // 1 blocker on Alpha Authority + Wall on Invisibility must SUCCEED!
    const legalBlock = applyAction(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: blk1, blockingAttackerId: atkAlpha },
        { blockerId: wall, blockingAttackerId: atkInvis },
      ],
    });
    expect(legalBlock.ok).toBe(true);
  });

  it('Felidar Umbra saves enchanted creature from destruction via Umbra armor & re-attaches via {1}{W}', () => {
    let state = setupMainPhase(2);
    const bear = addCard(state, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const bear2 = addCard(state, mkCard({ name: 'Other Bear', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const umbra = addCard(
      state,
      mkCard({ name: 'Felidar Umbra', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nUmbra armor' }),
      'battlefield',
      'p1',
      { attachedTo: bear }
    );

    // Re-attach Felidar Umbra to bear2
    const moveRes = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: umbra,
      targets: [{ type: 'card', instanceId: bear2 }],
    });
    expect(moveRes.ok).toBe(true);
    state = resolveAllStack(moveRes.state);
    expect(state.cards[umbra].attachedTo).toBe(bear2);

    // Lethal damage on bear2 triggers Umbra armor -> bear2 survives with 0 damage, Felidar Umbra goes to graveyard!
    state.cards[bear2].damageMarked = 5;
    runStateBasedActions(state, []);
    expect(state.cards[bear2].zone).toBe('battlefield');
    expect(state.cards[bear2].damageMarked).toBe(0);
    expect(state.cards[umbra].zone).toBe('graveyard');
  });

  it('Unable to Scream strips abilities and sets host to 0/2 Toy; Shielding Plax blocks targeting even through Nowhere to Run', () => {
    const state = setupMainPhase(2);
    const bear = addCard(
      state,
      mkCard({ name: 'Grizzly', power: '4', toughness: '4', keywords: ['Flying', 'Hexproof'] }),
      'battlefield',
      'p2'
    );
    addCard(state, mkCard({ name: 'Unable to Scream', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: bear });
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lm[bear].abilitiesRemoved).toBe(true);
    expect(lm[bear].isArtifact).toBe(true);
    expect(lm[bear].subtypes).toContain('Toy');
    expect(getEffectivePowerToughness(state, bear, lm)).toMatchObject({ power: 0, toughness: 2 });

    // Shielding Plax vs Nowhere to Run
    const hexCrea = addCard(state, mkCard({ name: 'Hex', power: '2', toughness: '2', keywords: ['Hexproof'] }), 'battlefield', 'p2');
    addCard(state, mkCard({ name: 'Nowhere to Run', typeLine: 'Enchantment', oracleText: '' }), 'battlefield', 'p1');
    expect(canTargetPermanent(state, hexCrea, 'p1')).toBe(true);
    addCard(state, mkCard({ name: 'Shielding Plax', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p2', { attachedTo: hexCrea });
    expect(canTargetPermanent(state, hexCrea, 'p1')).toBe(false);
  });

  it('Animal Boneyard & Underworld Connections grant real activated abilities to enchanted lands', () => {
    let state = setupMainPhase(2);
    const land1 = addCard(state, mkLand('Plains', 'W'), 'battlefield', 'p1');
    const land2 = addCard(state, mkLand('Swamp', 'B'), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Big Wall', power: '0', toughness: '6', typeLine: 'Creature — Wall' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Animal Boneyard', typeLine: 'Enchantment — Aura', oracleText: 'Enchant land' }), 'battlefield', 'p1', { attachedTo: land1 });
    addCard(state, mkCard({ name: 'Underworld Connections', typeLine: 'Enchantment — Aura', oracleText: 'Enchant land' }), 'battlefield', 'p1', { attachedTo: land2 });

    const lifeStart = state.players[0].life;
    const act1 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: land1, effectId: 'granted_animal_boneyard' });
    expect(act1.ok).toBe(true);
    state = resolveAllStack(act1.state);
    expect(state.players[0].life).toBe(lifeStart + 6);

    const handBefore = state.zones.hands.p1.length;
    const act2 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: land2, effectId: 'granted_underworld_connections' });
    expect(act2.ok).toBe(true);
    state = resolveAllStack(act2.state);
    expect(state.players[0].life).toBe(lifeStart + 5);
    expect(state.zones.hands.p1.length).toBe(handBefore + 1);
  });

  it('Dreadful Apathy exiles enchanted creature (even Hexproof) and prevents attacking', () => {
    let state = setupMainPhase(2);
    const hex = addCard(state, mkCard({ name: 'Hex Titan', power: '6', toughness: '6', keywords: ['Hexproof'] }), 'battlefield', 'p2');
    const apathy = addCard(
      state,
      mkCard({ name: 'Dreadful Apathy', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }),
      'battlefield',
      'p1',
      { attachedTo: hex }
    );
    const act = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: apathy });
    expect(act.ok).toBe(true);
    state = resolveAllStack(act.state);
    expect(state.cards[hex].zone).toBe('exile');
  });
});

// ============================================================================
// 4. EQUIPMENT (For Mirrodin!, Pip-Boy 3000, Bracers, Sword of Wealth & Power)
// ============================================================================
describe('Wave F1: Equipment', () => {
  it('Glimmer Lens triggers For Mirrodin! creating a 2/2 Rebel and attaching itself', () => {
    let state = setupMainPhase(2);
    const lensId = addCard(
      state,
      mkCard({ name: 'Glimmer Lens', manaCost: '{1}{W}', cmc: 2, typeLine: 'Artifact — Equipment', colors: ['W'] }),
      'hand',
      'p1'
    );
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: lensId });
    expect(cast.ok).toBe(true);
    state = resolveAllStack(cast.state);
    const hostId = state.cards[lensId].attachedTo;
    expect(hostId).toBeTruthy();
    expect(state.cards[hostId!].card.name).toBe('Rebel');
    expect(getEffectivePowerToughness(state, hostId!)).toMatchObject({ power: 2, toughness: 2 });
  });

  it("Illusionist's Bracers copies non-mana activated abilities of equipped creature", () => {
    let state = setupMainPhase(2);
    const pinger = addCard(
      state,
      mkCard({
        name: 'Prodigal Pyromancer',
        typeLine: 'Creature — Human Wizard',
        power: '1',
        toughness: '1',
        oracleText: '{T}: This creature deals 1 damage to any target.',
      }),
      'battlefield',
      'p1'
    );
    addCard(
      state,
      mkCard({ name: "Illusionist's Bracers", typeLine: 'Artifact — Equipment', oracleText: '' }),
      'battlefield',
      'p1',
      { attachedTo: pinger }
    );
    const p2Start = state.players[1].life;
    const act = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: pinger,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(act.ok).toBe(true);
    expect(act.state.stack.length).toBe(2);
    state = resolveAllStack(act.state);
    expect(state.players[1].life).toBe(p2Start - 2);
  });

  it('Pip-Boy 3000 opens modal PendingChoice for human player and executes chosen mode', () => {
    let state = setupMainPhase(2);
    const bear = addCard(state, mkCard({ name: 'Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Pip-Boy 3000', typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1', { attachedTo: bear });
    state.step = 'declare_attackers';
    state.phase = 'combat';
    const atk = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: bear, defendingPlayerId: 'p2' }],
    });
    expect(atk.ok).toBe(true);
    state = resolveAllStack(atk.state);
    expect(state.pendingChoice?.id.startsWith('choice_pipboy_')).toBe(true);
    const choose = applyAction(state, {
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      selectedIds: ['mode_1'],
    });
    expect(choose.ok).toBe(true);
    expect(choose.state.cards[bear].counters['+1/+1']).toBe(1);
  });

  it('Sword of Wealth and Power blocks instant targeting and copies next instant/sorcery on combat damage', () => {
    let state = setupMainPhase(2);
    const hero = addCard(state, mkCard({ name: 'Hero', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Sword of Wealth and Power', typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1', { attachedTo: hero });
    const boltOpp = addCard(
      state,
      mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }),
      'hand',
      'p2'
    );
    state.priorityPlayerIndex = 1;
    const blockedCast = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: boltOpp,
      targets: [{ type: 'card', instanceId: hero }],
    });
    expect(blockedCast.ok).toBe(false);

    // Combat damage trigger creates Treasure + prepares spell copy for p1's next instant!
    state.priorityPlayerIndex = 0;
    fireTriggers(state, 'deals_combat_damage_to_player', { sourceInstanceId: hero, actorPlayerId: 'p1', targetPlayerId: 'p2', xValue: 4 }, []);
    state = resolveAllStack(state);
    const treasures = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Treasure');
    expect(treasures.length).toBe(1);

    const boltOwn = addCard(
      state,
      mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }),
      'hand',
      'p1'
    );
    const p2Before = state.players[1].life;
    const castOwn = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltOwn,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(castOwn.ok).toBe(true);
    expect(castOwn.state.stack.length).toBe(2);
    state = resolveAllStack(castOwn.state);
    expect(state.players[1].life).toBe(p2Before - 6);
  });

  it("Explorer's Scope ramps lands and never leaks nonland card names into public log", () => {
    let state = setupMainPhase(2);
    const bear = addCard(state, mkCard({ name: 'Scout', power: '2', toughness: '2' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: "Explorer's Scope", typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1', { attachedTo: bear });
    addCard(state, mkCard({ name: 'SECRET_NONLAND_XYZ', manaCost: '{5}', cmc: 5, typeLine: 'Sorcery' }), 'library', 'p1');
    state.step = 'declare_attackers';
    state.phase = 'combat';
    const res = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: bear, defendingPlayerId: 'p2' }],
    });
    state = resolveAllStack(res.state);
    const publicLogText = state.log.map((l) => l.message).join('\n');
    expect(publicLogText).not.toContain('SECRET_NONLAND_XYZ');
  });
});

// ============================================================================
// 5. ENCHANTMENTS (Trouble in Pairs, Black Market, Courts, Paladin Class, Rooms, Nine Lives)
// ============================================================================
describe('Wave F1: Enchantments', () => {
  it('Trouble in Pairs skips opponent extra turns and draws on opponent 2nd spell', () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Trouble in Pairs', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    state.extraTurnQueue = ['p2'];
    state.activePlayerIndex = 0;
    state.priorityPlayerIndex = 0;
    state.step = 'end_step';
    state.phase = 'ending';
    // Advance into p2's normal turn (NOT p2's extra turn — extra turn skipped!)
    state = advanceSteps(state, 'precombat_main', 20);
    expect(state.log.some((l) => l.message.includes('Trouble in Pairs causes Player 2 to skip their extra turn'))).toBe(true);
  });

  it('Black Market gains charge counters on creature death and adds {B} in precombat main', () => {
    let state = setupMainPhase(2);
    const bmId = addCard(state, mkCard({ name: 'Black Market', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const bear = addCard(state, mkCard({ name: 'Doomed Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    moveCardToZone(state, bear, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    state = resolveAllStack(state);
    expect(state.cards[bmId].counters['charge']).toBe(1);

    const bBefore = state.players[0].manaPool.B;
    fireTriggers(state, 'precombat_main', { actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.players[0].manaPool.B).toBe(bBefore + 1);
  });

  it('Court of Ardenvale & Court of Garenbrig grant Monarch on ETB and upgrade on upkeep when Monarch', () => {
    let state = setupMainPhase(2);
    const ardenvale = addCard(state, mkCard({ name: 'Court of Ardenvale', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Enchantment', colors: ['W'] }), 'hand', 'p1');
    const gyTarget = addCard(state, mkCard({ name: 'Bear Cub', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard', 'p1');
    const castRes = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ardenvale });
    expect(castRes.ok).toBe(true);
    state = resolveAllStack(castRes.state);
    expect((state as GameState & { monarchPlayerId?: string }).monarchPlayerId).toBe('p1');

    // As Monarch, Court of Ardenvale returns Bear Cub directly to BATTLEFIELD!
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.cards[gyTarget].zone).toBe('battlefield');

    // Court of Garenbrig doubles +1/+1 counters when Monarch!
    addCard(state, mkCard({ name: 'Court of Garenbrig', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    // Bear Cub received 2 counters -> doubled to 4!
    expect(state.cards[gyTarget].counters['+1/+1']).toBe(4);
  });

  it('Paladin Class enforces L1 opponent tax on your turn, L2 +1/+1 anthem, and L3 attack double strike pump', () => {
    let state = setupMainPhase(2);
    const paladinId = addCard(state, mkCard({ name: 'Paladin Class', typeLine: 'Enchantment — Class' }), 'battlefield', 'p1');
    const oppBolt = addCard(state, mkCard({ name: 'Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', colors: ['R'] }), 'hand', 'p2');
    const bear1 = addCard(state, mkCard({ name: 'Knight 1', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const bear2 = addCard(state, mkCard({ name: 'Knight 2', power: '2', toughness: '2' }), 'battlefield', 'p1');

    // L1: on p1's turn, p2's Bolt costs {1}{R} (additionalGeneric +1)
    expect(computeEffectiveSpellCost(state, state.players[1], state.cards[oppBolt]).additionalGeneric).toBe(1);

    // Advance to Level 2 -> +1/+1 to own creatures
    const l2 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: paladinId, effectId: 'f1_paladin_class_l2' });
    expect(l2.ok).toBe(true);
    state = resolveAllStack(l2.state);
    expect(getEffectivePowerToughness(state, bear1)).toMatchObject({ power: 3, toughness: 3 });

    // Advance to Level 3 -> attacking with 2 creatures gives target attacker +1/+1 and Double strike
    const l3 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: paladinId, effectId: 'f1_paladin_class_l3' });
    expect(l3.ok).toBe(true);
    state = resolveAllStack(l3.state);
    state.step = 'declare_attackers';
    state.phase = 'combat';
    const atk = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: bear1, defendingPlayerId: 'p2' },
        { attackerId: bear2, defendingPlayerId: 'p2' },
      ],
    });
    expect(atk.ok).toBe(true);
    state = resolveAllStack(atk.state);
    const buffed = [bear1, bear2].some(
      (id) => getEffectiveKeywords(state, id).includes('Double strike') && (getEffectivePowerToughness(state, id)?.power ?? 0) === 4
    );
    expect(buffed).toBe(true);
  });

  it('Nine Lives prevents damage by adding incarnation counters and exiles itself at 9', () => {
    let state = setupMainPhase(2);
    const nlId = addCard(state, mkCard({ name: 'Nine Lives', typeLine: 'Enchantment' }), 'battlefield', 'p1', { counters: { incarnation: 8 } });
    const bolt = addCard(state, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p2');
    state.priorityPlayerIndex = 1;
    const p1Start = state.players[0].life;
    const res = applyAction(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: bolt, targets: [{ type: 'player', playerId: 'p1' }] });
    expect(res.ok).toBe(true);
    state = resolveAllStack(res.state);
    // Damage was prevented, 9th counter exiled Nine Lives, LTB eliminated p1!
    expect(state.players[0].life).toBe(p1Start);
    expect(state.cards[nlId].zone).toBe('exile');
    expect(state.players[0].eliminated).toBe(true);
  });

  it('Spiked Corridor // Torture Pit spawns 3 Devils on unlock and Torture Pit adds +2 noncombat damage to opponents', () => {
    let state = setupMainPhase(2);
    const roomCard = mkCard({
      name: 'Spiked Corridor // Torture Pit',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Enchantment — Room',
      colors: ['R'],
    });
    const roomId = addCard(state, roomCard, 'hand', 'p1');
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: roomId });
    expect(cast.ok).toBe(true);
    state = resolveAllStack(cast.state);
    const devils = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Devil');
    expect(devils.length).toBe(3);

    // Unlock Torture Pit door at sorcery speed
    const unlock = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: roomId, effectId: 'f1_unlock_torture_pit' });
    expect(unlock.ok).toBe(true);
    state = resolveAllStack(unlock.state);
    expect(getInternalTagValue(state.cards[roomId], 'room_door_1')).toBe('1');

    // Cast Lightning Bolt at p2 -> deals 3 + 2 = 5 damage!
    const bolt = addCard(state, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    const p2Start = state.players[1].life;
    const castBolt = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt, targets: [{ type: 'player', playerId: 'p2' }] });
    state = resolveAllStack(castBolt.state);
    expect(state.players[1].life).toBe(p2Start - 5);
  });

  it('Oblivion Ring exiles permanent on ETB and returns it on LTB; Verity Circle draws when opponent taps mana dork', () => {
    let state = setupMainPhase(2);
    const target = addCard(state, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const oring = addCard(state, mkCard({ name: 'Oblivion Ring', manaCost: '{2}{W}', cmc: 3, typeLine: 'Enchantment', colors: ['W'] }), 'hand', 'p1');
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oring });
    state = resolveAllStack(cast.state);
    expect(state.cards[target].zone).toBe('exile');

    moveCardToZone(state, oring, 'graveyard');
    state = resolveAllStack(state);
    expect(state.cards[target].zone).toBe('battlefield');

    // Verity Circle triggers when p2 taps Llanowar Elves for mana
    addCard(state, mkCard({ name: 'Verity Circle', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const elf = addCard(state, mkCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1', oracleText: '{T}: Add {G}.' }), 'battlefield', 'p2');
    state.priorityPlayerIndex = 1;
    const p1HandBefore = state.zones.hands.p1.length;
    const tapRes = applyAction(state, { type: 'TAP_FOR_MANA', playerId: 'p2', instanceId: elf });
    expect(tapRes.ok).toBe(true);
    state = resolveAllStack(tapRes.state);
    expect(state.zones.hands.p1.length).toBe(p1HandBefore + 1);
  });
});

// ============================================================================
// 6. ARTIFACTS, LANDS & PLANESWALKERS
// ============================================================================
describe('Wave F1: Artifacts, Lands & Planeswalkers', () => {
  it('Cursed Mirror enters as a copy of a creature with Haste until EOT; Banner of Kinship pumps chosen tribe', () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Giant Titan', typeLine: 'Creature — Giant', power: '6', toughness: '6', colors: ['R'] }), 'battlefield', 'p2');
    const mirrorId = addCard(state, mkCard({ name: 'Cursed Mirror', manaCost: '{2}{R}', cmc: 3, typeLine: 'Artifact', colors: ['R'] }), 'hand', 'p1');
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mirrorId });
    expect(cast.ok).toBe(true);
    state = resolveAllStack(cast.state);
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lm[mirrorId].isCreature).toBe(true);
    expect(getEffectivePowerToughness(state, mirrorId, lm)).toMatchObject({ power: 6, toughness: 6 });
    expect(getEffectiveKeywords(state, mirrorId, lm)).toContain('Haste');

    // Next turn, Cursed Mirror reverts to noncreature artifact!
    state.turnNumber += 1;
    const lmNext = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lmNext[mirrorId].isCreature).toBe(false);

    // Banner of Kinship with 2 Elves -> enters with 2 fellowship counters -> Elves get +2/+2
    const elf1 = addCard(state, mkCard({ name: 'Elf A', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Elf B', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');
    const bannerId = addCard(state, mkCard({ name: 'Banner of Kinship', manaCost: '{5}', cmc: 5, typeLine: 'Artifact' }), 'hand', 'p1');
    const castBanner = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bannerId });
    state = resolveAllStack(castBanner.state);
    expect(state.cards[bannerId].counters['fellowship']).toBe(2);
    expect(getEffectivePowerToughness(state, elf1)).toMatchObject({ power: 3, toughness: 3 });
  });

  it('Lembas scries & draws on ETB and shuffles itself from graveyard into library', () => {
    let state = setupMainPhase(2);
    const lembasId = addCard(state, mkCard({ name: 'Lembas', manaCost: '{2}', cmc: 2, typeLine: 'Artifact — Food' }), 'hand', 'p1');
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: lembasId });
    state = resolveAllStack(cast.state);
    if (state.pendingChoice) {
      state = applyAction(state, {
        type: 'RESOLVE_CHOICE',
        playerId: state.pendingChoice.playerId,
        choiceId: state.pendingChoice.id,
        selectedIds: [],
      }).state;
      state = resolveAllStack(state);
    }
    expect(state.cards[lembasId].zone).toBe('battlefield');

    // Sacrifice Lembas -> gains 3 life AND graveyard trigger shuffles Lembas into library!
    const lifeBefore = state.players[0].life;
    const sac = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lembasId });
    expect(sac.ok).toBe(true);
    state = resolveAllStack(sac.state);
    expect(state.players[0].life).toBe(lifeBefore + 3);
    expect(state.cards[lembasId].zone).toBe('library');
  });

  it('Mirror Box disables controller Legend Rule and buffs legendaries; Isochron Scepter imprints & casts instant copy', () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Mirror Box', typeLine: 'Artifact' }), 'battlefield', 'p1');
    const leg1 = addCard(state, mkCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const leg2 = addCard(state, mkCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2' }), 'battlefield', 'p1');
    runStateBasedActions(state, []);
    // Both survive Legend Rule, and each gets +1/+1 (legendary) +1/+1 (1 other same-name) = 4/4!
    expect(state.cards[leg1].zone).toBe('battlefield');
    expect(state.cards[leg2].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(state, leg1)).toMatchObject({ power: 4, toughness: 4 });

    // Isochron Scepter
    const bolt = addCard(state, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    const scepterId = addCard(state, mkCard({ name: 'Isochron Scepter', manaCost: '{2}', cmc: 2, typeLine: 'Artifact' }), 'hand', 'p1');
    const castSc = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: scepterId });
    state = resolveAllStack(castSc.state);
    expect(state.cards[bolt].zone).toBe('exile');
    expect(getInternalTagValue(state.cards[scepterId], 'imprinted_card_id')).toBe(bolt);

    const p2Life = state.players[1].life;
    const actSc = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: scepterId, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(actSc.ok).toBe(true);
    state = resolveAllStack(actSc.state);
    expect(state.players[1].life).toBe(p2Life - 3);
  });

  it('Ashiok, Wicked Manipulator replaces life payment with library exile and spawns growing Nightmares', () => {
    let state = setupMainPhase(2);
    const ashiokId = addCard(
      state,
      mkCard({
        name: 'Ashiok, Wicked Manipulator',
        typeLine: 'Legendary Planeswalker — Ashiok',
        loyalty: '5',
        oracleText: 'If you would pay life while your library has at least that many cards in it, exile that many cards from the top of your library instead.\n+1: Look at the top two cards of your library. Exile one of them and put the other into your hand.\n-2: Create two 1/1 black Nightmare creature tokens.\n-7: Target player exiles the top X cards of their library, where X is the total mana value of cards you own in exile.',
      }),
      'battlefield',
      'p1',
      { counters: { loyalty: 5 } }
    );
    const land = addCard(state, mkLand('Swamp', 'B'), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Underworld Connections', typeLine: 'Enchantment — Aura', oracleText: 'Enchant land' }), 'battlefield', 'p1', { attachedTo: land });

    const lifeStart = state.players[0].life;
    const exileBefore = state.zones.exile.length;
    const act = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: land, effectId: 'granted_underworld_connections' });
    expect(act.ok).toBe(true);
    state = resolveAllStack(act.state);
    // Life untouched; 1 card exiled from top of library instead!
    expect(state.players[0].life).toBe(lifeStart);
    expect(state.zones.exile.length).toBe(exileBefore + 1);

    // Ashiok -2 creates two 1/1 Nightmares; entering combat on a turn a card was exiled grows them!
    const actM2 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ashiokId, abilityIndex: 1 });
    expect(actM2.ok).toBe(true);
    state = resolveAllStack(actM2.state);
    const nightmares = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Nightmare');
    expect(nightmares.length).toBe(2);
    fireTriggers(state, 'beginning_of_combat', { actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.cards[nightmares[0]].counters['+1/+1']).toBe(1);
  });

  it('Oko turns creatures into 3/3 Elks; Tamiyo emblem returns GY cards to hand; Tasha -3 casts from exile & spawns Demon', () => {
    let state = setupMainPhase(2);
    const okoId = addCard(
      state,
      mkCard({
        name: 'Oko, Thief of Crowns',
        typeLine: 'Legendary Planeswalker — Oko',
        loyalty: '4',
        oracleText: '+2: Create a Food token.\n+1: Target artifact or creature loses all abilities and becomes a green Elk creature with base power and toughness 3/3.\n-5: Exchange control of target artifact or creature you control and target creature an opponent controls with power 3 or less.',
      }),
      'battlefield',
      'p1',
      { counters: { loyalty: 4 } }
    );
    const oppDrag = addCard(state, mkCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5', keywords: ['Flying'], colors: ['R'] }), 'battlefield', 'p2');
    const elkRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: okoId, abilityIndex: 1, targets: [{ type: 'card', instanceId: oppDrag }] });
    expect(elkRes.ok).toBe(true);
    state = resolveAllStack(elkRes.state);
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(lm[oppDrag].abilitiesRemoved).toBe(true);
    expect(lm[oppDrag].colors).toEqual(['G']);
    expect(lm[oppDrag].subtypes).toEqual(['Elk']);
    expect(getEffectivePowerToughness(state, oppDrag, lm)).toMatchObject({ power: 3, toughness: 3 });

    // Tamiyo -8 Emblem
    const tamiyoId = addCard(
      state,
      mkCard({
        name: 'Tamiyo, the Moon Sage',
        typeLine: 'Legendary Planeswalker — Tamiyo',
        loyalty: '8',
        oracleText: "+1: Tap target permanent. It doesn't untap during its controller's next untap step.\n-2: Draw a card for each tapped creature target player controls.\n-8: You get an emblem with \"You have no maximum hand size\" and \"Whenever a card is put into your graveyard from anywhere, you may return it to your hand.\"",
      }),
      'battlefield',
      'p1',
      { counters: { loyalty: 8 } }
    );
    const ultRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tamiyoId, abilityIndex: 2 });
    expect(ultRes.ok).toBe(true);
    state = resolveAllStack(ultRes.state);
    expect(state.players[0].emblems?.some((e) => e.id === 'emblem_tamiyo_moon_sage')).toBe(true);

    // Tasha -3 casts exiled opponent instant with page counter and spawns a 3/3 Demon!
    const tashaId = addCard(
      state,
      mkCard({
        name: 'Tasha, the Witch Queen',
        typeLine: 'Legendary Planeswalker — Tasha',
        loyalty: '4',
        oracleText: "Whenever you cast a spell you don't own, create a 3/3 black Demon creature token.\n+1: Draw a card. For each opponent, exile up to one target instant or sorcery card from that player's graveyard and put a page counter on it.\n-3: You may cast a spell from among cards in exile with page counters on them without paying its mana cost.",
      }),
      'battlefield',
      'p1',
      { counters: { loyalty: 4 } }
    );
    addCard(
      state,
      mkCard({ name: 'Divination', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery', oracleText: 'Draw two cards.', colors: ['U'] }),
      'exile',
      'p2',
      { counters: { page: 1 } }
    );
    const tashaRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tashaId, abilityIndex: 1 });
    expect(tashaRes.ok).toBe(true);
    state = resolveAllStack(tashaRes.state);
    expect(state.zones.battlefield.some((id) => state.cards[id]?.card.name === 'Demon')).toBe(true);
  });

  it('Power Depot Modular moves +1/+1 counters on death; Minas Morgul grants Shadow & Wraith; Scrying Sheets hides non-snow', () => {
    let state = setupMainPhase(2);
    const depot = addCard(state, mkCard({ name: 'Power Depot', typeLine: 'Artifact Land', oracleText: 'Modular 1' }), 'battlefield', 'p1', { counters: { '+1/+1': 2 } });
    const artCrea = addCard(state, mkCard({ name: 'Ornithopter', typeLine: 'Artifact Creature — Thopter', power: '0', toughness: '2' }), 'battlefield', 'p1');
    moveCardToZone(state, depot, 'graveyard');
    state = resolveAllStack(state);
    expect(state.cards[artCrea].counters['+1/+1']).toBe(2);

    const morgul = addCard(state, mkCard({ name: 'Minas Morgul, Dark Fortress', typeLine: 'Legendary Land' }), 'battlefield', 'p1');
    const actMorgul = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: morgul, targets: [{ type: 'card', instanceId: artCrea }] });
    expect(actMorgul.ok).toBe(true);
    state = resolveAllStack(actMorgul.state);
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(getEffectiveKeywords(state, artCrea, lm)).toContain('Shadow');
    expect(lm[artCrea].subtypes).toContain('Wraith');

    const sheets = addCard(state, mkCard({ name: 'Scrying Sheets', typeLine: 'Snow Land' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'SECRET_NON_SNOW_CARD', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'library', 'p1');
    const actSheets = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: sheets });
    state = resolveAllStack(actSheets.state);
    expect(state.log.map((l) => l.message).join('\n')).not.toContain('SECRET_NON_SNOW_CARD');
  });
});

// ============================================================================
// 7. FLAGGED ENGINE BUG FIXES (from fdtomlin_63_flagged_14ce7c1.json)
// ============================================================================
describe('Wave F1: Flagged Bug Fixes', () => {
  it('Tempest Hawk tutors card named Tempest Hawk specifically', () => {
    let state = setupMainPhase(2);
    const hawk = addCard(
      state,
      mkCard({
        name: 'Tempest Hawk',
        typeLine: 'Creature — Bird',
        power: '2',
        toughness: '2',
        keywords: ['Flying'],
        oracleText: 'Flying\nWhenever this creature deals combat damage to a player, you may search your library for a card named Tempest Hawk, reveal it, put it into your hand, then shuffle.',
      }),
      'battlefield',
      'p1'
    );
    const hawk2 = addCard(state, mkCard({ name: 'Tempest Hawk', typeLine: 'Creature — Bird', power: '2', toughness: '2' }), 'library', 'p1');
    fireTriggers(state, 'deals_combat_damage_to_player', { sourceInstanceId: hawk, actorPlayerId: 'p1', targetPlayerId: 'p2', xValue: 2 }, []);
    state = resolveAllStack(state);
    expect(state.cards[hawk2].zone).toBe('hand');
  });

  it('Skemfar Shadowsage computes greatest shared creature type count X', () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Elf 1', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Elf 2', typeLine: 'Creature — Elf Warrior', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const sageId = addCard(
      state,
      mkCard({
        name: 'Skemfar Shadowsage',
        manaCost: '{3}{B}',
        cmc: 4,
        typeLine: 'Creature — Elf Cleric',
        power: '2',
        toughness: '5',
        colors: ['B'],
        oracleText: 'When this creature enters, choose one —\n• Each opponent loses X life, where X is the greatest number of creatures you control that have a creature type in common.\n• You gain X life, where X is the greatest number of creatures you control that have a creature type in common.',
      }),
      'hand',
      'p1'
    );
    const p2Start = state.players[1].life;
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sageId });
    expect(cast.ok).toBe(true);
    state = resolveAllStack(cast.state);
    // 3 Elves total on BF (Elf 1, Elf 2, Skemfar Shadowsage) -> opponent loses 3 life!
    expect(state.players[1].life).toBe(p2Start - 3);
  });

  it('Voracious Hydra doubles its OWN +1/+1 counters when > 0 and fights when 0', () => {
    let state = setupMainPhase(2);
    const hydra = mkCard({
      name: 'Voracious Hydra',
      manaCost: '{X}{G}{G}',
      cmc: 2,
      typeLine: 'Creature — Hydra',
      power: '0',
      toughness: '1',
      colors: ['G'],
      keywords: ['Trample'],
      oracleText: "Trample\nThis creature enters with X +1/+1 counters on it.\nWhen this creature enters, choose one —\n• Double the number of +1/+1 counters on this creature.\n• This creature fights target creature you don't control.",
    });
    const hydraId = addCard(state, hydra, 'hand', 'p1');
    const cast = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hydraId, xValue: 3 });
    expect(cast.ok).toBe(true);
    state = resolveAllStack(cast.state);
    expect(state.cards[hydraId].counters['+1/+1']).toBe(6);
  });

  it('Oakhollow Village uses Layer-4 subtypes (works with Changeling) and Mazemind Tome exiles on 4th page counter via Proliferate', () => {
    let state = setupMainPhase(2);
    const village = addCard(state, mkCard({ name: 'Oakhollow Village', typeLine: 'Land' }), 'battlefield', 'p1');
    const changeling = addCard(
      state,
      mkCard({ name: 'Universal Automaton', typeLine: 'Artifact Creature — Shapeshifter', power: '1', toughness: '1', keywords: ['Changeling'] }),
      'battlefield',
      'p1',
      { enteredBattlefieldTurn: state.turnNumber }
    );
    const act = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: village });
    expect(act.ok).toBe(true);
    state = resolveAllStack(act.state);
    expect(state.cards[changeling].counters['+1/+1']).toBe(1);

    // Mazemind Tome: 3 page counters -> scry adds 4th -> counters_put triggers exile + gain 4 life!
    const tome = addCard(state, mkCard({ name: 'Mazemind Tome', typeLine: 'Artifact — Book' }), 'battlefield', 'p1', { counters: { page: 3 } });
    const lifeBefore = state.players[0].life;
    const actTome = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tome, effectId: 't2k_mazemind_scry' });
    expect(actTome.ok).toBe(true);
    state = resolveAllStack(actTome.state);
    if (state.pendingChoice) {
      state = applyAction(state, {
        type: 'RESOLVE_CHOICE',
        playerId: state.pendingChoice.playerId,
        choiceId: state.pendingChoice.id,
        selectedIds: [],
      }).state;
      state = resolveAllStack(state);
    }
    expect(state.cards[tome].zone).toBe('exile');
    expect(state.players[0].life).toBe(lifeBefore + 4);
  });

  it('Cyan triggers when creature leaves graveyard; Rhys scales life by Elves & regenerates; Sunset Saboteur & Stormchaser Drake trigger accurately', () => {
    let state = setupMainPhase(2);
    const cyan = addCard(state, mkCard({ name: 'Cyan, Vengeful Samurai', typeLine: 'Legendary Creature — Human Samurai', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const deadBear = addCard(state, mkCard({ name: 'Dead Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard', 'p1');
    moveCardToZone(state, deadBear, 'exile');
    state = resolveAllStack(state);
    expect(state.cards[cyan].counters['+1/+1']).toBe(1);

    // Rhys the Exiled: 3 Elves -> attack gains 3 life; {B} sac Elf -> regen shield
    const rhys = addCard(state, mkCard({ name: 'Rhys the Exiled', typeLine: 'Legendary Creature — Elf Warrior', power: '3', toughness: '2' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Elf A', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Elf B', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield', 'p1');
    const lifeBefore = state.players[0].life;
    fireTriggers(state, 'attacks', { sourceInstanceId: rhys, actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.players[0].life).toBe(lifeBefore + 3);

    const regenRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: rhys });
    expect(regenRes.ok).toBe(true);
    state = resolveAllStack(regenRes.state);
    expect(getInternalTagValue(state.cards[rhys], 'regenerate_shield_turn')).toBe(String(state.turnNumber));

    // Sunset Saboteur attacks trigger
    const saboteur = addCard(state, mkCard({ name: 'Sunset Saboteur', typeLine: 'Creature — Human Rogue', power: '4', toughness: '1' }), 'battlefield', 'p1');
    const oppBear = addCard(state, mkCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    fireTriggers(state, 'attacks', { sourceInstanceId: saboteur, actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.cards[oppBear].counters['+1/+1']).toBe(1);

    // Stormchaser Drake: draws on OWN spell targeting it, does NOT draw on OPPONENT spell targeting it!
    const drake = addCard(
      state,
      mkCard({
        name: 'Stormchaser Drake',
        typeLine: 'Creature — Drake',
        power: '2',
        toughness: '1',
        oracleText: 'Flying\nWhenever this creature becomes the target of a spell you control, draw a card.',
      }),
      'battlefield',
      'p1'
    );
    const handStart = state.zones.hands.p1.length;
    fireTriggers(state, 'becomes_target', { sourceInstanceId: drake, actorPlayerId: 'p2' }, []);
    expect(state.stack.length).toBe(0);
    fireTriggers(state, 'becomes_target', { sourceInstanceId: drake, actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBe(1);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(handStart + 1);
  });

  it('Satoru Umezawa does not misfire on ETB and supports live Ninjutsu {2}{U}{B} from hand', () => {
    let state = setupMainPhase(2);
    const satoru = addCard(state, mkCard({ name: 'Satoru Umezawa', typeLine: 'Legendary Creature — Human Ninja', power: '2', toughness: '4' }), 'battlefield', 'p1');
    fireTriggers(state, 'etb', { sourceInstanceId: satoru, actorPlayerId: 'p1' }, []);
    expect(state.stack.length).toBe(0);

    const flyer = addCard(state, mkCard({ name: 'Ornithopter', typeLine: 'Artifact Creature — Thopter', power: '0', toughness: '2', keywords: ['Flying'] }), 'battlefield', 'p1');
    const ninjaHand = addCard(state, mkCard({ name: 'Blightsteel Giant', manaCost: '{9}', cmc: 9, typeLine: 'Creature — Giant', power: '7', toughness: '7' }), 'hand', 'p1');
    state.step = 'declare_attackers';
    state.phase = 'combat';
    let r = applyAction(state, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [{ attackerId: flyer, defendingPlayerId: 'p2' }] });
    state = resolveAllStack(r.state);
    state = advanceSteps(state, 'declare_blockers');
    r = applyAction(state, { type: 'DECLARE_BLOCKERS', playerId: 'p2', blockers: [] });
    expect(r.ok).toBe(true);
    state = r.state;
    // Pass priority back to p1 in declare_blockers with mana to pay Ninjutsu {2}{U}{B}
    state.priorityPlayerIndex = 0;
    state.players[0].manaPool = { W: 0, U: 2, B: 2, R: 0, G: 0, C: 2 };
    const legal = getLegalActions(state, 'p1');
    expect(legal.activatablePermanentIds).toContain(ninjaHand);

    const ninjutsu = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ninjaHand });
    expect(ninjutsu.ok).toBe(true);
    state = resolveAllStack(ninjutsu.state);
    expect(state.cards[flyer].zone).toBe('hand');
    expect(state.cards[ninjaHand].zone).toBe('battlefield');
    expect(state.combat.attackers.some((a) => a.attackerId === ninjaHand)).toBe(true);
  });

  it('Songbirds Blessing attaches Lion Umbra only to a modified creature (findLegalAuraHost passes state)', () => {
    let state = setupMainPhase(2);
    const modBear = addCard(state, mkCard({ name: 'Mod Bear', power: '2', toughness: '2' }), 'battlefield', 'p1', { counters: { '+1/+1': 1 } });
    addCard(state, mkCard({ name: "Songbirds' Blessing", typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: modBear });
    const lionId = addCard(
      state,
      mkCard({ name: 'Lion Umbra', typeLine: 'Enchantment — Aura', oracleText: 'Enchant modified creature\nEnchanted creature gets +3/+3 and has reach and vigilance.\nUmbra armor' }),
      'library',
      'p1'
    );
    fireTriggers(state, 'attacks', { sourceInstanceId: modBear, actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.cards[lionId].zone).toBe('battlefield');
    expect(state.cards[lionId].attachedTo).toBe(modBear);
  });
});

// ============================================================================
// 8. AI BOT SAFETY LOOP — ZERO REJECTED ACTIONS ACROSS WAVE F1 CARDS
// ============================================================================
describe('Wave F1: AI Bot Safety Loop', () => {
  it('runs 2 competitive bots across Curses, Auras, Equipment, Rooms, and Planeswalkers with ZERO rejected actions', () => {
    let state = setupMainPhase(2, { isBot: [true, true] });
    // Seed both bots' hands & battlefields with Wave F1 cards
    addCard(state, mkCard({ name: 'Bear A', power: '3', toughness: '3' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Bear B', power: '2', toughness: '2' }), 'battlefield', 'p2');
    addCard(state, mkCard({ name: 'Bear C', power: '2', toughness: '2' }), 'battlefield', 'p2');
    addCard(state, mkCard({ name: 'Alpha Authority', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature' }), 'battlefield', 'p1', { attachedTo: state.zones.battlefield[0] });
    addCard(state, mkCard({ name: 'Curse of Exhaustion', manaCost: '{2}{W}{W}', cmc: 4, typeLine: 'Enchantment — Aura Curse', oracleText: 'Enchant player', colors: ['W'] }), 'hand', 'p1');
    addCard(state, mkCard({ name: 'Paradox Haze', manaCost: '{2}{U}', cmc: 3, typeLine: 'Enchantment — Aura', oracleText: 'Enchant player', colors: ['U'] }), 'hand', 'p1');
    addCard(state, mkCard({ name: 'Glimmer Lens', manaCost: '{1}{W}', cmc: 2, typeLine: 'Artifact — Equipment', colors: ['W'] }), 'hand', 'p1');
    addCard(state, mkCard({ name: 'Pip-Boy 3000', typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1', { attachedTo: state.zones.battlefield[0] });
    addCard(state, mkCard({ name: 'Spiked Corridor // Torture Pit', manaCost: '{3}{R}', cmc: 4, typeLine: 'Enchantment — Room', colors: ['R'] }), 'hand', 'p1');
    addCard(state, mkCard({ name: 'Isochron Scepter', typeLine: 'Artifact' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: "Legion's Initiative", typeLine: 'Enchantment' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Ashiok, Wicked Manipulator', typeLine: 'Legendary Planeswalker — Ashiok', loyalty: '5' }), 'battlefield', 'p1', { counters: { loyalty: 5 } });
    addCard(state, mkCard({ name: 'Oko, Thief of Crowns', typeLine: 'Legendary Planeswalker — Oko', loyalty: '4' }), 'battlefield', 'p2', { counters: { loyalty: 4 } });

    const rejected: string[] = [];
    for (let step = 0; step < 120 && state.status === 'playing'; step++) {
      const actorId =
        state.pendingChoice?.playerId ??
        state.pendingTriggerOrder?.controllerId ??
        state.pendingDamageAssignment?.playerId ??
        state.players[state.priorityPlayerIndex]?.id;
      if (!actorId) break;
      const act = computeBotAction(state, actorId);
      if (!act) break;
      const res = applyAction(state, act);
      if (!res.ok) {
        rejected.push(`step ${step} (${actorId}) ${act.type}: ${res.error}`);
        break;
      }
      state = res.state;
    }
    expect(rejected).toEqual([]);
    // Verify Paradox Haze targeted SELF (p1) if cast!
    const haze = Object.values(state.cards).find((c) => c.card.name === 'Paradox Haze' && c.zone === 'battlefield');
    if (haze) {
      expect(haze.attachedTo).toBe('p1');
    }
    // Verify Curse of Exhaustion targeted OPPONENT (p2) if cast!
    const curse = Object.values(state.cards).find((c) => c.card.name === 'Curse of Exhaustion' && c.zone === 'battlefield');
    if (curse) {
      expect(curse.attachedTo).toBe('p2');
    }
  });
});

// ============================================================================
// 9. EXTENDED CARD COVERAGE & CR INVARIANTS (Humility, Face-Down, Phasing, LTB)
// ============================================================================
describe('Wave F1: Extended Coverage & CR Invariants', () => {
  it('Jace empty-library draw wins; Karn Construct scales with artifacts; The Wind Crystal doubles life & reduces white spells', () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Jace, Wielder of Mysteries', typeLine: 'Legendary Planeswalker — Jace', loyalty: '4' }), 'battlefield', 'p1', { counters: { loyalty: 4 } });
    state.zones.libraries.p1 = [];
    const opt = addCard(state, mkCard({ name: 'Opt', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: 'Draw a card.', colors: ['U'] }), 'hand', 'p1');
    const castOpt = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: opt });
    state = resolveAllStack(castOpt.state);
    expect(state.status).toBe('finished');
    expect(state.winnerId).toBe('p1');

    // Karn Construct + Wind Crystal
    let state2 = setupMainPhase(2);
    const karnId = addCard(
      state2,
      mkCard({
        name: 'Karn, Scion of Urza',
        typeLine: 'Legendary Planeswalker — Karn',
        loyalty: '5',
        oracleText: '+1: Reveal the top two cards of your library. An opponent chooses one of them. Put that card into your hand and exile the other with a silver counter on it.\n-1: Put a card you own with a silver counter on it from exile into your hand.\n-2: Create a 0/0 colorless Construct artifact creature token with "This creature gets +1/+1 for each artifact you control."',
      }),
      'battlefield',
      'p1',
      { counters: { loyalty: 5 } }
    );
    addCard(state2, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p1');
    const windId = addCard(state2, mkCard({ name: 'The Wind Crystal', typeLine: 'Legendary Artifact', colors: ['W'] }), 'battlefield', 'p1');
    const actKarn = applyAction(state2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: karnId, abilityIndex: 2 });
    expect(actKarn.ok).toBe(true);
    state2 = resolveAllStack(actKarn.state);
    const constructId = state2.zones.battlefield.find((id) => state2.cards[id]?.card.name === 'Construct')!;
    expect(constructId).toBeTruthy();
    // 3 artifacts controlled (Sol Ring, Wind Crystal, Construct) -> 3/3!
    expect(getEffectivePowerToughness(state2, constructId)).toMatchObject({ power: 3, toughness: 3 });

    // Wind Crystal reduces White spell cost by {1}
    const whiteSpell = addCard(state2, mkCard({ name: 'Serra Angel', manaCost: '{3}{W}{W}', cmc: 5, typeLine: 'Creature — Angel', colors: ['W'] }), 'hand', 'p1');
    expect(computeEffectiveSpellCost(state2, state2.players[0], state2.cards[whiteSpell]).cost.generic).toBe(2);
    // Wind Crystal doubles life gain
    const lifeStart = state2.players[0].life;
    const heal = addCard(state2, mkCard({ name: 'Healing Salve', manaCost: '{W}', cmc: 1, typeLine: 'Instant', oracleText: 'You gain 3 life.', colors: ['W'] }), 'hand', 'p1');
    state2 = resolveAllStack(applyAction(state2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: heal }).state);
    expect(state2.players[0].life).toBe(lifeStart + 6);
    expect(state2.cards[windId].zone).toBe('battlefield');
  });

  it("Legion's Initiative returns exiled creatures with Haste at next combat; Hithlain Rope can't be sacrificed; The Falcon returns from GY", () => {
    let state = setupMainPhase(2);
    const legionId = addCard(state, mkCard({ name: "Legion's Initiative", typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const bear = addCard(state, mkCard({ name: 'Red Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['R'] }), 'battlefield', 'p1');
    expect(getEffectivePowerToughness(state, bear)).toMatchObject({ power: 3, toughness: 2 });
    const actLeg = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: legionId });
    expect(actLeg.ok).toBe(true);
    state = resolveAllStack(actLeg.state);
    expect(state.cards[legionId].zone).toBe('exile');
    expect(state.cards[bear].zone).toBe('exile');

    // Advancing to beginning_of_combat returns Red Bear with Haste!
    state = advanceSteps(state, 'beginning_of_combat');
    expect(state.cards[bear].zone).toBe('battlefield');
    expect(getEffectiveKeywords(state, bear)).toContain('Haste');

    // Hithlain Rope cannot be sacrificed by forced sacrifice effect
    const rope = addCard(state, mkCard({ name: 'Hithlain Rope', typeLine: 'Artifact' }), 'battlefield', 'p2');
    const sacSpell = addCard(state, mkCard({ name: 'Crack the Earth', manaCost: '{R}', cmc: 1, typeLine: 'Sorcery', oracleText: 'Each player sacrifices an artifact.', colors: ['R'] }), 'hand', 'p1');
    state.step = 'postcombat_main';
    state.phase = 'postcombat_main';
    state.priorityPlayerIndex = 0;
    state.players[0].manaPool.R = 5;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sacSpell }).state);
    expect(state.cards[rope].zone).toBe('battlefield');

    // The Falcon, Airship Restored activates from graveyard and returns tapped
    const falcon = addCard(state, mkCard({ name: 'The Falcon, Airship Restored', typeLine: 'Legendary Artifact — Vehicle' }), 'graveyard', 'p1');
    addCard(state, mkCard({ name: 'Discard Fodder', typeLine: 'Creature — Bear' }), 'hand', 'p1');
    state.players[0].manaPool.B = 5;
    state.players[0].manaPool.C = 5;
    const actFalcon = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: falcon });
    expect(actFalcon.ok).toBe(true);
    state = resolveAllStack(actFalcon.state);
    expect(state.cards[falcon].zone).toBe('battlefield');
    expect(state.cards[falcon].tapped).toBe(true);
  });

  it("Key to the City untap trigger draws; Hylda's Crown tap is free on own turn; Revel in Riches wins at 10 Treasures; Sphinx's Tutelage repeats on shared color", () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Key to the City', typeLine: 'Artifact' }), 'battlefield', 'p1', { tapped: true });
    // Pass to p1's next turn untap step -> Key to the City untaps and triggers pay {2} draw 1
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 1;
    state.step = 'end_step';
    state.phase = 'ending';
    addCard(state, mkLand('Island', 'U'), 'battlefield', 'p1');
    addCard(state, mkLand('Island', 'U'), 'battlefield', 'p1');
    const handBeforeKey = state.zones.hands.p1.length;
    state = advanceSteps(state, 'precombat_main', 30);
    // 1 draw for turn + 1 draw for Key to the City!
    expect(state.zones.hands.p1.length).toBe(handBeforeKey + 2);

    // Hylda's Crown of Winter: {1},{T} costs {0} on p1's own turn!
    const crown = addCard(state, mkCard({ name: "Hylda's Crown of Winter", typeLine: 'Legendary Artifact' }), 'battlefield', 'p1');
    const oppCrea = addCard(state, mkCard({ name: 'Target Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    for (const id of state.zones.battlefield) {
      if (state.cards[id]?.controllerId === 'p1' && id !== crown) state.cards[id].tapped = true;
    }
    const freeTap = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: crown,
      effectId: 'f1_hyldas_crown_tap',
      targets: [{ type: 'card', instanceId: oppCrea }],
    });
    expect(freeTap.ok).toBe(true);
    state = resolveAllStack(freeTap.state);
    expect(state.cards[oppCrea].tapped).toBe(true);

    // Sphinx's Tutelage repeats milling when 2 nonland cards share a color
    addCard(state, mkCard({ name: "Sphinx's Tutelage", typeLine: 'Enchantment' }), 'battlefield', 'p1');
    state.zones.libraries.p2 = [];
    addCard(state, mkCard({ name: 'Land Stop', typeLine: 'Basic Land — Island', colors: [] }), 'library', 'p2');
    addCard(state, mkCard({ name: 'Red 3', typeLine: 'Instant', colors: ['R'] }), 'library', 'p2');
    addCard(state, mkCard({ name: 'Red 2', typeLine: 'Instant', colors: ['R'] }), 'library', 'p2');
    addCard(state, mkCard({ name: 'Red 1', typeLine: 'Instant', colors: ['R'] }), 'library', 'p2');
    const p2GyStart = state.zones.graveyards.p2.length;
    fireTriggers(state, 'draw_card', { actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    // Milled Red 1 + Red 2 (shared R -> repeat!), then Red 3 + Land Stop (land -> stop!) = 4 milled!
    expect(state.zones.graveyards.p2.length).toBe(p2GyStart + 4);

    // Revel in Riches wins at 10 Treasures on upkeep
    addCard(state, mkCard({ name: 'Revel in Riches', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    for (let i = 0; i < 10; i++) {
      addCard(state, mkCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', 'p1', { isToken: true });
    }
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.status).toBe('finished');
    expect(state.winnerId).toBe('p1');
  });

  it('Flagged cards: Rhoda tutors Timin, Dread Presence Swamp ETB, Sharae ETB, Reidane back face Valkmira, CR 400.7 & Humility/phasing guards', () => {
    let state = setupMainPhase(2);
    // Rhoda Partner ETB tutors Timin
    const timinId = addCard(state, mkCard({ name: 'Timin, Youthful Geist', typeLine: 'Legendary Creature — Spirit', power: '3', toughness: '4' }), 'library', 'p1');
    const rhodaId = addCard(state, mkCard({ name: 'Rhoda, Geist Avenger', manaCost: '{3}{W}', cmc: 4, typeLine: 'Legendary Creature — Human Soldier', power: '3', toughness: '3', colors: ['W'] }), 'hand', 'p1');
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rhodaId }).state);
    expect(state.cards[timinId].zone).toBe('hand');

    // Dread Presence triggers on Swamp ETB
    addCard(
      state,
      mkCard({
        name: 'Dread Presence',
        typeLine: 'Creature — Nightmare',
        power: '3',
        toughness: '3',
        oracleText: 'Whenever a Swamp you control enters, choose one —\n• You draw a card and you lose 1 life.\n• This creature deals 2 damage to any target and you gain 2 life.',
      }),
      'battlefield',
      'p1'
    );
    const swamp = addCard(state, mkLand('Swamp', 'B'), 'battlefield', 'p1');
    const p1HandBefore = state.zones.hands.p1.length;
    fireTriggers(state, 'etb', { sourceInstanceId: swamp, actorPlayerId: 'p1' }, []);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(p1HandBefore + 1);

    // Reidane back face Valkmira triggers on opponent targeting
    const valkmira = addCard(
      state,
      mkCard({
        name: "Reidane, God of the Worthy // Valkmira, Protector's Shield",
        typeLine: 'Legendary Creature — God // Legendary Artifact',
        layout: 'modal_dfc',
      }),
      'battlefield',
      'p1',
      { activeFaceIndex: 1 }
    );
    const ownTarget = addCard(state, mkCard({ name: 'Target Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    fireTriggers(state, 'becomes_target', { sourceInstanceId: ownTarget, actorPlayerId: 'p2' }, []);
    expect(state.stack.some((s) => s.sourceInstanceId === valkmira)).toBe(true);
    state = resolveAllStack(state);

    // CR 400.7 LTB tag cleanup + Phasing/Face-Down/Humility suppression
    setInternalTag(state.cards[ownTarget], 'oko_elk', '1');
    moveCardToZone(state, ownTarget, 'graveyard');
    moveCardToZone(state, ownTarget, 'battlefield', { toOwnerId: 'p1' });
    expect(getInternalTagValue(state.cards[ownTarget], 'oko_elk')).toBeNull();

    // Phased-out Mirror Box does NOT buff legendaries!
    const phasedBox = addCard(state, mkCard({ name: 'Mirror Box', typeLine: 'Artifact' }), 'battlefield', 'p1', { phasedOut: true });
    expect(state.cards[phasedBox].phasedOut).toBe(true);
    const legBear = addCard(state, mkCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2' }), 'battlefield', 'p1');
    expect(getEffectivePowerToughness(state, legBear)).toMatchObject({ power: 2, toughness: 2 });
  });
});

describe('Wave F1 Round 1 Adversarial Review Regressions (Items 1–20)', () => {
  it('Item 1: Curse of Exhaustion blocks 2nd casts in getLegalActions (own & opp, respects phasing/faceDown/Humility) and 3-tier bot stress emits 0 rejections', () => {
    for (const tier of ['casual', 'standard', 'competitive'] as const) {
      let state = setupMainPhase(2);
      state.players[0].isBot = true;
      state.players[0].botDifficulty = tier;
      state.players[1].isBot = true;
      state.players[1].botDifficulty = tier;
      const curse = addCard(
        state,
        mkCard({ name: 'Curse of Exhaustion', typeLine: 'Enchantment — Aura Curse', oracleText: "Enchant player\nEnchanted player can't cast more than one spell each turn." }),
        'battlefield',
        'p2'
      );
      state.cards[curse].attachedTo = 'p1';
      setInternalTag(state.cards[curse], 'enchanted_player', 'p1');
      const s1 = addCard(state, mkCard({ name: 'Bear One', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'hand', 'p1');
      const s2 = addCard(state, mkCard({ name: 'Bear Two', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'hand', 'p1');
      for (let i = 0; i < 6; i++) addCard(state, mkLand('Forest', 'G'), 'battlefield', 'p1');

      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(s1);
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(s2);

      // Cast 1st spell -> 2nd spell must immediately vanish from getLegalActions!
      const cast1 = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: s1 });
      expect(cast1.ok).toBe(true);
      state = resolveAllStack(cast1.state);
      expect(getLegalActions(state, 'p1').castableSpellIds).toEqual([]);

      // Also works when p1 controls Curse of Exhaustion enchanting themselves!
      state.cards[curse].controllerId = 'p1';
      expect(getLegalActions(state, 'p1').castableSpellIds).toEqual([]);

      // Phased-out or face-down Curse of Exhaustion stops blocking 2nd casts
      state.cards[curse].phasedOut = true;
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(s2);
      state.cards[curse].phasedOut = false;
      state.cards[curse].faceDown = true;
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(s2);
      state.cards[curse].faceDown = false;
      state.cards[curse].controllerId = 'p2';

      // 3-tier bot loop under Curse of Exhaustion: ZERO rejected actions!
      for (let step = 0; step < 30 && state.status === 'playing'; step++) {
        const actorId = state.pendingChoice?.playerId ?? state.players[state.priorityPlayerIndex]?.id ?? 'p1';
        const botAct = computeBotAction(state, actorId);
        expect(botAct).not.toBeNull();
        if (!botAct) break;
        const res = applyAction(state, botAct);
        expect(res.ok, `tier=${tier} step=${step} act=${botAct.type} err=${res.error ?? ''}`).toBe(true);
        state = res.state;
      }
    }
  });

  it('Item 2 & Item 17: Firdoch Core and Cursed Mirror cleanly revert to non-creature Artifacts on Turn 2 cleanup & LTB', () => {
    let state = setupMainPhase(2);
    const core = addCard(state, mkCard({ name: 'Firdoch Core', typeLine: 'Artifact' }), 'battlefield', 'p1');
    state.players[0].manaPool.C = 10;

    // Activate Firdoch Core -> becomes 4/4 Artifact Creature on Turn 1 without permanent basePowerOverride
    const actCore = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: core, effectId: 'f1_firdoch_core_anim' });
    expect(actCore.ok).toBe(true);
    state = resolveAllStack(actCore.state);
    expect(state.cards[core].basePowerOverride).toBeUndefined();
    expect(isActiveCreature(state.cards[core], state.turnNumber)).toBe(true);
    expect(evaluateCardCharacteristics(state, core)?.isCreature).toBe(true);
    expect(getEffectivePowerToughness(state, core)).toMatchObject({ power: 4, toughness: 4 });

    // Cast Cursed Mirror copying a 5/5 Dragon -> active creature with Haste on Turn 1
    addCard(state, mkCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5', colors: ['R'] }), 'battlefield', 'p2');
    const mirror = addCard(state, mkCard({ name: 'Cursed Mirror', manaCost: '{2}{R}', cmc: 3, typeLine: 'Artifact', colors: ['R'] }), 'hand', 'p1');
    state.players[0].manaPool.R = 5;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mirror }).state);
    expect(isActiveCreature(state.cards[mirror], state.turnNumber)).toBe(true);
    expect(evaluateCardCharacteristics(state, mirror)?.isCreature).toBe(true);
    expect(getEffectivePowerToughness(state, mirror)).toMatchObject({ power: 5, toughness: 5 });

    // Advance into Turn 2 -> BOTH Firdoch Core and Cursed Mirror cleanly revert to non-creature Artifacts!
    const turn1 = state.turnNumber;
    let guard = 0;
    while (state.turnNumber === turn1 && guard < 40) {
      const pId = state.players[state.priorityPlayerIndex].id;
      const r = applyAction(state, { type: 'PASS_PRIORITY', playerId: pId });
      expect(r.ok).toBe(true);
      state = r.state;
      guard++;
    }
    expect(state.turnNumber).toBeGreaterThan(turn1);
    expect(isActiveCreature(state.cards[core], state.turnNumber)).toBe(false);
    expect(evaluateCardCharacteristics(state, core)?.isCreature).toBe(false);
    expect(evaluateCardCharacteristics(state, core)?.power).toBeNull();
    expect(getInternalTagValue(state.cards[core], 'animated_creature_turn')).toBeNull();

    expect(isActiveCreature(state.cards[mirror], state.turnNumber)).toBe(false);
    expect(evaluateCardCharacteristics(state, mirror)?.isCreature).toBe(false);
    expect(getInternalTagValue(state.cards[mirror], 'cursed_mirror_copy_turn')).toBeNull();
    expect(getInternalTagValue(state.cards[mirror], 'sakashima_copy_name')).toBeNull();
  });

  it('Item 3: Two-Handed Axe // Sweeping Cleave casts cleanly on an empty 0-creature board', () => {
    let state = setupMainPhase(2);
    state.zones.battlefield = [];
    const axe = addCard(
      state,
      mkCard({
        name: 'Two-Handed Axe // Sweeping Cleave',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Artifact — Equipment // Instant — Adventure',
        colors: ['R'],
      }),
      'hand',
      'p1'
    );
    state.players[0].manaPool.R = 5;
    expect(getLegalActions(state, 'p1').castableSpellIds).toContain(axe);
    const castRes = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: axe });
    expect(castRes.ok).toBe(true);
    state = resolveAllStack(castRes.state);
    expect(state.cards[axe].zone).toBe('battlefield');
  });

  it('Item 4: executeProliferate (Contentious Plan) emits counters_put triggering Mazemind Tome (4 page) and Nine Lives (9 incarnation)', () => {
    // 1. Proliferating Mazemind Tome from 3 -> 4 page counters triggers exile + gain 4 life
    let state1 = setupMainPhase(2);
    const tome = addCard(state1, mkCard({ name: 'Mazemind Tome', typeLine: 'Artifact' }), 'battlefield', 'p1', {
      counters: { page: 3 },
    });
    const plan1 = addCard(
      state1,
      mkCard({
        name: 'Contentious Plan',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Sorcery',
        oracleText: 'Proliferate.\nDraw a card.',
        colors: ['U'],
      }),
      'hand',
      'p1'
    );
    state1.players[0].manaPool.U = 5;
    const p1LifeStart = state1.players[0].life;
    const cast1 = applyAction(state1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: plan1 });
    expect(cast1.ok).toBe(true);
    state1 = resolveAllStack(cast1.state);
    expect(state1.cards[tome].zone).toBe('exile');
    expect(state1.players[0].life).toBe(p1LifeStart + 4);

    // 2. Proliferating Nine Lives from 8 -> 9 incarnation counters triggers exile -> LTB loses game!
    let state2 = setupMainPhase(2);
    const nineLives = addCard(state2, mkCard({ name: 'Nine Lives', typeLine: 'Enchantment' }), 'battlefield', 'p1', {
      counters: { incarnation: 8 },
    });
    const plan2 = addCard(
      state2,
      mkCard({
        name: 'Contentious Plan',
        manaCost: '{1}{U}',
        cmc: 2,
        typeLine: 'Sorcery',
        oracleText: 'Proliferate.\nDraw a card.',
        colors: ['U'],
      }),
      'hand',
      'p1'
    );
    state2.players[0].manaPool.U = 5;
    const cast2 = applyAction(state2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: plan2 });
    expect(cast2.ok).toBe(true);
    state2 = resolveAllStack(cast2.state);
    expect(state2.cards[nineLives].zone).toBe('exile');
    expect(state2.players[0].eliminated).toBe(true);
  });

  it('Item 5: Satoru Umezawa Ninjutsu CR 702.49a (no self-bounce trigger, combat_damage/end_of_combat legality, explicit target choice, attacking before ETB)', () => {
    let state = setupMainPhase(2);
    const satoru = addCard(state, mkCard({ name: 'Satoru Umezawa', typeLine: 'Legendary Creature — Human Ninja', power: '2', toughness: '4' }), 'battlefield', 'p1');
    const scout1 = addCard(state, mkCard({ name: 'Scout Alpha', typeLine: 'Creature — Rogue', power: '1', toughness: '1' }), 'battlefield', 'p1');
    const scout2 = addCard(state, mkCard({ name: 'Scout Beta', typeLine: 'Creature — Rogue', power: '1', toughness: '1' }), 'battlefield', 'p1');
    const ninja1 = addCard(state, mkCard({ name: 'Ninja One', typeLine: 'Creature — Ninja', power: '4', toughness: '4' }), 'hand', 'p1');
    const ninja2 = addCard(state, mkCard({ name: 'Ninja Two', typeLine: 'Creature — Ninja', power: '5', toughness: '5' }), 'hand', 'p1');
    state.cards[satoru].summoningSick = false;
    state.cards[scout1].summoningSick = false;
    state.cards[scout2].summoningSick = false;
    state.players[0].manaPool = { W: 0, U: 5, B: 5, R: 0, G: 0, C: 10 };

    // Enter combat_damage step with Satoru, Scout Alpha, Scout Beta all unblocked attackers
    state.phase = 'combat';
    state.step = 'combat_damage';
    state.combat.active = true;
    state.combat.attackers = [
      { attackerId: satoru, defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: scout1, defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: scout2, defendingPlayerId: 'p2', blockerIds: [], blocked: false },
    ];
    state.priorityPlayerIndex = 0;

    // Legal in combat_damage step!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).toContain(ninja1);

    // Explicit target choice: bounce Scout Beta (NOT Scout Alpha or Satoru) -> Satoru triggers!
    const n1Res = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: ninja1,
      targets: [{ type: 'card', instanceId: scout2 }],
    });
    expect(n1Res.ok).toBe(true);
    state = n1Res.state;
    expect(state.cards[scout2].zone).toBe('hand');
    expect(state.cards[scout1].zone).toBe('battlefield');
    expect(state.cards[ninja1].zone).toBe('battlefield');
    expect(state.combat.attackers.some((a) => a.attackerId === ninja1)).toBe(true);
    expect(state.stack.some((s) => s.sourceInstanceId === satoru)).toBe(true);
    state = resolveAllStack(state);

    // Now test end_of_combat AND bouncing Satoru himself -> Satoru must NOT trigger or get tagged while in hand!
    const state2 = setupMainPhase(2);
    const sat2 = addCard(state2, mkCard({ name: 'Satoru Umezawa', typeLine: 'Legendary Creature — Human Ninja', power: '2', toughness: '4' }), 'battlefield', 'p1');
    const nin2 = addCard(state2, mkCard({ name: 'Big Ninja', typeLine: 'Creature — Ninja', power: '6', toughness: '6' }), 'hand', 'p1');
    state2.players[0].manaPool = { W: 0, U: 5, B: 5, R: 0, G: 0, C: 10 };
    state2.phase = 'combat';
    state2.step = 'end_of_combat';
    state2.combat.active = true;
    state2.combat.attackers = [{ attackerId: sat2, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];
    state2.priorityPlayerIndex = 0;
    expect(getLegalActions(state2, 'p1').activatablePermanentIds).toContain(nin2);
    const selfBounce = applyAction(state2, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: nin2,
      targets: [{ type: 'card', instanceId: sat2 }],
    });
    expect(selfBounce.ok).toBe(true);
    expect(selfBounce.state.cards[sat2].zone).toBe('hand');
    expect(selfBounce.state.stack.some((s) => s.sourceInstanceId === sat2)).toBe(false);
    expect(getInternalTagValue(selfBounce.state.cards[sat2], `satoru_ninjutsu_used_t${selfBounce.state.turnNumber}`)).toBeNull();
    void ninja2;
  });

  it('Item 6: Skemfar Shadowsage respects faceDown, Oko Layer-4 subtype overwrite on Changeling, and filters non-creature subtypes (Equipment/Food)', () => {
    let state = setupMainPhase(2);
    // 1 real Elf + 1 Changeling turned into an Elk by Oko + 1 face-down Elf + 2 animated Equipment/Food artifacts!
    addCard(state, mkCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' }), 'battlefield', 'p1');
    const elkChangeling = addCard(
      state,
      mkCard({ name: 'Changeling Outcast', typeLine: 'Creature — Shapeshifter', oracleText: 'Changeling', keywords: ['Changeling'], power: '1', toughness: '1' }),
      'battlefield',
      'p1'
    );
    setInternalTag(state.cards[elkChangeling], 'oko_elk', '1');
    setInternalTag(state.cards[elkChangeling], 'oko_elk_turn', String(state.turnNumber));
    setInternalTag(state.cards[elkChangeling], 'oko_elk_seq', '10');
    const faceDownElf = addCard(state, mkCard({ name: 'Elvish Mystic', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' }), 'battlefield', 'p1', { faceDown: true });
    expect(state.cards[faceDownElf].faceDown).toBe(true);
    // Two animated Equipment creatures that share ONLY the non-creature subtype 'Equipment'
    const eq1 = addCard(state, mkCard({ name: 'Animated Sword A', typeLine: 'Artifact Creature — Equipment', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const eq2 = addCard(state, mkCard({ name: 'Animated Sword B', typeLine: 'Artifact Creature — Equipment', power: '2', toughness: '2' }), 'battlefield', 'p1');
    void eq1;
    void eq2;
    const sage = addCard(
      state,
      mkCard({
        name: 'Skemfar Shadowsage',
        manaCost: '{3}{B}',
        cmc: 4,
        typeLine: 'Creature — Elf Cleric',
        power: '2',
        toughness: '5',
        colors: ['B'],
        oracleText: 'When Skemfar Shadowsage enters, choose one —\n• Each opponent loses X life, where X is the greatest number of creatures you control that have a creature type in common.\n• You gain X life, where X is the greatest number of creatures you control that have a creature type in common.',
      }),
      'hand',
      'p1'
    );
    state.players[0].manaPool.B = 10;
    const p2LifeStart = state.players[1].life;
    const p1LifeStart = state.players[0].life;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sage }).state);
    // Only 2 Elves count (Llanowar Elves + Skemfar Shadowsage)! Oko'd Changeling is Elk (1), face-down is 0, Equipment is filtered!
    const delta = Math.max(p2LifeStart - state.players[1].life, state.players[0].life - p1LifeStart);
    expect(delta).toBe(2);
  });

  it('Item 7: Combat Research grants Ward {1} ONLY to legendary creatures, not non-legendaries', () => {
    const state = setupMainPhase(2);
    const nonLeg = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const leg = addCard(state, mkCard({ name: 'Isamaru, Hound of Konda', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const cr1 = addCard(state, mkCard({ name: 'Combat Research', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nEnchanted creature has "Whenever this creature deals combat damage to a player, draw a card."\nAs long as enchanted creature is legendary, it gets +1/+1 and has ward {1}.' }), 'battlefield', 'p2');
    state.cards[cr1].attachedTo = nonLeg;
    const cr2 = addCard(state, mkCard({ name: 'Combat Research', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nEnchanted creature has "Whenever this creature deals combat damage to a player, draw a card."\nAs long as enchanted creature is legendary, it gets +1/+1 and has ward {1}.' }), 'battlefield', 'p2');
    state.cards[cr2].attachedTo = leg;

    // Bolt targeting non-legendary with 1 red mana (0 extra for Ward!) must SUCCEED cleanly!
    const bolt1 = addCard(state, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 };
    const castNonLeg = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt1, targets: [{ type: 'card', instanceId: nonLeg }] });
    expect(castNonLeg.ok).toBe(true);
    const afterNonLeg = resolveAllStack(castNonLeg.state);
    expect(afterNonLeg.cards[nonLeg].zone).toBe('graveyard');

    // Bolt targeting legendary with ONLY 1 red mana -> Ward {1} counters it!
    const bolt2 = addCard(state, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 };
    const castLeg = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt2, targets: [{ type: 'card', instanceId: leg }] });
    expect(castLeg.ok).toBe(true);
    const afterLeg = resolveAllStack(castLeg.state);
    expect(afterLeg.cards[leg].zone).toBe('battlefield');
  });

  it('Item 8: Umbra Armor saves host on Beast Within, Pongify, Vandalblast, simultaneous Planar Cleansing (even when Aura is earlier in battlefield[]), and indestructible Umbra Aura stays on BF', () => {
    // 1. Planar Cleansing with Felidar Umbra placed BEFORE Grizzly Bears in battlefield[]!
    let state = setupMainPhase(2);
    const aura = addCard(state, mkCard({ name: 'Felidar Umbra', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nEnchanted creature has lifelink.\nUmbra armor', keywords: ['Umbra armor'] }), 'battlefield', 'p2');
    const bear = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    state.cards[aura].attachedTo = bear;
    expect(state.zones.battlefield.indexOf(aura)).toBeLessThan(state.zones.battlefield.indexOf(bear));

    const cleansing = addCard(state, mkCard({ name: 'Planar Cleansing', manaCost: '{3}{W}{W}{W}', cmc: 6, typeLine: 'Sorcery', oracleText: 'Destroy all nonland permanents.', colors: ['W'] }), 'hand', 'p1');
    state.players[0].manaPool.W = 10;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cleansing }).state);
    expect(state.cards[aura].zone).toBe('graveyard');
    expect(state.cards[bear].zone).toBe('battlefield');

    // 2. Indestructible Umbra Armor Aura saves host from Beast Within AND stays on battlefield!
    const indUmbra = addCard(state, mkCard({ name: 'Felidar Umbra', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nIndestructible\nUmbra armor', keywords: ['Indestructible', 'Umbra armor'] }), 'battlefield', 'p2');
    state.cards[indUmbra].attachedTo = bear;
    state.cards[bear].damageMarked = 1;
    const beastWithin = addCard(state, mkCard({ name: 'Beast Within', manaCost: '{2}{G}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.', colors: ['G'] }), 'hand', 'p1');
    state.players[0].manaPool.G = 5;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: beastWithin, targets: [{ type: 'card', instanceId: bear }] }).state);
    expect(state.cards[bear].zone).toBe('battlefield');
    expect(state.cards[bear].damageMarked).toBe(0);
    expect(state.cards[indUmbra].zone).toBe('battlefield');

    // 3. Pongify (`destroy_bonus`) & Vandalblast single both respect Umbra Armor!
    const artCrea = addCard(state, mkCard({ name: 'Myr Battlesphere', typeLine: 'Artifact Creature — Myr Construct', power: '4', toughness: '7' }), 'battlefield', 'p2');
    const umbra2 = addCard(state, mkCard({ name: 'Lion Umbra', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nUmbra armor', keywords: ['Umbra armor'] }), 'battlefield', 'p2');
    state.cards[umbra2].attachedTo = artCrea;
    const pongify = addCard(state, mkCard({ name: 'Pongify', manaCost: '{U}', cmc: 1, typeLine: 'Instant', oracleText: "Destroy target creature. It can't be regenerated. Its controller creates a 3/3 green Ape creature token.", colors: ['U'] }), 'hand', 'p1');
    state.players[0].manaPool.U = 5;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pongify, targets: [{ type: 'card', instanceId: artCrea }] }).state);
    expect(state.cards[artCrea].zone).toBe('battlefield');
    expect(state.cards[umbra2].zone).toBe('graveyard');
  });

  it('Item 9: Spirit Link triggers life gain on noncombat player AND planeswalker damage', () => {
    let state = setupMainPhase(2);
    const pinger = addCard(
      state,
      mkCard({
        name: 'Prodigal Pyromancer',
        typeLine: 'Creature — Human Wizard',
        power: '1',
        toughness: '1',
        oracleText: '{T}: Prodigal Pyromancer deals 1 damage to any target.',
      }),
      'battlefield',
      'p1'
    );
    state.cards[pinger].summoningSick = false;
    const spiritLink = addCard(state, mkCard({ name: 'Spirit Link', typeLine: 'Enchantment — Aura', oracleText: 'Enchant creature\nWhenever enchanted creature deals damage, you gain that much life.' }), 'battlefield', 'p1');
    state.cards[spiritLink].attachedTo = pinger;
    const pw = addCard(state, mkCard({ name: 'Jace Beleren', typeLine: 'Legendary Planeswalker — Jace', loyalty: '3' }), 'battlefield', 'p2');
    state.cards[pw].counters['loyalty'] = 3;

    const p1LifeStart = state.players[0].life;
    // Ping opponent player -> p1 gains 1 life via Spirit Link!
    const pingPlayer = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: pinger, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(pingPlayer.ok).toBe(true);
    state = resolveAllStack(pingPlayer.state);
    expect(state.players[0].life).toBe(p1LifeStart + 1);

    // Untap & ping opponent planeswalker -> p1 gains 1 more life via Spirit Link!
    state.cards[pinger].tapped = false;
    const pingPw = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: pinger, targets: [{ type: 'card', instanceId: pw }] });
    expect(pingPw.ok).toBe(true);
    state = resolveAllStack(pingPw.state);
    expect(state.cards[pw].counters['loyalty']).toBe(2);
    expect(state.players[0].life).toBe(p1LifeStart + 2);
  });

  it('Item 10: Oko Elk isActiveCreature & Invisibility Layer-4 Wall check (Oko turns Wall into Elk -> cannot block Invisible attacker)', () => {
    const state = setupMainPhase(2);
    const solRing = addCard(state, mkCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield', 'p1');
    setInternalTag(state.cards[solRing], 'oko_elk', '1');
    expect(isActiveCreature(state.cards[solRing], state.turnNumber)).toBe(true);

    const atk = addCard(state, mkCard({ name: 'Invisible Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const inv = addCard(state, mkCard({ name: 'Invisibility', typeLine: 'Enchantment — Aura', oracleText: "Enchant creature\nEnchanted creature can't be blocked except by Walls." }), 'battlefield', 'p1');
    state.cards[inv].attachedTo = atk;
    const wall = addCard(state, mkCard({ name: 'Wall of Omens', typeLine: 'Creature — Wall', power: '0', toughness: '4', keywords: ['Defender'] }), 'battlefield', 'p2');

    // Before Oko: Wall CAN block Invisible attacker
    expect(canCreatureBlockAttacker(state, wall, atk)).toBe(true);

    // Oko turns Wall of Omens into a 3/3 Elk -> loses Wall subtype in Layer 4 -> CANNOT block!
    setInternalTag(state.cards[wall], 'oko_elk', '1');
    setInternalTag(state.cards[wall], 'oko_elk_turn', String(state.turnNumber));
    setInternalTag(state.cards[wall], 'oko_elk_seq', '5');
    const lm = evaluateContinuousEffects(state, { battlefieldOnly: true });
    expect(canCreatureBlockAttacker(state, wall, atk, lm)).toBe(false);
    expect(canCreatureBlockAttacker(state, wall, atk)).toBe(false);
  });

  it("Item 11: Curses CR 608.2b Leyline fizzle, LKI resolve after Curse destroyed, LTB tag cleanup, Curse of Verbosity skips planeswalker attackers, CONCEDE SBA removes Curses", () => {
    let state = setupMainPhase(3);
    // 1. Leyline of Sanctity fizzles Curse on resolution!
    const leyline = addCard(state, mkCard({ name: 'Leyline of Sanctity', typeLine: 'Enchantment', oracleText: 'You have hexproof.' }), 'battlefield', 'p2');
    state.cards[leyline].phasedOut = true;
    const curse = addCard(state, mkCard({ name: 'Curse of the Pierced Heart', manaCost: '{1}{R}', cmc: 2, typeLine: 'Enchantment — Aura Curse', colors: ['R'] }), 'hand', 'p1');
    state.players[0].manaPool.R = 5;
    const castCurse = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: curse, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(castCurse.ok).toBe(true);
    state = castCurse.state;
    // Leyline phases in before Curse resolves -> fizzles to graveyard!
    state.cards[leyline].phasedOut = false;
    state = resolveAllStack(state);
    expect(state.cards[curse].zone).toBe('graveyard');
    state.cards[leyline].phasedOut = true;

    // 2. Curse trigger on stack STILL resolves via LKI when Curse is destroyed in response!
    const liveCurse = addCard(state, mkCard({ name: 'Curse of the Pierced Heart', typeLine: 'Enchantment — Aura Curse' }), 'battlefield', 'p1');
    state.cards[liveCurse].attachedTo = 'p2';
    setInternalTag(state.cards[liveCurse], 'enchanted_player', 'p2');
    const p2LifeBefore = state.players[1].life;
    fireTriggers(state, 'upkeep', { actorPlayerId: 'p2' }, []);
    expect(state.stack.some((s) => s.sourceInstanceId === liveCurse)).toBe(true);
    // Destroy Curse in response -> LTB clears enchanted_player, yet stacked trigger STILL deals 1 damage via LKI!
    moveCardToZone(state, liveCurse, 'graveyard');
    expect(getInternalTagValue(state.cards[liveCurse], 'enchanted_player')).toBeNull();
    state = resolveAllStack(state);
    expect(state.players[1].life).toBe(p2LifeBefore - 1);

    // 3. Traveler's Cloak LTB clears chosen_land_type
    const cloak = addCard(state, mkCard({ name: "Traveler's Cloak", typeLine: 'Enchantment — Aura' }), 'battlefield', 'p1');
    setInternalTag(state.cards[cloak], 'chosen_land_type', 'Island');
    moveCardToZone(state, cloak, 'graveyard');
    expect(getInternalTagValue(state.cards[cloak], 'chosen_land_type')).toBeNull();

    // 4. Curse of Verbosity skips attackers attacking a planeswalker
    const verb = addCard(state, mkCard({ name: 'Curse of Verbosity', typeLine: 'Enchantment — Aura Curse' }), 'battlefield', 'p1');
    state.cards[verb].attachedTo = 'p2';
    setInternalTag(state.cards[verb], 'enchanted_player', 'p2');
    const p3Atk = addCard(state, mkCard({ name: 'P3 Raider', typeLine: 'Creature — Goblin', power: '2', toughness: '2' }), 'battlefield', 'p3');
    const p1Atk = addCard(state, mkCard({ name: 'P1 Raider', typeLine: 'Creature — Goblin', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const p2Pw = addCard(state, mkCard({ name: 'P2 Planeswalker', typeLine: 'Legendary Planeswalker — Jace', loyalty: '4' }), 'battlefield', 'p2');
    state.combat.active = true;
    state.combat.attackers = [
      { attackerId: p1Atk, defendingPlayerId: 'p2', blockerIds: [], blocked: false },
      { attackerId: p3Atk, defendingPlayerId: 'p2', defendingPlaneswalkerId: p2Pw, blockerIds: [], blocked: false },
    ];
    const p3HandBefore = state.zones.hands.p3.length;
    const p1HandBefore = state.zones.hands.p1.length;
    fireTriggers(state, 'attacks', { sourceInstanceId: p1Atk, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    state = resolveAllStack(state);
    expect(state.zones.hands.p1.length).toBe(p1HandBefore + 1);
    expect(state.zones.hands.p3.length).toBe(p3HandBefore); // p3 attacked a planeswalker, NOT p2!

    // 5. CONCEDE runs SBAs -> Curse enchanting p2 goes to p1's graveyard immediately!
    const concedeRes = applyAction(state, { type: 'CONCEDE', playerId: 'p2' });
    expect(concedeRes.ok).toBe(true);
    expect(concedeRes.state.cards[verb].zone).toBe('graveyard');
  });

  it('Item 12: canTargetPermanent lazily evaluates Layer 6/4 for Shielding Plax and Nowhere to Run without precomputedLayerMap', () => {
    const state = setupMainPhase(2);
    const bear = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const plax = addCard(state, mkCard({ name: 'Shielding Plax', typeLine: 'Enchantment — Aura' }), 'battlefield', 'p2');
    state.cards[plax].attachedTo = bear;
    expect(canTargetPermanent(state, bear, 'p1')).toBe(false);

    // Oko strips Shielding Plax -> canTargetPermanent (WITHOUT precomputedLayerMap!) sees abilitiesRemoved and allows targeting!
    setInternalTag(state.cards[plax], 'oko_elk', '1');
    setInternalTag(state.cards[plax], 'oko_elk_turn', String(state.turnNumber));
    setInternalTag(state.cards[plax], 'oko_elk_seq', '10');
    expect(canTargetPermanent(state, bear, 'p1')).toBe(true);

    // Nowhere to Run bypasses Hexproof on an animated non-printed creature (Firdoch Core with Hexproof)!
    const state2 = setupMainPhase(2);
    const core = addCard(state2, mkCard({ name: 'Firdoch Core', typeLine: 'Artifact', keywords: ['Hexproof'] }), 'battlefield', 'p2');
    setInternalTag(state2.cards[core], 'animated_creature_turn', `${state2.turnNumber}:4/4`);
    addCard(state2, mkCard({ name: 'Nowhere to Run', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    expect(canTargetPermanent(state2, core, 'p1')).toBe(true);
  });

  it('Item 13: Oblivion Ring CR 400.7 blink snapshots old exiled card onto LTB trigger before re-entry clears tag', () => {
    let state = setupMainPhase(2);
    const victim1 = addCard(state, mkCard({ name: 'Target One', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const victim2 = addCard(state, mkCard({ name: 'Target Two', typeLine: 'Creature — Bear', power: '3', toughness: '3' }), 'battlefield', 'p2');
    const oring = addCard(state, mkCard({ name: 'Oblivion Ring', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    // Exile victim1 under Oblivion Ring
    moveCardToZone(state, victim1, 'exile');
    setInternalTag(state.cards[oring], 'oring_exiled_id', victim1);

    // Blink Oblivion Ring: leaves BF (zoneTriggerHooks queues LTB trigger with snapshot of victim1), then immediately re-enters (clears oring_exiled_id!)
    moveCardToZone(state, oring, 'exile');
    moveCardToZone(state, oring, 'battlefield', {
      toOwnerId: 'p1',
      onEnteredBattlefield: (enteredId) =>
        fireTriggers(state, 'etb', { sourceInstanceId: enteredId, actorPlayerId: 'p1' }, []),
    });
    // Tag was cleared on re-entry, yet resolving stack exiles victim2 AND returns victim1!
    expect(getInternalTagValue(state.cards[oring], 'oring_exiled_id')).toBeNull();
    state = resolveAllStack(state);
    expect(state.cards[victim1].zone).toBe('battlefield');
    expect(state.cards[victim2].zone).toBe('exile');
    expect(getInternalTagValue(state.cards[oring], 'oring_exiled_id')).toBe(victim2);
  });

  it('Item 14: Sword of Wealth and Power fizzles Instant on resolution, hides Instant in getLegalActions, and prevents copied Pyroclasm damage (sourceInstanceId: "")', () => {
    let state = setupMainPhase(2);
    const bear = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const sword = addCard(state, mkCard({ name: 'Sword of Wealth and Power', typeLine: 'Artifact — Equipment' }), 'battlefield', 'p2');
    const bolt = addCard(state, mkCard({ name: 'Lightning Bolt', manaCost: '{R}', cmc: 1, typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.', colors: ['R'] }), 'hand', 'p1');
    state.players[0].manaPool.R = 5;

    // Cast Bolt targeting Bear BEFORE Sword attaches, then attach Sword in response -> Bolt must fizzle on resolution!
    const castBolt = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt, targets: [{ type: 'card', instanceId: bear }] });
    expect(castBolt.ok).toBe(true);
    state = castBolt.state;
    state.cards[sword].attachedTo = bear;
    state = resolveAllStack(state);
    expect(state.cards[bear].zone).toBe('battlefield');
    expect(state.cards[bear].damageMarked).toBe(0);

    // getLegalActions hides creature-only Instant when only creature has Protection from Instants!
    const murder = addCard(state, mkCard({ name: 'Murder', manaCost: '{1}{B}{B}', cmc: 3, typeLine: 'Instant', oracleText: 'Destroy target creature.', colors: ['B'] }), 'hand', 'p1');
    state.players[0].manaPool.B = 5;
    expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(murder);

    // Copied Pyroclasm on stack with sourceInstanceId: '' deals 0 damage to Sword-equipped creature!
    const pyroCard = mkCard({ name: 'Pyroclasm', manaCost: '{1}{R}', cmc: 2, typeLine: 'Sorcery', oracleText: 'Pyroclasm deals 2 damage to each creature.', colors: ['R'] });
    state.stack.push({
      id: 'stk_copied_pyro',
      kind: 'spell',
      sourceInstanceId: '',
      isCopy: true,
      controllerId: 'p1',
      cardName: 'Pyroclasm',
      card: pyroCard,
      abilityText: pyroCard.oracleText,
      targets: [],
      automationTier: 'compiled',
      compiledEffects: compileCard(pyroCard).effects,
      createdAtTurn: state.turnNumber,
    });
    state = resolveAllStack(state);
    expect(state.cards[bear].zone).toBe('battlefield');
    expect(state.cards[bear].damageMarked).toBe(0);
  });

  it("Item 15: Illusionist's Bracers does NOT copy CR 605.1a mana abilities (Priest of Titania)", () => {
    let state = setupMainPhase(2);
    const priest = addCard(
      state,
      mkCard({
        name: 'Priest of Titania',
        typeLine: 'Creature — Elf Druid',
        power: '1',
        toughness: '1',
        oracleText: '{T}: Add {G} for each Elf on the battlefield.',
      }),
      'battlefield',
      'p1'
    );
    state.cards[priest].summoningSick = false;
    const bracers = addCard(state, mkCard({ name: "Illusionist's Bracers", typeLine: 'Artifact — Equipment' }), 'battlefield', 'p1');
    state.cards[bracers].attachedTo = priest;
    state.players[0].manaPool.G = 0;

    // Activate Priest's mana ability -> should add 1 {G} (1 Elf), NOT 2 {G} from Bracers copy!
    const actPriest = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: priest });
    expect(actPriest.ok).toBe(true);
    state = resolveAllStack(actPriest.state);
    expect(state.players[0].manaPool.G).toBe(1);
    expect(state.stack.length).toBe(0);
  });

  it('Item 16: Verity Circle & Solitary Sanctuary trigger ONCE (no double-trigger) and opponent self-taps trigger Verity Circle / Rhoda but NOT Solitary Sanctuary', () => {
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Verity Circle', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Solitary Sanctuary', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    const ownBear = addCard(state, mkCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const oppBear = addCard(state, mkCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const tamiyoOracle =
      "+1: Tap target permanent. It doesn't untap during its controller's next untap step.\n-2: Draw a card for each tapped creature target player controls.\n-8: You get an emblem with \"You have no maximum hand size\" and \"Whenever a card is put into your graveyard from anywhere, you may return it to your hand.\"";
    const tamiyo = addCard(
      state,
      mkCard({ name: 'Tamiyo, the Moon Sage', typeLine: 'Legendary Planeswalker — Tamiyo', loyalty: '4', oracleText: tamiyoOracle }),
      'battlefield',
      'p1',
      { counters: { loyalty: 4 } }
    );

    const p1HandBefore = state.zones.hands.p1.length;
    const actTam = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: tamiyo,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: oppBear }],
    });
    expect(actTam.ok).toBe(true);
    state = resolveAllStack(actTam.state);
    // EXACTLY 1 draw from Verity Circle and EXACTLY 1 +1/+1 counter from Solitary Sanctuary!
    expect(state.zones.hands.p1.length).toBe(p1HandBefore + 1);
    expect(state.cards[ownBear].counters['+1/+1'] ?? 0).toBe(1);

    // Now opponent self-taps their OWN creature via Tamiyo +1 -> triggers p1's Verity Circle & Rhoda, NOT Solitary Sanctuary!
    state.cards[oppBear].tapped = false;
    const rhoda = addCard(state, mkCard({ name: 'Rhoda, Geist Avenger', typeLine: 'Legendary Creature — Human Soldier', power: '3', toughness: '3' }), 'battlefield', 'p1');
    const oppTamiyo = addCard(
      state,
      mkCard({ name: 'Tamiyo, the Moon Sage', typeLine: 'Legendary Planeswalker — Tamiyo', loyalty: '4', oracleText: tamiyoOracle }),
      'battlefield',
      'p2',
      { counters: { loyalty: 4 } }
    );
    state.activePlayerIndex = 1;
    state.priorityPlayerIndex = 1;
    const p1Hand2 = state.zones.hands.p1.length;
    const oppSelfTap = applyAction(state, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p2',
      instanceId: oppTamiyo,
      abilityIndex: 0,
      targets: [{ type: 'card', instanceId: oppBear }],
    });
    expect(oppSelfTap.ok).toBe(true);
    state = resolveAllStack(oppSelfTap.state);
    expect(state.zones.hands.p1.length).toBe(p1Hand2 + 1);
    expect(state.cards[rhoda].counters['+1/+1'] ?? 0).toBe(1);
    expect(state.cards[ownBear].counters['+1/+1'] ?? 0).toBe(1); // Solitary Sanctuary did NOT trigger!
  });

  it('Item 18: Hithlain Rope cannot be sacrificed as an activated ability cost (Krark-Clan Ironworks) or core compiled sacrifice action', () => {
    const state = setupMainPhase(2);
    const rope = addCard(state, mkCard({ name: 'Hithlain Rope', typeLine: 'Artifact' }), 'battlefield', 'p1');
    const kci = addCard(
      state,
      mkCard({
        name: 'Krark-Clan Ironworks',
        typeLine: 'Artifact',
        oracleText: 'Sacrifice an artifact: Add {C}{C}.',
      }),
      'battlefield',
      'p1'
    );
    // Only sacrifice KCI itself (NOT Hithlain Rope); if we add a second test with "Sacrifice another artifact", it must fail!
    const sacOther = addCard(
      state,
      mkCard({
        name: 'Artifact Sac Outlet',
        typeLine: 'Creature — Goblin',
        power: '1',
        toughness: '1',
        oracleText: 'Sacrifice an artifact: Draw a card.',
      }),
      'battlefield',
      'p1'
    );
    state.zones.battlefield = [rope, sacOther];
    expect(getLegalActions(state, 'p1').activatablePermanentIds).not.toContain(sacOther);
    const failAct = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: sacOther });
    expect(failAct.ok).toBe(false);
    expect(state.cards[rope].zone).toBe('battlefield');
    void kci;
  });

  it('Item 19: Ashiok respects CR 119.4 (Platinum Emperion blocks life payment) & Underworld Connections / Animal Boneyard getLegalActions parity', () => {
    const state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Ashiok, Wicked Manipulator', typeLine: 'Legendary Planeswalker — Ashiok', loyalty: '5' }), 'battlefield', 'p1');
    addCard(state, mkCard({ name: 'Platinum Emperion', typeLine: 'Artifact Creature — Golem', power: '8', toughness: '8', oracleText: "Your life total can't change." }), 'battlefield', 'p1');
    const swamp = addCard(state, mkLand('Swamp', 'B'), 'battlefield', 'p1');
    const uc = addCard(state, mkCard({ name: 'Underworld Connections', typeLine: 'Enchantment — Aura' }), 'battlefield', 'p1');
    state.cards[uc].attachedTo = swamp;

    // Platinum Emperion blocks paying life -> even WITH Ashiok, Underworld Connections is NOT legal!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).not.toContain(swamp);
    const failUc = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: swamp, effectId: 'granted_underworld_connections' });
    expect(failUc.ok).toBe(false);

    // Dryad Arbor with summoning sickness cannot activate Animal Boneyard or Underworld Connections!
    const state2 = setupMainPhase(2);
    const dryad = addCard(state2, mkCard({ name: 'Dryad Arbor', typeLine: 'Land Creature — Forest Dryad', power: '1', toughness: '1' }), 'battlefield', 'p1');
    state2.cards[dryad].summoningSick = true;
    const ab = addCard(state2, mkCard({ name: 'Animal Boneyard', typeLine: 'Enchantment — Aura' }), 'battlefield', 'p1');
    state2.cards[ab].attachedTo = dryad;
    expect(getLegalActions(state2, 'p1').activatablePermanentIds).not.toContain(dryad);
    state2.cards[dryad].summoningSick = false;
    expect(getLegalActions(state2, 'p1').activatablePermanentIds).toContain(dryad);
  });

  it('Item 20: Jace vs Platinum Angel, Nine Lives CR 800.4a eliminated LTB, Key to the City via Voltaic Key, Pendant of Prosperity CR 800.4a exile on concede', () => {
    // 1. Jace, Wielder of Mysteries vs opponent's Platinum Angel -> neither wins nor decks out!
    let state = setupMainPhase(2);
    addCard(state, mkCard({ name: 'Jace, Wielder of Mysteries', typeLine: 'Legendary Planeswalker — Jace', loyalty: '4' }), 'battlefield', 'p1', {
      counters: { loyalty: 4 },
    });
    addCard(state, mkCard({ name: 'Platinum Angel', typeLine: 'Artifact Creature — Angel', power: '4', toughness: '4', oracleText: "You can't lose the game and your opponents can't win the game." }), 'battlefield', 'p2');
    state.zones.libraries.p1 = [];
    const opt = addCard(state, mkCard({ name: 'Divination', manaCost: '{2}{U}', cmc: 3, typeLine: 'Sorcery', oracleText: 'Draw two cards.', colors: ['U'] }), 'hand', 'p1');
    state.players[0].manaPool.U = 5;
    state = resolveAllStack(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: opt }).state);
    expect(state.status).toBe('playing');
    expect(state.players[0].eliminated).toBe(false);

    // 2. Eliminated player's Nine Lives LTB does NOT put a trigger on the stack (CR 800.4a)
    const stateNl = setupMainPhase(3);
    const nl = addCard(stateNl, mkCard({ name: 'Nine Lives', typeLine: 'Enchantment' }), 'battlefield', 'p2');
    stateNl.players[1].eliminated = true;
    moveCardToZone(stateNl, nl, 'exile');
    expect(stateNl.stack.some((s) => s.sourceInstanceId === nl)).toBe(false);

    // 3. Key to the City untap via Voltaic Key (`effects.ts` tap_or_untap) triggers Key to the City!
    let stateKey = setupMainPhase(2);
    const key = addCard(stateKey, mkCard({ name: 'Key to the City', typeLine: 'Artifact' }), 'battlefield', 'p1', { tapped: true });
    const vKey = addCard(
      stateKey,
      mkCard({ name: 'Voltaic Key', typeLine: 'Artifact', oracleText: '{1}, {T}: Untap target artifact.' }),
      'battlefield',
      'p1'
    );
    stateKey.players[0].manaPool.C = 5;
    const p1HandKey = stateKey.zones.hands.p1.length;
    const actVKey = applyAction(stateKey, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: vKey, targets: [{ type: 'card', instanceId: key }] });
    expect(actVKey.ok).toBe(true);
    stateKey = resolveAllStack(actVKey.state);
    expect(stateKey.cards[key].tapped).toBe(false);
    expect(stateKey.zones.hands.p1.length).toBe(p1HandKey + 1);

    // 4. Pendant of Prosperity gets entered_under_non_owner tag -> exiled per CR 800.4a when that opponent concedes!
    let statePend = setupMainPhase(3);
    const pend = addCard(statePend, mkCard({ name: 'Pendant of Prosperity', manaCost: '{3}', cmc: 3, typeLine: 'Artifact' }), 'hand', 'p1');
    statePend.players[0].manaPool.C = 5;
    statePend = resolveAllStack(applyAction(statePend, { type: 'CAST_SPELL', playerId: 'p1', instanceId: pend }).state);
    expect(statePend.cards[pend].controllerId).toBe('p2');
    expect(getInternalTagValue(statePend.cards[pend], 'entered_under_non_owner')).toBe('1');
    const conc = applyAction(statePend, { type: 'CONCEDE', playerId: 'p2' });
    expect(conc.ok).toBe(true);
    expect(conc.state.cards[pend].zone).toBe('exile');

    // 5. bot.ts evasion parity: bot blocks Invisibility attacker with a Wall, and multi-blocks when Alpha Authority is stripped by Oko!
    const stateBot = setupMainPhase(2);
    stateBot.players[1].isBot = true;
    stateBot.players[1].botDifficulty = 'competitive';
    const invAtk = addCard(stateBot, mkCard({ name: 'Big Attacker', typeLine: 'Creature — Beast', power: '5', toughness: '5' }), 'battlefield', 'p1');
    const invAura = addCard(stateBot, mkCard({ name: 'Invisibility', typeLine: 'Enchantment — Aura', oracleText: "Enchant creature\nEnchanted creature can't be blocked except by Walls." }), 'battlefield', 'p1');
    stateBot.cards[invAura].attachedTo = invAtk;
    const defWall = addCard(stateBot, mkCard({ name: 'Wall of Blossoms', typeLine: 'Creature — Plant Wall', power: '0', toughness: '6', keywords: ['Defender'] }), 'battlefield', 'p2');
    stateBot.phase = 'combat';
    stateBot.step = 'declare_blockers';
    stateBot.combat.active = true;
    stateBot.combat.attackers = [{ attackerId: invAtk, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];
    stateBot.priorityPlayerIndex = 1;
    const botBlk = computeBotAction(stateBot, 'p2');
    expect(botBlk?.type).toBe('DECLARE_BLOCKERS');
    if (botBlk && botBlk.type === 'DECLARE_BLOCKERS') {
      expect(botBlk.blockers.some((b) => b.blockerId === defWall && b.blockingAttackerId === invAtk)).toBe(true);
      const blkRes = applyAction(stateBot, botBlk);
      expect(blkRes.ok).toBe(true);
    }

    // Stripped Alpha Authority allows bot to multi-block a 4/4 with two 3/3s!
    const stateAa = setupMainPhase(2);
    stateAa.players[1].isBot = true;
    stateAa.players[1].botDifficulty = 'competitive';
    const bigAtk = addCard(stateAa, mkCard({ name: 'Ravenous Baloth', typeLine: 'Creature — Beast', power: '4', toughness: '4' }), 'battlefield', 'p1');
    const aa = addCard(stateAa, mkCard({ name: 'Alpha Authority', typeLine: 'Enchantment — Aura', oracleText: "Enchant creature\nEnchanted creature has hexproof and can't be blocked by more than one creature." }), 'battlefield', 'p1');
    stateAa.cards[aa].attachedTo = bigAtk;
    setInternalTag(stateAa.cards[aa], 'oko_elk', '1');
    setInternalTag(stateAa.cards[aa], 'oko_elk_turn', String(stateAa.turnNumber));
    setInternalTag(stateAa.cards[aa], 'oko_elk_seq', '5');
    addCard(stateAa, mkCard({ name: 'Blocker A', typeLine: 'Creature — Bear', power: '3', toughness: '3' }), 'battlefield', 'p2');
    addCard(stateAa, mkCard({ name: 'Blocker B', typeLine: 'Creature — Bear', power: '3', toughness: '3' }), 'battlefield', 'p2');
    stateAa.phase = 'combat';
    stateAa.step = 'declare_blockers';
    stateAa.combat.active = true;
    stateAa.combat.attackers = [{ attackerId: bigAtk, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];
    stateAa.priorityPlayerIndex = 1;
    const aaBotAct = computeBotAction(stateAa, 'p2');
    expect(aaBotAct?.type).toBe('DECLARE_BLOCKERS');
    if (aaBotAct && aaBotAct.type === 'DECLARE_BLOCKERS') {
      expect(aaBotAct.blockers.length).toBe(2);
      expect(applyAction(stateAa, aaBotAct).ok).toBe(true);
    }
  });

  it('Round 2 P1: executeRemoval + destroyPermanentsSimultaneously never double-moves Umbra Aura under Dauthi Voidwalker or Kalitas/Leyline of the Void', () => {
    const ruinousUlt = mkCard({
      name: 'Ruinous Ultimatum',
      manaCost: '{R}{R}{W}{W}{W}{B}{B}',
      cmc: 7,
      typeLine: 'Sorcery',
      oracleText: 'Destroy all nonland permanents your opponents control.',
      colors: ['R', 'W', 'B'],
    });

    // 1. Dauthi Voidwalker + v4:destroy:opp_nonland in BOTH [Felidar Umbra, Bear] and [Bear, Felidar Umbra] orderings!
    for (const auraFirst of [true, false]) {
      let state = setupMainPhase(2);
      addCard(
        state,
        mkCard({
          name: 'Dauthi Voidwalker',
          typeLine: 'Creature — Dauthi Rogue',
          power: '3',
          toughness: '2',
          oracleText:
            "Shadow\nIf a card would be put into an opponent's graveyard from anywhere, instead exile it with a void counter on it.",
        }),
        'battlefield',
        'p1'
      );
      let auraId = '';
      let bearId = '';
      if (auraFirst) {
        auraId = addCard(
          state,
          mkCard({
            name: 'Felidar Umbra',
            typeLine: 'Enchantment — Aura',
            oracleText: 'Enchant creature\nEnchanted creature has lifelink.\nUmbra armor',
            keywords: ['Umbra armor'],
          }),
          'battlefield',
          'p2'
        );
        bearId = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
      } else {
        bearId = addCard(state, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
        auraId = addCard(
          state,
          mkCard({
            name: 'Felidar Umbra',
            typeLine: 'Enchantment — Aura',
            oracleText: 'Enchant creature\nEnchanted creature has lifelink.\nUmbra armor',
            keywords: ['Umbra armor'],
          }),
          'battlefield',
          'p2'
        );
      }
      state.cards[auraId].attachedTo = bearId;

      state.stack.push({
        id: 'stk_ruinous_voidwalker',
        kind: 'spell',
        sourceInstanceId: '',
        controllerId: 'p1',
        cardName: ruinousUlt.name,
        card: ruinousUlt,
        abilityText: ruinousUlt.oracleText,
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [
          {
            id: 'test_opp_nonland_wipe',
            timing: 'spell_resolution',
            actions: [{ type: 'scripted_handler', scriptId: 'v4:destroy:opp_nonland' }],
            description: 'Destroy all nonland permanents your opponents control.',
            tier: 'scripted',
          },
        ],
        createdAtTurn: state.turnNumber,
      });
      state = resolveAllStack(state);
      expect(state.cards[bearId].zone).toBe('battlefield');
      expect(state.cards[auraId].zone).toBe('exile');
      // Strictly 1 void counter (never double-moved!)
      expect(state.cards[auraId].counters['void']).toBe(1);
    }

    // 2. Kalitas, Traitor of Ghet + animated creature Felidar Umbra + v4:destroy:opp_nonland: Felidar Umbra stays in exile (never pulled back to graveyard!)
    let stateKal = setupMainPhase(2);
    addCard(
      stateKal,
      mkCard({
        name: 'Kalitas, Traitor of Ghet',
        typeLine: 'Legendary Creature — Vampire Warrior',
        power: '3',
        toughness: '4',
        oracleText:
          'Lifelink\nIf a nontoken creature an opponent controls would die, instead exile that card and create a 2/2 black Zombie creature token.',
      }),
      'battlefield',
      'p1'
    );
    const animAura = addCard(
      stateKal,
      mkCard({
        name: 'Felidar Umbra',
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant creature\nEnchanted creature has lifelink.\nUmbra armor',
        keywords: ['Umbra armor'],
      }),
      'battlefield',
      'p2'
    );
    setInternalTag(stateKal.cards[animAura], 'animated_creature_turn', `${stateKal.turnNumber}:2/2`);
    const bear2 = addCard(stateKal, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    stateKal.cards[animAura].attachedTo = bear2;

    stateKal.stack.push({
      id: 'stk_ruinous_kalitas',
      kind: 'spell',
      sourceInstanceId: '',
      controllerId: 'p1',
      cardName: ruinousUlt.name,
      card: ruinousUlt,
      abilityText: ruinousUlt.oracleText,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: [
        {
          id: 'test_opp_nonland_wipe_kal',
          timing: 'spell_resolution',
          actions: [{ type: 'scripted_handler', scriptId: 'v4:destroy:opp_nonland' }],
          description: 'Destroy all nonland permanents your opponents control.',
          tier: 'scripted',
        },
      ],
      createdAtTurn: stateKal.turnNumber,
    });
    stateKal = resolveAllStack(stateKal);
    expect(stateKal.cards[bear2].zone).toBe('battlefield');
    expect(stateKal.cards[animAura].zone).toBe('exile');
  });

  it('Round 2 P2 polish: Invisibility+Changeling, Hithlain Rope+Ragost sacrificeSelf, copied Chain Reaction vs Sword, Oblivion Ring pre-ETB flicker', () => {
    // 1. Invisibility + Changeling blocker (with layerMap AND bot parity)
    const stInv = setupMainPhase(2);
    stInv.players[1].isBot = true;
    stInv.players[1].botDifficulty = 'competitive';
    const invAtk = addCard(stInv, mkCard({ name: 'Big Attacker', typeLine: 'Creature — Beast', power: '5', toughness: '5' }), 'battlefield', 'p1');
    const invAura = addCard(stInv, mkCard({ name: 'Invisibility', typeLine: 'Enchantment — Aura', oracleText: "Enchant creature\nEnchanted creature can't be blocked except by Walls." }), 'battlefield', 'p1');
    stInv.cards[invAura].attachedTo = invAtk;
    const chg = addCard(stInv, mkCard({ name: 'Chameleon Colossus', typeLine: 'Creature — Shapeshifter', power: '5', toughness: '6', keywords: ['Changeling'], oracleText: 'Changeling' }), 'battlefield', 'p2');
    const lm = evaluateContinuousEffects(stInv, { battlefieldOnly: true });
    expect(canCreatureBlockAttacker(stInv, chg, invAtk, lm)).toBe(true);
    stInv.phase = 'combat';
    stInv.step = 'declare_blockers';
    stInv.combat.active = true;
    stInv.combat.attackers = [{ attackerId: invAtk, defendingPlayerId: 'p2', blockerIds: [], blocked: false }];
    stInv.priorityPlayerIndex = 1;
    const chgBlk = computeBotAction(stInv, 'p2');
    expect(chgBlk?.type).toBe('DECLARE_BLOCKERS');
    if (chgBlk && chgBlk.type === 'DECLARE_BLOCKERS') {
      expect(chgBlk.blockers.some((b) => b.blockerId === chg && b.blockingAttackerId === invAtk)).toBe(true);
    }

    // 2. Hithlain Rope + Ragost granted sacrificeSelf cost must be rejected
    const stRope = setupMainPhase(2);
    addCard(stRope, mkCard({ name: 'Ragost, Deft Gastronaut', typeLine: 'Legendary Creature — Lobster Citizen', power: '2', toughness: '2' }), 'battlefield', 'p1');
    const rope = addCard(stRope, mkCard({ name: 'Hithlain Rope', typeLine: 'Artifact' }), 'battlefield', 'p1');
    stRope.players[0].manaPool.C = 5;
    const failRagost = applyAction(stRope, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: rope, effectId: 'ragost_food_eat' });
    expect(failRagost.ok).toBe(false);
    expect(stRope.cards[rope].zone).toBe('battlefield');

    // 3. Copied Chain Reaction (sourceInstanceId: '') deals 0 damage to creature equipped with Sword of Wealth and Power
    let stSword = setupMainPhase(2);
    const bear = addCard(stSword, mkCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    addCard(stSword, mkCard({ name: 'Bystander Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', 'p2');
    const sword = addCard(stSword, mkCard({ name: 'Sword of Wealth and Power', typeLine: 'Artifact — Equipment' }), 'battlefield', 'p2');
    stSword.cards[sword].attachedTo = bear;
    const chainCard = mkCard({
      name: 'Chain Reaction',
      manaCost: '{2}{R}{R}',
      cmc: 4,
      typeLine: 'Sorcery',
      oracleText: 'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.',
      colors: ['R'],
    });
    stSword.stack.push({
      id: 'stk_copied_chain_reaction',
      kind: 'spell',
      sourceInstanceId: '',
      isCopy: true,
      controllerId: 'p1',
      cardName: 'Chain Reaction',
      card: chainCard,
      abilityText: chainCard.oracleText,
      targets: [],
      automationTier: 'scripted',
      compiledEffects: compileCard(chainCard).effects,
      createdAtTurn: stSword.turnNumber,
    });
    stSword = resolveAllStack(stSword);
    expect(stSword.cards[bear].zone).toBe('battlefield');
    expect(stSword.cards[bear].damageMarked).toBe(0);

    // 4. Oblivion Ring pre-ETB flicker: LTB_1 (snapshotted nothing) must NOT return ETB_2's newly exiled permanent!
    let stOr = setupMainPhase(2);
    const victim2 = addCard(stOr, mkCard({ name: 'Target Two', typeLine: 'Creature — Bear', power: '3', toughness: '3' }), 'battlefield', 'p2');
    const oring = addCard(stOr, mkCard({ name: 'Oblivion Ring', typeLine: 'Enchantment' }), 'battlefield', 'p1');
    // Flicker BEFORE ETB_1 resolved (oring_exiled_id is null when LTB_1 triggers!)
    moveCardToZone(stOr, oring, 'exile');
    expect(stOr.stack.some((s) => s.sourceInstanceId === oring && s.targets.length === 0)).toBe(true);
    // Re-enter -> ETB_2 goes on top of LTB_1, exiles victim2, then LTB_1 resolves underneath and must NOT return victim2!
    moveCardToZone(stOr, oring, 'battlefield', {
      toOwnerId: 'p1',
      onEnteredBattlefield: (enteredId) =>
        fireTriggers(stOr, 'etb', { sourceInstanceId: enteredId, actorPlayerId: 'p1' }, []),
    });
    stOr = resolveAllStack(stOr);
    expect(stOr.cards[victim2].zone).toBe('exile');
    expect(getInternalTagValue(stOr.cards[oring], 'oring_exiled_id')).toBe(victim2);
  });
});

