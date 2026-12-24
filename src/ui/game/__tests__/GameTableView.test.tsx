import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CardData, CardInstance, GameAction, GameRoom, GameState, PlayerState } from '@/types';
import { goadCreature } from '@/engine';
import { detectVfxDiff } from '@/ui/vfx';
import { GameTableView } from '../index';

beforeEach(() => {
  try {
    window.localStorage?.clear();
  } catch {
    // Ignore jsdom storage limits
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
    automationTier: 'compiled',
    grantedKeywords: [],
    ...overrides,
  };
}

function makePlayer(id: string, name: string, seatIndex: number, overrides?: Partial<PlayerState>): PlayerState {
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

function buildTestRoom(): GameRoom {
  return {
    id: 'room-1',
    code: 'CMD42',
    name: 'Friday Commander Pod',
    hostUid: 'p1',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: 4,
    settings: {
      startingLife: 40,
      commanderDamageThreshold: 21,
      poisonThreshold: 10,
      freeFirstMulligan: true,
      allowUndo: true,
      softLegalityWarnings: true,
      format: 'commander',
    },
    seats: [
      { seatIndex: 0, playerId: 'p1', uid: 'p1', displayName: 'Ben', isBot: false, ready: true, connected: true },
      { seatIndex: 1, playerId: 'p2', displayName: 'Aurelia Bot', isBot: true, ready: true, connected: true },
      { seatIndex: 2, playerId: 'p3', displayName: 'Meren Bot', isBot: true, ready: true, connected: true },
      { seatIndex: 3, playerId: 'p4', displayName: 'Aesi Bot', isBot: true, ready: true, connected: true },
    ],
    actionSequence: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function buildPlayingState(overrides?: Partial<GameState>): GameState {
  const forestCard = makeCard({
    name: 'Forest',
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    producedMana: ['G'],
  });
  const plainsCard = makeCard({
    name: 'Plains',
    typeLine: 'Basic Land — Plains',
    oracleText: '({T}: Add {W}.)',
    colorIdentity: ['W'],
    producedMana: ['W'],
  });
  const beastCard = makeCard({
    name: 'Questing Beast',
    manaCost: '{2}{G}{G}',
    cmc: 4,
    typeLine: 'Legendary Creature — Beast',
    oracleText: 'Vigilance, deathtouch, haste',
    colors: ['G'],
    colorIdentity: ['G'],
    keywords: ['Vigilance', 'Deathtouch', 'Haste'],
    power: '4',
    toughness: '4',
  });
  const cmdCard = makeCard({
    name: 'Aesi, Tyrant of Gyre Strait',
    manaCost: '{4}{G}{U}',
    cmc: 6,
    typeLine: 'Legendary Creature — Serpent',
    oracleText: 'You may play an additional land on each of your turns.',
    colors: ['G', 'U'],
    colorIdentity: ['G', 'U'],
    power: '5',
    toughness: '5',
    canBeCommander: true,
  });
  const oppCmdCard = makeCard({
    name: 'Aurelia, the Warleader',
    manaCost: '{2}{R}{R}{W}{W}',
    cmc: 6,
    typeLine: 'Legendary Creature — Angel',
    oracleText: 'Flying, vigilance, haste',
    colors: ['R', 'W'],
    colorIdentity: ['R', 'W'],
    keywords: ['Flying', 'Vigilance', 'Haste'],
    power: '3',
    toughness: '4',
    canBeCommander: true,
  });
  const solRingCard = makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: '{T}: Add {C}{C}.',
    producedMana: ['C'],
  });
  const rhysticCard = makeCard({
    name: 'Rhystic Study',
    manaCost: '{2}{U}',
    cmc: 3,
    typeLine: 'Enchantment',
    oracleText: 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.',
    colors: ['U'],
    colorIdentity: ['U'],
  });
  const arcaneSignetCard = makeCard({
    name: 'Arcane Signet',
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Artifact',
    oracleText: '{T}: Add one mana of any color in your commander\'s color identity.',
  });
  const handLandCard = makeCard({
    name: 'Island',
    typeLine: 'Basic Land — Island',
    oracleText: '({T}: Add {U}.)',
    colorIdentity: ['U'],
    producedMana: ['U'],
  });
  const exoticSpell = makeCard({
    name: 'Warp World',
    manaCost: '{5}{R}{R}{R}',
    cmc: 8,
    typeLine: 'Sorcery',
    oracleText: 'Each player shuffles all permanents they own into their library.',
    colors: ['R'],
    colorIdentity: ['R'],
  });

  const cards: Record<string, CardInstance> = {
    'c-forest-1': makeInstance('c-forest-1', forestCard, 'p1', 'battlefield', { automationTier: 'scripted' }),
    'c-forest-2': makeInstance('c-forest-2', forestCard, 'p1', 'battlefield', { automationTier: 'scripted', tapped: true }),
    'c-beast': makeInstance('c-beast', beastCard, 'p1', 'battlefield', {
      counters: { '+1/+1': 2 },
      automationTier: 'compiled',
    }),
    'c-sol-ring': makeInstance('c-sol-ring', solRingCard, 'p1', 'battlefield', {
      automationTier: 'scripted',
      customGroup: 'Ramp',
    }),
    'c-signet': makeInstance('c-signet', arcaneSignetCard, 'p1', 'battlefield', {
      automationTier: 'scripted',
    }),
    'c-rhystic': makeInstance('c-rhystic', rhysticCard, 'p1', 'battlefield', {
      automationTier: 'scripted',
    }),
    'c-p1-cmd': makeInstance('c-p1-cmd', cmdCard, 'p1', 'command', {
      isCommander: true,
      automationTier: 'scripted',
    }),
    'c-p2-cmd': makeInstance('c-p2-cmd', oppCmdCard, 'p2', 'battlefield', {
      isCommander: true,
      automationTier: 'scripted',
    }),
    'c-p2-plains': makeInstance('c-p2-plains', plainsCard, 'p2', 'battlefield', {
      automationTier: 'scripted',
      tapped: true,
    }),
    'c-hand-island': makeInstance('c-hand-island', handLandCard, 'p1', 'hand', { automationTier: 'scripted' }),
    'c-warp': makeInstance('c-warp', exoticSpell, 'p2', 'stack', { automationTier: 'manual' }),
  };

  return {
    gameId: 'game-1',
    roomId: 'room-1',
    format: 'commander',
    settings: {
      startingLife: 40,
      commanderDamageThreshold: 21,
      poisonThreshold: 10,
      freeFirstMulligan: true,
      allowUndo: true,
      softLegalityWarnings: true,
      format: 'commander',
    },
    status: 'playing',
    turnNumber: 4,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    passedPriorityPlayerIds: [],
    phase: 'precombat_main',
    step: 'precombat_main',
    players: [
      makePlayer('p1', 'Ben', 0, {
        commanders: ['c-p1-cmd'],
        commanderTax: { 'c-p1-cmd': 2 },
        manaPool: { W: 0, U: 1, B: 0, R: 0, G: 2, C: 0 },
      }),
      makePlayer('p2', 'Aurelia Bot', 1, {
        life: 32,
        commanders: ['c-p2-cmd'],
        commanderDamageTaken: { 'c-p1-cmd': 16 },
      }),
      makePlayer('p3', 'Meren Bot', 2, { life: 28, poison: 4 }),
      makePlayer('p4', 'Aesi Bot', 3, { life: 0, eliminated: true, eliminatedReason: 'life' }),
    ],
    cards,
    zones: {
      libraries: { p1: [], p2: [], p3: [], p4: [] },
      hands: { p1: ['c-hand-island'], p2: [], p3: [], p4: [] },
      battlefield: [
        'c-forest-1',
        'c-forest-2',
        'c-beast',
        'c-sol-ring',
        'c-signet',
        'c-rhystic',
        'c-p2-cmd',
        'c-p2-plains',
      ],
      graveyards: { p1: [], p2: [], p3: [], p4: [] },
      exile: [],
      command: { p1: ['c-p1-cmd'], p2: [], p3: [], p4: [] },
    },
    stack: [
      {
        id: 'stack-1',
        kind: 'spell',
        sourceInstanceId: 'c-warp',
        controllerId: 'p2',
        cardName: 'Warp World',
        card: exoticSpell,
        targets: [],
        automationTier: 'manual',
        requiresManualResolution: true,
        createdAtTurn: 4,
      },
    ],
    combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
    pendingChoice: null,
    log: [
      {
        id: 'log-1',
        turn: 4,
        phase: 'precombat_main',
        step: 'precombat_main',
        timestamp: '2026-01-01T00:01:00.000Z',
        category: 'cast',
        actorPlayerId: 'p2',
        message: 'Aurelia Bot cast Warp World.',
      },
    ],
    rngSeed: 12345,
    actionSequence: 10,
    startedAt: '2026-01-01T00:00:00.000Z',
    undoHistory: [
      { sequence: 9, turnNumber: 4, activePlayerId: 'p1', label: 'Before cast', serializedState: '{}' },
    ],
    ...overrides,
  };
}

describe('GameTableView', () => {
  it('renders 3D Focus default board with dedicated Artifacts/Enchantments trays, buffed P/T, chain-numbered LIFO stack, and dispatches Pass Priority', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const state = buildPlayingState();

    const { container } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.cardStylePref).toBe('full');
    expect(root.dataset.tableLayout).toBe('focus');
    expect(root.dataset.tablePerspective).toBe('tilt3d');
    expect(root.dataset.playmatTintPref).toBe('subtle');

    // Dedicated zone trays: Artifacts, Enchantments, Creatures, Lands, Custom Group ("Ramp")
    expect(screen.getByText(/Artifacts \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Enchantments \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Ramp \(1\)/i)).toBeInTheDocument();
    expect(screen.getByText('Questing Beast')).toBeInTheDocument();
    expect(screen.getByText('6/6')).toBeInTheDocument();
    expect(screen.getByText('x2')).toBeInTheDocument();

    // LIFO stack displays Master Duel chain numbering + manual assist button
    expect(screen.getByText('#1 · Resolves Next')).toBeInTheDocument();
    expect(screen.getByText('Warp World')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resolve with Tabletop Assist/i })).toBeInTheDocument();

    // Clicking Pass / Resolve dispatches PASS_PRIORITY
    const passButtons = screen.getAllByRole('button', { name: /Pass \/ Resolve/i });
    fireEvent.click(passButtons[0]);
    expect(onDispatch).toHaveBeenCalledWith({ type: 'PASS_PRIORITY', playerId: 'p1' });
  });

  it('toggles Card Style (Full Card <-> Arena Art Tile), 3D Tilt <-> Flat 2D, Playmat Tint, and Animations inside Settings', () => {
    const state = buildPlayingState({ stack: [] });

    const { container } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(screen.getByTestId('table-vfx-layer')).toBeInTheDocument();

    // Visual presets and theme buttons should be tucked inside Settings (not crowding the top bar)
    expect(screen.queryByRole('button', { name: '4-Player Full Quad' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rustic Wood' })).not.toBeInTheDocument();

    // Open Settings popover
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));

    // Toggle Card Style -> Arena Art Tile (renders KeywordBadgeStrip SVG icons)
    fireEvent.click(screen.getByRole('button', { name: 'Arena Art Tile' }));
    expect(root.dataset.cardStylePref).toBe('arena');
    expect(container.querySelectorAll('[data-card-style="arena"]').length).toBeGreaterThan(0);

    // Toggle Perspective -> Flat Focus
    fireEvent.click(screen.getByRole('button', { name: 'Flat Focus' }));
    expect(root.dataset.tablePerspective).toBe('flat2d');

    // Toggle Playmat Tint -> Pure Matte (0%)
    fireEvent.click(screen.getByRole('button', { name: 'Pure Matte (0%)' }));
    expect(root.dataset.playmatTintPref).toBe('matte');

    // Toggle Animations -> Reduced / Off (unmounts TableVfxLayer)
    fireEvent.click(screen.getByRole('button', { name: 'Reduced / Off' }));
    expect(screen.queryByTestId('table-vfx-layer')).not.toBeInTheDocument();

    // Reset Defaults restores all defaults cleanly
    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/i }));
    expect(root.dataset.cardStylePref).toBe('full');
    expect(root.dataset.tablePerspective).toBe('tilt3d');
    expect(root.dataset.playmatTintPref).toBe('subtle');
    expect(screen.getByTestId('table-vfx-layer')).toBeInTheDocument();
  });

  it('switches cleanly across all 3 tabletop presets (3D Focus, 4-Player Full Quad, 3D Tilted Quad) inside Settings', () => {
    const state = buildPlayingState({ stack: [] });

    const { container } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const root = container.firstElementChild as HTMLElement;

    // Open Settings popover to access the consolidated tabletop view presets
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));

    // Click "4-Player Full Quad" (Option 2 — flat 2D, 4 full simultaneous rectangles)
    fireEvent.click(screen.getByRole('button', { name: '4-Player Full Quad' }));
    expect(root.dataset.tableLayout).toBe('quad');
    expect(root.dataset.tablePerspective).toBe('flat2d');
    expect(container.querySelectorAll('[data-quad-seat]').length).toBe(4);

    // Click "3D Tilted Quad" (Option 2+3 Hybrid — quad + ~11deg 3D tilt)
    fireEvent.click(screen.getByRole('button', { name: '3D Tilted Quad' }));
    expect(root.dataset.tableLayout).toBe('quad');
    expect(root.dataset.tablePerspective).toBe('tilt3d');
    expect(container.querySelector('.mtg-perspective-3d-quad')).toBeInTheDocument();

    // Click back to "3D Focus" (Option 3 — default ~14deg focus seat)
    fireEvent.click(screen.getByRole('button', { name: '3D Focus' }));
    expect(root.dataset.tableLayout).toBe('focus');
    expect(root.dataset.tablePerspective).toBe('tilt3d');
    expect(container.querySelector('.mtg-perspective-3d-focus')).toBeInTheDocument();
  });

  it('supports Hover-to-Enlarge Opponent Focus (150ms intent) and Inspect Full Board modal', () => {
    vi.useFakeTimers();
    const state = buildPlayingState({ stack: [] });

    const { container } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const oppSeat = container.querySelector('[data-opponent-seat="p2"]') as HTMLElement;
    expect(oppSeat).toBeTruthy();

    // Hover opponent seat -> wait 160ms hover-intent delay
    fireEvent.mouseEnter(oppSeat);
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(screen.getByTestId('opponent-hover-focus')).toBeInTheDocument();
    expect(screen.getByText(/Aurelia Bot — Enlarged Board/i)).toBeInTheDocument();

    // Open Inspect Full Board modal
    fireEvent.click(screen.getByRole('button', { name: /Inspect Full Board for Aurelia Bot/i }));
    expect(screen.getByRole('dialog', { name: /Aurelia Bot's Full Board/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Graveyard \(0\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Exile \(0\)/i })).toBeInTheDocument();
  });

  it('triggers steal VFX banner and violet Stolen chip when a permanent changes controller', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const initialState = buildPlayingState({ stack: [] });

    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={initialState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Open Tabletop Assist -> Card Mods -> Steal / Transfer an opponent permanent
    fireEvent.click(screen.getByTitle(/Open Tabletop Assist manual controls/i));
    fireEvent.click(screen.getByRole('button', { name: /Card Mods/i }));
    fireEvent.click(screen.getByRole('button', { name: /Steal \/ Transfer/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        toZone: 'battlefield',
        toOwnerId: 'p1',
      }),
    );

    // Simulate engine applying steal (controllerId changes p2 -> p1 while ownerId stays p2)
    const stolenState: GameState = {
      ...initialState,
      actionSequence: initialState.actionSequence + 1,
      cards: {
        ...initialState.cards,
        'c-p2-cmd': {
          ...initialState.cards['c-p2-cmd'],
          controllerId: 'p1',
        },
      },
    };

    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={stolenState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Violet stolen ownership badge + @/ui/vfx steal event banner appear
    expect(screen.getByText(/Stolen · Aurelia Bot/i)).toBeInTheDocument();
    const stealBanner = screen.getByTestId('vfx-event-banner');
    expect(stealBanner).toHaveAttribute('data-vfx-kind', 'steal');
  });

  it('renders London Mulligan overlay with Free First Mulligan badge and dispatches KEEP_HAND / TAKE_MULLIGAN', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const state = buildPlayingState({
      status: 'mulligan',
      players: [
        makePlayer('p1', 'Ben', 0, { hasKeptHand: false, mulliganCount: 0, commanders: ['c-p1-cmd'] }),
        makePlayer('p2', 'Aurelia Bot', 1, { hasKeptHand: true }),
      ],
    });

    render(
      <GameTableView
        room={buildTestRoom()}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.getByText(/Free First Mulligan/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Take Free Mulligan/i }));
    expect(onDispatch).toHaveBeenCalledWith({ type: 'TAKE_MULLIGAN', playerId: 'p1' });

    fireEvent.click(screen.getByRole('button', { name: /Keep 7 Cards/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'KEEP_HAND',
      playerId: 'p1',
      bottomInstanceIds: undefined,
    });
  });

  it('supports Declare Attackers and Declare Blockers combat assignment flows', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const atkState = buildPlayingState({
      phase: 'combat',
      step: 'declare_attackers',
      stack: [],
    });

    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={atkState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: 'c-beast', defendingPlayerId: 'p2' }],
    });

    // Now test Declare Blockers (grant Reach so Questing Beast can legally block flying Aurelia)
    const blkState = buildPlayingState({
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      phase: 'combat',
      step: 'declare_blockers',
      stack: [],
      cards: {
        ...atkState.cards,
        'c-beast': { ...atkState.cards['c-beast'], grantedKeywords: ['Reach'] },
      },
      combat: {
        active: true,
        attackers: [{ attackerId: 'c-p2-cmd', defendingPlayerId: 'p1', blockerIds: [], blocked: false }],
        blockers: [],
        damageAssigned: false,
      },
    });

    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={blkState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText('Questing Beast'));
    const aureliaButtons = screen.getAllByText('Aurelia, the Warleader');
    fireEvent.click(aureliaButtons[aureliaButtons.length - 1]);
    fireEvent.click(screen.getByRole('button', { name: /Confirm Blockers \(1\)/i }));

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'DECLARE_BLOCKERS',
      playerId: 'p1',
      blockers: [{ blockerId: 'c-beast', blockingAttackerId: 'c-p2-cmd' }],
    });
  });

  it('redirects drafted attackers when selecting a different opponent and switches top-bar button from Skip Combat to To Blockers once declared', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const atkState = buildPlayingState({
      phase: 'combat',
      step: 'declare_attackers',
      stack: [],
    });

    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={atkState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Before declaring attackers, top bar offers "Skip Combat"
    expect(screen.getByRole('button', { name: /Skip Combat/i })).toBeInTheDocument();

    // Click Attack All (initially defaults to p2 Aurelia Bot), then click Meren Bot (p3)
    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Meren Bot \(28\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers \(1\)/i }));

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: 'c-beast', defendingPlayerId: 'p3' }],
    });

    // After attackers are declared (still in declare_attackers priority window), button MUST say "To Blockers" (never "Skip Combat")!
    const postDeclareState = buildPlayingState({
      phase: 'combat',
      step: 'declare_attackers',
      stack: [],
      combat: {
        active: true,
        attackers: [{ attackerId: 'c-beast', defendingPlayerId: 'p3', blockerIds: [], blocked: false }],
        blockers: [],
        damageAssigned: false,
      },
    });

    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={postDeclareState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: /To Blockers/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Skip Combat/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /No Attacks/i })).not.toBeInTheDocument();
    expect(screen.getByText(/1 Attacker Declared/i)).toBeInTheDocument();
  });

  it('supports PendingChoiceModal Peek Board, Undo Approval, Scry, and VictoryOverlay', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const onExit = vi.fn();

    const undoState = buildPlayingState({
      pendingChoice: {
        id: 'choice-undo-1',
        kind: 'undo_approval',
        playerId: 'p1',
        prompt: 'Approve undo request from Meren Bot?',
        minSelections: 1,
        maxSelections: 1,
        options: [],
        undoRequest: {
          requestedByPlayerId: 'p3',
          targetSequence: 9,
          reason: 'Misclicked land',
          approvals: {},
        },
      },
    });

    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={undoState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={onExit}
      />,
    );

    // Peek Board toggle hides modal cleanly and lets player return
    fireEvent.click(screen.getByRole('button', { name: /Peek Board/i }));
    expect(screen.getByRole('button', { name: /Return to Prompt/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Return to Prompt/i }));

    fireEvent.click(screen.getByRole('button', { name: /Approve Undo/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'RESPOND_UNDO',
      playerId: 'p1',
      choiceId: 'choice-undo-1',
      approved: true,
    });

    // Scry choice
    const scryState = buildPlayingState({
      pendingChoice: {
        id: 'choice-scry-1',
        kind: 'scry',
        playerId: 'p1',
        prompt: 'Scry 2',
        minSelections: 0,
        maxSelections: 2,
        candidateInstanceIds: ['c-forest-1', 'c-hand-island'],
        options: [
          { id: 'c-forest-1', label: 'Forest', instanceId: 'c-forest-1' },
          { id: 'c-hand-island', label: 'Island', instanceId: 'c-hand-island' },
        ],
      },
    });
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={scryState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={onExit}
      />,
    );
    fireEvent.click(screen.getAllByRole('button', { name: /^Bottom$/i })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Confirm Scry/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'RESOLVE_CHOICE',
      playerId: 'p1',
      choiceId: 'choice-scry-1',
      scryTopOrderIds: ['c-hand-island'],
      scryBottomIds: ['c-forest-1'],
    });

    // Victory overlay
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={buildPlayingState({ status: 'finished', winnerId: 'p1', pendingChoice: null })}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={onExit}
      />,
    );
    expect(screen.getByText('Victory!')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Return to Lobby \/ View Pod Stats/i }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it('toggles the Rustic Wood Table aesthetic inside Settings and persists to localStorage', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    };
    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      value: fakeStorage,
      configurable: true,
      writable: true,
    });

    try {
      const { container } = render(
        <GameTableView
          room={buildTestRoom()}
          gameState={buildPlayingState()}
          myPlayerId="p1"
          isHost
          onDispatchAction={vi.fn()}
          onExitGame={vi.fn()}
        />,
      );

      const root = container.firstElementChild as HTMLElement;
      expect(root.getAttribute('data-table-theme')).toBe('obsidian');

      // Open Settings popover
      fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
      const settingsDialog = screen.getByRole('dialog', { name: /Visual & Tabletop Settings/i });
      fireEvent.click(
        Array.from(settingsDialog.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Rustic Wood',
        )!,
      );
      expect(root.getAttribute('data-table-theme')).toBe('rustic');

      const stored = JSON.parse(fakeStorage.getItem('bh-mtg:table-display-prefs:v1') ?? '{}');
      expect(stored.tableTheme).toBe('rustic');

      // Switch back to Obsidian Matte inside Settings
      fireEvent.click(
        Array.from(settingsDialog.querySelectorAll('button')).find(
          (b) => b.textContent?.trim() === 'Obsidian Matte',
        )!,
      );
      expect(root.getAttribute('data-table-theme')).toBe('obsidian');
    } finally {
      if (originalStorageDescriptor) {
        Object.defineProperty(window, 'localStorage', originalStorageDescriptor);
      }
    }
  });

  it('renders a compact default Game Log and resizable RightSidebar splitters', () => {
    render(
      <GameTableView
        room={buildTestRoom()}
        gameState={buildPlayingState({ stack: [] })}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const sidebar = screen.getByLabelText('Stack, Card Inspector and Game Log');
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('336px');

    const widthSplitter = screen.getByRole('separator', { name: /Resize sidebar width/i });
    fireEvent.mouseDown(widthSplitter, { clientX: 800, clientY: 200 });
    fireEvent.mouseMove(window, { clientX: 720, clientY: 200 });
    fireEvent.mouseUp(window);
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('416px');

    const logSplitter = screen.getByRole('separator', { name: /Resize game log height/i });
    const logContainer = logSplitter.nextElementSibling as HTMLElement;
    expect(logContainer.style.height).toBe('180px');

    // Drag up to make log taller
    fireEvent.mouseDown(logSplitter, { clientX: 900, clientY: 500 });
    fireEvent.mouseMove(window, { clientX: 900, clientY: 470 });
    fireEvent.mouseUp(window);
    expect(logContainer.style.height).toBe('210px');

    // Cycle log size via Expand -> Hide -> Show
    fireEvent.click(screen.getByRole('button', { name: /Expand/i }));
    expect(logContainer.style.height).toBe('290px');
    fireEvent.click(screen.getByRole('button', { name: /Hide/i }));
    expect(logContainer.style.height).toBe('38px');
    fireEvent.click(screen.getByRole('button', { name: /Show/i }));
    expect(logContainer.style.height).toBe('180px');
  });

  it('supports drag-and-drop from Hand to Battlefield to play lands and cast spells', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const boltCard = makeCard({
      name: 'Lightning Bolt',
      manaCost: '{R}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Lightning Bolt deals 3 damage to any target.',
      colors: ['R'],
      colorIdentity: ['R'],
    });
    const baseState = buildPlayingState({ stack: [] });
    const stateWithSpell: GameState = {
      ...baseState,
      players: baseState.players.map((p) =>
        p.id === 'p1' ? { ...p, manaPool: { W: 0, U: 0, B: 0, R: 1, G: 0, C: 0 } } : p,
      ),
      cards: {
        ...baseState.cards,
        'c-hand-bolt': makeInstance('c-hand-bolt', boltCard, 'p1', 'hand', { automationTier: 'scripted' }),
      },
      zones: {
        ...baseState.zones,
        hands: {
          ...baseState.zones.hands,
          p1: ['c-hand-island', 'c-hand-bolt'],
        },
      },
    };

    const { container } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={stateWithSpell}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const mockDataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: 'move',
      dropEffect: 'move',
      setData(type: string, val: string) {
        this.data[type] = val;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };

    // 1. Drag Island from Hand onto Battlefield -> PLAY_LAND
    const islandCard = screen.getByText('Island').closest('button')!;
    const battlefield = screen.getByLabelText('Your Battlefield');
    fireEvent.dragStart(islandCard, { dataTransfer: mockDataTransfer });
    fireEvent.dragOver(battlefield, { dataTransfer: mockDataTransfer });
    fireEvent.drop(battlefield, { dataTransfer: mockDataTransfer });
    fireEvent.dragEnd(islandCard);

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'PLAY_LAND',
      playerId: 'p1',
      instanceId: 'c-hand-island',
    });

    // 2. Drag Lightning Bolt directly onto Aurelia Bot seat -> CAST_SPELL targeting p2!
    const boltButton = screen.getByText('Lightning Bolt').closest('button')!;
    const oppSeat = container.querySelector('[data-opponent-seat="p2"]') as HTMLElement;
    fireEvent.dragStart(boltButton, { dataTransfer: mockDataTransfer });
    fireEvent.dragOver(oppSeat, { dataTransfer: mockDataTransfer });
    fireEvent.drop(oppSeat, { dataTransfer: mockDataTransfer });
    fireEvent.dragEnd(boltButton);

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'c-hand-bolt',
      fromZone: 'hand',
      targets: [{ type: 'player', playerId: 'p2' }],
    });
  });

  it('supports drag-and-drop reorganization of permanents between board trays', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const { container } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={buildPlayingState({ stack: [] })}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const mockDataTransfer = {
      data: {} as Record<string, string>,
      effectAllowed: 'move',
      dropEffect: 'move',
      setData(type: string, val: string) {
        this.data[type] = val;
      },
      getData(type: string) {
        return this.data[type] ?? '';
      },
    };

    // Drag Questing Beast (Creature) into the Artifacts tray
    const beastWrapper = container.querySelector('[data-vfx-card="c-beast"]') as HTMLElement;
    const artifactsTray = container.querySelector('[data-drop-tray="artifacts"]') as HTMLElement;
    fireEvent.dragStart(beastWrapper, { dataTransfer: mockDataTransfer });
    fireEvent.dragOver(artifactsTray, { dataTransfer: mockDataTransfer });
    fireEvent.drop(artifactsTray, { dataTransfer: mockDataTransfer });
    fireEvent.dragEnd(beastWrapper);

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'SET_CUSTOM_GROUP',
      playerId: 'p1',
      instanceId: 'c-beast',
      customGroup: '__zone:artifacts',
    });

    // Drag Sol Ring (currently customGroup: 'Ramp') back to its natural Artifacts tray -> clears customGroup to null
    const solRingWrapper = container.querySelector('[data-vfx-card="c-sol-ring"]') as HTMLElement;
    fireEvent.dragStart(solRingWrapper, { dataTransfer: mockDataTransfer });
    fireEvent.dragOver(artifactsTray, { dataTransfer: mockDataTransfer });
    fireEvent.drop(artifactsTray, { dataTransfer: mockDataTransfer });
    fireEvent.dragEnd(solRingWrapper);

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'SET_CUSTOM_GROUP',
      playerId: 'p1',
      instanceId: 'c-sol-ring',
      customGroup: null,
    });
  });

  it('allows attacking an opponent Planeswalker and splitting attackers across multiple targets in Focus layout, plus Goad warning and Spacebar confirm', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const jaceCard = makeCard({
      name: 'Jace, the Mind Sculptor',
      manaCost: '{2}{U}{U}',
      cmc: 4,
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '4',
      colors: ['U'],
      colorIdentity: ['U'],
    });
    const angelCard = makeCard({
      name: 'Serra Angel',
      manaCost: '{3}{W}{W}',
      cmc: 5,
      typeLine: 'Creature — Angel',
      keywords: ['Flying', 'Vigilance'],
      colors: ['W'],
      power: '4',
      toughness: '4',
    });

    const base = buildPlayingState({
      phase: 'combat',
      step: 'declare_attackers',
      stack: [],
    });
    const stateWithPw: GameState = {
      ...base,
      cards: {
        ...base.cards,
        'c-angel': makeInstance('c-angel', angelCard, 'p1', 'battlefield'),
        'c-p2-jace': makeInstance('c-p2-jace', jaceCard, 'p2', 'battlefield', {
          counters: { loyalty: 4 },
        }),
      },
      zones: {
        ...base.zones,
        battlefield: [...base.zones.battlefield, 'c-angel', 'c-p2-jace'],
      },
    };

    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={stateWithPw}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Select opponent's Planeswalker via its Planeswalker pill and assign Questing Beast to it
    fireEvent.click(screen.getByRole('button', { name: /Attack Planeswalker Jace, the Mind Sculptor/i }));
    fireEvent.click(screen.getByText('Questing Beast'));

    // 2. Also select Serra Angel, then use the split-attack dropdown to aim Serra Angel at Meren Bot (p3)
    fireEvent.click(screen.getByText('Serra Angel'));
    const angelTargetSelect = screen.getByLabelText('Attack target for Serra Angel');
    fireEvent.change(angelTargetSelect, { target: { value: 'p3' } });

    // 3. Pressing Space confirms drafted attackers instead of silently skipping combat!
    fireEvent.keyDown(window, { key: ' ' });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: 'c-beast', defendingPlayerId: 'p2', defendingPlaneswalkerId: 'c-p2-jace' },
        { attackerId: 'c-angel', defendingPlayerId: 'p3' },
      ],
    });

    // 4. Verify Goad alert & TopControlBar "Must Attack (Goad)" label when a creature is goaded
    const goadedState: GameState = structuredClone(stateWithPw);
    goadCreature(goadedState, 'c-beast', 'p2');
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={goadedState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByText(/Questing Beast must attack/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Must Attack \(Goad\)/i })).toBeInTheDocument();
  });

  it('supports full combat parity in 4-Player Quad layout: Planeswalker attacks, evasion hints, multi-blocking for Menace (#1/#2), and No Blocks', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const jaceCard = makeCard({
      name: 'Jace, the Mind Sculptor',
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '4',
    });
    const bearCard = makeCard({
      name: 'Grizzly Bears',
      typeLine: 'Creature — Bear',
      power: '2',
      toughness: '2',
    });
    const menaceCard = makeCard({
      name: 'Boggart Brute',
      typeLine: 'Creature — Goblin',
      keywords: ['Menace'],
      power: '3',
      toughness: '2',
    });

    const base = buildPlayingState({
      phase: 'combat',
      step: 'declare_attackers',
      stack: [],
    });
    const quadAtkState: GameState = {
      ...base,
      cards: {
        ...base.cards,
        'c-bear': makeInstance('c-bear', bearCard, 'p1', 'battlefield'),
        'c-p2-jace': makeInstance('c-p2-jace', jaceCard, 'p2', 'battlefield', {
          counters: { loyalty: 4 },
        }),
        'c-p2-menace': makeInstance('c-p2-menace', menaceCard, 'p2', 'battlefield'),
      },
      zones: {
        ...base.zones,
        battlefield: [...base.zones.battlefield, 'c-bear', 'c-p2-jace', 'c-p2-menace'],
      },
    };

    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={quadAtkState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Switch into 4-Player Full Quad layout via Settings
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: '4-Player Full Quad' }));

    // Attack Jace directly in Quad layout by clicking the Planeswalker card (must not bubble to p2 seat!)
    fireEvent.click(screen.getByText('Jace, the Mind Sculptor'));
    fireEvent.click(screen.getByText('Questing Beast'));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers \(1\)/i }));

    expect(onDispatch).toHaveBeenCalledWith({
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: 'c-beast', defendingPlayerId: 'p2', defendingPlaneswalkerId: 'c-p2-jace' },
      ],
    });

    // Now test Declare Blockers in Quad layout: Flying Aurelia + Menace Boggart Brute attacking p1!
    const quadBlkState: GameState = {
      ...quadAtkState,
      activePlayerIndex: 1,
      priorityPlayerIndex: 0,
      step: 'declare_blockers',
      combat: {
        active: true,
        attackers: [
          { attackerId: 'c-p2-cmd', defendingPlayerId: 'p1', blockerIds: [], blocked: false },
          { attackerId: 'c-p2-menace', defendingPlayerId: 'p1', blockerIds: [], blocked: false },
        ],
        blockers: [],
        damageAssigned: false,
      },
    };
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={quadBlkState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // With 0 blockers drafted, "No Blocks" button is clearly available
    expect(screen.getByRole('button', { name: /^No Blocks$/i })).toBeInTheDocument();

    // Select ground Grizzly Bears -> Flying Aurelia shows Flying evasion reason; Menace Brute accepts 1st block and warns Menace (1/2)!
    fireEvent.click(screen.getByText('Grizzly Bears'));
    expect(screen.getAllByText(/Flying/i).length).toBeGreaterThan(0);

    const bruteLabels = screen.getAllByText('Boggart Brute');
    fireEvent.click(bruteLabels[bruteLabels.length - 1]);
    expect(screen.getByText(/Menace \(1\/2\)/i)).toBeInTheDocument();

    // Assign 2nd blocker (Questing Beast) to Boggart Brute -> #1 and #2 order badges appear and Confirm Blockers (2) dispatches both!
    fireEvent.click(screen.getByText('Questing Beast'));
    const bruteLabels2 = screen.getAllByText('Boggart Brute');
    fireEvent.click(bruteLabels2[bruteLabels2.length - 1]);

    expect(screen.getByText(/#1 Grizzly Bears/i)).toBeInTheDocument();
    expect(screen.getByText(/#2 Questing Beast/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Confirm Blockers \(2\)/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'DECLARE_BLOCKERS',
      playerId: 'p1',
      blockers: [
        { blockerId: 'c-bear', blockingAttackerId: 'c-p2-menace' },
        { blockerId: 'c-beast', blockingAttackerId: 'c-p2-menace' },
      ],
    });
  });

  it('displays clear step labels across all 6 combat substeps, hides stale blocker banner after declaring, shows combat damage recap chips, and emits Planeswalker/Commander combat VFX', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();

    // 1. beginning_of_combat -> "To Attackers"
    const beginState = buildPlayingState({ phase: 'combat', step: 'beginning_of_combat', stack: [] });
    const { rerender } = render(
      <GameTableView
        room={buildTestRoom()}
        gameState={beginState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /To Attackers/i })).toBeInTheDocument();

    // 2. declare_blockers when defender has ALREADY declared blockers (logged) -> Declare Blockers confirm banner hides and TopControlBar shows "To First Strike" (when first striker in combat)
    const fsAttacker = makeCard({
      name: 'Silver Knight',
      typeLine: 'Creature — Knight',
      keywords: ['First strike'],
      power: '2',
      toughness: '2',
    });
    const postBlockState = buildPlayingState({
      activePlayerIndex: 0,
      priorityPlayerIndex: 0,
      phase: 'combat',
      step: 'declare_blockers',
      stack: [],
      cards: {
        ...beginState.cards,
        'c-fs': makeInstance('c-fs', fsAttacker, 'p1', 'battlefield'),
      },
      zones: {
        ...beginState.zones,
        battlefield: [...beginState.zones.battlefield, 'c-fs'],
      },
      combat: {
        active: true,
        attackers: [{ attackerId: 'c-fs', defendingPlayerId: 'p2', blockerIds: [], blocked: false }],
        blockers: [],
        damageAssigned: false,
      },
      log: [
        {
          id: 'log-blk-1',
          turn: 4,
          phase: 'combat',
          step: 'declare_blockers',
          timestamp: '2026-01-01T00:02:00.000Z',
          category: 'combat',
          actorPlayerId: 'p2',
          message: 'Aurelia Bot declares no blockers.',
        },
      ],
    });
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={postBlockState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /To First Strike/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^No Blocks$/i })).not.toBeInTheDocument();

    // 3. combat_damage -> "To End Combat" + inline combat damage recap chip!
    const dmgState = buildPlayingState({
      phase: 'combat',
      step: 'combat_damage',
      stack: [],
      combat: {
        active: true,
        attackers: [{ attackerId: 'c-beast', defendingPlayerId: 'p2', blockerIds: [], blocked: false }],
        blockers: [],
        damageAssigned: true,
      },
      log: [
        {
          id: 'log-dmg-1',
          turn: 4,
          phase: 'combat',
          step: 'combat_damage',
          timestamp: '2026-01-01T00:02:05.000Z',
          category: 'damage',
          actorPlayerId: 'p1',
          message: 'Questing Beast deals 6 combat damage to Aurelia Bot.',
        },
      ],
    });
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={dmgState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /^End Combat$/i })).toBeInTheDocument();
    expect(screen.getByTestId('combat-damage-recap-chip')).toHaveTextContent(
      /Questing Beast deals 6 combat damage to Aurelia Bot/i,
    );

    // 4. end_of_combat -> "To Main 2"
    const endCombatState = buildPlayingState({
      phase: 'combat',
      step: 'end_of_combat',
      stack: [],
    });
    rerender(
      <GameTableView
        room={buildTestRoom()}
        gameState={endCombatState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: /To Main 2/i })).toBeInTheDocument();

    // 5. Verify VFX diff emits Planeswalker loyalty damage banner + Commander damage progress detail
    const jaceCard = makeCard({ name: 'Jace Beleren', typeLine: 'Legendary Planeswalker — Jace', loyalty: '5' });
    const prevVfx: GameState = {
      ...dmgState,
      actionSequence: 10,
      cards: {
        ...dmgState.cards,
        'c-pw': makeInstance('c-pw', jaceCard, 'p2', 'battlefield', { counters: { loyalty: 5 } }),
      },
      zones: { ...dmgState.zones, battlefield: [...dmgState.zones.battlefield, 'c-pw'] },
    };
    const nextVfx: GameState = {
      ...prevVfx,
      actionSequence: 11,
      cards: {
        ...prevVfx.cards,
        'c-pw': { ...prevVfx.cards['c-pw'], counters: { loyalty: 2 } },
      },
      players: prevVfx.players.map((p) =>
        p.id === 'p2'
          ? { ...p, life: 28, commanderDamageTaken: { 'c-p1-cmd': 20 } }
          : p,
      ),
    };
    const diff = detectVfxDiff(prevVfx, nextVfx, 1000);
    expect(diff.cardPulses['c-pw']).toBe('damage');
    expect(diff.events.some((e) => e.kind === 'combat_damage' && /Jace Beleren -3 Loyalty/i.test(e.label))).toBe(true);
    expect(diff.events.some((e) => e.kind === 'combat_damage' && /Cmd dmg: 20\/21/i.test(e.detail ?? ''))).toBe(true);
  });
});
