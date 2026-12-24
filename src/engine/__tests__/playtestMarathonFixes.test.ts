import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import { computeBotAction, runBotLoop } from '../bot';
import { getEffectiveKeywords, getEffectivePowerToughness } from '../cardUtils';
import { compileCard } from '../compiler';
import { executeDynamicScriptedHandler } from '../dynamicRuntime';
import {
  drawCardsForPlayer,
  fireTriggers,
  getRequiredTargetKindForCard,
  resolveTopOfStack,
} from '../effects';
import { evaluateContinuousEffects } from '../layers';
import { getManaSourceInfo, parseManaCost } from '../mana';
import { buildModalPendingChoice, parseModalChoices } from '../mechanics';
import { applyAction, createGame, getLegalActions } from '../reducer';
import { moveCardToZone, runStateBasedActions, setInternalTag } from '../sba';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

function makePod(
  p1Extras: CardData[] = [],
  p2Extras: CardData[] = [],
  options?: { p1Bot?: boolean; p2Bot?: boolean; fourPlayers?: boolean }
): GameState {
  const p1Deck = makeSimpleDeck('P1Marathon', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.solRing, quantity: 2 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2Marathon', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.island, quantity: 8 },
    { card: CARDS.mountain, quantity: 8 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.solRing, quantity: 2 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);

  const players: Array<{
    id: string;
    uid: string;
    name: string;
    isBot?: boolean;
    deck: ReturnType<typeof makeSimpleDeck>;
  }> = [
    { id: 'p1', uid: 'u1', name: 'Alice', isBot: options?.p1Bot ?? false, deck: p1Deck },
    { id: 'p2', uid: 'u2', name: 'Bob', isBot: options?.p2Bot ?? false, deck: p2Deck },
  ];

  if (options?.fourPlayers) {
    const filler = (label: string) =>
      makeSimpleDeck(label, CARDS.aesi, [
        { card: CARDS.forest, quantity: 40 },
        { card: CARDS.island, quantity: 40 },
        { card: CARDS.grizzlyBears, quantity: 19 },
      ]);
    players.push(
      { id: 'p3', uid: 'u3', name: 'Carol', isBot: true, deck: filler('P3Filler') },
      { id: 'p4', uid: 'u4', name: 'Dave', isBot: true, deck: filler('P4Filler') }
    );
  }

  let state = createGame({ players, rngSeed: 20261224 });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);
  return state;
}

function findCard(state: GameState, ownerId: string, name: string, exclude: string[] = []): string {
  const id = Object.keys(state.cards).find(
    (cid) =>
      !exclude.includes(cid) &&
      state.cards[cid].ownerId === ownerId &&
      state.cards[cid].card.name === name
  );
  if (!id) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return id;
}

function resolveAllStack(state: GameState): GameState {
  let cur = state;
  for (let i = 0; i < 30 && cur.stack.length > 0; i++) {
    cur = passAllPriority(cur);
  }
  return cur;
}

describe('Playtest Marathon P0/P1 Bug Fixes (All 11 Verified Clusters)', () => {
  // =========================================================================
  // 1. P0 — Trouble in Pairs Infinite Self-Draw Loop
  // =========================================================================
  describe('1. Trouble in Pairs infinite self-draw loop fix', () => {
    const troubleInPairs = makeCard({
      name: 'Trouble in Pairs',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText:
        'If an opponent would begin an extra turn, that player skips that turn instead.\nWhenever an opponent attacks with two or more creatures, draws their second card each turn, or casts their second spell each turn, you draw a card.',
      colors: ['W'],
    });

    it('never triggers on controller draws (no self-draw loop) and triggers strictly on opponent 2nd draw each turn', () => {
      let state = makePod([troubleInPairs]);
      const tipId = findCard(state, 'p1', 'Trouble in Pairs');
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: tipId,
        toZone: 'battlefield',
      });

      const p1HandBefore = state.zones.hands.p1.length;
      const p1LibBefore = state.zones.libraries.p1.length;

      // Controller draws 3 cards — Trouble in Pairs MUST NEVER trigger on controller's own draws!
      state = mustApply(state, { type: 'MANUAL_DRAW', playerId: 'p1', count: 3 });
      expect(state.stack.length).toBe(0);
      expect(state.zones.hands.p1.length).toBe(p1HandBefore + 3);
      expect(state.zones.libraries.p1.length).toBe(p1LibBefore - 3);

      // Opponent 1st draw -> 0 triggers
      const events: string[] = [];
      drawCardsForPlayer(state, 'p2', 1, events);
      expect(state.stack.length).toBe(0);

      // Opponent 2nd draw -> EXACTLY 1 trigger for controller (p1)!
      drawCardsForPlayer(state, 'p2', 1, events);
      expect(state.stack.length).toBe(1);
      expect(state.stack[0].controllerId).toBe('p1');
      expect(state.stack[0].cardName).toBe('Trouble in Pairs');

      // Resolving the trigger draws 1 card for p1 WITHOUT re-triggering Trouble in Pairs!
      resolveTopOfStack(state);
      expect(state.stack.length).toBe(0);
      expect(state.zones.hands.p1.length).toBe(p1HandBefore + 4);

      // Opponent 3rd draw in same turn -> 0 triggers
      drawCardsForPlayer(state, 'p2', 1, events);
      expect(state.stack.length).toBe(0);
    });

    it('handles multi-clause opponent phrasing with abbreviated "2nd card" without inverting controller scope', () => {
      const multiClauseCustom = makeCard({
        name: 'Custom Multi-Clause Pair Watcher',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText:
          'Whenever an opponent attacks with 2+ creatures, draws 2nd card, or casts 2nd spell, draw a card.',
        colors: ['W'],
      });
      let state = makePod([multiClauseCustom]);
      const id = findCard(state, 'p1', 'Custom Multi-Clause Pair Watcher');
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: id,
        toZone: 'battlefield',
      });
      // Inject scripted-like trigger with abbreviated multi-clause description directly to exercise effects.ts fallback
      const events: string[] = [];
      fireTriggers(state, 'draw_card', { actorPlayerId: 'p1' }, events);
      fireTriggers(state, 'draw_card', { actorPlayerId: 'p1' }, events);
      expect(state.stack.length).toBe(0);
    });
  });

  // =========================================================================
  // 2. P0 — Modal Spell Soft-Lock & False Cast-Time Modal Prompts on Permanents
  // =========================================================================
  describe('2. Modal spell legal-mode gating & permanent cast-time modal suppression', () => {
    const abrade = makeCard({
      name: 'Abrade',
      manaCost: '{1}{R}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.',
      colors: ['R'],
    });
    const warpingWail = makeCard({
      name: 'Warping Wail',
      manaCost: '{1}{C}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText:
        'Choose one —\n• Exile target creature with power or toughness 1 or less.\n• Counter target sorcery spell.\n• Create a 1/1 colorless Eldrazi Scion creature token. It has "Sacrifice this creature: Add {C}."',
      colors: [],
    });
    const overTheEdge = makeCard({
      name: 'Over the Edge',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText:
        'Choose one —\n• Destroy target artifact or enchantment.\n• Target creature you control explores twice.',
      colors: ['G'],
    });
    const hylda = makeCard({
      name: 'Hylda of the Icy Crown',
      manaCost: '{2}{W}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Human Warlock',
      oracleText:
        'Whenever you tap an untapped creature an opponent controls, you may pay {1}. When you do, choose one —\n• Create a 4/4 white and blue Elemental creature token.\n• Put a +1/+1 counter on each creature you control.\n• Scry 2, then draw a card.',
      colors: ['W', 'U'],
      power: '3',
      toughness: '4',
    });
    const jitte = makeCard({
      name: "Umezawa's Jitte",
      manaCost: '{2}',
      cmc: 2,
      typeLine: 'Legendary Artifact — Equipment',
      oracleText:
        "Whenever equipped creature deals combat damage, put two charge counters on Umezawa's Jitte.\nRemove a charge counter from Umezawa's Jitte: Choose one —\n• Equipped creature gets +2/+2 until end of turn.\n• Target creature gets -1/-1 until end of turn.\n• You gain 2 life.\nEquip {2}",
      colors: [],
    });
    const blackMarket = makeCard({
      name: 'Black Market Connections',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText:
        'At the beginning of your precombat main phase, choose one or more —\n• Sell Contraband — Create a Treasure token. You lose 1 life.\n• Buy Information — Draw a card. You lose 2 life.\n• Hire a Mercenary — Create a 3/2 colorless Shapeshifter creature token with changeling. You lose 3 life.',
      colors: ['B'],
    });

    it('blocks casting Abrade on an empty board (eliminating human deadlock) and exposes only legal modes when only a creature exists', () => {
      let state = makePod([abrade]);
      const abradeId = findCard(state, 'p1', 'Abrade');
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: abradeId,
        toZone: 'hand',
      });
      state.players[0].manaPool.R = 2;

      // Empty board (0 creatures, 0 artifacts): Abrade MUST NOT be castable!
      const legalEmpty = getLegalActions(state, 'p1');
      expect(legalEmpty.castableSpellIds).not.toContain(abradeId);
      const castEmpty = applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: abradeId });
      expect(castEmpty.ok).toBe(false);
      expect(state.pendingChoice).toBeNull();

      // Add a creature (still 0 artifacts): Abrade is castable and ONLY exposes mode_0!
      const bearId = findCard(state, 'p2', 'Grizzly Bears');
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p2',
        instanceId: bearId,
        toZone: 'battlefield',
      });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(abradeId);
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: abradeId });
      expect(state.pendingChoice?.kind).toBe('modal');
      expect(state.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_0']);
    });

    it('exposes ONLY legal mode_2 on Warping Wail and ONLY legal mode_1 on Over the Edge, and bots resolve both without stalling', () => {
      // Warping Wail on empty board (0 creatures, empty stack)
      let state = makePod([warpingWail], [], { p1Bot: true, p2Bot: true });
      const wwId = findCard(state, 'p1', 'Warping Wail');
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: wwId,
        toZone: 'hand',
      });
      state.players[0].manaPool.C = 2;
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wwId });
      expect(state.pendingChoice?.kind).toBe('modal');
      expect(state.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_2']);

      const botChoice = computeBotAction(state, 'p1');
      expect(botChoice?.type).toBe('RESOLVE_CHOICE');
      if (botChoice?.type === 'RESOLVE_CHOICE') {
        expect(botChoice.selectedIds).toEqual(['mode_2']);
      }
      const res = runBotLoop(state, 10);
      expect(res.actionsExecuted).toBeGreaterThan(0);
      expect(res.state.pendingChoice).toBeNull();

      // Over the Edge with own creature and 0 artifacts/enchantments
      let st2 = makePod([overTheEdge], [], { p1Bot: true, p2Bot: true });
      const oteId = findCard(st2, 'p1', 'Over the Edge');
      const ownBear = findCard(st2, 'p1', 'Grizzly Bears');
      st2 = mustApply(st2, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: ownBear,
        toZone: 'battlefield',
      });
      st2 = mustApply(st2, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: oteId,
        toZone: 'hand',
      });
      st2.players[0].manaPool.G = 2;
      st2 = mustApply(st2, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oteId });
      expect(st2.pendingChoice?.kind).toBe('modal');
      expect(st2.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_1']);
      const res2 = runBotLoop(st2, 10);
      expect(res2.actionsExecuted).toBeGreaterThan(0);
      expect(res2.state.pendingChoice).toBeNull();
    });

    it('never opens cast-time modal prompts for permanents (Hylda, Umezawa\'s Jitte, Black Market Connections)', () => {
      expect(parseModalChoices(hylda.oracleText, hylda.typeLine)).toBeNull();
      expect(parseModalChoices(jitte.oracleText, jitte.typeLine)).toBeNull();
      expect(parseModalChoices(blackMarket.oracleText, blackMarket.typeLine)).toBeNull();

      let state = makePod([hylda, jitte, blackMarket]);
      const hyldaId = findCard(state, 'p1', 'Hylda of the Icy Crown');
      const jitteId = findCard(state, 'p1', "Umezawa's Jitte");
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: hyldaId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: jitteId, toZone: 'hand' });
      state.players[0].manaPool.W = 2;
      state.players[0].manaPool.U = 4;

      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: hyldaId });
      expect(state.pendingChoice).toBeNull();
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(hyldaId);

      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: jitteId });
      expect(state.pendingChoice).toBeNull();
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(jitteId);

      // Direct buildModalPendingChoice with permanent typeLine also returns null
      expect(
        buildModalPendingChoice({
          state,
          playerId: 'p1',
          cardName: blackMarket.name,
          oracleText: blackMarket.oracleText,
          cardTypeLine: blackMarket.typeLine,
        })
      ).toBeNull();
    });
  });

  // =========================================================================
  // 3. P0 — Infinite ETB Self-Blink Loop (Charming Prince / Restoration Angel / Felidar Guardian)
  // =========================================================================
  describe('3. ETB self-blink infinite loop fix', () => {
    const charmingPrince = makeCard({
      name: 'Charming Prince',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Creature — Human Noble',
      oracleText:
        'When Charming Prince enters, choose one —\n• Scry 2.\n• You gain 3 life.\n• Exile another target creature you own. Return it to the battlefield under your control at the beginning of the next end step.',
      colors: ['W'],
      power: '2',
      toughness: '2',
    });
    const restorationAngel = makeCard({
      name: 'Restoration Angel',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Creature — Angel',
      oracleText:
        'Flash\nFlying\nWhen Restoration Angel enters, you may exile target non-Angel creature you control, then return that card to the battlefield under your control.',
      colors: ['W'],
      keywords: ['Flash', 'Flying'],
      power: '3',
      toughness: '4',
    });
    const felidarGuardian = makeCard({
      name: 'Felidar Guardian',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Creature — Cat Beast',
      oracleText:
        'When Felidar Guardian enters, you may exile another target permanent you control, then return that card to the battlefield under its owner\'s control.',
      colors: ['W'],
      power: '1',
      toughness: '4',
    });

    it('never self-blinks Charming Prince, Restoration Angel, or Felidar Guardian infinitely when alone on board', () => {
      for (const blinkCard of [charmingPrince, restorationAngel, felidarGuardian]) {
        let state = makePod([blinkCard]);
        const id = findCard(state, 'p1', blinkCard.name);
        state = mustApply(state, {
          type: 'MANUAL_MOVE_CARD',
          playerId: 'p1',
          instanceId: id,
          toZone: 'hand',
        });
        state.players[0].manaPool.W = 5;

        state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: id });
        // Resolve spell + ETB trigger: MUST terminate cleanly with empty stack!
        let steps = 0;
        while (state.stack.length > 0 && steps < 10) {
          state = passAllPriority(state);
          steps++;
        }
        expect(state.stack.length).toBe(0);
        expect(steps).toBeLessThan(5);
        expect(state.zones.battlefield).toContain(id);
      }
    });

    it('blinks another own creature cleanly without looping', () => {
      let state = makePod([charmingPrince]);
      const princeId = findCard(state, 'p1', 'Charming Prince');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      state.cards[bearId].counters['+1/+1'] = 2;
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: princeId, toZone: 'hand' });
      state.players[0].manaPool.W = 3;

      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: princeId });
      state = resolveAllStack(state);
      expect(state.stack.length).toBe(0);
      expect(state.zones.battlefield).toContain(princeId);
      expect(state.zones.battlefield).toContain(bearId);
      // Bear was blinked (counters reset to 0) while Prince never self-looped!
      expect(state.cards[bearId].counters['+1/+1'] ?? 0).toBe(0);
    });
  });

  // =========================================================================
  // 4. P0 — Auras & Curses Target Requirement (CR 303.4a)
  // =========================================================================
  describe('4. Auras & Curses cast-time target requirement and attachment (CR 303.4a)', () => {
    const rancor = makeCard({
      name: 'Rancor',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText:
        "Enchant creature\nEnchanted creature gets +2/+0 and has trample.\nWhen Rancor is put into a graveyard from the battlefield, return Rancor to its owner's hand.",
      colors: ['G'],
    });
    const utopiaSprawl = makeCard({
      name: 'Utopia Sprawl',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText:
        'Enchant Forest\nAs Utopia Sprawl enters, choose a color.\nWhenever enchanted Forest is tapped for mana, its controller adds an additional one mana of the chosen color.',
      colors: ['G'],
    });
    const curseOfOpulence = makeCard({
      name: 'Curse of Opulence',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Enchantment — Aura Curse',
      oracleText:
        'Enchant player\nWhenever enchanted player is attacked, create a Gold token. Each opponent attacking that player does the same.',
      colors: ['R'],
    });
    const pearlEar = makeCard({
      name: 'Pearl-Ear, Imperial Advisor',
      manaCost: '{1}{W}{W}',
      cmc: 3,
      typeLine: 'Legendary Creature — Fox Advisor',
      oracleText:
        'Lifelink\nEnchantment spells you cast have affinity for Auras.\nWhenever you cast an Aura spell that targets a modified permanent you control, draw a card.',
      colors: ['W'],
      keywords: ['Lifelink'],
      power: '3',
      toughness: '4',
    });

    it('blocks casting Rancor & Utopia Sprawl without legal targets and attaches cleanly when targeted', () => {
      expect(getRequiredTargetKindForCard(rancor, compileCard(rancor).effects)).toBe('creature');
      expect(getRequiredTargetKindForCard(utopiaSprawl, compileCard(utopiaSprawl).effects)).toBe('forest');
      expect(getRequiredTargetKindForCard(curseOfOpulence, compileCard(curseOfOpulence).effects)).toBe('player');

      let state = makePod([rancor, utopiaSprawl, curseOfOpulence, pearlEar]);
      const rancorId = findCard(state, 'p1', 'Rancor');
      const sprawlId = findCard(state, 'p1', 'Utopia Sprawl');
      const curseId = findCard(state, 'p1', 'Curse of Opulence');
      const plainsId = findCard(state, 'p1', 'Plains');
      const forestId = findCard(state, 'p1', 'Forest');

      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: rancorId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sprawlId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: curseId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: plainsId, toZone: 'battlefield' });
      state.players[0].manaPool.G = 5;
      state.players[0].manaPool.R = 2;

      // Empty creatures / no Forest: Rancor & Utopia Sprawl MUST NOT be castable!
      const legal = getLegalActions(state, 'p1');
      expect(legal.castableSpellIds).not.toContain(rancorId);
      expect(legal.castableSpellIds).not.toContain(sprawlId);
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: rancorId, targets: [] }).ok).toBe(false);
      expect(
        applyAction(state, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: sprawlId,
          targets: [{ type: 'card', instanceId: plainsId }],
        }).ok
      ).toBe(false);

      // Put Forest on board -> Utopia Sprawl attaches cleanly!
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: forestId, toZone: 'battlefield' });
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: sprawlId,
        targets: [{ type: 'card', instanceId: forestId }],
      });
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(sprawlId);
      expect(state.cards[sprawlId].attachedTo).toBe(forestId);

      // Cast Curse of Opulence targeting opponent p2 -> attaches to p2 & survives SBA!
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: curseId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(curseId);
      expect(state.cards[curseId].attachedTo).toBe('p2');

      // Pearl-Ear + modified own creature + Rancor -> attaches AND draws 1 card!
      const pearlId = findCard(state, 'p1', 'Pearl-Ear, Imperial Advisor');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: pearlId, toZone: 'battlefield' });
      state.cards[pearlId].counters['+1/+1'] = 1;
      const handBefore = state.zones.hands.p1.length;
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: rancorId,
        targets: [{ type: 'card', instanceId: pearlId }],
      });
      state = resolveAllStack(state);
      expect(state.cards[rancorId].attachedTo).toBe(pearlId);
      expect(state.zones.hands.p1.length).toBe(handBefore); // -1 cast + 1 Pearl-Ear draw!
    });
  });

  // =========================================================================
  // 5. P0 — Ivy & v4:spell_copy Stack Integrity + SBA Token-on-Stack + Suicide Copy
  // =========================================================================
  describe('5. Ivy & v4:spell_copy stack integrity, SBA token-on-stack, and hostile removal skip', () => {
    const ivy = makeCard({
      name: 'Ivy, Gleeful Spellthief',
      manaCost: '{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Faerie Wizard',
      oracleText:
        'Flying\nWhenever a player casts a spell that targets only a single creature other than Ivy, Gleeful Spellthief, you may copy that spell. The copy targets Ivy.',
      colors: ['G', 'U'],
      keywords: ['Flying'],
      power: '2',
      toughness: '1',
    });
    const rancor = makeCard({
      name: 'Rancor',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.',
      colors: ['G'],
    });
    const pongify = makeCard({
      name: 'Pongify',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: "Destroy target creature. It can't be regenerated. Its controller creates a 3/3 green Ape creature token.",
      colors: ['U'],
    });
    const probe = makeCard({
      name: 'Gitaxian Probe',
      manaCost: '{U/P}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText: "Look at target player's hand.\nDraw a card.",
      colors: ['U'],
    });

    it('sets isCopy: true & sourceInstanceId: "" on v4:spell_copy and resolves cleanly', () => {
      const state = makePod([probe]);
      const probeId = findCard(state, 'p1', 'Gitaxian Probe');
      moveCardToZone(state, probeId, 'stack');
      state.stack.push({
        id: 'stk_probe',
        kind: 'spell',
        sourceInstanceId: probeId,
        controllerId: 'p1',
        cardName: 'Gitaxian Probe',
        card: probe,
        targets: [],
        automationTier: 'compiled',
        createdAtTurn: state.turnNumber,
      });

      const events: string[] = [];
      const handBefore = state.zones.hands.p1.length;
      executeDynamicScriptedHandler(
        state,
        'v4:spell_copy:target_spell:1',
        {
          id: 'stk_krark',
          kind: 'triggered_ability',
          sourceInstanceId: 'krark_1',
          controllerId: 'p1',
          cardName: 'Krark, the Thumbless',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: state.turnNumber,
        },
        events,
        {
          drawCards: drawCardsForPlayer,
          fireTrigger: (st, cond, ctx, evs) => fireTriggers(st, cond, ctx, evs),
        }
      );

      expect(state.stack.length).toBe(2);
      const copyItem = state.stack[1];
      expect(copyItem.isCopy).toBe(true);
      expect(copyItem.sourceInstanceId).toBe('');

      resolveTopOfStack(state);
      expect(state.zones.hands.p1.length).toBe(handBefore + 1);
    });

    it('keeps Ivy Aura token copy alive across SBA while on stack (CR 707.10f) and declines hostile Pongify copy', () => {
      let state = makePod([ivy, rancor, pongify]);
      const ivyId = findCard(state, 'p1', 'Ivy, Gleeful Spellthief');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const oppBearId = findCard(state, 'p2', 'Grizzly Bears');
      const rancorId = findCard(state, 'p1', 'Rancor');
      const pongifyId = findCard(state, 'p1', 'Pongify');

      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ivyId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: oppBearId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: rancorId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: pongifyId, toZone: 'hand' });
      state.players[0].manaPool.G = 2;
      state.players[0].manaPool.U = 2;

      // Cast Rancor targeting Bear -> Ivy triggers -> resolve Ivy trigger (which runs SBA!) -> token Aura copy MUST survive on stack!
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: rancorId,
        targets: [{ type: 'card', instanceId: bearId }],
      });
      expect(state.stack.length).toBe(2); // Rancor + Ivy trigger
      state = passAllPriority(state); // resolves Ivy trigger + runs SBA!
      expect(state.stack.length).toBe(2); // Rancor + Ivy copy of Rancor
      const auraCopyStack = state.stack[1];
      expect(auraCopyStack.isCopy).toBe(true);
      expect(state.cards[auraCopyStack.sourceInstanceId]).toBeDefined();
      expect(state.cards[auraCopyStack.sourceInstanceId].zone).toBe('stack');
      expect(state.cards[auraCopyStack.sourceInstanceId].isToken).toBe(true);

      // Explicitly re-run SBA while copy is on stack -> MUST NOT delete stack token!
      runStateBasedActions(state, []);
      expect(state.cards[auraCopyStack.sourceInstanceId]).toBeDefined();

      // Resolve stack -> Ivy gets her token Rancor (+2/+0 -> 4/1) AND Bear gets real Rancor!
      state = resolveAllStack(state);
      expect(state.cards[auraCopyStack.sourceInstanceId].zone).toBe('battlefield');
      expect(state.cards[auraCopyStack.sourceInstanceId].attachedTo).toBe(ivyId);
      expect(getEffectivePowerToughness(state, ivyId)!.power).toBe(4);

      // Cast Pongify targeting opponent's Bear -> Ivy declines hostile removal copy -> Ivy survives!
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: pongifyId,
        targets: [{ type: 'card', instanceId: oppBearId }],
      });
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(ivyId);
      expect(state.zones.graveyards.p2).toContain(oppBearId);
    });
  });

  // =========================================================================
  // 6. P0/P1 Performance — Eliminate O(B^3) 400-Card evaluateContinuousEffects Blowup
  // =========================================================================
  describe('6. Continuous-effects layer performance with Basilisk Collar & Lightning Greaves', () => {
    const basiliskCollar = makeCard({
      name: 'Basilisk Collar',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact — Equipment',
      oracleText: 'Equipped creature has deathtouch and lifelink.\nEquip {2}',
      colors: [],
    });

    it('keeps getLegalActions blazing fast (<20ms/call) on a 400-card 4P pod with Basilisk Collar & Lightning Greaves', () => {
      let state = makePod([basiliskCollar, CARDS.lightningGreaves, CARDS.swordsToPlowshares], [], {
        fourPlayers: true,
      });
      const collarId = findCard(state, 'p1', 'Basilisk Collar');
      const greavesId = findCard(state, 'p1', 'Lightning Greaves');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');

      // Put 16 permanents on battlefield across players (including both Equipment + creatures + lands)
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: collarId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: greavesId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      state.cards[greavesId].attachedTo = bearId;

      const extras = Object.keys(state.cards)
        .filter((id) => state.cards[id].zone === 'library')
        .slice(0, 14);
      for (const id of extras) {
        moveCardToZone(state, id, 'battlefield');
      }

      // Verify Greaves still accurately grants Haste & Shroud
      const bearKws = getEffectiveKeywords(state, bearId).map((k) => k.toLowerCase());
      expect(bearKws).toContain('haste');
      expect(bearKws).toContain('shroud');

      // Warm up JIT + caches, then time 20 calls to getLegalActions
      getLegalActions(state, 'p1');
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) {
        getLegalActions(state, 'p1');
      }
      const perCallMs = (performance.now() - t0) / 20;
      expect(perCallMs).toBeLessThan(20);

      // Verify battlefieldOnly option returns battlefield cards without scanning 380+ library cards
      const bfMap = evaluateContinuousEffects(state, { battlefieldOnly: true });
      expect(Object.keys(bfMap).length).toBe(state.zones.battlefield.length);
    });
  });

  // =========================================================================
  // 7. P1 — Maralen, Fae Ascendant "this turn" Restriction
  // =========================================================================
  describe('7. Maralen, Fae Ascendant "this turn" exile restriction', () => {
    const maralen = makeCard({
      name: 'Maralen, Fae Ascendant',
      manaCost: '{1}{B}{G}{U}',
      cmc: 4,
      typeLine: 'Legendary Creature — Elf Faerie Noble',
      oracleText: 'Flying',
      colors: ['B', 'G', 'U'],
      power: '3',
      toughness: '4',
    });

    it('permits free casting on the turn exiled and rejects cards exiled on prior turns', () => {
      let state = makePod([maralen]);
      const maralenId = findCard(state, 'p1', 'Maralen, Fae Ascendant');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const solId = findCard(state, 'p1', 'Sol Ring');

      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: maralenId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'exile' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: solId, toZone: 'exile' });

      // Tag Sol Ring as exiled on a PRIOR turn (turnNumber - 1) and Bear on CURRENT turn
      setInternalTag(state.cards[solId], 'maralen_exiled', `p1@${maralenId}@${state.turnNumber - 1}`);
      setInternalTag(state.cards[bearId], 'maralen_exiled', `p1@${maralenId}@${state.turnNumber}`);

      // Need >= 2 Elves/Faeries for CMC 2 Bear, or test Sol Ring (CMC 1 <= 1 Elf/Faerie)!
      const legal = getLegalActions(state, 'p1');
      expect(legal.castableSpellIds).not.toContain(solId);
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solId }).ok).toBe(false);

      // Update Sol Ring tag to CURRENT turn -> now free-castable!
      setInternalTag(state.cards[solId], 'maralen_exiled', `p1@${maralenId}@${state.turnNumber}`);
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(solId);
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: solId }).ok).toBe(true);
    });
  });

  // =========================================================================
  // 8. P1 — Mana Rules (parseManaCost //, Hybrid Filter Lands, Nexos, Conditional Guards)
  // =========================================================================
  describe('8. Mana rules (Adventure/Split cost, Hybrid Filter Lands, Nexos, Shrine, Fanatic of Rhonas)', () => {
    it('parses ONLY front face of Adventure / Split "//" mana costs', () => {
      const borrower = parseManaCost('{1}{U}{U} // {1}{U}');
      expect(borrower.cmc).toBe(3);
      expect(borrower.generic).toBe(1);
      expect(borrower.U).toBe(2);

      const axe = parseManaCost('{2}{R} // {1}{R}');
      expect(axe.cmc).toBe(3);
      expect(axe.generic).toBe(2);
      expect(axe.R).toBe(1);

      const duskDawn = parseManaCost('{2}{W}{W} // {3}{W}{W}');
      expect(duskDawn.cmc).toBe(4);
      expect(duskDawn.generic).toBe(2);
      expect(duskDawn.W).toBe(2);
    });

    it('enforces hybrid filter land costs, ignores Nexos quoted abilities, and enforces Shrine & Fanatic of Rhonas guards', () => {
      const gravenCairns = makeCard({
        name: 'Graven Cairns',
        typeLine: 'Land',
        oracleText: '{T}: Add {C}.\n{B/R}, {T}: Add {B}{B}, {B}{R}, or {R}{R}.',
        producedMana: ['B', 'R', 'C'],
      });
      const nexos = makeCard({
        name: 'Nexos',
        manaCost: '{1}{G}',
        cmc: 2,
        typeLine: 'Creature — Tyranid',
        oracleText:
          'Nexos enters with a +1/+1 counter on it.\nBasic lands you control have "{T}: Add {C}{C}. Spend this mana only on costs that contain {X}."',
        colors: ['G'],
        power: '2',
        toughness: '2',
        producedMana: ['C'],
      });
      const shrine = makeCard({
        name: 'Shrine of the Forsaken Gods',
        typeLine: 'Land',
        oracleText:
          '{T}: Add {C}.\n{T}: Add {C}{C}. Spend this mana only to cast colorless spells. Activate only if you control seven or more lands.',
        producedMana: ['C'],
      });
      const fanatic = makeCard({
        name: 'Fanatic of Rhonas',
        manaCost: '{1}{G}',
        cmc: 2,
        typeLine: 'Creature — Snake Druid',
        oracleText:
          '{T}: Add {G}.\nFerocious — {T}: Add {G}{G}{G}{G}. Activate only if you control a creature with power 4 or greater.',
        colors: ['G'],
        power: '1',
        toughness: '4',
        producedMana: ['G'],
      });
      const eldraziTemple = makeCard({
        name: 'Eldrazi Temple',
        typeLine: 'Land',
        oracleText:
          '{T}: Add {C}.\n{T}: Add {C}{C}. Spend this mana only to cast colorless Eldrazi spells or activate abilities of colorless Eldrazi.',
        producedMana: ['C'],
      });

      let state = makePod([gravenCairns, nexos, shrine, fanatic, eldraziTemple]);
      const cairnsId = findCard(state, 'p1', 'Graven Cairns');
      const nexosId = findCard(state, 'p1', 'Nexos');
      const shrineId = findCard(state, 'p1', 'Shrine of the Forsaken Gods');
      const fanaticId = findCard(state, 'p1', 'Fanatic of Rhonas');
      const templeId = findCard(state, 'p1', 'Eldrazi Temple');

      for (const id of [cairnsId, nexosId, shrineId, fanaticId, templeId]) {
        state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: id, toZone: 'battlefield' });
        state.cards[id].summoningSick = false;
      }

      // Graven Cairns: ONLY {C} (1 mana), NEVER 2 free mana or free {B}/{R}!
      const cairnsInfo = getManaSourceInfo(state, state.cards[cairnsId], 'p1');
      expect(cairnsInfo).not.toBeNull();
      expect(cairnsInfo!.amount).toBe(1);
      expect(cairnsInfo!.colors).toEqual(['C']);

      // Nexos: cannot tap itself for mana!
      expect(getManaSourceInfo(state, state.cards[nexosId], 'p1')).toBeNull();

      // Eldrazi Temple: restricted multi-mana skipped -> falls back cleanly to 1 {C}
      const templeInfo = getManaSourceInfo(state, state.cards[templeId], 'p1');
      expect(templeInfo!.amount).toBe(1);
      expect(templeInfo!.colors).toEqual(['C']);

      // Shrine of the Forsaken Gods: 3 lands on board -> 1 {C}; add 4 more lands (=7) -> 2 {C}!
      expect(getManaSourceInfo(state, state.cards[shrineId], 'p1')!.amount).toBe(1);
      const extraLands = Object.keys(state.cards)
        .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].zone === 'library' && state.cards[id].card.typeLine.includes('Land'))
        .slice(0, 4);
      for (const lid of extraLands) moveCardToZone(state, lid, 'battlefield');
      expect(getManaSourceInfo(state, state.cards[shrineId], 'p1')!.amount).toBe(2);

      // Fanatic of Rhonas: no power >= 4 creature -> 1 {G}; add Serra Angel (4/4) -> 4 {G}!
      expect(getManaSourceInfo(state, state.cards[fanaticId], 'p1')!.amount).toBe(1);
      const angelId = findCard(state, 'p1', 'Serra Angel');
      moveCardToZone(state, angelId, 'battlefield');
      expect(getManaSourceInfo(state, state.cards[fanaticId], 'p1')!.amount).toBe(4);
    });
  });

  // =========================================================================
  // 9. P1 — "Target Creature You Control" Scope
  // =========================================================================
  describe('9. "Target creature you control" targeting scope', () => {
    const snakeskinVeil = makeCard({
      name: 'Snakeskin Veil',
      manaCost: '{G}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Put a +1/+1 counter on target creature you control. It gains hexproof until end of turn.',
      colors: ['G'],
    });
    const tyvarsStand = makeCard({
      name: "Tyvar's Stand",
      manaCost: '{X}{G}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText:
        'Target creature you control gets +X/+X and gains hexproof and indestructible until end of turn.',
      colors: ['G'],
    });

    it('maps Snakeskin Veil and Tyvar\'s Stand to own_creature and rejects opponent creature targets', () => {
      expect(getRequiredTargetKindForCard(snakeskinVeil, compileCard(snakeskinVeil).effects)).toBe('own_creature');
      expect(getRequiredTargetKindForCard(tyvarsStand, compileCard(tyvarsStand).effects)).toBe('own_creature');

      let state = makePod([snakeskinVeil, tyvarsStand]);
      const veilId = findCard(state, 'p1', 'Snakeskin Veil');
      const standId = findCard(state, 'p1', "Tyvar's Stand");
      const ownBear = findCard(state, 'p1', 'Grizzly Bears');
      const oppBear = findCard(state, 'p2', 'Grizzly Bears');

      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: oppBear, toZone: 'battlefield' });
      state.cards[oppBear].controllerId = 'p2';
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: veilId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: standId, toZone: 'hand' });
      state.players[0].manaPool.G = 4;

      // Rejects opponent's creature!
      expect(
        applyAction(state, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: veilId,
          targets: [{ type: 'card', instanceId: oppBear }],
        }).ok
      ).toBe(false);
      expect(
        applyAction(state, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: standId,
          targets: [{ type: 'card', instanceId: oppBear }],
          xValue: 2,
        }).ok
      ).toBe(false);

      // Accepts own creature!
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ownBear, toZone: 'battlefield' });
      expect(
        applyAction(state, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: veilId,
          targets: [{ type: 'card', instanceId: ownBear }],
        }).ok
      ).toBe(true);
    });
  });

  // =========================================================================
  // 10. P1 — Card Rules (Arachnogenesis, Curiosity Crafter, Reprieve/Wash Away, Glasspool Mimic/Mirror Image)
  // =========================================================================
  describe('10. Card rules (Arachnogenesis, Curiosity Crafter, Reprieve/Wash Away, Clones)', () => {
    const arachnogenesis = makeCard({
      name: 'Arachnogenesis',
      manaCost: '{2}{G}',
      cmc: 3,
      typeLine: 'Instant',
      oracleText:
        'Create X 1/2 green Spider creature tokens with reach, where X is the number of creatures attacking you. Prevent all combat damage that would be dealt this turn by non-Spider creatures.',
      colors: ['G'],
    });
    const curiosityCrafter = makeCard({
      name: 'Curiosity Crafter',
      manaCost: '{3}{U}',
      cmc: 4,
      typeLine: 'Creature — Bird Wizard',
      oracleText:
        'Flying\nYou have no maximum hand size.\nWhenever a creature token you control deals combat damage to a player, draw a card.',
      colors: ['U'],
      keywords: ['Flying'],
      power: '3',
      toughness: '3',
    });
    const reprieve = makeCard({
      name: 'Reprieve',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: "Return target spell to its owner's hand.\nDraw a card.",
      colors: ['W'],
    });
    const washAway = makeCard({
      name: 'Wash Away',
      manaCost: '{U}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText:
        "Cleave {1}{U}{U} (You may cast this spell for its cleave cost. If you do, remove the words in square brackets.)\nCounter target spell [that wasn't cast from its owner's hand].",
      colors: ['U'],
    });
    const glasspoolMimic = makeCard({
      name: 'Glasspool Mimic // Glasspool Shore',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Creature — Shapeshifter Rogue // Land',
      oracleText:
        'You may have Glasspool Mimic enter as a copy of a creature you control, except it\'s a Shapeshifter Rogue in addition to its other types.',
      colors: ['U'],
      power: '0',
      toughness: '0',
    });
    const mirrorImage = makeCard({
      name: 'Mirror Image',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Creature — Shapeshifter',
      oracleText: 'You may have Mirror Image enter as a copy of any creature you control.',
      colors: ['U'],
      power: '0',
      toughness: '0',
    });

    it('Arachnogenesis creates 0 Spiders on Main Phase and exact count of attackers attacking controller during combat', () => {
      let state = makePod([arachnogenesis]);
      const arachId = findCard(state, 'p1', 'Arachnogenesis');
      const oppBear1 = findCard(state, 'p2', 'Grizzly Bears');
      const oppBear2 = findCard(state, 'p2', 'Grizzly Bears', [oppBear1]);

      moveCardToZone(state, oppBear1, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, oppBear2, 'battlefield', { toOwnerId: 'p2' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: arachId, toZone: 'hand' });
      state.players[0].manaPool.G = 3;

      // Main phase: 0 attackers -> 0 Spiders!
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: arachId });
      state = resolveAllStack(state);
      const spidersMain = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Spider');
      expect(spidersMain.length).toBe(0);

      // Combat with 2 creatures attacking p1 -> 2 Spiders!
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: arachId, toZone: 'hand' });
      state.players[0].manaPool.G = 3;
      state.combat.active = true;
      state.combat.attackers = [
        { attackerId: oppBear1, defendingPlayerId: 'p1', blocked: false, blockerIds: [] },
        { attackerId: oppBear2, defendingPlayerId: 'p1', blocked: false, blockerIds: [] },
      ];
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: arachId });
      state = resolveAllStack(state);
      const spidersCombat = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Spider');
      expect(spidersCombat.length).toBe(2);
    });

    it('Curiosity Crafter uses no_max_hand_size and triggers ONLY on creature tokens', () => {
      const compiled = compileCard(curiosityCrafter);
      expect(
        compiled.effects.some((e) =>
          e.actions.some(
            (a) => a.type === 'scripted_handler' && a.scriptId === 'v4:static:ability:no_max_hand_size'
          )
        )
      ).toBe(true);

      let state = makePod([curiosityCrafter]);
      const crafterId = findCard(state, 'p1', 'Curiosity Crafter');
      const nonTokenBear = findCard(state, 'p1', 'Grizzly Bears');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: crafterId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: nonTokenBear, toZone: 'battlefield' });
      state = mustApply(state, {
        type: 'MANUAL_CREATE_TOKEN',
        playerId: 'p1',
        name: 'Bird',
        power: 1,
        toughness: 1,
        colors: ['U'],
        typeLine: 'Token Creature — Bird',
      });
      const tokenId = state.zones.battlefield.find((id) => state.cards[id]?.isToken && state.cards[id]?.card.name === 'Bird')!;

      // Non-token creature deals combat damage -> 0 Curiosity Crafter triggers
      fireTriggers(
        state,
        'deals_combat_damage_to_player',
        { sourceInstanceId: nonTokenBear, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 2 },
        []
      );
      expect(state.stack.length).toBe(0);

      // Token creature deals combat damage -> 1 Curiosity Crafter trigger!
      fireTriggers(
        state,
        'deals_combat_damage_to_player',
        { sourceInstanceId: tokenId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 1 },
        []
      );
      expect(state.stack.length).toBe(1);
    });

    it('Reprieve & Wash Away require a spell on the stack and resolve cleanly against stack spells', () => {
      expect(getRequiredTargetKindForCard(reprieve, compileCard(reprieve).effects)).toBe('spell');
      expect(getRequiredTargetKindForCard(washAway, compileCard(washAway).effects)).toBe('spell');

      let state = makePod([reprieve, washAway]);
      const repId = findCard(state, 'p1', 'Reprieve');
      const washId = findCard(state, 'p1', 'Wash Away');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: repId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: washId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'hand' });
      state.players[0].manaPool.W = 2;
      state.players[0].manaPool.U = 3;
      state.players[0].manaPool.G = 2;

      // Empty stack -> NEITHER is castable!
      const legalEmpty = getLegalActions(state, 'p1');
      expect(legalEmpty.castableSpellIds).not.toContain(repId);
      expect(legalEmpty.castableSpellIds).not.toContain(washId);
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: repId }).ok).toBe(false);
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: washId }).ok).toBe(false);

      // Put Bear on stack -> Reprieve bounces it back to hand + draws 1!
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: bearId });
      const bearStackId = state.stack[0].id;
      const handBeforeRep = state.zones.hands.p1.length;
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: repId,
        targets: [{ type: 'stack', stackItemId: bearStackId }],
      });
      state = resolveAllStack(state);
      expect(state.zones.hands.p1).toContain(bearId);
      expect(state.zones.hands.p1.length).toBe(handBeforeRep + 1); // -1 Reprieve + 1 Bear bounced + 1 draw!
    });

    it('Glasspool Mimic & Mirror Image copy another own creature non-destructively on ETB (surviving SBA) and revert when leaving', () => {
      for (const cloneCard of [glasspoolMimic, mirrorImage]) {
        let state = makePod([cloneCard]);
        const cloneId = findCard(state, 'p1', cloneCard.name);
        const angelId = findCard(state, 'p1', 'Serra Angel');
        state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield' });
        state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cloneId, toZone: 'hand' });
        state.players[0].manaPool.U = 3;

        state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cloneId });
        state = resolveAllStack(state);
        expect(state.zones.battlefield).toContain(cloneId);
        const pt = getEffectivePowerToughness(state, cloneId)!;
        expect(pt.power).toBe(4);
        expect(pt.toughness).toBe(4);
        expect(getEffectiveKeywords(state, cloneId).map((k) => k.toLowerCase())).toContain('flying');
        // Never mutates underlying CardData!
        expect(state.cards[cloneId].card.power).toBe('0');
        expect(state.cards[cloneId].card.toughness).toBe('0');

        // Leaving battlefield reverts cleanly (CR 400.7)
        moveCardToZone(state, cloneId, 'hand');
        expect(state.cards[cloneId].counters['__sakashima_clone_active']).toBeUndefined();
      }
    });
  });

  // =========================================================================
  // 11. P1 — AI Bot Targeting, Multi-Ability Equipment Mana, & {X} Spells
  // =========================================================================
  describe('11. AI bot targeting, multi-ability Equipment mana, and {X} spells', () => {
    const disenchant = makeCard({
      name: 'Disenchant',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target artifact or enchantment.',
      colors: ['W'],
    });
    const reanimate = makeCard({
      name: 'Reanimate',
      manaCost: '{B}',
      cmc: 1,
      typeLine: 'Sorcery',
      oracleText:
        'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.',
      colors: ['B'],
    });
    const lionSash = makeCard({
      name: 'Lion Sash',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Artifact Creature — Equipment Cat',
      oracleText:
        '{W}: Exile target card from a graveyard. If it was a permanent card, put a +1/+1 counter on Lion Sash.\nEquipped creature gets +1/+1 for each +1/+1 counter on Lion Sash.\nReconfigure {2}',
      colors: ['W'],
      power: '1',
      toughness: '1',
    });
    const hungeringHydra = makeCard({
      name: 'Hungering Hydra',
      manaCost: '{X}{G}',
      cmc: 1,
      typeLine: 'Creature — Hydra',
      oracleText:
        "Hungering Hydra enters with X +1/+1 counters on it.\nHungering Hydra can't be blocked by more than one creature.",
      colors: ['G'],
      power: '0',
      toughness: '0',
    });
    const gooseMother = makeCard({
      name: 'The Goose Mother',
      manaCost: '{X}{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Bird Hydra',
      oracleText:
        'Flying\nThe Goose Mother enters with X +1/+1 counters on it.\nWhen The Goose Mother enters, create half X Food tokens, rounded up.',
      colors: ['G', 'U'],
      keywords: ['Flying'],
      power: '2',
      toughness: '2',
    });

    it('targets artifacts for Disenchant and graveyard creatures for Reanimate with zero applyAction errors', () => {
      let state = makePod([disenchant, reanimate], [], { p1Bot: true, p2Bot: true });
      const disId = findCard(state, 'p1', 'Disenchant');
      const reaId = findCard(state, 'p1', 'Reanimate');
      const oppBear = findCard(state, 'p2', 'Grizzly Bears');
      const oppRing = findCard(state, 'p2', 'Sol Ring');
      const gyAngel = findCard(state, 'p2', 'Serra Angel');

      // Clear p1 hand so bot specifically chooses Disenchant / Reanimate
      for (const hid of [...state.zones.hands.p1]) {
        moveCardToZone(state, hid, 'library');
      }
      moveCardToZone(state, oppBear, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, oppRing, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, gyAngel, 'graveyard');
      moveCardToZone(state, disId, 'hand');
      state.players[0].manaPool.W = 2;

      const disAct = computeBotAction(state, 'p1');
      expect(disAct?.type).toBe('CAST_SPELL');
      if (disAct?.type === 'CAST_SPELL') {
        expect(disAct.instanceId).toBe(disId);
        expect(disAct.targets).toEqual([{ type: 'card', instanceId: oppRing }]);
      }
      expect(applyAction(state, disAct!).ok).toBe(true);

      // Now test Reanimate: MUST target graveyard creature (gyAngel), NOT battlefield creature (oppBear)!
      moveCardToZone(state, disId, 'library');
      moveCardToZone(state, reaId, 'hand');
      state.players[0].manaPool.B = 1;
      const reaAct = computeBotAction(state, 'p1');
      expect(reaAct?.type).toBe('CAST_SPELL');
      if (reaAct?.type === 'CAST_SPELL') {
        expect(reaAct.instanceId).toBe(reaId);
        expect(reaAct.targets).toEqual([{ type: 'card', instanceId: gyAngel }]);
      }
      expect(applyAction(state, reaAct!).ok).toBe(true);
    });

    it('never activates unaffordable Reconfigure {2} on Lion Sash when only {W} is available', () => {
      let state = makePod([lionSash], [], { p1Bot: true, p2Bot: true });
      const sashId = findCard(state, 'p1', 'Lion Sash');
      const ownBear = findCard(state, 'p1', 'Grizzly Bears');
      const plainsId = findCard(state, 'p1', 'Plains');
      for (const hid of [...state.zones.hands.p1]) moveCardToZone(state, hid, 'library');

      moveCardToZone(state, sashId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, ownBear, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, plainsId, 'battlefield', { toOwnerId: 'p1' });

      // Only 1 Plains ({W}): Lion Sash's {W} exile is legal, so Lion Sash is in activatablePermanentIds,
      // but Reconfigure {2} is UNAFFORDABLE — bot MUST NOT attempt unaffordable ACTIVATE_ABILITY!
      const act = computeBotAction(state, 'p1');
      expect(act).not.toBeNull();
      const res = applyAction(state, act!);
      expect(res.ok).toBe(true);
    });

    it('skips Hungering Hydra at X=0 and casts Hungering Hydra / The Goose Mother with xValue > 0 when mana is available', () => {
      let state = makePod([hungeringHydra, gooseMother], [], { p1Bot: true, p2Bot: true });
      const hydraId = findCard(state, 'p1', 'Hungering Hydra');
      const gooseId = findCard(state, 'p1', 'The Goose Mother');
      for (const hid of [...state.zones.hands.p1]) moveCardToZone(state, hid, 'library');
      moveCardToZone(state, hydraId, 'hand');

      // Only 1 Forest ({G}): max X === 0 -> bot MUST skip casting Hungering Hydra (no 0/0 suicide!)
      const f1 = findCard(state, 'p1', 'Forest');
      moveCardToZone(state, f1, 'battlefield', { toOwnerId: 'p1' });
      const actLow = computeBotAction(state, 'p1');
      expect(actLow?.type).toBe('PASS_PRIORITY');

      // Add 4 more Forests (total 5 {G}): bot casts Hungering Hydra with xValue === 4!
      const moreForests = Object.keys(state.cards)
        .filter((id) => id !== f1 && state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Forest')
        .slice(0, 4);
      for (const fid of moreForests) moveCardToZone(state, fid, 'battlefield', { toOwnerId: 'p1' });
      const actHigh = computeBotAction(state, 'p1');
      expect(actHigh?.type).toBe('CAST_SPELL');
      if (actHigh?.type === 'CAST_SPELL') {
        expect(actHigh.instanceId).toBe(hydraId);
        expect(actHigh.xValue).toBe(4);
      }
      expect(applyAction(state, actHigh!).ok).toBe(true);

      // Test The Goose Mother with 5 Forests + 1 Island -> xValue === 4!
      // Move default Commander (Aesi) out of Command Zone so bot evaluates The Goose Mother directly.
      for (const cmdId of [...state.zones.command.p1]) moveCardToZone(state, cmdId, 'library');
      moveCardToZone(state, hydraId, 'library');
      moveCardToZone(state, gooseId, 'hand');
      const i1 = findCard(state, 'p1', 'Island');
      moveCardToZone(state, i1, 'battlefield', { toOwnerId: 'p1' });
      const gooseAct = computeBotAction(state, 'p1');
      expect(gooseAct?.type).toBe('CAST_SPELL');
      if (gooseAct?.type === 'CAST_SPELL') {
        expect(gooseAct.instanceId).toBe(gooseId);
        expect(gooseAct.xValue).toBe(4);
      }
      expect(applyAction(state, gooseAct!).ok).toBe(true);
    });
  });

  // =========================================================================
  // 12. Auditor Follow-Up Edge Cases (#220, #221, #222)
  // =========================================================================
  describe('12. Auditor follow-up edge cases (Confluence duplicates, Ivy Reprieve purge, Aura subtype/layer parity, Face-down clone, Curse attack, Over the Edge explore twice)', () => {
    it('resolves Mystic Confluence (allowDuplicates: true) on an empty board/stack with 3 distinct selectable options and draws 3 cards via runBotLoop', () => {
      const mysticConfluence = makeCard({
        name: 'Mystic Confluence',
        manaCost: '{3}{U}{U}',
        cmc: 5,
        typeLine: 'Instant',
        oracleText:
          "Choose three. You may choose the same mode more than once.\n• Counter target spell unless its controller pays {3}.\n• Return target creature to its owner's hand.\n• Draw a card.",
        colors: ['U'],
      });
      let state = makePod([mysticConfluence], [], { p1Bot: true, p2Bot: true });
      const mcId = findCard(state, 'p1', 'Mystic Confluence');
      for (const hid of [...state.zones.hands.p1]) moveCardToZone(state, hid, 'library');
      moveCardToZone(state, mcId, 'hand');
      state.players[0].manaPool.U = 5;

      // Cast on completely empty board & empty stack -> ONLY Mode 3 ("Draw a card.") is legal,
      // expanded into 3 distinct selectable options so BOTH human UI and bot can select 3!
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mcId });
      expect(state.pendingChoice?.kind).toBe('modal');
      expect(state.pendingChoice!.minSelections).toBe(3);
      expect(state.pendingChoice!.options.map((o) => o.id)).toEqual([
        'mode_2',
        'mode_2_rep2',
        'mode_2_rep3',
      ]);

      const handBeforeResolve = state.zones.hands.p1.length;
      const libBeforeResolve = state.zones.libraries.p1.length;
      // 1 step resolves modal choice, 2 steps pass priority to resolve Mystic Confluence (draws all 3 cards!)
      const loop = runBotLoop(state, 3);
      expect(loop.actionsExecuted).toBe(3);
      expect(loop.state.pendingChoice).toBeNull();
      expect(loop.state.stack.length).toBe(0);
      expect(loop.state.zones.hands.p1.length).toBe(handBeforeResolve + 3);
      expect(loop.state.zones.libraries.p1.length).toBe(libBeforeResolve - 3);
    });

    it('purges orphaned Ivy permanent-spell copy token from state.cards when bounced off the stack by Reprieve', () => {
      const ivy = makeCard({
        name: 'Ivy, Gleeful Spellthief',
        manaCost: '{G}{U}',
        cmc: 2,
        typeLine: 'Legendary Creature — Faerie Wizard',
        oracleText:
          'Flying\nWhenever a player casts a spell that targets only a single creature other than Ivy, Gleeful Spellthief, you may copy that spell. The copy targets Ivy.',
        colors: ['G', 'U'],
        keywords: ['Flying'],
        power: '2',
        toughness: '1',
      });
      const rancor = makeCard({
        name: 'Rancor',
        manaCost: '{G}',
        cmc: 1,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.',
        colors: ['G'],
      });
      const reprieve = makeCard({
        name: 'Reprieve',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Instant',
        oracleText: "Return target spell to its owner's hand.\nDraw a card.",
        colors: ['W'],
      });

      let state = makePod([ivy, rancor, reprieve]);
      const ivyId = findCard(state, 'p1', 'Ivy, Gleeful Spellthief');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const rancorId = findCard(state, 'p1', 'Rancor');
      const repId = findCard(state, 'p1', 'Reprieve');

      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ivyId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: rancorId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: repId, toZone: 'hand' });
      state.players[0].manaPool.G = 2;
      state.players[0].manaPool.W = 2;

      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: rancorId,
        targets: [{ type: 'card', instanceId: bearId }],
      });
      // Resolve Ivy's trigger -> creates token Rancor copy on stack
      state = passAllPriority(state);
      const ivyCopyItem = state.stack[state.stack.length - 1];
      const tokenCopySourceId = ivyCopyItem.sourceInstanceId;
      expect(state.cards[tokenCopySourceId]).toBeDefined();
      expect(state.cards[tokenCopySourceId].zone).toBe('stack');

      // Cast Reprieve targeting Ivy's token Rancor copy and resolve -> SBA MUST purge orphaned token from state.cards!
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: repId,
        targets: [{ type: 'stack', stackItemId: ivyCopyItem.id }],
      });
      state = passAllPriority(state); // resolves Reprieve + runs SBA
      expect(state.cards[tokenCopySourceId]).toBeUndefined();
    });

    it('enforces Aura cast-time subtype parity for Chained to the Rocks and Layer 4 Yavimaya + Utopia Sprawl', () => {
      const chained = makeCard({
        name: 'Chained to the Rocks',
        manaCost: '{W}',
        cmc: 1,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant Mountain you control',
        colors: ['W'],
      });
      const utopiaSprawl = makeCard({
        name: 'Utopia Sprawl',
        manaCost: '{G}',
        cmc: 1,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant Forest',
        colors: ['G'],
      });
      const yavimaya = makeCard({
        name: 'Yavimaya, Cradle of Growth',
        typeLine: 'Legendary Land',
        oracleText: 'Each land is a Forest in addition to its other land types.',
      });

      let state = makePod([chained, utopiaSprawl, yavimaya]);
      const chainedId = findCard(state, 'p1', 'Chained to the Rocks');
      const sprawlId = findCard(state, 'p1', 'Utopia Sprawl');
      const yavId = findCard(state, 'p1', 'Yavimaya, Cradle of Growth');
      const ownPlains = findCard(state, 'p1', 'Plains');
      const ownMountain = findCard(state, 'p1', 'Mountain');
      const oppMountain = findCard(state, 'p2', 'Mountain');

      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: chainedId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sprawlId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ownPlains, toZone: 'battlefield' });
      moveCardToZone(state, oppMountain, 'battlefield', { toOwnerId: 'p2' });
      state.players[0].manaPool.W = 2;
      state.players[0].manaPool.G = 2;

      // Own Plains & opponent Mountain are BOTH illegal for "Enchant Mountain you control"!
      expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(chainedId);
      expect(
        applyAction(state, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: chainedId,
          targets: [{ type: 'card', instanceId: ownPlains }],
        }).ok
      ).toBe(false);
      expect(
        applyAction(state, {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: chainedId,
          targets: [{ type: 'card', instanceId: oppMountain }],
        }).ok
      ).toBe(false);

      // Put own Mountain on board -> Chained to the Rocks casts & attaches cleanly!
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: ownMountain, toZone: 'battlefield' });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(chainedId);
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: chainedId,
        targets: [{ type: 'card', instanceId: ownMountain }],
      });
      state = resolveAllStack(state);
      expect(state.cards[chainedId].attachedTo).toBe(ownMountain);

      // Utopia Sprawl without Forest -> not castable; add Yavimaya -> Plains becomes Forest in Layer 4 -> casts & attaches!
      expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(sprawlId);
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: yavId, toZone: 'battlefield' });
      expect(getLegalActions(state, 'p1').castableSpellIds).toContain(sprawlId);
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: sprawlId,
        targets: [{ type: 'card', instanceId: ownPlains }],
      });
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(sprawlId);
      expect(state.cards[sprawlId].attachedTo).toBe(ownPlains);
    });

    it('Glasspool Mimic copies a face-down creature as a 2/2 with no keywords (CR 708.2a) and clears stale clone tags across zone changes (CR 400.7)', () => {
      const glasspool = makeCard({
        name: 'Glasspool Mimic // Glasspool Shore',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Creature — Shapeshifter Rogue // Land',
        oracleText:
          "You may have Glasspool Mimic enter as a copy of a creature you control, except it's a Shapeshifter Rogue in addition to its other types.",
        colors: ['U'],
        power: '0',
        toughness: '0',
      });
      let state = makePod([glasspool]);
      const mimicId = findCard(state, 'p1', 'Glasspool Mimic // Glasspool Shore');
      const angelId = findCard(state, 'p1', 'Serra Angel');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');

      // Cast #1: copy face-up Serra Angel (4/4 Flying, Vigilance)
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: mimicId, toZone: 'hand' });
      state.players[0].manaPool.U = 9;
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mimicId });
      state = resolveAllStack(state);
      expect(getEffectivePowerToughness(state, mimicId)!.power).toBe(4);
      expect(getEffectiveKeywords(state, mimicId).map((k) => k.toLowerCase())).toContain('flying');

      // Bounce Glasspool Mimic back to hand -> CR 400.7 clears ALL clone copy tags!
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: mimicId, toZone: 'hand' });
      expect(state.cards[mimicId].notes ?? '').not.toContain('sakashima_copy_kws');

      // Cast #2: flip Serra Angel face-down -> Glasspool Mimic MUST enter as 2/2 with NO Flying/Vigilance!
      state.cards[angelId].faceDown = true;
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mimicId });
      state = resolveAllStack(state);
      expect(state.zones.battlefield).toContain(mimicId);
      const pt = getEffectivePowerToughness(state, mimicId)!;
      expect(pt.power).toBe(2);
      expect(pt.toughness).toBe(2);
      const fdKws = getEffectiveKeywords(state, mimicId).map((k) => k.toLowerCase());
      expect(fdKws).not.toContain('flying');
      expect(fdKws).not.toContain('vigilance');

      // Cast #3: bounce again and copy vanilla Grizzly Bears (0 keywords) -> zero stale Flying/Vigilance!
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: mimicId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'exile' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mimicId });
      state = resolveAllStack(state);
      expect(getEffectivePowerToughness(state, mimicId)!.power).toBe(2);
      expect(getEffectiveKeywords(state, mimicId).map((k) => k.toLowerCase())).not.toContain('flying');
    });

    it('Curse of Opulence triggers ONLY when the enchanted player is attacked (not other opponents)', () => {
      const curse = makeCard({
        name: 'Curse of Opulence',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Enchantment — Aura Curse',
        oracleText:
          'Enchant player\nWhenever enchanted player is attacked, create a Gold token. Each opponent attacking that player does the same.',
        colors: ['R'],
      });
      let state = makePod([curse], [], { fourPlayers: true });
      const curseId = findCard(state, 'p1', 'Curse of Opulence');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: curseId, toZone: 'hand' });
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      state.cards[bearId].summoningSick = false;
      state.players[0].manaPool.R = 1;

      // Cast Curse of Opulence targeting p2
      state = mustApply(state, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: curseId,
        targets: [{ type: 'player', playerId: 'p2' }],
      });
      state = resolveAllStack(state);
      expect(state.cards[curseId].attachedTo).toBe('p2');

      // Attack UNENCHANTED opponent p3 -> 0 Gold tokens!
      state.combat.active = true;
      state.combat.attackers = [{ attackerId: bearId, defendingPlayerId: 'p3', blocked: false, blockerIds: [] }];
      fireTriggers(state, 'attacks', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(0);

      // Attack ENCHANTED opponent p2 -> Curse of Opulence triggers & creates Gold token!
      state.combat.attackers = [{ attackerId: bearId, defendingPlayerId: 'p2', blocked: false, blockerIds: [] }];
      fireTriggers(state, 'attacks', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
      expect(state.stack.length).toBe(1);
      expect(state.stack[0].cardName).toBe('Curse of Opulence');
      resolveTopOfStack(state);
      const golds = state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Gold');
      expect(golds.length).toBe(1);
    });

    it('Over the Edge blocks empty-board casting, exposes Mode 2 with own creature, prompts target, and explores twice', () => {
      const overTheEdge = makeCard({
        name: 'Over the Edge',
        manaCost: '{1}{G}',
        cmc: 2,
        typeLine: 'Sorcery',
        oracleText:
          'Choose one —\n• Destroy target artifact or enchantment.\n• Target creature you control explores twice.',
        colors: ['G'],
      });
      let state = makePod([overTheEdge]);
      const oteId = findCard(state, 'p1', 'Over the Edge');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: oteId, toZone: 'hand' });
      state.players[0].manaPool.G = 2;

      // Completely empty board (0 artifacts, 0 enchantments, 0 creatures): MUST NOT be castable!
      expect(getLegalActions(state, 'p1').castableSpellIds).not.toContain(oteId);
      expect(applyAction(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oteId }).ok).toBe(false);

      // Put own Bear on board -> ONLY Mode 2 (`mode_1`) is exposed, prompts for own-creature target, and explores twice!
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: bearId, toZone: 'battlefield' });
      // Seed top 2 library cards as nonland Grizzly Bears so both explores add +1/+1 counters deterministically!
      const topBears = Object.keys(state.cards)
        .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].zone === 'library' && state.cards[id].card.name === 'Grizzly Bears')
        .slice(0, 2);
      state.zones.libraries.p1 = [
        ...topBears,
        ...state.zones.libraries.p1.filter((id) => !topBears.includes(id)),
      ];

      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: oteId });
      expect(state.pendingChoice?.kind).toBe('modal');
      expect(state.pendingChoice!.options.map((o) => o.id)).toEqual(['mode_1']);

      state = mustApply(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice!.id,
        selectedIds: ['mode_1'],
      });
      expect(state.pendingChoice?.kind).toBe('targeting');
      expect(state.pendingChoice!.options.map((o) => o.instanceId)).toEqual([bearId]);

      state = mustApply(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice!.id,
        selectedIds: [state.pendingChoice!.options[0].id],
      });
      state = resolveAllStack(state);
      // Explored twice on nonlands -> Bear received +2 +1/+1 counters!
      expect(state.cards[bearId].counters['+1/+1']).toBe(2);
    });
  });
});
