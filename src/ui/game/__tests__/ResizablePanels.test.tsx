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

function buildFourPlayerFixture(options?: { withStack?: boolean }): {
  room: GameRoom;
  state: GameState;
} {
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
    players: [
      makePlayer('p1', 'Ben', 0, {
        isBot: false,
        commanders: [cCmd.instanceId],
        manaPool: { W: 1, U: 2, B: 0, R: 1, G: 0, C: 2 },
      }),
      makePlayer('p2', 'Forest', 1),
      makePlayer('p3', 'Alex', 2),
      makePlayer('p4', 'Sam', 3),
    ],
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
      libraries: { p1: [], p2: [], p3: [], p4: [] },
      hands: {
        p1: [cHandIsland.instanceId, cHandBolt.instanceId],
        p2: [],
        p3: [],
        p4: [],
      },
      battlefield: [
        cBfSol.instanceId,
        cBfLand.instanceId,
        cBfBear.instanceId,
        cOppBear.instanceId,
      ],
      graveyards: { p1: [], p2: [], p3: [], p4: [] },
      exile: [],
      command: { p1: [cCmd.instanceId], p2: [], p3: [], p4: [] },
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
    maxPlayers: 4,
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

describe('panelLayout persistence, clamping, migration & cross-component sync', () => {
  it('returns canonical defaults, clamps bounds cleanly, and preserves auto-zero sentinels', () => {
    expect(readStoredPanelSizes()).toEqual(DEFAULT_PANEL_SIZES);
    expect(hasCustomPanelSizes(DEFAULT_PANEL_SIZES)).toBe(false);

    expect(clampPanelSize('sidebarWidth', 50)).toBe(PANEL_SIZE_BOUNDS.sidebarWidth.min);
    expect(clampPanelSize('sidebarWidth', 9999)).toBe(PANEL_SIZE_BOUNDS.sidebarWidth.max);
    expect(clampPanelSize('handHeight', 10)).toBe(PANEL_SIZE_BOUNDS.handHeight.min);
    expect(clampPanelSize('handHeight', 900)).toBe(PANEL_SIZE_BOUNDS.handHeight.max);
    expect(clampPanelSize('quadRowSplitPct', 5)).toBe(25);
    expect(clampPanelSize('quadRowSplitPct', 95)).toBe(75);

    // 0 means smart auto for leftFlankWidth and landsHeight; non-zero values clamp to min..max
    expect(clampPanelSize('leftFlankWidth', 0)).toBe(0);
    expect(clampPanelSize('leftFlankWidth', 40)).toBe(110);
    expect(clampPanelSize('leftFlankWidth', 800)).toBe(440);
    expect(clampPanelSize('landsHeight', 0)).toBe(0);
    expect(clampPanelSize('landsHeight', 20)).toBe(72);
    expect(clampPanelSize('landsHeight', 600)).toBe(360);

    const sanitized = sanitizePanelSizes({
      sidebarWidth: 500,
      stackHeight: Number.NaN,
      logHeight: -10,
      handHeight: 300,
      quadColSplitPct: 90,
    });
    expect(sanitized.sidebarWidth).toBe(500);
    expect(sanitized.stackHeight).toBe(DEFAULT_PANEL_SIZES.stackHeight);
    expect(sanitized.logHeight).toBe(PANEL_SIZE_BOUNDS.logHeight.min);
    expect(sanitized.handHeight).toBe(300);
    expect(sanitized.quadColSplitPct).toBe(75);
    expect(hasCustomPanelSizes(sanitized)).toBe(true);
  });

  it('computes proportional hand card and mana bar scaling metrics', () => {
    const smallHand = computeHandCardMetrics(96);
    const defaultHand = computeHandCardMetrics(178);
    const largeHand = computeHandCardMetrics(340);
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
    const { room, state } = buildFourPlayerFixture({ withStack: true });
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

    // 1. Right Sidebar width (drag + keyboard ArrowLeft/ArrowRight/Shift/Home + double-click reset)
    const sidebar = screen.getByLabelText('Stack, Card Inspector and Game Log');
    const widthHandle = screen.getByRole('separator', { name: /Resize sidebar width/i });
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

    // 3. Card Inspector preview image height (default inspected card is commander Atraxa with Scryfall image)
    const previewImg = screen.getByTestId('inspector-preview-image');
    const previewHandle = screen.getByRole('separator', { name: /Resize card preview height/i });
    expect(previewImg.style.maxHeight).toBe('260px');
    expect(previewImg.className).not.toContain('max-w-[236px]');

    dragHorizontal(previewHandle, 300, 440);
    expect(previewImg.style.maxHeight).toBe('400px');

    // Clamps to max 560px and double-click resets
    dragHorizontal(previewHandle, 300, 900);
    expect(previewImg.style.maxHeight).toBe('560px');
    fireEvent.doubleClick(previewHandle);
    expect(previewImg.style.maxHeight).toBe('260px');

    // 4. Game Log height
    const logHandle = screen.getByRole('separator', { name: /Resize game log height/i });
    const logBox = logHandle.nextElementSibling as HTMLElement;
    expect(logBox.style.height).toBe('180px');

    dragHorizontal(logHandle, 600, 520);
    expect(logBox.style.height).toBe('260px');
    fireEvent.doubleClick(logHandle);
    expect(logBox.style.height).toBe('180px');
  });

  it('keeps the Stack resize handle available even when the stack is empty and expands/resets cleanly', () => {
    const { room, state } = buildFourPlayerFixture({ withStack: false });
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

    // Drag down from compact empty header -> expands empty stack box to 114px (44 + 70)
    dragHorizontal(stackHandle, 120, 190);
    expect(screen.getByTestId('stack-panel-body').style.height).toBe('114px');

    // Double-click resets back to default (compact empty header)
    fireEvent.doubleClick(stackHandle);
    expect(screen.queryByTestId('stack-panel-body')).not.toBeInTheDocument();
  });

  it('resizes Hand Dock (scaling hand card width proportionally), Mana Pool bar, and Opponents Strip', () => {
    const { room, state } = buildFourPlayerFixture();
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

    // 1. Hand Dock height & proportional card scaling
    const dock = screen.getByLabelText('Mana Pool and Hand');
    const handHandle = screen.getByRole('separator', { name: /Resize hand dock height/i });
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('178px');
    const defaultCardW = Number.parseInt(dock.style.getPropertyValue('--hand-card-w'), 10);

    // Drag UP to enlarge Hand box (+100px -> 278px)
    dragHorizontal(handHandle, 700, 600);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('278px');
    const enlargedCardW = Number.parseInt(dock.style.getPropertyValue('--hand-card-w'), 10);
    expect(enlargedCardW).toBeGreaterThan(defaultCardW);

    // Double-click resets Hand height & card width
    fireEvent.doubleClick(handHandle);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('178px');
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

    // 3. Opponents Strip height (expand + compact collapse + double-click reset)
    const oppStrip = screen.getByLabelText('Opponents');
    const oppHandle = screen.getByRole('separator', { name: /Resize opponents height/i });
    expect(oppStrip.style.getPropertyValue('--opp-strip-h')).toBe('156px');
    expect(oppStrip.getAttribute('data-opponents-compact')).toBe('false');

    // Drag DOWN to enlarge Opponents area (+94px -> 250px)
    dragHorizontal(oppHandle, 200, 294);
    expect(oppStrip.style.getPropertyValue('--opp-strip-h')).toBe('250px');
    expect(oppStrip.getAttribute('data-opponents-resized')).toBe('true');

    // Drag UP to collapse Opponents area down to compact header strip (<= 84px -> clamped to 64px)
    dragHorizontal(oppHandle, 300, 80);
    expect(oppStrip.style.getPropertyValue('--opp-strip-h')).toBe('64px');
    expect(oppStrip.getAttribute('data-opponents-compact')).toBe('true');

    // Double-click resets
    fireEvent.doubleClick(oppHandle);
    expect(oppStrip.style.getPropertyValue('--opp-strip-h')).toBe('156px');
    expect(oppStrip.getAttribute('data-opponents-compact')).toBe('false');
  });

  it('resizes Your Battlefield internal zones (Artifacts/Enchantments flank, Lands backline, Command Zone/Piles flank)', () => {
    const { room, state } = buildFourPlayerFixture();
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

    // 1. Left Flank (Artifacts & Enchantments) — starts auto, drags to explicit px, resets to auto
    const leftFlank = screen.getByTestId('bf-left-flank');
    const leftHandle = screen.getByRole('separator', {
      name: /Resize artifacts and enchantments width/i,
    });
    expect(leftFlank.getAttribute('data-custom-width')).toBe('false');

    // Has Sol Ring in artifacts so auto fallback start width is 212px; drag +88px -> 300px
    dragVertical(leftHandle, 220, 308);
    expect(leftFlank.getAttribute('data-custom-width')).toBe('true');
    expect(leftFlank.style.getPropertyValue('--bf-left-w')).toBe('300px');

    fireEvent.doubleClick(leftHandle);
    expect(leftFlank.getAttribute('data-custom-width')).toBe('false');

    // 2. Lands Backline height — starts auto, drags UP to increase Lands height, resets to auto
    const landsTray = screen.getByTestId('bf-lands-tray');
    const landsHandle = screen.getByRole('separator', { name: /Resize lands height/i });
    expect(landsTray.getAttribute('data-custom-height')).toBe('false');

    // Auto fallback start height is 124px; drag UP by 76px -> 200px
    dragHorizontal(landsHandle, 500, 424);
    expect(landsTray.getAttribute('data-custom-height')).toBe('true');
    expect(landsTray.style.getPropertyValue('--bf-lands-h')).toBe('200px');

    fireEvent.doubleClick(landsHandle);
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

  it('resizes 4-Player Quad Layout rows and columns splitters, clamps to 25..75%, and resets on double-click', () => {
    const { room, state } = buildFourPlayerFixture();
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
  });

  it('persists resized panels across remount and resets ALL panels via Settings "Reset Panel Sizes"', () => {
    const { room, state } = buildFourPlayerFixture({ withStack: true });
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
      '238px',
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
      '178px',
    );
    expect(screen.getByLabelText('Mana Pool and Hand').style.getPropertyValue('--mana-bar-h')).toBe(
      '36px',
    );
    expect(screen.getByLabelText('Opponents').style.getPropertyValue('--opp-strip-h')).toBe('156px');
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

  it('supports touch dragging, keeps every handle desktop-only (hidden lg:flex), and cleans up window listeners on unmount mid-drag', () => {
    const { room, state } = buildFourPlayerFixture({ withStack: true });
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

    // Every resize separator stays hidden on mobile/tablet (<lg)
    const allSeparators = screen.getAllByRole('separator');
    expect(allSeparators.length).toBeGreaterThanOrEqual(8);
    for (const sep of allSeparators) {
      expect(sep.className).toContain('hidden');
      expect(sep.className).toContain('lg:flex');
    }

    // Touch drag on Hand dock handle works cleanly
    const dock = screen.getByLabelText('Mana Pool and Hand');
    const handHandle = screen.getByRole('separator', { name: /Resize hand dock height/i });
    fireEvent.touchStart(handHandle, { touches: [{ clientX: 400, clientY: 700 }] });
    fireEvent.touchMove(window, { touches: [{ clientX: 400, clientY: 650 }] });
    fireEvent.touchEnd(window);
    expect(dock.style.getPropertyValue('--hand-tray-h')).toBe('228px');

    // Start a mouse drag AND unmount mid-drag -> subsequent window mousemove/mouseup must throw zero errors
    const widthHandle = screen.getByRole('separator', { name: /Resize sidebar width/i });
    fireEvent.mouseDown(widthHandle, { button: 0, clientX: 800, clientY: 200 });
    unmount();

    expect(() => {
      fireEvent.mouseMove(window, { clientX: 600, clientY: 200 });
      fireEvent.mouseUp(window);
    }).not.toThrow();

    // Start a touch drag AND unmount mid-drag -> subsequent window touchmove/touchend must throw zero errors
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
    const oppHandle = screen.getByRole('separator', { name: /Resize opponents height/i });
    fireEvent.touchStart(oppHandle, { touches: [{ clientX: 400, clientY: 200 }] });
    second.unmount();

    expect(() => {
      fireEvent.touchMove(window, { touches: [{ clientX: 400, clientY: 320 }] });
      fireEvent.touchEnd(window);
    }).not.toThrow();
  });
});
