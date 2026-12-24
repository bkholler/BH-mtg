import { describe, expect, it } from 'vitest';
import type { CardData } from '@/types';
import { SAMPLE_CARDS_BY_NAME, SAMPLE_DECKS } from '@/data';
import { applyAction, createSandboxGame } from '@/engine';

const JACE_PW: CardData = {
  id: 'jace-tms-sandbox',
  oracleId: 'jace-tms-oracle',
  name: 'Jace, the Mind Sculptor',
  manaCost: '{2}{U}{U}',
  cmc: 4,
  typeLine: 'Legendary Planeswalker — Jace',
  oracleText:
    '+2: Look at the top card of target player\'s library. You may put that card on the bottom of that player\'s library.\n0: Draw three cards, then put two cards from your hand on top of your library in any order.\n-1: Return target creature to its owner\'s hand.\n-12: Exile all cards from target player\'s library, then that player shuffles their hand into their library.',
  colors: ['U'],
  colorIdentity: ['U'],
  keywords: [],
  loyalty: '3',
  legalities: { commander: 'legal' },
  set: 'wwk',
  collectorNumber: '31',
  layout: 'normal',
};

describe('Interactive Rules Sandbox Engine Actions (SANDBOX_*)', () => {
  it('createSandboxGame skips mulligan, applies custom life/mana/placements, and supports live card spawning across all zones', () => {
    const solRing = SAMPLE_CARDS_BY_NAME['Sol Ring'];
    const aurelia = SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'];
    const bolt = SAMPLE_CARDS_BY_NAME['Lightning Bolt'];
    const counterspell = SAMPLE_CARDS_BY_NAME['Counterspell'];

    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Ben',
          deck: SAMPLE_DECKS[0],
          life: 35,
          startingMana: { R: 5, U: 5 },
          clearOpeningHand: true,
          placements: [
            { card: solRing, zone: 'battlefield' },
            { card: bolt, zone: 'hand' },
          ],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Opponent 1',
          deck: SAMPLE_DECKS[1],
          life: 25,
          startingMana: { U: 5 },
          clearOpeningHand: true,
          placements: [{ card: counterspell, zone: 'hand' }],
        },
      ],
      rngSeed: 42,
    });

    expect(state.status).toBe('playing');
    expect(state.step).toBe('precombat_main');
    expect(state.players[0].life).toBe(35);
    expect(state.players[1].life).toBe(25);
    expect(state.players[0].manaPool.R).toBe(5);
    expect(state.zones.hands['p1']).toHaveLength(1);
    expect(state.zones.hands['p2']).toHaveLength(1);
    expect(state.zones.battlefield).toHaveLength(1);

    // Spawn Planeswalker onto opponent's battlefield -> auto-initializes starting loyalty counters!
    const spawnPw = applyAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p2',
      card: JACE_PW,
      zone: 'battlefield',
    });
    expect(spawnPw.ok).toBe(true);
    state = spawnPw.state;
    const jaceId = state.zones.battlefield.find(
      (id) => state.cards[id]?.card.name === 'Jace, the Mind Sculptor'
    )!;
    expect(jaceId).toBeDefined();
    expect(state.cards[jaceId].controllerId).toBe('p2');
    expect(state.cards[jaceId].counters.loyalty).toBe(3);

    // Spawn Commander directly into command zone -> registers commander & tax
    const spawnCmd = applyAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: aurelia,
      zone: 'command',
    });
    expect(spawnCmd.ok).toBe(true);
    state = spawnCmd.state;
    const cmdId = state.zones.command['p1'].find(
      (id) => state.cards[id]?.card.name === 'Aurelia, the Warleader' && id.startsWith('sbx_')
    )!;
    expect(cmdId).toBeDefined();
    expect(state.players[0].commanders).toContain(cmdId);
    expect(state.players[0].commanderTax[cmdId]).toBe(0);

    // Spawn card to top of library -> immediately index 0
    const spawnTop = applyAction(state, {
      type: 'SANDBOX_SPAWN_CARD',
      playerId: 'p1',
      targetPlayerId: 'p1',
      card: solRing,
      zone: 'library',
    });
    expect(spawnTop.ok).toBe(true);
    state = spawnTop.state;
    expect(state.cards[state.zones.libraries['p1'][0]].card.name).toBe('Sol Ring');

    // Remove Jace cleanly via SANDBOX_REMOVE_CARD
    const removed = applyAction(state, {
      type: 'SANDBOX_REMOVE_CARD',
      playerId: 'p1',
      instanceId: jaceId,
    });
    expect(removed.ok).toBe(true);
    state = removed.state;
    expect(state.cards[jaceId]).toBeUndefined();
    expect(state.zones.battlefield).not.toContain(jaceId);
  });

  it('supports two-sided stack interaction, mana injection, phase jump, and full board reset', () => {
    const bolt = SAMPLE_CARDS_BY_NAME['Lightning Bolt'];
    const counterspell = SAMPLE_CARDS_BY_NAME['Counterspell'];

    let state = createSandboxGame({
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Ben',
          deck: SAMPLE_DECKS[0],
          clearOpeningHand: true,
          placements: [{ card: bolt, zone: 'hand' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Opponent 1',
          deck: SAMPLE_DECKS[1],
          clearOpeningHand: true,
          placements: [{ card: counterspell, zone: 'hand' }],
        },
      ],
      rngSeed: 7,
    });

    // Inject floating mana for both players via SANDBOX_ADD_MANA
    state = applyAction(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      mana: { R: 3 },
    }).state;
    state = applyAction(state, {
      type: 'SANDBOX_ADD_MANA',
      playerId: 'p1',
      targetPlayerId: 'p2',
      mana: { U: 3 },
    }).state;

    // P1 casts Lightning Bolt targeting P2
    const boltId = state.zones.hands['p1'][0];
    const castBolt = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: boltId,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(castBolt.ok).toBe(true);
    state = castBolt.state;
    expect(state.stack).toHaveLength(1);
    const boltStackId = state.stack[0].id;

    // P1 passes priority -> P2 gets priority and responds with Counterspell!
    state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
    expect(state.players[state.priorityPlayerIndex].id).toBe('p2');

    const csId = state.zones.hands['p2'][0];
    const castCs = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p2',
      instanceId: csId,
      targets: [{ type: 'stack', stackItemId: boltStackId }],
    });
    expect(castCs.ok).toBe(true);
    state = castCs.state;
    expect(state.stack).toHaveLength(2);

    // Both pass priority -> Counterspell resolves & counters Bolt -> P2 remains at 40 life!
    state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p2' }).state;
    state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
    expect(state.stack).toHaveLength(0);
    expect(state.players[1].life).toBe(40);

    // Jump straight to Opponent's Declare Attackers phase via SANDBOX_SET_PHASE
    const jumped = applyAction(state, {
      type: 'SANDBOX_SET_PHASE',
      playerId: 'p1',
      step: 'declare_attackers',
      activePlayerId: 'p2',
      priorityPlayerId: 'p2',
    });
    expect(jumped.ok).toBe(true);
    state = jumped.state;
    expect(state.step).toBe('declare_attackers');
    expect(state.players[state.activePlayerIndex].id).toBe('p2');
    expect(state.combat.active).toBe(true);

    // Reset board via SANDBOX_RESET_BOARD
    const reset = applyAction(state, {
      type: 'SANDBOX_RESET_BOARD',
      playerId: 'p1',
      clearHands: true,
      resetLife: 40,
    });
    expect(reset.ok).toBe(true);
    state = reset.state;
    expect(state.zones.battlefield).toHaveLength(0);
    expect(state.zones.graveyards['p1']).toHaveLength(0);
    expect(state.zones.graveyards['p2']).toHaveLength(0);
    expect(state.step).toBe('precombat_main');
    expect(state.players[0].life).toBe(40);
    expect(state.players[1].life).toBe(40);
  });
});
