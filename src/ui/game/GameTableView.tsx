import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  Flag,
  FlaskConical,
  Lightbulb,
  LogOut,
  Pin,
  PinOff,
  Puzzle,
  RotateCcw,
  Trophy,
  UserCheck,
  Users,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import {
  getAttackablePlaneswalkers,
  getLegalActions,
  hasDefenderDeclaredBlockers,
  isCardPermanentFace,
  isPureLandCard,
} from '@/engine';
import {
  applyTableArrowMutation,
  detectGameAudioCues,
  getSeatArrowColor,
  pruneTableArrows,
  soundService,
} from '@/services';
import { TableVfxLayer, useGameVfx } from '@/ui/vfx';
import { TutorialOverlay, useTutorial } from '@/ui/tutorial';
import { DIFFICULTY_STYLES, formatPuzzleSolutionSteps } from '@/ui/puzzles';
import type {
  CardInstance,
  GameAction,
  GameRoom,
  GameState,
  PuzzleDefinition,
  PuzzleOutcome,
  RoomSeat,
  StackItem,
  TableArrow,
  TableArrowAnchor,
  TargetRef,
} from '@/types';
import './tabletop.css';
import { getAudioSettingsFromPrefs, useTableDisplayPrefs } from './displayPrefs';
import type { CardDragPayload } from './dragTypes';
import { CardContextMenu, type CardContextMenuState } from './CardContextMenu';
import { HandAndZonesDock } from './HandAndZonesDock';
import {
  inspectCastRequirements,
  isCreatureType,
  isLandType,
  matchesBattlefieldTargetSpec,
  STEP_LABELS,
  type DraftAttackTarget,
} from './helpers';
import { LibraryContextMenu, type LibraryContextMenuState } from './LibraryContextMenu';
import { ManualPeekModal } from './ManualPeekModal';
import { ManualTabletopToolbar } from './ManualTabletopToolbar';
import { MulliganOverlay } from './MulliganOverlay';
import { OpponentBoardModal } from './OpponentBoardModal';
import { OpponentsStrip } from './OpponentsStrip';
import { PendingChoiceModal } from './PendingChoiceModal';
import {
  clearPhaseReminderHold,
  evaluateTriggeredReminders,
  markPhaseReminderHold,
  PhaseReminderBanners,
  PhaseRemindersModal,
  usePhaseReminders,
  type ActiveReminderBanner,
} from './PhaseRemindersModal';
import { QuadTableLayout } from './QuadTableLayout';
import { RightSidebar, type MobileSidebarTab } from './RightSidebar';
import { TableArrowsOverlay, type TableArrowPreview } from './TableArrowsOverlay';
import { TabletopAssistDrawer, type AssistTab } from './TabletopAssistDrawer';
import { TopControlBar } from './TopControlBar';
import { VictoryOverlay } from './VictoryOverlay';
import { YourBattlefield, type PendingCastDraft } from './YourBattlefield';
import { ZoneViewerModal } from './ZoneViewerModal';

interface TablePresenceNotice {
  id: string;
  tone: 'warning' | 'danger' | 'info';
  kind: 'left' | 'host_left' | 'conceded' | 'rejoined';
  message: string;
  detail?: string;
}

export interface GameTablePuzzleSession {
  puzzle: PuzzleDefinition;
  outcome: PuzzleOutcome;
  alreadySolved: boolean;
  hasNextPuzzle: boolean;
  onResetPuzzle: () => void;
  onNextPuzzle?: () => void;
  onExitToPuzzles: () => void;
}

export interface GameTableViewProps {
  room: GameRoom;
  gameState: GameState;
  myPlayerId: string;
  isHost: boolean;
  sandboxMode?: boolean;
  onSwitchSandboxSeat?: (playerId: string) => void;
  onResetSandbox?: () => void;
  puzzleSession?: GameTablePuzzleSession | null;
  actionFeedback?: string | null;
  onDispatchAction: (action: GameAction) => void;
  onExitGame: () => void;
}

export function GameTableView({
  room,
  gameState,
  myPlayerId,
  isHost,
  sandboxMode = false,
  onSwitchSandboxSeat,
  onResetSandbox,
  puzzleSession = null,
  actionFeedback,
  onDispatchAction,
  onExitGame,
}: GameTableViewProps): React.JSX.Element {
  // Persistent user display preferences (Full Card vs Arena Art Tile, 3D Focus / 4-Player Full Quad / 3D Tilted Quad, Playmat Tint, Animations)
  const { prefs, updatePrefs, applyPreset, resetPrefs } = useTableDisplayPrefs();

  // Client-side mechanic & keyword VFX diff hook
  const vfx = useGameVfx(gameState, prefs.animations);
  const tutorial = useTutorial('table');

  // Persisted Personal Phase Reminders (Cockatrice / Tabletop)
  const {
    reminders,
    activeCount: reminderCount,
    addReminder,
    toggleReminder,
    removeReminder,
    clearReminders,
    replaceReminders,
  } = usePhaseReminders();
  const [remindersOpen, setRemindersOpen] = useState(false);
  const [activeReminderBanners, setActiveReminderBanners] = useState<ActiveReminderBanner[]>([]);
  const remindersRef = useRef(reminders);
  remindersRef.current = reminders;
  const lastReminderPhaseKeyRef = useRef<string | null>(null);

  // Ephemeral Cockatrice-style Pointing & Politics Arrows (synced via room.tableArrows + optimistic local state)
  const [localArrows, setLocalArrows] = useState<TableArrow[]>(() =>
    pruneTableArrows(room.tableArrows)
  );
  const [pinNewArrows, setPinNewArrows] = useState(false);
  const [pointingSource, setPointingSource] = useState<{
    anchor: TableArrowAnchor;
    sourceName: string;
  } | null>(null);
  const [pointingLabel, setPointingLabel] = useState('');
  const [shiftDragPreview, setShiftDragPreview] = useState<TableArrowPreview | null>(null);
  const shiftDragCleanupRef = useRef<(() => void) | null>(null);
  const isShiftDraggingArrowRef = useRef(false);
  const suppressNextClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const initialDocTitleRef = useRef<string>(
    typeof document !== 'undefined' && document.title && !document.title.startsWith('🔔 ')
      ? document.title
      : 'BH-MTG'
  );

  useEffect(() => {
    return () => {
      shiftDragCleanupRef.current?.();
      shiftDragCleanupRef.current = null;
      isShiftDraggingArrowRef.current = false;
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  const myPlayerSeat = useMemo(
    () => gameState.players.find((p) => p.id === myPlayerId),
    [gameState.players, myPlayerId],
  );
  const mySeatIndex = myPlayerSeat?.seatIndex ?? 0;
  const myAuthorName = myPlayerSeat?.name ?? 'Player';
  const myArrowColor = getSeatArrowColor(mySeatIndex);

  useEffect(() => {
    if (room.tableArrows !== undefined) {
      setLocalArrows(pruneTableArrows(room.tableArrows));
    }
  }, [room.tableArrows]);

  // Prune expired non-pinned local arrows promptly so localArrows.length and Escape checks stay accurate
  useEffect(() => {
    const now = Date.now();
    let earliestExpiry = Infinity;
    for (const arrow of localArrows) {
      if (!arrow.pinned && typeof arrow.expiresAt === 'number') {
        if (arrow.expiresAt < earliestExpiry) {
          earliestExpiry = arrow.expiresAt;
        }
      }
    }
    if (!Number.isFinite(earliestExpiry)) return;
    const delayMs = Math.max(0, earliestExpiry - now + 60);
    const timer = window.setTimeout(() => {
      setLocalArrows((prev) => pruneTableArrows(prev));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [localArrows]);

  const emitArrowAction = useCallback(
    (
      action: Extract<GameAction, { type: 'TABLE_ARROW' }>
    ) => {
      setLocalArrows((prev) =>
        applyTableArrowMutation(prev, action, myAuthorName, mySeatIndex)
      );
      onDispatchAction(action);
    },
    [myAuthorName, mySeatIndex, onDispatchAction],
  );

  const createTableArrow = useCallback(
    (from: TableArrowAnchor, to: TableArrowAnchor, customLabel?: string) => {
      if (from.kind === to.kind && from.id === to.id) return;
      const arrowId = `arr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      emitArrowAction({
        type: 'TABLE_ARROW',
        playerId: myPlayerId,
        op: 'add',
        arrow: {
          id: arrowId,
          from,
          to,
          label: customLabel?.trim() || undefined,
          pinned: pinNewArrows,
          color: myArrowColor,
        },
      });
    },
    [emitArrowAction, myArrowColor, myPlayerId, pinNewArrows],
  );

  const handleRemoveArrow = useCallback(
    (arrowId: string) => {
      emitArrowAction({
        type: 'TABLE_ARROW',
        playerId: myPlayerId,
        op: 'remove',
        arrowId,
      });
    },
    [emitArrowAction, myPlayerId],
  );

  const handleClearArrows = useCallback(() => {
    emitArrowAction({
      type: 'TABLE_ARROW',
      playerId: myPlayerId,
      op: 'clear',
    });
  }, [emitArrowAction, myPlayerId]);

  const resolveDomArrowAnchor = useCallback(
    (target: EventTarget | null, allowPlayers: boolean): TableArrowAnchor | null => {
      if (!(target instanceof Element)) return null;
      const stackEl = target.closest<HTMLElement>('[data-stack-id]');
      if (stackEl?.dataset.stackId) {
        return { kind: 'stack', id: stackEl.dataset.stackId };
      }
      const cardEl = target.closest<HTMLElement>('[data-card-id]');
      if (cardEl?.dataset.cardId) {
        return { kind: 'card', id: cardEl.dataset.cardId };
      }
      if (allowPlayers) {
        const arrowPlayerEl = target.closest<HTMLElement>('[data-arrow-player]');
        if (arrowPlayerEl?.dataset.arrowPlayer) {
          return { kind: 'player', id: arrowPlayerEl.dataset.arrowPlayer };
        }
        const playerEl = target.closest<HTMLElement>('[data-player-id]');
        if (
          playerEl?.dataset.playerId &&
          playerEl.getAttribute('data-testid') !== 'vfx-life-delta'
        ) {
          return { kind: 'player', id: playerEl.dataset.playerId };
        }
      }
      return null;
    },
    [],
  );

  const handleTableDragStartCapture = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (isShiftDraggingArrowRef.current || e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, []);

  const handleTableMouseDownForShiftArrow = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!e.shiftKey || e.button !== 0) return;
      const sourceAnchor = resolveDomArrowAnchor(e.target, false);
      if (!sourceAnchor) return;

      e.preventDefault();
      isShiftDraggingArrowRef.current = true;
      setShiftDragPreview({
        from: sourceAnchor,
        toPoint: { x: e.clientX, y: e.clientY },
        color: myArrowColor,
      });

      const onMouseMove = (moveEvent: MouseEvent) => {
        setShiftDragPreview({
          from: sourceAnchor,
          toPoint: { x: moveEvent.clientX, y: moveEvent.clientY },
          color: myArrowColor,
        });
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        window.removeEventListener('blur', onBlurCancel);
        isShiftDraggingArrowRef.current = false;
        shiftDragCleanupRef.current = null;
      };

      const onBlurCancel = () => {
        cleanup();
        setShiftDragPreview(null);
      };

      const onMouseUp = (upEvent: MouseEvent) => {
        cleanup();
        setShiftDragPreview(null);

        // Suppress trailing synthesized click so Shift+Drag release on the same card never plays/taps/casts it!
        suppressNextClickRef.current = true;
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressNextClickRef.current = false;
          suppressClickTimerRef.current = null;
        }, 60);

        const hitEl =
          typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(upEvent.clientX, upEvent.clientY) ?? upEvent.target
            : upEvent.target;
        const targetAnchor = resolveDomArrowAnchor(hitEl, true);
        if (targetAnchor) {
          createTableArrow(sourceAnchor, targetAnchor);
        }
      };

      shiftDragCleanupRef.current?.();
      shiftDragCleanupRef.current = cleanup;
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
      window.addEventListener('blur', onBlurCancel);
    },
    [createTableArrow, myArrowColor, resolveDomArrowAnchor],
  );

  const handleTableClickCaptureForPointing = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
          suppressClickTimerRef.current = null;
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (!pointingSource) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest('[data-testid="pointing-arrow-banner"]')) return;

      const destAnchor = resolveDomArrowAnchor(targetEl, true);
      if (!destAnchor) return;

      e.preventDefault();
      e.stopPropagation();
      createTableArrow(pointingSource.anchor, destAnchor, pointingLabel);
      setPointingSource(null);
      setPointingLabel('');
    },
    [createTableArrow, pointingLabel, pointingSource, resolveDomArrowAnchor],
  );

  // Audio SFX & Turn/Priority Chime + Hidden Tab Title Pulse
  const audioSettings = useMemo(() => getAudioSettingsFromPrefs(prefs), [prefs]);
  const audioSettingsRef = useRef(audioSettings);
  audioSettingsRef.current = audioSettings;
  const prevAudioStateRef = useRef<GameState | null>(null);

  useEffect(() => {
    soundService.ensureUnlockedOnGesture();
  }, []);

  useEffect(() => {
    const prev = prevAudioStateRef.current;
    prevAudioStateRef.current = gameState;
    if (!prev || prev === gameState) return;
    const cues = detectGameAudioCues(prev, gameState, myPlayerId);
    for (const cue of cues) {
      soundService.play(cue, audioSettingsRef.current);
    }
  }, [gameState, myPlayerId]);

  // Phase Reminder triggering on every step transition
  useEffect(() => {
    if (gameState.status !== 'playing') {
      clearPhaseReminderHold();
      return;
    }
    const phaseKey = `${gameState.gameId}:${gameState.turnNumber}:${gameState.activePlayerIndex}:${gameState.step}`;
    if (lastReminderPhaseKeyRef.current === phaseKey) return;
    lastReminderPhaseKeyRef.current = phaseKey;
    clearPhaseReminderHold(phaseKey);

    const currentActive = gameState.players[gameState.activePlayerIndex];
    const isMyActiveTurn = currentActive?.id === myPlayerId;
    const { triggered, remaining } = evaluateTriggeredReminders(
      remindersRef.current,
      gameState.step,
      isMyActiveTurn,
    );
    if (triggered.length === 0) return;

    // Record step-scoped hold BEFORE removing `one_shot` reminders so App.tsx auto-skip stays paused on this step!
    markPhaseReminderHold(phaseKey);

    const hasOneShot = triggered.some((r) => r.frequency === 'one_shot');
    if (hasOneShot) {
      replaceReminders(remaining);
    }

    setActiveReminderBanners((prev) => {
      const next = [...prev];
      for (const rem of triggered) {
        const bannerId = `${phaseKey}:${rem.id}`;
        if (!next.some((b) => b.id === bannerId)) {
          next.push({
            id: bannerId,
            reminderId: rem.id,
            step: rem.step,
            note: rem.note,
            turnNumber: gameState.turnNumber,
          });
        }
      }
      return next.slice(-4);
    });

    soundService.play('phase_reminder', audioSettingsRef.current);
  }, [
    gameState.gameId,
    gameState.status,
    gameState.turnNumber,
    gameState.activePlayerIndex,
    gameState.step,
    gameState.players,
    myPlayerId,
    replaceReminders,
  ]);

  // Pure UI interaction state (never mutates GameState!)
  const [hoveredCardId, setHoveredCardId] = useState<string | null>(null);
  const [pinnedCardId, setPinnedCardId] = useState<string | null>(null);
  const [hoveredStackItem, setHoveredStackItem] = useState<StackItem | null>(null);
  const hoverIntentTimerRef = useRef<number | null>(null);

  // Anti-flicker 65ms enter / 85ms leave hover-intent for Card Inspector (suppressed on coarse touchscreens so taps don't stick hover!)
  const handleInspectHover = useCallback((instanceId: string | null) => {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(hover: none) and (pointer: coarse)').matches
    ) {
      return;
    }
    if (hoverIntentTimerRef.current !== null) {
      window.clearTimeout(hoverIntentTimerRef.current);
      hoverIntentTimerRef.current = null;
    }
    const delay = instanceId ? 65 : 85;
    hoverIntentTimerRef.current = window.setTimeout(() => {
      setHoveredCardId(instanceId);
      hoverIntentTimerRef.current = null;
    }, delay);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverIntentTimerRef.current !== null) {
        window.clearTimeout(hoverIntentTimerRef.current);
      }
    };
  }, []);
  const [expandedOpponentId, setExpandedOpponentId] = useState<string | null>(null);
  const [fullBoardOpponentId, setFullBoardOpponentId] = useState<string | null>(null);
  const isFullManual = gameState.settings.rulesMode === 'full_manual';
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistInitialTab, setAssistInitialTab] = useState<AssistTab | undefined>(undefined);
  const [mobileSidebarTab, setMobileSidebarTab] = useState<MobileSidebarTab | null>(null);
  const isCompactPhoneViewport =
    typeof window !== 'undefined' &&
    (window.innerWidth < 768 || (window.innerWidth < 1024 && window.innerHeight <= 500));
  const [manualToolbarOpen, setManualToolbarOpen] = useState<boolean>(
    () => isFullManual && !isCompactPhoneViewport,
  );
  const [tokenDialogTrigger, setTokenDialogTrigger] = useState(0);
  const [cardContextMenu, setCardContextMenu] = useState<CardContextMenuState | null>(null);
  const [libraryContextMenu, setLibraryContextMenu] = useState<LibraryContextMenuState | null>(null);
  const [dismissedPeekIds, setDismissedPeekIds] = useState<string[]>([]);
  const [minimizedManualChoice, setMinimizedManualChoice] = useState(false);
  const [puzzleHintOpen, setPuzzleHintOpen] = useState(false);
  const [puzzleSolutionOpen, setPuzzleSolutionOpen] = useState(false);

  useEffect(() => {
    setPuzzleHintOpen(false);
    setPuzzleSolutionOpen(false);
  }, [puzzleSession?.puzzle.id]);

  useEffect(() => {
    if (puzzleSession?.outcome === 'solved') {
      setPuzzleHintOpen(false);
    }
  }, [puzzleSession?.outcome]);

  const puzzleForSolutionSteps = puzzleSession?.puzzle;
  const puzzleSolutionSteps = useMemo(
    () => (puzzleForSolutionSteps ? formatPuzzleSolutionSteps(puzzleForSolutionSteps) : []),
    [puzzleForSolutionSteps],
  );

  useEffect(() => {
    const compactPhone =
      typeof window !== 'undefined' &&
      (window.innerWidth < 768 || (window.innerWidth < 1024 && window.innerHeight <= 500));
    setManualToolbarOpen(isFullManual && !compactPhone);
  }, [isFullManual]);

  const showManualToolbar = manualToolbarOpen;

  const handleCardContextMenu = useCallback((e: React.MouseEvent, instance: CardInstance) => {
    e.preventDefault();
    e.stopPropagation();
    setLibraryContextMenu(null);
    setPinnedCardId(instance.instanceId);
    setCardContextMenu({
      instanceId: instance.instanceId,
      x: e.clientX,
      y: e.clientY,
    });
  }, []);

  const handleLibraryContextMenu = useCallback((e: React.MouseEvent, targetPlayerId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setCardContextMenu(null);
    setLibraryContextMenu({
      targetPlayerId,
      x: e.clientX,
      y: e.clientY,
    });
  }, []);

  const activeVisiblePeek = useMemo(() => {
    const peeks = gameState.activePeeks ?? [];
    for (let i = peeks.length - 1; i >= 0; i--) {
      const p = peeks[i];
      if (p.viewerPlayerId === myPlayerId) {
        return p;
      }
      if (p.revealToAll && !dismissedPeekIds.includes(p.id)) {
        return p;
      }
    }
    return null;
  }, [dismissedPeekIds, gameState.activePeeks, myPlayerId]);

  const handleOpenCardMods = useCallback((instanceId: string) => {
    setPinnedCardId(instanceId);
    setAssistInitialTab('permanent');
    setAssistOpen(true);
  }, []);
  const [dismissedVictoryOverlay, setDismissedVictoryOverlay] = useState(false);
  const [zoneViewer, setZoneViewer] = useState<{
    playerId: string;
    zone: 'graveyard' | 'exile' | 'library';
  } | null>(null);

  // Combat UI draft state
  const [draftAttackers, setDraftAttackers] = useState<Record<string, DraftAttackTarget>>({});
  const [defaultAttackTarget, setDefaultAttackTarget] = useState<DraftAttackTarget | null>(null);
  const [defenderExplicitlyChosen, setDefenderExplicitlyChosen] = useState(false);
  const [bulkAttackAllActive, setBulkAttackAllActive] = useState(false);
  const [draftBlockers, setDraftBlockers] = useState<Record<string, string>>({});
  const [selectedBlockerId, setSelectedBlockerId] = useState<string | null>(null);

  // Pre-cast targeting / X-value UI draft state
  const [pendingCast, setPendingCast] = useState<PendingCastDraft | null>(null);
  const [clickNotice, setClickNotice] = useState<string | null>(null);
  const [activeDrag, setActiveDrag] = useState<CardDragPayload | null>(null);

  // Prominent dismissible notifications when a player quits/leaves, host disconnects, rejoins, or concedes
  const [presenceNotices, setPresenceNotices] = useState<TablePresenceNotice[]>([]);
  const prevRoomSeatsRef = useRef<{ roomId: string; seats: RoomSeat[] } | null>(null);
  const prevPlayersRef = useRef<{
    gameId: string;
    players: Array<{ id: string; name: string; eliminated: boolean; eliminatedReason?: string }>;
  } | null>(null);
  const noticeCounterRef = useRef(0);

  const disconnectedPlayerIds = useMemo(() => {
    const ids = new Set<string>();
    for (const seat of room.seats) {
      if (!seat.isBot && seat.connected === false) {
        ids.add(seat.playerId);
      }
    }
    return ids;
  }, [room.seats]);

  useEffect(() => {
    const prev = prevRoomSeatsRef.current;
    if (!prev || prev.roomId !== room.id) {
      prevRoomSeatsRef.current = { roomId: room.id, seats: room.seats };
      setPresenceNotices([]);
      return;
    }

    const incoming: TablePresenceNotice[] = [];
    for (const prevSeat of prev.seats) {
      if (prevSeat.isBot) continue;
      if (prevSeat.playerId === myPlayerId) continue;

      const nextSeat = room.seats.find(
        (s) => s.playerId === prevSeat.playerId || (prevSeat.uid && s.uid === prevSeat.uid),
      );
      if (prevSeat.connected && (!nextSeat || !nextSeat.connected)) {
        const isRoomHost =
          Boolean(prevSeat.uid && prevSeat.uid === room.hostUid) ||
          prevSeat.playerId === room.hostUid;
        const isMatchFinished = gameState.status === 'finished' || room.status === 'finished';
        noticeCounterRef.current += 1;
        incoming.push(
          isRoomHost && !isMatchFinished
            ? {
                id: `presence-${room.id}-${prevSeat.playerId}-${noticeCounterRef.current}`,
                tone: 'danger',
                kind: 'host_left',
                message: `Host ${prevSeat.displayName} left the game.`,
                detail: 'Rules sync is paused until the host reconnects.',
              }
            : {
                id: `presence-${room.id}-${prevSeat.playerId}-${noticeCounterRef.current}`,
                tone: 'warning',
                kind: 'left',
                message: isRoomHost
                  ? `Host ${prevSeat.displayName} left the game.`
                  : `${prevSeat.displayName} left the game.`,
              },
        );
      } else if (!prevSeat.connected && nextSeat && nextSeat.connected) {
        noticeCounterRef.current += 1;
        incoming.push({
          id: `presence-${room.id}-${nextSeat.playerId}-${noticeCounterRef.current}`,
          tone: 'info',
          kind: 'rejoined',
          message: `${nextSeat.displayName} rejoined the game.`,
        });
      }
    }

    prevRoomSeatsRef.current = { roomId: room.id, seats: room.seats };
    if (incoming.length > 0) {
      setPresenceNotices((curr) => [...curr, ...incoming].slice(-3));
    }
  }, [room.id, room.hostUid, room.status, room.seats, gameState.status, myPlayerId]);

  useEffect(() => {
    const prev = prevPlayersRef.current;
    const snapshot = gameState.players.map((p) => ({
      id: p.id,
      name: p.name,
      eliminated: p.eliminated,
      eliminatedReason: p.eliminatedReason,
    }));

    if (!prev || prev.gameId !== gameState.gameId) {
      prevPlayersRef.current = { gameId: gameState.gameId, players: snapshot };
      return;
    }

    const incoming: TablePresenceNotice[] = [];
    for (const nextPlayer of snapshot) {
      if (nextPlayer.id === myPlayerId) continue;
      const prevPlayer = prev.players.find((p) => p.id === nextPlayer.id);
      if (
        prevPlayer &&
        !prevPlayer.eliminated &&
        nextPlayer.eliminated &&
        nextPlayer.eliminatedReason === 'concede'
      ) {
        noticeCounterRef.current += 1;
        incoming.push({
          id: `concede-${gameState.gameId}-${nextPlayer.id}-${noticeCounterRef.current}`,
          tone: 'warning',
          kind: 'conceded',
          message: `${nextPlayer.name} conceded the game.`,
        });
      }
    }

    prevPlayersRef.current = { gameId: gameState.gameId, players: snapshot };
    if (incoming.length > 0) {
      setPresenceNotices((curr) => [...curr, ...incoming].slice(-3));
    }
  }, [gameState.gameId, gameState.players, myPlayerId]);

  useEffect(() => {
    if (!clickNotice) return;
    const t = window.setTimeout(() => setClickNotice(null), 4200);
    return () => window.clearTimeout(t);
  }, [clickNotice]);

  // Read legal actions straight from the deterministic rules engine
  const legalActions = useMemo(
    () => getLegalActions(gameState, myPlayerId),
    [gameState, myPlayerId],
  );

  const playableLandSet = useMemo(() => new Set(legalActions.playableLandIds), [legalActions.playableLandIds]);
  const castableSpellSet = useMemo(() => new Set(legalActions.castableSpellIds), [legalActions.castableSpellIds]);
  const tapForManaSet = useMemo(() => new Set(legalActions.canTapForManaIds), [legalActions.canTapForManaIds]);
  const activatableSet = useMemo(() => new Set(legalActions.activatablePermanentIds), [legalActions.activatablePermanentIds]);
  const canAttackSet = useMemo(() => new Set(legalActions.canAttackIds), [legalActions.canAttackIds]);
  const canBlockSet = useMemo(() => new Set(legalActions.canBlockIds), [legalActions.canBlockIds]);

  const livingOpponents = useMemo(
    () => gameState.players.filter((p) => p.id !== myPlayerId && !p.eliminated),
    [gameState.players, myPlayerId],
  );

  const attackablePlaneswalkerIds = useMemo(
    () => new Set(getAttackablePlaneswalkers(gameState, myPlayerId)),
    [gameState, myPlayerId],
  );

  const activePlayer = gameState.players[gameState.activePlayerIndex];

  // Subtle browser tab title pulse when `document.hidden` and you hold priority in a multi-player game
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const isPlayingNow = gameState.status === 'playing';
    const isMyTurnNow = activePlayer?.id === myPlayerId;
    const shouldAlertTitle =
      isPlayingNow &&
      gameState.players.length > 1 &&
      legalActions.hasPriority &&
      !prefs.audioMuted &&
      prefs.audioTurnChime;

    const baseTitle = initialDocTitleRef.current || 'BH-MTG';
    if (!shouldAlertTitle) {
      if (document.title.startsWith('🔔 ')) {
        document.title = baseTitle;
      }
      return;
    }

    const alertTitle = isMyTurnNow ? '🔔 Your Turn — BH-MTG' : '🔔 Your Priority — BH-MTG';
    let pulseTimer: number | null = null;
    let showingAlert = false;

    const stopPulse = () => {
      if (pulseTimer !== null) {
        window.clearInterval(pulseTimer);
        pulseTimer = null;
      }
      document.title = baseTitle;
      showingAlert = false;
    };

    const syncVisibility = () => {
      if (document.hidden) {
        if (pulseTimer === null) {
          document.title = alertTitle;
          showingAlert = true;
          pulseTimer = window.setInterval(() => {
            if (!document.hidden) {
              stopPulse();
              return;
            }
            showingAlert = !showingAlert;
            document.title = showingAlert ? alertTitle : baseTitle;
          }, 1500);
        }
      } else {
        stopPulse();
      }
    };

    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    window.addEventListener('focus', stopPulse);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      window.removeEventListener('focus', stopPulse);
      stopPulse();
    };
  }, [
    activePlayer?.id,
    gameState.players.length,
    gameState.status,
    legalActions.hasPriority,
    myPlayerId,
    prefs.audioMuted,
    prefs.audioTurnChime,
  ]);
  const isDeclareAttackersActive =
    gameState.status === 'playing' &&
    gameState.step === 'declare_attackers' &&
    gameState.combat.attackers.length === 0 &&
    activePlayer?.id === myPlayerId &&
    livingOpponents.length > 0;

  const isDeclareBlockersActive =
    gameState.status === 'playing' &&
    gameState.step === 'declare_blockers' &&
    legalActions.hasPriority &&
    !hasDefenderDeclaredBlockers(gameState, myPlayerId) &&
    gameState.combat.active &&
    gameState.combat.attackers.some((a) => a.defendingPlayerId === myPlayerId);

  useEffect(() => {
    if (livingOpponents.length === 0) {
      setDefaultAttackTarget(null);
      return;
    }
    const targetValid =
      defaultAttackTarget &&
      livingOpponents.some((o) => o.id === defaultAttackTarget.defendingPlayerId) &&
      (!defaultAttackTarget.defendingPlaneswalkerId ||
        attackablePlaneswalkerIds.has(defaultAttackTarget.defendingPlaneswalkerId));
    if (!targetValid) {
      setDefaultAttackTarget({ defendingPlayerId: livingOpponents[0].id });
    }
  }, [attackablePlaneswalkerIds, defaultAttackTarget, livingOpponents]);

  useEffect(() => {
    if (gameState.step !== 'declare_attackers' || gameState.combat.attackers.length > 0) {
      setDraftAttackers({});
      setDefenderExplicitlyChosen(false);
      setBulkAttackAllActive(false);
    }
    if (gameState.step !== 'declare_blockers') {
      setDraftBlockers({});
      setSelectedBlockerId(null);
    }
  }, [gameState.step, gameState.turnNumber, gameState.combat.attackers.length]);

  useEffect(() => {
    setMinimizedManualChoice(false);
  }, [gameState.pendingChoice?.id]);

  useEffect(() => {
    if (!pendingCast) return;
    const inst = gameState.cards[pendingCast.instanceId];
    if (!inst || (inst.zone !== 'hand' && inst.zone !== 'command')) {
      setPendingCast(null);
    }
  }, [gameState.cards, pendingCast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Allow Escape inside the pointing-arrow optional label input to cancel pointing mode cleanly
      if (
        e.key === 'Escape' &&
        pointingSource &&
        target?.closest('[data-testid="pointing-arrow-banner"]')
      ) {
        e.preventDefault();
        setPointingSource(null);
        setPointingLabel('');
        return;
      }

      const isFormControl =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isFormControl || tutorial.isOpen) return;

      if (e.key === 'Escape') {
        if (shiftDragCleanupRef.current || shiftDragPreview) {
          shiftDragCleanupRef.current?.();
          setShiftDragPreview(null);
        } else if (remindersOpen) {
          setRemindersOpen(false);
        } else if (pointingSource) {
          setPointingSource(null);
          setPointingLabel('');
        } else if (cardContextMenu) {
          setCardContextMenu(null);
        } else if (libraryContextMenu) {
          setLibraryContextMenu(null);
        } else if (pendingCast) {
          setPendingCast(null);
        } else if (fullBoardOpponentId) {
          setFullBoardOpponentId(null);
        } else if (expandedOpponentId) {
          setExpandedOpponentId(null);
        } else if (zoneViewer) {
          setZoneViewer(null);
        } else if (selectedBlockerId) {
          setSelectedBlockerId(null);
        } else if (assistOpen) {
          setAssistOpen(false);
        } else if (mobileSidebarTab !== null) {
          setMobileSidebarTab(null);
        } else if (pruneTableArrows(localArrows).length > 0) {
          handleClearArrows();
        }
        return;
      }

      // Cockatrice-style Full Manual Tabletop hotkeys (Ctrl+D/S/U/I/F/T/M/Enter)
      if (isFullManual && gameState.status === 'playing' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'd') {
          e.preventDefault();
          onDispatchAction({
            type: 'MANUAL_DRAW',
            playerId: myPlayerId,
            targetPlayerId: myPlayerId,
            count: 1,
          });
          return;
        }
        if (lower === 's') {
          e.preventDefault();
          onDispatchAction({
            type: 'MANUAL_SHUFFLE_LIBRARY',
            playerId: myPlayerId,
            targetPlayerId: myPlayerId,
          });
          return;
        }
        if (lower === 'u') {
          e.preventDefault();
          onDispatchAction({
            type: 'UNTAP_ALL',
            playerId: myPlayerId,
            targetPlayerId: myPlayerId,
          });
          return;
        }
        if (lower === 'i') {
          e.preventDefault();
          onDispatchAction({
            type: 'MANUAL_ROLL_DIE',
            playerId: myPlayerId,
            sides: 20,
            count: 1,
          });
          return;
        }
        if (lower === 'f') {
          e.preventDefault();
          onDispatchAction({
            type: 'MANUAL_FLIP_COIN',
            playerId: myPlayerId,
            count: 1,
          });
          return;
        }
        if (lower === 't') {
          e.preventDefault();
          setManualToolbarOpen(true);
          setTokenDialogTrigger((n) => n + 1);
          return;
        }
        if (lower === 'm') {
          e.preventDefault();
          onDispatchAction({
            type: 'MANUAL_PEEK_LIBRARY',
            playerId: myPlayerId,
            targetPlayerId: myPlayerId,
            zone: 'library',
            count: 3,
            from: 'top',
          });
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          onDispatchAction({
            type: 'MANUAL_PASS_TURN',
            playerId: myPlayerId,
            untapActiveBoard: true,
          });
          return;
        }
      }

      if (
        e.key === ' ' &&
        gameState.status === 'playing' &&
        !gameState.pendingChoice &&
        !remindersOpen &&
        !zoneViewer &&
        !fullBoardOpponentId &&
        !pendingCast &&
        !cardContextMenu &&
        !libraryContextMenu
      ) {
        if (isDeclareAttackersActive && Object.keys(draftAttackers).length > 0) {
          e.preventDefault();
          const attackers = Object.entries(draftAttackers).map(([attackerId, target]) => ({
            attackerId,
            defendingPlayerId: target.defendingPlayerId,
            ...(target.defendingPlaneswalkerId
              ? { defendingPlaneswalkerId: target.defendingPlaneswalkerId }
              : {}),
          }));
          onDispatchAction({ type: 'DECLARE_ATTACKERS', playerId: myPlayerId, attackers });
          setDraftAttackers({});
          setDefenderExplicitlyChosen(false);
          setBulkAttackAllActive(false);
        } else if (isDeclareBlockersActive && Object.keys(draftBlockers).length > 0) {
          e.preventDefault();
          const blockers = Object.entries(draftBlockers).map(
            ([blockerId, blockingAttackerId]) => ({
              blockerId,
              blockingAttackerId,
            }),
          );
          onDispatchAction({ type: 'DECLARE_BLOCKERS', playerId: myPlayerId, blockers });
          setDraftBlockers({});
          setSelectedBlockerId(null);
        } else if (legalActions.canPassPriority) {
          e.preventDefault();
          onDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    assistOpen,
    cardContextMenu,
    draftAttackers,
    draftBlockers,
    expandedOpponentId,
    fullBoardOpponentId,
    gameState.pendingChoice,
    gameState.status,
    handleClearArrows,
    isDeclareAttackersActive,
    isDeclareBlockersActive,
    isFullManual,
    legalActions.canPassPriority,
    libraryContextMenu,
    localArrows,
    mobileSidebarTab,
    myPlayerId,
    onDispatchAction,
    pendingCast,
    pointingSource,
    remindersOpen,
    selectedBlockerId,
    shiftDragPreview,
    tutorial.isOpen,
    zoneViewer,
  ]);

  const initiateCastSpell = useCallback(
    (instance: CardInstance, fromZone: 'hand' | 'command') => {
      const { targetSpec, needsX } = inspectCastRequirements(instance.card);
      if (!targetSpec && !needsX) {
        onDispatchAction({
          type: 'CAST_SPELL',
          playerId: myPlayerId,
          instanceId: instance.instanceId,
          fromZone,
        });
        return;
      }

      setPendingCast({
        instanceId: instance.instanceId,
        cardName: instance.card.name,
        fromZone,
        targetSpec,
        targets: [],
        needsX,
        xValue: 0,
      });

      if (targetSpec?.allowGraveyards) {
        const myGy = gameState.zones.graveyards[myPlayerId] ?? [];
        const fallbackOwner =
          myGy.length > 0 || targetSpec.ownGraveyardOnly
            ? myPlayerId
            : gameState.players.find((p) => (gameState.zones.graveyards[p.id]?.length ?? 0) > 0)?.id ??
              myPlayerId;
        setZoneViewer({ playerId: fallbackOwner, zone: 'graveyard' });
      } else if (targetSpec?.allowStack && typeof window !== 'undefined' && window.innerWidth < 1024) {
        setMobileSidebarTab('stack');
      }
    },
    [gameState.players, gameState.zones.graveyards, myPlayerId, onDispatchAction],
  );

  const explainUnplayableCard = useCallback(
    (instance: CardInstance): string => {
      if (gameState.pendingChoice) {
        return 'Resolve the active prompt before playing cards.';
      }
      if (!legalActions.hasPriority) {
        const prioName = gameState.players[gameState.priorityPlayerIndex]?.name ?? 'another player';
        return `Waiting on priority from ${prioName}.`;
      }
      const isMain = gameState.step === 'precombat_main' || gameState.step === 'postcombat_main';
      const isMyTurn = activePlayer?.id === myPlayerId;
      const me = gameState.players.find((p) => p.id === myPlayerId);
      if (isLandType(instance.card.typeLine)) {
        if (!isMyTurn || !isMain) {
          return `Lands can only be played during your Main Phase (currently ${STEP_LABELS[gameState.step]}). Click the phase button or press Space to advance to Main 1.`;
        }
        if (gameState.stack.length > 0) {
          return 'Wait for the stack to resolve before playing a land.';
        }
        if ((me?.landPlaysRemaining ?? 0) <= 0) {
          return 'You already used your land drop for this turn.';
        }
      }
      const isInstantOrFlash =
        /\binstant\b/i.test(instance.card.typeLine) ||
        instance.card.keywords.some((k) => k.toLowerCase() === 'flash');
      if (!isInstantOrFlash && (!isMyTurn || !isMain || gameState.stack.length > 0)) {
        return `${instance.card.name} is sorcery-speed — advance to your Main Phase with an empty stack (currently ${STEP_LABELS[gameState.step]}).`;
      }
      const costText = instance.card.manaCost ? ` (${instance.card.manaCost})` : '';
      return `Cannot cast ${instance.card.name}${costText} right now — check available mana/lands or legal targets.`;
    },
    [
      activePlayer?.id,
      gameState.pendingChoice,
      gameState.players,
      gameState.priorityPlayerIndex,
      gameState.stack.length,
      gameState.step,
      legalActions.hasPriority,
      myPlayerId,
    ],
  );

  const handleClickHandCard = useCallback(
    (instance: CardInstance) => {
      setPinnedCardId(instance.instanceId);
      if (isFullManual) {
        setClickNotice(null);
        if (isPureLandCard(instance.card)) {
          onDispatchAction({
            type: 'PLAY_LAND',
            playerId: myPlayerId,
            instanceId: instance.instanceId,
          });
        } else {
          onDispatchAction({
            type: 'CAST_SPELL',
            playerId: myPlayerId,
            instanceId: instance.instanceId,
            fromZone: 'hand',
          });
        }
        return;
      }
      if (playableLandSet.has(instance.instanceId)) {
        setClickNotice(null);
        onDispatchAction({
          type: 'PLAY_LAND',
          playerId: myPlayerId,
          instanceId: instance.instanceId,
        });
        return;
      }
      if (castableSpellSet.has(instance.instanceId)) {
        setClickNotice(null);
        initiateCastSpell(instance, 'hand');
        return;
      }
      setClickNotice(explainUnplayableCard(instance));
    },
    [castableSpellSet, explainUnplayableCard, initiateCastSpell, isFullManual, myPlayerId, onDispatchAction, playableLandSet],
  );

  const handleClickCastCommander = useCallback(
    (instance: CardInstance) => {
      setPinnedCardId(instance.instanceId);
      if (isFullManual) {
        setClickNotice(null);
        onDispatchAction({
          type: 'CAST_SPELL',
          playerId: myPlayerId,
          instanceId: instance.instanceId,
          fromZone: 'command',
        });
        return;
      }
      if (castableSpellSet.has(instance.instanceId)) {
        setClickNotice(null);
        initiateCastSpell(instance, 'command');
        return;
      }
      setClickNotice(explainUnplayableCard(instance));
    },
    [castableSpellSet, explainUnplayableCard, initiateCastSpell, isFullManual, myPlayerId, onDispatchAction],
  );

  // Drag-and-drop cast/play handler from Hand or Command Zone onto the Battlefield (or directly onto a target!)
  const handleDropCardToCast = useCallback(
    (payload: CardDragPayload, directTarget?: TargetRef) => {
      const inst = gameState.cards[payload.instanceId];
      if (!inst) return;
      setPinnedCardId(inst.instanceId);

      if (isFullManual) {
        setClickNotice(null);
        if (!isCardPermanentFace(inst.card, inst.activeFaceIndex)) {
          onDispatchAction({
            type: 'CAST_SPELL',
            playerId: myPlayerId,
            instanceId: inst.instanceId,
            fromZone: payload.source === 'command' ? 'command' : 'hand',
            targets: directTarget ? [directTarget] : undefined,
          });
        } else {
          onDispatchAction({
            type: 'MANUAL_MOVE_CARD',
            playerId: myPlayerId,
            instanceId: inst.instanceId,
            toZone: 'battlefield',
            toOwnerId: myPlayerId,
          });
        }
        return;
      }

      if (payload.source === 'hand' && playableLandSet.has(inst.instanceId)) {
        setClickNotice(null);
        onDispatchAction({
          type: 'PLAY_LAND',
          playerId: myPlayerId,
          instanceId: inst.instanceId,
        });
        return;
      }

      if ((payload.source === 'hand' || payload.source === 'command') && castableSpellSet.has(inst.instanceId)) {
        setClickNotice(null);
        const { targetSpec, needsX } = inspectCastRequirements(inst.card);
        if (directTarget && targetSpec && !needsX) {
          const targetValid =
            (directTarget.type === 'player' && targetSpec.allowPlayers) ||
            (directTarget.type === 'card' &&
              Boolean(gameState.cards[directTarget.instanceId]) &&
              matchesBattlefieldTargetSpec(gameState.cards[directTarget.instanceId], targetSpec));
          if (targetValid) {
            onDispatchAction({
              type: 'CAST_SPELL',
              playerId: myPlayerId,
              instanceId: inst.instanceId,
              fromZone: payload.source,
              targets: [directTarget],
            });
            return;
          }
        }
        initiateCastSpell(inst, payload.source);
        return;
      }

      setClickNotice(explainUnplayableCard(inst));
    },
    [
      castableSpellSet,
      explainUnplayableCard,
      gameState.cards,
      initiateCastSpell,
      isFullManual,
      myPlayerId,
      onDispatchAction,
      playableLandSet,
    ],
  );

  const isPlayerTargetable = useCallback(
    (playerId: string): boolean => {
      if (!pendingCast?.targetSpec?.allowPlayers) return false;
      const p = gameState.players.find((pl) => pl.id === playerId);
      return Boolean(p && !p.eliminated);
    },
    [gameState.players, pendingCast],
  );

  const isPlayerTargeted = useCallback(
    (playerId: string): boolean =>
      Boolean(
        pendingCast?.targets.some((t) => t.type === 'player' && t.playerId === playerId) ||
          hoveredStackItem?.targets.some((t) => t.type === 'player' && t.playerId === playerId),
      ),
    [hoveredStackItem, pendingCast],
  );

  const isCardTargetable = useCallback(
    (instance: CardInstance): boolean => {
      if (!pendingCast?.targetSpec) return false;
      if (instance.zone === 'battlefield') {
        return matchesBattlefieldTargetSpec(instance, pendingCast.targetSpec);
      }
      if (instance.zone === 'graveyard' && pendingCast.targetSpec.allowGraveyards) {
        if (pendingCast.targetSpec.ownGraveyardOnly && instance.ownerId !== myPlayerId) {
          return false;
        }
        return true;
      }
      return false;
    },
    [myPlayerId, pendingCast],
  );

  const isCardTargeted = useCallback(
    (instanceId: string): boolean =>
      Boolean(
        pendingCast?.targets.some((t) => t.type === 'card' && t.instanceId === instanceId) ||
          hoveredStackItem?.targets.some((t) => t.type === 'card' && t.instanceId === instanceId),
      ),
    [hoveredStackItem, pendingCast],
  );

  const isStackItemTargetable = useCallback(
    (item: StackItem): boolean => {
      if (!pendingCast?.targetSpec?.allowStack) return false;
      if (item.kind !== 'spell') return false;
      if (pendingCast.targetSpec.nonCreatureStackOnly && item.card) {
        return !isCreatureType(item.card.typeLine);
      }
      return true;
    },
    [pendingCast],
  );

  const isStackItemTargeted = useCallback(
    (stackItemId: string): boolean =>
      Boolean(pendingCast?.targets.some((t) => t.type === 'stack' && t.stackItemId === stackItemId)),
    [pendingCast],
  );

  const applyPendingTarget = useCallback(
    (target: TargetRef) => {
      if (!pendingCast) return;
      if (!pendingCast.needsX) {
        onDispatchAction({
          type: 'CAST_SPELL',
          playerId: myPlayerId,
          instanceId: pendingCast.instanceId,
          fromZone: pendingCast.fromZone,
          targets: [target],
        });
        setPendingCast(null);
      } else {
        setPendingCast((prev) => (prev ? { ...prev, targets: [target] } : null));
      }
    },
    [myPlayerId, onDispatchAction, pendingCast],
  );

  const confirmPendingCast = useCallback(() => {
    if (!pendingCast) return;
    onDispatchAction({
      type: 'CAST_SPELL',
      playerId: myPlayerId,
      instanceId: pendingCast.instanceId,
      fromZone: pendingCast.fromZone,
      targets: pendingCast.targets.length > 0 ? pendingCast.targets : undefined,
      xValue: pendingCast.needsX ? pendingCast.xValue : undefined,
    });
    setPendingCast(null);
  }, [myPlayerId, onDispatchAction, pendingCast]);

  const handleSelectAttackTarget = useCallback(
    (target: DraftAttackTarget) => {
      if (!livingOpponents.some((o) => o.id === target.defendingPlayerId)) return;
      if (
        target.defendingPlaneswalkerId &&
        !attackablePlaneswalkerIds.has(target.defendingPlaneswalkerId)
      ) {
        return;
      }
      setDefaultAttackTarget(target);
      setDraftAttackers((prev) => {
        const draftedIds = Object.keys(prev);
        if (draftedIds.length === 0) return prev;
        const hasUnselectedEligible = legalActions.canAttackIds.some((id) => !prev[id]);
        // Reassign existing drafted attackers when:
        // 1. User clicked "Attack All", OR
        // 2. User clicked creatures BEFORE ever choosing a target, OR
        // 3. All eligible creatures are already drafted (so there are none left to assign separately).
        if (bulkAttackAllActive || !defenderExplicitlyChosen || !hasUnselectedEligible) {
          const reassigned: Record<string, DraftAttackTarget> = {};
          for (const id of draftedIds) {
            reassigned[id] = target;
          }
          return reassigned;
        }
        return prev;
      });
      setDefenderExplicitlyChosen(true);
    },
    [
      attackablePlaneswalkerIds,
      bulkAttackAllActive,
      defenderExplicitlyChosen,
      legalActions.canAttackIds,
      livingOpponents,
    ],
  );

  const handleAssignAttackerTarget = useCallback(
    (attackerId: string, target: DraftAttackTarget) => {
      if (!livingOpponents.some((o) => o.id === target.defendingPlayerId)) return;
      if (
        target.defendingPlaneswalkerId &&
        !attackablePlaneswalkerIds.has(target.defendingPlaneswalkerId)
      ) {
        return;
      }
      if (!canAttackSet.has(attackerId)) return;
      setDefaultAttackTarget(target);
      setDefenderExplicitlyChosen(true);
      setBulkAttackAllActive(false);
      setDraftAttackers((prev) => ({ ...prev, [attackerId]: target }));
    },
    [attackablePlaneswalkerIds, canAttackSet, livingOpponents],
  );

  const handleToggleDraftAttacker = useCallback(
    (attackerId: string) => {
      setBulkAttackAllActive(false);
      setDraftAttackers((prev) => {
        if (prev[attackerId]) {
          const next = { ...prev };
          delete next[attackerId];
          return next;
        }
        const fallbackTarget: DraftAttackTarget | undefined =
          defaultAttackTarget ??
          (livingOpponents[0] ? { defendingPlayerId: livingOpponents[0].id } : undefined);
        if (!fallbackTarget) return prev;
        return { ...prev, [attackerId]: fallbackTarget };
      });
    },
    [defaultAttackTarget, livingOpponents],
  );

  const handleAttackAll = useCallback(() => {
    const target: DraftAttackTarget | undefined =
      defaultAttackTarget ??
      (livingOpponents[0] ? { defendingPlayerId: livingOpponents[0].id } : undefined);
    if (!target) return;
    const next: Record<string, DraftAttackTarget> = {};
    for (const id of legalActions.canAttackIds) {
      next[id] = target;
    }
    setBulkAttackAllActive(true);
    setDraftAttackers(next);
  }, [defaultAttackTarget, legalActions.canAttackIds, livingOpponents]);

  const handleConfirmAttackers = useCallback(() => {
    const attackers = Object.entries(draftAttackers).map(([attackerId, target]) => ({
      attackerId,
      defendingPlayerId: target.defendingPlayerId,
      ...(target.defendingPlaneswalkerId
        ? { defendingPlaneswalkerId: target.defendingPlaneswalkerId }
        : {}),
    }));
    onDispatchAction({
      type: 'DECLARE_ATTACKERS',
      playerId: myPlayerId,
      attackers,
    });
    setDraftAttackers({});
    setDefenderExplicitlyChosen(false);
    setBulkAttackAllActive(false);
  }, [draftAttackers, myPlayerId, onDispatchAction]);

  const handleAssignBlockerToAttacker = useCallback((blockerId: string, attackerId: string) => {
    setDraftBlockers((prev) => {
      if (!attackerId) {
        const next = { ...prev };
        delete next[blockerId];
        return next;
      }
      return { ...prev, [blockerId]: attackerId };
    });
    setSelectedBlockerId(null);
  }, []);

  const handleConfirmBlockers = useCallback(() => {
    const blockers = Object.entries(draftBlockers).map(([blockerId, blockingAttackerId]) => ({
      blockerId,
      blockingAttackerId,
    }));
    onDispatchAction({
      type: 'DECLARE_BLOCKERS',
      playerId: myPlayerId,
      blockers,
    });
    setDraftBlockers({});
    setSelectedBlockerId(null);
  }, [draftBlockers, myPlayerId, onDispatchAction]);

  const defaultInspectCardId = useMemo(() => {
    const me = gameState.players.find((p) => p.id === myPlayerId);
    const firstCmd = me?.commanders[0];
    if (firstCmd && gameState.cards[firstCmd]) return firstCmd;
    const firstHand = gameState.zones.hands[myPlayerId]?.[0];
    if (firstHand && gameState.cards[firstHand]) return firstHand;
    return null;
  }, [gameState.cards, gameState.players, gameState.zones.hands, myPlayerId]);

  const inspectedCardId = hoveredCardId ?? pinnedCardId ?? defaultInspectCardId;
  const perspectiveClass =
    prefs.perspective === 'tilt3d'
      ? prefs.layout === 'quad'
        ? 'mtg-perspective-3d-quad'
        : 'mtg-perspective-3d-focus'
      : 'mtg-perspective-2d';

  return (
    <div
      className={`h-[100dvh] h-dvh w-full flex flex-col overflow-hidden mtg-table-canvas ${
        !prefs.animations ? 'mtg-reduced-motion' : ''
      }`}
      style={{ color: 'var(--text-primary)' }}
      onMouseDown={handleTableMouseDownForShiftArrow}
      onDragStartCapture={handleTableDragStartCapture}
      onClickCapture={handleTableClickCaptureForPointing}
      data-table-theme={prefs.tableTheme}
      data-table-perspective={prefs.perspective}
      data-table-layout={prefs.layout}
      data-card-style-pref={prefs.cardStyle}
      data-playmat-tint-pref={prefs.playmatTint}
      data-auto-skip-upkeep-draw={prefs.autoSkipEmptyUpkeepDraw ? 'on' : 'off'}
    >
      {/* 1. Top Phase, Turn, Priority & Display Control Bar */}
      <TopControlBar
        room={room}
        gameState={gameState}
        myPlayerId={myPlayerId}
        hasPriority={legalActions.hasPriority}
        canPassPriority={legalActions.canPassPriority}
        assistOpen={assistOpen}
        prefs={prefs}
        onUpdatePrefs={updatePrefs}
        onApplyPreset={applyPreset}
        onResetPrefs={resetPrefs}
        onToggleAssist={() => {
          setAssistInitialTab(undefined);
          setAssistOpen((prev) => !prev);
        }}
        mobileSidebarTab={mobileSidebarTab}
        onToggleMobileSidebar={(tab) =>
          setMobileSidebarTab((prev) => (prev === tab ? null : tab))
        }
        hasPinnedCard={Boolean(pinnedCardId)}
        manualToolbarOpen={showManualToolbar}
        onToggleManualToolbar={() => setManualToolbarOpen((prev) => !prev)}
        guideOpen={tutorial.isOpen}
        onOpenGuide={() => tutorial.openTour('table')}
        reminderCount={reminderCount}
        remindersOpen={remindersOpen}
        onOpenReminders={() => setRemindersOpen((prev) => !prev)}
        onDispatchAction={onDispatchAction}
        onExitGame={onExitGame}
      />

      {/* 1.1 Personal Phase Reminder Banners (non-blocking, dismissible) */}
      <PhaseReminderBanners
        banners={activeReminderBanners}
        onDismiss={(bannerId) =>
          setActiveReminderBanners((prev) => prev.filter((b) => b.id !== bannerId))
        }
        onOpenManage={() => setRemindersOpen(true)}
      />

      {/* 1.15 Active Pointing Arrow Target-Picker Banner (Context Menu / Mobile flow) */}
      {pointingSource && (
        <div
          data-testid="pointing-arrow-banner"
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b text-xs shrink-0 z-30"
          style={{
            backgroundColor: 'rgba(56, 189, 248, 0.14)',
            borderColor: 'rgba(56, 189, 248, 0.45)',
            color: 'var(--text-primary)',
          }}
        >
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <ArrowUpRight className="w-3.5 h-3.5 shrink-0" style={{ color: myArrowColor }} />
            <span className="font-semibold truncate">
              Pointing from {pointingSource.sourceName} — click any card or player
            </span>
            <input
              type="text"
              value={pointingLabel}
              onChange={(e) => setPointingLabel(e.target.value)}
              maxLength={40}
              placeholder="Optional label (e.g. Threat!)"
              aria-label="Optional arrow label"
              className="rounded px-2 py-0.5 text-[11px] w-40 outline-none border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setPinNewArrows((prev) => !prev)}
              aria-pressed={pinNewArrows}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
              style={{
                backgroundColor: pinNewArrows ? 'rgba(251, 191, 36, 0.2)' : 'var(--bg-elevated)',
                color: pinNewArrows ? 'var(--status-warning)' : 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              {pinNewArrows ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
              {pinNewArrows ? 'Pinned' : 'Auto-fade 12s'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPointingSource(null);
                setPointingLabel('');
              }}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <X className="w-3 h-3" />
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* 1.25 Full Manual Tabletop Toolbar (always visible in Full Manual mode; toggleable anytime in Auto mode) */}
      {showManualToolbar && gameState.status === 'playing' && (
        <ManualTabletopToolbar
          gameState={gameState}
          myPlayerId={myPlayerId}
          tokenDialogTrigger={tokenDialogTrigger}
          onDispatchAction={onDispatchAction}
          onClose={() => setManualToolbarOpen(false)}
        />
      )}

      {/* 1.3 Prominent Dismissible Player Quit / Disconnect / Concede Notifications */}
      {presenceNotices.length > 0 && (
        <div
          data-testid="player-presence-notices"
          aria-live="polite"
          className="flex flex-col gap-1 px-3 py-1.5 border-b shrink-0 z-30"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {presenceNotices.map((notice) => {
            const isDanger = notice.tone === 'danger';
            const isInfo = notice.tone === 'info';
            return (
              <div
                key={notice.id}
                role={isDanger ? 'alert' : 'status'}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
                style={
                  isDanger
                    ? {
                        backgroundColor: 'rgba(248, 113, 113, 0.14)',
                        borderColor: 'rgba(248, 113, 113, 0.45)',
                        color: 'var(--status-damage)',
                      }
                    : isInfo
                      ? {
                          backgroundColor: 'rgba(52, 211, 153, 0.12)',
                          borderColor: 'rgba(52, 211, 153, 0.4)',
                          color: 'var(--status-buff)',
                        }
                      : {
                          backgroundColor: 'rgba(251, 191, 36, 0.14)',
                          borderColor: 'rgba(251, 191, 36, 0.45)',
                          color: 'var(--status-warning)',
                        }
                }
              >
                <div className="flex items-center gap-2 min-w-0">
                  {notice.kind === 'host_left' ? (
                    <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  ) : notice.kind === 'conceded' ? (
                    <Flag className="w-3.5 h-3.5 shrink-0" />
                  ) : notice.kind === 'rejoined' ? (
                    <UserCheck className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="font-semibold truncate">{notice.message}</span>
                  {notice.detail && (
                    <span className="text-[11px] opacity-85 truncate hidden sm:inline">
                      {notice.detail}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setPresenceNotices((curr) => curr.filter((n) => n.id !== notice.id))
                  }
                  aria-label="Dismiss notification"
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
                  style={{ color: 'inherit' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 1.4 Daily Puzzle Mode HUD Banner, Hint/Solution Drawers & Outcome Banner */}
      {puzzleSession && (() => {
        const { puzzle, outcome, alreadySolved, hasNextPuzzle, onResetPuzzle, onNextPuzzle, onExitToPuzzles } =
          puzzleSession;
        const diffStyle = DIFFICULTY_STYLES[puzzle.difficulty];
        const isSolved = outcome === 'solved';
        const isFailed = outcome === 'failed_turn_ended' || outcome === 'failed_lost';

        return (
          <div className="shrink-0 z-30 flex flex-col">
            {/* Compact Top Puzzle HUD Strip */}
            <div
              data-testid="puzzle-hud-banner"
              aria-label="Puzzle Mode HUD"
              className="flex flex-wrap items-center justify-between gap-2 px-2.5 md:px-3 py-1.5 border-b text-xs"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: diffStyle.border,
              }}
            >
              <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-wrap">
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 border"
                  style={{
                    backgroundColor: diffStyle.softBg,
                    borderColor: diffStyle.border,
                    color: diffStyle.color,
                  }}
                >
                  <Puzzle className="w-3 h-3" aria-hidden="true" />
                  {diffStyle.label}
                </span>
                <span
                  className="font-semibold text-xs truncate max-w-[180px] sm:max-w-[260px]"
                  style={{ color: 'var(--text-primary)' }}
                  title={puzzle.title}
                >
                  {puzzle.title}
                </span>
                <span
                  className="hidden lg:inline-block px-1.5 py-0.5 rounded text-[10px] border truncate max-w-[180px]"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {puzzle.theme}
                </span>
                <span
                  className="text-[11px] truncate max-w-[240px] sm:max-w-none"
                  style={{ color: 'var(--text-secondary)' }}
                  title={puzzle.objective}
                >
                  <strong style={{ color: 'var(--text-primary)' }}>Objective:</strong>{' '}
                  {puzzle.objective}
                </span>
                {alreadySolved && outcome === 'in_progress' && (
                  <span
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border shrink-0"
                    style={{
                      backgroundColor: 'rgba(34, 197, 94, 0.14)',
                      borderColor: 'rgba(34, 197, 94, 0.4)',
                      color: 'var(--status-success)',
                    }}
                  >
                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                    Solved
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                {!isSolved && (
                  <button
                    type="button"
                    aria-expanded={puzzleHintOpen && !isSolved}
                    onClick={() => setPuzzleHintOpen((prev) => !prev)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer"
                    style={
                      puzzleHintOpen
                        ? {
                            backgroundColor: 'rgba(251, 191, 36, 0.2)',
                            borderColor: 'rgba(251, 191, 36, 0.5)',
                            color: 'var(--status-warning)',
                          }
                        : {
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }
                    }
                  >
                    <Lightbulb className="w-3 h-3" aria-hidden="true" />
                    Hint
                  </button>
                )}

                <button
                  type="button"
                  onClick={onResetPuzzle}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                  title="Reset puzzle to its initial board state"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Reset
                </button>

                <button
                  type="button"
                  aria-expanded={puzzleSolutionOpen}
                  onClick={() => setPuzzleSolutionOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer"
                  style={
                    puzzleSolutionOpen
                      ? {
                          backgroundColor: 'rgba(59, 130, 246, 0.2)',
                          borderColor: 'var(--accent-primary)',
                          color: 'var(--accent-hover)',
                        }
                      : {
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }
                  }
                >
                  <BookOpen className="w-3 h-3" aria-hidden="true" />
                  Solution
                </button>

                <button
                  type="button"
                  onClick={onExitToPuzzles}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <ArrowLeft className="w-3 h-3" aria-hidden="true" />
                  <span className="hidden sm:inline">Exit Puzzle</span>
                  <span className="sm:hidden">Exit</span>
                </button>
              </div>
            </div>

            {/* Collapsible Hint Drawer */}
            {puzzleHintOpen && !isSolved && (
              <div
                data-testid="puzzle-hint-panel"
                className="flex items-start justify-between gap-2 px-3 py-2 border-b text-xs"
                style={{
                  backgroundColor: 'rgba(251, 191, 36, 0.1)',
                  borderColor: 'rgba(251, 191, 36, 0.35)',
                  color: 'var(--text-primary)',
                }}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <Lightbulb
                    className="w-3.5 h-3.5 mt-0.5 shrink-0"
                    style={{ color: 'var(--status-warning)' }}
                    aria-hidden="true"
                  />
                  <p className="leading-relaxed">
                    <strong style={{ color: 'var(--status-warning)' }}>Hint:</strong> {puzzle.hint}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPuzzleHintOpen(false)}
                  aria-label="Hide hint"
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Collapsible Solution Walkthrough Drawer */}
            {puzzleSolutionOpen && (
              <div
                data-testid="puzzle-solution-panel"
                className="px-3 py-2.5 border-b text-xs space-y-2 max-h-[34vh] overflow-y-auto"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold"
                    style={{ color: 'var(--accent-hover)' }}
                  >
                    <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    Solution Walkthrough
                  </span>
                  <button
                    type="button"
                    onClick={() => setPuzzleSolutionOpen(false)}
                    aria-label="Hide solution"
                    className="p-0.5 rounded hover:bg-white/10 cursor-pointer shrink-0"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {puzzle.explanation}
                </p>
                {puzzleSolutionSteps.length > 0 && (
                  <ol className="list-decimal list-inside space-y-1 text-[11px] font-mono">
                    {puzzleSolutionSteps.map((stepText, idx) => (
                      <li key={`${puzzle.id}-sol-${idx}`} style={{ color: 'var(--text-primary)' }}>
                        {stepText}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}

            {/* Celebratory Solved Banner */}
            {isSolved && (
              <div
                data-testid="puzzle-solved-banner"
                role="status"
                aria-live="polite"
                className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 px-3 py-2.5 border-b text-xs max-h-[38vh] overflow-y-auto"
                style={{
                  backgroundColor: 'rgba(34, 197, 94, 0.14)',
                  borderColor: 'rgba(34, 197, 94, 0.45)',
                }}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Trophy
                    className="w-4 h-4 mt-0.5 shrink-0"
                    style={{ color: 'var(--status-success)' }}
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-sm" style={{ color: 'var(--status-success)' }}>
                      Puzzle Solved!
                    </div>
                    <p className="leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                      {puzzle.explanation}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap shrink-0 sm:self-center">
                  {hasNextPuzzle && onNextPuzzle && (
                    <button
                      type="button"
                      onClick={onNextPuzzle}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold cursor-pointer"
                      style={{
                        backgroundColor: 'var(--status-success)',
                        color: '#08120c',
                      }}
                    >
                      Next Puzzle
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onResetPuzzle}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Replay
                  </button>
                  <button
                    type="button"
                    onClick={onExitToPuzzles}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded text-xs font-medium border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                    Back to Puzzles
                  </button>
                </div>
              </div>
            )}

            {/* Turn Ended / Lost Failure Banner */}
            {isFailed && (
              <div
                data-testid="puzzle-failed-banner"
                role="status"
                aria-live="polite"
                className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 px-3 py-2.5 border-b text-xs max-h-[38vh] overflow-y-auto"
                style={{
                  backgroundColor: 'rgba(248, 113, 113, 0.14)',
                  borderColor: 'rgba(248, 113, 113, 0.45)',
                }}
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle
                    className="w-4 h-4 mt-0.5 shrink-0"
                    style={{ color: 'var(--status-damage)' }}
                    aria-hidden="true"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-bold text-xs sm:text-sm" style={{ color: 'var(--status-damage)' }}>
                      {outcome === 'failed_lost'
                        ? 'You were eliminated — try another line!'
                        : 'Turn ended without lethal — try another line!'}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      Turn Ended — Try Again. Win on Turn {puzzle.turnNumber ?? 5} to solve this puzzle.
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap shrink-0 sm:self-center">
                  <button
                    type="button"
                    onClick={onResetPuzzle}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    Reset Puzzle
                  </button>
                  <button
                    type="button"
                    onClick={() => setPuzzleHintOpen(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-semibold border cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.16)',
                      borderColor: 'rgba(251, 191, 36, 0.45)',
                      color: 'var(--status-warning)',
                    }}
                  >
                    <Lightbulb className="w-3.5 h-3.5" aria-hidden="true" />
                    Show Hint
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* 1.5 Sandbox Seat Switcher & Quick Controls Strip (Test Lab mode only) */}
      {sandboxMode && (
        <div
          aria-label="Sandbox Controls"
          className="flex flex-nowrap md:flex-wrap items-center justify-between gap-2 px-2 md:px-3 py-1 md:py-1.5 border-b text-xs shrink-0 overflow-x-auto no-scrollbar md:overflow-visible"
          style={{
            backgroundColor: 'rgba(59, 130, 246, 0.08)',
            borderColor: 'rgba(59, 130, 246, 0.3)',
          }}
        >
          <div className="flex flex-nowrap md:flex-wrap items-center gap-1.5 shrink-0">
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider"
              style={{
                backgroundColor: 'rgba(59, 130, 246, 0.2)',
                color: 'var(--accent-hover)',
              }}
            >
              <FlaskConical className="w-3 h-3" />
              Test Lab
            </span>
            <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
              <Users className="w-3 h-3" />
              Control Seat:
            </span>
            {gameState.players.map((p) => {
              const isControlled = p.id === myPlayerId;
              const isPrioritySeat = gameState.players[gameState.priorityPlayerIndex]?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={p.isBot || !onSwitchSandboxSeat}
                  onClick={() => onSwitchSandboxSeat?.(p.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default"
                  style={
                    isControlled
                      ? {
                          backgroundColor: 'var(--accent-primary)',
                          color: '#ffffff',
                        }
                      : {
                          backgroundColor: 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                        }
                  }
                  title={
                    p.isBot
                      ? `${p.name} is controlled by AI Bot`
                      : `Switch perspective and controls to ${p.name}`
                  }
                >
                  {isPrioritySeat && (
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: isControlled ? '#ffffff' : 'var(--status-success)',
                      }}
                      title="Has Priority"
                    />
                  )}
                  {p.name}
                  {p.isBot ? ' (Bot)' : ''}
                </button>
              );
            })}
            {(() => {
              const prioPlayer = gameState.players[gameState.priorityPlayerIndex];
              if (
                prioPlayer &&
                !prioPlayer.isBot &&
                prioPlayer.id !== myPlayerId &&
                onSwitchSandboxSeat
              ) {
                return (
                  <button
                    type="button"
                    onClick={() => onSwitchSandboxSeat(prioPlayer.id)}
                    className="px-2 py-0.5 rounded text-[10px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(34, 197, 94, 0.16)',
                      color: 'var(--status-success)',
                      border: '1px solid rgba(34, 197, 94, 0.4)',
                    }}
                  >
                    Jump to Priority ({prioPlayer.name})
                  </button>
                );
              }
              return null;
            })()}
          </div>

          <div className="flex flex-nowrap md:flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'SANDBOX_ADD_MANA',
                  playerId: myPlayerId,
                  targetPlayerId: myPlayerId,
                  mana: { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 },
                })
              }
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--status-warning)',
                border: '1px solid var(--border-strong)',
              }}
              title="Add +10 mana of every color to active controlled seat"
            >
              <Zap className="w-3 h-3" />
              +10 Mana
            </button>
            <button
              type="button"
              onClick={() => setAssistOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[11px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
              }}
            >
              <FlaskConical className="w-3 h-3" />
              Spawn Cards / Setup
            </button>
            {onResetSandbox && (
              <button
                type="button"
                onClick={onResetSandbox}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }}
                title="Reset scenario back to initial setup"
              >
                <RotateCcw className="w-3 h-3" />
                Reset Scenario
              </button>
            )}
          </div>
        </div>
      )}

      {/* Reopen Victory Summary bar if user is reviewing final board */}
      {!puzzleSession && gameState.status === 'finished' && dismissedVictoryOverlay && (
        <div
          className="flex items-center justify-between px-4 py-1.5 border-b text-xs shrink-0"
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.14)',
            borderColor: 'rgba(251, 191, 36, 0.38)',
          }}
        >
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--status-warning)' }}>
            <Trophy className="w-3.5 h-3.5" />
            Match finished — inspecting final board state.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDismissedVictoryOverlay(false)}
              className="rounded px-2.5 py-0.5 font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--status-warning)', color: '#0c0e12' }}
            >
              Show Match Summary
            </button>
            <button
              type="button"
              onClick={onExitGame}
              className="rounded px-2.5 py-0.5 font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              Return to Lobby
            </button>
          </div>
        </div>
      )}

      {/* Main Tabletop + Right Sidebar */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Left/Center Main Tabletop Column (mtg-vfx-host keeps VFX banners over tabletop, off RightSidebar) */}
        <main className="relative mtg-vfx-host flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          {/* Client-side Mechanic & Keyword VFX Overlay Layer */}
          <TableVfxLayer
            gameState={gameState}
            vfx={vfx}
            enabled={prefs.animations}
            draftAttackers={isDeclareAttackersActive ? draftAttackers : undefined}
            draftBlockers={isDeclareBlockersActive ? draftBlockers : undefined}
          />

          {/* Flat 2D Opponents Strip in Focus layout so HUD headers & Hover-to-Enlarge overlay stay razor-sharp (zero 3D skew) */}
          {prefs.layout !== 'quad' && (
            <OpponentsStrip
              gameState={gameState}
              myPlayerId={myPlayerId}
              disconnectedPlayerIds={disconnectedPlayerIds}
              cardStyle={prefs.cardStyle}
              playmatTint={prefs.playmatTint}
              tableTheme={prefs.tableTheme}
              vfxCardPulses={vfx.cardPulses}
              playerLifeDeltas={vfx.playerLifeDeltas}
              animationsEnabled={prefs.animations}
              expandedOpponentId={expandedOpponentId}
              onToggleExpandOpponent={(id) =>
                setExpandedOpponentId((prev) => (prev === id ? null : id))
              }
              onInspectFullBoard={setFullBoardOpponentId}
              selectedAttackTarget={defaultAttackTarget}
              draftAttackers={draftAttackers}
              attackablePlaneswalkerIds={attackablePlaneswalkerIds}
              isDeclareAttackersActive={isDeclareAttackersActive}
              onSelectAttackTarget={handleSelectAttackTarget}
              onAssignAttackerTarget={handleAssignAttackerTarget}
              isDeclareBlockersActive={isDeclareBlockersActive}
              selectedBlockerId={selectedBlockerId}
              onAssignBlockerToAttacker={handleAssignBlockerToAttacker}
              isPlayerTargetable={isPlayerTargetable}
              isPlayerTargeted={isPlayerTargeted}
              onTargetPlayer={(playerId) => applyPendingTarget({ type: 'player', playerId })}
              isCardTargetable={isCardTargetable}
              isCardTargeted={isCardTargeted}
              onTargetCard={(inst) => applyPendingTarget({ type: 'card', instanceId: inst.instanceId })}
              activeDrag={activeDrag}
              onDropCardToCast={handleDropCardToCast}
              onInspectHover={handleInspectHover}
              onInspectPin={setPinnedCardId}
              onOpenCardMods={handleOpenCardMods}
              onCardContextMenu={handleCardContextMenu}
              onLibraryContextMenu={handleLibraryContextMenu}
              onOpenZoneViewer={(playerId, zone) => setZoneViewer({ playerId, zone })}
              onDispatchAction={onDispatchAction}
            />
          )}

          {/* 3D Slight-Tilt / Flat 2D Perspective Plane for the Tabletop Board */}
          <div className={`flex-1 min-h-0 flex flex-col overflow-hidden ${perspectiveClass}`}>
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden mtg-board-plane">
              {prefs.layout === 'quad' ? (
                <QuadTableLayout
                  gameState={gameState}
                  myPlayerId={myPlayerId}
                  disconnectedPlayerIds={disconnectedPlayerIds}
                  cardStyle={prefs.cardStyle}
                  playmatTint={prefs.playmatTint}
                  tableTheme={prefs.tableTheme}
                  vfxCardPulses={vfx.cardPulses}
                  playerLifeDeltas={vfx.playerLifeDeltas}
                  animationsEnabled={prefs.animations}
                  pinnedCardId={pinnedCardId}
                  canPassPriority={legalActions.canPassPriority}
                  hasPriority={legalActions.hasPriority}
                  canTapForManaIds={tapForManaSet}
                  activatablePermanentIds={activatableSet}
                  castableSpellIds={castableSpellSet}
                  canAttackIds={canAttackSet}
                  canBlockIds={canBlockSet}
                  draftAttackers={draftAttackers}
                  defaultAttackTarget={defaultAttackTarget}
                  attackablePlaneswalkerIds={attackablePlaneswalkerIds}
                  onChangeDefaultAttackTarget={handleSelectAttackTarget}
                  onToggleDraftAttacker={handleToggleDraftAttacker}
                  onAssignAttackerTarget={handleAssignAttackerTarget}
                  onAttackAll={handleAttackAll}
                  onClearAttackers={() => {
                    setDraftAttackers({});
                    setBulkAttackAllActive(false);
                  }}
                  onConfirmAttackers={handleConfirmAttackers}
                  draftBlockers={draftBlockers}
                  selectedBlockerId={selectedBlockerId}
                  onSelectBlocker={setSelectedBlockerId}
                  onAssignBlockerToAttacker={handleAssignBlockerToAttacker}
                  onClearBlockers={() => {
                    setDraftBlockers({});
                    setSelectedBlockerId(null);
                  }}
                  onConfirmBlockers={handleConfirmBlockers}
                  pendingCast={pendingCast}
                  onConfirmPendingCast={confirmPendingCast}
                  onCancelPendingCast={() => setPendingCast(null)}
                  isPlayerTargetable={isPlayerTargetable}
                  isPlayerTargeted={isPlayerTargeted}
                  onTargetPlayer={(playerId) => applyPendingTarget({ type: 'player', playerId })}
                  isCardTargetable={isCardTargetable}
                  isCardTargeted={isCardTargeted}
                  onTargetCard={(inst) => applyPendingTarget({ type: 'card', instanceId: inst.instanceId })}
                  onClickCastCommander={handleClickCastCommander}
                  activeDrag={activeDrag}
                  onCardDragChange={setActiveDrag}
                  onDropCardToCast={handleDropCardToCast}
                  onInspectFullBoard={setFullBoardOpponentId}
                  onInspectHover={handleInspectHover}
                  onInspectPin={setPinnedCardId}
                  onOpenCardMods={handleOpenCardMods}
                  onCardContextMenu={handleCardContextMenu}
                  onLibraryContextMenu={handleLibraryContextMenu}
                  onOpenZoneViewer={(playerId, zone) => setZoneViewer({ playerId, zone })}
                  onDispatchAction={onDispatchAction}
                />
              ) : (
                <YourBattlefield
                  gameState={gameState}
                  myPlayerId={myPlayerId}
                  cardStyle={prefs.cardStyle}
                  playmatTint={prefs.playmatTint}
                  tableTheme={prefs.tableTheme}
                  vfxCardPulses={vfx.cardPulses}
                  playerLifeDeltas={vfx.playerLifeDeltas}
                  animationsEnabled={prefs.animations}
                  pinnedCardId={pinnedCardId}
                  canTapForManaIds={tapForManaSet}
                  activatablePermanentIds={activatableSet}
                  castableSpellIds={castableSpellSet}
                  canAttackIds={canAttackSet}
                  canBlockIds={canBlockSet}
                  hasPriority={legalActions.hasPriority}
                  draftAttackers={draftAttackers}
                  defaultAttackTarget={defaultAttackTarget}
                  attackablePlaneswalkerIds={attackablePlaneswalkerIds}
                  onChangeDefaultAttackTarget={handleSelectAttackTarget}
                  onToggleDraftAttacker={handleToggleDraftAttacker}
                  onAssignAttackerTarget={handleAssignAttackerTarget}
                  onAttackAll={handleAttackAll}
                  onClearAttackers={() => {
                    setDraftAttackers({});
                    setBulkAttackAllActive(false);
                  }}
                  onConfirmAttackers={handleConfirmAttackers}
                  draftBlockers={draftBlockers}
                  selectedBlockerId={selectedBlockerId}
                  onSelectBlocker={setSelectedBlockerId}
                  onAssignBlockerToAttacker={handleAssignBlockerToAttacker}
                  onClearBlockers={() => {
                    setDraftBlockers({});
                    setSelectedBlockerId(null);
                  }}
                  onConfirmBlockers={handleConfirmBlockers}
                  pendingCast={pendingCast}
                  onChangePendingCastX={(x) =>
                    setPendingCast((prev) => (prev ? { ...prev, xValue: x } : null))
                  }
                  onClearPendingCastTargets={() =>
                    setPendingCast((prev) => (prev ? { ...prev, targets: [] } : null))
                  }
                  onConfirmPendingCast={confirmPendingCast}
                  onCancelPendingCast={() => setPendingCast(null)}
                  isCardTargetable={isCardTargetable}
                  isCardTargeted={isCardTargeted}
                  onTargetCard={(inst) => applyPendingTarget({ type: 'card', instanceId: inst.instanceId })}
                  onClickCastCommander={handleClickCastCommander}
                  activeDrag={activeDrag}
                  onCardDragChange={setActiveDrag}
                  onDropCardToCast={handleDropCardToCast}
                  onOpenZoneViewer={(playerId, zone) => setZoneViewer({ playerId, zone })}
                  onInspectHover={handleInspectHover}
                  onInspectPin={setPinnedCardId}
                  onOpenCardMods={handleOpenCardMods}
                  onCardContextMenu={handleCardContextMenu}
                  onLibraryContextMenu={handleLibraryContextMenu}
                  onDispatchAction={onDispatchAction}
                />
              )}
            </div>
          </div>

          {/* Crisp 2D Bottom Fanned Hand & Mana Pool Dock */}
          <HandAndZonesDock
            gameState={gameState}
            myPlayerId={myPlayerId}
            cardStyle={prefs.cardStyle}
            showCompactZones={prefs.layout === 'quad'}
            playableLandIds={playableLandSet}
            castableSpellIds={castableSpellSet}
            statusHint={
              actionFeedback || clickNotice
                ? { tone: 'warning', text: actionFeedback ?? clickNotice ?? '' }
                : gameState.status === 'playing' &&
                    legalActions.hasPriority &&
                    activePlayer?.id === myPlayerId &&
                    (gameState.step === 'upkeep' || gameState.step === 'draw')
                  ? {
                      tone: 'info',
                      text: `${STEP_LABELS[gameState.step]} step — press Space or click "${gameState.step === 'upkeep' ? 'To Draw' : 'To Main 1'}" to reach Main 1 and play cards.`,
                    }
                  : gameState.status === 'playing' &&
                      legalActions.hasPriority &&
                      (playableLandSet.size > 0 || castableSpellSet.size > 0) &&
                      gameState.turnNumber <= 2
                    ? {
                        tone: 'info',
                        text: 'Your Main Phase — click or drag any highlighted card in your hand (or Commander) onto the board to play it.',
                      }
                    : null
            }
            onCardDragChange={setActiveDrag}
            onInspectHover={handleInspectHover}
            onInspectPin={setPinnedCardId}
            onCardContextMenu={handleCardContextMenu}
            onLibraryContextMenu={handleLibraryContextMenu}
            onClickHandCard={handleClickHandCard}
            onClickCastCommander={handleClickCastCommander}
            onOpenZoneViewer={(playerId, zone) => setZoneViewer({ playerId, zone })}
            onDispatchAction={onDispatchAction}
          />
        </main>

        {/* Right Sidebar: LIFO Stack + Card Inspector + Game Log/Chat (Desktop docked; Mobile slide-over sheet) */}
        <RightSidebar
          gameState={gameState}
          myPlayerId={myPlayerId}
          canPassPriority={legalActions.canPassPriority}
          inspectedCardId={inspectedCardId}
          isPinned={Boolean(pinnedCardId && !hoveredCardId)}
          mobileActiveTab={mobileSidebarTab}
          onChangeMobileTab={setMobileSidebarTab}
          onOpenCardActions={(instanceId) => {
            setLibraryContextMenu(null);
            setPinnedCardId(instanceId);
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            setCardContextMenu({
              instanceId,
              x: Math.max(12, Math.round(vw / 2 - 132)),
              y: Math.max(48, Math.round(vh / 2 - 220)),
            });
          }}
          onTogglePin={setPinnedCardId}
          onInspectHover={handleInspectHover}
          onHoverStackItem={setHoveredStackItem}
          isStackItemTargetable={isStackItemTargetable}
          isStackItemTargeted={isStackItemTargeted}
          onTargetStackItem={(item) => applyPendingTarget({ type: 'stack', stackItemId: item.id })}
          onStartPointArrowFromStack={(item) => {
            setMobileSidebarTab(null);
            setFullBoardOpponentId(null);
            setZoneViewer(null);
            setExpandedOpponentId(null);
            setPointingSource({
              anchor: { kind: 'stack', id: item.id },
              sourceName: item.cardName,
            });
          }}
          onOpenTabletopAssist={() => {
            setMobileSidebarTab(null);
            setAssistOpen(true);
          }}
          onDispatchAction={onDispatchAction}
        />
      </div>

      {/* Overlays & Drawers */}
      {gameState.status === 'mulligan' && (
        <MulliganOverlay
          gameState={gameState}
          myPlayerId={myPlayerId}
          onDispatchAction={onDispatchAction}
        />
      )}

      {gameState.pendingChoice && gameState.status === 'playing' && (
        <PendingChoiceModal
          gameState={gameState}
          choice={gameState.pendingChoice}
          myPlayerId={myPlayerId}
          isHost={isHost}
          minimized={minimizedManualChoice}
          onSetMinimized={setMinimizedManualChoice}
          onOpenTabletopAssist={() => setAssistOpen(true)}
          onDispatchAction={onDispatchAction}
        />
      )}

      {fullBoardOpponentId && (
        <OpponentBoardModal
          gameState={gameState}
          opponentId={fullBoardOpponentId}
          myPlayerId={myPlayerId}
          cardStyle={prefs.cardStyle}
          playmatTint={prefs.playmatTint}
          tableTheme={prefs.tableTheme}
          vfxCardPulses={vfx.cardPulses}
          animationsEnabled={prefs.animations}
          isCardTargetable={isCardTargetable}
          isCardTargeted={isCardTargeted}
          onTargetCard={(inst) => applyPendingTarget({ type: 'card', instanceId: inst.instanceId })}
          onInspectHover={handleInspectHover}
          onInspectPin={setPinnedCardId}
          onOpenCardMods={(id) => {
            setFullBoardOpponentId(null);
            handleOpenCardMods(id);
          }}
          onCardContextMenu={handleCardContextMenu}
          onDispatchAction={onDispatchAction}
          onClose={() => setFullBoardOpponentId(null)}
        />
      )}

      {zoneViewer && (
        <ZoneViewerModal
          gameState={gameState}
          playerId={zoneViewer.playerId}
          zone={zoneViewer.zone}
          myPlayerId={myPlayerId}
          isCardTargetable={isCardTargetable}
          onTargetCard={(inst) => applyPendingTarget({ type: 'card', instanceId: inst.instanceId })}
          onInspectHover={handleInspectHover}
          onInspectPin={setPinnedCardId}
          onCardContextMenu={handleCardContextMenu}
          onDispatchAction={onDispatchAction}
          onClose={() => setZoneViewer(null)}
        />
      )}

      {cardContextMenu && (
        <CardContextMenu
          gameState={gameState}
          menu={cardContextMenu}
          myPlayerId={myPlayerId}
          onClose={() => setCardContextMenu(null)}
          onOpenCardMods={handleOpenCardMods}
          onStartPointArrow={(inst) => {
            setFullBoardOpponentId(null);
            setZoneViewer(null);
            setExpandedOpponentId(null);
            setPointingSource({
              anchor: { kind: 'card', id: inst.instanceId },
              sourceName: inst.card.name,
            });
          }}
          onDispatchAction={onDispatchAction}
        />
      )}

      {libraryContextMenu && (
        <LibraryContextMenu
          gameState={gameState}
          menu={libraryContextMenu}
          myPlayerId={myPlayerId}
          onClose={() => setLibraryContextMenu(null)}
          onDispatchAction={onDispatchAction}
        />
      )}

      {activeVisiblePeek && (
        <ManualPeekModal
          gameState={gameState}
          peek={activeVisiblePeek}
          myPlayerId={myPlayerId}
          onInspectHover={handleInspectHover}
          onInspectPin={setPinnedCardId}
          onDismissLocal={() =>
            setDismissedPeekIds((prev) =>
              prev.includes(activeVisiblePeek.id) ? prev : [...prev, activeVisiblePeek.id],
            )
          }
          onDispatchAction={onDispatchAction}
        />
      )}

      <TabletopAssistDrawer
        open={assistOpen}
        onClose={() => setAssistOpen(false)}
        gameState={gameState}
        myPlayerId={myPlayerId}
        selectedCardId={pinnedCardId}
        initialTab={assistInitialTab}
        sandboxMode={sandboxMode}
        manualToolbarOpen={showManualToolbar}
        onToggleManualToolbar={() => setManualToolbarOpen((prev) => !prev)}
        onDispatchAction={onDispatchAction}
      />

      {!puzzleSession && gameState.status === 'finished' && !dismissedVictoryOverlay && (
        <VictoryOverlay
          room={room}
          gameState={gameState}
          myPlayerId={myPlayerId}
          onReviewBoard={() => setDismissedVictoryOverlay(true)}
          onExitGame={onExitGame}
        />
      )}

      <TableArrowsOverlay
        arrows={localArrows}
        preview={shiftDragPreview}
        pinNewArrows={pinNewArrows}
        onTogglePinNewArrows={() => setPinNewArrows((prev) => !prev)}
        onRemoveArrow={handleRemoveArrow}
        onClearAll={handleClearArrows}
      />

      <PhaseRemindersModal
        open={remindersOpen}
        reminders={reminders}
        currentStep={gameState.step}
        onAddReminder={addReminder}
        onToggleReminder={toggleReminder}
        onRemoveReminder={removeReminder}
        onClearReminders={clearReminders}
        onClose={() => setRemindersOpen(false)}
      />

      <TutorialOverlay
        controller={tutorial}
        suppressPrompt={Boolean(puzzleSession) || gameState.status !== 'playing' || Boolean(gameState.pendingChoice)}
      />
    </div>
  );
}
