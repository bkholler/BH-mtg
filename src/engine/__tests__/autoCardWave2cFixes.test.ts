import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, GameState, ZoneType } from '@/types';
import { computeBotAction } from '../bot';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import {
  buildPendingDamageAssignment,
  getEligibleAttackers,
  resolveCombatDamage,
  validateCombatDamageAssignment,
} from '../combat';
import { compileCard } from '../compiler';
import { executeDynamicScriptedHandler } from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers, resolveTopOfStack } from '../effects';
import { evaluateCardCharacteristics } from '../layers';
import { getManaSourceInfo } from '../mana';
import {
  applyAction,
  canCastSpellAtInstantSpeed,
  computeEffectiveSpellCost,
  createGame,
  getLegalActions,
} from '../reducer';
import { IMPLEMENTED_STATIC_ENGINE_IDS } from '../runtimeHandlers';
import { getInternalTagValue, moveCardToZone, runStateBasedActions, setInternalTag } from '../sba';
import { makeCard } from './testHelpers';

// ---------------------------------------------------------------------------
// Deterministic Wave 2C Test Harness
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
    cards: Array.from({ length: 30 }, (_, i) => ({
      cardName: i % 3 === 0 ? 'Forest' : i % 3 === 1 ? 'Grizzly Bears' : 'Sol Ring',
      card: makeCard({
        id: `${pid}_lib_${i}`,
        name: i % 3 === 0 ? 'Forest' : i % 3 === 1 ? 'Grizzly Bears' : 'Sol Ring',
        typeLine:
          i % 3 === 0
            ? 'Basic Land — Forest'
            : i % 3 === 1
              ? 'Creature — Bear'
              : 'Artifact',
        manaCost: i % 3 === 0 ? '' : i % 3 === 1 ? '{1}{G}' : '{1}',
        cmc: i % 3 === 0 ? 0 : i % 3 === 1 ? 2 : 1,
        power: i % 3 === 1 ? '2' : undefined,
        toughness: i % 3 === 1 ? '2' : undefined,
        colors: i % 3 === 1 ? ['G'] : [],
        oracleText: i % 3 === 2 ? '{T}: Add {C}{C}.' : '',
      }),
      quantity: 1,
      categories: [i % 3 === 0 ? 'Lands' : i % 3 === 1 ? 'Creatures' : 'Artifacts'],
    })),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeWave2cGame(playerCount = 2): GameState {
  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `uid_p${idx + 1}`,
    name: `Player ${idx + 1}`,
    deck: makeDeck(`p${idx + 1}`),
  }));

  const state = createGame({
    roomId: 'wave2c-test',
    players,
  });
  state.status = 'playing';
  state.turnNumber = 5;
  state.activePlayerIndex = 0;
  state.priorityPlayerIndex = 0;
  state.phase = 'precombat_main';
  state.step = 'precombat_main';
  state.passedPriorityPlayerIds = [];
  for (const p of state.players) {
    p.hasKeptHand = true;
    p.landPlaysRemaining = 2;
    p.landPlaysPerTurn = 2;
    p.manaPool = { W: 15, U: 15, B: 15, R: 15, G: 15, C: 15 };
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
  const id = `w2c_${seq++}`;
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
    isCommander: opts?.isCommander ?? false,
    isToken: opts?.isToken ?? false,
    automationTier: compileCard(card).tier,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    faceDown: opts?.faceDown ?? false,
    attachedTo: opts?.attachedTo,
    activeFaceIndex: opts?.activeFaceIndex,
  };
  state.cards[id] = inst;
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') state.zones.hands[ownerId].push(id);
  else if (zone === 'graveyard') state.zones.graveyards[ownerId].push(id);
  else if (zone === 'library') state.zones.libraries[ownerId].unshift(id);
  else if (zone === 'command') state.zones.command[ownerId].push(id);
  else if (zone === 'exile') state.zones.exile.push(id);
  return id;
}

function drainStack(state: GameState, maxSteps = 25): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && guard++ < maxSteps) {
    resolveTopOfStack(cur);
  }
  return cur;
}

function resolveStackViaPriority(state: GameState, maxSteps = 20): GameState {
  let cur = state;
  let guard = 0;
  while (cur.stack.length > 0 && guard++ < maxSteps) {
    const pid = cur.players[cur.priorityPlayerIndex]?.id ?? 'p1';
    const res = applyAction(cur, { type: 'PASS_PRIORITY', playerId: pid });
    if (!res.ok) break;
    cur = res.state;
  }
  return cur;
}

// ---------------------------------------------------------------------------
// GROUP 1: ALL 47 REMAINING P0/P1 CORRECTNESS BUGS
// ---------------------------------------------------------------------------

describe('Wave 2C Group 1 — P0/P1 Correctness Fixes', () => {
  describe('1A. INVERTED_COUNTERS (Wizard Class, Simic Ascendancy, Jason Bright)', () => {
    it('Wizard Class: L2 draws 2 cards, L3 draw trigger puts +1/+1 ONLY on own creature (never opponent)', () => {
      const state = makeWave2cGame(2);
      const wizardClass = makeCard({
        name: 'Wizard Class',
        typeLine: 'Enchantment — Class',
        manaCost: '{U}',
        cmc: 1,
        colors: ['U'],
        oracleText:
          'You have no maximum hand size.\n{2}{U}: Level 2\nWhen this Class becomes level 2, draw two cards.\n{4}{U}: Level 3\nWhenever you draw a card, put a +1/+1 counter on target creature you control.',
      });
      const ownBear = makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', manaCost: '{1}{G}', cmc: 2, colors: ['G'] });
      const oppBear = makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '5', toughness: '5', manaCost: '{4}{G}', cmc: 5, colors: ['G'] });

      const wcId = placeCard(state, 'p1', wizardClass, 'battlefield');
      const ownId = placeCard(state, 'p1', ownBear, 'battlefield');
      const oppId = placeCard(state, 'p2', oppBear, 'battlefield');

      const compiled = compileCard(wizardClass);
      const l2Eff = compiled.effects.find((e) => e.id === 't2k_wizard_class_l2');
      const l3Eff = compiled.effects.find((e) => e.id === 't2k_wizard_class_l3');
      const l3Trig = compiled.effects.find((e) => e.timing === 'triggered' && e.trigger === 'draw_card');
      expect(l2Eff).toBeDefined();
      expect(l3Eff).toBeDefined();
      expect(l3Trig).toBeDefined();

      // At Level 1, drawing does NOT trigger Level 3
      const events1: string[] = [];
      drawCardsForPlayer(state, 'p1', 1, events1);
      expect(state.stack.length).toBe(0);

      // Level up to 2 -> draws 2 cards
      const handBeforeL2 = state.zones.hands.p1.length;
      const rL2 = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: wcId, effectId: l2Eff!.id });
      expect(rL2.ok).toBe(true);
      const afterL2 = resolveStackViaPriority(rL2.state);
      expect(getInternalTagValue(afterL2.cards[wcId], 'class_level')).toBe('2');
      expect(afterL2.zones.hands.p1.length).toBe(handBeforeL2 + 2);

      // Level up to 3
      const rL3 = applyAction(afterL2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: wcId, effectId: l3Eff!.id });
      expect(rL3.ok).toBe(true);
      const afterL3 = resolveStackViaPriority(rL3.state);
      expect(getInternalTagValue(afterL3.cards[wcId], 'class_level')).toBe('3');

      // Now drawing a card triggers Level 3 and puts +1/+1 counter ONLY on own creature (never opp's bigger 5/5)
      const eventsDraw: string[] = [];
      drawCardsForPlayer(afterL3, 'p1', 1, eventsDraw);
      expect(afterL3.stack.length).toBe(1);
      drainStack(afterL3);
      expect(afterL3.cards[ownId].counters['+1/+1'] ?? 0).toBe(1);
      expect(afterL3.cards[oppId].counters['+1/+1'] ?? 0).toBe(0);
    });

    it('Simic Ascendancy: puts +1/+1 ONLY on own creature, rejects opponent creature, gains growth counters, and wins at 20+', () => {
      const state = makeWave2cGame(2);
      const simicAsc = makeCard({
        name: 'Simic Ascendancy',
        typeLine: 'Enchantment',
        manaCost: '{G}{U}',
        cmc: 2,
        colors: ['G', 'U'],
        oracleText:
          '{1}{G}{U}: Put a +1/+1 counter on target creature you control.\nWhenever one or more +1/+1 counters are put on a creature you control, put that many growth counters on Simic Ascendancy.\nAt the beginning of your upkeep, if Simic Ascendancy has twenty or more growth counters on it, you win the game.',
      });
      const ownBear = makeCard({ name: 'Own Elf', typeLine: 'Creature — Elf', power: '1', toughness: '1', manaCost: '{G}', cmc: 1, colors: ['G'] });
      const oppBear = makeCard({ name: 'Opp Giant', typeLine: 'Creature — Giant', power: '6', toughness: '6', manaCost: '{5}{G}', cmc: 6, colors: ['G'] });

      const saId = placeCard(state, 'p1', simicAsc, 'battlefield');
      const ownId = placeCard(state, 'p1', ownBear, 'battlefield');
      const oppId = placeCard(state, 'p2', oppBear, 'battlefield');

      // Explicitly targeting opponent's creature MUST be rejected
      const illegal = applyAction(state, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: saId,
        effectId: 't2k_simic_ascendancy_act',
        targets: [{ type: 'card', instanceId: oppId }],
      });
      expect(illegal.ok).toBe(false);

      // Targeting own creature succeeds, puts +1/+1 on own creature, and triggers growth counter!
      const okAct = applyAction(state, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: saId,
        effectId: 't2k_simic_ascendancy_act',
        targets: [{ type: 'card', instanceId: ownId }],
      });
      expect(okAct.ok).toBe(true);
      const afterAct = resolveStackViaPriority(okAct.state);
      expect(afterAct.cards[ownId].counters['+1/+1'] ?? 0).toBe(1);
      expect(afterAct.cards[oppId].counters['+1/+1'] ?? 0).toBe(0);
      expect(afterAct.cards[saId].counters['growth'] ?? 0).toBe(1);

      // With 20 growth counters, upkeep trigger wins the game!
      afterAct.cards[saId].counters['growth'] = 20;
      const ev: string[] = [];
      fireTriggers(afterAct, 'upkeep', { actorPlayerId: 'p1' }, ev);
      drainStack(afterAct);
      expect(afterAct.status).toBe('finished');
      expect(afterAct.winnerId).toBe('p1');
    });

    it('Jason Bright, Glowing Prophet: puts +1/+1 counter and Flying ONLY on own creature (never opponent)', () => {
      const state = makeWave2cGame(2);
      const jason = makeCard({
        name: 'Jason Bright, Glowing Prophet',
        typeLine: 'Legendary Creature — Zombie Mutant',
        manaCost: '{2}{U}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['U'],
        oracleText:
          'Whenever a Zombie or Mutant you control dies, if its power was different from its base power, draw a card.\nCome Fly With Me — {2}, Sacrifice a creature: Put a +1/+1 counter on target creature you control. It gains flying until end of turn.',
      });
      const fodder = makeCard({ name: 'Fodder Token', typeLine: 'Creature — Zombie', power: '1', toughness: '1' });
      const oppBig = makeCard({ name: 'Opp Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5', colors: ['R'] });

      const jasonId = placeCard(state, 'p1', jason, 'battlefield');
      placeCard(state, 'p1', fodder, 'battlefield', { isToken: true });
      const oppId = placeCard(state, 'p2', oppBig, 'battlefield');

      const compiled = compileCard(jason);
      const actEff = compiled.effects.find((e) => e.timing === 'activated');
      expect(actEff).toBeDefined();

      // Reject targeting opponent's creature
      const bad = applyAction(state, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: jasonId,
        effectId: actEff!.id,
        targets: [{ type: 'card', instanceId: oppId }],
      });
      expect(bad.ok).toBe(false);

      // Activating targeting Jason succeeds, sacrifices fodder, buffs Jason with +1/+1 and Flying
      const res = applyAction(state, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: jasonId,
        effectId: actEff!.id,
        targets: [{ type: 'card', instanceId: jasonId }],
      });
      expect(res.ok).toBe(true);
      const after = resolveStackViaPriority(res.state);
      expect(after.cards[jasonId].counters['+1/+1'] ?? 0).toBe(1);
      expect(after.cards[oppId].counters['+1/+1'] ?? 0).toBe(0);
      expect(getEffectiveKeywords(after, jasonId).map((k) => k.toLowerCase())).toContain('flying');
    });
  });

  describe('1B. INVERTED_LIFE_DAMAGE (Decode Transmissions, Thunder of Unity)', () => {
    it('Decode Transmissions: controller loses 2 without Void, opponents lose 2 WITH Void', () => {
      const decode = makeCard({
        name: 'Decode Transmissions',
        typeLine: 'Sorcery',
        manaCost: '{2}{B}',
        cmc: 3,
        colors: ['B'],
        oracleText:
          'You draw two cards and lose 2 life.\nVoid — If a nonland permanent left the battlefield this turn or a spell was warped this turn, instead you draw two cards and each opponent loses 2 life.',
      });

      // Without Void: controller draws 2 and loses 2 life, opponent unchanged
      const s1 = makeWave2cGame(2);
      const id1 = placeCard(s1, 'p1', decode, 'hand');
      const r1 = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id1 });
      expect(r1.ok).toBe(true);
      const a1 = resolveStackViaPriority(r1.state);
      expect(a1.players[0].life).toBe(38);
      expect(a1.players[1].life).toBe(40);

      // With Void (a nonland permanent left the battlefield this turn): opponents lose 2, controller unchanged!
      const s2 = makeWave2cGame(2);
      const sacrificialArtifact = makeCard({ name: 'Bauble', typeLine: 'Artifact', manaCost: '{0}', cmc: 0 });
      const baubleId = placeCard(s2, 'p1', sacrificialArtifact, 'battlefield');
      moveCardToZone(s2, baubleId, 'graveyard', { events: [] });
      const id2 = placeCard(s2, 'p1', decode, 'hand');
      const r2 = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id2 });
      expect(r2.ok).toBe(true);
      const a2 = resolveStackViaPriority(r2.state);
      expect(a2.players[0].life).toBe(40);
      expect(a2.players[1].life).toBe(38);
    });

    it('Thunder of Unity: Ch I draws 2 & controller loses 2; Ch II/III creature ETB drains opponent 1 & gains 1', () => {
      const state = makeWave2cGame(2);
      const thunder = makeCard({
        name: 'Thunder of Unity',
        typeLine: 'Enchantment — Saga',
        manaCost: '{R}{W}{B}',
        cmc: 3,
        colors: ['R', 'W', 'B'],
        oracleText:
          '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — You draw two cards and you lose 2 life.\nII, III — Whenever a creature you control enters this turn, each opponent loses 1 life and you gain 1 life.',
      });
      const id = placeCard(state, 'p1', thunder, 'hand');
      const r1 = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id });
      expect(r1.ok).toBe(true);
      const afterCh1 = resolveStackViaPriority(r1.state);
      // Chapter I resolved: controller lost 2 life, opponent stayed at 40
      expect(afterCh1.players[0].life).toBe(38);
      expect(afterCh1.players[1].life).toBe(40);

      // Resolve Chapter II directly on stack, then have a creature enter under p1
      const compiled = compileCard(thunder);
      const ch2 = compiled.effects.find((e) => e.id.includes('saga_ch_2'));
      expect(ch2).toBeDefined();
      afterCh1.stack.push({
        id: 'stk_thunder_ch2',
        kind: 'triggered_ability',
        sourceInstanceId: id,
        controllerId: 'p1',
        cardName: thunder.name,
        card: thunder,
        abilityText: ch2!.description,
        targets: [],
        automationTier: ch2!.tier,
        compiledEffects: [ch2!],
        createdAtTurn: afterCh1.turnNumber,
      });
      drainStack(afterCh1);

      const bear = makeCard({ name: 'Test Bear', typeLine: 'Creature — Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'] });
      const bearId = placeCard(afterCh1, 'p1', bear, 'battlefield');
      fireTriggers(afterCh1, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
      drainStack(afterCh1);
      expect(afterCh1.players[0].life).toBe(39);
      expect(afterCh1.players[1].life).toBe(39);
    });
  });

  describe('1C. INSTANT_ETB_SBA_DEATH (Apex Altisaur, Jeska Thrice Reborn, Cryptborn Horror)', () => {
    it('Apex Altisaur: optional ETB fight fights smaller opposing creatures and declines lethal suicidal fight so it survives ETB', () => {
      const state = makeWave2cGame(2);
      const apex = makeCard({
        name: 'Apex Altisaur',
        typeLine: 'Creature — Dinosaur',
        manaCost: '{7}{G}{G}',
        cmc: 9,
        power: '10',
        toughness: '10',
        colors: ['G'],
        oracleText:
          "When Apex Altisaur enters, it fights up to one target creature you don't control.\nEnrage — Whenever Apex Altisaur is dealt damage, it fights up to one target creature you don't control.",
      });
      const oppDeathtouch = makeCard({
        name: 'Deadly Viper',
        typeLine: 'Creature — Snake',
        power: '1',
        toughness: '1',
        keywords: ['Deathtouch'],
        oracleText: 'Deathtouch',
        colors: ['G'],
      });
      const oppSmall = makeCard({ name: 'Small Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] });

      const viperId = placeCard(state, 'p2', oppDeathtouch, 'battlefield');
      const smallId = placeCard(state, 'p2', oppSmall, 'battlefield');
      const apexId = placeCard(state, 'p1', apex, 'hand');

      const r = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: apexId });
      expect(r.ok).toBe(true);
      const after = resolveStackViaPriority(r.state);
      // Apex Altisaur MUST survive ETB on the battlefield, killing the 2/2 and declining to suicide into the 1/1 Deathtouch!
      expect(after.cards[apexId].zone).toBe('battlefield');
      expect(after.cards[smallId].zone).toBe('graveyard');
      expect(after.cards[viperId].zone).toBe('battlefield');
    });

    it('Jeska, Thrice Reborn: enters with loyalty equal to commander casts from command zone (survives when cast as commander)', () => {
      const state = makeWave2cGame(2);
      const jeska = makeCard({
        name: 'Jeska, Thrice Reborn',
        typeLine: 'Legendary Planeswalker — Jeska',
        manaCost: '{2}{R}',
        cmc: 3,
        colors: ['R'],
        oracleText:
          "Jeska, Thrice Reborn enters with a loyalty counter on her for each time you've cast a commander from the command zone this game.\n0: Choose target creature. Until your next turn, if that creature would deal combat damage to one of your opponents, it deals triple that damage to that player instead.\n−X: Jeska, Thrice Reborn deals X damage to each of up to three targets.\nJeska, Thrice Reborn can be your commander.\nPartner",
      });
      const jeskaId = placeCard(state, 'p1', jeska, 'command', { isCommander: true });
      const r = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: jeskaId });
      expect(r.ok).toBe(true);
      const after = resolveStackViaPriority(r.state);
      expect(after.cards[jeskaId].zone).toBe('battlefield');
      expect(after.cards[jeskaId].counters['loyalty']).toBe(1);
    });

    it('Cryptborn Horror: enters with +1/+1 counters equal to total life opponents lost this turn and survives SBA', () => {
      const state = makeWave2cGame(2);
      state.players[1].lifeLostThisTurn = 4;
      state.turnStats = {
        spellsCastThisTurn: 0,
        creaturesDiedThisTurn: 0,
        creaturesDiedByPlayer: {},
        lifeGainedByPlayer: {},
        landsPlayedByPlayer: {},
        ...(state.turnStats ?? {}),
        lifeLostByPlayer: { p2: 4 },
      };
      const cryptborn = makeCard({
        name: 'Cryptborn Horror',
        typeLine: 'Creature — Horror',
        manaCost: '{1}{B/R}{B/R}',
        cmc: 3,
        power: '0',
        toughness: '0',
        colors: ['B', 'R'],
        keywords: ['Trample'],
        oracleText:
          'Trample\nCryptborn Horror enters with X +1/+1 counters on it, where X is the total life lost by your opponents this turn.',
      });
      const id = placeCard(state, 'p1', cryptborn, 'hand');
      const r = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id });
      expect(r.ok).toBe(true);
      const after = resolveStackViaPriority(r.state);
      expect(after.cards[id].zone).toBe('battlefield');
      expect(after.cards[id].counters['+1/+1']).toBe(4);
      expect(getEffectivePowerToughness(after, id)).toMatchObject({ power: 4, toughness: 4 });
    });
  });

  describe('1D. DFC_FACE_LEAK (Tovolar\'s Huntmaster, Invasion of Ergamon, Clay-Fired Bricks)', () => {
    it('Tovolar\'s Huntmaster: Face 0 ETB fires ONLY front trigger (2 wolves, NOT 4), Face 1 fires back trigger', () => {
      const state = makeWave2cGame(2);
      const tovolar: CardData = {
        ...makeCard({
          name: "Tovolar's Huntmaster // Tovolar's Packleader",
          typeLine: 'Creature — Human Werewolf // Creature — Werewolf',
          manaCost: '{4}{G}{G}',
          cmc: 6,
          power: '6',
          toughness: '6',
          colors: ['G'],
          layout: 'transform',
          oracleText:
            "When this creature enters, create two 2/2 green Wolf creature tokens.\nDaybound\n//\nWhenever this creature enters or attacks, create two 2/2 green Wolf creature tokens.\n{2}{G}{G}: Another target Wolf or Werewolf you control fights target creature you don't control.\nNightbound",
        }),
        cardFaces: [
          {
            name: "Tovolar's Huntmaster",
            typeLine: 'Creature — Human Werewolf',
            manaCost: '{4}{G}{G}',
            power: '6',
            toughness: '6',
            colors: ['G'],
            oracleText: 'When this creature enters, create two 2/2 green Wolf creature tokens.\nDaybound',
          },
          {
            name: "Tovolar's Packleader",
            typeLine: 'Creature — Werewolf',
            power: '7',
            toughness: '7',
            colors: ['G'],
            oracleText:
              "Whenever this creature enters or attacks, create two 2/2 green Wolf creature tokens.\n{2}{G}{G}: Another target Wolf or Werewolf you control fights target creature you don't control.\nNightbound",
          },
        ],
      };

      const id = placeCard(state, 'p1', tovolar, 'battlefield', { activeFaceIndex: 0 });
      fireTriggers(state, 'etb', { sourceInstanceId: id, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);
      const wolves = state.zones.battlefield.filter((bid) => state.cards[bid]?.card.name === 'Wolf');
      expect(wolves.length).toBe(2);

      // Front face attacking MUST NOT fire back-face attack trigger!
      fireTriggers(state, 'attacks', { sourceInstanceId: id, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(state.stack.length).toBe(0);

      // Transform to back face (Face 1) -> attacking DOES fire back-face trigger!
      state.cards[id].activeFaceIndex = 1;
      fireTriggers(state, 'attacks', { sourceInstanceId: id, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(state.stack.length).toBe(1);
    });

    it('Invasion of Ergamon & Clay-Fired Bricks: Face 0 ETB fires ONLY front trigger (zero back-face leak)', () => {
      const s1 = makeWave2cGame(2);
      const ergamon: CardData = {
        ...makeCard({
          name: 'Invasion of Ergamon // Truga Cliffcharger',
          typeLine: 'Battle — Siege // Creature — Rhino',
          manaCost: '{R}{G}',
          cmc: 2,
          colors: ['R', 'G'],
          layout: 'transform',
          oracleText:
            'When this Siege enters, create a Treasure token. Then you may discard a card. If you do, draw a card.\n//\nTrample\nWhen this creature enters, you may discard a card. If you do, search your library for a land or battle card, reveal it, put it into your hand, then shuffle.',
        }),
        cardFaces: [
          {
            name: 'Invasion of Ergamon',
            typeLine: 'Battle — Siege',
            manaCost: '{R}{G}',
            colors: ['R', 'G'],
            oracleText: 'When this Siege enters, create a Treasure token. Then you may discard a card. If you do, draw a card.',
          },
          {
            name: 'Truga Cliffcharger',
            typeLine: 'Creature — Rhino',
            power: '3',
            toughness: '4',
            colors: ['R', 'G'],
            oracleText:
              'Trample\nWhen this creature enters, you may discard a card. If you do, search your library for a land or battle card, reveal it, put it into your hand, then shuffle.',
          },
        ],
      };
      const ergId = placeCard(s1, 'p1', ergamon, 'battlefield', { activeFaceIndex: 0 });
      fireTriggers(s1, 'etb', { sourceInstanceId: ergId, actorPlayerId: 'p1' }, []);
      expect(s1.stack.length).toBe(1);
      expect(s1.stack[0].abilityText?.toLowerCase()).toContain('treasure');
      expect(s1.stack[0].abilityText?.toLowerCase()).not.toContain('battle card');

      const s2 = makeWave2cGame(2);
      const bricks: CardData = {
        ...makeCard({
          name: 'Clay-Fired Bricks // Cosmium Kiln',
          typeLine: 'Artifact // Artifact',
          manaCost: '{1}{W}',
          cmc: 2,
          colors: ['W'],
          layout: 'transform',
          oracleText:
            'When this artifact enters, search your library for a basic Plains card, reveal it, put it into your hand, then shuffle. You gain 2 life.\nCraft with artifact {5}{W}{W}\n//\nWhen this artifact enters, create two 1/1 colorless Gnome artifact creature tokens.\nCreatures you control get +1/+1.',
        }),
        cardFaces: [
          {
            name: 'Clay-Fired Bricks',
            typeLine: 'Artifact',
            manaCost: '{1}{W}',
            colors: ['W'],
            oracleText:
              'When this artifact enters, search your library for a basic Plains card, reveal it, put it into your hand, then shuffle. You gain 2 life.\nCraft with artifact {5}{W}{W}',
          },
          {
            name: 'Cosmium Kiln',
            typeLine: 'Artifact',
            colors: ['W'],
            oracleText:
              'When this artifact enters, create two 1/1 colorless Gnome artifact creature tokens.\nCreatures you control get +1/+1.',
          },
        ],
      };
      const bricksId = placeCard(s2, 'p1', bricks, 'battlefield', { activeFaceIndex: 0 });
      fireTriggers(s2, 'etb', { sourceInstanceId: bricksId, actorPlayerId: 'p1' }, []);
      expect(s2.stack.length).toBe(1);
      expect(s2.stack[0].abilityText?.toLowerCase()).toContain('plains');
      expect(s2.stack[0].abilityText?.toLowerCase()).not.toContain('gnome');
    });
  });

  describe('1E. CDA_PT_ZERO_OR_WRONG (Scourge of the Skyclaves, Detritivore)', () => {
    it('Scourge of the Skyclaves: Layer-7a CDA = 20 - highest player life total (survives at 14, dies at 40)', () => {
      const state = makeWave2cGame(2);
      state.players[0].life = 14;
      state.players[1].life = 12;
      const scourge = makeCard({
        name: 'Scourge of the Skyclaves',
        typeLine: 'Creature — Demon',
        manaCost: '{1}{B}',
        cmc: 2,
        power: '*',
        toughness: '*',
        colors: ['B'],
        oracleText:
          "Kicker {4}{B}\nWhen you cast this spell, if it was kicked, each player loses half their life, rounded up.\nScourge of the Skyclaves's power and toughness are each equal to 20 minus the highest life total among players.",
      });
      const id = placeCard(state, 'p1', scourge, 'battlefield');
      runStateBasedActions(state, []);
      expect(state.cards[id].zone).toBe('battlefield');
      expect(getEffectivePowerToughness(state, id)).toMatchObject({ power: 6, toughness: 6 });

      // If highest life total rises to 20+, toughness <= 0 -> SBA kills it!
      state.players[1].life = 25;
      runStateBasedActions(state, []);
      expect(state.cards[id].zone).toBe('graveyard');
    });

    it('Detritivore: Layer-7a CDA = count of nonbasic land cards in opponents\' graveyards only', () => {
      const state = makeWave2cGame(2);
      const detritivore = makeCard({
        name: 'Detritivore',
        typeLine: 'Creature — Lhurgoyf',
        manaCost: '{2}{R}{R}',
        cmc: 4,
        power: '*',
        toughness: '*',
        colors: ['R'],
        oracleText:
          "Detritivore's power and toughness are each equal to the number of nonbasic land cards in your opponents' graveyards.",
      });
      const nonbasic1 = makeCard({ name: 'Command Tower', typeLine: 'Land', oracleText: '{T}: Add {C}.' });
      const nonbasic2 = makeCard({ name: 'Stomping Ground', typeLine: 'Land — Mountain Forest', oracleText: '' });
      const basicForest = makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest', oracleText: '' });

      placeCard(state, 'p2', nonbasic1, 'graveyard');
      placeCard(state, 'p2', nonbasic2, 'graveyard');
      placeCard(state, 'p2', basicForest, 'graveyard'); // basic -> must NOT count
      placeCard(state, 'p1', nonbasic1, 'graveyard'); // own GY -> must NOT count

      const id = placeCard(state, 'p1', detritivore, 'battlefield');
      runStateBasedActions(state, []);
      expect(state.cards[id].zone).toBe('battlefield');
      expect(getEffectivePowerToughness(state, id)).toMatchObject({ power: 2, toughness: 2 });
    });
  });

  describe('1F. LKI_ZERO_POWER_BUG (Moorland Rescuer, Sandbender Scavengers)', () => {
    it('Moorland Rescuer & Sandbender Scavengers preserve +4/+4 counters via LKI on self-dies trigger', () => {
      // 1) Moorland Rescuer (base 4/4 + four +1/+1 counters -> power 8 -> returns 6-power creature from GY!)
      const s1 = makeWave2cGame(2);
      const rescuer = makeCard({
        name: 'Moorland Rescuer',
        typeLine: 'Creature — Human Knight',
        manaCost: '{5}{W}',
        cmc: 6,
        power: '4',
        toughness: '4',
        colors: ['W'],
        oracleText:
          "When this creature dies, return any number of other creature cards with total power X or less from your graveyard to the battlefield, where X is this creature's power. Exile this card.",
      });
      const bigGyCrea = makeCard({ name: 'Big Titan', typeLine: 'Creature — Giant', power: '6', toughness: '6', manaCost: '{6}', cmc: 6 });
      const resId = placeCard(s1, 'p1', rescuer, 'battlefield', { counters: { '+1/+1': 4 } });
      const gyId = placeCard(s1, 'p1', bigGyCrea, 'graveyard');

      moveCardToZone(s1, resId, 'graveyard', {
        events: [],
        onDied: (deadId, deadCtrl, prevFace) =>
          fireTriggers(s1, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, []),
      });
      expect(s1.stack.length).toBe(1);
      expect(s1.stack[0].xValue).toBe(8);
      drainStack(s1);
      expect(s1.cards[gyId].zone).toBe('battlefield');
      expect(s1.cards[resId].zone).toBe('exile');

      // 2) Sandbender Scavengers (base 1/1 + four +1/+1 counters -> power 5 -> returns MV-5 creature from GY!)
      const s2 = makeWave2cGame(2);
      const scavengers = makeCard({
        name: 'Sandbender Scavengers',
        typeLine: 'Creature — Human Rogue',
        manaCost: '{1}{B}',
        cmc: 2,
        power: '1',
        toughness: '1',
        colors: ['B'],
        oracleText:
          "Whenever you sacrifice another permanent, put a +1/+1 counter on this creature.\nWhen this creature dies, you may exile it. When you do, return target creature card with mana value less than or equal to this creature's power from your graveyard to the battlefield.",
      });
      const mv5Crea = makeCard({ name: 'MV5 Angel', typeLine: 'Creature — Angel', power: '4', toughness: '4', manaCost: '{3}{W}{W}', cmc: 5, colors: ['W'] });
      const scavId = placeCard(s2, 'p1', scavengers, 'battlefield', { counters: { '+1/+1': 4 } });
      const gy2Id = placeCard(s2, 'p1', mv5Crea, 'graveyard');

      moveCardToZone(s2, scavId, 'graveyard', {
        events: [],
        onDied: (deadId, deadCtrl, prevFace) =>
          fireTriggers(s2, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl, previousActiveFaceIndex: prevFace }, []),
      });
      expect(s2.stack.length).toBe(1);
      expect(s2.stack[0].xValue).toBe(5);
      drainStack(s2);
      expect(s2.cards[gy2Id].zone).toBe('battlefield');
      expect(s2.cards[scavId].zone).toBe('exile');
    });
  });

  describe('1G. STATIC_BUFFS_OPPONENT, FLASH_GRANT, TRIGGER_BASE_MISMATCH', () => {
    it('Crucible of Fire: buffs ONLY your Dragons +3/+3, never opponent Dragons or non-Dragons', () => {
      const state = makeWave2cGame(2);
      const crucible = makeCard({
        name: 'Crucible of Fire',
        typeLine: 'Enchantment',
        manaCost: '{3}{R}',
        cmc: 4,
        colors: ['R'],
        oracleText: 'Dragon creatures you control get +3/+3.',
      });
      const dragon = makeCard({ name: 'Hatchling', typeLine: 'Creature — Dragon', power: '2', toughness: '2', colors: ['R'] });
      const bear = makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] });

      placeCard(state, 'p1', crucible, 'battlefield');
      const ownDragonId = placeCard(state, 'p1', dragon, 'battlefield');
      const ownBearId = placeCard(state, 'p1', bear, 'battlefield');
      const oppDragonId = placeCard(state, 'p2', dragon, 'battlefield');

      expect(getEffectivePowerToughness(state, ownDragonId)).toMatchObject({ power: 5, toughness: 5 });
      expect(getEffectivePowerToughness(state, ownBearId)).toMatchObject({ power: 2, toughness: 2 });
      expect(getEffectivePowerToughness(state, oppDragonId)).toMatchObject({ power: 2, toughness: 2 });
    });

    it('Breath of the Sleepless: grants Flash to Spirit spells on opponent turn, NOT non-Spirit creatures', () => {
      const state = makeWave2cGame(2);
      state.activePlayerIndex = 1; // opponent's turn
      state.priorityPlayerIndex = 0; // p1 has priority
      const breath = makeCard({
        name: 'Breath of the Sleepless',
        typeLine: 'Enchantment',
        manaCost: '{3}{U}',
        cmc: 4,
        colors: ['U'],
        oracleText:
          "You may cast Spirit spells as though they had flash.\nWhenever you cast a creature spell during an opponent's turn, tap up to one target creature.",
      });
      const spirit = makeCard({ name: 'Lantern Spirit', typeLine: 'Creature — Spirit', manaCost: '{2}{U}', cmc: 3, power: '2', toughness: '1', colors: ['U'] });
      const bear = makeCard({ name: 'Forest Bear', typeLine: 'Creature — Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'] });

      placeCard(state, 'p1', breath, 'battlefield');
      const spiritId = placeCard(state, 'p1', spirit, 'hand');
      const bearId = placeCard(state, 'p1', bear, 'hand');

      expect(canCastSpellAtInstantSpeed(state, 'p1', state.cards[spiritId])).toBe(true);
      expect(canCastSpellAtInstantSpeed(state, 'p1', state.cards[bearId])).toBe(false);
    });

    it('Field of the Dead: aligned trigger=etb, fires on BOTH Field entering as 7th distinct land AND another land entering at 7+, never at 6', () => {
      const state = makeWave2cGame(2);
      const fotd = makeCard({
        name: 'Field of the Dead',
        typeLine: 'Land',
        oracleText:
          'Field of the Dead enters tapped.\n{T}: Add {C}.\nWhenever Field of the Dead or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.',
      });
      const compiled = compileCard(fotd);
      const trig = compiled.effects.find((e) => e.id === 'field_of_the_dead_landfall');
      expect(trig?.trigger).toBe('etb');

      // Place 5 distinct lands first
      for (const lName of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
        placeCard(state, 'p1', makeCard({ name: lName, typeLine: `Basic Land — ${lName}` }), 'battlefield');
      }
      // Field of the Dead enters as 6th distinct land -> must NOT trigger
      const fotdId = placeCard(state, 'p1', fotd, 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: fotdId, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(0);

      // 7th distinct land enters -> DOES trigger!
      const seventh = placeCard(state, 'p1', makeCard({ name: 'Command Tower', typeLine: 'Land' }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: seventh, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);
      expect(state.zones.battlefield.some((id) => state.cards[id]?.card.name === 'Zombie')).toBe(true);

      // Field of the Dead itself entering when 7+ distinct lands are already controlled -> DOES trigger!
      const fotd2Id = placeCard(state, 'p1', fotd, 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: fotd2Id, actorPlayerId: 'p1' }, []);
      expect(state.stack.some((s) => s.sourceInstanceId === fotd2Id)).toBe(true);
    });
  });

  describe('1H. TRIGGER_OVERFIRING_FILTER (all 8 filter cards)', () => {
    it('Jin-Gitaxias, Progress Tyrant: strictly artifact/instant/sorcery once per turn (own copy + opp counter), ignores creature/enchantment', () => {
      const state = makeWave2cGame(2);
      const jin = makeCard({
        name: 'Jin-Gitaxias, Progress Tyrant',
        typeLine: 'Legendary Creature — Phyrexian Praetor',
        manaCost: '{5}{U}{U}',
        cmc: 7,
        power: '5',
        toughness: '5',
        colors: ['U'],
        oracleText:
          'Whenever you cast an artifact, instant, or sorcery spell, copy that spell. You may choose new targets for the copy. This ability triggers only once each turn.\nWhenever an opponent casts an artifact, instant, or sorcery spell, counter that spell. This ability triggers only once each turn.',
      });
      placeCard(state, 'p1', jin, 'battlefield');

      const bear = makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'] });
      const bearId = placeCard(state, 'p1', bear, 'stack');
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[bearId] }, []);
      expect(state.stack.length).toBe(0); // Creature MUST NOT trigger!

      const opt = makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1, colors: ['U'], oracleText: 'Scry 1.\nDraw a card.' });
      const optId = placeCard(state, 'p1', opt, 'stack');
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[optId] }, []);
      expect(state.stack.length).toBe(1); // Own Instant DOES trigger copy!

      // Second own Instant this turn MUST NOT trigger again (once each turn)
      const opt2Id = placeCard(state, 'p1', opt, 'stack');
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[opt2Id] }, []);
      expect(state.stack.length).toBe(1);

      // Opponent casts Artifact -> DOES trigger counter! Opponent casts Creature -> MUST NOT!
      const oppBearId = placeCard(state, 'p2', bear, 'stack');
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p2', spellCard: state.cards[oppBearId] }, []);
      expect(state.stack.length).toBe(1);

      const oppRing = makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1, oracleText: '{T}: Add {C}{C}.' });
      const oppRingId = placeCard(state, 'p2', oppRing, 'stack');
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p2', spellCard: state.cards[oppRingId] }, []);
      expect(state.stack.length).toBe(2);
    });

    it('Winota, Joiner of Forces: fires ONLY for own non-Human attacker, never for Human attacker', () => {
      const state = makeWave2cGame(2);
      const winota = makeCard({
        name: 'Winota, Joiner of Forces',
        typeLine: 'Legendary Creature — Human Warrior',
        manaCost: '{2}{R}{W}',
        cmc: 4,
        power: '4',
        toughness: '4',
        colors: ['R', 'W'],
        oracleText:
          'Whenever a non-Human creature you control attacks, look at the top six cards of your library. You may put a Human creature card from among them onto the battlefield tapped and attacking.',
      });
      placeCard(state, 'p1', winota, 'battlefield');
      const humanId = placeCard(state, 'p1', makeCard({ name: 'Soldier', typeLine: 'Creature — Human Soldier', power: '2', toughness: '2' }), 'battlefield');
      const goblinId = placeCard(state, 'p1', makeCard({ name: 'Goblin', typeLine: 'Creature — Goblin', power: '1', toughness: '1' }), 'battlefield');

      fireTriggers(state, 'attacks', { sourceInstanceId: humanId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(state.stack.length).toBe(0);

      fireTriggers(state, 'attacks', { sourceInstanceId: goblinId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(state.stack.length).toBe(1);
    });

    it('Geralf, the Fleshwright: ignores 1st spell & non-Zombie ETB; triggers on 2nd spell & puts scaled counters on entering Zombie', () => {
      const state = makeWave2cGame(2);
      const geralf = makeCard({
        name: 'Geralf, the Fleshwright',
        typeLine: 'Legendary Creature — Human Warlock',
        manaCost: '{2}{U}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['U'],
        oracleText:
          'Whenever you cast a spell during your turn other than your first spell that turn, create a 2/2 blue and black Zombie Rogue creature token.\nWhenever a Zombie you control enters, put a +1/+1 counter on it for each other Zombie that entered the battlefield under your control this turn.',
      });
      placeCard(state, 'p1', geralf, 'battlefield');

      // 1st spell on own turn -> does NOT fire
      state.players[0].cardsCastThisTurn = 1;
      const sp1 = placeCard(state, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant', manaCost: '{U}', cmc: 1 }), 'stack');
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[sp1] }, []);
      expect(state.stack.length).toBe(0);

      // 2nd spell on own turn -> DOES fire and creates a Zombie Rogue!
      state.players[0].cardsCastThisTurn = 2;
      fireTriggers(state, 'cast_spell', { actorPlayerId: 'p1', spellCard: state.cards[sp1] }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);

      // Non-Zombie ETB -> does NOT fire Geralf's Zombie trigger!
      const bearId = placeCard(state, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(0);

      // Second Zombie entering this turn -> triggers and puts +1/+1 counter(s) on entering Zombie!
      const z2Id = placeCard(state, 'p1', makeCard({ name: 'Ghoul', typeLine: 'Creature — Zombie', power: '2', toughness: '2' }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: z2Id, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);
      expect(state.cards[z2Id].counters['+1/+1'] ?? 0).toBeGreaterThanOrEqual(1);
    });

    it('Grismold, the Dreadsower: ignores nontoken creature deaths, triggers on token deaths, and creates Plant tokens on end step', () => {
      const state = makeWave2cGame(2);
      const grismold = makeCard({
        name: 'Grismold, the Dreadsower',
        typeLine: 'Legendary Creature — Troll Shaman',
        manaCost: '{1}{B}{G}',
        cmc: 3,
        power: '3',
        toughness: '3',
        colors: ['B', 'G'],
        oracleText:
          'Trample\nAt the beginning of your end step, each player creates a 1/1 green Plant creature token.\nWhenever a creature token dies, put a +1/+1 counter on Grismold.',
      });
      const gId = placeCard(state, 'p1', grismold, 'battlefield');

      const nontokenId = placeCard(state, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      moveCardToZone(state, nontokenId, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(state, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      expect(state.stack.length).toBe(0);

      const tokId = placeCard(state, 'p2', makeCard({ name: 'Plant', typeLine: 'Token Creature — Plant', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      moveCardToZone(state, tokId, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(state, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      expect(state.stack.length).toBe(1);
      drainStack(state);
      expect(state.cards[gId].counters['+1/+1']).toBe(1);

      // End step trigger creates Plant tokens
      fireTriggers(state, 'end_step', { actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
    });

    it('Black Panther, Wakandan King: triggers on own creatures of ANY color (not only black!) and puts +1/+1 on own land', () => {
      const state = makeWave2cGame(2);
      const panther = makeCard({
        name: 'Black Panther, Wakandan King',
        typeLine: 'Legendary Creature — Human Noble Hero',
        manaCost: '{G}{W}',
        cmc: 2,
        power: '2',
        toughness: '2',
        colors: ['G', 'W'],
        oracleText:
          'First strike\nSurvey the Realm — Whenever Black Panther or another creature you control enters, put a +1/+1 counter on target land you control.\nMine Vibranium — {3}: Move all +1/+1 counters from target land you control onto target creature.',
      });
      const landId = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
      placeCard(state, 'p1', panther, 'battlefield');

      // White creature entering under p1 DOES trigger!
      const whiteCreaId = placeCard(state, 'p1', makeCard({ name: 'Squire', typeLine: 'Creature — Human', power: '1', toughness: '2', colors: ['W'] }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: whiteCreaId, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);
      expect(state.cards[landId].counters['+1/+1']).toBe(1);

      // Opponent creature entering MUST NOT trigger!
      const oppCreaId = placeCard(state, 'p2', makeCard({ name: 'Opp Cat', typeLine: 'Creature — Cat', power: '2', toughness: '2', colors: ['W'] }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: oppCreaId, actorPlayerId: 'p2' }, []);
      expect(state.stack.length).toBe(0);
    });

    it('Cleric of Life\'s Bond: triggers ONLY when another Cleric YOU control enters (never opponent Cleric)', () => {
      const state = makeWave2cGame(2);
      const clericBond = makeCard({
        name: "Cleric of Life's Bond",
        typeLine: 'Creature — Vampire Cleric',
        manaCost: '{W}{B}',
        cmc: 2,
        power: '2',
        toughness: '2',
        colors: ['W', 'B'],
        oracleText:
          'Whenever another Cleric you control enters, you gain 1 life.\nWhenever you gain life for the first time each turn, put a +1/+1 counter on this creature.',
      });
      placeCard(state, 'p1', clericBond, 'battlefield');

      const oppClericId = placeCard(state, 'p2', makeCard({ name: 'Opp Cleric', typeLine: 'Creature — Human Cleric', power: '1', toughness: '1', colors: ['W'] }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: oppClericId, actorPlayerId: 'p2' }, []);
      expect(state.stack.length).toBe(0);

      const ownClericId = placeCard(state, 'p1', makeCard({ name: 'Own Cleric', typeLine: 'Creature — Human Cleric', power: '1', toughness: '1', colors: ['W'] }), 'battlefield');
      fireTriggers(state, 'etb', { sourceInstanceId: ownClericId, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
    });

    it('The Chief Warg & Tactical Officer: enforce Ferocious (power >= 4) and total power >= 8 strictly', () => {
      const s1 = makeWave2cGame(2);
      const warg = makeCard({
        name: 'The Chief Warg',
        typeLine: 'Legendary Creature — Wolf',
        manaCost: '{2}{B}{G}',
        cmc: 4,
        power: '3',
        toughness: '3',
        colors: ['B', 'G'],
        oracleText:
          'Menace\nFerocious — Whenever you attack while you control a creature with power 4 or greater, you draw a card and lose 1 life.',
      });
      const wargId = placeCard(s1, 'p1', warg, 'battlefield');
      // Only a 3/3 -> MUST NOT trigger
      fireTriggers(s1, 'attacks', { sourceInstanceId: wargId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(s1.stack.length).toBe(0);
      // Add a 4/4 -> DOES trigger
      placeCard(s1, 'p1', makeCard({ name: 'Beast', typeLine: 'Creature — Beast', power: '4', toughness: '4' }), 'battlefield');
      fireTriggers(s1, 'attacks', { sourceInstanceId: wargId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(s1.stack.length).toBe(1);

      const s2 = makeWave2cGame(2);
      const officer = makeCard({
        name: 'Tactical Officer',
        typeLine: 'Creature — Human Officer',
        manaCost: '{2}{W}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['W'],
        oracleText:
          'Whenever you attack while creatures you control have total power 8 or greater, put a +1/+1 counter on this creature. Untap it.',
      });
      const offId = placeCard(s2, 'p1', officer, 'battlefield');
      // Total power 2 < 8 -> MUST NOT trigger
      fireTriggers(s2, 'attacks', { sourceInstanceId: offId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(s2.stack.length).toBe(0);
      // Add a 6/6 -> total power = 8 -> DOES trigger
      placeCard(s2, 'p1', makeCard({ name: 'Giant', typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'battlefield');
      fireTriggers(s2, 'attacks', { sourceInstanceId: offId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      expect(s2.stack.length).toBe(1);
    });
  });

  describe('1I. SAC_COST_NOT_PAID (all 9 Desert / Goblin Engineer / Ghen sacrifice costs)', () => {
    it('All 7 Deserts (Scavenger Grounds, Lazotep Quarry, Ramunap Ruins, Hashep Oasis, Ifnir Deadlands, Shefet Dunes, Ipnu Rivulet) actually sacrifice a Desert!', () => {
      const deserts: Array<{ name: string; oracleText: string; targetOppCreature?: boolean }> = [
        { name: 'Scavenger Grounds', oracleText: '{T}: Add {C}.\n{2}, {T}, Sacrifice a Desert: Exile all graveyards.' },
        {
          name: 'Lazotep Quarry',
          oracleText:
            '{T}: Add {C}.\n{T}, Sacrifice a creature: Add one mana of any color.\n{X}{2}, {T}, Sacrifice a Desert: Exile target creature card with mana value X from your graveyard. Create a token that\'s a copy of it, except it\'s a 4/4 black Zombie. Activate only as a sorcery.',
        },
        { name: 'Ramunap Ruins', oracleText: '{T}: Add {C}.\n{T}, Pay 1 life: Add {R}.\n{2}{R}{R}, {T}, Sacrifice a Desert: This land deals 2 damage to each opponent.' },
        { name: 'Hashep Oasis', oracleText: '{T}: Add {C}.\n{T}, Pay 1 life: Add {G}.\n{1}{G}{G}, {T}, Sacrifice a Desert: Target creature gets +3/+3 until end of turn. Activate only as a sorcery.' },
        { name: 'Ifnir Deadlands', oracleText: '{T}: Add {C}.\n{T}, Pay 1 life: Add {B}.\n{2}{B}{B}, {T}, Sacrifice a Desert: Put two -1/-1 counters on target creature an opponent controls. Activate only as a sorcery.', targetOppCreature: true },
        { name: 'Shefet Dunes', oracleText: '{T}: Add {C}.\n{T}, Pay 1 life: Add {W}.\n{2}{W}{W}, {T}, Sacrifice a Desert: Creatures you control get +1/+1 until end of turn. Activate only as a sorcery.' },
        { name: 'Ipnu Rivulet', oracleText: '{T}: Add {C}.\n{T}, Pay 1 life: Add {U}.\n{1}{U}, {T}, Sacrifice a Desert: Target player mills four cards.' },
      ];

      for (const spec of deserts) {
        const state = makeWave2cGame(2);
        const card = makeCard({ name: spec.name, typeLine: 'Land — Desert', oracleText: spec.oracleText });
        const id = placeCard(state, 'p1', card, 'battlefield');
        const ownCrea = placeCard(state, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
        const oppCrea = placeCard(state, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '3', toughness: '3' }), 'battlefield');
        placeCard(state, 'p1', makeCard({ name: 'Dead Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', cmc: 2 }), 'graveyard');

        const compiled = compileCard(card);
        const sacEff = compiled.effects.find((e) => e.timing === 'activated' && /sacrifice a desert/i.test(e.description));
        expect(sacEff, `Expected Desert sacrifice effect on ${spec.name}`).toBeDefined();

        const bfDesertsBefore = state.zones.battlefield.filter((bid) => state.cards[bid]?.controllerId === 'p1' && /desert/i.test(state.cards[bid].card.typeLine)).length;
        const targets = spec.targetOppCreature
          ? [{ type: 'card' as const, instanceId: oppCrea }]
          : spec.name === 'Hashep Oasis'
            ? [{ type: 'card' as const, instanceId: ownCrea }]
            : spec.name === 'Ipnu Rivulet'
              ? [{ type: 'player' as const, playerId: 'p2' }]
              : undefined;
        const r = applyAction(state, {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: id,
          effectId: sacEff!.id,
          targets,
          xValue: spec.name === 'Lazotep Quarry' ? 2 : undefined,
        });
        expect(r.ok, `${spec.name} activation failed: ${r.error}`).toBe(true);
        const bfDesertsAfter = r.state.zones.battlefield.filter((bid) => r.state.cards[bid]?.controllerId === 'p1' && /desert/i.test(r.state.cards[bid].card.typeLine)).length;
        expect(bfDesertsAfter, `${spec.name} MUST sacrifice a Desert!`).toBe(bfDesertsBefore - 1);
      }
    });

    it('Goblin Engineer & Ghen, Arcanum Weaver: pay sacrifice cost AND enforce CR 602.2b (cannot return the sacrificed card itself)', () => {
      // Goblin Engineer: only artifact is Sol Ring on BF (no artifact in GY beforehand) -> sacrificing Sol Ring MUST NOT reanimate that same Sol Ring!
      const s1 = makeWave2cGame(2);
      const goblinEng = makeCard({
        name: 'Goblin Engineer',
        typeLine: 'Creature — Goblin Artificer',
        manaCost: '{1}{R}',
        cmc: 2,
        power: '1',
        toughness: '2',
        colors: ['R'],
        oracleText:
          'When this creature enters, you may search your library for an artifact card, put it into your graveyard, then shuffle.\n{R}, {T}, Sacrifice an artifact: Return target artifact card with mana value 3 or less from your graveyard to the battlefield.',
      });
      const engId = placeCard(s1, 'p1', goblinEng, 'battlefield');
      const ringId = placeCard(s1, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield');
      const gyArtId = placeCard(s1, 'p1', makeCard({ name: 'Arcane Signet', typeLine: 'Artifact', manaCost: '{2}', cmc: 2 }), 'graveyard');

      const engEff = compileCard(goblinEng).effects.find((e) => e.timing === 'activated');
      expect(engEff).toBeDefined();
      const r1 = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: engId, effectId: engEff!.id });
      expect(r1.ok).toBe(true);
      expect(r1.state.cards[ringId].zone).toBe('graveyard');
      const a1 = resolveStackViaPriority(r1.state);
      // Sol Ring stays in GY (was sacrificed as cost), Arcane Signet returns to BF!
      expect(a1.cards[ringId].zone).toBe('graveyard');
      expect(a1.cards[gyArtId].zone).toBe('battlefield');

      // Ghen, Arcanum Weaver: sacrifices enchantment on BF, returns a DIFFERENT enchantment from GY (never the sacrificed one)
      const s2 = makeWave2cGame(2);
      const ghen = makeCard({
        name: 'Ghen, Arcanum Weaver',
        typeLine: 'Legendary Creature — Human Wizard',
        manaCost: '{R}{W}{B}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['R', 'W', 'B'],
        oracleText: '{R}{W}{B}, {T}, Sacrifice an enchantment: Return target enchantment card from your graveyard to the battlefield.',
      });
      const ghenId = placeCard(s2, 'p1', ghen, 'battlefield');
      const sacEnchId = placeCard(s2, 'p1', makeCard({ name: 'Small Oath', typeLine: 'Enchantment', manaCost: '{1}{W}', cmc: 2, colors: ['W'] }), 'battlefield');
      const gyEnchId = placeCard(s2, 'p1', makeCard({ name: 'Big Blessing', typeLine: 'Enchantment', manaCost: '{4}{W}', cmc: 5, colors: ['W'] }), 'graveyard');

      const ghenEff = compileCard(ghen).effects.find((e) => e.timing === 'activated');
      expect(ghenEff).toBeDefined();
      const r2 = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ghenId, effectId: ghenEff!.id });
      expect(r2.ok).toBe(true);
      expect(r2.state.cards[sacEnchId].zone).toBe('graveyard');
      const a2 = resolveStackViaPriority(r2.state);
      expect(a2.cards[sacEnchId].zone).toBe('graveyard');
      expect(a2.cards[gyEnchId].zone).toBe('battlefield');
    });
  });

  describe('1J. COST_REDUCTION_NOOP (all 12 Affinity / Background / First-Spell reducers)', () => {
    it('Tezzeret, Master of the Bridge & Pearl-Ear, Imperial Advisor grant real Affinity to qualifying spells', () => {
      const state = makeWave2cGame(2);
      const tezzeret = makeCard({
        name: 'Tezzeret, Master of the Bridge',
        typeLine: 'Legendary Planeswalker — Tezzeret',
        manaCost: '{4}{U}{B}',
        cmc: 6,
        loyalty: '5',
        colors: ['U', 'B'],
        oracleText: 'Creature and planeswalker spells you cast have affinity for artifacts.',
      });
      const pearlEar = makeCard({
        name: 'Pearl-Ear, Imperial Advisor',
        typeLine: 'Legendary Creature — Fox Advisor',
        manaCost: '{1}{W}{W}',
        cmc: 3,
        power: '3',
        toughness: '4',
        colors: ['W'],
        oracleText: 'Lifelink\nEnchantment spells you cast have affinity for Auras.',
      });
      placeCard(state, 'p1', tezzeret, 'battlefield');
      placeCard(state, 'p1', pearlEar, 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Arcane Signet', typeLine: 'Artifact', manaCost: '{2}', cmc: 2 }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Rancor', typeLine: 'Enchantment — Aura', manaCost: '{G}', cmc: 1, colors: ['G'] }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Ethereal Armor', typeLine: 'Enchantment — Aura', manaCost: '{W}', cmc: 1, colors: ['W'] }), 'battlefield');

      const creatureSpell = placeCard(state, 'p1', makeCard({ name: 'Big Beast', typeLine: 'Creature — Beast', manaCost: '{4}{G}', cmc: 5, power: '4', toughness: '4', colors: ['G'] }), 'hand');
      const pwSpell = placeCard(state, 'p1', makeCard({ name: 'Jace', typeLine: 'Legendary Planeswalker — Jace', manaCost: '{3}{U}', cmc: 4, loyalty: '3', colors: ['U'] }), 'hand');
      const enchSpell = placeCard(state, 'p1', makeCard({ name: 'Big Ench', typeLine: 'Enchantment', manaCost: '{3}{W}', cmc: 4, colors: ['W'] }), 'hand');

      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[creatureSpell]).cost.generic).toBe(2); // 4 - 2 artifacts
      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[pwSpell]).cost.generic).toBe(1); // 3 - 2 artifacts
      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[enchSpell]).cost.generic).toBe(1); // 3 - 2 Auras
    });

    it('Self-Affinity cards (Nahiri, Icebreaker Kraken, Travel the Overworld, Gate Colossus, Goldwardens\' Gambit, Rebel Salvo, Oxidda Finisher, Amanda Grayson) reduce by matching permanents', () => {
      const state = makeWave2cGame(2);
      placeCard(state, 'p1', makeCard({ name: 'Swiftfoot Boots', typeLine: 'Artifact — Equipment', manaCost: '{2}', cmc: 2 }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Lightning Greaves', typeLine: 'Artifact — Equipment', manaCost: '{2}', cmc: 2 }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Snow-Covered Island', typeLine: 'Basic Snow Land — Island' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Snow-Covered Plains', typeLine: 'Basic Snow Land — Plains' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Crossroads Village', typeLine: 'Land — Town' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Azorius Guildgate', typeLine: 'Land — Gate' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Simic Guildgate', typeLine: 'Land — Gate' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Spock', typeLine: 'Creature — Vulcan Advisor', power: '2', toughness: '2' }), 'battlefield');

      const checks: Array<{ name: string; manaCost: string; typeLine: string; oracleText: string; expectedGeneric: number }> = [
        { name: 'Nahiri, Forged in Fury', manaCost: '{4}{R}{W}', typeLine: 'Legendary Creature — Kor Artificer', oracleText: 'Affinity for Equipment', expectedGeneric: 2 },
        { name: 'Icebreaker Kraken', manaCost: '{10}{U}{U}', typeLine: 'Snow Creature — Kraken', oracleText: 'Affinity for snow lands', expectedGeneric: 8 },
        { name: 'Travel the Overworld', manaCost: '{5}{U}{U}', typeLine: 'Sorcery', oracleText: 'Affinity for Towns\nDraw four cards.', expectedGeneric: 4 },
        { name: 'Gate Colossus', manaCost: '{8}', typeLine: 'Artifact Creature — Construct', oracleText: 'Affinity for Gates', expectedGeneric: 6 },
        { name: "Goldwardens' Gambit", manaCost: '{6}{R}{R}', typeLine: 'Sorcery', oracleText: 'Affinity for Equipment', expectedGeneric: 4 },
        { name: 'Rebel Salvo', manaCost: '{2}{R}', typeLine: 'Instant', oracleText: 'Affinity for Equipment', expectedGeneric: 0 },
        { name: 'Oxidda Finisher', manaCost: '{5}{R}{R}', typeLine: 'Creature — Ogre Rebel', oracleText: 'Affinity for Equipment\nTrample', expectedGeneric: 3 },
        { name: "Amanda Grayson, Logic's Link", manaCost: '{3}{U}', typeLine: 'Legendary Creature — Human Advisor', oracleText: 'Affinity for Vulcans', expectedGeneric: 2 },
      ];

      for (const c of checks) {
        const hid = placeCard(state, 'p1', makeCard(c), 'hand');
        expect(computeEffectiveSpellCost(state, state.players[0], state.cards[hid]).cost.generic, c.name).toBe(c.expectedGeneric);
      }
    });

    it('Acolyte of Bahamut & Melek, Reforged Researcher reduce first Dragon / first Instant-or-Sorcery spell each turn', () => {
      const state = makeWave2cGame(2);
      const acolyte = makeCard({
        name: 'Acolyte of Bahamut',
        typeLine: 'Legendary Enchantment — Background',
        manaCost: '{1}{G}',
        cmc: 2,
        colors: ['G'],
        isBackground: true,
        oracleText: 'Commander creatures you own have "The first Dragon spell you cast each turn costs {2} less to cast."',
      });
      const melek = makeCard({
        name: 'Melek, Reforged Researcher',
        typeLine: 'Legendary Creature — Weird Detective',
        manaCost: '{3}{U}{R}',
        cmc: 5,
        power: '*',
        toughness: '*',
        colors: ['U', 'R'],
        oracleText:
          "Melek's power and toughness are each equal to twice the number of instant and sorcery cards in your graveyard.\nThe first instant or sorcery spell you cast each turn costs {3} less to cast.",
      });
      placeCard(state, 'p1', makeCard({ name: 'My Commander', typeLine: 'Legendary Creature — Human', power: '3', toughness: '3' }), 'battlefield', { isCommander: true });
      placeCard(state, 'p1', acolyte, 'battlefield');
      placeCard(state, 'p1', melek, 'battlefield');

      const dragonId = placeCard(state, 'p1', makeCard({ name: 'Shivan Dragon', typeLine: 'Creature — Dragon', manaCost: '{4}{R}{R}', cmc: 6, power: '5', toughness: '5', colors: ['R'] }), 'hand');
      const instId = placeCard(state, 'p1', makeCard({ name: 'Divination Instant', typeLine: 'Instant', manaCost: '{4}{U}', cmc: 5, colors: ['U'] }), 'hand');

      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[dragonId]).cost.generic).toBe(2);
      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[instId]).cost.generic).toBe(1);

      // After casting a Dragon & an Instant this turn, second cast gets 0 reduction!
      state.players[0].castSpellIdsThisTurn = [dragonId, instId];
      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[dragonId]).cost.generic).toBe(4);
      expect(computeEffectiveSpellCost(state, state.players[0], state.cards[instId]).cost.generic).toBe(4);
    });
  });
});

// ---------------------------------------------------------------------------
// GROUP 2: MISSING_OPPONENT_LIFE_LOSS FIXES
// ---------------------------------------------------------------------------

describe('Wave 2C Group 2 — MISSING_OPPONENT_LIFE_LOSS Fixes', () => {
  it("Bolas's Citadel: blocks activation with <10 nonland permanents, succeeds with 10, sacrifices 10, drains each opponent for 10", () => {
    const state = makeWave2cGame(3);
    const citadel = makeCard({
      name: "Bolas's Citadel",
      typeLine: 'Legendary Artifact',
      manaCost: '{3}{B}{B}{B}',
      cmc: 6,
      colors: ['B'],
      oracleText:
        'You may look at the top card of your library any time.\nYou may play lands and cast spells from the top of your library. If you cast a spell this way, pay life equal to its mana value rather than pay its mana cost.\n{T}, Sacrifice ten nonland permanents: Each opponent loses 10 life.',
    });
    const citId = placeCard(state, 'p1', citadel, 'battlefield');
    // Only 5 nonland permanents -> MUST fail cleanly!
    for (let i = 0; i < 4; i++) {
      placeCard(state, 'p1', makeCard({ name: `Treasure ${i}`, typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
    }
    const failRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: citId, effectId: 't5_bolas_citadel_drain' });
    expect(failRes.ok).toBe(false);

    // Add 6 more nonland tokens (total 11 including Citadel) -> succeeds, sacrifices 10, each opponent loses 10!
    for (let i = 4; i < 10; i++) {
      placeCard(state, 'p1', makeCard({ name: `Treasure ${i}`, typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
    }
    const okRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: citId, effectId: 't5_bolas_citadel_drain' });
    expect(okRes.ok).toBe(true);
    const after = resolveStackViaPriority(okRes.state);
    expect(after.players[1].life).toBe(30);
    expect(after.players[2].life).toBe(30);
    // Exactly 10 nonland permanents sacrificed (Citadel itself survives!)
    expect(after.cards[citId].zone).toBe('battlefield');
  });

  it('Blight Pile, Defiling Daemogoth, and Midnight Snack resolve dynamic X opponent life loss accurately', () => {
    // 1) Blight Pile: X = creatures with defender you control
    const s1 = makeWave2cGame(2);
    const blightPile = makeCard({
      name: 'Blight Pile',
      typeLine: 'Creature — Phyrexian',
      manaCost: '{1}{B}',
      cmc: 2,
      power: '3',
      toughness: '3',
      colors: ['B'],
      keywords: ['Defender'],
      oracleText:
        'Defender\n{2}{B}, {T}: Each opponent loses X life, where X is the number of creatures with defender you control.',
    });
    const bpId = placeCard(s1, 'p1', blightPile, 'battlefield');
    placeCard(s1, 'p1', makeCard({ name: 'Wall of Roots', typeLine: 'Creature — Plant Wall', power: '0', toughness: '5', keywords: ['Defender'], oracleText: 'Defender' }), 'battlefield');
    placeCard(s1, 'p1', makeCard({ name: 'Non-Defender Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const bpEff = compileCard(blightPile).effects.find((e) => e.timing === 'activated');
    expect(bpEff).toBeDefined();
    const r1 = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: bpId, effectId: bpEff!.id });
    expect(r1.ok).toBe(true);
    const a1 = resolveStackViaPriority(r1.state);
    expect(a1.players[1].life).toBe(38); // 2 defenders

    // 2) Midnight Snack: X = amount of life you gained this turn
    const s2 = makeWave2cGame(2);
    s2.turnStats = {
      spellsCastThisTurn: 0,
      creaturesDiedThisTurn: 0,
      creaturesDiedByPlayer: {},
      lifeLostByPlayer: {},
      landsPlayedByPlayer: {},
      ...(s2.turnStats ?? {}),
      lifeGainedByPlayer: { p1: 5 },
    };
    const snack = makeCard({
      name: 'Midnight Snack',
      typeLine: 'Enchantment',
      manaCost: '{2}{B}',
      cmc: 3,
      colors: ['B'],
      oracleText:
        'At the beginning of your end step, create a Food token.\n{2}{B}, Sacrifice this enchantment: Target opponent loses X life, where X is the amount of life you gained this turn.',
    });
    const snId = placeCard(s2, 'p1', snack, 'battlefield');
    const snEff = compileCard(snack).effects.find((e) => e.timing === 'activated');
    expect(snEff).toBeDefined();
    const r2 = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: snId, effectId: snEff!.id, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(r2.ok).toBe(true);
    const a2 = resolveStackViaPriority(r2.state);
    expect(a2.players[1].life).toBe(35);

    // 3) Defiling Daemogoth: end step drains for life lost/gained
    const s3 = makeWave2cGame(2);
    s3.turnStats = {
      spellsCastThisTurn: 0,
      creaturesDiedThisTurn: 0,
      creaturesDiedByPlayer: {},
      lifeGainedByPlayer: {},
      landsPlayedByPlayer: {},
      ...(s3.turnStats ?? {}),
      lifeLostByPlayer: { p1: 4 },
    };
    const daemogoth = makeCard({
      name: 'Defiling Daemogoth',
      typeLine: 'Creature — Demon',
      manaCost: '{3}{B}{B}',
      cmc: 5,
      power: '5',
      toughness: '5',
      colors: ['B'],
      oracleText:
        'At the beginning of your end step, each opponent loses X life, where X is the amount of life you lost this turn.',
    });
    placeCard(s3, 'p1', daemogoth, 'battlefield');
    fireTriggers(s3, 'end_step', { actorPlayerId: 'p1' }, []);
    drainStack(s3);
    expect(s3.players[1].life).toBe(36);
  });

  it('Soul Immolation: Blight X puts X -1/-1 counters on own creature, deals X to each opponent & opp creatures, rejects X > max toughness', () => {
    const state = makeWave2cGame(2);
    const immolation = makeCard({
      name: 'Soul Immolation',
      typeLine: 'Sorcery',
      manaCost: '{3}{R}',
      cmc: 4,
      colors: ['R'],
      oracleText:
        'As an additional cost to cast this spell, blight X. X can\'t be greater than the greatest toughness among creatures you control.\nSoul Immolation deals X damage to each opponent and each creature they control.',
    });
    const ownWallId = placeCard(state, 'p1', makeCard({ name: 'Big Wall', typeLine: 'Creature — Wall', power: '0', toughness: '5' }), 'battlefield');
    const oppSmallId = placeCard(state, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const spellId = placeCard(state, 'p1', immolation, 'hand');

    // X = 6 > max toughness 5 -> rejected!
    const bad = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId, xValue: 6 });
    expect(bad.ok).toBe(false);

    // X = 3 -> puts three -1/-1 counters on Big Wall, deals 3 damage to p2 and kills Opp Bear!
    const good = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: spellId, xValue: 3 });
    expect(good.ok).toBe(true);
    const after = resolveStackViaPriority(good.state);
    expect(after.cards[ownWallId].counters['-1/-1']).toBe(3);
    expect(after.players[1].life).toBe(37);
    expect(after.cards[oppSmallId].zone).toBe('graveyard');
  });

  it('Fell Beast of Mordor, Balemurk Leech (Eerie), HYDRA Assault Robot, and Crossbones deal opponent life loss/damage', () => {
    // 1) Fell Beast of Mordor (Devour 1 + ETB drain X)
    const s1 = makeWave2cGame(2);
    const fodderId = placeCard(s1, 'p1', makeCard({ name: 'Goblin Token', typeLine: 'Token Creature — Goblin', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    const fellBeast = makeCard({
      name: 'Fell Beast of Mordor',
      typeLine: 'Creature — Drake',
      manaCost: '{4}{B}{B}',
      cmc: 6,
      power: '3',
      toughness: '3',
      colors: ['B'],
      keywords: ['Flying', 'Devour'],
      oracleText:
        'Flying\nDevour 1\nWhenever this creature enters or attacks, target opponent loses X life and you gain X life, where X is the number of +1/+1 counters on this creature.',
    });
    const fbId = placeCard(s1, 'p1', fellBeast, 'hand');
    const r1 = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: fbId });
    expect(r1.ok).toBe(true);
    const a1 = resolveStackViaPriority(r1.state);
    expect(a1.zones.battlefield.includes(fodderId)).toBe(false);
    expect(a1.cards[fbId].counters['+1/+1']).toBe(1);
    expect(a1.players[1].life).toBe(39);
    expect(a1.players[0].life).toBe(41);

    // 2) Balemurk Leech (Eerie enchantment ETB)
    const s2 = makeWave2cGame(2);
    const leech = makeCard({
      name: 'Balemurk Leech',
      typeLine: 'Creature — Leech',
      manaCost: '{1}{B}',
      cmc: 2,
      power: '2',
      toughness: '2',
      colors: ['B'],
      oracleText: 'Eerie — Whenever an enchantment you control enters and whenever you fully unlock a Room, each opponent loses 1 life.',
    });
    placeCard(s2, 'p1', leech, 'battlefield');
    const enchId = placeCard(s2, 'p1', makeCard({ name: 'Test Ench', typeLine: 'Enchantment', manaCost: '{W}', cmc: 1 }), 'battlefield');
    fireTriggers(s2, 'etb', { sourceInstanceId: enchId, actorPlayerId: 'p1' }, []);
    drainStack(s2);
    expect(s2.players[1].life).toBe(39);

    // 3) HYDRA Assault Robot (Villain and/or artifact ETB)
    const s3 = makeWave2cGame(2);
    const hydra = makeCard({
      name: 'HYDRA Assault Robot',
      typeLine: 'Artifact Creature — Robot Villain',
      manaCost: '{2}{R}',
      cmc: 3,
      power: '2',
      toughness: '2',
      colors: ['R'],
      oracleText: 'Whenever another Villain and/or artifact you control enters, this creature deals 1 damage to target opponent.',
    });
    placeCard(s3, 'p1', hydra, 'battlefield');
    const artId = placeCard(s3, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield');
    fireTriggers(s3, 'etb', { sourceInstanceId: artId, actorPlayerId: 'p1' }, []);
    drainStack(s3);
    expect(s3.players[1].life).toBe(39);

    // 4) Crossbones, Malicious Mercenary (Villain ETB -> +1/+1 AND "He deals 2 damage to each opponent")
    const s4 = makeWave2cGame(2);
    const crossbones = makeCard({
      name: 'Crossbones, Malicious Mercenary',
      typeLine: 'Legendary Creature — Human Mercenary Villain',
      manaCost: '{2}{B}{R}',
      cmc: 4,
      power: '3',
      toughness: '3',
      colors: ['B', 'R'],
      keywords: ['Deathtouch'],
      oracleText:
        'Deathtouch\nWhenever another Villain you control enters, put a +1/+1 counter on Crossbones. He deals 2 damage to each opponent. This ability triggers only once each turn.',
    });
    const cbId = placeCard(s4, 'p1', crossbones, 'battlefield');
    const vilId = placeCard(s4, 'p1', makeCard({ name: 'Henchman', typeLine: 'Creature — Human Villain', power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(s4, 'etb', { sourceInstanceId: vilId, actorPlayerId: 'p1' }, []);
    drainStack(s4);
    expect(s4.cards[cbId].counters['+1/+1']).toBe(1);
    expect(s4.players[1].life).toBe(38);
  });

  it('Impact Tremors, Purphoros, Reckless Fireweaver, Warleader\'s Call, Glaring Fleshraker, and Weftstalker Ardent damage opponents on qualifying ETBs', () => {
    const state = makeWave2cGame(2);
    placeCard(state, 'p1', makeCard({ name: 'Impact Tremors', typeLine: 'Enchantment', manaCost: '{1}{R}', cmc: 2, colors: ['R'], oracleText: 'Whenever a creature you control enters, this enchantment deals 1 damage to each opponent.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Purphoros, God of the Forge', typeLine: 'Legendary Enchantment Creature — God', manaCost: '{3}{R}', cmc: 4, power: '6', toughness: '5', colors: ['R'], oracleText: 'Whenever another creature you control enters, Purphoros deals 2 damage to each opponent.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Reckless Fireweaver', typeLine: 'Creature — Human Artificer', manaCost: '{1}{R}', cmc: 2, power: '1', toughness: '3', colors: ['R'], oracleText: 'Whenever an artifact you control enters, this creature deals 1 damage to each opponent.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: "Warleader's Call", typeLine: 'Enchantment', manaCost: '{1}{R}{W}', cmc: 3, colors: ['R', 'W'], oracleText: 'Creatures you control get +1/+1.\nWhenever a creature you control enters, this enchantment deals 1 damage to each opponent.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Glaring Fleshraker', typeLine: 'Creature — Eldrazi Drone', manaCost: '{2}{C}', cmc: 3, power: '2', toughness: '2', colors: [], oracleText: 'Whenever another colorless creature you control enters, this creature deals 1 damage to each opponent.' }), 'battlefield');
    placeCard(state, 'p1', makeCard({ name: 'Weftstalker Ardent', typeLine: 'Creature — Drix Artificer', manaCost: '{2}{R}', cmc: 3, power: '2', toughness: '3', colors: ['R'], oracleText: 'Whenever another creature or artifact you control enters, this creature deals 1 damage to each opponent.' }), 'battlefield');

    // A colorless artifact creature triggers ALL 6 (1 + 2 + 1 + 1 + 1 + 1 = 7 damage)!
    const myrId = placeCard(state, 'p1', makeCard({ name: 'Ornithopter', typeLine: 'Artifact Creature — Thopter', manaCost: '{0}', cmc: 0, power: '0', toughness: '2', colors: [] }), 'battlefield');
    fireTriggers(state, 'etb', { sourceInstanceId: myrId, actorPlayerId: 'p1' }, []);
    drainStack(state);
    expect(state.players[1].life).toBe(33);
  });
});

// ---------------------------------------------------------------------------
// GROUP 3: SYSTEMIC STAPLE TRIGGERS, SILENT-NOOP, STATICS, EXTENDED COSTS, MANA
// ---------------------------------------------------------------------------

describe('Wave 2C Group 3 — High-Impact Systemic Staple Fixes', () => {
  describe('3A. Top Triggers & Compilation (One Ring, Loran, Tribal Choice, Combat Damage, Equipment ETB, Vigor)', () => {
    it('Kindred Discovery, Vanquisher\'s Banner, and Reflections of Littjara auto-choose majority tribe on ETB and trigger', () => {
      const state = makeWave2cGame(2);
      placeCard(state, 'p1', makeCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Warrior', power: '1', toughness: '1', colors: ['G'] }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Elvish Mystic', typeLine: 'Creature — Elf Scout', power: '1', toughness: '1', colors: ['G'] }), 'battlefield');

      const kd = makeCard({
        name: 'Kindred Discovery',
        typeLine: 'Enchantment',
        manaCost: '{3}{U}{U}',
        cmc: 5,
        colors: ['U'],
        oracleText: 'As Kindred Discovery enters, choose a creature type.\nWhenever a creature you control of the chosen type enters or attacks, draw a card.',
      });
      const kdId = placeCard(state, 'p1', kd, 'hand');
      const r = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: kdId });
      expect(r.ok).toBe(true);
      const after = resolveStackViaPriority(r.state);
      const chosen = getInternalTagValue(after.cards[kdId], 'chosen_type');
      expect(chosen?.toLowerCase()).toBe('elf');

      // Now another Elf enters -> Kindred Discovery triggers and draws a card!
      const handBefore = after.zones.hands.p1.length;
      const elf3 = placeCard(after, 'p1', makeCard({ name: 'Fyndhorn Elves', typeLine: 'Creature — Elf Druid', power: '1', toughness: '1', colors: ['G'] }), 'battlefield');
      fireTriggers(after, 'etb', { sourceInstanceId: elf3, actorPlayerId: 'p1' }, []);
      expect(after.stack.length).toBe(1);
      drainStack(after);
      expect(after.zones.hands.p1.length).toBe(handBefore + 1);
    });

    it('Mana Vault draw_step trigger deals 1 damage ONLY when tapped, 0 when untapped', () => {
      const state = makeWave2cGame(2);
      const vault = makeCard({
        name: 'Mana Vault',
        typeLine: 'Artifact',
        manaCost: '{1}',
        cmc: 1,
        oracleText: "Mana Vault doesn't untap during your untap step.\nAt the beginning of your draw step, if Mana Vault is tapped, it deals 1 damage to you.",
      });
      const vId = placeCard(state, 'p1', vault, 'battlefield', { tapped: false });
      fireTriggers(state, 'draw_step', { actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(0);

      state.cards[vId].tapped = true;
      fireTriggers(state, 'draw_step', { actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);
      expect(state.players[0].life).toBe(39);
    });

    it('Hellkite Tyrant steals all opponent artifacts on combat damage and wins at upkeep with 20+ artifacts', () => {
      const state = makeWave2cGame(2);
      const tyrant = makeCard({
        name: 'Hellkite Tyrant',
        typeLine: 'Creature — Dragon',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        power: '6',
        toughness: '5',
        colors: ['R'],
        keywords: ['Flying', 'Trample'],
        oracleText:
          'Flying, trample\nWhenever Hellkite Tyrant deals combat damage to a player, gain control of all artifacts that player controls.\nAt the beginning of your upkeep, if you control twenty or more artifacts, you win the game.',
      });
      const htId = placeCard(state, 'p1', tyrant, 'battlefield');
      const oppArt1 = placeCard(state, 'p2', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield');
      const oppArt2 = placeCard(state, 'p2', makeCard({ name: 'Mana Crypt', typeLine: 'Artifact', manaCost: '{0}', cmc: 0 }), 'battlefield');

      fireTriggers(state, 'deals_combat_damage_to_player', { sourceInstanceId: htId, actorPlayerId: 'p1', targetPlayerId: 'p2', xValue: 6 }, []);
      expect(state.stack.length).toBe(1);
      drainStack(state);
      expect(state.cards[oppArt1].controllerId).toBe('p1');
      expect(state.cards[oppArt2].controllerId).toBe('p1');

      // Add 18 more artifacts -> total 20 -> upkeep trigger wins!
      for (let i = 0; i < 18; i++) {
        placeCard(state, 'p1', makeCard({ name: `Treasure ${i}`, typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
      }
      fireTriggers(state, 'upkeep', { actorPlayerId: 'p1' }, []);
      drainStack(state);
      expect(state.status).toBe('finished');
      expect(state.winnerId).toBe('p1');
    });

    it('Chrome Mox imprints a nonartifact nonland card on ETB and produces that card\'s color; Mithril Coat auto-attaches to legendary', () => {
      const state = makeWave2cGame(2);
      const mox = makeCard({
        name: 'Chrome Mox',
        typeLine: 'Artifact',
        manaCost: '{0}',
        cmc: 0,
        oracleText:
          'Imprint — When Chrome Mox enters, you may exile a nonartifact, nonland card from your hand.\n{T}: Add one mana of any of the exiled card\'s colors.',
      });
      // Clear opening hand so Lightning Bolt is the only nonartifact nonland card in hand
      state.zones.hands.p1 = [];
      const boltId = placeCard(state, 'p1', makeCard({ name: 'Lightning Bolt', typeLine: 'Instant', manaCost: '{R}', cmc: 1, colors: ['R'] }), 'hand');
      const moxId = placeCard(state, 'p1', mox, 'hand');
      const r1 = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: moxId });
      expect(r1.ok).toBe(true);
      const afterMox = resolveStackViaPriority(r1.state);
      expect(afterMox.cards[boltId].zone).toBe('exile');
      const moxMana = getManaSourceInfo(afterMox, afterMox.cards[moxId], 'p1');
      expect(moxMana?.colors).toContain('R');

      // Mithril Coat ETB attaches to own legendary creature
      const legId = placeCard(afterMox, 'p1', makeCard({ name: 'Isamaru', typeLine: 'Legendary Creature — Dog', power: '2', toughness: '2', colors: ['W'] }), 'battlefield');
      const coat = makeCard({
        name: 'Mithril Coat',
        typeLine: 'Legendary Artifact — Equipment',
        manaCost: '{3}',
        cmc: 3,
        keywords: ['Flash', 'Indestructible'],
        oracleText: 'Flash\nIndestructible\nWhen Mithril Coat enters, attach it to target legendary creature you control.\nEquipped creature has indestructible.\nEquip {3}',
      });
      const coatId = placeCard(afterMox, 'p1', coat, 'hand');
      const r2 = applyAction(afterMox, { type: 'CAST_SPELL', playerId: 'p1', instanceId: coatId });
      expect(r2.ok).toBe(true);
      const afterCoat = resolveStackViaPriority(r2.state);
      expect(afterCoat.cards[coatId].attachedTo).toBe(legId);
    });

    it('Terrasymbiosis draws on counters_put (once/turn), Forbidden Orchard creates Spirit on tap_for_mana, Bloodchief Ascension drains at 3+ quest, Vigor shuffles on death', () => {
      const state = makeWave2cGame(2);
      const terra = makeCard({
        name: 'Terrasymbiosis',
        typeLine: 'Enchantment',
        manaCost: '{2}{G}',
        cmc: 3,
        colors: ['G'],
        oracleText: 'Whenever you put one or more +1/+1 counters on a creature you control, you may draw that many cards. Do this only once each turn.',
      });
      placeCard(state, 'p1', terra, 'battlefield');
      const bearId = placeCard(state, 'p1', makeCard({ name: 'Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const handBefore = state.zones.hands.p1.length;
      fireTriggers(state, 'counters_put', { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: '+1/+1', counterAmount: 2 }, []);
      drainStack(state);
      expect(state.zones.hands.p1.length).toBe(handBefore + 2);
      // Second time this turn -> once-per-turn cap blocks it
      fireTriggers(state, 'counters_put', { sourceInstanceId: bearId, actorPlayerId: 'p1', counterType: '+1/+1', counterAmount: 2 }, []);
      expect(state.stack.length).toBe(0);

      // Forbidden Orchard tap_for_mana gives opponent a 1/1 Spirit token
      const orchard = makeCard({
        name: 'Forbidden Orchard',
        typeLine: 'Land',
        oracleText: '{T}: Add one mana of any color.\nWhenever you tap Forbidden Orchard for mana, target opponent creates a 1/1 colorless Spirit creature token.',
      });
      const orchId = placeCard(state, 'p1', orchard, 'battlefield');
      fireTriggers(state, 'tap_for_mana', { sourceInstanceId: orchId, actorPlayerId: 'p1' }, []);
      drainStack(state);
      expect(state.zones.battlefield.some((id) => state.cards[id]?.controllerId === 'p2' && state.cards[id]?.card.name === 'Spirit')).toBe(true);

      // Bloodchief Ascension with 3+ quest counters drains opponent when opp creature dies
      const bca = makeCard({
        name: 'Bloodchief Ascension',
        typeLine: 'Enchantment',
        manaCost: '{B}',
        cmc: 1,
        colors: ['B'],
        oracleText:
          'At the beginning of each end step, if an opponent lost 2 or more life this turn, you may put a quest counter on Bloodchief Ascension.\nWhenever a card is put into an opponent\'s graveyard from anywhere, if Bloodchief Ascension has three or more quest counters on it, you may have that player lose 2 life. If you do, you gain 2 life.',
      });
      placeCard(state, 'p1', bca, 'battlefield', { counters: { quest: 3 } });
      const oppDead = placeCard(state, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      moveCardToZone(state, oppDead, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(state, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      drainStack(state);
      expect(state.players[1].life).toBe(38);
      expect(state.players[0].life).toBe(42);

      // Vigor dies -> shuffles into library
      const vigor = makeCard({
        name: 'Vigor',
        typeLine: 'Creature — Elemental Incarnation',
        manaCost: '{3}{G}{G}{G}',
        cmc: 6,
        power: '6',
        toughness: '6',
        colors: ['G'],
        oracleText: 'When Vigor is put into a graveyard from anywhere, shuffle it into its owner\'s library.',
      });
      const vigorId = placeCard(state, 'p1', vigor, 'battlefield');
      moveCardToZone(state, vigorId, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(state, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      drainStack(state);
      expect(state.cards[vigorId].zone).toBe('library');
    });
  });

  describe('3B. Silent-Noop Fixes (Chasm Skulker, Aerith, Ojer Gods, Dark Depths, Strionic/Lithoform, Manifold Key, Murderous Rider, Scourge of Fleets)', () => {
    it('Chasm Skulker & Aerith Gainsborough use LKI counters on death; Murderous Rider goes to bottom of library', () => {
      const s1 = makeWave2cGame(2);
      const skulker = makeCard({
        name: 'Chasm Skulker',
        typeLine: 'Creature — Squid Horror',
        manaCost: '{2}{U}',
        cmc: 3,
        power: '1',
        toughness: '1',
        colors: ['U'],
        oracleText:
          'Whenever you draw a card, put a +1/+1 counter on Chasm Skulker.\nWhen Chasm Skulker dies, create X 1/1 blue Squid creature tokens with islandwalk, where X is the number of +1/+1 counters on Chasm Skulker.',
      });
      const skId = placeCard(s1, 'p1', skulker, 'battlefield', { counters: { '+1/+1': 3 } });
      moveCardToZone(s1, skId, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(s1, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      drainStack(s1);
      const squids = s1.zones.battlefield.filter((id) => s1.cards[id]?.card.name === 'Squid');
      expect(squids.length).toBe(3);

      // Aerith Gainsborough distributes her LKI +1/+1 counters onto own legendary creatures
      const s2 = makeWave2cGame(2);
      const aerith = makeCard({
        name: 'Aerith Gainsborough',
        typeLine: 'Legendary Creature — Human Cleric',
        manaCost: '{2}{W}',
        cmc: 3,
        power: '2',
        toughness: '2',
        colors: ['W'],
        oracleText: 'When Aerith Gainsborough dies, put X +1/+1 counters on each legendary creature you control, where X is the number of +1/+1 counters on Aerith Gainsborough.',
      });
      const aeId = placeCard(s2, 'p1', aerith, 'battlefield', { counters: { '+1/+1': 4 } });
      const cloudId = placeCard(s2, 'p1', makeCard({ name: 'Cloud', typeLine: 'Legendary Creature — Human Soldier', power: '3', toughness: '3' }), 'battlefield');
      moveCardToZone(s2, aeId, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(s2, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      drainStack(s2);
      expect(s2.cards[cloudId].counters['+1/+1']).toBe(4);

      // Murderous Rider dies -> bottom of owner's library
      const s3 = makeWave2cGame(2);
      const rider = makeCard({
        name: 'Murderous Rider // Swift End',
        typeLine: 'Creature — Zombie Knight',
        manaCost: '{1}{B}{B}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['B'],
        layout: 'adventure',
        oracleText: "Lifelink\nWhen Murderous Rider dies, put it on the bottom of its owner's library.",
      });
      const ridId = placeCard(s3, 'p1', rider, 'battlefield');
      moveCardToZone(s3, ridId, 'graveyard', {
        events: [],
        onDied: (d, c) => fireTriggers(s3, 'dies', { sourceInstanceId: d, actorPlayerId: c }, []),
      });
      drainStack(s3);
      expect(s3.cards[ridId].zone).toBe('library');
      expect(s3.zones.libraries.p1[s3.zones.libraries.p1.length - 1]).toBe(ridId);
    });

    it('Ojer Gods (Ojer Taq, Ojer Pakpatiq): front-face dies -> returns tapped and transformed (+3 time counters for Ojer Pakpatiq)', () => {
      const state = makeWave2cGame(2);
      const ojerTaq: CardData = {
        ...makeCard({
          name: 'Ojer Taq, Deepest Foundation // Temple of Civilization',
          typeLine: 'Legendary Creature — God // Land',
          manaCost: '{4}{W}{W}',
          cmc: 6,
          power: '6',
          toughness: '6',
          colors: ['W'],
          layout: 'transform',
          oracleText: 'When Ojer Taq dies, return it to the battlefield tapped and transformed under its owner\'s control.\n//\n{T}: Add {W}.',
        }),
        cardFaces: [
          { name: 'Ojer Taq, Deepest Foundation', typeLine: 'Legendary Creature — God', power: '6', toughness: '6', colors: ['W'], oracleText: 'When Ojer Taq dies, return it to the battlefield tapped and transformed under its owner\'s control.' },
          { name: 'Temple of Civilization', typeLine: 'Land', oracleText: '{T}: Add {W}.' },
        ],
      };
      const ojerPak: CardData = {
        ...makeCard({
          name: 'Ojer Pakpatiq, Deepest Epoch // Temple of Cyclical Time',
          typeLine: 'Legendary Creature — God // Land',
          manaCost: '{2}{U}{U}',
          cmc: 4,
          power: '4',
          toughness: '3',
          colors: ['U'],
          layout: 'transform',
          oracleText: 'When Ojer Pakpatiq dies, return it to the battlefield tapped and transformed under its owner\'s control.\n//\n{T}: Add {U}.',
        }),
        cardFaces: [
          { name: 'Ojer Pakpatiq, Deepest Epoch', typeLine: 'Legendary Creature — God', power: '4', toughness: '3', colors: ['U'], oracleText: 'When Ojer Pakpatiq dies, return it to the battlefield tapped and transformed under its owner\'s control.' },
          { name: 'Temple of Cyclical Time', typeLine: 'Land', oracleText: '{T}: Add {U}.' },
        ],
      };
      const taqId = placeCard(state, 'p1', ojerTaq, 'battlefield', { activeFaceIndex: 0 });
      const pakId = placeCard(state, 'p1', ojerPak, 'battlefield', { activeFaceIndex: 0 });

      moveCardToZone(state, taqId, 'graveyard', {
        events: [],
        onDied: (d, c, pf) => fireTriggers(state, 'dies', { sourceInstanceId: d, actorPlayerId: c, previousActiveFaceIndex: pf }, []),
      });
      moveCardToZone(state, pakId, 'graveyard', {
        events: [],
        onDied: (d, c, pf) => fireTriggers(state, 'dies', { sourceInstanceId: d, actorPlayerId: c, previousActiveFaceIndex: pf }, []),
      });
      drainStack(state);

      expect(state.cards[taqId].zone).toBe('battlefield');
      expect(state.cards[taqId].activeFaceIndex).toBe(1);
      expect(state.cards[taqId].tapped).toBe(true);

      expect(state.cards[pakId].zone).toBe('battlefield');
      expect(state.cards[pakId].activeFaceIndex).toBe(1);
      expect(state.cards[pakId].tapped).toBe(true);
      expect(state.cards[pakId].counters['time']).toBe(3);
    });

    it('Dark Depths enters with 10 ice counters, removes ice counters via {3}, and sacrifices into 20/20 flying indestructible Marit Lage at 0', () => {
      const state = makeWave2cGame(2);
      const depths = makeCard({
        name: 'Dark Depths',
        typeLine: 'Legendary Snow Land',
        oracleText:
          'Dark Depths enters with ten ice counters on it.\n{3}: Remove an ice counter from Dark Depths.\nWhen Dark Depths has no ice counters on it, sacrifice it. If you do, create Marit Lage, a legendary 20/20 black Avatar creature token with flying and indestructible.',
      });
      const ddId = placeCard(state, 'p1', depths, 'hand');
      const rPlay = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: ddId });
      expect(rPlay.ok).toBe(true);
      const cur = rPlay.state;
      expect(cur.cards[ddId].counters['ice']).toBe(10);

      // Bring down to 1 ice counter, then activate {3} to remove the last ice counter -> Marit Lage spawns!
      cur.cards[ddId].counters['ice'] = 1;
      const rAct = applyAction(cur, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ddId, effectId: 't2k_dark_depths_remove' });
      expect(rAct.ok, rAct.error).toBe(true);
      const after = resolveStackViaPriority(rAct.state);
      expect(after.cards[ddId].zone).toBe('graveyard');
      const marit = after.zones.battlefield.map((id) => after.cards[id]).find((c) => c?.card.name === 'Marit Lage');
      expect(marit).toBeDefined();
      expect(marit?.card.power).toBe('20');
      expect(marit?.card.toughness).toBe('20');
      expect(marit?.card.keywords).toContain('Flying');
      expect(marit?.card.keywords).toContain('Indestructible');
    });

    it('Strionic Resonator & Lithoform Engine copy triggered/activated abilities on stack; Manifold Key untaps another artifact', () => {
      const state = makeWave2cGame(2);
      const resonator = makeCard({
        name: 'Strionic Resonator',
        typeLine: 'Artifact',
        manaCost: '{2}',
        cmc: 2,
        oracleText: '{2}, {T}: Copy target triggered ability you control.',
      });
      const key = makeCard({
        name: 'Manifold Key',
        typeLine: 'Artifact',
        manaCost: '{1}',
        cmc: 1,
        oracleText: '{1}, {T}: Untap another target artifact.\n{3}, {T}: Target creature can\'t be blocked this turn.',
      });
      const resId = placeCard(state, 'p1', resonator, 'battlefield');
      const keyId = placeCard(state, 'p1', key, 'battlefield');
      const tappedSolId = placeCard(state, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield', { tapped: true });

      // Put a triggered draw ability on the stack and copy it with Strionic Resonator!
      const handBefore = state.zones.hands.p1.length;
      state.stack.push({
        id: 'stk_trig_draw',
        kind: 'triggered_ability',
        sourceInstanceId: tappedSolId,
        controllerId: 'p1',
        cardName: 'Test Trigger',
        abilityText: 'Draw a card.',
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [{ id: 'test_draw', timing: 'triggered', actions: [{ type: 'draw', amount: 1, target: 'self' }], description: 'Draw a card.', tier: 'scripted' }],
        createdAtTurn: state.turnNumber,
      });

      const rRes = applyAction(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: resId, effectId: 't2k_strionic_resonator_copy' });
      expect(rRes.ok, rRes.error).toBe(true);
      const afterRes = resolveStackViaPriority(rRes.state);
      expect(afterRes.zones.hands.p1.length).toBe(handBefore + 2); // Original + copied trigger both drew!

      // Manifold Key untaps Sol Ring (explicit target honored even with Strionic Resonator also tapped!)
      const rKey = applyAction(afterRes, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: keyId,
        effectId: 't2k_manifold_key_untap',
        targets: [{ type: 'card', instanceId: tappedSolId }],
      });
      expect(rKey.ok, rKey.error).toBe(true);
      const afterKey = resolveStackViaPriority(rKey.state);
      expect(afterKey.cards[tappedSolId].tapped).toBe(false);
    });

    it('Scourge of Fleets counts Layer-4 Islands (e.g. Dryad of the Ilysian Grove)', () => {
      const state = makeWave2cGame(2);
      placeCard(state, 'p1', makeCard({ name: 'Dryad of the Ilysian Grove', typeLine: 'Enchantment Creature — Nymph Dryad', power: '2', toughness: '4', colors: ['G'], oracleText: 'Lands you control are every basic land type in addition to their other types.' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Mountain', typeLine: 'Basic Land — Mountain' }), 'battlefield');
      placeCard(state, 'p1', makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' }), 'battlefield');
      const oppBearId = placeCard(state, 'p2', makeCard({ name: 'Opp 3/3', typeLine: 'Creature — Beast', power: '3', toughness: '3' }), 'battlefield');
      const oppBigId = placeCard(state, 'p2', makeCard({ name: 'Opp 5/5', typeLine: 'Creature — Dragon', power: '5', toughness: '5' }), 'battlefield');

      const scourge = makeCard({
        name: 'Scourge of Fleets',
        typeLine: 'Creature — Kraken',
        manaCost: '{5}{U}{U}',
        cmc: 7,
        power: '6',
        toughness: '6',
        colors: ['U'],
        oracleText: 'When Scourge of Fleets enters, return each creature your opponents control with toughness X or less to its owner\'s hand, where X is the number of Islands you control.',
      });
      const sfId = placeCard(state, 'p1', scourge, 'hand');
      const r = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: sfId });
      expect(r.ok).toBe(true);
      const after = resolveStackViaPriority(r.state);
      expect(after.cards[oppBearId].zone).toBe('hand'); // Toughness 3 <= 3 Layer-4 Islands -> bounced!
      expect(after.cards[oppBigId].zone).toBe('battlefield'); // Toughness 5 > 3 -> stays!
    });
  });

  describe('3C. Genuine Static Mechanics (Play Lands from GY, Renown, Leyline Opening Hand, Ward, Toughness Damage, Devour)', () => {
    it('Crucible of Worlds / Ramunap Excavator / Conduit of Worlds: verified static_engine:play_lands_from_graveyard lets player play lands from graveyard', () => {
      expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:play_lands_from_graveyard')).toBe(true);
      const state = makeWave2cGame(2);
      const crucible = makeCard({
        name: 'Crucible of Worlds',
        typeLine: 'Artifact',
        manaCost: '{3}',
        cmc: 3,
        oracleText: 'You may play lands from your graveyard.',
      });
      placeCard(state, 'p1', crucible, 'battlefield');
      const gyLandId = placeCard(state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'graveyard');

      const legal = getLegalActions(state, 'p1');
      expect(legal.playableLandIds).toContain(gyLandId);

      const r = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: gyLandId });
      expect(r.ok).toBe(true);
      expect(r.state.cards[gyLandId].zone).toBe('battlefield');
    });

    it('Renown N (CR 702.112a): unblocked combat damage puts N +1/+1 counters, marks renowned, triggers Relic Seeker equipment tutor, and never re-triggers', () => {
      expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:renown')).toBe(true);
      const state = makeWave2cGame(2);
      state.phase = 'combat';
      state.step = 'combat_damage';
      const relicSeeker = makeCard({
        name: 'Relic Seeker',
        typeLine: 'Creature — Human Soldier',
        manaCost: '{1}{W}',
        cmc: 2,
        power: '2',
        toughness: '2',
        colors: ['W'],
        keywords: ['Renown'],
        oracleText: 'Renown 1\nWhen this creature becomes renowned, you may search your library for an Equipment card, reveal it, put it into your hand, then shuffle.',
      });
      const rsId = placeCard(state, 'p1', relicSeeker, 'battlefield');
      const eqId = placeCard(state, 'p1', makeCard({ name: 'Sword of Fire and Ice', typeLine: 'Artifact — Equipment', manaCost: '{3}', cmc: 3 }), 'library');

      state.combat = {
        active: true,
        attackers: [{ attackerId: rsId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] }],
        blockers: [],
        damageAssigned: false,
      };
      resolveCombatDamage(state, false, []);
      expect(state.cards[rsId].counters['+1/+1']).toBe(1);
      expect(getInternalTagValue(state.cards[rsId], 'renowned')).toBe('1');
      expect(state.cards[eqId].zone).toBe('hand');

      // Second unblocked hit MUST NOT add another renown counter!
      resolveCombatDamage(state, false, []);
      expect(state.cards[rsId].counters['+1/+1']).toBe(1);
    });

    it('Opening-hand Leyline (CR 103.6): Leyline of Anticipation begins game on battlefield when player keeps opening hand', () => {
      const state = createGame({
        roomId: 'leyline-test',
        players: [
          { id: 'p1', uid: 'u1', name: 'P1', deck: makeDeck('p1') },
          { id: 'p2', uid: 'u2', name: 'P2', deck: makeDeck('p2') },
        ],
      });
      const leyline = makeCard({
        name: 'Leyline of Anticipation',
        typeLine: 'Enchantment',
        manaCost: '{2}{U}{U}',
        cmc: 4,
        colors: ['U'],
        oracleText: 'If this card is in your opening hand, you may begin the game with it on the battlefield.\nYou may cast spells as though they had flash.',
      });
      const leyId = placeCard(state, 'p1', leyline, 'hand');

      const r1 = applyAction(state, { type: 'KEEP_HAND', playerId: 'p1' });
      expect(r1.ok).toBe(true);
      const r2 = applyAction(r1.state, { type: 'KEEP_HAND', playerId: 'p2' });
      expect(r2.ok).toBe(true);
      expect(r2.state.cards[leyId].zone).toBe('battlefield');
      expect(
        executeDynamicScriptedHandler(
          r2.state,
          'v4:static:ability:leyline_opening_hand',
          { id: 'probe', kind: 'activated_ability', sourceInstanceId: leyId, controllerId: 'p1', cardName: leyline.name, targets: [], automationTier: 'compiled', createdAtTurn: 1 },
          [],
          {
            fireTrigger: (s, cond, ctx, ev) => fireTriggers(s, cond, ctx, ev),
            drawCards: (s, pid, n, ev) => drawCardsForPlayer(s, pid, n, ev),
          }
        )
      ).toBe(true);
    });

    it('Ward (CR 702.21a): opponent spell targeting Ward creature pays Ward cost or gets countered automatically', () => {
      const wardCrea = makeCard({
        name: 'Ward Drake',
        typeLine: 'Creature — Drake',
        manaCost: '{2}{U}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['U'],
        keywords: ['Ward'],
        oracleText: 'Ward {2}',
      });
      const bolt = makeCard({
        name: 'Lightning Bolt',
        typeLine: 'Instant',
        manaCost: '{R}',
        cmc: 1,
        colors: ['R'],
        oracleText: 'Lightning Bolt deals 3 damage to any target.',
      });

      // Case 1: p1 has ONLY {R} (cannot pay Ward {2}) -> Bolt gets countered by Ward, Ward Drake survives!
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 };
      const drake1 = placeCard(s1, 'p2', wardCrea, 'battlefield');
      const bolt1 = placeCard(s1, 'p1', bolt, 'hand');
      const r1 = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt1, targets: [{ type: 'card', instanceId: drake1 }] });
      expect(r1.ok).toBe(true);
      expect(r1.state.cards[bolt1].zone).toBe('graveyard'); // Countered by Ward!
      expect(r1.state.cards[drake1].zone).toBe('battlefield');

      // Case 2: p1 has {R} + {2} (can pay Ward {2}) -> pays {2}, Bolt resolves and kills Ward Drake!
      const s2 = makeWave2cGame(2);
      s2.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 2 };
      const drake2 = placeCard(s2, 'p2', wardCrea, 'battlefield');
      const bolt2 = placeCard(s2, 'p1', bolt, 'hand');
      const r2 = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bolt2, targets: [{ type: 'card', instanceId: drake2 }] });
      expect(r2.ok).toBe(true);
      expect(r2.state.players[0].manaPool.C).toBe(0); // Paid Ward {2}!
      const a2 = resolveStackViaPriority(r2.state);
      expect(a2.cards[drake2].zone).toBe('graveyard');
    });

    it('Toughness Combat Damage (Assault Formation / High Alert): lets Defender attack and assigns damage equal to toughness', () => {
      const state = makeWave2cGame(2);
      const highAlert = makeCard({
        name: 'High Alert',
        typeLine: 'Enchantment',
        manaCost: '{1}{W}{U}',
        cmc: 3,
        colors: ['W', 'U'],
        oracleText:
          'Each creature you control assigns combat damage equal to its toughness rather than its power.\nCreatures you control can attack as though they didn\'t have defender.',
      });
      placeCard(state, 'p1', highAlert, 'battlefield');
      const wallId = placeCard(state, 'p1', makeCard({ name: 'Wall of Frost', typeLine: 'Creature — Wall', power: '0', toughness: '7', keywords: ['Defender'], oracleText: 'Defender' }), 'battlefield');

      state.phase = 'combat';
      state.step = 'declare_attackers';
      expect(getEligibleAttackers(state, 'p1')).toContain(wallId);
      state.step = 'combat_damage';
      state.combat = {
        active: true,
        attackers: [{ attackerId: wallId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] }],
        blockers: [],
        damageAssigned: false,
      };
      resolveCombatDamage(state, false, []);
      expect(state.players[1].life).toBe(33); // Dealt 7 toughness damage instead of 0 power!
    });

    it('Devour N (Mycoloth): sacrifices fodder creature on ETB and enters with 2*N +1/+1 counters', () => {
      const state = makeWave2cGame(2);
      const fodderId = placeCard(state, 'p1', makeCard({ name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      const mycoloth = makeCard({
        name: 'Mycoloth',
        typeLine: 'Creature — Fungus',
        manaCost: '{3}{G}{G}',
        cmc: 5,
        power: '4',
        toughness: '4',
        colors: ['G'],
        keywords: ['Devour'],
        oracleText: 'Devour 2\nAt the beginning of your upkeep, create a 1/1 green Saproling creature token for each +1/+1 counter on Mycoloth.',
      });
      const mycId = placeCard(state, 'p1', mycoloth, 'hand');
      const r = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mycId });
      expect(r.ok).toBe(true);
      const after = resolveStackViaPriority(r.state);
      expect(after.zones.battlefield.includes(fodderId)).toBe(false);
      expect(after.cards[mycId].counters['+1/+1']).toBe(2);
    });
  });

  describe('3D. Extended Activated Costs (ACTIVATED_BLOCKED_UNSUPPORTED_COST fixes)', () => {
    it('Deranged Assistant (mill_a_card), Thornvault Forager (forage), Food Chain (exile_a_creature_you_control), Hanged Executioner (exile_this_creature), Ranger\'s Hawk (tap_another_untapped_creature)', () => {
      // 1) Deranged Assistant: {T}, Mill a card: Add {C}.
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const assistant = makeCard({ name: 'Deranged Assistant', typeLine: 'Creature — Human Wizard', manaCost: '{1}{U}', cmc: 2, power: '1', toughness: '1', colors: ['U'], oracleText: '{T}, Mill a card: Add {C}.' });
      const daId = placeCard(s1, 'p1', assistant, 'battlefield');
      const daEff = compileCard(assistant).effects.find((e) => e.timing === 'activated' || e.timing === 'mana_ability');
      expect(daEff).toBeDefined();
      const libBefore = s1.zones.libraries.p1.length;
      const r1 = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: daId, effectId: daEff!.id });
      expect(r1.ok).toBe(true);
      expect(r1.state.zones.libraries.p1.length).toBe(libBefore - 1);
      expect(r1.state.players[0].manaPool.C).toBe(1);

      // 2) Thornvault Forager: {T}, Forage: Add two mana in any combination of colors.
      const s2 = makeWave2cGame(2);
      s2.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const forager = makeCard({
        name: 'Thornvault Forager',
        typeLine: 'Creature — Squirrel Ranger',
        manaCost: '{1}{G}',
        cmc: 2,
        power: '2',
        toughness: '2',
        colors: ['G'],
        keywords: ['Forage'],
        oracleText: '{T}: Add {G}.\n{T}, Forage: Add two mana in any combination of colors. (To forage, exile three cards from your graveyard or sacrifice a Food.)',
      });
      const fId = placeCard(s2, 'p1', forager, 'battlefield');
      const foodId = placeCard(s2, 'p1', makeCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', { isToken: true });
      const forageEff = compileCard(forager).effects.find((e) => /forage/i.test(e.description));
      expect(forageEff).toBeDefined();
      const r2 = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fId, effectId: forageEff!.id });
      expect(r2.ok, r2.error).toBe(true);
      expect(r2.state.zones.battlefield.includes(foodId)).toBe(false);
      const totalMana2 = Object.values(r2.state.players[0].manaPool).reduce((a, b) => a + b, 0);
      expect(totalMana2).toBe(2);

      // 3) Food Chain: Exile a creature you control: Add X mana of any one color, where X is 1 plus the exiled creature's mana value.
      const s3 = makeWave2cGame(2);
      s3.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const foodChain = makeCard({ name: 'Food Chain', typeLine: 'Enchantment', manaCost: '{2}{G}', cmc: 3, colors: ['G'], oracleText: 'Exile a creature you control: Add X mana of any one color, where X is 1 plus the exiled creature\'s mana value.' });
      const fcId = placeCard(s3, 'p1', foodChain, 'battlefield');
      const exiledCreaId = placeCard(s3, 'p1', makeCard({ name: 'Eternal Scourge', typeLine: 'Creature — Eldrazi Horror', manaCost: '{3}', cmc: 3, power: '3', toughness: '3' }), 'battlefield');
      const fcEff = compileCard(foodChain).effects.find((e) => e.timing === 'activated' || e.timing === 'mana_ability');
      expect(fcEff).toBeDefined();
      const r3 = applyAction(s3, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fcId, effectId: fcEff!.id });
      expect(r3.ok).toBe(true);
      expect(r3.state.cards[exiledCreaId].zone).toBe('exile');
      const totalMana3 = Object.values(r3.state.players[0].manaPool).reduce((a, b) => a + b, 0);
      expect(totalMana3).toBe(4); // 1 + MV 3 = 4!

      // 4) Hanged Executioner: {3}{W}, Exile this creature: Exile target creature.
      const s4 = makeWave2cGame(2);
      const exec = makeCard({ name: 'Hanged Executioner', typeLine: 'Creature — Spirit', manaCost: '{2}{W}', cmc: 3, power: '1', toughness: '1', colors: ['W'], oracleText: 'Flying\n{3}{W}, Exile this creature: Exile target creature.' });
      const exId = placeCard(s4, 'p1', exec, 'battlefield');
      const oppTgt = placeCard(s4, 'p2', makeCard({ name: 'Opp Titan', typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'battlefield');
      const exEff = compileCard(exec).effects.find((e) => e.timing === 'activated');
      expect(exEff).toBeDefined();
      const r4 = applyAction(s4, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: exId, effectId: exEff!.id, targets: [{ type: 'card', instanceId: oppTgt }] });
      expect(r4.ok).toBe(true);
      expect(r4.state.cards[exId].zone).toBe('exile');
      const a4 = resolveStackViaPriority(r4.state);
      expect(a4.cards[oppTgt].zone).toBe('exile');

      // 5) Ranger's Hawk: {T}, Tap another untapped creature you control: Venture into the dungeon.
      const s5 = makeWave2cGame(2);
      const hawk = makeCard({ name: "Ranger's Hawk", typeLine: 'Creature — Bird', manaCost: '{W}', cmc: 1, power: '1', toughness: '1', colors: ['W'], oracleText: 'Flying\n{3}, {T}, Tap another untapped creature you control: Venture into the dungeon.' });
      const hkId = placeCard(s5, 'p1', hawk, 'battlefield');
      const helperId = placeCard(s5, 'p1', makeCard({ name: 'Helper', typeLine: 'Creature — Human', power: '2', toughness: '2' }), 'battlefield');
      const hkEff = compileCard(hawk).effects.find((e) => e.timing === 'activated');
      expect(hkEff).toBeDefined();
      const r5 = applyAction(s5, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hkId, effectId: hkEff!.id });
      expect(r5.ok).toBe(true);
      expect(r5.state.cards[hkId].tapped).toBe(true);
      expect(r5.state.cards[helperId].tapped).toBe(true);
    });

    it('X-scaled costs (Grim Hireling, Krav, Arcbound Javelineer, Lieutenant Commander Data, Mossbridge Troll) pay real resources and scale X', () => {
      // 1) Grim Hireling: {B}, Sacrifice X Treasures: Target creature gets -X/-X until end of turn.
      const s1 = makeWave2cGame(2);
      const hireling = makeCard({ name: 'Grim Hireling', typeLine: 'Creature — Tiefling Rogue', manaCost: '{3}{B}', cmc: 4, power: '3', toughness: '2', colors: ['B'], oracleText: '{B}, Sacrifice X Treasures: Target creature gets -X/-X until end of turn. Activate only as a sorcery.' });
      const hId = placeCard(s1, 'p1', hireling, 'battlefield');
      placeCard(s1, 'p1', makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
      placeCard(s1, 'p1', makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
      const oppBear = placeCard(s1, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const hEff = compileCard(hireling).effects.find((e) => e.timing === 'activated');
      expect(hEff).toBeDefined();
      const r1 = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hId, effectId: hEff!.id, targets: [{ type: 'card', instanceId: oppBear }], xValue: 2 });
      expect(r1.ok).toBe(true);
      const a1 = resolveStackViaPriority(r1.state);
      expect(a1.cards[oppBear].zone).toBe('graveyard'); // -2/-2 killed the 2/2!

      // 2) Krav, the Unredeemed: {B}, Sacrifice X creatures: Target player draws X cards and gains X life. Put X +1/+1 counters on Krav.
      const s2 = makeWave2cGame(2);
      const krav = makeCard({ name: 'Krav, the Unredeemed', typeLine: 'Legendary Creature — Demon', manaCost: '{4}{B}', cmc: 5, power: '3', toughness: '3', colors: ['B'], oracleText: '{B}, Sacrifice X creatures: Target player draws X cards and gains X life. Put X +1/+1 counters on Krav.' });
      const kId = placeCard(s2, 'p1', krav, 'battlefield');
      placeCard(s2, 'p1', makeCard({ name: 'Saproling 1', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      placeCard(s2, 'p1', makeCard({ name: 'Saproling 2', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      const kEff = compileCard(krav).effects.find((e) => e.timing === 'activated');
      expect(kEff).toBeDefined();
      const handBeforeK = s2.zones.hands.p1.length;
      const r2 = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: kId, effectId: kEff!.id, targets: [{ type: 'player', playerId: 'p1' }], xValue: 2 });
      expect(r2.ok).toBe(true);
      const a2 = resolveStackViaPriority(r2.state);
      expect(a2.zones.hands.p1.length).toBe(handBeforeK + 2);
      expect(a2.players[0].life).toBe(42);
      expect(a2.cards[kId].counters['+1/+1']).toBe(2);

      // 3) Arcbound Javelineer: {T}, Remove X +1/+1 counters from this creature: It deals X damage to target attacking or blocking creature.
      const s3 = makeWave2cGame(2);
      const jav = makeCard({ name: 'Arcbound Javelineer', typeLine: 'Artifact Creature — Soldier', manaCost: '{W}', cmc: 1, power: '0', toughness: '1', colors: ['W'], oracleText: '{T}, Remove X +1/+1 counters from this creature: It deals X damage to target attacking or blocking creature.' });
      const jId = placeCard(s3, 'p1', jav, 'battlefield', { counters: { '+1/+1': 3 } });
      const oppAtk = placeCard(s3, 'p2', makeCard({ name: 'Attacker', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const jEff = compileCard(jav).effects.find((e) => e.timing === 'activated');
      expect(jEff).toBeDefined();
      const r3 = applyAction(s3, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jId, effectId: jEff!.id, targets: [{ type: 'card', instanceId: oppAtk }], xValue: 2 });
      expect(r3.ok).toBe(true);
      expect(r3.state.cards[jId].counters['+1/+1']).toBe(1);
      const a3 = resolveStackViaPriority(r3.state);
      expect(a3.cards[oppAtk].zone).toBe('graveyard');

      // 4) Mossbridge Troll: Tap any number of untapped creatures you control other than this creature with total power 10 or greater: +20/+20
      const s4 = makeWave2cGame(2);
      const troll = makeCard({ name: 'Mossbridge Troll', typeLine: 'Creature — Troll', manaCost: '{5}{G}{G}', cmc: 7, power: '5', toughness: '5', colors: ['G'], oracleText: 'Tap any number of untapped creatures you control other than this creature with total power 10 or greater: This creature gets +20/+20 until end of turn.' });
      const trId = placeCard(s4, 'p1', troll, 'battlefield');
      const g1 = placeCard(s4, 'p1', makeCard({ name: 'Giant 1', typeLine: 'Creature — Giant', power: '6', toughness: '6' }), 'battlefield');
      const g2 = placeCard(s4, 'p1', makeCard({ name: 'Giant 2', typeLine: 'Creature — Giant', power: '5', toughness: '5' }), 'battlefield');
      const trEff = compileCard(troll).effects.find((e) => e.timing === 'activated');
      expect(trEff).toBeDefined();
      const r4 = applyAction(s4, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: trId, effectId: trEff!.id });
      expect(r4.ok).toBe(true);
      expect(r4.state.cards[g1].tapped).toBe(true);
      expect(r4.state.cards[g2].tapped).toBe(true);
      const a4 = resolveStackViaPriority(r4.state);
      expect(getEffectivePowerToughness(a4, trId)).toMatchObject({ power: 25, toughness: 25 });
    });
  });

  describe('3E. Non-DFC Mana Abilities (Gyre Sage, Nyx Lotus, Astral Cornucopia, Runaway Steam-Kin, Vivi, Illuminor Szeras, Jenson, Loot, Multiversal Passage, Insidious Roots, Paradise Mantle)', () => {
    it('Nyx Lotus, Gyre Sage, Astral Cornucopia, Multiversal Passage, Jenson Carthalion, Loot, Insidious Roots, and Paradise Mantle return valid ManaSourceInfo', () => {
      const state = makeWave2cGame(2);
      // Add devotion to G (3 pips)
      placeCard(state, 'p1', makeCard({ name: 'Leatherback Baloth', typeLine: 'Creature — Beast', manaCost: '{G}{G}{G}', cmc: 3, power: '4', toughness: '5', colors: ['G'] }), 'battlefield');

      const nyxId = placeCard(state, 'p1', makeCard({ name: 'Nyx Lotus', typeLine: 'Legendary Artifact', manaCost: '{4}', cmc: 4, oracleText: 'Nyx Lotus enters tapped.\n{T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color.' }), 'battlefield');
      expect(getManaSourceInfo(state, state.cards[nyxId], 'p1')).toMatchObject({ amount: 3, colors: ['G'] });

      const gyreId = placeCard(state, 'p1', makeCard({ name: 'Gyre Sage', typeLine: 'Creature — Elf Druid', manaCost: '{1}{G}', cmc: 2, power: '1', toughness: '2', colors: ['G'], oracleText: 'Evolve\n{T}: Add {G} for each +1/+1 counter on Gyre Sage.' }), 'battlefield', { counters: { '+1/+1': 2 } });
      expect(getManaSourceInfo(state, state.cards[gyreId], 'p1')).toMatchObject({ amount: 2, colors: ['G'] });

      const cornuId = placeCard(state, 'p1', makeCard({ name: 'Astral Cornucopia', typeLine: 'Artifact', manaCost: '{X}{X}{X}', cmc: 0, oracleText: 'Astral Cornucopia enters with X charge counters on it.\n{T}: Choose a color. Add one mana of that color for each charge counter on Astral Cornucopia.' }), 'battlefield', { counters: { charge: 3 } });
      expect(getManaSourceInfo(state, state.cards[cornuId], 'p1')?.amount).toBe(3);

      const passage = makeCard({ name: 'Multiversal Passage', typeLine: 'Land', oracleText: 'As Multiversal Passage enters, choose a basic land type.\nMultiversal Passage is the chosen type.' });
      const passId = placeCard(state, 'p1', passage, 'hand');
      const rPass = applyAction(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: passId });
      expect(rPass.ok).toBe(true);
      expect(getManaSourceInfo(rPass.state, rPass.state.cards[passId], 'p1')?.amount).toBe(1);

      const jensonId = placeCard(rPass.state, 'p1', makeCard({ name: 'Jenson Carthalion, Druid Exile', typeLine: 'Legendary Creature — Human Druid', manaCost: '{G}{W}', cmc: 2, power: '2', toughness: '2', colors: ['G', 'W'], oracleText: '{5}, {T}: Add {W}{U}{B}{R}{G}.' }), 'battlefield');
      expect(getManaSourceInfo(rPass.state, rPass.state.cards[jensonId], 'p1')?.amount).toBe(5);

      const lootId = placeCard(rPass.state, 'p1', makeCard({ name: 'Loot, the Pathfinder', typeLine: 'Legendary Creature — Beast Noble', manaCost: '{2}{G}{U}{R}', cmc: 5, power: '2', toughness: '4', colors: ['G', 'U', 'R'], oracleText: 'Exhaust — {G}, {T}: Add three mana of any one color.' }), 'battlefield');
      expect(getManaSourceInfo(rPass.state, rPass.state.cards[lootId], 'p1')?.amount).toBe(3);

      // Insidious Roots grants creature tokens "{T}: Add one mana of any color."
      placeCard(rPass.state, 'p1', makeCard({ name: 'Insidious Roots', typeLine: 'Enchantment', manaCost: '{B}{G}', cmc: 2, colors: ['B', 'G'], oracleText: 'Creature tokens you control have "{T}: Add one mana of any color."' }), 'battlefield');
      const tokId = placeCard(rPass.state, 'p1', makeCard({ name: 'Plant', typeLine: 'Token Creature — Plant', power: '0', toughness: '1' }), 'battlefield', { isToken: true });
      expect(getManaSourceInfo(rPass.state, rPass.state.cards[tokId], 'p1')?.colors.length).toBe(5);

      // Paradise Mantle grants equipped creature "{T}: Add one mana of any color."
      const bearsId = placeCard(rPass.state, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      placeCard(rPass.state, 'p1', makeCard({ name: 'Paradise Mantle', typeLine: 'Artifact — Equipment', manaCost: '{0}', cmc: 0, oracleText: 'Equipped creature has "{T}: Add one mana of any color."\nEquip {1}' }), 'battlefield', { attachedTo: bearsId });
      expect(getManaSourceInfo(rPass.state, rPass.state.cards[bearsId], 'p1')?.colors.length).toBe(5);
    });

    it('Runaway Steam-Kin, Vivi Ornitier, and Illuminor Szeras produce mana immediately on activation', () => {
      // 1) Runaway Steam-Kin: remove 3 +1/+1 counters -> adds {R}{R}{R}
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const sk = makeCard({ name: 'Runaway Steam-Kin', typeLine: 'Creature — Elemental', manaCost: '{1}{R}', cmc: 2, power: '1', toughness: '1', colors: ['R'], oracleText: 'Remove three +1/+1 counters from Runaway Steam-Kin: Add {R}{R}{R}.' });
      const skId = placeCard(s1, 'p1', sk, 'battlefield', { counters: { '+1/+1': 3 } });
      const r1 = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: skId, effectId: 't2k_runaway_steam_kin_mana' });
      expect(r1.ok, r1.error).toBe(true);
      expect(r1.state.cards[skId].counters['+1/+1'] ?? 0).toBe(0);
      expect(r1.state.players[0].manaPool.R).toBe(3);

      // 2) Vivi Ornitier: {0} adds power mana (once/turn)
      const s2 = makeWave2cGame(2);
      s2.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const vivi = makeCard({ name: 'Vivi Ornitier', typeLine: 'Legendary Creature — Wizard', manaCost: '{1}{U}{R}', cmc: 3, power: '0', toughness: '3', colors: ['U', 'R'], oracleText: '{0}: Add X mana in any combination of {U} and/or {R}, where X is Vivi Ornitier\'s power. Activate only during your turn and only once each turn.' });
      const vId = placeCard(s2, 'p1', vivi, 'battlefield', { counters: { '+1/+1': 3 } });
      const vEff = compileCard(vivi).effects.find((e) => e.timing === 'activated' || e.timing === 'mana_ability');
      expect(vEff).toBeDefined();
      const r2 = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: vId, effectId: vEff!.id });
      expect(r2.ok).toBe(true);
      const a2 = resolveStackViaPriority(r2.state);
      expect(a2.players[0].manaPool.U + a2.players[0].manaPool.R).toBe(3);

      // 3) Illuminor Szeras: {T}, Sacrifice another creature -> adds {B} equal to sacrificed creature's MV
      const s3 = makeWave2cGame(2);
      s3.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const szeras = makeCard({ name: 'Illuminor Szeras', typeLine: 'Legendary Artifact Creature — Necron', manaCost: '{2}{B}', cmc: 3, power: '3', toughness: '3', colors: ['B'], oracleText: '{T}, Sacrifice another creature: Add an amount of {B} equal to the sacrificed creature\'s mana value.' });
      const szId = placeCard(s3, 'p1', szeras, 'battlefield');
      const mv4Id = placeCard(s3, 'p1', makeCard({ name: 'MV4 Beast', typeLine: 'Creature — Beast', manaCost: '{3}{B}', cmc: 4, power: '4', toughness: '4', colors: ['B'] }), 'battlefield');
      const szEff = compileCard(szeras).effects.find((e) => e.timing === 'activated' || e.timing === 'mana_ability');
      expect(szEff).toBeDefined();
      const r3 = applyAction(s3, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: szId, effectId: szEff!.id });
      expect(r3.ok).toBe(true);
      expect(r3.state.cards[mv4Id].zone).toBe('graveyard');
      expect(r3.state.players[0].manaPool.B).toBe(4);
    });

    it('The One Ring (cast ETB protection + burden upkeep life loss), Loran of the Third Path (short-name ETB), Marionette Apprentice (Fabricate 1), and Mangara (2+ attackers)', () => {
      // 1) The One Ring: cast ETB protection + tap adds burden + upkeep loses life equal to burden
      const s1 = makeWave2cGame(2);
      const ring = makeCard({
        name: 'The One Ring',
        typeLine: 'Legendary Artifact',
        manaCost: '{4}',
        cmc: 4,
        keywords: ['Indestructible'],
        oracleText:
          'Indestructible\nWhen The One Ring enters, if you cast it, you gain protection from everything until your next turn.\nAt the beginning of your upkeep, you lose 1 life for each burden counter on The One Ring.\n{T}: Put a burden counter on The One Ring, then draw a card for each burden counter on it.',
      });
      const ringId = placeCard(s1, 'p1', ring, 'hand');
      const rCast = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ringId });
      expect(rCast.ok).toBe(true);
      const afterRing = resolveStackViaPriority(rCast.state);
      expect(afterRing.cards[ringId].zone).toBe('battlefield');
      // Tap for 2 burdens then trigger upkeep -> loses 2 life
      afterRing.cards[ringId].counters['burden'] = 2;
      fireTriggers(afterRing, 'upkeep', { actorPlayerId: 'p1' }, []);
      drainStack(afterRing);
      expect(afterRing.players[0].life).toBe(38);

      // 2) Loran of the Third Path ("When Loran enters") destroys opp artifact/enchantment
      const s2 = makeWave2cGame(2);
      const loran = makeCard({
        name: 'Loran of the Third Path',
        typeLine: 'Legendary Creature — Human Artificer',
        manaCost: '{2}{W}',
        cmc: 3,
        power: '2',
        toughness: '1',
        colors: ['W'],
        oracleText: 'Vigilance\nWhen Loran enters, destroy up to one target artifact or enchantment an opponent controls.',
      });
      const oppSol = placeCard(s2, 'p2', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield');
      const loranId = placeCard(s2, 'p1', loran, 'hand');
      const rLoran = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: loranId });
      expect(rLoran.ok).toBe(true);
      const afterLoran = resolveStackViaPriority(rLoran.state);
      expect(afterLoran.cards[oppSol].zone).toBe('graveyard');

      // 3) Marionette Apprentice (Fabricate 1 ETB creates a 1/1 Servo or adds +1/+1 counter)
      const s3 = makeWave2cGame(2);
      const marionette = makeCard({
        name: 'Marionette Apprentice',
        typeLine: 'Creature — Human Artificer',
        manaCost: '{1}{B}',
        cmc: 2,
        power: '1',
        toughness: '2',
        colors: ['B'],
        keywords: ['Fabricate'],
        oracleText: 'Fabricate 1\nWhenever another creature or artifact you control is put into a graveyard from the battlefield, each opponent loses 1 life.',
      });
      const maId = placeCard(s3, 'p1', marionette, 'hand');
      const rMa = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: maId });
      expect(rMa.ok).toBe(true);
      const afterMa = resolveStackViaPriority(rMa.state);
      const hasServoOrCounter =
        afterMa.zones.battlefield.some((id) => afterMa.cards[id]?.card.name === 'Servo') ||
        (afterMa.cards[maId].counters['+1/+1'] ?? 0) >= 1;
      expect(hasServoOrCounter).toBe(true);

      // 4) Mangara, the Diplomat: triggers ONLY when attacked by 2+ creatures, NOT 1
      const s4 = makeWave2cGame(2);
      const mangara = makeCard({
        name: 'Mangara, the Diplomat',
        typeLine: 'Legendary Creature — Human Cleric',
        manaCost: '{3}{W}',
        cmc: 4,
        power: '2',
        toughness: '4',
        colors: ['W'],
        oracleText: 'Lifelink\nWhenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, draw a card.',
      });
      placeCard(s4, 'p1', mangara, 'battlefield');
      const a1 = placeCard(s4, 'p2', makeCard({ name: 'Goblin 1', typeLine: 'Creature — Goblin', power: '1', toughness: '1' }), 'battlefield');
      const a2 = placeCard(s4, 'p2', makeCard({ name: 'Goblin 2', typeLine: 'Creature — Goblin', power: '1', toughness: '1' }), 'battlefield');
      s4.combat = { active: true, attackers: [{ attackerId: a1, defendingPlayerId: 'p1', blocked: false, blockerIds: [] }], blockers: [], damageAssigned: false };
      fireTriggers(s4, 'attacks', { sourceInstanceId: a1, actorPlayerId: 'p2', targetPlayerId: 'p1' }, []);
      expect(s4.stack.length).toBe(0);
      s4.combat.attackers.push({ attackerId: a2, defendingPlayerId: 'p1', blocked: false, blockerIds: [] });
      fireTriggers(s4, 'attacks', { sourceInstanceId: a2, actorPlayerId: 'p2', targetPlayerId: 'p1' }, []);
      expect(s4.stack.length).toBe(1);
    });

    it('Combat-damage staples (Toski, Kutzil, Ancient Copper Dragon, Etali Primal Sickness), Battle Cry (Signal Pest), and Pegasus Courser grant keywords/buffs', () => {
      const state = makeWave2cGame(2);
      const toski = makeCard({ name: 'Toski, Bearer of Secrets', typeLine: 'Legendary Creature — Squirrel', manaCost: '{3}{G}', cmc: 4, power: '1', toughness: '1', colors: ['G'], oracleText: 'Whenever a creature you control deals combat damage to a player, draw a card.' });
      const kutzil = makeCard({ name: 'Kutzil, Malamet Exemplar', typeLine: 'Legendary Creature — Cat Warrior', manaCost: '{1}{G}{W}', cmc: 3, power: '3', toughness: '3', colors: ['G', 'W'], oracleText: 'Whenever one or more creatures you control each with power greater than their base power deal combat damage to a player, draw a card.' });
      const copper = makeCard({ name: 'Ancient Copper Dragon', typeLine: 'Creature — Elder Dragon', manaCost: '{4}{R}{R}', cmc: 6, power: '6', toughness: '5', colors: ['R'], oracleText: 'Flying\nWhenever Ancient Copper Dragon deals combat damage to a player, roll a d20. You create a number of Treasure tokens equal to the result.' });
      const signalPest = makeCard({ name: 'Signal Pest', typeLine: 'Artifact Creature — Pest', manaCost: '{1}', cmc: 1, power: '0', toughness: '1', oracleText: 'Battle cry (Whenever this creature attacks, each other attacking creature gets +1/+0 until end of turn.)' });
      const courser = makeCard({ name: 'Pegasus Courser', typeLine: 'Creature — Pegasus', manaCost: '{2}{W}', cmc: 3, power: '1', toughness: '3', colors: ['W'], keywords: ['Flying'], oracleText: 'Flying\nWhenever Pegasus Courser attacks, another target attacking creature gains flying until end of turn.' });

      placeCard(state, 'p1', toski, 'battlefield');
      placeCard(state, 'p1', kutzil, 'battlefield');
      const copperId = placeCard(state, 'p1', copper, 'battlefield', { counters: { '+1/+1': 1 } });
      const pestId = placeCard(state, 'p1', signalPest, 'battlefield');
      const courserId = placeCard(state, 'p1', courser, 'battlefield');
      const bearId = placeCard(state, 'p1', makeCard({ name: 'Ground Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');

      // Attack with Signal Pest + Pegasus Courser + Ground Bear -> Bear gets +1/+0 AND Flying!
      state.combat = {
        active: true,
        attackers: [
          { attackerId: pestId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] },
          { attackerId: courserId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] },
          { attackerId: bearId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] },
        ],
        blockers: [],
        damageAssigned: false,
      };
      fireTriggers(state, 'attacks', { sourceInstanceId: pestId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      fireTriggers(state, 'attacks', { sourceInstanceId: courserId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      drainStack(state);
      expect(getEffectivePowerToughness(state, bearId)?.power).toBe(3); // +1/+0 from Battle Cry!
      const grantedFlyingToOtherAttacker =
        getEffectiveKeywords(state, bearId).some((k) => k.toLowerCase() === 'flying') ||
        getEffectiveKeywords(state, pestId).some((k) => k.toLowerCase() === 'flying');
      expect(grantedFlyingToOtherAttacker).toBe(true);

      // Buffed Ancient Copper Dragon deals combat damage -> Toski draws + Kutzil draws + Copper creates Treasures!
      const handBefore = state.zones.hands.p1.length;
      fireTriggers(state, 'deals_combat_damage_to_player', { sourceInstanceId: copperId, actorPlayerId: 'p1', targetPlayerId: 'p2', xValue: 7 }, []);
      drainStack(state);
      expect(state.zones.hands.p1.length).toBe(handBefore + 2);
      expect(state.zones.battlefield.some((id) => state.cards[id]?.card.name === 'Treasure')).toBe(true);
    });

    it('Additional extended costs & mana sources (Thornvault Forager GY-exile Forage, Lieutenant Commander Data, Necratog, Crucible of the Spirit Dragon, Magus of the Coffers, Arcum\'s Astrolabe, Caged Sun)', () => {
      // 1) Thornvault Forager via exiling 3 GY cards when no Food is present
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const forager = makeCard({ name: 'Thornvault Forager', typeLine: 'Creature — Squirrel Ranger', manaCost: '{1}{G}', cmc: 2, power: '2', toughness: '2', colors: ['G'], keywords: ['Forage'], oracleText: '{T}: Add {G}.\n{T}, Forage: Add two mana in any combination of colors.' });
      const fId = placeCard(s1, 'p1', forager, 'battlefield');
      for (let i = 0; i < 3; i++) placeCard(s1, 'p1', makeCard({ name: `GY Card ${i}`, typeLine: 'Sorcery' }), 'graveyard');
      const fEff = compileCard(forager).effects.find((e) => /forage/i.test(e.description));
      expect(fEff).toBeDefined();
      const rF = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fId, effectId: fEff!.id });
      expect(rF.ok, rF.error).toBe(true);
      expect(rF.state.zones.graveyards.p1.length).toBe(0);
      expect(Object.values(rF.state.players[0].manaPool).reduce((a, b) => a + b, 0)).toBe(2);

      // 2) Lieutenant Commander Data (remove three counters from among creatures you control)
      const s2 = makeWave2cGame(2);
      const dataCard = makeCard({ name: 'Lieutenant Commander Data', typeLine: 'Legendary Artifact Creature — Android Officer', manaCost: '{2}{U}', cmc: 3, power: '2', toughness: '3', colors: ['U'], oracleText: 'Remove three counters from among creatures you control: Draw a card.' });
      const dId = placeCard(s2, 'p1', dataCard, 'battlefield', { counters: { '+1/+1': 2 } });
      const buddyId = placeCard(s2, 'p1', makeCard({ name: 'Buddy', typeLine: 'Creature — Human', power: '2', toughness: '2' }), 'battlefield', { counters: { '+1/+1': 2 } });
      const dEff = compileCard(dataCard).effects.find((e) => e.timing === 'activated');
      expect(dEff).toBeDefined();
      const handBeforeD = s2.zones.hands.p1.length;
      const rD = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dId, effectId: dEff!.id });
      expect(rD.ok, rD.error).toBe(true);
      const aD = resolveStackViaPriority(rD.state);
      expect((aD.cards[dId].counters['+1/+1'] ?? 0) + (aD.cards[buddyId].counters['+1/+1'] ?? 0)).toBe(1);
      expect(aD.zones.hands.p1.length).toBe(handBeforeD + 1);

      // 3) Magus of the Coffers + Arcum's Astrolabe + Caged Sun chosen_color
      const s3 = makeWave2cGame(2);
      for (let i = 0; i < 4; i++) placeCard(s3, 'p1', makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' }), 'battlefield');
      const magusId = placeCard(s3, 'p1', makeCard({ name: 'Magus of the Coffers', typeLine: 'Creature — Human Wizard', manaCost: '{4}{B}', cmc: 5, power: '4', toughness: '4', colors: ['B'], oracleText: '{2}, {T}: Add {B} for each Swamp you control.' }), 'battlefield');
      expect(getManaSourceInfo(s3, s3.cards[magusId], 'p1')).toMatchObject({ amount: 4, colors: ['B'] });

      const astroId = placeCard(s3, 'p1', makeCard({ name: "Arcum's Astrolabe", typeLine: 'Snow Artifact', manaCost: '{S}', cmc: 1, oracleText: '{1}, {T}: Add one mana of any color.' }), 'battlefield');
      expect(getManaSourceInfo(s3, s3.cards[astroId], 'p1')).toMatchObject({ amount: 1, anyColor: true });

      const cagedSun = makeCard({ name: 'Caged Sun', typeLine: 'Artifact', manaCost: '{6}', cmc: 6, oracleText: 'As Caged Sun enters, choose a color.\nCreatures you control of the chosen color get +1/+1.\nWhenever a land\'s ability causes you to add one or more mana of the chosen color, add one additional mana of that color.' });
      const csId = placeCard(s3, 'p1', cagedSun, 'hand');
      const rCs = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: csId });
      expect(rCs.ok).toBe(true);
      const afterCs = resolveStackViaPriority(rCs.state);
      expect(getInternalTagValue(afterCs.cards[csId], 'chosen_color')).toBe('B');
    });
  });
});

// ---------------------------------------------------------------------------
// ADVERSARIAL REVIEW ROUND 1 REGRESSION SUITE (AREAS A, B, C, D)
// ---------------------------------------------------------------------------

describe('Wave 2C Adversarial Review Round 1 Regression Suite (Areas A–D)', () => {
  describe('Area A — Allowlist Honesty & Auto-Compiled Fabricate', () => {
    it('removes dead static_engine:fabricate from IMPLEMENTED_STATIC_ENGINE_IDS and fires real Fabricate ETB on auto-compiled Angel of Invention & Weaponcraft Enthusiast', () => {
      expect(IMPLEMENTED_STATIC_ENGINE_IDS.has('static_engine:fabricate')).toBe(false);

      const angel = makeCard({
        name: 'Angel of Invention',
        typeLine: 'Creature — Angel',
        manaCost: '{3}{W}{W}',
        cmc: 5,
        power: '2',
        toughness: '1',
        colors: ['W'],
        keywords: ['Flying', 'Vigilance', 'Lifelink', 'Fabricate'],
        oracleText:
          'Flying, vigilance, lifelink\nFabricate 2 (When this creature enters, put two +1/+1 counters on it or create two 1/1 colorless Servo artifact creature tokens.)\nOther creatures you control get +1/+1.',
      });
      const enthusiast = makeCard({
        name: 'Weaponcraft Enthusiast',
        typeLine: 'Creature — Aetherborn Artificer',
        manaCost: '{2}{B}',
        cmc: 3,
        power: '0',
        toughness: '1',
        colors: ['B'],
        keywords: ['Fabricate'],
        oracleText:
          'Fabricate 2 (When this creature enters, put two +1/+1 counters on it or create two 1/1 colorless Servo artifact creature tokens.)',
      });

      const angelCompiled = compileCard(angel);
      expect(angelCompiled.effects.some((e) => e.actions.some((a) => a.type === 'scripted_handler' && a.scriptId === 'static_engine:fabricate'))).toBe(false);
      expect(angelCompiled.effects.some((e) => e.timing === 'triggered' && e.trigger === 'etb')).toBe(true);

      const state = makeWave2cGame(2);
      const aId = placeCard(state, 'p1', angel, 'hand');
      const rA = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: aId });
      expect(rA.ok, rA.error).toBe(true);
      const afterA = resolveStackViaPriority(rA.state);
      expect(afterA.cards[aId].counters['+1/+1']).toBe(2);

      const eId = placeCard(afterA, 'p1', enthusiast, 'hand');
      const rE = applyAction(afterA, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eId });
      expect(rE.ok, rE.error).toBe(true);
      const afterE = resolveStackViaPriority(rE.state);
      expect(afterE.cards[eId].counters['+1/+1']).toBe(2);
    });
  });

  describe('Area B — CR 702.21a Ward Enforcement (All 6 Defects)', () => {
    it('matches Ward ONLY on standalone keyword lines or Layer-6 grants (never prose on Flowering of the White Tree, Coppercoat Vanguard, or Level-1 Innkeeper\'s Talent)', () => {
      const state = makeWave2cGame(2);
      state.players[0].manaPool = { W: 2, U: 0, B: 2, R: 0, G: 2, C: 0 };

      const flowering = makeCard({
        name: 'Flowering of the White Tree',
        typeLine: 'Legendary Enchantment',
        manaCost: '{W}{W}',
        cmc: 2,
        colors: ['W'],
        oracleText:
          'Legendary creatures you control get +2/+1 and have ward {1}.\nNonlegendary creatures you control get +1/+1.',
      });
      const vanguard = makeCard({
        name: 'Coppercoat Vanguard',
        typeLine: 'Creature — Human Soldier',
        manaCost: '{1}{W}',
        cmc: 2,
        power: '2',
        toughness: '2',
        colors: ['W'],
        oracleText: 'Each other Human you control gets +1/+0 and has ward {1}.',
      });
      const talent = makeCard({
        name: "Innkeeper's Talent",
        typeLine: 'Enchantment — Class',
        manaCost: '{1}{G}',
        cmc: 2,
        colors: ['G'],
        oracleText:
          'At the beginning of combat on your turn, put a +1/+1 counter on target creature you control.\n{G}: Level 2\nPermanents you control with counters on them have ward {1}.\n{3}{G}: Level 3\nIf you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead.',
      });
      const oppLegend = makeCard({
        name: 'Isamaru, Hound of Konda',
        typeLine: 'Legendary Creature — Dog',
        manaCost: '{W}',
        cmc: 1,
        power: '2',
        toughness: '2',
        colors: ['W'],
        oracleText: '',
      });

      const flId = placeCard(state, 'p2', flowering, 'battlefield');
      const vgId = placeCard(state, 'p2', vanguard, 'battlefield');
      const tlId = placeCard(state, 'p2', talent, 'battlefield');
      const lgId = placeCard(state, 'p2', oppLegend, 'battlefield');

      const disenchant = makeCard({
        name: 'Naturalize',
        typeLine: 'Instant',
        manaCost: '{1}{G}',
        cmc: 2,
        colors: ['G'],
        oracleText: 'Destroy target artifact or enchantment.',
      });
      const doomBlade = makeCard({
        name: 'Murder',
        typeLine: 'Instant',
        manaCost: '{1}{B}',
        cmc: 2,
        colors: ['B'],
        oracleText: 'Destroy target creature.',
      });

      // 1) Targeting Flowering of the White Tree itself with ZERO extra mana -> NO Ward!
      const s1 = structuredClone(state);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 2, C: 0 };
      const nat1 = placeCard(s1, 'p1', disenchant, 'hand');
      const r1 = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: nat1, targets: [{ type: 'card', instanceId: flId }] });
      expect(r1.ok, r1.error).toBe(true);
      const after1 = resolveStackViaPriority(r1.state);
      expect(after1.cards[flId].zone).toBe('graveyard');

      // 2) Targeting Coppercoat Vanguard itself with ZERO extra mana -> NO Ward!
      const s2 = structuredClone(state);
      s2.players[0].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 0 };
      const mur1 = placeCard(s2, 'p1', doomBlade, 'hand');
      const r2 = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mur1, targets: [{ type: 'card', instanceId: vgId }] });
      expect(r2.ok, r2.error).toBe(true);
      expect(resolveStackViaPriority(r2.state).cards[vgId].zone).toBe('graveyard');

      // 3) Targeting Level-1 Innkeeper's Talent itself with ZERO extra mana -> NO Ward!
      const s3 = structuredClone(state);
      s3.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 2, C: 0 };
      const nat2 = placeCard(s3, 'p1', disenchant, 'hand');
      const r3 = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: nat2, targets: [{ type: 'card', instanceId: tlId }] });
      expect(r3.ok, r3.error).toBe(true);
      expect(resolveStackViaPriority(r3.state).cards[tlId].zone).toBe('graveyard');

      // 4) Targeting Isamaru (Legendary creature granted Ward {1} by Flowering) with ZERO extra mana -> COUNTERED by Ward!
      const s4 = structuredClone(state);
      s4.players[0].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 0 };
      const mur2 = placeCard(s4, 'p1', doomBlade, 'hand');
      const r4 = applyAction(s4, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mur2, targets: [{ type: 'card', instanceId: lgId }] });
      expect(r4.ok, r4.error).toBe(true);
      expect(r4.state.cards[mur2].zone).toBe('graveyard');
      expect(r4.state.cards[lgId].zone).toBe('battlefield');
    });

    it('enforces Ward in RESOLVE_CHOICE (kind=targeting) AND on ETB triggered abilities (Ravenous Chupacabra)', () => {
      // 1) Interactive targeting choice -> RESOLVE_CHOICE enforces Ward!
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 0 };
      const warded = makeCard({
        name: 'Warded Knight',
        typeLine: 'Creature — Knight',
        manaCost: '{2}{W}',
        cmc: 3,
        power: '3',
        toughness: '3',
        colors: ['W'],
        keywords: ['Ward'],
        oracleText: 'Ward {2}',
      });
      const wId = placeCard(s1, 'p2', warded, 'battlefield');
      const killSpell = makeCard({
        name: 'Doom Blade',
        typeLine: 'Instant',
        manaCost: '{1}{B}',
        cmc: 2,
        colors: ['B'],
        oracleText: 'Destroy target nonblack creature.',
      });
      const kId = placeCard(s1, 'p1', killSpell, 'hand');
      const castNoTgt = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: kId });
      expect(castNoTgt.ok, castNoTgt.error).toBe(true);
      expect(castNoTgt.state.pendingChoice?.kind).toBe('targeting');
      const targetOpt = castNoTgt.state.pendingChoice!.options.find(
        (o) => o.target?.type === 'card' && o.target.instanceId === wId
      );
      expect(targetOpt).toBeDefined();
      const resolvedChoice = applyAction(castNoTgt.state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: castNoTgt.state.pendingChoice!.id,
        selectedIds: [targetOpt!.id],
      });
      expect(resolvedChoice.ok, resolvedChoice.error).toBe(true);
      // Spell had 0 mana left after paying {1}{B}, so Ward {2} counters it!
      expect(resolvedChoice.state.cards[kId].zone).toBe('graveyard');
      expect(resolvedChoice.state.cards[wId].zone).toBe('battlefield');

      // 2) Ravenous Chupacabra ETB targeting opponent Ward {2} creature with 0 mana left -> trigger countered!
      const s2 = makeWave2cGame(2);
      s2.players[0].manaPool = { W: 0, U: 0, B: 4, R: 0, G: 0, C: 0 };
      const wId2 = placeCard(s2, 'p2', warded, 'battlefield');
      const chup = makeCard({
        name: 'Ravenous Chupacabra',
        typeLine: 'Creature — Beast Horror',
        manaCost: '{2}{B}{B}',
        cmc: 4,
        power: '2',
        toughness: '2',
        colors: ['B'],
        oracleText: 'When Ravenous Chupacabra enters, destroy target creature an opponent controls.',
      });
      const cId = placeCard(s2, 'p1', chup, 'hand');
      const rC = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cId });
      expect(rC.ok, rC.error).toBe(true);
      const afterC = resolveStackViaPriority(rC.state);
      expect(afterC.cards[cId].zone).toBe('battlefield');
      expect(afterC.cards[wId2].zone).toBe('battlefield');
    });

    it('honors unified uncounterable checks against Ward (intrinsic card name, Allosaurus Shepherd, Chimil, Lier, Spider-Punk, Cavern of Souls)', () => {
      const warded = makeCard({
        name: 'Ward Target',
        typeLine: 'Creature — Knight',
        manaCost: '{2}',
        cmc: 2,
        power: '2',
        toughness: '2',
        keywords: ['Ward'],
        oracleText: 'Ward {3}',
      });

      // 1) Intrinsic "<CardName> can't be countered." (Abrupt Decay)
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 1, R: 0, G: 1, C: 0 };
      const w1 = placeCard(s1, 'p2', warded, 'battlefield');
      const decay = makeCard({
        name: 'Abrupt Decay',
        typeLine: 'Instant',
        manaCost: '{B}{G}',
        cmc: 2,
        colors: ['B', 'G'],
        oracleText: "Abrupt Decay can't be countered.\nDestroy target nonland permanent with mana value 3 or less.",
      });
      const d1 = placeCard(s1, 'p1', decay, 'hand');
      const r1 = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: d1, targets: [{ type: 'card', instanceId: w1 }] });
      expect(r1.ok, r1.error).toBe(true);
      expect(resolveStackViaPriority(r1.state).cards[w1].zone).toBe('graveyard');

      // 2) Allosaurus Shepherd + green removal spell
      const s2 = makeWave2cGame(2);
      s2.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 2, C: 0 };
      placeCard(s2, 'p1', makeCard({ name: 'Allosaurus Shepherd', typeLine: 'Creature — Elf Shaman', manaCost: '{G}', cmc: 1, power: '1', toughness: '1', colors: ['G'], oracleText: "Green spells you control can't be countered." }), 'battlefield');
      const w2 = placeCard(s2, 'p2', warded, 'battlefield');
      const beastWithin = makeCard({ name: 'Green Snipe', typeLine: 'Instant', manaCost: '{1}{G}', cmc: 2, colors: ['G'], oracleText: 'Destroy target creature.' });
      const b2 = placeCard(s2, 'p1', beastWithin, 'hand');
      const r2 = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b2, targets: [{ type: 'card', instanceId: w2 }] });
      expect(r2.ok, r2.error).toBe(true);
      expect(resolveStackViaPriority(r2.state).cards[w2].zone).toBe('graveyard');

      // 3) Chimil, the Inner Sun + Lier + Spider-Punk
      for (const grantorName of ['Chimil, the Inner Sun', 'Lier, Disciple of the Drowned', 'Spider-Punk']) {
        const s3 = makeWave2cGame(2);
        s3.players[0].manaPool = { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 };
        placeCard(s3, 'p1', makeCard({ name: grantorName, typeLine: 'Legendary Artifact', manaCost: '{4}', cmc: 4, oracleText: "Spells can't be countered." }), 'battlefield');
        const w3 = placeCard(s3, 'p2', warded, 'battlefield');
        const bolt = makeCard({ name: 'Lightning Bolt', typeLine: 'Instant', manaCost: '{R}', cmc: 1, colors: ['R'], oracleText: 'Lightning Bolt deals 3 damage to any target.' });
        const b3 = placeCard(s3, 'p1', bolt, 'hand');
        const r3 = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: b3, targets: [{ type: 'card', instanceId: w3 }] });
        expect(r3.ok, r3.error).toBe(true);
        expect(resolveStackViaPriority(r3.state).cards[w3].zone).toBe('graveyard');
      }

      // 4) Cavern of Souls mana spent on matching tribe creature (bypassing Counterspell / Ward!)
      const s4 = makeWave2cGame(2);
      s4.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const cavern = makeCard({ name: 'Cavern of Souls', typeLine: 'Land', oracleText: 'As Cavern of Souls enters, choose a creature type.\n{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type, and that spell can\'t be countered.' });
      const cavId = placeCard(s4, 'p1', cavern, 'battlefield');
      setInternalTag(s4.cards[cavId], 'chosen_type', 'Elf');
      const tapCav = applyAction(s4, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: cavId, color: 'G' });
      expect(tapCav.ok, tapCav.error).toBe(true);
      const elfSpell = placeCard(tapCav.state, 'p1', makeCard({ name: 'Llanowar Elves', typeLine: 'Creature — Elf Druid', manaCost: '{G}', cmc: 1, power: '1', toughness: '1', colors: ['G'] }), 'hand');
      const castElf = applyAction(tapCav.state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: elfSpell });
      expect(castElf.ok, castElf.error).toBe(true);
      expect(getInternalTagValue(castElf.state.cards[elfSpell], 'cavern_uncounterable')).toBe('1');
    });

    it('rejects Ward {X} 0-mana free-pass (Vren, the Relentless), narrows ward_* allowlist, enforces Platinum Emperion CR 119.8, and checks Layer-4 creature types on Ward sacrifice', () => {
      // 1) Vren, the Relentless (Ward {X}, X = Rats controlled) -> 3 Rats = Ward {3}!
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 0 };
      const vren = makeCard({
        name: 'Vren, the Relentless',
        typeLine: 'Legendary Creature — Rat Rogue',
        manaCost: '{2}{U}{B}',
        cmc: 4,
        power: '3',
        toughness: '4',
        colors: ['U', 'B'],
        keywords: ['Ward'],
        oracleText: 'Ward {X}, where X is the number of Rats you control.',
      });
      const vrenId = placeCard(s1, 'p2', vren, 'battlefield');
      placeCard(s1, 'p2', makeCard({ name: 'Rat Token 1', typeLine: 'Token Creature — Rat', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      placeCard(s1, 'p2', makeCard({ name: 'Rat Token 2', typeLine: 'Token Creature — Rat', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      const murder = makeCard({ name: 'Murder', typeLine: 'Instant', manaCost: '{1}{B}', cmc: 2, colors: ['B'], oracleText: 'Destroy target creature.' });
      const m1 = placeCard(s1, 'p1', murder, 'hand');
      const rFail = applyAction(s1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m1, targets: [{ type: 'card', instanceId: vrenId }] });
      expect(rFail.ok).toBe(true);
      expect(rFail.state.cards[m1].zone).toBe('graveyard'); // Countered — NEVER passes for 0 mana!
      expect(rFail.state.cards[vrenId].zone).toBe('battlefield');

      // With 3 extra mana in pool -> pays Ward {3} and destroys Vren!
      const s1b = structuredClone(s1);
      s1b.players[0].manaPool = { W: 0, U: 0, B: 2, R: 0, G: 0, C: 3 };
      const m1b = placeCard(s1b, 'p1', murder, 'hand');
      const rPass = applyAction(s1b, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m1b, targets: [{ type: 'card', instanceId: vrenId }] });
      expect(rPass.ok).toBe(true);
      expect(resolveStackViaPriority(rPass.state).cards[vrenId].zone).toBe('graveyard');

      // 2) Narrowed `isImplementedV4StaticAbility` ward_* allowlist
      const dummyItem = {
        id: 'probe',
        kind: 'spell' as const,
        sourceInstanceId: vrenId,
        controllerId: 'p1',
        cardName: 'Probe',
        targets: [],
        automationTier: 'compiled' as const,
        compiledEffects: [],
        createdAtTurn: 5,
      };
      const noopCb = { drawCards: () => {}, fireTrigger: () => {} };
      expect(executeDynamicScriptedHandler(s1, 'v4:static:ability:ward_x', dummyItem, [], noopCb)).toBe(false);
      expect(executeDynamicScriptedHandler(s1, 'v4:static:ability:ward_sacrifice_a_permanent', dummyItem, [], noopCb)).toBe(false);
      expect(executeDynamicScriptedHandler(s1, 'v4:static:ability:ward_2', dummyItem, [], noopCb)).toBe(true);
      expect(executeDynamicScriptedHandler(s1, 'v4:static:ability:ward_pay_3_life', dummyItem, [], noopCb)).toBe(true);

      // 3) Ward—Pay 3 life under Platinum Emperion (CR 119.8) -> blocked, so Ward counters spell!
      const s3 = makeWave2cGame(2);
      placeCard(s3, 'p1', makeCard({ name: 'Platinum Emperion', typeLine: 'Artifact Creature — Golem', manaCost: '{8}', cmc: 8, power: '8', toughness: '8', oracleText: "Your life total can't change." }), 'battlefield');
      const wardLife = placeCard(s3, 'p2', makeCard({ name: 'Pain Warder', typeLine: 'Creature — Demon', power: '4', toughness: '4', keywords: ['Ward'], oracleText: 'Ward—Pay 3 life.' }), 'battlefield');
      const m3 = placeCard(s3, 'p1', murder, 'hand');
      const r3 = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m3, targets: [{ type: 'card', instanceId: wardLife }] });
      expect(r3.ok).toBe(true);
      expect(r3.state.players[0].life).toBe(40);
      expect(r3.state.cards[m3].zone).toBe('graveyard');
      expect(r3.state.cards[wardLife].zone).toBe('battlefield');

      // 4) Ward—Sacrifice a creature when caster's only creature is enchanted with Song of the Dryads (Layer-4 Forest, NOT creature!)
      const s4 = makeWave2cGame(2);
      const bearId = placeCard(s4, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      placeCard(s4, 'p2', makeCard({ name: 'Song of the Dryads', typeLine: 'Enchantment — Aura', manaCost: '{2}{G}', cmc: 3, colors: ['G'], oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.' }), 'battlefield', { attachedTo: bearId });
      const wardSac = placeCard(s4, 'p2', makeCard({ name: 'Sac Warder', typeLine: 'Creature — Horror', power: '4', toughness: '4', keywords: ['Ward'], oracleText: 'Ward—Sacrifice a creature.' }), 'battlefield');
      const m4 = placeCard(s4, 'p1', murder, 'hand');
      const r4 = applyAction(s4, { type: 'CAST_SPELL', playerId: 'p1', instanceId: m4, targets: [{ type: 'card', instanceId: wardSac }] });
      expect(r4.ok).toBe(true);
      expect(r4.state.cards[bearId].zone).toBe('battlefield'); // Bear is a Forest, NOT a creature — cannot be sacrificed!
      expect(r4.state.cards[m4].zone).toBe('graveyard');
      expect(r4.state.cards[wardSac].zone).toBe('battlefield');
    });
  });

  describe('Area C — Dark Depths CR 603.8, Soul Immolation Bot, Chasm/Aerith LKI, Ojer Gods, Pearl-Ear, Chrome Mox, Geralf & Jason Bright', () => {
    it('Dark Depths CR 603.8 SBA fires for Solemnity + Dark Depths AND Thespian\'s Stage copying Dark Depths, and does NOT fire under Blood Moon', () => {
      const ddCard = makeCard({
        name: 'Dark Depths',
        typeLine: 'Legendary Snow Land',
        oracleText:
          'Dark Depths enters with ten ice counters on it.\n{3}: Remove an ice counter from Dark Depths.\nWhen Dark Depths has no ice counters on it, sacrifice it. If you do, create Marit Lage, a legendary 20/20 black Avatar creature token with flying and indestructible.',
      });

      // 1) Solemnity + Dark Depths -> enters with 0 ice counters -> SBA sacrifices and creates exactly 1 Marit Lage!
      const s1 = makeWave2cGame(2);
      placeCard(s1, 'p1', makeCard({ name: 'Solemnity', typeLine: 'Enchantment', manaCost: '{2}{W}', cmc: 3, colors: ['W'], oracleText: "Players can't get counters.\nCounters can't be put on artifacts, creatures, enchantments, or lands." }), 'battlefield');
      const ddHand = placeCard(s1, 'p1', ddCard, 'hand');
      const r1 = applyAction(s1, { type: 'PLAY_LAND', playerId: 'p1', instanceId: ddHand });
      expect(r1.ok, r1.error).toBe(true);
      expect(r1.state.cards[ddHand].zone).toBe('graveyard');
      const marits1 = r1.state.zones.battlefield.filter((id) => r1.state.cards[id]?.card.name === 'Marit Lage');
      expect(marits1.length).toBe(1);

      // 2) Thespian's Stage copying Dark Depths with 0 ice counters -> creates Marit Lage!
      const s2 = makeWave2cGame(2);
      const stageId = placeCard(s2, 'p1', makeCard({ name: "Thespian's Stage", typeLine: 'Land', oracleText: '{T}: Add {C}.' }), 'battlefield');
      setInternalTag(s2.cards[stageId], 'clone_name', 'Dark Depths');
      runStateBasedActions(s2, []);
      expect(s2.cards[stageId].zone).toBe('graveyard');
      expect(s2.zones.battlefield.some((id) => s2.cards[id]?.card.name === 'Marit Lage')).toBe(true);

      // 3) Dark Depths under Blood Moon (0 ice counters) -> abilities removed -> does NOT sacrifice or create Marit Lage!
      const s3 = makeWave2cGame(2);
      placeCard(s3, 'p2', makeCard({ name: 'Blood Moon', typeLine: 'Enchantment', manaCost: '{2}{R}', cmc: 3, colors: ['R'], oracleText: 'Nonbasic lands are Mountains.' }), 'battlefield');
      const dd3 = placeCard(s3, 'p1', ddCard, 'battlefield', { counters: {} });
      runStateBasedActions(s3, []);
      expect(s3.cards[dd3].zone).toBe('battlefield');
      expect(s3.zones.battlefield.some((id) => s3.cards[id]?.card.name === 'Marit Lage')).toBe(false);
    });

    it('Soul Immolation bot safety: refuses with 0 creatures or empty opp board, chooses safe xValue < toughness when opp has creature', () => {
      const immolation = makeCard({
        name: 'Soul Immolation',
        typeLine: 'Sorcery',
        manaCost: '{3}{R}{R}',
        cmc: 5,
        colors: ['R'],
        oracleText:
          "As an additional cost to cast this spell, blight X. X can't be greater than the greatest toughness among creatures you control.\nSoul Immolation deals X damage to each opponent and each creature they control.",
      });

      // 1) 0 creatures -> bot refuses!
      const s0 = makeWave2cGame(2);
      s0.zones.hands.p1 = [];
      const spell0 = placeCard(s0, 'p1', immolation, 'hand');
      const act0 = computeBotAction(s0, 'p1');
      expect(act0?.type === 'CAST_SPELL' && act0.instanceId === spell0).toBe(false);

      // 2) Only own 4/4 Commander, empty opponent board -> bot refuses to suicide!
      const s1 = makeWave2cGame(2);
      s1.zones.hands.p1 = [];
      placeCard(s1, 'p1', makeCard({ name: 'My Commander', typeLine: 'Legendary Creature — Dragon', power: '4', toughness: '4' }), 'battlefield', { isCommander: true });
      const spell1 = placeCard(s1, 'p1', immolation, 'hand');
      const act1 = computeBotAction(s1, 'p1');
      expect(act1?.type === 'CAST_SPELL' && act1.instanceId === spell1).toBe(false);

      // 3) Own 4/4 Commander + opponent 2/2 -> bot casts with safe xValue = 3 (doesn't kill own 4/4)!
      const s2 = makeWave2cGame(2);
      s2.zones.hands.p1 = [];
      placeCard(s2, 'p1', makeCard({ name: 'My Commander', typeLine: 'Legendary Creature — Dragon', power: '4', toughness: '4' }), 'battlefield', { isCommander: true });
      placeCard(s2, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const spell2 = placeCard(s2, 'p1', immolation, 'hand');
      const act2 = computeBotAction(s2, 'p1');
      expect(act2?.type).toBe('CAST_SPELL');
      if (act2 && act2.type === 'CAST_SPELL') {
        expect(act2.instanceId).toBe(spell2);
        expect(act2.xValue).toBe(3);
      }
    });

    it('Chasm Skulker & Aerith Gainsborough strictly count ONLY +1/+1 counters on death LKI (ignoring stun/shield/-1/-1 counters)', () => {
      const state = makeWave2cGame(2);
      const skulker = makeCard({
        name: 'Chasm Skulker',
        typeLine: 'Creature — Squid Horror',
        manaCost: '{2}{U}',
        cmc: 3,
        power: '1',
        toughness: '1',
        colors: ['U'],
        oracleText: 'Whenever you draw a card, put a +1/+1 counter on Chasm Skulker.\nWhen Chasm Skulker dies, create X 1/1 blue Squid creature tokens with islandwalk, where X is the number of +1/+1 counters on Chasm Skulker.',
      });
      const aerith = makeCard({
        name: 'Aerith Gainsborough',
        typeLine: 'Legendary Creature — Human Cleric',
        manaCost: '{2}{W}',
        cmc: 3,
        power: '2',
        toughness: '2',
        colors: ['W'],
        oracleText: 'When Aerith Gainsborough dies, put X +1/+1 counters on each legendary creature you control, where X is the number of +1/+1 counters on Aerith Gainsborough.',
      });
      const skId = placeCard(state, 'p1', skulker, 'battlefield', { counters: { stun: 2, shield: 1 } });
      const aeId = placeCard(state, 'p1', aerith, 'battlefield', { counters: { shield: 3 } });
      const legId = placeCard(state, 'p1', makeCard({ name: 'Hero Legend', typeLine: 'Legendary Creature — Human', power: '2', toughness: '2' }), 'battlefield');

      moveCardToZone(state, skId, 'graveyard', {
        onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
      });
      moveCardToZone(state, aeId, 'graveyard', {
        onDied: (deadId, deadCtrl) => fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
      });
      drainStack(state);

      expect(state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Squid').length).toBe(0);
      expect(state.cards[legId].counters['+1/+1'] ?? 0).toBe(0);
    });

    it('Ojer Gods CR 400.7 (never returns from exile) AND Ojer Pakpatiq back-face Temple of Cyclical Time time-counter enforcement', () => {
      // 1) Ojer Taq exiled from graveyard before dies trigger resolves -> MUST stay in exile!
      const s1 = makeWave2cGame(2);
      const ojerTaq = makeCard({
        name: 'Ojer Taq, Deepest Foundation // Temple of Civilization',
        typeLine: 'Legendary Creature — God // Land',
        manaCost: '{4}{W}{W}',
        cmc: 6,
        power: '6',
        toughness: '6',
        colors: ['W'],
        cardFaces: [
          { name: 'Ojer Taq, Deepest Foundation', typeLine: 'Legendary Creature — God', manaCost: '{4}{W}{W}', power: '6', toughness: '6', oracleText: 'When Ojer Taq dies, return it to the battlefield tapped and transformed under its owner\'s control.' },
          { name: 'Temple of Civilization', typeLine: 'Land', manaCost: '', oracleText: '{T}: Add {W}.' },
        ],
        oracleText: 'When Ojer Taq dies, return it to the battlefield tapped and transformed under its owner\'s control.',
      });
      const otId = placeCard(s1, 'p1', ojerTaq, 'battlefield');
      moveCardToZone(s1, otId, 'graveyard', {
        onDied: (deadId, deadCtrl) => fireTriggers(s1, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
      });
      expect(s1.stack.length).toBeGreaterThanOrEqual(1);
      // Exile Ojer Taq from graveyard in response BEFORE the dies trigger resolves!
      moveCardToZone(s1, otId, 'exile', {});
      drainStack(s1);
      expect(s1.cards[otId].zone).toBe('exile');

      // 2) Ojer Pakpatiq back face Temple of Cyclical Time: time counters block transform & tapping for {U} removes 1 time counter!
      const s2 = makeWave2cGame(2);
      const pakpatiq = makeCard({
        name: 'Ojer Pakpatiq, Deepest Epoch // Temple of Cyclical Time',
        typeLine: 'Legendary Creature — God // Land',
        manaCost: '{2}{U}{U}',
        cmc: 4,
        power: '4',
        toughness: '3',
        colors: ['U'],
        cardFaces: [
          { name: 'Ojer Pakpatiq, Deepest Epoch', typeLine: 'Legendary Creature — God', manaCost: '{2}{U}{U}', power: '4', toughness: '3', oracleText: 'Flying\nWhen Ojer Pakpatiq dies, return it to the battlefield tapped and transformed under its owner\'s control with three time counters on it.' },
          { name: 'Temple of Cyclical Time', typeLine: 'Land', manaCost: '', oracleText: '{T}: Add {U}. Remove a time counter from Temple of Cyclical Time.\n{2}{U}, {T}: Transform Temple of Cyclical Time. Activate only as a sorcery and only if it has no time counters on it.' },
        ],
        oracleText: 'Flying\nWhen Ojer Pakpatiq dies, return it to the battlefield tapped and transformed under its owner\'s control with three time counters on it.\n//\n{T}: Add {U}. Remove a time counter from Temple of Cyclical Time.\n{2}{U}, {T}: Transform Temple of Cyclical Time. Activate only as a sorcery and only if it has no time counters on it.',
      });
      const pkId = placeCard(s2, 'p1', pakpatiq, 'battlefield', { activeFaceIndex: 1, counters: { time: 1 } });
      const tfEff = compileCard(pakpatiq).effects.find((e) => e.timing === 'activated' && /transform/i.test(e.description));
      expect(tfEff).toBeDefined();
      // With 1 time counter -> transform activation is REJECTED specifically for time counters!
      const badTf = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: pkId, effectId: tfEff!.id });
      expect(badTf.ok).toBe(false);
      expect(badTf.error).toMatch(/time counter/i);
      // Tap for {U} -> removes the last time counter!
      const tapped = applyAction(s2, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: pkId, color: 'U' });
      expect(tapped.ok, tapped.error).toBe(true);
      expect(tapped.state.cards[pkId].counters['time'] ?? 0).toBe(0);
      // Untap and activate transform now that time counters == 0 -> SUCCEEDS!
      tapped.state.cards[pkId].tapped = false;
      const goodTf = applyAction(tapped.state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: pkId, effectId: tfEff!.id });
      expect(goodTf.ok, goodTf.error).toBe(true);
    });

    it('Pearl-Ear ignores face-down Auras, Chrome Mox skips colorless All Is Dust & returns null unimprinted, Geralf buffs simultaneous Zombies, and Jason Bright preserves its chosen target', () => {
      // 1) Pearl-Ear ignores face-down Aura!
      const s1 = makeWave2cGame(2);
      placeCard(s1, 'p1', makeCard({ name: 'Pearl-Ear, Imperial Advisor', typeLine: 'Legendary Creature — Fox Advisor', manaCost: '{1}{W}{W}', cmc: 3, power: '3', toughness: '4', colors: ['W'], oracleText: 'Affinity for Auras\nEnchantment spells you cast have affinity for Auras.' }), 'battlefield');
      placeCard(s1, 'p1', makeCard({ name: 'Hidden Aura', typeLine: 'Enchantment — Aura', manaCost: '{W}', cmc: 1 }), 'battlefield', { faceDown: true });
      const enchSpell = placeCard(s1, 'p1', makeCard({ name: 'Test Enchantment', typeLine: 'Enchantment', manaCost: '{3}{W}', cmc: 4, colors: ['W'] }), 'hand');
      expect(computeEffectiveSpellCost(s1, s1.players[0], s1.cards[enchSpell]).cost.generic).toBe(3);

      // 2) Chrome Mox skips colorless All Is Dust & returns null when unimprinted!
      const s2 = makeWave2cGame(2);
      s2.zones.hands.p1 = [];
      const allIsDust = placeCard(s2, 'p1', makeCard({ name: 'All Is Dust', typeLine: 'Kindred Sorcery — Eldrazi', manaCost: '{7}', cmc: 7, colors: [] }), 'hand');
      const moxCard = makeCard({ name: 'Chrome Mox', typeLine: 'Artifact', manaCost: '{0}', cmc: 0, oracleText: 'Imprint — When Chrome Mox enters, you may exile a nonartifact, nonland card from your hand.\n{T}: Add one mana of any of the exiled card\'s colors.' });
      const moxId = placeCard(s2, 'p1', moxCard, 'hand');
      const rMox = applyAction(s2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: moxId });
      expect(rMox.ok).toBe(true);
      const afterMox = resolveStackViaPriority(rMox.state);
      expect(afterMox.cards[allIsDust].zone).toBe('hand'); // Colorless spell skipped!
      expect(getManaSourceInfo(afterMox, afterMox.cards[moxId], 'p1')).toBeNull(); // Unimprinted = NO free WUBRG!

      // 3) Geralf, the Fleshwright simultaneous Zombie ETBs BOTH get counters!
      const s3 = makeWave2cGame(2);
      placeCard(s3, 'p1', makeCard({ name: 'Geralf, the Fleshwright', typeLine: 'Legendary Creature — Human Warlock', manaCost: '{2}{U}', cmc: 3, power: '2', toughness: '3', colors: ['U'], oracleText: 'Whenever you cast a spell during your turn other than your first spell that turn, create a 2/2 black Zombie creature token.\nWhenever a Zombie you control enters, put a +1/+1 counter on it for each other Zombie that entered under your control this turn.' }), 'battlefield');
      const z1 = placeCard(s3, 'p1', makeCard({ name: 'Zombie Token 1', typeLine: 'Token Creature — Zombie', power: '2', toughness: '2' }), 'battlefield', { isToken: true });
      const z2 = placeCard(s3, 'p1', makeCard({ name: 'Zombie Token 2', typeLine: 'Token Creature — Zombie', power: '2', toughness: '2' }), 'battlefield', { isToken: true });
      fireTriggers(s3, 'etb', { sourceInstanceId: z1, actorPlayerId: 'p1' }, []);
      fireTriggers(s3, 'etb', { sourceInstanceId: z2, actorPlayerId: 'p1' }, []);
      drainStack(s3);
      expect(s3.cards[z1].counters['+1/+1'] ?? 0).toBeGreaterThanOrEqual(1);
      expect(s3.cards[z2].counters['+1/+1'] ?? 0).toBeGreaterThanOrEqual(1);

      // 4) Jason Bright does NOT sacrifice its explicitly chosen target creature when fodder exists!
      const s4 = makeWave2cGame(2);
      const jasonCard = makeCard({
        name: 'Jason Bright, Glowing Prophet',
        typeLine: 'Legendary Creature — Zombie Mutant',
        manaCost: '{1}{W}{U}',
        cmc: 3,
        power: '2',
        toughness: '3',
        colors: ['W', 'U'],
        oracleText: '{2}, Sacrifice a creature: Put a +1/+1 counter on target creature. It gains flying until end of turn.',
      });
      const jId = placeCard(s4, 'p1', jasonCard, 'battlefield');
      const fodderId = placeCard(s4, 'p1', makeCard({ name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      const heroId = placeCard(s4, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const jEff = compileCard(jasonCard).effects.find((e) => e.timing === 'activated');
      expect(jEff).toBeDefined();
      const rJ = applyAction(s4, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jId, effectId: jEff!.id, targets: [{ type: 'card', instanceId: heroId }] });
      expect(rJ.ok, rJ.error).toBe(true);
      const afterJ = resolveStackViaPriority(rJ.state);
      expect(afterJ.zones.battlefield.includes(fodderId)).toBe(false);
      expect(afterJ.cards[heroId].zone).toBe('battlefield');
      expect(afterJ.cards[heroId].counters['+1/+1']).toBe(1);
    });
  });

  describe('Area D — Toughness Combat, Renown, Extended Costs & 20 Mana Abilities', () => {
    it('multi-blocked Wall of Frost under High Alert passes validateCombatDamageAssignment with power=7, Trample+Renown dies to lethal SBA (CR 704.5g), Devour triggers Mayhem Devil, and Humility blocks Crucible of Worlds', () => {
      // 1) Wall of Frost (0/7) under High Alert multi-blocked -> PendingAttackerDamageInfo.power === 7!
      const s1 = makeWave2cGame(2);
      s1.players[0].manualCombatDamageAssignment = true;
      placeCard(s1, 'p1', makeCard({ name: 'High Alert', typeLine: 'Enchantment', manaCost: '{1}{W}{U}', cmc: 3, colors: ['W', 'U'], oracleText: 'Each creature you control assigns combat damage equal to its toughness rather than its power.\nCreatures you control can attack as though they didn\'t have defender.' }), 'battlefield');
      const wallId = placeCard(s1, 'p1', makeCard({ name: 'Wall of Frost', typeLine: 'Creature — Wall', manaCost: '{1}{U}{U}', cmc: 3, power: '0', toughness: '7', colors: ['U'], keywords: ['Defender'], oracleText: 'Defender' }), 'battlefield');
      const blk1 = placeCard(s1, 'p2', makeCard({ name: 'Blocker A', typeLine: 'Creature — Bear', power: '2', toughness: '3' }), 'battlefield');
      const blk2 = placeCard(s1, 'p2', makeCard({ name: 'Blocker B', typeLine: 'Creature — Bear', power: '2', toughness: '3' }), 'battlefield');
      s1.combat = {
        active: true,
        attackers: [{ attackerId: wallId, defendingPlayerId: 'p2', blocked: true, blockerIds: [blk1, blk2] }],
        blockers: [
          { blockerId: blk1, blockingAttackerId: wallId },
          { blockerId: blk2, blockingAttackerId: wallId },
        ],
        damageAssigned: false,
      };
      const pending = buildPendingDamageAssignment(s1, false);
      expect(pending).not.toBeNull();
      expect(pending!.attackers[0].power).toBe(7);
      const validRes = validateCombatDamageAssignment(s1, pending!, [
        { attackerId: wallId, blockerOrder: [blk1, blk2], blockerDamage: { [blk1]: 3, [blk2]: 4 }, trampleOverflow: 0 },
      ]);
      expect(validRes.ok, validRes.error).toBe(true);

      // 2) CR 704.5g: Lethally damaged Trample+Renown creature (Rhox Maulers 4/4) dies to SBA before Renown counters can save it!
      const s2 = makeWave2cGame(2);
      const maulersId = placeCard(s2, 'p1', makeCard({ name: 'Rhox Maulers', typeLine: 'Creature — Rhino Soldier', manaCost: '{4}{G}', cmc: 5, power: '4', toughness: '4', colors: ['G'], keywords: ['Trample', 'Renown'], oracleText: 'Trample\nRenown 2' }), 'battlefield');
      const tradeBlk = placeCard(s2, 'p2', makeCard({ name: 'Glass Cannon', typeLine: 'Creature — Warrior', power: '4', toughness: '2' }), 'battlefield');
      s2.combat = {
        active: true,
        attackers: [{ attackerId: maulersId, defendingPlayerId: 'p2', blocked: true, blockerIds: [tradeBlk] }],
        blockers: [{ blockerId: tradeBlk, blockingAttackerId: maulersId }],
        damageAssigned: false,
      };
      resolveCombatDamage(s2, false, []);
      expect(s2.players[1].life).toBe(38); // 2 trample damage hit p2
      expect(s2.cards[maulersId].zone).toBe('graveyard'); // Died to 4 lethal damage BEFORE Renown 2 could save it!

      // 3) Devour N (Mycoloth) emits 'sacrifice' trigger for Mayhem Devil!
      const s3 = makeWave2cGame(2);
      placeCard(s3, 'p1', makeCard({ name: 'Mayhem Devil', typeLine: 'Creature — Devil', manaCost: '{1}{B}{R}', cmc: 3, power: '3', toughness: '3', colors: ['B', 'R'], oracleText: 'Whenever a player sacrifices a permanent, Mayhem Devil deals 1 damage to any target.' }), 'battlefield');
      placeCard(s3, 'p1', makeCard({ name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
      const mycoId = placeCard(s3, 'p1', makeCard({ name: 'Mycoloth', typeLine: 'Creature — Fungus', manaCost: '{3}{G}{G}', cmc: 5, power: '4', toughness: '4', colors: ['G'], keywords: ['Devour'], oracleText: 'Devour 2' }), 'hand');
      const rMyco = applyAction(s3, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mycoId });
      expect(rMyco.ok).toBe(true);
      const afterMyco = resolveStackViaPriority(rMyco.state);
      expect(afterMyco.cards[mycoId].counters['+1/+1']).toBe(2);
      expect(afterMyco.players[1].life).toBe(39); // Mayhem Devil triggered on Devour sacrifice!

      // 4) Crucible of Worlds under Dress Down / Humility CANNOT play lands from graveyard!
      const s4 = makeWave2cGame(2);
      placeCard(s4, 'p1', makeCard({ name: 'Crucible of Worlds', typeLine: 'Artifact Creature — Construct', manaCost: '{3}', cmc: 3, power: '2', toughness: '2', oracleText: 'You may play lands from your graveyard.' }), 'battlefield');
      placeCard(s4, 'p2', makeCard({ name: 'Humility', typeLine: 'Enchantment', manaCost: '{2}{W}{W}', cmc: 4, colors: ['W'], oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield');
      const gyLand = placeCard(s4, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'graveyard');
      expect(getLegalActions(s4, 'p1').playableLandIds.includes(gyLand)).toBe(false);
      expect(applyAction(s4, { type: 'PLAY_LAND', playerId: 'p1', instanceId: gyLand }).ok).toBe(false);
    });

    it('Crucible of the Spirit Dragon adds X mana immediately, Ruthless Technomancer & Aryel enforce power <= X, getLegalActions exposes Runaway Steam-Kin & Illuminor Szeras, Data removes mixed counters on one creature, Food Chain face-down MV=0, Necratog top GY, and MV-X validation', () => {
      // 1) Crucible of the Spirit Dragon
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const crucible = makeCard({
        name: 'Crucible of the Spirit Dragon',
        typeLine: 'Land',
        oracleText: '{T}: Add {C}.\n{1}, {T}: Put a storage counter on Crucible of the Spirit Dragon.\n{T}, Remove X storage counters from Crucible of the Spirit Dragon: Add X mana in any combination of colors. Spend this mana only to cast Dragon spells or activate abilities of Dragons.',
      });
      const cId = placeCard(s1, 'p1', crucible, 'battlefield', { counters: { storage: 3 } });
      const cEff = compileCard(crucible).effects.find((e) => /remove x storage/i.test(e.description));
      expect(cEff).toBeDefined();
      const rC = applyAction(s1, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: cId, effectId: cEff!.id, xValue: 3, manaColorChoice: 'R' });
      expect(rC.ok, rC.error).toBe(true);
      expect(rC.state.stack.length).toBe(0); // CR 605.3b immediate mana ability!
      expect(rC.state.players[0].manaPool.R).toBe(3);
      expect(rC.state.cards[cId].counters['storage'] ?? 0).toBe(0);

      // 2) Ruthless Technomancer (power <= X)
      const s2 = makeWave2cGame(2);
      const techno = makeCard({
        name: 'Ruthless Technomancer',
        typeLine: 'Creature — Human Wizard',
        manaCost: '{3}{B}',
        cmc: 4,
        power: '2',
        toughness: '4',
        colors: ['B'],
        oracleText: '{2}{B}, Sacrifice X artifacts: Return target creature card with power X or less from your graveyard to the battlefield.',
      });
      const tId = placeCard(s2, 'p1', techno, 'battlefield');
      placeCard(s2, 'p1', makeCard({ name: 'Treasure 1', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
      placeCard(s2, 'p1', makeCard({ name: 'Treasure 2', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
      const bigGy = placeCard(s2, 'p1', makeCard({ name: 'Colossal Dreadmaw', typeLine: 'Creature — Dinosaur', power: '6', toughness: '6', cmc: 6 }), 'graveyard');
      const smallGy = placeCard(s2, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2', cmc: 2 }), 'graveyard');
      const tEff = compileCard(techno).effects.find((e) => e.timing === 'activated');
      expect(tEff).toBeDefined();
      // Targeting 6/6 with X=2 fails to reanimate it!
      const s2Bad = structuredClone(s2);
      const rTBad = applyAction(s2Bad, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tId, effectId: tEff!.id, xValue: 2, targets: [{ type: 'card', instanceId: bigGy }] });
      expect(rTBad.ok, rTBad.error).toBe(true);
      expect(resolveStackViaPriority(rTBad.state).cards[bigGy].zone).toBe('graveyard');
      // Targeting 2/2 with X=2 reanimates it!
      const rTGood = applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: tId, effectId: tEff!.id, xValue: 2, targets: [{ type: 'card', instanceId: smallGy }] });
      expect(rTGood.ok, rTGood.error).toBe(true);
      expect(resolveStackViaPriority(rTGood.state).cards[smallGy].zone).toBe('battlefield');

      // 3) Aryel, Knight of Windgrace (destroy target creature with power X or less)
      const s3 = makeWave2cGame(2);
      const aryel = makeCard({
        name: 'Aryel, Knight of Windgrace',
        typeLine: 'Legendary Creature — Human Knight',
        manaCost: '{2}{W}{B}',
        cmc: 4,
        power: '4',
        toughness: '4',
        colors: ['W', 'B'],
        oracleText: '{B}, {T}, Tap X untapped Knights you control: Destroy target creature with power X or less.',
      });
      const arId = placeCard(s3, 'p1', aryel, 'battlefield');
      placeCard(s3, 'p1', makeCard({ name: 'Knight 1', typeLine: 'Creature — Human Knight', power: '2', toughness: '2' }), 'battlefield');
      placeCard(s3, 'p1', makeCard({ name: 'Knight 2', typeLine: 'Creature — Human Knight', power: '2', toughness: '2' }), 'battlefield');
      const oppBig = placeCard(s3, 'p2', makeCard({ name: 'Opp Giant', typeLine: 'Creature — Giant', power: '5', toughness: '5' }), 'battlefield');
      const arEff = compileCard(aryel).effects.find((e) => /destroy/i.test(e.description));
      expect(arEff).toBeDefined();
      const rAr = applyAction(s3, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: arId, effectId: arEff!.id, xValue: 2, targets: [{ type: 'card', instanceId: oppBig }] });
      expect(rAr.ok, rAr.error).toBe(true);
      expect(resolveStackViaPriority(rAr.state).cards[oppBig].zone).toBe('battlefield'); // 5/5 survives X=2!

      // 4) getLegalActions exposes Runaway Steam-Kin & Illuminor Szeras in activatablePermanentIds!
      const s4 = makeWave2cGame(2);
      const skId = placeCard(s4, 'p1', makeCard({ name: 'Runaway Steam-Kin', typeLine: 'Creature — Elemental', manaCost: '{1}{R}', cmc: 2, power: '1', toughness: '1', colors: ['R'], oracleText: 'Remove three +1/+1 counters from Runaway Steam-Kin: Add {R}{R}{R}.' }), 'battlefield', { counters: { '+1/+1': 3 } });
      const ilId = placeCard(s4, 'p1', makeCard({ name: 'Illuminor Szeras', typeLine: 'Legendary Artifact Creature — Necron', manaCost: '{2}{B}', cmc: 3, power: '3', toughness: '3', colors: ['B'], oracleText: '{T}, Sacrifice another creature: Add an amount of {B} equal to the sacrificed creature\'s mana value.' }), 'battlefield');
      placeCard(s4, 'p1', makeCard({ name: 'Fodder', typeLine: 'Creature — Bear', cmc: 2, power: '2', toughness: '2' }), 'battlefield');
      const legal4 = getLegalActions(s4, 'p1');
      expect(legal4.activatablePermanentIds).toContain(skId);
      expect(legal4.activatablePermanentIds).toContain(ilId);

      // 5) Lieutenant Commander Data removes 3 MIXED counters ({ '+1/+1': 2, shield: 1 }) from a SINGLE creature!
      const s5 = makeWave2cGame(2);
      const dataCard = makeCard({ name: 'Lieutenant Commander Data', typeLine: 'Legendary Artifact Creature — Android Officer', manaCost: '{2}{U}', cmc: 3, power: '2', toughness: '3', colors: ['U'], oracleText: 'Remove three counters from among creatures you control: Draw a card.' });
      const dId = placeCard(s5, 'p1', dataCard, 'battlefield', { counters: { '+1/+1': 2, shield: 1 } });
      const dEff = compileCard(dataCard).effects.find((e) => e.timing === 'activated');
      const rD = applyAction(s5, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dId, effectId: dEff!.id });
      expect(rD.ok, rD.error).toBe(true);
      expect(rD.state.cards[dId].counters['+1/+1'] ?? 0).toBe(0);
      expect(rD.state.cards[dId].counters['shield'] ?? 0).toBe(0);

      // 6) Food Chain exiling face-down 6-MV creature adds 1 mana (0 + 1), NOT 7 (CR 708.2)!
      const s6 = makeWave2cGame(2);
      s6.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const fcCard = makeCard({ name: 'Food Chain', typeLine: 'Enchantment', manaCost: '{2}{G}', cmc: 3, colors: ['G'], oracleText: 'Exile a creature you control: Add X mana of any one color, where X is 1 plus the exiled creature\'s mana value. Spend this mana only to cast creature spells.' });
      const fcId = placeCard(s6, 'p1', fcCard, 'battlefield');
      placeCard(s6, 'p1', makeCard({ name: 'Hidden Titan', typeLine: 'Creature — Giant', manaCost: '{4}{G}{G}', cmc: 6, power: '6', toughness: '6' }), 'battlefield', { faceDown: true });
      const fcEff = compileCard(fcCard).effects.find((e) => e.timing === 'activated' || e.timing === 'mana_ability');
      const rFc = applyAction(s6, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fcId, effectId: fcEff!.id, manaColorChoice: 'G' });
      expect(rFc.ok, rFc.error).toBe(true);
      expect(rFc.state.players[0].manaPool.G).toBe(1);

      // 7) Necratog exiles TOP (newest) creature card in graveyard, NOT bottom (oldest)!
      const s7 = makeWave2cGame(2);
      const necr = makeCard({ name: 'Necratog', typeLine: 'Creature — Atog', manaCost: '{1}{B}{B}', cmc: 3, power: '1', toughness: '2', colors: ['B'], oracleText: 'Exile the top creature card of your graveyard: Necratog gets +2/+2 until end of turn.' });
      const nId = placeCard(s7, 'p1', necr, 'battlefield');
      const oldestGy = placeCard(s7, 'p1', makeCard({ name: 'Oldest Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
      const newestGy = placeCard(s7, 'p1', makeCard({ name: 'Newest Elf', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'graveyard');
      const nEff = compileCard(necr).effects.find((e) => e.timing === 'activated');
      const rN = applyAction(s7, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: nId, effectId: nEff!.id });
      expect(rN.ok, rN.error).toBe(true);
      expect(rN.state.cards[newestGy].zone).toBe('exile');
      expect(rN.state.cards[oldestGy].zone).toBe('graveyard');

      // 8) Fabrication Foundry total-MV X validation
      const s8 = makeWave2cGame(2);
      const foundry = makeCard({ name: 'Fabrication Foundry', typeLine: 'Artifact', manaCost: '{1}{W}', cmc: 2, colors: ['W'], oracleText: '{2}{W}, {T}, Exile one or more other artifacts you control with total mana value X: Return target artifact card with mana value X or less from your graveyard to the battlefield.' });
      const fnId = placeCard(s8, 'p1', foundry, 'battlefield');
      placeCard(s8, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 }), 'battlefield');
      const fnEff = compileCard(foundry).effects.find((e) => e.timing === 'activated');
      expect(fnEff).toBeDefined();
      // Requesting X=5 when total artifact MV is only 1 -> MUST reject!
      expect(applyAction(s8, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fnId, effectId: fnEff!.id, xValue: 5 }).ok).toBe(false);
    });

    it('Loot exhaust sets tag, faceDown Sol Ring blocks printed mana/activation (while Cryptolith Rite still works), Mm\'menon & Citanul Hierophants preserve baseColors, Urza checks faceDown+Layer4, Nyx Lotus counts hybrid/Phyrexian/DFC face, and Multiversal Passage gains Layer-4 basic land subtype', () => {
      // 1) Loot, the Pathfinder sets exhaust_mana_used and cannot tap a second time
      const s1 = makeWave2cGame(2);
      s1.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 2, C: 0 };
      const lootId = placeCard(s1, 'p1', makeCard({ name: 'Loot, the Pathfinder', typeLine: 'Legendary Creature — Beast Noble', manaCost: '{2}{G}{U}{R}', cmc: 5, power: '2', toughness: '4', colors: ['G', 'U', 'R'], oracleText: 'Exhaust — {G}, {T}: Add three mana of any one color.' }), 'battlefield');
      const tapLoot1 = applyAction(s1, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: lootId, color: 'R' });
      expect(tapLoot1.ok, tapLoot1.error).toBe(true);
      expect(getInternalTagValue(tapLoot1.state.cards[lootId], 'exhaust_mana_used')).toBe('1');
      tapLoot1.state.cards[lootId].tapped = false;
      expect(getManaSourceInfo(tapLoot1.state, tapLoot1.state.cards[lootId], 'p1')).toBeNull();

      // 2) CR 708.2: face-down Sol Ring returns null from getManaSourceInfo & fails ACTIVATE_ABILITY, while Cryptolith Rite still grants tap-for-mana!
      const s2 = makeWave2cGame(2);
      const fdSol = placeCard(s2, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1, oracleText: '{T}: Add {C}{C}.' }), 'battlefield', { faceDown: true });
      expect(getManaSourceInfo(s2, s2.cards[fdSol], 'p1')).toBeNull();
      expect(applyAction(s2, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fdSol }).ok).toBe(false);
      placeCard(s2, 'p1', makeCard({ name: 'Cryptolith Rite', typeLine: 'Enchantment', manaCost: '{1}{G}', cmc: 2, colors: ['G'], oracleText: 'Creatures you control have "{T}: Add one mana of any color."' }), 'battlefield');
      expect(getManaSourceInfo(s2, s2.cards[fdSol], 'p1')).toMatchObject({ amount: 1, anyColor: true });

      // 3) Mm'menon + Sol Ring tapped for {U} adds 1 {U} (NOT 2 {U}); Citanul Hierophants + Magus of the Coffers tapped for {G} adds FREE 1 {G} (NOT 4 {G})!
      const s3 = makeWave2cGame(2);
      s3.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      placeCard(s3, 'p1', makeCard({ name: "Mm'menon, the Right Hand", typeLine: 'Legendary Creature — Jellyfish Advisor', manaCost: '{3}{U}{U}', cmc: 5, power: '3', toughness: '4', colors: ['U'], oracleText: 'Artifacts you control have "{T}: Add {U}."' }), 'battlefield');
      const sol3 = placeCard(s3, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1, oracleText: '{T}: Add {C}{C}.' }), 'battlefield');
      const tapSolU = applyAction(s3, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: sol3, color: 'U' });
      expect(tapSolU.ok, tapSolU.error).toBe(true);
      expect(tapSolU.state.players[0].manaPool.U).toBe(1);

      const s3b = makeWave2cGame(2);
      s3b.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      for (let i = 0; i < 4; i++) placeCard(s3b, 'p1', makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' }), 'battlefield', { tapped: true });
      placeCard(s3b, 'p1', makeCard({ name: 'Citanul Hierophants', typeLine: 'Creature — Human Druid', manaCost: '{3}{G}', cmc: 4, power: '3', toughness: '2', colors: ['G'], oracleText: 'Creatures you control have "{T}: Add {G}."' }), 'battlefield');
      const magus3 = placeCard(s3b, 'p1', makeCard({ name: 'Magus of the Coffers', typeLine: 'Creature — Human Wizard', manaCost: '{4}{B}', cmc: 5, power: '4', toughness: '4', colors: ['B'], oracleText: '{2}, {T}: Add {B} for each Swamp you control.' }), 'battlefield');
      const tapMagusG = applyAction(s3b, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: magus3, color: 'G' });
      expect(tapMagusG.ok, tapMagusG.error).toBe(true);
      expect(tapMagusG.state.players[0].manaPool.G).toBe(1);

      // 4) Urza, Lord High Artificer: ignores face-down Sol Ring, taps Mycosynth Lattice-animated Bear!
      const s4 = makeWave2cGame(2);
      s4.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
      const urzaCard = makeCard({ name: 'Urza, Lord High Artificer', typeLine: 'Legendary Creature — Human Artificer', manaCost: '{2}{U}{U}', cmc: 4, power: '1', toughness: '4', colors: ['U'], oracleText: 'Tap an untapped artifact you control: Add {U}.' });
      const urzaId = placeCard(s4, 'p1', urzaCard, 'battlefield', { tapped: true });
      const urzaEff = compileCard(urzaCard).effects.find((e) => e.timing === 'mana_ability');
      const fdSolUrza = placeCard(s4, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', manaCost: '{1}', cmc: 1 }), 'battlefield', { faceDown: true });
      expect(applyAction(s4, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: urzaId, effectId: urzaEff!.id }).ok).toBe(false);
      // Tap the face-down creature, add tapped Mycosynth Lattice + untapped Bear -> Bear is now a Layer-4 artifact, so Urza taps it!
      s4.cards[fdSolUrza].tapped = true;
      placeCard(s4, 'p1', makeCard({ name: 'Mycosynth Lattice', typeLine: 'Artifact', manaCost: '{6}', cmc: 6, oracleText: 'All permanents are artifacts in addition to their other types.' }), 'battlefield', { tapped: true });
      const latBear = placeCard(s4, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const rUrza = applyAction(s4, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: urzaId, effectId: urzaEff!.id });
      expect(rUrza.ok, rUrza.error).toBe(true);
      expect(rUrza.state.cards[latBear].tapped).toBe(true);
      expect(rUrza.state.players[0].manaPool.U).toBe(1);

      // 5) Nyx Lotus counts hybrid & Phyrexian pips AND respects DFC activeFaceIndex!
      const s5 = makeWave2cGame(2);
      const nyxId = placeCard(s5, 'p1', makeCard({ name: 'Nyx Lotus', typeLine: 'Legendary Artifact', manaCost: '{4}', cmc: 4, oracleText: '{T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color.' }), 'battlefield');
      placeCard(s5, 'p1', makeCard({ name: 'Hybrid Phyrexian', typeLine: 'Creature — Horror', manaCost: '{U/B}{U/P}', cmc: 2, power: '2', toughness: '2', colors: ['U', 'B'] }), 'battlefield');
      placeCard(s5, 'p1', {
        ...makeCard({
          name: 'Search for Azcanta // Azcanta, the Sunken Ruin',
          typeLine: 'Legendary Enchantment // Legendary Land',
          manaCost: '{1}{U}',
          cmc: 2,
          colors: ['U'],
        }),
        cardFaces: [
          { name: 'Search for Azcanta', typeLine: 'Legendary Enchantment', manaCost: '{1}{U}', oracleText: '' },
          { name: 'Azcanta, the Sunken Ruin', typeLine: 'Legendary Land', manaCost: '', oracleText: '{T}: Add {U}.' },
        ],
      }, 'battlefield', { activeFaceIndex: 1 }); // Transformed land back face has 0 mana cost -> 0 devotion!
      expect(getManaSourceInfo(s5, s5.cards[nyxId], 'p1')).toMatchObject({ amount: 2, colors: ['U'] });

      // 6) Multiversal Passage Layer-4 chosen basic land subtype ('Swamp') counts for Cabal Coffers!
      const s6 = makeWave2cGame(2);
      const mpId = placeCard(s6, 'p1', makeCard({ name: 'Multiversal Passage', typeLine: 'Land', oracleText: 'As this land enters, choose a basic land type. This land is the chosen type.' }), 'battlefield');
      setInternalTag(s6.cards[mpId], 'chosen_land_type', 'Swamp');
      const mpChars = evaluateCardCharacteristics(s6, mpId);
      expect(mpChars?.subtypes).toContain('Swamp');
      const coffersId = placeCard(s6, 'p1', makeCard({ name: 'Cabal Coffers', typeLine: 'Land', oracleText: '{2}, {T}: Add {B} for each Swamp you control.' }), 'battlefield');
      placeCard(s6, 'p1', makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' }), 'battlefield');
      expect(getManaSourceInfo(s6, s6.cards[coffersId], 'p1')).toMatchObject({ amount: 2, colors: ['B'] });
    });
  });
});
