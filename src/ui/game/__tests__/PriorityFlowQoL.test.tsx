import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  CardData,
  CardInstance,
  GameAction,
  GameRoom,
  GameState,
  PlayerState,
  StackItem,
} from '@/types';
import { DEFAULT_GAME_SETTINGS } from '@/engine';
import { localStore } from '@/services/localStore';
import { GameTableView } from '../index';

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    id: `card-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    oracleId: `oracle-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    manaCost: '',
    cmc: 0,
    typeLine: 'Creature — Human',
    oracleText: '',
    colors: [],
    colorIdentity: [],
    keywords: [],
    legalities: { commander: 'legal' },
    set: 'cmm',
    collectorNumber: '1',
    layout: 'normal',
    ...overrides,
  };
}

function makeInstance(
  instanceId: string,
  card: CardData,
  ownerId: string,
  zone: CardInstance['zone'],
  overrides?: Partial<CardInstance>,
): CardInstance {
  return {
    instanceId,
    card,
    ownerId,
    controllerId: ownerId,
    zone,
    tapped: false,
    summoningSick: false,
    damageMarked: 0,
    counters: {},
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    isCommander: false,
    isToken: false,
    automationTier: 'scripted',
    grantedKeywords: [],
    ...overrides,
  };
}

function makePlayer(
  id: string,
  name: string,
  seatIndex: number,
  overrides?: Partial<PlayerState>,
): PlayerState {
  return {
    id,
    uid: id,
    name,
    isBot: seatIndex > 0,
    seatIndex,
    life: 40,
    poison: 0,
    commanderDamageTaken: {},
    commanderTax: {},
    manaPool: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
    landPlaysRemaining: 1,
    mulliganCount: 0,
    hasKeptHand: true,
    eliminated: false,
    commanders: [],
    autoPass: false,
    holdFullControl: false,
    cardsCastThisGame: {},
    ...overrides,
  };
}

function buildRoom(overrides?: Partial<GameRoom>): GameRoom {
  return {
    id: 'room-qol',
    code: 'QOL99',
    name: 'Commander QoL Pod',
    hostUid: 'p1',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: 4,
    settings: { ...DEFAULT_GAME_SETTINGS },
    seats: [
      { seatIndex: 0, playerId: 'p1', uid: 'p1', displayName: 'Ben', isBot: false, ready: true, connected: true },
      { seatIndex: 1, playerId: 'p2', uid: 'p2', displayName: 'Alex', isBot: false, ready: true, connected: true },
      { seatIndex: 2, playerId: 'p3', uid: 'bot-3', displayName: 'Meren Bot', isBot: true, ready: true, connected: true },
      { seatIndex: 3, playerId: 'p4', uid: 'bot-4', displayName: 'Aesi Bot', isBot: true, ready: true, connected: true },
    ],
    actionSequence: 5,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function buildState(overrides?: Partial<GameState>): GameState {
  const forest = makeCard({
    name: 'Forest',
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    producedMana: ['G'],
  });
  const commandTower = makeCard({
    name: 'Command Tower',
    typeLine: 'Land',
    oracleText: "{T}: Add one mana of any color in your commander's color identity.",
    producedMana: ['G', 'U'],
  });
  const solRing = makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: '{T}: Add {C}{C}.',
    producedMana: ['C'],
  });
  const bear = makeCard({
    name: 'Grizzly Bears',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Bear',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '2',
  });
  const commander = makeCard({
    name: 'Aesi, Tyrant of Gyre Strait',
    manaCost: '{4}{G}{U}',
    cmc: 6,
    typeLine: 'Legendary Creature — Serpent',
    colors: ['G', 'U'],
    colorIdentity: ['G', 'U'],
    power: '5',
    toughness: '5',
    canBeCommander: true,
  });

  return {
    gameId: 'game-qol-1',
    roomId: 'room-qol',
    format: 'commander',
    settings: { ...DEFAULT_GAME_SETTINGS },
    status: 'playing',
    turnNumber: 3,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase: 'precombat_main',
    step: 'precombat_main',
    players: [
      makePlayer('p1', 'Ben', 0, { commanders: ['c-cmd'] }),
      makePlayer('p2', 'Alex', 1),
      makePlayer('p3', 'Meren Bot', 2, { isBot: true }),
      makePlayer('p4', 'Aesi Bot', 3, { isBot: true }),
    ],
    cards: {
      'c-forest-1': makeInstance('c-forest-1', forest, 'p1', 'battlefield'),
      'c-tower': makeInstance('c-tower', commandTower, 'p1', 'battlefield'),
      'c-sol-ring': makeInstance('c-sol-ring', solRing, 'p1', 'battlefield'),
      'c-bear-hand': makeInstance('c-bear-hand', bear, 'p1', 'hand'),
      'c-cmd': makeInstance('c-cmd', commander, 'p1', 'command', { isCommander: true }),
    },
    zones: {
      libraries: { p1: [], p2: [], p3: [], p4: [] },
      hands: { p1: ['c-bear-hand'], p2: [], p3: [], p4: [] },
      battlefield: ['c-forest-1', 'c-tower', 'c-sol-ring'],
      graveyards: { p1: [], p2: [], p3: [], p4: [] },
      exile: [],
      command: { p1: ['c-cmd'], p2: [], p3: [], p4: [] },
    },
    stack: [],
    combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
    pendingChoice: null,
    log: [],
    rngSeed: 42,
    actionSequence: 5,
    startedAt: '2026-01-01T00:00:00.000Z',
    undoHistory: [],
    ...overrides,
  };
}

beforeEach(() => {
  localStore.clear();
  try {
    window.localStorage?.clear();
  } catch {
    // Ignore storage errors
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Priority & Phase-Flow QoL UI Integration', () => {
  it('supports clicking future phase pills in Auto mode to Skip to Phase, right-clicking to toggle Phase Stop dots, and Escape to cancel', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();
    const { container } = render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    const main2Pill = container.querySelector('[data-phase-pill="main2"]') as HTMLButtonElement;
    const endPill = container.querySelector('[data-phase-pill="end"]') as HTMLButtonElement;
    expect(main2Pill).toBeTruthy();
    expect(endPill).toBeTruthy();

    // Left-click future phase pill (Main 2) -> starts until_phase & shows Skipping pill
    fireEvent.click(main2Pill);
    expect(main2Pill).toHaveAttribute('data-skip-target', 'true');
    expect(screen.getByTestId('active-yield-pill')).toHaveTextContent(/Skipping → Main 2/i);

    // After 110ms tick -> dispatches PASS_PRIORITY cleanly (once per actionSequence!)
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'PASS_PRIORITY', playerId: 'p1' });

    // No duplicate dispatches if state hasn't changed
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);

    // Escape cancels active yield immediately
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();
    expect(main2Pill).toHaveAttribute('data-skip-target', 'false');

    // Right-click End pill -> toggles glowing amber Phase Stop dot & persists to localStore
    expect(endPill).toHaveAttribute('data-phase-stop', 'false');
    fireEvent.contextMenu(endPill);
    expect(endPill).toHaveAttribute('data-phase-stop', 'true');
    expect(screen.getByTestId('phase-stop-dot-end')).toBeInTheDocument();

    const stored = JSON.parse(localStore.getItem('bh-mtg:table-display-prefs:v1') || '{}');
    expect(stored.defaultPhaseStops?.['my:end_step']).toBe(true);

    // Shift+Click toggles it back off
    fireEvent.click(endPill, { shiftKey: true });
    expect(endPill).toHaveAttribute('data-phase-stop', 'false');
    expect(screen.queryByTestId('phase-stop-dot-end')).not.toBeInTheDocument();
  });

  it('opens the Yield dropdown menu and activates Yield Until My Turn (F6), Pass Rest of Turn (Shift+Enter), Pass Until Response (F4), and keyboard shortcuts', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();
    render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Open Yield dropdown -> choose Yield Until My Turn (F6)
    fireEvent.click(screen.getByTestId('yield-menu-trigger'));
    const yieldMenu = screen.getByRole('menu', { name: /Priority Yield Options/i });
    expect(yieldMenu).toBeInTheDocument();
    expect(yieldMenu.className).toContain('lg:left-0');
    expect(yieldMenu.className).toContain('sm:right-3');
    fireEvent.click(screen.getByRole('menuitem', { name: /Yield Until My Turn/i }));
    expect(screen.getByTestId('active-yield-pill')).toHaveTextContent(/Yielding → My Turn/i);

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(dispatch).toHaveBeenCalledWith({ type: 'PASS_PRIORITY', playerId: 'p1' });

    // Click the active pill to cancel
    fireEvent.click(screen.getByTestId('active-yield-pill'));
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    // Hotkey Shift+Enter -> Pass Rest of Turn
    fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });
    expect(screen.getByTestId('active-yield-pill')).toHaveTextContent(/Yield → End Turn/i);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    // Hotkey F4 -> Pass Until Response
    fireEvent.keyDown(window, { key: 'F4' });
    expect(screen.getByTestId('active-yield-pill')).toHaveTextContent(/Yield → Response/i);
    fireEvent.keyDown(window, { key: 'Escape' });

    // Hotkey F6 -> Yield Until My Turn
    fireEvent.keyDown(window, { key: 'F6' });
    expect(screen.getByTestId('active-yield-pill')).toHaveTextContent(/Yielding → My Turn/i);
  });

  it('supports Stack Resolve All and Always Yield to Trigger with removable Muted chip', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();
    const triggerItem: StackItem = {
      id: 'stk-sw-1',
      kind: 'triggered_ability',
      sourceInstanceId: 'src-sw',
      controllerId: 'p2',
      cardName: 'Soul Warden',
      abilityText: 'Whenever another creature enters, you gain 1 life.',
      targets: [],
      automationTier: 'compiled',
      createdAtTurn: 3,
    };

    const { rerender } = render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState({ stack: [triggerItem] })}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Stack header shows Resolve All alongside Pass / Resolve
    const resolveAllBtn = screen.getByTestId('stack-resolve-all-btn');
    expect(resolveAllBtn).toHaveTextContent(/Resolve All/i);
    fireEvent.click(resolveAllBtn);
    expect(screen.getByTestId('active-yield-pill')).toHaveTextContent(/Resolving Stack/i);

    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'PASS_PRIORITY', playerId: 'p1' });

    // Cancel Resolve All, then re-clicking a yield on the SAME unchanged actionSequence MUST NOT double-send mid-flight!
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    const yieldTriggerBtn = screen.getByRole('button', { name: /Always yield to Soul Warden/i });
    expect(yieldTriggerBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(yieldTriggerBtn);
    expect(screen.getByRole('button', { name: /Stop yielding to Soul Warden/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const mutedBar = screen.getByTestId('yielded-triggers-bar');
    expect(mutedBar).toHaveTextContent(/Muted: Soul Warden/i);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    // Still 1 dispatch because actionSequence 5 already passed!
    expect(dispatch).toHaveBeenCalledTimes(1);

    // Once host advances actionSequence to 6, auto-yields immediately for matching trigger!
    rerender(
      <GameTableView
        room={buildRoom({ actionSequence: 6 })}
        gameState={buildState({ actionSequence: 6, stack: [triggerItem] })}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(dispatch).toHaveBeenCalledTimes(2);

    // Removing the chip stops yielding to Soul Warden
    fireEvent.click(screen.getByRole('button', { name: /Remove muted trigger Soul Warden/i }));
    expect(screen.queryByTestId('yielded-triggers-bar')).not.toBeInTheDocument();
  });

  it('highlights exact auto-tap lands and mana sources on hover (data-auto-tap-preview="true") and clears on leave', () => {
    const { container } = render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Before hover: no lands highlighted
    expect(container.querySelectorAll('[data-auto-tap-preview="true"]')).toHaveLength(0);

    // Hover Grizzly Bears ({1}{G}) in hand -> highlights exact 2 lands (Forest StackedLandTile + Command Tower BattlefieldCard)
    const handBearBtn = screen.getByText('Grizzly Bears').closest('button')!;
    fireEvent.mouseEnter(handBearBtn);

    const highlighted = container.querySelectorAll('[data-auto-tap-preview="true"]');
    expect(highlighted).toHaveLength(2);
    expect(screen.getAllByText(/Will Tap/i)).toHaveLength(2);

    // Unhovered Sol Ring must NOT be highlighted (since Forest + Command Tower pay {1}{G} first!)
    const solRingEl = screen.getByText('Sol Ring').closest('[data-card-style]') as HTMLElement;
    expect(solRingEl).toHaveAttribute('data-auto-tap-preview', 'false');

    // Leave hover -> highlights clear immediately
    fireEvent.mouseLeave(handBearBtn);
    expect(container.querySelectorAll('[data-auto-tap-preview="true"]')).toHaveLength(0);
  });

  it('toggles Smart Auto-Yield When Tapped Out (F8) and Phase Stops in Table Settings, persists them, and auto-passes when tapped out on opponent turn', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();

    // Opponent p2's turn, p1 has priority and is completely tapped out with 0 mana sources
    const oppTurnState = buildState({
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      cards: {},
      zones: {
        libraries: { p1: [], p2: [], p3: [], p4: [] },
        hands: { p1: [], p2: [], p3: [], p4: [] },
        battlefield: [],
        graveyards: { p1: [], p2: [], p3: [], p4: [] },
        exile: [],
        command: { p1: [], p2: [], p3: [], p4: [] },
      },
    });

    render(
      <GameTableView
        room={buildRoom()}
        gameState={oppTurnState}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Default F8 is OFF -> must NOT auto-pass
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dispatch).not.toHaveBeenCalled();

    // Open Settings -> enable Smart Auto-Yield When Tapped Out (F8)
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    expect(screen.getByText(/Smart Auto-Yield When Tapped Out \(F8\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Auto-Yield \(F8\)/i }));

    // Persisted to localStore
    const stored = JSON.parse(localStore.getItem('bh-mtg:table-display-prefs:v1') || '{}');
    expect(stored.autoYieldWhenTappedOut).toBe(true);

    // Now F8 auto-passes after 110ms tick!
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'PASS_PRIORITY', playerId: 'p1' });

    // Toggle Persistent Phase Stop ("Opp End Step") and Clear All Stops
    const oppEndCheckbox = screen.getByLabelText(/Opp End Step/i);
    fireEvent.click(oppEndCheckbox);
    expect(oppEndCheckbox).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Clear All Stops/i }));
    expect(oppEndCheckbox).not.toBeChecked();
  });

  it('never auto-yields on a non-host client when hand cards are still redacted (Hidden Card)', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();

    localStore.setItem(
      'bh-mtg:table-display-prefs:v1',
      JSON.stringify({
        autoYieldWhenTappedOut: true,
        defaultPhaseStops: {},
      }),
    );

    const hiddenCard = makeCard({ name: 'Hidden Card', typeLine: 'Hidden' });
    const nonHostRedacted = buildState({
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      cards: {
        hidden_hand_p1_0: makeInstance('hidden_hand_p1_0', hiddenCard, 'p1', 'hand', { faceDown: true }),
      },
      zones: {
        libraries: { p1: [], p2: [], p3: [], p4: [] },
        hands: { p1: ['hidden_hand_p1_0'], p2: [], p3: [], p4: [] },
        battlefield: [],
        graveyards: { p1: [], p2: [], p3: [], p4: [] },
        exile: [],
        command: { p1: [], p2: [], p3: [], p4: [] },
      },
    });

    render(
      <GameTableView
        room={buildRoom()}
        gameState={nonHostRedacted}
        myPlayerId="p1"
        isHost={false}
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('ignores F4/F6/Shift+Enter hotkeys while focused in an input and preserves Full Manual phase clicks & zero auto-yield', () => {
    const dispatch = vi.fn<(a: GameAction) => void>();
    render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    const chatInput = screen.getByPlaceholderText(/Table chat/i);
    fireEvent.keyDown(chatInput, { key: 'F6' });
    fireEvent.keyDown(chatInput, { key: 'F4' });
    fireEvent.keyDown(chatInput, { key: 'Enter', shiftKey: true });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    cleanup();

    // Full Manual mode hides Yield dropdown and keeps MANUAL_SET_STEP phase clicks intact
    const manualDispatch = vi.fn<(a: GameAction) => void>();
    render(
      <GameTableView
        room={buildRoom({ settings: { ...DEFAULT_GAME_SETTINGS, rulesMode: 'full_manual' } })}
        gameState={buildState({ settings: { ...DEFAULT_GAME_SETTINGS, rulesMode: 'full_manual' } })}
        myPlayerId="p1"
        isHost
        onDispatchAction={manualDispatch}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('yield-menu-trigger')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Main 2' }));
    expect(manualDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_SET_STEP',
      playerId: 'p1',
      step: 'postcombat_main',
    });
  });

  it('highlights auto-tap lands in Quad layout and Arena Art Tile style too', () => {
    localStore.setItem(
      'bh-mtg:table-display-prefs:v1',
      JSON.stringify({
        cardStyle: 'arena',
        layout: 'quad',
        perspective: 'flat2d',
        playmatTint: 'subtle',
        tableTheme: 'obsidian',
        animations: true,
        autoSkipEmptyUpkeepDraw: true,
        autoYieldWhenTappedOut: false,
        defaultPhaseStops: {},
      }),
    );

    const { container } = render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const handBearBtn = screen.getByText('Grizzly Bears').closest('button')!;
    fireEvent.mouseEnter(handBearBtn);
    expect(container.querySelectorAll('[data-auto-tap-preview="true"]')).toHaveLength(2);

    fireEvent.mouseLeave(handBearBtn);
    expect(container.querySelectorAll('[data-auto-tap-preview="true"]')).toHaveLength(0);
  });

  it('Round 1 Regression #6 & #7: honors isPrivateViewFresh, honors Phase Stops on baseline auto-skip, and prevents duplicate Spacebar + timer PASS_PRIORITY', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();

    // 1. Non-host with isPrivateViewFresh=false MUST NOT auto-pass even when hand is empty and enableBaselineAutoPass=true
    const emptyUpkeep = buildState({
      phase: 'beginning',
      step: 'upkeep',
      cards: {},
      zones: {
        libraries: { p1: [], p2: [], p3: [], p4: [] },
        hands: { p1: [], p2: [], p3: [], p4: [] },
        battlefield: [],
        graveyards: { p1: [], p2: [], p3: [], p4: [] },
        exile: [],
        command: { p1: [], p2: [], p3: [], p4: [] },
      },
    });
    const { rerender, container } = render(
      <GameTableView
        room={buildRoom()}
        gameState={emptyUpkeep}
        myPlayerId="p1"
        isHost={false}
        isPrivateViewFresh={false}
        enableBaselineAutoPass
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dispatch).not.toHaveBeenCalled();

    // 2. With isPrivateViewFresh=true AND Phase Stop on my:upkeep -> baseline autoSkipEmptyUpkeepDraw MUST STOP!
    const upkeepPill = container.querySelector('[data-phase-pill="upkeep"]') as HTMLButtonElement;
    fireEvent.contextMenu(upkeepPill);
    expect(upkeepPill).toHaveAttribute('data-phase-stop', 'true');

    rerender(
      <GameTableView
        room={buildRoom()}
        gameState={emptyUpkeep}
        myPlayerId="p1"
        isHost={false}
        isPrivateViewFresh
        enableBaselineAutoPass
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dispatch).not.toHaveBeenCalled();

    // 3. Clear stop -> baseline auto-skip schedules pass; pressing Space before 180ms stamps dedupe ref so only ONE PASS_PRIORITY fires!
    fireEvent.contextMenu(upkeepPill);
    expect(upkeepPill).toHaveAttribute('data-phase-stop', 'false');

    act(() => {
      vi.advanceTimersByTime(50);
    });
    fireEvent.keyDown(window, { key: ' ' });
    expect(dispatch).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('Round 1 Regression #8, #9, #10 & #15: touch long-press prevents double-toggle, capture-phase Escape preserves active yield, repeat/rollback/feedback lifecycle resets work, and Untap pill is disabled', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();
    const { container, rerender } = render(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Inert Untap pill is disabled
    const untapPill = container.querySelector('[data-phase-pill="untap"]') as HTMLButtonElement;
    expect(untapPill).toBeDisabled();

    // Regression #8: Touch long-press (450ms) on End pill + native Android contextmenu at 500ms does NOT double-toggle back off!
    const endPill = container.querySelector('[data-phase-pill="end"]') as HTMLButtonElement;
    fireEvent.touchStart(endPill, { touches: [{ clientX: 50, clientY: 20 }] });
    act(() => {
      vi.advanceTimersByTime(460);
    });
    expect(endPill).toHaveAttribute('data-phase-stop', 'true');
    // Browser fires native contextmenu ~40ms later -> ignored!
    fireEvent.contextMenu(endPill);
    expect(endPill).toHaveAttribute('data-phase-stop', 'true');
    // Lift finger & synthetic click -> consumed!
    fireEvent.touchEnd(endPill);
    fireEvent.click(endPill);
    expect(endPill).toHaveAttribute('data-phase-stop', 'true');

    // Regression #9: Activate F6, open Yield menu, press Escape -> closes ONLY menu and keeps active yield intact!
    fireEvent.keyDown(window, { key: 'F6' });
    const pill = screen.getByTestId('active-yield-pill');
    expect(pill).toHaveAttribute('aria-label', 'Cancel Yielding → My Turn');

    fireEvent.click(screen.getByTestId('yield-menu-trigger'));
    const yieldMenu = screen.getByRole('menu', { name: /Priority Yield Options/i });
    expect(yieldMenu).toBeInTheDocument();
    expect(yieldMenu.className).toContain('lg:left-0');
    expect(yieldMenu.className).toContain('sm:right-3');

    // First Escape closes menu ONLY
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu', { name: /Priority Yield Options/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('active-yield-pill')).toBeInTheDocument();

    // Second Escape cancels active yield
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    // Regression #10a: Repeated keydown (e.repeat) does NOT trigger F6
    fireEvent.keyDown(window, { key: 'F6', repeat: true });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    // Regression #10b: actionFeedback error after an auto-yield pass cancels active yield cleanly
    fireEvent.keyDown(window, { key: 'F6' });
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    rerender(
      <GameTableView
        room={buildRoom()}
        gameState={buildState()}
        myPlayerId="p1"
        isHost
        actionFeedback="Cannot pass priority right now."
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    // Regression #10c: actionSequence rollback (Undo / Sandbox Reset) resets active yield & allows passing again
    fireEvent.keyDown(window, { key: 'F6' });
    expect(screen.getByTestId('active-yield-pill')).toBeInTheDocument();
    rerender(
      <GameTableView
        room={buildRoom({ actionSequence: 2 })}
        gameState={buildState({ actionSequence: 2 })}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();
  });

  it('Pack B Integration: pauses auto-yield, baseline auto-pass, and F4/F6/Shift+Enter hotkeys while pendingTriggerOrder or pendingDamageAssignment is active', () => {
    vi.useFakeTimers();
    const dispatch = vi.fn<(a: GameAction) => void>();
    const withPendingTrigger = buildState({
      players: buildState().players.map((p) => (p.id === 'p1' ? { ...p, autoPass: true } : p)),
      pendingTriggerOrder: {
        id: 'pto-ui-1',
        controllerId: 'p1',
        items: [
          {
            id: 'trig-a',
            kind: 'triggered_ability',
            sourceInstanceId: 'src-a',
            controllerId: 'p1',
            cardName: 'Soul Warden',
            abilityText: 'Gain 1 life.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 3,
          },
          {
            id: 'trig-b',
            kind: 'triggered_ability',
            sourceInstanceId: 'src-b',
            controllerId: 'p1',
            cardName: 'Essence Warden',
            abilityText: 'Gain 1 life.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 3,
          },
        ],
        remainingQueue: [],
      },
    });

    const { rerender } = render(
      <GameTableView
        room={buildRoom()}
        gameState={withPendingTrigger}
        myPlayerId="p1"
        isHost
        enableBaselineAutoPass
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Hotkeys F4 / F6 / Shift+Enter must be suppressed while TriggerOrderModal is pending
    fireEvent.keyDown(window, { key: 'F6' });
    fireEvent.keyDown(window, { key: 'F4' });
    fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dispatch.mock.calls.filter(([a]) => a.type === 'PASS_PRIORITY')).toHaveLength(0);

    // Same check for pendingDamageAssignment
    const withPendingDamage = buildState({
      players: buildState().players.map((p) => (p.id === 'p1' ? { ...p, autoPass: true } : p)),
      pendingDamageAssignment: {
        id: 'pda-ui-1',
        playerId: 'p1',
        isFirstStrikeStep: false,
        attackers: [],
      },
    });
    rerender(
      <GameTableView
        room={buildRoom()}
        gameState={withPendingDamage}
        myPlayerId="p1"
        isHost
        enableBaselineAutoPass
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );
    fireEvent.keyDown(window, { key: 'F6' });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(dispatch.mock.calls.filter(([a]) => a.type === 'PASS_PRIORITY')).toHaveLength(0);
  });
});
