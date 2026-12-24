import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  buildPendingDamageAssignment,
  createSandboxGame,
  applyAction,
} from '@/engine';
import type {
  CardData,
  Deck,
  GameAction,
  GameRoom,
  GameState,
  PendingTriggerOrder,
  StackItem,
} from '@/types';
import { localStore } from '@/services/localStore';
import {
  CombatDamageAssignModal,
  GameTableView,
  TriggerOrderModal,
  TurnTrackerPill,
} from '@/ui/game';

const ORIGINAL_INNER_WIDTH = window.innerWidth;
const ORIGINAL_INNER_HEIGHT = window.innerHeight;

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
  window.dispatchEvent(new Event('resize'));
}

beforeEach(() => {
  try {
    localStore.clear();
    window.localStorage?.clear();
  } catch {
    // ignore storage errors
  }
});

afterEach(() => {
  cleanup();
  setViewport(ORIGINAL_INNER_WIDTH, ORIGINAL_INNER_HEIGHT);
});

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  const slug = overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return {
    id: `card-${slug}`,
    oracleId: `oracle-${slug}`,
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Creature — Human',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    keywords: [],
    power: '2',
    toughness: '2',
    legalities: { commander: 'legal' },
    set: 'cmm',
    collectorNumber: '1',
    layout: 'normal',
    ...overrides,
  };
}

function makeDeck(name: string): Deck {
  const cmd = makeCard({
    name: `${name} Cmd`,
    typeLine: 'Legendary Creature — Human',
    canBeCommander: true,
  });
  const plains = makeCard({
    name: 'Plains',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Plains',
    oracleText: '({T}: Add {W}.)',
    power: undefined,
    toughness: undefined,
  });
  return {
    id: `deck-${name.toLowerCase()}`,
    ownerUid: 'p1',
    ownerName: name,
    name,
    format: 'commander',
    commanders: [{ cardName: cmd.name, quantity: 1, categories: ['Commander'], isCommander: true, card: cmd }],
    cards: [{ cardName: 'Plains', quantity: 20, categories: ['Land'], card: plains }],
    customCategories: [],
    colorIdentity: ['W'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeRoom(gameState: GameState): GameRoom {
  return {
    id: 'room-pack-b',
    code: 'PACKB',
    name: 'Pack B Table',
    hostUid: 'p1',
    hostName: 'Alice',
    status: 'playing',
    maxPlayers: 4,
    isSoloGoldfish: false,
    settings: gameState.settings,
    seats: gameState.players.map((p) => ({
      seatIndex: p.seatIndex,
      playerId: p.id,
      uid: p.uid,
      displayName: p.name,
      isBot: p.isBot,
      ready: true,
      connected: true,
    })),
    actionSequence: gameState.actionSequence,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('Pack B UI — TriggerOrderModal', () => {
  it('renders LIFO labels, reorders via Up/Down buttons and drag-drop, and dispatches bottom-to-top ORDER_TRIGGERS', () => {
    const state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });

    const items: StackItem[] = [
      {
        id: 'trig-ba',
        kind: 'triggered_ability',
        sourceInstanceId: 'c_1',
        controllerId: 'p1',
        cardName: 'Blood Artist',
        abilityText: 'Target player loses 1 life and you gain 1 life.',
        targets: [{ type: 'player', playerId: 'p2' }],
        automationTier: 'scripted',
        createdAtTurn: 1,
      },
      {
        id: 'trig-zc',
        kind: 'triggered_ability',
        sourceInstanceId: 'c_2',
        controllerId: 'p1',
        cardName: 'Zulaport Cutthroat',
        abilityText: 'Each opponent loses 1 life and you gain 1 life.',
        targets: [],
        automationTier: 'scripted',
        createdAtTurn: 1,
      },
      {
        id: 'trig-sc',
        kind: 'triggered_ability',
        sourceInstanceId: 'c_3',
        controllerId: 'p1',
        cardName: 'Skullclamp',
        abilityText: 'Draw two cards.',
        targets: [],
        automationTier: 'scripted',
        createdAtTurn: 1,
      },
    ];

    const pending: PendingTriggerOrder = {
      id: 'trig_order_1',
      controllerId: 'p1',
      items,
    };

    const onDispatch = vi.fn<(action: GameAction) => void>();
    render(
      <TriggerOrderModal
        gameState={state}
        pending={pending}
        myPlayerId="p1"
        onDispatchAction={onDispatch}
      />,
    );

    expect(screen.getByTestId('trigger-order-modal')).toBeInTheDocument();
    expect(screen.getByText('Resolves First (Top)')).toBeInTheDocument();
    expect(screen.getByText('Resolves Last (Bottom)')).toBeInTheDocument();

    // Visual initial order is reversed (Top -> Bottom): Skullclamp, Zulaport Cutthroat, Blood Artist
    // First test drag-and-drop: drag Zulaport Cutthroat onto Skullclamp (swapping to Top!)
    const zcRow = screen.getByTestId('trigger-order-item-trig-zc');
    const scRow = screen.getByTestId('trigger-order-item-trig-sc');
    const mockDt = { effectAllowed: 'move', dropEffect: 'move', setData: vi.fn(), getData: () => 'trig-zc' };
    fireEvent.dragStart(zcRow, { dataTransfer: mockDt });
    fireEvent.dragOver(scRow, { dataTransfer: mockDt });
    fireEvent.drop(scRow, { dataTransfer: mockDt });
    fireEvent.dragEnd(zcRow, { dataTransfer: mockDt });

    // Visual order is now: Zulaport Cutthroat, Skullclamp, Blood Artist
    // Move Blood Artist UP twice via buttons so it becomes Top (Resolves First)!
    fireEvent.click(screen.getByLabelText('Move Blood Artist up (resolve earlier)'));
    fireEvent.click(screen.getByLabelText('Move Blood Artist up (resolve earlier)'));

    fireEvent.click(screen.getByRole('button', { name: /Confirm Stack Order/i }));
    expect(onDispatch).toHaveBeenCalledTimes(1);
    // Visual top-to-bottom is now [Blood Artist, Zulaport Cutthroat, Skullclamp]
    // Bottom-to-top stack push order MUST be [Skullclamp, Zulaport Cutthroat, Blood Artist]
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: ['trig-sc', 'trig-zc', 'trig-ba'],
    });
  });

  it('supports 1-click Auto-Order and non-blocking waiting banner for other players on mobile 375px', () => {
    setViewport(375, 667);
    const state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    const pending: PendingTriggerOrder = {
      id: 'trig_order_2',
      controllerId: 'p1',
      items: [
        {
          id: 't1',
          kind: 'triggered_ability',
          sourceInstanceId: 'c_1',
          controllerId: 'p1',
          cardName: 'Blood Artist',
          abilityText: 'Drain 1.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
        {
          id: 't2',
          kind: 'triggered_ability',
          sourceInstanceId: 'c_2',
          controllerId: 'p1',
          cardName: 'Skullclamp',
          abilityText: 'Draw 2.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
      ],
    };

    const onDispatch = vi.fn<(action: GameAction) => void>();
    const { rerender } = render(
      <TriggerOrderModal
        gameState={state}
        pending={pending}
        myPlayerId="p1"
        onDispatchAction={onDispatch}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Auto-Order/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: ['t1', 't2'],
      autoOrder: true,
    });

    rerender(
      <TriggerOrderModal
        gameState={state}
        pending={pending}
        myPlayerId="p2"
        onDispatchAction={onDispatch}
      />,
    );
    expect(screen.getByTestId('trigger-order-waiting')).toHaveTextContent(/Waiting for Alice/i);
  });
});

describe('Pack B UI — CombatDamageAssignModal', () => {
  function buildTrampleDeathtouchPending() {
    const trampler = makeCard({
      name: 'Venomous Behemoth',
      keywords: ['Deathtouch', 'Trample'],
      oracleText: 'Deathtouch, trample',
      power: '5',
      toughness: '5',
    });
    const rhinoA = makeCard({ name: 'Alpha Rhino', power: '4', toughness: '4' });
    const rhinoB = makeCard({ name: 'Beta Rhino', power: '4', toughness: '4' });

    let state = createSandboxGame({
      startingStep: 'declare_attackers',
      players: [
        {
          id: 'p1',
          uid: 'p1',
          name: 'Alice',
          deck: makeDeck('Alice'),
          clearOpeningHand: true,
          placements: [{ card: trampler, zone: 'battlefield' }],
        },
        {
          id: 'p2',
          uid: 'p2',
          name: 'Bob',
          deck: makeDeck('Bob'),
          clearOpeningHand: true,
          placements: [
            { card: rhinoA, zone: 'battlefield' },
            { card: rhinoB, zone: 'battlefield' },
          ],
        },
      ],
    });

    state = applyAction(state, {
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    }).state;

    const atkId = Object.values(state.cards).find((c) => c.card.name === 'Venomous Behemoth')!.instanceId;
    const blkAId = Object.values(state.cards).find((c) => c.card.name === 'Alpha Rhino')!.instanceId;
    const blkBId = Object.values(state.cards).find((c) => c.card.name === 'Beta Rhino')!.instanceId;

    state = applyAction(state, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: atkId, defendingPlayerId: 'p2' }],
    }).state;
    state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
    state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p2' }).state;
    state = applyAction(state, {
      type: 'DECLARE_BLOCKERS',
      playerId: 'p2',
      blockers: [
        { blockerId: blkAId, blockingAttackerId: atkId },
        { blockerId: blkBId, blockingAttackerId: atkId },
      ],
    }).state;

    const pending = buildPendingDamageAssignment(state, false)!;
    return { state, pending, atkId, blkAId, blkBId };
  }

  it('pre-fills engine legal default, validates steppers live, resets via Use Default, and dispatches ASSIGN_COMBAT_DAMAGE', () => {
    setViewport(375, 667);
    const { state, pending, atkId, blkAId, blkBId } = buildTrampleDeathtouchPending();
    const onDispatch = vi.fn<(action: GameAction) => void>();

    render(
      <CombatDamageAssignModal
        gameState={state}
        pending={pending}
        myPlayerId="p1"
        onDispatchAction={onDispatch}
      />,
    );

    expect(screen.getByTestId('combat-damage-assign-modal')).toBeInTheDocument();
    expect(screen.getByTestId(`damage-value-${blkAId}`)).toHaveTextContent('1');
    expect(screen.getByTestId(`damage-value-${blkBId}`)).toHaveTextContent('1');
    expect(screen.getByTestId(`damage-trample-value-${atkId}`)).toHaveTextContent('3');

    const confirmBtn = screen.getByRole('button', { name: /Confirm Damage/i });
    expect(confirmBtn).toBeEnabled();

    // Decrement Beta Rhino to 0 and increment Trample to 4 -> illegal (under-lethal before trample)!
    fireEvent.click(screen.getByLabelText('Decrease damage to Beta Rhino'));
    fireEvent.click(screen.getByLabelText('Increase trample damage to Bob'));
    expect(screen.getByTestId(`damage-error-${atkId}`)).toHaveTextContent(/lethal damage to Beta Rhino/i);
    expect(confirmBtn).toBeDisabled();

    // Clicking "Use Default" restores valid 1 / 1 / 3 split and re-enables Confirm
    fireEvent.click(screen.getByRole('button', { name: /Use Default/i }));
    expect(screen.queryByTestId(`damage-error-${atkId}`)).not.toBeInTheDocument();
    expect(confirmBtn).toBeEnabled();

    // Adjust to valid custom split: 2 to Alpha Rhino, 1 to Beta Rhino, 2 Trample overflow
    fireEvent.click(screen.getByLabelText('Increase damage to Alpha Rhino'));
    fireEvent.click(screen.getByLabelText('Decrease trample damage to Bob'));
    expect(confirmBtn).toBeEnabled();

    fireEvent.click(confirmBtn);
    expect(onDispatch).toHaveBeenCalledTimes(1);
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: 'p1',
      assignments: [
        {
          attackerId: atkId,
          blockerOrder: [blkAId, blkBId],
          blockerDamage: { [blkAId]: 2, [blkBId]: 1 },
          trampleOverflow: 2,
        },
      ],
    });
  });
});

describe('Pack B UI — TurnTrackerPill & HUD Settings Integration', () => {
  it('displays compact Storm/Died/Life/Lands counters and expands to show per-player breakdown on click (including 375px mobile)', () => {
    setViewport(375, 667);
    const state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    state.turnStats = {
      spellsCastThisTurn: 4,
      creaturesDiedThisTurn: 2,
      creaturesDiedByPlayer: { p1: 1, p2: 1 },
      lifeGainedByPlayer: { p1: 5, p2: 0 },
      lifeLostByPlayer: { p1: 3, p2: 4 },
      landsPlayedByPlayer: { p1: 1, p2: 0 },
    };
    state.players[0].spellsCastThisTurn = 3;
    state.players[0].cardsCastThisTurn = 3;
    state.players[0].lifeGainedThisTurn = 5;
    state.players[0].lifeLostThisTurn = 3;
    state.players[0].landsPlayedThisTurn = 1;
    state.players[1].spellsCastThisTurn = 1;
    state.players[1].cardsCastThisTurn = 1;
    state.players[1].lifeLostThisTurn = 4;

    render(<TurnTrackerPill gameState={state} myPlayerId="p1" />);

    expect(screen.getByTestId('turn-tracker-storm')).toHaveTextContent('4');
    expect(screen.getByTestId('turn-tracker-died')).toHaveTextContent('2');
    expect(screen.getByTestId('turn-tracker-life')).toHaveTextContent('+5/-3');
    expect(screen.getByTestId('turn-tracker-lands')).toHaveTextContent('1/1');

    // Expand popover to view per-player breakdown
    fireEvent.click(screen.getByTestId('turn-tracker-pill'));
    const popover = screen.getByTestId('turn-tracker-popover');
    expect(popover).toBeInTheDocument();
    expect(screen.getByTestId('turn-tracker-player-p1')).toHaveTextContent('+5/-3');
    expect(screen.getByTestId('turn-tracker-player-p2')).toHaveTextContent('+0/-4');

    // Close popover
    fireEvent.click(screen.getByLabelText('Close turn tracker'));
    expect(screen.queryByTestId('turn-tracker-popover')).not.toBeInTheDocument();
  });

  it('wires TurnTrackerPill and Manual Trigger / Combat Damage Settings toggles inside GameTableView', () => {
    const state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    const room = makeRoom(state);
    const onDispatch = vi.fn<(action: GameAction) => void>();

    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost={true}
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Live Turn-Tracker Pill is present in the TopControlBar HUD
    expect(screen.getByTestId('turn-tracker-pill')).toBeInTheDocument();

    // Open Settings popover and toggle both Manual Trigger Ordering and Multi-Blocker Combat Damage ON
    fireEvent.click(screen.getByTitle('Visual & Tabletop Settings'));
    fireEvent.click(screen.getByRole('button', { name: 'Manual Order' }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Manual Split' }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualCombatDamageAssignment: true,
    });

    // Finding 11: Reset Defaults dispatches SET_PLAYER_PREFERENCES false to sync engine
    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: false,
      manualCombatDamageAssignment: false,
    });
  });
});

describe('Pack B UI — Round 1 Review Regressions (Findings 2, 10, 11, 12)', () => {
  it('Finding 2: renders PendingChoiceModal (undo_approval) with top precedence over TriggerOrderModal', () => {
    const state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    state.pendingTriggerOrder = {
      id: 'trig_1',
      controllerId: 'p1',
      items: [
        {
          id: 't1',
          kind: 'triggered_ability',
          sourceInstanceId: 'c_1',
          controllerId: 'p1',
          cardName: 'Blood Artist',
          abilityText: 'Drain 1.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
        {
          id: 't2',
          kind: 'triggered_ability',
          sourceInstanceId: 'c_2',
          controllerId: 'p1',
          cardName: 'Skullclamp',
          abilityText: 'Draw 2.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
      ],
    };
    state.pendingChoice = {
      id: 'choice_undo_1',
      kind: 'undo_approval',
      playerId: 'p1',
      prompt: 'Bob requested Undo.',
      minSelections: 1,
      maxSelections: 1,
      options: [
        { id: 'approve', label: 'Approve Undo' },
        { id: 'deny', label: 'Deny Undo' },
      ],
      undoRequest: {
        requestedByPlayerId: 'p2',
        targetSequence: 1,
        reason: 'Misclick',
        approvals: {},
      },
    };

    render(
      <GameTableView
        room={makeRoom(state)}
        gameState={state}
        myPlayerId="p1"
        isHost={true}
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /Approve Undo/i })).toBeInTheDocument();
    expect(screen.queryByTestId('trigger-order-modal')).not.toBeInTheDocument();
  });

  it('Finding 10: preserves in-progress TriggerOrderModal and CombatDamageAssignModal edits and Peek Board across unrelated room updates', () => {
    const state = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    const makePending = (id: string): PendingTriggerOrder => ({
      id,
      controllerId: 'p1',
      items: [
        {
          id: 't1',
          kind: 'triggered_ability',
          sourceInstanceId: 'c_1',
          controllerId: 'p1',
          cardName: 'Blood Artist',
          abilityText: 'Drain 1.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
        {
          id: 't2',
          kind: 'triggered_ability',
          sourceInstanceId: 'c_2',
          controllerId: 'p1',
          cardName: 'Skullclamp',
          abilityText: 'Draw 2.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
      ],
    });

    const onDispatch = vi.fn<(action: GameAction) => void>();
    const { rerender } = render(
      <TriggerOrderModal
        gameState={state}
        pending={makePending('trig_same_id')}
        myPlayerId="p1"
        onDispatchAction={onDispatch}
      />,
    );

    // Reorder Blood Artist to Top AND enter Peek Board
    fireEvent.click(screen.getByLabelText('Move Blood Artist up (resolve earlier)'));
    fireEvent.click(screen.getByRole('button', { name: /Peek Board/i }));
    expect(screen.getByRole('button', { name: /Return to Triggers/i })).toBeInTheDocument();

    // Simulate unrelated SEND_CHAT / deepCloneState update (new object references, SAME pending.id!)
    const clonedState: GameState = { ...state, actionSequence: state.actionSequence + 1 };
    rerender(
      <TriggerOrderModal
        gameState={clonedState}
        pending={makePending('trig_same_id')}
        myPlayerId="p1"
        onDispatchAction={onDispatch}
      />,
    );

    // Peek Board MUST stay open!
    expect(screen.getByRole('button', { name: /Return to Triggers/i })).toBeInTheDocument();
    // Return from Peek Board and confirm -> in-progress Blood Artist reorder MUST still be preserved!
    fireEvent.click(screen.getByRole('button', { name: /Return to Triggers/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Stack Order/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'ORDER_TRIGGERS',
      playerId: 'p1',
      orderedItemIds: ['t2', 't1'],
    });
  });

  it('Finding 11: re-syncs preferences bidirectionally when actionSequence rolls back (Undo / Sandbox Reset)', () => {
    localStore.setItem(
      'bh-mtg:table-display-prefs:v1',
      JSON.stringify({
        cardStyle: 'full',
        layout: 'focus',
        perspective: 'tilt3d',
        playmatTint: 'subtle',
        tableTheme: 'obsidian',
        animations: true,
        autoSkipEmptyUpkeepDraw: true,
        manualTriggerOrdering: true,
        manualCombatDamageAssignment: false,
      }),
    );

    const state1 = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    state1.actionSequence = 5;
    state1.players[0].manualTriggerOrdering = true;
    state1.players[0].manualCombatDamageAssignment = false;

    const onDispatch = vi.fn<(action: GameAction) => void>();
    const { rerender } = render(
      <GameTableView
        room={makeRoom(state1)}
        gameState={state1}
        myPlayerId="p1"
        isHost={true}
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(onDispatch).not.toHaveBeenCalled();

    // Simulate Sandbox Reset / Undo rollback with lower actionSequence and diverged flags
    const rolledBack = createSandboxGame({
      players: [
        { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
        { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
      ],
    });
    rolledBack.gameId = state1.gameId;
    rolledBack.actionSequence = 0;
    rolledBack.players[0].manualTriggerOrdering = false;
    rolledBack.players[0].manualCombatDamageAssignment = true;

    rerender(
      <GameTableView
        room={makeRoom(rolledBack)}
        gameState={rolledBack}
        myPlayerId="p1"
        isHost={true}
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'SET_PLAYER_PREFERENCES',
      playerId: 'p1',
      manualTriggerOrdering: true,
      manualCombatDamageAssignment: false,
    });
  });

  it('Finding 12: TurnTrackerPill Escape and pill click dismiss hover-opened popover and use lg viewport clamping', () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('hover: hover'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const state = createSandboxGame({
        players: [
          { id: 'p1', uid: 'p1', name: 'Alice', deck: makeDeck('Alice'), clearOpeningHand: true },
          { id: 'p2', uid: 'p2', name: 'Bob', deck: makeDeck('Bob'), clearOpeningHand: true },
        ],
      });

      render(<TurnTrackerPill gameState={state} myPlayerId="p1" />);
      const pill = screen.getByTestId('turn-tracker-pill');

      // Open via desktop hover -> press Escape -> closes cleanly!
      fireEvent.mouseEnter(pill.parentElement!);
      const popover = screen.getByTestId('turn-tracker-popover');
      expect(popover).toBeInTheDocument();
      expect(popover.className).toContain('fixed left-2 right-2');
      expect(popover.className).toContain('lg:absolute');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('turn-tracker-popover')).not.toBeInTheDocument();

      // Re-open via hover -> click pill -> closes cleanly instead of sticking open!
      fireEvent.mouseEnter(pill.parentElement!);
      expect(screen.getByTestId('turn-tracker-popover')).toBeInTheDocument();
      fireEvent.click(pill);
      expect(screen.queryByTestId('turn-tracker-popover')).not.toBeInTheDocument();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});
