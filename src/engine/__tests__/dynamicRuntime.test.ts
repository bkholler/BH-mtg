import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { CardData, GameState, StackItem, TargetRef } from '@/types';
import { SAMPLE_CARDS_BY_NAME } from '@/data';
import { createGame } from '../reducer';
import { drawCardsForPlayer, fireTriggers } from '../effects';
import { executeExtendedScriptedHandler } from '../runtimeHandlers';
import { compileCard } from '../compiler';
import { evaluateCardCharacteristics } from '../layers';
import { getInternalTagValue, moveCardToZone } from '../sba';
import { isPhasedOut } from '../replacements';
import {
  evaluateDynamicCondition,
  evaluateDynamicCostReduction,
  evaluateDynamicMetric,
  evaluateDynamicStaticKeywords,
  evaluateDynamicStaticPTBonus,
  executeDynamicScriptedHandler,
  getInitiativePlayerId,
  getPlayerDungeonRoom,
  getPlayerDungeonsCompleted,
  getPlayerEmblems,
  getPlayerEnergy,
  getPlayerExperience,
  getPlayerRingLevel,
  getRequiredTargetForDynamicScriptId,
  type DynamicRuntimeCallbacks,
} from '../dynamicRuntime';
import { advanceToStep, CARDS, keepAllHands, makeCard, makeSimpleDeck } from './testHelpers';

const CB: DynamicRuntimeCallbacks = {
  drawCards: drawCardsForPlayer,
  fireTrigger: (st, cond, ctx, evs) => fireTriggers(st, cond, ctx, evs),
};

function setupGame(p1Extras: CardData[] = [], p2Extras: CardData[] = []): GameState {
  const p1Deck = makeSimpleDeck('P1', CARDS.aesi, [
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.mountain, quantity: 4 },
    { card: CARDS.swamp, quantity: 4 },
    { card: CARDS.plains, quantity: 4 },
    { card: CARDS.solRing, quantity: 2 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    ...p1Extras.map((c) => ({ card: c, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.mountain, quantity: 8 },
    { card: CARDS.serraAngel, quantity: 4 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    ...p2Extras.map((c) => ({ card: c, quantity: 1 })),
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: 404,
  });
  state = keepAllHands(state);
  return advanceToStep(state, 'precombat_main', 1);
}

function findCardId(state: GameState, ownerId: string, name: string): string {
  const found = Object.keys(state.cards).find(
    (id) => state.cards[id].ownerId === ownerId && state.cards[id].card.name === name
  );
  if (!found) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return found;
}

function makeStackItem(
  state: GameState,
  overrides: Partial<StackItem> = {}
): StackItem {
  const defaultSource = state.players[0].commanders[0] ?? Object.keys(state.cards)[0];
  return {
    id: `stk_test_${state.actionSequence}_${state.stack.length}`,
    kind: 'spell',
    sourceInstanceId: defaultSource,
    controllerId: 'p1',
    cardName: 'Test Spell',
    targets: [],
    automationTier: 'scripted',
    createdAtTurn: state.turnNumber,
    ...overrides,
  };
}

function runHandler(
  state: GameState,
  scriptId: string,
  overrides: Partial<StackItem> = {}
): { handled: boolean; events: string[] } {
  const events: string[] = [];
  const item = makeStackItem(state, overrides);
  const handled = executeDynamicScriptedHandler(state, scriptId, item, events, CB);
  return { handled, events };
}

function assertCardConservation(state: GameState, originalNonTokenIds: readonly string[]): void {
  const seen = new Map<string, string>();
  const record = (id: string, zone: string) => {
    expect(seen.has(id), `Duplicate card ${id} in ${zone} and ${seen.get(id)}`).toBe(false);
    seen.set(id, zone);
  };
  for (const [pid, arr] of Object.entries(state.zones.libraries)) arr.forEach((id) => record(id, `lib:${pid}`));
  for (const [pid, arr] of Object.entries(state.zones.hands)) arr.forEach((id) => record(id, `hand:${pid}`));
  for (const [pid, arr] of Object.entries(state.zones.graveyards)) arr.forEach((id) => record(id, `gy:${pid}`));
  for (const [pid, arr] of Object.entries(state.zones.command)) arr.forEach((id) => record(id, `cmd:${pid}`));
  state.zones.battlefield.forEach((id) => record(id, 'battlefield'));
  state.zones.exile.forEach((id) => record(id, 'exile'));
  for (const s of state.stack) {
    if (s.kind === 'spell' && state.cards[s.sourceInstanceId]) {
      record(s.sourceInstanceId, 'stack');
    }
  }
  for (const id of originalNonTokenIds) {
    expect(seen.has(id), `Card ${id} vanished from all zones!`).toBe(true);
  }
}

describe('Universal Dynamic Runtime Executor (dynamicRuntime.ts)', () => {
  describe('New v4 Mechanics (Discover, Venture/Initiative, Ring Tempts, Manifest Dread, Transform DFC)', () => {
    it('executes Discover N (v4:discover:N): exiles lands/high-MV, casts hit free or puts counterspell in hand, bottoms rest with strict conservation', () => {
      const expensiveSpell = makeCard({
        name: 'Apex Altisaur',
        manaCost: '{7}{G}{G}',
        cmc: 9,
        typeLine: 'Creature — Dinosaur',
        power: '10',
        toughness: '10',
      });
      const hitSpell = makeCard({
        name: 'Rampant Dino',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Creature — Dinosaur',
        power: '3',
        toughness: '3',
      });
      const counterHit = makeCard({
        name: 'Cancel Test',
        manaCost: '{1}{U}{U}',
        cmc: 3,
        typeLine: 'Instant',
        oracleText: 'Counter target spell.',
        colors: ['U'],
      });
      const state = setupGame([expensiveSpell, hitSpell, counterHit]);
      const origIds = Object.keys(state.cards);

      const landId = findCardId(state, 'p1', 'Forest');
      const expId = findCardId(state, 'p1', 'Apex Altisaur');
      const hitId = findCardId(state, 'p1', 'Rampant Dino');
      const ctrId = findCardId(state, 'p1', 'Cancel Test');

      // Stack top of library: Forest -> Apex Altisaur (MV 9) -> Rampant Dino (MV 3)
      moveCardToZone(state, hitId, 'library', { position: 'top' });
      moveCardToZone(state, expId, 'library', { position: 'top' });
      moveCardToZone(state, landId, 'library', { position: 'top' });

      const res = runHandler(state, 'v4:discover:4', { cardName: 'Pantlaza, Sun-Favored' });
      expect(res.handled).toBe(true);
      expect(state.stack.some((s) => s.sourceInstanceId === hitId)).toBe(true);
      expect(state.cards[hitId].zone).toBe('stack');
      // Skipped cards moved to bottom of library (not left in exile)
      const lib = state.zones.libraries['p1'];
      expect(lib.slice(-2)).toContain(landId);
      expect(lib.slice(-2)).toContain(expId);
      assertCardConservation(state, origIds);

      // Clear stack & test discovering a counterspell onto empty stack -> goes to hand per CR 701.55a
      state.stack = [];
      moveCardToZone(state, hitId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, ctrId, 'library', { position: 'top' });
      const res2 = runHandler(state, 'v4:discover:3');
      expect(res2.handled).toBe(true);
      expect(state.cards[ctrId].zone).toBe('hand');
      assertCardConservation(state, origIds);
    });

    it('executes Venture into the Dungeon (v4:venture:dungeon) through all 4 rooms with real payoffs & completion tracking', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });

      // Room 1: Cave Entrance -> Scry 1
      expect(runHandler(state, 'v4:venture:dungeon').handled).toBe(true);
      expect(getPlayerDungeonRoom(state, 'p1')).toBe(1);
      expect(state.pendingChoice?.kind).toBe('scry');
      state.pendingChoice = null;

      // Room 2: Mine Tunnels -> Treasure + 1/1 Goblin
      const bfBefore2 = state.zones.battlefield.length;
      expect(runHandler(state, 'v4:venture:dungeon').handled).toBe(true);
      expect(getPlayerDungeonRoom(state, 'p1')).toBe(2);
      expect(state.zones.battlefield.length).toBe(bfBefore2 + 2);
      const tokenNames = state.zones.battlefield.map((id) => state.cards[id].card.name);
      expect(tokenNames).toContain('Treasure');
      expect(tokenNames).toContain('Goblin');

      // Room 3: Dark Pool -> Drain 1 + +1/+1 counter on own creature
      const p1LifeBefore = state.players[0].life;
      const p2LifeBefore = state.players[1].life;
      expect(runHandler(state, 'v4:venture:dungeon').handled).toBe(true);
      expect(getPlayerDungeonRoom(state, 'p1')).toBe(3);
      expect(state.players[0].life).toBe(p1LifeBefore + 1);
      expect(state.players[1].life).toBe(p2LifeBefore - 1);
      expect(state.cards[bearId].counters['+1/+1']).toBe(1);

      // Room 4: Temple of Dumathoin -> Draw 1 + complete dungeon
      const handBefore = state.zones.hands['p1'].length;
      expect(runHandler(state, 'v4:venture:dungeon').handled).toBe(true);
      expect(getPlayerDungeonRoom(state, 'p1')).toBe(4);
      expect(state.zones.hands['p1'].length).toBe(handBefore + 1);
      expect(getPlayerDungeonsCompleted(state, 'p1')).toBe(1);
      expect(evaluateDynamicCondition(state, 'p1', 'completed_dungeon')).toBe(true);
    });

    it('executes Take the Initiative (v4:venture:initiative) through Undercity rooms and tracks initiative holder', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });

      // Room 1: Secret Entrance -> basic land to hand + Initiative holder = p1
      const handBefore = state.zones.hands['p1'].length;
      expect(runHandler(state, 'v4:venture:initiative').handled).toBe(true);
      expect(getInitiativePlayerId(state)).toBe('p1');
      expect(evaluateDynamicCondition(state, 'p1', 'initiative')).toBe(true);
      expect(state.zones.hands['p1'].length).toBe(handBefore + 1);

      // Room 2: Forge -> +2/+2 counters on bear
      expect(runHandler(state, 'v4:venture:initiative').handled).toBe(true);
      expect(state.cards[bearId].counters['+1/+1']).toBe(2);

      // Room 3: Trap! -> Opponent loses 5 life
      const oppLife = state.players[1].life;
      expect(runHandler(state, 'v4:venture:initiative').handled).toBe(true);
      expect(state.players[1].life).toBe(oppLife - 5);

      // Transfer initiative to p2
      expect(runHandler(state, 'v4:venture:initiative', { controllerId: 'p2' }).handled).toBe(true);
      expect(getInitiativePlayerId(state)).toBe('p2');
      expect(evaluateDynamicCondition(state, 'p1', 'initiative')).toBe(false);
    });

    it('executes The Ring Tempts You (v4:ring_tempts) advancing levels 1-4, marking Ring-bearer, looting at >=2, draining 3 at 4', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });

      // Level 1: chooses Ring-bearer
      expect(runHandler(state, 'v4:ring_tempts').handled).toBe(true);
      expect(getPlayerRingLevel(state, 'p1')).toBe(1);
      expect(getInternalTagValue(state.cards[bearId], 'ring_bearer')).toBe('1');

      // Level 2: loots (draw 1, discard 1 -> graveyard grows by 1)
      const gyBefore = state.zones.graveyards['p1'].length;
      expect(runHandler(state, 'v4:ring_tempts').handled).toBe(true);
      expect(getPlayerRingLevel(state, 'p1')).toBe(2);
      expect(state.zones.graveyards['p1'].length).toBe(gyBefore + 1);

      // Level 3
      expect(runHandler(state, 'v4:ring_tempts').handled).toBe(true);
      expect(getPlayerRingLevel(state, 'p1')).toBe(3);

      // Level 4: opponents lose 3 life!
      const oppLifeBefore = state.players[1].life;
      expect(runHandler(state, 'v4:ring_tempts').handled).toBe(true);
      expect(getPlayerRingLevel(state, 'p1')).toBe(4);
      expect(state.players[1].life).toBe(oppLifeBefore - 3);
    });

    it('executes Manifest Dread (v4:manifest_dread): manifests 1 face-down 2/2 onto battlefield, puts other into graveyard', () => {
      const state = setupGame();
      const origIds = Object.keys(state.cards);
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      const islandId = findCardId(state, 'p1', 'Island');

      moveCardToZone(state, islandId, 'library', { position: 'top' });
      moveCardToZone(state, bearId, 'library', { position: 'top' });

      const res = runHandler(state, 'v4:manifest_dread');
      expect(res.handled).toBe(true);
      expect(state.cards[bearId].zone).toBe('battlefield');
      expect(state.cards[bearId].faceDown).toBe(true);
      expect(state.cards[islandId].zone).toBe('graveyard');
      const chars = evaluateCardCharacteristics(state, bearId);
      expect(chars?.power).toBe(2);
      expect(chars?.toughness).toBe(2);
      assertCardConservation(state, origIds);
    });

    it('executes Transform DFC (v4:transform_self): cleanly toggles activeFaceIndex 0 <-> 1 and updates layer characteristics', () => {
      const dfc: CardData = {
        ...makeCard({
          name: 'Delver of Secrets // Insectile Aberration',
          typeLine: 'Creature — Human Wizard // Creature — Human Insect',
          power: '1',
          toughness: '1',
          layout: 'transform',
        }),
        cardFaces: [
          {
            name: 'Delver of Secrets',
            manaCost: '{U}',
            typeLine: 'Creature — Human Wizard',
            oracleText: 'At the beginning of your upkeep, look at the top card of your library.',
            colors: ['U'],
            power: '1',
            toughness: '1',
          },
          {
            name: 'Insectile Aberration',
            typeLine: 'Creature — Human Insect',
            oracleText: 'Flying',
            colors: ['U'],
            power: '3',
            toughness: '2',
          },
        ],
      };
      const state = setupGame([dfc]);
      const dfcId = findCardId(state, 'p1', dfc.name);
      moveCardToZone(state, dfcId, 'battlefield', { toOwnerId: 'p1' });

      expect(runHandler(state, 'v4:transform_self', { sourceInstanceId: dfcId }).handled).toBe(true);
      expect(state.cards[dfcId].activeFaceIndex).toBe(1);
      const backChars = evaluateCardCharacteristics(state, dfcId);
      expect(backChars?.power).toBe(3);
      expect(backChars?.toughness).toBe(2);

      // Toggle back to front face
      expect(runHandler(state, 'v4:transform_self', { sourceInstanceId: dfcId }).handled).toBe(true);
      expect(state.cards[dfcId].activeFaceIndex).toBe(0);
      const frontChars = evaluateCardCharacteristics(state, dfcId);
      expect(frontChars?.power).toBe(1);
      expect(frontChars?.toughness).toBe(1);
    });

    it('tracks Energy, Experience, Emblems, and Move Counters cleanly without polluting card.counters', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      const aesiId = state.players[0].commanders[0];
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, aesiId, 'battlefield', { toOwnerId: 'p1' });

      expect(runHandler(state, 'v4:energy:+4').handled).toBe(true);
      expect(getPlayerEnergy(state, 'p1')).toBe(4);
      expect(runHandler(state, 'v4:energy:-2').handled).toBe(true);
      expect(getPlayerEnergy(state, 'p1')).toBe(2);
      expect(evaluateDynamicCondition(state, 'p1', 'energy_gte_2')).toBe(true);

      expect(runHandler(state, 'v4:experience:+3').handled).toBe(true);
      expect(getPlayerExperience(state, 'p1')).toBe(3);
      expect(evaluateDynamicCondition(state, 'p1', 'exp_gte_3')).toBe(true);

      // Internal tags MUST NOT appear in card.counters (proliferate safety!)
      expect(Object.keys(state.cards[aesiId].counters)).toEqual([]);

      // Emblem applies ongoing P/T & keyword buff
      expect(runHandler(state, 'v4:emblem:anthem_+2_+2_indestructible').handled).toBe(true);
      expect(getPlayerEmblems(state, 'p1')).toContain('anthem_+2_+2_indestructible');
      expect(evaluateDynamicStaticPTBonus(state, bearId)).toEqual({ power: 2, toughness: 2 });
      expect(evaluateDynamicStaticKeywords(state, bearId)).toContain('Indestructible');

      // Move counters from Aesi to Grizzly Bears
      state.cards[aesiId].counters['+1/+1'] = 3;
      expect(
        runHandler(state, 'v4:move_counters:+1/+1:2', {
          sourceInstanceId: aesiId,
          targets: [{ type: 'card', instanceId: bearId }],
        }).handled
      ).toBe(true);
      expect(state.cards[aesiId].counters['+1/+1']).toBe(1);
      expect(state.cards[bearId].counters['+1/+1']).toBe(2);
    });

    it('creates Token Copies (nonlegendary + haste + tapped) and Spell Copies (preserving card conservation)', () => {
      const state = setupGame();
      const origIds = Object.keys(state.cards);
      const aesiId = state.players[0].commanders[0];
      moveCardToZone(state, aesiId, 'battlefield', { toOwnerId: 'p1' });

      expect(
        runHandler(state, 'v4:token_copy:target_creature:nonlegendary:haste:tapped', {
          targets: [{ type: 'card', instanceId: aesiId }],
        }).handled
      ).toBe(true);
      const copyTok = Object.values(state.cards).find((c) => c.isToken && c.card.name === CARDS.aesi.name);
      expect(copyTok).toBeDefined();
      expect(copyTok!.card.typeLine.toLowerCase()).not.toContain('legendary');
      expect(copyTok!.tapped).toBe(true);
      expect(copyTok!.card.keywords).toContain('Haste');

      // Spell copy on stack
      const origSpellItem: StackItem = {
        id: 'stk_orig_bolt',
        kind: 'spell',
        sourceInstanceId: 'fake_phys_bolt',
        controllerId: 'p1',
        cardName: 'Lightning Bolt',
        card: makeCard({ name: 'Lightning Bolt', typeLine: 'Instant', oracleText: 'Lightning Bolt deals 3 damage to any target.' }),
        targets: [{ type: 'player', playerId: 'p2' }],
        automationTier: 'compiled',
        createdAtTurn: 1,
      };
      state.stack.push(origSpellItem);
      expect(runHandler(state, 'v4:spell_copy:top_spell:2').handled).toBe(true);
      expect(state.stack.length).toBe(3);
      expect(state.stack[2].cardName).toBe('Lightning Bolt');
      expect(state.stack[2].sourceInstanceId).not.toBe('fake_phys_bolt');
      assertCardConservation(state, origIds);

      // `own_creature` token copy honors explicit target AND excludes sourceInstanceId when untargeted
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      // Explicit target = bearId (not aesiId which entered first)
      expect(
        runHandler(state, 'v4:token_copy:own_creature:nonlegendary', {
          sourceInstanceId: aesiId,
          targets: [{ type: 'card', instanceId: bearId }],
        }).handled
      ).toBe(true);
      const bearCopies1 = Object.values(state.cards).filter((c) => c.isToken && c.card.name === 'Grizzly Bears');
      expect(bearCopies1.length).toBe(1);

      // Untargeted attack trigger on aesiId copies another nontoken creature (Grizzly Bears), NOT itself!
      expect(
        runHandler(state, 'v4:token_copy:own_creature:tapped', {
          sourceInstanceId: aesiId,
          targets: [],
        }).handled
      ).toBe(true);
      const bearCopies2 = Object.values(state.cards).filter((c) => c.isToken && c.card.name === 'Grizzly Bears');
      expect(bearCopies2.length).toBe(2);

      // Compound sacrifice types (`creature_or_planeswalker`, `artifact_or_enchantment`)
      const oppAngel = findCardId(state, 'p2', 'Serra Angel');
      moveCardToZone(state, oppAngel, 'battlefield', { toOwnerId: 'p2' });
      expect(runHandler(state, 'sacrifice:each_opponent:creature_or_planeswalker:1').handled).toBe(true);
      expect(state.cards[oppAngel].zone).toBe('graveyard');
    });
  });

  describe('Continuous Static Evaluators (Tribal Anthems, Scaling P/T, Keywords, Cost Reduction)', () => {
    it('evaluates tribal lords, opponent debuffs, Blackblade Reforged, and star/star dynamic scaling P/T', () => {
      const elfLord = makeCard({
        name: 'Elvish Archdruid',
        typeLine: 'Creature — Elf Druid',
        oracleText: 'Other Elf creatures you control get +1/+1.',
        power: '2',
        toughness: '2',
        colors: ['G'],
      });
      const llanowar = makeCard({
        name: 'Llanowar Elves',
        typeLine: 'Creature — Elf Druid',
        power: '1',
        toughness: '1',
        colors: ['G'],
      });
      const changeling = makeCard({
        name: 'Universal Automaton',
        typeLine: 'Artifact Creature — Shapeshifter',
        oracleText: 'Changeling',
        keywords: ['Changeling'],
        power: '1',
        toughness: '1',
      });
      const oppDebuff = makeCard({
        name: 'Curse of Death',
        typeLine: 'Enchantment',
        oracleText: 'Creatures your opponents control get -1/-1.',
        colors: ['B'],
      });
      const blackblade = makeCard({
        name: 'Blackblade Reforged',
        typeLine: 'Legendary Artifact — Equipment',
        oracleText: 'Equipped creature gets +1/+1 for each land you control.\nEquip legendary creature {3}',
      });
      const starArtifacts = makeCard({
        name: 'Master of Artifacts',
        typeLine: 'Artifact Creature — Construct',
        oracleText: "Master of Artifacts's power and toughness are each equal to the number of artifacts you control.",
        power: '*',
        toughness: '*',
      });
      const starElves = makeCard({
        name: 'Elvish Champion Star',
        typeLine: 'Creature — Elf',
        oracleText: "Elvish Champion Star's power and toughness are each equal to the number of Elves you control.",
        power: '*',
        toughness: '*',
      });

      const state = setupGame([elfLord, llanowar, changeling, blackblade, starArtifacts, starElves], [oppDebuff]);
      const lordId = findCardId(state, 'p1', 'Elvish Archdruid');
      const elfId = findCardId(state, 'p1', 'Llanowar Elves');
      const chgId = findCardId(state, 'p1', 'Universal Automaton');
      const bbId = findCardId(state, 'p1', 'Blackblade Reforged');
      const starArtId = findCardId(state, 'p1', 'Master of Artifacts');
      const starElfId = findCardId(state, 'p1', 'Elvish Champion Star');
      const debuffId = findCardId(state, 'p2', 'Curse of Death');
      const solId = findCardId(state, 'p1', 'Sol Ring');
      const landIds = Object.keys(state.cards)
        .filter((id) => state.cards[id].ownerId === 'p1' && state.cards[id].card.name === 'Forest')
        .slice(0, 3);

      for (const id of [lordId, elfId, chgId, bbId, starArtId, starElfId, solId, ...landIds]) {
        moveCardToZone(state, id, 'battlefield', { toOwnerId: 'p1' });
      }
      moveCardToZone(state, debuffId, 'battlefield', { toOwnerId: 'p2' });
      state.cards[bbId].attachedTo = elfId;

      // Llanowar Elves gets: +1/+1 (Elvish Archdruid) +3/+3 (Blackblade x3 lands) -1/-1 (opp debuff) = +3/+3!
      expect(evaluateDynamicStaticPTBonus(state, elfId)).toEqual({ power: 3, toughness: 3 });

      // Elvish Archdruid does NOT buff itself ("Other Elf"), only gets -1/-1 from opp debuff
      expect(evaluateDynamicStaticPTBonus(state, lordId)).toEqual({ power: -1, toughness: -1 });

      // Changeling counts as Elf -> +1/+1 from Archdruid, -1/-1 from opp debuff = 0/0
      expect(evaluateDynamicStaticPTBonus(state, chgId)).toEqual({ power: 0, toughness: 0 });

      // Master of Artifacts (*/* = artifacts you control: Automaton + Blackblade + Master + Sol Ring = 4), minus 1 from opp debuff = +3/+3
      expect(evaluateDynamicStaticPTBonus(state, starArtId)).toEqual({ power: 3, toughness: 3 });
      // With skipLayerHandledCdas: true -> skips the 4 artifact CDA (handled by layers.ts), only returns -1/-1 debuff
      expect(evaluateDynamicStaticPTBonus(state, starArtId, { skipLayerHandledCdas: true })).toEqual({
        power: -1,
        toughness: -1,
      });

      // Elvish Champion Star (*/* = Elves: Archdruid + Llanowar + Changeling + Self = 4), +1/+1 Archdruid, -1/-1 opp debuff = +4/+4
      expect(evaluateDynamicStaticPTBonus(state, starElfId)).toEqual({ power: 4, toughness: 4 });
    });

    it('evaluates tribal/token/attacking/legendary/counter/graveyard static keyword anthems', () => {
      const tokenAnthem = makeCard({
        name: 'Intangible Virtue Test',
        typeLine: 'Enchantment',
        oracleText: 'Creature tokens you control have vigilance.',
      });
      const counterAnthem = makeCard({
        name: 'Tuskguard Test',
        typeLine: 'Creature — Human Warrior',
        oracleText: 'Creatures you control with a +1/+1 counter on them have trample.',
        power: '2',
        toughness: '3',
      });
      const attackAnthem = makeCard({
        name: 'First Strike Aura',
        typeLine: 'Enchantment',
        oracleText: 'Attacking creatures you control have first strike.',
      });
      const anger = makeCard({
        name: 'Anger',
        typeLine: 'Creature — Incarnation',
        oracleText: 'Haste.\nAs long as Anger is in your graveyard and you control a Mountain, creatures you control have haste.',
        power: '2',
        toughness: '2',
      });

      const state = setupGame([tokenAnthem, counterAnthem, attackAnthem, anger]);
      const tokAnthId = findCardId(state, 'p1', 'Intangible Virtue Test');
      const cntAnthId = findCardId(state, 'p1', 'Tuskguard Test');
      const atkAnthId = findCardId(state, 'p1', 'First Strike Aura');
      const angerId = findCardId(state, 'p1', 'Anger');
      const mountainId = findCardId(state, 'p1', 'Mountain');

      for (const id of [tokAnthId, cntAnthId, atkAnthId, mountainId]) {
        moveCardToZone(state, id, 'battlefield', { toOwnerId: 'p1' });
      }
      moveCardToZone(state, angerId, 'graveyard');

      // Create a 1/1 Soldier token with a +1/+1 counter & a deathtouch keyword counter, and mark it attacking
      runHandler(state, 'v4:tokens:Soldier:1/1:W:1');
      const tok = Object.values(state.cards).find((c) => c.isToken && c.card.name === 'Soldier')!;
      tok.counters['+1/+1'] = 1;
      tok.counters['deathtouch'] = 1;
      state.combat.attackers.push({ attackerId: tok.instanceId, defendingPlayerId: 'p2', blockerIds: [], blocked: false });

      const kws = evaluateDynamicStaticKeywords(state, tok.instanceId);
      expect(kws).toContain('Vigilance');
      expect(kws).toContain('Trample');
      expect(kws).toContain('First strike');
      expect(kws).toContain('Deathtouch');
      expect(kws).toContain('Haste');
    });

    it('evaluates generic battlefield, Eminence command-zone, counter-scaled, and Undaunted cost reductions', () => {
      const urDragon = makeCard({
        name: 'The Ur-Dragon',
        typeLine: 'Legendary Creature — Dragon Avatar',
        oracleText: 'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.',
        power: '10',
        toughness: '10',
      });
      const dragonSpell = makeCard({
        name: 'Shivan Dragon',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        typeLine: 'Creature — Dragon',
        power: '5',
        toughness: '5',
        colors: ['R'],
      });
      const animar = makeCard({
        name: 'Animar, Soul of Elements',
        typeLine: 'Legendary Creature — Elemental',
        oracleText: 'Creature spells you cast cost {1} less to cast for each +1/+1 counter on Animar.',
        power: '1',
        toughness: '1',
      });
      const mizzix = makeCard({
        name: 'Mizzix of the Izmagnus',
        typeLine: 'Legendary Creature — Goblin Wizard',
        oracleText: 'Instant and sorcery spells you cast cost {1} less to cast for each experience counter you have.',
        power: '2',
        toughness: '2',
      });
      const undauntedSpell = makeCard({
        name: 'Coastal Breach',
        manaCost: '{6}{U}',
        cmc: 7,
        typeLine: 'Sorcery',
        oracleText: 'Undaunted\nReturn all nonland permanents to their owners\' hands.',
        keywords: ['Undaunted'],
        colors: ['U'],
      });
      const monument = makeCard({
        name: 'Hazoret\'s Monument',
        typeLine: 'Legendary Artifact',
        oracleText: 'Red creature spells you cast cost {1} less to cast.',
      });

      const state = setupGame([urDragon, dragonSpell, animar, mizzix, undauntedSpell, monument]);
      const p1 = state.players[0];
      const urId = findCardId(state, 'p1', 'The Ur-Dragon');
      const dragonId = findCardId(state, 'p1', 'Shivan Dragon');
      const animarId = findCardId(state, 'p1', 'Animar, Soul of Elements');
      const mizzixId = findCardId(state, 'p1', 'Mizzix of the Izmagnus');
      const undId = findCardId(state, 'p1', 'Coastal Breach');
      const monId = findCardId(state, 'p1', "Hazoret's Monument");

      // Place The Ur-Dragon in COMMAND ZONE (Eminence!), Animar with 3 +1/+1 counters, Hazoret's Monument, Mizzix with 2 exp
      moveCardToZone(state, urId, 'command');
      moveCardToZone(state, animarId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, mizzixId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, monId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[animarId].counters['+1/+1'] = 3;
      runHandler(state, 'v4:experience:+2');

      // Shivan Dragon gets: 1 (Ur-Dragon Eminence) + 3 (Animar counters) + 1 (Hazoret's Monument red creature) = 5!
      expect(evaluateDynamicCostReduction(state, p1, state.cards[dragonId])).toBe(5);

      // Coastal Breach (Sorcery + Undaunted): 1 (1 opponent) + 2 (Mizzix 2 exp) = 3!
      expect(evaluateDynamicCostReduction(state, p1, state.cards[undId])).toBe(3);
    });
  });

  describe('Conditional Combinators (v4:cond), Multi-Chain (v4:multi), and Resource/Combat Actions', () => {
    it('evaluates live game-state conditions and conditionally fires inner v4 actions', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      const sol1 = findCardId(state, 'p1', 'Sol Ring');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, sol1, 'battlefield', { toOwnerId: 'p1' });

      // Metalcraft false with 1 artifact -> inner draw does NOT happen
      const handBefore = state.zones.hands['p1'].length;
      expect(runHandler(state, 'v4:cond:metalcraft:v4:draw:self:2').handled).toBe(true);
      expect(state.zones.hands['p1'].length).toBe(handBefore);

      // Create 2 Treasures -> now 3 artifacts -> Metalcraft true -> draws 2!
      runHandler(state, 'v4:tokens:Treasure:0/0:C:2');
      expect(evaluateDynamicCondition(state, 'p1', 'metalcraft')).toBe(true);
      expect(runHandler(state, 'v4:cond:metalcraft:v4:draw:self:2').handled).toBe(true);
      expect(state.zones.hands['p1'].length).toBe(handBefore + 2);

      // Negated condition `not_hand_empty`
      expect(evaluateDynamicCondition(state, 'p1', 'not_hand_empty')).toBe(true);
      expect(evaluateDynamicCondition(state, 'p1', 'own_turn')).toBe(true);
      expect(evaluateDynamicCondition(state, 'p1', 'life_gte_40')).toBe(true);
    });

    it('chains multiple v4 actions cleanly with v4:multi and executes scaled mana, drain, reanimate, tutor, impulse, blink, goad, amass, proliferate', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      const oppAngelId = findCardId(state, 'p2', 'Serra Angel');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, oppAngelId, 'battlefield', { toOwnerId: 'p2' });

      const p1LifeBefore = state.players[0].life;
      const p2LifeBefore = state.players[1].life;
      const handBefore = state.zones.hands['p1'].length;

      const multi =
        'v4:multi:v4:draw:self:1;;v4:life:drain_each_opp:2;;v4:tokens:Zombie:2/2:B:2;;v4:mana_scaled:G:own_creatures;;v4:goad:target_creature';
      expect(
        runHandler(state, multi, { targets: [{ type: 'card', instanceId: oppAngelId }] }).handled
      ).toBe(true);

      expect(state.zones.hands['p1'].length).toBe(handBefore + 1);
      expect(state.players[0].life).toBe(p1LifeBefore + 2);
      expect(state.players[1].life).toBe(p2LifeBefore - 2);
      // 1 Bear + 2 Zombies = 3 creatures -> +3 G mana!
      expect(state.players[0].manaPool.G).toBe(3);
      expect(getInternalTagValue(state.cards[oppAngelId], 'goaded_by')).toContain('p1@');

      // Amass Orcs 2 + Proliferate 1 -> 0/0 Orc Army with 3 +1/+1 counters
      expect(runHandler(state, 'v4:amass:Orc:2').handled).toBe(true);
      const army = Object.values(state.cards).find((c) => c.card.typeLine.includes('Army'))!;
      expect(army.counters['+1/+1']).toBe(2);
      expect(runHandler(state, 'v4:proliferate:1').handled).toBe(true);
      expect(army.counters['+1/+1']).toBe(3);

      // Reanimate creature MV <= 2 from own graveyard to battlefield tapped
      moveCardToZone(state, bearId, 'graveyard');
      expect(runHandler(state, 'v4:reanimate:creature:2:tapped:battlefield').handled).toBe(true);
      expect(state.cards[bearId].zone).toBe('battlefield');
      expect(state.cards[bearId].tapped).toBe(true);

      // Impulse exile 2 cards & verify playable tag
      const exileBefore = state.zones.exile.length;
      expect(runHandler(state, 'v4:impulse:2:self').handled).toBe(true);
      expect(state.zones.exile.length).toBe(exileBefore + 2);
      const impCard = state.cards[state.zones.exile[state.zones.exile.length - 1]];
      expect(getInternalTagValue(impCard, 'impulse_playable')).toContain('p1@');

      // Blink resets counters on bear
      state.cards[bearId].counters['+1/+1'] = 4;
      expect(
        runHandler(state, 'v4:blink:target_creature', {
          targets: [{ type: 'card', instanceId: bearId }],
        }).handled
      ).toBe(true);
      expect(state.cards[bearId].zone).toBe('battlefield');
      expect(state.cards[bearId].counters['+1/+1']).toBeUndefined();

      // Phase out
      expect(
        runHandler(state, 'v4:phase_out:target_creature', {
          targets: [{ type: 'card', instanceId: oppAngelId }],
        }).handled
      ).toBe(true);
      expect(isPhasedOut(state.cards[oppAngelId])).toBe(true);
    });
  });

  describe('Target Requirement Resolver & Exhaustive compilerPatterns.ts scriptId Coverage', () => {
    it('resolves exact target kinds for targeted vs mass v4 and compilerPatterns scriptIds', () => {
      expect(getRequiredTargetForDynamicScriptId('v4:destroy:target_creature')).toBe('creature');
      expect(getRequiredTargetForDynamicScriptId('v4:destroy:all_creatures')).toBeNull();
      expect(getRequiredTargetForDynamicScriptId('v4:exile:target_artifact_or_enchantment')).toBe('artifact_or_enchantment');
      expect(getRequiredTargetForDynamicScriptId('v4:exile:gy_target')).toBe('graveyard_card');
      expect(getRequiredTargetForDynamicScriptId('v4:exile:gy_opp')).toBeNull();
      expect(getRequiredTargetForDynamicScriptId('v4:bounce:target_nonland')).toBe('nonland_permanent');
      expect(getRequiredTargetForDynamicScriptId('v4:counter:noncreature_spell')).toBe('noncreature_spell');
      expect(getRequiredTargetForDynamicScriptId('v4:counter:spell')).toBe('spell');
      expect(getRequiredTargetForDynamicScriptId('v4:damage:target_any:3')).toBe('any');
      expect(getRequiredTargetForDynamicScriptId('v4:damage:each_opponent:2')).toBeNull();
      expect(getRequiredTargetForDynamicScriptId('v4:multi:v4:draw:self:1;;v4:destroy:target_creature')).toBe('creature');
      expect(getRequiredTargetForDynamicScriptId('v4:cond:metalcraft:v4:bounce:target_permanent')).toBe('permanent');
      expect(getRequiredTargetForDynamicScriptId('destroy:target_nonblack_creature')).toBe('creature');
      expect(getRequiredTargetForDynamicScriptId('destroy:all_nonland_permanents')).toBeNull();
      expect(getRequiredTargetForDynamicScriptId('equip:knight:{1}')).toBe('own_creature');
      expect(getRequiredTargetForDynamicScriptId('v4:fight')).toBe('creature');
      expect(getRequiredTargetForDynamicScriptId('v4:bite')).toBe('creature');
    });

    it('executes ALL structured compilerPatterns.ts scriptId families returning true without crashing', () => {
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      const oppAngelId = findCardId(state, 'p2', 'Serra Angel');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, oppAngelId, 'battlefield', { toOwnerId: 'p2' });

      const targets: TargetRef[] = [{ type: 'card', instanceId: oppAngelId }];
      const scriptIds: string[] = [
        'destroy:target_nonblack_creature',
        'exile:target_tapped_creature',
        'bounce:target_nonland_permanent',
        'draw:each_opponent:1',
        'gain_life:self:2',
        'lose_life:each_opponent:1',
        'mill:each_opponent:2',
        'discard:each_opponent:1',
        'discard_hand:target_opponent',
        'sacrifice:each_opponent:creature:1',
        'deal_damage:each_opponent:1',
        'bite:target_creature_you_control_to_target_creature',
        'fight:target_creature_vs_target_creature',
        'pump_eot:own_creatures:+1/+1:trample',
        'grant_keywords_eot:own_creatures:vigilance+haste',
        'add_counters:own_creatures:+1/+1:1',
        'tap:target_creature',
        'untap:self',
        'tap_or_untap:target_permanent',
        'counter_spell:target_noncreature_spell:unless_pay:{2}',
        'counter_ability:target_activated_or_triggered_ability',
        'scoped_create_token:self:treasure:1',
        'scoped_create_token:self:2:1/1_W_soldier:tapped',
        'create_token_with_ability:self:1:2/2_U_bird:flying',
        'create_token_copy:1:own_creature',
        'scoped_ramp_basic_land:self:1:battlefield:tapped',
        'search_library:self:1:artifact:hand:untapped',
        'reanimate:your:creature:tapped',
        'return_gy_to_hand:creature',
        'return_self_from_gy:hand',
        'blink:own_creature:immediate:owner',
        'impulse_play:1:this_turn',
        'look_top_take:3:1',
        'gain_control:target_creature',
        'proliferate',
        'populate',
        'become_monarch',
        'goad:target_creature',
        'explore:self',
        'connive:self:1',
        'amass:zombie:2',
        'phase_out:self',
        'modal:min=1:max=1:modes=draw|gain_life',
        'if_kicked:draw',
        'optional_do:pay_1_life->draw',
        'extra_turn:1',
        'dynamic:draw:self:x',
        'dynamic:gain_life:self:per_1_creature_you_control',
        'dynamic:lose_life:each_opponent:half_life',
        'dynamic:deal_damage:each_opponent:x',
        'dynamic:add_counters:self:+1/+1:x',
        'dynamic:pump_eot:own_creatures:+X/+X',
        'dynamic:create_token:self:clue:x',
        'dynamic:investigate:self:x',
        'dynamic:scry:self:x',
        'dynamic:surveil:self:x',
        'dynamic:add_mana:G:own_creatures',
        'dynamic:player_counter:each_opponent:poison:1',
        'enters_with_counters:+1/+1:2',
        'static_tribal_anthem:elf:other_own:+1/+1',
        'static_anthem_param:own_creatures:+1/+1:ward_1',
        'static_debuff:opponent_creatures:-1/-1',
        'equip:knight:{1}',
        'crew_vehicle:2',
        'grant_ability_eot:target_creature',
        'additional_cost:sacrifice_a_creature',
        'cycling:plainscycling:{2}',
        'kicker:{2}',
        'overload:{6}{U}',
        'evoke:{1}{B}',
        'flashback:{3}{R}',
        'escape:{2}{B}',
        'unearth:{1}{B}',
        'eternalize:{4}{U}{U}',
        'encore:{3}{R}',
        'ninjutsu:{U}{B}',
        'buyback:{3}',
        'suspend:3—{U}',
        'foretell:{1}{W}',
        'plot:{2}{G}',
        'extort',
        'exalted',
        'cascade',
        'storm',
        'v4:noop:look_hand',
        'v4:static:ability:no_max_hand_size',
      ];

      for (const sid of scriptIds) {
        const res = runHandler(state, sid, { sourceInstanceId: bearId, targets, xValue: 2 });
        expect(res.handled, `Expected dynamicRuntime to handle "${sid}"`).toBe(true);
      }

      // Unknown / typo v4 commands and malformed combinators MUST fail closed (return false)
      expect(runHandler(state, 'v4:definitely_not_a_real_command:foo').handled).toBe(false);
      expect(runHandler(state, 'v4:multi:').handled).toBe(false);
      expect(runHandler(state, 'v4:multi:v4:totally_fake_a;;v4:totally_fake_b').handled).toBe(false);
      expect(runHandler(state, 'v4:multi:v4:draw:self:1;;v4:totally_fake_segment').handled).toBe(false);
      expect(runHandler(state, 'v4:cond:').handled).toBe(false);
      expect(runHandler(state, 'v4:cond:own_turn').handled).toBe(false);
      expect(runHandler(state, 'v4:cond:own_turn:').handled).toBe(false);
      expect(runHandler(state, 'v4:cond:own_turn:v4:totally_fake_inner').handled).toBe(false);
      expect(runHandler(state, 'v4:cond:metalcraft:v4:totally_fake_inner').handled).toBe(false);
      expect(runHandler(state, 'v4:static:').handled).toBe(false);
      expect(runHandler(state, 'v4:static:bogus_static_kind:foo').handled).toBe(false);
      expect(runHandler(state, 'v4:noop:').handled).toBe(false);
      // All 5 live v4:static evaluator kinds return true; v4:static:ability:* is strictly allowlisted (fail-closed!)
      for (const kind of ['tribal_pt', 'anthem_pt', 'anthem_kw', 'scale_pt', 'cost_reduce']) {
        expect(runHandler(state, `v4:static:${kind}:test`).handled).toBe(true);
      }
      expect(runHandler(state, 'v4:static:ability:no_max_hand_size').handled).toBe(true);
      expect(runHandler(state, 'v4:static:ability:test').handled).toBe(false);
    });

    it('compiles real multi-keyword cards via compileCard and executes every emitted compilerPatterns scriptId cleanly', () => {
      const sampleCards: CardData[] = [
        makeCard({
          name: 'Elvish Warmaster Test',
          typeLine: 'Creature — Elf Warrior',
          oracleText: 'Other Elves you control get +1/+1.',
          power: '2',
          toughness: '2',
        }),
        makeCard({
          name: 'Murderous Cut Test',
          typeLine: 'Instant',
          oracleText: 'Destroy target nonblack creature.',
        }),
        makeCard({
          name: 'Explore Card Test',
          typeLine: 'Creature — Merfolk Scout',
          oracleText: 'When Explore Card Test enters, it explores.',
          power: '2',
          toughness: '1',
        }),
        makeCard({
          name: 'Amass Spell Test',
          typeLine: 'Sorcery',
          oracleText: 'Amass Orcs 2.',
        }),
      ];
      const state = setupGame();
      for (const c of sampleCards) {
        const compiled = compileCard(c);
        for (const eff of compiled.effects) {
          for (const act of eff.actions) {
            if (act.type === 'scripted_handler') {
              const res = runHandler(state, act.scriptId, { cardName: c.name, card: c });
              expect(res.handled, `Unhandled compiled scriptId "${act.scriptId}" on "${c.name}"`).toBe(true);
            }
          }
        }
      }
      expect(evaluateDynamicMetric(state, 'p1', 'domain')).toBeGreaterThanOrEqual(0);
    });

    it('handles every scripted_handler emitted across all 300 bundled Commander sample cards without crashes or unhandled IDs', () => {
      const coreEffectsHandlers = new Set([
        'swords_to_plowshares', 'path_to_exile', 'cultivate', 'farseek', 'beast_within', 'generous_gift',
        'destroy_artifact_or_enchantment', 'chaos_warp', 'cyclonic_rift', 'brainstorm', 'rhystic_study',
        'smothering_tithe', 'eternal_witness', 'aurelia_attacks', 'meren_experience', 'meren_end_step',
        'niv_mizzet_ping', 'niv_mizzet_spell_draw', 'act_of_treason', 'gain_control_creature_eot',
        'gain_control_creature', 'gain_control_permanent', 'gain_control_nonland_permanent',
        'agent_of_treachery', 'control_magic', 'evoke_sacrifice',
      ]);
      const state = setupGame();
      const bearId = findCardId(state, 'p1', 'Grizzly Bears');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });

      const allCards = Object.values(SAMPLE_CARDS_BY_NAME);
      expect(allCards.length).toBeGreaterThanOrEqual(250);
      for (const card of allCards) {
        const compiled = compileCard(card);
        for (const eff of compiled.effects) {
          for (const act of eff.actions) {
            if (act.type !== 'scripted_handler') continue;
            if (coreEffectsHandlers.has(act.scriptId)) continue;
            const item = makeStackItem(state, { sourceInstanceId: bearId, cardName: card.name, card });
            const handledExt = executeExtendedScriptedHandler(state, act.scriptId, item, [], CB);
            const handled = handledExt || executeDynamicScriptedHandler(state, act.scriptId, item, [], CB);
            expect(handled, `Unhandled scriptId "${act.scriptId}" on bundled card "${card.name}"`).toBe(true);
          }
        }
      }
    });

    it('strictly obeys AGENTS.md headless engine boundaries (zero React/DOM/CSS/fetch/IndexedDB/Firebase/Math.random)', () => {
      const srcPath = path.resolve(process.cwd(), 'src/engine/dynamicRuntime.ts');
      const source = fs.readFileSync(srcPath, 'utf8');
      expect(source).not.toMatch(/\bfrom\s+['"]react['"]/);
      expect(source).not.toMatch(/\bfrom\s+['"]firebase/);
      expect(source).not.toMatch(/\bwindow\b/);
      expect(source).not.toMatch(/\bdocument\b/);
      expect(source).not.toMatch(/\bfetch\s*\(/);
      expect(source).not.toMatch(/\bindexedDB\b/);
      expect(source).not.toMatch(/\bMath\.random\b/);
    });
  });
});
