import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  CardData,
  Deck,
  GameRoom,
  PodStatsSummary,
  RoomActionIntent,
  UserProfile,
} from '@/types';
import { DEFAULT_GAME_SETTINGS } from '@/engine';
import { authService, scryfallService, statsService } from '@/services';
import { AuthGate } from '@/ui/auth/AuthGate';
import { DeckbuilderView } from '@/ui/deckbuilder/DeckbuilderView';
import { LobbyView } from '@/ui/lobby/LobbyView';
import { StatsView } from '@/ui/stats/StatsView';
import { getCardImageUrl, sanitizeImageUrl } from '@/ui/shared/ManaPips';
import { App, validateRoomActionIntent } from '@/App';

const TEST_USER: UserProfile = {
  uid: 'local-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const SOL_RING_CARD: CardData = {
  id: 'sol-ring-id',
  oracleId: 'sol-ring-oracle',
  name: 'Sol Ring',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText: '{T}: Add {C}{C}.',
  colors: [],
  colorIdentity: [],
  keywords: [],
  legalities: { commander: 'legal' },
  set: 'cmm',
  collectorNumber: '410',
  layout: 'normal',
  producedMana: ['C'],
};

const AURELIA_CARD: CardData = {
  id: 'aurelia-id',
  oracleId: 'aurelia-oracle',
  name: 'Aurelia, the Warleader',
  manaCost: '{2}{R}{R}{W}{W}',
  cmc: 6,
  typeLine: 'Legendary Creature — Angel',
  oracleText:
    'Flying, vigilance, haste\nWhenever Aurelia, the Warleader attacks for the first time each turn, untap all creatures you control. After this phase, there is an additional combat phase.',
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

const PLAINS_CARD: CardData = {
  id: 'plains-id',
  oracleId: 'plains-oracle',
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

const SAMPLE_TEST_DECK: Deck = {
  id: 'deck-test-aurelia',
  name: 'Boros Angels Test',
  ownerUid: TEST_USER.uid,
  ownerName: TEST_USER.displayName,
  format: 'commander',
  commanders: [
    {
      cardName: AURELIA_CARD.name,
      scryfallId: AURELIA_CARD.id,
      quantity: 1,
      categories: ['Commander'],
      isCommander: true,
      card: AURELIA_CARD,
    },
  ],
  cards: [
    {
      cardName: SOL_RING_CARD.name,
      scryfallId: SOL_RING_CARD.id,
      quantity: 1,
      categories: ['Ramp'],
      card: SOL_RING_CARD,
    },
    {
      cardName: PLAINS_CARD.name,
      scryfallId: PLAINS_CARD.id,
      quantity: 35,
      categories: ['Lands'],
      card: PLAINS_CARD,
    },
  ],
  customCategories: ['Ramp', 'Lands'],
  colorIdentity: ['R', 'W'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const MOCK_STATS: PodStatsSummary = {
  totalMatches: 6,
  totalTurnsPlayed: 54,
  averageMatchTurns: 9,
  averageMatchDurationSeconds: 2520,
  players: [
    {
      uid: 'local-ben',
      displayName: 'Ben',
      gamesPlayed: 6,
      wins: 3,
      losses: 3,
      winRate: 0.5,
      averagePlacement: 1.83,
      favoriteCommander: 'Aurelia, the Warleader',
      favoriteCommanderGames: 4,
      recentResults: ['W', 'L', 'W', 'W'],
    },
    {
      uid: 'local-alex',
      displayName: 'Alex',
      gamesPlayed: 6,
      wins: 2,
      losses: 4,
      winRate: 0.33,
      averagePlacement: 2.33,
      favoriteCommander: 'Aesi, Tyrant of Gyre Strait',
      favoriteCommanderGames: 3,
      recentResults: ['L', 'W', 'L'],
    },
  ],
  commanders: [
    {
      commanderName: 'Aurelia, the Warleader',
      commanderNames: ['Aurelia, the Warleader'],
      colorIdentity: ['R', 'W'],
      gamesPlayed: 4,
      wins: 2,
      winRate: 0.5,
      pilots: ['Ben'],
    },
  ],
  mostPlayedCards: [
    {
      cardName: 'Sol Ring',
      deckAppearances: 20,
      timesCast: 14,
      gamesWithWin: 6,
      winRateWhenIncluded: 0.3,
    },
    {
      cardName: 'Command Tower',
      deckAppearances: 18,
      timesCast: 10,
      gamesWithWin: 5,
      winRateWhenIncluded: 0.28,
    },
  ],
  mostCastCards: [
    {
      cardName: 'Swords to Plowshares',
      deckAppearances: 10,
      timesCast: 19,
      gamesWithWin: 4,
      winRateWhenIncluded: 0.4,
    },
    {
      cardName: 'Sol Ring',
      deckAppearances: 20,
      timesCast: 14,
      gamesWithWin: 6,
      winRateWhenIncluded: 0.3,
    },
  ],
  recentMatches: [
    {
      id: 'match-1',
      roomName: 'Friday Night Pod',
      format: 'commander',
      recordedByUid: 'local-ben',
      participantUids: ['local-ben', 'local-alex'],
      playerCount: 4,
      turnsPlayed: 10,
      durationSeconds: 2700,
      winnerUid: 'local-ben',
      winnerName: 'Ben',
      startedAt: '2026-02-14T20:00:00.000Z',
      completedAt: '2026-02-14T20:45:00.000Z',
      players: [
        {
          playerId: 'p1',
          uid: 'local-ben',
          displayName: 'Ben',
          isBot: false,
          seatIndex: 0,
          deckName: 'Boros Angels',
          commanders: ['Aurelia, the Warleader'],
          colorIdentity: ['R', 'W'],
          placement: 1,
          isWinner: true,
          finalLife: 24,
          deckCardNames: ['Sol Ring'],
          cardsCast: { 'Sol Ring': 1 },
        },
        {
          playerId: 'p2',
          uid: 'local-alex',
          displayName: 'Alex',
          isBot: false,
          seatIndex: 1,
          deckName: 'Simic Landfall',
          commanders: ['Aesi, Tyrant of Gyre Strait'],
          colorIdentity: ['U', 'G'],
          placement: 2,
          isWinner: false,
          eliminatedReason: 'commander_damage',
          finalLife: 11,
          deckCardNames: ['Sol Ring'],
          cardsCast: { 'Sol Ring': 1 },
        },
      ],
    },
  ],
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

describe('AuthGate strict whitelist enforcement', () => {
  it('blocks non-whitelisted emails and keeps protected content unmounted', async () => {
    render(
      <AuthGate>
        {({ user }) => <div data-testid="protected-app">Welcome {user.displayName}</div>}
      </AuthGate>
    );

    await waitFor(() => {
      expect(screen.getByText(/Local Dev Mode/i)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('protected-app')).not.toBeInTheDocument();

    const emailInput = screen.getByLabelText(/Sign In \/ Test Whitelist Enforcement/i);
    fireEvent.change(emailInput, { target: { value: 'stranger@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /^Sign In$/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Access Denied/i);
      expect(screen.getByRole('alert')).toHaveTextContent(/stranger@example\.com/i);
    });
    expect(screen.queryByTestId('protected-app')).not.toBeInTheDocument();
  });

  it('allows whitelisted pod friend login and renders protected app', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    expect(whitelist.length).toBeGreaterThanOrEqual(5);
    const firstFriend = whitelist[0];

    render(
      <AuthGate>
        {({ user }) => <div data-testid="protected-app">Welcome {user.displayName}</div>}
      </AuthGate>
    );

    await waitFor(() => {
      expect(screen.getByText(firstFriend.email)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText(firstFriend.email));

    await waitFor(() => {
      expect(screen.getByTestId('protected-app')).toHaveTextContent(
        `Welcome ${firstFriend.displayName}`
      );
    });
  });
});

describe('DeckbuilderView', () => {
  it('renders Archidekt categorized columns, soft legality warnings, and opens Import modal', () => {
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    const onDeleteDeck = vi.fn(async () => undefined);
    const onQuickSoloGoldfish = vi.fn(async () => undefined);
    const onQuickBotPod = vi.fn(async () => undefined);

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[SAMPLE_TEST_DECK]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={onDeleteDeck}
        onQuickSoloGoldfish={onQuickSoloGoldfish}
        onQuickBotPod={onQuickBotPod}
      />
    );

    expect(screen.getByDisplayValue('Boros Angels Test')).toBeInTheDocument();
    expect(screen.getByText('37 / 100')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ramp' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Lands' })).toBeInTheDocument();
    expect(screen.getByText('Sol Ring')).toBeInTheDocument();
    expect(screen.getByText(/Legality \(Soft\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Notice\(s\)/i)).toBeInTheDocument();

    // Switch grouping modes cleanly
    fireEvent.click(screen.getByRole('button', { name: /^type$/i }));
    expect(screen.getByRole('heading', { name: 'Artifact' })).toBeInTheDocument();

    // Open Archidekt Import Modal
    fireEvent.click(screen.getByRole('button', { name: /Import from Archidekt/i }));
    expect(screen.getByRole('dialog', { name: /Import from Archidekt/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Deck URL \/ ID/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tab', { name: /Archidekt Profile/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Decklist Text/i })).toBeInTheDocument();
  });

  it('opens Alt-Art printing picker modal and persists chosen printing onto the deck', async () => {
    const altSolRing: CardData = {
      ...SOL_RING_CARD,
      id: 'sol-ring-sld-alt',
      set: 'sld',
      collectorNumber: '999',
      rarity: 'mythic',
      imageUris: {
        normal: 'https://cards.scryfall.io/normal/front/sol-ring-sld.jpg',
        artCrop: 'https://cards.scryfall.io/art_crop/front/sol-ring-sld.jpg',
      },
    };
    const printingsSpy = vi
      .spyOn(scryfallService, 'getCardPrintings')
      .mockResolvedValue([SOL_RING_CARD, altSolRing]);

    const onSaveDeck = vi.fn(async (d: Deck) => d);

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[SAMPLE_TEST_DECK]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Art \/ Printing for Sol Ring/i }));

    await waitFor(() => {
      expect(
        screen.getByRole('dialog', { name: /Choose Art and Printing for Sol Ring/i })
      ).toBeInTheDocument();
      expect(screen.getByText('#999')).toBeInTheDocument();
    });

    expect(printingsSpy).toHaveBeenCalledWith('Sol Ring');

    fireEvent.click(screen.getByRole('button', { name: /Select Sol Ring \(SLD #999\)/i }));

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });

    const savedDeck = onSaveDeck.mock.calls[0][0];
    const updatedSolRing = savedDeck.cards.find((c) => c.cardName === 'Sol Ring');
    expect(updatedSolRing?.scryfallId).toBe('sol-ring-sld-alt');
    expect(updatedSolRing?.card?.set).toBe('sld');
    expect(updatedSolRing?.card?.imageUris?.normal).toBe(
      'https://cards.scryfall.io/normal/front/sol-ring-sld.jpg'
    );
    expect(
      screen.queryByRole('dialog', { name: /Choose Art and Printing for Sol Ring/i })
    ).not.toBeInTheDocument();
  });

  it('toggles own deck between Private and Public and views friend public decks read-only with Copy to My Decks', async () => {
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    const friendDeck: Deck = {
      ...SAMPLE_TEST_DECK,
      id: 'deck-friend-public',
      name: "Alex's Squirrel Stampede",
      ownerUid: 'local-alex',
      ownerName: 'Alex',
      visibility: 'public',
    };

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[{ ...SAMPLE_TEST_DECK, visibility: 'private' }]}
        sharedDecks={[friendDeck]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    // Own deck starts Private; clicking Public immediately saves visibility: 'public'
    const publicBtn = screen.getByRole('button', { name: /^Public$/i });
    fireEvent.click(publicBtn);

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });
    expect(onSaveDeck.mock.calls[0][0].visibility).toBe('public');

    // Select friend's public deck under Pod Shared
    expect(screen.getByText(/Pod Shared \(1\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Alex's Squirrel Stampede"));

    expect(screen.getByText(/Public Pod Deck \(Read-Only\)/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete Deck/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save Deck/i })).not.toBeInTheDocument();

    // Clicking "Copy to My Decks" clones as current user's own private deck
    fireEvent.click(screen.getByRole('button', { name: /Copy to My Decks/i }));
    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(2);
    });
    const copied = onSaveDeck.mock.calls[1][0];
    expect(copied.ownerUid).toBe(TEST_USER.uid);
    expect(copied.visibility).toBe('private');
    expect(copied.name).toBe("Alex's Squirrel Stampede (Copy)");
  });
});

describe('StatsView', () => {
  it('renders pod KPIs, leaderboard, commanders, card mode toggle, and expandable match history', async () => {
    vi.spyOn(statsService, 'getPodStats').mockResolvedValue(MOCK_STATS);

    render(<StatsView />);

    await waitFor(() => {
      expect(screen.getByText('Pod Statistics & History')).toBeInTheDocument();
    });

    // KPI strip & leaderboard
    expect(screen.getByText('Total Matches')).toBeInTheDocument();
    expect(screen.getByText('Player Leaderboard')).toBeInTheDocument();
    expect(screen.getAllByText('Ben').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Alex').length).toBeGreaterThan(0);

    // Best commanders
    expect(screen.getByText('Best Performing Commanders')).toBeInTheDocument();
    expect(screen.getAllByText('Aurelia, the Warleader').length).toBeGreaterThan(0);

    // Most played cards toggle
    expect(screen.getByText('20 decks')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Most Frequently Cast/i }));
    expect(screen.getByText('Swords to Plowshares')).toBeInTheDocument();
    expect(screen.getByText('19 casts')).toBeInTheDocument();

    // Expand match history row
    const matchButton = screen.getByRole('button', { name: /Friday Night Pod/i });
    fireEvent.click(matchButton);
    expect(screen.getByText('21 Cmd Dmg')).toBeInTheDocument();
    expect(screen.getByText('Simic Landfall')).toBeInTheDocument();
  });
});

describe('LobbyView', () => {
  it('renders Quick Solo Goldfish, Quick 4-Player Bot Pod, and private room creation controls', async () => {
    render(
      <LobbyView
        user={TEST_USER}
        decks={[SAMPLE_TEST_DECK]}
        activeRoom={null}
        onRoomEntered={vi.fn()}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Quick Solo Goldfish')).toBeInTheDocument();
      expect(screen.getByText('Active Pod Rooms')).toBeInTheDocument();
    });
    expect(screen.getByText('Quick 4-Player Pod vs. AI Bots')).toBeInTheDocument();
    expect(screen.getByText('Create Private Commander Room')).toBeInTheDocument();
    expect(screen.getByText('Join Room by Code')).toBeInTheDocument();
  });
});

describe('Full App shell integration', () => {
  it('gates navigation behind whitelist, unlocks tabs after sign-in, and launches Solo Goldfish into GameTableView', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    // Initially gated behind AuthGate
    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    expect(screen.queryByRole('navigation', { name: /Main navigation/i })).not.toBeInTheDocument();

    // Sign in with whitelisted pod account
    fireEvent.click(screen.getByText(friend.email));

    // AppShell navigation & Lobby appear
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: /Main navigation/i })).toBeInTheDocument();
      expect(screen.getByText('Quick Solo Goldfish')).toBeInTheDocument();
    });

    // Switch to Decks tab & verify starter Commander decks loaded
    fireEvent.click(screen.getByRole('button', { name: /^Decks$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Your Decks \(/i)).toBeInTheDocument();
      expect(screen.getByText('Card Inspector')).toBeInTheDocument();
    });

    // Switch to Pod Stats tab
    fireEvent.click(screen.getByRole('button', { name: /^Pod Stats$/i }));
    await waitFor(() => {
      expect(screen.getByText(/Pod Statistics & History/i)).toBeInTheDocument();
    });

    // Return to Play / Lobby and launch Quick Solo Goldfish into GameTableView
    fireEvent.click(screen.getByRole('button', { name: /Play \/ Lobby/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Start Solo/i })).not.toBeDisabled();
    });
    fireEvent.click(screen.getByRole('button', { name: /Start Solo/i }));

    // GameTableView London Mulligan overlay renders cleanly for the launched game
    await waitFor(() => {
      expect(screen.getByText(/Opening Hand/i)).toBeInTheDocument();
    });
  });

  it('launches Interactive Test Lab Sandbox, switches control seats, spawns cards live, and injects mana', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(friend.email));

    // Open Test Lab tab
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Test Lab/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Test Lab/i }));

    await waitFor(() => {
      expect(screen.getByText(/Interactive Rules Testing Lab/i)).toBeInTheDocument();
    });

    // Launch Instant 2P Blank Sandbox -> lands straight in GameTableView with Sandbox Controls strip
    fireEvent.click(screen.getByRole('button', { name: /Instant 2P Blank Sandbox/i }));
    await waitFor(() => {
      expect(screen.getByLabelText(/Sandbox Controls/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Spawn Cards \/ Setup/i })).toBeInTheDocument();
    });

    // Switch controlled seat to Opponent 1
    fireEvent.click(screen.getByRole('button', { name: /^Opponent 1$/i }));

    // Open Spawn Cards / Setup drawer and quick-spawn Sol Ring onto Opponent 1's battlefield
    fireEvent.click(screen.getByRole('button', { name: /Spawn Cards \/ Setup/i }));
    await waitFor(() => {
      expect(screen.getByText(/Spawn Any Card \(Live Scryfall\)/i)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /\+ Sol Ring/i }));

    await waitFor(() => {
      expect(screen.getAllByText(/Spawned Sol Ring/i).length).toBeGreaterThanOrEqual(1);
      expect(
        screen.getByText(/\[Sandbox\] Spawned Sol Ring to Opponent 1's battlefield/i)
      ).toBeInTheDocument();
    });
  });
});

describe('Security hardening: host intent authorization and image URL sanitization', () => {
  const MOCK_ROOM: GameRoom = {
    id: 'room-sec-1',
    code: 'SEC123',
    name: 'Security Pod',
    hostUid: 'uid-host',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: 4,
    settings: { ...DEFAULT_GAME_SETTINGS },
    seats: [
      {
        seatIndex: 0,
        playerId: 'p-host',
        uid: 'uid-host',
        displayName: 'Ben',
        isBot: false,
        ready: true,
        connected: true,
      },
      {
        seatIndex: 1,
        playerId: 'p-guest',
        uid: 'uid-guest',
        displayName: 'Alex',
        isBot: false,
        ready: true,
        connected: true,
      },
      {
        seatIndex: 2,
        playerId: 'p-bot',
        uid: 'bot-1',
        displayName: 'AI Bot',
        isBot: true,
        ready: true,
        connected: true,
      },
    ],
    actionSequence: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const makeIntent = (overrides: Partial<RoomActionIntent>): RoomActionIntent => ({
    id: 'intent-1',
    roomId: 'room-sec-1',
    senderUid: 'uid-guest',
    playerId: 'p-guest',
    action: { type: 'PASS_PRIORITY', playerId: 'p-guest' },
    createdAt: '2026-01-01T00:00:00.000Z',
    processed: false,
    ...overrides,
  });

  it('accepts a valid seated human player intent and rejects forged/unauthorized intents', () => {
    // Valid seated guest action
    expect(validateRoomActionIntent(MOCK_ROOM, makeIntent({}))).toEqual({ ok: true });

    // Unseated foreign senderUid
    expect(
      validateRoomActionIntent(MOCK_ROOM, makeIntent({ senderUid: 'uid-intruder' })).ok
    ).toBe(false);

    // Guest attempting to impersonate host in action.playerId (e.g., force CONCEDE)
    expect(
      validateRoomActionIntent(
        MOCK_ROOM,
        makeIntent({
          senderUid: 'uid-guest',
          playerId: 'p-guest',
          action: { type: 'CONCEDE', playerId: 'p-host' },
        })
      ).ok
    ).toBe(false);

    // Guest attempting to spoof intent.playerId as host
    expect(
      validateRoomActionIntent(
        MOCK_ROOM,
        makeIntent({
          senderUid: 'uid-guest',
          playerId: 'p-host',
          action: { type: 'CONCEDE', playerId: 'p-host' },
        })
      ).ok
    ).toBe(false);

    // Spoofing a bot seat
    expect(
      validateRoomActionIntent(
        MOCK_ROOM,
        makeIntent({
          senderUid: 'bot-1',
          playerId: 'p-bot',
          action: { type: 'PASS_PRIORITY', playerId: 'p-bot' },
        })
      ).ok
    ).toBe(false);

    // Non-host attempting to approve/deny RESPOND_UNDO
    expect(
      validateRoomActionIntent(
        MOCK_ROOM,
        makeIntent({
          senderUid: 'uid-guest',
          playerId: 'p-guest',
          action: {
            type: 'RESPOND_UNDO',
            playerId: 'p-guest',
            choiceId: 'undo-1',
            approved: true,
          },
        })
      ).ok
    ).toBe(false);

    // Non-host attempting to invoke SANDBOX_SPAWN_CARD in a multiplayer room must be rejected
    expect(
      validateRoomActionIntent(
        MOCK_ROOM,
        makeIntent({
          senderUid: 'uid-guest',
          playerId: 'p-guest',
          action: {
            type: 'SANDBOX_SPAWN_CARD',
            playerId: 'p-guest',
            targetPlayerId: 'p-guest',
            card: SOL_RING_CARD,
            zone: 'battlefield',
          },
        })
      ).ok
    ).toBe(false);

    // Host IS authorized to respond to undo
    expect(
      validateRoomActionIntent(
        MOCK_ROOM,
        makeIntent({
          senderUid: 'uid-host',
          playerId: 'p-host',
          action: {
            type: 'RESPOND_UNDO',
            playerId: 'p-host',
            choiceId: 'undo-1',
            approved: true,
          },
        })
      )
    ).toEqual({ ok: true });
  });

  it('sanitizes image URLs strictly to http(s) and rejects javascript:/data: payloads', () => {
    expect(sanitizeImageUrl('https://cards.scryfall.io/normal/front/sol-ring.jpg')).toBe(
      'https://cards.scryfall.io/normal/front/sol-ring.jpg'
    );
    expect(sanitizeImageUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeImageUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(sanitizeImageUrl('vbscript:msgbox(1)')).toBeUndefined();

    const poisonedCard: CardData = {
      ...SOL_RING_CARD,
      imageUris: {
        normal: 'javascript:alert(1)',
        artCrop: 'data:image/svg+xml,<svg onload=alert(1)>',
      },
    };
    const resolved = getCardImageUrl(poisonedCard, 'normal');
    expect(resolved).toMatch(/^https:\/\/api\.scryfall\.com\/cards\/named\?/);
  });
});
