import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import {
  createTokenCardInstance,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  isActiveCreature,
} from '../cardUtils';
import { getBlockIneligibilityReason } from '../combat';
import { fireTriggers, matchesScriptedTrigger, resolveTopOfStack } from '../effects';
import { evaluateContinuousEffects } from '../layers';
import {
  createStormCopies,
  getGoadConstraints,
  goadCreature,
  validateGoadAttackDeclarations,
} from '../mechanics';
import { redactGameStateForPublic } from '../privacy';
import { applyAction, createGame } from '../reducer';
import {
  getOpponentCreaturesExiledThisTurn,
  moveCardToZone,
  runStateBasedActions,
  setInternalTag,
} from '../sba';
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
  options?: { threePlayers?: boolean; fourPlayers?: boolean }
): GameState {
  const p1Deck = makeSimpleDeck('P1Cp1', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.solRing, quantity: 2 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('P2Cp1', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.island, quantity: 8 },
    { card: CARDS.mountain, quantity: 8 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.grizzlyBears, quantity: 4 },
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
    { id: 'p1', uid: 'u1', name: 'Alice', isBot: false, deck: p1Deck },
    { id: 'p2', uid: 'u2', name: 'Bob', isBot: false, deck: p2Deck },
  ];

  const filler = (label: string) =>
    makeSimpleDeck(label, CARDS.aesi, [
      { card: CARDS.forest, quantity: 40 },
      { card: CARDS.island, quantity: 40 },
      { card: CARDS.grizzlyBears, quantity: 19 },
    ]);

  if (options?.threePlayers || options?.fourPlayers) {
    players.push({ id: 'p3', uid: 'u3', name: 'Carol', isBot: false, deck: filler('P3Filler') });
  }
  if (options?.fourPlayers) {
    players.push({ id: 'p4', uid: 'u4', name: 'Dave', isBot: false, deck: filler('P4Filler') });
  }

  let state = createGame({ players, rngSeed: 100463 });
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

function resolveAllStack(state: GameState, maxSteps = 40): GameState {
  let cur = state;
  for (let i = 0; i < maxSteps && cur.stack.length > 0 && cur.status === 'playing'; i++) {
    cur = passAllPriority(cur);
  }
  return cur;
}

function assertZoneIntegrity(state: GameState): void {
  const seen = new Map<string, string>();
  const checkArr = (zoneName: string, expectedZone: string, ids: string[]) => {
    for (const id of ids) {
      const card = state.cards[id];
      expect(card, `missing card ${id} in ${zoneName}`).toBeDefined();
      expect(seen.has(id), `duplicate card ${id} (${card.card.name}) in ${seen.get(id)} & ${zoneName}`).toBe(false);
      seen.set(id, zoneName);
      expect(card.zone, `zone property mismatch for ${card.card.name}: array=${zoneName} card.zone=${card.zone}`).toBe(
        expectedZone
      );
    }
  };
  for (const p of state.players) {
    checkArr(`library:${p.id}`, 'library', state.zones.libraries[p.id] ?? []);
    checkArr(`hand:${p.id}`, 'hand', state.zones.hands[p.id] ?? []);
    checkArr(`graveyard:${p.id}`, 'graveyard', state.zones.graveyards[p.id] ?? []);
    checkArr(`command:${p.id}`, 'command', state.zones.command[p.id] ?? []);
  }
  checkArr('battlefield', 'battlefield', state.zones.battlefield);
  checkArr('exile', 'exile', state.zones.exile);
  for (const item of state.stack) {
    if (item.kind === 'spell' && !item.isCopy) {
      expect(state.cards[item.sourceInstanceId]).toBeDefined();
      expect(seen.has(item.sourceInstanceId)).toBe(false);
      seen.set(item.sourceInstanceId, `stack:${item.id}`);
      expect(state.cards[item.sourceInstanceId].zone).toBe('stack');
    } else if (item.kind !== 'spell' && item.sourceInstanceId) {
      expect(
        state.cards[item.sourceInstanceId],
        `stack ability ${item.cardName} missing source ${item.sourceInstanceId}`
      ).toBeDefined();
    }
  }
}

describe('Marathon Checkpoint #1 P0 Softlock, Hang & Invariant Regression Suite', () => {
  // =========================================================================
  // Cluster 1: Infinite / Exponential Trigger Loops & Large-Board O(B^2) Perf
  // =========================================================================
  describe('Cluster 1 — Infinite Trigger Loops & Large-Board O(B) Scaling', () => {
    it('Simulacrum Synthesizer (pods 165/254/471): enforces MV 3+ and never loops on its own 0-MV Construct tokens', () => {
      const synth = makeCard({
        name: 'Simulacrum Synthesizer',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Artifact',
        oracleText:
          'When this artifact enters, scry 2.\nWhenever another artifact you control with mana value 3 or greater enters, create a 0/0 colorless Construct artifact creature token with "This token gets +1/+1 for each artifact you control."',
        colors: ['U'],
      });
      const gildedLotus = makeCard({
        name: 'Gilded Lotus',
        manaCost: '{5}',
        cmc: 5,
        typeLine: 'Artifact',
        oracleText: '{T}: Add three mana of any one color.',
      });
      const cheapArtifact = makeCard({
        name: 'Arcane Signet',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact',
        oracleText: '{T}: Add one mana of any color.',
      });

      let state = makePod([synth, gildedLotus, cheapArtifact]);
      const synthId = findCard(state, 'p1', 'Simulacrum Synthesizer');
      const lotusId = findCard(state, 'p1', 'Gilded Lotus');
      const signetId = findCard(state, 'p1', 'Arcane Signet');

      moveCardToZone(state, synthId, 'battlefield', { toOwnerId: 'p1' });

      // MV 2 artifact enters -> MUST NOT trigger Simulacrum Synthesizer
      const evLow: string[] = [];
      moveCardToZone(state, signetId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: signetId, actorPlayerId: 'p1' }, evLow);
      expect(state.stack.filter((s) => s.cardName === 'Simulacrum Synthesizer')).toHaveLength(0);

      // MV 5 artifact enters -> triggers ONCE, creates 1 Construct token (MV 0), which MUST NOT re-trigger!
      const evHigh: string[] = [];
      moveCardToZone(state, lotusId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: lotusId, actorPlayerId: 'p1' }, evHigh);
      expect(state.stack.filter((s) => s.cardName === 'Simulacrum Synthesizer')).toHaveLength(1);

      state = resolveAllStack(state);
      const constructs = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c) => c && c.card.name === 'Construct');
      expect(constructs).toHaveLength(1);
      expect(state.stack).toHaveLength(0);
    });

    it('Barret, Avalanche Leader (pod 260): triggers strictly on Equipment ETB and never loops on its own Rebel creature token', () => {
      const barret = makeCard({
        name: 'Barret, Avalanche Leader',
        manaCost: '{2}{R}{G}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Rebel',
        oracleText:
          'Reach\nAvalanche! — Whenever an Equipment you control enters, create a 2/2 red Rebel creature token.',
        colors: ['R', 'G'],
        power: '4',
        toughness: '4',
      });
      const boots = makeCard({
        name: 'Swiftfoot Boots',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
      });

      let state = makePod([barret, boots]);
      const barretId = findCard(state, 'p1', 'Barret, Avalanche Leader');
      const bootsId = findCard(state, 'p1', 'Swiftfoot Boots');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');

      moveCardToZone(state, barretId, 'battlefield', { toOwnerId: 'p1' });

      // Regular creature enters -> MUST NOT trigger Barret
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === 'Barret, Avalanche Leader')).toHaveLength(0);

      // Equipment enters -> triggers ONCE, creates 1 Rebel token, which MUST NOT re-trigger Barret
      moveCardToZone(state, bootsId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: bootsId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === 'Barret, Avalanche Leader')).toHaveLength(1);

      state = resolveAllStack(state);
      const rebels = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c) => c && c.card.name === 'Rebel');
      expect(rebels).toHaveLength(1);
      expect(state.stack).toHaveLength(0);
    });

    it('Wedding Ring (pod 397): does NOT trigger when blinked/reanimated, triggers once when cast, and token copy does NOT re-trigger', () => {
      const weddingRing = makeCard({
        name: 'Wedding Ring',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Artifact',
        oracleText:
          "When this artifact enters, if it was cast, target opponent creates a token that's a copy of it.",
        colors: ['W'],
      });

      let state = makePod([weddingRing]);
      const ringId = findCard(state, 'p1', 'Wedding Ring');

      // 1. Blink / reanimate (enteredFromCast absent): must NOT trigger!
      moveCardToZone(state, ringId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: ringId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === 'Wedding Ring')).toHaveLength(0);

      // 2. Actual cast from hand -> resolves onto battlefield with enteredFromCast: true!
      moveCardToZone(state, ringId, 'hand', { toOwnerId: 'p1' });
      state.players[0].manaPool.W = 2;
      state.players[0].manaPool.C = 2;
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: ringId });
      // Resolve Wedding Ring spell onto battlefield
      state = passAllPriority(state);
      expect(state.cards[ringId].zone).toBe('battlefield');
      expect(state.stack.filter((s) => s.cardName === 'Wedding Ring')).toHaveLength(1);

      state = resolveAllStack(state);
      const rings = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c) => c && c.card.name === 'Wedding Ring');
      expect(rings).toHaveLength(2);
      expect(rings.filter((r) => r.controllerId === 'p1')).toHaveLength(1);
      expect(rings.filter((r) => r.controllerId === 'p2' && r.isToken)).toHaveLength(1);
      expect(state.stack).toHaveLength(0);
    });

    it('Anikthea, Hand of Erebos (pod 130): never self-clones on empty GY; exiles non-Aura enchantment from GY into 3/3 Zombie copy', () => {
      const anikthea = makeCard({
        name: 'Anikthea, Hand of Erebos',
        manaCost: '{2}{W}{B}{G}',
        cmc: 5,
        typeLine: 'Legendary Enchantment Creature — Demigod',
        oracleText:
          "Menace\nOther enchantment creatures you control have menace.\nWhenever Anikthea enters or attacks, exile up to one target non-Aura enchantment card from your graveyard. Create a token that's a copy of that card, except it's a 3/3 black Zombie creature in addition to its other types.",
        colors: ['W', 'B', 'G'],
        power: '4',
        toughness: '4',
      });
      const rhystic = makeCard({
        name: 'Rhystic Study',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
        colors: ['U'],
      });

      // Empty graveyard: enters cleanly without self-cloning!
      let state = makePod([anikthea, rhystic]);
      const anikId = findCard(state, 'p1', 'Anikthea, Hand of Erebos');
      moveCardToZone(state, anikId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: anikId, actorPlayerId: 'p1' }, []);
      state = resolveAllStack(state);
      expect(state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Anikthea, Hand of Erebos')).toHaveLength(1);
      expect(state.stack).toHaveLength(0);

      // Non-Aura enchantment in graveyard: exiles it and creates a 3/3 Zombie enchantment creature copy!
      const rhysticId = findCard(state, 'p1', 'Rhystic Study');
      moveCardToZone(state, rhysticId, 'graveyard');
      fireTriggers(state, 'etb', { sourceInstanceId: anikId, actorPlayerId: 'p1' }, []);
      state = resolveAllStack(state);
      expect(state.cards[rhysticId].zone).toBe('exile');
      const zombieCopy = state.zones.battlefield
        .map((id) => state.cards[id])
        .find((c) => c && c.isToken && c.card.name === 'Rhystic Study');
      expect(zombieCopy).toBeDefined();
      expect(zombieCopy!.card.power).toBe('3');
      expect(zombieCopy!.card.toughness).toBe('3');
      expect(zombieCopy!.card.typeLine.toLowerCase()).toContain('zombie');
    });

    it('Vren, the Relentless (pod 271): exiles dying opponent creatures and creates X Rats equal to exiled count (NOT exponential tribe_Rat)', () => {
      const vren = makeCard({
        name: 'Vren, the Relentless',
        manaCost: '{2}{U}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Rat Rogue',
        oracleText:
          'Ward {2}\nIf a creature an opponent controls would die, exile it instead.\nAt the beginning of each end step, create X 1/1 black Rat creature tokens with "This token gets +1/+1 for each other Rat you control," where X is the number of creatures that were exiled under your opponents\' control this turn.',
        colors: ['U', 'B'],
        power: '3',
        toughness: '4',
      });

      let state = makePod([vren]);
      const vrenId = findCard(state, 'p1', 'Vren, the Relentless');
      moveCardToZone(state, vrenId, 'battlefield', { toOwnerId: 'p1' });

      // End step with 0 opponent creatures exiled -> creates 0 Rats (NEVER doubles Vren itself!)
      fireTriggers(state, 'end_step', { actorPlayerId: 'p1' }, []);
      state = resolveAllStack(state);
      const ratsBefore = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c) => c && c.isToken && c.card.name === 'Rat');
      expect(ratsBefore).toHaveLength(0);

      // Two opponent creatures die -> Vren's replacement exiles both!
      const oppBear1 = findCard(state, 'p2', 'Grizzly Bears');
      const oppBear2 = findCard(state, 'p2', 'Grizzly Bears', [oppBear1]);
      moveCardToZone(state, oppBear1, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, oppBear2, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, oppBear1, 'graveyard');
      moveCardToZone(state, oppBear2, 'graveyard');
      expect(state.cards[oppBear1].zone).toBe('exile');
      expect(state.cards[oppBear2].zone).toBe('exile');

      // End step -> creates exactly 2 Rat tokens!
      fireTriggers(state, 'end_step', { actorPlayerId: 'p1' }, []);
      state = resolveAllStack(state);
      const ratsAfter = state.zones.battlefield
        .map((id) => state.cards[id])
        .filter((c) => c && c.isToken && c.card.name === 'Rat');
      expect(ratsAfter).toHaveLength(2);
    });

    it('Large-board O(B) batch scaling (pods 53/275 Scute Swarm): evaluates 250+ tokens with active layers in < 250ms', () => {
      const coatOfArms = makeCard({
        name: 'Coat of Arms',
        manaCost: '{5}',
        cmc: 5,
        typeLine: 'Artifact',
        oracleText:
          'Each creature gets +1/+1 for each other creature on the battlefield that shares at least one creature type with it.',
      });
      const state = makePod([coatOfArms]);
      const coatId = findCard(state, 'p1', 'Coat of Arms');
      moveCardToZone(state, coatId, 'battlefield', { toOwnerId: 'p1' });

      for (let i = 0; i < 250; i++) {
        const tokId = `tok_scute_perf_${i}`;
        state.cards[tokId] = createTokenCardInstance({
          instanceId: tokId,
          controllerId: 'p1',
          name: 'Scute Swarm',
          power: 1,
          toughness: 1,
          colors: ['G'],
          typeLine: 'Token Creature — Insect',
          turnNumber: 1,
        });
        state.zones.battlefield.push(tokId);
      }

      const t0 = Date.now();
      const layerMap = evaluateContinuousEffects(state, { battlefieldOnly: true });
      for (const id of state.zones.battlefield) {
        getEffectivePowerToughness(state, id, layerMap);
        getEffectiveKeywords(state, id, layerMap);
      }
      const elapsed = Date.now() - t0;
      expect(elapsed).toBeLessThan(250);
    });
  });

  // =========================================================================
  // Cluster 2: INVALID_ACTING_PLAYER Soft-Locks (pods 50, 100, 124, 128)
  // =========================================================================
  describe('Cluster 2 — Eliminated Player Reconciliation (INVALID_ACTING_PLAYER)', () => {
    it('advances activePlayerIndex & priorityPlayerIndex cleanly when active player dies mid-turn during TAP_FOR_MANA', () => {
      const ancientTomb = makeCard({
        name: 'Ancient Tomb',
        typeLine: 'Land',
        oracleText: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
        producedMana: ['C'],
      });
      let state = makePod([ancientTomb], [], { threePlayers: true });
      const tombId = findCard(state, 'p1', 'Ancient Tomb');
      moveCardToZone(state, tombId, 'battlefield', { toOwnerId: 'p1' });
      state.players[0].life = 2; // Lethal painland tap!

      state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: tombId });

      expect(state.status).toBe('playing');
      expect(state.players[0].eliminated).toBe(true);
      expect(state.players[state.activePlayerIndex].eliminated).toBe(false);
      expect(state.players[state.priorityPlayerIndex].eliminated).toBe(false);
      expect(state.players[state.activePlayerIndex].id).toBe('p2');
    });

    it('clears pendingChoice owned by a player eliminated via SBA (e.g. Vampiric Tutor copy lethal life loss in pod 100)', () => {
      const vampiricTutor = makeCard({
        name: 'Vampiric Tutor',
        manaCost: '{B}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText:
          'Search your library for a card, then shuffle and put that card on top. You lose 2 life.',
        colors: ['B'],
      });
      let state = makePod([vampiricTutor], [], { threePlayers: true });
      const tutorId = findCard(state, 'p1', 'Vampiric Tutor');
      moveCardToZone(state, tutorId, 'hand', { toOwnerId: 'p1' });
      state.players[0].manaPool.B = 1;
      state.players[0].life = 2; // Resolving Vampiric Tutor loses 2 life -> 0 life!

      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: tutorId });
      // Pass priority around the 3-player table so Vampiric Tutor resolves
      state = passAllPriority(state);

      expect(state.status).toBe('playing');
      expect(state.players[0].eliminated).toBe(true);
      expect(state.pendingChoice).toBeNull();
      expect(state.players[state.activePlayerIndex].eliminated).toBe(false);
      expect(state.players[state.priorityPlayerIndex].eliminated).toBe(false);
    });
  });

  // =========================================================================
  // Cluster 3: SOFTLOCK_PASS_FAILED Goaded Flipped / Layer-4 Non-Creature (pod 78)
  // =========================================================================
  describe('Cluster 3 — Goaded Non-Creature Flip / Layer-4 Permanent (pod 78)', () => {
    it('does not force flipped Rune-Tail (Enchantment back face) to attack even when goaded', () => {
      const runeTail = makeCard({
        name: "Rune-Tail, Kitsune Ascendant // Rune-Tail's Essence",
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Fox Monk // Legendary Enchantment',
        oracleText: 'When you have 30 or more life, flip Rune-Tail.\n//\nPrevent all damage that would be dealt to creatures you control.',
        colors: ['W'],
        power: '2',
        toughness: '2',
        layout: 'flip',
        cardFaces: [
          {
            name: 'Rune-Tail, Kitsune Ascendant',
            manaCost: '{2}{W}',
            typeLine: 'Legendary Creature — Fox Monk',
            oracleText: 'When you have 30 or more life, flip Rune-Tail.',
            colors: ['W'],
            power: '2',
            toughness: '2',
          },
          {
            name: "Rune-Tail's Essence",
            manaCost: '',
            typeLine: 'Legendary Enchantment',
            oracleText: 'Prevent all damage that would be dealt to creatures you control.',
            colors: ['W'],
          },
        ],
      });

      let state = makePod([runeTail]);
      const rtId = findCard(state, 'p1', "Rune-Tail, Kitsune Ascendant // Rune-Tail's Essence");
      moveCardToZone(state, rtId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[rtId].summoningSick = false;

      // Goad Rune-Tail while it is a creature
      goadCreature(state, rtId, 'p2');
      expect(getGoadConstraints(state, rtId).mustAttack).toBe(true);

      // Flip Rune-Tail into Rune-Tail's Essence (Legendary Enchantment — NOT a creature!)
      state.cards[rtId].activeFaceIndex = 1;
      expect(isActiveCreature(state.cards[rtId], state.turnNumber)).toBe(false);
      expect(getGoadConstraints(state, rtId).mustAttack).toBe(false);
      expect(validateGoadAttackDeclarations(state, 'p1', []).ok).toBe(true);

      // Advance to declare_attackers and PASS_PRIORITY cleanly without softlock!
      state = advanceToStep(state, 'declare_attackers', 1);
      const passRes = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' });
      expect(passRes.ok).toBe(true);
    });

    it('does not force a goaded creature turned into a non-creature land in Layer 4 (Song of the Dryads) to attack', () => {
      const song = makeCard({
        name: 'Song of the Dryads',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Enchantment — Aura',
        oracleText:
          'Enchant permanent\nEnchanted permanent is a colorless Forest land and loses all other card types and abilities.',
        colors: ['G'],
      });
      const state = makePod([], [song]);
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const songId = findCard(state, 'p2', 'Song of the Dryads');
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[bearId].summoningSick = false;
      goadCreature(state, bearId, 'p2');
      expect(getGoadConstraints(state, bearId).mustAttack).toBe(true);

      // Attach Song of the Dryads -> Layer 4 removes Creature type
      moveCardToZone(state, songId, 'battlefield', { toOwnerId: 'p2' });
      state.cards[songId].attachedTo = bearId;

      expect(getGoadConstraints(state, bearId).mustAttack).toBe(false);
      expect(validateGoadAttackDeclarations(state, 'p1', []).ok).toBe(true);
    });
  });

  // =========================================================================
  // Cluster 4: STACK_SPELL_MISSING_SOURCE_OR_COPY_FLAG on Storm Copies (13x)
  // =========================================================================
  describe('Cluster 4 — Storm Copies Always Set isCopy: true', () => {
    it('sets isCopy: true on every Storm copy created by createStormCopies (Flusterstorm / Grapeshot / Brain Freeze)', () => {
      const grapeshot = makeCard({
        name: 'Grapeshot',
        manaCost: '{1}{R}',
        cmc: 2,
        typeLine: 'Sorcery',
        oracleText:
          'Grapeshot deals 1 damage to any target.\nStorm (When you cast this spell, copy it for each spell cast before it this turn. You may choose new targets for the copies.)',
        colors: ['R'],
        keywords: ['Storm'],
      });
      const state = makePod([grapeshot]);
      const gsId = findCard(state, 'p1', 'Grapeshot');
      state.players[0].cardsCastThisTurn = 3; // 2 prior spells + Grapeshot itself -> 2 storm copies
      moveCardToZone(state, gsId, 'stack', { toOwnerId: 'p1' });
      const origItem = {
        id: 'stk_storm_test',
        kind: 'spell' as const,
        sourceInstanceId: gsId,
        controllerId: 'p1',
        cardName: 'Grapeshot',
        card: grapeshot,
        targets: [{ type: 'player' as const, playerId: 'p2' }],
        automationTier: 'scripted' as const,
        createdAtTurn: state.turnNumber,
      };
      state.stack.push(origItem);

      const copies = createStormCopies(state, origItem, []);
      expect(copies).toHaveLength(2);
      for (const cp of copies) {
        expect(cp.kind).toBe('spell');
        expect(cp.isCopy).toBe(true);
      }
      assertZoneIntegrity(state);
    });
  });

  // =========================================================================
  // Cluster 5: STACK_ABILITY_MISSING_SOURCE on Dying / Leaving Token Copies (9x)
  // =========================================================================
  describe('Cluster 5 — Dead/Leaving Token LKI Preservation While Trigger Is On Stack', () => {
    it('keeps dead token CardInstance in state.cards as LKI while its dies trigger is on stack, then prunes after resolution', () => {
      const solemn = makeCard({
        name: 'Solemn Simulacrum',
        manaCost: '{4}',
        cmc: 4,
        typeLine: 'Artifact Creature — Golem',
        oracleText:
          'When Solemn Simulacrum enters, you may search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.\nWhen Solemn Simulacrum dies, you may draw a card.',
        power: '2',
        toughness: '2',
      });
      let state = makePod([]);
      const tokId = 'tcopy_solemn_lki_test';
      state.cards[tokId] = {
        ...createTokenCardInstance({
          instanceId: tokId,
          controllerId: 'p1',
          name: solemn.name,
          power: 2,
          toughness: 2,
          colors: [],
          typeLine: `Token ${solemn.typeLine}`,
          turnNumber: state.turnNumber,
        }),
        card: { ...solemn, id: 'tok-solemn', layout: 'token', typeLine: `Token ${solemn.typeLine}` },
      };
      state.zones.battlefield.push(tokId);

      // Mark lethal damage and run SBA -> token dies and queues its dies trigger on stack
      state.cards[tokId].damageMarked = 2;
      const events: string[] = [];
      runStateBasedActions(state, events, (deadId, deadCtrl) =>
        fireTriggers(state, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, events)
      );

      // Trigger is on stack -> token MUST remain in state.cards for LKI (and NOT in any zone array!)
      const trigItem = state.stack.find((s) => s.sourceInstanceId === tokId);
      expect(trigItem).toBeDefined();
      expect(state.cards[tokId]).toBeDefined();
      expect(state.zones.battlefield.includes(tokId)).toBe(false);
      expect(state.zones.graveyards['p1'].includes(tokId)).toBe(false);
      assertZoneIntegrity(state);

      // Resolve trigger and run SBA -> now dead token LKI is cleanly pruned from state.cards!
      resolveTopOfStack(state);
      runStateBasedActions(state, []);
      expect(state.stack).toHaveLength(0);
      expect(state.cards[tokId]).toBeUndefined();
    });
  });

  // =========================================================================
  // Cluster 6: ZONE_PROPERTY_MISMATCH & ZONE_DUPLICATE_CARD on Scry + Impulse (pod 463)
  // =========================================================================
  describe('Cluster 6 — Scry + Impulse Exile Zone Integrity (pod 463 Cait Sith)', () => {
    it('Cait Sith, Fortune Teller defers impulse exile until after Scry resolves with zero zone duplication', () => {
      const caitSith = makeCard({
        name: 'Cait Sith, Fortune Teller',
        manaCost: '{2}{R}{W}',
        cmc: 4,
        typeLine: 'Legendary Artifact Creature — Cat Moogle',
        oracleText:
          'Lucky Slots — At the beginning of combat on your turn, scry 1, then exile the top card of your library. You may play that card this turn.',
        colors: ['R', 'W'],
        power: '3',
        toughness: '3',
      });
      let state = makePod([caitSith]);
      const csId = findCard(state, 'p1', 'Cait Sith, Fortune Teller');
      moveCardToZone(state, csId, 'battlefield', { toOwnerId: 'p1' });

      const topBefore = state.zones.libraries['p1'][0];
      const secondBefore = state.zones.libraries['p1'][1];
      const libLenBefore = state.zones.libraries['p1'].length;

      fireTriggers(state, 'beginning_of_combat', { actorPlayerId: 'p1' }, []);
      state = resolveAllStack(state);

      // Scry choice should be pending, and top card MUST still be in library (NOT exiled yet!)
      expect(state.pendingChoice).not.toBeNull();
      expect(state.pendingChoice!.kind).toBe('scry');
      expect(state.cards[topBefore].zone).toBe('library');
      assertZoneIntegrity(state);

      // Resolve Scry by putting topBefore on bottom -> deferred impulse exiles secondBefore!
      state = mustApply(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: state.pendingChoice!.id,
        selectedIds: [topBefore],
        scryTopOrderIds: [],
        scryBottomIds: [topBefore],
      });

      expect(state.pendingChoice).toBeNull();
      expect(state.cards[topBefore].zone).toBe('library');
      expect(state.cards[secondBefore].zone).toBe('exile');
      expect(state.zones.exile).toContain(secondBefore);
      expect(state.zones.libraries['p1']).toHaveLength(libLenBefore - 1);
      expect(state.zones.libraries['p1']).not.toContain(secondBefore);
      assertZoneIntegrity(state);
    });

    it('RESOLVE_CHOICE scry never re-inserts a candidate card that already left the library', () => {
      let state = makePod([]);
      const topId = state.zones.libraries['p1'][0];
      const secondId = state.zones.libraries['p1'][1];

      state.pendingChoice = {
        id: 'choice_scry_stale_test',
        kind: 'scry',
        playerId: 'p1',
        prompt: 'Scry 2',
        minSelections: 0,
        maxSelections: 2,
        options: [
          { id: topId, label: state.cards[topId].card.name, instanceId: topId },
          { id: secondId, label: state.cards[secondId].card.name, instanceId: secondId },
        ],
        candidateInstanceIds: [topId, secondId],
      };

      // Simulate topId having moved to exile before scry resolution
      moveCardToZone(state, topId, 'exile');

      state = mustApply(state, {
        type: 'RESOLVE_CHOICE',
        playerId: 'p1',
        choiceId: 'choice_scry_stale_test',
        selectedIds: [topId],
        scryTopOrderIds: [secondId],
        scryBottomIds: [topId],
      });

      expect(state.cards[topId].zone).toBe('exile');
      expect(state.zones.exile).toContain(topId);
      expect(state.zones.libraries['p1']).not.toContain(topId);
      assertZoneIntegrity(state);
    });
  });

  // ==========================================================================
  // Round 1 Adversarial Review Fixes (Findings #1–#12 + 3 Advisories)
  // ==========================================================================
  describe('Round 1 Adversarial Review Fixes (Findings #1–#12 + Advisories)', () => {
    it('Finding #1a: Orvar / Miirym untargeted non-self token_copy skips self inside candidate selection and copies the other valid permanent', () => {
      const orvar = makeCard({
        name: 'Orvar, the All-Form',
        manaCost: '{3}{U}',
        cmc: 4,
        typeLine: 'Legendary Creature — Shapeshifter',
        oracleText:
          "Changeling\nWhenever you cast an instant or sorcery spell, if it targets one or more other permanents you control, create a token that's a copy of one of those permanents.",
        colors: ['U'],
        power: '3',
        toughness: '3',
      });
      const miirym = makeCard({
        name: 'Miirym, Sentinel Wyrm',
        manaCost: '{3}{G}{U}{R}',
        cmc: 6,
        typeLine: 'Legendary Creature — Dragon Spirit',
        oracleText:
          "Flying, ward {2}\nWhenever another nontoken Dragon you control enters, create a token that's a copy of it, except the token isn't legendary.",
        colors: ['G', 'U', 'R'],
        power: '6',
        toughness: '6',
      });
      const shivanDragon = makeCard({
        name: 'Shivan Dragon',
        manaCost: '{4}{R}{R}',
        cmc: 6,
        typeLine: 'Creature — Dragon',
        oracleText: 'Flying',
        colors: ['R'],
        power: '5',
        toughness: '5',
      });
      const opt = makeCard({
        name: 'Opt',
        manaCost: '{U}',
        cmc: 1,
        typeLine: 'Instant',
        oracleText: 'Scry 1. Draw a card.',
        colors: ['U'],
      });

      // Put Orvar FIRST on battlefield (index 0), then Grizzly Bears
      let state = makePod([orvar, opt]);
      const orvarId = findCard(state, 'p1', 'Orvar, the All-Form');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const optId = findCard(state, 'p1', 'Opt');
      moveCardToZone(state, orvarId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(
        state,
        'cast_spell',
        { sourceInstanceId: optId, actorPlayerId: 'p1', spellCard: state.cards[optId] },
        []
      );
      state = resolveAllStack(state);
      // Must copy Grizzly Bears (or another non-Orvar permanent), NEVER self-clone Orvar, and NOT fizzle to 0 copies!
      const orvarTokens = state.zones.battlefield.filter(
        (id) => state.cards[id]?.isToken && state.cards[id]?.card.name === 'Orvar, the All-Form'
      );
      const nonOrvarTokens = state.zones.battlefield.filter(
        (id) => state.cards[id]?.isToken && state.cards[id]?.card.name !== 'Orvar, the All-Form'
      );
      expect(orvarTokens).toHaveLength(0);
      expect(nonOrvarTokens.length).toBeGreaterThanOrEqual(1);

      // Put Miirym FIRST on battlefield (index 0), then Shivan Dragon enters
      let state2 = makePod([miirym, shivanDragon]);
      const miirymId = findCard(state2, 'p1', 'Miirym, Sentinel Wyrm');
      const dragonId = findCard(state2, 'p1', 'Shivan Dragon');
      moveCardToZone(state2, miirymId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state2, dragonId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state2, 'etb', { sourceInstanceId: dragonId, actorPlayerId: 'p1' }, []);
      state2 = resolveAllStack(state2);
      const dragonTokens = state2.zones.battlefield.filter(
        (id) => state2.cards[id]?.isToken && state2.cards[id]?.card.name === 'Shivan Dragon'
      );
      const miirymTokens = state2.zones.battlefield.filter(
        (id) => state2.cards[id]?.isToken && state2.cards[id]?.card.name === 'Miirym, Sentinel Wyrm'
      );
      expect(miirymTokens).toHaveLength(0);
      expect(dragonTokens).toHaveLength(1);
    });

    it('Finding #1b: Living Laser, Council of Reeds, and solo Cybermen Squadron can copy themselves', () => {
      const livingLaser = makeCard({
        name: 'Living Laser',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human Villain',
        oracleText:
          "Whenever Living Laser attacks, for each card you've discarded this turn, create a token that's a copy of Living Laser, except the token isn't legendary. The tokens enter tapped and attacking.",
        colors: ['R'],
        power: '3',
        toughness: '2',
      });
      const council = makeCard({
        name: 'Council of Reeds',
        manaCost: '{2}{U}{U}',
        cmc: 4,
        typeLine: 'Creature — Human Scientist',
        oracleText:
          "At the beginning of combat on your turn, if you've cast a noncreature spell this turn, create a token that's a copy of Council of Reeds.",
        colors: ['U'],
        power: '2',
        toughness: '4',
      });
      const cybermen = makeCard({
        name: 'Cybermen Squadron',
        manaCost: '{7}',
        cmc: 7,
        typeLine: 'Artifact Creature — Cyberman',
        oracleText: 'Nonlegendary artifact creatures you control have myriad.',
        colors: [],
        power: '5',
        toughness: '5',
      });

      // Living Laser solo attacks -> creates nonlegendary tapped copy of itself
      let s1 = makePod([livingLaser]);
      const laserId = findCard(s1, 'p1', 'Living Laser');
      moveCardToZone(s1, laserId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(s1, 'attacks', { sourceInstanceId: laserId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      s1 = resolveAllStack(s1);
      const laserCopies = s1.zones.battlefield.filter(
        (id) => s1.cards[id]?.isToken && s1.cards[id]?.card.name === 'Living Laser'
      );
      expect(laserCopies).toHaveLength(1);
      expect(s1.cards[laserCopies[0]].tapped).toBe(true);
      expect(s1.cards[laserCopies[0]].card.typeLine.toLowerCase()).not.toContain('legendary');

      // Council of Reeds solo at beginning of combat -> creates token copy of itself
      let s2 = makePod([council]);
      const councilId = findCard(s2, 'p1', 'Council of Reeds');
      moveCardToZone(s2, councilId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(s2, 'beginning_of_combat', { actorPlayerId: 'p1' }, []);
      s2 = resolveAllStack(s2);
      const councilCopies = s2.zones.battlefield.filter(
        (id) => s2.cards[id]?.isToken && s2.cards[id]?.card.name === 'Council of Reeds'
      );
      expect(councilCopies).toHaveLength(1);

      // Cybermen Squadron attacking solo -> creates nonlegendary tapped copy of itself
      let s3 = makePod([cybermen]);
      const cyberId = findCard(s3, 'p1', 'Cybermen Squadron');
      moveCardToZone(s3, cyberId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(s3, 'attacks', { sourceInstanceId: cyberId, actorPlayerId: 'p1', targetPlayerId: 'p2' }, []);
      s3 = resolveAllStack(s3);
      const cyberCopies = s3.zones.battlefield.filter(
        (id) => s3.cards[id]?.isToken && s3.cards[id]?.card.name === 'Cybermen Squadron'
      );
      expect(cyberCopies).toHaveLength(1);
      expect(s3.cards[cyberCopies[0]].tapped).toBe(true);
    });

    it('Finding #2: Face-down Vren, the Relentless does NOT exile dying opponent creatures', () => {
      const vren = makeCard({
        name: 'Vren, the Relentless',
        manaCost: '{2}{U}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Rat Rogue',
        oracleText:
          'Ward {2}\nIf a creature an opponent controls would die, exile it instead.\nAt the beginning of each end step, create X 1/1 black Rat creature tokens, where X is the number of creatures that were exiled under your opponents\' control this turn.',
        colors: ['U', 'B'],
        power: '3',
        toughness: '4',
      });
      const state = makePod([vren]);
      const vrenId = findCard(state, 'p1', 'Vren, the Relentless');
      const oppBearId = findCard(state, 'p2', 'Grizzly Bears');
      moveCardToZone(state, vrenId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[vrenId].faceDown = true;
      moveCardToZone(state, oppBearId, 'battlefield', { toOwnerId: 'p2' });

      moveCardToZone(state, oppBearId, 'graveyard');
      expect(state.cards[oppBearId].zone).toBe('graveyard');
      expect(getOpponentCreaturesExiledThisTurn(state, 'p1')).toBe(0);
    });

    it('Finding #3: Vren Partner/Background anchor stays stable when one commander is cast, and Song of the Dryads creature exiled does NOT count', () => {
      const vren = makeCard({
        name: 'Vren, the Relentless',
        manaCost: '{2}{U}{B}',
        cmc: 4,
        typeLine: 'Legendary Creature — Rat Rogue',
        oracleText: 'If a creature an opponent controls would die, exile it instead.',
        colors: ['U', 'B'],
        power: '3',
        toughness: '4',
      });
      const partner2 = makeCard({
        name: 'Tymna the Weaver',
        manaCost: '{1}{W}{B}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human Cleric',
        oracleText: 'Partner',
        colors: ['W', 'B'],
        power: '2',
        toughness: '2',
      });
      const song = makeCard({
        name: 'Song of the Dryads',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
        colors: ['G'],
      });

      const state = makePod([vren, song], [partner2]);
      const vrenId = findCard(state, 'p1', 'Vren, the Relentless');
      const songId = findCard(state, 'p1', 'Song of the Dryads');
      const p2PartnerId = findCard(state, 'p2', 'Tymna the Weaver');
      state.cards[p2PartnerId].isCommander = true;
      moveCardToZone(state, p2PartnerId, 'command', { toOwnerId: 'p2' });
      moveCardToZone(state, vrenId, 'battlefield', { toOwnerId: 'p1' });

      const p2Bears = Object.values(state.cards)
        .filter((c) => c.ownerId === 'p2' && c.card.name === 'Grizzly Bears')
        .map((c) => c.instanceId);
      const [bear1, bear2, bear3] = p2Bears;
      moveCardToZone(state, bear1, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, bear2, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, bear3, 'battlefield', { toOwnerId: 'p2' });

      // Exile first creature
      moveCardToZone(state, bear1, 'graveyard');
      expect(state.cards[bear1].zone).toBe('exile');
      expect(getOpponentCreaturesExiledThisTurn(state, 'p1')).toBe(1);

      // Cast one of p2's Partner commanders out of command zone mid-turn!
      const p2OriginalCmd = state.zones.command['p2'][0];
      moveCardToZone(state, p2OriginalCmd, 'battlefield', { toOwnerId: 'p2' });

      // Exile second creature — anchor must NOT drift!
      moveCardToZone(state, bear2, 'graveyard');
      expect(state.cards[bear2].zone).toBe('exile');
      expect(getOpponentCreaturesExiledThisTurn(state, 'p1')).toBe(2);

      // Turn bear3 into a non-creature Forest via Song of the Dryads, then exile it -> count MUST stay 2!
      moveCardToZone(state, songId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[songId].attachedTo = bear3;
      moveCardToZone(state, bear3, 'exile');
      expect(getOpponentCreaturesExiledThisTurn(state, 'p1')).toBe(2);
    });

    it('Finding #4: Lucy MacLean never copies an opponent token for that same opponent, and draws ONLY if an opponent creates a token', () => {
      const lucy = makeCard({
        name: 'Lucy MacLean, Positively Armed',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Legendary Creature — Human',
        oracleText:
          "Golden Rule — Whenever a token enters, once each turn, you may have target player other than its controller create a token that's a copy of it, then you draw a card if an opponent created a token this way.",
        colors: ['W'],
        power: '2',
        toughness: '2',
      });

      // Case A: Opponent (p2) creates a token -> p1 gets the copy (NEVER p2!), p1 draws 0 cards
      let s1 = makePod([lucy]);
      const lucy1 = findCard(s1, 'p1', 'Lucy MacLean, Positively Armed');
      moveCardToZone(s1, lucy1, 'battlefield', { toOwnerId: 'p1' });
      const p1HandBefore1 = s1.zones.hands['p1'].length;
      const p2Tok = createTokenCardInstance({
        instanceId: 'tok_opp_lucy',
        controllerId: 'p2',
        name: 'Treasure',
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: 'Token Artifact — Treasure',
        turnNumber: s1.turnNumber,
      });
      s1.cards[p2Tok.instanceId] = p2Tok;
      s1.zones.battlefield.push(p2Tok.instanceId);
      fireTriggers(s1, 'etb', { sourceInstanceId: p2Tok.instanceId, actorPlayerId: 'p2' }, []);
      s1 = resolveAllStack(s1);
      const p1Treasures = s1.zones.battlefield.filter(
        (id) => s1.cards[id]?.controllerId === 'p1' && s1.cards[id]?.card.name === 'Treasure'
      );
      const p2Treasures = s1.zones.battlefield.filter(
        (id) => s1.cards[id]?.controllerId === 'p2' && s1.cards[id]?.card.name === 'Treasure'
      );
      expect(p1Treasures).toHaveLength(1);
      expect(p2Treasures).toHaveLength(1); // p2 did NOT get a second copy!
      expect(s1.zones.hands['p1']).toHaveLength(p1HandBefore1); // no opponent created a token -> 0 draws!

      // Case B: Controller (p1) creates a token -> opponent (p2) gets the copy AND p1 draws 1 card
      let s2 = makePod([lucy]);
      const lucy2 = findCard(s2, 'p1', 'Lucy MacLean, Positively Armed');
      moveCardToZone(s2, lucy2, 'battlefield', { toOwnerId: 'p1' });
      const p1HandBefore2 = s2.zones.hands['p1'].length;
      const p1Tok = createTokenCardInstance({
        instanceId: 'tok_own_lucy',
        controllerId: 'p1',
        name: 'Food',
        power: 0,
        toughness: 0,
        colors: [],
        typeLine: 'Token Artifact — Food',
        turnNumber: s2.turnNumber,
      });
      s2.cards[p1Tok.instanceId] = p1Tok;
      s2.zones.battlefield.push(p1Tok.instanceId);
      fireTriggers(s2, 'etb', { sourceInstanceId: p1Tok.instanceId, actorPlayerId: 'p1' }, []);
      s2 = resolveAllStack(s2);
      const p2Foods = s2.zones.battlefield.filter(
        (id) => s2.cards[id]?.controllerId === 'p2' && s2.cards[id]?.card.name === 'Food'
      );
      expect(p2Foods).toHaveLength(1);
      expect(s2.zones.hands['p1']).toHaveLength(p1HandBefore2 + 1);
    });

    it('Finding #5a/5b/5c/5d/5e: Merry plural artifacts, multi-comma ETB disjunction, Elesh Norn + once-per-turn, Tocasia MV<=3, Anti-Venom was-cast', () => {
      const merry = makeCard({
        name: 'Merry, Warden of Isengard',
        manaCost: '{1}{W}{G}',
        cmc: 3,
        typeLine: 'Legendary Creature — Halfling Advisor',
        oracleText:
          'Whenever one or more artifacts you control enter, create a 1/1 white Soldier creature token with lifelink. This ability triggers only once each turn.',
        colors: ['W', 'G'],
        power: '1',
        toughness: '4',
      });
      const tocasia = makeCard({
        name: "Tocasia's Welcome",
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText:
          'Whenever one or more creatures with mana value 3 or less enter under your control, draw a card. This ability triggers only once each turn.',
        colors: ['W'],
      });
      const bigCreature = makeCard({
        name: 'Colossal Dreadmaw',
        manaCost: '{4}{G}{G}',
        cmc: 6,
        typeLine: 'Creature — Dinosaur',
        oracleText: 'Trample',
        colors: ['G'],
        power: '6',
        toughness: '6',
      });
      const multiCommaCard = makeCard({
        name: 'Artificer, Master of Forms',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Legendary Creature — Artificer',
        oracleText:
          'Whenever an artifact, creature, or enchantment you control enters, draw a card.',
        colors: ['U'],
        power: '2',
        toughness: '2',
      });
      const rhystic = makeCard({
        name: 'Rhystic Study',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
        colors: ['U'],
      });
      const eleshNorn = makeCard({
        name: 'Elesh Norn, Mother of Machines',
        manaCost: '{4}{W}',
        cmc: 5,
        typeLine: 'Legendary Creature — Phyrexian Praetor',
        oracleText:
          "Vigilance\nIf a permanent entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.\nPermanents entering don't cause abilities of permanents your opponents control to trigger.",
        colors: ['W'],
        power: '4',
        toughness: '7',
      });
      const antiVenom = makeCard({
        name: 'Anti-Venom, Horrifying Healer',
        manaCost: '{W}{W}{W}{W}{W}',
        cmc: 5,
        typeLine: 'Legendary Creature — Symbiote Hero',
        oracleText:
          'When Anti-Venom enters, if he was cast, return target creature card from your graveyard to the battlefield.',
        colors: ['W'],
        power: '5',
        toughness: '5',
      });

      const state = makePod(
        [merry, tocasia, bigCreature, multiCommaCard, rhystic, antiVenom],
        [eleshNorn]
      );
      const merryId = findCard(state, 'p1', 'Merry, Warden of Isengard');
      const tocasiaId = findCard(state, 'p1', "Tocasia's Welcome");
      const dreadmawId = findCard(state, 'p1', 'Colossal Dreadmaw');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const solRingId = findCard(state, 'p1', 'Sol Ring');
      const plainsId = findCard(state, 'p1', 'Plains');
      const rhysticId = findCard(state, 'p1', 'Rhystic Study');
      const multiId = findCard(state, 'p1', 'Artificer, Master of Forms');
      const nornId = findCard(state, 'p2', 'Elesh Norn, Mother of Machines');
      const antiVenomId = findCard(state, 'p1', 'Anti-Venom, Horrifying Healer');

      moveCardToZone(state, merryId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, tocasiaId, 'battlefield', { toOwnerId: 'p1' });

      // 5a: Merry does NOT trigger on non-artifact Grizzly Bears; 5d: Tocasia does NOT trigger on MV 6 Dreadmaw!
      moveCardToZone(state, dreadmawId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: dreadmawId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === 'Merry, Warden of Isengard')).toHaveLength(0);
      expect(state.stack.filter((s) => s.cardName === "Tocasia's Welcome")).toHaveLength(0);

      // 5c: Opponent Elesh Norn suppresses Tocasia's Welcome on MV 2 Bear WITHOUT burning its once-per-turn slot!
      moveCardToZone(state, nornId, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === "Tocasia's Welcome")).toHaveLength(0);

      // Remove Elesh Norn in the SAME turn -> Tocasia's Welcome MUST now trigger once on the next MV<=3 creature!
      moveCardToZone(state, nornId, 'graveyard');
      const bear2Id = Object.values(state.cards).find(
        (c) => c.ownerId === 'p1' && c.card.name === 'Grizzly Bears' && c.instanceId !== bearId
      )!.instanceId;
      moveCardToZone(state, bear2Id, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: bear2Id, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === "Tocasia's Welcome")).toHaveLength(1);
      expect(state.stack.filter((s) => s.cardName === 'Merry, Warden of Isengard')).toHaveLength(0);

      // Merry DOES trigger on Sol Ring (artifact)
      moveCardToZone(state, solRingId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: solRingId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === 'Merry, Warden of Isengard')).toHaveLength(1);

      // 5b: Multi-comma disjunction & card-name-with-comma trigger header isolation
      // Matches artifact, creature, AND enchantment; rejects basic land!
      state.stack = [];
      moveCardToZone(state, multiId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, plainsId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, rhysticId, 'battlefield', { toOwnerId: 'p1' });
      const multiCommaEff = {
        id: 'test_multi_comma_etb',
        timing: 'triggered' as const,
        trigger: 'etb' as const,
        actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
        description:
          'Whenever an artifact, creature, or enchantment you control enters, draw a card.',
        tier: 'compiled' as const,
      };
      const multiPerm = state.cards[multiId];
      expect(
        matchesScriptedTrigger(state, multiPerm, multiCommaEff, 'etb', {
          sourceInstanceId: plainsId,
          actorPlayerId: 'p1',
        })
      ).toBe(false);
      expect(
        matchesScriptedTrigger(state, multiPerm, multiCommaEff, 'etb', {
          sourceInstanceId: solRingId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      expect(
        matchesScriptedTrigger(state, multiPerm, multiCommaEff, 'etb', {
          sourceInstanceId: bearId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      expect(
        matchesScriptedTrigger(state, multiPerm, multiCommaEff, 'etb', {
          sourceInstanceId: rhysticId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      // Also verify self-name with comma ("Artificer, Master of Forms") normalizes to `~` before header slicing
      const commaNameSelfEff = {
        id: 'test_comma_name_self_etb',
        timing: 'triggered' as const,
        trigger: 'etb' as const,
        actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
        description: 'When Artificer, Master of Forms enters, create a 1/1 Goblin creature token.',
        tier: 'compiled' as const,
      };
      expect(
        matchesScriptedTrigger(state, multiPerm, commaNameSelfEff, 'etb', {
          sourceInstanceId: multiId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      expect(
        matchesScriptedTrigger(state, multiPerm, commaNameSelfEff, 'etb', {
          sourceInstanceId: bearId,
          actorPlayerId: 'p1',
        })
      ).toBe(false);

      // 5e: Anti-Venom ("if he was cast") does NOT trigger on blink, DOES trigger when enteredFromCast: true
      state.stack = [];
      moveCardToZone(state, antiVenomId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: antiVenomId, actorPlayerId: 'p1' }, []);
      expect(state.stack.filter((s) => s.cardName === 'Anti-Venom, Horrifying Healer')).toHaveLength(0);

      fireTriggers(
        state,
        'etb',
        { sourceInstanceId: antiVenomId, actorPlayerId: 'p1', enteredFromCast: true },
        []
      );
      expect(state.stack.filter((s) => s.cardName === 'Anti-Venom, Horrifying Healer')).toHaveLength(1);
    });

    it('Finding #6: Anikthea exiling a DFC Saga enchantment creates a clean single-face 3/3 black Zombie Enchantment Creature', () => {
      const anikthea = makeCard({
        name: 'Anikthea, Hand of Erebos',
        manaCost: '{2}{W}{B}{G}',
        cmc: 5,
        typeLine: 'Legendary Enchantment Creature — Demigod',
        oracleText:
          "Whenever Anikthea enters or attacks, exile up to one target non-Aura enchantment card from your graveyard. Create a token that's a copy of that card, except it's a 3/3 black Zombie creature in addition to its other types.",
        colors: ['W', 'B', 'G'],
        power: '4',
        toughness: '4',
      });
      const fable: CardData = {
        ...makeCard({
          name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
          manaCost: '{2}{R}',
          cmc: 3,
          typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
          oracleText: 'I — Create a 2/2 red Goblin Shaman creature token.',
          colors: ['R'],
          layout: 'transform',
        }),
        cardFaces: [
          {
            name: 'Fable of the Mirror-Breaker',
            manaCost: '{2}{R}',
            typeLine: 'Enchantment — Saga',
            oracleText: 'I — Create a 2/2 red Goblin Shaman creature token.',
            colors: ['R'],
          },
          {
            name: 'Reflection of Kiki-Jiki',
            manaCost: '',
            typeLine: 'Enchantment Creature — Goblin Shaman',
            oracleText: '{1}, {T}: Create a token copy.',
            colors: ['R'],
            power: '2',
            toughness: '2',
          },
        ],
      };

      let state = makePod([anikthea, fable]);
      const anikId = findCard(state, 'p1', 'Anikthea, Hand of Erebos');
      const fableId = findCard(state, 'p1', 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki');
      moveCardToZone(state, fableId, 'graveyard');
      moveCardToZone(state, anikId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: anikId, actorPlayerId: 'p1' }, []);
      state = resolveAllStack(state);

      expect(state.cards[fableId].zone).toBe('exile');
      const tokenCopy = state.zones.battlefield
        .map((id) => state.cards[id])
        .find((c) => c && c.isToken && c.card.name.includes('Fable of the Mirror-Breaker'));
      expect(tokenCopy).toBeDefined();
      expect(tokenCopy!.card.cardFaces).toBeUndefined();
      expect(tokenCopy!.card.typeLine).not.toContain('//');
      expect(tokenCopy!.card.typeLine).toContain('Enchantment');
      expect(tokenCopy!.card.typeLine).toContain('Creature');
      expect(tokenCopy!.card.typeLine).toContain('Zombie');
      expect(tokenCopy!.card.power).toBe('3');
      expect(tokenCopy!.card.toughness).toBe('3');
      expect(tokenCopy!.card.colors).toEqual(['B']);
    });

    it('Findings #7 & #8 + Advisories: Song of the Dryads protects 0/0, damaged, Serra Avatar, 0-loyalty PW from SBA; detaches Equipment; blocks blocking; stays non-creature over basePowerOverride; crewed Vehicle goadable', () => {
      const song = makeCard({
        name: 'Song of the Dryads',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
        colors: ['G'],
      });
      const serraAvatar = makeCard({
        name: 'Serra Avatar',
        manaCost: '{4}{W}{W}{W}',
        cmc: 7,
        typeLine: 'Creature — Avatar',
        oracleText: "Serra Avatar's power and toughness are each equal to your life total.",
        colors: ['W'],
        power: '*',
        toughness: '*',
      });
      const construct00 = makeCard({
        name: 'Walking Ballista',
        manaCost: '{X}{X}',
        cmc: 0,
        typeLine: 'Artifact Creature — Construct',
        oracleText: '',
        colors: [],
        power: '0',
        toughness: '0',
      });
      const planeswalker = makeCard({
        name: 'Jace Beleren',
        manaCost: '{1}{U}{U}',
        cmc: 3,
        typeLine: 'Legendary Planeswalker — Jace',
        oracleText: '+2: Each player draws a card.',
        colors: ['U'],
        loyalty: '3',
      });
      const equipment = makeCard({
        name: 'Swiftfoot Boots',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Equipment',
        oracleText: 'Equipped creature has hexproof and haste.\nEquip {1}',
        colors: [],
      });
      const vehicle = makeCard({
        name: "Smuggler's Copter",
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Vehicle',
        oracleText: 'Flying\nCrew 1',
        colors: [],
        power: '3',
        toughness: '3',
      });

      const state = makePod([serraAvatar, construct00, planeswalker, equipment, vehicle], [song]);
      const songTemplate = state.cards[findCard(state, 'p2', 'Song of the Dryads')].card;
      const attachSong = (targetId: string, suffix: string) => {
        const sId = `song_${suffix}`;
        state.cards[sId] = {
          ...state.cards[findCard(state, 'p2', 'Song of the Dryads')],
          instanceId: sId,
          card: songTemplate,
          zone: 'battlefield',
          attachedTo: targetId,
        };
        state.zones.battlefield.push(sId);
        return sId;
      };

      const avatarId = findCard(state, 'p1', 'Serra Avatar');
      const constructId = findCard(state, 'p1', 'Walking Ballista');
      const pwId = findCard(state, 'p1', 'Jace Beleren');
      const equipId = findCard(state, 'p1', 'Swiftfoot Boots');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const oppBearId = findCard(state, 'p2', 'Grizzly Bears');
      const vehicleId = findCard(state, 'p1', "Smuggler's Copter");

      moveCardToZone(state, avatarId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, constructId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, pwId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[pwId].counters['loyalty'] = 0; // 0 loyalty!
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[bearId].damageMarked = 5; // lethal damage!
      state.cards[bearId].basePowerOverride = 4; // manual base P/T override!
      state.cards[bearId].baseToughnessOverride = 4;
      moveCardToZone(state, equipId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[equipId].attachedTo = bearId;
      moveCardToZone(state, oppBearId, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, vehicleId, 'battlefield', { toOwnerId: 'p1' });

      // Turn all 4 targets into colorless Forest lands via Song of the Dryads
      attachSong(avatarId, '1');
      attachSong(constructId, '2');
      attachSong(pwId, '3');
      attachSong(bearId, '4');

      // Advisory 7a: Manual basePowerOverride MUST NOT re-add Creature over Song of the Dryads!
      const layers = evaluateContinuousEffects(state, { battlefieldOnly: true });
      expect(layers[bearId].isCreature).toBe(false);
      expect(layers[pwId].isPlaneswalker).toBe(false);

      // Finding #7: All 4 survive SBA (no 0-toughness, no lethal-damage, no 0-loyalty death!), and Equipment detaches!
      runStateBasedActions(state, []);
      expect(state.cards[avatarId].zone).toBe('battlefield');
      expect(state.cards[constructId].zone).toBe('battlefield');
      expect(state.cards[pwId].zone).toBe('battlefield');
      expect(state.cards[bearId].zone).toBe('battlefield');
      expect(state.cards[equipId].attachedTo).toBeUndefined();

      // Finding #8: Song-enchanted creature cannot legally block!
      expect(getBlockIneligibilityReason(state, bearId, oppBearId)).toBe('Not a creature');

      // Advisory 7c: goadCreature works on crewed Vehicle and rejects Song-enchanted non-creature!
      expect(goadCreature(state, bearId, 'p2').goaded).toBe(false);
      expect(goadCreature(state, vehicleId, 'p2').goaded).toBe(false);
      setInternalTag(state.cards[vehicleId], 'crewed_until_eot', String(state.turnNumber));
      expect(goadCreature(state, vehicleId, 'p2').goaded).toBe(true);
    });

    it('Advisory 7b: SET_PLAYER_PREFERENCES turning off manualCombatDamageAssignment reconciles eliminated actor pointers', () => {
      let state = makePod([], [], { threePlayers: true });
      state.players[0].manualCombatDamageAssignment = true;
      state.players[1].life = 20;

      const p1Bear = findCard(state, 'p1', 'Grizzly Bears');
      moveCardToZone(state, p1Bear, 'battlefield', { toOwnerId: 'p1' });
      state.cards[p1Bear].summoningSick = false;
      state.step = 'combat_damage';
      state.phase = 'combat';
      state.activePlayerIndex = 0;
      state.priorityPlayerIndex = 0;
      // Set up active combat + pendingDamageAssignment where p1 is already at 0 life when damage auto-resolves
      state.combat = {
        active: true,
        attackers: [
          {
            attackerId: p1Bear,
            defendingPlayerId: 'p2',
            blockerIds: [],
            blocked: false,
          },
        ],
        blockers: [],
        damageAssigned: false,
      };
      state.players[0].life = 0;
      state.pendingDamageAssignment = {
        id: 'dmg_test_pref',
        playerId: 'p1',
        isFirstStrikeStep: false,
        attackers: [
          {
            attackerId: p1Bear,
            cardName: 'Grizzly Bears',
            power: 2,
            toughness: 2,
            hasTrample: false,
            hasDeathtouch: false,
            hasFirstStrike: false,
            hasDoubleStrike: false,
            hasLifelink: false,
            defendingPlayerId: 'p2',
            defendingPlayerName: 'P2',
            blockers: [],
            defaultAssignment: {
              attackerId: p1Bear,
              blockerOrder: [],
              blockerDamage: {},
            },
          },
        ],
      };

      state = mustApply(state, {
        type: 'SET_PLAYER_PREFERENCES',
        playerId: 'p1',
        manualCombatDamageAssignment: false,
      });
      // p1 died to 0 life -> reconcileEliminatedActorPointers must have advanced active & priority away from eliminated p1!
      expect(state.players[0].eliminated).toBe(true);
      expect(state.players[state.activePlayerIndex].eliminated).toBe(false);
      expect(state.players[state.priorityPlayerIndex].eliminated).toBe(false);
    });

    it('Finding #9: Bounced LKI token in state.cards with zone=hand is NOT redacted to Hidden Card in publicState', () => {
      const state = makePod([]);
      const tok = createTokenCardInstance({
        instanceId: 'tok_lki_bounced',
        controllerId: 'p1',
        name: 'Solemn Simulacrum Copy',
        power: 2,
        toughness: 2,
        colors: [],
        typeLine: 'Token Artifact Creature — Golem',
        turnNumber: state.turnNumber,
      });
      tok.zone = 'hand'; // off-zone LKI kept while LTB trigger is on stack
      state.cards[tok.instanceId] = tok;
      state.stack.push({
        id: 'stk_lki_tok_test',
        kind: 'triggered_ability',
        sourceInstanceId: tok.instanceId,
        controllerId: 'p1',
        cardName: tok.card.name,
        card: tok.card,
        abilityText: 'When this creature leaves the battlefield, draw a card.',
        targets: [],
        automationTier: 'compiled',
        compiledEffects: [],
        createdAtTurn: state.turnNumber,
      });

      const { publicState } = redactGameStateForPublic(state);
      expect(publicState.cards[tok.instanceId]).toBeDefined();
      expect(publicState.cards[tok.instanceId].card.name).toBe('Solemn Simulacrum Copy');
      expect(publicState.cards[tok.instanceId].card.name).not.toBe('Hidden Card');
    });

    it('Finding #10: Attacking creatures you control have vigilance works cleanly even with Song of the Dryads (active layers) on board', () => {
      const song = makeCard({
        name: 'Song of the Dryads',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
        colors: ['G'],
      });
      const braveTheSands = makeCard({
        name: 'Always Vigilant Test',
        manaCost: '{1}{W}',
        cmc: 2,
        typeLine: 'Enchantment',
        oracleText: 'Attacking creatures you control have vigilance.',
        colors: ['W'],
      });

      let state = makePod([braveTheSands], [song]);
      const vigEnchId = findCard(state, 'p1', 'Always Vigilant Test');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const oppBearId = findCard(state, 'p2', 'Grizzly Bears');
      const songId = findCard(state, 'p2', 'Song of the Dryads');

      moveCardToZone(state, vigEnchId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[bearId].summoningSick = false;
      moveCardToZone(state, oppBearId, 'battlefield', { toOwnerId: 'p2' });
      moveCardToZone(state, songId, 'battlefield', { toOwnerId: 'p2' });
      state.cards[songId].attachedTo = oppBearId; // puts active layer effects on board!

      state = advanceToStep(state, 'declare_attackers');
      state = mustApply(state, {
        type: 'DECLARE_ATTACKERS',
        playerId: 'p1',
        attackers: [{ attackerId: bearId, defendingPlayerId: 'p2' }],
      });

      // Must remain UNTAPPED because post-declare layer context + live state.combat see attacking vigilance!
      expect(state.cards[bearId].tapped).toBe(false);
    });

    it('Finding #11: Humility suppresses a transformed DFC anthem back face (no P/T leak)', () => {
      const humility = makeCard({
        name: 'Humility',
        manaCost: '{2}{W}{W}',
        cmc: 4,
        typeLine: 'Enchantment',
        oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
        colors: ['W'],
      });
      const dfcLord: CardData = {
        ...makeCard({
          name: 'Dormant Squire // Awakened Warlord',
          manaCost: '{1}{W}',
          cmc: 2,
          typeLine: 'Creature — Human // Creature — Human Knight',
          oracleText: '',
          colors: ['W'],
          power: '1',
          toughness: '1',
          layout: 'transform',
        }),
        cardFaces: [
          {
            name: 'Dormant Squire',
            manaCost: '{1}{W}',
            typeLine: 'Creature — Human',
            oracleText: '',
            colors: ['W'],
            power: '1',
            toughness: '1',
          },
          {
            name: 'Awakened Warlord',
            manaCost: '',
            typeLine: 'Creature — Human Knight',
            oracleText: 'Other creatures you control get +2/+2.',
            colors: ['W'],
            power: '3',
            toughness: '3',
          },
        ],
      };
      const dfcTokenLord: CardData = {
        ...makeCard({
          name: 'Dormant Token Banner // Awakened Token Banner',
          manaCost: '{1}{W}',
          cmc: 2,
          typeLine: 'Creature — Human // Creature — Human Knight',
          oracleText: '',
          colors: ['W'],
          power: '1',
          toughness: '1',
          layout: 'transform',
        }),
        cardFaces: [
          {
            name: 'Dormant Token Banner',
            manaCost: '{1}{W}',
            typeLine: 'Creature — Human',
            oracleText: '',
            colors: ['W'],
            power: '1',
            toughness: '1',
          },
          {
            name: 'Awakened Token Banner',
            manaCost: '',
            typeLine: 'Creature — Human Knight',
            oracleText: 'Creature tokens you control get +2/+2.',
            colors: ['W'],
            power: '2',
            toughness: '2',
          },
        ],
      };

      const state = makePod([humility, dfcLord, dfcTokenLord]);
      const humId = findCard(state, 'p1', 'Humility');
      const lordId = findCard(state, 'p1', 'Dormant Squire // Awakened Warlord');
      const tokLordId = findCard(state, 'p1', 'Dormant Token Banner // Awakened Token Banner');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const tok = createTokenCardInstance({
        instanceId: 'tok_hum_dfc',
        controllerId: 'p1',
        name: 'Soldier',
        power: 1,
        toughness: 1,
        colors: ['W'],
        typeLine: 'Token Creature — Soldier',
        turnNumber: state.turnNumber,
      });
      state.cards[tok.instanceId] = tok;
      state.zones.battlefield.push(tok.instanceId);

      moveCardToZone(state, lordId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[lordId].activeFaceIndex = 1; // transformed onto compiled anthem back face!
      moveCardToZone(state, tokLordId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[tokLordId].activeFaceIndex = 1; // transformed onto dynamicRuntime oracle anthem back face!
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });

      // Without Humility: bear gets +2/+2 -> 4/4, Soldier token gets +2/+2 + +2/+2 -> 5/5
      expect(getEffectivePowerToughness(state, bearId)?.power).toBe(4);
      expect(getEffectivePowerToughness(state, tok.instanceId)?.power).toBe(5);

      // With Humility: BOTH transformed DFC anthems lose abilities -> bear & token are strictly 1/1 (NO back-face leak!)
      moveCardToZone(state, humId, 'battlefield', { toOwnerId: 'p1' });
      const ptUnderHumility = getEffectivePowerToughness(state, bearId);
      const tokPtUnderHumility = getEffectivePowerToughness(state, tok.instanceId);
      expect(ptUnderHumility?.power).toBe(1);
      expect(ptUnderHumility?.toughness).toBe(1);
      expect(tokPtUnderHumility?.power).toBe(1);
      expect(tokPtUnderHumility?.toughness).toBe(1);

      // Also verify DFC / cross-card cache key uniqueness in dynamicStaticMetaByText:
      // Two cards sharing identical active face name/typeLine/oracleText on face 1 but different top-level `oracleText`
      // (e.g. normal card vs DFC with front-face Eminence) must NEVER poison each other's cached metadata!
      const plainFaceMatch = makeCard({
        name: 'Shared Face Name',
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Creature — Human',
        oracleText: '',
        colors: [],
        power: '2',
        toughness: '2',
      });
      const dfcFaceMatch: CardData = {
        ...makeCard({
          name: 'Shared Front // Shared Face Name',
          manaCost: '{2}',
          cmc: 2,
          typeLine: 'Creature — Human // Creature — Human',
          oracleText: 'Creature tokens you control get +3/+3.',
          colors: [],
          power: '2',
          toughness: '2',
          layout: 'transform',
        }),
        cardFaces: [
          {
            name: 'Shared Front',
            manaCost: '{2}',
            typeLine: 'Creature — Human',
            oracleText: 'Creature tokens you control get +3/+3.',
            colors: [],
            power: '2',
            toughness: '2',
          },
          {
            name: 'Shared Face Name',
            manaCost: '',
            typeLine: 'Creature — Human',
            oracleText: '',
            colors: [],
            power: '2',
            toughness: '2',
          },
        ],
      };
      const state2 = makePod([plainFaceMatch, dfcFaceMatch]);
      const plainId = findCard(state2, 'p1', 'Shared Face Name');
      const dfcMatchId = findCard(state2, 'p1', 'Shared Front // Shared Face Name');
      const tok2 = createTokenCardInstance({
        instanceId: 'tok_key_collision_test',
        controllerId: 'p1',
        name: 'Soldier',
        power: 1,
        toughness: 1,
        colors: ['W'],
        typeLine: 'Token Creature — Soldier',
        turnNumber: state2.turnNumber,
      });
      state2.cards[tok2.instanceId] = tok2;
      state2.zones.battlefield.push(tok2.instanceId);
      moveCardToZone(state2, plainId, 'battlefield', { toOwnerId: 'p1' });
      expect(getEffectivePowerToughness(state2, tok2.instanceId)?.power).toBe(1);
      moveCardToZone(state2, dfcMatchId, 'battlefield', { toOwnerId: 'p1' });
      // Front face (activeFaceIndex undefined) has "+3/+3 to creature tokens" -> token is 4/4!
      expect(getEffectivePowerToughness(state2, tok2.instanceId)?.power).toBe(4);
      // Transform to back face (empty oracle text) -> token drops cleanly back to 1/1!
      state2.cards[dfcMatchId].activeFaceIndex = 1;
      expect(getEffectivePowerToughness(state2, tok2.instanceId)?.power).toBe(1);
    });

    it('Finding #12: Large 25-permanent board immediately reflects middle-of-battlefield swaps and DFC face flips (zero stale cache)', () => {
      const dfcGoblinLord: CardData = {
        ...makeCard({
          name: 'Quiet Goblin // Goblin Bannerlord',
          manaCost: '{1}{R}',
          cmc: 2,
          typeLine: 'Creature — Goblin // Creature — Goblin Warrior',
          oracleText: '',
          colors: ['R'],
          power: '1',
          toughness: '1',
          layout: 'transform',
        }),
        cardFaces: [
          {
            name: 'Quiet Goblin',
            manaCost: '{1}{R}',
            typeLine: 'Creature — Goblin',
            oracleText: '',
            colors: ['R'],
            power: '1',
            toughness: '1',
          },
          {
            name: 'Goblin Bannerlord',
            manaCost: '',
            typeLine: 'Creature — Goblin Warrior',
            oracleText: 'Other Goblins you control get +1/+1.',
            colors: ['R'],
            power: '2',
            toughness: '2',
          },
        ],
      };
      const goblinTarget = makeCard({
        name: 'Raging Goblin',
        manaCost: '{R}',
        cmc: 1,
        typeLine: 'Creature — Goblin Berserker',
        oracleText: 'Haste',
        colors: ['R'],
        power: '1',
        toughness: '1',
        keywords: ['Haste'],
      });
      const flyingGrant = makeCard({
        name: 'Sky Banner Test',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText: 'Goblins you control have flying.',
        colors: ['U'],
      });

      const state = makePod([dfcGoblinLord, goblinTarget, flyingGrant]);
      const dfcId = findCard(state, 'p1', 'Quiet Goblin // Goblin Bannerlord');
      const gobId = findCard(state, 'p1', 'Raging Goblin');
      const flyId = findCard(state, 'p1', 'Sky Banner Test');

      // Populate 25 permanents so any >=16 or >=20 threshold cache would have engaged
      moveCardToZone(state, gobId, 'battlefield', { toOwnerId: 'p1' });
      for (let i = 0; i < 12; i++) {
        const tok = createTokenCardInstance({
          instanceId: `pad_tok_a_${i}`,
          controllerId: 'p1',
          name: 'Insect',
          power: 1,
          toughness: 1,
          colors: ['G'],
          typeLine: 'Token Creature — Insect',
          turnNumber: state.turnNumber,
        });
        state.cards[tok.instanceId] = tok;
        state.zones.battlefield.push(tok.instanceId);
      }
      moveCardToZone(state, dfcId, 'battlefield', { toOwnerId: 'p1' });
      for (let i = 0; i < 12; i++) {
        const tok = createTokenCardInstance({
          instanceId: `pad_tok_b_${i}`,
          controllerId: 'p1',
          name: 'Insect',
          power: 1,
          toughness: 1,
          colors: ['G'],
          typeLine: 'Token Creature — Insect',
          turnNumber: state.turnNumber,
        });
        state.cards[tok.instanceId] = tok;
        state.zones.battlefield.push(tok.instanceId);
      }

      expect(state.zones.battlefield.length).toBeGreaterThanOrEqual(25);
      expect(getEffectivePowerToughness(state, gobId)?.power).toBe(1);
      expect(getEffectiveKeywords(state, gobId)).not.toContain('Flying');

      // 1. Flip DFC in place (same bf.length, firstId, lastId, actionSequence, log.length!)
      state.cards[dfcId].activeFaceIndex = 1;
      expect(getEffectivePowerToughness(state, gobId)?.power).toBe(2);

      // 2. Swap middle slot in place (preserving bf.length, firstId, lastId, actionSequence, log.length!)
      const midIdx = 5;
      const oldMidId = state.zones.battlefield[midIdx];
      state.cards[flyId].zone = 'battlefield';
      state.cards[flyId].controllerId = 'p1';
      state.zones.battlefield[midIdx] = flyId;
      delete state.cards[oldMidId];
      expect(getEffectiveKeywords(state, gobId)).toContain('Flying');
    });

    it('Round 2 Final Polish: crewed Vehicle under Song of the Dryads stays non-creature (mustAttack=false), and compound/non-Aura/Vehicle ETB matchers are exact', () => {
      const song = makeCard({
        name: 'Song of the Dryads',
        manaCost: '{2}{G}',
        cmc: 3,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
        colors: ['G'],
      });
      const copter = makeCard({
        name: "Smuggler's Copter",
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Vehicle',
        oracleText: 'Flying\nCrew 1',
        colors: [],
        power: '3',
        toughness: '3',
      });
      const artCreature = makeCard({
        name: 'Ornithopter',
        manaCost: '{0}',
        cmc: 0,
        typeLine: 'Artifact Creature — Thopter',
        oracleText: 'Flying',
        colors: [],
        power: '0',
        toughness: '2',
      });
      const rhystic = makeCard({
        name: 'Rhystic Study',
        manaCost: '{2}{U}',
        cmc: 3,
        typeLine: 'Enchantment',
        oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
        colors: ['U'],
      });
      const rancor = makeCard({
        name: 'Rancor',
        manaCost: '{G}',
        cmc: 1,
        typeLine: 'Enchantment — Aura',
        oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.',
        colors: ['G'],
      });
      const watcher = makeCard({
        name: 'Trigger Watcher',
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Creature — Human',
        oracleText: '',
        colors: ['W'],
        power: '2',
        toughness: '2',
      });

      const state = makePod([copter, artCreature, rhystic, rancor, watcher], [song]);
      const copterId = findCard(state, 'p1', "Smuggler's Copter");
      const thopterId = findCard(state, 'p1', 'Ornithopter');
      const bearId = findCard(state, 'p1', 'Grizzly Bears');
      const rhysticId = findCard(state, 'p1', 'Rhystic Study');
      const rancorId = findCard(state, 'p1', 'Rancor');
      const watcherId = findCard(state, 'p1', 'Trigger Watcher');
      const songId = findCard(state, 'p2', 'Song of the Dryads');

      // 1. Crewed Smuggler's Copter (goaded) enchanted by Song of the Dryads -> isCreature: false, mustAttack: false
      moveCardToZone(state, copterId, 'battlefield', { toOwnerId: 'p1' });
      state.cards[copterId].summoningSick = false;
      setInternalTag(state.cards[copterId], 'crewed_until_eot', String(state.turnNumber));
      expect(goadCreature(state, copterId, 'p2').goaded).toBe(true);
      moveCardToZone(state, songId, 'battlefield', { toOwnerId: 'p2' });
      state.cards[songId].attachedTo = copterId;

      const layers = evaluateContinuousEffects(state, { battlefieldOnly: true });
      expect(layers[copterId].isCreature).toBe(false);
      expect(getGoadConstraints(state, copterId).mustAttack).toBe(false);
      expect(validateGoadAttackDeclarations(state, 'p1', []).ok).toBe(true);

      // Put test ETB subjects on board
      moveCardToZone(state, watcherId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, bearId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, thopterId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, rhysticId, 'battlefield', { toOwnerId: 'p1' });
      moveCardToZone(state, rancorId, 'battlefield', { toOwnerId: 'p1' });
      const watcherPerm = state.cards[watcherId];

      // 2. "Whenever ~ or another artifact creature you control enters, draw a card." -> rejects Grizzly Bears, accepts Ornithopter
      const compoundArtCreaEff = {
        id: 'test_compound_art_crea',
        timing: 'triggered' as const,
        trigger: 'etb' as const,
        actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
        description: 'Whenever Trigger Watcher or another artifact creature you control enters, draw a card.',
        tier: 'compiled' as const,
      };
      expect(
        matchesScriptedTrigger(state, watcherPerm, compoundArtCreaEff, 'etb', {
          sourceInstanceId: bearId,
          actorPlayerId: 'p1',
        })
      ).toBe(false);
      expect(
        matchesScriptedTrigger(state, watcherPerm, compoundArtCreaEff, 'etb', {
          sourceInstanceId: thopterId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);

      // 3. "Whenever a non-Aura enchantment you control enters, draw a card." -> accepts Rhystic Study, rejects Rancor
      const nonAuraEnchEff = {
        id: 'test_non_aura_ench',
        timing: 'triggered' as const,
        trigger: 'etb' as const,
        actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
        description: 'Whenever a non-Aura enchantment you control enters, draw a card.',
        tier: 'compiled' as const,
      };
      expect(
        matchesScriptedTrigger(state, watcherPerm, nonAuraEnchEff, 'etb', {
          sourceInstanceId: rhysticId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      expect(
        matchesScriptedTrigger(state, watcherPerm, nonAuraEnchEff, 'etb', {
          sourceInstanceId: rancorId,
          actorPlayerId: 'p1',
        })
      ).toBe(false);

      // 4. "Whenever a creature or Vehicle you control enters, draw a card." -> accepts Grizzly Bears AND Smuggler's Copter
      const creaOrVehEff = {
        id: 'test_crea_or_veh',
        timing: 'triggered' as const,
        trigger: 'etb' as const,
        actions: [{ type: 'draw' as const, amount: 1, target: 'self' as const }],
        description: 'Whenever a creature or Vehicle you control enters, draw a card.',
        tier: 'compiled' as const,
      };
      expect(
        matchesScriptedTrigger(state, watcherPerm, creaOrVehEff, 'etb', {
          sourceInstanceId: bearId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      expect(
        matchesScriptedTrigger(state, watcherPerm, creaOrVehEff, 'etb', {
          sourceInstanceId: copterId,
          actorPlayerId: 'p1',
        })
      ).toBe(true);
      expect(
        matchesScriptedTrigger(state, watcherPerm, creaOrVehEff, 'etb', {
          sourceInstanceId: rhysticId,
          actorPlayerId: 'p1',
        })
      ).toBe(false);
    });
  });
});
