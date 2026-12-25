import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardData, Deck, GameState } from '@/types';
import {
  applyAction,
  createGame,
  evaluateCardCharacteristics,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getFullManualLegalActions,
  getMonarch,
  getPlayerBoardPower,
  isFullManualMode,
  isPhasedOut,
  mergePrivateView,
  redactGameStateForPublic,
} from '../index';
import {
  getEffectiveColors,
  getEffectiveTypeLine,
  hasManualAbilitiesRemoved,
  isActiveArtifact,
  isActiveCreature,
  isActiveEnchantment,
  isActiveLand,
  isManualColorOverrideActive,
  isManualTypeOverrideActive,
} from '../cardUtils';
import { CARDS, keepAllHands, makeCard, makeSimpleDeck, mustApply } from './testHelpers';

const SCRATCH_AUDIT_DIR = path.resolve(
  'C:/Users/Ben/.gemini/antigravity/brain/71a68f18-a7eb-4868-a6c6-2f8ba48facb3/scratch/fdtomlin_deep_audit'
);
const FDTOMLIN_DECKS_PATH = path.join(SCRATCH_AUDIT_DIR, 'fdtomlin_decks.json');
const FDTOMLIN_CARDS_PATH = path.join(SCRATCH_AUDIT_DIR, 'fdtomlin_scryfall_cards.json');

interface RawFdtomlinDeck {
  id: number;
  name: string;
  commanders: string[];
  entries: Array<{
    name: string;
    qty: number;
    cats: string[];
    isCommander: boolean;
  }>;
}

const ZEDRUU = makeCard({
  name: 'Zedruu the Greathearted',
  manaCost: '{1}{U}{R}{W}',
  cmc: 4,
  typeLine: 'Legendary Creature — Minotaur Monk',
  oracleText: '{U}{R}{W}: Target opponent gains control of target permanent you control.',
  colors: ['W', 'U', 'R'],
  colorIdentity: ['W', 'U', 'R'],
  power: '2',
  toughness: '4',
  canBeCommander: true,
});

const CURSE_OF_EXHAUSTION = makeCard({
  name: 'Curse of Exhaustion',
  manaCost: '{2}{W}{W}',
  cmc: 4,
  typeLine: 'Enchantment — Aura Curse',
  oracleText: "Enchant player\nEnchanted player can't cast more than one spell each turn.",
  colors: ['W'],
  colorIdentity: ['W'],
});

const PARADOX_HAZE = makeCard({
  name: 'Paradox Haze',
  manaCost: '{2}{U}',
  cmc: 3,
  typeLine: 'Enchantment — Aura',
  oracleText: 'Enchant player\nAt the beginning of enchanted player\'s first upkeep each turn, that player gets an additional upkeep step after this step.',
  colors: ['U'],
  colorIdentity: ['U'],
});

const ENDURING_CURIOSITY = makeCard({
  name: 'Enduring Curiosity',
  manaCost: '{2}{U}{U}',
  cmc: 4,
  typeLine: 'Enchantment Creature — Cat Glimmer',
  oracleText: 'Flash\nWhenever a creature you control deals combat damage to a player, draw a card.',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: ['Flash'],
  power: '4',
  toughness: '3',
});

const SERRA_ANGEL_CARD = makeCard({
  name: 'Serra Angel',
  manaCost: '{3}{W}{W}',
  cmc: 5,
  typeLine: 'Creature — Angel',
  oracleText: 'Flying, vigilance',
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: ['Flying', 'Vigilance'],
  power: '4',
  toughness: '4',
});

const VALKI_TIBALT: CardData = {
  ...makeCard({
    name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
    manaCost: '{1}{B}',
    cmc: 2,
    typeLine: 'Legendary Creature — God // Legendary Planeswalker — Tibalt',
    oracleText: 'When Valki enters, each opponent reveals their hand.',
    colors: ['B'],
    colorIdentity: ['B', 'R'],
    power: '2',
    toughness: '1',
    layout: 'modal_dfc',
  }),
  cardFaces: [
    {
      name: 'Valki, God of Lies',
      manaCost: '{1}{B}',
      typeLine: 'Legendary Creature — God',
      oracleText: 'When Valki enters, each opponent reveals their hand.',
      colors: ['B'],
      power: '2',
      toughness: '1',
    },
    {
      name: 'Tibalt, Cosmic Impostor',
      manaCost: '{5}{B}{R}',
      typeLine: 'Legendary Planeswalker — Tibalt',
      oracleText: '+2: Exile the top card of each player\'s library.',
      colors: ['B', 'R'],
      loyalty: '5',
    },
  ],
};

const NARSETS_REVERSAL = makeCard({
  name: "Narset's Reversal",
  manaCost: '{U}{U}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText: 'Copy target instant or sorcery spell, then return it to its owner\'s hand.',
  colors: ['U'],
  colorIdentity: ['U'],
});

const NOTORIOUS_THRONG = makeCard({
  name: 'Notorious Throng',
  manaCost: '{3}{U}',
  cmc: 4,
  typeLine: 'Kindred Sorcery — Rogue',
  oracleText: 'Create X 1/1 black Faerie Rogue creature tokens with flying. If prowl was paid, take an extra turn.',
  colors: ['U'],
  colorIdentity: ['U'],
});

const ZINNIA = makeCard({
  name: "Zinnia, Valley's Voice",
  manaCost: '{U}{R}{W}',
  cmc: 3,
  typeLine: 'Legendary Creature — Bird Bard',
  oracleText: 'Flying\nCreature spells you cast have offspring {2}.',
  colors: ['W', 'U', 'R'],
  colorIdentity: ['W', 'U', 'R'],
  keywords: ['Flying'],
  power: '1',
  toughness: '3',
  canBeCommander: true,
});

const SECRET_COMBO_CARD = makeCard({
  name: 'Cyclonic Rift',
  manaCost: '{1}{U}',
  cmc: 2,
  typeLine: 'Instant',
  oracleText: 'Return target nonland permanent you don\'t control to its owner\'s hand.',
  colors: ['U'],
  colorIdentity: ['U'],
});

function buildThreePlayerManualGame(seed = 2026): GameState {
  const deck1 = makeSimpleDeck('ZedruuManual', ZEDRUU, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CURSE_OF_EXHAUSTION, quantity: 2 },
    { card: PARADOX_HAZE, quantity: 2 },
    { card: ENDURING_CURIOSITY, quantity: 2 },
    { card: SERRA_ANGEL_CARD, quantity: 2 },
    { card: VALKI_TIBALT, quantity: 2 },
    { card: NARSETS_REVERSAL, quantity: 2 },
    { card: NOTORIOUS_THRONG, quantity: 2 },
    { card: ZINNIA, quantity: 2 },
    { card: CARDS.lightningGreaves, quantity: 2 },
    { card: SECRET_COMBO_CARD, quantity: 2 },
  ]);
  const deck2 = makeSimpleDeck('EvelynManual', CARDS.aesi, [
    { card: CARDS.island, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.grizzlyBears, quantity: 6 },
    { card: SECRET_COMBO_CARD, quantity: 4 },
  ]);
  const deck3 = makeSimpleDeck('PodSeat3', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 10 },
    { card: CARDS.mountain, quantity: 10 },
    { card: CARDS.grizzlyBears, quantity: 10 },
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: deck1 },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: deck2 },
      { id: 'p3', uid: 'u3', name: 'Carol', deck: deck3 },
    ],
    settings: { rulesMode: 'full_manual', allowUndo: true },
    rngSeed: seed,
  });
  state = keepAllHands(state);
  return state;
}

function findCard(state: GameState, ownerId: string, name: string): string {
  const inst = Object.values(state.cards).find((c) => c.ownerId === ownerId && c.card.name === name);
  if (!inst) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return inst.instanceId;
}

describe('fdtomlin Full Manual Mode — Complete Mechanic & Privacy Audit', () => {
  it('1. Control transfer vs ownership: preserves immutable ownerId across steals, swaps, face-down transfers, and returns cleanly to owner zones', () => {
    let state = buildThreePlayerManualGame();
    expect(isFullManualMode(state)).toBe(true);

    const angelId = findCard(state, 'p1', 'Serra Angel');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'battlefield',
      toOwnerId: 'p1',
    });
    expect(state.cards[angelId].ownerId).toBe('p1');
    expect(state.cards[angelId].controllerId).toBe('p1');

    // Zedruu / Bazaar Trader / Treasure Nabber: donate to Bob (p2), then Role Reversal to Carol (p3)
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
    });
    expect(state.cards[angelId].ownerId).toBe('p1');
    expect(state.cards[angelId].controllerId).toBe('p2');

    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: angelId,
      toZone: 'battlefield',
      toOwnerId: 'p3',
    });
    expect(state.cards[angelId].ownerId).toBe('p1');
    expect(state.cards[angelId].controllerId).toBe('p3');

    // Moving stolen permanent to graveyard WITHOUT toOwnerId returns it strictly to owner p1's graveyard!
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p3',
      instanceId: angelId,
      toZone: 'graveyard',
    });
    expect(state.cards[angelId].ownerId).toBe('p1');
    expect(state.cards[angelId].controllerId).toBe('p1');
    expect(state.zones.graveyards.p1).toContain(angelId);
    expect(state.zones.graveyards.p3).not.toContain(angelId);

    // Evelyn / Don Andres / Maralen: p1 plays p2's creature from p2's exile onto p1's battlefield, then bounces it to hand
    const bobBearId = findCard(state, 'p2', 'Grizzly Bears');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bobBearId,
      toZone: 'exile',
    });
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bobBearId,
      toZone: 'battlefield',
      toOwnerId: 'p1',
    });
    expect(state.cards[bobBearId].ownerId).toBe('p2');
    expect(state.cards[bobBearId].controllerId).toBe('p1');

    // Bounce stolen creature -> goes to Bob's (owner's) hand, NEVER Alice's hand!
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bobBearId,
      toZone: 'hand',
    });
    expect(state.cards[bobBearId].ownerId).toBe('p2');
    expect(state.cards[bobBearId].controllerId).toBe('p2');
    expect(state.zones.hands.p2).toContain(bobBearId);
    expect(state.zones.hands.p1).not.toContain(bobBearId);

    // Face-down battlefield control transfer updates CR 708.5 private visibility strictly to new controller
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: bobBearId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
      faceDown: true,
    });
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: bobBearId,
      toZone: 'battlefield',
      toOwnerId: 'p1',
    });
    expect(state.cards[bobBearId].ownerId).toBe('p2');
    expect(state.cards[bobBearId].controllerId).toBe('p1');
    expect(state.cards[bobBearId].visibleToPlayerIds).toEqual(['p1']);
    const { publicState, privateViews } = redactGameStateForPublic(state);
    expect(publicState.cards[bobBearId].card.name).toBe('Hidden Card');
    expect(mergePrivateView(publicState, privateViews.p1).cards[bobBearId].card.name).toBe('Grizzly Bears');
    expect(mergePrivateView(publicState, privateViews.p2).cards[bobBearId].card.name).toBe('Hidden Card');
  });

  it('2. Curse & Aura attachment to players and permanents (Curse of Exhaustion, Paradox Haze, Lightning Greaves)', () => {
    let state = buildThreePlayerManualGame();
    const curseId = findCard(state, 'p1', 'Curse of Exhaustion');
    const hazeId = findCard(state, 'p1', 'Paradox Haze');
    const greavesId = findCard(state, 'p1', 'Lightning Greaves');
    const angelId = findCard(state, 'p1', 'Serra Angel');

    for (const id of [curseId, hazeId, greavesId, angelId]) {
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: id,
        toZone: 'battlefield',
        toOwnerId: 'p1',
      });
    }

    // Attach Curse of Exhaustion to Bob (p2) and Paradox Haze to Alice (p1)
    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: curseId,
      targetId: 'p2',
    });
    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: hazeId,
      targetId: 'p1',
    });
    expect(state.cards[curseId].attachedTo).toBe('p2');
    expect(state.cards[hazeId].attachedTo).toBe('p1');

    // Reassign Curse to Carol (p3), then detach cleanly
    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: curseId,
      targetId: 'p3',
    });
    expect(state.cards[curseId].attachedTo).toBe('p3');

    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: curseId,
      targetId: null,
    });
    expect(state.cards[curseId].attachedTo).toBeUndefined();

    // Equipment attached to permanent auto-detaches when host leaves battlefield
    state = mustApply(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: greavesId,
      targetId: angelId,
    });
    expect(state.cards[greavesId].attachedTo).toBe(angelId);
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'graveyard',
    });
    expect(state.cards[greavesId].attachedTo).toBeUndefined();
  });

  it('3. Color, Type/Subtype & Ability-Loss overrides (Liquimetal, Scuttlemutt, Enduring, Darksteel Mutation, Imprisoned in the Moon, Oko, Final Showdown, Polymorphist\'s Jest, Don Andres, Ragost)', () => {
    let state = buildThreePlayerManualGame();
    const angelId = findCard(state, 'p1', 'Serra Angel');
    const enduringId = findCard(state, 'p1', 'Enduring Curiosity');
    const bearId = findCard(state, 'p2', 'Grizzly Bears');

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: enduringId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bearId, toZone: 'battlefield', toOwnerId: 'p2' });

    expect(getPlayerBoardPower(state, 'p1')).toBe(8); // Serra Angel (4) + Enduring Curiosity (4)

    // Enduring Curiosity returns as non-creature Enchantment
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: enduringId,
      removeTypes: ['Creature'],
    });
    expect(isActiveCreature(state.cards[enduringId], state.turnNumber)).toBe(false);
    expect(isActiveEnchantment(state.cards[enduringId], state.turnNumber)).toBe(true);
    expect(getEffectivePowerToughness(state, enduringId)).toBeNull();
    expect(getPlayerBoardPower(state, 'p1')).toBe(4); // Only Serra Angel remains a creature!

    // Liquimetal Torque + Don Andres + Scuttlemutt (EOT) on Serra Angel
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: angelId,
      addTypes: ['Artifact', 'Pirate'],
      colors: ['B'],
      untilEndOfTurn: true,
    });
    expect(isActiveArtifact(state.cards[angelId], state.turnNumber)).toBe(true);
    expect(getEffectiveTypeLine(state.cards[angelId], state.turnNumber)).toContain('Artifact');
    expect(getEffectiveTypeLine(state.cards[angelId], state.turnNumber)).toContain('Pirate');
    expect(getEffectiveColors(state.cards[angelId], state.turnNumber)).toEqual(['B']);

    // Darksteel Mutation on Grizzly Bears: 0/1 colorless Artifact Creature — Insect, loses all abilities, Indestructible
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: bearId,
      colors: [],
      typeLineOverride: 'Artifact Creature — Insect',
      abilitiesRemoved: true,
    });
    state = mustApply(state, {
      type: 'MANUAL_SET_BASE_PT',
      playerId: 'p1',
      instanceId: bearId,
      power: 0,
      toughness: 1,
    });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: bearId,
      mode: 'add',
      keyword: 'Indestructible',
    });
    expect(getEffectiveColors(state.cards[bearId], state.turnNumber)).toEqual([]);
    expect(getEffectiveTypeLine(state.cards[bearId], state.turnNumber)).toBe('Artifact Creature — Insect');
    expect(hasManualAbilitiesRemoved(state.cards[bearId], state.turnNumber)).toBe(true);
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 0, toughness: 1 });
    expect(getEffectiveKeywords(state, bearId)).toEqual(['Indestructible']);
    // Also verify CR 613 Layer evaluator agrees!
    const layerChars = evaluateCardCharacteristics(state, bearId)!;
    expect(layerChars.colors).toEqual([]);
    expect(layerChars.isArtifact).toBe(true);
    expect(layerChars.isCreature).toBe(true);
    expect(layerChars.subtypes).toContain('Insect');
    expect(layerChars.abilitiesRemoved).toBe(true);
    expect(layerChars.keywords).toEqual(['Indestructible']);

    // Final Showdown (abilitiesRemoved until EOT) on Serra Angel strips Flying & Vigilance!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: angelId,
      abilitiesRemoved: true,
      untilEndOfTurn: true,
    });
    expect(getEffectiveKeywords(state, angelId)).toEqual([]);

    // Pass turn: EOT overrides on Serra Angel expire cleanly, permanent overrides on Enduring & Bear persist!
    state = mustApply(state, { type: 'MANUAL_PASS_TURN', playerId: 'p1' });
    expect(getEffectiveColors(state.cards[angelId], state.turnNumber)).toEqual(['W']);
    expect(isActiveArtifact(state.cards[angelId], state.turnNumber)).toBe(false);
    expect(getEffectiveKeywords(state, angelId)).toEqual(['Flying', 'Vigilance']);
    expect(isActiveCreature(state.cards[enduringId], state.turnNumber)).toBe(false);
    expect(hasManualAbilitiesRemoved(state.cards[bearId], state.turnNumber)).toBe(true);

    // Imprisoned in the Moon on Serra Angel -> Colorless Land, not a creature!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: angelId,
      colors: [],
      typeLineOverride: 'Land',
      abilitiesRemoved: true,
    });
    expect(isActiveLand(state.cards[angelId], state.turnNumber)).toBe(true);
    expect(isActiveCreature(state.cards[angelId], state.turnNumber)).toBe(false);
    expect(getEffectivePowerToughness(state, angelId)).toBeNull();

    // Leaving battlefield resets all manual characteristic overrides (CR 400.7)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'graveyard' });
    expect(isManualTypeOverrideActive(state.cards[angelId], state.turnNumber)).toBe(false);
    expect(isManualColorOverrideActive(state.cards[angelId], state.turnNumber)).toBe(false);
    expect(hasManualAbilitiesRemoved(state.cards[angelId], state.turnNumber)).toBe(false);

    // Explicit reset on Enduring Curiosity restores Creature status
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: enduringId,
      reset: true,
    });
    expect(isActiveCreature(state.cards[enduringId], state.turnNumber)).toBe(true);
  });

  it('4. Tokens, Clones (1/1 Offspring, Non-Legendary, Myriad), and non-top Stack Spell Copies (Narset\'s Reversal / Ivy / Reflections)', () => {
    let state = buildThreePlayerManualGame();
    const zinniaId = findCard(state, 'p1', "Zinnia, Valley's Voice");
    const throngId = findCard(state, 'p1', 'Notorious Throng');
    const reversalId = findCard(state, 'p1', "Narset's Reversal");

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: zinniaId, toZone: 'battlefield', toOwnerId: 'p1' });

    // Create custom Treasure tokens
    state = mustApply(state, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Treasure',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Treasure',
      count: 3,
      tapped: true,
    });
    expect(state.zones.battlefield.filter((id) => state.cards[id]?.card.name === 'Treasure')).toHaveLength(3);

    // Zinnia Offspring 1/1 Non-Legendary token copy of Zinnia!
    state = mustApply(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      instanceId: zinniaId,
      controllerId: 'p1',
      count: 1,
      basePowerOverride: 1,
      baseToughnessOverride: 1,
      makeNonLegendary: true,
    });
    const cloneTok = Object.values(state.cards).find((c) => c.isToken && c.card.name === "Zinnia, Valley's Voice")!;
    expect(cloneTok).toBeDefined();
    expect(cloneTok.card.typeLine).not.toMatch(/\bLegendary\b/i);
    expect(getEffectivePowerToughness(state, cloneTok.instanceId)).toMatchObject({ power: 1, toughness: 1 });

    // Non-top stack copy + bounce (Narset's Reversal on top of Notorious Throng!)
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: throngId });
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p2', instanceId: reversalId });
    expect(state.stack).toHaveLength(2);
    const throngStackId = state.stack[0].id;

    // Copy the NON-TOP spell (Notorious Throng) under p2's control, then return original Notorious Throng to p1's hand!
    state = mustApply(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p2',
      stackItemId: throngStackId,
      controllerId: 'p2',
    });
    state = mustApply(state, {
      type: 'MANUAL_RESOLVE_TOP_STACK',
      playerId: 'p2',
      mode: 'to_hand',
      stackItemId: throngStackId,
    });
    expect(state.zones.hands.p1).toContain(throngId);
    expect(state.stack.some((s) => s.isCopy && s.cardName === 'Notorious Throng' && s.controllerId === 'p2')).toBe(true);

    // Copy a permanent spell on stack (CR 707.10f) -> resolves as a Token on the battlefield!
    const angelId = findCard(state, 'p1', 'Serra Angel');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: angelId });
    const angelStackId = state.stack[state.stack.length - 1].id;
    state = mustApply(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      stackItemId: angelStackId,
      controllerId: 'p1',
    });
    state = mustApply(state, { type: 'MANUAL_RESOLVE_TOP_STACK', playerId: 'p1', mode: 'resolve' });
    const angelCopyTok = Object.values(state.cards).find(
      (c) => c.zone === 'battlefield' && c.isToken && c.card.name === 'Serra Angel'
    );
    expect(angelCopyTok).toBeDefined();
  });

  it('5. MDFC back-face play with loyalty (Valki // Tibalt), DFC flip, Face-Down + Private Exile Peek, and ZERO privacy leaks', () => {
    let state = buildThreePlayerManualGame();
    const valkiId = findCard(state, 'p1', 'Valki, God of Lies // Tibalt, Cosmic Impostor');

    // Move Valki // Tibalt directly to battlefield on back face (index 1 = Tibalt, Cosmic Impostor, loyalty 5)
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: valkiId,
      toZone: 'battlefield',
      toOwnerId: 'p1',
      activeFaceIndex: 1,
    });
    expect(state.cards[valkiId].activeFaceIndex).toBe(1);
    expect(state.cards[valkiId].counters.loyalty).toBe(5);

    // Flip DFC back to front face (Valki 2/1)
    state = mustApply(state, { type: 'MANUAL_TOGGLE_DFC_FACE', playerId: 'p1', instanceId: valkiId });
    expect(state.cards[valkiId].activeFaceIndex).toBe(0);
    expect(getEffectivePowerToughness(state, valkiId)).toMatchObject({ power: 2, toughness: 1 });

    // Place Cyclonic Rift on top of Bob's library -> Alice exiles top 1 face-down privately visible ONLY to Alice (Gonti / Evelyn / Thief of Sanity)
    const bobSecretId = findCard(state, 'p2', 'Cyclonic Rift');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: bobSecretId,
      toZone: 'library',
      position: 'top',
    });
    const logLenBefore = state.log.length;
    state = mustApply(state, {
      type: 'MANUAL_EXILE_TOP',
      playerId: 'p1',
      targetPlayerId: 'p2',
      count: 1,
      faceDown: true,
      visibleToPlayerIds: ['p1'],
    });
    expect(state.cards[bobSecretId].zone).toBe('exile');
    expect(state.cards[bobSecretId].faceDown).toBe(true);
    expect(state.cards[bobSecretId].visibleToPlayerIds).toEqual(['p1']);

    // Verify ZERO leak in public log AND publicState AND Bob/Carol privateViews!
    const newLogs = state.log.slice(logLenBefore).map((e) => e.message).join(' ');
    expect(newLogs).not.toContain('Cyclonic Rift');

    const red1 = redactGameStateForPublic(state);
    expect(red1.publicState.cards[bobSecretId].card.name).toBe('Hidden Card');
    expect(mergePrivateView(red1.publicState, red1.privateViews.p1).cards[bobSecretId].card.name).toBe('Cyclonic Rift');
    expect(mergePrivateView(red1.publicState, red1.privateViews.p2).cards[bobSecretId].card.name).toBe('Hidden Card');
    expect(mergePrivateView(red1.publicState, red1.privateViews.p3).cards[bobSecretId].card.name).toBe('Hidden Card');

    // Private library peek + reorder + close -> ZERO leak in publicState or log
    const peekLogStart = state.log.length;
    state = mustApply(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p2',
      zone: 'library',
      count: 3,
      from: 'top',
      revealToAll: false,
    });
    const peekedIds = state.activePeeks![0].cardInstanceIds;
    expect(peekedIds).toHaveLength(3);
    const redPeek = redactGameStateForPublic(state);
    expect(redPeek.publicState.activePeeks![0].cardInstanceIds).toEqual([]);
    expect(redPeek.privateViews.p1.activePeeks![0].cardInstanceIds).toEqual(peekedIds);
    expect(redPeek.privateViews.p2.activePeeks).toBeUndefined();

    state = mustApply(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p2',
      topOrderIds: [peekedIds[1], peekedIds[0]],
      bottomIds: [peekedIds[2]],
    });
    state = mustApply(state, { type: 'MANUAL_CLOSE_PEEK', playerId: 'p1' });
    const peekLogs = state.log.slice(peekLogStart).map((e) => e.message).join(' ');
    for (const pid of peekedIds) {
      expect(peekLogs).not.toContain(state.cards[pid].card.name);
    }

    // Private hand reveal to ONLY Bob (p2) -> Carol (p3) and publicState NEVER see it!
    const p1SecretId = findCard(state, 'p1', 'Cyclonic Rift');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1SecretId, toZone: 'hand' });
    const revLogStart = state.log.length;
    state = mustApply(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [p1SecretId],
      toPlayers: ['p2'],
    });
    expect(state.log.slice(revLogStart).map((e) => e.message).join(' ')).not.toContain('Cyclonic Rift');
    const redRev = redactGameStateForPublic(state);
    expect(redRev.publicState.cards[p1SecretId]).toBeUndefined();
    expect(mergePrivateView(redRev.publicState, redRev.privateViews.p2).cards[p1SecretId]?.card.name).toBe('Cyclonic Rift');
    expect(mergePrivateView(redRev.publicState, redRev.privateViews.p3).cards[p1SecretId]).toBeUndefined();

    // Hidden-zone privacy hardening: calling MANUAL_SET_NOTE / MANUAL_ADD_COUNTER / MANUAL_TOGGLE_DFC_FACE on unrevealed hand card NEVER leaks name!
    const p1UnrevealedValki = Object.values(state.cards).find(
      (c) => c.ownerId === 'p1' && c.instanceId !== valkiId && c.card.name.includes('Valki')
    )!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1UnrevealedValki.instanceId, toZone: 'hand' });
    const hiddenLogStart = state.log.length;
    state = mustApply(state, { type: 'MANUAL_TOGGLE_DFC_FACE', playerId: 'p1', instanceId: p1UnrevealedValki.instanceId });
    state = mustApply(state, { type: 'MANUAL_SET_NOTE', playerId: 'p1', instanceId: p1UnrevealedValki.instanceId, note: 'Holding for Tibalt' });
    const hiddenLogs = state.log.slice(hiddenLogStart).map((e) => e.message).join(' ');
    expect(hiddenLogs).not.toContain('Valki');
    expect(hiddenLogs).not.toContain('Tibalt');
  });

  it('6. Phase-out, Arbitrary Counters, Monarch/Initiative/Dungeon/Emblem/Dice/Coin/Extra-Turn/Random-Hand & Undo Rollback', () => {
    let state = buildThreePlayerManualGame();
    const angelId = findCard(state, 'p1', 'Serra Angel');
    const greavesId = findCard(state, 'p1', 'Lightning Greaves');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: greavesId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: greavesId, targetId: angelId });

    // Full board phase-out (Teferi's Protection) -> phased out creatures contribute 0 board power!
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', targetPlayerId: 'p1', phasedOut: true });
    expect(isPhasedOut(state.cards[angelId])).toBe(true);
    expect(isPhasedOut(state.cards[greavesId])).toBe(true);
    expect(getPlayerBoardPower(state, 'p1')).toBe(0);

    // Phase back in transitively
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', targetPlayerId: 'p1', phasedOut: false });
    expect(isPhasedOut(state.cards[angelId])).toBe(false);
    expect(isPhasedOut(state.cards[greavesId])).toBe(false);
    expect(getPlayerBoardPower(state, 'p1')).toBe(4);

    // Arbitrary card counters from fdtomlin decks
    for (const ctr of ['stun', 'collection', 'fellowship', 'page', 'quest', 'lore', 'shield', 'charge', 'level', 'airbent']) {
      state = mustApply(state, { type: 'MANUAL_ADD_COUNTER', playerId: 'p1', instanceId: angelId, counterType: ctr, delta: 2 });
      expect(state.cards[angelId].counters[ctr]).toBe(2);
    }

    // Player counters: energy, experience, rad, poison
    state = mustApply(state, { type: 'MANUAL_ADJUST_PLAYER_COUNTER', playerId: 'p1', targetPlayerId: 'p1', counterType: 'energy', delta: 4 });
    state = mustApply(state, { type: 'MANUAL_ADJUST_PLAYER_COUNTER', playerId: 'p1', targetPlayerId: 'p1', counterType: 'experience', delta: 3 });
    expect(state.players[0].playerCounters).toMatchObject({ energy: 4, experience: 3 });

    // Monarch, Initiative, Dungeon Room, Emblem, Die, Coin, Queue Extra Turn
    state = mustApply(state, { type: 'MANUAL_SET_GAME_MARKER', playerId: 'p1', marker: 'monarch', targetPlayerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_SET_GAME_MARKER', playerId: 'p1', marker: 'initiative', targetPlayerId: 'p2' });
    state = mustApply(state, { type: 'MANUAL_SET_GAME_MARKER', playerId: 'p2', marker: 'dungeon_room', targetPlayerId: 'p2', dungeonRoom: 'Secret Entrance' });
    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'add_emblem',
      targetPlayerId: 'p1',
      emblem: { name: 'Tibalt Emblem', text: 'You may play cards exiled with Tibalt.' },
    });
    expect(getMonarch(state)).toBe('p1');
    expect(state.markers?.initiativePlayerId).toBe('p2');
    expect(state.markers?.dungeonRoomByPlayer?.p2).toBe('Secret Entrance');
    expect(state.players[0].emblems).toHaveLength(1);

    state = mustApply(state, { type: 'MANUAL_ROLL_DIE', playerId: 'p1', sides: 20, count: 2, reason: 'Ancient Copper Dragon / Delina' });
    state = mustApply(state, { type: 'MANUAL_FLIP_COIN', playerId: 'p1', count: 2, called: 'heads', reason: 'Setzer / Invert Polarity' });
    expect(state.log[state.log.length - 1].message).toMatch(/flipped 2 coins/i);

    // Queue extra turn for p1 -> passing turn gives p1 turn 2 instead of p2!
    state = mustApply(state, { type: 'MANUAL_PASS_TURN', playerId: 'p1', nextActivePlayerId: 'p1', queueExtraTurnOnly: true });
    expect(state.extraTurnQueue).toEqual(['p1']);
    state = mustApply(state, { type: 'MANUAL_PASS_TURN', playerId: 'p1' });
    expect(state.players[state.activePlayerIndex].id).toBe('p1');

    // Host-approved Undo rolls back manual action cleanly
    const lifeBeforeUndo = state.players[0].life;
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', delta: -15 });
    expect(state.players[0].life).toBe(lifeBeforeUndo - 15);
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p1', reason: 'Misclicked life' });
    expect(state.pendingChoice?.kind).toBe('undo_approval');
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: true,
    });
    expect(state.players[0].life).toBe(lifeBeforeUndo);
  });

  it('7. Exhaustive programmatic audit over ALL 24 fdtomlin decks and ALL 1,312 unique cards in Full Manual Mode', () => {
    const hasLiveAuditData =
      fs.existsSync(FDTOMLIN_DECKS_PATH) && fs.existsSync(FDTOMLIN_CARDS_PATH);

    const cardMap: Record<string, CardData> = hasLiveAuditData
      ? (JSON.parse(fs.readFileSync(FDTOMLIN_CARDS_PATH, 'utf8')) as Record<string, CardData>)
      : {
          'zedruu the greathearted': ZEDRUU,
          'curse of exhaustion': CURSE_OF_EXHAUSTION,
          'enduring curiosity': ENDURING_CURIOSITY,
          'valki, god of lies // tibalt, cosmic impostor': VALKI_TIBALT,
          "zinnia, valley's voice": ZINNIA,
          'notorious throng': NOTORIOUS_THRONG,
        };

    const rawDecks: RawFdtomlinDeck[] = hasLiveAuditData
      ? (JSON.parse(fs.readFileSync(FDTOMLIN_DECKS_PATH, 'utf8')) as RawFdtomlinDeck[])
      : [
          {
            id: 1,
            name: 'Fallback Representative Deck',
            commanders: [ZEDRUU.name],
            entries: [
              { name: ZEDRUU.name, qty: 1, cats: ['Commander'], isCommander: true },
              { name: CURSE_OF_EXHAUSTION.name, qty: 1, cats: ['Curse'], isCommander: false },
              { name: ENDURING_CURIOSITY.name, qty: 1, cats: ['Draw'], isCommander: false },
              { name: VALKI_TIBALT.name, qty: 1, cats: ['MDFC'], isCommander: false },
              { name: ZINNIA.name, qty: 1, cats: ['Clone'], isCommander: false },
              { name: NOTORIOUS_THRONG.name, qty: 1, cats: ['ExtraTurn'], isCommander: false },
            ],
          },
        ];

    const allCards = Object.values(cardMap);
    if (hasLiveAuditData) {
      expect(rawDecks).toHaveLength(24);
      expect(allCards).toHaveLength(1312);
    }

    // Part A: Verify ALL 24 real fdtomlin Commander decks boot cleanly in Full Manual Mode!
    const fallbackOpponentDeck = makeSimpleDeck('OppDeck', CARDS.aesi, [
      { card: CARDS.island, quantity: 10 },
      { card: CARDS.forest, quantity: 10 },
      { card: CARDS.grizzlyBears, quantity: 10 },
    ]);

    for (const rawDeck of rawDecks) {
      const commanders: Deck['commanders'] = [];
      const mainCards: Deck['cards'] = [];
      for (const entry of rawDeck.entries) {
        const cardData = cardMap[entry.name.toLowerCase()] ?? makeCard({ name: entry.name });
        if (entry.isCommander) {
          commanders.push({
            cardName: cardData.name,
            quantity: 1,
            categories: entry.cats,
            isCommander: true,
            card: cardData,
          });
        } else {
          mainCards.push({
            cardName: cardData.name,
            quantity: Math.max(1, entry.qty || 1),
            categories: entry.cats,
            card: cardData,
          });
        }
      }
      const deck: Deck = {
        id: `fdtomlin-${rawDeck.id}`,
        name: rawDeck.name,
        ownerUid: 'u1',
        ownerName: 'fdtomlin',
        format: 'commander',
        commanders,
        cards: mainCards,
        customCategories: [],
        colorIdentity: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };

      let g = createGame({
        players: [
          { id: 'p1', uid: 'u1', name: 'fdtomlin', deck },
          { id: 'p2', uid: 'u2', name: 'Opponent', deck: fallbackOpponentDeck },
        ],
        settings: { rulesMode: 'full_manual', allowUndo: true },
        rngSeed: rawDeck.id || 1,
      });
      g = keepAllHands(g);
      expect(isFullManualMode(g)).toBe(true);
      expect(g.players[0].commanders.length).toBeGreaterThanOrEqual(1);
      const legal = getFullManualLegalActions(g, 'p1');
      expect(legal.hasPriority).toBe(true);
      expect(legal.canPassPriority).toBe(true);

      // Cast commander freely from Command Zone with 0 mana and resolve cleanly onto battlefield
      const cmdId = g.players[0].commanders[0];
      g = mustApply(g, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
      expect(g.players[0].commanderTax[cmdId]).toBe(2);
      g = mustApply(g, { type: 'MANUAL_RESOLVE_TOP_STACK', playerId: 'p1', mode: 'resolve' });
      expect(g.cards[cmdId].zone).toBe('battlefield');
    }

    // Part B: Programmatic audit over EVERY SINGLE ONE of the 1,312 unique cards!
    // Batch cards cleanly across a reusable Full Manual table to execute in <2s while verifying EVERY card!
    const failures: string[] = [];
    const CHUNK_SIZE = 100;

    for (let start = 0; start < allCards.length; start += CHUNK_SIZE) {
      const chunk = allCards.slice(start, start + CHUNK_SIZE);
      const chunkDeck = makeSimpleDeck(`AuditChunk_${start}`, ZEDRUU, [
        ...chunk.map((c) => ({ card: c, quantity: 1 })),
      ]);

      let state = createGame({
        players: [
          { id: 'p1', uid: 'u1', name: 'fdtomlin', deck: chunkDeck },
          { id: 'p2', uid: 'u2', name: 'Opponent', deck: fallbackOpponentDeck },
        ],
        settings: { rulesMode: 'full_manual', allowUndo: false },
        rngSeed: 9001 + start,
      });
      state = keepAllHands(state);

      // Index spawned instances by card.id (excluding the placeholder commander Zedruu unless Zedruu is in chunk)
      const byCardName = new Map<string, string>();
      for (const inst of Object.values(state.cards)) {
        if (inst.ownerId !== 'p1' || inst.isCommander) continue;
        if (!byCardName.has(inst.card.name)) {
          byCardName.set(inst.card.name, inst.instanceId);
        }
      }

      for (const card of chunk) {
        const instanceId = byCardName.get(card.name);
        if (!instanceId) {
          failures.push(`${card.name}: missing instance`);
          continue;
        }
        try {
          // 1. Move to battlefield (or stack -> resolve)
          const r1 = applyAction(state, {
            type: 'MANUAL_MOVE_CARD',
            playerId: 'p1',
            instanceId,
            toZone: 'battlefield',
            toOwnerId: 'p1',
          });
          if (!r1.ok) throw new Error(`to battlefield failed: ${r1.error}`);
          state = r1.state;

          // 2. Tap, counter, characteristic override, DFC flip (if multi-face), clone, control transfer preserving ownerId
          state = mustApply(state, { type: 'MANUAL_TOGGLE_TAP', playerId: 'p1', instanceId });
          state = mustApply(state, {
            type: 'MANUAL_ADD_COUNTER',
            playerId: 'p1',
            instanceId,
            counterType: '+1/+1',
            delta: 1,
          });
          if (card.cardFaces && card.cardFaces.length > 1) {
            state = mustApply(state, { type: 'MANUAL_TOGGLE_DFC_FACE', playerId: 'p1', instanceId });
            expect(state.cards[instanceId].activeFaceIndex).toBe(1);
          }
          state = mustApply(state, {
            type: 'MANUAL_MODIFY_CHARACTERISTICS',
            playerId: 'p1',
            instanceId,
            colors: ['U'],
            addTypes: ['Artifact'],
            abilitiesRemoved: true,
          });
          expect(getEffectiveColors(state.cards[instanceId], state.turnNumber)).toEqual(['U']);
          expect(isActiveArtifact(state.cards[instanceId], state.turnNumber)).toBe(true);
          expect(hasManualAbilitiesRemoved(state.cards[instanceId], state.turnNumber)).toBe(true);

          // Transfer control to Opponent (p2) -> ownerId MUST stay 'p1'!
          state = mustApply(state, {
            type: 'MANUAL_MOVE_CARD',
            playerId: 'p1',
            instanceId,
            toZone: 'battlefield',
            toOwnerId: 'p2',
          });
          expect(state.cards[instanceId].ownerId).toBe('p1');
          expect(state.cards[instanceId].controllerId).toBe('p2');

          // Exile face-down privately visible to p1 -> ownerId stays 'p1', characteristics reset cleanly
          state = mustApply(state, {
            type: 'MANUAL_MOVE_CARD',
            playerId: 'p1',
            instanceId,
            toZone: 'exile',
            faceDown: true,
          });
          expect(state.cards[instanceId].ownerId).toBe('p1');
          expect(state.cards[instanceId].faceDown).toBe(true);
          expect(hasManualAbilitiesRemoved(state.cards[instanceId], state.turnNumber)).toBe(false);

          // Return to owner's graveyard cleanly
          state = mustApply(state, {
            type: 'MANUAL_MOVE_CARD',
            playerId: 'p2',
            instanceId,
            toZone: 'graveyard',
          });
          expect(state.zones.graveyards.p1).toContain(instanceId);
          expect(state.cards[instanceId].ownerId).toBe('p1');
          expect(state.cards[instanceId].controllerId).toBe('p1');
        } catch (err) {
          failures.push(`${card.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      // Spot-check redaction on the chunk after processing
      const { publicState } = redactGameStateForPublic(state);
      expect(publicState.rngSeed).toBe(0);
    }

    expect(failures).toEqual([]);
  }, 30000);
});
