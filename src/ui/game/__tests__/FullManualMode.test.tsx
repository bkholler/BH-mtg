import React, { useState } from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import {
  applyAction,
  createSandboxGame,
  DEFAULT_GAME_SETTINGS,
  mergePrivateView,
  redactGameStateForPublic,
} from '@/engine';
import { roomService } from '@/services';
import { LobbyView } from '@/ui/lobby/LobbyView';
import { SandboxView, type SandboxLaunchConfig } from '@/ui/sandbox/SandboxView';
import { GameTableView } from '../index';
import { BattlefieldCard } from '../BattlefieldCard';
import { getDedicatedZoneCategory } from '../helpers';
import { OpponentBoardModal } from '../OpponentBoardModal';
import { PlayerMarkersBar } from '../PlayerMarkersBar';
import { RightSidebar } from '../RightSidebar';
import { ZoneViewerModal } from '../ZoneViewerModal';

beforeEach(() => {
  try {
    window.localStorage?.clear();
  } catch {
    // Ignore jsdom storage limits
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TEST_USER: UserProfile = {
  uid: 'p1',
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
    automationTier: 'manual',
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

function makeTestDeck(): Deck {
  const forest = makeCard({
    name: 'Forest',
    typeLine: 'Basic Land — Forest',
    oracleText: '({T}: Add {G}.)',
    colorIdentity: ['G'],
    producedMana: ['G'],
  });
  const maralen = makeCard({
    name: 'Maralen, Fae Ascendant',
    manaCost: '{2}{B}{G}{U}',
    cmc: 5,
    typeLine: 'Legendary Creature — Elf Faerie Noble',
    oracleText: 'Flying',
    colors: ['B', 'G', 'U'],
    colorIdentity: ['B', 'G', 'U'],
    keywords: ['Flying'],
    power: '4',
    toughness: '5',
    canBeCommander: true,
  });
  return {
    id: 'deck-maralen',
    name: 'Maralen Faeries',
    ownerUid: TEST_USER.uid,
    ownerName: TEST_USER.displayName,
    format: 'commander',
    commanders: [
      {
        cardName: maralen.name,
        quantity: 1,
        categories: ['Commander'],
        isCommander: true,
        card: maralen,
      },
    ],
    cards: [
      {
        cardName: forest.name,
        quantity: 20,
        categories: ['Lands'],
        card: forest,
      },
    ],
    customCategories: ['Lands'],
    colorIdentity: ['B', 'G', 'U'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function buildManualRoom(rulesMode: 'auto' | 'full_manual' = 'full_manual'): GameRoom {
  return {
    id: 'room-manual-1',
    code: 'MAN42',
    name: 'Full Manual Tabletop Pod',
    hostUid: 'p1',
    hostName: 'Ben',
    status: 'playing',
    maxPlayers: 4,
    settings: {
      ...DEFAULT_GAME_SETTINGS,
      rulesMode,
    },
    seats: [
      { seatIndex: 0, playerId: 'p1', uid: 'p1', displayName: 'Ben', isBot: false, ready: true, connected: true },
      { seatIndex: 1, playerId: 'p2', uid: 'p2', displayName: 'Forest', isBot: false, ready: true, connected: true },
    ],
    actionSequence: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function buildManualState(overrides?: Partial<GameState>): GameState {
  const maralenCard = makeCard({
    name: 'Maralen, Fae Ascendant',
    manaCost: '{2}{B}{G}{U}',
    cmc: 5,
    typeLine: 'Legendary Creature — Elf Faerie Noble',
    oracleText: 'Flying',
    colors: ['B', 'G', 'U'],
    colorIdentity: ['B', 'G', 'U'],
    keywords: ['Flying'],
    power: '4',
    toughness: '5',
    canBeCommander: true,
  });
  const dfcCard = makeCard({
    name: 'Delver of Secrets // Insectile Aberration',
    manaCost: '{U}',
    cmc: 1,
    typeLine: 'Creature — Human Wizard // Creature — Human Insect',
    oracleText: 'Transform',
    colors: ['U'],
    colorIdentity: ['U'],
    power: '1',
    toughness: '1',
    layout: 'transform',
    cardFaces: [
      {
        name: 'Delver of Secrets',
        manaCost: '{U}',
        typeLine: 'Creature — Human Wizard',
        oracleText: 'At the beginning of your upkeep, look at the top card of your library.',
        power: '1',
        toughness: '1',
      },
      {
        name: 'Insectile Aberration',
        typeLine: 'Creature — Human Insect',
        oracleText: 'Flying',
        power: '3',
        toughness: '2',
      },
    ],
  });
  const handSpell = makeCard({
    name: 'Spellstutter Sprite',
    manaCost: '{1}{U}',
    cmc: 2,
    typeLine: 'Creature — Faerie Wizard',
    oracleText: 'Flash, Flying',
    colors: ['U'],
    colorIdentity: ['U'],
    keywords: ['Flash', 'Flying'],
    power: '1',
    toughness: '1',
  });
  const oppCreature = makeCard({
    name: 'Grizzly Bears',
    manaCost: '{1}{G}',
    cmc: 2,
    typeLine: 'Creature — Bear',
    oracleText: '',
    colors: ['G'],
    colorIdentity: ['G'],
    power: '2',
    toughness: '2',
  });
  const oppExiledCard = makeCard({
    name: 'Sol Ring',
    manaCost: '{1}',
    cmc: 1,
    typeLine: 'Artifact',
    oracleText: '{T}: Add {C}{C}.',
  });

  const cards: Record<string, CardInstance> = {
    'c-maralen': makeInstance('c-maralen', maralenCard, 'p1', 'battlefield', {
      isCommander: true,
      note: 'Named: Faeries',
      notes: '__internal_should_never_show',
      cantUntapNextUntap: true,
    }),
    'c-delver': makeInstance('c-delver', dfcCard, 'p1', 'battlefield', {
      activeFaceIndex: 0,
      attachedTo: 'c-maralen',
    }),
    'c-morph': makeInstance('c-morph', oppCreature, 'p1', 'battlefield', {
      faceDown: true,
      phasedOut: true,
    }),
    'c-hand-sprite': makeInstance('c-hand-sprite', handSpell, 'p1', 'hand'),
    'c-opp-bear': makeInstance('c-opp-bear', oppCreature, 'p2', 'battlefield', {
      basePowerOverride: 1,
      baseToughnessOverride: 1,
    }),
    'c-opp-exile': makeInstance('c-opp-exile', oppExiledCard, 'p2', 'exile', {
      faceDown: true,
      visibleToPlayerIds: ['p1'],
    }),
    'c-opp-lib-1': makeInstance('c-opp-lib-1', oppExiledCard, 'p2', 'library'),
  };

  return {
    gameId: 'game-manual-1',
    roomId: 'room-manual-1',
    format: 'commander',
    settings: {
      ...DEFAULT_GAME_SETTINGS,
      rulesMode: 'full_manual',
    },
    status: 'playing',
    turnNumber: 3,
    activePlayerIndex: 1, // Opponent's turn — proves zero turn/timing restriction in full_manual!
    priorityPlayerIndex: 1,
    passedPriorityPlayerIds: [],
    phase: 'combat',
    step: 'beginning_of_combat',
    players: [
      makePlayer('p1', 'Ben', 0, {
        commanders: ['c-maralen'],
        commanderTax: { 'c-maralen': 2 },
        playerCounters: { energy: 4, experience: 2, rad: 1 },
        emblems: [
          {
            id: 'emb-1',
            name: 'Teferi Emblem',
            text: 'Whenever you draw a card, exile target permanent an opponent controls.',
          },
        ],
      }),
      makePlayer('p2', 'Forest', 1, {
        life: 36,
        playerCounters: { storm: 3 },
      }),
    ],
    cards,
    zones: {
      libraries: { p1: [], p2: ['c-opp-lib-1'] },
      hands: { p1: ['c-hand-sprite'], p2: [] },
      battlefield: ['c-maralen', 'c-delver', 'c-morph', 'c-opp-bear'],
      graveyards: { p1: [], p2: [] },
      exile: ['c-opp-exile'],
      command: { p1: [], p2: [] },
    },
    stack: [],
    combat: { active: false, attackers: [], blockers: [], damageAssigned: false },
    pendingChoice: null,
    markers: {
      monarchPlayerId: 'p1',
      initiativePlayerId: 'p2',
      dayNight: 'night',
      ringLevelByPlayer: { p1: 2 },
      citysBlessingByPlayer: { p1: true },
      dungeonRoomByPlayer: { p2: 'Forge' },
    },
    log: [],
    rngSeed: 42,
    actionSequence: 5,
    startedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Mode Selection Everywhere (Auto Rules vs Full Manual Tabletop)', () => {
  it('toggles Rules Mode in LobbyView Quick Launch, Create Private Room, and Waiting Room Host Settings', async () => {
    const onQuickSolo = vi.fn(async () => undefined);
    const onQuickBots = vi.fn(async () => undefined);
    const onRoomEntered = vi.fn();
    const createRoomSpy = vi.spyOn(roomService, 'createRoom');
    const updateSettingsSpy = vi.spyOn(roomService, 'updateRoomSettings').mockResolvedValue(undefined);
    const deck = makeTestDeck();

    const { rerender } = render(
      <LobbyView
        user={TEST_USER}
        decks={[deck]}
        activeRoom={null}
        onRoomEntered={onRoomEntered}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={onQuickSolo}
        onQuickBotPod={onQuickBots}
      />,
    );

    // 1. Quick Launch toggle -> Full Manual Tabletop
    const quickGroup = screen.getByRole('group', { name: /Quick launch rules mode/i });
    fireEvent.click(within(quickGroup).getByRole('button', { name: /Full Manual Tabletop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Start Solo/i }));
    await waitFor(() => {
      expect(onQuickSolo).toHaveBeenCalledWith(deck, 'full_manual');
    });

    fireEvent.click(screen.getByRole('button', { name: /Play vs 3 Bots/i }));
    await waitFor(() => {
      expect(onQuickBots).toHaveBeenCalledWith(deck, 'full_manual');
    });

    // 2. Create Private Room toggle -> Full Manual Tabletop
    const createGroup = screen.getByRole('group', { name: /Create room rules mode/i });
    fireEvent.click(within(createGroup).getByRole('button', { name: /Full Manual Tabletop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Create Private Room/i }));
    await waitFor(() => {
      expect(createRoomSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          settings: expect.objectContaining({ rulesMode: 'full_manual' }),
        }),
      );
    });

    // 3. Waiting Room Host Settings toggle
    const waitingRoom: GameRoom = {
      ...buildManualRoom('auto'),
      status: 'lobby',
    };
    rerender(
      <LobbyView
        user={TEST_USER}
        decks={[deck]}
        activeRoom={waitingRoom}
        onRoomEntered={onRoomEntered}
        onLeaveRoom={vi.fn(async () => undefined)}
        onStartRoomGame={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={onQuickSolo}
        onQuickBotPod={onQuickBots}
      />,
    );

    const waitingGroup = screen.getByRole('group', { name: /Waiting room rules mode/i });
    fireEvent.click(within(waitingGroup).getByRole('button', { name: /Full Manual Tabletop/i }));
    expect(updateSettingsSpy).toHaveBeenCalledWith(waitingRoom.id, { rulesMode: 'full_manual' });
  });

  it('toggles Rules Mode in SandboxView and passes full_manual in launch config', () => {
    const onLaunch = vi.fn<(config: SandboxLaunchConfig) => void>();
    render(
      <SandboxView
        user={TEST_USER}
        decks={[makeTestDeck()]}
        onLaunchSandbox={onLaunch}
      />,
    );

    const sandboxGroup = screen.getByRole('group', { name: /Sandbox rules mode/i });
    fireEvent.click(within(sandboxGroup).getByRole('button', { name: /Full Manual Tabletop/i }));
    fireEvent.click(screen.getByRole('button', { name: /Instant 2P Blank Sandbox/i }));

    expect(onLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ rulesMode: 'full_manual' }),
    );
  });
});

describe('Full Manual Tabletop UI & Controls', () => {
  it('renders Full Manual badge, player markers/emblems, card badges (Face-Down, Phased Out, Attached, Note, Frozen) without leaking internal notes', () => {
    const state = buildManualState();
    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );

    // Top bar badge + Day/Night
    expect(screen.getByTestId('full-manual-badge')).toHaveTextContent(/Full Manual/i);
    expect(screen.getByTestId('manual-tabletop-toolbar')).toBeInTheDocument();

    // Player HUD Markers & Counters & Emblems
    const myMarkers = screen.getByTestId('player-markers-p1');
    expect(myMarkers).toHaveTextContent(/Monarch/i);
    expect(myMarkers).toHaveTextContent(/Ring 2/i);
    expect(myMarkers).toHaveTextContent(/City's Blessing/i);
    expect(myMarkers).toHaveTextContent(/Energy 4/i);
    expect(myMarkers).toHaveTextContent(/XP 2/i);
    expect(myMarkers).toHaveTextContent(/Rad 1/i);
    expect(myMarkers).toHaveTextContent(/Emblem: Teferi Emblem/i);

    const oppMarkers = screen.getByTestId('player-markers-p2');
    expect(oppMarkers).toHaveTextContent(/Initiative · Forge/i);
    expect(oppMarkers).toHaveTextContent(/Storm 3/i);

    // BattlefieldCard badges: User Note (never internal `notes`), Attached To, Frozen, Face-Down, Phased Out
    expect(screen.getByText('Named: Faeries')).toBeInTheDocument();
    expect(screen.queryByText(/__internal_should_never_show/i)).not.toBeInTheDocument();
    expect(screen.getByText('2/2 FD')).toBeInTheDocument();
    expect(screen.getByText('Phased Out')).toBeInTheDocument();
    expect(screen.getByText('Frozen')).toBeInTheDocument();
  });

  it('dispatches Dice, Coin Flip, Manual Mana, Markers/Emblems, Opponent Library Peek, Phase Jump, and Expanded Tokens/Clone from ManualTabletopToolbar', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const state = buildManualState();

    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const toolbar = screen.getByTestId('manual-tabletop-toolbar');

    // Inline Mana Pool (+U)
    fireEvent.click(within(toolbar).getByRole('button', { name: /^\+U/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_ADJUST_MANA',
      playerId: 'p1',
      targetPlayerId: 'p1',
      color: 'U',
      delta: 1,
    });

    // Dice & Coin popover
    fireEvent.click(within(toolbar).getByRole('button', { name: /Dice \/ Coin/i }));
    fireEvent.click(screen.getByRole('button', { name: /^d20$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_ROLL_DIE',
      playerId: 'p1',
      sides: 20,
      count: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: /Flip 1 Coin/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_FLIP_COIN',
      playerId: 'p1',
      count: 1,
      called: undefined,
    });

    // Markers & Counters popover: Energy +1, Ring Level 3, Create Emblem
    fireEvent.click(within(toolbar).getByRole('button', { name: /Markers & Counters/i }));
    fireEvent.click(screen.getByRole('button', { name: /Increase Energy/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_ADJUST_PLAYER_COUNTER',
      playerId: 'p1',
      targetPlayerId: 'p1',
      counterType: 'energy',
      delta: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: /^3$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_SET_GAME_MARKER',
      playerId: 'p1',
      marker: 'ring_level',
      targetPlayerId: 'p1',
      ringLevel: 3,
    });

    // Library & Hand popover: Peek Top 3 of Opponent's Library
    fireEvent.click(within(toolbar).getByRole('button', { name: /Library & Hand/i }));
    fireEvent.change(screen.getByLabelText(/Library tools target player/i), {
      target: { value: 'p2' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Peek Top 3/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p2',
      zone: 'library',
      count: 3,
      from: 'top',
      revealToAll: false,
    });

    // Phase / Turn popover: Extra Turn
    fireEvent.click(within(toolbar).getByRole('button', { name: /Phase \/ Turn/i }));
    fireEvent.click(screen.getByRole('button', { name: /Take Extra Turn/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_PASS_TURN',
      playerId: 'p1',
      nextActivePlayerId: 'p2',
      extraTurn: true,
      untapActiveBoard: true,
    });

    // Tokens / Copy popover: 1/1 Squirrel preset + Copy Permanent
    fireEvent.click(within(toolbar).getByRole('button', { name: /Tokens \/ Copy/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 1\/1 Squirrel/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_CREATE_TOKEN',
        playerId: 'p1',
        name: 'Squirrel',
        power: 1,
        toughness: 1,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /Create Copy/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_CLONE_PERMANENT',
        playerId: 'p1',
      }),
    );
  });

  it('allows zero-restriction Hand play (Field / Tapped / 2/2 Face-Down / Stack) and Opponent Exile/Peek moves', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const state = buildManualState({
      activePeeks: [
        {
          id: 'peek-1',
          viewerPlayerId: 'p1',
          targetPlayerId: 'p2',
          zone: 'library',
          cardInstanceIds: ['c-opp-lib-1'],
          count: 1,
          from: 'top',
          createdAtSequence: 5,
        },
      ],
    });

    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Hand quick buttons work even on opponent's turn with 0 mana!
    fireEvent.click(screen.getByTitle(/Play Spellstutter Sprite face-down/i));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: 'c-hand-sprite',
      toZone: 'battlefield',
      toOwnerId: 'p1',
      faceDown: true,
    });

    // 2. Active Peek modal of Opponent's library lets us move directly to Battlefield or Exile Face-Down
    const peekDialog = screen.getByRole('dialog', { name: /Peek Forest's Library/i });
    fireEvent.click(within(peekDialog).getByRole('button', { name: /^Exile FD$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: 'c-opp-lib-1',
      toZone: 'exile',
      toOwnerId: undefined,
      position: undefined,
      tapped: undefined,
      faceDown: true,
    });

    fireEvent.click(within(peekDialog).getByRole('button', { name: /Done & Shuffle/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_CLOSE_PEEK',
      playerId: 'p1',
      peekId: 'peek-1',
      shuffleAfter: true,
    });
  });

  it('supports TabletopAssistDrawer per-card mods (DFC Flip, Face-Down, Phase Out, Damage, Base P/T, Keywords, Attach, Note) and Opponent Exile ZoneViewer moves', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const state = buildManualState();

    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Open Opponent's Exile from OpponentsStrip -> verify opponent card can be moved to My Field & given time counter!
    fireEvent.click(screen.getByRole('button', { name: /Ex 1/i }));
    fireEvent.click(screen.getByRole('button', { name: /^My Field$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: 'c-opp-exile',
        toZone: 'battlefield',
        toOwnerId: 'p1',
      }),
    );
    fireEvent.click(screen.getByTitle(/Add \+1 time counter/i));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_ADD_COUNTER',
      playerId: 'p1',
      instanceId: 'c-opp-exile',
      counterType: 'time',
      delta: 1,
    });

    // 2. Open Tabletop Assist -> Card Mods -> test full manual per-card primitives
    fireEvent.click(screen.getByTitle(/Open Tabletop Assist manual controls/i));
    fireEvent.click(screen.getByRole('button', { name: /Card Mods/i }));

    fireEvent.click(screen.getByRole('button', { name: /Flip \/ Transform DFC/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'MANUAL_TOGGLE_DFC_FACE', playerId: 'p1' }),
    );

    fireEvent.click(screen.getByRole('button', { name: /Set Base P\/T/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_SET_BASE_PT',
        playerId: 'p1',
        power: 1,
        toughness: 1,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /^Grant$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MODIFY_KEYWORDS',
        playerId: 'p1',
        mode: 'add',
        keyword: 'Flying',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: /^Goaded$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_SET_NOTE',
        playerId: 'p1',
        note: 'Goaded',
      }),
    );

    fireEvent.change(screen.getByLabelText(/Attach target/i), { target: { value: 'p2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Attach$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_ATTACH_CARD',
        playerId: 'p1',
        targetId: 'p2',
      }),
    );
  });

  it('supports clickable Phase Rail with combat substeps, right-click CardContextMenu, right-click LibraryContextMenu, and Cockatrice hotkeys', () => {
    const onDispatch = vi.fn<(action: GameAction) => void>();
    const state = buildManualState();

    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // 1. Clickable Phase Rail including Combat substeps
    const phaseNav = screen.getByRole('navigation', { name: /Turn Phases/i });
    fireEvent.click(within(phaseNav).getByRole('button', { name: /^Attackers$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_SET_STEP',
      playerId: 'p1',
      step: 'declare_attackers',
    });
    fireEvent.click(within(phaseNav).getByRole('button', { name: /^Damage$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_SET_STEP',
      playerId: 'p1',
      step: 'combat_damage',
    });
    fireEvent.click(within(phaseNav).getByRole('button', { name: /^Main 2$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_SET_STEP',
      playerId: 'p1',
      step: 'postcombat_main',
    });

    // 2. Right-click CardContextMenu on a Battlefield card -> Phase Out
    const yourBoard = screen.getByLabelText('Your Battlefield');
    const maralenCard = within(yourBoard).getByTitle(/^Maralen, Fae Ascendant/i);
    fireEvent.contextMenu(maralenCard);
    const cardMenu = screen.getByTestId('card-context-menu');
    fireEvent.click(within(cardMenu).getByRole('menuitem', { name: /Phase Out/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_TOGGLE_PHASE_OUT',
      playerId: 'p1',
      instanceId: 'c-maralen',
    });

    // 3. Right-click CardContextMenu on a Hand card -> Play Face-Down (2/2)
    const handDock = screen.getByLabelText('Mana Pool and Hand');
    fireEvent.contextMenu(within(handDock).getByText('Spellstutter Sprite'));
    const handMenu = screen.getByTestId('card-context-menu');
    fireEvent.click(within(handMenu).getByRole('menuitem', { name: /Play Face-Down \(2\/2\)/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: 'c-hand-sprite',
      toZone: 'battlefield',
      toOwnerId: 'p1',
      position: undefined,
      tapped: undefined,
      faceDown: true,
    });

    // 4. Right-click LibraryContextMenu on opponent's Library -> Search Full Library
    fireEvent.contextMenu(screen.getByRole('button', { name: /L 1/i }));
    const libMenu = screen.getByTestId('library-context-menu');
    fireEvent.click(within(libMenu).getByRole('menuitem', { name: /Search Full Library/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p2',
      zone: 'library',
      count: 'all',
      from: 'top',
    });

    // 5. Cockatrice-style hotkeys (Ctrl+D, Ctrl+S, Ctrl+U, Ctrl+I, Ctrl+F, Ctrl+M, Ctrl+Enter, Ctrl+T)
    fireEvent.keyDown(window, { key: 'd', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_DRAW',
      playerId: 'p1',
      targetPlayerId: 'p1',
      count: 1,
    });
    fireEvent.keyDown(window, { key: 's', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_SHUFFLE_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p1',
    });
    fireEvent.keyDown(window, { key: 'u', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'UNTAP_ALL',
      playerId: 'p1',
      targetPlayerId: 'p1',
    });
    fireEvent.keyDown(window, { key: 'i', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_ROLL_DIE',
      playerId: 'p1',
      sides: 20,
      count: 1,
    });
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_FLIP_COIN',
      playerId: 'p1',
      count: 1,
    });
    fireEvent.keyDown(window, { key: 'm', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p1',
      targetPlayerId: 'p1',
      zone: 'library',
      count: 3,
      from: 'top',
    });
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_PASS_TURN',
      playerId: 'p1',
      untapActiveBoard: true,
    });
    fireEvent.keyDown(window, { key: 't', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: /Create Tokens and Copy Permanents/i })).toBeInTheDocument();

    // 6. Hotkeys cheat-sheet popover
    fireEvent.click(screen.getByRole('button', { name: /Hotkeys/i }));
    expect(screen.getByRole('dialog', { name: /Full Manual Tabletop Hotkeys/i })).toBeInTheDocument();
  });

  it('executes full live end-to-end Full Manual interactions against the real engine reducer', () => {
    const deck = makeTestDeck();
    const initial = createSandboxGame({
      roomId: 'live-manual',
      players: [
        { id: 'p1', uid: 'p1', name: 'Ben', isBot: false, deck, clearOpeningHand: false },
        { id: 'p2', uid: 'p2', name: 'Forest', isBot: false, deck, clearOpeningHand: false },
      ],
      settings: { ...DEFAULT_GAME_SETTINGS, rulesMode: 'full_manual' },
    });

    function LiveHarness() {
      const [gs, setGs] = useState<GameState>(initial);
      return (
        <GameTableView
          room={buildManualRoom('full_manual')}
          gameState={gs}
          myPlayerId="p1"
          isHost
          onDispatchAction={(action) => {
            setGs((prev) => {
              const res = applyAction(prev, action);
              return res.ok ? res.state : prev;
            });
          }}
          onExitGame={vi.fn()}
        />
      );
    }

    render(<LiveHarness />);

    const toolbar = screen.getByTestId('manual-tabletop-toolbar');

    // 1. Add Blue mana via real engine
    fireEvent.click(within(toolbar).getByRole('button', { name: /^\+U$/i }));
    expect(within(toolbar).getByRole('button', { name: /^\+U\(1\)$/i })).toBeInTheDocument();

    // 2. Roll d20 -> logs transparently in RightSidebar Game Log
    fireEvent.click(within(toolbar).getByRole('button', { name: /Dice \/ Coin/i }));
    fireEvent.click(screen.getByRole('button', { name: /^d20$/i }));
    expect(screen.getAllByText(/d20/i).length).toBeGreaterThanOrEqual(1);

    // 3. Create 1/1 Faerie token -> renders live on Battlefield
    fireEvent.click(within(toolbar).getByRole('button', { name: /Tokens \/ Copy/i }));
    fireEvent.click(screen.getByRole('button', { name: /\+ 1\/1 Faerie/i }));
    expect(screen.getByText('Faerie')).toBeInTheDocument();

    // 4. Claim Monarch + Create Emblem -> renders live in PlayerMarkersBar!
    fireEvent.click(within(toolbar).getByRole('button', { name: /Markers & Counters/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Monarch$/i }));
    expect(screen.getByTestId('player-markers-p1')).toHaveTextContent(/Monarch/i);

    fireEvent.change(screen.getByPlaceholderText(/Emblem name/i), {
      target: { value: 'Kaito Emblem' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Emblem/i }));
    expect(screen.getByTestId('player-markers-p1')).toHaveTextContent(/Emblem: Kaito Emblem/i);

    // 5. Right-click the created Faerie token -> Turn Face-Down (2/2) -> updates live DOM!
    const yourBoard = screen.getByLabelText('Your Battlefield');
    fireEvent.contextMenu(within(yourBoard).getByTitle(/^Faerie$/i));
    fireEvent.click(within(screen.getByTestId('card-context-menu')).getByRole('menuitem', { name: /Turn Face-Down \(2\/2\)/i }));
    expect(within(yourBoard).getByText('2/2 FD')).toBeInTheDocument();

    // 6. Clickable Phase Rail jump to Declare Attackers -> updates real engine step!
    const phaseNav = screen.getByRole('navigation', { name: /Turn Phases/i });
    fireEvent.click(within(phaseNav).getByRole('button', { name: /^Attackers$/i }));
    expect(within(phaseNav).getByRole('button', { name: /^Attackers$/i })).toHaveAttribute('aria-current', 'step');

    // 7. Right-click Opponent's Library -> Peek Top 3 -> active Peek modal opens with real cards!
    fireEvent.contextMenu(screen.getByRole('button', { name: /^L \d+$/i }));
    fireEvent.click(within(screen.getByTestId('library-context-menu')).getByRole('menuitem', { name: /Peek Top 3/i }));
    const peekModal = screen.getByRole('dialog', { name: /Peek Forest's Library/i });
    expect(peekModal).toBeInTheDocument();
    fireEvent.click(within(peekModal).getByRole('button', { name: /^Done$/i }));
    expect(screen.queryByRole('dialog', { name: /Peek Forest's Library/i })).not.toBeInTheDocument();
  });

  it('renders all peeked cards in ManualPeekModal under redacted multiplayer state (redactGameStateForPublic + mergePrivateView)', () => {
    const deck = makeTestDeck();
    let state = createSandboxGame({
      roomId: 'mp-peek-room',
      players: [
        { id: 'p1', uid: 'p1', name: 'Ben', isBot: false, deck, clearOpeningHand: false },
        { id: 'p2', uid: 'p2', name: 'Forest', isBot: false, deck, clearOpeningHand: false },
      ],
      settings: { ...DEFAULT_GAME_SETTINGS, rulesMode: 'full_manual' },
    });

    const expectedTop3Ids = state.zones.libraries.p1.slice(0, 3);
    const expectedTop3Names = expectedTop3Ids.map((id) => state.cards[id].card.name);

    // Non-host player p2 peeks top 3 of opponent p1's library
    const peekRes = applyAction(state, {
      type: 'MANUAL_PEEK_LIBRARY',
      playerId: 'p2',
      targetPlayerId: 'p1',
      zone: 'library',
      count: 3,
      from: 'top',
    });
    expect(peekRes.ok).toBe(true);
    if (!peekRes.ok) return;
    state = peekRes.state;

    // Redact public state & merge p2's private view (exact multiplayer client pipeline)
    const { publicState, privateViews } = redactGameStateForPublic(state);
    const p2ClientState = mergePrivateView(publicState, privateViews.p2);

    // Verify library zone array truly contains hidden placeholders, not real IDs
    expect(p2ClientState.zones.libraries.p1.every((id) => id.startsWith('hidden_lib_'))).toBe(true);

    const onDispatch = vi.fn();
    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={p2ClientState}
        myPlayerId="p2"
        isHost={false}
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const peekModal = screen.getByRole('dialog', { name: /Peek Ben's Library/i });
    expect(peekModal).toBeInTheDocument();
    expect(within(peekModal).queryByText(/No remaining cards/i)).not.toBeInTheDocument();
    expect(within(peekModal).getByText(/Ben's Library \(3\)/i)).toBeInTheDocument();

    for (const cardName of expectedTop3Names) {
      expect(within(peekModal).getAllByText(cardName).length).toBeGreaterThanOrEqual(1);
    }

    // Clicking Field on the first peeked card dispatches MANUAL_MOVE_CARD with the real instanceId
    fireEvent.click(within(peekModal).getAllByRole('button', { name: /^Field$/i })[0]);
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p2',
        instanceId: expectedTop3Ids[0],
        toZone: 'battlefield',
        toOwnerId: 'p2',
      }),
    );
  });

  it('handles MDFC Spell//Land clicks, Adventure Creature drags, Full-Manual toolbar Hide/Show, hidden face-down clones, Keep Counters on command/GY, and redacted Exile copy', () => {
    const state = buildManualState();

    // Add an MDFC Spell//Land, an Adventure Creature, a pure Land, and a pure Instant to p1's hand
    const mdfcSpellLand = makeInstance(
      'c-hand-mdfc',
      makeCard({
        name: 'Malakir Rebirth // Malakir Mire',
        manaCost: '{B}',
        cmc: 1,
        typeLine: 'Instant // Land',
        layout: 'modal_dfc',
        cardFaces: [
          {
            name: 'Malakir Rebirth',
            manaCost: '{B}',
            typeLine: 'Instant',
            oracleText: 'Choose target creature.',
          },
          {
            name: 'Malakir Mire',
            manaCost: '',
            typeLine: 'Land',
            oracleText: 'Malakir Mire enters tapped.',
          },
        ],
      }),
      'p1',
      'hand',
    );

    const adventureCreature = makeInstance(
      'c-hand-adventure',
      makeCard({
        name: 'Brazen Borrower // Petty Theft',
        manaCost: '{1}{U}{U}',
        cmc: 3,
        typeLine: 'Creature — Faerie Rogue // Instant — Adventure',
        power: '3',
        toughness: '1',
        layout: 'adventure',
        cardFaces: [
          {
            name: 'Brazen Borrower',
            manaCost: '{1}{U}{U}',
            typeLine: 'Creature — Faerie Rogue',
            oracleText: 'Flash, flying',
            power: '3',
            toughness: '1',
          },
          {
            name: 'Petty Theft',
            manaCost: '{1}{U}',
            typeLine: 'Instant — Adventure',
            oracleText: 'Return target nonland permanent an opponent controls to its owner’s hand.',
          },
        ],
      }),
      'p1',
      'hand',
    );

    const pureLand = makeInstance(
      'c-hand-island',
      makeCard({
        name: 'Island',
        typeLine: 'Basic Land — Island',
      }),
      'p1',
      'hand',
      { automationTier: 'scripted' },
    );

    const pureInstant = makeInstance(
      'c-hand-counterspell',
      makeCard({
        name: 'Counterspell',
        manaCost: '{U}{U}',
        cmc: 2,
        typeLine: 'Instant',
      }),
      'p1',
      'hand',
      { automationTier: 'scripted' },
    );

    // Add an opponent's hidden face-down permanent on battlefield and an all-redacted opponent exile
    const hiddenOppMorph = makeInstance(
      'c-opp-morph',
      makeCard({ name: 'Hidden Card', typeLine: 'Unknown' }),
      'p2',
      'battlefield',
      { faceDown: true },
    );

    const hiddenOppExile = makeInstance(
      'c-opp-exile-fd',
      makeCard({ name: 'Hidden Card', typeLine: 'Unknown' }),
      'p2',
      'exile',
      { faceDown: true },
    );

    state.cards[mdfcSpellLand.instanceId] = mdfcSpellLand;
    state.cards[adventureCreature.instanceId] = adventureCreature;
    state.cards[pureLand.instanceId] = pureLand;
    state.cards[pureInstant.instanceId] = pureInstant;
    state.cards[hiddenOppMorph.instanceId] = hiddenOppMorph;
    state.cards[hiddenOppExile.instanceId] = hiddenOppExile;
    state.zones.hands.p1 = ['c-hand-mdfc', 'c-hand-adventure', 'c-hand-island', 'c-hand-counterspell'];
    state.zones.battlefield.push('c-opp-morph');
    state.zones.exile = ['c-opp-exile-fd'];

    const onDispatch = vi.fn();
    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const handDock = screen.getByLabelText('Mana Pool and Hand');

    // 1. Clicking MDFC Spell//Land in Full Manual -> CAST_SPELL (NOT PLAY_LAND)
    fireEvent.click(within(handDock).getByText('Malakir Rebirth // Malakir Mire'));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'c-hand-mdfc',
      fromZone: 'hand',
    });

    // 2. Clicking pure Land in Full Manual -> PLAY_LAND
    fireEvent.click(within(handDock).getByText('Island'));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'PLAY_LAND',
      playerId: 'p1',
      instanceId: 'c-hand-island',
    });

    // 3. Dragging Adventure Creature onto Battlefield -> MANUAL_MOVE_CARD (battlefield), NOT CAST_SPELL
    const yourBoard = screen.getByLabelText('Your Battlefield');
    const adventurePayload = JSON.stringify({
      source: 'hand',
      instanceId: 'c-hand-adventure',
      cardName: 'Brazen Borrower // Petty Theft',
      isLand: false,
    });
    fireEvent.drop(yourBoard, {
      dataTransfer: {
        getData: (mime: string) =>
          mime === 'application/x-bh-mtg-card' ? adventurePayload : '',
      },
    });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: 'c-hand-adventure',
      toZone: 'battlefield',
      toOwnerId: 'p1',
    });

    // 4. Dragging pure Instant onto Battlefield -> CAST_SPELL
    const instantPayload = JSON.stringify({
      source: 'hand',
      instanceId: 'c-hand-counterspell',
      cardName: 'Counterspell',
      isLand: false,
    });
    fireEvent.drop(yourBoard, {
      dataTransfer: {
        getData: (mime: string) =>
          mime === 'application/x-bh-mtg-card' ? instantPayload : '',
      },
    });
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'c-hand-counterspell',
      fromZone: 'hand',
      targets: undefined,
    });

    // 5. Opponent's hidden face-down permanent is clonable in ManualTabletopToolbar and labeled cleanly (no raw "Hidden Card")
    const toolbar = screen.getByTestId('manual-tabletop-toolbar');
    fireEvent.click(within(toolbar).getByRole('button', { name: /Tokens \/ Copy/i }));
    const cloneSelect = screen.getByLabelText('Permanent to clone');
    expect(cloneSelect.textContent).toContain('Face-Down Creature (2/2) (Forest)');
    expect(cloneSelect.textContent).not.toContain('Hidden Card');
    fireEvent.change(cloneSelect, { target: { value: 'c-opp-morph' } });
    fireEvent.click(screen.getByRole('button', { name: /^Create Copy$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_CLONE_PERMANENT',
        instanceId: 'c-opp-morph',
      }),
    );

    // 6. Hide Bar in TabletopAssistDrawer genuinely collapses ManualTabletopToolbar in Full Manual mode, and Manual Bar re-opens it
    fireEvent.click(screen.getByTitle(/Open Tabletop Assist manual controls/i));
    const drawer = screen.getByLabelText('Tabletop Assist Controls');
    fireEvent.click(within(drawer).getByRole('button', { name: /Hide Bar/i }));
    expect(screen.queryByTestId('manual-tabletop-toolbar')).not.toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /Manual Bar/i }));
    expect(screen.getByTestId('manual-tabletop-toolbar')).toBeInTheDocument();

    // 7. Keep Counters checkbox is visible in Move Card tab for Graveyard & Command Zone (Skullbriar)
    fireEvent.click(within(drawer).getByRole('button', { name: /^Move Card$/i }));
    fireEvent.click(within(drawer).getByRole('button', { name: /^command$/i }));
    expect(within(drawer).getByLabelText(/Keep Counters/i)).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /^graveyard$/i }));
    expect(within(drawer).getByLabelText(/Keep Counters/i)).toBeInTheDocument();
    fireEvent.click(within(drawer).getByLabelText(/Keep Counters/i));
    // Also confirm no raw "Hidden Card" string leaks in TabletopAssistDrawer dropdowns
    expect(drawer.textContent).not.toContain('Hidden Card');

    // 8. Redacted opponent Exile shows exile-specific privacy copy (never "Library order is hidden")
    fireEvent.click(screen.getByRole('button', { name: /Ex 1/i }));
    expect(screen.getByText(/Hidden Exile \(1 cards\)/i)).toBeInTheDocument();
    expect(screen.getByText(/exiled cards are face-down and hidden/i)).toBeInTheDocument();
    expect(screen.queryByText(/Library order is hidden/i)).not.toBeInTheDocument();
  });

  it('supports fdtomlin Full Manual UI controls: Curse chips on PlayerMarkersBar, MDFC Play Back Face, Clone Variants, Color/Type/Abilities presets, Return Control to Owner, non-top Stack Copy/Bounce, Peek Exile & Queue Extra Turn', () => {
    const state = buildManualState();

    // 1. Add a Curse attached to opponent p2, a stolen permanent owned by p2 controlled by p1, and an MDFC (Valki // Tibalt) in hand
    const curseCard = makeCard({
      name: 'Curse of Exhaustion',
      manaCost: '{2}{W}{W}',
      cmc: 4,
      typeLine: 'Enchantment — Aura Curse',
      oracleText: 'Enchant player\nEnchanted player can’t cast more than one spell each turn.',
      colors: ['W'],
      colorIdentity: ['W'],
    });
    const valkiCard = makeCard({
      name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Legendary Creature — God // Legendary Planeswalker — Tibalt',
      oracleText: '',
      colors: ['B'],
      colorIdentity: ['B', 'R'],
      layout: 'modal_dfc',
      cardFaces: [
        {
          name: 'Valki, God of Lies',
          manaCost: '{1}{B}',
          typeLine: 'Legendary Creature — God',
          oracleText: 'When Valki enters, each opponent reveals their hand.',
          power: '2',
          toughness: '1',
          colors: ['B'],
        },
        {
          name: 'Tibalt, Cosmic Impostor',
          manaCost: '{5}{B}{R}',
          typeLine: 'Legendary Planeswalker — Tibalt',
          oracleText: 'As Tibalt enters, you get an emblem.',
          loyalty: '5',
          colors: ['B', 'R'],
        },
      ],
    });
    const stolenCard = makeCard({
      name: 'Smothering Tithe',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent draws a card, that player may pay {2}.',
      colors: ['W'],
      colorIdentity: ['W'],
    });

    state.cards['c-curse-ex'] = makeInstance('c-curse-ex', curseCard, 'p1', 'battlefield', {
      attachedTo: 'p2',
    });
    state.cards['c-stolen-tithe'] = makeInstance('c-stolen-tithe', stolenCard, 'p2', 'battlefield', {
      controllerId: 'p1',
    });
    state.cards['c-hand-valki'] = makeInstance('c-hand-valki', valkiCard, 'p1', 'hand');
    state.zones.battlefield.push('c-curse-ex', 'c-stolen-tithe');
    state.zones.hands.p1.push('c-hand-valki');

    // Add 2 spells on the stack so we can verify NON-TOP stack item Copy & Hand bounce buttons!
    state.stack = [
      {
        id: 'stk-bottom-1',
        kind: 'spell',
        sourceInstanceId: 'c-hand-sprite',
        controllerId: 'p1',
        cardName: 'Cyclonic Rift',
        targets: [],
        automationTier: 'manual',
        compiledEffects: [],
        requiresManualResolution: true,
        createdAtTurn: 3,
      },
      {
        id: 'stk-top-2',
        kind: 'spell',
        sourceInstanceId: 'c-maralen',
        controllerId: 'p2',
        cardName: 'Counterspell',
        targets: [],
        automationTier: 'manual',
        compiledEffects: [],
        requiresManualResolution: true,
        createdAtTurn: 3,
      },
    ];

    const onDispatch = vi.fn<(action: GameAction) => void>();
    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    // A. Curse attached to player p2 renders visibly in PlayerMarkersBar!
    const curseChip = screen.getByTestId('player-curse-p2-c-curse-ex');
    expect(curseChip).toHaveTextContent('Curse of Exhaustion');

    // B. Right-click Valki // Tibalt in Hand -> 1-click Play Back Face (Tibalt, Cosmic Impostor) dispatches activeFaceIndex: 1
    const handDock = screen.getByLabelText('Mana Pool and Hand');
    fireEvent.contextMenu(within(handDock).getByText('Valki, God of Lies // Tibalt, Cosmic Impostor'));
    const valkiMenu = screen.getByTestId('card-context-menu');
    fireEvent.click(within(valkiMenu).getByRole('menuitem', { name: /^Play Back Face \(Tibalt, Cosmic Impostor\)$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MOVE_CARD',
        playerId: 'p1',
        instanceId: 'c-hand-valki',
        toZone: 'battlefield',
        toOwnerId: 'p1',
        activeFaceIndex: 1,
      }),
    );

    // C. Right-click battlefield permanent -> Clone Variants -> 1/1 Token Copy (Offspring / Zinnia)
    const yourBoard = screen.getByLabelText('Your Battlefield');
    fireEvent.contextMenu(within(yourBoard).getByTitle(/^Maralen, Fae Ascendant/i));
    let ctxMenu = screen.getByTestId('card-context-menu');
    fireEvent.click(within(ctxMenu).getByRole('button', { name: /Clone Variants/i }));
    fireEvent.click(within(ctxMenu).getByRole('button', { name: /1\/1 Token Copy \(Offspring \/ Zinnia\)/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_CLONE_PERMANENT',
        playerId: 'p1',
        instanceId: 'c-maralen',
        basePowerOverride: 1,
        baseToughnessOverride: 1,
      }),
    );

    // D. Right-click battlefield permanent -> Color, Type & Abilities -> +Artifact & Lose Abilities
    fireEvent.contextMenu(within(yourBoard).getByTitle(/^Maralen, Fae Ascendant/i));
    ctxMenu = screen.getByTestId('card-context-menu');
    fireEvent.click(within(ctxMenu).getByRole('button', { name: /Color, Type & Abilities/i }));
    fireEvent.click(within(ctxMenu).getByRole('button', { name: /^\+Artifact$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MODIFY_CHARACTERISTICS',
        playerId: 'p1',
        instanceId: 'c-maralen',
        addTypes: ['Artifact'],
      }),
    );
    fireEvent.click(within(ctxMenu).getByRole('button', { name: /Lose Abilities/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MODIFY_CHARACTERISTICS',
        playerId: 'p1',
        instanceId: 'c-maralen',
        abilitiesRemoved: true,
      }),
    );

    // E. Non-top stack item (#1 Cyclonic Rift) exposes Copy & Hand buttons with explicit stackItemId!
    const bottomStackCard = document.querySelector('[data-stack-id="stk-bottom-1"]') as HTMLElement;
    expect(bottomStackCard).toBeTruthy();
    fireEvent.click(within(bottomStackCard).getByRole('button', { name: /^Copy$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_CLONE_PERMANENT',
      playerId: 'p1',
      stackItemId: 'stk-bottom-1',
      controllerId: 'p1',
    });
    fireEvent.click(within(bottomStackCard).getByRole('button', { name: /^Hand$/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_RESOLVE_TOP_STACK',
      playerId: 'p1',
      mode: 'to_hand',
      stackItemId: 'stk-bottom-1',
    });

    // F. TabletopAssistDrawer -> Card Mods -> select stolen Smothering Tithe -> Return Control to Owner + Darksteel Insect preset
    fireEvent.click(screen.getByTitle(/Open Tabletop Assist manual controls/i));
    const drawer = screen.getByLabelText('Tabletop Assist Controls');
    fireEvent.click(within(drawer).getByRole('button', { name: /Card Mods/i }));
    fireEvent.change(within(drawer).getByLabelText(/Selected card or permanent/i), {
      target: { value: 'c-stolen-tithe' },
    });
    fireEvent.click(within(drawer).getByRole('button', { name: /Return Control to Owner \(Forest\)/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: 'c-stolen-tithe',
      toZone: 'battlefield',
      toOwnerId: 'p2',
    });

    fireEvent.click(within(drawer).getByRole('button', { name: /^Darksteel Insect$/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_MODIFY_CHARACTERISTICS',
        playerId: 'p1',
        instanceId: 'c-stolen-tithe',
        colors: [],
        typeLineOverride: 'Artifact Creature — Insect',
        abilitiesRemoved: true,
        basePower: 0,
        baseToughness: 1,
        grantKeywords: ['Indestructible'],
      }),
    );

    // G. ManualTabletopToolbar: Peek Exile (Incl. Face-Down) & Queue Extra Turn
    const toolbar = screen.getByTestId('manual-tabletop-toolbar');
    fireEvent.click(within(toolbar).getByRole('button', { name: /Library & Hand/i }));
    fireEvent.click(screen.getByRole('button', { name: /Peek Exile \(Incl\. Face-Down\)/i }));
    expect(onDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_PEEK_LIBRARY',
        playerId: 'p1',
        zone: 'exile',
        count: 'all',
      }),
    );

    fireEvent.click(within(toolbar).getByRole('button', { name: /Phase \/ Turn/i }));
    fireEvent.click(screen.getByRole('button', { name: /Queue Extra Turn/i }));
    expect(onDispatch).toHaveBeenCalledWith({
      type: 'MANUAL_PASS_TURN',
      playerId: 'p1',
      nextActivePlayerId: 'p1',
      queueExtraTurnOnly: true,
    });
  });

  it('renders live manual Color/Type/Ability-Loss badges on BattlefieldCard and RightSidebar Card Inspector against the real reducer', () => {
    const deck = makeTestDeck();
    let initial = createSandboxGame({
      roomId: 'live-char-overrides',
      players: [
        { id: 'p1', uid: 'p1', name: 'Ben', isBot: false, deck, clearOpeningHand: false },
        { id: 'p2', uid: 'p2', name: 'Forest', isBot: false, deck, clearOpeningHand: false },
      ],
      settings: { ...DEFAULT_GAME_SETTINGS, rulesMode: 'full_manual' },
    });
    const cmdId = initial.players[0].commanders[0];
    const moveRes = applyAction(initial, {
      type: 'MANUAL_MOVE_CARD',
      playerId: 'p1',
      instanceId: cmdId,
      toZone: 'battlefield',
      toOwnerId: 'p1',
    });
    expect(moveRes.ok).toBe(true);
    if (!moveRes.ok) return;
    initial = moveRes.state;

    function LiveOverrideHarness() {
      const [gs, setGs] = useState<GameState>(initial);
      return (
        <GameTableView
          room={buildManualRoom('full_manual')}
          gameState={gs}
          myPlayerId="p1"
          isHost
          onDispatchAction={(action) => {
            setGs((prev) => {
              const res = applyAction(prev, action);
              return res.ok ? res.state : prev;
            });
          }}
          onExitGame={vi.fn()}
        />
      );
    }

    render(<LiveOverrideHarness />);

    // Open Tabletop Assist -> Card Mods -> apply Darksteel Insect preset to Maralen via real engine!
    fireEvent.click(screen.getByTitle(/Open Tabletop Assist manual controls/i));
    const drawer = screen.getByLabelText('Tabletop Assist Controls');
    fireEvent.click(within(drawer).getByRole('button', { name: /Card Mods/i }));
    fireEvent.click(within(drawer).getByRole('button', { name: /^Darksteel Insect$/i }));

    // Verify BattlefieldCard live badges (No Abilities, Colorless, Artifact Creature — Insect) persist cleanly!
    const yourBoard = screen.getByLabelText('Your Battlefield');
    expect(within(yourBoard).getByText('No Abilities')).toBeInTheDocument();
    expect(within(yourBoard).getByText('Colorless')).toBeInTheDocument();
    expect(within(yourBoard).getAllByText('Artifact Creature — Insect').length).toBeGreaterThanOrEqual(1);

    // Close drawer, click card to inspect -> Card Inspector renders "Loses all abilities" banner & overridden type line!
    fireEvent.click(within(drawer).getByRole('button', { name: /Close Tabletop Assist/i }));
    fireEvent.click(within(yourBoard).getByTitle(/^Maralen, Fae Ascendant/i));
    expect(screen.getAllByText(/^Loses all abilities$/i).length).toBeGreaterThanOrEqual(1);
  });

  it('enforces Round 1 UI regression invariants: strict MDFC-only Play Back Face, arena badges, auto-mode stack gating, host-unredacted face-down privacy, mixed Exile Peek, Golos/Forest colorless toggles, Frog EOT expiry & Reset Characteristics, and dedicated zone sorting', () => {
    const state = buildManualState();

    // Add single-faced, Adventure, Split, Transform DFC, and non-permanent-back MDFC to p1's hand
    const adventureCard = makeCard({
      name: 'Brazen Borrower // Petty Theft',
      manaCost: '{1}{U}{U}',
      cmc: 3,
      typeLine: 'Creature — Faerie Rogue // Instant — Adventure',
      layout: 'adventure',
      cardFaces: [
        { name: 'Brazen Borrower', manaCost: '{1}{U}{U}', typeLine: 'Creature — Faerie Rogue', oracleText: 'Flash', power: '3', toughness: '1' },
        { name: 'Petty Theft', manaCost: '{1}{U}', typeLine: 'Instant — Adventure', oracleText: 'Bounce' },
      ],
    });
    const splitCard = makeCard({
      name: 'Fire // Ice',
      manaCost: '{1}{R} // {1}{U}',
      cmc: 4,
      typeLine: 'Instant // Instant',
      layout: 'split',
      cardFaces: [
        { name: 'Fire', manaCost: '{1}{R}', typeLine: 'Instant', oracleText: '2 damage' },
        { name: 'Ice', manaCost: '{1}{U}', typeLine: 'Instant', oracleText: 'Tap' },
      ],
    });
    const nonPermMdfc = makeCard({
      name: 'Rowan, Scholar of Sparks // Will, Scholar of Frost',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Instant // Sorcery',
      layout: 'modal_dfc',
      cardFaces: [
        { name: 'Front Instant', manaCost: '{1}{R}', typeLine: 'Instant', oracleText: 'Deal 2' },
        { name: 'Back Sorcery', manaCost: '{2}{U}', typeLine: 'Sorcery', oracleText: 'Draw 2' },
      ],
    });
    const forestCard = makeCard({
      name: 'Forest',
      typeLine: 'Basic Land — Forest',
      oracleText: '({T}: Add {G}.)',
      colors: [],
      colorIdentity: ['G'],
    });
    const solRingCard = makeCard({
      name: 'Sol Ring',
      manaCost: '{1}',
      cmc: 1,
      typeLine: 'Artifact',
      oracleText: '{T}: Add {C}{C}.',
      colors: [],
      colorIdentity: [],
    });
    const stolenCard = makeCard({
      name: 'Rhystic Study',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent casts a spell, you may draw a card.',
      colors: ['U'],
      colorIdentity: ['U'],
    });

    state.cards['c-hand-adv'] = makeInstance('c-hand-adv', adventureCard, 'p1', 'hand');
    state.cards['c-hand-split'] = makeInstance('c-hand-split', splitCard, 'p1', 'hand');
    state.cards['c-hand-nonperm-mdfc'] = makeInstance('c-hand-nonperm-mdfc', nonPermMdfc, 'p1', 'hand');
    state.cards['c-bf-forest'] = makeInstance('c-bf-forest', forestCard, 'p1', 'battlefield');
    state.cards['c-bf-sol'] = makeInstance('c-bf-sol', solRingCard, 'p1', 'battlefield');
    state.cards['c-bf-stolen'] = makeInstance('c-bf-stolen', stolenCard, 'p2', 'battlefield', {
      controllerId: 'p1',
      notes: '__manual_no_abilities:1',
    });
    state.zones.hands.p1.push('c-hand-adv', 'c-hand-split', 'c-hand-nonperm-mdfc');
    state.zones.battlefield.push('c-bf-forest', 'c-bf-sol', 'c-bf-stolen');

    // Stack with 1 triggered ability + 1 spell copy + 1 real spell -> Hand button MUST ONLY show on real non-copy spell!
    state.stack = [
      {
        id: 'stk-real-spell',
        kind: 'spell',
        sourceInstanceId: 'c-hand-sprite',
        controllerId: 'p1',
        cardName: 'Spellstutter Sprite',
        targets: [],
        automationTier: 'manual',
        compiledEffects: [],
        requiresManualResolution: true,
        createdAtTurn: 3,
      },
      {
        id: 'stk-spell-copy',
        kind: 'spell',
        sourceInstanceId: 'c-copy-src',
        controllerId: 'p1',
        cardName: 'Spellstutter Sprite Copy',
        targets: [],
        automationTier: 'manual',
        compiledEffects: [],
        requiresManualResolution: true,
        isCopy: true,
        createdAtTurn: 3,
      },
      {
        id: 'stk-trigger',
        kind: 'triggered_ability',
        sourceInstanceId: 'c-maralen',
        controllerId: 'p1',
        cardName: 'Maralen Trigger',
        abilityText: 'Draw a card.',
        targets: [],
        automationTier: 'manual',
        compiledEffects: [],
        requiresManualResolution: true,
        createdAtTurn: 3,
      },
    ];

    // 1. Verify strict MDFC-only Play Back Face (negative tests on single-faced, Adventure, Split, non-permanent MDFC)
    const onDispatch = vi.fn();
    const { rerender } = render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={state}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );

    const handDock = screen.getByLabelText('Mana Pool and Hand');
    for (const label of [
      'Spellstutter Sprite',
      'Brazen Borrower // Petty Theft',
      'Fire // Ice',
      'Rowan, Scholar of Sparks // Will, Scholar of Frost',
    ]) {
      fireEvent.contextMenu(within(handDock).getByText(label));
      const menu = screen.getByTestId('card-context-menu');
      expect(within(menu).queryByRole('menuitem', { name: /Play Back Face/i })).not.toBeInTheDocument();
      fireEvent.click(within(menu).getByLabelText('Close card menu'));
    }

    // 2. Stack `Hand` button appears ONLY on real non-copy spell, NOT on spell copy or triggered ability!
    const realSpellEl = document.querySelector('[data-stack-id="stk-real-spell"]') as HTMLElement;
    const copySpellEl = document.querySelector('[data-stack-id="stk-spell-copy"]') as HTMLElement;
    const triggerEl = document.querySelector('[data-stack-id="stk-trigger"]') as HTMLElement;
    expect(within(realSpellEl).getByRole('button', { name: /^Hand$/i })).toBeInTheDocument();
    expect(within(copySpellEl).queryByRole('button', { name: /^Hand$/i })).not.toBeInTheDocument();
    expect(within(triggerEl).queryByRole('button', { name: /^Hand$/i })).not.toBeInTheDocument();

    // 3. RightSidebar Card Inspector renders Owner/Ctrl AND struck-through Oracle text when abilities are removed!
    const yourBoard = screen.getByLabelText('Your Battlefield');
    fireEvent.click(within(yourBoard).getByTitle(/^Rhystic Study/i));
    expect(screen.getByText(/Owner: Forest \(Ctrl: Ben\)/i)).toBeInTheDocument();
    const oracleEl = screen.getByText(/Whenever an opponent casts a spell/i).closest('.line-through');
    expect(oracleEl).toBeTruthy();

    // 4. In `rulesMode: 'auto'`, non-top stack item does NOT render manual Copy/Hand/Counter buttons!
    const autoState: GameState = {
      ...state,
      settings: { ...state.settings, rulesMode: 'auto' },
    };
    rerender(
      <GameTableView
        room={buildManualRoom('auto')}
        gameState={autoState}
        myPlayerId="p1"
        isHost
        onDispatchAction={onDispatch}
        onExitGame={vi.fn()}
      />,
    );
    const autoBottomStack = document.querySelector('[data-stack-id="stk-real-spell"]') as HTMLElement;
    expect(within(autoBottomStack).queryByRole('button', { name: /^Copy$/i })).not.toBeInTheDocument();
    expect(within(autoBottomStack).queryByRole('button', { name: /^Hand$/i })).not.toBeInTheDocument();
    cleanup();

    // 5. BattlefieldCard `cardStyle="arena"` renders No Abilities, Colorless & Type Override badges cleanly!
    const arenaState = buildManualState();
    arenaState.cards['c-maralen'] = {
      ...arenaState.cards['c-maralen'],
      notes: '__manual_colors:NONE | __manual_typeline:Artifact Creature — Insect | __manual_no_abilities:1',
    };
    render(
      <BattlefieldCard
        gameState={arenaState}
        instance={arenaState.cards['c-maralen']}
        myPlayerId="p1"
        isOwnPermanent
        cardStyle="arena"
        onInspectHover={vi.fn()}
        onInspectPin={vi.fn()}
        onDispatchAction={vi.fn()}
      />,
    );
    expect(screen.getByText('No Abilities')).toBeInTheDocument();
    expect(screen.getByText('Colorless')).toBeInTheDocument();
    const arenaTypeBadges = screen.getAllByText('Artifact Creature — Insect');
    expect(arenaTypeBadges.length).toBeGreaterThanOrEqual(1);
    cleanup();

    // 6. PlayerMarkersBar: host-unredacted face-down Curse NEVER leaks card name or oracleText, and chip is an interactive button!
    const curseState = buildManualState();
    const secretCurse = makeCard({
      name: 'Secret Curse of Doom',
      typeLine: 'Enchantment — Aura Curse',
      oracleText: 'Super secret oracle text.',
    });
    curseState.cards['c-fd-curse'] = makeInstance('c-fd-curse', secretCurse, 'p2', 'battlefield', {
      attachedTo: 'p1',
      faceDown: true,
    });
    curseState.zones.battlefield.push('c-fd-curse');
    const onPin = vi.fn();
    render(
      <PlayerMarkersBar
        gameState={curseState}
        player={curseState.players[0]}
        onInspectPin={onPin}
      />,
    );
    const fdCurseBtn = screen.getByTestId('player-curse-p1-c-fd-curse');
    expect(fdCurseBtn.tagName).toBe('BUTTON');
    expect(fdCurseBtn).toHaveTextContent('Face-Down Permanent');
    expect(fdCurseBtn.textContent).not.toContain('Secret Curse of Doom');
    expect(fdCurseBtn.getAttribute('title') ?? '').not.toContain('Secret Curse of Doom');
    expect(fdCurseBtn.getAttribute('title') ?? '').not.toContain('Super secret oracle text');
    fireEvent.click(fdCurseBtn);
    expect(onPin).toHaveBeenCalledWith('c-fd-curse');
    cleanup();

    // 7. Host-unredacted OpponentBoardModal & ZoneViewerModal mask opponent private face-down exile + mixed Exile shows Peek button!
    const exileState = buildManualState();
    const oppPrivateExile = makeCard({
      name: 'Demonic Tutor',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Search your library for a card.',
    });
    const oppFaceUpExile = makeCard({
      name: 'Swords to Plowshares',
      manaCost: '{W}',
      cmc: 1,
      typeLine: 'Instant',
      oracleText: 'Exile target creature.',
    });
    exileState.cards['c-opp-priv-ex'] = makeInstance('c-opp-priv-ex', oppPrivateExile, 'p2', 'exile', {
      faceDown: true,
      visibleToPlayerIds: ['p2'], // Private to p2 ONLY — host p1 must NOT see it!
    });
    exileState.cards['c-opp-pub-ex'] = makeInstance('c-opp-pub-ex', oppFaceUpExile, 'p2', 'exile');
    exileState.zones.exile = ['c-opp-priv-ex', 'c-opp-pub-ex'];

    const onExileDispatch = vi.fn();
    render(
      <ZoneViewerModal
        gameState={exileState}
        playerId="p2"
        zone="exile"
        myPlayerId="p1"
        onInspectHover={vi.fn()}
        onInspectPin={vi.fn()}
        onDispatchAction={onExileDispatch}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByText('Swords to Plowshares')).toBeInTheDocument();
    expect(screen.getByText('Face-Down Card (Hidden)')).toBeInTheDocument();
    expect(screen.queryByText('Demonic Tutor')).not.toBeInTheDocument();
    // Mixed face-up + face-down Exile still exposes Peek Face-Down Exile in header!
    fireEvent.click(screen.getByRole('button', { name: /Peek Face-Down Exile/i }));
    expect(onExileDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MANUAL_PEEK_LIBRARY',
        playerId: 'p1',
        targetPlayerId: 'p2',
        zone: 'exile',
        count: 'all',
      }),
    );
    cleanup();

    render(
      <OpponentBoardModal
        gameState={exileState}
        opponentId="p2"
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
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Exile \(2\)/i }));
    expect(screen.getByText('Swords to Plowshares')).toBeInTheDocument();
    expect(screen.getByText('Face-Down Card (Hidden)')).toBeInTheDocument();
    expect(screen.queryByText('Demonic Tutor')).not.toBeInTheDocument();
    cleanup();

    // 8. Live TabletopAssistDrawer: Forest/Golos starts colorless (NOT green!), 1/1 Blue Frog (EOT) expires on Pass Turn, Reset Characteristics fully restores Sol Ring!
    const liveDeck: Deck = {
      ...makeTestDeck(),
      cards: [
        { cardName: 'Forest', quantity: 10, categories: ['Lands'], card: forestCard },
        { cardName: 'Sol Ring', quantity: 2, categories: ['Ramp'], card: solRingCard },
      ],
    };
    let liveInit = createSandboxGame({
      roomId: 'live-r1-regressions',
      players: [
        { id: 'p1', uid: 'p1', name: 'Ben', isBot: false, deck: liveDeck, clearOpeningHand: false },
        { id: 'p2', uid: 'p2', name: 'Forest', isBot: false, deck: liveDeck, clearOpeningHand: false },
      ],
      settings: { ...DEFAULT_GAME_SETTINGS, rulesMode: 'full_manual' },
    });
    const fId = Object.values(liveInit.cards).find((c) => c.ownerId === 'p1' && c.card.name === 'Forest')!.instanceId;
    const sId = Object.values(liveInit.cards).find((c) => c.ownerId === 'p1' && c.card.name === 'Sol Ring')!.instanceId;
    const mId = liveInit.players[0].commanders[0];
    for (const cid of [fId, sId, mId]) {
      const r = applyAction(liveInit, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: cid, toZone: 'battlefield', toOwnerId: 'p1' });
      if (r.ok) liveInit = r.state;
    }

    function LiveR1Harness() {
      const [gs, setGs] = useState<GameState>(liveInit);
      return (
        <GameTableView
          room={buildManualRoom('full_manual')}
          gameState={gs}
          myPlayerId="p1"
          isHost
          onDispatchAction={(action) => {
            setGs((prev) => {
              const res = applyAction(prev, action);
              return res.ok ? res.state : prev;
            });
          }}
          onExitGame={vi.fn()}
        />
      );
    }

    render(<LiveR1Harness />);
    fireEvent.click(screen.getByTitle(/Open Tabletop Assist manual controls/i));
    const drawer = screen.getByLabelText('Tabletop Assist Controls');
    fireEvent.click(within(drawer).getByRole('button', { name: /Card Mods/i }));

    // Select Forest -> Color toggle for G must NOT be pressed (Forest is colorless despite G colorIdentity!)
    fireEvent.change(within(drawer).getByLabelText(/Selected card or permanent/i), { target: { value: fId } });
    expect(within(drawer).getByTitle('Toggle G color')).toHaveAttribute('aria-pressed', 'false');

    // Select Sol Ring -> Darksteel Insect -> Reset Characteristics -> back to non-creature Artifact!
    fireEvent.change(within(drawer).getByLabelText(/Selected card or permanent/i), { target: { value: sId } });
    fireEvent.click(within(drawer).getByRole('button', { name: /^Darksteel Insect$/i }));
    expect(within(screen.getByLabelText('Your Battlefield')).getByText('No Abilities')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /Reset Characteristics/i }));
    expect(within(screen.getByLabelText('Your Battlefield')).queryByText('No Abilities')).not.toBeInTheDocument();

    // Select Maralen -> 1/1 Blue Frog (EOT) -> Pass Turn via toolbar -> Frog expires cleanly!
    fireEvent.change(within(drawer).getByLabelText(/Selected card or permanent/i), { target: { value: mId } });
    fireEvent.click(within(drawer).getByRole('button', { name: /^1\/1 Blue Frog \(EOT\)$/i }));
    expect(within(screen.getByLabelText('Your Battlefield')).getAllByText('Creature — Frog').length).toBeGreaterThanOrEqual(1);
    fireEvent.click(within(drawer).getByRole('button', { name: /Close Tabletop Assist/i }));
    const toolbar = screen.getByTestId('manual-tabletop-toolbar');
    fireEvent.click(within(toolbar).getByRole('button', { name: /Phase \/ Turn/i }));
    fireEvent.click(screen.getByRole('button', { name: /Pass Turn/i }));
    expect(within(screen.getByLabelText('Your Battlefield')).queryByText('Creature — Frog')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('Your Battlefield')).queryByText('No Abilities')).not.toBeInTheDocument();

    // 9. getDedicatedZoneCategory respects effective type overrides & MDFC back face!
    const moonAngel = makeInstance('z-moon', makeCard({ name: 'Serra Angel', typeLine: 'Creature — Angel' }), 'p1', 'battlefield', {
      notes: '__manual_typeline:Land',
    });
    const enduringNonCrea = makeInstance('z-end', makeCard({ name: 'Enduring Curiosity', typeLine: 'Enchantment Creature — Cat Glimmer' }), 'p1', 'battlefield', {
      notes: '__manual_rem_types:Creature',
    });
    const tibaltBack = makeInstance('z-tibalt', makeCard({
      name: 'Valki, God of Lies // Tibalt, Cosmic Impostor',
      typeLine: 'Legendary Creature — God // Legendary Planeswalker — Tibalt',
      layout: 'modal_dfc',
      cardFaces: [
        { name: 'Valki, God of Lies', typeLine: 'Legendary Creature — God', oracleText: '' },
        { name: 'Tibalt, Cosmic Impostor', typeLine: 'Legendary Planeswalker — Tibalt', oracleText: '' },
      ],
    }), 'p1', 'battlefield', { activeFaceIndex: 1 });
    expect(getDedicatedZoneCategory(moonAngel, 1)).toBe('lands');
    expect(getDedicatedZoneCategory(enduringNonCrea, 1)).toBe('enchantments');
    expect(getDedicatedZoneCategory(tibaltBack, 1)).toBe('other');
  });

  it('locks down host-client face-down privacy across RightSidebar, BattlefieldCard, CardContextMenu, PlayerMarkersBar, OpponentBoardModal & ZoneViewerModal, and expires Base Override label', () => {
    const hostFullState = buildManualState();

    // 1. Opponent's unredacted face-down Curse attached to host p1 (hostFullState has real card data!)
    const secretCurseCard = makeCard({
      name: 'Secret Curse of Doom',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Enchantment — Aura Curse',
      oracleText: 'Super secret curse oracle text.',
      colors: ['B'],
    });
    // 2. Opponent's unredacted face-down Morph permanent on battlefield
    const oppMorphCard = makeCard({
      name: 'Craterhoof Behemoth',
      manaCost: '{5}{G}{G}{G}',
      cmc: 8,
      typeLine: 'Creature — Beast',
      oracleText: 'Haste. Craterhoof secret text.',
      colors: ['G'],
      power: '5',
      toughness: '5',
    });
    // 3. Opponent's unredacted private face-down exiled creature (visibleToPlayerIds: ['p2'] ONLY!)
    const oppExiledCreature = makeCard({
      name: 'Elesh Norn, Grand Cenobite',
      manaCost: '{5}{W}{W}',
      cmc: 7,
      typeLine: 'Legendary Creature — Phyrexian Praetor',
      oracleText: 'Vigilance. Secret Elesh Norn text.',
      colors: ['W'],
      power: '4',
      toughness: '7',
    });
    // 4. Host p1's own face-down battlefield creature (p1 IS controller -> private peek allowed!)
    const ownMorphCard = makeCard({
      name: 'My Secret Morph',
      manaCost: '{2}{U}',
      cmc: 3,
      typeLine: 'Creature — Wizard',
      oracleText: 'Own secret morph text.',
      colors: ['U'],
      power: '2',
      toughness: '2',
    });

    hostFullState.cards['c-host-fd-curse'] = makeInstance('c-host-fd-curse', secretCurseCard, 'p2', 'battlefield', {
      controllerId: 'p2',
      faceDown: true,
      attachedTo: 'p1',
      note: 'Hidden curse note',
      visibleToPlayerIds: ['p2'],
    });
    hostFullState.cards['c-host-opp-morph'] = makeInstance('c-host-opp-morph', oppMorphCard, 'p2', 'battlefield', {
      controllerId: 'p2',
      faceDown: true,
      note: 'Secret Hoof note',
      visibleToPlayerIds: ['p2'],
    });
    hostFullState.cards['c-host-opp-exile-crea'] = makeInstance('c-host-opp-exile-crea', oppExiledCreature, 'p2', 'exile', {
      controllerId: 'p2',
      faceDown: true,
      note: 'Secret Exile Note',
      visibleToPlayerIds: ['p2'],
    });
    hostFullState.cards['c-host-own-morph'] = makeInstance('c-host-own-morph', ownMorphCard, 'p1', 'battlefield', {
      controllerId: 'p1',
      faceDown: true,
      visibleToPlayerIds: ['p1'],
    });
    // Also set an EXPIRED EOT base P/T override on c-maralen (turnNumber is 3, exp is 2!) to verify Base Override label clears!
    hostFullState.cards['c-maralen'] = {
      ...hostFullState.cards['c-maralen'],
      basePowerOverride: 1,
      baseToughnessOverride: 1,
      notes: '__manual_base_pt_exp:2',
    };

    hostFullState.zones.battlefield.push('c-host-fd-curse', 'c-host-opp-morph', 'c-host-own-morph');
    hostFullState.zones.exile.push('c-host-opp-exile-crea');

    // A. GameTableView: click opponent's face-down Curse chip in PlayerMarkersBar -> RightSidebar MUST NOT leak name, oracle text, or note!
    render(
      <GameTableView
        room={buildManualRoom('full_manual')}
        gameState={hostFullState}
        myPlayerId="p1"
        isHost
        onDispatchAction={vi.fn()}
        onExitGame={vi.fn()}
      />,
    );
    const curseChip = screen.getByTestId('player-curse-p1-c-host-fd-curse');
    expect(curseChip).toHaveTextContent('Face-Down Permanent');
    fireEvent.click(curseChip);
    expect(screen.queryByText(/Secret Curse of Doom/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Super secret curse oracle text/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Hidden curse note/i)).not.toBeInTheDocument();

    // Right-click Maralen -> Attach submenu MUST mask opponent's unredacted face-down Morph (never shows Craterhoof Behemoth!)
    const yourBoard = screen.getByLabelText('Your Battlefield');
    fireEvent.contextMenu(within(yourBoard).getByTitle(/^Maralen, Fae Ascendant/i));
    const ctxMenu = screen.getByTestId('card-context-menu');
    fireEvent.click(within(ctxMenu).getByRole('button', { name: /Attach \/ Detach/i }));
    expect(ctxMenu.textContent).not.toContain('Craterhoof Behemoth');
    expect(ctxMenu.textContent).not.toContain('Secret Curse of Doom');
    cleanup();

    // B. RightSidebar inspecting opponent's private face-down EXILED creature -> NEVER leaks name, oracle text, note, or 4/7 P/T!
    render(
      <RightSidebar
        gameState={hostFullState}
        myPlayerId="p1"
        canPassPriority={false}
        inspectedCardId="c-host-opp-exile-crea"
        isPinned
        isStackItemTargetable={() => false}
        isStackItemTargeted={() => false}
        onTargetStackItem={vi.fn()}
        onInspectHover={vi.fn()}
        onTogglePin={vi.fn()}
        onOpenTabletopAssist={vi.fn()}
        onDispatchAction={vi.fn()}
      />,
    );
    expect(screen.getByText('Face-Down Card (Hidden)')).toBeInTheDocument();
    expect(screen.getByText('Private face-down card')).toBeInTheDocument();
    expect(screen.queryByText(/Elesh Norn/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Secret Elesh Norn text/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Secret Exile Note/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/4\/7/)).not.toBeInTheDocument();
    cleanup();

    // C. RightSidebar inspecting expired EOT base P/T override -> displays "Base 4/5" (NOT "Base Override")!
    render(
      <RightSidebar
        gameState={hostFullState}
        myPlayerId="p1"
        canPassPriority={false}
        inspectedCardId="c-maralen"
        isPinned
        isStackItemTargetable={() => false}
        isStackItemTargeted={() => false}
        onTargetStackItem={vi.fn()}
        onInspectHover={vi.fn()}
        onTogglePin={vi.fn()}
        onOpenTabletopAssist={vi.fn()}
        onDispatchAction={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Base Override/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Base 4\/5/i)).toBeInTheDocument();
    cleanup();

    // D. BattlefieldCard on opponent's unredacted face-down Morph does NOT show private peek `Craterhoof Behemoth`,
    //    whereas host p1's OWN face-down Morph DOES show private peek `My Secret Morph`!
    render(
      <>
        <BattlefieldCard
          gameState={hostFullState}
          instance={hostFullState.cards['c-host-opp-morph']}
          myPlayerId="p1"
          isOwnPermanent={false}
          cardStyle="full"
          onInspectHover={vi.fn()}
          onInspectPin={vi.fn()}
          onDispatchAction={vi.fn()}
        />
        <BattlefieldCard
          gameState={hostFullState}
          instance={hostFullState.cards['c-host-own-morph']}
          myPlayerId="p1"
          isOwnPermanent
          cardStyle="full"
          onInspectHover={vi.fn()}
          onInspectPin={vi.fn()}
          onDispatchAction={vi.fn()}
        />
      </>,
    );
    expect(screen.queryByText(/Craterhoof Behemoth/i)).not.toBeInTheDocument();
    expect(screen.getByText(/My Secret Morph/i)).toBeInTheDocument();
    cleanup();

    // E. ZoneViewerModal & OpponentBoardModal suppress hover/pin on hidden face-down exile cards!
    const onHover = vi.fn();
    const onPin = vi.fn();
    render(
      <ZoneViewerModal
        gameState={hostFullState}
        playerId="p2"
        zone="exile"
        myPlayerId="p1"
        onInspectHover={onHover}
        onInspectPin={onPin}
        onDispatchAction={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const hiddenExileBtn = screen.getByText('Face-Down Card (Hidden)').closest('button') as HTMLElement;
    fireEvent.mouseEnter(hiddenExileBtn);
    fireEvent.click(hiddenExileBtn);
    expect(onHover).not.toHaveBeenCalledWith('c-host-opp-exile-crea');
    expect(onPin).not.toHaveBeenCalledWith('c-host-opp-exile-crea');
  });
});
