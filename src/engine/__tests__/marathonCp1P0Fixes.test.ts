import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import {
  createTokenCardInstance,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  isActiveCreature,
} from '../cardUtils';
import { fireTriggers, resolveTopOfStack } from '../effects';
import { evaluateContinuousEffects } from '../layers';
import {
  createStormCopies,
  getGoadConstraints,
  goadCreature,
  validateGoadAttackDeclarations,
} from '../mechanics';
import { applyAction, createGame } from '../reducer';
import { moveCardToZone, runStateBasedActions } from '../sba';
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

    it('Wedding Ring (pod 397): gives opponent 1 token copy when cast, and the token copy does NOT re-trigger ETB', () => {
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
      moveCardToZone(state, ringId, 'battlefield', { toOwnerId: 'p1' });
      fireTriggers(state, 'etb', { sourceInstanceId: ringId, actorPlayerId: 'p1' }, []);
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
});
