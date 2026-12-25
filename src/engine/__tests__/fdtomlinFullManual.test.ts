import { describe, expect, it } from 'vitest';
import type { CardData, Deck, GameState } from '@/types';
import {
  applyAction,
  canPlayerSeeFaceDownCard,
  createGame,
  createSandboxGame,
  evaluateCardCharacteristics,
  evaluateContinuousEffects,
  getEffectiveColors,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getEffectiveTypeLine,
  getFullManualLegalActions,
  getMonarch,
  getPlayerBoardPower,
  hasManualAbilitiesRemoved,
  isFullManualMode,
  isManualColorOverrideActive,
  isManualTypeOverrideActive,
  isPhasedOut,
  mergePrivateView,
  redactGameStateForPublic,
} from '../index';
import {
  isActiveArtifact,
  isActiveCreature,
  isActiveEnchantment,
  isActiveLand,
  isActivePlaneswalker,
} from '../cardUtils';
import { CARDS, keepAllHands, makeCard, makeSimpleDeck, mustApply } from './testHelpers';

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
    { card: CARDS.solRing, quantity: 2 },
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

  it('7. Deterministic self-contained MTG layout & archetype matrix in Full Manual Mode (all layouts, partner/background, CDA, MDFCs, Curses, Clones)', () => {
    const matrixCards: CardData[] = [
      // MDFC Spell // Land
      makeCard({
        name: 'Malakir Rebirth // Malakir Mire',
        manaCost: '{B}',
        cmc: 1,
        typeLine: 'Instant // Land',
        colors: ['B'],
        colorIdentity: ['B'],
        layout: 'modal_dfc',
        cardFaces: [
          { name: 'Malakir Rebirth', manaCost: '{B}', typeLine: 'Instant', oracleText: 'Choose target creature.', colors: ['B'] },
          { name: 'Malakir Mire', manaCost: '', typeLine: 'Land', oracleText: 'Malakir Mire enters tapped.', colors: [] },
        ],
      }),
      // MDFC Creature // Planeswalker
      VALKI_TIBALT,
      // Transform DFC
      makeCard({
        name: 'Delver of Secrets // Insectile Aberration',
        manaCost: '{U}',
        cmc: 1,
        typeLine: 'Creature — Human Wizard // Creature — Human Insect',
        colors: ['U'],
        colorIdentity: ['U'],
        power: '1',
        toughness: '1',
        layout: 'transform',
        cardFaces: [
          { name: 'Delver of Secrets', manaCost: '{U}', typeLine: 'Creature — Human Wizard', oracleText: 'Look at top card.', power: '1', toughness: '1', colors: ['U'] },
          { name: 'Insectile Aberration', manaCost: '', typeLine: 'Creature — Human Insect', oracleText: 'Flying', power: '3', toughness: '2', colors: ['U'] },
        ],
      }),
      // Adventure
      makeCard({
        name: 'Brazen Borrower // Petty Theft',
        manaCost: '{1}{U}{U}',
        cmc: 3,
        typeLine: 'Creature — Faerie Rogue // Instant — Adventure',
        colors: ['U'],
        colorIdentity: ['U'],
        power: '3',
        toughness: '1',
        layout: 'adventure',
        cardFaces: [
          { name: 'Brazen Borrower', manaCost: '{1}{U}{U}', typeLine: 'Creature — Faerie Rogue', oracleText: 'Flash, Flying', power: '3', toughness: '1', colors: ['U'] },
          { name: 'Petty Theft', manaCost: '{1}{U}', typeLine: 'Instant — Adventure', oracleText: 'Return target nonland permanent an opponent controls to its owner’s hand.', colors: ['U'] },
        ],
      }),
      // Split / Aftermath
      makeCard({
        name: 'Fire // Ice',
        manaCost: '{1}{R} // {1}{U}',
        cmc: 4,
        typeLine: 'Instant // Instant',
        colors: ['R', 'U'],
        colorIdentity: ['R', 'U'],
        layout: 'split',
        cardFaces: [
          { name: 'Fire', manaCost: '{1}{R}', typeLine: 'Instant', oracleText: 'Fire deals 2 damage divided as you choose.', colors: ['R'] },
          { name: 'Ice', manaCost: '{1}{U}', typeLine: 'Instant', oracleText: 'Tap target permanent. Draw a card.', colors: ['U'] },
        ],
      }),
      // Saga
      makeCard({
        name: "Urza's Saga",
        manaCost: '',
        cmc: 0,
        typeLine: 'Enchantment Land — Urza’s Saga',
        oracleText: 'I — Urza’s Saga gains "{T}: Add {C}."',
        colors: [],
        colorIdentity: [],
        layout: 'saga',
      }),
      // Class
      makeCard({
        name: 'Wizard Class',
        manaCost: '{U}',
        cmc: 1,
        typeLine: 'Enchantment — Class',
        oracleText: 'You have no maximum hand size. {2}{U}: Level 2',
        colors: ['U'],
        colorIdentity: ['U'],
        layout: 'class',
      }),
      // Vehicle
      makeCard({
        name: "Smuggler's Copter",
        manaCost: '{2}',
        cmc: 2,
        typeLine: 'Artifact — Vehicle',
        oracleText: 'Flying. Crew 1',
        colors: [],
        colorIdentity: [],
        keywords: ['Flying'],
        power: '3',
        toughness: '3',
      }),
      // Planeswalker
      makeCard({
        name: 'Jace, the Mind Sculptor',
        manaCost: '{2}{U}{U}',
        cmc: 4,
        typeLine: 'Legendary Planeswalker — Jace',
        oracleText: '+2: Look at the top card of target player’s library.',
        colors: ['U'],
        colorIdentity: ['U'],
        loyalty: '3',
      }),
      // */* CDA Creature
      makeCard({
        name: 'Psychosis Crawler',
        manaCost: '{5}',
        cmc: 5,
        typeLine: 'Artifact Creature — Phyrexian Horror',
        oracleText: 'Psychosis Crawler’s power and toughness are each equal to the number of cards in your hand.',
        colors: [],
        colorIdentity: [],
        power: '*',
        toughness: '*',
      }),
      // 0-power creature
      makeCard({
        name: 'Ornithopter',
        manaCost: '{0}',
        cmc: 0,
        typeLine: 'Artifact Creature — Thopter',
        oracleText: 'Flying',
        colors: [],
        colorIdentity: [],
        keywords: ['Flying'],
        power: '0',
        toughness: '2',
      }),
      // Colorless with 5C colorIdentity (Golos) & Devoid Eldrazi
      makeCard({
        name: 'Golos, Tireless Pilgrim',
        manaCost: '{5}',
        cmc: 5,
        typeLine: 'Legendary Artifact Creature — Scout',
        oracleText: '{2}{W}{U}{B}{R}{G}: Exile the top three cards of your library.',
        colors: [],
        colorIdentity: ['W', 'U', 'B', 'R', 'G'],
        power: '3',
        toughness: '5',
      }),
      makeCard({
        name: 'Sire of Stagnation',
        manaCost: '{4}{U}{B}',
        cmc: 6,
        typeLine: 'Creature — Eldrazi',
        oracleText: 'Devoid',
        colors: [],
        colorIdentity: ['U', 'B'],
        keywords: ['Devoid'],
        power: '5',
        toughness: '7',
      }),
      // Multi-word subtype (Time Lord)
      makeCard({
        name: 'The Tenth Doctor',
        manaCost: '{3}{U}{R}',
        cmc: 5,
        typeLine: 'Legendary Creature — Time Lord Doctor',
        oracleText: 'Allons-y!',
        colors: ['U', 'R'],
        colorIdentity: ['U', 'R'],
        power: '3',
        toughness: '5',
      }),
      // Curses, Control-stealers, Clones, Phase-Out, Enduring
      CURSE_OF_EXHAUSTION,
      PARADOX_HAZE,
      ZEDRUU,
      ZINNIA,
      ENDURING_CURIOSITY,
      NOTORIOUS_THRONG,
      makeCard({
        name: "Teferi's Protection",
        manaCost: '{2}{W}',
        cmc: 3,
        typeLine: 'Instant',
        oracleText: 'Until your next turn, your life total can’t change and all permanents you control phase out.',
        colors: ['W'],
        colorIdentity: ['W'],
      }),
      makeCard({
        name: 'Sakashima of a Thousand Faces',
        manaCost: '{3}{U}',
        cmc: 4,
        typeLine: 'Legendary Creature — Human Rogue',
        oracleText: 'The "legend rule" doesn’t apply to permanents you control. Partner',
        colors: ['U'],
        colorIdentity: ['U'],
        power: '3',
        toughness: '1',
      }),
    ];

    // Part A: Partner & Background Commander pairing decks boot cleanly in Full Manual mode
    const partnerA = makeCard({
      name: 'Tymna the Weaver',
      manaCost: '{1}{W}{B}',
      cmc: 3,
      typeLine: 'Legendary Creature — Human Cleric',
      oracleText: 'Lifelink\nPartner',
      colors: ['W', 'B'],
      colorIdentity: ['W', 'B'],
      power: '2',
      toughness: '2',
      canBeCommander: true,
    });
    const partnerB = makeCard({
      name: "Kraum, Ludevic's Opus",
      manaCost: '{3}{U}{R}',
      cmc: 5,
      typeLine: 'Legendary Creature — Zombie Horror',
      oracleText: 'Flying, haste\nPartner',
      colors: ['U', 'R'],
      colorIdentity: ['U', 'R'],
      power: '4',
      toughness: '4',
      canBeCommander: true,
    });
    const bgCmd = makeCard({
      name: 'Wilson, Refined Grizzly',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Legendary Creature — Bear Warrior',
      oracleText: 'Choose a Background',
      colors: ['G'],
      colorIdentity: ['G'],
      power: '2',
      toughness: '2',
      canBeCommander: true,
    });
    const bgEnchant = makeCard({
      name: 'Raised by Giants',
      manaCost: '{5}{G}',
      cmc: 6,
      typeLine: 'Legendary Enchantment — Background',
      oracleText: 'Commander creatures you own have base power and toughness 10/10.',
      colors: ['G'],
      colorIdentity: ['G'],
      canBeCommander: true,
    });

    const partnerDeck: Deck = {
      id: 'matrix-partner',
      name: 'Partner Pod Deck',
      ownerUid: 'u1',
      ownerName: 'Alice',
      format: 'commander',
      commanders: [
        { cardName: partnerA.name, quantity: 1, categories: ['Commander'], isCommander: true, card: partnerA },
        { cardName: partnerB.name, quantity: 1, categories: ['Commander'], isCommander: true, card: partnerB },
      ],
      cards: [
        ...matrixCards.map((c) => ({ cardName: c.name, quantity: 1, categories: ['Matrix'], card: c })),
        { cardName: CARDS.island.name, quantity: 10, categories: ['Lands'], card: CARDS.island },
      ],
      customCategories: [],
      colorIdentity: ['W', 'U', 'B', 'R'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const backgroundDeck: Deck = {
      id: 'matrix-bg',
      name: 'Background Pod Deck',
      ownerUid: 'u2',
      ownerName: 'Bob',
      format: 'commander',
      commanders: [
        { cardName: bgCmd.name, quantity: 1, categories: ['Commander'], isCommander: true, card: bgCmd },
        { cardName: bgEnchant.name, quantity: 1, categories: ['Commander'], isCommander: true, card: bgEnchant },
      ],
      cards: [
        { cardName: CARDS.forest.name, quantity: 15, categories: ['Lands'], card: CARDS.forest },
        { cardName: CARDS.grizzlyBears.name, quantity: 5, categories: ['Creatures'], card: CARDS.grizzlyBears },
      ],
      customCategories: [],
      colorIdentity: ['G'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    let state = createGame({
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', deck: partnerDeck },
        { id: 'p2', uid: 'u2', name: 'Bob', deck: backgroundDeck },
      ],
      settings: { rulesMode: 'full_manual', allowUndo: true },
      rngSeed: 2026,
    });
    state = keepAllHands(state);
    expect(isFullManualMode(state)).toBe(true);
    expect(state.players[0].commanders).toHaveLength(2);
    expect(state.players[1].commanders).toHaveLength(2);

    const legal = getFullManualLegalActions(state, 'p1');
    expect(legal.hasPriority).toBe(true);
    expect(legal.canPassPriority).toBe(true);

    // Cast BOTH Partner commanders freely & resolve cleanly
    for (const cmdId of state.players[0].commanders) {
      state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
      expect(state.players[0].commanderTax[cmdId]).toBe(2);
      state = mustApply(state, { type: 'MANUAL_RESOLVE_TOP_STACK', playerId: 'p1', mode: 'resolve' });
      expect(state.cards[cmdId].zone).toBe('battlefield');
    }

    // Part B: Exercise EVERY layout & archetype card end-to-end
    const byName = new Map<string, string>();
    for (const inst of Object.values(state.cards)) {
      if (inst.ownerId === 'p1' && !inst.isCommander && !byName.has(inst.card.name)) {
        byName.set(inst.card.name, inst.instanceId);
      }
    }

    for (const card of matrixCards) {
      const instanceId = byName.get(card.name)!;
      expect(instanceId).toBeTruthy();

      // Move to battlefield
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId,
        toZone: 'battlefield',
        toOwnerId: 'p1',
      });

      // Verify colorless-with-colorIdentity (Golos) & Devoid stay colorless (`[]`) BEFORE override!
      if (card.name === 'Golos, Tireless Pilgrim' || card.name === 'Sire of Stagnation') {
        expect(getEffectiveColors(state.cards[instanceId], state.turnNumber)).toEqual([]);
      }

      // Verify Time Lord multi-word subtype survives manual type addition intact!
      if (card.name === 'The Tenth Doctor') {
        state = mustApply(state, {
          type: 'MANUAL_MODIFY_CHARACTERISTICS',
          playerId: 'p1',
          instanceId,
          addTypes: ['Artifact'],
        });
        expect(getEffectiveTypeLine(state.cards[instanceId], state.turnNumber)).toBe(
          'Legendary Creature Artifact — Time Lord Doctor'
        );
      }

      // Verify Planeswalker & MDFC back-face Planeswalker handling
      if (card.name === 'Valki, God of Lies // Tibalt, Cosmic Impostor') {
        state = mustApply(state, { type: 'MANUAL_TOGGLE_DFC_FACE', playerId: 'p1', instanceId });
        expect(isActivePlaneswalker(state.cards[instanceId], state.turnNumber)).toBe(true);
      }

      // Tap, counters, characteristic override, control transfer preserving ownerId
      state = mustApply(state, { type: 'MANUAL_TOGGLE_TAP', playerId: 'p1', instanceId });
      state = mustApply(state, { type: 'MANUAL_ADD_COUNTER', playerId: 'p1', instanceId, counterType: 'lore', delta: 1 });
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

      // Steal to Bob -> ownerId remains p1
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId,
        toZone: 'battlefield',
        toOwnerId: 'p2',
      });
      expect(state.cards[instanceId].ownerId).toBe('p1');
      expect(state.cards[instanceId].controllerId).toBe('p2');

      // Exile face-down -> CR 400.7 clears overrides, ownerId stays p1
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
      state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId, toZone: 'graveyard' });
      expect(state.zones.graveyards.p1).toContain(instanceId);
      expect(state.cards[instanceId].ownerId).toBe('p1');
      expect(state.cards[instanceId].controllerId).toBe('p1');
    }
  });

  it('8. Security, Privacy, Sanitization, Validation, Layer 6 Ordering, Mixed/EOT Expiry & Undo Rollbacks', () => {
    let state = buildThreePlayerManualGame();
    const angelId = findCard(state, 'p1', 'Serra Angel');
    const solRingId = findCard(state, 'p1', 'Sol Ring');
    const bearId = findCard(state, 'p2', 'Grizzly Bears');
    const curseId = findCard(state, 'p1', 'Curse of Exhaustion');
    const handSecretId = findCard(state, 'p1', 'Cyclonic Rift');

    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: solRingId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bearId, toZone: 'battlefield', toOwnerId: 'p2' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: curseId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: handSecretId, toZone: 'hand' });

    // A. Internal-tag injection sanitization: malicious payload CANNOT forge __phased_out / __whacker_p / __switch_pt / polymorphists_jest_turn!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: angelId,
      typeLineOverride: 'Creature — __whacker_p:99 __phased_out:1 __switch_pt:1 polymorphists_jest_turn:1',
    });
    expect(isPhasedOut(state.cards[angelId])).toBe(false);
    expect(state.cards[angelId].notes ?? '').not.toContain('__whacker_p:');
    expect(state.cards[angelId].notes ?? '').not.toContain('__phased_out:');
    expect(state.cards[angelId].notes ?? '').not.toContain('__switch_pt:');
    expect(state.cards[angelId].notes ?? '').not.toContain('polymorphists_jest_turn:');
    expect(getEffectivePowerToughness(state, angelId)).toMatchObject({ power: 4, toughness: 4 });
    state = mustApply(state, { type: 'MANUAL_MODIFY_CHARACTERISTICS', playerId: 'p1', instanceId: angelId, reset: true });

    // B. Privacy: face-down battlefield & exile `note` is redacted in publicState.cards while preserved in authorized privateViews!
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: angelId, faceDown: true });
    state = mustApply(state, { type: 'MANUAL_SET_NOTE', playerId: 'p1', instanceId: angelId, note: 'Secret Serra' });
    const redNote = redactGameStateForPublic(state);
    expect(redNote.publicState.cards[angelId]?.note).toBeUndefined();
    expect(redNote.publicState.cards[angelId]?.card.name).toBe('Hidden Card');
    expect(mergePrivateView(redNote.publicState, redNote.privateViews.p1).cards[angelId]?.note).toBe('Secret Serra');
    expect(mergePrivateView(redNote.publicState, redNote.privateViews.p2).cards[angelId]?.note).toBeUndefined();

    // C. CR 708.5: Stealing a face-down permanent clears BOTH visibleToPlayerIds AND revealedTo for old controller!
    state.cards[angelId].revealedTo = ['p1'];
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: angelId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
    });
    expect(state.cards[angelId].visibleToPlayerIds).toEqual(['p2']);
    expect(state.cards[angelId].revealedTo).toBeUndefined();
    const redStolenFd = redactGameStateForPublic(state);
    expect(mergePrivateView(redStolenFd.publicState, redStolenFd.privateViews.p1).cards[angelId]?.card.name).toBe('Hidden Card');
    expect(mergePrivateView(redStolenFd.publicState, redStolenFd.privateViews.p2).cards[angelId]?.card.name).toBe('Serra Angel');
    // Return face-up to p1
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield', toOwnerId: 'p1' });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: angelId, faceDown: false });

    // D. Hidden instanceId & printed-color masking on hidden hand card across manual actions!
    const logIdxBeforeHidden = state.log.length;
    state = mustApply(state, { type: 'MANUAL_TOGGLE_TAP', playerId: 'p1', instanceId: handSecretId });
    state = mustApply(state, { type: 'MANUAL_ADD_COUNTER', playerId: 'p1', instanceId: handSecretId, counterType: 'omen', delta: 1 });
    state = mustApply(state, { type: 'MANUAL_MODIFY_PT', playerId: 'p1', instanceId: handSecretId, powerDelta: 1, toughnessDelta: 1 });
    state = mustApply(state, { type: 'MANUAL_SET_DAMAGE', playerId: 'p1', instanceId: handSecretId, amount: 2 });
    state = mustApply(state, { type: 'MANUAL_MODIFY_CHARACTERISTICS', playerId: 'p1', instanceId: handSecretId, addColors: ['R'] });
    const hiddenEntries = state.log.slice(logIdxBeforeHidden);
    for (const entry of hiddenEntries) {
      expect(entry.instanceId).toBeUndefined();
      expect(entry.cardName).toBeUndefined();
      expect(entry.message).not.toContain('Cyclonic Rift');
      expect(entry.message).not.toContain('UR'); // Must NOT leak Cyclonic Rift's printed Blue color!
    }

    // E. MANUAL_CLONE_PERMANENT rejects cloning unrevealed hand/library cards!
    const cloneHandRes = applyAction(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p2',
      instanceId: handSecretId,
      controllerId: 'p2',
    });
    expect(cloneHandRes.ok).toBe(false);
    const libTopId = state.zones.libraries.p1[0];
    const cloneLibRes = applyAction(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p2',
      instanceId: libTopId,
      controllerId: 'p2',
    });
    expect(cloneLibRes.ok).toBe(false);

    // F. MANUAL_ATTACH_CARD rejects non-battlefield sources AND eliminated player targets!
    const attachHandRes = applyAction(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: handSecretId,
      targetId: angelId,
    });
    expect(attachHandRes.ok).toBe(false);
    state = mustApply(state, { type: 'CONCEDE', playerId: 'p3' });
    const attachElimRes = applyAction(state, {
      type: 'MANUAL_ATTACH_CARD',
      playerId: 'p1',
      instanceId: curseId,
      targetId: 'p3',
    });
    expect(attachElimRes.ok).toBe(false);

    // G. Darksteel Insect atomic preset on non-creature Sol Ring + `reset: true` fully restores non-creature Sol Ring!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: solRingId,
      colors: [],
      typeLineOverride: 'Artifact Creature — Insect',
      abilitiesRemoved: true,
      basePower: 0,
      baseToughness: 1,
      grantKeywords: ['Indestructible'],
    });
    expect(isActiveCreature(state.cards[solRingId], state.turnNumber)).toBe(true);
    expect(getEffectivePowerToughness(state, solRingId)).toMatchObject({ power: 0, toughness: 1 });
    expect(getEffectiveKeywords(state, solRingId)).toEqual(['Indestructible']);

    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: solRingId,
      reset: true,
    });
    expect(isActiveCreature(state.cards[solRingId], state.turnNumber)).toBe(false);
    expect(getEffectivePowerToughness(state, solRingId)).toBeNull();
    expect(getEffectiveKeywords(state, solRingId)).toEqual([]);
    expect(getEffectiveTypeLine(state.cards[solRingId], state.turnNumber)).toBe('Artifact');

    // H. Mixed permanent + EOT type overrides: permanent `+Enchantment` survives when EOT `+Artifact` expires!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: angelId,
      addTypes: ['Enchantment'],
    });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: angelId,
      addTypes: ['Artifact'],
      untilEndOfTurn: true,
    });
    expect(isActiveEnchantment(state.cards[angelId], state.turnNumber)).toBe(true);
    expect(isActiveArtifact(state.cards[angelId], state.turnNumber)).toBe(true);

    // I. `1/1 Blue Frog (EOT)` expires COMPLETELY (color, type, abilities, AND base P/T!) on Turn 2 in Full Manual mode!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: bearId,
      colors: ['U'],
      typeLineOverride: 'Creature — Frog',
      abilitiesRemoved: true,
      basePower: 1,
      baseToughness: 1,
      untilEndOfTurn: true,
    });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 1, toughness: 1 });
    expect(getEffectiveColors(state.cards[bearId], state.turnNumber)).toEqual(['U']);
    expect(getEffectiveTypeLine(state.cards[bearId], state.turnNumber)).toBe('Creature — Frog');

    state = mustApply(state, { type: 'MANUAL_PASS_TURN', playerId: 'p1' });
    expect(getEffectivePowerToughness(state, bearId)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectiveColors(state.cards[bearId], state.turnNumber)).toEqual(['G']);
    expect(getEffectiveTypeLine(state.cards[bearId], state.turnNumber)).toBe('Creature — Bear');
    expect(hasManualAbilitiesRemoved(state.cards[bearId], state.turnNumber)).toBe(false);
    // And Angel's permanent `+Enchantment` persisted while EOT `+Artifact` expired cleanly!
    expect(isActiveEnchantment(state.cards[angelId], state.turnNumber)).toBe(true);
    expect(isActiveArtifact(state.cards[angelId], state.turnNumber)).toBe(false);

    // J. Auto-mode cleanup ALSO expires `1/1 Blue Frog (EOT)` completely AND Layer 6 strips Avacyn's Indestructible grant!
    const avacyn = makeCard({
      name: 'Avacyn, Angel of Hope',
      manaCost: '{5}{W}{W}{W}',
      cmc: 8,
      typeLine: 'Legendary Creature — Angel',
      oracleText: 'Flying, vigilance, indestructible\nOther permanents you control have indestructible.',
      colors: ['W'],
      colorIdentity: ['W'],
      keywords: ['Flying', 'Vigilance', 'Indestructible'],
      power: '8',
      toughness: '8',
    });
    const autoDeck = makeSimpleDeck('AutoLayerDeck', ZEDRUU, [
      { card: avacyn, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 2 },
      { card: CARDS.plains, quantity: 12 },
    ]);
    let autoState = createSandboxGame({
      roomId: 'auto-layer-check',
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', isBot: false, deck: autoDeck },
        { id: 'p2', uid: 'u2', name: 'Bob', isBot: false, deck: autoDeck },
      ],
      settings: { rulesMode: 'auto', allowUndo: true },
    });
    const avacynId = findCard(autoState, 'p1', 'Avacyn, Angel of Hope');
    const p1BearId = findCard(autoState, 'p1', 'Grizzly Bears');
    autoState = mustApply(autoState, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: avacynId, toZone: 'battlefield', toOwnerId: 'p1' });
    autoState = mustApply(autoState, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: p1BearId, toZone: 'battlefield', toOwnerId: 'p1' });

    // Before ability removal, Avacyn grants Indestructible to Grizzly Bears
    expect(evaluateContinuousEffects(autoState, { battlefieldOnly: true })[p1BearId]?.keywords).toContain('Indestructible');
    expect(getEffectiveKeywords(autoState, p1BearId)).toContain('Indestructible');

    // Apply Imprisoned in the Moon / abilitiesRemoved to Avacyn -> Layer 6 dependency removes Indestructible from BOTH Avacyn AND Bear!
    autoState = mustApply(autoState, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: avacynId,
      colors: [],
      typeLineOverride: 'Land',
      abilitiesRemoved: true,
    });
    const layerAfter = evaluateContinuousEffects(autoState, { battlefieldOnly: true });
    expect(layerAfter[avacynId]?.abilitiesRemoved).toBe(true);
    expect(layerAfter[avacynId]?.keywords).not.toContain('Indestructible');
    expect(layerAfter[p1BearId]?.keywords).not.toContain('Indestructible');
    expect(getEffectiveKeywords(autoState, p1BearId)).not.toContain('Indestructible');

    // Apply 1/1 Blue Frog (EOT) on Bear in Auto mode and pass turn through normal cleanup!
    autoState = mustApply(autoState, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: p1BearId,
      colors: ['U'],
      typeLineOverride: 'Creature — Frog',
      abilitiesRemoved: true,
      basePower: 1,
      baseToughness: 1,
      untilEndOfTurn: true,
    });
    expect(getEffectivePowerToughness(autoState, p1BearId)).toMatchObject({ power: 1, toughness: 1 });
    // Advance through End Step -> Cleanup -> Turn 2
    autoState = mustApply(autoState, { type: 'MANUAL_SET_STEP', playerId: 'p1', step: 'end_step' });
    for (let guard = 0; guard < 12 && autoState.turnNumber === 1; guard++) {
      const prioPid = autoState.players[autoState.priorityPlayerIndex].id;
      autoState = mustApply(autoState, { type: 'PASS_PRIORITY', playerId: prioPid });
    }
    expect(autoState.turnNumber).toBe(2);
    expect(getEffectivePowerToughness(autoState, p1BearId)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectiveColors(autoState.cards[p1BearId], autoState.turnNumber)).toEqual(['G']);
    expect(getEffectiveTypeLine(autoState.cards[p1BearId], autoState.turnNumber)).toBe('Creature — Bear');
    expect(hasManualAbilitiesRemoved(autoState.cards[p1BearId], autoState.turnNumber)).toBe(false);

    // K. Explicit REQUEST_UNDO / RESPOND_UNDO rollback across characteristics, control steal (face-down), Curse attach, permanent clone & stack copy!
    const approveUndo = (s: GameState): GameState => {
      let next = mustApply(s, { type: 'REQUEST_UNDO', playerId: 'p1', reason: 'Undo test' });
      expect(next.pendingChoice?.kind).toBe('undo_approval');
      next = mustApply(next, {
        type: 'RESPOND_UNDO',
        playerId: 'p1',
        choiceId: next.pendingChoice!.id,
        approved: true,
      });
      return next;
    };

    // Undo 1: MANUAL_MODIFY_CHARACTERISTICS
    let undoState = buildThreePlayerManualGame();
    const uAngel = findCard(undoState, 'p1', 'Serra Angel');
    const uCurse = findCard(undoState, 'p1', 'Curse of Exhaustion');
    const uSpell = findCard(undoState, 'p1', 'Cyclonic Rift');
    undoState = mustApply(undoState, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: uAngel, toZone: 'battlefield', toOwnerId: 'p1' });
    undoState = mustApply(undoState, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: uCurse, toZone: 'battlefield', toOwnerId: 'p1' });

    undoState = mustApply(undoState, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: uAngel,
      colors: [],
      typeLineOverride: 'Artifact Creature — Insect',
      abilitiesRemoved: true,
      basePower: 0,
      baseToughness: 1,
      grantKeywords: ['Indestructible'],
    });
    expect(getEffectivePowerToughness(undoState, uAngel)).toMatchObject({ power: 0, toughness: 1 });
    undoState = approveUndo(undoState);
    expect(getEffectivePowerToughness(undoState, uAngel)).toMatchObject({ power: 4, toughness: 4 });
    expect(getEffectiveColors(undoState.cards[uAngel], undoState.turnNumber)).toEqual(['W']);
    expect(hasManualAbilitiesRemoved(undoState.cards[uAngel], undoState.turnNumber)).toBe(false);

    // Undo 2: Face-down control transfer rollback restores controllerId AND visibleToPlayerIds
    undoState = mustApply(undoState, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: uAngel, faceDown: true });
    undoState = mustApply(undoState, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: uAngel, toZone: 'battlefield', toOwnerId: 'p2' });
    expect(undoState.cards[uAngel].controllerId).toBe('p2');
    expect(undoState.cards[uAngel].visibleToPlayerIds).toEqual(['p2']);
    undoState = approveUndo(undoState);
    expect(undoState.cards[uAngel].controllerId).toBe('p1');
    expect(undoState.cards[uAngel].visibleToPlayerIds).toEqual(['p1']);
    undoState = mustApply(undoState, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: uAngel, faceDown: false });

    // Undo 3: Curse-to-player attachment rollback
    undoState = mustApply(undoState, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: uCurse, targetId: 'p2' });
    expect(undoState.cards[uCurse].attachedTo).toBe('p2');
    undoState = approveUndo(undoState);
    expect(undoState.cards[uCurse].attachedTo).toBeUndefined();

    // Undo 4: Permanent clone rollback
    const bfLenBeforeClone = undoState.zones.battlefield.length;
    undoState = mustApply(undoState, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      instanceId: uAngel,
      controllerId: 'p1',
      basePowerOverride: 1,
      baseToughnessOverride: 1,
    });
    expect(undoState.zones.battlefield).toHaveLength(bfLenBeforeClone + 1);
    undoState = approveUndo(undoState);
    expect(undoState.zones.battlefield).toHaveLength(bfLenBeforeClone);

    // Undo 5: Stack spell copy rollback
    undoState = mustApply(undoState, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: uSpell, toZone: 'stack' });
    expect(undoState.stack).toHaveLength(1);
    undoState = mustApply(undoState, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      stackItemId: undoState.stack[0].id,
      controllerId: 'p1',
    });
    expect(undoState.stack).toHaveLength(2);
    undoState = approveUndo(undoState);
    expect(undoState.stack).toHaveLength(1);
  });

  it('9. CR 613.6 Layer 4/5 vs Layer 6 ordering (Blood Moon / Mycosynth Lattice + Avacyn), single appliedEffects entry, same-turn EOT grantKeywords reset & canPlayerSeeFaceDownCard', () => {
    const bloodMoon = makeCard({
      name: 'Blood Moon',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Nonbasic lands are Mountains.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const lattice = makeCard({
      name: 'Mycosynth Lattice',
      manaCost: '{6}',
      cmc: 6,
      typeLine: 'Artifact',
      oracleText: 'All permanents are artifacts in addition to their other types.\nAll cards that aren’t on the battlefield, spells, and permanents are colorless.',
      colors: [],
      colorIdentity: [],
    });
    const commandTower = makeCard({
      name: 'Command Tower',
      typeLine: 'Land',
      oracleText: '{T}: Add one mana of any color in your commander’s color identity.',
      colors: [],
      colorIdentity: [],
    });
    const avacyn = makeCard({
      name: 'Avacyn, Angel of Hope',
      manaCost: '{5}{W}{W}{W}',
      cmc: 8,
      typeLine: 'Legendary Creature — Angel',
      oracleText: 'Flying, vigilance, indestructible\nOther permanents you control have indestructible.',
      colors: ['W'],
      colorIdentity: ['W'],
      keywords: ['Flying', 'Vigilance', 'Indestructible'],
      power: '8',
      toughness: '8',
    });

    const deck = makeSimpleDeck('LayerOrderDeck', ZEDRUU, [
      { card: bloodMoon, quantity: 1 },
      { card: lattice, quantity: 1 },
      { card: commandTower, quantity: 1 },
      { card: avacyn, quantity: 1 },
      { card: CARDS.grizzlyBears, quantity: 2 },
      { card: CARDS.plains, quantity: 10 },
    ]);

    let s = createSandboxGame({
      roomId: 'cr613-6-check',
      players: [
        { id: 'p1', uid: 'u1', name: 'Alice', isBot: false, deck },
        { id: 'p2', uid: 'u2', name: 'Bob', isBot: false, deck },
      ],
      settings: { rulesMode: 'auto', allowUndo: true },
    });

    const moonId = findCard(s, 'p1', 'Blood Moon');
    const towerId = findCard(s, 'p1', 'Command Tower');
    const avacynId = findCard(s, 'p1', 'Avacyn, Angel of Hope');
    const bearId = findCard(s, 'p1', 'Grizzly Bears');
    for (const cid of [moonId, towerId, avacynId, bearId]) {
      s = mustApply(s, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cid, toZone: 'battlefield', toOwnerId: 'p1' });
    }

    // 1. CR 613.6: Blood Moon loses all abilities in Layer 6 -> STILL turns Command Tower into a Mountain in Layer 4!
    s = mustApply(s, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: moonId,
      abilitiesRemoved: true,
    });
    const moonChars = evaluateCardCharacteristics(s, moonId)!;
    const towerChars = evaluateCardCharacteristics(s, towerId)!;
    expect(moonChars.abilitiesRemoved).toBe(true);
    expect(towerChars.subtypes).toContain('Mountain');
    expect(moonChars.appliedEffects.filter((e) => e.sourceName === 'Manual Ability Removal')).toHaveLength(1);

    // 2. CR 613.6: Mycosynth Lattice loses all abilities in Layer 6 -> STILL turns Bear into a colorless Artifact in Layers 4-5!
    const latticeId = findCard(s, 'p1', 'Mycosynth Lattice');
    s = mustApply(s, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: latticeId, toZone: 'battlefield', toOwnerId: 'p1' });
    s = mustApply(s, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: latticeId,
      abilitiesRemoved: true,
    });
    const bearUnderLattice = evaluateCardCharacteristics(s, bearId)!;
    expect(bearUnderLattice.isArtifact).toBe(true);
    expect(bearUnderLattice.colors).toEqual([]);

    // 3. Layer 6 dependency: Avacyn with abilitiesRemoved: true stops granting Indestructible to Bear AND logs Manual Ability Removal strictly ONCE!
    s = mustApply(s, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p2',
      instanceId: avacynId,
      abilitiesRemoved: true,
    });
    const avChars = evaluateCardCharacteristics(s, avacynId)!;
    const bearAfterAv = evaluateCardCharacteristics(s, bearId)!;
    expect(avChars.abilitiesRemoved).toBe(true);
    expect(avChars.keywords).not.toContain('Indestructible');
    expect(bearAfterAv.keywords).not.toContain('Indestructible');
    expect(avChars.appliedEffects.filter((e) => e.sourceName === 'Manual Ability Removal')).toHaveLength(1);

    // 4. Same-turn `reset: true` clears EOT `grantKeywords` (`tempGrantedKeywords`) cleanly!
    s = mustApply(s, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: bearId,
      grantKeywords: ['Haste', 'Indestructible'],
      untilEndOfTurn: true,
    });
    expect(s.cards[bearId].tempGrantedKeywords).toEqual(expect.arrayContaining(['Haste', 'Indestructible']));
    expect(getEffectiveKeywords(s, bearId)).toEqual(expect.arrayContaining(['Haste', 'Indestructible']));

    s = mustApply(s, {
      type: 'MANUAL_MODIFY_CHARACTERISTICS',
      playerId: 'p1',
      instanceId: bearId,
      reset: true,
    });
    expect(s.cards[bearId].tempGrantedKeywords ?? []).toEqual([]);
    expect(getEffectiveKeywords(s, bearId)).toEqual([]);

    // 5. Canonical `canPlayerSeeFaceDownCard` checks across battlefield & exile (host-unredacted and redacted)
    s = mustApply(s, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: bearId, faceDown: true });
    expect(canPlayerSeeFaceDownCard(s, s.cards[bearId], 'p1')).toBe(true);
    expect(canPlayerSeeFaceDownCard(s, s.cards[bearId], 'p2')).toBe(false);

    // Redacted placeholder is NEVER visible
    const { publicState } = redactGameStateForPublic(s);
    expect(canPlayerSeeFaceDownCard(publicState, publicState.cards[bearId], 'p1')).toBe(false);
    expect(canPlayerSeeFaceDownCard(publicState, publicState.cards[bearId], 'p2')).toBe(false);

    // Private face-down exile card is visible ONLY to authorized viewers (not non-viewer owner/host!)
    s = mustApply(s, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bearId, toZone: 'exile', faceDown: true });
    expect(s.cards[bearId].visibleToPlayerIds).toEqual(['p2']);
    expect(canPlayerSeeFaceDownCard(s, s.cards[bearId], 'p2')).toBe(true);
    expect(canPlayerSeeFaceDownCard(s, s.cards[bearId], 'p1')).toBe(false);
  });
});
