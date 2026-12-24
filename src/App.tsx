import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BotDifficulty,
  Deck,
  GameAction,
  GameRoom,
  GameState,
  PlayerPrivateView,
  PuzzleDefinition,
  PuzzleOutcome,
  QuickTablePingId,
  RoomActionIntent,
  RulesMode,
  UserProfile,
} from '@/types';
import {
  DEFAULT_GAME_SETTINGS,
  advanceOpponentPriority,
  applyAction,
  buildMatchRecordFromGame,
  checkPuzzleOutcome,
  createGame,
  createPuzzleGame,
  createSandboxGame,
  mergePrivateView,
  runBotLoop,
  shouldAutoPassPriority,
  shouldAutoSkipEmptyBeginningStep,
} from '@/engine';
import { ALL_PUZZLES, getDailyPuzzles, getPuzzleCardLookup } from '@/data';
import { deckService, roomService, statsService } from '@/services';
import { AuthGate } from '@/ui/auth/AuthGate';
import { AppShell, type AppTab } from '@/ui/layout/AppShell';
import { DeckbuilderView } from '@/ui/deckbuilder/DeckbuilderView';
import { LobbyView, type LobbyRoomNotice } from '@/ui/lobby/LobbyView';
import {
  PuzzlesView,
  isPuzzleSolved,
  loadPuzzleProgress,
  pickNextPuzzle,
  recordPuzzleSolved,
  type PuzzleProgress,
} from '@/ui/puzzles';
import { SandboxView, type SandboxLaunchConfig } from '@/ui/sandbox/SandboxView';
import { StatsView } from '@/ui/stats/StatsView';
import { GameTableView } from '@/ui/game';
import { useTableDisplayPrefs } from '@/ui/game/displayPrefs';

const BOT_NAMES = ['Aurelia Bot', 'Aesi Bot', 'Meren Bot', 'Niv-Mizzet Bot', 'Pod Bot'];

export function validateRoomActionIntent(
  room: GameRoom,
  intent: RoomActionIntent,
  hostState?: GameState | null
): { ok: true } | { ok: false; error: string } {
  if (!intent.senderUid || !intent.playerId || !intent.action || !intent.action.playerId) {
    return { ok: false, error: 'Unauthorized action sender' };
  }
  if (intent.roomId && intent.roomId !== room.id) {
    return { ok: false, error: 'Unauthorized action sender' };
  }
  const senderSeat = room.seats.find(
    (seat) => !seat.isBot && Boolean(seat.uid) && seat.uid === intent.senderUid
  );
  if (!senderSeat) {
    return { ok: false, error: 'Unauthorized action sender' };
  }
  if (intent.playerId !== senderSeat.playerId || intent.action.playerId !== senderSeat.playerId) {
    return { ok: false, error: 'Unauthorized action sender' };
  }
  if (hostState && !hostState.players.some((player) => player.id === intent.playerId)) {
    return { ok: false, error: 'Unauthorized action sender' };
  }
  if (intent.action.type === 'RESPOND_UNDO' && intent.senderUid !== room.hostUid) {
    return {
      ok: false,
      error: 'Unauthorized action sender: only the room host may respond to undo requests',
    };
  }
  if (intent.action.type.startsWith('SANDBOX_') && intent.senderUid !== room.hostUid) {
    return {
      ok: false,
      error: 'Unauthorized action sender: sandbox actions are only allowed for the room host',
    };
  }
  if (intent.action.type === 'SYSTEM_PLAYER_PRESENCE' && intent.senderUid !== room.hostUid) {
    return {
      ok: false,
      error: 'Unauthorized action sender: presence system log actions are host-only',
    };
  }
  return { ok: true };
}

function needsBotStep(state: GameState): boolean {
  if (state.status === 'finished') return false;
  if (state.status === 'mulligan') {
    return state.players.some((p) => p.isBot && !p.hasKeptHand);
  }
  if (state.pendingChoice) {
    const chooser = state.players.find((p) => p.id === state.pendingChoice?.playerId);
    return Boolean(chooser?.isBot && !chooser.eliminated);
  }
  const priorityPlayer = state.players[state.priorityPlayerIndex];
  if (priorityPlayer?.isBot && !priorityPlayer.eliminated) {
    return true;
  }
  if (state.step === 'declare_blockers' && state.combat.active) {
    return state.combat.attackers.some((atk) =>
      state.players.some((p) => p.id === atk.defendingPlayerId && p.isBot && !p.eliminated)
    );
  }
  return false;
}

function AuthenticatedApp({
  user,
  mode,
  onSignOut,
}: {
  user: UserProfile;
  mode: 'firebase' | 'local-dev';
  onSignOut: () => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<AppTab>('lobby');
  const [decks, setDecks] = useState<Deck[]>([]);
  const [sharedDecks, setSharedDecks] = useState<Deck[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [activeRoom, setActiveRoom] = useState<GameRoom | null>(null);
  const [inTableView, setInTableView] = useState(false);

  // Local-only Rules Sandbox session (zero Firestore traffic, never pollutes Pod Stats)
  const [sandboxSession, setSandboxSession] = useState<{
    room: GameRoom;
    state: GameState;
    initialState: GameState;
    controlledPlayerId: string;
  } | null>(null);

  // Local-only Daily Puzzles session + persisted completion/streak progress
  const [puzzleProgress, setPuzzleProgress] = useState<PuzzleProgress>(() => loadPuzzleProgress());
  const [puzzleSession, setPuzzleSession] = useState<{
    puzzle: PuzzleDefinition;
    room: GameRoom;
    state: GameState;
    initialState: GameState;
    outcome: PuzzleOutcome;
  } | null>(null);
  const puzzleCardLookup = useMemo(() => getPuzzleCardLookup(), []);

  // Authoritative host state + non-host private view + spectator opted-in private views
  const [hostFullState, setHostFullState] = useState<GameState | null>(null);
  const [privateView, setPrivateView] = useState<PlayerPrivateView | null>(null);
  const [spectatorViews, setSpectatorViews] = useState<Record<string, PlayerPrivateView | null>>({});
  const [spectatedSeatId, setSpectatedSeatId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [roomNotice, setRoomNotice] = useState<LobbyRoomNotice | null>(null);
  const { prefs: tablePrefs } = useTableDisplayPrefs();

  const hostStateRef = useRef<GameState | null>(null);
  const activeRoomRef = useRef<GameRoom | null>(null);
  const puzzleSessionRef = useRef<typeof puzzleSession>(null);
  const puzzleProgressRef = useRef<PuzzleProgress>(puzzleProgress);
  const processedIntentIdsRef = useRef<Set<string>>(new Set());
  const recordedGameIdsRef = useRef<Set<string>>(new Set());
  const voluntaryLeaveRoomIdRef = useRef<string | null>(null);
  const loggedSeatPresenceRef = useRef<Map<string, boolean>>(new Map());
  const lastAutoPassKeyRef = useRef<string | null>(null);

  useEffect(() => {
    hostStateRef.current = hostFullState;
  }, [hostFullState]);

  useEffect(() => {
    activeRoomRef.current = activeRoom;
  }, [activeRoom]);

  useEffect(() => {
    puzzleSessionRef.current = puzzleSession;
  }, [puzzleSession]);

  useEffect(() => {
    puzzleProgressRef.current = puzzleProgress;
  }, [puzzleProgress]);

  // Seed & load user decks + pod members' public shared decks upon sign-in
  const refreshSharedDecks = useCallback(async () => {
    try {
      const publicDecks = await deckService.listPublicDecks(user.uid);
      setSharedDecks(publicDecks);
    } catch {
      setSharedDecks([]);
    }
  }, [user.uid]);

  useEffect(() => {
    let cancelled = false;
    void deckService
      .ensureStarterDecksForUser(user)
      .then((loaded) => {
        if (!cancelled) setDecks(loaded);
      })
      .catch(() => {
        if (!cancelled) setDecks([]);
      });
    void deckService
      .listPublicDecks(user.uid)
      .then((publicDecks) => {
        if (!cancelled) setSharedDecks(publicDecks);
      })
      .catch(() => {
        if (!cancelled) setSharedDecks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const isHost = Boolean(activeRoom && activeRoom.hostUid === user.uid);

  const isSeatedPlayer = Boolean(
    activeRoom?.seats.some((s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid))
  );
  const isSpectator = Boolean(activeRoom && !isSeatedPlayer);

  const myPlayerId = useMemo(() => {
    if (!activeRoom) return user.uid;
    if (isSpectator) {
      if (spectatedSeatId && activeRoom.seats.some((s) => s.playerId === spectatedSeatId)) {
        return spectatedSeatId;
      }
      return activeRoom.publicState?.players[0]?.id ?? activeRoom.seats[0]?.playerId ?? user.uid;
    }
    const seat = activeRoom.seats.find((s) => s.uid === user.uid && !s.isBot);
    return seat?.playerId ?? user.uid;
  }, [activeRoom, isSpectator, spectatedSeatId, user.uid]);

  const commitHostGameState = useCallback(
    (room: GameRoom, nextState: GameState) => {
      hostStateRef.current = nextState;
      setHostFullState(nextState);
      void roomService.publishHostGameState(room.id, nextState);

      if (nextState.status === 'finished' && !recordedGameIdsRef.current.has(nextState.gameId)) {
        recordedGameIdsRef.current.add(nextState.gameId);
        const record = buildMatchRecordFromGame(nextState, user.uid, room.name);
        void statsService.recordMatch(record);
      }
    },
    [user.uid]
  );

  // Subscribe to active room document
  useEffect(() => {
    if (!activeRoomId) {
      setActiveRoom(null);
      return;
    }
    const unsubscribe = roomService.subscribeRoom(activeRoomId, (room) => {
      const prevRoom = activeRoomRef.current;

      if (!room) {
        if (prevRoom && prevRoom.id === activeRoomId && voluntaryLeaveRoomIdRef.current !== prevRoom.id) {
          setRoomNotice({
            id: `room-closed-${prevRoom.id}-${Date.now()}`,
            tone: 'warning',
            message: `Host ${prevRoom.hostName} left and closed the room.`,
          });
          setActiveTab('lobby');
        }
        if (voluntaryLeaveRoomIdRef.current === activeRoomId) {
          voluntaryLeaveRoomIdRef.current = null;
        }
        activeRoomRef.current = null;
        setActiveRoom(null);
        setActiveRoomId(null);
        setHostFullState(null);
        setPrivateView(null);
        setSpectatorViews({});
        setSpectatedSeatId(null);
        setInTableView(false);
        return;
      }

      activeRoomRef.current = room;
      setActiveRoom(room);
      if (room.status === 'playing') {
        setInTableView(true);
      }

      // Host-authoritative Game Log entry when a seated human player leaves or rejoins an active match.
      // Runs AFTER updating activeRoomRef/activeRoom so synchronous re-entrant notifications from
      // commitHostGameState (e.g. Local Dev sync) are never clobbered by the outer pre-log room snapshot!
      if (
        prevRoom &&
        prevRoom.id === room.id &&
        room.hostUid === user.uid &&
        hostStateRef.current &&
        hostStateRef.current.status !== 'finished'
      ) {
        let nextState: GameState = hostStateRef.current;
        let logUpdated = false;
        const hostPlayerId =
          room.seats.find((s) => !s.isBot && s.uid === user.uid)?.playerId ?? user.uid;

        for (const prevSeat of prevRoom.seats) {
          if (prevSeat.isBot) continue;
          if (prevSeat.uid === user.uid || prevSeat.playerId === hostPlayerId) continue;

          const nextSeat = room.seats.find(
            (s) => s.playerId === prevSeat.playerId || (prevSeat.uid && s.uid === prevSeat.uid)
          );
          const presenceKey = `${room.id}:${prevSeat.playerId}`;
          const prevConnected = loggedSeatPresenceRef.current.get(presenceKey) ?? prevSeat.connected;
          const nextConnected = Boolean(nextSeat?.connected);

          if (prevConnected && !nextConnected) {
            loggedSeatPresenceRef.current.set(presenceKey, false);
            const res = applyAction(nextState, {
              type: 'SYSTEM_PLAYER_PRESENCE',
              playerId: hostPlayerId,
              targetPlayerId: prevSeat.playerId,
              playerName: prevSeat.displayName,
              status: 'left',
            });
            if (res.ok) {
              nextState = res.state;
              logUpdated = true;
            }
          } else if (!prevConnected && nextConnected && nextSeat) {
            loggedSeatPresenceRef.current.set(presenceKey, true);
            const res = applyAction(nextState, {
              type: 'SYSTEM_PLAYER_PRESENCE',
              playerId: hostPlayerId,
              targetPlayerId: nextSeat.playerId,
              playerName: nextSeat.displayName,
              status: 'rejoined',
            });
            if (res.ok) {
              nextState = res.state;
              logUpdated = true;
            }
          }
        }

        if (logUpdated) {
          commitHostGameState(room, nextState);
        }
      }
    });
    return unsubscribe;
  }, [activeRoomId, user.uid, commitHostGameState]);

  // Non-host seated player private view subscription (keep subscription stable across publicState updates)
  const hasActiveRoom = Boolean(activeRoom);
  useEffect(() => {
    if (!activeRoomId || !hasActiveRoom || isHost || isSpectator) {
      setPrivateView(null);
      return;
    }
    const unsubscribe = roomService.subscribePrivateView(activeRoomId, myPlayerId, (view) => {
      setPrivateView(view);
    });
    return unsubscribe;
  }, [activeRoomId, hasActiveRoom, isHost, isSpectator, myPlayerId]);

  // Spectator opted-in private views: subscribe ONLY to players who explicitly enabled allowSpectatorHandView
  const spectatorOptedInIdsKey = useMemo(() => {
    if (!isSpectator || !activeRoom?.allowSpectatorHandView) return '';
    return Object.entries(activeRoom.allowSpectatorHandView)
      .filter(([, allowed]) => allowed === true)
      .map(([pid]) => pid)
      .sort()
      .join(',');
  }, [isSpectator, activeRoom?.allowSpectatorHandView]);

  useEffect(() => {
    if (!activeRoomId || !isSpectator || !spectatorOptedInIdsKey) {
      setSpectatorViews({});
      return;
    }
    let active = true;
    const optedInIds = spectatorOptedInIdsKey.split(',').filter(Boolean);
    setSpectatorViews((prev) => {
      const next: Record<string, PlayerPrivateView | null> = {};
      for (const pid of optedInIds) {
        if (pid in prev) next[pid] = prev[pid];
      }
      return next;
    });

    const unsubs = optedInIds.map((pid) =>
      roomService.subscribePrivateView(activeRoomId, pid, (view) => {
        if (!active) return;
        setSpectatorViews((prev) => ({ ...prev, [pid]: view }));
      })
    );

    return () => {
      active = false;
      for (const unsub of unsubs) unsub();
    };
  }, [activeRoomId, isSpectator, spectatorOptedInIdsKey]);

  // Host action-intent subscription (processes remote player intents deterministically)
  useEffect(() => {
    if (!activeRoomId || !isHost) return;
    const unsubscribe = roomService.subscribeRoomActions(
      activeRoomId,
      (intents: RoomActionIntent[]) => {
        const currentRoom = activeRoomRef.current;
        const initialState = hostStateRef.current;
        if (!currentRoom || !initialState) return;
        let currentState: GameState = initialState;

        const unprocessed = intents.filter(
          (intent) => !intent.processed && !processedIntentIdsRef.current.has(intent.id)
        );
        if (unprocessed.length === 0) return;

        let stateChanged = false;
        for (const intent of unprocessed) {
          processedIntentIdsRef.current.add(intent.id);
          const authCheck = validateRoomActionIntent(currentRoom, intent, currentState);
          if (!authCheck.ok) {
            void roomService.markActionProcessed(currentRoom.id, intent.id, authCheck.error);
            continue;
          }
          const result = applyAction(currentState, intent.action);
          if (result.ok) {
            currentState = result.state;
            stateChanged = true;
            void roomService.markActionProcessed(currentRoom.id, intent.id);
          } else {
            void roomService.markActionProcessed(
              currentRoom.id,
              intent.id,
              result.error ?? 'Action rejected by rules engine'
            );
          }
        }

        if (stateChanged) {
          commitHostGameState(currentRoom, currentState);
        }
      }
    );
    return unsubscribe;
  }, [activeRoomId, isHost, commitHostGameState]);

  // Host smooth AI bot loop (fast 110ms for empty priority passes, 420ms for main/combat plays)
  useEffect(() => {
    if (!isHost || !activeRoom || !hostFullState) return;
    if (hostFullState.status === 'finished') return;
    if (!needsBotStep(hostFullState)) return;

    const fastStep =
      hostFullState.status === 'playing' &&
      hostFullState.stack.length === 0 &&
      (hostFullState.step === 'upkeep' ||
        hostFullState.step === 'draw' ||
        hostFullState.step === 'beginning_of_combat' ||
        hostFullState.step === 'end_of_combat' ||
        hostFullState.step === 'end_step');
    const delayMs = fastStep ? 110 : 420;

    const timer = window.setTimeout(() => {
      const latestRoom = activeRoomRef.current;
      const latestState = hostStateRef.current;
      if (!latestRoom || !latestState || latestState.status === 'finished') return;

      const stepped = runBotLoop(latestState, 1);
      if (stepped.actionsExecuted > 0) {
        commitHostGameState(latestRoom, stepped.state);
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [isHost, activeRoom, hostFullState, commitHostGameState]);

  // Deck CRUD handlers
  const handleSaveDeck = useCallback(async (deck: Deck): Promise<Deck> => {
    const saved = await deckService.saveDeck(deck);
    setDecks((prev) => {
      const idx = prev.findIndex((d) => d.id === saved.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = saved;
        return next;
      }
      return [saved, ...prev];
    });
    return saved;
  }, []);

  const handleDeleteDeck = useCallback(async (deckId: string): Promise<void> => {
    await deckService.deleteDeck(deckId);
    setDecks((prev) => prev.filter((d) => d.id !== deckId));
  }, []);

  // Resolve a deck for a room seat (prefers host-readable seat snapshot so Private decks work in multiplayer)
  const resolveSeatDeck = useCallback(
    async (roomId: string, playerId: string, deckId?: string, fallbackIndex = 0): Promise<Deck> => {
      const seatSnapshot = await roomService.getSeatDeck(roomId, playerId);
      if (seatSnapshot) return seatSnapshot;
      if (deckId) {
        const local =
          decks.find((d) => d.id === deckId) ?? sharedDecks.find((d) => d.id === deckId);
        if (local) return local;
        const remote = await deckService.getDeck(deckId);
        if (remote) return remote;
      }
      if (decks.length > 0) {
        return decks[fallbackIndex % decks.length];
      }
      throw new Error('No deck available to launch the Commander game.');
    },
    [decks, sharedDecks]
  );

  // Start a game from a configured lobby room
  const handleStartRoomGame = useCallback(
    async (room: GameRoom) => {
      const playersWithDecks = await Promise.all(
        room.seats.map(async (seat, idx) => ({
          id: seat.playerId,
          uid: seat.uid ?? seat.playerId,
          name: seat.displayName,
          isBot: seat.isBot,
          botDifficulty: seat.botDifficulty ?? 'standard',
          deck: await resolveSeatDeck(room.id, seat.playerId, seat.deckId, idx),
        }))
      );

      processedIntentIdsRef.current.clear();
      loggedSeatPresenceRef.current.clear();
      lastAutoPassKeyRef.current = null;
      voluntaryLeaveRoomIdRef.current = null;
      setRoomNotice(null);
      const initialState = createGame({
        roomId: room.id,
        players: playersWithDecks,
        settings: room.settings,
      });

      await roomService.startRoomGame(room.id, initialState);
      const startedRoom: GameRoom = { ...room, status: 'playing' };
      hostStateRef.current = initialState;
      activeRoomRef.current = startedRoom;
      setHostFullState(initialState);
      setActiveRoomId(room.id);
      setActiveRoom(startedRoom);
      setInTableView(true);
    },
    [resolveSeatDeck]
  );

  // Quick Solo Goldfish launch
  const handleQuickSoloGoldfish = useCallback(
    async (deck: Deck, rulesMode: RulesMode = 'auto') => {
      const room = await roomService.createRoom({
        host: user,
        name: `Solo Goldfish — ${deck.name}`,
        maxPlayers: 1,
        isSoloGoldfish: true,
        settings: { ...DEFAULT_GAME_SETTINGS, rulesMode },
      });

      const hostSeat = room.seats[0];
      if (hostSeat) {
        await roomService.updateSeatDeck(room.id, hostSeat.playerId, deck);
      }

      processedIntentIdsRef.current.clear();
      loggedSeatPresenceRef.current.clear();
      lastAutoPassKeyRef.current = null;
      voluntaryLeaveRoomIdRef.current = null;
      setRoomNotice(null);
      const initialState = createGame({
        roomId: room.id,
        players: [
          {
            id: hostSeat?.playerId ?? user.uid,
            uid: user.uid,
            name: user.displayName,
            isBot: false,
            deck,
          },
        ],
        settings: room.settings,
      });

      await roomService.startRoomGame(room.id, initialState);
      const startedSoloRoom: GameRoom = {
        ...room,
        status: 'playing',
        seats: room.seats.map((s) => ({
          ...s,
          deckId: deck.id,
          deckName: deck.name,
          commanderNames: deck.commanders.map((c) => c.cardName),
          ready: true,
        })),
      };
      hostStateRef.current = initialState;
      activeRoomRef.current = startedSoloRoom;
      setHostFullState(initialState);
      setActiveRoomId(room.id);
      setActiveRoom(startedSoloRoom);
      setInTableView(true);
    },
    [user]
  );

  // Quick 4-Player Pod vs. 3 AI Bots launch
  const handleQuickBotPod = useCallback(
    async (
      playerDeck: Deck,
      rulesMode: RulesMode = 'auto',
      botDifficulty: BotDifficulty = 'standard'
    ) => {
      const otherDecks = decks.filter((d) => d.id !== playerDeck.id);
      const botDecks: Deck[] = [];
      for (let i = 0; i < 3; i += 1) {
        const pick =
          otherDecks[i] ??
          otherDecks[i % Math.max(1, otherDecks.length)] ??
          playerDeck;
        botDecks.push(pick);
      }

      const room = await roomService.createRoom({
        host: user,
        name: `4-Player Pod vs. AI Bots`,
        maxPlayers: 4,
        settings: { ...DEFAULT_GAME_SETTINGS, rulesMode },
      });

      const hostSeat = room.seats[0];
      if (hostSeat) {
        await roomService.updateSeatDeck(room.id, hostSeat.playerId, playerDeck);
      }

      const botPlayers: Array<{
        id: string;
        uid: string;
        name: string;
        isBot: boolean;
        botDifficulty: BotDifficulty;
        deck: Deck;
      }> = [];

      for (let i = 0; i < 3; i += 1) {
        const bDeck = botDecks[i];
        const cmdShort = bDeck.commanders[0]?.cardName.split(',')[0];
        const botName = cmdShort ? `${cmdShort} (Bot)` : BOT_NAMES[i];
        await roomService.addBotToRoom(room.id, botName, bDeck, botDifficulty);
        botPlayers.push({
          id: `bot-${i + 1}`,
          uid: `bot-${i + 1}`,
          name: botName,
          isBot: true,
          botDifficulty,
          deck: bDeck,
        });
      }

      // Read updated seats from active rooms so playerIds match roomService seats
      const allRooms = await roomService.listActiveRooms();
      const refreshedRoom = allRooms.find((r) => r.id === room.id) ?? room;
      const seatedBots = refreshedRoom.seats.filter((s) => s.isBot);

      const gamePlayers = [
        {
          id: hostSeat?.playerId ?? user.uid,
          uid: user.uid,
          name: user.displayName,
          isBot: false,
          deck: playerDeck,
        },
        ...botPlayers.map((bp, idx) => ({
          ...bp,
          id: seatedBots[idx]?.playerId ?? bp.id,
          uid: seatedBots[idx]?.uid ?? seatedBots[idx]?.playerId ?? bp.uid,
          name: seatedBots[idx]?.displayName ?? bp.name,
          botDifficulty: seatedBots[idx]?.botDifficulty ?? bp.botDifficulty,
        })),
      ];

      processedIntentIdsRef.current.clear();
      loggedSeatPresenceRef.current.clear();
      lastAutoPassKeyRef.current = null;
      voluntaryLeaveRoomIdRef.current = null;
      setRoomNotice(null);
      const initialState = createGame({
        roomId: room.id,
        players: gamePlayers,
        settings: refreshedRoom.settings,
      });

      await roomService.startRoomGame(room.id, initialState);
      const startedBotRoom: GameRoom = { ...refreshedRoom, status: 'playing' };
      hostStateRef.current = initialState;
      activeRoomRef.current = startedBotRoom;
      setHostFullState(initialState);
      setActiveRoomId(room.id);
      setActiveRoom(startedBotRoom);
      setInTableView(true);
    },
    [decks, user]
  );

  // Unified Action Dispatcher for GameTableView (strictly blocked for read-only spectators)
  const handleDispatchAction = useCallback(
    (action: GameAction) => {
      const currentRoom = activeRoomRef.current;
      if (!currentRoom) return;
      const seated = currentRoom.seats.some(
        (s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid)
      );
      if (!seated) return;

      if (currentRoom.hostUid === user.uid) {
        const currentState = hostStateRef.current;
        if (!currentState) return;
        const result = applyAction(currentState, action);
        if (result.ok) {
          setActionError(null);
          commitHostGameState(currentRoom, result.state);
        } else if (result.error) {
          setActionError(result.error);
        }
      } else {
        setActionError(null);
        void roomService.submitPlayerAction(currentRoom.id, user.uid, myPlayerId, action);
      }
    },
    [user.uid, myPlayerId, commitHostGameState]
  );

  const handleToggleSpectatorHandView = useCallback(
    (allow: boolean) => {
      const currentRoom = activeRoomRef.current;
      if (!currentRoom || isSpectator) return;
      void roomService.setSpectatorHandVisibility(currentRoom.id, myPlayerId, allow);
    },
    [isSpectator, myPlayerId]
  );

  const handleSendTablePing = useCallback(
    (pingId: QuickTablePingId, message: string) => {
      const currentRoom = activeRoomRef.current;
      if (!currentRoom || isSpectator) return;
      void roomService.sendTablePing(
        currentRoom.id,
        { uid: user.uid, playerId: myPlayerId, displayName: user.displayName },
        pingId,
        message
      );
    },
    [isSpectator, myPlayerId, user.displayName, user.uid]
  );

  const handleLeaveRoom = useCallback(async () => {
    const room = activeRoomRef.current;
    if (room) {
      voluntaryLeaveRoomIdRef.current = room.id;
      const seated = room.seats.some(
        (s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid)
      );
      if (seated) {
        await roomService.leaveOrCloseRoom(room.id, user.uid);
      } else {
        await roomService.leaveRoomAsSpectator(room.id, user.uid);
      }
    }
    activeRoomRef.current = null;
    setActiveRoomId(null);
    setActiveRoom(null);
    setHostFullState(null);
    setPrivateView(null);
    setSpectatorViews({});
    setSpectatedSeatId(null);
    setInTableView(false);
    processedIntentIdsRef.current.clear();
    lastAutoPassKeyRef.current = null;
  }, [user.uid]);

  // Best-effort spectator cleanup on page unload / tab close
  useEffect(() => {
    const handlePageHide = () => {
      const room = activeRoomRef.current;
      if (!room) return;
      const seated = room.seats.some(
        (s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid)
      );
      if (!seated) {
        void roomService.leaveRoomAsSpectator(room.id, user.uid);
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [user.uid]);

  const handleSignOutWithCleanup = useCallback(async () => {
    if (activeRoomRef.current) {
      try {
        await handleLeaveRoom();
      } catch {
        // Still proceed with sign-out even if room cleanup fails offline
      }
    }
    await onSignOut();
  }, [handleLeaveRoom, onSignOut]);

  const handleExitGame = useCallback(() => {
    const finished =
      hostStateRef.current?.status === 'finished' ||
      activeRoomRef.current?.publicState?.status === 'finished';
    void handleLeaveRoom();
    setActiveTab(finished ? 'stats' : 'lobby');
  }, [handleLeaveRoom]);

  // Compute playable gameState for GameTableView
  const playableGameState = useMemo<GameState | null>(() => {
    if (!activeRoom) return null;
    if (isSpectator) {
      if (!activeRoom.publicState) return null;
      let merged = activeRoom.publicState;
      const allowedMap = activeRoom.allowSpectatorHandView ?? {};
      for (const [pid, view] of Object.entries(spectatorViews)) {
        if (allowedMap[pid] === true && view) {
          merged = mergePrivateView(merged, view, { handOnly: true });
        }
      }
      return merged;
    }
    if (isHost) {
      return hostFullState ?? activeRoom.publicState ?? null;
    }
    if (!activeRoom.publicState) return null;
    return mergePrivateView(activeRoom.publicState, privateView);
  }, [activeRoom, isHost, isSpectator, hostFullState, privateView, spectatorViews]);

  // Engine-driven smart phase flow (disabled for spectators and in Full Manual Tabletop mode):
  // - When Auto-Pass (`autoPass`) is ON: skips empty steps & opponent priority via `shouldAutoPassPriority`,
  //   always stopping on Main 1, Combat (with creatures or instants), Main 2, End Step triggers/instants,
  //   floating mana, cycling, manual stack items, and blocking windows.
  // - When Auto-Pass is OFF: optionally skips empty Upkeep & Draw ONLY when the Table Settings toggle
  //   `autoSkipEmptyUpkeepDraw` is ON and `shouldAutoSkipEmptyBeginningStep` confirms zero responses/triggers.
  const hasPuzzleSession = Boolean(puzzleSession);
  const hasSandboxSession = Boolean(sandboxSession);

  useEffect(() => {
    if (hasPuzzleSession || hasSandboxSession) return;
    if (!inTableView || !playableGameState || isSpectator) return;
    if (playableGameState.settings.rulesMode === 'full_manual') return;
    if (playableGameState.status !== 'playing' || playableGameState.pendingChoice) return;
    if (!isHost && (!privateView || privateView.actionSequence < playableGameState.actionSequence)) {
      return;
    }

    const myPlayer = playableGameState.players.find((p) => p.id === myPlayerId);
    if (!myPlayer || myPlayer.isBot || myPlayer.eliminated || myPlayer.holdFullControl) return;

    const shouldAdvance = myPlayer.autoPass
      ? shouldAutoPassPriority(playableGameState, myPlayerId, {
          skipEmptyUpkeepDraw: tablePrefs.autoSkipEmptyUpkeepDraw,
        })
      : tablePrefs.autoSkipEmptyUpkeepDraw &&
        shouldAutoSkipEmptyBeginningStep(playableGameState, myPlayerId);

    if (!shouldAdvance) return;

    const passKey = `${playableGameState.gameId}:${playableGameState.actionSequence}:${playableGameState.step}:${playableGameState.priorityPlayerIndex}`;
    if (lastAutoPassKeyRef.current === passKey) return;

    const delayMs =
      playableGameState.step === 'upkeep' || playableGameState.step === 'draw' ? 180 : 220;

    const timer = window.setTimeout(() => {
      lastAutoPassKeyRef.current = passKey;
      handleDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [
    hasPuzzleSession,
    hasSandboxSession,
    inTableView,
    playableGameState,
    isHost,
    isSpectator,
    privateView,
    myPlayerId,
    tablePrefs.autoSkipEmptyUpkeepDraw,
    handleDispatchAction,
  ]);

  // Auto-clear engine action error after 4 seconds
  useEffect(() => {
    if (!actionError) return;
    const timer = window.setTimeout(() => setActionError(null), 4000);
    return () => window.clearTimeout(timer);
  }, [actionError]);

  const handleLaunchSandbox = useCallback(
    (config: SandboxLaunchConfig) => {
      const now = new Date().toISOString();
      const players = Array.from({ length: config.seatCount }, (_, idx) => {
        const pid = idx === 0 ? user.uid : `sandbox-opp-${idx}`;
        const isBot = Boolean(config.seatIsBot[idx]);
        const name =
          idx === 0
            ? user.displayName
            : isBot
              ? `Opponent ${idx} (Bot)`
              : `Opponent ${idx}`;
        return {
          id: pid,
          uid: pid,
          name,
          isBot,
          botDifficulty: isBot ? (config.botDifficulty ?? 'standard') : undefined,
          deck: config.seatDecks[idx],
          life: config.startingLife,
          startingMana: config.startingMana,
          clearOpeningHand: config.clearOpeningHands,
          placements: config.placements
            .filter((p) => p.seatIndex === idx)
            .map((p) => ({
              card: p.card,
              zone: p.zone,
              count: p.count,
              tapped: p.tapped,
              isCommander: p.isCommander,
            })),
        };
      });

      const roomId = `sandbox-${Date.now()}`;
      const initialState = createSandboxGame({
        roomId,
        players,
        settings: {
          ...DEFAULT_GAME_SETTINGS,
          startingLife: config.startingLife,
          allowUndo: true,
          rulesMode: config.rulesMode ?? 'auto',
        },
      });

      const sandboxRoom: GameRoom = {
        id: roomId,
        code: 'LAB',
        name: config.title,
        hostUid: user.uid,
        hostName: user.displayName,
        status: 'playing',
        maxPlayers: config.seatCount,
        settings: initialState.settings,
        seats: players.map((p, idx) => ({
          seatIndex: idx,
          playerId: p.id,
          uid: p.uid,
          displayName: p.name,
          isBot: p.isBot,
          botDifficulty: p.botDifficulty,
          deckId: p.deck.id,
          deckName: p.deck.name,
          commanderNames: p.deck.commanders.map((c) => c.cardName),
          ready: true,
          connected: true,
        })),
        actionSequence: initialState.actionSequence,
        createdAt: now,
        updatedAt: now,
      };

      setActionError(null);
      setSandboxSession({
        room: sandboxRoom,
        state: initialState,
        initialState,
        controlledPlayerId: players[0].id,
      });
    },
    [user.uid, user.displayName]
  );

  const handleDispatchSandboxAction = useCallback((action: GameAction) => {
    setSandboxSession((prev) => {
      if (!prev) return prev;
      const result = applyAction(prev.state, action);
      if (!result.ok) {
        if (result.error) setActionError(result.error);
        return prev;
      }
      setActionError(null);
      let nextState = result.state;

      // In local Test Lab, auto-approve Undo requests immediately for instant 1-click rollback
      if (
        action.type === 'REQUEST_UNDO' &&
        nextState.pendingChoice?.kind === 'undo_approval'
      ) {
        const approved = applyAction(nextState, {
          type: 'RESPOND_UNDO',
          playerId: nextState.players[0].id,
          choiceId: nextState.pendingChoice.id,
          approved: true,
        });
        if (approved.ok) {
          nextState = approved.state;
        }
      }

      return { ...prev, state: nextState };
    });
  }, []);

  // Run smooth AI bot steps for bot seats inside Sandbox mode (manual seats stay 100% under user control)
  useEffect(() => {
    if (!sandboxSession) return;
    if (sandboxSession.state.status === 'finished') return;
    if (!needsBotStep(sandboxSession.state)) return;

    const timer = window.setTimeout(() => {
      setSandboxSession((prev) => {
        if (!prev || prev.state.status === 'finished') return prev;
        const stepped = runBotLoop(prev.state, 1);
        if (stepped.actionsExecuted > 0) {
          return { ...prev, state: stepped.state };
        }
        return prev;
      });
    }, 280);

    return () => window.clearTimeout(timer);
  }, [sandboxSession]);

  // Launch a Daily or Archive Commander Puzzle into GameTableView (100% local, auto rules mode)
  const handleLaunchPuzzle = useCallback(
    (puzzle: PuzzleDefinition) => {
      const now = new Date().toISOString();
      const created = createPuzzleGame(puzzle, puzzleCardLookup, user.displayName);
      const initialState = advanceOpponentPriority(created, puzzle.player.id).state;
      const outcome = checkPuzzleOutcome(initialState, puzzle);

      const puzzleRoom: GameRoom = {
        id: `puzzle-room-${puzzle.id}`,
        code: 'PUZL',
        name: `Puzzle: ${puzzle.title}`,
        hostUid: user.uid,
        hostName: user.displayName,
        status: 'playing',
        maxPlayers: initialState.players.length,
        isSoloGoldfish: false,
        settings: { ...initialState.settings, rulesMode: 'auto' },
        seats: initialState.players.map((p, idx) => ({
          seatIndex: idx,
          playerId: p.id,
          uid: p.uid,
          displayName: p.name,
          isBot: p.isBot,
          botDifficulty: p.botDifficulty,
          deckId: p.deckId,
          deckName: p.deckName,
          commanderNames: p.commanders
            .map((cid) => initialState.cards[cid]?.card.name)
            .filter((name): name is string => Boolean(name)),
          ready: true,
          connected: true,
        })),
        actionSequence: initialState.actionSequence,
        createdAt: now,
        updatedAt: now,
      };

      const nextSession = {
        puzzle,
        room: puzzleRoom,
        state: initialState,
        initialState,
        outcome,
      };
      puzzleSessionRef.current = nextSession;
      setActionError(null);
      setPuzzleSession(nextSession);
    },
    [puzzleCardLookup, user.displayName, user.uid]
  );

  const handleDispatchPuzzleAction = useCallback((action: GameAction) => {
    const prev = puzzleSessionRef.current;
    if (!prev) return;

    const result = applyAction(prev.state, action);
    if (!result.ok) {
      if (result.error) setActionError(result.error);
      return;
    }

    setActionError(null);
    let nextState = result.state;

    // In local Puzzle Mode, auto-approve Undo requests immediately for smooth 1-click rollback
    if (
      action.type === 'REQUEST_UNDO' &&
      nextState.pendingChoice?.kind === 'undo_approval'
    ) {
      const approved = applyAction(nextState, {
        type: 'RESPOND_UNDO',
        playerId: prev.puzzle.player.id,
        choiceId: nextState.pendingChoice.id,
        approved: true,
      });
      if (approved.ok) {
        nextState = approved.state;
      }
    }

    // Automatically resolve opponent priority passes & optimal puzzle blocking
    nextState = advanceOpponentPriority(nextState, prev.puzzle.player.id).state;
    const outcome = checkPuzzleOutcome(nextState, prev.puzzle);
    const nextSession = { ...prev, state: nextState, outcome };
    puzzleSessionRef.current = nextSession;
    setPuzzleSession(nextSession);
  }, []);

  const handleResetPuzzle = useCallback(() => {
    setActionError(null);
    const prev = puzzleSessionRef.current;
    if (!prev) return;
    const nextSession = {
      ...prev,
      state: prev.initialState,
      outcome: checkPuzzleOutcome(prev.initialState, prev.puzzle),
    };
    puzzleSessionRef.current = nextSession;
    setPuzzleSession(nextSession);
  }, []);

  // Persist solved puzzle completion & daily streak as soon as engine reports `'solved'`
  const solvedPuzzle = puzzleSession?.outcome === 'solved' ? puzzleSession.puzzle : null;
  useEffect(() => {
    if (!solvedPuzzle) return;
    const updated = recordPuzzleSolved(
      solvedPuzzle,
      getDailyPuzzles(),
      puzzleProgressRef.current
    );
    puzzleProgressRef.current = updated;
    setPuzzleProgress(updated);
  }, [solvedPuzzle]);

  const activePuzzle = puzzleSession?.puzzle ?? null;
  const nextPuzzleCandidate = useMemo(() => {
    if (!activePuzzle) return null;
    return pickNextPuzzle(activePuzzle, ALL_PUZZLES, getDailyPuzzles(), puzzleProgress);
  }, [activePuzzle, puzzleProgress]);

  // Render active Daily / Archive Puzzle inside GameTableView
  if (puzzleSession) {
    return (
      <GameTableView
        room={puzzleSession.room}
        gameState={puzzleSession.state}
        myPlayerId={puzzleSession.puzzle.player.id}
        isHost
        puzzleSession={{
          puzzle: puzzleSession.puzzle,
          outcome: puzzleSession.outcome,
          alreadySolved: isPuzzleSolved(puzzleProgress, puzzleSession.puzzle.id),
          hasNextPuzzle: Boolean(nextPuzzleCandidate),
          onResetPuzzle: handleResetPuzzle,
          onNextPuzzle: nextPuzzleCandidate
            ? () => handleLaunchPuzzle(nextPuzzleCandidate)
            : undefined,
          onExitToPuzzles: () => {
            setActionError(null);
            puzzleSessionRef.current = null;
            setPuzzleSession(null);
            setActiveTab('puzzles');
          },
        }}
        actionFeedback={actionError}
        onDispatchAction={handleDispatchPuzzleAction}
        onExitGame={() => {
          setActionError(null);
          puzzleSessionRef.current = null;
          setPuzzleSession(null);
          setActiveTab('puzzles');
        }}
      />
    );
  }

  // Render local Rules Sandbox / Test Lab table when active
  if (sandboxSession) {
    return (
      <GameTableView
        room={sandboxSession.room}
        gameState={sandboxSession.state}
        myPlayerId={sandboxSession.controlledPlayerId}
        isHost
        sandboxMode
        onSwitchSandboxSeat={(playerId) =>
          setSandboxSession((prev) => (prev ? { ...prev, controlledPlayerId: playerId } : prev))
        }
        onResetSandbox={() =>
          setSandboxSession((prev) =>
            prev
              ? {
                  ...prev,
                  state: prev.initialState,
                  controlledPlayerId: prev.initialState.players[0]?.id ?? prev.controlledPlayerId,
                }
              : prev
          )
        }
        actionFeedback={actionError}
        onDispatchAction={handleDispatchSandboxAction}
        onExitGame={() => {
          setSandboxSession(null);
          setActiveTab('sandbox');
        }}
      />
    );
  }

  // Render full-viewport Commander Game Table when an active match is running or showing Victory Summary
  if (
    inTableView &&
    activeRoom &&
    (activeRoom.status === 'playing' || activeRoom.status === 'finished') &&
    playableGameState
  ) {
    return (
      <GameTableView
        room={activeRoom}
        gameState={playableGameState}
        myPlayerId={myPlayerId}
        isHost={isHost}
        isSpectator={isSpectator}
        onSwitchSpectatedSeat={setSpectatedSeatId}
        allowSpectatorHandView={Boolean(activeRoom.allowSpectatorHandView?.[myPlayerId])}
        onToggleSpectatorHandView={isSpectator ? undefined : handleToggleSpectatorHandView}
        onSendTablePing={isSpectator ? undefined : handleSendTablePing}
        savedByUid={user.uid}
        savedByName={user.displayName}
        actionFeedback={actionError}
        onDispatchAction={handleDispatchAction}
        onExitGame={handleExitGame}
      />
    );
  }

  return (
    <AppShell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      user={user}
      mode={mode}
      activeRoom={activeRoom}
      onResumeRoom={() => {
        if (activeRoom?.status === 'playing' || activeRoom?.status === 'finished') {
          setInTableView(true);
        } else {
          setActiveTab('lobby');
        }
      }}
      onSignOut={handleSignOutWithCleanup}
    >
      {activeTab === 'lobby' && (
        <LobbyView
          user={user}
          decks={decks}
          sharedDecks={sharedDecks}
          activeRoom={activeRoom}
          roomNotice={roomNotice}
          onDismissRoomNotice={() => setRoomNotice(null)}
          onRoomEntered={(room) => {
            setRoomNotice(null);
            voluntaryLeaveRoomIdRef.current = null;
            loggedSeatPresenceRef.current.clear();
            setSpectatorViews({});
            setSpectatedSeatId(null);
            activeRoomRef.current = room;
            setActiveRoomId(room.id);
            setActiveRoom(room);
            if (room.status === 'playing') {
              setInTableView(true);
            }
          }}
          onLeaveRoom={handleLeaveRoom}
          onStartRoomGame={handleStartRoomGame}
          onQuickSoloGoldfish={handleQuickSoloGoldfish}
          onQuickBotPod={handleQuickBotPod}
        />
      )}

      {activeTab === 'decks' && (
        <DeckbuilderView
          user={user}
          decks={decks}
          sharedDecks={sharedDecks}
          onRefreshSharedDecks={refreshSharedDecks}
          onSaveDeck={handleSaveDeck}
          onDeleteDeck={handleDeleteDeck}
          onQuickSoloGoldfish={handleQuickSoloGoldfish}
          onQuickBotPod={handleQuickBotPod}
        />
      )}

      {activeTab === 'puzzles' && (
        <PuzzlesView progress={puzzleProgress} onLaunchPuzzle={handleLaunchPuzzle} />
      )}

      {activeTab === 'sandbox' && (
        <SandboxView
          user={user}
          decks={decks}
          sharedDecks={sharedDecks}
          onLaunchSandbox={handleLaunchSandbox}
        />
      )}

      {activeTab === 'stats' && <StatsView user={user} mode={mode} />}
    </AppShell>
  );
}

export function App() {
  return (
    <AuthGate>
      {({ user, mode, onSignOut }) => (
        <AuthenticatedApp user={user} mode={mode} onSignOut={onSignOut} />
      )}
    </AuthGate>
  );
}

export default App;
