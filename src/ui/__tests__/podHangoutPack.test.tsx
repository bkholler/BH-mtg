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
  buildReplayFilename,
  enforceReplayPayloadBudget,
  exportReplayAsMarkdown,
  exportReplayAsText,
  replayService,
  roomService,
  statsService,
  summarizeActionForReplay,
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

describe('Pack C — Round 1 Review Regression Coverage (Security, Replay, Cosmetics & Mobile)', () => {
  it('blocks seated players from spectating, enforces 24-spectator cap without evicting, strips spectator when taking a seat, and preserves concurrent room updates on host publish', async () => {
    const room = await roomService.createRoom({
      host: HOST_USER,
      name: 'Concurrency & Cap Room',
      maxPlayers: 4,
    });
    expect(room.seatUids).toEqual([HOST_USER.uid]);

    // Seated player cannot join as spectator
    await expect(roomService.joinRoomAsSpectator(room.id, HOST_USER)).rejects.toThrow(
      /already seated/i,
    );

    // Spectator joining a lobby seat is automatically stripped from spectators
    await roomService.joinRoomAsSpectator(room.id, SPECTATOR_USER);
    const joinedAsPlayer = await roomService.joinRoomByCode(room.code, SPECTATOR_USER);
    expect(joinedAsPlayer.spectators?.some((s) => s.uid === SPECTATOR_USER.uid)).toBe(false);
    expect(joinedAsPlayer.seatUids).toContain(SPECTATOR_USER.uid);

    // Fill 24 spectators, then verify 25th is rejected without evicting spectator #0
    for (let i = 0; i < 24; i += 1) {
      await roomService.joinRoomAsSpectator(room.id, {
        ...SPECTATOR_USER,
        uid: `spec-${i}`,
        email: `spec-${i}@pod.local`,
        displayName: `Spec ${i}`,
      });
    }
    await expect(
      roomService.joinRoomAsSpectator(room.id, {
        ...SPECTATOR_USER,
        uid: 'spec-overflow',
        email: 'overflow@pod.local',
        displayName: 'Overflow',
      }),
    ).rejects.toThrow(/maximum of 24 spectators/i);

    let afterCapRoom: GameRoom | null = null;
    const unsub1 = roomService.subscribeRoom(room.id, (r) => {
      afterCapRoom = r;
    });
    unsub1();
    expect(afterCapRoom!.spectators).toHaveLength(24);
    expect(afterCapRoom!.spectators![0].uid).toBe('spec-0');

    // Host publishHostGameState must NOT clobber allowSpectatorHandView / spectators / recentPings
    await roomService.setSpectatorHandVisibility(room.id, HOST_USER.uid, true);
    await roomService.sendTablePing(
      room.id,
      { uid: HOST_USER.uid, playerId: HOST_USER.uid, displayName: HOST_USER.displayName },
      'nice',
      'Nice!',
    );
    const fullState = createGame({
      roomId: room.id,
      players: [
        { id: HOST_USER.uid, uid: HOST_USER.uid, name: HOST_USER.displayName, deck: SAMPLE_DECKS[0] },
        { id: SPECTATOR_USER.uid, uid: SPECTATOR_USER.uid, name: SPECTATOR_USER.displayName, deck: SAMPLE_DECKS[1] },
      ],
      rngSeed: 555,
    });
    await roomService.publishHostGameState(room.id, fullState);

    let afterPublish: GameRoom | null = null;
    const unsub2 = roomService.subscribeRoom(room.id, (r) => {
      afterPublish = r;
    });
    unsub2();
    expect(afterPublish!.allowSpectatorHandView?.[HOST_USER.uid]).toBe(true);
    expect(afterPublish!.spectators).toHaveLength(24);
    expect(afterPublish!.recentPings).toHaveLength(1);
  });

  it('hides Watch (Spectate) and shows Rejoin in LobbyView when the signed-in user is already seated in a playing room', async () => {
    const created = await roomService.createRoom({
      host: HOST_USER,
      name: 'My Running Pod',
      maxPlayers: 4,
    });
    const fullState = createGame({
      roomId: created.id,
      players: [{ id: HOST_USER.uid, uid: HOST_USER.uid, name: HOST_USER.displayName, deck: SAMPLE_DECKS[0] }],
      rngSeed: 12,
    });
    await roomService.startRoomGame(created.id, fullState);

    render(
      <LobbyView
        user={HOST_USER}
        decks={[SAMPLE_DECKS[0]]}
        activeRoom={null}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />,
    );

    expect(await screen.findByRole('button', { name: /^Rejoin$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Watch \(Spectate\)/i })).not.toBeInTheDocument();
  });

  it('enforces complete client-side Spectator isolation across RightSidebar, ZoneViewerModal, Battlefield/Combat, QuadLayout, and VictoryOverlay', () => {
    const { room, state } = buildPlayingFixture();
    const combatManualState: GameState = {
      ...state,
      step: 'declare_attackers',
      phase: 'combat',
      settings: { ...state.settings, rulesMode: 'full_manual' },
      stack: [
        {
          id: 'stk-manual-1',
          kind: 'spell',
          sourceInstanceId: 'fd-1',
          controllerId: 'p1',
          cardName: 'Chaos Warp',
          targets: [],
          automationTier: 'manual',
          createdAtTurn: 1,
        },
      ],
    };

    const { container, rerender } = render(
      <GameTableView
        room={room}
        gameState={combatManualState}
        myPlayerId="p1"
        isHost={false}
        isSpectator
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // RightSidebar must hide Resolve with Tabletop Assist, Copy, and Done for spectators
    expect(screen.queryByRole('button', { name: /Resolve with Tabletop Assist/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Done$/i })).not.toBeInTheDocument();

    // Combat declare-attackers controls must NOT render for spectators
    expect(screen.queryByRole('button', { name: /Confirm Attackers|No Attacks/i })).not.toBeInTheDocument();

    // Battlefield permanents must NOT be draggable for spectators
    const draggableCards = container.querySelectorAll('[data-card-style][draggable="true"]');
    expect(draggableCards).toHaveLength(0);

    // Open ZoneViewerModal on Library -> Draw 1, Peek Top 3, Shuffle, Search Full Library must be hidden
    fireEvent.click(screen.getByTitle(/Inspect or search Library/i));
    expect(screen.queryByRole('button', { name: /Draw 1/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Peek Top 3/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Shuffle/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Search Full Library/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Close Library/i }));

    // Switch to finished game -> VictoryOverlay must NOT show "Victory!" or "(You)" to a spectator
    const finishedState: GameState = {
      ...combatManualState,
      status: 'finished',
      winnerId: 'p1',
      turnNumber: 6,
    };
    rerender(
      <GameTableView
        room={room}
        gameState={finishedState}
        myPlayerId="p1"
        isHost={false}
        isSpectator
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.getByText('Ben Wins!')).toBeInTheDocument();
    expect(screen.queryByText('Victory!')).not.toBeInTheDocument();
    expect(screen.queryByText('(You)')).not.toBeInTheDocument();
  });

  it('redacts hidden/face-down cards in summarizeActionForReplay, bounds oversized replays under 650KB, and sanitizes filenames & Markdown', () => {
    const { room, state } = buildPlayingFixture();
    const secretCardId = state.zones.hands['p1'][0];
    const secretName = state.cards[secretCardId].card.name;

    // Hidden hand -> library move must NOT leak the card name
    const hiddenMoveSummary = summarizeActionForReplay(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: secretCardId,
      toZone: 'library',
      position: 'top',
    });
    expect(hiddenMoveSummary).not.toContain(secretName);
    expect(hiddenMoveSummary).toContain('a hidden card');

    // Face-down battlefield placement must NOT leak the card name
    const faceDownMoveSummary = summarizeActionForReplay(state, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: secretCardId,
      toZone: 'battlefield',
      faceDown: true,
    });
    expect(faceDownMoveSummary).not.toContain(secretName);
    expect(faceDownMoveSummary).toContain('a hidden card');

    // Payload budget: 1+ MB synthetic replay is cleanly trimmed to <= 650,000 bytes
    const baseReplay = buildMatchReplayFromGame({
      room: { ...room, name: 'Table | With\nNewline' },
      gameState: {
        ...state,
        status: 'finished',
        turnNumber: 120,
        winnerId: 'p1',
      },
      savedByUid: HOST_USER.uid,
    });
    const hugeReplay: MatchReplay = {
      ...baseReplay,
      createdAt: '../../evil\n2026-03-10T10:00:00Z',
      logEntries: Array.from({ length: 1500 }, (_, i) => ({
        id: `big-${i}`,
        turn: (i % 120) + 1,
        phase: 'precombat_main' as const,
        step: 'precombat_main' as const,
        timestamp: '2026-03-10T10:00:00.000Z',
        category: 'cast' as const,
        message: `Entry ${i} | with pipe\nand break ` + 'X'.repeat(800),
      })),
    };
    const bounded = enforceReplayPayloadBudget(hugeReplay);
    expect(JSON.stringify(bounded).length).toBeLessThanOrEqual(650_000);
    expect(bounded.turnCheckpoints.length).toBeLessThanOrEqual(100);

    // Filename & Markdown sanitization
    const filename = buildReplayFilename(hugeReplay, 'md');
    expect(filename).not.toContain('..');
    expect(filename).not.toContain('/');
    expect(filename).toMatch(/^[a-z0-9-]+\.md$/);

    const md = exportReplayAsMarkdown({
      ...baseReplay,
      players: baseReplay.players.map((p) => ({
        ...p,
        displayName: 'Alex | Breaker\nRow',
      })),
      logEntries: [
        {
          id: 'pipe-1',
          turn: 1,
          phase: 'precombat_main',
          step: 'precombat_main',
          timestamp: '2026-03-10T10:00:00.000Z',
          category: 'chat',
          message: 'Line 1\nLine 2 | pipe',
        },
      ],
    });
    expect(md).toContain('# Table | With Newline (120 Turns)');
    expect(md).toContain('Alex \\| Breaker Row');
    expect(md).toContain('Line 1 Line 2 | pipe');
    expect(md).not.toContain('Line 1\nLine 2');
  });

  it('skips mulligan Turn 0 checkpoints and prunes stale future checkpoints on Undo rollback in GameTableView', async () => {
    const { room, state } = buildPlayingFixture();
    const mulliganState: GameState = {
      ...state,
      status: 'mulligan',
      turnNumber: 0,
      actionSequence: 1,
      players: state.players.map((p) => ({ ...p, life: 40, hasKeptHand: false })),
    };

    const { rerender } = render(
      <GameTableView
        room={room}
        gameState={mulliganState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Advance to Turn 1 (life 38), then Turn 3 (life 30), then Undo back to Turn 1 (actionSequence drops)
    const turn1State: GameState = {
      ...state,
      status: 'playing',
      turnNumber: 1,
      actionSequence: 3,
      players: state.players.map((p, idx) => (idx === 0 ? { ...p, life: 38 } : p)),
    };
    rerender(
      <GameTableView
        room={room}
        gameState={turn1State}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const turn3State: GameState = {
      ...turn1State,
      turnNumber: 3,
      actionSequence: 9,
      players: state.players.map((p, idx) => (idx === 0 ? { ...p, life: 30 } : p)),
    };
    rerender(
      <GameTableView
        room={room}
        gameState={turn3State}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Undo rollback to Turn 1, then finish on Turn 2 -> no ghost Turn 3 checkpoint or Turn 0 checkpoint remains
    const undoneTurn1: GameState = {
      ...turn1State,
      turnNumber: 1,
      actionSequence: 4,
      players: state.players.map((p, idx) => (idx === 0 ? { ...p, life: 39 } : p)),
    };
    rerender(
      <GameTableView
        room={room}
        gameState={undoneTurn1}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    const finishedTurn2: GameState = {
      ...undoneTurn1,
      status: 'finished',
      winnerId: 'p1',
      turnNumber: 2,
      actionSequence: 6,
    };
    rerender(
      <GameTableView
        room={room}
        gameState={finishedTurn2}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Save Replay/i }));
    await waitFor(async () => {
      const saved = await replayService.listReplays();
      expect(saved).toHaveLength(1);
      expect(saved[0].turnCheckpoints.map((c) => c.turn)).toEqual([1, 2]);
      expect(saved[0].turnCheckpoints[0].playerSnapshots[0].life).toBe(39);
    });
  });

  it('shows inline error in VictoryOverlay on save failure, disables Save Replay in sandboxMode, and gates Delete Replay by owner in Firebase StatsView', async () => {
    const { room, state } = buildPlayingFixture();
    const finishedState: GameState = {
      ...state,
      status: 'finished',
      winnerId: 'p1',
      turnNumber: 4,
    };

    // Sandbox mode omits Save Replay button
    const { unmount } = render(
      <GameTableView
        room={room}
        gameState={finishedState}
        myPlayerId="p1"
        isHost
        sandboxMode
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: /Save Replay/i })).not.toBeInTheDocument();
    unmount();

    // Non-sandbox shows clear error alert if saveReplay rejects
    vi.spyOn(replayService, 'saveReplay').mockRejectedValueOnce(new Error('Storage quota exceeded'));
    render(
      <GameTableView
        room={room}
        gameState={finishedState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Save Replay/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Storage quota exceeded/i);
    });
    cleanup();

    // StatsView in Firebase mode hides Delete button for replays saved by another user
    const otherReplay = buildMatchReplayFromGame({
      room,
      gameState: finishedState,
      savedByUid: 'other-user-uid',
      savedByName: 'Alex',
    });
    vi.spyOn(replayService, 'listReplays').mockResolvedValueOnce([otherReplay]);
    vi.spyOn(statsService, 'getPodStats').mockResolvedValueOnce({
      totalMatches: 0,
      totalTurnsPlayed: 0,
      averageMatchTurns: 0,
      averageMatchDurationSeconds: 0,
      players: [],
      commanders: [],
      mostPlayedCards: [],
      mostCastCards: [],
      recentMatches: [],
    });

    render(<StatsView user={HOST_USER} mode="firebase" />);
    await waitFor(() => {
      expect(screen.getByText(otherReplay.title)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Delete replay/i })).not.toBeInTheDocument();
  });

  it('orders CSS sleeve swatch overrides after ancestor rules, preserves library pile shadow, and ignores future-dated table pings', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/ui/game/tabletop.css'), 'utf8');
    const lastAncestorIdx = css.lastIndexOf(":where([data-card-sleeve='crimson']) .mtg-card-back");
    const firstSelfIdx = css.indexOf(".mtg-card-back[data-card-sleeve='classic']");
    expect(lastAncestorIdx).toBeGreaterThan(-1);
    expect(firstSelfIdx).toBeGreaterThan(lastAncestorIdx);
    expect(css).toContain('.mtg-library-pile.mtg-card-back');

    // Future-dated ping (+5 min) must be ignored by GameTableView
    const { room, state } = buildPlayingFixture();
    const roomWithFuturePing: GameRoom = {
      ...room,
      recentPings: [
        {
          id: 'ping-future',
          senderUid: 'p2',
          senderPlayerId: 'p2',
          senderName: 'Alex',
          pingId: 'nice',
          message: 'Future Spoof!',
          createdAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        },
        {
          id: 'ping-valid',
          senderUid: 'p1',
          senderPlayerId: 'p1',
          senderName: 'Ben',
          pingId: 'thinking',
          message: 'Thinking…',
          createdAt: new Date().toISOString(),
        },
      ],
    };

    render(
      <GameTableView
        room={roomWithFuturePing}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('seat-ping-bubble-p2')).not.toBeInTheDocument();
    const validBubble = screen.getByTestId('seat-ping-bubble-p1');
    expect(validBubble).toHaveTextContent('Thinking…');
    // Anchored inside seat bounds (`top-1`, never negative `-top-2.5` that clips inside overflow-hidden)
    expect(validBubble.className).toContain('top-1');
    expect(validBubble.className).not.toContain('-top-2.5');
  });

  it('strictly disables Pack B modals, SET_PLAYER_PREFERENCES, Yield controls/hotkeys, Phase Rail skip/stops, Stack Resolve All/Always Yield, and compact commander drag when isSpectator is true', () => {
    const { room, state } = buildPlayingFixture();
    const onDispatchAction = vi.fn<(action: GameAction) => void>();

    const spectatorStressState: GameState = {
      ...state,
      step: 'upkeep',
      phase: 'beginning',
      stack: [
        {
          id: 'stk-trig-1',
          kind: 'triggered_ability',
          sourceInstanceId: 'fd-1',
          controllerId: 'p1',
          cardName: 'Rhystic Study',
          abilityText: 'Whenever an opponent casts a spell, you may draw a card.',
          targets: [],
          automationTier: 'scripted',
          createdAtTurn: 1,
        },
      ],
      pendingTriggerOrder: {
        id: 'pto-1',
        controllerId: 'p1',
        items: [
          {
            id: 'tr-1',
            kind: 'triggered_ability',
            sourceInstanceId: 'fd-1',
            controllerId: 'p1',
            cardName: 'Trigger A',
            abilityText: 'Draw a card.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 1,
          },
          {
            id: 'tr-2',
            kind: 'triggered_ability',
            sourceInstanceId: 'fd-1',
            controllerId: 'p1',
            cardName: 'Trigger B',
            abilityText: 'Gain 1 life.',
            targets: [],
            automationTier: 'scripted',
            createdAtTurn: 1,
          },
        ],
      },
      pendingDamageAssignment: {
        id: 'pda-1',
        playerId: 'p1',
        isFirstStrikeStep: false,
        attackers: [
          {
            attackerId: 'fd-1',
            cardName: 'Big Trample Beast',
            power: 5,
            toughness: 5,
            hasTrample: true,
            hasDeathtouch: false,
            hasFirstStrike: false,
            hasDoubleStrike: false,
            hasLifelink: false,
            defendingPlayerId: 'p2',
            defendingPlayerName: 'Alex',
            blockers: [
              { blockerId: 'b1', cardName: 'Bear A', power: 2, toughness: 2, damageMarked: 0, remainingToughness: 2, lethalNeeded: 2, keywords: [] },
              { blockerId: 'b2', cardName: 'Bear B', power: 2, toughness: 2, damageMarked: 0, remainingToughness: 2, lethalNeeded: 2, keywords: [] },
            ],
            defaultAssignment: {
              attackerId: 'fd-1',
              blockerOrder: ['b1', 'b2'],
              blockerDamage: { b1: 2, b2: 2 },
              trampleOverflow: 1,
            },
          },
        ],
      },
    };

    render(
      <GameTableView
        room={room}
        gameState={spectatorStressState}
        myPlayerId="p1"
        isHost={false}
        isSpectator
        enableBaselineAutoPass
        onDispatchAction={onDispatchAction}
        onExitGame={vi.fn()}
      />,
    );

    // Pack B modals must NOT render for spectators
    expect(screen.queryByRole('dialog', { name: /Order Simultaneous Triggers/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /Assign Combat Damage/i })).not.toBeInTheDocument();

    // Yield menu, Stack Resolve All, and Trigger Always Yield must be hidden for spectators
    expect(screen.queryByTestId('yield-menu-trigger')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stack-resolve-all-btn')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Always Yield/i })).not.toBeInTheDocument();

    // Auto-mode Phase Rail pills must be non-interactive (disabled) for spectators
    const main2Pill = document.querySelector('[data-phase-pill="main2"]') as HTMLButtonElement | null;
    expect(main2Pill).not.toBeNull();
    expect(main2Pill!.disabled).toBe(true);
    fireEvent.contextMenu(main2Pill!);
    expect(main2Pill).toHaveAttribute('data-phase-stop', 'false');

    // F4, F6, Shift+Enter hotkeys must NOT activate yield mode or dispatch actions for spectators
    fireEvent.keyDown(window, { key: 'F4' });
    fireEvent.keyDown(window, { key: 'F6' });
    fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });
    expect(screen.queryByTestId('active-yield-pill')).not.toBeInTheDocument();

    // Settings toggles & Reset Defaults must NOT dispatch SET_PLAYER_PREFERENCES for spectators
    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));
    fireEvent.click(screen.getByRole('button', { name: /Manual Order/i }));
    fireEvent.click(screen.getByRole('button', { name: /Manual Split/i }));
    fireEvent.click(screen.getByRole('button', { name: /Reset Defaults/i }));

    expect(onDispatchAction).not.toHaveBeenCalled();
  });
});
