import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  CardData,
  Deck,
  GameAction,
  GameRoom,
  GameState,
  MatchReplay,
  PodStatsSummary,
  UserProfile,
} from '@/types';
import { createGame } from '@/engine';
import { SAMPLE_DECKS } from '@/data';
import {
  authService,
  buildMatchReplayFromGame,
  exportReplayAsMarkdown,
  exportReplayAsText,
  replayService,
  roomService,
  statsService,
} from '@/services';
import { localStore } from '@/services/localStore';
import { DeckbuilderView } from '@/ui/deckbuilder/DeckbuilderView';
import { GameTableView } from '@/ui/game';
import { LobbyView } from '@/ui/lobby/LobbyView';
import { ReplayViewerModal } from '@/ui/replay/ReplayViewerModal';
import { StatsView } from '@/ui/stats/StatsView';

const HOST_USER: UserProfile = {
  uid: 'local-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const SPECTATOR_USER: UserProfile = {
  uid: 'local-maya',
  email: 'maya@pod.local',
  displayName: 'Maya',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

function makeCard(name: string, overrides?: Partial<CardData>): CardData {
  return {
    id: `c-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    oracleId: `o-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
    name,
    manaCost: '{1}',
    cmc: 1,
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

function buildPlayingFixture(): { room: GameRoom; state: GameState } {
  const rawState = createGame({
    roomId: 'room-pack-c',
    players: [
      { id: 'p1', uid: 'p1', name: 'Ben', isBot: false, deck: SAMPLE_DECKS[0] },
      { id: 'p2', uid: 'p2', name: 'Alex', isBot: false, deck: SAMPLE_DECKS[1] },
    ],
    rngSeed: 20260401,
  });

  const state: GameState = {
    ...rawState,
    status: 'playing',
    phase: 'precombat_main',
    step: 'precombat_main',
    players: rawState.players.map((p) => ({ ...p, hasKeptHand: true })),
  };

  // Add a face-down permanent on p1's battlefield so CSS card sleeve rendering can be verified
  const fdCard = makeCard('Hidden Card', { typeLine: 'Hidden', manaCost: '', cmc: 0 });
  state.cards['fd-1'] = {
    instanceId: 'fd-1',
    card: fdCard,
    ownerId: 'p1',
    controllerId: 'p1',
    zone: 'battlefield',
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
    automationTier: 'manual',
    grantedKeywords: [],
    faceDown: true,
  };
  state.zones.battlefield = [...state.zones.battlefield, 'fd-1'];

  const room: GameRoom = {
    id: 'room-pack-c',
    code: 'SPEC99',
    name: 'Friday Pod Hangout',
    hostUid: 'p1',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: 4,
    settings: state.settings,
    seats: [
      { seatIndex: 0, playerId: 'p1', uid: 'p1', displayName: 'Ben', isBot: false, ready: true, connected: true },
      { seatIndex: 1, playerId: 'p2', uid: 'p2', displayName: 'Alex', isBot: false, ready: true, connected: true },
    ],
    spectators: [
      { uid: 'local-maya', displayName: 'Maya', joinedAt: '2026-01-01T00:05:00.000Z' },
      { uid: 'local-sam', displayName: 'Sam', joinedAt: '2026-01-01T00:06:00.000Z' },
    ],
    allowSpectatorHandView: {},
    actionSequence: state.actionSequence,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:06:00.000Z',
  };

  return { room, state };
}

beforeEach(() => {
  localStore.clear();
  try {
    window.localStorage?.clear();
  } catch {
    // ignore
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Pack C — 1. Live Spectator Mode & Firestore Security Rules', () => {
  it('supports joinRoomAsSpectator, leaveRoomAsSpectator, and per-player allowSpectatorHandView opt-in (default false)', async () => {
    const room = await roomService.createRoom({
      host: HOST_USER,
      name: 'Spectator Room',
      maxPlayers: 4,
    });

    expect(room.allowSpectatorHandView?.['local-ben']).toBeFalsy();

    const watched = await roomService.joinRoomAsSpectator(room.id, SPECTATOR_USER);
    expect(watched.spectators).toHaveLength(1);
    expect(watched.spectators![0].uid).toBe(SPECTATOR_USER.uid);
    expect(watched.spectators![0].displayName).toBe('Maya');
    // Joining as spectator does not add a seat
    expect(watched.seats).toHaveLength(1);

    // Player explicitly enables hand visibility for spectators
    const shared = await roomService.setSpectatorHandVisibility(room.id, HOST_USER.uid, true);
    expect(shared.allowSpectatorHandView?.[HOST_USER.uid]).toBe(true);

    // Player disables hand visibility again
    const hidden = await roomService.setSpectatorHandVisibility(room.id, HOST_USER.uid, false);
    expect(hidden.allowSpectatorHandView?.[HOST_USER.uid]).toBe(false);

    // Leaving as spectator removes ONLY that spectator without closing the room
    await roomService.leaveRoomAsSpectator(room.id, SPECTATOR_USER.uid);
    const activeRooms = await roomService.listActiveRooms();
    const afterLeave = activeRooms.find((r) => r.id === room.id);
    expect(afterLeave).toBeDefined();
    expect(afterLeave!.spectators).toHaveLength(0);
  });

  it('shows "Watch (Spectate)" button on active rooms in LobbyView and enters as spectator', async () => {
    const created = await roomService.createRoom({
      host: HOST_USER,
      name: 'Live Pod Table',
      maxPlayers: 4,
    });

    const onRoomEntered = vi.fn();
    render(
      <LobbyView
        user={SPECTATOR_USER}
        decks={[SAMPLE_DECKS[0]]}
        activeRoom={null}
        onRoomEntered={onRoomEntered}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />,
    );

    const watchBtn = await screen.findByRole('button', { name: /Watch \(Spectate\)/i });
    expect(watchBtn).toBeInTheDocument();
    fireEvent.click(watchBtn);

    await waitFor(() => {
      expect(onRoomEntered).toHaveBeenCalledTimes(1);
    });
    const enteredRoom = onRoomEntered.mock.calls[0][0] as GameRoom;
    expect(enteredRoom.id).toBe(created.id);
    expect(enteredRoom.spectators?.some((s) => s.uid === SPECTATOR_USER.uid)).toBe(true);
  });

  it('renders read-only Spectator Banner, hides mutating controls, blocks actions, and respects hand privacy opt-in', () => {
    const { room, state } = buildPlayingFixture();
    const onDispatchAction = vi.fn<(action: GameAction) => void>();

    const { rerender } = render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost={false}
        isSpectator
        onDispatchAction={onDispatchAction}
        onExitGame={vi.fn()}
      />,
    );

    // Spectator banner with live viewer count
    const banner = screen.getByTestId('spectator-banner');
    expect(banner).toHaveTextContent(/Spectating/i);
    expect(banner).toHaveTextContent(/2 viewers/i);

    // Mutating controls are hidden for spectators
    expect(screen.queryByRole('button', { name: /To Combat|Pass Priority/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Assist/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Untap All/i })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Table chat/i)).not.toBeInTheDocument();

    // Pressing Space must NEVER dispatch actions in Spectator Mode
    fireEvent.keyDown(window, { key: ' ' });
    expect(onDispatchAction).not.toHaveBeenCalled();

    // Hand is hidden by default (allowSpectatorHandView not opted in)
    expect(screen.getByTestId('spectator-hidden-hand')).toBeInTheDocument();

    // Once p1 explicitly enables allowSpectatorHandView, spectator sees p1's hand read-only
    const optedInRoom: GameRoom = {
      ...room,
      allowSpectatorHandView: { p1: true },
    };
    rerender(
      <GameTableView
        room={optedInRoom}
        gameState={state}
        myPlayerId="p1"
        isHost={false}
        isSpectator
        onDispatchAction={onDispatchAction}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('spectator-hidden-hand')).not.toBeInTheDocument();
  });

  it('lets a seated player toggle "Let spectators see my hand" inside TableSettingsPopover (off by default)', () => {
    const { room, state } = buildPlayingFixture();
    const onToggleSpectatorHandView = vi.fn();

    render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        allowSpectatorHandView={false}
        onToggleSpectatorHandView={onToggleSpectatorHandView}
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    const checkbox = screen.getByLabelText(/Let spectators see my hand/i) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);

    fireEvent.click(checkbox);
    expect(onToggleSpectatorHandView).toHaveBeenCalledWith(true);
  });

  it('enforces strict isWhitelisted() and spectator privacy invariants in firestore.rules', () => {
    const rulesText = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');

    // Every new helper & collection strictly requires isWhitelisted()
    const replaysBlock = rulesText.match(/match \/replays\/\{replayId\}\s*\{[\s\S]*?\n\s*\}/);
    expect(replaysBlock).not.toBeNull();
    expect(replaysBlock![0]).toMatch(/allow read:\s*if isWhitelisted\(\);/);
    expect(replaysBlock![0]).toMatch(/allow create:\s*if isWhitelisted\(\)/);
    expect(replaysBlock![0]).toMatch(/request\.resource\.data\.savedByUid == request\.auth\.uid/);

    // Spectators can only add/remove their own entry, and players can only toggle their own hand visibility key
    expect(rulesText).toMatch(/function isOwnSpectatorUpdate\(\)/);
    expect(rulesText).toMatch(/function isOwnSpectatorHandToggle\(\)/);
    expect(rulesText).toMatch(/function isOwnPingUpdate\(\)/);
    expect(rulesText).toMatch(/function isSpectatorHandAllowed\(roomId, playerId\)/);
    expect(rulesText).toMatch(/allowSpectatorHandView/);

    // privateViews reads require isWhitelisted() and writes remain strictly host-only
    const privateViewsBlock = rulesText.match(/match \/privateViews\/\{playerId\}\s*\{[\s\S]*?\n\s*\}/);
    expect(privateViewsBlock).not.toBeNull();
    expect(privateViewsBlock![0]).toMatch(
      /allow get:\s*if isWhitelisted\(\)\s*&&\s*\(request\.auth\.uid == playerId \|\| isRoomHost\(roomId\) \|\| isSpectatorHandAllowed\(roomId, playerId\)\);/,
    );
    expect(privateViewsBlock![0]).toMatch(/allow list:\s*if false;/);
    expect(privateViewsBlock![0]).toMatch(/allow write:\s*if isWhitelisted\(\) && isRoomHost\(roomId\);/);
  });
});

describe('Pack C — 2. In-Deckbuilder Sample Hand & London Mulligan Tester', () => {
  it('opens SampleHandModal from DeckbuilderView, tests free 1st mulligan, bottom selection, and +1 Draw', () => {
    const testDeck: Deck = SAMPLE_DECKS[0];

    render(
      <DeckbuilderView
        user={HOST_USER}
        decks={[testDeck]}
        onSaveDeck={vi.fn(async (d) => d)}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Sample Hand/i }));
    const dialog = screen.getByRole('dialog', { name: /Sample Hand & Mulligan Tester/i });
    expect(dialog).toBeInTheDocument();

    // Opening 7 + Hypergeometric odds panel
    expect(within(dialog).getByText(/Hand: 7/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/Hypergeometric Land Curve Odds/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/≥ 2 Lands in Opening 7/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/≥ 3 Lands by Turn 3/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/≥ 4 Lands by Turn 4/i)).toBeInTheDocument();

    // 1st Mulligan is Free in Commander (still 7 cards, 0 to bottom)
    fireEvent.click(within(dialog).getByRole('button', { name: /Mulligan \(Free 1st\)/i }));
    expect(within(dialog).getByText(/Mulligans: 1/i)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Keep Hand$/i })).not.toBeDisabled();

    // 2nd Mulligan requires bottoming 1 card
    fireEvent.click(within(dialog).getByRole('button', { name: /Mulligan \(Bottom 1\)/i }));
    expect(within(dialog).getByText(/Mulligans: 2/i)).toBeInTheDocument();
    const keepBottomBtn = within(dialog).getByRole('button', { name: /Keep & Bottom 1/i });
    expect(keepBottomBtn).toBeDisabled();

    // Click first card to mark for bottoming -> enables Keep & Bottom 1
    fireEvent.click(within(dialog).getByTestId('sample-hand-card-0'));
    expect(keepBottomBtn).not.toBeDisabled();
    fireEvent.click(keepBottomBtn);

    // Kept 6 cards -> Draw Next Card brings hand to 7 (+1 Draw)
    expect(within(dialog).getByText(/Hand: 6/i)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /Draw Next Card/i }));
    expect(within(dialog).getByText(/Hand: 7/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/\+1 Draw/i)).toBeInTheDocument();
  });
});

describe('Pack C — 3. Saved Match Replays, Exportable Game Log & ReplayViewerModal', () => {
  it('saves, lists, caps at 20 replays in Local Dev Mode, and exports clean Markdown & Plain Text transcripts', async () => {
    const { room, state } = buildPlayingFixture();
    const finishedState: GameState = {
      ...state,
      status: 'finished',
      turnNumber: 4,
      winnerId: 'p1',
      completedAt: '2026-02-01T21:00:00.000Z',
      log: [
        { id: 'l1', turn: 1, phase: 'precombat_main', step: 'precombat_main', timestamp: '2026-02-01T20:01:00.000Z', category: 'cast', actorPlayerId: 'p1', message: 'Ben casts Sol Ring.' },
        { id: 'l2', turn: 2, phase: 'combat', step: 'combat_damage', timestamp: '2026-02-01T20:05:00.000Z', category: 'damage', actorPlayerId: 'p2', message: 'Alex deals 4 damage to Ben.' },
        { id: 'l3', turn: 4, phase: 'combat', step: 'combat_damage', timestamp: '2026-02-01T20:15:00.000Z', category: 'combat', actorPlayerId: 'p1', message: 'Ben wins the game!' },
      ],
    };

    const replay = buildMatchReplayFromGame({
      room,
      gameState: finishedState,
      savedByUid: HOST_USER.uid,
      savedByName: HOST_USER.displayName,
    });

    await replayService.saveReplay(replay);
    const loaded = await replayService.listReplays();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].winnerName).toBe('Ben');
    expect(loaded[0].totalTurns).toBe(4);

    // Export Markdown & Plain Text
    const md = exportReplayAsMarkdown(replay);
    expect(md).toContain('# Friday Pod Hangout (4 Turns)');
    expect(md).toContain('## Final Standings');
    expect(md).toContain('### Turn 1');
    expect(md).toContain('Ben casts Sol Ring.');

    const txt = exportReplayAsText(replay);
    expect(txt).toContain('=== BH-MTG COMMANDER MATCH REPLAY ===');
    expect(txt).toContain('[Turn 2]');
    expect(txt).toContain('Alex deals 4 damage to Ben.');

    // Bounded cap of 20 replays in Local Dev storage
    for (let i = 0; i < 24; i += 1) {
      await replayService.saveReplay({
        ...replay,
        id: `replay-cap-${i}`,
        title: `Match #${i}`,
        createdAt: `2027-02-${String(i + 1).padStart(2, '0')}T12:00:00.000Z`,
      });
    }
    const capped = await replayService.listReplays();
    expect(capped).toHaveLength(20);
    expect(capped[0].id).toBe('replay-cap-23');
    expect(capped.some((r) => r.id === 'replay-cap-0')).toBe(false);
  });

  it('scrubs turns and filters log entries interactively inside ReplayViewerModal and integrates with StatsView & VictoryOverlay', async () => {
    const sampleReplay: MatchReplay = {
      id: 'replay-ui-1',
      roomId: 'room-1',
      title: 'Epic 4-Player Commander Match',
      createdAt: '2026-02-14T20:45:00.000Z',
      savedByUid: HOST_USER.uid,
      savedByName: 'Ben',
      winnerName: 'Ben',
      totalTurns: 3,
      rulesMode: 'auto',
      players: [
        {
          playerId: 'p1',
          uid: 'local-ben',
          displayName: 'Ben',
          isBot: false,
          seatIndex: 0,
          commanders: ['Aurelia, the Warleader'],
          startingLife: 40,
          finalLife: 28,
          finalPoison: 0,
          commanderDamageTaken: {},
          isWinner: true,
          cardsCastCount: 6,
        },
        {
          playerId: 'p2',
          uid: 'local-alex',
          displayName: 'Alex',
          isBot: false,
          seatIndex: 1,
          commanders: ['Aesi, Tyrant of Gyre Strait'],
          startingLife: 40,
          finalLife: 0,
          finalPoison: 0,
          commanderDamageTaken: { 'Aurelia, the Warleader': 21 },
          isWinner: false,
          eliminatedReason: 'commander_damage',
          cardsCastCount: 4,
        },
      ],
      turnCheckpoints: [
        {
          turn: 1,
          activePlayerId: 'p1',
          activePlayerName: 'Ben',
          step: 'precombat_main',
          timestamp: '2026-02-14T20:01:00.000Z',
          logIndex: 0,
          playerSnapshots: [
            { playerId: 'p1', displayName: 'Ben', life: 40, poison: 0, commanderDamageTotal: 0, commanderDamageBySource: {}, eliminated: false, handCount: 7, battlefieldCount: 1, graveyardCount: 0 },
            { playerId: 'p2', displayName: 'Alex', life: 40, poison: 0, commanderDamageTotal: 0, commanderDamageBySource: {}, eliminated: false, handCount: 7, battlefieldCount: 0, graveyardCount: 0 },
          ],
        },
        {
          turn: 3,
          activePlayerId: 'p1',
          activePlayerName: 'Ben',
          step: 'combat_damage',
          timestamp: '2026-02-14T20:40:00.000Z',
          logIndex: 1,
          playerSnapshots: [
            { playerId: 'p1', displayName: 'Ben', life: 28, poison: 0, commanderDamageTotal: 0, commanderDamageBySource: {}, eliminated: false, handCount: 3, battlefieldCount: 6, graveyardCount: 2 },
            { playerId: 'p2', displayName: 'Alex', life: 0, poison: 0, commanderDamageTotal: 21, commanderDamageBySource: { 'Aurelia, the Warleader': 21 }, eliminated: true, handCount: 4, battlefieldCount: 5, graveyardCount: 3 },
          ],
        },
      ],
      logEntries: [
        { id: 'e1', turn: 1, phase: 'precombat_main', step: 'precombat_main', timestamp: '2026-02-14T20:01:00.000Z', category: 'cast', actorPlayerId: 'p1', message: 'Ben casts Sol Ring.' },
        { id: 'e2', turn: 3, phase: 'combat', step: 'combat_damage', timestamp: '2026-02-14T20:40:00.000Z', category: 'damage', actorPlayerId: 'p1', message: 'Aurelia deals lethal commander damage to Alex.' },
      ],
      actionHistory: [],
    };

    // 1. Standalone ReplayViewerModal scrubbing
    const { unmount } = render(<ReplayViewerModal replay={sampleReplay} onClose={vi.fn()} />);
    expect(screen.getByTestId('replay-current-turn')).toHaveTextContent('Turn 1 / 3');
    expect(screen.getByText('Ben casts Sol Ring.')).toBeInTheDocument();
    expect(screen.queryByText(/Aurelia deals lethal commander damage/i)).not.toBeInTheDocument();

    // Advance to Turn 3 checkpoint
    fireEvent.click(screen.getByRole('button', { name: /Next turn/i }));
    expect(screen.getByTestId('replay-current-turn')).toHaveTextContent('Turn 3 / 3');
    expect(screen.getByText(/Aurelia deals lethal commander damage/i)).toBeInTheDocument();
    expect(screen.getByTestId('replay-player-snap-p2')).toHaveTextContent('21');
    unmount();

    // 2. StatsView lists saved replay & opens ReplayViewerModal
    await replayService.saveReplay(sampleReplay);
    const mockStats: PodStatsSummary = {
      totalMatches: 1,
      totalTurnsPlayed: 3,
      averageMatchTurns: 3,
      averageMatchDurationSeconds: 600,
      players: [],
      commanders: [],
      mostPlayedCards: [],
      mostCastCards: [],
      recentMatches: [],
    };
    vi.spyOn(statsService, 'getPodStats').mockResolvedValue(mockStats);

    render(<StatsView />);
    await waitFor(() => {
      expect(screen.getByText(/Saved Match Replays \(1\)/i)).toBeInTheDocument();
      expect(screen.getByText('Epic 4-Player Commander Match')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Watch Replay/i }));
    expect(screen.getByRole('dialog', { name: /Match Replay: Epic 4-Player Commander Match/i })).toBeInTheDocument();
  });

  it('offers Save Replay and Export Game Log inside post-game VictoryOverlay in GameTableView', async () => {
    const { room, state } = buildPlayingFixture();
    const finishedState: GameState = {
      ...state,
      status: 'finished',
      winnerId: 'p1',
      turnNumber: 5,
    };

    render(
      <GameTableView
        room={room}
        gameState={finishedState}
        myPlayerId="p1"
        isHost
        savedByUid={HOST_USER.uid}
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const saveBtn = screen.getByRole('button', { name: /Save Replay/i });
    expect(saveBtn).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Game Log/i })).toBeInTheDocument();

    fireEvent.click(saveBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Replay Saved/i })).toBeInTheDocument();
    });
    const stored = await replayService.listReplays();
    expect(stored).toHaveLength(1);
  });
});

describe('Pack C — 4. Table Cosmetics (Card Sleeves & Playmat Tint) & Quick Table Pings', () => {
  it('updates Card Sleeves and Playmat Tint from TableSettingsPopover and applies them to tabletop & card backs', () => {
    const { room, state } = buildPlayingFixture();

    const { container } = render(
      <GameTableView
        room={room}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const root = container.querySelector('.mtg-table-canvas') as HTMLElement;
    expect(root).toHaveAttribute('data-card-sleeve', 'classic');
    expect(root).toHaveAttribute('data-playmat-tint-pref', 'default');
    // Face-down permanent + Library pile + Opponent hidden hand cards all use pure CSS .mtg-card-back
    expect(container.querySelectorAll('.mtg-card-back').length).toBeGreaterThanOrEqual(2);

    // Open Settings and choose Arcane sleeve + Velvet playmat tint
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Arcane$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Velvet$/i }));

    expect(root).toHaveAttribute('data-card-sleeve', 'arcane');
    expect(root).toHaveAttribute('data-playmat-tint-pref', 'velvet');
  });

  it('sends throttled Quick Table Pings and renders auto-fading speech bubbles on sender and opponent seats', () => {
    const { room, state } = buildPlayingFixture();
    const onSendTablePing = vi.fn();

    // Include an incoming ping from opponent p2 synced via room.recentPings
    const roomWithOppPing: GameRoom = {
      ...room,
      recentPings: [
        {
          id: 'ping-opp-1',
          senderUid: 'p2',
          senderPlayerId: 'p2',
          senderName: 'Alex',
          pingId: 'nice',
          message: 'Nice!',
          createdAt: new Date().toISOString(),
        },
      ],
    };

    render(
      <GameTableView
        room={roomWithOppPing}
        gameState={state}
        myPlayerId="p1"
        isHost
        onSendTablePing={onSendTablePing}
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Opponent ping bubble renders above opponent seat
    expect(screen.getByTestId('seat-ping-bubble-p2')).toHaveTextContent('Nice!');

    // Open Quick Table Pings picker and send "Hold on, in response!"
    const pingBtn = screen.getByRole('button', { name: /Quick Table Pings/i });
    fireEvent.click(pingBtn);
    fireEvent.click(screen.getByRole('menuitem', { name: /Hold on, in response!/i }));

    expect(onSendTablePing).toHaveBeenCalledTimes(1);
    expect(onSendTablePing).toHaveBeenCalledWith('in_response', 'Hold on, in response!');

    // Own seat displays the speech bubble & ping button enters 2s cooldown
    expect(screen.getByTestId('seat-ping-bubble-p1')).toHaveTextContent('Hold on, in response!');
    expect(pingBtn).toBeDisabled();
  });

  it('persists room pings via roomService.sendTablePing in Local Dev Mode', async () => {
    await authService.signInLocalDev('ben@pod.local');
    const room = await roomService.createRoom({
      host: HOST_USER,
      name: 'Ping Sync Room',
      maxPlayers: 4,
    });
    const ping = await roomService.sendTablePing(
      room.id,
      { uid: HOST_USER.uid, playerId: HOST_USER.uid, displayName: HOST_USER.displayName },
      'thinking',
      'Thinking…',
    );
    expect(ping.message).toBe('Thinking…');

    let latestPings: GameRoom['recentPings'];
    const unsub = roomService.subscribeRoom(room.id, (r) => {
      latestPings = r?.recentPings;
    });
    unsub();
    expect(latestPings).toHaveLength(1);
    expect(latestPings![0].pingId).toBe('thinking');
  });
});
