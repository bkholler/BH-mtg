import { describe, expect, it } from 'vitest';
import type { CardData, GameState } from '@/types';
import {
  applyAction,
  computeBotAction,
  createGame,
  createSandboxGame,
  evaluateCardCharacteristics,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getLegalActions,
  getMonarch,
  isFullManualMode,
  isPhasedOut,
  mergePrivateView,
  phaseInPlayerBoard,
  redactGameStateForPublic,
  runBotLoop,
} from '../index';
import { isActiveCreature } from '../cardUtils';
import {
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
  passAllPriority,
} from './testHelpers';

const DFC_CARD: CardData = {
  ...makeCard({
    name: 'Delver of Secrets // Insectile Aberration',
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Creature — Human Wizard // Creature — Human Insect',
    oracleText: 'At the beginning of your upkeep, look at the top card of your library.',
    colors: ['U'],
    colorIdentity: ['U'],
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

const MDFC_CARD: CardData = {
  ...makeCard({
    name: 'Bala Ged Recovery // Bala Ged Sanctuary',
    manaCost: '{2}{G}',
    cmc: 3,
    typeLine: 'Sorcery // Land',
    oracleText: 'Return target card from your graveyard to your hand.',
    colors: ['G'],
    colorIdentity: ['G'],
    layout: 'modal_dfc',
  }),
  cardFaces: [
    {
      name: 'Bala Ged Recovery',
      manaCost: '{2}{G}',
      typeLine: 'Sorcery',
      oracleText: 'Return target card from your graveyard to your hand.',
      colors: ['G'],
    },
    {
      name: 'Bala Ged Sanctuary',
      typeLine: 'Land',
      oracleText: 'Bala Ged Sanctuary enters tapped.\n{T}: Add {G}.',
      colors: [],
    },
  ],
};

const ZERO_ZERO_HYDRA: CardData = makeCard({
  name: 'Walking Ballista',
  manaCost: '{X}{X}',
  cmc: 0,
  typeLine: 'Artifact Creature — Construct',
  oracleText: 'Walking Ballista enters with X +1/+1 counters on it.',
  power: '0',
  toughness: '0',
});

const VEHICLE_CARD: CardData = makeCard({
  name: "Smuggler's Copter",
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact — Vehicle',
  oracleText: 'Flying\nCrew 1',
  keywords: ['Flying'],
  power: '3',
  toughness: '3',
});

const AURA_CARD: CardData = makeCard({
  name: 'Rancor',
  manaCost: '{G}',
  cmc: 1,
  typeLine: 'Enchantment — Aura',
  oracleText: 'Enchant creature\nEnchanted creature gets +2/+0 and has trample.',
  colors: ['G'],
  colorIdentity: ['G'],
});

const SAGA_CARD: CardData = makeCard({
  name: 'Fable of the Mirror-Breaker',
  manaCost: '{2}{R}',
  cmc: 3,
  typeLine: 'Enchantment — Saga',
  oracleText: 'I — Create a 2/2 red Goblin Shaman creature token.',
  colors: ['R'],
  colorIdentity: ['R'],
});

const PW_CARD: CardData = makeCard({
  name: 'Jace, the Mind Sculptor',
  manaCost: '{2}{U}{U}',
  cmc: 4,
  typeLine: 'Legendary Planeswalker — Jace',
  oracleText: '+2: Look at the top card of target player\'s library.',
  colors: ['U'],
  colorIdentity: ['U'],
  loyalty: '3',
});

const TAPPED_LAND: CardData = makeCard({
  name: 'Temple of Triumph',
  typeLine: 'Land',
  oracleText: 'Temple of Triumph enters the battlefield tapped.\n{T}: Add {R} or {W}.',
  colorIdentity: ['R', 'W'],
  producedMana: ['R', 'W'],
});

function makeManualGame(options?: {
  rulesMode?: 'auto' | 'full_manual';
  withBot?: boolean;
  seed?: number;
}): GameState {
  const deckA = makeSimpleDeck('ManualDeckA', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 6 },
    { card: TAPPED_LAND, quantity: 2 },
    { card: CARDS.mulldrifter, quantity: 2 },
    { card: CARDS.serraAngel, quantity: 2 },
    { card: CARDS.wrathOfGod, quantity: 2 },
    { card: CARDS.llanowarElves, quantity: 2 },
    { card: CARDS.wallOfOmens, quantity: 2 },
    { card: CARDS.rhysticStudy, quantity: 2 },
    { card: DFC_CARD, quantity: 2 },
    { card: MDFC_CARD, quantity: 2 },
    { card: ZERO_ZERO_HYDRA, quantity: 2 },
    { card: VEHICLE_CARD, quantity: 2 },
    { card: AURA_CARD, quantity: 2 },
    { card: SAGA_CARD, quantity: 2 },
    { card: PW_CARD, quantity: 2 },
    { card: CARDS.lightningGreaves, quantity: 2 },
  ]);

  const deckB = makeSimpleDeck('ManualDeckB', CARDS.aesi, [
    { card: CARDS.island, quantity: 10 },
    { card: CARDS.forest, quantity: 10 },
    { card: CARDS.grizzlyBears, quantity: 10 },
    { card: CARDS.giantSpider, quantity: 6 },
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: deckA },
      { id: 'p2', uid: 'u2', name: 'Bob', isBot: Boolean(options?.withBot), deck: deckB },
    ],
    settings: { rulesMode: options?.rulesMode ?? 'full_manual', allowUndo: true },
    rngSeed: options?.seed ?? 1337,
  });
  state = keepAllHands(state);
  return state;
}

function findCardByName(state: GameState, ownerId: string, name: string): string {
  const found = Object.values(state.cards).find(
    (c) => c.ownerId === ownerId && c.card.name === name
  );
  if (!found) throw new Error(`Card "${name}" not found for ${ownerId}`);
  return found.instanceId;
}

describe('Full-Manual Tabletop Mode (`rulesMode: "full_manual"`)', () => {
  it('bypasses mana, timing, land limits, summoning sickness, auto-triggers, auto-SBAs, and read-only getLegalActions mutations', () => {
    let state = makeManualGame({ rulesMode: 'full_manual' });
    expect(isFullManualMode(state)).toBe(true);
    expect(state.step).toBe('upkeep');

    // Deep-freeze check on getLegalActions (zero mutation on read-only state!)
    Object.freeze(state);
    Object.freeze(state.cards);
    const legalP1 = getLegalActions(state, 'p1');
    const legalP2 = getLegalActions(state, 'p2');
    expect(legalP1.hasPriority).toBe(true);
    expect(legalP1.canPassPriority).toBe(true);
    expect(legalP2.hasPriority).toBe(true);
    expect(legalP2.canPassPriority).toBe(true);

    // Put 2 lands (including a tapped-ETB land) into p1's hand and play BOTH during Upkeep (non-main phase!)
    const plainsId = findCardByName(state, 'p1', 'Plains');
    const templeId = findCardByName(state, 'p1', 'Temple of Triumph');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: plainsId, toZone: 'hand' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: templeId, toZone: 'hand' });

    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: plainsId });
    state = mustApply(state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: templeId });
    expect(state.cards[plainsId].zone).toBe('battlefield');
    expect(state.cards[templeId].zone).toBe('battlefield');
    expect(state.cards[templeId].tapped).toBe(false); // No ETB-tapped replacement!

    // Put Rhystic Study on p2's side to confirm ZERO auto-triggers fire on casts
    const rhysticId = findCardByName(state, 'p1', 'Rhystic Study');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: rhysticId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
    });

    // Cast Mulldrifter (5 CMC) with 0 mana from GRAVEYARD during Upkeep!
    const mulldrifterId = findCardByName(state, 'p1', 'Mulldrifter');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: mulldrifterId, toZone: 'graveyard' });
    const handBeforeCast = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: mulldrifterId });
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0].requiresManualResolution).toBe(true);
    expect(state.stack[0].compiledEffects).toEqual([]);
    expect(state.players[0].cardsCastThisGame['Mulldrifter']).toBe(1);
    expect(state.players[0].cardsCastThisTurn).toBe(1);
    // Rhystic Study did NOT push an automated trigger onto the stack!
    expect(state.stack).toHaveLength(1);

    // Resolve Mulldrifter via priority passing -> enters battlefield WITHOUT auto-drawing 2 cards!
    state = passAllPriority(state);
    expect(state.stack).toHaveLength(0);
    expect(state.cards[mulldrifterId].zone).toBe('battlefield');
    expect(state.zones.hands.p1.length).toBe(handBeforeCast);

    // Cast Commander from Command Zone with 0 mana -> tracks +2 commander tax cleanly
    const cmdId = state.players[0].commanders[0];
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: cmdId });
    expect(state.players[0].commanderTax[cmdId]).toBe(2);
    state = passAllPriority(state);
    expect(state.cards[cmdId].zone).toBe('battlefield');

    // Cast Wrath of God with 0 mana -> resolves to graveyard WITHOUT destroying Mulldrifter or Aurelia!
    const wrathId = findCardByName(state, 'p1', 'Wrath of God');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    state = passAllPriority(state);
    expect(state.cards[wrathId].zone).toBe('graveyard');
    expect(state.cards[mulldrifterId].zone).toBe('battlefield');
    expect(state.cards[cmdId].zone).toBe('battlefield');

    // Tap summoning-sick Llanowar Elves for mana ignoring priority & summoning sickness
    const elfId = findCardByName(state, 'p1', 'Llanowar Elves');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: elfId, toZone: 'battlefield' });
    expect(state.cards[elfId].summoningSick).toBe(true);
    state = mustApply(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: elfId });
    expect(state.cards[elfId].tapped).toBe(true);
    expect(state.players[0].manaPool.G).toBe(1);

    // Activate ability freely -> pushes manual StackItem
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elfId });
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0].kind).toBe('activated_ability');
    expect(state.stack[0].requiresManualResolution).toBe(true);
    state = passAllPriority(state);
    expect(state.stack).toHaveLength(0);

    // TRAP 1: 0/0 Hydra, unattached Aura, duplicate Legend, Planeswalker loyalty, and <=0 life ALL survive (no auto-SBA kills!)
    const hydraId = findCardByName(state, 'p1', 'Walking Ballista');
    const auraId = findCardByName(state, 'p1', 'Rancor');
    const pwId = findCardByName(state, 'p1', 'Jace, the Mind Sculptor');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: hydraId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: auraId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: pwId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_CLONE_PERMANENT', playerId: 'p1', instanceId: cmdId });
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', setLife: 0 });
    state = mustApply(state, { type: 'MANUAL_ADJUST_POISON', playerId: 'p1', targetPlayerId: 'p1', delta: 12 });

    expect(state.cards[hydraId].zone).toBe('battlefield');
    expect(state.cards[auraId].zone).toBe('battlefield');
    expect(state.cards[pwId].counters.loyalty).toBe(3);
    expect(
      state.zones.battlefield.filter((id) => state.cards[id]?.card.name === CARDS.aurelia.name)
    ).toHaveLength(2);
    expect(state.players[0].life).toBe(0);
    expect(state.players[0].poison).toBe(12);
    expect(state.players[0].eliminated).toBe(false);
    expect(state.status).toBe('playing');

    // Drawing from empty library does NOT auto-deck-out in full_manual
    const remainingLib = [...state.zones.libraries.p1];
    state = mustApply(state, { type: 'MANUAL_DRAW', playerId: 'p1', count: remainingLib.length + 5 });
    expect(state.zones.libraries.p1).toHaveLength(0);
    expect(state.players[0].eliminated).toBe(false);
    expect(state.players[0].eliminatedReason).toBeUndefined();
  });

  it('handles full_manual turn steps, combat bypass, and passive dummy bots cleanly', () => {
    let state = makeManualGame({ rulesMode: 'full_manual', withBot: true });

    // Place a Saga on p1's board and float {R} mana
    const sagaId = findCardByName(state, 'p1', 'Fable of the Mirror-Breaker');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: sagaId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_ADJUST_MANA', playerId: 'p1', color: 'R', delta: 3 });

    // Upkeep -> Draw: NO auto-draw, mana NOT wiped!
    const handCount = state.zones.hands.p1.length;
    state = mustApply(state, { type: 'ADVANCE_STEP', playerId: 'p1' });
    expect(state.step).toBe('draw');
    expect(state.zones.hands.p1.length).toBe(handCount);
    expect(state.players[0].manaPool.R).toBe(3);

    // Draw -> Precombat Main: NO auto Saga lore counter or chapter trigger!
    state = mustApply(state, { type: 'ADVANCE_STEP', playerId: 'p1' });
    expect(state.step).toBe('precombat_main');
    expect(state.cards[sagaId].counters.lore).toBeUndefined();
    expect(state.stack).toHaveLength(0);

    // Combat in full_manual: summoning-sick Defender (Wall of Omens) attacks! Ground creature blocks Flying Serra Angel!
    const wallId = findCardByName(state, 'p1', 'Wall of Omens');
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    const bearId = findCardByName(state, 'p2', 'Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: wallId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield' });
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: bearId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
    });

    state = mustApply(state, { type: 'MANUAL_SET_STEP', playerId: 'p1', step: 'declare_attackers' });
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: wallId, defendingPlayerId: 'p2' },
        { attackerId: angelId, defendingPlayerId: 'p2' },
      ],
    });
    expect(state.cards[wallId].tapped).toBe(true);
    expect(state.cards[angelId].tapped).toBe(false); // Vigilance respected!
    expect(state.combat.attackers).toHaveLength(2);

    state = mustApply(state, { type: 'ADVANCE_STEP', playerId: 'p1' });
    expect(state.step).toBe('declare_blockers');
    // Ground Bear blocks Flying Serra Angel cleanly in full_manual!
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: bearId, blockingAttackerId: angelId }],
    });
    expect(state.combat.blockers).toHaveLength(1);

    // Advance to combat_damage -> NO auto-damage or auto-kills!
    state = mustApply(state, { type: 'ADVANCE_STEP', playerId: 'p1' });
    expect(state.step).toBe('combat_damage');
    expect(state.players[1].life).toBe(40);
    expect(state.cards[bearId].zone).toBe('battlefield');
    expect(state.cards[bearId].damageMarked).toBe(0);

    // End step -> Cleanup with 9 cards in hand: NO forced discard modal, clears temp buffs/damage!
    state = mustApply(state, { type: 'MANUAL_DRAW', playerId: 'p1', count: 5 });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: angelId,
      powerDelta: 3,
      toughnessDelta: 3,
      untilEndOfTurn: true,
    });
    state = mustApply(state, { type: 'MANUAL_SET_DAMAGE', playerId: 'p1', instanceId: angelId, amount: 2 });
    state = mustApply(state, { type: 'MANUAL_SET_STEP', playerId: 'p1', step: 'end_step' });
    state = mustApply(state, { type: 'ADVANCE_STEP', playerId: 'p1' });
    expect(state.pendingChoice).toBeNull();
    expect(state.turnNumber).toBe(2);
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.cards[angelId].damageMarked).toBe(0);
    expect(state.cards[angelId].tempPowerMod).toBe(0);

    // Bot in full_manual: NEVER dumps its hand for free — only passes priority!
    const botHandBefore = state.zones.hands.p2.length;
    const botAction = computeBotAction(state, 'p2');
    expect(botAction).toEqual({ type: 'PASS_PRIORITY', playerId: 'p2' });
    const botLoopRes = runBotLoop(state, 5);
    expect(botLoopRes.state.zones.hands.p2.length).toBe(botHandBefore);
  });
});

describe('Complete Suite of MANUAL_* Tabletop Primitives (100% MTG Coverage)', () => {
  it('supports DFC flip/transform, Face-Down 2/2 Morph/Manifest, Attach/Detach (permanent & player), and Phasing (single & board)', () => {
    let state = makeManualGame({ rulesMode: 'full_manual' });

    // 1. DFC Transform (Delver -> Insectile Aberration 3/2 Flying)
    const dfcId = findCardByName(state, 'p1', 'Delver of Secrets // Insectile Aberration');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: dfcId, toZone: 'battlefield' });
    expect(getEffectivePowerToughness(state, dfcId)).toMatchObject({ power: 1, toughness: 1 });
    expect(getEffectiveKeywords(state, dfcId)).not.toContain('Flying');

    state = mustApply(state, { type: 'MANUAL_TOGGLE_DFC_FACE', playerId: 'p1', instanceId: dfcId });
    expect(state.cards[dfcId].activeFaceIndex).toBe(1);
    expect(getEffectivePowerToughness(state, dfcId)).toMatchObject({ power: 3, toughness: 2 });
    expect(getEffectiveKeywords(state, dfcId)).toContain('Flying');

    // Play MDFC back face directly via MANUAL_MOVE_CARD activeFaceIndex
    const mdfcId = findCardByName(state, 'p1', 'Bala Ged Recovery // Bala Ged Sanctuary');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: mdfcId,
      toZone: 'battlefield',
      activeFaceIndex: 1,
    });
    expect(state.cards[mdfcId].activeFaceIndex).toBe(1);

    // 2. Face-Down 2/2 creature (Morph/Disguise/Manifest/Cloak)
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'battlefield',
      faceDown: true,
    });
    expect(state.cards[angelId].faceDown).toBe(true);
    expect(getEffectivePowerToughness(state, angelId)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectiveKeywords(state, angelId)).toEqual([]); // No printed Flying/Vigilance while face-down!

    // Turn face-up -> restores 4/4 Flying, Vigilance
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: angelId });
    expect(state.cards[angelId].faceDown).toBe(false);
    expect(getEffectivePowerToughness(state, angelId)).toMatchObject({ power: 4, toughness: 4 });
    expect(getEffectiveKeywords(state, angelId)).toContain('Flying');

    // TRAP 2.2: Moving a face-down card off battlefield clears faceDown automatically!
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: angelId, faceDown: true });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'graveyard' });
    expect(state.cards[angelId].faceDown).toBe(false);
    expect(state.cards[angelId].visibleToPlayerIds).toBeUndefined();

    // 3. Attach / Detach to permanent AND to player (Curses!)
    const greavesId = findCardByName(state, 'p1', 'Lightning Greaves');
    const auraId = findCardByName(state, 'p1', 'Rancor');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: greavesId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: auraId, toZone: 'battlefield' });

    // Reject self-attach
    expect(
      applyAction(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: greavesId, targetId: greavesId }).ok
    ).toBe(false);

    state = mustApply(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: greavesId, targetId: dfcId });
    expect(state.cards[greavesId].attachedTo).toBe(dfcId);

    // Attach Curse to opponent playerId
    state = mustApply(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: auraId, targetId: 'p2' });
    expect(state.cards[auraId].attachedTo).toBe('p2');

    // 4. Phase Out / Phase In (single permanent transitively phases attached Equipment, preserving counters!)
    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: dfcId,
      counterType: '+1/+1',
      delta: 2,
    });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', instanceId: dfcId });
    expect(isPhasedOut(state.cards[dfcId])).toBe(true);
    expect(state.cards[dfcId].phasedOut).toBe(true);
    expect(isPhasedOut(state.cards[greavesId])).toBe(true);
    expect(state.cards[greavesId].phasedOut).toBe(true);
    expect(state.cards[dfcId].counters['+1/+1']).toBe(2);

    // Phase back in -> both host & indirectly phased-out Equipment phase in!
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', instanceId: dfcId });
    expect(isPhasedOut(state.cards[dfcId])).toBe(false);
    expect(state.cards[dfcId].phasedOut).toBeUndefined();
    expect(isPhasedOut(state.cards[greavesId])).toBe(false);
    expect(state.cards[greavesId].phasedOut).toBeUndefined();

    // Full-board phase out & phase in (Teferi's Protection)
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', targetPlayerId: 'p1' });
    expect(isPhasedOut(state.cards[dfcId])).toBe(true);
    expect(isPhasedOut(state.cards[auraId])).toBe(true);
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', targetPlayerId: 'p1' });
    expect(isPhasedOut(state.cards[dfcId])).toBe(false);
    expect(isPhasedOut(state.cards[auraId])).toBe(false);

    // Detach
    state = mustApply(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: greavesId, targetId: null });
    expect(state.cards[greavesId].attachedTo).toBeUndefined();
  });

  it('supports Clone Permanent (non-legendary, 1/1 Offspring), Stack Copy -> Token resolution, Keywords add/remove/clear, Base P/T animation, Switch P/T, Damage & Note isolation', () => {
    let state = makeManualGame({ rulesMode: 'full_manual' });

    const cmdId = state.players[0].commanders[0]; // Aurelia 3/4 Legendary Flying, Vigilance, Haste
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmdId, toZone: 'battlefield' });

    // 1. Clone Aurelia as 2x non-legendary 1/1 tapped token copies (Zinnia + Helm of the Host!)
    state = mustApply(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      instanceId: cmdId,
      count: 2,
      tapped: true,
      basePowerOverride: 1,
      baseToughnessOverride: 1,
      makeNonLegendary: true,
    });
    const clones = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.isToken && c.card.name === CARDS.aurelia.name);
    expect(clones).toHaveLength(2);
    expect(clones[0].card.typeLine).not.toContain('Legendary');
    expect(clones[0].tapped).toBe(true);
    expect(getEffectivePowerToughness(state, clones[0].instanceId)).toMatchObject({ power: 1, toughness: 1 });

    // 2. Move card to stack (TRAP 2.1), copy stack item, resolve copy -> spawns Token on battlefield!
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'stack' });
    expect(state.stack).toHaveLength(1);
    const origStackId = state.stack[0].id;

    state = mustApply(state, { type: 'MANUAL_CLONE_PERMANENT', playerId: 'p1', stackItemId: origStackId });
    expect(state.stack).toHaveLength(2);
    expect(state.stack[1].isCopy).toBe(true);

    // Resolve top (the copy) -> spawns Token Serra Angel!
    state = mustApply(state, { type: 'MANUAL_RESOLVE_TOP_STACK', playerId: 'p1', mode: 'resolve' });
    const angelToken = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.card.name === 'Serra Angel');
    expect(angelToken).toBeDefined();
    expect(state.stack).toHaveLength(1);

    // Bounce original spell from stack back to hand via expanded MANUAL_RESOLVE_TOP_STACK mode!
    state = mustApply(state, {
      type: 'MANUAL_RESOLVE_TOP_STACK',
      playerId: 'p1',
      mode: 'to_hand',
      stackItemId: origStackId,
    });
    expect(state.stack).toHaveLength(0);
    expect(state.cards[angelId].zone).toBe('hand');

    // 3. Keywords: remove PRINTED keyword (Flying), add custom keyword, EOT keyword, clear_overrides
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: cmdId,
      mode: 'remove',
      keyword: 'Flying',
    });
    expect(getEffectiveKeywords(state, cmdId)).not.toContain('Flying');
    expect(getEffectiveKeywords(state, cmdId)).toContain('Vigilance');

    // Verify removedKeywords ALSO works through CR 613 layers.ts!
    const layerCheck = evaluateCardCharacteristics(state, cmdId);
    expect(layerCheck?.keywords).not.toContain('Flying');

    // Grant Lifelink permanently and Hexproof until EOT, and re-add Flying
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: cmdId,
      mode: 'add',
      keyword: 'Lifelink',
    });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: cmdId,
      mode: 'add',
      keyword: 'Hexproof',
      untilEndOfTurn: true,
    });
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: cmdId,
      mode: 'add',
      keyword: 'Flying',
    });
    const kws = getEffectiveKeywords(state, cmdId);
    expect(kws).toEqual(expect.arrayContaining(['Flying', 'Vigilance', 'Haste', 'Lifelink', 'Hexproof']));

    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: cmdId,
      mode: 'clear_overrides',
    });
    expect(getEffectiveKeywords(state, cmdId)).not.toContain('Lifelink');
    expect(getEffectiveKeywords(state, cmdId)).toContain('Flying');

    // 4. Set Base P/T animates non-creature Vehicle & stacks Layer 7b before Layer 7c counters!
    const vehicleId = findCardByName(state, 'p1', "Smuggler's Copter");
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: vehicleId, toZone: 'battlefield' });
    expect(isActiveCreature(state.cards[vehicleId], state.turnNumber)).toBe(false);
    expect(getEffectivePowerToughness(state, vehicleId)).toBeNull();

    state = mustApply(state, {
      type: 'MANUAL_SET_BASE_PT',
      playerId: 'p1',
      instanceId: vehicleId,
      power: 5,
      toughness: 4,
    });
    expect(isActiveCreature(state.cards[vehicleId], state.turnNumber)).toBe(true);
    expect(getEffectivePowerToughness(state, vehicleId)).toMatchObject({ power: 5, toughness: 4 });
    expect(evaluateCardCharacteristics(state, vehicleId)?.isCreature).toBe(true);

    // Add +1/+1 counter -> 6/5, then Switch P/T -> 5/6!
    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: vehicleId,
      counterType: '+1/+1',
      setAmount: 1,
    });
    expect(getEffectivePowerToughness(state, vehicleId)).toMatchObject({ power: 6, toughness: 5 });

    state = mustApply(state, {
      type: 'MANUAL_MODIFY_PT',
      playerId: 'p1',
      instanceId: vehicleId,
      switchPT: true,
    });
    expect(getEffectivePowerToughness(state, vehicleId)).toMatchObject({ power: 5, toughness: 6 });

    // Clear base P/T & reset P/T mods
    state = mustApply(state, {
      type: 'MANUAL_SET_BASE_PT',
      playerId: 'p1',
      instanceId: vehicleId,
      power: null,
      toughness: null,
    });
    state = mustApply(state, { type: 'MANUAL_MODIFY_PT', playerId: 'p1', instanceId: vehicleId, reset: true });
    expect(isActiveCreature(state.cards[vehicleId], state.turnNumber)).toBe(false);

    // 5. Mark & clear damage + keepCounters on move (Skullbriar!)
    state = mustApply(state, { type: 'MANUAL_SET_DAMAGE', playerId: 'p1', instanceId: cmdId, amount: 3 });
    expect(state.cards[cmdId].damageMarked).toBe(3);
    state = mustApply(state, { type: 'MANUAL_SET_DAMAGE', playerId: 'p1', instanceId: cmdId, delta: -1 });
    expect(state.cards[cmdId].damageMarked).toBe(2);

    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: cmdId,
      counterType: '+1/+1',
      delta: 4,
    });
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: cmdId,
      toZone: 'command',
      keepCounters: true,
    });
    expect(state.cards[cmdId].counters['+1/+1']).toBe(4);

    // 6. TRAP 3: User `card.note` NEVER overwrites internal `card.notes` (phasing tag stays intact!)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cmdId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', instanceId: cmdId });
    state = mustApply(state, {
      type: 'MANUAL_SET_NOTE',
      playerId: 'p1',
      instanceId: cmdId,
      note: 'Named: Faeries | Ring-bearer',
    });
    expect(state.cards[cmdId].note).toBe('Named: Faeries | Ring-bearer');
    expect(isPhasedOut(state.cards[cmdId])).toBe(true);
    state = mustApply(state, { type: 'MANUAL_SET_NOTE', playerId: 'p1', instanceId: cmdId, note: null });
    expect(state.cards[cmdId].note).toBeUndefined();
    expect(isPhasedOut(state.cards[cmdId])).toBe(true);
  });

  it('supports Mana, Commander Tax, Player Counters, ALL 8 Game Markers + Emblems, Custom Tokens with counters/text, Push Stack Item, and Turn/Step/ExtraTurn/CantUntap', () => {
    let state = makeManualGame({ rulesMode: 'full_manual' });

    // Mana pool adjustments (works for non-host player p2 too!)
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_MANA',
      playerId: 'p2',
      targetPlayerId: 'p2',
      mana: { W: 2, U: 3, C: 1 },
    });
    expect(state.players[1].manaPool).toEqual({ W: 2, U: 3, B: 0, R: 0, G: 0, C: 1 });
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_MANA',
      playerId: 'p2',
      targetPlayerId: 'p2',
      color: 'U',
      delta: -2,
    });
    expect(state.players[1].manaPool.U).toBe(1);
    state = mustApply(state, { type: 'MANUAL_ADJUST_MANA', playerId: 'p2', clear: true });
    expect(state.players[1].manaPool).toEqual({ W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 });

    // Commander tax manual edit
    const cmdId = state.players[0].commanders[0];
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_COMMANDER_TAX',
      playerId: 'p1',
      targetPlayerId: 'p1',
      commanderInstanceId: cmdId,
      delta: 4,
    });
    expect(state.players[0].commanderTax[cmdId]).toBe(4);
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_COMMANDER_TAX',
      playerId: 'p1',
      targetPlayerId: 'p1',
      commanderInstanceId: cmdId,
      setAmount: 2,
    });
    expect(state.players[0].commanderTax[cmdId]).toBe(2);

    // Player counters (energy, experience, rad, custom, and poison sync!)
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_PLAYER_COUNTER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      counterType: 'Energy',
      delta: 5,
    });
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_PLAYER_COUNTER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      counterType: 'experience',
      setAmount: 3,
    });
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_PLAYER_COUNTER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      counterType: 'poison',
      delta: 4,
    });
    expect(state.players[0].playerCounters).toEqual({ energy: 5, experience: 3 });
    expect(state.players[0].poison).toBe(4);

    // All 8 Game Markers
    state = mustApply(state, { type: 'MANUAL_SET_GAME_MARKER', playerId: 'p1', marker: 'monarch', targetPlayerId: 'p2' });
    expect(state.markers?.monarchPlayerId).toBe('p2');
    expect(getMonarch(state)).toBe('p2');

    state = mustApply(state, { type: 'MANUAL_SET_GAME_MARKER', playerId: 'p1', marker: 'initiative', targetPlayerId: 'p1' });
    expect(state.markers?.initiativePlayerId).toBe('p1');

    state = mustApply(state, { type: 'MANUAL_SET_GAME_MARKER', playerId: 'p1', marker: 'day_night', dayNight: 'night' });
    expect(state.markers?.dayNight).toBe('night');

    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'ring_level',
      targetPlayerId: 'p1',
      ringLevel: 99, // clamped to 4!
    });
    expect(state.markers?.ringLevelByPlayer?.p1).toBe(4);

    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'citys_blessing',
      targetPlayerId: 'p1',
      citysBlessing: true,
    });
    expect(state.markers?.citysBlessingByPlayer?.p1).toBe(true);

    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'dungeon_room',
      targetPlayerId: 'p1',
      dungeonRoom: 'Secret Entrance',
    });
    expect(state.markers?.dungeonRoomByPlayer?.p1).toBe('Secret Entrance');

    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'add_emblem',
      targetPlayerId: 'p1',
      emblem: {
        id: 'emb_chandra',
        name: 'Chandra Emblem',
        text: 'At the beginning of your upkeep, this emblem deals 1 damage to you.',
        sourceCardName: 'Chandra, Awakened Inferno',
      },
    });
    expect(state.players[0].emblems).toHaveLength(1);
    expect(state.players[0].emblems?.[0].name).toBe('Chandra Emblem');

    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'remove_emblem',
      targetPlayerId: 'p1',
      emblemId: 'emb_chandra',
    });
    expect(state.players[0].emblems).toHaveLength(0);

    // Enhanced MANUAL_CREATE_TOKEN with oracleText, counters & count up to 50
    state = mustApply(state, {
      type: 'MANUAL_CREATE_TOKEN',
      playerId: 'p1',
      name: 'Incubator',
      power: 0,
      toughness: 0,
      colors: [],
      typeLine: 'Token Artifact — Incubator',
      oracleText: '{2}: Transform this artifact.',
      counters: { '+1/+1': 3 },
      count: 30,
    });
    const incubators = state.zones.battlefield
      .map((id) => state.cards[id])
      .filter((c) => c.card.name === 'Incubator');
    expect(incubators).toHaveLength(30);
    expect(incubators[0].counters['+1/+1']).toBe(3);
    expect(incubators[0].card.oracleText).toContain('Transform');

    // MANUAL_PUSH_STACK_ITEM
    state = mustApply(state, {
      type: 'MANUAL_PUSH_STACK_ITEM',
      playerId: 'p1',
      kind: 'triggered_ability',
      cardName: 'Maralen, Fae Ascendant',
      abilityText: 'Exile top card of each opponent library.',
    });
    expect(state.stack).toHaveLength(1);
    expect(state.stack[0].kind).toBe('triggered_ability');

    // MANUAL_TOGGLE_CANT_UNTAP + MANUAL_PASS_TURN + queueExtraTurnOnly + keepMana
    const bearId = findCardByName(state, 'p2', 'Grizzly Bears');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p2',
      instanceId: bearId,
      toZone: 'battlefield',
      toOwnerId: 'p2',
      tapped: true,
    });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_CANT_UNTAP', playerId: 'p1', instanceId: bearId });
    expect(state.cards[bearId].cantUntapNextUntap).toBe(true);

    // Queue an extra turn for p1, keep mana, pass turn -> p1 takes extra turn!
    state = mustApply(state, { type: 'MANUAL_ADJUST_MANA', playerId: 'p1', color: 'G', delta: 4 });
    state = mustApply(state, {
      type: 'MANUAL_PASS_TURN',
      playerId: 'p1',
      queueExtraTurnOnly: true,
      nextActivePlayerId: 'p1',
    });
    expect(state.extraTurnQueue).toEqual(['p1']);
    state = mustApply(state, { type: 'MANUAL_PASS_TURN', playerId: 'p1', keepMana: true });
    expect(state.players[state.activePlayerIndex].id).toBe('p1');
    expect(state.players[0].manaPool.G).toBe(4);
    expect(state.extraTurnQueue).toBeUndefined();

    // Pass turn to p2 -> stunned Bear stays tapped & flag resets!
    state = mustApply(state, { type: 'MANUAL_PASS_TURN', playerId: 'p1' });
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.cards[bearId].tapped).toBe(true);
    expect(state.cards[bearId].cantUntapNextUntap).toBe(false);
  });

  it('produces 100% deterministic seeded RNG for Dice (d4..d100 + Planar), Coins, and Random From Hand', () => {
    const stateA = makeManualGame({ rulesMode: 'full_manual', seed: 424242 });
    const stateB = makeManualGame({ rulesMode: 'full_manual', seed: 424242 });

    const runSequence = (s: GameState): { state: GameState; msgs: string[] } => {
      const msgs: string[] = [];
      let cur = s;
      const exec = (act: Parameters<typeof applyAction>[1]) => {
        const res = applyAction(cur, act);
        expect(res.ok).toBe(true);
        msgs.push(...res.events);
        cur = res.state;
      };
      exec({ type: 'MANUAL_ROLL_DIE', playerId: 'p1', sides: 20, count: 3, reason: 'Deck of Many Things' });
      exec({ type: 'MANUAL_ROLL_DIE', playerId: 'p1', sides: 6, count: 4, kind: 'planar' });
      exec({ type: 'MANUAL_FLIP_COIN', playerId: 'p1', count: 5, called: 'heads', reason: 'Yusri' });
      exec({ type: 'MANUAL_RANDOM_FROM_HAND', playerId: 'p1', mode: 'discard', count: 1 });
      exec({ type: 'MANUAL_RANDOM_FROM_HAND', playerId: 'p1', mode: 'exile', count: 1 });
      exec({ type: 'MANUAL_RANDOM_FROM_HAND', playerId: 'p1', mode: 'reveal', count: 1 });
      return { state: cur, msgs };
    };

    const resA = runSequence(stateA);
    const resB = runSequence(stateB);

    expect(resA.msgs).toEqual(resB.msgs);
    expect(resA.state.rngSeed).toBe(resB.state.rngSeed);
    expect(resA.state.rngSeed).not.toBe(stateA.rngSeed);
    expect(resA.state.zones.graveyards.p1).toHaveLength(1);
    expect(resA.state.zones.exile).toHaveLength(1);
    expect(
      resA.state.zones.hands.p1.some((id) => resA.state.cards[id]?.revealedToAll === true)
    ).toBe(true);
  });

  it('enforces strict multiplayer hidden-info privacy across Face-Down Permanents, Face-Down Exile, Opponent Peeks, Reorder Top, and Public/Private Reveals', () => {
    let state = makeManualGame({ rulesMode: 'full_manual' });

    // 1. Battlefield face-down permanent (CR 708.5): controller p1 sees real card, opponent p2 & publicState see Hidden Card!
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'battlefield',
      faceDown: true,
    });
    // Verify log did NOT leak "Serra Angel"!
    expect(state.log[state.log.length - 1].message).not.toContain('Serra Angel');

    let redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.cards[angelId].card.name).toBe('Hidden Card');
    expect(redacted.publicState.cards[angelId].faceDown).toBe(true);

    const p1Merged1 = mergePrivateView(redacted.publicState, redacted.privateViews.p1);
    const p2Merged1 = mergePrivateView(redacted.publicState, redacted.privateViews.p2);
    expect(p1Merged1.cards[angelId].card.name).toBe('Serra Angel');
    expect(p1Merged1.cards[angelId].faceDown).toBe(true);
    expect(p2Merged1.cards[angelId].card.name).toBe('Hidden Card');

    // 2. Face-down exile of opponent's top library card (Evelyn / Gonti!): only p1 can inspect!
    const p2TopId = state.zones.libraries.p2[0];
    const p2TopRealName = state.cards[p2TopId].card.name;
    state = mustApply(state, {
      type: 'MANUAL_EXILE_TOP',
      playerId: 'p1',
      targetPlayerId: 'p2',
      count: 1,
      faceDown: true,
      visibleToPlayerIds: ['p1'],
    });
    expect(state.log[state.log.length - 1].message).not.toContain(p2TopRealName);

    redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.cards[p2TopId].card.name).toBe('Hidden Card');
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p1).cards[p2TopId].card.name).toBe(
      p2TopRealName
    );
    expect(mergePrivateView(redacted.publicState, redacted.privateViews.p2).cards[p2TopId].card.name).toBe(
      'Hidden Card'
    );

    // 3. Opponent library peek (Maralen / Bribery!): p1 peeks top 3 of p2's library privately!
    const expectedTop3 = state.zones.libraries.p2.slice(0, 3);
    state = mustApply(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p2',
      zone: 'library',
      count: 3,
      from: 'top',
    });
    redacted = redactGameStateForPublic(state);
    // publicState.activePeeks MUST redact cardInstanceIds to []!
    expect(redacted.publicState.activePeeks).toHaveLength(1);
    expect(redacted.publicState.activePeeks?.[0].cardInstanceIds).toEqual([]);
    // p2 does NOT receive p1's private peek cards!
    const p2PeekView = mergePrivateView(redacted.publicState, redacted.privateViews.p2);
    expect(p2PeekView.activePeeks?.[0].cardInstanceIds).toEqual([]);
    expect(p2PeekView.cards[expectedTop3[0]]).toBeUndefined();
    // p1 receives full real cardInstanceIds and CardInstances!
    const p1PeekView = mergePrivateView(redacted.publicState, redacted.privateViews.p1);
    expect(p1PeekView.activePeeks?.[0].cardInstanceIds).toEqual(expectedTop3);
    expect(p1PeekView.cards[expectedTop3[0]].card.name).toBe(state.cards[expectedTop3[0]].card.name);

    // 4. Reorder Top / Bottom / Surveil to GY on p2's library
    const [c0, c1, c2] = expectedTop3;
    state = mustApply(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p2',
      topOrderIds: [c2],
      bottomIds: [c0],
      graveyardIds: [c1],
    });
    expect(state.zones.libraries.p2[0]).toBe(c2);
    expect(state.zones.libraries.p2[state.zones.libraries.p2.length - 1]).toBe(c0);
    expect(state.zones.graveyards.p2).toContain(c1);
    // Peek updated cleanly: only c2 remains on top!
    expect(state.activePeeks?.[0].cardInstanceIds).toEqual([c2]);

    // Close peek with shuffleAfter: true -> closes peek and shuffles p2's library!
    state = mustApply(state, {
      type: 'MANUAL_CLOSE_PEEK',
      playerId: 'p1',
      peekId: state.activePeeks?.[0].id,
      shuffleAfter: true,
    });
    expect(state.activePeeks).toBeUndefined();

    // 5. Public Reveal of Hand & Top of Library (Telepathy / Courser of Kruphix) + Hide
    const p1HandCardId = state.zones.hands.p1[0];
    const p1TopLibId = state.zones.libraries.p1[0];
    state = mustApply(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [p1HandCardId],
      revealTopLibrary: 1,
      toPlayers: 'all',
    });
    redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.zones.hands.p1).toContain(p1HandCardId);
    expect(redacted.publicState.cards[p1HandCardId].card.name).toBe(state.cards[p1HandCardId].card.name);
    expect(redacted.publicState.zones.libraries.p1[0]).toBe(p1TopLibId);
    expect(redacted.publicState.cards[p1TopLibId].card.name).toBe(state.cards[p1TopLibId].card.name);

    // Non-revealed hand card stays redacted!
    const p1SecretHandCardId = state.zones.hands.p1[1];
    expect(redacted.publicState.cards[p1SecretHandCardId]).toBeUndefined();

    // Hide them again -> immediately re-redacted in publicState!
    state = mustApply(state, {
      type: 'MANUAL_REVEAL_CARDS',
      playerId: 'p1',
      instanceIds: [p1HandCardId, p1TopLibId],
      hide: true,
    });
    redacted = redactGameStateForPublic(state);
    expect(redacted.publicState.cards[p1HandCardId]).toBeUndefined();
    expect(redacted.publicState.cards[p1TopLibId]).toBeUndefined();
  });

  it('preserves strict deep-clone purity and Undo rollback across all new nested full-manual fields', () => {
    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: makeSimpleDeck('UndoA', CARDS.aurelia, [{ card: CARDS.plains, quantity: 10 }]),
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Bob',
          deck: makeSimpleDeck('UndoB', CARDS.aesi, [{ card: CARDS.island, quantity: 10 }]),
        },
      ],
      settings: { rulesMode: 'full_manual', allowUndo: true },
      rngSeed: 99,
    });

    state = mustApply(state, {
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'add_emblem',
      targetPlayerId: 'p1',
      emblem: { id: 'e1', name: 'Test Emblem', text: 'Test' },
    });
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_PLAYER_COUNTER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      counterType: 'energy',
      delta: 3,
    });

    const beforeNextAction = state;
    // Mutating action: add 4 more energy -> verify previous state snapshot is NOT mutated!
    state = mustApply(state, {
      type: 'MANUAL_ADJUST_PLAYER_COUNTER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      counterType: 'energy',
      delta: 4,
    });
    expect(beforeNextAction.players[0].playerCounters?.energy).toBe(3);
    expect(state.players[0].playerCounters?.energy).toBe(7);

    // Undo rolls back energy cleanly from 7 -> 3 while preserving emblem e1!
    state = mustApply(state, { type: 'REQUEST_UNDO', playerId: 'p1', reason: 'Oops' });
    state = mustApply(state, {
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: state.pendingChoice!.id,
      approved: true,
    });
    expect(state.players[0].playerCounters?.energy).toBe(3);
    expect(state.players[0].emblems).toHaveLength(1);
  });

  it('keeps manual overrides, Curse player attachment, Nth library placement, and NaN guards safe in Auto mode too', () => {
    const curseCard = makeCard({
      name: 'Overwhelming Splendor',
      manaCost: '{6}{W}{W}',
      cmc: 8,
      typeLine: 'Enchantment — Aura Curse',
      oracleText: 'Enchant player\nCreatures enchanted player controls lose all abilities and have base power and toughness 1/1.',
      colors: ['W'],
      colorIdentity: ['W'],
    });

    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: makeSimpleDeck('AutoCompatA', CARDS.aurelia, [
            { card: CARDS.plains, quantity: 10 },
            { card: CARDS.serraAngel, quantity: 1 },
            { card: VEHICLE_CARD, quantity: 1 },
            { card: curseCard, quantity: 1 },
          ]),
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Bob',
          deck: makeSimpleDeck('AutoCompatB', CARDS.aesi, [{ card: CARDS.island, quantity: 10 }]),
        },
      ],
      settings: { rulesMode: 'auto', allowUndo: true },
      rngSeed: 123,
    });

    // Curse attached to player p2 MUST survive SBA check in Auto mode!
    const curseId = findCardByName(state, 'p1', 'Overwhelming Splendor');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: curseId, toZone: 'battlefield' });
    // Note: moving an unattached Aura in auto mode triggers SBA -> put it directly and attach, or test attach on battlefield:
    // Actually in Auto mode, Curse enters unattached and SBA sends it to GY if done in two steps — move back & check attach in full_manual or test Curse spawned onto battlefield with attach:
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: curseId, toZone: 'hand' });
    // Put Serra Angel & Vehicle on battlefield in Auto mode and verify Set Base P/T + Remove Keyword through layers.ts!
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    const copterId = findCardByName(state, 'p1', "Smuggler's Copter");
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: copterId, toZone: 'battlefield' });

    // Remove printed Flying from Serra Angel in Auto mode -> layers.ts honors removedKeywords!
    state = mustApply(state, {
      type: 'MANUAL_MODIFY_KEYWORDS',
      playerId: 'p1',
      instanceId: angelId,
      mode: 'remove',
      keyword: 'Flying',
    });
    expect(getEffectiveKeywords(state, angelId)).not.toContain('Flying');
    expect(getEffectiveKeywords(state, angelId)).toContain('Vigilance');

    // Animate Vehicle with Set Base P/T 4/4 + +1/+1 counter = 5/5 in Auto mode!
    state = mustApply(state, {
      type: 'MANUAL_SET_BASE_PT',
      playerId: 'p1',
      instanceId: copterId,
      power: 4,
      toughness: 4,
    });
    state = mustApply(state, {
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: copterId,
      counterType: '+1/+1',
      delta: 1,
    });
    expect(getEffectivePowerToughness(state, copterId)).toMatchObject({ power: 5, toughness: 5 });

    // Move card to exact Nth position (index 2 = 3rd from top) in library
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: curseId,
      toZone: 'library',
      position: 2,
    });
    expect(state.zones.libraries.p1[2]).toBe(curseId);

    // NaN guard: passing NaN delta NEVER corrupts player life, poison, or mana pool!
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p1', delta: Number.NaN });
    state = mustApply(state, { type: 'MANUAL_ADJUST_POISON', playerId: 'p1', targetPlayerId: 'p1', delta: Number.NaN });
    state = mustApply(state, { type: 'MANUAL_ADJUST_MANA', playerId: 'p1', color: 'W', delta: Number.NaN });
    expect(Number.isFinite(state.players[0].life)).toBe(true);
    expect(state.players[0].life).toBe(40);
    expect(state.players[0].poison).toBe(0);
    expect(state.players[0].manaPool.W).toBe(0);

    // Curse attached to player in Auto mode survives subsequent SBA pass!
    state = {
      ...state,
      cards: {
        ...state.cards,
        [curseId]: { ...state.cards[curseId], zone: 'battlefield', attachedTo: 'p2' },
      },
      zones: {
        ...state.zones,
        libraries: {
          ...state.zones.libraries,
          p1: state.zones.libraries.p1.filter((id) => id !== curseId),
        },
        battlefield: [...state.zones.battlefield, curseId],
      },
    };
    state = mustApply(state, { type: 'MANUAL_ADJUST_LIFE', playerId: 'p1', targetPlayerId: 'p2', delta: -1 });
    expect(state.cards[curseId].zone).toBe('battlefield');
    expect(state.cards[curseId].attachedTo).toBe('p2');
  });

  it('prevents Scry/Tutor PendingChoice corruption by Morphs/Exile/Peeks, blocks cross-player peek leakage on library reorder, and syncs phasedOut on Auto untap phase-in', () => {
    let state = makeManualGame({ rulesMode: 'auto' });

    // Regression 1: Scry/Tutor PendingChoice MUST NOT be polluted by controller's Morphs, face-down exile, or activePeeks!
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'battlefield',
      faceDown: true,
    });
    const p2ExileId = state.zones.libraries.p2[0];
    state = mustApply(state, {
      type: 'MANUAL_EXILE_TOP',
      playerId: 'p1',
      targetPlayerId: 'p2',
      count: 1,
      faceDown: true,
      visibleToPlayerIds: ['p1'],
    });
    const p2PeekId = state.zones.libraries.p2[0];
    state = mustApply(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p2',
      zone: 'library',
      count: 1,
    });

    // Open a Scry 2 PendingChoice for p1 over ONLY top 2 cards of p1's library
    const scryIds = state.zones.libraries.p1.slice(0, 2);
    const stateWithScry: GameState = {
      ...state,
      pendingChoice: {
        id: 'choice_scry_reg_1',
        kind: 'scry',
        playerId: 'p1',
        prompt: 'Scry 2',
        minSelections: 0,
        maxSelections: 2,
        candidateInstanceIds: scryIds,
        options: scryIds.map((id) => ({
          id,
          label: state.cards[id].card.name,
          description: state.cards[id].card.typeLine,
          instanceId: id,
        })),
      },
    };

    const redacted = redactGameStateForPublic(stateWithScry);
    const p1Merged = mergePrivateView(redacted.publicState, redacted.privateViews.p1);
    expect(p1Merged.pendingChoice?.candidateInstanceIds).toEqual(scryIds);
    expect(p1Merged.pendingChoice?.options.map((o) => o.instanceId)).toEqual(scryIds);
    expect(p1Merged.pendingChoice?.candidateInstanceIds).not.toContain(angelId);
    expect(p1Merged.pendingChoice?.candidateInstanceIds).not.toContain(p2ExileId);
    expect(p1Merged.pendingChoice?.candidateInstanceIds).not.toContain(p2PeekId);
    // And controller STILL sees their Morph, face-down exile, and peek cards in merged.cards!
    expect(p1Merged.cards[angelId].card.name).toBe('Serra Angel');
    expect(p1Merged.cards[p2ExileId].card.name).toBe(state.cards[p2ExileId].card.name);
    expect(p1Merged.cards[p2PeekId].card.name).toBe(state.cards[p2PeekId].card.name);

    // Regression 2: Cross-player privacy leak on MANUAL_REORDER_LIBRARY_TOP!
    // p2 peeks top 1 [c0] of p1's library; then p1 peeks top 3 [c0,c1,c2] and reorders [c2,c1,c0].
    // p2 MUST NOT receive unpeeked c1 or c2 in activePeeks or privateViews.p2.revealedCards!
    const [c0, c1, c2] = state.zones.libraries.p1.slice(0, 3);
    state = mustApply(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p2',
      targetPlayerId: 'p1',
      zone: 'library',
      count: 1,
    });
    state = mustApply(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p1',
      zone: 'library',
      count: 3,
    });
    state = mustApply(state, {
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: 'p1',
      targetPlayerId: 'p1',
      topOrderIds: [c2, c1, c0],
    });
    const afterReorderRedacted = redactGameStateForPublic(state);
    const p2AfterReorder = mergePrivateView(
      afterReorderRedacted.publicState,
      afterReorderRedacted.privateViews.p2
    );
    expect(p2AfterReorder.cards[c1]).toBeUndefined();
    expect(p2AfterReorder.cards[c2]).toBeUndefined();
    expect(
      (afterReorderRedacted.privateViews.p2.activePeeks ?? []).filter(
        (pk) => pk.viewerPlayerId === 'p2' && pk.targetPlayerId === 'p1'
      )
    ).toHaveLength(0);
    // Meanwhile p1's own peek reflects the exact new order [c2, c1, c0]!
    const p1OwnPeek = afterReorderRedacted.privateViews.p1.activePeeks?.find(
      (pk) => pk.viewerPlayerId === 'p1' && pk.targetPlayerId === 'p1'
    );
    expect(p1OwnPeek?.cardInstanceIds).toEqual([c2, c1, c0]);

    // Regression 3: Auto-mode untap phase-in (`phaseInPlayerBoard`) clears BOTH `__phased_out` tag AND `card.phasedOut`!
    const greavesId = findCardByName(state, 'p1', 'Lightning Greaves');
    state = mustApply(state, { type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: 'p1', instanceId: angelId, faceDown: false });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: greavesId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: greavesId, targetId: angelId });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', instanceId: angelId });
    expect(state.cards[angelId].phasedOut).toBe(true);
    expect(state.cards[greavesId].phasedOut).toBe(true);
    expect(isPhasedOut(state.cards[angelId])).toBe(true);
    expect(isPhasedOut(state.cards[greavesId])).toBe(true);

    // Run Auto-mode untap phase-in (as called by `beginNewTurn`!)
    const phaseInRes = phaseInPlayerBoard(state, 'p1');
    expect(phaseInRes.phasedInIds).toEqual(expect.arrayContaining([angelId, greavesId]));
    expect(state.cards[angelId].phasedOut).toBeUndefined();
    expect(state.cards[greavesId].phasedOut).toBeUndefined();
    expect(isPhasedOut(state.cards[angelId])).toBe(false);
    expect(isPhasedOut(state.cards[greavesId])).toBe(false);
  });

  it('prevents ability-copy token spawning, resolves Adventure creatures to battlefield, masks ALL face-down public logs/clones, and validates toOwnerId', () => {
    const adventureCard: CardData = {
      ...makeCard({
        name: 'Bonecrusher Giant // Stomp',
        manaCost: '{2}{R}',
        cmc: 3,
        typeLine: 'Creature — Giant // Instant — Adventure',
        oracleText: 'Whenever Bonecrusher Giant becomes the target of a spell, it deals 2 damage to that spell\'s controller.',
        colors: ['R'],
        colorIdentity: ['R'],
        power: '4',
        toughness: '3',
        layout: 'adventure',
      }),
      cardFaces: [
        {
          name: 'Bonecrusher Giant',
          manaCost: '{2}{R}',
          typeLine: 'Creature — Giant',
          oracleText: 'Whenever Bonecrusher Giant becomes the target of a spell, it deals 2 damage to that spell\'s controller.',
          colors: ['R'],
          power: '4',
          toughness: '3',
        },
        {
          name: 'Stomp',
          manaCost: '{1}{R}',
          typeLine: 'Instant — Adventure',
          oracleText: 'Damage can\'t be prevented this turn. Stomp deals 2 damage to any target.',
          colors: ['R'],
        },
      ],
    };

    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'u1',
          name: 'Alice',
          deck: makeSimpleDeck('RegDeckA', CARDS.aurelia, [
            { card: CARDS.llanowarElves, quantity: 1 },
            { card: CARDS.serraAngel, quantity: 1 },
            { card: CARDS.lightningGreaves, quantity: 1 },
            { card: adventureCard, quantity: 1 },
            { card: CARDS.plains, quantity: 6 },
          ]),
        },
        {
          id: 'p2',
          uid: 'u2',
          name: 'Bob',
          deck: makeSimpleDeck('RegDeckB', CARDS.aesi, [
            { card: CARDS.grizzlyBears, quantity: 2 },
            { card: CARDS.island, quantity: 8 },
          ]),
        },
      ],
      settings: { rulesMode: 'full_manual', allowUndo: true },
      rngSeed: 555,
    });

    // Regression A1: Copying & resolving an activated/triggered ability on the stack MUST NOT spawn a Token copy!
    const elfId = findCardByName(state, 'p1', 'Llanowar Elves');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: elfId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elfId });
    const abStackId = state.stack[0].id;
    state = mustApply(state, { type: 'MANUAL_CLONE_PERMANENT', playerId: 'p1', stackItemId: abStackId });
    expect(state.stack).toHaveLength(2);
    const bfCountBefore = state.zones.battlefield.length;
    state = mustApply(state, { type: 'MANUAL_RESOLVE_TOP_STACK', playerId: 'p1', mode: 'resolve' });
    expect(state.stack).toHaveLength(1);
    expect(state.zones.battlefield.length).toBe(bfCountBefore); // ZERO token spawned for ability copy!
    // Clear original ability
    state = mustApply(state, { type: 'MANUAL_RESOLVE_TOP_STACK', playerId: 'p1', mode: 'resolve' });

    // Regression A2: Adventure creature (Creature // Instant) resolves onto BATTLEFIELD (not graveyard!)
    const giantId = findCardByName(state, 'p1', 'Bonecrusher Giant // Stomp');
    state = mustApply(state, { type: 'CAST_SPELL', playerId: 'p1', instanceId: giantId });
    state = passAllPriority(state);
    expect(state.cards[giantId].zone).toBe('battlefield');

    // Regression B: Face-down card identities NEVER leak into public state.log OR when cloned (CR 707.2)!
    const angelId = findCardByName(state, 'p1', 'Serra Angel');
    const greavesId = findCardByName(state, 'p1', 'Lightning Greaves');
    const bearId = findCardByName(state, 'p2', 'Grizzly Bears');
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: greavesId, toZone: 'battlefield' });
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p2', instanceId: bearId, toZone: 'battlefield', toOwnerId: 'p2' });
    const logStart = state.log.length;

    // Place Serra Angel face-down on battlefield
    state = mustApply(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'battlefield',
      faceDown: true,
    });
    // Exercise EVERY manual action on the face-down permanent
    state = mustApply(state, { type: 'MANUAL_MODIFY_PT', playerId: 'p1', instanceId: angelId, powerDelta: 1, toughnessDelta: 1 });
    state = mustApply(state, { type: 'MANUAL_MODIFY_KEYWORDS', playerId: 'p1', instanceId: angelId, mode: 'add', keyword: 'Deathtouch' });
    state = mustApply(state, { type: 'MANUAL_MODIFY_KEYWORDS', playerId: 'p1', instanceId: angelId, mode: 'remove', keyword: 'Deathtouch' });
    state = mustApply(state, { type: 'MANUAL_MODIFY_KEYWORDS', playerId: 'p1', instanceId: angelId, mode: 'clear_overrides' });
    state = mustApply(state, { type: 'MANUAL_SET_BASE_PT', playerId: 'p1', instanceId: angelId, power: 3, toughness: 3 });
    state = mustApply(state, { type: 'MANUAL_SET_BASE_PT', playerId: 'p1', instanceId: angelId, power: null, toughness: null });
    state = mustApply(state, { type: 'MANUAL_SET_DAMAGE', playerId: 'p1', instanceId: angelId, amount: 1 });
    state = mustApply(state, { type: 'MANUAL_SET_NOTE', playerId: 'p1', instanceId: angelId, note: 'Manifested' });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_CANT_UNTAP', playerId: 'p1', instanceId: angelId });
    state = mustApply(state, { type: 'MANUAL_ATTACH_CARD', playerId: 'p1', instanceId: greavesId, targetId: angelId });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', instanceId: angelId });
    state = mustApply(state, { type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: 'p1', instanceId: angelId });
    state = mustApply(state, { type: 'MANUAL_SET_STEP', playerId: 'p1', step: 'declare_attackers' });
    state = mustApply(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: angelId, defendingPlayerId: 'p2' }],
    });
    state = mustApply(state, { type: 'ADVANCE_STEP', playerId: 'p1' });
    state = mustApply(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [{ blockerId: bearId, blockingAttackerId: angelId }],
    });

    // Clone the face-down permanent -> CR 707.2 generic 2/2 colorless nameless creature token (NOT Serra Angel!)
    state = mustApply(state, { type: 'MANUAL_CLONE_PERMANENT', playerId: 'p1', instanceId: angelId });
    const fdClone = state.zones.battlefield
      .map((id) => state.cards[id])
      .find((c) => c.isToken && c.instanceId.startsWith('tok_facedown_clone_'));
    expect(fdClone).toBeDefined();
    expect(fdClone!.card.name).toBe('Face-down Copy');
    expect(fdClone!.card.name).not.toContain('Serra Angel');
    expect(fdClone!.card.keywords).toEqual([]);
    expect(getEffectivePowerToughness(state, fdClone!.instanceId)).toMatchObject({ power: 2, toughness: 2 });

    // Move face-down permanent to hand (wasFaceDown -> non-public zone MUST NOT leak name!)
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: angelId, toZone: 'hand' });
    expect(state.cards[angelId].faceDown).toBe(false);

    // Assert ZERO public log entries emitted after placing face-down EVER mentioned "Serra Angel"!
    const newLogs = state.log.slice(logStart);
    for (const entry of newLogs) {
      expect(entry.message).not.toContain('Serra Angel');
      expect(entry.cardName).not.toBe('Serra Angel');
    }

    // Regression C: MANUAL_MOVE_CARD rejects invalid `toOwnerId` so no card can strand in a ghost zone!
    const badMove = applyAction(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: angelId,
      toZone: 'hand',
      toOwnerId: 'ghost_player_999',
    });
    expect(badMove.ok).toBe(false);
    expect(badMove.error).toContain('toOwnerId');

    // Regression D: NaN count on stack copy does NOT skip or log NaN!
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elfId });
    const stackBeforeNan = state.stack.length;
    state = mustApply(state, {
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      stackItemId: state.stack[state.stack.length - 1].id,
      count: Number.NaN,
    });
    expect(state.stack.length).toBe(stackBeforeNan + 1);
    expect(state.log[state.log.length - 1].message).not.toContain('NaN');
  });
});
