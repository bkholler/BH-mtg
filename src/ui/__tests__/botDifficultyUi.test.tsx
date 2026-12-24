import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BotDifficulty, CardData, Deck, GameRoom, GameState, PlayerState, UserProfile } from '@/types';
import { createGame, DEFAULT_GAME_SETTINGS } from '@/engine';
import { authService, roomService } from '@/services';
import { App } from '@/App';
import { LobbyView } from '@/ui/lobby/LobbyView';
import { SandboxView, type SandboxLaunchConfig } from '@/ui/sandbox/SandboxView';
import { OpponentsStrip } from '@/ui/game/OpponentsStrip';
import { OpponentBoardModal } from '@/ui/game/OpponentBoardModal';

const TEST_USER: UserProfile = {
  uid: 'local-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const AURELIA: CardData = {
  id: 'aurelia-ui',
  oracleId: 'aurelia-oracle-ui',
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
  legalities: { commander: 'legal' },
  set: 'gtc',
  collectorNumber: '143',
  layout: 'normal',
  canBeCommander: true,
};

const PLAINS: CardData = {
  id: 'plains-ui',
  oracleId: 'plains-oracle-ui',
  name: 'Plains',
  manaCost: '',
  cmc: 0,
  typeLine: 'Basic Land — Plains',
  oracleText: '({T}: Add {W}.)',
  colors: [],
  colorIdentity: ['W'],
  keywords: [],
  legalities: { commander: 'legal' },
  set: 'fdn',
  collectorNumber: '272',
  layout: 'normal',
  producedMana: ['W'],
};

const TEST_DECK: Deck = {
  id: 'deck-ui-aurelia',
  name: 'Boros Angels',
  ownerUid: TEST_USER.uid,
  ownerName: TEST_USER.displayName,
  format: 'commander',
  commanders: [
    {
      cardName: AURELIA.name,
      scryfallId: AURELIA.id,
      quantity: 1,
      categories: ['Commander'],
      isCommander: true,
      card: AURELIA,
    },
  ],
  cards: [
    {
      cardName: PLAINS.name,
      scryfallId: PLAINS.id,
      quantity: 35,
      categories: ['Lands'],
      card: PLAINS,
    },
  ],
  customCategories: ['Lands'],
  colorIdentity: ['R', 'W'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(async () => {
  if (typeof window.localStorage?.clear === 'function') {
    window.localStorage.clear();
  }
  await authService.signOutUser();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AI Bot Difficulty Tiers UI & Room Service Threading', () => {
  it('LobbyView Quick Launch selects Casual/Standard/Competitive and threads botDifficulty into onQuickBotPod', async () => {
    const onQuickBots = vi.fn(async () => undefined);

    render(
      <LobbyView
        user={TEST_USER}
        decks={[TEST_DECK]}
        activeRoom={null}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={onQuickBots}
      />
    );

    const diffGroup = screen.getByRole('group', { name: /Quick launch bot difficulty/i });
    expect(within(diffGroup).getByRole('button', { name: 'Standard' })).toHaveAttribute('aria-pressed', 'true');

    // Switch to Competitive and launch
    fireEvent.click(within(diffGroup).getByRole('button', { name: 'Competitive' }));
    expect(within(diffGroup).getByRole('button', { name: 'Competitive' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: /Play vs 3 Bots/i }));
    await waitFor(() => {
      expect(onQuickBots).toHaveBeenCalledWith(TEST_DECK, 'auto', 'competitive');
    });

    // Switch to Casual and launch
    fireEvent.click(within(diffGroup).getByRole('button', { name: 'Casual' }));
    fireEvent.click(screen.getByRole('button', { name: /Play vs 3 Bots/i }));
    await waitFor(() => {
      expect(onQuickBots).toHaveBeenCalledWith(TEST_DECK, 'auto', 'casual');
    });
  });

  it('LobbyView Waiting Room adds mixed-difficulty AI bots via roomService.addBotToRoom and renders Casual/Standard/Sharp chips', async () => {
    const room = await roomService.createRoom({
      host: TEST_USER,
      name: 'Mixed Difficulty Pod',
      maxPlayers: 4,
    });
    await roomService.updateSeatDeck(room.id, room.seats[0].playerId, TEST_DECK);
    await roomService.addBotToRoom(room.id, 'Relaxed Bot', TEST_DECK, 'casual');
    await roomService.addBotToRoom(room.id, 'Sharp Bot', TEST_DECK, 'competitive');

    const activeRooms = await roomService.listActiveRooms();
    const populatedRoom = activeRooms.find((r) => r.id === room.id)!;
    expect(populatedRoom.seats).toHaveLength(3);
    expect(populatedRoom.seats[1].botDifficulty).toBe('casual');
    expect(populatedRoom.seats[2].botDifficulty).toBe('competitive');

    // Verify threading into createGame -> PlayerState.botDifficulty
    const gameState = createGame({
      roomId: populatedRoom.id,
      players: populatedRoom.seats.map((s) => ({
        id: s.playerId,
        uid: s.uid ?? s.playerId,
        name: s.displayName,
        isBot: s.isBot,
        botDifficulty: s.botDifficulty,
        deck: TEST_DECK,
      })),
    });
    expect(gameState.players[1].botDifficulty).toBe('casual');
    expect(gameState.players[2].botDifficulty).toBe('competitive');

    const addBotSpy = vi.spyOn(roomService, 'addBotToRoom');
    render(
      <LobbyView
        user={TEST_USER}
        decks={[TEST_DECK]}
        activeRoom={populatedRoom}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    // Seat rows display difficulty chips: Casual & Sharp (with shrink-0 whitespace-nowrap polish)
    const casualChip = screen.getByTestId(`bot-difficulty-chip-${populatedRoom.seats[1].playerId}`);
    const sharpChip = screen.getByTestId(`bot-difficulty-chip-${populatedRoom.seats[2].playerId}`);
    expect(casualChip).toHaveTextContent('Casual');
    expect(casualChip.className).toContain('shrink-0');
    expect(casualChip.className).toContain('whitespace-nowrap');
    expect(sharpChip).toHaveTextContent('Sharp');
    expect(sharpChip.className).toContain('shrink-0');
    expect(sharpChip.className).toContain('whitespace-nowrap');

    // Selecting Competitive in Waiting Room dropdown passes 'competitive' to addBotToRoom
    const diffSelect = screen.getByLabelText('Bot difficulty selection');
    fireEvent.change(diffSelect, { target: { value: 'competitive' satisfies BotDifficulty } });
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Bot/i }));

    await waitFor(() => {
      expect(addBotSpy).toHaveBeenCalledWith(populatedRoom.id, 'AI Bot 3', TEST_DECK, 'competitive');
    });
  });

  it('SandboxView selects Bot Difficulty and threads it cleanly into SandboxLaunchConfig', () => {
    const onLaunch = vi.fn<(config: SandboxLaunchConfig) => void>();

    render(<SandboxView user={TEST_USER} decks={[TEST_DECK]} onLaunchSandbox={onLaunch} />);

    const diffGroup = screen.getByRole('group', { name: /Sandbox bot difficulty/i });
    fireEvent.click(within(diffGroup).getByRole('button', { name: 'Competitive' }));
    fireEvent.click(screen.getByRole('button', { name: /2P Sandbox vs AI Bot/i }));

    expect(onLaunch).toHaveBeenCalledWith(
      expect.objectContaining({
        seatCount: 2,
        seatIsBot: [false, true],
        botDifficulty: 'competitive',
      })
    );

    // Custom sandbox with AI opponents toggled on
    fireEvent.click(screen.getByLabelText(/Opponents controlled by AI/i));
    const customSelect = screen.getByLabelText('Custom sandbox bot difficulty');
    fireEvent.change(customSelect, { target: { value: 'casual' } });
    fireEvent.click(screen.getByRole('button', { name: /Launch Custom Sandbox/i }));

    expect(onLaunch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        seatIsBot: [false, true],
        botDifficulty: 'casual',
      })
    );
  });

  it('OpponentsStrip renders difficulty badge label and tooltip (Bot · Casual / Standard / Competitive)', () => {
    const makePlayer = (id: string, name: string, seatIndex: number, botDifficulty?: BotDifficulty): PlayerState => ({
      id,
      uid: id,
      name,
      isBot: seatIndex > 0,
      botDifficulty,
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
    });

    const state: GameState = {
      gameId: 'g-badges',
      format: 'commander',
      settings: { ...DEFAULT_GAME_SETTINGS },
      status: 'playing',
      turnNumber: 1,
      activePlayerIndex: 0,
      priorityPlayerIndex: 0,
      passedPriorityPlayerIds: [],
      phase: 'precombat_main',
      step: 'precombat_main',
      players: [
        makePlayer('p1', 'Ben', 0),
        makePlayer('p2', 'Chill Bot', 1, 'casual'),
        makePlayer('p3', 'Balanced Bot', 2, 'standard'),
        makePlayer('p4', 'Apex Bot', 3, 'competitive'),
      ],
      cards: {},
      zones: {
        libraries: { p1: [], p2: [], p3: [], p4: [] },
        hands: { p1: [], p2: [], p3: [], p4: [] },
        battlefield: [],
        graveyards: { p1: [], p2: [], p3: [], p4: [] },
        exile: [],
        command: { p1: [], p2: [], p3: [], p4: [] },
      },
      stack: [],
      combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
      pendingChoice: null,
      log: [],
      rngSeed: 1,
      actionSequence: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
    };

    const dummyRoom: GameRoom | null = null;
    void dummyRoom;

    render(
      <OpponentsStrip
        gameState={state}
        myPlayerId="p1"
        cardStyle="full"
        playmatTint="default"
        vfxCardPulses={{}}
        playerLifeDeltas={{}}
        animationsEnabled={false}
        expandedOpponentId={null}
        onToggleExpandOpponent={vi.fn()}
        onInspectFullBoard={vi.fn()}
        isPlayerTargetable={() => false}
        isPlayerTargeted={() => false}
        onTargetPlayer={vi.fn()}
        isCardTargetable={() => false}
        isCardTargeted={() => false}
        onTargetCard={vi.fn()}
        onInspectHover={vi.fn()}
        onInspectPin={vi.fn()}
        onOpenZoneViewer={vi.fn()}
        onDispatchAction={vi.fn()}
      />
    );

    expect(screen.getByTestId('opponent-bot-badge-p2')).toHaveAttribute('title', 'Bot · Casual');
    expect(screen.getByTestId('opponent-bot-badge-p2')).toHaveTextContent('Bot · Casual');
    expect(screen.getByTestId('opponent-bot-badge-p3')).toHaveAttribute('title', 'Bot · Standard');
    expect(screen.getByTestId('opponent-bot-badge-p3')).toHaveTextContent('Bot · Standard');
    expect(screen.getByTestId('opponent-bot-badge-p4')).toHaveAttribute('title', 'Bot · Competitive');
    expect(screen.getByTestId('opponent-bot-badge-p4')).toHaveTextContent('Bot · Competitive');

    // OpponentBoardModal also renders the subtle difficulty chip for mobile players!
    render(
      <OpponentBoardModal
        gameState={state}
        opponentId="p4"
        myPlayerId="p1"
        cardStyle="full"
        playmatTint="default"
        vfxCardPulses={{}}
        animationsEnabled={false}
        isCardTargetable={() => false}
        isCardTargeted={() => false}
        onTargetCard={vi.fn()}
        onInspectHover={vi.fn()}
        onInspectPin={vi.fn()}
        onDispatchAction={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByTestId('modal-bot-difficulty-chip-p4')).toHaveTextContent('Sharp');
    expect(screen.getByTestId('modal-bot-difficulty-chip-p4')).toHaveAttribute(
      'title',
      'Bot Difficulty: Competitive'
    );
  });

  it('end-to-end App flow: selecting Competitive in Lobby Quick Launch threads botDifficulty into live GameTableView bot badges', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(friend.email));

    await waitFor(() => {
      expect(screen.getByRole('group', { name: /Quick launch bot difficulty/i })).toBeInTheDocument();
    });

    const diffGroup = screen.getByRole('group', { name: /Quick launch bot difficulty/i });
    fireEvent.click(within(diffGroup).getByRole('button', { name: 'Competitive' }));
    fireEvent.click(screen.getByRole('button', { name: /Play vs 3 Bots/i }));

    await waitFor(() => {
      expect(screen.getByText(/Opening Hand/i)).toBeInTheDocument();
    });

    // All 3 bot seats in the launched room should have Competitive badges!
    const compBadges = screen.getAllByTitle('Bot · Competitive');
    expect(compBadges.length).toBeGreaterThanOrEqual(3);
  });
});
