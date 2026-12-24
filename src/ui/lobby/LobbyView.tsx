import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Eye,
  Hand,
  KeyRound,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import type { BotDifficulty, Deck, GameRoom, GameSettings, RulesMode, UserProfile } from '@/types';
import { DEFAULT_GAME_SETTINGS } from '@/engine';
import { roomService } from '@/services';
import { ColorIdentityPips } from '@/ui/shared/ManaPips';

export interface LobbyRoomNotice {
  id: string;
  tone: 'warning' | 'info';
  message: string;
}

export interface LobbyViewProps {
  user: UserProfile;
  decks: Deck[];
  sharedDecks?: Deck[];
  activeRoom: GameRoom | null;
  roomNotice?: LobbyRoomNotice | null;
  onDismissRoomNotice?: () => void;
  onRoomEntered: (room: GameRoom) => void;
  onLeaveRoom: () => Promise<void>;
  onStartRoomGame: (room: GameRoom) => Promise<void>;
  onQuickSoloGoldfish: (deck: Deck, rulesMode?: RulesMode) => Promise<void>;
  onQuickBotPod: (deck: Deck, rulesMode?: RulesMode, botDifficulty?: BotDifficulty) => Promise<void>;
}

const BOT_DIFFICULTY_OPTIONS: Array<{
  value: BotDifficulty;
  label: string;
  chipLabel: string;
  description: string;
}> = [
  {
    value: 'casual',
    label: 'Casual',
    chipLabel: 'Casual',
    description: 'Relaxed sorcery-speed bots — forgiving attacks and simple blocking.',
  },
  {
    value: 'standard',
    label: 'Standard',
    chipLabel: 'Standard',
    description: 'Balanced Commander bots — solid ramp, threats, counterspells, and favorable blocks.',
  },
  {
    value: 'competitive',
    label: 'Competitive',
    chipLabel: 'Sharp',
    description: 'Sharp optimal bots — archenemy targeting, lethal/21-cmd math, instant removal, and ability engines.',
  },
];

function getBotDifficultyChipMeta(difficulty?: BotDifficulty): {
  chipLabel: string;
  fullLabel: string;
  color: string;
  bg: string;
  border: string;
} {
  const resolved: BotDifficulty = difficulty ?? 'standard';
  if (resolved === 'casual') {
    return {
      chipLabel: 'Casual',
      fullLabel: 'Casual',
      color: 'var(--status-success)',
      bg: 'rgba(52, 211, 153, 0.12)',
      border: 'rgba(52, 211, 153, 0.35)',
    };
  }
  if (resolved === 'competitive') {
    return {
      chipLabel: 'Sharp',
      fullLabel: 'Competitive',
      color: 'var(--status-damage)',
      bg: 'rgba(248, 113, 113, 0.14)',
      border: 'rgba(248, 113, 113, 0.42)',
    };
  }
  return {
    chipLabel: 'Standard',
    fullLabel: 'Standard',
    color: 'var(--accent-hover)',
    bg: 'var(--bg-canvas)',
    border: 'var(--border-subtle)',
  };
}

export function LobbyView({
  user,
  decks,
  sharedDecks = [],
  activeRoom,
  roomNotice,
  onDismissRoomNotice,
  onRoomEntered,
  onLeaveRoom,
  onStartRoomGame,
  onQuickSoloGoldfish,
  onQuickBotPod,
}: LobbyViewProps) {
  const allAvailableDecks = useMemo(() => [...decks, ...sharedDecks], [decks, sharedDecks]);
  const [quickDeckId, setQuickDeckId] = useState<string>(allAvailableDecks[0]?.id ?? '');
  const [quickRulesMode, setQuickRulesMode] = useState<RulesMode>('auto');
  const [quickBotDifficulty, setQuickBotDifficulty] = useState<BotDifficulty>('standard');
  const [quickBotDifficultyTouched, setQuickBotDifficultyTouched] = useState(false);
  const [quickLaunching, setQuickLaunching] = useState<'solo' | 'bots' | null>(null);

  // Create room form
  const [roomName, setRoomName] = useState(`${user.displayName}'s Commander Pod`);
  const [maxPlayers, setMaxPlayers] = useState<number>(4);
  const [settings, setSettings] = useState<GameSettings>({ ...DEFAULT_GAME_SETTINGS });
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Join by code & active rooms
  const [joinCode, setJoinCode] = useState('');
  const [joiningRoom, setJoiningRoom] = useState(false);
  const [activeRooms, setActiveRooms] = useState<GameRoom[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [lobbyError, setLobbyError] = useState<string | null>(null);

  // Waiting room state
  const [copiedCode, setCopiedCode] = useState(false);
  const [startingGame, setStartingGame] = useState(false);
  const [botDeckId, setBotDeckId] = useState<string>(
    allAvailableDecks[1]?.id ?? allAvailableDecks[0]?.id ?? ''
  );
  const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>('standard');
  const [waitingRoomNotices, setWaitingRoomNotices] = useState<LobbyRoomNotice[]>([]);
  const prevLobbyRoomRef = useRef<{ roomId: string; seats: GameRoom['seats'] } | null>(null);
  const waitingNoticeCounterRef = useRef(0);

  useEffect(() => {
    if (!activeRoom || activeRoom.status !== 'lobby') {
      prevLobbyRoomRef.current = null;
      setWaitingRoomNotices([]);
      return;
    }

    const prev = prevLobbyRoomRef.current;
    if (!prev || prev.roomId !== activeRoom.id) {
      prevLobbyRoomRef.current = { roomId: activeRoom.id, seats: activeRoom.seats };
      setWaitingRoomNotices([]);
      return;
    }

    const incoming: LobbyRoomNotice[] = [];
    for (const prevSeat of prev.seats) {
      if (prevSeat.isBot) continue;
      if (prevSeat.uid === user.uid || prevSeat.playerId === user.uid) continue;

      const nextSeat = activeRoom.seats.find(
        (s) => s.playerId === prevSeat.playerId || (prevSeat.uid && s.uid === prevSeat.uid)
      );
      if (!nextSeat || (prevSeat.connected && !nextSeat.connected)) {
        waitingNoticeCounterRef.current += 1;
        incoming.push({
          id: `lobby-left-${activeRoom.id}-${prevSeat.playerId}-${waitingNoticeCounterRef.current}`,
          tone: 'warning',
          message: `${prevSeat.displayName} left the waiting room.`,
        });
      }
    }

    prevLobbyRoomRef.current = { roomId: activeRoom.id, seats: activeRoom.seats };
    if (incoming.length > 0) {
      setWaitingRoomNotices((curr) => [...curr, ...incoming].slice(-3));
    }
  }, [activeRoom, user.uid]);

  useEffect(() => {
    if (!quickDeckId && allAvailableDecks.length > 0) {
      setQuickDeckId(allAvailableDecks[0].id);
    }
    if (!botDeckId && allAvailableDecks.length > 0) {
      setBotDeckId(allAvailableDecks[1]?.id ?? allAvailableDecks[0].id);
    }
  }, [allAvailableDecks, quickDeckId, botDeckId]);

  const refreshActiveRooms = async () => {
    setLoadingRooms(true);
    try {
      const list = await roomService.listActiveRooms();
      setActiveRooms(list);
    } catch {
      setActiveRooms([]);
    } finally {
      setLoadingRooms(false);
    }
  };

  useEffect(() => {
    if (!activeRoom) {
      void refreshActiveRooms();
    }
  }, [activeRoom]);

  const selectedQuickDeck = useMemo(
    () => allAvailableDecks.find((d) => d.id === quickDeckId) ?? allAvailableDecks[0] ?? null,
    [allAvailableDecks, quickDeckId]
  );

  const renderDeckOptions = (prefix = '') => (
    <>
      {sharedDecks.length > 0 ? (
        <>
          <optgroup label="My Decks">
            {decks.map((d) => (
              <option key={d.id} value={d.id}>
                {prefix}
                {d.name}
              </option>
            ))}
          </optgroup>
          <optgroup label="Pod Shared Decks">
            {sharedDecks.map((d) => (
              <option key={d.id} value={d.id}>
                {prefix}
                {d.name} (by {d.ownerName})
              </option>
            ))}
          </optgroup>
        </>
      ) : (
        decks.map((d) => (
          <option key={d.id} value={d.id}>
            {prefix}
            {d.name}
          </option>
        ))
      )}
    </>
  );

  const handleQuickSolo = async () => {
    if (!selectedQuickDeck) {
      setLobbyError('Create or import a deck first before launching Solo Goldfish.');
      return;
    }
    setLobbyError(null);
    setQuickLaunching('solo');
    try {
      await onQuickSoloGoldfish(selectedQuickDeck, quickRulesMode);
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : 'Failed to start Solo Goldfish.');
    } finally {
      setQuickLaunching(null);
    }
  };

  const handleQuickBots = async () => {
    if (!selectedQuickDeck) {
      setLobbyError('Create or import a deck first before launching a 4-Player Bot Pod.');
      return;
    }
    setLobbyError(null);
    setQuickLaunching('bots');
    try {
      if (quickBotDifficultyTouched || quickBotDifficulty !== 'standard') {
        await onQuickBotPod(selectedQuickDeck, quickRulesMode, quickBotDifficulty);
      } else {
        await onQuickBotPod(selectedQuickDeck, quickRulesMode);
      }
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : 'Failed to start Bot Pod.');
    } finally {
      setQuickLaunching(null);
    }
  };

  const handleCreateRoom = async (e: FormEvent) => {
    e.preventDefault();
    setLobbyError(null);
    setCreatingRoom(true);
    try {
      const room = await roomService.createRoom({
        host: user,
        name: roomName.trim() || `${user.displayName}'s Commander Pod`,
        maxPlayers,
        settings,
      });
      if (selectedQuickDeck && room.seats[0]) {
        await roomService.updateSeatDeck(room.id, room.seats[0].playerId, selectedQuickDeck);
      }
      onRoomEntered(room);
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : 'Could not create private room.');
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleJoinCode = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) return;
    setLobbyError(null);
    setJoiningRoom(true);
    try {
      const room = await roomService.joinRoomByCode(cleaned, user);
      onRoomEntered(room);
      setJoinCode('');
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : 'Could not join room with that code.');
    } finally {
      setJoiningRoom(false);
    }
  };

  const handleJoinExisting = async (code: string) => {
    setLobbyError(null);
    setJoiningRoom(true);
    try {
      const room = await roomService.joinRoomByCode(code, user);
      onRoomEntered(room);
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : 'Could not join room.');
    } finally {
      setJoiningRoom(false);
    }
  };

  const handleSpectateExisting = async (roomId: string) => {
    setLobbyError(null);
    setJoiningRoom(true);
    try {
      const room = await roomService.joinRoomAsSpectator(roomId, user);
      onRoomEntered(room);
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : 'Could not spectate room.');
    } finally {
      setJoiningRoom(false);
    }
  };

  // ROOM WAITING AREA
  if (activeRoom && activeRoom.status === 'lobby') {
    const isHost = activeRoom.hostUid === user.uid;
    const mySeat = activeRoom.seats.find((s) => s.uid === user.uid && !s.isBot);
    const openSeatsCount = Math.max(0, activeRoom.maxPlayers - activeRoom.seats.length);
    const canStart =
      isHost &&
      activeRoom.seats.length >= (activeRoom.isSoloGoldfish ? 1 : 2) &&
      activeRoom.seats.every((s) => Boolean(s.deckId));

    const handleCopyCode = async () => {
      try {
        await navigator.clipboard.writeText(activeRoom.code);
        setCopiedCode(true);
        window.setTimeout(() => setCopiedCode(false), 1800);
      } catch {
        setCopiedCode(false);
      }
    };

    const handleSelectMyDeck = async (deckId: string) => {
      if (!mySeat) return;
      const deck = allAvailableDecks.find((d) => d.id === deckId);
      if (!deck) return;
      await roomService.updateSeatDeck(activeRoom.id, mySeat.playerId, deck);
    };

    const handleAddBot = async () => {
      if (activeRoom.seats.length >= activeRoom.maxPlayers) return;
      const chosenDeck =
        allAvailableDecks.find((d) => d.id === botDeckId) ??
        allAvailableDecks[activeRoom.seats.length % Math.max(1, allAvailableDecks.length)];
      const botNumber = activeRoom.seats.filter((s) => s.isBot).length + 1;
      await roomService.addBotToRoom(activeRoom.id, `AI Bot ${botNumber}`, chosenDeck, botDifficulty);
    };

    const handleStart = async () => {
      setLobbyError(null);
      setStartingGame(true);
      try {
        await onStartRoomGame(activeRoom);
      } catch (err) {
        setLobbyError(err instanceof Error ? err.message : 'Unable to start Commander match.');
      } finally {
        setStartingGame(false);
      }
    };

    return (
      <div className="max-w-5xl mx-auto space-y-4 sm:space-y-5">
        {roomNotice && (
          <div
            data-testid="room-closure-notice"
            role="alert"
            className="p-3 border text-xs flex items-center justify-between gap-3"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.14)',
              borderColor: 'var(--status-warning)',
              color: 'var(--status-warning)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <span className="inline-flex items-center gap-2 font-semibold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {roomNotice.message}
            </span>
            {onDismissRoomNotice && (
              <button
                type="button"
                onClick={onDismissRoomNotice}
                aria-label="Dismiss room notice"
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
                style={{ color: 'inherit' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {waitingRoomNotices.length > 0 && (
          <div data-testid="waiting-room-leave-notices" className="space-y-2" aria-live="polite">
            {waitingRoomNotices.map((notice) => (
              <div
                key={notice.id}
                role="status"
                className="p-3 border text-xs flex items-center justify-between gap-3"
                style={{
                  backgroundColor: 'rgba(251, 191, 36, 0.12)',
                  borderColor: 'rgba(251, 191, 36, 0.5)',
                  color: 'var(--status-warning)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <span className="inline-flex items-center gap-2 font-semibold">
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  {notice.message}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setWaitingRoomNotices((curr) => curr.filter((n) => n.id !== notice.id))
                  }
                  aria-label="Dismiss player left notice"
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
                  style={{ color: 'inherit' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {lobbyError && (
          <div
            role="alert"
            className="p-3 border text-xs"
            style={{
              backgroundColor: 'rgba(248, 113, 113, 0.08)',
              borderColor: 'var(--status-damage)',
              color: 'var(--status-damage)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            {lobbyError}
          </div>
        )}

        {/* Waiting Room Header */}
        <div
          className="p-3.5 sm:p-5 border flex flex-wrap items-center justify-between gap-3 sm:gap-4"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
              <h1 className="text-lg sm:text-xl font-semibold tracking-tight break-words">
                {activeRoom.name}
              </h1>
              <span
                className="px-2 py-0.5 text-[11px] font-medium border"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--status-warning)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Waiting Room &middot; {activeRoom.seats.length}/{activeRoom.maxPlayers} Seats
              </span>
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold border"
                style={{
                  backgroundColor:
                    activeRoom.settings.rulesMode === 'full_manual'
                      ? 'rgba(251, 191, 36, 0.16)'
                      : 'var(--bg-elevated)',
                  borderColor:
                    activeRoom.settings.rulesMode === 'full_manual'
                      ? 'rgba(251, 191, 36, 0.5)'
                      : 'var(--border-subtle)',
                  color:
                    activeRoom.settings.rulesMode === 'full_manual'
                      ? 'var(--status-warning)'
                      : 'var(--accent-hover)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                {activeRoom.settings.rulesMode === 'full_manual' ? (
                  <>
                    <Hand className="w-3 h-3" />
                    Full Manual Tabletop
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3 h-3" />
                    Auto Rules
                  </>
                )}
              </span>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Host: {activeRoom.hostName} &middot; {activeRoom.settings.startingLife} Life &middot;{' '}
              {activeRoom.settings.commanderDamageThreshold} Cmd Dmg &middot;{' '}
              {activeRoom.settings.poisonThreshold} Poison &middot;{' '}
              {activeRoom.settings.freeFirstMulligan ? 'Free 1st Mulligan' : 'Standard Mulligan'}{' '}
              &middot; {activeRoom.settings.allowUndo ? 'Host Undo On' : 'Undo Off'}
            </p>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap w-full sm:w-auto">
            <div
              className="flex items-center gap-2 px-3 py-1.5 border min-h-[40px] sm:min-h-0"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <span className="text-[11px] uppercase" style={{ color: 'var(--text-muted)' }}>
                Join Code
              </span>
              <span
                className="text-base font-bold tracking-widest"
                style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent-hover)' }}
              >
                {activeRoom.code}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyCode()}
                aria-label="Copy join code"
                className="p-1.5 sm:p-1 cursor-pointer hover:opacity-80"
                style={{ color: copiedCode ? 'var(--status-success)' : 'var(--text-secondary)' }}
              >
                {copiedCode ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void onLeaveRoom()}
              className="px-3 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--status-damage)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <LogOut className="w-3.5 h-3.5" />
              {isHost ? 'Close Room' : mySeat ? 'Leave Room' : 'Leave Spectating'}
            </button>
          </div>
        </div>

        {/* Seat Roster & Controls */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-5">
          <div
            className="lg:col-span-2 border p-3.5 sm:p-4 space-y-3 min-w-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Users className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
                Pod Seat Roster
              </h2>

              {isHost && openSeatsCount > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
                  <select
                    aria-label="Bot deck selection"
                    value={botDeckId}
                    onChange={(e) => setBotDeckId(e.target.value)}
                    className="flex-1 sm:flex-none min-w-0 w-full sm:w-auto sm:max-w-[160px] px-2.5 sm:px-2 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {renderDeckOptions('Bot Deck: ')}
                  </select>
                  <select
                    aria-label="Bot difficulty selection"
                    value={botDifficulty}
                    onChange={(e) => setBotDifficulty(e.target.value as BotDifficulty)}
                    className="flex-1 sm:flex-none min-w-0 sm:w-auto px-2.5 sm:px-2 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {BOT_DIFFICULTY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        Bot AI: {opt.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleAddBot()}
                    className="px-3 sm:px-2.5 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-medium border flex items-center justify-center gap-1 cursor-pointer shrink-0"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Bot className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                    + Add Bot
                  </button>
                </div>
              )}
            </div>

            <div className="space-y-2">
              {activeRoom.seats.map((seat) => {
                const isMe = seat.uid === user.uid && !seat.isBot;
                const isSeatHost = seat.uid === activeRoom.hostUid && !seat.isBot;
                return (
                  <div
                    key={seat.playerId}
                    className="p-3 border flex flex-wrap items-center justify-between gap-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: isMe ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-semibold shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: seat.isBot ? 'var(--accent-hover)' : 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                        }}
                      >
                        {seat.isBot ? <Bot className="w-3.5 h-3.5" /> : seat.seatIndex + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-semibold truncate">{seat.displayName}</span>
                          {isSeatHost && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 border shrink-0 whitespace-nowrap"
                              style={{
                                color: 'var(--status-warning)',
                                borderColor: 'var(--border-strong)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              <Crown className="w-2.5 h-2.5" />
                              Host
                            </span>
                          )}
                          {seat.isBot && (() => {
                            const chip = getBotDifficultyChipMeta(seat.botDifficulty);
                            return (
                              <>
                                <span
                                  className="text-[10px] px-1.5 py-0.5 border shrink-0 whitespace-nowrap"
                                  style={{
                                    color: 'var(--accent-hover)',
                                    borderColor: 'var(--border-subtle)',
                                    borderRadius: 'var(--radius-sm)',
                                  }}
                                >
                                  AI Bot
                                </span>
                                <span
                                  data-testid={`bot-difficulty-chip-${seat.playerId}`}
                                  title={`Bot Difficulty: ${chip.fullLabel}`}
                                  className="text-[10px] px-1.5 py-0.5 font-medium border shrink-0 whitespace-nowrap"
                                  style={{
                                    backgroundColor: chip.bg,
                                    color: chip.color,
                                    borderColor: chip.border,
                                    borderRadius: 'var(--radius-sm)',
                                  }}
                                >
                                  {chip.chipLabel}
                                </span>
                              </>
                            );
                          })()}
                        </div>
                        <div className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                          {seat.deckName
                            ? `${seat.deckName}${seat.commanderNames?.length ? ` — ${seat.commanderNames.join(' + ')}` : ''}`
                            : 'No deck selected yet'}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className="px-2 py-0.5 text-[11px] font-medium border"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: seat.ready
                            ? 'var(--status-success)'
                            : 'var(--border-subtle)',
                          color: seat.ready ? 'var(--status-success)' : 'var(--text-muted)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        {seat.ready ? 'Ready' : 'Picking Deck'}
                      </span>

                      {isHost && !isSeatHost && (
                        <button
                          type="button"
                          onClick={() => void roomService.removeSeatFromRoom(activeRoom.id, seat.playerId)}
                          aria-label={`Remove ${seat.displayName}`}
                          className="p-2 sm:p-1 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer"
                          style={{ color: 'var(--status-damage)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {Array.from({ length: openSeatsCount }).map((_, idx) => (
                <div
                  key={`open-${idx}`}
                  className="p-3 border border-dashed flex flex-wrap items-center justify-between gap-1.5 text-xs"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <span>Seat {activeRoom.seats.length + idx + 1} — Open for a friend or AI Bot</span>
                  <span>Share code {activeRoom.code}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right Panel: Your Seat + Host Start */}
          <div
            className="border p-3.5 sm:p-4 space-y-4 min-w-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <h2 className="text-sm font-semibold">Your Seat Setup</h2>

            {mySeat ? (
              <div className="space-y-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Select Your Commander Deck
                  </span>
                  <select
                    aria-label="Choose your seat deck"
                    value={mySeat.deckId ?? ''}
                    onChange={(e) => void handleSelectMyDeck(e.target.value)}
                    className="w-full px-3 py-2 min-h-[42px] sm:min-h-0 text-sm border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <option value="">-- Choose a Deck --</option>
                    {renderDeckOptions()}
                  </select>
                </label>

                <button
                  type="button"
                  disabled={!mySeat.deckId}
                  onClick={() =>
                    void roomService.toggleSeatReady(activeRoom.id, mySeat.playerId, !mySeat.ready)
                  }
                  className="w-full py-2.5 sm:py-2 px-3 min-h-[42px] sm:min-h-0 text-sm font-medium border flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: mySeat.ready ? 'rgba(34, 197, 94, 0.14)' : 'var(--bg-elevated)',
                    borderColor: mySeat.ready ? 'var(--status-success)' : 'var(--border-strong)',
                    color: mySeat.ready ? 'var(--status-success)' : 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {mySeat.ready ? 'Ready — Click to Unready' : 'Mark Ready'}
                </button>
              </div>
            ) : (
              <div
                className="p-3 border space-y-1.5 text-xs"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.08)',
                  borderColor: 'rgba(59, 130, 246, 0.35)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <div className="inline-flex items-center gap-1.5 font-semibold" style={{ color: 'var(--accent-hover)' }}>
                  <Eye className="w-3.5 h-3.5" />
                  Spectating Waiting Room ({activeRoom.spectators?.length ?? 1} viewer{(activeRoom.spectators?.length ?? 1) === 1 ? '' : 's'})
                </div>
                <p style={{ color: 'var(--text-secondary)' }}>
                  You&apos;ll enter the live read-only tabletop automatically as soon as the host launches the match.
                </p>
              </div>
            )}

            {isHost && (
              <div className="pt-3 border-t space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="space-y-2">
                  <div
                    className="text-[11px] font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Host Room Settings
                  </div>
                  <div className="flex flex-col gap-2 text-xs">
                    <div className="space-y-1">
                      <span className="text-[11px] font-medium block" style={{ color: 'var(--text-secondary)' }}>
                        Rules Mode
                      </span>
                      <div
                        role="group"
                        aria-label="Waiting room rules mode"
                        className="grid grid-cols-2 gap-1 p-0.5 border"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-strong)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        {([
                          { value: 'auto' as const, label: 'Auto Rules' },
                          { value: 'full_manual' as const, label: 'Full Manual Tabletop' },
                        ]).map((opt) => {
                          const active = (activeRoom.settings.rulesMode ?? 'auto') === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              aria-pressed={active}
                              onClick={() =>
                                void roomService.updateRoomSettings(activeRoom.id, {
                                  rulesMode: opt.value,
                                })
                              }
                              className="py-2 sm:py-1 px-1.5 min-h-[40px] sm:min-h-0 text-[11px] font-semibold leading-tight cursor-pointer transition-colors"
                              style={{
                                backgroundColor: active
                                  ? opt.value === 'full_manual'
                                    ? 'rgba(251, 191, 36, 0.22)'
                                    : 'var(--accent-primary)'
                                  : 'transparent',
                                color: active
                                  ? opt.value === 'full_manual'
                                    ? 'var(--status-warning)'
                                    : '#ffffff'
                                  : 'var(--text-muted)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <label className="inline-flex items-center justify-between gap-2 py-1 sm:py-0 min-h-[36px] sm:min-h-0 cursor-pointer">
                      <span style={{ color: 'var(--text-secondary)' }}>Free 1st Mulligan</span>
                      <input
                        type="checkbox"
                        className="w-4 h-4 sm:w-auto sm:h-auto"
                        checked={activeRoom.settings.freeFirstMulligan}
                        onChange={(e) =>
                          void roomService.updateRoomSettings(activeRoom.id, {
                            freeFirstMulligan: e.target.checked,
                          })
                        }
                      />
                    </label>
                    <label className="inline-flex items-center justify-between gap-2 py-1 sm:py-0 min-h-[36px] sm:min-h-0 cursor-pointer">
                      <span style={{ color: 'var(--text-secondary)' }}>Host-Approved Undo</span>
                      <input
                        type="checkbox"
                        className="w-4 h-4 sm:w-auto sm:h-auto"
                        checked={activeRoom.settings.allowUndo}
                        onChange={(e) =>
                          void roomService.updateRoomSettings(activeRoom.id, {
                            allowUndo: e.target.checked,
                          })
                        }
                      />
                    </label>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!canStart || startingGame}
                  onClick={() => void handleStart()}
                  className="w-full py-2.5 px-4 min-h-[44px] sm:min-h-0 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#ffffff',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <Play className="w-4 h-4" />
                  {startingGame ? 'Launching Table...' : 'Start Commander Match'}
                </button>
                {!canStart && (
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Requires at least {activeRoom.isSoloGoldfish ? '1 seat' : '2 seats (friends or AI bots)'}{' '}
                    with a selected deck on every seat.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // MAIN LOBBY HOME
  return (
    <div className="space-y-6">
      {roomNotice && (
        <div
          data-testid="room-closure-notice"
          role="alert"
          className="p-3.5 border text-xs flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.14)',
            borderColor: 'var(--status-warning)',
            color: 'var(--status-warning)',
            borderRadius: 'var(--radius-md)',
          }}
        >
          <span className="inline-flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {roomNotice.message}
          </span>
          {onDismissRoomNotice && (
            <button
              type="button"
              onClick={onDismissRoomNotice}
              aria-label="Dismiss room notice"
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
              style={{ color: 'inherit' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {lobbyError && (
        <div
          role="alert"
          className="p-3 border text-xs"
          style={{
            backgroundColor: 'rgba(248, 113, 113, 0.08)',
            borderColor: 'var(--status-damage)',
            color: 'var(--status-damage)',
            borderRadius: 'var(--radius-md)',
          }}
        >
          {lobbyError}
        </div>
      )}

      {/* Quick Play Bar: Solo Goldfish + 4-Player AI Bot Pod */}
      <section
        className="p-3.5 sm:p-5 border space-y-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight">Quick Launch Commander</h1>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              Test opening hands in Solo Goldfish or jump straight into a 4-player pod against AI
              bots.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap w-full sm:w-auto">
            <label className="flex items-center gap-2 text-xs flex-1 sm:flex-none min-w-0">
              <span className="shrink-0" style={{ color: 'var(--text-secondary)' }}>
                Deck:
              </span>
              <select
                aria-label="Quick launch deck"
                value={selectedQuickDeck?.id ?? ''}
                onChange={(e) => setQuickDeckId(e.target.value)}
                className="w-full sm:w-auto sm:min-w-[220px] max-w-full min-w-0 px-3 py-2 sm:py-1.5 min-h-[42px] sm:min-h-0 text-sm border outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                {renderDeckOptions()}
              </select>
            </label>
            {selectedQuickDeck?.colorIdentity && (
              <ColorIdentityPips colors={selectedQuickDeck.colorIdentity} size="sm" />
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2.5 flex-wrap w-full sm:w-auto">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Rules Mode:
            </span>
            <div
              role="group"
              aria-label="Quick launch rules mode"
              className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto p-0.5 border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <button
                type="button"
                aria-pressed={quickRulesMode === 'auto'}
                onClick={() => setQuickRulesMode('auto')}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight cursor-pointer transition-colors"
                style={{
                  backgroundColor: quickRulesMode === 'auto' ? 'var(--accent-primary)' : 'transparent',
                  color: quickRulesMode === 'auto' ? '#ffffff' : 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                Auto Rules
              </button>
              <button
                type="button"
                aria-pressed={quickRulesMode === 'full_manual'}
                onClick={() => setQuickRulesMode('full_manual')}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight cursor-pointer transition-colors"
                style={{
                  backgroundColor:
                    quickRulesMode === 'full_manual' ? 'rgba(251, 191, 36, 0.22)' : 'transparent',
                  color:
                    quickRulesMode === 'full_manual'
                      ? 'var(--status-warning)'
                      : 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Hand className="w-3.5 h-3.5 shrink-0" />
                Full Manual Tabletop
              </button>
            </div>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {quickRulesMode === 'full_manual'
                ? 'Zero mana/timing/trigger blocks — play and resolve every card effect manually by hand.'
                : 'Hybrid rules engine with automated triggers, stack, mana, and Tabletop Assist fallback.'}
            </span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap w-full sm:w-auto">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Bot Difficulty:
            </span>
            <div
              role="group"
              aria-label="Quick launch bot difficulty"
              className="grid grid-cols-3 sm:inline-flex w-full sm:w-auto p-0.5 border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {BOT_DIFFICULTY_OPTIONS.map((opt) => {
                const active = quickBotDifficulty === opt.value;
                const activeBg =
                  opt.value === 'casual'
                    ? 'rgba(52, 211, 153, 0.22)'
                    : opt.value === 'competitive'
                      ? 'rgba(248, 113, 113, 0.22)'
                      : 'var(--accent-primary)';
                const activeColor =
                  opt.value === 'casual'
                    ? 'var(--status-success)'
                    : opt.value === 'competitive'
                      ? 'var(--status-damage)'
                      : '#ffffff';
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    title={opt.description}
                    onClick={() => {
                      setQuickBotDifficulty(opt.value);
                      setQuickBotDifficultyTouched(true);
                    }}
                    className="inline-flex items-center justify-center gap-1 px-2.5 sm:px-3 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? activeBg : 'transparent',
                      color: active ? activeColor : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <div
            className="p-3.5 sm:p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div className="space-y-1 min-w-0">
              <div className="text-sm font-semibold flex items-center gap-2">
                <Play className="w-4 h-4 shrink-0" style={{ color: 'var(--status-success)' }} />
                Quick Solo Goldfish
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                1-player sandbox with London Mulligan, turn sequencing, mana curve feel, and
                Tabletop Assist.
              </p>
            </div>
            <button
              type="button"
              disabled={quickLaunching !== null || !selectedQuickDeck}
              onClick={() => void handleQuickSolo()}
              className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2.5 sm:py-2 text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50 border transition-colors hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                borderColor: 'rgba(52, 211, 153, 0.45)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {quickLaunching === 'solo' ? 'Starting...' : 'Start Solo'}
            </button>
          </div>

          <div
            className="p-3.5 sm:p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <div className="space-y-1 min-w-0">
              <div className="text-sm font-semibold flex items-center gap-2">
                <Bot className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                Quick 4-Player Pod vs. AI Bots
              </div>
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Auto-fills 3 AI bot seats with the other Commander decks and launches immediately.
              </p>
            </div>
            <button
              type="button"
              disabled={quickLaunching !== null || !selectedQuickDeck}
              onClick={() => void handleQuickBots()}
              className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2.5 sm:py-2 text-xs font-semibold shrink-0 cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {quickLaunching === 'bots' ? 'Starting...' : 'Play vs 3 Bots'}
            </button>
          </div>
        </div>
      </section>

      {/* Two-Column Multiplayer Section: Create Private Room + Join / Active Rooms */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Create Private Room */}
        <section
          className="lg:col-span-7 p-3.5 sm:p-5 border space-y-4 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="flex items-center gap-2">
            <Settings2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <h2 className="text-base font-semibold">Create Private Commander Room</h2>
          </div>

          <form onSubmit={handleCreateRoom} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Room Name
                </span>
                <input
                  type="text"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder="Friday Night Pod"
                  className="w-full px-3 py-2 min-h-[42px] sm:min-h-0 text-sm border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Max Players (2–6)
                </span>
                <select
                  value={maxPlayers}
                  onChange={(e) => setMaxPlayers(Number(e.target.value))}
                  className="w-full px-3 py-2 min-h-[42px] sm:min-h-0 text-sm border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  {[2, 3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n} Players {n === 4 ? '(Standard Pod)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Friend-Pod Settings */}
            <div
              className="p-3.5 border space-y-3"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                Friend-Pod House Rules
              </div>

              {/* Rules Mode Selector */}
              <div className="space-y-1.5">
                <span className="text-xs font-medium block" style={{ color: 'var(--text-secondary)' }}>
                  Rules Mode
                </span>
                <div
                  role="group"
                  aria-label="Create room rules mode"
                  className="grid grid-cols-2 gap-1.5 p-1 border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <button
                    type="button"
                    aria-pressed={(settings.rulesMode ?? 'auto') === 'auto'}
                    onClick={() => setSettings((s) => ({ ...s, rulesMode: 'auto' }))}
                    className="inline-flex items-center justify-center gap-1.5 py-2 sm:py-1.5 px-2 sm:px-2.5 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight text-center cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        (settings.rulesMode ?? 'auto') === 'auto'
                          ? 'var(--accent-primary)'
                          : 'transparent',
                      color:
                        (settings.rulesMode ?? 'auto') === 'auto'
                          ? '#ffffff'
                          : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    Auto Rules
                  </button>
                  <button
                    type="button"
                    aria-pressed={settings.rulesMode === 'full_manual'}
                    onClick={() => setSettings((s) => ({ ...s, rulesMode: 'full_manual' }))}
                    className="inline-flex items-center justify-center gap-1.5 py-2 sm:py-1.5 px-2 sm:px-2.5 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight text-center cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        settings.rulesMode === 'full_manual'
                          ? 'rgba(251, 191, 36, 0.22)'
                          : 'transparent',
                      color:
                        settings.rulesMode === 'full_manual'
                          ? 'var(--status-warning)'
                          : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Hand className="w-3.5 h-3.5 shrink-0" />
                    Full Manual Tabletop
                  </button>
                </div>
                <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {settings.rulesMode === 'full_manual'
                    ? 'Tabletop mode: play any card freely with full manual dice, tokens, counters, peeking, DFC flips, and markers.'
                    : 'Automated rules enforcement for mana, combat, priority, and card effects (with Tabletop Assist always available).'}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Starting Life
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={settings.startingLife}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, startingLife: Number(e.target.value) || 40 }))
                    }
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-sm border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Commander Dmg Lethal
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settings.commanderDamageThreshold}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        commanderDamageThreshold: Number(e.target.value) || 21,
                      }))
                    }
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-sm border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Poison Threshold
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={settings.poisonThreshold}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, poisonThreshold: Number(e.target.value) || 10 }))
                    }
                    className="w-full px-2.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-sm border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                      fontFamily: 'var(--font-mono)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  />
                </label>
              </div>

              <div className="flex flex-wrap gap-3 sm:gap-4 pt-1">
                <label className="inline-flex items-center gap-2 text-xs py-1 sm:py-0 min-h-[36px] sm:min-h-0 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 sm:w-auto sm:h-auto"
                    checked={settings.freeFirstMulligan}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, freeFirstMulligan: e.target.checked }))
                    }
                  />
                  <span>Free First London Mulligan</span>
                </label>

                <label className="inline-flex items-center gap-2 text-xs py-1 sm:py-0 min-h-[36px] sm:min-h-0 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 sm:w-auto sm:h-auto"
                    checked={settings.allowUndo}
                    onChange={(e) => setSettings((s) => ({ ...s, allowUndo: e.target.checked }))}
                  />
                  <span>Host-Approved Undo Enabled</span>
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={creatingRoom}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2.5 text-sm font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Plus className="w-4 h-4" />
              {creatingRoom ? 'Creating Room...' : 'Create Private Room'}
            </button>
          </form>
        </section>

        {/* Join by 6-Char Code + Active Rooms */}
        <section className="lg:col-span-5 space-y-5 min-w-0">
          <div
            className="p-3.5 sm:p-5 border space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <h2 className="text-base font-semibold">Join Room by Code</h2>
            </div>

            <form onSubmit={handleJoinCode} className="flex gap-2">
              <input
                type="text"
                maxLength={8}
                aria-label="Room join code"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="6-CHAR CODE"
                className="flex-1 min-w-0 px-3 py-2 min-h-[42px] sm:min-h-0 text-sm uppercase tracking-widest border outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                  fontFamily: 'var(--font-mono)',
                  borderRadius: 'var(--radius-md)',
                }}
              />
              <button
                type="submit"
                disabled={joiningRoom || !joinCode.trim()}
                className="px-4 py-2 min-h-[42px] sm:min-h-0 text-sm font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-strong)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <UserPlus className="w-4 h-4" />
                Join
              </button>
            </form>
          </div>

          <div
            className="p-3.5 sm:p-5 border space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Active Pod Rooms</h2>
              <button
                type="button"
                onClick={() => void refreshActiveRooms()}
                aria-label="Refresh active rooms"
                className="p-2 sm:p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center border cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingRooms ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {activeRooms.length === 0 ? (
              <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                No open rooms right now. Create a private room or launch a quick bot pod above.
              </p>
            ) : (
              <div className="space-y-2">
                {activeRooms.map((room) => {
                  const isAlreadySeated = room.seats.some(
                    (s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid)
                  );
                  return (
                  <div
                    key={room.id}
                    className="p-3 border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold truncate">{room.name}</span>
                        <span
                          className="text-[10px] px-1.5 py-0.5 border"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                            fontFamily: 'var(--font-mono)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {room.code}
                        </span>
                        {room.settings.rulesMode === 'full_manual' && (
                          <span
                            className="text-[10px] px-1.5 py-0.5 font-semibold border"
                            style={{
                              backgroundColor: 'rgba(251, 191, 36, 0.14)',
                              borderColor: 'rgba(251, 191, 36, 0.4)',
                              color: 'var(--status-warning)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            Full Manual
                          </span>
                        )}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        Host: {room.hostName} &middot; {room.seats.length}/{room.maxPlayers} seats
                        &middot; {room.status}
                        {(room.spectators?.length ?? 0) > 0 && (
                          <> &middot; {room.spectators!.length} watching</>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 w-full sm:w-auto">
                      {room.status === 'lobby' ? (
                        <button
                          type="button"
                          disabled={joiningRoom}
                          onClick={() => void handleJoinExisting(room.code)}
                          className="flex-1 sm:flex-none min-h-[40px] sm:min-h-0 px-3 py-2 sm:py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 shrink-0"
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: '#ffffff',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {isAlreadySeated ? 'Rejoin' : 'Join'}
                        </button>
                      ) : isAlreadySeated ? (
                        <button
                          type="button"
                          disabled={joiningRoom}
                          onClick={() => void handleJoinExisting(room.code)}
                          className="flex-1 sm:flex-none min-h-[40px] sm:min-h-0 px-3 py-2 sm:py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50 shrink-0"
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: '#ffffff',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          Rejoin
                        </button>
                      ) : (
                        <span
                          className="px-2 py-1 text-[11px] font-medium border shrink-0 select-none"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-muted)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          In Progress
                        </span>
                      )}
                      {!isAlreadySeated && (
                        <button
                          type="button"
                          disabled={joiningRoom}
                          onClick={() => void handleSpectateExisting(room.id)}
                          className="flex-1 sm:flex-none min-h-[40px] sm:min-h-0 px-2.5 py-2 sm:py-1.5 text-xs font-medium border inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 shrink-0 hover:brightness-110"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                          title={`Watch ${room.name} in read-only Spectator Mode`}
                        >
                          <Eye className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
                          Watch (Spectate)
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
