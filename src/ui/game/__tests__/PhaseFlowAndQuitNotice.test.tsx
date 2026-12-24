import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  CardData,
  CardInstance,
  Deck,
  GameAction,
  GameRoom,
  GameState,
  PlayerState,
  RoomActionIntent,
  UserProfile,
} from '@/types';
import { DEFAULT_GAME_SETTINGS } from '@/engine';
import { authService, roomService } from '@/services';
import { localStore } from '@/services/localStore';
import { SAMPLE_DECKS } from '@/data';
import { App, validateRoomActionIntent } from '@/App';
import { GameTableView } from '@/ui/game';
import { LobbyView } from '@/ui/lobby/LobbyView';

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
    isBot: false,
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

function buildMultiplayerRoom(overrides?: Partial<GameRoom>): GameRoom {
  return {
    id: 'room-quit-1',
    code: 'QUIT42',
    name: 'Friday Commander Pod',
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
    actionSequence: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function buildMultiplayerGameState(overrides?: Partial<GameState>): GameState {
  const forest = makeCard({
    name: 'Forest',
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    producedMana: ['G'],
  });
  const bear = makeCard({
    name: 'Grizzly Bears',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Bear',
    power: '2',
    toughness: '2',
    colors: ['G'],
    colorIdentity: ['G'],
  });

  return {
    gameId: 'game-quit-1',
    roomId: 'room-quit-1',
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
      makePlayer('p1', 'Ben', 0),
      makePlayer('p2', 'Alex', 1),
      makePlayer('p3', 'Meren Bot', 2, { isBot: true }),
      makePlayer('p4', 'Aesi Bot', 3, { isBot: true }),
    ],
    cards: {
      'c-f1': makeInstance('c-f1', forest, 'p1', 'battlefield'),
      'c-b1': makeInstance('c-b1', bear, 'p1', 'battlefield'),
    },
    zones: {
      libraries: { p1: [], p2: [], p3: [], p4: [] },
      hands: { p1: [], p2: [], p3: [], p4: [] },
      battlefield: ['c-f1', 'c-b1'],
      graveyards: { p1: [], p2: [], p3: [], p4: [] },
      exile: [],
      command: { p1: [], p2: [], p3: [], p4: [] },
    },
    stack: [],
    combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
    pendingChoice: null,
    log: [],
    rngSeed: 123,
    actionSequence: 5,
    startedAt: '2026-01-01T00:00:00.000Z',
    undoHistory: [],
    ...overrides,
  };
}

const TEST_USER: UserProfile = {
  uid: 'local-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const TEST_DECK: Deck = SAMPLE_DECKS[0];

beforeEach(async () => {
  localStore.clear();
  try {
    window.localStorage?.clear();
  } catch {
    // Ignore storage errors
  }
  await authService.signOutUser();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Bug 1 UI — Table Settings Auto-Skip Empty Upkeep & Draw & App Phase Flow', () => {
  it('toggles Auto-Skip Empty Upkeep & Draw cleanly in Table Settings and restores on Reset Defaults', () => {
    const { container } = render(
      <GameTableView
        room={buildMultiplayerRoom()}
        gameState={buildMultiplayerGameState()}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn<(a: GameAction) => void>()}
        onExitGame={vi.fn()}
      />,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.dataset.autoSkipUpkeepDraw).toBe('on');

    // Open Settings popover -> switch to "Stop Every Step"
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    expect(screen.getByText(/Auto-Skip Empty Upkeep & Draw/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Stop Every Step/i }));
    expect(root.dataset.autoSkipUpkeepDraw).toBe('off');

    // Persisted in localStore
    const stored = JSON.parse(localStore.getItem('bh-mtg:table-display-prefs:v1') || '{}');
    expect(stored.autoSkipEmptyUpkeepDraw).toBe(false);

    // Reset Defaults restores "Skip Empty"
    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/i }));
    expect(root.dataset.autoSkipUpkeepDraw).toBe('on');
  });

  it('respects Stop Every Step in live App gameplay and never skips Main 1 when Auto-Skip or Auto is enabled', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const ben = whitelist[0];

    // Pre-configure Stop Every Step before launching Solo Goldfish
    localStore.setItem(
      'bh-mtg:table-display-prefs:v1',
      JSON.stringify({
        cardStyle: 'full',
        layout: 'focus',
        perspective: 'tilt3d',
        playmatTint: 'subtle',
        tableTheme: 'obsidian',
        animations: true,
        autoSkipEmptyUpkeepDraw: false,
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(ben.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(ben.email));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Start Solo/i })).not.toBeDisabled();
    });
    fireEvent.click(screen.getByRole('button', { name: /Start Solo/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Keep 7 Cards/i })).toBeInTheDocument();
    });

    // Switch to fake timers right before keeping hand so we deterministically verify timers
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Keep 7 Cards/i }));
      await Promise.resolve();
    });

    // Turn 1 enters Upkeep -> because Stop Every Step is active, advancing 1500ms MUST STAY on Upkeep!
    await act(async () => {
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /To Draw/i })).toBeInTheDocument();

    // Now toggle Auto-Skip Empty Upkeep & Draw back ON inside Settings
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Skip Empty/i }));
      await Promise.resolve();
    });

    // Advance timers: Upkeep (180ms) -> Draw (180ms) -> STOPS on Main 1 ("To Combat")!
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /To Combat/i })).toBeInTheDocument();

    // Even after turning Auto ON and advancing timers 2000ms, Main 1 MUST NEVER be skipped!
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Auto$/i }));
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /To Combat/i })).toBeInTheDocument();
  });
});

describe('Bug 2 UI & Integration — Clear Player Quit, Concede, and Host Room Closure Notifications', () => {
  it('shows dismissible quit/rejoin/concede banners and Left / Disconnected badges in both OpponentsStrip and QuadTableLayout', () => {
    const initialRoom = buildMultiplayerRoom();
    const initialState = buildMultiplayerGameState();

    const { rerender } = render(
      <GameTableView
        room={initialRoom}
        gameState={initialState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('player-presence-notices')).not.toBeInTheDocument();
    expect(screen.queryByTestId('seat-disconnected-banner-p2')).not.toBeInTheDocument();

    // Alex (p2) leaves the room -> connected flips false
    const alexLeftRoom: GameRoom = {
      ...initialRoom,
      seats: initialRoom.seats.map((s) =>
        s.playerId === 'p2' ? { ...s, connected: false, leftAt: '2026-01-01T00:05:00.000Z' } : s,
      ),
    };
    rerender(
      <GameTableView
        room={alexLeftRoom}
        gameState={initialState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Prominent dismissible banner + Focus OpponentsStrip Left / Disconnected badge
    expect(screen.getByTestId('player-presence-notices')).toHaveTextContent('Alex left the game.');
    expect(screen.getByTestId('seat-disconnected-banner-p2')).toHaveTextContent(/Left \/ Disconnected/i);
    expect(screen.getByTestId('seat-disconnected-badge-p2')).toBeInTheDocument();

    // Switch to 4-Player Full Quad -> QuadTableLayout also displays Left / Disconnected banner & badge
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: '4-Player Full Quad' }));
    expect(screen.getByTestId('quad-disconnected-banner-p2')).toHaveTextContent(/Left \/ Disconnected/i);
    expect(screen.getByTestId('quad-disconnected-badge-p2')).toBeInTheDocument();

    // Dismiss banner -> banner disappears while persistent seat badge remains visible
    fireEvent.click(screen.getByRole('button', { name: /Dismiss notification/i }));
    expect(screen.queryByTestId('player-presence-notices')).not.toBeInTheDocument();
    expect(screen.getByTestId('quad-disconnected-banner-p2')).toBeInTheDocument();

    // Alex rejoins -> rejoin banner appears and disconnected badge clears
    rerender(
      <GameTableView
        room={initialRoom}
        gameState={initialState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByTestId('player-presence-notices')).toHaveTextContent('Alex rejoined the game.');
    expect(screen.queryByTestId('quad-disconnected-banner-p2')).not.toBeInTheDocument();

    // Alex concedes -> concede notification banner appears
    const alexConcededState: GameState = {
      ...initialState,
      actionSequence: initialState.actionSequence + 1,
      players: initialState.players.map((p) =>
        p.id === 'p2' ? { ...p, eliminated: true, eliminatedReason: 'concede' } : p,
      ),
    };
    rerender(
      <GameTableView
        room={initialRoom}
        gameState={alexConcededState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByTestId('player-presence-notices')).toHaveTextContent('Alex conceded the game.');
  });

  it('shows a high-priority Host left alert to non-host players when the host disconnects mid-match', () => {
    const initialRoom = buildMultiplayerRoom();
    const initialState = buildMultiplayerGameState();

    const { rerender } = render(
      <GameTableView
        room={initialRoom}
        gameState={initialState}
        myPlayerId="p2"
        isHost={false}
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const hostLeftRoom: GameRoom = {
      ...initialRoom,
      seats: initialRoom.seats.map((s) =>
        s.playerId === 'p1' ? { ...s, connected: false, leftAt: '2026-01-01T00:08:00.000Z' } : s,
      ),
    };
    rerender(
      <GameTableView
        room={hostLeftRoom}
        gameState={initialState}
        myPlayerId="p2"
        isHost={false}
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Host Ben left the game.');
    expect(screen.getByTestId('seat-disconnected-banner-p1')).toHaveTextContent(/Left \/ Disconnected/i);
  });

  it('announces clearly when a player leaves a Lobby waiting room and displays Host room closure banner', async () => {
    const waitingRoom = buildMultiplayerRoom({
      status: 'lobby',
      seats: [
        { seatIndex: 0, playerId: 'local-ben', uid: 'local-ben', displayName: 'Ben', isBot: false, ready: true, connected: true },
        { seatIndex: 1, playerId: 'local-alex', uid: 'local-alex', displayName: 'Alex', isBot: false, ready: false, connected: true },
      ],
    });

    const onDismissRoomNotice = vi.fn();
    const { rerender } = render(
      <LobbyView
        user={TEST_USER}
        decks={[TEST_DECK]}
        activeRoom={waitingRoom}
        roomNotice={null}
        onDismissRoomNotice={onDismissRoomNotice}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />,
    );

    // Alex leaves the waiting room
    const roomAfterLeave: GameRoom = {
      ...waitingRoom,
      seats: [waitingRoom.seats[0]],
    };
    rerender(
      <LobbyView
        user={TEST_USER}
        decks={[TEST_DECK]}
        activeRoom={roomAfterLeave}
        roomNotice={null}
        onDismissRoomNotice={onDismissRoomNotice}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByTestId('waiting-room-leave-notices')).toHaveTextContent(
      'Alex left the waiting room.',
    );
    fireEvent.click(screen.getByRole('button', { name: /Dismiss player left notice/i }));
    expect(screen.queryByTestId('waiting-room-leave-notices')).not.toBeInTheDocument();

    // Host closed room -> dropped back to Lobby with prominent dismissible alert
    rerender(
      <LobbyView
        user={TEST_USER}
        decks={[TEST_DECK]}
        activeRoom={null}
        roomNotice={{
          id: 'closed-1',
          tone: 'warning',
          message: 'Host Ben left and closed the room.',
        }}
        onDismissRoomNotice={onDismissRoomNotice}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('room-closure-notice')).toHaveTextContent(
        'Host Ben left and closed the room.',
      );
      expect(screen.getByText('Active Pod Rooms')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Dismiss room notice/i }));
    expect(onDismissRoomNotice).toHaveBeenCalledTimes(1);
  });

  it('shows Host closed room banner in full App when host deletes room while guest is in it', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const hostUser: UserProfile = {
      uid: 'local-ben',
      email: whitelist[0].email,
      displayName: whitelist[0].displayName,
      isLocalDev: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    };
    const guestProfile = whitelist[1];

    // Host creates a room in Local Dev store
    const room = await roomService.createRoom({
      host: hostUser,
      name: 'Pod Night',
      maxPlayers: 4,
    });

    // Render App and sign in as guest (Alex)
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(guestProfile.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(guestProfile.email));

    await waitFor(() => {
      expect(screen.getByLabelText(/Room join code/i)).toBeInTheDocument();
    });

    // Guest joins Host's room by code
    fireEvent.change(screen.getByLabelText(/Room join code/i), { target: { value: room.code } });
    const joinButtons = screen.getAllByRole('button', { name: /^Join$/i });
    fireEvent.click(joinButtons[0]);

    await waitFor(() => {
      expect(screen.getByText('Pod Night')).toBeInTheDocument();
    });

    // Host leaves & closes the room!
    await act(async () => {
      await roomService.leaveOrCloseRoom(room.id, hostUser.uid);
    });

    // Guest is returned to Lobby with prominent "Host <name> left and closed the room." banner!
    await waitFor(() => {
      expect(screen.getByTestId('room-closure-notice')).toHaveTextContent(
        `Host ${hostUser.displayName} left and closed the room.`,
      );
    });
  });

  it('logs a system Game Log entry on the host when a seated player quits an active match and blocks forged non-host presence intents', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const benEntry = whitelist[0];
    const alexUser: UserProfile = {
      uid: 'local-alex',
      email: whitelist[1].email,
      displayName: whitelist[1].displayName,
      isLocalDev: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    };

    // Verify validateRoomActionIntent rejects non-host SYSTEM_PLAYER_PRESENCE
    const mockRoom = buildMultiplayerRoom();
    const forgedIntent: RoomActionIntent = {
      id: 'act-forged',
      roomId: mockRoom.id,
      senderUid: 'p2',
      playerId: 'p2',
      action: {
        type: 'SYSTEM_PLAYER_PRESENCE',
        playerId: 'p2',
        targetPlayerId: 'p1',
        playerName: 'Ben',
        status: 'left',
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      processed: false,
    };
    expect(validateRoomActionIntent(mockRoom, forgedIntent).ok).toBe(false);

    // Render App as Host (Ben), create room, have Alex join & pick deck, start game
    render(<App />);
    await waitFor(() => {
      expect(screen.getByText(benEntry.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(benEntry.email));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Create Private Room/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Private Room/i }));

    let createdRoom: GameRoom | undefined;
    await waitFor(async () => {
      const rooms = await roomService.listActiveRooms();
      createdRoom = rooms[0];
      expect(createdRoom).toBeDefined();
    });

    // Alex joins and selects a deck
    await act(async () => {
      await roomService.joinRoomByCode(createdRoom!.code, alexUser);
      await roomService.updateSeatDeck(createdRoom!.id, alexUser.uid, SAMPLE_DECKS[1]);
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Start Commander Match/i })).not.toBeDisabled();
    });
    fireEvent.click(screen.getByRole('button', { name: /Start Commander Match/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Keep 7 Cards/i })).toBeInTheDocument();
    });

    // Alex quits during the active match via roomService.leaveOrCloseRoom
    await act(async () => {
      await roomService.leaveOrCloseRoom(createdRoom!.id, alexUser.uid);
    });

    // Host sees prominent notification banner, Left / Disconnected seat badge, AND Game Log system entry!
    await waitFor(() => {
      expect(screen.getByTestId('player-presence-notices')).toHaveTextContent(
        `${alexUser.displayName} left the game.`,
      );
      expect(screen.getByTestId(`seat-disconnected-banner-${alexUser.uid}`)).toHaveTextContent(
        /Left \/ Disconnected/i,
      );
      // Game Log in RightSidebar shows the authoritative system entry
      expect(screen.getAllByText(`${alexUser.displayName} left the game.`).length).toBeGreaterThanOrEqual(2);
    });
  });
});
