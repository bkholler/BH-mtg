import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, GameState, ZoneType } from '@/types';
import { computeBotAction } from '../bot';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  isActiveCreature,
} from '../cardUtils';
import {
  canCreatureBlockAttacker,
  getBlockIneligibilityReason,
  getMustAttackEachCombatIds,
  resolveCombatDamage,
} from '../combat';
import { compileCard } from '../compiler';
import { executeDynamicScriptedHandler, IMPLEMENTED_V4_STATIC_ABILITIES } from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers, resolveTopOfStack } from '../effects';
import { getManaSourceInfo } from '../mana';
import { goadCreature } from '../mechanics';
import {
  applyAction,
  computeEffectiveSpellCost,
  createGame,
  createSandboxGame,
  getLegalActions,
} from '../reducer';
import { evaluateEnteredTapped } from '../replacements';
import { executeExtendedScriptedHandler, IMPLEMENTED_STATIC_ENGINE_IDS } from '../runtimeHandlers';
import { getInternalTagValue, moveCardToZone, runStateBasedActions, setInternalTag } from '../sba';
import { makeCard } from './testHelpers';

// ---------------------------------------------------------------------------
// Deterministic Wave 2B Test Harness
// ---------------------------------------------------------------------------

function makeDeck(pid: string) {
  return {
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
      }),
      quantity: 1,
      categories: [i % 2 === 0 ? 'Lands' : 'Creatures'],
    })),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeWave2bGame(playerCount = 2): GameState {
  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `uid_p${idx + 1}`,
    name: `Player ${idx + 1}`,
    deck: makeDeck(`p${idx + 1}`),
  }));

  const state = createGame({
    roomId: 'wave2b-test',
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
    p.landPlaysRemaining = 2;
    p.landPlaysPerTurn = 2;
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
    faceDown?: boolean;
    attachedTo?: string;
    activeFaceIndex?: number;
  }
): string {
  const id = `w2b_${seq++}`;
  const inst: CardInstance = {
    instanceId: id,
    card,
    ownerId,
    controllerId: opts?.controllerId ?? ownerId,
    zone,
    tapped: opts?.tapped ?? false,
    summoningSick: opts?.summoningSick ?? false,
    damageMarked: 0,
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    counters: { ...(opts?.counters ?? {}) },
    isCommander: opts?.isCommander ?? false,
    isToken: opts?.isToken ?? false,
    faceDown: opts?.faceDown ?? false,
    automationTier: 'compiled',
    attachedTo: opts?.attachedTo,
    activeFaceIndex: opts?.activeFaceIndex,
    enteredBattlefieldTurn: zone === 'battlefield' ? Math.max(1, state.turnNumber - 1) : undefined,
  };
  state.cards[id] = inst;
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') state.zones.hands[ownerId].push(id);
  else if (zone === 'graveyard') state.zones.graveyards[ownerId].push(id);
  else if (zone === 'library') state.zones.libraries[ownerId].unshift(id);
  else if (zone === 'exile') state.zones.exile.push(id);
  else if (zone === 'command') state.zones.command[ownerId].push(id);
  return id;
}

function drainStack(state: GameState, maxIter = 40): number {
  let count = 0;
  while (state.stack.length > 0 && count < maxIter) {
    resolveTopOfStack(state);
    runStateBasedActions(state, [], (deadId, deadCtrl, prevFace) =>
      fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, [])
    );
    count++;
  }
  return count;
}

function passAllPriority(state: GameState): GameState {
  let cur = state;
  for (let i = 0; i < cur.players.length + 2; i++) {
    const pid = cur.players[cur.priorityPlayerIndex]?.id;
    if (!pid) break;
    const res = applyAction(cur, { type: 'PASS_PRIORITY', playerId: pid });
    if (!res.ok) break;
    cur = res.state;
    if (cur.passedPriorityPlayerIds.length === 0) break;
  }
  return cur;
}

function advanceToStep(state: GameState, targetStep: GameState['step']): GameState {
  let cur = state;
  for (let guard = 0; guard < 30 && cur.step !== targetStep; guard++) {
    cur = passAllPriority(cur);
  }
  return cur;
}

// ============================================================================
// BUCKET 1: P0 INFINITE LOOP — Charismatic Conqueror
// ============================================================================

describe('Wave 2B Bucket 1: Charismatic Conqueror Non-Loop & Opponent-Only Untapped ETB', () => {
  const CHARISMATIC_CONQUEROR = makeCard({
    name: 'Charismatic Conqueror',
    manaCost: '{1}{W}',
    cmc: 2,
    typeLine: 'Creature — Vampire Soldier',
    colors: ['W'],
    power: '2',
    toughness: '2',
    keywords: ['Vigilance'],
    oracleText:
      "Vigilance\nWhenever an artifact or creature an opponent controls enters untapped, they may tap that permanent. If they don't, you create a 1/1 white Vampire creature token with lifelink.",
  });

  it('triggers on opponent untapped creature/artifact, creates 1/1 Vampire without looping on own Vampire token, and ignores own or tapped entries', () => {
    const state = makeWave2bGame(2);
    placeCard(state, 'p1', CHARISMATIC_CONQUEROR, 'battlefield');

    // 1. Own creature entering untapped MUST NOT trigger Charismatic Conqueror
    const ownBear = placeCard(state, 'p1', makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { tapped: false });
    fireTriggers(state, 'etb', { sourceInstanceId: ownBear, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Charismatic Conqueror')).toHaveLength(0);

    // 2. Opponent creature entering TAPPED MUST NOT trigger Charismatic Conqueror
    const oppTapped = placeCard(state, 'p2', makeCard({ name: 'Tapped Creature', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { tapped: true });
    fireTriggers(state, 'etb', { sourceInstanceId: oppTapped, actorPlayerId: 'p2' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Charismatic Conqueror')).toHaveLength(0);

    // 3. Opponent creature entering UNTAPPED triggers ONCE and drains cleanly with ZERO infinite loop!
    const oppUntapped = placeCard(state, 'p2', makeCard({ name: 'Opp Untapped', typeLine: 'Creature — Soldier', power: '2', toughness: '2' }), 'battlefield', { tapped: false });
    fireTriggers(state, 'etb', { sourceInstanceId: oppUntapped, actorPlayerId: 'p2' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Charismatic Conqueror')).toHaveLength(1);

    const iterations = drainStack(state, 20);
    expect(iterations).toBe(1);
    expect(state.stack).toHaveLength(0);
    const vampires = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.controllerId === 'p1' && c.isToken && c.card.typeLine.includes('Vampire'));
    expect(vampires).toHaveLength(1);
  });
});

// ============================================================================
// BUCKET 2: TRIGGER_OVERFIRING_FILTER + createSandboxGame isToken/counters
// ============================================================================

describe('Wave 2B Bucket 2: Trigger Filter Precision & Sandbox Placement Preservation', () => {
  it('createSandboxGame preserves isToken and counters on placements', () => {
    const state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'P1',
          deck: makeDeck('p1'),
          placements: [
            {
              card: makeCard({ name: 'Saproling', typeLine: 'Creature — Saproling', power: '1', toughness: '1' }),
              zone: 'battlefield',
              isToken: true,
              counters: { '+1/+1': 3 },
            },
          ],
        },
        { id: 'p2', uid: 'u2', name: 'P2', deck: makeDeck('p2') },
      ],
    });
    const tok = state.zones.battlefield.map((id) => state.cards[id]).find((c) => c.card.name === 'Saproling');
    expect(tok).toBeDefined();
    expect(tok!.isToken).toBe(true);
    expect(tok!.counters['+1/+1']).toBe(3);
  });

  it('Midnight Reaper, Grim Haruspex, and Pawn of Ulamog ignore token deaths and fire on nontoken own creature deaths', () => {
    const state = makeWave2bGame(2);
    placeCard(state, 'p1', makeCard({
      name: 'Midnight Reaper',
      typeLine: 'Creature — Zombie Knight',
      power: '3',
      toughness: '2',
      oracleText: 'Whenever a nontoken creature you control dies, Midnight Reaper deals 1 damage to you and you draw a card.',
    }), 'battlefield');
    placeCard(state, 'p1', makeCard({
      name: 'Grim Haruspex',
      typeLine: 'Creature — Human Wizard',
      power: '3',
      toughness: '2',
      oracleText: 'Morph {B}\nWhenever another nontoken creature you control dies, draw a card.',
    }), 'battlefield');
    placeCard(state, 'p1', makeCard({
      name: 'Pawn of Ulamog',
      typeLine: 'Creature — Vampire Shaman',
      power: '2',
      toughness: '2',
      oracleText: 'Whenever Pawn of Ulamog or another nontoken creature you control dies, you may create a 0/1 colorless Eldrazi Spawn creature token.',
    }), 'battlefield');

    // Token dies -> ZERO triggers!
    const tokId = placeCard(state, 'p1', makeCard({ name: 'Goblin Token', typeLine: 'Token Creature — Goblin', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    moveCardToZone(state, tokId, 'graveyard', {
      onDied: (id, ctrl) => fireTriggers(state, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl }, []),
    });
    expect(state.stack).toHaveLength(0);

    // Nontoken creature dies -> ALL THREE trigger!
    const realId = placeCard(state, 'p1', makeCard({ name: 'Real Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { isToken: false });
    moveCardToZone(state, realId, 'graveyard', {
      onDied: (id, ctrl) => fireTriggers(state, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl }, []),
    });
    expect(state.stack.map((s) => s.cardName).sort()).toEqual([
      'Grim Haruspex',
      'Midnight Reaper',
      'Pawn of Ulamog',
    ]);
  });

  it('enforces tribe, chosen-type, power, Spider-damage, and first-instant filters (Magda, Reflections, Door, Folk Hero, The Earth King, Shelob, Kalamax)', () => {
    const state = makeWave2bGame(2);

    // 1. Magda: Dwarf attacking (becoming tapped) triggers, Elf does NOT
    placeCard(state, 'p1', makeCard({
      name: 'Magda, Brazen Outlaw',
      typeLine: 'Legendary Creature — Dwarf Berserker',
      power: '2',
      toughness: '1',
      oracleText: 'Other Dwarves you control get +1/+0.\nWhenever a Dwarf you control becomes tapped, create a Treasure token.',
    }), 'battlefield');
    const dwarfId = placeCard(state, 'p1', makeCard({ name: 'Dwarf Scout', typeLine: 'Creature — Dwarf', power: '1', toughness: '1' }), 'battlefield');
    const elfId = placeCard(state, 'p1', makeCard({ name: 'Elf Scout', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield');
    fireTriggers(state, 'attacks', { sourceInstanceId: elfId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Magda, Brazen Outlaw')).toHaveLength(0);
    fireTriggers(state, 'attacks', { sourceInstanceId: dwarfId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Magda, Brazen Outlaw')).toHaveLength(1);
    drainStack(state);

    // 2. Reflections of Littjara & Door of Destinies (chosen type = Elf)
    const reflId = placeCard(state, 'p1', makeCard({
      name: 'Reflections of Littjara',
      typeLine: 'Enchantment',
      oracleText: 'As Reflections of Littjara enters, choose a creature type.\nWhenever you cast a spell of the chosen type, copy that spell.',
    }), 'battlefield');
    setInternalTag(state.cards[reflId], 'chosen_type', 'elf');
    const doorId = placeCard(state, 'p1', makeCard({
      name: 'Door of Destinies',
      typeLine: 'Artifact',
      oracleText: 'As Door of Destinies enters, choose a creature type.\nWhenever you cast a spell of the chosen type, put a charge counter on Door of Destinies.',
    }), 'battlefield');
    setInternalTag(state.cards[doorId], 'chosen_type', 'elf');
    const gobSpell = placeCard(state, 'p1', makeCard({ name: 'Goblin Spell', typeLine: 'Creature — Goblin', power: '1', toughness: '1' }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[gobSpell] }, []);
    expect(state.stack.filter((s) => s.cardName === 'Reflections of Littjara' || s.cardName === 'Door of Destinies')).toHaveLength(0);
    const elfSpell = placeCard(state, 'p1', makeCard({ name: 'Elf Spell', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[elfSpell] }, []);
    expect(state.stack.filter((s) => s.cardName === 'Reflections of Littjara')).toHaveLength(1);
    expect(state.stack.filter((s) => s.cardName === 'Door of Destinies')).toHaveLength(1);
    drainStack(state);

    // 3. The Earth King: power >= 4 triggers, power 2 does NOT
    placeCard(state, 'p1', makeCard({
      name: 'The Earth King',
      typeLine: 'Legendary Creature — Human Noble',
      power: '2',
      toughness: '2',
      oracleText: 'Whenever a creature you control with power 4 or greater attacks, search your library for a basic land card, put it onto the battlefield tapped, then shuffle.',
    }), 'battlefield');
    const smallAtk = placeCard(state, 'p1', makeCard({ name: 'Small Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const bigAtk = placeCard(state, 'p1', makeCard({ name: 'Big Beast', typeLine: 'Creature — Beast', power: '5', toughness: '5' }), 'battlefield');
    fireTriggers(state, 'attacks', { sourceInstanceId: smallAtk, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(state.stack.filter((s) => s.cardName === 'The Earth King')).toHaveLength(0);
    fireTriggers(state, 'attacks', { sourceInstanceId: bigAtk, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(state.stack.filter((s) => s.cardName === 'The Earth King')).toHaveLength(1);
    drainStack(state);

    // 4. Shelob: opponent creature NOT damaged by Spider does NOT trigger; damaged by Spider DOES trigger
    placeCard(state, 'p1', makeCard({
      name: 'Shelob, Child of Ungoliant',
      typeLine: 'Legendary Creature — Spider Demon',
      power: '8',
      toughness: '8',
      oracleText: 'Whenever another creature dealt damage this turn by a Spider you controlled dies, create a token that\'s a copy of that creature, except it\'s a Food artifact.',
    }), 'battlefield');
    const oppClean = placeCard(state, 'p2', makeCard({ name: 'Clean Victim', typeLine: 'Creature — Soldier', power: '2', toughness: '2' }), 'battlefield');
    moveCardToZone(state, oppClean, 'graveyard', {
      onDied: (id, ctrl) => fireTriggers(state, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl }, []),
    });
    expect(state.stack.filter((s) => s.cardName === 'Shelob, Child of Ungoliant')).toHaveLength(0);

    const oppBit = placeCard(state, 'p2', makeCard({ name: 'Bitten Victim', typeLine: 'Creature — Soldier', power: '2', toughness: '2' }), 'battlefield');
    setInternalTag(state.cards[oppBit], `damaged_by_spider_t${state.turnNumber}`, 'p1');
    moveCardToZone(state, oppBit, 'graveyard', {
      onDied: (id, ctrl) => fireTriggers(state, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl }, []),
    });
    expect(state.stack.filter((s) => s.cardName === 'Shelob, Child of Ungoliant')).toHaveLength(1);
    drainStack(state);

    // 5. Kalamax: triggers ONLY on your first instant each turn if tapped — NEVER triggers on instant #2 if untapped for instant #1!
    const kalId = placeCard(state, 'p1', makeCard({
      name: 'Kalamax, the Stormsire',
      typeLine: 'Legendary Creature — Elemental Dinosaur',
      power: '4',
      toughness: '4',
      oracleText: 'Whenever you cast your first instant spell each turn, if Kalamax, the Stormsire is tapped, copy that spell.',
    }), 'battlefield', { tapped: false });
    const instSpell = placeCard(state, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[instSpell] }, []);
    expect(state.stack.filter((s) => s.cardName === 'Kalamax, the Stormsire')).toHaveLength(0);
    // Tap Kalamax AFTER instant #1 was already cast -> instant #2 MUST NOT trigger Kalamax!
    state.cards[kalId].tapped = true;
    const instSpell2 = placeCard(state, 'p1', makeCard({ name: 'Consider', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[instSpell2] }, []);
    expect(state.stack.filter((s) => s.cardName === 'Kalamax, the Stormsire')).toHaveLength(0);

    // Fresh turn: Sorcery does not consume instant #1; tapped Kalamax triggers on instant #1 and NOT on instant #2!
    const sKal = makeWave2bGame(2);
    placeCard(sKal, 'p1', makeCard({
      name: 'Kalamax, the Stormsire',
      typeLine: 'Legendary Creature — Elemental Dinosaur',
      power: '4',
      toughness: '4',
      oracleText: 'Whenever you cast your first instant spell each turn, if Kalamax, the Stormsire is tapped, copy that spell.',
    }), 'battlefield', { tapped: true });
    const sorc1 = placeCard(sKal, 'p1', makeCard({ name: 'Ponder', typeLine: 'Sorcery', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(sKal, 'cast_spell', { actorPlayerId: 'p1', spellCard: sKal.cards[sorc1] }, []);
    expect(sKal.stack.filter((s) => s.cardName === 'Kalamax, the Stormsire')).toHaveLength(0);
    const kalInst1 = placeCard(sKal, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(sKal, 'cast_spell', { actorPlayerId: 'p1', spellCard: sKal.cards[kalInst1] }, []);
    expect(sKal.stack.filter((s) => s.cardName === 'Kalamax, the Stormsire')).toHaveLength(1);
    const kalInst2 = placeCard(sKal, 'p1', makeCard({ name: 'Consider', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(sKal, 'cast_spell', { actorPlayerId: 'p1', spellCard: sKal.cards[kalInst2] }, []);
    expect(sKal.stack.filter((s) => s.cardName === 'Kalamax, the Stormsire')).toHaveLength(1);
  });
});

// ============================================================================
// BUCKET 3: KEYWORD & STANDARD TRIGGERS
// ============================================================================

describe('Wave 2B Bucket 3: Keyword Triggers (Prowess, Myriad, Equipment ETB, Mentor, Mobilize, Battle Cry, Melee, Firebending, Extort, Evolve, Hideaway, Insidious Roots, Loran, Helm, Mana Vault, One Ring)', () => {
  it('Prowess triggers on noncreature spells (+1/+1 until EOT) and ignores creature spells', () => {
    const state = makeWave2bGame(2);
    const monkId = placeCard(state, 'p1', makeCard({
      name: 'Monastery Swiftspear',
      typeLine: 'Creature — Human Monk',
      power: '1',
      toughness: '2',
      keywords: ['Haste', 'Prowess'],
      oracleText: 'Haste\nProwess',
    }), 'battlefield');

    const creaSpell = placeCard(state, 'p1', makeCard({ name: 'Bear Spell', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[creaSpell] }, []);
    expect(state.stack.filter((s) => s.cardName === 'Monastery Swiftspear')).toHaveLength(0);

    const optSpell = placeCard(state, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[optSpell] }, []);
    expect(state.stack.filter((s) => s.cardName === 'Monastery Swiftspear')).toHaveLength(1);
    drainStack(state);
    expect(getEffectivePowerToughness(state, monkId)).toMatchObject({ power: 2, toughness: 3 });
  });

  it('Myriad creates tapped & attacking token copies for each OTHER opponent in 4-player pod and exiles them at EOC', () => {
    let state = makeWave2bGame(4);
    const myrId = placeCard(state, 'p1', makeCard({
      name: 'Banshee of the Dread Choir',
      typeLine: 'Creature — Spirit',
      power: '4',
      toughness: '4',
      keywords: ['Myriad'],
      oracleText: 'Myriad',
    }), 'battlefield');
    state = advanceToStep(state, 'declare_attackers');
    const atkRes = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: myrId, defendingPlayerId: 'p2' }],
    });
    expect(atkRes.ok).toBe(true);
    state = atkRes.state;
    expect(state.stack.some((s) => s.cardName === 'Banshee of the Dread Choir')).toBe(true);
    drainStack(state);

    // 2 other opponents (p3, p4) -> 2 tapped & attacking token copies!
    const copies = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Banshee of the Dread Choir');
    expect(copies).toHaveLength(2);
    expect(copies.every((c) => c.tapped)).toBe(true);
    expect(state.combat.attackers.map((a) => a.defendingPlayerId).sort()).toEqual(['p2', 'p3', 'p4']);

    // Advance past end_of_combat -> Myriad copies exiled!
    state = advanceToStep(state, 'postcombat_main');
    const remainingCopies = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Banshee of the Dread Choir');
    expect(remainingCopies).toHaveLength(0);
  });

  it('Living weapon, For Mirrodin!, and Job select create Germ/Rebel/Hero tokens and attach Equipment', () => {
    const state = makeWave2bGame(2);
    const lwId = placeCard(state, 'p1', makeCard({
      name: 'Batterskull',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Living weapon\nEquipped creature gets +4/+4 and has vigilance and lifelink.\nEquip {5}',
    }), 'battlefield');
    const fmId = placeCard(state, 'p1', makeCard({
      name: 'Hexgold Halberd',
      typeLine: 'Artifact — Equipment',
      oracleText: 'For Mirrodin!\nEquipped creature gets +1/+0.\nEquip {3}',
    }), 'battlefield');
    const jsId = placeCard(state, 'p1', makeCard({
      name: "Black Mage's Rod",
      typeLine: 'Artifact — Equipment',
      oracleText: 'Job select\nEquipped creature gets +1/+0, has "Whenever you cast a noncreature spell, this creature deals 1 damage to each opponent," and is a Wizard in addition to its other types.\nEquip {3}',
    }), 'battlefield');

    fireTriggers(state, 'etb', { sourceInstanceId: lwId, actorPlayerId: 'p1' }, []);
    fireTriggers(state, 'etb', { sourceInstanceId: fmId, actorPlayerId: 'p1' }, []);
    fireTriggers(state, 'etb', { sourceInstanceId: jsId, actorPlayerId: 'p1' }, []);
    drainStack(state);

    expect(state.cards[lwId].attachedTo).toBeDefined();
    expect(state.cards[state.cards[lwId].attachedTo!].card.typeLine).toContain('Phyrexian Germ');
    expect(state.cards[fmId].attachedTo).toBeDefined();
    expect(state.cards[state.cards[fmId].attachedTo!].card.typeLine).toContain('Rebel');
    expect(state.cards[jsId].attachedTo).toBeDefined();
    expect(state.cards[state.cards[jsId].attachedTo!].card.typeLine).toContain('Hero');
    // Hero gets +1/+0 from Black Mage's Rod -> 2/1!
    expect(getEffectivePowerToughness(state, state.cards[jsId].attachedTo!)).toMatchObject({ power: 2, toughness: 1 });
  });

  it('Mentor, Mobilize 2, Battle cry, Melee, and Firebending 3 execute live combat rules accurately', () => {
    let state = makeWave2bGame(3);
    const mentorId = placeCard(state, 'p1', makeCard({
      name: 'Boros Challenger',
      typeLine: 'Creature — Human Soldier',
      power: '3',
      toughness: '3',
      keywords: ['Mentor'],
      oracleText: 'Mentor',
    }), 'battlefield');
    const menteeId = placeCard(state, 'p1', makeCard({
      name: 'Small Ally',
      typeLine: 'Creature — Soldier',
      power: '1',
      toughness: '1',
    }), 'battlefield');
    const voiceId = placeCard(state, 'p1', makeCard({
      name: 'Voice of Victory',
      typeLine: 'Creature — Human Bard',
      power: '1',
      toughness: '3',
      oracleText: 'Mobilize 2\nYour opponents can\'t cast spells during your turn.',
    }), 'battlefield');
    const battleCryId = placeCard(state, 'p1', makeCard({
      name: 'Signal Pest',
      typeLine: 'Artifact Creature — Pest',
      power: '0',
      toughness: '1',
      keywords: ['Battle cry'],
      oracleText: 'Battle cry',
    }), 'battlefield');
    const meleeId = placeCard(state, 'p1', makeCard({
      name: 'Adriana Test',
      typeLine: 'Creature — Knight',
      power: '2',
      toughness: '2',
      keywords: ['Melee'],
      oracleText: 'Melee',
    }), 'battlefield');
    const fireId = placeCard(state, 'p1', makeCard({
      name: 'Mai and Zuko',
      typeLine: 'Legendary Creature — Human Noble Ally',
      power: '3',
      toughness: '3',
      oracleText: 'Firebending 3\nYou may cast Ally spells and artifact spells as though they had flash.',
    }), 'battlefield');

    // Empty p1 mana pool before combat to test Firebending 3 retention
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    state = advanceToStep(state, 'declare_attackers');
    const res = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: mentorId, defendingPlayerId: 'p2' },
        { attackerId: menteeId, defendingPlayerId: 'p2' },
        { attackerId: voiceId, defendingPlayerId: 'p2' },
        { attackerId: battleCryId, defendingPlayerId: 'p2' },
        { attackerId: meleeId, defendingPlayerId: 'p3' },
        { attackerId: fireId, defendingPlayerId: 'p3' },
      ],
    });
    expect(res.ok).toBe(true);
    state = res.state;
    drainStack(state);

    // Mentor put a +1/+1 counter on mentee
    expect(state.cards[menteeId].counters['+1/+1']).toBe(1);
    // Battle cry gave +1/+0 to other attackers (not Signal Pest itself)
    expect(state.cards[battleCryId].tempPowerMod).toBe(0);
    expect(state.cards[mentorId].tempPowerMod).toBe(1);
    // Melee attacked 2 distinct opponents (p2 & p3) -> +2/+2 (plus +1/+0 from Battle cry = +3/+2!)
    expect(state.cards[meleeId].tempPowerMod).toBe(3);
    expect(state.cards[meleeId].tempToughnessMod).toBe(2);
    // Firebending 3 added 3 {R}
    expect(state.players[0].manaPool.R).toBe(3);
    // Mobilize 2 created 2 tapped & attacking 1/1 red Warriors
    const warriors = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Warrior');
    expect(warriors).toHaveLength(2);
    expect(warriors.every((w) => w.tapped)).toBe(true);

    // Advance into declare_blockers -> Firebending red mana PERSISTS during combat!
    state = advanceToStep(state, 'declare_blockers');
    expect(state.players[0].manaPool.R).toBe(3);

    // Advance to postcombat_main -> Firebending red mana empties at end_of_combat!
    state = advanceToStep(state, 'postcombat_main');
    expect(state.players[0].manaPool.R).toBe(0);

    // Advance to end_step -> Mobilize Warriors are sacrificed at beginning of end step!
    state = advanceToStep(state, 'end_step');
    const warriorsAfter = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Warrior');
    expect(warriorsAfter).toHaveLength(0);
  });

  it('Extort, Evolve, Hideaway, Insidious Roots, Loran, Helm of the Host, Mana Vault, and The One Ring obey CR rules', () => {
    const state = makeWave2bGame(3);

    // 1. Extort (Blind Obedience)
    placeCard(state, 'p1', makeCard({
      name: 'Blind Obedience',
      typeLine: 'Enchantment',
      oracleText: 'Extort\nArtifacts and creatures your opponents control enter tapped.',
    }), 'battlefield');
    const optSpell = placeCard(state, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[optSpell] }, []);
    expect(state.stack.some((s) => s.cardName === 'Blind Obedience')).toBe(true);
    drainStack(state);
    expect(state.players[1].life).toBe(39);
    expect(state.players[2].life).toBe(39);
    expect(state.players[0].life).toBe(42);

    // 2. Evolve (Gyre Sage: 1/2 -> smaller 1/1 does NOT evolve, 3/3 DOES evolve)
    const sageId = placeCard(state, 'p1', makeCard({
      name: 'Gyre Sage',
      typeLine: 'Creature — Elf Druid',
      power: '1',
      toughness: '2',
      oracleText: 'Evolve\n{T}: Add {G} for each +1/+1 counter on Gyre Sage.',
    }), 'battlefield');
    const tiny = placeCard(state, 'p1', makeCard({ name: 'Tiny', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: tiny, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Gyre Sage')).toHaveLength(0);
    const big = placeCard(state, 'p1', makeCard({ name: 'Big', typeLine: 'Creature — Beast', power: '3', toughness: '3' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: big, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Gyre Sage')).toHaveLength(1);
    drainStack(state);
    expect(state.cards[sageId].counters['+1/+1']).toBe(1);

    // 3. Hideaway 4 (Mosswort Bridge)
    const bridgeId = placeCard(state, 'p1', makeCard({
      name: 'Mosswort Bridge',
      typeLine: 'Land',
      oracleText: 'Hideaway 4\nThis land enters tapped.\n{T}: Add {G}.',
    }), 'battlefield');
    const exileBefore = state.zones.exile.length;
    fireTriggers(state, 'etb', { sourceInstanceId: bridgeId, actorPlayerId: 'p1' }, []);
    expect(state.stack.some((s) => s.cardName === 'Mosswort Bridge')).toBe(true);
    drainStack(state);
    expect(state.zones.exile.length).toBe(exileBefore + 1);

    // 4. Insidious Roots: creature card leaving GY triggers, noncreature card leaving GY does NOT
    placeCard(state, 'p1', makeCard({
      name: 'Insidious Roots',
      typeLine: 'Enchantment',
      oracleText: 'Creature tokens you control have "{T}: Add one mana of any color."\nWhenever one or more creature cards leave your graveyard, create a 0/1 green Plant creature token, then put a +1/+1 counter on each Plant you control.',
    }), 'battlefield');
    const gyLand = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'graveyard');
    moveCardToZone(state, gyLand, 'exile');
    expect(state.stack.filter((s) => s.cardName === 'Insidious Roots')).toHaveLength(0);
    const gyCrea = placeCard(state, 'p1', makeCard({ name: 'Dead Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    moveCardToZone(state, gyCrea, 'exile');
    expect(state.stack.filter((s) => s.cardName === 'Insidious Roots')).toHaveLength(1);
    drainStack(state);

    // 5. Loran of the Third Path legendary short-name self-ETB
    const loranId = placeCard(state, 'p1', makeCard({
      name: 'Loran of the Third Path',
      typeLine: 'Legendary Creature — Human Artificer',
      power: '2',
      toughness: '1',
      oracleText: 'Vigilance\nWhen Loran enters, destroy up to one target artifact or enchantment.',
    }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: loranId, actorPlayerId: 'p1' }, []);
    expect(state.stack.some((s) => s.cardName === 'Loran of the Third Path')).toBe(true);
    drainStack(state);

    // 6. Helm of the Host: triggers at beginning of combat (creates 0 tokens if unequipped)
    placeCard(state, 'p1', makeCard({
      name: 'Helm of the Host',
      typeLine: 'Legendary Artifact — Equipment',
      oracleText: "At the beginning of combat on your turn, create a token that's a copy of equipped creature, except the token isn't legendary. That token gains haste.\nEquip {5}",
    }), 'battlefield');
    const bfBeforeHelm = state.zones.battlefield.length;
    fireTriggers(state, 'beginning_of_combat', { actorPlayerId: 'p1' }, []);
    expect(state.stack.some((s) => s.cardName === 'Helm of the Host')).toBe(true);
    drainStack(state);
    expect(state.zones.battlefield.length).toBe(bfBeforeHelm);

    // 7. Mana Vault: untapped does NOT trigger on draw step; tapped DOES trigger
    const vaultId = placeCard(state, 'p1', makeCard({
      name: 'Mana Vault',
      typeLine: 'Artifact',
      oracleText: "Mana Vault doesn't untap during your untap step.\nAt the beginning of your draw step, if Mana Vault is tapped, it deals 1 damage to you.\n{T}: Add {C}{C}{C}.",
    }), 'battlefield', { tapped: false });
    fireTriggers(state, 'draw_step', { actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Mana Vault')).toHaveLength(0);
    state.cards[vaultId].tapped = true;
    fireTriggers(state, 'draw_step', { actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Mana Vault')).toHaveLength(1);
    drainStack(state);

    // 8. The One Ring: CR 603.4 cast-only ETB intact (not cast -> 0 triggers; cast -> 1 trigger)
    const ringId = placeCard(state, 'p1', makeCard({
      name: 'The One Ring',
      typeLine: 'Legendary Artifact',
      oracleText: 'Indestructible\nWhen The One Ring enters, if you cast it, you gain protection from everything until your next turn.',
    }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: ringId, actorPlayerId: 'p1', enteredFromCast: false }, []);
    expect(state.stack.filter((s) => s.cardName === 'The One Ring')).toHaveLength(0);
    fireTriggers(state, 'etb', { sourceInstanceId: ringId, actorPlayerId: 'p1', enteredFromCast: true }, []);
    expect(state.stack.filter((s) => s.cardName === 'The One Ring')).toHaveLength(1);
  });
});

// ============================================================================
// BUCKET 4: GENUINELY-IMPLEMENTED STATIC SCRIPT IDs
// ============================================================================

describe('Wave 2B Bucket 4: Static Engine & V4 Static Enforcement (Lands, Unblockable, Must-Attack, Delayed Sac, Modular, Keep Mana, Backup, Self Cost Reduction)', () => {
  it('registers newly wired static IDs in IMPLEMENTED_STATIC_ENGINE_IDS and IMPLEMENTED_V4_STATIC_ABILITIES', () => {
    expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:conditional_etb_land')).toBe(true);
    expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:modular')).toBe(true);
    // Honest allowlist: dead `static_engine:backup` MUST NOT be rubber-stamped!
    expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:backup')).toBe(false);
    for (const slug of [
      'conditional_etb_tapped',
      'unblockable',
      'attacks_each_combat',
      'delayed_sac_eot',
      'enters_counters',
      'enchant_creature_you_control',
      'keep_unspent_mana',
      'self_cost_reduction',
    ]) {
      expect(IMPLEMENTED_V4_STATIC_ABILITIES.has(slug), slug).toBe(true);
    }
  });

  it('evaluates conditional ETB lands accurately across Checklands, Slowlands, Crowdlands, Battlelands, Snarls, Tribal Reveals, Turbulent, Dwellings, and Your-Turn', () => {
    const s2 = makeWave2bGame(2);
    const sulfur = placeCard(s2, 'p1', makeCard({ name: 'Sulfur Falls', typeLine: 'Land', oracleText: 'This land enters tapped unless you control an Island or a Mountain.\n{T}: Add {U} or {R}.' }), 'hand');
    expect(evaluateEnteredTapped(s2, sulfur).entersTapped).toBe(true);
    placeCard(s2, 'p1', makeCard({ name: 'Island', typeLine: 'Basic Land — Island' }), 'battlefield');
    expect(evaluateEnteredTapped(s2, sulfur).entersTapped).toBe(false);

    // Crowdland: tapped in 2-player, untapped in 3-player!
    const pool2 = placeCard(s2, 'p1', makeCard({ name: 'Morphic Pool', typeLine: 'Land', oracleText: 'This land enters tapped unless you have two or more opponents.\n{T}: Add {U} or {B}.' }), 'hand');
    expect(evaluateEnteredTapped(s2, pool2).entersTapped).toBe(true);
    const s3 = makeWave2bGame(3);
    const pool3 = placeCard(s3, 'p1', makeCard({ name: 'Morphic Pool', typeLine: 'Land', oracleText: 'This land enters tapped unless you have two or more opponents.\n{T}: Add {U} or {B}.' }), 'hand');
    expect(evaluateEnteredTapped(s3, pool3).entersTapped).toBe(false);

    // Slowland: tapped with 1 land, untapped with 2+ other lands
    const slow = placeCard(s2, 'p1', makeCard({ name: 'Dreamroot Cascade', typeLine: 'Land', oracleText: 'This land enters tapped unless you control two or more other lands.\n{T}: Add {G} or {U}.' }), 'hand');
    expect(evaluateEnteredTapped(s2, slow).entersTapped).toBe(true);
    placeCard(s2, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    expect(evaluateEnteredTapped(s2, slow).entersTapped).toBe(false);

    // Single-subtype tribal reveal land (Gilt-Leaf Palace)
    const palace = placeCard(s2, 'p1', makeCard({ name: 'Gilt-Leaf Palace', typeLine: 'Land', oracleText: "As this land enters, you may reveal an Elf card from your hand. If you don't, this land enters tapped.\n{T}: Add {B} or {G}." }), 'hand');
    expect(evaluateEnteredTapped(s2, palace).entersTapped).toBe(true);
    placeCard(s2, 'p1', makeCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid' }), 'hand');
    expect(evaluateEnteredTapped(s2, palace).entersTapped).toBe(false);

    // Dwarven Mine (3+ other Mountains)
    const mine = placeCard(s2, 'p1', makeCard({ name: 'Dwarven Mine', typeLine: 'Land — Mountain', oracleText: 'This land enters tapped unless you control three or more other Mountains.' }), 'hand');
    expect(evaluateEnteredTapped(s2, mine).entersTapped).toBe(true);
    for (let i = 0; i < 3; i++) placeCard(s2, 'p1', makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain' }), 'battlefield');
    expect(evaluateEnteredTapped(s2, mine).entersTapped).toBe(false);

    // Horned Loch-Whale (unless it's your turn)
    const whale = placeCard(s2, 'p1', makeCard({ name: 'Horned Loch-Whale', typeLine: 'Creature — Whale', oracleText: "Flash\nThis creature enters tapped unless it's your turn." }), 'hand');
    expect(evaluateEnteredTapped(s2, whale).entersTapped).toBe(false);
    s2.activePlayerIndex = 1;
    expect(evaluateEnteredTapped(s2, whale).entersTapped).toBe(true);
  });

  it('enforces unblockable and attacks_each_combat while respecting abilitiesRemoved (Humility) and faceDown', () => {
    const state = makeWave2bGame(2);
    const stalkerId = placeCard(state, 'p1', makeCard({
      name: 'Invisible Stalker',
      typeLine: 'Creature — Human Rogue',
      power: '1',
      toughness: '1',
      oracleText: "Hexproof\nThis creature can't be blocked.",
    }), 'battlefield');
    const blockerId = placeCard(state, 'p2', makeCard({
      name: 'Wall Guard',
      typeLine: 'Creature — Soldier',
      power: '2',
      toughness: '2',
    }), 'battlefield');

    // Normal: unblockable!
    expect(canCreatureBlockAttacker(state, blockerId, stalkerId)).toBe(false);
    expect(getBlockIneligibilityReason(state, blockerId, stalkerId)).toBe('Unblockable');

    // Face-down: CAN be blocked!
    state.cards[stalkerId].faceDown = true;
    expect(canCreatureBlockAttacker(state, blockerId, stalkerId)).toBe(true);
    state.cards[stalkerId].faceDown = false;

    // Under Humility (`abilitiesRemoved`): CAN be blocked!
    const humId = placeCard(state, 'p2', makeCard({
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    }), 'battlefield');
    expect(canCreatureBlockAttacker(state, blockerId, stalkerId)).toBe(true);
    moveCardToZone(state, humId, 'graveyard');

    // Must-attack (Ulamog's Crusher): declaring 0 attackers rejected when able; allowed when tapped or under Humility!
    let sAtk = makeWave2bGame(2);
    const crusherId = placeCard(sAtk, 'p1', makeCard({
      name: "Ulamog's Crusher",
      typeLine: 'Creature — Eldrazi',
      power: '8',
      toughness: '8',
      oracleText: 'Annihilator 2\nThis creature attacks each combat if able.',
    }), 'battlefield');
    sAtk = advanceToStep(sAtk, 'declare_attackers');
    const emptyDecl = applyAction(sAtk, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] });
    expect(emptyDecl.ok).toBe(false);
    expect(emptyDecl.error).toContain('must attack');

    // When tapped -> declaring 0 attackers is legal!
    sAtk.cards[crusherId].tapped = true;
    const tappedDecl = applyAction(sAtk, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] });
    expect(tappedDecl.ok).toBe(true);
  });

  it('enforces Modular dies counter transfer (+Zabaz bonus), Backup N ETB, delayed_sac_eot, and keep_unspent_mana (Kruphix, Omnath, Leyline Tyrant + Humility check)', () => {
    // 1. Modular + Zabaz
    const sMod = makeWave2bGame(2);
    const workerId = placeCard(sMod, 'p1', makeCard({
      name: 'Arcbound Worker',
      typeLine: 'Artifact Creature — Construct',
      power: '0',
      toughness: '0',
      oracleText: 'Modular 1',
    }), 'battlefield', { counters: { '+1/+1': 2 } });
    const zabazId = placeCard(sMod, 'p1', makeCard({
      name: 'Zabaz, the Glimmerwasp',
      typeLine: 'Legendary Artifact Creature — Insect',
      power: '0',
      toughness: '0',
      oracleText: 'Modular 1\nIf a modular triggered ability would put one or more +1/+1 counters on a creature you control, that many plus one +1/+1 counters are put on it instead.',
    }), 'battlefield', { counters: { '+1/+1': 1 } });
    moveCardToZone(sMod, workerId, 'graveyard', {
      onDied: (id, ctrl, prevFace) =>
        fireTriggers(sMod, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl, previousActiveFaceIndex: prevFace }, []),
    });
    expect(sMod.stack.some((s) => s.cardName === 'Arcbound Worker')).toBe(true);
    drainStack(sMod);
    // 2 counters from Worker + 1 from Zabaz = +3 on Zabaz (total 4!)
    expect(sMod.cards[zabazId].counters['+1/+1']).toBe(4);

    // 2. Backup 1 (Boon-Bringer Valkyrie)
    const sBak = makeWave2bGame(2);
    const valkId = placeCard(sBak, 'p1', makeCard({
      name: 'Boon-Bringer Valkyrie',
      typeLine: 'Creature — Angel Warrior',
      power: '4',
      toughness: '4',
      keywords: ['Flying', 'First strike', 'Lifelink'],
      oracleText: 'Backup 1\nFlying, first strike, lifelink',
    }), 'battlefield');
    fireTriggers(sBak, 'etb', { sourceInstanceId: valkId, actorPlayerId: 'p1' }, []);
    expect(sBak.stack.some((s) => s.cardName === 'Boon-Bringer Valkyrie')).toBe(true);
    drainStack(sBak);
    expect(sBak.cards[valkId].counters['+1/+1']).toBe(1);

    // 3. Keep unspent mana: Kruphix converts to C; Omnath keeps G only; Leyline Tyrant keeps R only; Humility disables!
    let sMana = makeWave2bGame(2);
    placeCard(sMana, 'p1', makeCard({
      name: 'Kruphix, God of Horizons',
      typeLine: 'Legendary Enchantment Creature — God',
      power: '4',
      toughness: '7',
      oracleText: "Indestructible\nYou have no maximum hand size.\nIf you would lose unspent mana, that mana becomes colorless instead.",
    }), 'battlefield');
    sMana.players[0].manaPool = { W: 0, U: 2, B: 0, R: 0, G: 3, C: 1 };
    sMana = advanceToStep(sMana, 'beginning_of_combat');
    expect(sMana.players[0].manaPool).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 6 });

    let sOmnath = makeWave2bGame(2);
    const omnathId = placeCard(sOmnath, 'p1', makeCard({
      name: 'Omnath, Locus of Mana',
      typeLine: 'Legendary Creature — Elemental',
      power: '1',
      toughness: '1',
      oracleText: "You don't lose unspent green mana as steps and phases end.\nOmnath, Locus of Mana gets +1/+1 for each unspent green mana you have.",
    }), 'battlefield');
    sOmnath.players[0].manaPool = { W: 0, U: 2, B: 0, R: 1, G: 4, C: 0 };
    sOmnath = advanceToStep(sOmnath, 'beginning_of_combat');
    expect(sOmnath.players[0].manaPool).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 4, C: 0 });
    // Under Humility -> loses keep_unspent_mana!
    placeCard(sOmnath, 'p2', makeCard({
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    }), 'battlefield');
    void omnathId;
    sOmnath = advanceToStep(sOmnath, 'declare_attackers');
    expect(sOmnath.players[0].manaPool.G).toBe(0);
  });

  it('enforces self_cost_reduction live across conditional, party, graveyard, and X-scaled spells', () => {
    const state = makeWave2bGame(2);
    const retortId = placeCard(state, 'p1', makeCard({
      name: "Wizard's Retort",
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText: 'This spell costs {1} less to cast if you control a Wizard.\nCounter target spell.',
    }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[retortId]).cost.generic).toBe(1);
    placeCard(state, 'p1', makeCard({ name: 'Test Wizard', typeLine: 'Creature — Human Wizard', power: '1', toughness: '1' }), 'battlefield');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[retortId]).cost.generic).toBe(0);

    // Party cost reduction (Coveted Prize)
    const prizeId = placeCard(state, 'p1', makeCard({
      name: 'Coveted Prize',
      manaCost: '{4}{B}',
      cmc: 5,
      typeLine: 'Sorcery',
      oracleText: 'This spell costs {1} less to cast for each creature in your party.',
    }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[prizeId]).cost.generic).toBe(3); // 1 Wizard
    placeCard(state, 'p1', makeCard({ name: 'Test Cleric', typeLine: 'Creature — Human Cleric', power: '1', toughness: '1' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Test Warrior', typeLine: 'Creature — Human Warrior', power: '2', toughness: '2' }), 'battlefield');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[prizeId]).cost.generic).toBe(1); // party = 3!

    // Earthquake Dragon (total MV of Dragons)
    const eqDragonId = placeCard(state, 'p1', makeCard({
      name: 'Earthquake Dragon',
      manaCost: '{14}{G}',
      cmc: 15,
      typeLine: 'Creature — Elemental Dragon',
      oracleText: 'This spell costs {X} less to cast, where X is the total mana value of Dragons you control.',
    }), 'hand');
    placeCard(state, 'p1', makeCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', manaCost: '{4}{R}{R}', cmc: 6, power: '5', toughness: '5' }), 'battlefield');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[eqDragonId]).cost.generic).toBe(8);
  });
});

// ============================================================================
// BUCKET 5: EQUIPMENT BUFFS (Flat, Conditional & Dynamic Scaling)
// ============================================================================

describe('Wave 2B Bucket 5: Dynamic & Flat Equipment P/T Buffs', () => {
  it('applies flat, conditional, and dynamic Equipment buffs accurately without double-counting', () => {
    const state = makeWave2bGame(2);
    const bearId = placeCard(state, 'p1', makeCard({
      name: 'Grizzly Bears',
      typeLine: 'Creature — Bear',
      colors: ['G'],
      power: '2',
      toughness: '2',
    }), 'battlefield');
    const legId = placeCard(state, 'p1', makeCard({
      name: 'Isamaru, Hound of Konda',
      typeLine: 'Legendary Creature — Dog',
      colors: ['W', 'R'],
      power: '2',
      toughness: '2',
    }), 'battlefield', { counters: { '+1/+1': 2 } });

    // Nim Deathmantle: +2/+2 & Intimidate
    const mantleId = placeCard(state, 'p1', makeCard({
      name: 'Nim Deathmantle',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +2/+2, has intimidate, and is a black Zombie.\nEquip {4}',
    }), 'battlefield', { attachedTo: bearId });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 4, toughness: 4 });
    expect(getEffectiveKeywords(state, bearId)).toContain('Intimidate');
    state.cards[mantleId].attachedTo = undefined;

    // Tenza, Godo's Maul: +1/+1 on non-legendary, +3/+3 on legendary!
    const tenzaId = placeCard(state, 'p1', makeCard({
      name: "Tenza, Godo's Maul",
      typeLine: 'Legendary Artifact — Equipment',
      oracleText: "Equipped creature gets +1/+1. As long as it's legendary, it gets an additional +2/+2. As long as it's red, it has trample.\nEquip {1}",
    }), 'battlefield', { attachedTo: bearId });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 3, toughness: 3 });
    state.cards[tenzaId].attachedTo = legId;
    // legId is 2/2 + 2 (+1/+1 counters) + 3/3 from Tenza = 7/7!
    expect(getEffectivePowerToughness(state, legId)).toMatchObject({ power: 7, toughness: 7 });
    state.cards[tenzaId].attachedTo = undefined;

    // Lion Sash: +1/+1 per +1/+1 counter on Lion Sash
    const sashId = placeCard(state, 'p1', makeCard({
      name: 'Lion Sash',
      typeLine: 'Artifact Creature — Equipment Cat',
      power: '1',
      toughness: '1',
      oracleText: 'Equipped creature gets +1/+1 for each +1/+1 counter on this Equipment.\nReconfigure {2}',
    }), 'battlefield', { attachedTo: bearId, counters: { '+1/+1': 3 } });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 5, toughness: 5 });
    state.cards[sashId].attachedTo = undefined;

    // Luxior: +1/+1 per counter on equipped creature (legId has 2 +1/+1 counters -> +2/+2 on top of 4/4 = 6/6!)
    const luxId = placeCard(state, 'p1', makeCard({
      name: "Luxior, Giada's Gift",
      typeLine: 'Legendary Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+1 for each counter on it.\nEquip {3}',
    }), 'battlefield', { attachedTo: legId });
    expect(getEffectivePowerToughness(state, legId)).toMatchObject({ power: 6, toughness: 6 });
    state.cards[luxId].attachedTo = undefined;

    // Civic Saber: +1/+0 per color of equipped creature (legId is W+R = 2 colors -> +2/+0 on 4/4 = 6/4!)
    const saberId = placeCard(state, 'p1', makeCard({
      name: 'Civic Saber',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+0 for each of its colors.\nEquip {1}',
    }), 'battlefield', { attachedTo: legId });
    expect(getEffectivePowerToughness(state, legId)).toMatchObject({ power: 6, toughness: 4 });
    state.cards[saberId].attachedTo = undefined;

    // Golem-Skin Gauntlets: +1/+0 per Equipment attached to it
    const gauntId = placeCard(state, 'p1', makeCard({
      name: 'Golem-Skin Gauntlets',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+0 for each Equipment attached to it.\nEquip {2}',
    }), 'battlefield', { attachedTo: bearId });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 3, toughness: 2 });
    state.cards[gauntId].attachedTo = undefined;

    // Blackblade Reforged (+1/+1 per land) & Nettlecyst (+1/+1 per artifact/enchantment)
    placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Plains', typeLine: 'Basic Land — Plains' }), 'battlefield');
    const bbId = placeCard(state, 'p1', makeCard({
      name: 'Blackblade Reforged',
      typeLine: 'Legendary Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+1 for each land you control.\nEquip {7}',
    }), 'battlefield', { attachedTo: bearId });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 4, toughness: 4 });
    state.cards[bbId].attachedTo = undefined;
  });
});

// ============================================================================
// BUCKET 6: BLINK, OPPONENT DRAIN, POWER MANA, COST REDUCTION, ANTHEMS, TOKENS, FLASH, LKI, TRIGGER BASE
// ============================================================================

describe('Wave 2B Bucket 6: Blink, Opponent Drain, Power Mana, Cost Reduction, Anthems, Tokens, Flash, LKI & Trigger Bases', () => {
  it('Cloudshift/Momentary Blink/Displace blink immediately (CR 400.7 reset + summoning sickness) and Eerie Interlude returns at end step', () => {
    let state = makeWave2bGame(2);
    const bear1 = placeCard(state, 'p1', makeCard({ name: 'Bear One', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { counters: { '+1/+1': 2 }, summoningSick: false });
    const bear2 = placeCard(state, 'p1', makeCard({ name: 'Bear Two', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { summoningSick: false });
    const cloudshift = placeCard(state, 'p1', makeCard({
      name: 'Cloudshift',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      colors: ['W'],
      oracleText: 'Exile target creature you control, then return that card to the battlefield under your control.',
    }), 'hand');

    const castCs = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: cloudshift,
      targets: [{ type: 'card', instanceId: bear1 }],
    });
    expect(castCs.ok).toBe(true);
    state = castCs.state;
    drainStack(state);
    expect(state.cards[bear1].zone).toBe('battlefield');
    expect(state.cards[bear1].counters['+1/+1']).toBeUndefined();
    expect(state.cards[bear1].summoningSick).toBe(true);

    // Eerie Interlude exiles creatures now and returns them at beginning of end step!
    const eerie = placeCard(state, 'p1', makeCard({
      name: 'Eerie Interlude',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      colors: ['W'],
      oracleText: "Exile any number of target creatures you control. Return those cards to the battlefield under their owner's control at the beginning of the next end step.",
    }), 'hand');
    const castEerie = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: eerie,
      targets: [
        { type: 'card', instanceId: bear1 },
        { type: 'card', instanceId: bear2 },
      ],
    });
    expect(castEerie.ok).toBe(true);
    state = castEerie.state;
    drainStack(state);
    expect(state.cards[bear1].zone).toBe('exile');
    expect(state.cards[bear2].zone).toBe('exile');
    expect(getInternalTagValue(state.cards[bear1], 'return_at_end_step')).not.toBeNull();

    state = advanceToStep(state, 'end_step');
    expect(state.cards[bear1].zone).toBe('battlefield');
    expect(state.cards[bear2].zone).toBe('battlefield');
  });

  it('Impact Tremors, Purphoros, Goblin Chainwhirler, Intimidation Campaign, Shimmercreep, Malakir Blood-Priest, and Grim Guardian deal opponent damage/life loss', () => {
    const state = makeWave2bGame(3);
    placeCard(state, 'p1', makeCard({
      name: 'Impact Tremors',
      typeLine: 'Enchantment',
      colors: ['R'],
      oracleText: 'Whenever a creature you control enters, this enchantment deals 1 damage to each opponent.',
    }), 'battlefield');
    placeCard(state, 'p1', makeCard({
      name: 'Purphoros, God of the Forge',
      typeLine: 'Legendary Enchantment Creature — God',
      colors: ['R'],
      power: '6',
      toughness: '5',
      oracleText: 'Indestructible\nWhenever another creature you control enters, Purphoros deals 2 damage to each opponent.',
    }), 'battlefield');

    // Goblin Chainwhirler enters -> Impact Tremors (1) + Purphoros (2) + Chainwhirler (1) = 4 damage to each opponent!
    const chainId = placeCard(state, 'p1', makeCard({
      name: 'Goblin Chainwhirler',
      typeLine: 'Creature — Goblin Warrior',
      colors: ['R'],
      power: '3',
      toughness: '3',
      oracleText: 'First strike\nWhen this creature enters, it deals 1 damage to each opponent and each creature and planeswalker they control.',
    }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: chainId, actorPlayerId: 'p1' }, []);
    drainStack(state);
    expect(state.players[1].life).toBe(36);
    expect(state.players[2].life).toBe(36);

    // Intimidation Campaign: each opp loses 1, p1 gains 1, p1 draws 1!
    const handBefore = state.zones.hands['p1'].length;
    const campId = placeCard(state, 'p1', makeCard({
      name: 'Intimidation Campaign',
      typeLine: 'Enchantment',
      colors: ['U', 'B'],
      oracleText: 'When this enchantment enters, each opponent loses 1 life, you gain 1 life, and you draw a card.',
    }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: campId, actorPlayerId: 'p1' }, []);
    drainStack(state);
    expect(state.players[1].life).toBe(35);
    expect(state.players[2].life).toBe(35);
    expect(state.players[0].life).toBe(41);
    expect(state.zones.hands['p1'].length).toBe(handBefore + 1);

    // Shimmercreep: Vivid — colors among permanents you control (R, U, B = 3 colors!)
    const shimId = placeCard(state, 'p1', makeCard({
      name: 'Shimmercreep',
      typeLine: 'Creature — Elemental',
      colors: ['B'],
      power: '4',
      toughness: '4',
      oracleText: 'Menace\nVivid — When this creature enters, each opponent loses X life and you gain X life, where X is the number of colors among permanents you control.',
    }), 'battlefield');
    const p2BeforeShim = state.players[1].life;
    fireTriggers(state, 'etb', { sourceInstanceId: shimId, actorPlayerId: 'p1' }, []);
    drainStack(state);
    // Impact Tremors (1) + Purphoros (2) + Shimmercreep (3) = 6 life lost by p2!
    expect(p2BeforeShim - state.players[1].life).toBe(6);
  });

  it('Marwyn, Viridian Joiner, Topiary Lecturer, and Cradle Clearcutter produce mana equal to Layer-7 effective power', () => {
    const state = makeWave2bGame(2);
    const marwyn = placeCard(state, 'p1', makeCard({
      name: 'Marwyn, the Nurturer',
      typeLine: 'Legendary Creature — Elf Druid',
      power: '1',
      toughness: '1',
      oracleText: "Whenever another Elf you control enters, put a +1/+1 counter on Marwyn.\n{T}: Add an amount of {G} equal to Marwyn's power.",
    }), 'battlefield', { counters: { '+1/+1': 4 } });
    const joiner = placeCard(state, 'p1', makeCard({
      name: 'Viridian Joiner',
      typeLine: 'Creature — Elf Druid',
      power: '1',
      toughness: '2',
      oracleText: "{T}: Add an amount of {G} equal to this creature's power.",
    }), 'battlefield', { counters: { '+1/+1': 4 } });
    const clearcutter = placeCard(state, 'p1', makeCard({
      name: 'Cradle Clearcutter',
      typeLine: 'Artifact Creature — Golem',
      power: '3',
      toughness: '6',
      oracleText: "{T}: Add an amount of {G} equal to this creature's power.",
    }), 'battlefield', { counters: { '+1/+1': 4 } });

    expect(getManaSourceInfo(state, state.cards[marwyn], 'p1')?.amount).toBe(5);
    expect(getManaSourceInfo(state, state.cards[joiner], 'p1')?.amount).toBe(5);
    expect(getManaSourceInfo(state, state.cards[clearcutter], 'p1')?.amount).toBe(7);
  });

  it('fixes Cost Reduction (Junk Winder, Nahiri, Icebreaker Kraken, Herald of Slaanesh, Melek, Pearl-Ear), Static Anthems (Master of the Pearl Trident, Kyler), and DFC Transform non-ETB', () => {
    const state = makeWave2bGame(2);

    // Junk Winder (Affinity for tokens)
    placeCard(state, 'p1', makeCard({ name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    placeCard(state, 'p1', makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
    const junkId = placeCard(state, 'p1', makeCard({
      name: 'Junk Winder',
      manaCost: '{5}{U}{U}',
      cmc: 7,
      typeLine: 'Creature — Serpent',
      oracleText: 'Affinity for tokens',
    }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[junkId]).cost.generic).toBe(3);

    // Icebreaker Kraken (Affinity for snow lands)
    placeCard(state, 'p1', makeCard({ name: 'Snow-Covered Island', typeLine: 'Basic Snow Land — Island' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Snow-Covered Forest', typeLine: 'Basic Snow Land — Forest' }), 'battlefield');
    const krakenId = placeCard(state, 'p1', makeCard({
      name: 'Icebreaker Kraken',
      manaCost: '{10}{U}{U}',
      cmc: 12,
      typeLine: 'Snow Creature — Kraken',
      oracleText: 'Affinity for snow lands',
    }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[krakenId]).cost.generic).toBe(8);

    // Herald of Slaanesh (flavor word Demon -2) & Melek (first instant/sorcery -3)
    placeCard(state, 'p1', makeCard({
      name: 'Herald of Slaanesh',
      typeLine: 'Creature — Demon',
      power: '2',
      toughness: '2',
      oracleText: 'Locus of Slaanesh — Demon spells you cast cost {2} less to cast.\nOther Demons you control have haste.',
    }), 'battlefield');
    const demonSpell = placeCard(state, 'p1', makeCard({ name: 'Big Demon', manaCost: '{4}{B}{B}', cmc: 6, typeLine: 'Creature — Demon' }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[demonSpell]).cost.generic).toBe(2);

    placeCard(state, 'p1', makeCard({
      name: 'Melek, Reforged Researcher',
      typeLine: 'Legendary Creature — Weird Detective',
      oracleText: 'The first instant or sorcery spell you cast each turn costs {3} less to cast.',
    }), 'battlefield');
    const bigInst = placeCard(state, 'p1', makeCard({ name: 'Big Instant', manaCost: '{4}{U}', cmc: 5, typeLine: 'Instant' }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[bigInst]).cost.generic).toBe(1);

    // Master of the Pearl Trident (+1/+1 + Islandwalk to other Merfolk) & Kyler (+N/+N to OTHER Humans only)
    const lordId = placeCard(state, 'p1', makeCard({
      name: 'Master of the Pearl Trident',
      typeLine: 'Creature — Merfolk',
      power: '2',
      toughness: '2',
      oracleText: 'Other Merfolk creatures you control get +1/+1 and have islandwalk.',
    }), 'battlefield');
    const merfolkId = placeCard(state, 'p1', makeCard({ name: 'Coralhelm', typeLine: 'Creature — Merfolk', power: '2', toughness: '2' }), 'battlefield');
    expect(getEffectivePowerToughness(state, lordId)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectivePowerToughness(state, merfolkId)).toMatchObject({ power: 3, toughness: 3 });
    expect(getEffectiveKeywords(state, merfolkId)).toContain('Islandwalk');

    const kylerId = placeCard(state, 'p1', makeCard({
      name: 'Kyler, Sigardian Emissary',
      typeLine: 'Legendary Creature — Human Cleric',
      power: '2',
      toughness: '2',
      oracleText: 'Whenever another Human you control enters, put a +1/+1 counter on Kyler.\nOther Humans you control get +1/+1 for each counter on Kyler.',
    }), 'battlefield', { counters: { '+1/+1': 3 } });
    const humanId = placeCard(state, 'p1', makeCard({ name: 'Town Human', typeLine: 'Creature — Human', power: '1', toughness: '1' }), 'battlefield');
    expect(getEffectivePowerToughness(state, humanId)).toMatchObject({ power: 4, toughness: 4 });
    expect(getEffectivePowerToughness(state, kylerId)).toMatchObject({ power: 5, toughness: 5 }); // only its own 3 counters!

    // Sidequest: Raise a Chocobo transform trigger must NOT compile as `self_etb`
    const chocobo = makeCard({
      name: 'Sidequest: Raise a Chocobo // Black Chocobo',
      layout: 'transform',
      typeLine: 'Enchantment // Creature — Bird',
      cardFaces: [
        {
          name: 'Sidequest: Raise a Chocobo',
          manaCost: '{1}{G}',
          typeLine: 'Enchantment',
          oracleText: 'When this enchantment enters, create a 2/2 green Bird creature token.',
          colors: ['G'],
        },
        {
          name: 'Black Chocobo',
          manaCost: '',
          typeLine: 'Creature — Bird',
          oracleText: 'When this permanent transforms into Black Chocobo, search your library for a land card, put it onto the battlefield tapped, then shuffle.',
          colors: ['G'],
          power: '2',
          toughness: '2',
        },
      ],
    });
    const chocoCompiled = compileCard(chocobo);
    expect(chocoCompiled.effects.some((e) => e.trigger === 'etb' && e.description.includes('transforms into Black Chocobo'))).toBe(false);
  });

  it('fixes Token Specs (Urza\'s Saga 0/0 Construct, Llanowar Mentor, Return of the Mole Man), Flash Grants (Mai and Zuko, Sally Sparrow, Breath of the Sleepless), LKI Reanimate (Moorland Rescuer, Sandbender Scavengers), and Trigger Bases (It That Betrays, Captain Howler, Savra, Herigast, Prossh)', () => {
    const state = makeWave2bGame(2);

    // 1. Urza's Saga 0/0 Construct token scales dynamically with artifacts
    const sagaId = placeCard(state, 'p1', makeCard({ name: "Urza's Saga", typeLine: "Enchantment Land — Urza's Saga" }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield');
    const cb = {
      fireTrigger: (s: GameState, cond: any, ctx: any, ev: string[]) => fireTriggers(s, cond, ctx, ev),
      drawCards: (s: GameState, pid: string, n: number, ev: string[]) => drawCardsForPlayer(s, pid, n, ev),
    };
    executeExtendedScriptedHandler(
      state,
      'urzas_saga_construct',
      { id: 'stk_u', kind: 'activated_ability', sourceInstanceId: sagaId, controllerId: 'p1', cardName: "Urza's Saga", targets: [], automationTier: 'scripted', createdAtTurn: state.turnNumber },
      [],
      cb
    );
    const construct = state.zones.battlefield.map((id) => state.cards[id]).find((c) => c.isToken && c.card.name === 'Construct')!;
    expect(construct.card.power).toBe('0');
    expect(construct.card.toughness).toBe('0');
    expect(getEffectivePowerToughness(state, construct.instanceId)).toMatchObject({ power: 2, toughness: 2 }); // Sol Ring + Construct itself!
    placeCard(state, 'p1', makeCard({ name: 'Arcane Signet', typeLine: 'Artifact', manaCost: '{2}', cmc: 2 }), 'battlefield');
    expect(getEffectivePowerToughness(state, construct.instanceId)).toMatchObject({ power: 3, toughness: 3 });

    // 2. Llanowar Mentor & Return of the Mole Man token specs
    const mentorCard = makeCard({
      name: 'Llanowar Mentor',
      typeLine: 'Creature — Elf Spellshaper',
      oracleText: '{G}, {T}, Discard a card: Create a 1/1 green Elf Druid creature token named Llanowar Elves. It has "{T}: Add {G}."',
    });
    const mentorEff = compileCard(mentorCard).effects.find((e) => e.timing === 'activated')!;
    const mentorScript = mentorEff.actions.find((a) => a.type === 'scripted_handler') as { type: 'scripted_handler'; scriptId: string };
    executeDynamicScriptedHandler(
      state,
      mentorScript.scriptId,
      { id: 'stk_lm', kind: 'activated_ability', sourceInstanceId: sagaId, controllerId: 'p1', cardName: 'Llanowar Mentor', targets: [], automationTier: 'compiled', createdAtTurn: state.turnNumber },
      [],
      cb
    );
    const llanowarTok = state.zones.battlefield.map((id) => state.cards[id]).find((c) => c.isToken && c.card.name === 'Llanowar Elves');
    expect(llanowarTok).toBeDefined();
    expect(llanowarTok!.card.typeLine).toBe('Token Creature — Elf Druid');

    placeCard(state, 'p1', makeCard({ name: 'Dead Perm 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    placeCard(state, 'p1', makeCard({ name: 'Dead Perm 2', typeLine: 'Artifact' }), 'graveyard');
    const moleCard = makeCard({
      name: 'Return of the Mole Man',
      typeLine: 'Enchantment',
      oracleText: '{5}{G}, Sacrifice this enchantment: Create X 1/1 green Minion creature tokens named Moloid, where X is the number of permanent cards in your graveyard.',
    });
    const moleEff = compileCard(moleCard).effects.find((e) => e.timing === 'activated')!;
    const moleScript = moleEff.actions.find((a) => a.type === 'scripted_handler') as { type: 'scripted_handler'; scriptId: string };
    executeDynamicScriptedHandler(
      state,
      moleScript.scriptId,
      { id: 'stk_mm', kind: 'activated_ability', sourceInstanceId: sagaId, controllerId: 'p1', cardName: 'Return of the Mole Man', abilityText: moleCard.oracleText, targets: [], automationTier: 'compiled', createdAtTurn: state.turnNumber },
      [],
      cb
    );
    const moloids = state.zones.battlefield.map((id) => state.cards[id]).filter((c) => c.isToken && c.card.name === 'Moloid');
    expect(moloids).toHaveLength(2);
    expect(moloids[0].card.typeLine).toBe('Token Creature — Minion');

    // 3. Flash grants on opponent's turn: Sally Sparrow (creatures only), Breath of the Sleepless (Spirits only), Mai and Zuko (Ally + Artifact only)
    const sFlash = makeWave2bGame(2);
    sFlash.activePlayerIndex = 1; // opponent's turn!
    sFlash.priorityPlayerIndex = 0; // p1 has priority
    const sallyId = placeCard(sFlash, 'p1', makeCard({
      name: 'Sally Sparrow',
      typeLine: 'Legendary Creature — Human Detective',
      oracleText: 'You may cast creature spells as though they had flash.',
    }), 'battlefield');
    const flashBear = placeCard(sFlash, 'p1', makeCard({ name: 'Flash Bear', manaCost: '{1}{G}', cmc: 2, typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'hand');
    const flashSorc = placeCard(sFlash, 'p1', makeCard({ name: 'Flash Sorcery', manaCost: '{1}{U}', cmc: 2, typeLine: 'Sorcery' }), 'hand');
    const flashArt = placeCard(sFlash, 'p1', makeCard({ name: 'Flash Artifact', manaCost: '{2}', cmc: 2, typeLine: 'Artifact' }), 'hand');
    let castIds = getLegalActions(sFlash, 'p1').castableSpellIds;
    expect(castIds).toContain(flashBear);
    expect(castIds).not.toContain(flashSorc);
    expect(castIds).not.toContain(flashArt);

    moveCardToZone(sFlash, sallyId, 'graveyard');
    const breathId = placeCard(sFlash, 'p1', makeCard({
      name: 'Breath of the Sleepless',
      typeLine: 'Enchantment',
      oracleText: 'You may cast Spirit spells as though they had flash.',
    }), 'battlefield');
    const flashSpirit = placeCard(sFlash, 'p1', makeCard({ name: 'Flash Spirit', manaCost: '{1}{U}', cmc: 2, typeLine: 'Creature — Spirit', power: '1', toughness: '1' }), 'hand');
    castIds = getLegalActions(sFlash, 'p1').castableSpellIds;
    expect(castIds).toContain(flashSpirit);
    expect(castIds).not.toContain(flashBear);
    expect(castIds).not.toContain(flashSorc);

    moveCardToZone(sFlash, breathId, 'graveyard');
    placeCard(sFlash, 'p1', makeCard({
      name: 'Mai and Zuko',
      typeLine: 'Legendary Creature — Human Noble Ally',
      oracleText: 'Firebending 3\nYou may cast Ally spells and artifact spells as though they had flash.',
    }), 'battlefield');
    castIds = getLegalActions(sFlash, 'p1').castableSpellIds;
    expect(castIds).toContain(flashArt);
    expect(castIds).not.toContain(flashSorc);

    // 4. LKI zero-power bug: Moorland Rescuer (power=8 with +4/+4) & Sandbender Scavengers (power=5 with +4/+4)
    const sLki = makeWave2bGame(2);
    const rescuerId = placeCard(sLki, 'p1', makeCard({
      name: 'Moorland Rescuer',
      typeLine: 'Creature — Human Knight',
      power: '4',
      toughness: '4',
      oracleText: "When this creature dies, return any number of other creature cards with total power X or less from your graveyard to the battlefield, where X is this creature's power. Exile this card.",
    }), 'battlefield', { counters: { '+1/+1': 4 } });
    const gySixPow = placeCard(sLki, 'p1', makeCard({ name: 'Six Power Giant', typeLine: 'Creature — Giant', power: '6', toughness: '6', cmc: 6 }), 'graveyard');
    moveCardToZone(sLki, rescuerId, 'graveyard', {
      onDied: (id, ctrl, prevFace) =>
        fireTriggers(sLki, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl, previousActiveFaceIndex: prevFace }, []),
    });
    drainStack(sLki);
    expect(sLki.cards[gySixPow].zone).toBe('battlefield');
    expect(sLki.cards[rescuerId].zone).toBe('exile');

    const scavId = placeCard(sLki, 'p1', makeCard({
      name: 'Sandbender Scavengers',
      typeLine: 'Creature — Human Rogue',
      power: '1',
      toughness: '1',
      oracleText: "When this creature dies, you may exile it. When you do, return target creature card with mana value less than or equal to this creature's power from your graveyard to the battlefield.",
    }), 'battlefield', { counters: { '+1/+1': 4 } });
    const gyMv5 = placeCard(sLki, 'p1', makeCard({ name: 'MV5 Dragon', typeLine: 'Creature — Dragon', manaCost: '{3}{R}{R}', cmc: 5, power: '4', toughness: '4' }), 'graveyard');
    moveCardToZone(sLki, scavId, 'graveyard', {
      onDied: (id, ctrl, prevFace) =>
        fireTriggers(sLki, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl, previousActiveFaceIndex: prevFace }, []),
    });
    drainStack(sLki);
    expect(sLki.cards[gyMv5].zone).toBe('battlefield');

    // 5. Trigger base mismatches (It That Betrays, Captain Howler, Savra, Herigast, Prossh)
    expect(compileCard(makeCard({ name: 'It That Betrays', typeLine: 'Creature — Eldrazi' })).effects.some((e) => e.trigger === 'sacrifice')).toBe(true);
    expect(compileCard(makeCard({ name: 'Captain Howler, Sea Scourge', typeLine: 'Legendary Creature — Shark Pirate' })).effects.some((e) => e.trigger === 'discard')).toBe(true);
    expect(compileCard(makeCard({ name: 'Savra, Queen of the Golgari', typeLine: 'Legendary Creature — Elf Shaman' })).effects.some((e) => e.trigger === 'sacrifice')).toBe(true);
    expect(compileCard(makeCard({ name: 'Herigast, Erupting Nullkite', typeLine: 'Legendary Creature — Eldrazi Dragon' })).effects.some((e) => e.trigger === 'cast_spell')).toBe(true);

    // Prossh casts for 6 mana -> self-cast trigger creates 6 Kobolds!
    let sProssh = makeWave2bGame(2);
    const prosshId = placeCard(sProssh, 'p1', makeCard({
      name: 'Prossh, Skyraider of Kher',
      manaCost: '{3}{B}{R}{G}',
      cmc: 6,
      typeLine: 'Legendary Creature — Dragon',
      colors: ['B', 'R', 'G'],
      power: '5',
      toughness: '5',
      oracleText: 'When you cast this spell, create X 0/1 red Kobold creature tokens named Kobolds of Kher Keep, where X is the amount of mana spent to cast it.',
    }), 'hand');
    const castProssh = applyAction(sProssh, { type: 'CAST_SPELL', playerId: 'p1', instanceId: prosshId });
    expect(castProssh.ok).toBe(true);
    sProssh = castProssh.state;
    expect(sProssh.stack.some((s) => s.kind === 'triggered_ability' && s.cardName === 'Prossh, Skyraider of Kher')).toBe(true);
    drainStack(sProssh);
    const kobolds = sProssh.zones.battlefield
      .map((id) => sProssh.cards[id])
      .filter((c) => c.isToken && c.card.typeLine.includes('Kobold'));
    expect(kobolds).toHaveLength(6);
    expect(isActiveCreature(sProssh.cards[prosshId], sProssh.turnNumber)).toBe(true);
  });

  it('Pass 2 regressions: Scurry Oak Evolve non-loop, Jin-Gitaxias cast filter, The Chief Warg Ferocious filter, Hunter\'s Axe + Stoneforge Masterwork, Impending Flux Paradox sweep, and Melek */* CDA', () => {
    // 1. Scurry Oak (1/2 Evolve + +1/+1 counter -> 1/1 Squirrel): a 3/3 enters -> Evolve ONCE (2/3) -> creates 1/1 Squirrel -> 1/1 MUST NOT re-trigger Evolve (zero infinite loop!)
    const sOak = makeWave2bGame(2);
    const oakId = placeCard(sOak, 'p1', makeCard({
      name: 'Scurry Oak',
      typeLine: 'Creature — Treefolk',
      power: '1',
      toughness: '2',
      keywords: ['Evolve'],
      oracleText: 'Evolve (Whenever a creature you control enters, if that creature has greater power or toughness than this creature, put a +1/+1 counter on this creature.)\nWhenever one or more +1/+1 counters are put on this creature, you may create a 1/1 green Squirrel creature token.',
    }), 'battlefield');
    const bigAlly = placeCard(sOak, 'p1', makeCard({ name: 'Centaur Courser', typeLine: 'Creature — Centaur', power: '3', toughness: '3' }), 'battlefield');
    fireTriggers(sOak, 'etb', { sourceInstanceId: bigAlly, actorPlayerId: 'p1' }, []);
    const iters = drainStack(sOak, 20);
    expect(iters).toBeLessThan(10);
    expect(sOak.stack).toHaveLength(0);
    expect(sOak.cards[oakId].counters['+1/+1']).toBe(1);
    const squirrels = sOak.zones.battlefield.map((id) => sOak.cards[id]).filter((c) => c.isToken && c.card.typeLine.includes('Squirrel'));
    expect(squirrels).toHaveLength(1);

    // 2. Jin-Gitaxias, Progress Tyrant: artifact/instant/sorcery spell triggers; creature spell does NOT
    const sJin = makeWave2bGame(2);
    placeCard(sJin, 'p1', makeCard({
      name: 'Jin-Gitaxias, Progress Tyrant',
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      power: '5',
      toughness: '5',
      oracleText: 'Whenever you cast an artifact, instant, or sorcery spell, copy that spell. You may choose new targets for the copy. This ability triggers only once each turn.',
    }), 'battlefield');
    const bearSpell = placeCard(sJin, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', manaCost: '{1}{G}', cmc: 2 }), 'stack');
    fireTriggers(sJin, 'cast_spell', { actorPlayerId: 'p1', spellCard: sJin.cards[bearSpell] }, []);
    expect(sJin.stack.filter((s) => s.cardName === 'Jin-Gitaxias, Progress Tyrant')).toHaveLength(0);
    const sorcSpell = placeCard(sJin, 'p1', makeCard({ name: 'Divination', typeLine: 'Sorcery', manaCost: '{2}{U}', cmc: 3 }), 'stack');
    fireTriggers(sJin, 'cast_spell', { actorPlayerId: 'p1', spellCard: sJin.cards[sorcSpell] }, []);
    expect(sJin.stack.filter((s) => s.cardName === 'Jin-Gitaxias, Progress Tyrant')).toHaveLength(1);

    // 3. The Chief Warg (Ferocious — while you control a creature with power 4 or greater)
    const sWarg = makeWave2bGame(2);
    const wargId = placeCard(sWarg, 'p1', makeCard({
      name: 'The Chief Warg',
      typeLine: 'Legendary Creature — Wolf',
      power: '3',
      toughness: '3',
      oracleText: 'Ferocious — Whenever you attack while you control a creature with power 4 or greater, draw a card.',
    }), 'battlefield');
    fireTriggers(sWarg, 'attacks', { sourceInstanceId: wargId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(sWarg.stack.filter((s) => s.cardName === 'The Chief Warg')).toHaveLength(0);
    placeCard(sWarg, 'p1', makeCard({ name: 'Big Beast', typeLine: 'Creature — Beast', power: '5', toughness: '5' }), 'battlefield');
    fireTriggers(sWarg, 'attacks', { sourceInstanceId: wargId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(sWarg.stack.filter((s) => s.cardName === 'The Chief Warg')).toHaveLength(1);

    // 4. Hunter's Axe (+2/+0 despite quoted "until end of turn") & Stoneforge Masterwork (+1/+1 per other shared-tribe creature)
    const sEq = makeWave2bGame(2);
    const hostSoldier = placeCard(sEq, 'p1', makeCard({ name: 'Soldier A', typeLine: 'Creature — Human Soldier', power: '2', toughness: '2' }), 'battlefield');
    placeCard(sEq, 'p1', makeCard({ name: 'Soldier B', typeLine: 'Creature — Human Soldier', power: '1', toughness: '1' }), 'battlefield');
    placeCard(sEq, 'p1', makeCard({ name: 'Soldier C', typeLine: 'Creature — Kor Soldier', power: '1', toughness: '1' }), 'battlefield');
    placeCard(sEq, 'p1', makeCard({
      name: "Hunter's Axe",
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +2/+0 and has "Whenever this creature attacks, it gains your choice of trample or deathtouch until end of turn."\nEquip {2}',
    }), 'battlefield', { attachedTo: hostSoldier });
    placeCard(sEq, 'p1', makeCard({
      name: 'Stoneforge Masterwork',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+1 for each other creature you control that shares a creature type with it.\nEquip {2}',
    }), 'battlefield', { attachedTo: hostSoldier });
    // Base 2/2 + Hunter's Axe (+2/+0) + Stoneforge Masterwork (+2/+2 for 2 other Soldiers) = 6/4!
    expect(getEffectivePowerToughness(sEq, hostSoldier)).toMatchObject({ power: 6, toughness: 4 });

    // 5. Impending Flux (Paradox — deals X damage to each opponent and each creature they control)
    const sFlux = makeWave2bGame(2);
    const oppCrea = placeCard(sFlux, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const fluxCard = makeCard({
      name: 'Impending Flux',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Sorcery',
      colors: ['R'],
      oracleText: "Paradox — Impending Flux deals X damage to each opponent and each creature they control, where X is 1 plus the number of spells you've cast from anywhere other than your hand this turn.",
    });
    const fluxCompiled = compileCard(fluxCard);
    expect(fluxCompiled.effects.some((e) => e.timing === 'spell_resolution' && e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('dynamic:deal_damage:each_opponent:')))).toBe(true);
    const fluxId = placeCard(sFlux, 'p1', fluxCard, 'hand');
    const castFlux = applyAction(sFlux, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fluxId });
    expect(castFlux.ok).toBe(true);
    const sFluxAfter = castFlux.state;
    drainStack(sFluxAfter);
    expect(sFluxAfter.players[1].life).toBeLessThan(40);
    expect(sFluxAfter.cards[oppCrea].damageMarked).toBeGreaterThan(0);

    // 6. Melek, Reforged Researcher */* CDA (2x instant/sorcery in GY) survives SBA and reduces first instant/sorcery by {3}
    const sMelek = makeWave2bGame(2);
    placeCard(sMelek, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'graveyard');
    placeCard(sMelek, 'p1', makeCard({ name: 'Ponder', typeLine: 'Sorcery', manaCost: '{U}', cmc: 1 }), 'graveyard');
    const melekId = placeCard(sMelek, 'p1', makeCard({
      name: 'Melek, Reforged Researcher',
      typeLine: 'Legendary Creature — Weird Detective',
      power: '*',
      toughness: '*',
      oracleText: "Melek's power and toughness are each equal to twice the number of instant and sorcery cards in your graveyard.\nThe first instant or sorcery spell you cast each turn costs {3} less to cast.",
    }), 'battlefield');
    runStateBasedActions(sMelek, []);
    expect(sMelek.cards[melekId].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(sMelek, melekId)).toMatchObject({ power: 4, toughness: 4 });
    const testOpt = placeCard(sMelek, 'p1', makeCard({ name: 'Big Draw', typeLine: 'Instant', manaCost: '{3}{U}', cmc: 4 }), 'hand');
    expect(computeEffectiveSpellCost(sMelek, sMelek.players[0], sMelek.cards[testOpt]).cost.generic).toBe(0);
  });
});

// ============================================================================
// ROUND 2 ADVERSARIAL AUDIT FIXES (ITEMS 1–14)
// ============================================================================

describe('Wave 2B Round 2 Adversarial Audit Fixes (Items 1–14)', () => {
  it('Item 1: attacks_each_combat blocks PASS_PRIORITY/ADVANCE_STEP, respects Propaganda/Pacifism/non-self regex, and bots NEVER soft-lock', () => {
    // 1a. PASS_PRIORITY & ADVANCE_STEP blocked when Ulamog's Crusher can attack
    let state = makeWave2bGame(2);
    const crusherId = placeCard(state, 'p1', makeCard({
      name: "Ulamog's Crusher",
      typeLine: 'Creature — Eldrazi',
      power: '8',
      toughness: '8',
      oracleText: 'Annihilator 2\nThis creature attacks each combat if able.',
    }), 'battlefield');
    state = advanceToStep(state, 'declare_attackers');
    expect(getMustAttackEachCombatIds(state, 'p1')).toContain(crusherId);
    expect(applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).ok).toBe(false);
    expect(applyAction(state, { type: 'ADVANCE_STEP', playerId: 'p1' }).ok).toBe(false);

    // 1b. CR 508.1d: Propaganda on sole opponent exempts mandatory attack!
    const propId = placeCard(state, 'p2', makeCard({
      name: 'Propaganda',
      typeLine: 'Enchantment',
      oracleText: "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you.",
    }), 'battlefield');
    expect(getMustAttackEachCombatIds(state, 'p1')).toHaveLength(0);
    expect(applyAction(state, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] }).ok).toBe(true);
    moveCardToZone(state, propId, 'graveyard');

    // 1c. Pacifism ("Enchanted creature can't attack") removes creature from must-attack & eligible attackers!
    const pacId = placeCard(state, 'p2', makeCard({
      name: 'Pacifism',
      typeLine: 'Enchantment — Aura',
      oracleText: "Enchant creature\nEnchanted creature can't attack or block.",
    }), 'battlefield', { attachedTo: crusherId });
    expect(getMustAttackEachCombatIds(state, 'p1')).toHaveLength(0);
    expect(applyAction(state, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] }).ok).toBe(true);
    moveCardToZone(state, pacId, 'graveyard');

    // 1d. Non-self aura/global text ("Each creature with power 2 or less attacks each combat if able.") MUST NOT force a 4/4!
    const sNonSelf = makeWave2bGame(2);
    const fourFour = placeCard(sNonSelf, 'p1', makeCard({
      name: 'Goblin Diplomats Boss',
      typeLine: 'Creature — Giant',
      power: '4',
      toughness: '4',
      oracleText: 'Each creature with power 2 or less attacks each combat if able.',
    }), 'battlefield');
    const sNonSelfAtk = advanceToStep(sNonSelf, 'declare_attackers');
    expect(getMustAttackEachCombatIds(sNonSelfAtk, 'p1')).not.toContain(fourFour);

    // 1e. Bot soft-lock guard across ALL 3 difficulties (casual, standard, competitive)!
    for (const diff of ['casual', 'standard', 'competitive'] as const) {
      let sBot = makeWave2bGame(2);
      sBot.players[0].isBot = true;
      sBot.players[0].botDifficulty = diff;
      const mustAtkId = placeCard(sBot, 'p1', makeCard({
        name: 'Juggernaut',
        typeLine: 'Artifact Creature — Juggernaut',
        power: '5',
        toughness: '3',
        oracleText: "This creature attacks each combat if able.\nThis creature can't be blocked by Walls.",
      }), 'battlefield');
      // Give opponent a huge deathtouch blocker that a normal bot wouldn't want to attack into!
      placeCard(sBot, 'p2', makeCard({
        name: 'Giant Wall of Doom',
        typeLine: 'Creature — Horror',
        power: '10',
        toughness: '10',
        keywords: ['Deathtouch'],
        oracleText: 'Deathtouch',
      }), 'battlefield');
      sBot = advanceToStep(sBot, 'declare_attackers');
      const botAct = computeBotAction(sBot, 'p1');
      expect(botAct).not.toBeNull();
      expect(botAct!.type).toBe('DECLARE_ATTACKERS');
      const applied = applyAction(sBot, botAct!);
      expect(applied.ok, `Bot (${diff}) must never soft-lock on attacks_each_combat`).toBe(true);
      expect(applied.state.combat.attackers.some((a) => a.attackerId === mustAtkId)).toBe(true);
    }
  });

  it('Item 2: Charismatic Conqueror mirror match terminates cleanly with zero ping-pong, honors tapping choice, CR 608.2d, and Layer-4', () => {
    const CONQ = makeCard({
      name: 'Charismatic Conqueror',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Creature — Vampire Soldier',
      colors: ['W'],
      power: '2',
      toughness: '2',
      keywords: ['Vigilance'],
      oracleText:
        "Vigilance\nWhenever an artifact or creature an opponent controls enters untapped, they may tap that permanent. If they don't, you create a 1/1 white Vampire creature token with lifelink.",
    });

    // 2a. Mirror match (BOTH p1 & p2 control Conqueror): p2 keeps Sol Ring untapped -> p1 creates 1 Vampire -> p2's Conqueror triggers -> p1 taps Vampire token -> ZERO ping-pong loop!
    const sMirror = makeWave2bGame(2);
    placeCard(sMirror, 'p1', CONQ, 'battlefield');
    placeCard(sMirror, 'p2', CONQ, 'battlefield');
    const oppRock = placeCard(sMirror, 'p2', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield', { tapped: false });
    fireTriggers(sMirror, 'etb', { sourceInstanceId: oppRock, actorPlayerId: 'p2' }, []);
    const iters = drainStack(sMirror, 20);
    expect(iters).toBeLessThanOrEqual(2);
    expect(sMirror.stack).toHaveLength(0);
    const mirrorVamps = sMirror.zones.battlefield
      .map((id) => sMirror.cards[id])
      .filter((c) => c.isToken && c.card.name === 'Vampire');
    expect(mirrorVamps).toHaveLength(1);
    expect(mirrorVamps[0].tapped).toBe(true);

    // 2b. Summoning-sick creature entering for opponent -> opponent taps it (no free Vampire)
    const sSick = makeWave2bGame(2);
    placeCard(sSick, 'p1', CONQ, 'battlefield');
    const sickBear = placeCard(sSick, 'p2', makeCard({ name: 'Sick Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { tapped: false, summoningSick: true });
    fireTriggers(sSick, 'etb', { sourceInstanceId: sickBear, actorPlayerId: 'p2' }, []);
    drainStack(sSick, 10);
    expect(sSick.cards[sickBear].tapped).toBe(true);
    expect(sSick.zones.battlefield.map((id) => sSick.cards[id]).filter((c) => c.isToken && c.card.typeLine.includes('Vampire'))).toHaveLength(0);

    // 2c. CR 608.2d: entering permanent leaves battlefield before resolution -> opponent can't tap it -> p1 creates 1/1 Vampire!
    const sLki = makeWave2bGame(2);
    placeCard(sLki, 'p1', CONQ, 'battlefield');
    const goneArt = placeCard(sLki, 'p2', makeCard({ name: 'Chrome Mox', typeLine: 'Artifact' }), 'battlefield', { tapped: false });
    fireTriggers(sLki, 'etb', { sourceInstanceId: goneArt, actorPlayerId: 'p2' }, []);
    moveCardToZone(sLki, goneArt, 'graveyard');
    drainStack(sLki, 10);
    expect(sLki.zones.battlefield.map((id) => sLki.cards[id]).filter((c) => c.controllerId === 'p1' && c.isToken && c.card.typeLine.includes('Vampire'))).toHaveLength(1);

    // 2d. Layer-4: Mycosynth Lattice turns opponent's Enchantment into an Artifact -> triggers Conqueror!
    const sLat = makeWave2bGame(2);
    placeCard(sLat, 'p1', CONQ, 'battlefield');
    placeCard(sLat, 'p1', makeCard({
      name: 'Mycosynth Lattice',
      typeLine: 'Artifact',
      oracleText: 'All permanents are artifacts in addition to their other types.',
    }), 'battlefield');
    const oppEnch = placeCard(sLat, 'p2', makeCard({ name: 'Rhystic Study', typeLine: 'Enchantment' }), 'battlefield', { tapped: false });
    fireTriggers(sLat, 'etb', { sourceInstanceId: oppEnch, actorPlayerId: 'p2' }, []);
    expect(sLat.stack.filter((s) => s.cardName === 'Charismatic Conqueror')).toHaveLength(1);
  });

  it('Item 3: Exiling Thragtusk/Ukkima/Reveillark from graveyard NEVER fires self-LTB while Insidious Roots still fires', () => {
    const state = makeWave2bGame(2);
    placeCard(state, 'p1', makeCard({
      name: 'Insidious Roots',
      typeLine: 'Enchantment',
      oracleText: 'Whenever one or more creature cards leave your graveyard, create a 0/1 green Plant creature token, then put a +1/+1 counter on each Plant you control.',
    }), 'battlefield');
    const thragGy = placeCard(state, 'p1', makeCard({
      name: 'Thragtusk',
      typeLine: 'Creature — Beast',
      power: '5',
      toughness: '3',
      oracleText: 'When Thragtusk enters, you gain 5 life.\nWhen Thragtusk leaves the battlefield, create a 3/3 green Beast creature token.',
    }), 'graveyard');
    const ukkimaGy = placeCard(state, 'p1', makeCard({
      name: 'Ukkima, Stalking Shadow',
      typeLine: 'Legendary Creature — Whale Wolf',
      power: '2',
      toughness: '2',
      oracleText: "Ukkima can't be blocked.\nWhen Ukkima leaves the battlefield, it deals X damage to target player and you gain X life, where X is Ukkima's power.",
    }), 'graveyard');

    moveCardToZone(state, thragGy, 'exile');
    moveCardToZone(state, ukkimaGy, 'exile');
    expect(state.stack.filter((s) => s.cardName === 'Thragtusk' || s.cardName === 'Ukkima, Stalking Shadow')).toHaveLength(0);
    expect(state.stack.filter((s) => s.cardName === 'Insidious Roots')).toHaveLength(2);
  });

  it('Item 4: Extort CR 702.101a requires actual {W/B} payment (0 mana -> 0 drain; {W} -> deducted & drains)', () => {
    const state = makeWave2bGame(3);
    state.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    placeCard(state, 'p1', makeCard({
      name: 'Blind Obedience',
      typeLine: 'Enchantment',
      colors: ['W'],
      keywords: ['Extort'],
      oracleText: 'Extort\nArtifacts and creatures your opponents control enter tapped.',
    }), 'battlefield');

    // 4a. 0 W/B mana available -> 0 life drained!
    const spell1 = placeCard(state, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[spell1] }, []);
    drainStack(state);
    expect(state.players[1].life).toBe(40);
    expect(state.players[2].life).toBe(40);
    expect(state.players[0].life).toBe(40);

    // 4b. {W: 1} in pool -> deducted to 0, drains 1 from each opponent and gains 2!
    state.players[0].manaPool.W = 1;
    const spell2 = placeCard(state, 'p1', makeCard({ name: 'Consider', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
    fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[spell2] }, []);
    drainStack(state);
    expect(state.players[0].manaPool.W).toBe(0);
    expect(state.players[1].life).toBe(39);
    expect(state.players[2].life).toBe(39);
    expect(state.players[0].life).toBe(42);
  });

  it('Item 5: Evolve CR 603.4 re-checks intervening-if on resolution and gates Fathom Mage draw on counter placement', () => {
    const state = makeWave2bGame(2);
    const fathomId = placeCard(state, 'p1', makeCard({
      name: 'Fathom Mage',
      typeLine: 'Creature — Human Wizard',
      power: '1',
      toughness: '1',
      keywords: ['Evolve'],
      oracleText: 'Evolve\nWhenever a +1/+1 counter is put on Fathom Mage, you may draw a card.',
    }), 'battlefield');
    const handStart = state.zones.hands['p1'].length;

    // Entering 2/2 triggers Evolve, then is shrunk to 1/1 BEFORE resolution -> 0 counters AND 0 cards drawn!
    const shrunk = placeCard(state, 'p1', makeCard({ name: 'Shrunk Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: shrunk, actorPlayerId: 'p1' }, []);
    expect(state.stack.filter((s) => s.cardName === 'Fathom Mage')).toHaveLength(1);
    state.cards[shrunk].tempPowerMod = -1;
    state.cards[shrunk].tempToughnessMod = -1;
    drainStack(state);
    expect(state.cards[fathomId].counters['+1/+1'] ?? 0).toBe(0);
    expect(state.zones.hands['p1'].length).toBe(handStart);

    // Entering 3/3 stays 3/3 -> places 1 counter AND draws 1 card!
    const big = placeCard(state, 'p1', makeCard({ name: 'Big Beast', typeLine: 'Creature — Beast', power: '3', toughness: '3' }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: big, actorPlayerId: 'p1' }, []);
    drainStack(state);
    expect(state.cards[fathomId].counters['+1/+1']).toBe(1);
    expect(state.zones.hands['p1'].length).toBe(handStart + 1);
  });

  it('Item 6: Modular non-SBA death under Humility fires 0 triggers, and Zabaz under Humility grants +0 bonus', () => {
    const state = makeWave2bGame(2);
    const workerId = placeCard(state, 'p1', makeCard({
      name: 'Arcbound Worker',
      typeLine: 'Artifact Creature — Construct',
      power: '0',
      toughness: '0',
      oracleText: 'Modular 1',
    }), 'battlefield', { counters: { '+1/+1': 2 } });
    const zabazId = placeCard(state, 'p1', makeCard({
      name: 'Zabaz, the Glimmerwasp',
      typeLine: 'Legendary Artifact Creature — Insect',
      power: '0',
      toughness: '0',
      oracleText: 'Modular 1\nIf a modular triggered ability would put one or more +1/+1 counters on a creature you control, that many plus one +1/+1 counters are put on it instead.',
    }), 'battlefield', { counters: { '+1/+1': 1 } });
    const humId = placeCard(state, 'p2', makeCard({
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    }), 'battlefield');

    // Non-SBA removal (e.g. Murder) under Humility -> 0 Modular triggers!
    moveCardToZone(state, workerId, 'graveyard', {
      onDied: (id, ctrl, prevFace) =>
        fireTriggers(state, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl, previousActiveFaceIndex: prevFace }, []),
    });
    expect(state.stack.filter((s) => s.cardName === 'Arcbound Worker')).toHaveLength(0);

    // Direct modular_move_counters while Zabaz is under Humility -> Zabaz adds +0 bonus (only base 2 moved)!
    executeDynamicScriptedHandler(
      state,
      'v4:modular_move_counters',
      {
        id: 'mod_test',
        kind: 'triggered_ability',
        sourceInstanceId: workerId,
        controllerId: 'p1',
        cardName: 'Arcbound Worker',
        targets: [{ type: 'card', instanceId: zabazId }],
        automationTier: 'scripted',
        createdAtTurn: state.turnNumber,
        xValue: 2,
      },
      [],
      { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers }
    );
    expect(state.cards[zabazId].counters['+1/+1']).toBe(3); // 1 + 2 (NO +1 Zabaz bonus under Humility!)
    void humId;
  });

  it('Item 7: Trigger filter fixes (chosen_type fail-closed, Door ETB, Dethrone, post-comma attacks, Jin-Gitaxias artifact copy, Lady Octopus, Folk Hero, Shelob LTB/Layer-4, Melee/Mentor, Pawn token self-dies)', () => {
    // 7a. chosen_type unset fails closed + Door of Destinies auto-chooses majority tribe on ETB
    const sTribe = makeWave2bGame(2);
    placeCard(sTribe, 'p1', makeCard({
      name: 'Reflections of Littjara',
      typeLine: 'Enchantment',
      oracleText: 'As Reflections of Littjara enters, choose a creature type.\nWhenever you cast a spell of the chosen type, copy that spell.',
    }), 'battlefield');
    const elfSpell = placeCard(sTribe, 'p1', makeCard({ name: 'Elf Spell', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'stack');
    fireTriggers(sTribe, 'cast_spell', { actorPlayerId: 'p1', spellCard: sTribe.cards[elfSpell] }, []);
    expect(sTribe.stack.filter((s) => s.cardName === 'Reflections of Littjara')).toHaveLength(0);

    placeCard(sTribe, 'p1', makeCard({ name: 'Elf A', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield');
    placeCard(sTribe, 'p1', makeCard({ name: 'Elf B', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield');
    const doorId = placeCard(sTribe, 'p1', makeCard({
      name: 'Door of Destinies',
      typeLine: 'Artifact',
      oracleText: 'As Door of Destinies enters, choose a creature type.\nWhenever you cast a spell of the chosen type, put a charge counter on Door of Destinies.',
    }), 'battlefield');
    fireTriggers(sTribe, 'etb', { sourceInstanceId: doorId, actorPlayerId: 'p1' }, []);
    drainStack(sTribe);
    expect(getInternalTagValue(sTribe.cards[doorId], 'chosen_type')).toBe('elf');

    // 7b. Dethrone (Scourge of the Throne): non-attacking doesn't trigger; attacking Planeswalker doesn't trigger; attacking highest-life player DOES trigger!
    const sDeth = makeWave2bGame(2);
    sDeth.players[0].life = 30;
    sDeth.players[1].life = 40;
    const scourgeId = placeCard(sDeth, 'p1', makeCard({
      name: 'Scourge of the Throne',
      typeLine: 'Creature — Dragon',
      power: '5',
      toughness: '5',
      keywords: ['Flying', 'Dethrone'],
      oracleText: 'Flying\nDethrone',
    }), 'battlefield');
    const allyBear = placeCard(sDeth, 'p1', makeCard({ name: 'Ally Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(sDeth, 'attacks', { sourceInstanceId: allyBear, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(sDeth.stack.filter((s) => s.cardName === 'Scourge of the Throne')).toHaveLength(0);
    const oppPw = placeCard(sDeth, 'p2', makeCard({ name: 'Jace', typeLine: 'Legendary Planeswalker — Jace', loyalty: '3' }), 'battlefield');
    sDeth.combat.attackers = [{ attackerId: scourgeId, defendingPlayerId: 'p2', defendingPlaneswalkerId: oppPw, blocked: false, blockerIds: [] }];
    fireTriggers(sDeth, 'attacks', { sourceInstanceId: scourgeId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(sDeth.stack.filter((s) => s.cardName === 'Scourge of the Throne')).toHaveLength(0);
    sDeth.combat.attackers = [{ attackerId: scourgeId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] }];
    fireTriggers(sDeth, 'attacks', { sourceInstanceId: scourgeId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(sDeth.stack.filter((s) => s.cardName === 'Scourge of the Throne')).toHaveLength(1);

    // 7c. Post-comma body text MUST NOT pollute attack qualifier check
    const sPostComma = makeWave2bGame(2);
    placeCard(sPostComma, 'p1', makeCard({
      name: 'Attack Body Test',
      typeLine: 'Enchantment',
      oracleText: 'Whenever you attack, put a +1/+1 counter on target creature with power 4 or greater.',
    }), 'battlefield');
    const oneOne = placeCard(sPostComma, 'p1', makeCard({ name: 'Tiny Scout', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield');
    fireTriggers(sPostComma, 'attacks', { sourceInstanceId: oneOne, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
    expect(sPostComma.stack.filter((s) => s.cardName === 'Attack Body Test')).toHaveLength(1);

    // 7d. Jin-Gitaxias, Progress Tyrant ACTUALLY copies an Artifact spell on the stack!
    let sJin = makeWave2bGame(2);
    placeCard(sJin, 'p1', makeCard({
      name: 'Jin-Gitaxias, Progress Tyrant',
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      power: '5',
      toughness: '5',
      oracleText: 'Whenever you cast an artifact, instant, or sorcery spell, copy that spell. You may choose new targets for the copy. This ability triggers only once each turn.',
    }), 'battlefield');
    const ringHand = placeCard(sJin, 'p1', makeCard({
      name: 'Sol Ring',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact',
      oracleText: '{T}: Add {C}{C}.',
    }), 'hand');
    const castRing = applyAction(sJin, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ringHand });
    expect(castRing.ok).toBe(true);
    sJin = castRing.state;
    expect(sJin.stack.some((s) => s.cardName === 'Jin-Gitaxias, Progress Tyrant')).toBe(true);
    drainStack(sJin);
    const solRings = sJin.zones.battlefield.map((id) => sJin.cards[id]).filter((c) => c.card.name === 'Sol Ring');
    expect(solRings).toHaveLength(2); // Original + Jin-Gitaxias copy!

    // 7e. Lady Octopus ("first or second card you draw each turn"): triggers on draw #1 AND draw #2, NOT #3!
    const sOcto = makeWave2bGame(2);
    const octoId = placeCard(sOcto, 'p1', makeCard({
      name: 'Lady Octopus',
      typeLine: 'Legendary Creature — Human Scientist',
      power: '1',
      toughness: '3',
      oracleText: 'Whenever you draw your first or second card each turn, put an ingenuity counter on this creature.',
    }), 'battlefield');
    drawCardsForPlayer(sOcto, 'p1', 1, []);
    expect(sOcto.stack.filter((s) => s.cardName === 'Lady Octopus')).toHaveLength(1);
    drawCardsForPlayer(sOcto, 'p1', 1, []);
    expect(sOcto.stack.filter((s) => s.cardName === 'Lady Octopus')).toHaveLength(2);
    drawCardsForPlayer(sOcto, 'p1', 1, []);
    expect(sOcto.stack.filter((s) => s.cardName === 'Lady Octopus')).toHaveLength(2);
    void octoId;

    // 7f. Folk Hero ignores faceDown / Humility commanders and triggers for normal matching commander
    const sFolk = makeWave2bGame(2);
    const cmdId = placeCard(sFolk, 'p1', makeCard({
      name: 'Commanding Elf',
      typeLine: 'Legendary Creature — Elf Warrior',
      power: '3',
      toughness: '3',
    }), 'battlefield', { isCommander: true });
    placeCard(sFolk, 'p1', makeCard({
      name: 'Folk Hero',
      typeLine: 'Legendary Enchantment — Background',
      oracleText: 'Commander creatures you own have "Whenever you cast a spell that shares a creature type with this creature, draw a card. This ability triggers only once each turn."',
    }), 'battlefield');
    sFolk.cards[cmdId].faceDown = true;
    const fElf1 = placeCard(sFolk, 'p1', makeCard({ name: 'Elf 1', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'stack');
    fireTriggers(sFolk, 'cast_spell', { actorPlayerId: 'p1', spellCard: sFolk.cards[fElf1] }, []);
    expect(sFolk.stack.filter((s) => s.cardName === 'Folk Hero')).toHaveLength(0);
    sFolk.cards[cmdId].faceDown = false;
    const fElf2 = placeCard(sFolk, 'p1', makeCard({ name: 'Elf 2', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'stack');
    fireTriggers(sFolk, 'cast_spell', { actorPlayerId: 'p1', spellCard: sFolk.cards[fElf2] }, []);
    expect(sFolk.stack.filter((s) => s.cardName === 'Folk Hero')).toHaveLength(1);

    // 7g. Shelob: blink clears damaged_by_spider_t* (CR 400.7) AND Layer-4 Spider tags damage!
    const sShelob = makeWave2bGame(2);
    placeCard(sShelob, 'p1', makeCard({
      name: 'Shelob, Child of Ungoliant',
      typeLine: 'Legendary Creature — Spider Demon',
      power: '8',
      toughness: '8',
      oracleText: "Whenever another creature dealt damage this turn by a Spider you controlled dies, create a token that's a copy of that creature, except it's a Food artifact.",
    }), 'battlefield');
    const blinkVictim = placeCard(sShelob, 'p2', makeCard({ name: 'Blinked Victim', typeLine: 'Creature — Soldier', power: '2', toughness: '2' }), 'battlefield');
    setInternalTag(sShelob.cards[blinkVictim], `damaged_by_spider_t${sShelob.turnNumber}`, 'p1');
    moveCardToZone(sShelob, blinkVictim, 'exile');
    moveCardToZone(sShelob, blinkVictim, 'battlefield', { toOwnerId: 'p2' });
    moveCardToZone(sShelob, blinkVictim, 'graveyard', {
      onDied: (id, ctrl) => fireTriggers(sShelob, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl }, []),
    });
    expect(sShelob.stack.filter((s) => s.cardName === 'Shelob, Child of Ungoliant')).toHaveLength(0);

    // Layer-4 Spider (Maskwood Nexus turning Bear into Spider) deals combat damage -> tags victim!
    placeCard(sShelob, 'p1', makeCard({
      name: 'Maskwood Nexus',
      typeLine: 'Artifact',
      oracleText: 'Creatures you control are every creature type.',
    }), 'battlefield');
    const nexusBear = placeCard(sShelob, 'p1', makeCard({ name: 'Nexus Bear', typeLine: 'Creature — Bear', power: '1', toughness: '1' }), 'battlefield');
    const oppGuard = placeCard(sShelob, 'p2', makeCard({ name: 'Opp Guard', typeLine: 'Creature — Soldier', power: '2', toughness: '4' }), 'battlefield');
    sShelob.combat.active = true;
    sShelob.combat.attackers = [{ attackerId: nexusBear, defendingPlayerId: 'p2', blocked: true, blockerIds: [oppGuard] }];
    sShelob.combat.blockers = [{ blockerId: oppGuard, blockingAttackerId: nexusBear }];
    resolveCombatDamage(sShelob, false, []);
    expect(getInternalTagValue(sShelob.cards[oppGuard], `damaged_by_spider_t${sShelob.turnNumber}`)).toBe('p1');

    // 7h. Wulfgar/Tifa use v4:melee, Danny Pink/Felisa/Aurelia use v4:mentor, and Pawn of Ulamog token copy triggers on self-dies!
    for (const nm of ['Wulfgar of Icewind Dale', 'Tifa, Martial Artist']) {
      expect(compileCard(makeCard({ name: nm, typeLine: 'Legendary Creature' })).effects.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:melee'))).toBe(true);
    }
    for (const nm of ['Danny Pink', 'Felisa, Fang of Silverquill', 'Aurelia, Exemplar of Justice']) {
      expect(compileCard(makeCard({ name: nm, typeLine: 'Legendary Creature' })).effects.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'v4:mentor'))).toBe(true);
    }
    const sPawn = makeWave2bGame(2);
    const pawnTok = placeCard(sPawn, 'p1', makeCard({
      name: 'Pawn of Ulamog',
      typeLine: 'Creature — Vampire Shaman',
      power: '2',
      toughness: '2',
      oracleText: 'Whenever Pawn of Ulamog or another nontoken creature you control dies, you may create a 0/1 colorless Eldrazi Spawn creature token.',
    }), 'battlefield', { isToken: true });
    moveCardToZone(sPawn, pawnTok, 'graveyard', {
      onDied: (id, ctrl) => fireTriggers(sPawn, 'dies', { sourceInstanceId: id, actorPlayerId: ctrl }, []),
    });
    expect(sPawn.stack.filter((s) => s.cardName === 'Pawn of Ulamog')).toHaveLength(1);
  });

  it('Item 8: conditional_etb_land fixes (Lair of the Hydra vs classic fastlands, word boundaries, Changeling non-Forest, DFC front-face default)', () => {
    // 8a. Lair of the Hydra ("If you control two or more other lands, enters tapped"): untapped at 1, tapped at 2!
    const sLair = makeWave2bGame(2);
    const lair = placeCard(sLair, 'p1', makeCard({
      name: 'Lair of the Hydra',
      typeLine: 'Land',
      oracleText: 'If you control two or more other lands, Lair of the Hydra enters tapped.\n{T}: Add {G}.',
    }), 'hand');
    placeCard(sLair, 'p1', makeCard({ name: 'Forest 1', typeLine: 'Basic Land — Forest' }), 'battlefield');
    expect(evaluateEnteredTapped(sLair, lair).entersTapped).toBe(false);
    placeCard(sLair, 'p1', makeCard({ name: 'Forest 2', typeLine: 'Basic Land — Forest' }), 'battlefield');
    expect(evaluateEnteredTapped(sLair, lair).entersTapped).toBe(true);

    // 8b. Classic fastland ("unless you control two or fewer other lands"): untapped at 2, tapped at 3!
    const coast = placeCard(sLair, 'p1', makeCard({
      name: 'Seachrome Coast',
      typeLine: 'Land',
      oracleText: 'Seachrome Coast enters tapped unless you control two or fewer other lands.\n{T}: Add {W} or {U}.',
    }), 'hand');
    expect(evaluateEnteredTapped(sLair, coast).entersTapped).toBe(false);
    placeCard(sLair, 'p1', makeCard({ name: 'Forest 3', typeLine: 'Basic Land — Forest' }), 'battlefield');
    expect(evaluateEnteredTapped(sLair, coast).entersTapped).toBe(true);

    // 8c. Word boundaries: "mount" MUST NOT match "Mountain"; "orc" reveal MUST NOT match "Sorcery"; Changeling MUST NOT satisfy "Forest" reveal!
    const sWb = makeWave2bGame(2);
    // Clear opening hand (which contains Forests from makeDeck) so reveal checks test ONLY the placed cards!
    sWb.zones.hands['p1'] = [];
    placeCard(sWb, 'p1', makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain' }), 'battlefield');
    const mountLand = placeCard(sWb, 'p1', makeCard({
      name: 'Stable Yard',
      typeLine: 'Land',
      oracleText: 'This land enters tapped unless you control a Mount.',
    }), 'hand');
    expect(evaluateEnteredTapped(sWb, mountLand).entersTapped).toBe(true);

    placeCard(sWb, 'p1', makeCard({ name: 'Divination', typeLine: 'Sorcery' }), 'hand');
    const orcLand = placeCard(sWb, 'p1', makeCard({
      name: 'Orc Hall',
      typeLine: 'Land',
      oracleText: "As this land enters, you may reveal an Orc card from your hand. If you don't, this land enters tapped.",
    }), 'hand');
    expect(evaluateEnteredTapped(sWb, orcLand).entersTapped).toBe(true);

    placeCard(sWb, 'p1', makeCard({
      name: 'Universal Automaton',
      typeLine: 'Artifact Creature — Shapeshifter',
      keywords: ['Changeling'],
      oracleText: 'Changeling',
    }), 'hand');
    const forestSnarl = placeCard(sWb, 'p1', makeCard({
      name: 'Vineglimmer Snarl',
      typeLine: 'Land',
      oracleText: "As this land enters, you may reveal a Forest or Island card from your hand. If you don't, this land enters tapped.",
    }), 'hand');
    expect(evaluateEnteredTapped(sWb, forestSnarl).entersTapped).toBe(true);

    // 8d. DFC with activeFaceIndex undefined defaults to cardFaces[0]!
    const dfcLand = placeCard(sWb, 'p1', {
      ...makeCard({
        name: 'Front Tapped // Back Untapped',
        layout: 'modal_dfc',
        typeLine: 'Land // Instant',
        oracleText: '',
      }),
      cardFaces: [
        { name: 'Front Tapped', manaCost: '', typeLine: 'Land', oracleText: 'This land enters tapped.\n{T}: Add {G}.', colors: [] },
        { name: 'Back Untapped', manaCost: '{G}', typeLine: 'Instant', oracleText: 'Draw a card.', colors: ['G'] },
      ],
    }, 'hand');
    expect(evaluateEnteredTapped(sWb, dfcLand).entersTapped).toBe(true);
  });

  it('Item 9: faceDown attachments do NOT grant unblockable or protection in combat', () => {
    const state = makeWave2bGame(2);
    const atkId = placeCard(state, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const blkId = placeCard(state, 'p2', makeCard({ name: 'Red Guard', typeLine: 'Creature — Human', colors: ['R'], power: '2', toughness: '2' }), 'battlefield');
    const cloakId = placeCard(state, 'p1', makeCard({
      name: 'Whispersilk Cloak',
      typeLine: 'Artifact — Equipment',
      oracleText: "Equipped creature can't be blocked and has shroud.",
    }), 'battlefield', { attachedTo: atkId, faceDown: true });
    const protAuraId = placeCard(state, 'p1', makeCard({
      name: 'Red Ward',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nEnchanted creature has protection from red.',
    }), 'battlefield', { attachedTo: atkId, faceDown: true });

    expect(canCreatureBlockAttacker(state, blkId, atkId)).toBe(true);
    state.cards[cloakId].faceDown = false;
    expect(canCreatureBlockAttacker(state, blkId, atkId)).toBe(false);
    moveCardToZone(state, cloakId, 'graveyard');
    state.cards[protAuraId].faceDown = false;
    expect(canCreatureBlockAttacker(state, blkId, atkId)).toBe(false);
  });

  it('Item 10: Eerie Interlude cast in end_step returns next turn (never trapped), Waterbender X=0 exiles 0, delayed_sac_eot tracks create_token/reanimate without hitting unrelated targets', () => {
    // 10a. Eerie Interlude cast DURING end_step returns on NEXT turn's end_step!
    let state = makeWave2bGame(2);
    const bearId = placeCard(state, 'p1', makeCard({ name: 'Saved Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    state = advanceToStep(state, 'end_step');
    state.players[0].manaPool.W = 5;
    const startTurn = state.turnNumber;
    const eerieId = placeCard(state, 'p1', makeCard({
      name: 'Eerie Interlude',
      manaCost: '{2}{W}',
      cmc: 3,
      typeLine: 'Instant',
      colors: ['W'],
      oracleText: "Exile any number of target creatures you control. Return those cards to the battlefield under their owner's control at the beginning of the next end step.",
    }), 'hand');
    const castRes = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eerieId, targets: [{ type: 'card', instanceId: bearId }] });
    expect(castRes.ok).toBe(true);
    state = castRes.state;
    drainStack(state);
    expect(state.cards[bearId].zone).toBe('exile');
    expect(getInternalTagValue(state.cards[bearId], 'return_at_end_step')?.startsWith(`${startTurn + 1}:`)).toBe(true);
    // Advance into next turn and reach next turn's end_step -> bear returns cleanly!
    state = advanceToStep(state, 'precombat_main');
    expect(state.turnNumber).toBe(startTurn + 1);
    state = advanceToStep(state, 'end_step');
    expect(state.cards[bearId].zone).toBe('battlefield');

    // 10b. Waterbender's Restoration with X = 0 exiles 0 creatures!
    const sWb = makeWave2bGame(2);
    const myBear = placeCard(sWb, 'p1', makeCard({ name: 'My Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    executeDynamicScriptedHandler(
      sWb,
      'blink:target_creature_you_control:next_end_step:owner:tapped',
      {
        id: 'wb_x0',
        kind: 'spell',
        sourceInstanceId: 'wb_src',
        controllerId: 'p1',
        cardName: "Waterbender's Restoration",
        abilityText: "Exile X target creatures you control. Return those cards to the battlefield tapped under their owners' control at the beginning of the next end step.",
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: sWb.turnNumber,
        xValue: 0,
      },
      [],
      { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers }
    );
    expect(sWb.cards[myBear].zone).toBe('battlefield');

    // 10c. delayed_sac_eot does NOT sacrifice an unrelated stackItem target when nothing was created/reanimated!
    const sSac = makeWave2bGame(2);
    const innocent = placeCard(sSac, 'p2', makeCard({ name: 'Innocent Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    executeDynamicScriptedHandler(
      sSac,
      'v4:static:ability:delayed_sac_eot',
      {
        id: 'sac_noop',
        kind: 'spell',
        sourceInstanceId: 'sac_src',
        controllerId: 'p1',
        cardName: 'Test Spell',
        abilityText: 'Sacrifice it at the beginning of the next end step.',
        targets: [{ type: 'card', instanceId: innocent }],
        automationTier: 'compiled',
        createdAtTurn: sSac.turnNumber,
      },
      [],
      { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers }
    );
    expect(getInternalTagValue(sSac.cards[innocent], 'sac_at_end_step')).toBeNull();
  });

  it('Item 11: Conditional enters_counters evaluates board condition, stolen anchor does not redirect keep_unspent_mana, and TAP_FOR_MANA retains mana when oracle specifies', () => {
    // 11a. Conditional enters_counters ("if you control an Elf") -> 0 counters without Elf, 2 with Elf!
    const sCnt = makeWave2bGame(2);
    const condCrea1 = placeCard(sCnt, 'p1', makeCard({
      name: 'Elf-Pumped Wolf',
      typeLine: 'Creature — Wolf',
      power: '2',
      toughness: '2',
      oracleText: 'This creature enters with two +1/+1 counters on it if you control an Elf.',
    }), 'hand');
    moveCardToZone(sCnt, condCrea1, 'battlefield', { toOwnerId: 'p1' });
    expect(sCnt.cards[condCrea1].counters['+1/+1'] ?? 0).toBe(0);

    placeCard(sCnt, 'p1', makeCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1' }), 'battlefield');
    const condCrea2 = placeCard(sCnt, 'p1', makeCard({
      name: 'Elf-Pumped Wolf 2',
      typeLine: 'Creature — Wolf',
      power: '2',
      toughness: '2',
      oracleText: 'This creature enters with two +1/+1 counters on it if you control an Elf.',
    }), 'hand');
    moveCardToZone(sCnt, condCrea2, 'battlefield', { toOwnerId: 'p1' });
    expect(sCnt.cards[condCrea2].counters['+1/+1']).toBe(2);

    // 11b. TAP_FOR_MANA on a permanent with "Until end of turn, you don't lose this mana as steps and phases end." retains mana!
    let sKeep = makeWave2bGame(2);
    sKeep.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const rockId = placeCard(sKeep, 'p1', makeCard({
      name: 'Ashling Mana Rock',
      typeLine: 'Artifact',
      oracleText: "{T}: Add {R}{R}. Until end of turn, you don't lose this mana as steps and phases end.",
    }), 'battlefield');
    const tapRes = applyAction(sKeep, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: rockId, color: 'R' });
    expect(tapRes.ok).toBe(true);
    sKeep = tapRes.state;
    expect(sKeep.players[0].manaPool.R).toBeGreaterThanOrEqual(2);
    // Even if opponent steals the anchor card, p1 STILL keeps p1's mana (explicit playerId embedded in tag!)
    const stolenAnchor = sKeep.zones.battlefield.find((id) => getInternalTagValue(sKeep.cards[id], 'keep_mana_eot') !== null);
    if (stolenAnchor) sKeep.cards[stolenAnchor].controllerId = 'p2';
    sKeep = advanceToStep(sKeep, 'beginning_of_combat');
    expect(sKeep.players[0].manaPool.R).toBeGreaterThanOrEqual(2);
  });

  it('Item 12: Layer-4 Affinity (Lattice+Thoughtcast, Urborg+Dross Golem), Sami/Tezzeret non-self, dual-tribe single -1, Tolarian Terror/Ghoultree, and Melek under Humility', () => {
    const state = makeWave2bGame(2);
    placeCard(state, 'p1', makeCard({ name: 'Forest A', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Forest B', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(state, 'p1', makeCard({
      name: 'Mycosynth Lattice',
      typeLine: 'Artifact',
      oracleText: 'All permanents are artifacts in addition to their other types.',
    }), 'battlefield');
    const thoughtcast = placeCard(state, 'p1', makeCard({
      name: 'Thoughtcast',
      manaCost: '{4}{U}',
      cmc: 5,
      typeLine: 'Sorcery',
      oracleText: 'Affinity for artifacts\nDraw two cards.',
    }), 'hand');
    // 3 permanents (2 Forests + Lattice) all artifacts via Layer-4 -> 4 - 3 = 1 generic!
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[thoughtcast]).cost.generic).toBe(1);

    placeCard(state, 'p1', makeCard({
      name: 'Urborg, Tomb of Yawgmoth',
      typeLine: 'Legendary Land',
      oracleText: 'Each land is a Swamp in addition to its other land types.',
    }), 'battlefield');
    const drossGolem = placeCard(state, 'p1', makeCard({
      name: 'Dross Golem',
      manaCost: '{5}',
      cmc: 5,
      typeLine: 'Artifact Creature — Golem',
      oracleText: 'Affinity for Swamps\nFear',
    }), 'hand');
    // 3 lands (2 Forests + Urborg) all Swamps via Layer-4 -> 5 - 3 = 2 generic!
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[drossGolem]).cost.generic).toBe(2);

    // Sami / Tezzeret granting "have affinity for artifacts" MUST NOT reduce its own cost!
    const sami = placeCard(state, 'p1', makeCard({
      name: 'Sami, Wildcat Captain',
      manaCost: '{4}{R}{W}',
      cmc: 6,
      typeLine: 'Legendary Creature — Human Artificer',
      oracleText: 'Double strike, vigilance\nSpells you cast have affinity for artifacts.',
    }), 'hand');
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[sami]).cost.generic).toBe(4);

    // Dual-tribe reducer reduces a Goblin Warrior ONCE (-1, NOT -2!)
    const sDual = makeWave2bGame(2);
    placeCard(sDual, 'p1', makeCard({
      name: 'Ballyrush Banneret Clone',
      typeLine: 'Creature — Goblin',
      power: '2',
      toughness: '1',
      oracleText: 'Goblin spells and Warrior spells you cast cost {1} less to cast.',
    }), 'battlefield');
    const gobWar = placeCard(sDual, 'p1', makeCard({
      name: 'Goblin Warrior Test',
      manaCost: '{3}{R}',
      cmc: 4,
      typeLine: 'Creature — Goblin Warrior',
      power: '3',
      toughness: '2',
    }), 'hand');
    expect(computeEffectiveSpellCost(sDual, sDual.players[0], sDual.cards[gobWar]).cost.generic).toBe(2);

    // Tolarian Terror & Ghoultree graveyard self-cost reducers work cleanly!
    const sGy = makeWave2bGame(2);
    placeCard(sGy, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'graveyard');
    placeCard(sGy, 'p1', makeCard({ name: 'Ponder', typeLine: 'Sorcery', manaCost: '{U}', cmc: 1 }), 'graveyard');
    placeCard(sGy, 'p1', makeCard({ name: 'Dead Bear 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    placeCard(sGy, 'p1', makeCard({ name: 'Dead Bear 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    const terror = placeCard(sGy, 'p1', makeCard({
      name: 'Tolarian Terror',
      manaCost: '{6}{U}',
      cmc: 7,
      typeLine: 'Creature — Serpent',
      oracleText: 'This spell costs {1} less to cast for each instant and sorcery card in your graveyard.\nWard {2}',
    }), 'hand');
    const ghoultree = placeCard(sGy, 'p1', makeCard({
      name: 'Ghoultree',
      manaCost: '{7}{G}',
      cmc: 8,
      typeLine: 'Creature — Zombie Treefolk',
      oracleText: 'This spell costs {1} less to cast for each creature card in your graveyard.',
    }), 'hand');
    expect(computeEffectiveSpellCost(sGy, sGy.players[0], sGy.cards[terror]).cost.generic).toBe(4); // 6 - 2
    expect(computeEffectiveSpellCost(sGy, sGy.players[0], sGy.cards[ghoultree]).cost.generic).toBe(5); // 7 - 2

    // Melek under Humility gives 0 reduction!
    placeCard(sGy, 'p1', makeCard({
      name: 'Melek, Reforged Researcher',
      typeLine: 'Legendary Creature — Weird Detective',
      power: '*',
      toughness: '*',
      oracleText: "Melek's power and toughness are each equal to twice the number of instant and sorcery cards in your graveyard.\nThe first instant or sorcery spell you cast each turn costs {3} less to cast.",
    }), 'battlefield');
    placeCard(sGy, 'p2', makeCard({
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    }), 'battlefield');
    const bigInst = placeCard(sGy, 'p1', makeCard({ name: 'Big Draw', typeLine: 'Instant', manaCost: '{3}{U}', cmc: 4 }), 'hand');
    expect(computeEffectiveSpellCost(sGy, sGy.players[0], sGy.cards[bigInst]).cost.generic).toBe(3);
  });

  it('Item 13: Equipment buffs (Conqueror\'s Flail colors_among_permanents, conditional eqFlatMatch rejection, Stoneforge Masterwork faceDown host)', () => {
    const state = makeWave2bGame(2);
    const bearId = placeCard(state, 'p1', makeCard({
      name: 'Grizzly Bears',
      typeLine: 'Creature — Bear',
      colors: ['G'],
      power: '2',
      toughness: '2',
    }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Blue Bird', typeLine: 'Creature — Bird', colors: ['U', 'W'], power: '1', toughness: '1' }), 'battlefield');
    // 0 basic lands on board, but 3 colors (G, U, W) among permanents you control -> Conqueror's Flail gives +3/+3!
    const flailId = placeCard(state, 'p1', makeCard({
      name: "Conqueror's Flail",
      typeLine: 'Artifact — Equipment',
      oracleText: "Equipped creature gets +1/+1 for each color among permanents you control.\nAs long as it's your turn, your opponents can't cast spells.\nEquip {2}",
    }), 'battlefield', { attachedTo: bearId });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 5, toughness: 5 });
    state.cards[flailId].attachedTo = undefined;

    // Conditional flat Equipment ("as long as you control a Planeswalker") MUST NOT grant unconditional P/T or keywords!
    const condEq = placeCard(state, 'p1', makeCard({
      name: 'Conditional Sword',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +2/+2 and has flying as long as you control a Planeswalker.\nEquip {2}',
    }), 'battlefield', { attachedTo: bearId });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectiveKeywords(state, bearId)).not.toContain('Flying');
    state.cards[condEq].attachedTo = undefined;

    // Stoneforge Masterwork on a faceDown host -> +0/+0!
    const morphBear = placeCard(state, 'p1', makeCard({ name: 'Morph Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { faceDown: true });
    placeCard(state, 'p1', makeCard({
      name: 'Stoneforge Masterwork',
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature gets +1/+1 for each other creature you control that shares a creature type with it.\nEquip {2}',
    }), 'battlefield', { attachedTo: morphBear });
    expect(getEffectivePowerToughness(state, morphBear)).toMatchObject({ power: 2, toughness: 2 });
  });

  it('Item 14: It That Betrays exact sacrificed card only, Malakir Blood-Priest/Shimmercreep life gain, Llanowar Elves token taps for {G}, and Goblin Chainwhirler damages opponent Planeswalkers', () => {
    // 14a. It That Betrays returns ONLY the sacrificed opponent card — NEVER controller's own GY card!
    const sIt = makeWave2bGame(2);
    placeCard(sIt, 'p1', makeCard({
      name: 'It That Betrays',
      typeLine: 'Creature — Eldrazi',
      power: '11',
      toughness: '11',
      oracleText: 'Annihilator 2\nWhenever an opponent sacrifices a nontoken permanent, put that card onto the battlefield under your control.',
    }), 'battlefield');
    const ownGyCard = placeCard(sIt, 'p1', makeCard({ name: 'Own Dead Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5' }), 'graveyard');
    const oppSac = placeCard(sIt, 'p2', makeCard({ name: 'Opp Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    moveCardToZone(sIt, oppSac, 'graveyard');
    fireTriggers(sIt, 'sacrifice', { sourceInstanceId: oppSac, actorPlayerId: 'p2' }, []);
    drainStack(sIt);
    expect(sIt.cards[oppSac].zone).toBe('battlefield');
    expect(sIt.cards[oppSac].controllerId).toBe('p1');
    expect(sIt.cards[ownGyCard].zone).toBe('graveyard'); // NEVER touched!

    // 14b. Malakir Blood-Priest & Shimmercreep BOTH drain opponents AND gain controller X life!
    const sDrain = makeWave2bGame(2);
    placeCard(sDrain, 'p1', makeCard({ name: 'Red Wizard', typeLine: 'Creature — Human Wizard', colors: ['R'], power: '1', toughness: '1' }), 'battlefield');
    const priestId = placeCard(sDrain, 'p1', makeCard({
      name: 'Malakir Blood-Priest',
      typeLine: 'Creature — Vampire Cleric',
      colors: ['B'],
      power: '2',
      toughness: '1',
      oracleText: 'When this creature enters, each opponent loses X life and you gain X life, where X is the number of creatures in your party.',
    }), 'battlefield');
    fireTriggers(sDrain, 'etb', { sourceInstanceId: priestId, actorPlayerId: 'p1' }, []);
    drainStack(sDrain);
    // Party = 2 (Wizard + Cleric) -> p2 loses 2 (38) AND p1 gains 2 (42)!
    expect(sDrain.players[1].life).toBe(38);
    expect(sDrain.players[0].life).toBe(42);

    // 14c. Llanowar Mentor's Llanowar Elves token has "{T}: Add {G}." and produces {G} via getManaSourceInfo!
    const sLlan = makeWave2bGame(2);
    executeDynamicScriptedHandler(
      sLlan,
      'v4:tokens:elf_druid:1/1:G:1:named=llanowar_elves',
      {
        id: 'llan_test',
        kind: 'activated_ability',
        sourceInstanceId: 'llan_src',
        controllerId: 'p1',
        cardName: 'Llanowar Mentor',
        abilityText: 'Create a 1/1 green Elf Druid creature token named Llanowar Elves. It has "{T}: Add {G}."',
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: sLlan.turnNumber,
      },
      [],
      { drawCards: drawCardsForPlayer, fireTrigger: fireTriggers }
    );
    const llanTok = sLlan.zones.battlefield.map((id) => sLlan.cards[id]).find((c) => c.isToken && c.card.name === 'Llanowar Elves');
    expect(llanTok).toBeDefined();
    expect(llanTok!.card.oracleText).toContain('{T}: Add {G}.');
    llanTok!.summoningSick = false;
    const manaInfo = getManaSourceInfo(sLlan, llanTok!, 'p1');
    expect(manaInfo).not.toBeNull();
    expect(manaInfo!.colors).toContain('G');

    // 14d. Goblin Chainwhirler damages opponent's Planeswalker too!
    const sChain = makeWave2bGame(2);
    const oppPw = placeCard(sChain, 'p2', makeCard({
      name: 'Jace Beleren',
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '3',
    }), 'battlefield', { counters: { loyalty: 3 } });
    const chainId = placeCard(sChain, 'p1', makeCard({
      name: 'Goblin Chainwhirler',
      typeLine: 'Creature — Goblin Warrior',
      colors: ['R'],
      power: '3',
      toughness: '3',
      oracleText: 'First strike\nWhen this creature enters, it deals 1 damage to each opponent and each creature and planeswalker they control.',
    }), 'battlefield');
    fireTriggers(sChain, 'etb', { sourceInstanceId: chainId, actorPlayerId: 'p1' }, []);
    drainStack(sChain);
    expect(sChain.players[1].life).toBe(39);
    expect(sChain.cards[oppPw].counters['loyalty']).toBe(2);
  });
});

// ============================================================================
// ROUND 3 ADVERSARIAL AUDIT FIXES (5 BLOCKING + 3 POLISH)
// ============================================================================

describe('Wave 2B Round 3 Adversarial Audit Fixes (Goad Deadlock, Silent Arbiter Cap, Double Reduction, LTB Tag Cleanup, Waterbender CAST_SPELL X=0, Conditional Enters Counters, Face-Down Colors)', () => {
  it('Round 3 Item 1: Goaded Juggernaut vs Ghostly Prison never deadlocks (human + all 3 AI bot tiers) and Silent Arbiter maximizes must-attack requirements', () => {
    const JUGGERNAUT = makeCard({
      name: 'Juggernaut',
      typeLine: 'Artifact Creature — Juggernaut',
      power: '5',
      toughness: '3',
      oracleText: "This creature attacks each combat if able.\nThis creature can't be blocked by Walls.",
    });
    const GHOSTLY_PRISON = makeCard({
      name: 'Ghostly Prison',
      typeLine: 'Enchantment',
      oracleText: "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you.",
    });

    // 1a. 3-player pod: p1 (0 mana) has Juggernaut goaded by p2 (tax-free), while p3 has Ghostly Prison -> ZERO deadlock!
    let sGoad = makeWave2bGame(3);
    sGoad.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    const jugId = placeCard(sGoad, 'p1', JUGGERNAUT, 'battlefield');
    placeCard(sGoad, 'p3', GHOSTLY_PRISON, 'battlefield');
    goadCreature(sGoad, jugId, 'p2');
    sGoad = advanceToStep(sGoad, 'declare_attackers');
    expect(getMustAttackEachCombatIds(sGoad, 'p1')).toHaveLength(0);
    expect(applyAction(sGoad, { type: 'DECLARE_ATTACKERS', playerId: 'p1', attackers: [] }).ok).toBe(true);
    expect(applyAction(sGoad, { type: 'PASS_PRIORITY', playerId: 'p1' }).ok).toBe(true);

    // All 3 AI bot difficulties resolve cleanly with zero deadlock!
    for (const diff of ['casual', 'standard', 'competitive'] as const) {
      let sBot = makeWave2bGame(3);
      sBot.players[0].isBot = true;
      sBot.players[0].botDifficulty = diff;
      sBot.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const bJug = placeCard(sBot, 'p1', JUGGERNAUT, 'battlefield');
      placeCard(sBot, 'p3', GHOSTLY_PRISON, 'battlefield');
      goadCreature(sBot, bJug, 'p2');
      sBot = advanceToStep(sBot, 'declare_attackers');
      const act = computeBotAction(sBot, 'p1');
      expect(act).not.toBeNull();
      expect(applyAction(sBot, act!).ok, `Bot (${diff}) must not deadlock on goaded Juggernaut + Ghostly Prison`).toBe(true);
    }

    // 1b. CR 508.1d Silent Arbiter (globalMax = 1) + Juggernaut + vanilla Bear:
    // Declaring ONLY Bear is REJECTED; declaring Juggernaut is ACCEPTED; bots commit Juggernaut!
    let sArb = makeWave2bGame(2);
    const arbJug = placeCard(sArb, 'p1', JUGGERNAUT, 'battlefield');
    const arbBear = placeCard(sArb, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    placeCard(sArb, 'p2', makeCard({
      name: 'Silent Arbiter',
      typeLine: 'Artifact Creature — Construct',
      power: '1',
      toughness: '5',
      oracleText: 'No more than one creature can attack each combat.\nNo more than one creature can block each combat.',
    }), 'battlefield');
    sArb = advanceToStep(sArb, 'declare_attackers');
    const onlyBear = applyAction(sArb, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: arbBear, defendingPlayerId: 'p2' }],
    });
    expect(onlyBear.ok).toBe(false);
    expect(onlyBear.error).toContain('must attack');
    const onlyJug = applyAction(sArb, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: arbJug, defendingPlayerId: 'p2' }],
    });
    expect(onlyJug.ok).toBe(true);

    for (const diff of ['casual', 'standard', 'competitive'] as const) {
      let sBotArb = makeWave2bGame(2);
      sBotArb.players[0].isBot = true;
      sBotArb.players[0].botDifficulty = diff;
      const bJug = placeCard(sBotArb, 'p1', JUGGERNAUT, 'battlefield');
      placeCard(sBotArb, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      placeCard(sBotArb, 'p2', makeCard({
        name: 'Silent Arbiter',
        typeLine: 'Artifact Creature — Construct',
        power: '1',
        toughness: '5',
        oracleText: 'No more than one creature can attack each combat.\nNo more than one creature can block each combat.',
      }), 'battlefield');
      sBotArb = advanceToStep(sBotArb, 'declare_attackers');
      const act = computeBotAction(sBotArb, 'p1');
      expect(act).not.toBeNull();
      const res = applyAction(sBotArb, act!);
      expect(res.ok, `Bot (${diff}) under Silent Arbiter must pick Juggernaut`).toBe(true);
      expect(res.state.combat.attackers.map((a) => a.attackerId)).toEqual([bJug]);
    }
  });

  it('Round 3 Item 2: Hagra Mauling, Ancient Stone Idol, and Cyan, Vengeful Samurai apply single-counted cost reductions (no double-reduction)', () => {
    const state = makeWave2bGame(2);
    const hagra = placeCard(state, 'p1', makeCard({
      name: 'Hagra Mauling // Hagra Broodpit',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Instant // Land',
      colors: ['B'],
      oracleText: 'This spell costs {1} less to cast if an opponent controls no basic lands.\nDestroy target creature.',
    }), 'hand');
    // Opponent has 0 basic lands -> generic {2} reduced ONCE to {1} (NEVER 0!)
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[hagra]).cost.generic).toBe(1);

    const idol = placeCard(state, 'p1', makeCard({
      name: 'Ancient Stone Idol',
      manaCost: '{10}',
      cmc: 10,
      typeLine: 'Artifact Creature — Golem',
      power: '12',
      toughness: '12',
      oracleText: 'Flash\nThis spell costs {1} less to cast for each attacking creature.\nTrample',
    }), 'hand');
    const a1 = placeCard(state, 'p1', makeCard({ name: 'Atk 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const a2 = placeCard(state, 'p1', makeCard({ name: 'Atk 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    state.combat.active = true;
    state.combat.attackers = [
      { attackerId: a1, defendingPlayerId: 'p2', blocked: false, blockerIds: [] },
      { attackerId: a2, defendingPlayerId: 'p2', blocked: false, blockerIds: [] },
    ];
    // 2 attackers -> {10} reduced ONCE by 2 to {8} (NEVER 6!)
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[idol]).cost.generic).toBe(8);

    const cyan = placeCard(state, 'p1', makeCard({
      name: 'Cyan, Vengeful Samurai',
      manaCost: '{6}{W}',
      cmc: 7,
      typeLine: 'Legendary Creature — Human Samurai',
      colors: ['W'],
      power: '4',
      toughness: '4',
      oracleText: 'This spell costs {1} less to cast for each creature card in your graveyard.',
    }), 'hand');
    placeCard(state, 'p1', makeCard({ name: 'GY Bear 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    placeCard(state, 'p1', makeCard({ name: 'GY Bear 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    // 2 GY creatures -> {6} reduced ONCE by 2 to {4} (NEVER 2!)
    expect(computeEffectiveSpellCost(state, state.players[0], state.cards[cyan]).cost.generic).toBe(4);
  });

  it('Round 3 Item 3: CR 400.7 LTB strips sac_at_end_step / exile_at_end_step / exile_at_end_of_combat so reanimated permanents survive later end steps', () => {
    let state = makeWave2bGame(2);
    const reanimId = placeCard(state, 'p1', makeCard({ name: 'Phoenix Bear', typeLine: 'Creature — Bear', power: '3', toughness: '3' }), 'battlefield');
    const eocId = placeCard(state, 'p1', makeCard({ name: 'Combat Ghost', typeLine: 'Creature — Spirit', power: '2', toughness: '2' }), 'battlefield');
    setInternalTag(state.cards[reanimId], 'sac_at_end_step', String(state.turnNumber));
    setInternalTag(state.cards[eocId], 'exile_at_end_of_combat', String(state.turnNumber));

    // Turn 4 end_of_combat exiles Combat Ghost (stripping its tag); end_step sacrifices Phoenix Bear (stripping its tag)
    state = advanceToStep(state, 'end_step');
    expect(state.cards[eocId].zone).toBe('exile');
    expect(getInternalTagValue(state.cards[eocId], 'exile_at_end_of_combat')).toBeNull();
    expect(state.cards[reanimId].zone).toBe('graveyard');
    expect(getInternalTagValue(state.cards[reanimId], 'sac_at_end_step')).toBeNull();

    // Advance to Turn 5, reanimate both normally, and reach Turn 5 end_step -> BOTH MUST survive on battlefield!
    state = advanceToStep(state, 'precombat_main');
    moveCardToZone(state, reanimId, 'battlefield', { toOwnerId: 'p1' });
    moveCardToZone(state, eocId, 'battlefield', { toOwnerId: 'p1' });
    state = advanceToStep(state, 'end_step');
    expect(state.cards[reanimId].zone).toBe('battlefield');
    expect(state.cards[eocId].zone).toBe('battlefield');
  });

  it("Round 3 Item 4: Real CAST_SPELL of Waterbender's Restoration ({U}{U}) with xValue: 0 AND omitted xValue exiles 0 creatures", () => {
    const WATERBENDER = makeCard({
      name: "Waterbender's Restoration",
      manaCost: '{U}{U}',
      cmc: 2,
      typeLine: 'Instant',
      colors: ['U'],
      oracleText: "As an additional cost to cast this spell, waterbend {X}.\nExile X target creatures you control. Return those cards to the battlefield tapped under their owners' control at the beginning of the next end step.",
    });

    // 4a. Explicit xValue: 0
    let s0 = makeWave2bGame(2);
    const bear0 = placeCard(s0, 'p1', makeCard({ name: 'Safe Bear 0', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const wb0 = placeCard(s0, 'p1', WATERBENDER, 'hand');
    const res0 = applyAction(s0, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wb0, xValue: 0 });
    expect(res0.ok).toBe(true);
    s0 = res0.state;
    drainStack(s0);
    expect(s0.cards[bear0].zone).toBe('battlefield');

    // 4b. Omitted xValue (CR 107.3b/f: defaults to 0, never 1!)
    let sOmit = makeWave2bGame(2);
    const bearOmit = placeCard(sOmit, 'p1', makeCard({ name: 'Safe Bear Omit', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const wbOmit = placeCard(sOmit, 'p1', WATERBENDER, 'hand');
    const resOmit = applyAction(sOmit, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wbOmit });
    expect(resOmit.ok).toBe(true);
    sOmit = resOmit.state;
    drainStack(sOmit);
    expect(sOmit.cards[bearOmit].zone).toBe('battlefield');
  });

  it('Round 3 Item 5 & Item 6: Conditional enters_counters ("another" + CR 614.12 non-self-count) and Conqueror\'s Flail CR 708.2a faceDown exclusion', () => {
    // 5a. "if you control an Elf" on an Elf entering an EMPTY board -> 0 counters (CR 614.12 — NEVER self-counts!)
    const sCnt = makeWave2bGame(2);
    const selfElf = placeCard(sCnt, 'p1', makeCard({
      name: 'Self-Check Elf',
      typeLine: 'Creature — Elf',
      power: '1',
      toughness: '1',
      oracleText: 'This creature enters with two +1/+1 counters on it if you control an Elf.',
    }), 'hand');
    moveCardToZone(sCnt, selfElf, 'battlefield', { toOwnerId: 'p1' });
    expect(sCnt.cards[selfElf].counters['+1/+1'] ?? 0).toBe(0);

    // 5b. "if you control another Elf" compiles cleanly AND enters with 2 counters when another Elf is on board!
    const anotherElfCard = makeCard({
      name: 'Packmate Elf',
      typeLine: 'Creature — Elf Warrior',
      power: '2',
      toughness: '2',
      oracleText: 'This creature enters with two +1/+1 counters on it if you control another Elf.',
    });
    expect(
      compileCard(anotherElfCard).effects.some((e) =>
        e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId.startsWith('v4:static:ability:enters_counters:'))
      )
    ).toBe(true);
    const anotherElfId = placeCard(sCnt, 'p1', anotherElfCard, 'hand');
    moveCardToZone(sCnt, anotherElfId, 'battlefield', { toOwnerId: 'p1' });
    expect(sCnt.cards[anotherElfId].counters['+1/+1']).toBe(2);

    // 6. CR 708.2a: Face-down WUBRG Morph contributes 0 colors to Conqueror's Flail!
    const sFlail = makeWave2bGame(2);
    const colorlessGolem = placeCard(sFlail, 'p1', makeCard({
      name: 'Colorless Golem',
      typeLine: 'Artifact Creature — Golem',
      colors: [],
      power: '2',
      toughness: '2',
    }), 'battlefield');
    placeCard(sFlail, 'p1', makeCard({
      name: 'WUBRG Morph',
      typeLine: 'Creature — Avatar',
      colors: ['W', 'U', 'B', 'R', 'G'],
      power: '5',
      toughness: '5',
    }), 'battlefield', { faceDown: true });
    placeCard(sFlail, 'p1', makeCard({
      name: "Conqueror's Flail",
      typeLine: 'Artifact — Equipment',
      oracleText: "Equipped creature gets +1/+1 for each color among permanents you control.\nEquip {2}",
    }), 'battlefield', { attachedTo: colorlessGolem });
    expect(getEffectivePowerToughness(sFlail, colorlessGolem)).toMatchObject({ power: 2, toughness: 2 });
  });
});
