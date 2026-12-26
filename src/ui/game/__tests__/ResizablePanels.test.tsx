import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CardData, CardInstance, GameRoom, GameState, PlayerState } from '@/types';
import { DEFAULT_GAME_SETTINGS } from '@/engine';
import { localStore } from '@/services/localStore';
import {
  clampPanelSize,
  computeHandCardMetrics,
  computeManaBarMetrics,
  DEFAULT_PANEL_SIZES,
  GameTableView,
  hasCustomPanelSizes,
  LEGACY_SIDEBAR_STORAGE_KEY,
  PANEL_LAYOUT_STORAGE_KEY,
  PANEL_SIZE_BOUNDS,
  readStoredPanelSizes,
  resetPanelSizes,
  ResizeHandle,
  sanitizePanelSizes,
  useTablePanelLayout,
  writeStoredPanelSizes,
} from '../index';

function clearAllStorage(): void {
  localStore.clear();
  try {
    window.localStorage?.clear();
  } catch {
    // Ignore restricted jsdom / Node 26 stub storage
  }
}

beforeEach(() => {
  clearAllStorage();
});

afterEach(() => {
  cleanup();
  clearAllStorage();
  vi.restoreAllMocks();
});

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    id: `card-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    oracleId: `oracle-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    manaCost: '{2}',
    cmc: 2,
    typeLine: 'Creature — Human',
    oracleText: 'Sample rules text.',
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

function buildPodFixture(options?: { withStack?: boolean; playerCount?: number }): {
  room: GameRoom;
  state: GameState;
} {
  const playerCount = options?.playerCount ?? 4;
  const commanderCard = makeCard({
    name: 'Atraxa, Praetors\' Voice',
    manaCost: '{G}{W}{U}{B}',
    cmc: 4,
    typeLine: 'Legendary Creature — Phyrexian Angel Horror',
    oracleText: 'Flying, vigilance, deathtouch, lifelink. At the beginning of your end step, proliferate.',
    colors: ['G', 'W', 'U', 'B'],
    colorIdentity: ['G', 'W', 'U', 'B'],
    keywords: ['Flying', 'Vigilance', 'Deathtouch', 'Lifelink'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
    imageUris: {
      small: 'https://cards.scryfall.io/small/atraxa.jpg',
      normal: 'https://cards.scryfall.io/normal/atraxa.jpg',
      artCrop: 'https://cards.scryfall.io/art_crop/atraxa.jpg',
    },
  });
  const solRing = makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: '{T}: Add {C}{C}.',
    power: undefined,
    toughness: undefined,
  });
  const island = makeCard({
    name: 'Island',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Island',
    oracleText: '({T}: Add {U}.)',
    colorIdentity: ['U'],
    power: undefined,
    toughness: undefined,
    producedMana: ['U'],
  });
  const bolt = makeCard({
    name: 'Lightning Bolt',
    manaCost: '{R}',
    cmc: 1,
    typeLine: 'Instant',
    oracleText: 'Lightning Bolt deals 3 damage to any target.',
    colors: ['R'],
    colorIdentity: ['R'],
    power: undefined,
    toughness: undefined,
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

  const cCmd = makeInstance('c-cmd-1', commanderCard, 'p1', 'command', { isCommander: true });
  const cHandIsland = makeInstance('c-hand-island', island, 'p1', 'hand');
  const cHandBolt = makeInstance('c-hand-bolt', bolt, 'p1', 'hand');
  const cBfSol = makeInstance('c-bf-sol', solRing, 'p1', 'battlefield');
  const cBfLand = makeInstance('c-bf-island', island, 'p1', 'battlefield');
  const cBfBear = makeInstance('c-bf-bear', bear, 'p1', 'battlefield');
  const cOppBear = makeInstance('c-opp-bear', bear, 'p2', 'battlefield');

  const names = ['Ben', 'Forest', 'Alex', 'Sam', 'Taylor', 'Morgan'];
  const players: PlayerState[] = Array.from({ length: playerCount }, (_, i) => {
    const id = `p${i + 1}`;
    if (i === 0) {
      return makePlayer(id, names[i], i, {
        isBot: false,
        commanders: [cCmd.instanceId],
        manaPool: { W: 1, U: 2, B: 0, R: 1, G: 0, C: 2 },
      });
    }
    return makePlayer(id, names[i] ?? `Player ${i + 1}`, i);
  });

  const libraries: Record<string, string[]> = {};
  const hands: Record<string, string[]> = {};
  const graveyards: Record<string, string[]> = {};
  const command: Record<string, string[]> = {};
  for (const p of players) {
    libraries[p.id] = [];
    hands[p.id] = p.id === 'p1' ? [cHandIsland.instanceId, cHandBolt.instanceId] : [];
    graveyards[p.id] = [];
    command[p.id] = p.id === 'p1' ? [cCmd.instanceId] : [];
  }

  const stack = options?.withStack
    ? [
        {
          id: 'stk-bolt-1',
          kind: 'spell' as const,
          sourceInstanceId: cHandBolt.instanceId,
          controllerId: 'p1',
          cardName: bolt.name,
          card: bolt,
          targets: [],
          automationTier: 'scripted' as const,
          requiresManualResolution: false,
          createdAtTurn: 3,
        },
      ]
    : [];

  const state: GameState = {
    gameId: 'resize-test-game',
    roomId: 'room-resize',
    format: 'commander',
    status: 'playing',
    settings: { ...DEFAULT_GAME_SETTINGS },
    players,
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    turnNumber: 3,
    phase: 'precombat_main',
    step: 'precombat_main',
    passedPriorityPlayerIds: [],
    cards: {
      [cCmd.instanceId]: cCmd,
      [cHandIsland.instanceId]: cHandIsland,
      [cHandBolt.instanceId]: cHandBolt,
      [cBfSol.instanceId]: cBfSol,
      [cBfLand.instanceId]: cBfLand,
      [cBfBear.instanceId]: cBfBear,
      [cOppBear.instanceId]: cOppBear,
    },
    zones: {
      libraries,
      hands,
      battlefield: [
        cBfSol.instanceId,
        cBfLand.instanceId,
        cBfBear.instanceId,
        cOppBear.instanceId,
      ],
      graveyards,
      exile: [],
      command,
    },
    stack,
    combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
    log: [
      {
        id: 'log-1',
        turn: 3,
        phase: 'precombat_main',
        step: 'precombat_main',
        timestamp: '2026-01-01T00:00:00.000Z',
        category: 'turn',
        message: 'Turn 3 begins for Ben.',
      },
    ],
    pendingChoice: null,
    startedAt: '2026-01-01T00:00:00.000Z',
    rngSeed: 101,
    actionSequence: 4,
  };

  const room: GameRoom = {
    id: 'room-resize',
    code: 'RSZ4',
    name: 'Resizable Pod',
    hostUid: 'p1',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: Math.max(4, playerCount),
    isSoloGoldfish: false,
    settings: state.settings,
    actionSequence: 4,
    seats: state.players.map((p) => ({
      seatIndex: p.seatIndex,
      playerId: p.id,
      uid: p.uid,
      displayName: p.name,
      isBot: p.isBot,
      connected: true,
      ready: true,
    })),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  return { room, state };
}

function dragHorizontal(handle: HTMLElement, fromY: number, toY: number): void {
  fireEvent.mouseDown(handle, { button: 0, clientX: 400, clientY: fromY });
  fireEvent.mouseMove(window, { clientX: 400, clientY: toY });
  fireEvent.mouseUp(window);
}

function dragVertical(handle: HTMLElement, fromX: number, toX: number): void {
  fireEvent.mouseDown(handle, { button: 0, clientX: fromX, clientY: 300 });
  fireEvent.mouseMove(window, { clientX: toX, clientY: 300 });
  fireEvent.mouseUp(window);
}

describe('panelLayout persistence, clamping, migration, CSS cascade & math invariants', () => {
  it('returns canonical defaults, clamps bounds cleanly, and preserves auto-zero sentinels', () => {
    expect(readStoredPanelSizes()).toEqual(DEFAULT_PANEL_SIZES);
    expect(hasCustomPanelSizes(DEFAULT_PANEL_SIZES)).toBe(false);

    expect(clampPanelSize('sidebarWidth', 50)).toBe(PANEL_SIZE_BOUNDS.sidebarWidth.min);
    expect(clampPanelSize('sidebarWidth', 9999)).toBe(PANEL_SIZE_BOUNDS.sidebarWidth.max);
    expect(clampPanelSize('handHeight', 10)).toBe(PANEL_SIZE_BOUNDS.handHeight.min);
    expect(clampPanelSize('handHeight', 900)).toBe(PANEL_SIZE_BOUNDS.handHeight.max);
    expect(clampPanelSize('rightFlankWidth', 50)).toBe(124);
    expect(clampPanelSize('quadRowSplitPct', 5)).toBe(25);
    expect(clampPanelSize('quadRowSplitPct', 95)).toBe(75);

    // 0 means smart auto for opponentsHeight, leftFlankWidth, and landsHeight; non-zero values clamp to min..max
    expect(clampPanelSize('opponentsHeight', 0)).toBe(0);
    expect(clampPanelSize('opponentsHeight', 20)).toBe(64);
    expect(clampPanelSize('opponentsHeight', 999)).toBe(380);
    expect(clampPanelSize('leftFlankWidth', 0)).toBe(0);
    expect(clampPanelSize('leftFlankWidth', 40)).toBe(136);
    expect(clampPanelSize('leftFlankWidth', 800)).toBe(440);
    expect(clampPanelSize('landsHeight', 0)).toBe(0);
    expect(clampPanelSize('landsHeight', 20)).toBe(72);
    expect(clampPanelSize('landsHeight', 600)).toBe(360);

    const sanitized = sanitizePanelSizes({
      sidebarWidth: 500,
      stackHeight: Number.NaN,
      stackEmptyExpanded: true,
      logHeight: -10,
      handHeight: 300,
      quadColSplitPct: 90,
    });
    expect(sanitized.sidebarWidth).toBe(500);
    expect(sanitized.stackHeight).toBe(DEFAULT_PANEL_SIZES.stackHeight);
    expect(sanitized.stackEmptyExpanded).toBe(true);
    expect(sanitized.logHeight).toBe(PANEL_SIZE_BOUNDS.logHeight.min);
    expect(sanitized.handHeight).toBe(300);
    expect(sanitized.quadColSplitPct).toBe(75);
    expect(hasCustomPanelSizes(sanitized)).toBe(true);
  });

  it('guarantees zero bottom clipping for Full Card and Arena hand metrics across the entire [min..max] range', () => {
    const { min, max, default: def } = PANEL_SIZE_BOUNDS.handHeight;
    for (let h = min; h <= max; h += 1) {
      const { fullCardWidth, arenaArtHeight } = computeHandCardMetrics(h);
      // Full card aspect 5:7 -> height = 1.4 * width; + 34px tray chrome + fan dropY MUST fit inside h
      expect(1.4 * fullCardWidth + 34).toBeLessThanOrEqual(h);
      // Arena card chrome (56px) + art height + 34px tray chrome MUST fit inside h
      expect(56 + arenaArtHeight + 34).toBeLessThanOrEqual(h);
    }

    const smallHand = computeHandCardMetrics(min);
    const defaultHand = computeHandCardMetrics(def);
    const largeHand = computeHandCardMetrics(max);
    expect(smallHand.fullCardWidth).toBeLessThan(defaultHand.fullCardWidth);
    expect(defaultHand.fullCardWidth).toBeLessThan(largeHand.fullCardWidth);
    expect(smallHand.arenaCardWidth).toBeLessThan(defaultHand.arenaCardWidth);
    expect(defaultHand.arenaCardWidth).toBeLessThan(largeHand.arenaCardWidth);
    expect(smallHand.arenaArtHeight).toBeLessThan(defaultHand.arenaArtHeight);
    expect(defaultHand.arenaArtHeight).toBeLessThan(largeHand.arenaArtHeight);

    const defaultMana = computeManaBarMetrics(36);
    const largeMana = computeManaBarMetrics(112);
    expect(defaultMana.chipFontPx).toBe(11);
    expect(largeMana.chipFontPx).toBeGreaterThan(defaultMana.chipFontPx);
    expect(largeMana.chipPadXPx).toBeGreaterThan(defaultMana.chipPadXPx);
    expect(largeMana.chipPadYPx).toBeGreaterThan(defaultMana.chipPadYPx);
  });

  it('prevents unlayered .mtg-resize-handle CSS from overriding Tailwind v4 .absolute positioning', () => {
    const cssPath = path.resolve(__dirname, '../tabletop.css');
    const cssSource = fs.readFileSync(cssPath, 'utf8');
    const handleRuleMatch = cssSource.match(/\.mtg-resize-handle\s*\{[^}]*\}/);
    expect(handleRuleMatch).not.toBeNull();
    expect(handleRuleMatch![0]).not.toMatch(/position\s*:\s*relative/i);
    expect(handleRuleMatch![0]).toMatch(/touch-action\s*:\s*none/i);
  });

  it('persists sizes, migrates legacy bh-mtg:sidebar-layout, and syncs live hooks via CustomEvent', () => {
    // 1. Legacy migration when v1 key does not exist
    localStore.setItem(
      LEGACY_SIDEBAR_STORAGE_KEY,
      JSON.stringify({ sidebarWidth: 444, stackHeight: 220, logHeight: 90 }),
    );
    const migrated = readStoredPanelSizes();
    expect(migrated.sidebarWidth).toBe(444);
    expect(migrated.stackHeight).toBe(220);
    expect(migrated.logHeight).toBe(90);
    expect(migrated.handHeight).toBe(DEFAULT_PANEL_SIZES.handHeight);

    // 2. Writing v1 takes precedence over legacy
    writeStoredPanelSizes({ ...DEFAULT_PANEL_SIZES, sidebarWidth: 512, handHeight: 260 });
    const reloaded = readStoredPanelSizes();
    expect(reloaded.sidebarWidth).toBe(512);
    expect(reloaded.handHeight).toBe(260);
    expect(localStore.getItem(PANEL_LAYOUT_STORAGE_KEY)).toBeTruthy();

    // 3. Cross-component CustomEvent sync
    function MirrorHook({ label }: { label: string }) {
      const { sizes } = useTablePanelLayout();
      return (
        <div data-testid={label}>
          {sizes.sidebarWidth}:{sizes.handHeight}
        </div>
      );
    }

    render(
      <>
        <MirrorHook label="mirror-a" />
        <MirrorHook label="mirror-b" />
      </>,
    );
    expect(screen.getByTestId('mirror-a')).toHaveTextContent('512:260');
    expect(screen.getByTestId('mirror-b')).toHaveTextContent('512:260');

    // Calling standalone resetPanelSizes() updates BOTH mounted hook consumers immediately
    act(() => {
      resetPanelSizes();
    });
    expect(screen.getByTestId('mirror-a')).toHaveTextContent(
      `${DEFAULT_PANEL_SIZES.sidebarWidth}:${DEFAULT_PANEL_SIZES.handHeight}`,
    );
    expect(screen.getByTestId('mirror-b')).toHaveTextContent(
      `${DEFAULT_PANEL_SIZES.sidebarWidth}:${DEFAULT_PANEL_SIZES.handHeight}`,
    );
    expect(localStore.getItem(LEGACY_SIDEBAR_STORAGE_KEY)).toBeNull();
  });
});

describe('Resizable Tabletop Panels in GameTableView', () => {
  it('resizes Right Sidebar width, Stack height, Card Inspector preview height, and Game Log height via drag, keyboard, and double-click reset', () => {
    const { room, state } = buildPodFixture({ withStack: true });
    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Right Sidebar width (edge-left positioning + drag + keyboard ArrowLeft/ArrowRight/Shift/Home + double-click reset)
    const sidebar = screen.getByLabelText('Stack, Card Inspector and Game Log');
    const widthHandle = screen.getByRole('separator', { name: /Resize sidebar width/i });
    expect(widthHandle.className).toContain('absolute');
    expect(widthHandle.className).not.toContain('relative');
    expect(widthHandle.className).not.toContain('-ml-1');
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('336px');

    dragVertical(widthHandle, 800, 650);
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('486px');

    // Keyboard ArrowLeft widens sidebar (+12px), Shift+ArrowRight narrows (-24px), Home resets
    fireEvent.keyDown(widthHandle, { key: 'ArrowLeft' });
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('498px');
    fireEvent.keyDown(widthHandle, { key: 'ArrowRight', shiftKey: true });
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('474px');
    fireEvent.keyDown(widthHandle, { key: 'Home' });
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('336px');

    // Clamps to max 680px and double-click resets
    dragVertical(widthHandle, 800, 100);
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('680px');
    fireEvent.doubleClick(widthHandle);
    expect(sidebar.style.getPropertyValue('--sidebar-w')).toBe('336px');

    // 2. Stack height (with spell on stack)
    const stackHandle = screen.getByRole('separator', { name: /Resize stack height/i });
    const stackBody = screen.getByTestId('stack-panel-body');
    expect(stackBody.style.height).toBe('152px');

    dragHorizontal(stackHandle, 200, 280);
    expect(stackBody.style.height).toBe('232px');
    fireEvent.doubleClick(stackHandle);
    expect(stackBody.style.height).toBe('152px');

    // 3. Card Inspector preview image height (CSS var scoped to lg+, no inline maxHeight overriding mobile!)
    const previewContainer = screen.getByTestId('inspector-card-preview');
    const previewImg = screen.getByTestId('inspector-preview-image');
    const previewHandle = screen.getByRole('separator', { name: /Resize card preview height/i });
    expect(previewContainer.style.getPropertyValue('--inspector-img-max-h')).toBe('260px');
    expect(previewImg.style.maxHeight).toBe('');
    expect(previewImg.className).not.toContain('max-w-[236px]');
    expect(previewImg.className).toContain('mtg-inspector-preview-img');

    dragHorizontal(previewHandle, 300, 440);
    expect(previewContainer.style.getPropertyValue('--inspector-img-max-h')).toBe('400px');

    // Clamps to max 560px and double-click resets
    dragHorizontal(previewHandle, 300, 900);
    expect(previewContainer.style.getPropertyValue('--inspector-img-max-h')).toBe('560px');
    fireEvent.doubleClick(previewHandle);
    expect(previewContainer.style.getPropertyValue('--inspector-img-max-h')).toBe('260px');

    // 4. Game Log height
    const logHandle = screen.getByRole('separator', { name: /Resize game log height/i });
    const logBox = logHandle.nextElementSibling as HTMLElement;
    expect(logBox.style.height).toBe('180px');

    dragHorizontal(logHandle, 600, 520);
    expect(logBox.style.height).toBe('260px');
    fireEvent.doubleClick(logHandle);
    expect(logBox.style.height).toBe('180px');
  });

  it('handles Empty Stack cleanly: ignores zero-drag click & upward drag, expands past 152px without flicker, supports ArrowDown progression, and collapses cleanly', () => {
    const { room, state } = buildPodFixture({ withStack: false });
    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const stackHandle = screen.getByRole('separator', { name: /Resize stack height/i });
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();

    // Zero-drag click must NOT open empty stack or write to storage
    fireEvent.mouseDown(stackHandle, { button: 0, clientX: 400, clientY: 120 });
    fireEvent.mouseUp(window);
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();

    // Dragging UP or pressing ArrowUp while collapsed must remain compact
    dragHorizontal(stackHandle, 120, 80);
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();
    fireEvent.keyDown(stackHandle, { key: 'ArrowUp' });
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();

    // Keyboard ArrowDown expands cleanly and progresses without looping (44 -> 56 -> 68)
    fireEvent.keyDown(stackHandle, { key: 'ArrowDown' });
    expect(screen.getByTestId('stack-panel-body').style.height).toBe('56px');
    fireEvent.keyDown(stackHandle, { key: 'ArrowDown' });
    expect(screen.getByTestId('stack-panel-body').style.height).toBe('68px');

    // Dragging continuously to exactly 152px and beyond MUST stay visible with zero flicker
    fireEvent.mouseDown(stackHandle, { button: 0, clientX: 400, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 400, clientY: 204 }); // 68 + 84 = 152px
    expect(screen.getByTestId('stack-panel-body').style.height).toBe('152px');
    fireEvent.mouseMove(window, { clientX: 400, clientY: 252 }); // 68 + 132 = 200px
    expect(screen.getByTestId('stack-panel-body').style.height).toBe('200px');
    fireEvent.mouseUp(window);
    expect(readStoredPanelSizes().stackEmptyExpanded).toBe(true);
    expect(readStoredPanelSizes().stackHeight).toBe(200);

    // Dragging back up to min (<= 44px) collapses empty stack cleanly
    dragHorizontal(stackHandle, 250, 20);
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();
    expect(readStoredPanelSizes().stackEmptyExpanded).toBe(false);

    // Re-expand and verify double-click reset collapses back to default
    dragHorizontal(stackHandle, 120, 190);
    expect(screen.getByTestId('stack-panel-body').style.height).toBe('114px');
    fireEvent.doubleClick(stackHandle);
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();
  });

  it('resizes Hand Dock (scaling hand card width proportionally), Mana Pool bar, and Opponents Strip (auto-zero + z-30 focus elevation)', () => {
    const { room, state } = buildPodFixture();
    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Hand Dock height & proportional card scaling (edge-top must keep absolute positioning)
    const dock = screen.getByLabelText('Mana Pool and Hand');
    const handHandle = screen.getByRole('separator', { name: /Resize hand dock height/i });
    expect(handHandle.className).toContain('absolute');
    expect(handHandle.className).not.toContain('relative');
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('204px');
    const defaultCardW = Number.parseInt(dock.style.getPropertyValue('--hand-card-w'), 10);

    // Drag UP to enlarge Hand box (+100px -> 304px)
    dragHorizontal(handHandle, 700, 600);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('304px');
    const enlargedCardW = Number.parseInt(dock.style.getPropertyValue('--hand-card-w'), 10);
    expect(enlargedCardW).toBeGreaterThan(defaultCardW);

    // Double-click resets Hand height & card width
    fireEvent.doubleClick(handHandle);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('204px');
    expect(Number.parseInt(dock.style.getPropertyValue('--hand-card-w'), 10)).toBe(defaultCardW);

    // 2. Mana Pool bar height & chip scale
    const manaHandle = screen.getByRole('separator', { name: /Resize mana pool height/i });
    expect(dock.style.getPropertyValue('--mana-bar-h')).toBe('36px');
    expect(dock.style.getPropertyValue('--mana-chip-fs')).toBe('11px');

    // Drag DOWN to expand Mana Pool bar (+48px -> 84px)
    dragHorizontal(manaHandle, 650, 698);
    expect(dock.style.getPropertyValue('--mana-bar-h')).toBe('84px');
    expect(Number.parseInt(dock.style.getPropertyValue('--mana-chip-fs'), 10)).toBeGreaterThan(11);

    fireEvent.doubleClick(manaHandle);
    expect(dock.style.getPropertyValue('--mana-bar-h')).toBe('36px');
    expect(dock.style.getPropertyValue('--mana-chip-fs')).toBe('11px');

    // 3. Opponents Strip height (starts smart auto=0, expands, collapses compact, resets, elevates to z-30 on focus)
    const oppStrip = screen.getByLabelText('Opponents');
    const oppHandle = screen.getByRole('separator', { name: /Resize opponents height/i });
    expect(oppStrip.getAttribute('data-opponents-resized')).toBe('false');
    expect(oppStrip.getAttribute('data-opponents-compact')).toBe('false');
    expect(oppStrip.style.getPropertyValue('--opp-preview-h')).toBe('116px');
    expect(oppStrip.className).toContain('z-20');

    // Zero-drag click preserves auto mode (opponentsHeight === 0)
    fireEvent.mouseDown(oppHandle, { button: 0, clientX: 400, clientY: 200 });
    fireEvent.mouseUp(window);
    expect(oppStrip.getAttribute('data-opponents-resized')).toBe('false');
    expect(readStoredPanelSizes().opponentsHeight).toBe(0);

    // Drag DOWN from fallback 156px -> 250px (--opp-preview-h = 250 - 68 = 182px)
    dragHorizontal(oppHandle, 200, 294);
    expect(oppStrip.style.getPropertyValue('--opp-strip-h')).toBe('250px');
    expect(oppStrip.style.getPropertyValue('--opp-preview-h')).toBe('182px');
    expect(oppStrip.getAttribute('data-opponents-resized')).toBe('true');

    // Drag UP to collapse Opponents area down to compact header strip (<= 84px -> clamped to 64px)
    dragHorizontal(oppHandle, 300, 80);
    expect(oppStrip.style.getPropertyValue('--opp-strip-h')).toBe('64px');
    expect(oppStrip.getAttribute('data-opponents-compact')).toBe('true');

    // Double-click resets back to auto (0)
    fireEvent.doubleClick(oppHandle);
    expect(oppStrip.getAttribute('data-opponents-resized')).toBe('false');
    expect(oppStrip.getAttribute('data-opponents-compact')).toBe('false');
    expect(oppStrip.style.getPropertyValue('--opp-preview-h')).toBe('116px');

    // Pinning an opponent focus board elevates OpponentsStrip stacking context to z-30 (above Hand dock z-20)
    fireEvent.click(screen.getByRole('button', { name: /Pin board for Forest/i }));
    expect(oppStrip.className).toContain('z-30');
  });

  it('resizes Your Battlefield internal zones and cleanly disables locked Lands height when Lands is collapsed', () => {
    const { room, state } = buildPodFixture();
    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Left Flank (Artifacts & Enchantments) — zero-drag click keeps auto, drag sets explicit px, double-click resets
    const leftFlank = screen.getByTestId('bf-left-flank');
    const leftHandle = screen.getByRole('separator', {
      name: /Resize artifacts and enchantments width/i,
    });
    expect(leftFlank.getAttribute('data-custom-width')).toBe('false');

    fireEvent.mouseDown(leftHandle, { button: 0, clientX: 220, clientY: 300 });
    fireEvent.mouseUp(window);
    expect(leftFlank.getAttribute('data-custom-width')).toBe('false');

    // Has Sol Ring in artifacts so auto fallback start width is 212px; drag +88px -> 300px
    dragVertical(leftHandle, 220, 308);
    expect(leftFlank.getAttribute('data-custom-width')).toBe('true');
    expect(leftFlank.style.getPropertyValue('--bf-left-w')).toBe('300px');

    fireEvent.doubleClick(leftHandle);
    expect(leftFlank.getAttribute('data-custom-width')).toBe('false');

    // 2. Lands Backline height — drag sets explicit height, collapsing Lands unlocks height & hides splitter
    const landsTray = screen.getByTestId('bf-lands-tray');
    const landsHandle = screen.getByRole('separator', { name: /Resize lands height/i });
    expect(landsTray.getAttribute('data-custom-height')).toBe('false');

    // Auto fallback start height is 124px; drag UP by 76px -> 200px
    dragHorizontal(landsHandle, 500, 424);
    expect(landsTray.getAttribute('data-custom-height')).toBe('true');
    expect(landsTray.style.getPropertyValue('--bf-lands-h')).toBe('200px');

    // Collapse Lands -> unlocks height and hides Lands resize handle
    fireEvent.click(screen.getByRole('button', { name: /Lands \(1\)/i }));
    expect(landsTray.getAttribute('data-custom-height')).toBe('false');
    expect(screen.queryByRole('separator', { name: /Resize lands height/i })).not.toBeInTheDocument();

    // Expand Lands -> restores saved 200px height and resize handle
    fireEvent.click(screen.getByRole('button', { name: /Lands \(1\)/i }));
    expect(landsTray.getAttribute('data-custom-height')).toBe('true');
    expect(landsTray.style.getPropertyValue('--bf-lands-h')).toBe('200px');

    fireEvent.doubleClick(screen.getByRole('separator', { name: /Resize lands height/i }));
    expect(landsTray.getAttribute('data-custom-height')).toBe('false');

    // 3. Right Flank (Command Zone & Piles) — starts 140px, drags LEFT to widen, resets to 140px
    const rightFlank = screen.getByTestId('bf-right-flank');
    const rightHandle = screen.getByRole('separator', {
      name: /Resize command zone and piles width/i,
    });
    expect(rightFlank.style.getPropertyValue('--bf-right-w')).toBe('140px');

    dragVertical(rightHandle, 800, 720);
    expect(rightFlank.style.getPropertyValue('--bf-right-w')).toBe('220px');

    fireEvent.doubleClick(rightHandle);
    expect(rightFlank.style.getPropertyValue('--bf-right-w')).toBe('140px');
  });

  it('resizes 4-Player Quad Layout rows/columns splitters and preserves 3-column bottom row in 6-Player Quad', () => {
    const { room, state } = buildPodFixture({ playerCount: 4 });
    const fourPlayer = render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Switch to 4-Player Full Quad via Settings
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: /4-Player Full Quad/i }));
    fireEvent.click(screen.getByRole('button', { name: /Close settings/i }));

    const quadSection = screen.getByLabelText('4-Player Full Quad Commander Table');
    expect(quadSection.getAttribute('data-quad-row-split')).toBe('50');
    expect(quadSection.getAttribute('data-quad-col-split')).toBe('50');

    // 1. Row splitter (jsdom height fallback = 600px, so -60px = -10% -> 40% top / 60% bottom)
    const rowHandle = screen.getByRole('separator', { name: /Resize quad rows split/i });
    dragHorizontal(rowHandle, 400, 340);
    expect(quadSection.getAttribute('data-quad-row-split')).toBe('40');
    expect(quadSection.style.getPropertyValue('--quad-top-fr')).toBe('40');
    expect(quadSection.style.getPropertyValue('--quad-bottom-fr')).toBe('60');

    // Clamps to 25% min when dragged far up
    dragHorizontal(rowHandle, 400, 0);
    expect(quadSection.getAttribute('data-quad-row-split')).toBe('25');

    fireEvent.doubleClick(rowHandle);
    expect(quadSection.getAttribute('data-quad-row-split')).toBe('50');

    // 2. Column splitter (jsdom width fallback = 1000px, so +150px = +15% -> 65fr 35fr)
    const colHandle = screen.getByRole('separator', { name: /Resize quad columns split/i });
    dragVertical(colHandle, 500, 650);
    expect(quadSection.getAttribute('data-quad-col-split')).toBe('65');
    expect(quadSection.style.getPropertyValue('--quad-col-template')).toBe('65fr 35fr');
    expect(quadSection.style.getPropertyValue('--quad-col-handle-template')).toBe('65fr 10px 35fr');

    // Keyboard Shift+ArrowRight (+5%) and clamping at 75%
    fireEvent.keyDown(colHandle, { key: 'ArrowRight', shiftKey: true });
    expect(quadSection.getAttribute('data-quad-col-split')).toBe('70');
    fireEvent.keyDown(colHandle, { key: 'ArrowRight', shiftKey: true });
    expect(quadSection.getAttribute('data-quad-col-split')).toBe('75');
    fireEvent.keyDown(colHandle, { key: 'ArrowRight', shiftKey: true });
    expect(quadSection.getAttribute('data-quad-col-split')).toBe('75');

    fireEvent.doubleClick(colHandle);
    expect(quadSection.getAttribute('data-quad-col-split')).toBe('50');

    fourPlayer.unmount();

    // 3. 6-Player Quad (3 top seats + 3 bottom seats): bottom row MUST use lg:grid-cols-3, NOT mtg-quad-two-col!
    const sixPod = buildPodFixture({ playerCount: 6 });
    render(
      <GameTableView
        room={sixPod.room}
        gameState={sixPod.state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    const bottomRow = screen.getByTestId('quad-bottom-row');
    expect(bottomRow.className).toContain('lg:grid-cols-3');
    expect(bottomRow.className).not.toContain('mtg-quad-two-col');
    expect(screen.queryByRole('separator', { name: /Resize quad columns split/i })).not.toBeInTheDocument();
  });

  it('persists resized panels across remount and resets ALL panels via Settings "Reset Panel Sizes" and "Reset Defaults"', () => {
    const { room, state } = buildPodFixture({ withStack: true });
    const firstRender = render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Resize multiple areas
    dragVertical(screen.getByRole('separator', { name: /Resize sidebar width/i }), 800, 700);
    dragHorizontal(screen.getByRole('separator', { name: /Resize game log height/i }), 500, 440);
    dragHorizontal(screen.getByRole('separator', { name: /Resize hand dock height/i }), 700, 640);
    dragHorizontal(screen.getByRole('separator', { name: /Resize mana pool height/i }), 600, 636);
    dragHorizontal(screen.getByRole('separator', { name: /Resize opponents height/i }), 200, 264);
    dragVertical(
      screen.getByRole('separator', { name: /Resize command zone and piles width/i }),
      800,
      740,
    );

    firstRender.unmount();

    // Remount fresh GameTableView and verify every resized panel persisted
    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    expect(
      screen.getByLabelText('Stack, Card Inspector and Game Log').style.getPropertyValue('--sidebar-w'),
    ).toBe('436px');
    expect(
      (screen.getByRole('separator', { name: /Resize game log height/i }).nextElementSibling as HTMLElement)
        .style.height,
    ).toBe('240px');
    expect(screen.getByLabelText('Mana Pool and Hand').style.getPropertyValue('--hand-tray-h')).toBe(
      '264px',
    );
    expect(screen.getByLabelText('Mana Pool and Hand').style.getPropertyValue('--mana-bar-h')).toBe(
      '72px',
    );
    expect(screen.getByLabelText('Opponents').style.getPropertyValue('--opp-strip-h')).toBe('220px');
    expect(screen.getByTestId('bf-right-flank').style.getPropertyValue('--bf-right-w')).toBe(
      '200px',
    );

    // Open Settings and click "Reset Panel Sizes"
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    expect(
      screen.getByText(/Drag any panel border to resize · Double-click a border to reset\./i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Reset Panel Sizes/i }));

    // Every single panel snaps back to defaults immediately
    expect(
      screen.getByLabelText('Stack, Card Inspector and Game Log').style.getPropertyValue('--sidebar-w'),
    ).toBe('336px');
    expect(
      (screen.getByRole('separator', { name: /Resize game log height/i }).nextElementSibling as HTMLElement)
        .style.height,
    ).toBe('180px');
    expect(screen.getByLabelText('Mana Pool and Hand').style.getPropertyValue('--hand-tray-h')).toBe(
      '204px',
    );
    expect(screen.getByLabelText('Mana Pool and Hand').style.getPropertyValue('--mana-bar-h')).toBe(
      '36px',
    );
    expect(screen.getByLabelText('Opponents').getAttribute('data-opponents-resized')).toBe('false');
    expect(screen.getByTestId('bf-right-flank').style.getPropertyValue('--bf-right-w')).toBe(
      '140px',
    );
    expect(readStoredPanelSizes()).toEqual(DEFAULT_PANEL_SIZES);

    // Also verify "Reset Defaults" resets custom panel sizes too
    fireEvent.click(screen.getByRole('button', { name: /Close settings/i }));
    dragVertical(screen.getByRole('separator', { name: /Resize sidebar width/i }), 800, 680);
    expect(
      screen.getByLabelText('Stack, Card Inspector and Game Log').style.getPropertyValue('--sidebar-w'),
    ).toBe('456px');
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/i }));
    expect(
      screen.getByLabelText('Stack, Card Inspector and Game Log').style.getPropertyValue('--sidebar-w'),
    ).toBe('336px');
  });

  it('supports touch dragging with ghost-mouse suppression, keeps handles desktop-only, and cleans up listeners + drag state on mid-drag unmount', () => {
    const { room, state } = buildPodFixture({ withStack: true });
    const { unmount } = render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Every resize separator stays hidden on mobile/tablet (<lg) and disables browser touch pan
    const allSeparators = screen.getAllByRole('separator');
    expect(allSeparators.length).toBeGreaterThanOrEqual(8);
    for (const sep of allSeparators) {
      expect(sep.className).toContain('hidden');
      expect(sep.className).toContain('lg:flex');
      expect(sep.className).toContain('touch-none');
    }

    // Touch drag on Hand dock handle works cleanly AND suppresses synthesized ghost mousedown within 800ms
    const dock = screen.getByLabelText('Mana Pool and Hand');
    const handHandle = screen.getByRole('separator', { name: /Resize hand dock height/i });
    fireEvent.touchStart(handHandle, { touches: [{ clientX: 400, clientY: 700 }] });
    fireEvent.touchMove(window, { touches: [{ clientX: 400, clientY: 650 }] });
    fireEvent.touchEnd(window);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('254px');

    // Synthesized mousedown right after touchEnd must be ignored (no duplicate drag!)
    fireEvent.mouseDown(handHandle, { button: 0, clientX: 400, clientY: 650 });
    fireEvent.mouseMove(window, { clientX: 400, clientY: 500 });
    fireEvent.mouseUp(window);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('254px');

    // Start a mouse drag AND unmount mid-drag -> window events must NOT mutate storage or throw
    const sidebarBefore = readStoredPanelSizes().sidebarWidth;
    const widthHandle = screen.getByRole('separator', { name: /Resize sidebar width/i });
    fireEvent.mouseDown(widthHandle, { button: 0, clientX: 800, clientY: 200 });
    unmount();

    fireEvent.mouseMove(window, { clientX: 600, clientY: 200 });
    fireEvent.mouseUp(window);
    expect(readStoredPanelSizes().sidebarWidth).toBe(sidebarBefore);

    // Start a touch drag AND unmount mid-drag -> window touch events must NOT mutate storage
    const second = render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    const oppBefore = readStoredPanelSizes().opponentsHeight;
    const oppHandle = screen.getByRole('separator', { name: /Resize opponents height/i });
    fireEvent.touchStart(oppHandle, { touches: [{ clientX: 400, clientY: 200 }] });
    second.unmount();

    fireEvent.touchMove(window, { touches: [{ clientX: 400, clientY: 320 }] });
    fireEvent.touchEnd(window);
    expect(readStoredPanelSizes().opponentsHeight).toBe(oppBefore);

    // Direct ResizeHandle mid-drag unmount MUST notify parent onDragStateChange(false) and ignore subsequent window events
    const onChange = vi.fn();
    const onCommit = vi.fn();
    const onDragStateChange = vi.fn();
    const isolated = render(
      <ResizeHandle
        orientation="vertical"
        label="Isolated splitter"
        value={300}
        min={200}
        max={500}
        onChange={onChange}
        onCommit={onCommit}
        onReset={vi.fn()}
        onDragStateChange={onDragStateChange}
      />,
    );
    const sep = screen.getByRole('separator', { name: /Isolated splitter/i });
    fireEvent.mouseDown(sep, { button: 0, clientX: 300, clientY: 100 });
    expect(onDragStateChange).toHaveBeenCalledWith(true);

    isolated.unmount();
    expect(onDragStateChange).toHaveBeenLastCalledWith(false);

    fireEvent.mouseMove(window, { clientX: 450, clientY: 100 });
    fireEvent.mouseUp(window);
    expect(onChange).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });
});
