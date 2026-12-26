import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Crosshair,
  Crown,
  Eye,
  Heart,
  Maximize2,
  Pin,
  PinOff,
  Skull,
  Sparkles,
  Swords,
  WifiOff,
  X,
} from 'lucide-react';
import {
  getBlockIneligibilityReason,
  getKnownHandCardsForViewer,
  getKnownTopLibraryCardForViewer,
  getPlayerBoardPower,
} from '@/engine';
import type { CardVfxPulse } from '@/ui/vfx';
import type { BotDifficulty, CardInstance, GameAction, GameState, PlayerState, RoomTablePing, TargetRef } from '@/types';
import {
  BattlefieldCard,
  createTouchContextEvent,
  StackedLandTile,
  useItemTouchLongPress,
} from './BattlefieldCard';
import type { CardDisplayStyle, PlaymatTintMode, TableTheme } from './displayPrefs';
import {
  clearCardDrag,
  decodeCardDrag,
  getActiveCardDrag,
  type CardDragPayload,
} from './dragTypes';
import {
  formatEliminationReason,
  getCardArtUrl,
  getCardFullImageUrl,
  getCommanderPlaymatStyle,
  getDedicatedZoneCategory,
  isBasicLandType,
  isSameAttackTarget,
  type DraftAttackTarget,
} from './helpers';
import { PlayerMarkersBar } from './PlayerMarkersBar';
import { DEFAULT_PANEL_SIZES } from './panelLayout';
import { SeatPingBubble } from './tablePings';

export interface OpponentsStripProps {
  gameState: GameState;
  myPlayerId: string;
  disconnectedPlayerIds?: Set<string>;
  cardStyle: CardDisplayStyle;
  playmatTint: PlaymatTintMode;
  tableTheme?: TableTheme;
  vfxCardPulses: Record<string, CardVfxPulse>;
  playerLifeDeltas: Record<string, { delta: number; id: string }>;
  animationsEnabled: boolean;
  expandedOpponentId: string | null;
  onToggleExpandOpponent: (playerId: string) => void;
  onInspectFullBoard: (playerId: string) => void;
  selectedAttackTarget?: DraftAttackTarget | null;
  draftAttackers?: Record<string, DraftAttackTarget>;
  attackablePlaneswalkerIds?: Set<string>;
  isDeclareAttackersActive?: boolean;
  onSelectAttackTarget?: (target: DraftAttackTarget) => void;
  onAssignAttackerTarget?: (attackerId: string, target: DraftAttackTarget) => void;
  isDeclareBlockersActive?: boolean;
  selectedBlockerId?: string | null;
  onAssignBlockerToAttacker?: (blockerId: string, attackerId: string) => void;
  isPlayerTargetable: (playerId: string) => boolean;
  isPlayerTargeted: (playerId: string) => boolean;
  onTargetPlayer: (playerId: string) => void;
  isCardTargetable: (instance: CardInstance) => boolean;
  isCardTargeted: (instanceId: string) => boolean;
  onTargetCard: (instance: CardInstance) => void;
  activeDrag?: CardDragPayload | null;
  onDropCardToCast?: (payload: CardDragPayload, targetRef?: TargetRef) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onOpenCardMods?: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, targetPlayerId: string) => void;
  onOpenZoneViewer: (playerId: string, zone: 'graveyard' | 'exile' | 'library') => void;
  onDispatchAction: (action: GameAction) => void;
  /** Resizable desktop strip target height in px (`0` = smart auto, `64..380` explicit). */
  stripHeight?: number;
  /** Optional ref attached to the root Opponents `<section>` for measuring live height before drag. */
  stripRef?: React.RefObject<HTMLElement | null>;
  isSpectator?: boolean;
  activePingsByPlayer?: Record<string, RoomTablePing>;
}

const EMPTY_SET = new Set<string>();
const HOVER_ENTER_MS = 150;
const HOVER_LEAVE_MS = 180;

function formatBotDifficultyBadge(difficulty?: BotDifficulty): {
  label: string;
  color: string;
  bg: string;
} {
  const resolved: BotDifficulty = difficulty ?? 'standard';
  if (resolved === 'casual') {
    return {
      label: 'Casual',
      color: 'var(--status-success)',
      bg: 'rgba(52, 211, 153, 0.12)',
    };
  }
  if (resolved === 'competitive') {
    return {
      label: 'Competitive',
      color: 'var(--status-damage)',
      bg: 'rgba(248, 113, 113, 0.14)',
    };
  }
  return {
    label: 'Standard',
    color: 'var(--text-muted)',
    bg: 'rgba(255, 255, 255, 0.05)',
  };
}

export function OpponentsStrip({
  gameState,
  myPlayerId,
  disconnectedPlayerIds,
  cardStyle,
  playmatTint,
  tableTheme = 'obsidian',
  vfxCardPulses,
  playerLifeDeltas,
  animationsEnabled,
  expandedOpponentId,
  onToggleExpandOpponent,
  onInspectFullBoard,
  selectedAttackTarget,
  draftAttackers = {},
  attackablePlaneswalkerIds = EMPTY_SET,
  isDeclareAttackersActive = false,
  onSelectAttackTarget,
  onAssignAttackerTarget,
  isDeclareBlockersActive = false,
  selectedBlockerId = null,
  onAssignBlockerToAttacker,
  isPlayerTargetable,
  isPlayerTargeted,
  onTargetPlayer,
  isCardTargetable,
  isCardTargeted,
  onTargetCard,
  activeDrag,
  onDropCardToCast,
  onInspectHover,
  onInspectPin,
  onOpenCardMods,
  onCardContextMenu,
  onLibraryContextMenu,
  onOpenZoneViewer,
  onDispatchAction,
  stripHeight = DEFAULT_PANEL_SIZES.opponentsHeight,
  stripRef,
  isSpectator = false,
  activePingsByPlayer,
}: OpponentsStripProps): React.JSX.Element {
  const [hoveredOpponentId, setHoveredOpponentId] = useState<string | null>(null);
  const [dragOverOppId, setDragOverOppId] = useState<string | null>(null);
  const enterTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const lastTouchAtRef = useRef(0);
  const isDraggingCastable = Boolean(
    activeDrag && (activeDrag.source === 'hand' || activeDrag.source === 'command'),
  );

  const oppCmdLongPress = useItemTouchLongPress<CardInstance>(
    onCardContextMenu
      ? (cmd, { clientX, clientY }) => {
          onCardContextMenu(createTouchContextEvent(clientX, clientY), cmd);
        }
      : undefined,
  );

  const oppLibLongPress = useItemTouchLongPress<string>(
    onLibraryContextMenu
      ? (oppId, { clientX, clientY }) => {
          onLibraryContextMenu(createTouchContextEvent(clientX, clientY), oppId);
        }
      : undefined,
  );

  const clearTimers = useCallback(() => {
    if (enterTimerRef.current !== null) {
      window.clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const handleSeatPointerEnter = useCallback(
    (oppId: string) => {
      // Never trigger hover-enlarge popups on touchscreens or narrow mobile strips
      const isTouchOnly =
        (typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(hover: none) and (pointer: coarse)').matches) ||
        (typeof window !== 'undefined' && window.innerWidth < 768) ||
        Date.now() - lastTouchAtRef.current < 800;
      if (isTouchOnly) return;

      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current);
        leaveTimerRef.current = null;
      }
      if (hoveredOpponentId === oppId) return;
      if (enterTimerRef.current !== null) {
        window.clearTimeout(enterTimerRef.current);
      }
      enterTimerRef.current = window.setTimeout(() => {
        setHoveredOpponentId(oppId);
        enterTimerRef.current = null;
      }, HOVER_ENTER_MS);
    },
    [hoveredOpponentId],
  );

  const handleCorridorPointerLeave = useCallback(() => {
    if (enterTimerRef.current !== null) {
      window.clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
    }
    leaveTimerRef.current = window.setTimeout(() => {
      setHoveredOpponentId(null);
      leaveTimerRef.current = null;
    }, HOVER_LEAVE_MS);
  }, []);

  const handleFocusPanelEnter = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const opponents = gameState.players.filter((p) => p.id !== myPlayerId);
  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const priorityPlayer = gameState.players[gameState.priorityPlayerIndex];
  const cmdThreshold = gameState.settings.commanderDamageThreshold;
  const poisonThreshold = gameState.settings.poisonThreshold;

  const allCommanders: Array<{ instanceId: string; name: string; ownerId: string; ownerName: string }> = [];
  for (const p of gameState.players) {
    for (const cmdId of p.commanders) {
      const card = gameState.cards[cmdId];
      if (card) {
        allCommanders.push({
          instanceId: cmdId,
          name: card.card.name,
          ownerId: p.id,
          ownerName: p.name,
        });
      }
    }
  }

  if (opponents.length === 0) {
    return (
      <div
        className="flex items-center justify-between px-4 py-2 border-b text-xs shrink-0 mtg-chrome-subbar"
        style={{
          color: 'var(--text-secondary)',
        }}
      >
        <span className="inline-flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
          <strong>Solo Goldfish Mode</strong> — Practice opening hands, mana curves, triggers, and Commander sequencing at your own pace.
        </span>
      </div>
    );
  }

  const gridColsClass =
    opponents.length === 1
      ? 'grid-cols-1 max-w-3xl'
      : opponents.length === 2
        ? 'grid-cols-1 md:grid-cols-2'
        : opponents.length === 3
          ? 'grid-cols-1 md:grid-cols-3'
          : opponents.length === 4
            ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'
            : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5';

  const getPlayerBattlefield = (playerId: string): CardInstance[] =>
    gameState.zones.battlefield
      .map((id) => gameState.cards[id])
      .filter((c): c is CardInstance => Boolean(c && c.controllerId === playerId));

  // Focused opponent: pinned seat takes precedence, otherwise hovered seat
  const focusedOpponentId = expandedOpponentId ?? hoveredOpponentId;
  const focusedOpponent = opponents.find((o) => o.id === focusedOpponentId) ?? null;
  const isFocusedPinned = Boolean(expandedOpponentId && expandedOpponentId === focusedOpponentId);

  const renderOpponentCard = (opp: PlayerState) => {
    const isActive = activePlayer?.id === opp.id;
    const hasPrio = priorityPlayer?.id === opp.id;
    const isFocused = focusedOpponentId === opp.id;
    const isDisconnected = Boolean(disconnectedPlayerIds?.has(opp.id));
    const targetable = isPlayerTargetable(opp.id);
    const targeted = isPlayerTargeted(opp.id);
    const isAttackTarget = isDeclareAttackersActive && !opp.eliminated;
    const isSelectedDefender =
      isAttackTarget &&
      selectedAttackTarget?.defendingPlayerId === opp.id &&
      !selectedAttackTarget.defendingPlaneswalkerId;
    const draftedOnOppCount = isAttackTarget
      ? Object.values(draftAttackers).filter((t) => t.defendingPlayerId === opp.id).length
      : 0;
    const draftedOnOppPwCount = isAttackTarget
      ? Object.values(draftAttackers).filter(
          (t) => t.defendingPlayerId === opp.id && Boolean(t.defendingPlaneswalkerId),
        ).length
      : 0;
    const lifeDelta = playerLifeDeltas[opp.id];

    const permanents = getPlayerBattlefield(opp.id);
    const creatures = permanents.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'creatures');
    const lands = permanents.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'lands');
    const artifacts = permanents.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'artifacts');
    const enchantments = permanents.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'enchantments');
    const otherPerms = permanents.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'other');
    const boardPower = getPlayerBoardPower(gameState, opp.id);
    const untappedLands = lands.filter((l) => !l.tapped).length;

    const basicLandStacks = new Map<string, CardInstance[]>();
    const nonBasicLands: CardInstance[] = [];
    for (const land of lands) {
      if (isBasicLandType(land.card.typeLine)) {
        const list = basicLandStacks.get(land.card.name) ?? [];
        list.push(land);
        basicLandStacks.set(land.card.name, list);
      } else {
        nonBasicLands.push(land);
      }
    }

    const handCount = gameState.zones.hands[opp.id]?.length ?? 0;
    const knownHandCards = getKnownHandCardsForViewer(gameState, opp.id, myPlayerId);
    const knownTopLibCard = getKnownTopLibraryCardForViewer(gameState, opp.id, myPlayerId);
    const libCount = gameState.zones.libraries[opp.id]?.length ?? 0;
    const gyCount = gameState.zones.graveyards[opp.id]?.length ?? 0;
    const exileCount = gameState.zones.exile.filter(
      (id) => gameState.cards[id]?.ownerId === opp.id,
    ).length;
    const cmdZoneIds = gameState.zones.command[opp.id] ?? [];

    const relevantCmdDamage = allCommanders
      .filter((c) => c.ownerId !== opp.id)
      .map((c) => ({
        ...c,
        damage: opp.commanderDamageTaken[c.instanceId] ?? 0,
      }))
      .filter((c) => c.damage > 0)
      .sort((a, b) => b.damage - a.damage);

    const incomingAttackersOnOpp = gameState.combat.active
      ? gameState.combat.attackers.filter((a) => a.defendingPlayerId === opp.id).length
      : 0;

    let borderColor = 'var(--border-subtle)';
    let boxShadow: string | undefined;
    if (targeted) {
      borderColor = 'var(--status-warning)';
      boxShadow = '0 0 0 2px rgba(251, 191, 36, 0.36)';
    } else if (targetable) {
      borderColor = 'var(--accent-hover)';
      boxShadow = '0 0 0 2px var(--mtg-accent-border, rgba(96, 165, 250, 0.36))';
    } else if (isSelectedDefender) {
      borderColor = 'var(--status-damage)';
      boxShadow = '0 0 0 2px rgba(248, 113, 113, 0.36)';
    } else if (isFocused) {
      borderColor = 'var(--border-strong)';
    } else if (isActive) {
      borderColor = 'var(--mtg-active-seat-border, rgba(59, 130, 246, 0.45))';
    }

    const playmatStyle = getCommanderPlaymatStyle(gameState, opp.id, playmatTint, tableTheme);

    const handleHeaderAction = () => {
      if (targetable) {
        onTargetPlayer(opp.id);
      } else if (isAttackTarget && onSelectAttackTarget) {
        onSelectAttackTarget({ defendingPlayerId: opp.id });
      } else if (
        typeof window !== 'undefined' &&
        (window.innerWidth < 768 || (window.innerWidth < 1024 && window.innerHeight <= 500))
      ) {
        onInspectFullBoard(opp.id);
      } else {
        onToggleExpandOpponent(opp.id);
      }
    };

    const handleDropOnOppCard = (payload: CardDragPayload, targetInstance: CardInstance) => {
      if (
        payload.source === 'battlefield' &&
        isAttackTarget &&
        onAssignAttackerTarget &&
        attackablePlaneswalkerIds.has(targetInstance.instanceId)
      ) {
        onAssignAttackerTarget(payload.instanceId, {
          defendingPlayerId: opp.id,
          defendingPlaneswalkerId: targetInstance.instanceId,
        });
        return;
      }
      if (
        payload.source === 'battlefield' &&
        isDeclareBlockersActive &&
        onAssignBlockerToAttacker &&
        gameState.combat.attackers.some(
          (a) => a.attackerId === targetInstance.instanceId && a.defendingPlayerId === myPlayerId,
        )
      ) {
        if (getBlockIneligibilityReason(gameState, payload.instanceId, targetInstance.instanceId) === null) {
          onAssignBlockerToAttacker(payload.instanceId, targetInstance.instanceId);
        }
        return;
      }
      if ((payload.source === 'hand' || payload.source === 'command') && onDropCardToCast) {
        onDropCardToCast(payload, { type: 'card', instanceId: targetInstance.instanceId });
      }
    };

    const renderPermCard = (perm: CardInstance) => {
      const canTarget = isCardTargetable(perm);
      const isAttackablePw = isAttackTarget && attackablePlaneswalkerIds.has(perm.instanceId);
      const isSelectedPw =
        isAttackablePw &&
        isSameAttackTarget(selectedAttackTarget, {
          defendingPlayerId: opp.id,
          defendingPlaneswalkerId: perm.instanceId,
        });
      const draftedOnPwCount = isAttackablePw
        ? Object.values(draftAttackers).filter(
            (t) => t.defendingPlaneswalkerId === perm.instanceId,
          ).length
        : 0;
      const isIncomingAttackerOnMe =
        isDeclareBlockersActive &&
        Boolean(selectedBlockerId) &&
        gameState.combat.attackers.some(
          (a) => a.attackerId === perm.instanceId && a.defendingPlayerId === myPlayerId,
        );
      const blkReason =
        isIncomingAttackerOnMe && selectedBlockerId
          ? getBlockIneligibilityReason(gameState, selectedBlockerId, perm.instanceId)
          : null;

      const primaryHandler = canTarget
        ? onTargetCard
        : isAttackablePw && onSelectAttackTarget
          ? (card: CardInstance) =>
              onSelectAttackTarget({
                defendingPlayerId: opp.id,
                defendingPlaneswalkerId: card.instanceId,
              })
          : isIncomingAttackerOnMe && selectedBlockerId && onAssignBlockerToAttacker && blkReason === null
            ? (card: CardInstance) => onAssignBlockerToAttacker(selectedBlockerId, card.instanceId)
            : undefined;

      return (
        <BattlefieldCard
          key={perm.instanceId}
          gameState={gameState}
          instance={perm}
          myPlayerId={myPlayerId}
          isOwnPermanent={false}
          isSpectator={isSpectator}
          cardStyle={cardStyle}
          size="xs"
          vfxPulse={vfxCardPulses[perm.instanceId]}
          animationsEnabled={animationsEnabled}
          isActiveAttacker={gameState.combat.attackers.some((a) => a.attackerId === perm.instanceId)}
          isActiveBlocker={gameState.combat.blockers.some((b) => b.blockerId === perm.instanceId)}
          isAttackablePlaneswalker={isAttackablePw}
          isSelectedAttackTarget={isSelectedPw}
          draftedAttackersOnThisCount={draftedOnPwCount}
          isSelectableIncomingAttacker={isIncomingAttackerOnMe}
          blockIneligibilityReason={blkReason}
          isTargetable={canTarget}
          isTargeted={isCardTargeted(perm.instanceId)}
          onDropOnCard={
            onDropCardToCast || isAttackablePw || isDeclareBlockersActive
              ? handleDropOnOppCard
              : undefined
          }
          onInspectHover={onInspectHover}
          onInspectPin={onInspectPin}
          onPrimaryAction={primaryHandler}
          onOpenCardMods={onOpenCardMods}
          onCardContextMenu={onCardContextMenu}
          onDispatchAction={onDispatchAction}
        />
      );
    };

    const isDragOverSeat = dragOverOppId === opp.id;
    const seatPing = activePingsByPlayer?.[opp.id] ?? null;

    return (
      <div
        key={opp.id}
        data-opponent-seat={opp.id}
        onMouseEnter={() => handleSeatPointerEnter(opp.id)}
        onMouseLeave={handleCorridorPointerLeave}
        onDragOver={(e) => {
          const drag = activeDrag ?? getActiveCardDrag();
          const isCastDrop = Boolean(
            onDropCardToCast && drag && (drag.source === 'hand' || drag.source === 'command'),
          );
          const isAttackDrop = Boolean(
            isAttackTarget && onAssignAttackerTarget && drag && drag.source === 'battlefield',
          );
          if (!isCastDrop && !isAttackDrop) {
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDragOverOppId(opp.id);
        }}
        onDragLeave={() => {
          setDragOverOppId((prev) => (prev === opp.id ? null : prev));
        }}
        onDrop={(e) => {
          setDragOverOppId(null);
          const payload = decodeCardDrag(e);
          if (!payload) return;
          if (isAttackTarget && onAssignAttackerTarget && payload.source === 'battlefield') {
            e.preventDefault();
            e.stopPropagation();
            onAssignAttackerTarget(payload.instanceId, { defendingPlayerId: opp.id });
            clearCardDrag();
            return;
          }
          if (!onDropCardToCast) return;
          if (payload.source !== 'hand' && payload.source !== 'command') return;
          e.preventDefault();
          e.stopPropagation();
          onDropCardToCast(payload, { type: 'player', playerId: opp.id });
          clearCardDrag();
        }}
        onClick={() => {
          if (targetable) {
            onTargetPlayer(opp.id);
          } else if (isAttackTarget && onSelectAttackTarget) {
            onSelectAttackTarget({ defendingPlayerId: opp.id });
          } else if (
            typeof window !== 'undefined' &&
            (window.innerWidth < 768 || (window.innerWidth < 1024 && window.innerHeight <= 500))
          ) {
            onInspectFullBoard(opp.id);
          }
        }}
        className="relative min-w-[172px] max-w-[220px] shrink-0 md:min-w-0 md:max-w-none md:shrink"
      >
        {seatPing && <SeatPingBubble key={seatPing.id} ping={seatPing} align="center" />}
      <div
        className={`relative h-full flex flex-col rounded-[var(--radius-md)] border overflow-hidden transition-all ${
          opp.eliminated ? 'opacity-55' : isDisconnected ? 'opacity-75' : ''
        } ${isAttackTarget || targetable ? 'cursor-pointer' : 'cursor-pointer md:cursor-default'} ${
          isDragOverSeat ? 'ring-2 ring-amber-400' : isDraggingCastable ? 'ring-1 ring-white/10' : ''
        }`}
        style={{
          ...playmatStyle,
          borderColor: isDragOverSeat
            ? 'var(--status-warning)'
            : isDisconnected && !targeted && !targetable && !isSelectedDefender
              ? 'rgba(251, 191, 36, 0.45)'
              : borderColor,
          boxShadow,
        }}
        data-playmat-tint={playmatTint}
      >
        {opp.eliminated && (
          <div
            className="flex items-center justify-between px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider"
            style={{
              backgroundColor: 'rgba(248, 113, 113, 0.16)',
              color: 'var(--status-damage)',
              borderBottom: '1px solid rgba(248, 113, 113, 0.28)',
            }}
          >
            <span className="inline-flex items-center gap-1">
              <Skull className="w-3 h-3" />
              Eliminated
            </span>
            <span>{formatEliminationReason(opp.eliminatedReason)}</span>
          </div>
        )}
        {!opp.eliminated && isDisconnected && (
          <div
            data-testid={`seat-disconnected-banner-${opp.id}`}
            className="flex items-center justify-between px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.16)',
              color: 'var(--status-warning)',
              borderBottom: '1px solid rgba(251, 191, 36, 0.3)',
            }}
          >
            <span className="inline-flex items-center gap-1">
              <WifiOff className="w-3 h-3" />
              Left / Disconnected
            </span>
            <span>Offline</span>
          </div>
        )}

        {/* Seat Header */}
        <div
          data-player-id={opp.id}
          data-arrow-player={opp.id}
          className="flex items-center justify-between gap-1.5 px-2 py-1.5 border-b cursor-pointer"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: isActive
              ? 'var(--mtg-active-seat-bg, rgba(59, 130, 246, 0.14))'
              : 'var(--mtg-seat-header-bg, rgba(17, 20, 27, 0.65))',
          }}
          onClick={(e) => {
            e.stopPropagation();
            handleHeaderAction();
          }}
        >
          <div className="flex items-center gap-1 min-w-0 flex-1">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                backgroundColor: hasPrio
                  ? 'var(--status-success)'
                  : isActive
                    ? 'var(--accent-primary)'
                    : 'var(--border-strong)',
              }}
              title={hasPrio ? 'Has Priority' : isActive ? 'Active Turn' : 'Waiting'}
            />
            <span
              className="text-xs font-semibold min-w-0 flex-1 truncate"
              style={{ color: 'var(--text-primary)' }}
              title={opp.name}
            >
              {opp.name}
            </span>
            {opp.isBot && (() => {
              const badge = formatBotDifficultyBadge(opp.botDifficulty);
              return (
                <span
                  data-testid={`opponent-bot-badge-${opp.id}`}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-semibold uppercase shrink-0"
                  style={{ backgroundColor: badge.bg, color: badge.color }}
                  title={`Bot · ${badge.label}`}
                >
                  <Bot className="w-2.5 h-2.5" />
                  <span className="hidden 2xl:inline">Bot · {badge.label}</span>
                </span>
              );
            })()}
            {isDisconnected && (
              <span
                data-testid={`seat-disconnected-badge-${opp.id}`}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0"
                style={{
                  backgroundColor: 'rgba(251, 191, 36, 0.18)',
                  color: 'var(--status-warning)',
                  border: '1px solid rgba(251, 191, 36, 0.42)',
                }}
                title={`${opp.name} left or disconnected from the room`}
              >
                <WifiOff className="w-2.5 h-2.5" />
                {opp.eliminated ? 'Left / Disconnected' : 'Left'}
              </span>
            )}
            {targetable && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0"
                style={{
                  backgroundColor: targeted ? 'var(--status-warning)' : 'var(--accent-primary)',
                  color: '#0c0e12',
                }}
              >
                <Crosshair className="w-2.5 h-2.5" />
                {targeted ? 'Targeted' : 'Target'}
              </span>
            )}
            {isAttackTarget && !targetable && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0"
                style={{
                  backgroundColor:
                    draftedOnOppCount > 0 || isSelectedDefender
                      ? 'var(--status-damage)'
                      : 'rgba(255,255,255,0.08)',
                  color:
                    draftedOnOppCount > 0 || isSelectedDefender
                      ? '#120909'
                      : 'var(--text-primary)',
                }}
              >
                <Swords className="w-2.5 h-2.5" />
                {draftedOnOppCount > 0
                  ? `Attacking (${draftedOnOppCount}${draftedOnOppPwCount > 0 ? ' · PW' : ''})`
                  : isSelectedDefender
                    ? 'Attack Target'
                    : 'Click to Attack'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <span
              data-vfx-player={opp.id}
              className="relative inline-flex items-center gap-1 font-mono text-sm font-bold"
              style={{
                color:
                  opp.life <= 10
                    ? 'var(--status-damage)'
                    : opp.life <= 20
                      ? 'var(--status-warning)'
                      : 'var(--text-primary)',
              }}
              title="Life Total"
            >
              <Heart className="w-3 h-3" style={{ color: 'var(--status-damage)' }} />
              {opp.life}
              {lifeDelta && animationsEnabled && (
                <span
                  key={lifeDelta.id}
                  className="text-[10px] font-bold ml-0.5"
                  style={{ color: lifeDelta.delta > 0 ? 'var(--status-buff)' : 'var(--status-damage)' }}
                >
                  {lifeDelta.delta > 0 ? `+${lifeDelta.delta}` : lifeDelta.delta}
                </span>
              )}
            </span>

            {opp.poison > 0 && (
              <span
                className="rounded px-1 py-0.5 font-mono text-[10px] font-bold"
                style={{
                  backgroundColor:
                    opp.poison >= poisonThreshold - 2
                      ? 'rgba(248, 113, 113, 0.2)'
                      : 'rgba(52, 211, 153, 0.14)',
                  color:
                    opp.poison >= poisonThreshold - 2
                      ? 'var(--status-damage)'
                      : 'var(--status-buff)',
                }}
              >
                ☠{opp.poison}
              </span>
            )}

            <span
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
              style={{ backgroundColor: 'var(--mtg-hud-chip-bg, rgba(11, 13, 17, 0.65))', color: 'var(--text-secondary)' }}
              title="Board Power"
            >
              <Swords className="w-2.5 h-2.5" style={{ color: 'var(--status-warning)' }} />
              {boardPower}
            </span>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpandOpponent(opp.id);
              }}
              className="hidden md:inline-flex p-0.5 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: expandedOpponentId === opp.id ? 'var(--accent-hover)' : 'var(--text-muted)' }}
              title={expandedOpponentId === opp.id ? 'Unpin enlarged opponent board' : 'Pin enlarged opponent board'}
              aria-label={`Pin board for ${opp.name}`}
            >
              {expandedOpponentId === opp.id ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInspectFullBoard(opp.id);
              }}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium hover:bg-white/10 cursor-pointer shrink-0"
              style={{
                backgroundColor: 'rgba(255, 255, 255, 0.06)',
                color: 'var(--accent-hover)',
              }}
              title="Inspect Full Board"
              aria-label={`Inspect Full Board for ${opp.name}`}
            >
              <Maximize2 className="w-2.5 h-2.5" />
              <span className="hidden xl:inline">Inspect</span>
            </button>
          </div>
        </div>

        {/* Metadata Strip */}
        <div
          className="px-2 md:px-2.5 py-1 flex flex-wrap items-center justify-between gap-1 md:gap-1.5 text-[9px] md:text-[10px] border-b md:border-b"
          style={{ borderColor: 'rgba(255, 255, 255, 0.05)' }}
        >
          <div className="flex items-center gap-1 md:gap-1.5 font-mono flex-wrap" style={{ color: 'var(--text-secondary)' }}>
            <span className="md:hidden" title="Permanents on board">
              B {permanents.length}
            </span>
            <span className="md:hidden opacity-40">·</span>
            <span className="inline-flex items-center gap-1" title={`${handCount} cards in ${opp.name}'s hand`}>
              {handCount > 0 && (
                <span className="inline-flex items-center -space-x-1" aria-hidden="true">
                  {Array.from({ length: Math.min(4, handCount) }).map((_, i) => (
                    <span
                      key={i}
                      className="inline-block w-2 h-3 rounded-[2px] border mtg-card-back"
                    />
                  ))}
                </span>
              )}
              <span>H {handCount}</span>
            </span>
            <span className="opacity-40">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (oppLibLongPress.consumeLongPressClick()) return;
                onOpenZoneViewer(opp.id, 'library');
              }}
              onContextMenu={(e) => onLibraryContextMenu?.(e, opp.id)}
              {...oppLibLongPress.bind(opp.id)}
              className="hover:underline cursor-pointer"
              style={{ color: libCount > 0 ? 'var(--text-secondary)' : 'var(--text-muted)' }}
              title={`Inspect / Right-click to Peek ${opp.name}'s Library`}
            >
              L {libCount}
            </button>
            <span className="opacity-40">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenZoneViewer(opp.id, 'graveyard');
              }}
              className="hover:underline cursor-pointer"
              style={{ color: gyCount > 0 ? 'var(--text-primary)' : 'var(--text-muted)' }}
            >
              GY {gyCount}
            </button>
            <span className="opacity-40">·</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenZoneViewer(opp.id, 'exile');
              }}
              className="hover:underline cursor-pointer"
              style={{ color: exileCount > 0 ? 'var(--text-primary)' : 'var(--text-muted)' }}
            >
              Ex {exileCount}
            </button>
            <span className="opacity-40">·</span>
            <span title="Untapped / Total Lands">
              Mana <strong style={{ color: 'var(--status-buff)' }}>{untappedLands}</strong>/{lands.length}
            </span>
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            {opp.commanders.map((cmdId) => {
              const cmd = gameState.cards[cmdId];
              if (!cmd) return null;
              const inCmdZone = cmdZoneIds.includes(cmdId);
              const tax = opp.commanderTax[cmdId] ?? 0;
              return (
                <button
                  key={cmdId}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (oppCmdLongPress.consumeLongPressClick()) return;
                    onInspectPin(cmdId);
                  }}
                  onContextMenu={(e) => onCardContextMenu?.(e, cmd)}
                  {...oppCmdLongPress.bind(cmd)}
                  onMouseEnter={() => onInspectHover(cmdId)}
                  onMouseLeave={() => onInspectHover(null)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] cursor-pointer"
                  style={{
                    backgroundColor: inCmdZone ? 'rgba(255,255,255,0.05)' : 'rgba(251, 191, 36, 0.1)',
                    color: 'var(--text-primary)',
                    border: `1px solid ${inCmdZone ? 'rgba(255,255,255,0.08)' : 'rgba(251, 191, 36, 0.35)'}`,
                  }}
                >
                  <Crown className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
                  <span className="truncate max-w-[78px] md:max-w-[96px]">{cmd.card.name}</span>
                  {tax > 0 && <span className="font-mono" style={{ color: 'var(--status-warning)' }}>+{tax}</span>}
                </button>
              );
            })}

            {relevantCmdDamage.map((entry) => {
              const isLethal = entry.damage >= cmdThreshold;
              const isDanger = entry.damage >= Math.min(15, cmdThreshold - 6);
              return (
                <span
                  key={entry.instanceId}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[9px]"
                  style={{
                    backgroundColor: isLethal
                      ? 'rgba(248, 113, 113, 0.2)'
                      : isDanger
                        ? 'rgba(251, 191, 36, 0.16)'
                        : 'rgba(11, 13, 17, 0.55)',
                    color: isLethal
                      ? 'var(--status-damage)'
                      : isDanger
                        ? 'var(--status-warning)'
                        : entry.damage > 0
                          ? 'var(--text-primary)'
                          : 'var(--text-muted)',
                  }}
                  title={`${entry.damage}/${cmdThreshold} commander combat damage from ${entry.name}`}
                >
                  <span className="truncate max-w-[44px]">{entry.ownerName}</span>
                  <strong>{entry.damage}</strong>
                </span>
              );
            })}

            {incomingAttackersOnOpp > 0 && (
              <span
                className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                style={{ backgroundColor: 'rgba(248, 113, 113, 0.18)', color: 'var(--status-damage)' }}
              >
                {incomingAttackersOnOpp} Incoming
              </span>
            )}

            <PlayerMarkersBar
              gameState={gameState}
              player={opp}
              compact
              onInspectHover={onInspectHover}
              onInspectPin={onInspectPin}
            />
          </div>
        </div>

        {/* Known Opponent Hand Cards & Revealed Top of Library (MTG Arena Memory) */}
        {(knownHandCards.length > 0 || knownTopLibCard) && (
          <div
            data-testid={`opponent-known-cards-${opp.id}`}
            className="px-2 py-1 border-b flex items-center gap-1 flex-wrap text-[9px]"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.06)',
              borderColor: 'rgba(251, 191, 36, 0.18)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <span
              className="inline-flex items-center gap-0.5 font-semibold uppercase tracking-wide shrink-0"
              style={{ color: 'var(--status-warning)' }}
              title="Known / revealed cards"
            >
              <Eye className="w-2.5 h-2.5" aria-hidden="true" />
              Known
            </span>
            {knownHandCards.map((card) => (
              <button
                key={card.instanceId}
                type="button"
                data-card-id={card.instanceId}
                data-testid={`opponent-known-hand-card-${card.instanceId}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onInspectPin(card.instanceId);
                }}
                onMouseEnter={() => onInspectHover(card.instanceId)}
                onMouseLeave={() => onInspectHover(null)}
                onContextMenu={(e) => onCardContextMenu?.(e, card)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 max-w-[128px] truncate font-medium cursor-pointer hover:brightness-115"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  border: '1px solid rgba(251, 191, 36, 0.35)',
                }}
                title={`${card.card.name} (Known in ${opp.name}'s hand)`}
              >
                <span className="truncate">{card.card.name}</span>
              </button>
            ))}
            {knownTopLibCard && (
              <button
                type="button"
                data-card-id={knownTopLibCard.instanceId}
                data-testid={`opponent-known-top-lib-${knownTopLibCard.instanceId}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onInspectPin(knownTopLibCard.instanceId);
                }}
                onMouseEnter={() => onInspectHover(knownTopLibCard.instanceId)}
                onMouseLeave={() => onInspectHover(null)}
                onContextMenu={(e) => onCardContextMenu?.(e, knownTopLibCard)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 max-w-[132px] truncate font-medium cursor-pointer hover:brightness-115"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.14)',
                  color: 'var(--accent-hover)',
                  border: '1px solid rgba(59, 130, 246, 0.38)',
                }}
                title={`Top of ${opp.name}'s library: ${knownTopLibCard.card.name}`}
              >
                <span className="opacity-75 shrink-0">Top:</span>
                <span className="truncate">{knownTopLibCard.card.name}</span>
              </button>
            )}
          </div>
        )}

        {/* Compact Top-Ridge Opponent Playmat Preview (hidden on <md phones & short landscape phones; tap card to open Full Board Modal) */}
        <div className="mtg-opp-mini-preview hidden md:block p-1.5 space-y-1 max-h-[116px] overflow-y-auto">
          {permanents.length === 0 ? (
            <div className="py-1.5 text-center text-[10px]" style={{ color: 'var(--text-muted)' }}>
              No permanents on board
            </div>
          ) : (
            <>
              {(lands.length > 0 || artifacts.length > 0 || enchantments.length > 0 || otherPerms.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {Array.from(basicLandStacks.values()).map((stack) => (
                    <StackedLandTile
                      key={`opp-land-${opp.id}-${stack[0].card.name}`}
                      instances={stack}
                      canTapForManaIds={EMPTY_SET}
                      myPlayerId={myPlayerId}
                      cardStyle={cardStyle}
                      size="xs"
                      readOnly
                      isTargetable={stack.some((s) => isCardTargetable(s))}
                      onInspectHover={onInspectHover}
                      onInspectPin={onInspectPin}
                      onTargetInstance={onTargetCard}
                      onCardContextMenu={onCardContextMenu}
                      onDispatchAction={onDispatchAction}
                    />
                  ))}
                  {nonBasicLands.map(renderPermCard)}
                  {artifacts.length > 0 && (
                    <div className="inline-flex items-center gap-1 pl-1.5 border-l" style={{ borderColor: 'rgba(255,255,255,0.08)' }}>
                      {artifacts.map(renderPermCard)}
                    </div>
                  )}
                  {(enchantments.length > 0 || otherPerms.length > 0) && (
                    <div className="inline-flex items-center gap-1 pl-1.5 border-l" style={{ borderColor: 'rgba(255,255,255,0.08)' }}>
                      {[...enchantments, ...otherPerms].map(renderPermCard)}
                    </div>
                  )}
                </div>
              )}

              {creatures.length > 0 && (
                <div
                  className="pt-1.5 border-t flex flex-wrap items-center gap-1.5"
                  style={{ borderColor: 'rgba(255, 255, 255, 0.06)' }}
                >
                  {creatures.map(renderPermCard)}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      </div>
    );
  };

  const isResizedOpponents = stripHeight > 0;
  const isCompactOpponents = stripHeight > 0 && stripHeight <= 84;
  const opponentPreviewHeight = stripHeight === 0 ? 116 : Math.max(40, stripHeight - 68);

  return (
    <section
      ref={stripRef}
      aria-label="Opponents"
      data-opponents-compact={isCompactOpponents ? 'true' : 'false'}
      data-opponents-resized={isResizedOpponents ? 'true' : 'false'}
      onTouchStart={() => {
        lastTouchAtRef.current = Date.now();
      }}
      className={`relative ${focusedOpponent ? 'z-30' : 'z-20'} border-b px-2 py-1 md:px-2.5 md:py-1.5 shrink-0 space-y-1 mtg-opponents-strip`}
      style={
        {
          ...(stripHeight > 0 ? { '--opp-strip-h': `${stripHeight}px` } : {}),
          '--opp-preview-h': `${opponentPreviewHeight}px`,
          borderColor: 'rgba(255, 255, 255, 0.08)',
        } as React.CSSProperties
      }
    >
      <div className={`flex flex-nowrap overflow-x-auto no-scrollbar gap-2 pb-0.5 md:pb-0 md:grid md:overflow-visible ${gridColsClass}`}>
        {opponents.map(renderOpponentCard)}
      </div>

      {/* Hover-to-Enlarge (or Pinned) Focused Opponent Tabletop Overlay directly above clash line */}
      {focusedOpponent && (() => {
        const opp = focusedOpponent;
        const perms = getPlayerBattlefield(opp.id);
        const creatures = perms.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'creatures');
        const lands = perms.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'lands');
        const artifacts = perms.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'artifacts');
        const enchantments = perms.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'enchantments');
        const other = perms.filter((c) => getDedicatedZoneCategory(c, gameState.turnNumber) === 'other');
        const untappedLands = lands.filter((l) => !l.tapped).length;
        const gyCount = gameState.zones.graveyards[opp.id]?.length ?? 0;
        const exileCount = gameState.zones.exile.filter((id) => gameState.cards[id]?.ownerId === opp.id).length;
        const cmdZoneIds = gameState.zones.command[opp.id] ?? [];
        const focusKnownHand = getKnownHandCardsForViewer(gameState, opp.id, myPlayerId);
        const focusKnownTopLib = getKnownTopLibraryCardForViewer(gameState, opp.id, myPlayerId);
        const focusPlaymatStyle = getCommanderPlaymatStyle(gameState, opp.id, playmatTint, tableTheme);

        const renderFocusedCard = (perm: CardInstance) => {
          const canTarget = isCardTargetable(perm);
          const isAttackablePw =
            isDeclareAttackersActive && !opp.eliminated && attackablePlaneswalkerIds.has(perm.instanceId);
          const isSelectedPw =
            isAttackablePw &&
            isSameAttackTarget(selectedAttackTarget, {
              defendingPlayerId: opp.id,
              defendingPlaneswalkerId: perm.instanceId,
            });
          const draftedOnPwCount = isAttackablePw
            ? Object.values(draftAttackers).filter(
                (t) => t.defendingPlaneswalkerId === perm.instanceId,
              ).length
            : 0;
          const isIncomingAttackerOnMe =
            isDeclareBlockersActive &&
            Boolean(selectedBlockerId) &&
            gameState.combat.attackers.some(
              (a) => a.attackerId === perm.instanceId && a.defendingPlayerId === myPlayerId,
            );
          const blkReason =
            isIncomingAttackerOnMe && selectedBlockerId
              ? getBlockIneligibilityReason(gameState, selectedBlockerId, perm.instanceId)
              : null;

          const primaryHandler = canTarget
            ? onTargetCard
            : isAttackablePw && onSelectAttackTarget
              ? (card: CardInstance) =>
                  onSelectAttackTarget({
                    defendingPlayerId: opp.id,
                    defendingPlaneswalkerId: card.instanceId,
                  })
              : isIncomingAttackerOnMe && selectedBlockerId && onAssignBlockerToAttacker && blkReason === null
                ? (card: CardInstance) => onAssignBlockerToAttacker(selectedBlockerId, card.instanceId)
                : undefined;

          return (
            <BattlefieldCard
              key={`focus-${perm.instanceId}`}
              gameState={gameState}
              instance={perm}
              myPlayerId={myPlayerId}
              isOwnPermanent={false}
              isSpectator={isSpectator}
              cardStyle={cardStyle}
              size="sm"
              vfxPulse={vfxCardPulses[perm.instanceId]}
              animationsEnabled={animationsEnabled}
              isActiveAttacker={gameState.combat.attackers.some((a) => a.attackerId === perm.instanceId)}
              isActiveBlocker={gameState.combat.blockers.some((b) => b.blockerId === perm.instanceId)}
              isAttackablePlaneswalker={isAttackablePw}
              isSelectedAttackTarget={isSelectedPw}
              draftedAttackersOnThisCount={draftedOnPwCount}
              isSelectableIncomingAttacker={isIncomingAttackerOnMe}
              blockIneligibilityReason={blkReason}
              isTargetable={canTarget}
              isTargeted={isCardTargeted(perm.instanceId)}
              onDropOnCard={
                onDropCardToCast || isAttackablePw || isDeclareBlockersActive
                  ? (payload, targetInst) => {
                      if (
                        payload.source === 'battlefield' &&
                        isAttackablePw &&
                        onAssignAttackerTarget
                      ) {
                        onAssignAttackerTarget(payload.instanceId, {
                          defendingPlayerId: opp.id,
                          defendingPlaneswalkerId: targetInst.instanceId,
                        });
                        return;
                      }
                      if (
                        payload.source === 'battlefield' &&
                        isDeclareBlockersActive &&
                        onAssignBlockerToAttacker &&
                        getBlockIneligibilityReason(gameState, payload.instanceId, targetInst.instanceId) === null
                      ) {
                        onAssignBlockerToAttacker(payload.instanceId, targetInst.instanceId);
                        return;
                      }
                      if ((payload.source === 'hand' || payload.source === 'command') && onDropCardToCast) {
                        onDropCardToCast(payload, { type: 'card', instanceId: targetInst.instanceId });
                      }
                    }
                  : undefined
              }
              onInspectHover={onInspectHover}
              onInspectPin={onInspectPin}
              onPrimaryAction={primaryHandler}
              onOpenCardMods={onOpenCardMods}
              onCardContextMenu={onCardContextMenu}
              onDispatchAction={onDispatchAction}
            />
          );
        };

        return (
          <div
            data-testid="opponent-hover-focus"
            onMouseEnter={handleFocusPanelEnter}
            onMouseLeave={handleCorridorPointerLeave}
            className="mtg-opponent-focus-panel absolute left-3 right-3 top-full mt-1 z-40 rounded-[var(--radius-lg)] border shadow-2xl overflow-hidden backdrop-blur-md"
            style={{
              backgroundColor: 'var(--mtg-focus-panel-bg, rgba(13, 16, 23, 0.97))',
              backgroundImage: focusPlaymatStyle.backgroundImage,
              borderColor: 'var(--border-strong)',
              boxShadow: '0 24px 52px rgba(0, 0, 0, 0.86)',
            }}
          >
            {/* Header */}
            <div
              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b"
              style={{
                backgroundColor: 'var(--mtg-focus-header-bg, rgba(14, 17, 24, 0.94))',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center gap-2.5 flex-wrap text-xs">
                <strong style={{ color: 'var(--text-primary)' }}>{opp.name} — Enlarged Board</strong>
                {opp.isBot && (() => {
                  const badge = formatBotDifficultyBadge(opp.botDifficulty);
                  return (
                    <span
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                      style={{ backgroundColor: badge.bg, color: badge.color }}
                      title={`Bot · ${badge.label}`}
                    >
                      <Bot className="w-3 h-3" />
                      Bot · {badge.label}
                    </span>
                  );
                })()}
                {disconnectedPlayerIds?.has(opp.id) && (
                  <span
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.18)',
                      color: 'var(--status-warning)',
                      border: '1px solid rgba(251, 191, 36, 0.4)',
                    }}
                  >
                    <WifiOff className="w-3 h-3" />
                    Left / Disconnected
                  </span>
                )}
                <span className="font-mono font-bold inline-flex items-center gap-1" style={{ color: 'var(--text-primary)' }}>
                  <Heart className="w-3 h-3" style={{ color: 'var(--status-damage)' }} />
                  {opp.life}
                </span>
                {opp.poison > 0 && (
                  <span className="font-mono" style={{ color: 'var(--status-buff)' }}>
                    ☠ {opp.poison}
                  </span>
                )}
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                  Power {getPlayerBoardPower(gameState, opp.id)}
                </span>
                <span className="font-mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Lands <strong style={{ color: 'var(--status-buff)' }}>{untappedLands}</strong>/{lands.length} open
                </span>
                <button
                  type="button"
                  onClick={() => onOpenZoneViewer(opp.id, 'graveyard')}
                  className="font-mono text-[11px] hover:underline cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  GY {gyCount}
                </button>
                <button
                  type="button"
                  onClick={() => onOpenZoneViewer(opp.id, 'exile')}
                  className="font-mono text-[11px] hover:underline cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Exile {exileCount}
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                {isDeclareAttackersActive && !opp.eliminated && onSelectAttackTarget && (
                  <button
                    type="button"
                    onClick={() => onSelectAttackTarget({ defendingPlayerId: opp.id })}
                    className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-[10px] font-bold cursor-pointer"
                    style={
                      selectedAttackTarget?.defendingPlayerId === opp.id &&
                      !selectedAttackTarget.defendingPlaneswalkerId
                        ? { backgroundColor: 'var(--status-damage)', color: '#120909' }
                        : {
                            backgroundColor: 'rgba(248, 113, 113, 0.18)',
                            color: 'var(--status-damage)',
                            border: '1px solid rgba(248, 113, 113, 0.45)',
                          }
                    }
                  >
                    <Swords className="w-3 h-3" />
                    {selectedAttackTarget?.defendingPlayerId === opp.id &&
                    !selectedAttackTarget.defendingPlaneswalkerId
                      ? `Attacking ${opp.name}`
                      : `Attack ${opp.name}`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onToggleExpandOpponent(opp.id)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
                  style={
                    isFocusedPinned
                      ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                      : { backgroundColor: 'rgba(255,255,255,0.08)', color: 'var(--text-primary)' }
                  }
                >
                  {isFocusedPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
                  {isFocusedPinned ? 'Pinned' : 'Pin'}
                </button>
                <button
                  type="button"
                  onClick={() => onInspectFullBoard(opp.id)}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer"
                  style={{ backgroundColor: 'rgba(255,255,255,0.08)', color: 'var(--accent-hover)' }}
                >
                  <Maximize2 className="w-3 h-3" />
                  Full Modal
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (isFocusedPinned) onToggleExpandOpponent(opp.id);
                    setHoveredOpponentId(null);
                  }}
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                  title="Close enlarged focus"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Full Enlarged Board Content: All Lands, Artifacts, Enchantments, Command Zone, Creatures */}
            <div className="p-3 max-h-[340px] overflow-y-auto space-y-2.5">
              {/* Known Hand & Revealed Top of Library */}
              {(focusKnownHand.length > 0 || focusKnownTopLib) && (
                <div
                  className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 flex items-center gap-1.5 flex-wrap"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.08)',
                    borderColor: 'rgba(251, 191, 36, 0.28)',
                  }}
                >
                  <span
                    className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide shrink-0"
                    style={{ color: 'var(--status-warning)' }}
                  >
                    <Eye className="w-3 h-3" aria-hidden="true" />
                    Known Hand ({focusKnownHand.length})
                  </span>
                  {focusKnownHand.map((card) => (
                    <button
                      key={`focus-known-${card.instanceId}`}
                      type="button"
                      data-card-id={card.instanceId}
                      onClick={() => onInspectPin(card.instanceId)}
                      onMouseEnter={() => onInspectHover(card.instanceId)}
                      onMouseLeave={() => onInspectHover(null)}
                      onContextMenu={(e) => onCardContextMenu?.(e, card)}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer hover:brightness-115"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        border: '1px solid rgba(251, 191, 36, 0.4)',
                      }}
                    >
                      {card.card.name}
                    </button>
                  ))}
                  {focusKnownTopLib && (
                    <button
                      type="button"
                      data-card-id={focusKnownTopLib.instanceId}
                      onClick={() => onInspectPin(focusKnownTopLib.instanceId)}
                      onMouseEnter={() => onInspectHover(focusKnownTopLib.instanceId)}
                      onMouseLeave={() => onInspectHover(null)}
                      onContextMenu={(e) => onCardContextMenu?.(e, focusKnownTopLib)}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer hover:brightness-115"
                      style={{
                        backgroundColor: 'rgba(59, 130, 246, 0.16)',
                        color: 'var(--accent-hover)',
                        border: '1px solid rgba(59, 130, 246, 0.4)',
                      }}
                    >
                      Top of Library: {focusKnownTopLib.card.name}
                    </button>
                  )}
                </div>
              )}

              {/* Top Row: All Lands (every tapped/untapped land visible!) + Command Zone */}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex-1 min-w-[200px] space-y-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
                    Lands ({lands.length} · {untappedLands} open)
                  </span>
                  {lands.length === 0 ? (
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>No lands</span>
                  ) : (
                    <div className="flex flex-wrap gap-2 items-center">{lands.map(renderFocusedCard)}</div>
                  )}
                </div>

                {opp.commanders.length > 0 && (
                  <div className="space-y-1 shrink-0">
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--status-warning)' }}>
                      <Crown className="w-3 h-3" /> Command Zone
                    </span>
                    <div className="flex items-center gap-2">
                      {opp.commanders.map((cmdId) => {
                        const cmd = gameState.cards[cmdId];
                        if (!cmd) return null;
                        const inCmd = cmdZoneIds.includes(cmdId);
                        const tax = opp.commanderTax[cmdId] ?? 0;
                        const thumbUrl = getCardFullImageUrl(cmd.card) ?? getCardArtUrl(cmd.card);
                        return (
                          <button
                            key={cmdId}
                            type="button"
                            onClick={() => onInspectPin(cmdId)}
                            onMouseEnter={() => onInspectHover(cmdId)}
                            onMouseLeave={() => onInspectHover(null)}
                            className="inline-flex items-center gap-2 rounded-[var(--radius-sm)] p-1.5 pr-2.5 text-left border cursor-pointer transition-colors hover:brightness-110"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: inCmd ? 'rgba(251, 191, 36, 0.45)' : 'var(--border-subtle)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            {thumbUrl && (
                              <img
                                src={thumbUrl}
                                alt={cmd.card.name}
                                draggable={false}
                                className="w-10 h-14 rounded-[4px] object-cover shrink-0 border"
                                style={{ borderColor: 'var(--border-subtle)' }}
                              />
                            )}
                            <div className="min-w-0 space-y-0.5">
                              <div className="text-[11px] font-semibold leading-tight truncate max-w-[160px]">
                                {cmd.card.name}
                              </div>
                              <div className="text-[10px] font-mono" style={{ color: 'var(--status-warning)' }}>
                                {inCmd ? `Command Zone · Tax +${tax}` : `In ${cmd.zone} · Tax +${tax}`}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Dedicated Artifacts & Enchantments */}
              {(artifacts.length > 0 || enchantments.length > 0 || other.length > 0) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
                  <div className="space-y-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
                      Artifacts ({artifacts.length})
                    </span>
                    <div className="flex flex-wrap gap-2 items-center">
                      {artifacts.length === 0 ? (
                        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>None</span>
                      ) : (
                        artifacts.map(renderFocusedCard)
                      )}
                    </div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
                      Enchantments &amp; Planeswalkers ({enchantments.length + other.length})
                    </span>
                    <div className="flex flex-wrap gap-2 items-center">
                      {enchantments.length + other.length === 0 ? (
                        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>None</span>
                      ) : (
                        [...enchantments, ...other].map(renderFocusedCard)
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Creatures Frontline */}
              <div className="pt-2 border-t space-y-1" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
                <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
                  Creatures ({creatures.length})
                </span>
                {creatures.length === 0 ? (
                  <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>No creatures</span>
                ) : (
                  <div className="flex flex-wrap gap-2.5 items-center">{creatures.map(renderFocusedCard)}</div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </section>
  );
}
