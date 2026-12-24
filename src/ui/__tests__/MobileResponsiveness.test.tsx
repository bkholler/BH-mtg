import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type {
  CardData,
  CardInstance,
  Deck,
  GameAction,
  GameRoom,
  GameState,
  PlayerState,
  UserProfile,
} from '@/types';
import { DEFAULT_GAME_SETTINGS } from '@/engine';
import { AppShell } from '@/ui/layout/AppShell';
import { DeckbuilderView } from '@/ui/deckbuilder/DeckbuilderView';
import { GameTableView } from '@/ui/game';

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
    window.localStorage?.clear();
  } catch {
    // ignore storage errors
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setViewport(ORIGINAL_INNER_WIDTH, ORIGINAL_INNER_HEIGHT);
});

const TEST_USER: UserProfile = {
  uid: 'mobile-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

function makeCard(overrides: Partial<CardData> & { name: string }): CardData {
  return {
    id: `card-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    oracleId: `oracle-${overrides.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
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

function makeMobileTableFixture(rulesMode: 'auto' | 'full_manual' = 'auto'): {
  room: GameRoom;
  state: GameState;
} {
  const solRing = makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: '{T}: Add {C}{C}.',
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
  const forest = makeCard({
    name: 'Forest',
    manaCost: '',
    cmc: 0,
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    power: undefined,
    toughness: undefined,
    producedMana: ['G'],
  });
  const oppCmd = makeCard({
    name: 'Atraxa, Praetors\' Voice',
    manaCost: '{G}{W}{U}{B}',
    cmc: 4,
    typeLine: 'Legendary Creature — Phyrexian Angel Horror',
    colors: ['G', 'W', 'U', 'B'],
    colorIdentity: ['G', 'W', 'U', 'B'],
    keywords: ['Flying', 'Vigilance', 'Deathtouch', 'Lifelink'],
    power: '4',
    toughness: '4',
    canBeCommander: true,
  });

  const cHand = makeInstance('c-hand-sol', solRing, 'p1', 'hand');
  const cBf = makeInstance('c-bf-bear', bear, 'p1', 'battlefield');
  const cLib = makeInstance('c-lib-forest', forest, 'p1', 'library');
  const cOppCmd = makeInstance('c-opp-atraxa', oppCmd, 'p2', 'battlefield', { isCommander: true });

  const state: GameState = {
    gameId: 'mobile-test-game',
    roomId: 'room-mobile',
    format: 'commander',
    status: 'playing',
    settings: { ...DEFAULT_GAME_SETTINGS, rulesMode },
    players: [
      makePlayer('p1', 'Ben', 0, { isBot: false }),
      makePlayer('p2', 'Forest', 1, { isBot: false, commanders: ['c-opp-atraxa'] }),
    ],
    activePlayerIndex: 0,
    priorityPlayerIndex: 0,
    turnNumber: 3,
    phase: 'precombat_main',
    step: 'precombat_main',
    passedPriorityPlayerIds: [],
    cards: {
      [cHand.instanceId]: cHand,
      [cBf.instanceId]: cBf,
      [cLib.instanceId]: cLib,
      [cOppCmd.instanceId]: cOppCmd,
    },
    zones: {
      libraries: { p1: [cLib.instanceId], p2: [] },
      hands: { p1: [cHand.instanceId], p2: [] },
      battlefield: [cBf.instanceId, cOppCmd.instanceId],
      graveyards: { p1: [], p2: [] },
      exile: [],
      command: { p1: [], p2: [] },
    },
    stack: [
      {
        id: 'stk-1',
        kind: 'spell',
        sourceInstanceId: cHand.instanceId,
        controllerId: 'p1',
        cardName: 'Sol Ring',
        card: solRing,
        targets: [],
        automationTier: 'scripted',
        requiresManualResolution: false,
        createdAtTurn: 3,
      },
    ],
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
    rngSeed: 42,
    actionSequence: 5,
  };

  const room: GameRoom = {
    id: 'room-mobile',
    code: 'MOBL',
    name: 'Mobile Pod',
    hostUid: 'p1',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: 4,
    isSoloGoldfish: false,
    settings: state.settings,
    actionSequence: 5,
    seats: [
      {
        seatIndex: 0,
        playerId: 'p1',
        uid: 'p1',
        displayName: 'Ben',
        isBot: false,
        connected: true,
        ready: true,
      },
      {
        seatIndex: 1,
        playerId: 'p2',
        uid: 'p2',
        displayName: 'Forest',
        isBot: false,
        connected: true,
        ready: true,
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  return { room, state };
}

describe('Mobile Responsiveness & Touch Interactions', () => {
  it('AppShell renders a single non-duplicated navigation landmark with mobile bottom-bar positioning and active room resume button', () => {
    setViewport(390, 844);
    const onSelectTab = vi.fn();
    const onResumeRoom = vi.fn();
    const { room } = makeMobileTableFixture();

    const { container } = render(
      <AppShell
        activeTab="lobby"
        onSelectTab={onSelectTab}
        user={TEST_USER}
        mode="local-dev"
        activeRoom={room}
        onResumeRoom={onResumeRoom}
        onSignOut={async () => {}}
      >
        <div>Body Content</div>
      </AppShell>,
    );

    // Single non-duplicated tutorial target per nav tab
    expect(container.querySelectorAll('[data-tutorial-target="nav-lobby"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-decks"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-sandbox"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-stats"]')).toHaveLength(1);

    // Clicking mobile nav tab triggers tab change
    fireEvent.click(screen.getByRole('button', { name: 'Decks' }));
    expect(onSelectTab).toHaveBeenCalledWith('decks');

    // Compact active room resume pill is accessible on mobile
    const resumeBtn = screen.getByTitle(/Return to active room/i);
    fireEvent.click(resumeBtn);
    expect(onResumeRoom).toHaveBeenCalledTimes(1);
  });

  it('DeckbuilderView switches cleanly across My Decks, Decklist, and Add Cards mobile tabs', () => {
    setViewport(390, 844);
    const solRing = makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 });
    const cmd = makeCard({
      name: 'Maralen, Fae Ascendant',
      typeLine: 'Legendary Creature — Elf Faerie',
      cmc: 3,
      canBeCommander: true,
    });
    const deck: Deck = {
      id: 'deck-maralen',
      name: 'Maralen Faeries',
      ownerUid: TEST_USER.uid,
      ownerName: TEST_USER.displayName,
      visibility: 'public',
      format: 'commander',
      commanders: [{ cardName: cmd.name, quantity: 1, categories: ['Commander'], isCommander: true, card: cmd }],
      cards: [{ cardName: solRing.name, quantity: 1, categories: ['Ramp'], isCommander: false, card: solRing }],
      customCategories: ['Ramp'],
      colorIdentity: ['B', 'U', 'G'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[deck]}
        onSaveDeck={async (d) => d}
        onDeleteDeck={async () => {}}
        onQuickSoloGoldfish={async () => {}}
        onQuickBotPod={async () => {}}
      />,
    );

    const decksTab = screen.getByRole('tab', { name: /My Decks/i });
    const listTab = screen.getByRole('tab', { name: /Decklist/i });
    const addTab = screen.getByRole('tab', { name: /Add Cards/i });

    expect(listTab).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(decksTab);
    expect(decksTab).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(addTab);
    expect(addTab).toHaveAttribute('aria-selected', 'true');
  });

  it('GameTableView mobile Stack / Inspector / Log sheet opens, switches tabs, and closes cleanly on Escape', () => {
    setViewport(390, 844);
    const { room, state } = makeMobileTableFixture('auto');
    const dispatch = vi.fn<(a: GameAction) => void>();

    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    const aside = screen.getByLabelText('Stack, Card Inspector and Game Log');
    expect(aside.className).toContain('hidden lg:flex');

    // Open Stack sheet via TopControlBar mobile trigger
    fireEvent.click(screen.getByRole('button', { name: 'Open Stack (1)' }));
    expect(aside.className).toContain('fixed');
    expect(screen.getByRole('button', { name: /Close sidebar panel/i })).toBeInTheDocument();

    // Switch to Log & Chat tab inside sheet
    fireEvent.click(screen.getByRole('button', { name: /Log & Chat/i }));
    expect(screen.getByText('Turn 3 begins for Ben.')).toBeInTheDocument();

    // Close via Escape
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(aside.className).toContain('hidden lg:flex');
  });

  it('HandAndZonesDock toggles mobile hand tray collapse and opens CardContextMenu via 450ms touch long-press (canceling on swipe)', () => {
    vi.useFakeTimers();
    setViewport(390, 844);
    const { room, state } = makeMobileTableFixture('full_manual');
    const dispatch = vi.fn<(a: GameAction) => void>();

    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Toggle hand collapse button
    const toggleBtn = screen.getByRole('button', { name: 'Toggle hand tray' });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');

    // Touch swipe (>10px movement) must NOT open context menu
    const bearCard = screen.getByText('Grizzly Bears').closest('[data-card-style]') as HTMLElement;
    expect(bearCard).toBeTruthy();
    fireEvent.touchStart(bearCard, { touches: [{ clientX: 100, clientY: 200 }] });
    fireEvent.touchMove(bearCard, { touches: [{ clientX: 140, clientY: 200 }] });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByTestId('card-context-menu')).not.toBeInTheDocument();

    // Stationary 450ms touch hold MUST open Cockatrice CardContextMenu bottom sheet
    fireEvent.touchStart(bearCard, { touches: [{ clientX: 100, clientY: 200 }] });
    act(() => {
      vi.advanceTimersByTime(460);
    });
    expect(screen.getByTestId('card-context-menu')).toBeInTheDocument();
  });

  it('On mobile (<768px) Full Manual toolbar starts collapsed with a Tools toggle, and tapping an opponent opens OpponentBoardModal', () => {
    setViewport(390, 844);
    const { room, state } = makeMobileTableFixture('full_manual');
    const dispatch = vi.fn<(a: GameAction) => void>();

    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={dispatch}
        onExitGame={vi.fn()}
      />,
    );

    // Full Manual toolbar starts collapsed on 390px phone so battlefield has room
    expect(screen.queryByTestId('manual-tabletop-toolbar')).not.toBeInTheDocument();

    // Tapping Tools toggle reveals it
    const toolsBtn = screen.getByRole('button', { name: /Toggle Manual Tools/i });
    fireEvent.click(toolsBtn);
    expect(screen.getByTestId('manual-tabletop-toolbar')).toBeInTheDocument();

    // Tapping opponent card ("Forest") opens OpponentBoardModal on phone
    const oppSeat = screen.getByText('Forest');
    fireEvent.click(oppSeat);
    const modal = screen.getByRole('dialog');
    expect(modal).toHaveTextContent(/Forest/i);
    expect(modal).toHaveTextContent(/Atraxa, Praetors' Voice/i);
  });
});
