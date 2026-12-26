import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  Crosshair,
  Crown,
  Eye,
  Heart,
  Layers,
  Maximize2,
  Shield,
  Skull,
  Sparkles,
  Swords,
  WifiOff,
} from 'lucide-react';
import {
  getBlockIneligibilityReason,
  getCurrentLoyalty,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getGoadConstraints,
  getKnownHandCardsForViewer,
  getKnownTopLibraryCardForViewer,
  getPlayerBoardPower,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
} from '@/engine';
import type { CardVfxPulse } from '@/ui/vfx';
import type { CardInstance, GameAction, GameState, PlayerState, RoomTablePing, TargetRef } from '@/types';
import {
  BattlefieldCard,
  createTouchContextEvent,
  StackedLandTile,
  useItemTouchLongPress,
} from './BattlefieldCard';
import type { CardDisplayStyle, PlaymatTintMode, TableTheme } from './displayPrefs';
import {
  clearCardDrag,
  computeCustomGroupForZoneDrop,
  decodeCardDrag,
  encodeCardDrag,
  getActiveCardDrag,
  resolveBoardPlacement,
  type BoardZoneTarget,
  type CardDragPayload,
} from './dragTypes';
import {
  decodeAttackTargetKey,
  encodeAttackTargetKey,
  formatAttackTargetName,
  formatEliminationReason,
  getCommanderPlaymatStyle,
  getDedicatedZoneCategory,
  getRecentCombatDamageSummary,
  isBasicLandType,
  isSameAttackTarget,
  STEP_LABELS,
  type DraftAttackTarget,
} from './helpers';
import { PlayerMarkersBar } from './PlayerMarkersBar';
import { DEFAULT_PANEL_SIZES, PANEL_SIZE_BOUNDS } from './panelLayout';
import { ResizeHandle } from './ResizeHandle';
import { SeatPingBubble } from './tablePings';
import type { PendingCastDraft } from './YourBattlefield';

export interface QuadTableLayoutProps {
  gameState: GameState;
  myPlayerId: string;
  disconnectedPlayerIds?: Set<string>;
  cardStyle: CardDisplayStyle;
  playmatTint: PlaymatTintMode;
  tableTheme?: TableTheme;
  vfxCardPulses: Record<string, CardVfxPulse>;
  playerLifeDeltas: Record<string, { delta: number; id: string }>;
  animationsEnabled: boolean;
  pinnedCardId: string | null;
  canPassPriority: boolean;
  hasPriority: boolean;
  canTapForManaIds: Set<string>;
  autoTapPreviewIds?: Set<string>;
  activatablePermanentIds: Set<string>;
  castableSpellIds: Set<string>;
  canAttackIds: Set<string>;
  canBlockIds: Set<string>;
  draftAttackers: Record<string, DraftAttackTarget>;
  defaultAttackTarget: DraftAttackTarget | null;
  attackablePlaneswalkerIds?: Set<string>;
  onChangeDefaultAttackTarget: (target: DraftAttackTarget) => void;
  onToggleDraftAttacker: (attackerId: string) => void;
  onAssignAttackerTarget?: (attackerId: string, target: DraftAttackTarget) => void;
  onAttackAll: () => void;
  onClearAttackers: () => void;
  onConfirmAttackers: () => void;
  draftBlockers: Record<string, string>;
  selectedBlockerId: string | null;
  onSelectBlocker: (blockerId: string | null) => void;
  onAssignBlockerToAttacker: (blockerId: string, attackerId: string) => void;
  onClearBlockers: () => void;
  onConfirmBlockers: () => void;
  pendingCast: PendingCastDraft | null;
  onConfirmPendingCast: () => void;
  onCancelPendingCast: () => void;
  isPlayerTargetable: (playerId: string) => boolean;
  isPlayerTargeted: (playerId: string) => boolean;
  onTargetPlayer: (playerId: string) => void;
  isCardTargetable: (instance: CardInstance) => boolean;
  isCardTargeted: (instanceId: string) => boolean;
  onTargetCard: (instance: CardInstance) => void;
  onClickCastCommander: (instance: CardInstance) => void;
  activeDrag?: CardDragPayload | null;
  onCardDragChange?: (payload: CardDragPayload | null) => void;
  onDropCardToCast?: (payload: CardDragPayload, targetRef?: TargetRef) => void;
  onInspectFullBoard: (playerId: string) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onOpenCardMods?: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, targetPlayerId: string) => void;
  onOpenZoneViewer: (playerId: string, zone: 'graveyard' | 'exile' | 'library') => void;
  onDispatchAction: (action: GameAction) => void;
  /** Resizable desktop Quad row/column split percentages (25..75%, default 50%). */
  rowSplitPct?: number;
  colSplitPct?: number;
  onResizeRowSplit?: (pct: number) => void;
  onCommitRowSplit?: (pct: number) => void;
  onResetRowSplit?: () => void;
  onResizeColSplit?: (pct: number) => void;
  onCommitColSplit?: (pct: number) => void;
  onResetColSplit?: () => void;
  onResizeStateChange?: (active: boolean) => void;
  isSpectator?: boolean;
  activePingsByPlayer?: Record<string, RoomTablePing>;
}

const EMPTY_SET = new Set<string>();

export function QuadTableLayout({
  gameState,
  myPlayerId,
  disconnectedPlayerIds,
  cardStyle,
  playmatTint,
  tableTheme = 'obsidian',
  vfxCardPulses,
  playerLifeDeltas,
  animationsEnabled,
  pinnedCardId,
  canPassPriority: _canPassPriority,
  hasPriority,
  canTapForManaIds,
  autoTapPreviewIds,
  activatablePermanentIds,
  castableSpellIds,
  canAttackIds,
  canBlockIds,
  draftAttackers,
  defaultAttackTarget,
  attackablePlaneswalkerIds,
  onChangeDefaultAttackTarget,
  onToggleDraftAttacker,
  onAssignAttackerTarget,
  onAttackAll,
  onClearAttackers,
  onConfirmAttackers,
  draftBlockers,
  selectedBlockerId,
  onSelectBlocker,
  onAssignBlockerToAttacker,
  onClearBlockers,
  onConfirmBlockers,
  pendingCast,
  onConfirmPendingCast,
  onCancelPendingCast,
  isPlayerTargetable,
  isPlayerTargeted,
  onTargetPlayer,
  isCardTargetable,
  isCardTargeted,
  onTargetCard,
  onClickCastCommander,
  activeDrag,
  onCardDragChange,
  onDropCardToCast,
  onInspectFullBoard,
  onInspectHover,
  onInspectPin,
  onOpenCardMods,
  onCardContextMenu,
  onLibraryContextMenu,
  onOpenZoneViewer,
  onDispatchAction,
  rowSplitPct = DEFAULT_PANEL_SIZES.quadRowSplitPct,
  colSplitPct = DEFAULT_PANEL_SIZES.quadColSplitPct,
  onResizeRowSplit,
  onCommitRowSplit,
  onResetRowSplit,
  onResizeColSplit,
  onCommitColSplit,
  onResetColSplit,
  onResizeStateChange,
  isSpectator = false,
  activePingsByPlayer,
}: QuadTableLayoutProps): React.JSX.Element {
  const [dragOverZone, setDragOverZone] = useState<string | null>(null);
  const quadSectionRef = useRef<HTMLElement | null>(null);
  const quadCmdLongPress = useItemTouchLongPress<CardInstance>(
    onCardContextMenu
      ? (cmd, { clientX, clientY }) => {
          onCardContextMenu(createTouchContextEvent(clientX, clientY), cmd);
        }
      : undefined,
  );
  const quadLibLongPress = useItemTouchLongPress<string>(
    onLibraryContextMenu
      ? (pid, { clientX, clientY }) => {
          onLibraryContextMenu(createTouchContextEvent(clientX, clientY), pid);
        }
      : undefined,
  );
  const me = gameState.players.find((p) => p.id === myPlayerId);
  const opponents = gameState.players.filter((p) => p.id !== myPlayerId);
  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const isMyTurn = activePlayer?.id === myPlayerId;
  const livingOpponents = opponents.filter((o) => !o.eliminated);
  const cmdThreshold = gameState.settings.commanderDamageThreshold;

  const allCommanders: Array<{ instanceId: string; name: string; ownerId: string; ownerName: string }> = [];
  for (const p of gameState.players) {
    for (const cmdId of p.commanders) {
      const c = gameState.cards[cmdId];
      if (c) allCommanders.push({ instanceId: cmdId, name: c.card.name, ownerId: p.id, ownerName: p.name });
    }
  }

  const isBeginningOfCombat =
    !isSpectator &&
    gameState.status === 'playing' &&
    gameState.step === 'beginning_of_combat' &&
    isMyTurn &&
    livingOpponents.length > 0;

  const isDeclareAttackers =
    !isSpectator &&
    gameState.status === 'playing' &&
    gameState.step === 'declare_attackers' &&
    gameState.combat.attackers.length === 0 &&
    isMyTurn &&
    livingOpponents.length > 0;

  const incomingAttackers = gameState.combat.active
    ? gameState.combat.attackers.filter((a) => a.defendingPlayerId === myPlayerId)
    : [];
  const isDeclareBlockers =
    !isSpectator &&
    gameState.status === 'playing' &&
    gameState.step === 'declare_blockers' &&
    hasPriority &&
    !hasDefenderDeclaredBlockers(gameState, myPlayerId) &&
    incomingAttackers.length > 0;

  const isWaitingOtherBlockers =
    !isSpectator &&
    gameState.status === 'playing' &&
    gameState.step === 'declare_blockers' &&
    gameState.combat.attackers.length > 0 &&
    !isDeclareBlockers;

  const attackablePlaneswalkers = useMemo(() => {
    if (!attackablePlaneswalkerIds || attackablePlaneswalkerIds.size === 0) return [];
    const list: Array<{ instance: CardInstance; controllerName: string; loyalty: number }> = [];
    for (const opp of livingOpponents) {
      for (const pwId of attackablePlaneswalkerIds) {
        const pw = gameState.cards[pwId];
        if (!pw || pw.controllerId !== opp.id) continue;
        const loyalty = getCurrentLoyalty(pw);
        list.push({ instance: pw, controllerName: opp.name, loyalty });
      }
    }
    return list;
  }, [attackablePlaneswalkerIds, gameState.cards, livingOpponents]);

  const goadedAttackersInfo = useMemo(() => {
    if (!isDeclareAttackers) return [];
    const list: Array<{ instanceId: string; name: string; goaderNames: string[] }> = [];
    for (const id of canAttackIds) {
      const info = getGoadConstraints(gameState, id);
      if (!info.isGoaded) continue;
      const card = gameState.cards[id];
      if (!card) continue;
      const goaderNames = info.goadedByPlayerIds
        .map((gid) => gameState.players.find((p) => p.id === gid)?.name)
        .filter((n): n is string => Boolean(n));
      list.push({ instanceId: id, name: card.card.name, goaderNames });
    }
    return list;
  }, [canAttackIds, gameState, isDeclareAttackers]);

  const draftAttackerEntries = Object.entries(draftAttackers);
  const draftBlockerEntries = Object.entries(draftBlockers);
  const recentCombatDamage = useMemo(() => {
    if (
      gameState.step !== 'first_strike_damage' &&
      gameState.step !== 'combat_damage' &&
      gameState.step !== 'end_of_combat'
    ) {
      return [];
    }
    return getRecentCombatDamageSummary(gameState);
  }, [gameState]);

  // 4-Player Full Quad (and smooth 2–6p scaling): top row faces down, bottom row faces up (YOU in bottom-left)
  const topSeats: PlayerState[] = opponents.slice(0, Math.max(2, Math.ceil(opponents.length / 2)));
  const bottomSeats: PlayerState[] = [
    ...(me ? [me] : []),
    ...opponents.slice(topSeats.length),
  ];

  const topStack =
    gameState.stack.length > 0 ? gameState.stack[gameState.stack.length - 1] : null;

  const renderQuadrant = (player: PlayerState, isTopRow: boolean) => {
    const isMe = player.id === myPlayerId;
    const isControlledSeat = isMe && !isSpectator;
    const isActive = activePlayer?.id === player.id;
    const isDisconnected = !isControlledSeat && Boolean(disconnectedPlayerIds?.has(player.id));
    const targetable = !isSpectator && isPlayerTargetable(player.id);
    const targeted = isPlayerTargeted(player.id);
    const isAttackTarget = !isMe && isDeclareAttackers && !player.eliminated;
    const isSelectedDefender =
      isAttackTarget && isSameAttackTarget(defaultAttackTarget, { defendingPlayerId: player.id });
    const draftedOnSeatCount = isAttackTarget
      ? Object.values(draftAttackers).filter((t) => t.defendingPlayerId === player.id).length
      : 0;
    const playmatStyle = getCommanderPlaymatStyle(gameState, player.id, playmatTint, tableTheme);
    const boardPower = getPlayerBoardPower(gameState, player.id);
    const lifeDelta = playerLifeDeltas[player.id];

    const perms = gameState.zones.battlefield
      .map((id) => gameState.cards[id])
      .filter((c): c is CardInstance => Boolean(c && c.controllerId === player.id));

    const creatures: CardInstance[] = [];
    const lands: CardInstance[] = [];
    const artifacts: CardInstance[] = [];
    const enchantments: CardInstance[] = [];
    const other: CardInstance[] = [];
    for (const c of perms) {
      const placement = resolveBoardPlacement(c, gameState.turnNumber);
      if (placement.kind === 'zone') {
        if (placement.zone === 'creatures') creatures.push(c);
        else if (placement.zone === 'lands') lands.push(c);
        else if (placement.zone === 'artifacts') artifacts.push(c);
        else if (placement.zone === 'enchantments') enchantments.push(c);
        else other.push(c);
      } else {
        other.push(c);
      }
    }
    const untappedLands = lands.filter((l) => !l.tapped).length;

    const basicStacks = new Map<string, CardInstance[]>();
    const nonBasicLands: CardInstance[] = [];
    for (const land of lands) {
      if (isBasicLandType(land.card.typeLine)) {
        const arr = basicStacks.get(land.card.name) ?? [];
        arr.push(land);
        basicStacks.set(land.card.name, arr);
      } else {
        nonBasicLands.push(land);
      }
    }

    const gyCount = gameState.zones.graveyards[player.id]?.length ?? 0;
    const exileCount = gameState.zones.exile.filter((id) => gameState.cards[id]?.ownerId === player.id).length;
    const libCount = gameState.zones.libraries[player.id]?.length ?? 0;
    const handCount = gameState.zones.hands[player.id]?.length ?? 0;
    const cmdZoneIds = gameState.zones.command[player.id] ?? [];
    const quadKnownHandCards = !isMe
      ? getKnownHandCardsForViewer(gameState, player.id, myPlayerId)
      : [];
    const quadKnownTopLib = getKnownTopLibraryCardForViewer(gameState, player.id, myPlayerId);

    const relevantCmdDamage = allCommanders
      .filter((c) => c.ownerId !== player.id)
      .map((c) => ({ ...c, damage: player.commanderDamageTaken[c.instanceId] ?? 0 }))
      .filter((c) => c.damage > 0);

    const handleCardClick = (inst: CardInstance) => {
      if (isSpectator) {
        onInspectPin(inst.instanceId);
        return;
      }
      if (isCardTargetable(inst)) {
        onTargetCard(inst);
        return;
      }
      if (!isMe && isDeclareAttackers && attackablePlaneswalkerIds?.has(inst.instanceId)) {
        onChangeDefaultAttackTarget({
          defendingPlayerId: inst.controllerId,
          defendingPlaneswalkerId: inst.instanceId,
        });
        return;
      }
      if (isControlledSeat && isDeclareAttackers && canAttackIds.has(inst.instanceId)) {
        onToggleDraftAttacker(inst.instanceId);
        return;
      }
      if (isControlledSeat && isDeclareBlockers && canBlockIds.has(inst.instanceId)) {
        onSelectBlocker(selectedBlockerId === inst.instanceId ? null : inst.instanceId);
        return;
      }
      if (
        !isMe &&
        isDeclareBlockers &&
        selectedBlockerId &&
        incomingAttackers.some((a) => a.attackerId === inst.instanceId)
      ) {
        if (!getBlockIneligibilityReason(gameState, selectedBlockerId, inst.instanceId)) {
          onAssignBlockerToAttacker(selectedBlockerId, inst.instanceId);
        }
        return;
      }
      if (
        isControlledSeat &&
        canTapForManaIds.has(inst.instanceId) &&
        getDedicatedZoneCategory(inst, gameState.turnNumber) === 'lands'
      ) {
        onDispatchAction({ type: 'TAP_FOR_MANA', playerId: myPlayerId, instanceId: inst.instanceId });
        return;
      }
      onInspectPin(inst.instanceId);
    };

    const makeQuadTrayDrop = (zone: BoardZoneTarget) =>
      !isControlledSeat
        ? {}
        : {
            onDragOver: (e: React.DragEvent) => {
              const payload = activeDrag ?? getActiveCardDrag();
              if (!payload) return;
              e.preventDefault();
              e.stopPropagation();
              setDragOverZone(`${player.id}:${zone}`);
            },
            onDragLeave: (e: React.DragEvent) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOverZone((prev) => (prev === `${player.id}:${zone}` ? null : prev));
              }
            },
            onDrop: (e: React.DragEvent) => {
              setDragOverZone(null);
              const payload = decodeCardDrag(e);
              if (!payload) return;
              e.preventDefault();
              e.stopPropagation();
              if (payload.source === 'hand' || payload.source === 'command') {
                onDropCardToCast?.(payload);
              } else if (payload.source === 'battlefield') {
                const inst = gameState.cards[payload.instanceId];
                if (inst && inst.controllerId === myPlayerId) {
                  onDispatchAction({
                    type: 'SET_CUSTOM_GROUP',
                    playerId: myPlayerId,
                    instanceId: inst.instanceId,
                    customGroup: computeCustomGroupForZoneDrop(inst, zone, gameState.turnNumber),
                  });
                }
              }
              clearCardDrag();
              onCardDragChange?.(null);
            },
          };

    const renderPerm = (inst: CardInstance) => {
      const draftTarget = draftAttackers[inst.instanceId];
      const blockingAttackerId = draftBlockers[inst.instanceId];
      const activeBlock = gameState.combat.blockers.find((b) => b.blockerId === inst.instanceId);
      let blockOrderIndex: number | undefined;
      if (blockingAttackerId) {
        const siblings = draftBlockerEntries
          .filter(([, atkId]) => atkId === blockingAttackerId)
          .map(([bId]) => bId);
        if (siblings.length > 1) {
          const idx = siblings.indexOf(inst.instanceId);
          if (idx >= 0) blockOrderIndex = idx + 1;
        }
      } else if (activeBlock) {
        const atk = gameState.combat.attackers.find(
          (a) => a.attackerId === activeBlock.blockingAttackerId,
        );
        if (atk && atk.blockerIds.length > 1) {
          const idx = atk.blockerIds.indexOf(inst.instanceId);
          if (idx >= 0) blockOrderIndex = idx + 1;
        }
      }

      const isAttackablePw =
        !isMe && isDeclareAttackers && Boolean(attackablePlaneswalkerIds?.has(inst.instanceId));
      const pwTargetObj: DraftAttackTarget = {
        defendingPlayerId: inst.controllerId,
        defendingPlaneswalkerId: inst.instanceId,
      };
      const isSelectedPwTarget =
        isAttackablePw && isSameAttackTarget(defaultAttackTarget, pwTargetObj);
      const pwDraftedCount = isAttackablePw
        ? Object.values(draftAttackers).filter((t) => isSameAttackTarget(t, pwTargetObj)).length
        : 0;

      const isIncomingAttackerToMe =
        !isMe &&
        isDeclareBlockers &&
        incomingAttackers.some((a) => a.attackerId === inst.instanceId);
      const blockReason =
        isIncomingAttackerToMe && selectedBlockerId
          ? getBlockIneligibilityReason(gameState, selectedBlockerId, inst.instanceId)
          : null;

      return (
        <BattlefieldCard
          key={inst.instanceId}
          gameState={gameState}
          instance={inst}
          myPlayerId={myPlayerId}
          isOwnPermanent={isControlledSeat}
          isSpectator={isSpectator}
          cardStyle={cardStyle}
          size="sm"
          vfxPulse={vfxCardPulses[inst.instanceId]}
          animationsEnabled={animationsEnabled}
          isSelected={pinnedCardId === inst.instanceId || selectedBlockerId === inst.instanceId}
          canTapForMana={isControlledSeat && canTapForManaIds.has(inst.instanceId)}
          canActivate={isControlledSeat && activatablePermanentIds.has(inst.instanceId)}
          canAttack={isControlledSeat && isDeclareAttackers && canAttackIds.has(inst.instanceId)}
          isDraftAttacker={Boolean(draftTarget)}
          draftDefenderName={draftTarget ? formatAttackTargetName(gameState, draftTarget) : undefined}
          canBlock={isControlledSeat && isDeclareBlockers && canBlockIds.has(inst.instanceId)}
          isDraftBlocker={Boolean(blockingAttackerId)}
          draftBlockingName={
            blockingAttackerId ? gameState.cards[blockingAttackerId]?.card.name : undefined
          }
          isActiveAttacker={gameState.combat.attackers.some((a) => a.attackerId === inst.instanceId)}
          isActiveBlocker={Boolean(activeBlock)}
          blockOrderIndex={blockOrderIndex}
          isAttackablePlaneswalker={isAttackablePw}
          isSelectedAttackTarget={isSelectedPwTarget}
          draftedAttackersOnThisCount={pwDraftedCount}
          isSelectableIncomingAttacker={isIncomingAttackerToMe && Boolean(selectedBlockerId)}
          blockIneligibilityReason={blockReason}
          isTargetable={!isSpectator && isCardTargetable(inst)}
          isTargeted={isCardTargeted(inst.instanceId)}
          isAutoTapPreview={isControlledSeat && Boolean(autoTapPreviewIds?.has(inst.instanceId))}
          draggableCard={isControlledSeat}
          onCardDragChange={isControlledSeat ? onCardDragChange : undefined}
          onDropOnCard={
            isSpectator
              ? undefined
              : (payload, targetInst) => {
                  if (payload.source === 'hand' || payload.source === 'command') {
                    onDropCardToCast?.(payload, { type: 'card', instanceId: targetInst.instanceId });
                  } else if (
                    !isMe &&
                    isDeclareAttackers &&
                    payload.source === 'battlefield' &&
                    attackablePlaneswalkerIds?.has(targetInst.instanceId) &&
                    onAssignAttackerTarget
                  ) {
                    onAssignAttackerTarget(payload.instanceId, {
                      defendingPlayerId: targetInst.controllerId,
                      defendingPlaneswalkerId: targetInst.instanceId,
                    });
                  } else if (
                    !isMe &&
                    isDeclareBlockers &&
                    payload.source === 'battlefield' &&
                    canBlockIds.has(payload.instanceId) &&
                    incomingAttackers.some((a) => a.attackerId === targetInst.instanceId) &&
                    !getBlockIneligibilityReason(gameState, payload.instanceId, targetInst.instanceId)
                  ) {
                    onAssignBlockerToAttacker(payload.instanceId, targetInst.instanceId);
                  } else if (isControlledSeat && payload.source === 'battlefield') {
                    const dragged = gameState.cards[payload.instanceId];
                    if (!dragged || dragged.controllerId !== myPlayerId) return;
                    const tp = resolveBoardPlacement(targetInst, gameState.turnNumber);
                    const nextGroup =
                      tp.kind === 'custom'
                        ? tp.groupName
                        : computeCustomGroupForZoneDrop(dragged, tp.zone, gameState.turnNumber);
                    onDispatchAction({
                      type: 'SET_CUSTOM_GROUP',
                      playerId: myPlayerId,
                      instanceId: dragged.instanceId,
                      customGroup: nextGroup,
                    });
                  }
                }
          }
          onInspectHover={onInspectHover}
          onInspectPin={onInspectPin}
          onPrimaryAction={handleCardClick}
          onOpenCardMods={isSpectator ? undefined : onOpenCardMods}
          onCardContextMenu={isSpectator ? undefined : onCardContextMenu}
          onDispatchAction={onDispatchAction}
        />
      );
    };

    const landsRow = (
      <div
        {...makeQuadTrayDrop('lands')}
        className={`rounded px-2 py-1.5 mtg-zone-tray space-y-1 transition-all ${
          dragOverZone === `${player.id}:lands` ? 'ring-2 ring-sky-400/80' : ''
        }`}
      >
        <div className="flex items-center justify-between text-[9px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          <span>Lands ({lands.length})</span>
          <span className="font-mono">
            <strong style={{ color: 'var(--status-buff)' }}>{untappedLands}</strong> open
          </span>
        </div>
        {lands.length === 0 ? (
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>No lands</div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {Array.from(basicStacks.values()).map((stack) => (
              <StackedLandTile
                key={`quad-land-${player.id}-${stack[0].card.name}`}
                instances={stack}
                canTapForManaIds={isControlledSeat ? canTapForManaIds : EMPTY_SET}
                autoTapPreviewIds={isControlledSeat ? autoTapPreviewIds : undefined}
                animationsEnabled={animationsEnabled}
                myPlayerId={myPlayerId}
                cardStyle={cardStyle}
                size="xs"
                readOnly={!isControlledSeat}
                isTargetable={!isSpectator && stack.some((s) => isCardTargetable(s))}
                onCardDragChange={isControlledSeat ? onCardDragChange : undefined}
                onInspectHover={onInspectHover}
                onInspectPin={onInspectPin}
                onTargetInstance={onTargetCard}
                onCardContextMenu={isSpectator ? undefined : onCardContextMenu}
                onDispatchAction={onDispatchAction}
              />
            ))}
            {nonBasicLands.map(renderPerm)}
          </div>
        )}
      </div>
    );

    const creaturesRow = (
      <div
        {...makeQuadTrayDrop('creatures')}
        className={`rounded px-2 py-1.5 mtg-zone-tray space-y-1 flex-1 transition-all ${
          dragOverZone === `${player.id}:creatures` ? 'ring-2 ring-sky-400/80' : ''
        }`}
      >
        <div className="flex items-center justify-between text-[9px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          <span>Creatures ({creatures.length})</span>
          <span className="font-mono" style={{ color: 'var(--status-buff)' }}>Pwr {boardPower}</span>
        </div>
        {creatures.length === 0 ? (
          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>No creatures</div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">{creatures.map(renderPerm)}</div>
        )}
      </div>
    );

    const isDraggingMyBoard = Boolean(isControlledSeat && activeDrag?.source === 'battlefield');
    const showArtifactsTray = artifacts.length > 0 || isDraggingMyBoard;
    const showEnchantmentsTray = enchantments.length + other.length > 0 || isDraggingMyBoard;
    const showSupportFlank = showArtifactsTray || showEnchantmentsTray;

    const supportFlank = showSupportFlank ? (
      <div className="w-full xl:w-[152px] shrink-0 flex flex-row xl:flex-col gap-1.5">
        {showArtifactsTray && (
          <div
            {...makeQuadTrayDrop('artifacts')}
            className={`flex-1 rounded px-2 py-1 mtg-zone-tray space-y-1 transition-all ${
              dragOverZone === `${player.id}:artifacts` ? 'ring-2 ring-amber-400/80' : ''
            }`}
          >
            <span className="text-[9px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              Artifacts ({artifacts.length})
            </span>
            {artifacts.length === 0 ? (
              <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>Drop here</span>
            ) : (
              <div className="flex flex-wrap gap-1.5 items-center">{artifacts.map(renderPerm)}</div>
            )}
          </div>
        )}
        {showEnchantmentsTray && (
          <div
            {...makeQuadTrayDrop('enchantments')}
            className={`flex-1 rounded px-2 py-1 mtg-zone-tray space-y-1 transition-all ${
              dragOverZone === `${player.id}:enchantments` ? 'ring-2 ring-amber-400/80' : ''
            }`}
          >
            <span className="text-[9px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-muted)' }}>
              Enchantments ({enchantments.length + other.length})
            </span>
            {enchantments.length + other.length === 0 ? (
              <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>Drop here</span>
            ) : (
              <div className="flex flex-wrap gap-1.5 items-center">
                {[...enchantments, ...other].map(renderPerm)}
              </div>
            )}
          </div>
        )}
      </div>
    ) : null;

    const seatHeader = (
      <div
        data-player-id={player.id}
        data-arrow-player={player.id}
        className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 px-2 sm:px-2.5 py-1 border-b cursor-pointer"
        style={{
          backgroundColor: isActive
            ? 'var(--mtg-active-seat-bg, rgba(59, 130, 246, 0.14))'
            : 'var(--mtg-seat-header-bg, rgba(17, 20, 27, 0.78))',
          borderColor: 'var(--border-subtle)',
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (targetable) onTargetPlayer(player.id);
          else if (isAttackTarget) onChangeDefaultAttackTarget({ defendingPlayerId: player.id });
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            {player.name} {isControlledSeat ? '(You)' : ''}
          </span>
          {player.isBot && <Bot className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />}
          {isDisconnected && (
            <span
              data-testid={`quad-disconnected-badge-${player.id}`}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0"
              style={{
                backgroundColor: 'rgba(251, 191, 36, 0.18)',
                color: 'var(--status-warning)',
                border: '1px solid rgba(251, 191, 36, 0.42)',
              }}
              title={`${player.name} left or disconnected from the room`}
            >
              <WifiOff className="w-2.5 h-2.5" />
              {player.eliminated ? 'Left / Disconnected' : 'Left'}
            </span>
          )}
          {targetable && (
            <span
              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase"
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
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
              style={{
                backgroundColor:
                  draftedOnSeatCount > 0 || isSelectedDefender
                    ? 'var(--status-damage)'
                    : 'rgba(255,255,255,0.08)',
                color:
                  draftedOnSeatCount > 0 || isSelectedDefender
                    ? '#120909'
                    : 'var(--text-primary)',
              }}
            >
              <Swords className="w-2.5 h-2.5" />
              {draftedOnSeatCount > 0
                ? `Attacking (${draftedOnSeatCount})`
                : isSelectedDefender
                  ? 'Attack Target'
                  : 'Click to Attack'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 text-[11px] font-mono">
          <span
            data-vfx-player={player.id}
            className="inline-flex items-center gap-0.5 font-bold"
            style={{ color: 'var(--text-primary)' }}
          >
            <Heart className="w-3 h-3" style={{ color: 'var(--status-damage)' }} />
            {player.life}
            {lifeDelta && animationsEnabled && (
              <span style={{ color: lifeDelta.delta > 0 ? 'var(--status-buff)' : 'var(--status-damage)' }}>
                {lifeDelta.delta > 0 ? `+${lifeDelta.delta}` : lifeDelta.delta}
              </span>
            )}
          </span>
          {player.poison > 0 && (
            <span className="text-[10px]" style={{ color: 'var(--status-buff)' }}>☠{player.poison}</span>
          )}
          <span className="inline-flex items-center gap-0.5 text-[10px]" style={{ color: 'var(--text-secondary)' }}>
            <Swords className="w-2.5 h-2.5" style={{ color: 'var(--status-buff)' }} />
            {boardPower}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenZoneViewer(player.id, 'graveyard');
            }}
            className="text-[10px] hover:underline cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
          >
            GY {gyCount}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenZoneViewer(player.id, 'exile');
            }}
            className="text-[10px] hover:underline cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            Ex {exileCount}
          </button>
          <span className="inline-flex items-center gap-1 text-[10px]" style={{ color: 'var(--text-muted)' }}>
            {!isMe && handCount > 0 && (
              <span className="inline-flex items-center -space-x-1" aria-hidden="true">
                {Array.from({ length: Math.min(3, handCount) }).map((_, i) => (
                  <span key={i} className="inline-block w-2 h-2.5 rounded-[1.5px] border mtg-card-back" />
                ))}
              </span>
            )}
            <span>H{handCount}/</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (quadLibLongPress.consumeLongPressClick()) return;
                onOpenZoneViewer(player.id, 'library');
              }}
              onContextMenu={(e) => onLibraryContextMenu?.(e, player.id)}
              {...quadLibLongPress.bind(player.id)}
              className="hover:underline cursor-pointer"
              title={`Inspect / Right-click to Peek ${player.name}'s Library`}
            >
              L{libCount}
            </button>
          </span>
          {!isMe && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInspectFullBoard(player.id);
              }}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
              style={{ backgroundColor: 'rgba(255,255,255,0.06)', color: 'var(--accent-hover)' }}
              aria-label={`Inspect Full Board for ${player.name}`}
              title={`Inspect ${player.name}'s full board`}
            >
              <Maximize2 className="w-2.5 h-2.5" />
            </button>
          )}
        </div>
      </div>
    );

    const seatPing = activePingsByPlayer?.[player.id] ?? null;

    return (
      <div
        key={player.id}
        className="relative min-h-[168px] sm:min-h-[196px] lg:min-h-0 flex flex-col"
      >
        {seatPing && <SeatPingBubble key={seatPing.id} ping={seatPing} align="center" />}
      <div
        className={`flex-1 flex flex-col rounded-[var(--radius-md)] border overflow-hidden min-h-0 ${
          player.eliminated ? 'opacity-55' : isDisconnected ? 'opacity-75' : ''
        } ${isAttackTarget || targetable ? 'cursor-pointer' : ''}`}
        style={{
          ...playmatStyle,
          borderColor: targeted
            ? 'var(--status-warning)'
            : targetable
              ? 'var(--accent-hover)'
              : draftedOnSeatCount > 0 || isSelectedDefender
                ? 'var(--status-damage)'
                : isDisconnected
                  ? 'rgba(251, 191, 36, 0.45)'
                  : isActive
                    ? 'var(--mtg-active-seat-border, rgba(59, 130, 246, 0.55))'
                    : 'var(--border-subtle)',
        }}
        data-quad-seat={player.id}
        onClick={(e) => {
          e.stopPropagation();
          if (targetable) onTargetPlayer(player.id);
          else if (isAttackTarget) onChangeDefaultAttackTarget({ defendingPlayerId: player.id });
        }}
        onDragOver={(e) => {
          if (isSpectator) return;
          const payload = activeDrag ?? getActiveCardDrag();
          if (isControlledSeat && payload && (payload.source === 'hand' || payload.source === 'command')) {
            e.preventDefault();
          } else if (isAttackTarget && onAssignAttackerTarget && payload && payload.source === 'battlefield') {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          setDragOverZone(null);
          if (isSpectator) return;
          const payload = decodeCardDrag(e);
          if (!payload) return;
          if (isAttackTarget && onAssignAttackerTarget && payload.source === 'battlefield') {
            e.preventDefault();
            e.stopPropagation();
            onAssignAttackerTarget(payload.instanceId, { defendingPlayerId: player.id });
            clearCardDrag();
            onCardDragChange?.(null);
            return;
          }
          if (isControlledSeat && (payload.source === 'hand' || payload.source === 'command')) {
            e.preventDefault();
            onDropCardToCast?.(payload);
            clearCardDrag();
            onCardDragChange?.(null);
          }
        }}
      >
        {player.eliminated && (
          <div
            className="flex items-center justify-between px-2.5 py-0.5 text-[10px] font-bold uppercase"
            style={{ backgroundColor: 'rgba(248, 113, 113, 0.18)', color: 'var(--status-damage)' }}
          >
            <span className="inline-flex items-center gap-1">
              <Skull className="w-3 h-3" /> Eliminated
            </span>
            <span>{formatEliminationReason(player.eliminatedReason)}</span>
          </div>
        )}
        {!player.eliminated && isDisconnected && (
          <div
            data-testid={`quad-disconnected-banner-${player.id}`}
            className="flex items-center justify-between px-2.5 py-0.5 text-[10px] font-bold uppercase"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.18)',
              color: 'var(--status-warning)',
              borderBottom: '1px solid rgba(251, 191, 36, 0.3)',
            }}
          >
            <span className="inline-flex items-center gap-1">
              <WifiOff className="w-3 h-3" /> Left / Disconnected
            </span>
            <span>Offline</span>
          </div>
        )}
        {seatHeader}

        {/* Known Opponent Hand & Revealed Top Library Bar (Quad View) */}
        {(quadKnownHandCards.length > 0 || quadKnownTopLib) && (
          <div
            data-testid={`quad-known-cards-${player.id}`}
            className="px-2 py-1 border-b flex items-center gap-1 flex-wrap text-[9px]"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.06)',
              borderColor: 'rgba(251, 191, 36, 0.2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <span
              className="inline-flex items-center gap-0.5 font-semibold uppercase shrink-0"
              style={{ color: 'var(--status-warning)' }}
            >
              <Eye className="w-2.5 h-2.5" aria-hidden="true" />
              Known
            </span>
            {quadKnownHandCards.map((card) => (
              <button
                key={card.instanceId}
                type="button"
                data-card-id={card.instanceId}
                onClick={(e) => {
                  e.stopPropagation();
                  onInspectPin(card.instanceId);
                }}
                onMouseEnter={() => onInspectHover(card.instanceId)}
                onMouseLeave={() => onInspectHover(null)}
                onContextMenu={(e) => onCardContextMenu?.(e, card)}
                className="rounded px-1.5 py-0.5 max-w-[120px] truncate font-medium cursor-pointer hover:brightness-115"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  border: '1px solid rgba(251, 191, 36, 0.35)',
                }}
                title={`${card.card.name} (Known in ${player.name}'s hand)`}
              >
                {card.card.name}
              </button>
            ))}
            {quadKnownTopLib && (
              <button
                type="button"
                data-card-id={quadKnownTopLib.instanceId}
                onClick={(e) => {
                  e.stopPropagation();
                  onInspectPin(quadKnownTopLib.instanceId);
                }}
                onMouseEnter={() => onInspectHover(quadKnownTopLib.instanceId)}
                onMouseLeave={() => onInspectHover(null)}
                onContextMenu={(e) => onCardContextMenu?.(e, quadKnownTopLib)}
                className="rounded px-1.5 py-0.5 max-w-[130px] truncate font-medium cursor-pointer hover:brightness-115"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.14)',
                  color: 'var(--accent-hover)',
                  border: '1px solid rgba(59, 130, 246, 0.35)',
                }}
                title={`Top of ${player.name}'s library: ${quadKnownTopLib.card.name}`}
              >
                Top: {quadKnownTopLib.card.name}
              </button>
            )}
          </div>
        )}

        {/* Command Zone + Commander Damage Matrix + Player Markers bar */}
        {(player.commanders.length > 0 ||
          relevantCmdDamage.length > 0 ||
          (gameState.markers?.monarchPlayerId ?? gameState.monarchPlayerId) === player.id ||
          gameState.markers?.initiativePlayerId === player.id ||
          Boolean(gameState.markers?.dungeonRoomByPlayer?.[player.id]) ||
          (gameState.markers?.ringLevelByPlayer?.[player.id] ?? 0) > 0 ||
          Boolean(gameState.markers?.citysBlessingByPlayer?.[player.id]) ||
          (player.emblems?.length ?? 0) > 0 ||
          Object.values(player.playerCounters ?? {}).some((v) => v !== 0)) && (
          <div className="px-2.5 py-1 flex items-center justify-between gap-1.5 flex-wrap border-b" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <div className="flex items-center gap-1 flex-wrap">
              {player.commanders.map((cmdId) => {
                const cmd = gameState.cards[cmdId];
                if (!cmd) return null;
                const inCmd = cmdZoneIds.includes(cmdId);
                const tax = player.commanderTax[cmdId] ?? 0;
                const canCastMyCmd = isControlledSeat && inCmd && castableSpellIds.has(cmdId);
                return (
                  <button
                    key={cmdId}
                    type="button"
                    data-card-id={cmdId}
                    draggable={isControlledSeat && inCmd}
                    onDragStart={(e) => {
                      if (!isControlledSeat) return;
                      if (e.shiftKey) {
                        e.preventDefault();
                        return;
                      }
                      if (!inCmd) return;
                      const payload: CardDragPayload = {
                        source: 'command',
                        instanceId: cmdId,
                        cardName: cmd.card.name,
                        isLand: false,
                      };
                      encodeCardDrag(e, payload);
                      onCardDragChange?.(payload);
                    }}
                    onDragEnd={() => {
                      clearCardDrag();
                      onCardDragChange?.(null);
                    }}
                    onClick={() => {
                      if (quadCmdLongPress.consumeLongPressClick()) return;
                      if (canCastMyCmd) {
                        onClickCastCommander(cmd);
                      } else {
                        onInspectPin(cmdId);
                      }
                    }}
                    onContextMenu={(e) => onCardContextMenu?.(e, cmd)}
                    {...quadCmdLongPress.bind(cmd)}
                    onMouseEnter={() => onInspectHover(cmdId)}
                    onMouseLeave={() => onInspectHover(null)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                    style={{
                      backgroundColor: canCastMyCmd ? 'var(--status-warning)' : 'rgba(255,255,255,0.06)',
                      color: canCastMyCmd ? '#0c0e12' : 'var(--text-primary)',
                    }}
                  >
                    <Crown className="w-2.5 h-2.5" style={{ color: canCastMyCmd ? '#0c0e12' : 'var(--status-warning)' }} />
                    <span className="truncate max-w-[120px] font-medium">{cmd.card.name}</span>
                    <span className="font-mono text-[9px]">{tax > 0 ? `+${tax}` : ''}</span>
                    {canCastMyCmd && <span className="font-bold uppercase text-[9px]">Cast</span>}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              <PlayerMarkersBar
                gameState={gameState}
                player={player}
                compact
                onInspectHover={onInspectHover}
                onInspectPin={onInspectPin}
              />
              {relevantCmdDamage.map((c) => {
                  const lethal = c.damage >= cmdThreshold;
                  const warn = c.damage >= Math.min(15, cmdThreshold - 6);
                  return (
                    <span
                      key={c.instanceId}
                      className="rounded px-1 py-0.5 font-mono text-[9px]"
                      style={{
                        backgroundColor: lethal
                          ? 'rgba(248, 113, 113, 0.22)'
                          : warn
                            ? 'rgba(251, 191, 36, 0.16)'
                            : 'rgba(11, 13, 17, 0.6)',
                        color: lethal
                          ? 'var(--status-damage)'
                          : warn
                            ? 'var(--status-warning)'
                            : 'var(--text-primary)',
                      }}
                      title={`${c.damage}/${cmdThreshold} commander damage from ${c.name}`}
                    >
                      {c.ownerName}:{c.damage}
                    </span>
                  );
                })}
              </div>
          </div>
        )}

        {/* Complete Simultaneous Board State: Dedicated Artifacts/Enchantments + Creatures + Lands */}
        <div className="flex-1 overflow-y-auto p-2 flex flex-col xl:flex-row gap-2">
          {supportFlank}
          <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
            {isTopRow ? (
              <>
                {landsRow}
                {creaturesRow}
              </>
            ) : (
              <>
                {creaturesRow}
                {landsRow}
              </>
            )}
          </div>
        </div>
      </div>
      </div>
    );
  };

  const topHasTwoCols = topSeats.length === 2;
  const bottomHasTwoCols = bottomSeats.length === 2;
  const putColHandleInBottom = bottomHasTwoCols && Boolean(onResizeColSplit);
  const putColHandleInTop = !bottomHasTwoCols && topHasTwoCols && Boolean(onResizeColSplit);

  const renderColSplitter = () => (
    <ResizeHandle
      orientation="vertical"
      variant="subtle-bar"
      label="Resize quad columns split"
      title="Drag left or right to resize left vs right Quad columns"
      value={colSplitPct}
      min={PANEL_SIZE_BOUNDS.quadColSplitPct.min}
      max={PANEL_SIZE_BOUNDS.quadColSplitPct.max}
      step={2}
      largeStep={5}
      unit="%"
      direction={1}
      pixelsToDelta={(deltaPx) => {
        const width = quadSectionRef.current?.getBoundingClientRect().width || 1000;
        return (deltaPx / width) * 100;
      }}
      onChange={(next) => onResizeColSplit?.(next)}
      onCommit={onCommitColSplit}
      onReset={() => onResetColSplit?.()}
      onDragStateChange={onResizeStateChange}
      className="w-full h-full"
    />
  );

  return (
    <section
      ref={quadSectionRef}
      aria-label="4-Player Full Quad Commander Table"
      className="flex-1 min-h-0 flex flex-col gap-1.5 sm:gap-2 p-1.5 sm:p-2.5 overflow-y-auto lg:overflow-hidden"
      data-layout-mode="quad"
      data-quad-row-split={rowSplitPct}
      data-quad-col-split={colSplitPct}
      style={
        {
          '--quad-top-fr': String(rowSplitPct),
          '--quad-bottom-fr': String(100 - rowSplitPct),
          '--quad-col-template': `${colSplitPct}fr ${100 - colSplitPct}fr`,
          '--quad-col-handle-template': `${colSplitPct}fr 10px ${100 - colSplitPct}fr`,
        } as React.CSSProperties
      }
    >
      {/* Top Quadrants (Lands on outer top edge, Creatures facing center clash hub) */}
      {topSeats.length > 0 && (
        <div
          data-testid="quad-top-row"
          className={`mtg-quad-top-row lg:min-h-0 grid gap-1.5 sm:gap-2.5 ${
            topSeats.length === 1
              ? 'grid-cols-1'
              : topSeats.length === 2
                ? putColHandleInTop
                  ? 'grid-cols-1 sm:grid-cols-2 mtg-quad-two-col-with-handle'
                  : 'grid-cols-1 sm:grid-cols-2 mtg-quad-two-col'
                : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
          }`}
        >
          {putColHandleInTop ? (
            <>
              {renderQuadrant(topSeats[0], true)}
              {renderColSplitter()}
              {renderQuadrant(topSeats[1], true)}
            </>
          ) : (
            topSeats.map((p) => renderQuadrant(p, true))
          )}
        </div>
      )}

      {/* Draggable Horizontal Row Split Handle between Top Quadrants & Bottom Quadrants (desktop lg+) */}
      {topSeats.length > 0 && bottomSeats.length > 0 && onResizeRowSplit && (
        <ResizeHandle
          orientation="horizontal"
          variant="subtle-bar"
          label="Resize quad rows split"
          title="Drag up or down to resize top vs bottom Quad rows"
          value={rowSplitPct}
          min={PANEL_SIZE_BOUNDS.quadRowSplitPct.min}
          max={PANEL_SIZE_BOUNDS.quadRowSplitPct.max}
          step={2}
          largeStep={5}
          unit="%"
          direction={1}
          pixelsToDelta={(deltaPx) => {
            const height = quadSectionRef.current?.getBoundingClientRect().height || 600;
            return (deltaPx / height) * 100;
          }}
          onChange={onResizeRowSplit}
          onCommit={onCommitRowSplit}
          onReset={() => onResetRowSplit?.()}
          onDragStateChange={onResizeStateChange}
          className="-my-1"
        />
      )}

      {/* Central Phase / Stack / Combat Clash Hub (Single canonical Pass button stays in TopControlBar) */}
      <div
        className="rounded-[var(--radius-md)] border px-2 sm:px-3 py-1 flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 shrink-0"
        style={{
          backgroundColor: 'var(--mtg-clash-hub-bg, rgba(17, 20, 27, 0.92))',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2.5 text-xs flex-wrap">
          <span className="font-mono font-bold" style={{ color: 'var(--text-primary)' }}>
            Turn {gameState.turnNumber} · {STEP_LABELS[gameState.step]}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
            <Layers className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
            Stack: <strong style={{ color: 'var(--text-primary)' }}>{gameState.stack.length}</strong>
            {topStack && <span>({topStack.cardName})</span>}
          </span>
          {pendingCast && (
            <span className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--accent-hover)' }}>
              <strong>Casting {pendingCast.cardName}</strong>
              <button
                type="button"
                onClick={onConfirmPendingCast}
                className="rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                Cast
              </button>
              <button
                type="button"
                onClick={onCancelPendingCast}
                className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                Cancel
              </button>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {isBeginningOfCombat && (
            <span className="text-[11px]" style={{ color: 'var(--status-warning)' }}>
              Beginning of Combat — cast tricks or click &ldquo;To Attackers&rdquo; (Space).
            </span>
          )}
          {isDeclareAttackers && (
            <>
              {livingOpponents.length > 0 && (
                <div className="inline-flex items-center gap-1 flex-wrap">
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Attack:
                  </span>
                  {livingOpponents.map((opp) => {
                    const target: DraftAttackTarget = { defendingPlayerId: opp.id };
                    const cnt = Object.values(draftAttackers).filter((t) =>
                      isSameAttackTarget(t, target),
                    ).length;
                    const isSelectedTarget = isSameAttackTarget(defaultAttackTarget, target);
                    return (
                      <button
                        key={opp.id}
                        type="button"
                        onClick={() => onChangeDefaultAttackTarget(target)}
                        className="rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
                        style={
                          isSelectedTarget
                            ? { backgroundColor: 'var(--status-damage)', color: '#120909' }
                            : {
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border-subtle)',
                              }
                        }
                      >
                        {opp.name} ({opp.life})
                        {cnt > 0 ? ` · ${cnt}⚔` : ''}
                      </button>
                    );
                  })}
                  {attackablePlaneswalkers.map(({ instance: pw, controllerName, loyalty }) => {
                    const target: DraftAttackTarget = {
                      defendingPlayerId: pw.controllerId,
                      defendingPlaneswalkerId: pw.instanceId,
                    };
                    const cnt = Object.values(draftAttackers).filter((t) =>
                      isSameAttackTarget(t, target),
                    ).length;
                    const isSelectedTarget = isSameAttackTarget(defaultAttackTarget, target);
                    return (
                      <button
                        key={pw.instanceId}
                        type="button"
                        onClick={() => onChangeDefaultAttackTarget(target)}
                        aria-label={`Attack Planeswalker ${pw.card.name}`}
                        title={`Attack ${controllerName}'s Planeswalker ${pw.card.name} (${loyalty} loyalty)`}
                        className="inline-flex items-center gap-0.5 rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
                        style={
                          isSelectedTarget
                            ? { backgroundColor: 'var(--status-warning)', color: '#120909' }
                            : {
                                backgroundColor: 'rgba(251, 191, 36, 0.14)',
                                color: 'var(--status-warning)',
                                border: '1px solid rgba(251, 191, 36, 0.45)',
                              }
                        }
                      >
                        <Sparkles className="w-2.5 h-2.5" />
                        ◆ {pw.card.name} ({loyalty})
                        {cnt > 0 ? ` · ${cnt}⚔` : ''}
                      </button>
                    );
                  })}
                </div>
              )}
              {canAttackIds.size > 0 && (
                <button
                  type="button"
                  onClick={onAttackAll}
                  className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--status-warning)' }}
                >
                  Attack All ({canAttackIds.size})
                  {defaultAttackTarget
                    ? ` → ${formatAttackTargetName(gameState, defaultAttackTarget)}`
                    : ''}
                </button>
              )}
              {draftAttackerEntries.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAttackers}
                  className="rounded px-2 py-0.5 text-[10px] cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={onConfirmAttackers}
                className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{
                  backgroundColor:
                    draftAttackerEntries.length > 0 ? 'var(--status-damage)' : 'var(--accent-primary)',
                  color: draftAttackerEntries.length > 0 ? '#120909' : '#fff',
                }}
              >
                <Check className="w-3 h-3" />
                {draftAttackerEntries.length > 0
                  ? `Confirm Attackers (${draftAttackerEntries.length})`
                  : 'No Attacks'}
              </button>
            </>
          )}
          {!isSpectator &&
            gameState.status === 'playing' &&
            gameState.step === 'declare_attackers' &&
            gameState.combat.attackers.length > 0 &&
            isMyTurn && (
              <span className="text-[11px] font-semibold" style={{ color: 'var(--status-damage)' }}>
                {gameState.combat.attackers.length} Attacker
                {gameState.combat.attackers.length === 1 ? '' : 's'} Declared — click &ldquo;To Blockers&rdquo;
              </span>
            )}
          {isDeclareBlockers && (
            <>
              <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                <Shield className="w-3 h-3" style={{ color: 'var(--accent-hover)' }} />
                {selectedBlockerId
                  ? `Blocking with ${gameState.cards[selectedBlockerId]?.card.name ?? 'creature'} — click a legal attacker`
                  : 'Click your blocker, then an incoming attacker'}
              </span>
              {draftBlockerEntries.length > 0 && (
                <button
                  type="button"
                  onClick={onClearBlockers}
                  className="rounded px-2 py-0.5 text-[10px] cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  Clear Blocks
                </button>
              )}
              <button
                type="button"
                onClick={onConfirmBlockers}
                className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                <Check className="w-3 h-3" />
                {draftBlockerEntries.length > 0
                  ? `Confirm Blockers (${draftBlockerEntries.length})`
                  : 'No Blocks'}
              </button>
            </>
          )}
          {isWaitingOtherBlockers && (
            <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--accent-hover)' }}>
              <Shield className="w-3 h-3" />
              {(() => {
                const prioPlayer = gameState.players[gameState.priorityPlayerIndex];
                if (prioPlayer && prioPlayer.id !== myPlayerId) {
                  return `Waiting on ${prioPlayer.name} to declare blockers`;
                }
                return `Blockers locked — click "${hasFirstStrikeDamageStep(gameState) ? 'To First Strike' : 'To Damage'}"`;
              })()}
            </span>
          )}
        </div>

        {/* Goad alert + split-attack target selector row in Quad layout */}
        {isDeclareAttackers && goadedAttackersInfo.length > 0 && (
          <div
            className="w-full flex items-center gap-1.5 flex-wrap pt-1 border-t text-[10px]"
            style={{ borderColor: 'rgba(251, 191, 36, 0.25)', color: 'var(--status-warning)' }}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <strong>Goaded:</strong>
            {goadedAttackersInfo.map((g) => (
              <span key={g.instanceId}>
                {g.name} must attack
                {g.goaderNames.length > 0 ? ` (other than ${g.goaderNames.join(', ')} if able)` : ''}.
              </span>
            ))}
          </div>
        )}
        {isDeclareAttackers &&
          draftAttackerEntries.length > 0 &&
          onAssignAttackerTarget &&
          (livingOpponents.length > 1 || attackablePlaneswalkers.length > 0) && (
            <div
              className="w-full flex items-center gap-1.5 flex-wrap pt-1 border-t"
              style={{ borderColor: 'rgba(248, 113, 113, 0.22)' }}
            >
              {draftAttackerEntries.map(([attackerId, target]) => {
                const card = gameState.cards[attackerId];
                if (!card) return null;
                return (
                  <div
                    key={attackerId}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
                    style={{ backgroundColor: 'var(--bg-surface)', border: '1px solid var(--border-subtle)' }}
                  >
                    <span style={{ color: 'var(--text-primary)' }}>{card.card.name}</span>
                    <span style={{ color: 'var(--text-muted)' }}>→</span>
                    <select
                      aria-label={`Attack target for ${card.card.name}`}
                      value={encodeAttackTargetKey(target)}
                      onChange={(e) =>
                        onAssignAttackerTarget(attackerId, decodeAttackTargetKey(e.target.value))
                      }
                      className="rounded px-1 py-0.5 text-[10px] outline-none"
                      style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                    >
                      {livingOpponents.map((opp) => (
                        <option
                          key={opp.id}
                          value={encodeAttackTargetKey({ defendingPlayerId: opp.id })}
                        >
                          {opp.name}
                        </option>
                      ))}
                      {attackablePlaneswalkers.map(({ instance: pw, controllerName, loyalty }) => (
                        <option
                          key={pw.instanceId}
                          value={encodeAttackTargetKey({
                            defendingPlayerId: pw.controllerId,
                            defendingPlaneswalkerId: pw.instanceId,
                          })}
                        >
                          ◆ {pw.card.name} ({controllerName}, {loyalty} loyal)
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}

        {/* Incoming attackers strip inside Quad Clash Hub during Declare Blockers */}
        {isDeclareBlockers && incomingAttackers.length > 0 && (
          <div
            className="w-full flex items-center gap-1.5 overflow-x-auto pt-1 border-t"
            style={{ borderColor: 'rgba(59, 130, 246, 0.25)' }}
          >
            {incomingAttackers.map((atk) => {
              const inst = gameState.cards[atk.attackerId];
              if (!inst) return null;
              const pt = getEffectivePowerToughness(gameState, inst.instanceId);
              const kws = getEffectiveKeywords(gameState, inst.instanceId);
              const hasMenace = kws.some((k) => k.toLowerCase() === 'menace');
              const assignedBlockers = draftBlockerEntries.filter(
                ([, targetAtkId]) => targetAtkId === atk.attackerId,
              );
              const blockReason = selectedBlockerId
                ? getBlockIneligibilityReason(gameState, selectedBlockerId, atk.attackerId)
                : null;
              const pwTarget = atk.defendingPlaneswalkerId
                ? gameState.cards[atk.defendingPlaneswalkerId]
                : undefined;

              return (
                <button
                  key={atk.attackerId}
                  type="button"
                  onClick={() => {
                    if (selectedBlockerId) {
                      if (!blockReason) {
                        onAssignBlockerToAttacker(selectedBlockerId, atk.attackerId);
                      }
                    } else {
                      onInspectPin(atk.attackerId);
                    }
                  }}
                  onDragOver={(e) => {
                    const payload = activeDrag ?? getActiveCardDrag();
                    if (
                      payload &&
                      payload.source === 'battlefield' &&
                      canBlockIds.has(payload.instanceId) &&
                      !getBlockIneligibilityReason(gameState, payload.instanceId, atk.attackerId)
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                  onDrop={(e) => {
                    const payload = decodeCardDrag(e);
                    if (
                      payload &&
                      payload.source === 'battlefield' &&
                      canBlockIds.has(payload.instanceId) &&
                      !getBlockIneligibilityReason(gameState, payload.instanceId, atk.attackerId)
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      onAssignBlockerToAttacker(payload.instanceId, atk.attackerId);
                      clearCardDrag();
                      onCardDragChange?.(null);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] shrink-0 cursor-pointer ${
                    blockReason ? 'opacity-60' : ''
                  }`}
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor:
                      selectedBlockerId && !blockReason
                        ? 'var(--status-warning)'
                        : 'rgba(248, 113, 113, 0.45)',
                  }}
                >
                  <strong style={{ color: 'var(--text-primary)' }}>{inst.card.name}</strong>
                  {pt && (
                    <span className="font-mono font-bold" style={{ color: 'var(--status-damage)' }}>
                      {pt.power}/{pt.toughness}
                    </span>
                  )}
                  <span style={{ color: pwTarget ? 'var(--status-warning)' : 'var(--text-muted)' }}>
                    → {pwTarget ? `◆ ${pwTarget.card.name}` : 'You'}
                  </span>
                  {blockReason && (
                    <span className="font-semibold" style={{ color: 'var(--status-damage)' }}>
                      ({blockReason})
                    </span>
                  )}
                  {hasMenace && assignedBlockers.length === 1 && (
                    <span className="font-semibold" style={{ color: 'var(--status-warning)' }}>
                      Menace (1/2)
                    </span>
                  )}
                  {assignedBlockers.map(([blockerId], idx) => (
                    <span
                      key={blockerId}
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        onAssignBlockerToAttacker(blockerId, '');
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          onAssignBlockerToAttacker(blockerId, '');
                        }
                      }}
                      className="rounded px-1 py-0.5 font-semibold"
                      style={{ backgroundColor: 'rgba(59, 130, 246, 0.22)', color: 'var(--accent-hover)' }}
                      title="Click to unassign blocker"
                    >
                      {assignedBlockers.length > 1 ? `#${idx + 1} ` : ''}
                      {gameState.cards[blockerId]?.card.name ?? 'Blocker'} ×
                    </span>
                  ))}
                </button>
              );
            })}
          </div>
        )}

        {/* Active Combat / Combat Damage Recap in Quad Clash Hub */}
        {((gameState.combat.active &&
          gameState.combat.attackers.length > 0 &&
          gameState.step !== 'declare_attackers' &&
          gameState.step !== 'declare_blockers') ||
          recentCombatDamage.length > 0) && (
          <div
            className="w-full flex items-center gap-1.5 flex-wrap pt-1 border-t text-[10px]"
            style={{ borderColor: 'rgba(248, 113, 113, 0.22)' }}
          >
            {gameState.combat.attackers.map((atk) => {
              const c = gameState.cards[atk.attackerId];
              const targetLabel = formatAttackTargetName(gameState, {
                defendingPlayerId: atk.defendingPlayerId,
                defendingPlaneswalkerId: atk.defendingPlaneswalkerId,
              });
              const blkNames = atk.blockerIds
                .map((id, idx) => {
                  const name = gameState.cards[id]?.card.name;
                  if (!name) return null;
                  return atk.blockerIds.length > 1 ? `#${idx + 1} ${name}` : name;
                })
                .filter(Boolean);
              return (
                <span
                  key={atk.attackerId}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  <strong>{c?.card.name ?? 'Attacker'}</strong>
                  <span style={{ color: 'var(--text-muted)' }}>→</span>
                  <span>{targetLabel}</span>
                  {blkNames.length > 0 && (
                    <span style={{ color: 'var(--accent-hover)' }}>[{blkNames.join(', ')}]</span>
                  )}
                </span>
              );
            })}
            {recentCombatDamage.map((summary, idx) => (
              <span
                key={`quad-dmg-${idx}-${summary}`}
                data-testid="combat-damage-recap-chip"
                className="rounded px-1.5 py-0.5 font-medium"
                style={{ backgroundColor: 'rgba(248, 113, 113, 0.16)', color: '#fecaca' }}
              >
                {summary}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Quadrants (Creatures facing center clash hub, Lands on bottom outer edge) */}
      <div
        data-testid="quad-bottom-row"
        className={`mtg-quad-bottom-row lg:min-h-0 grid gap-1.5 sm:gap-2.5 ${
          bottomSeats.length === 1
            ? 'grid-cols-1'
            : bottomSeats.length === 2
              ? putColHandleInBottom
                ? 'grid-cols-1 sm:grid-cols-2 mtg-quad-two-col-with-handle'
                : 'grid-cols-1 sm:grid-cols-2 mtg-quad-two-col'
              : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
        }`}
      >
        {putColHandleInBottom ? (
          <>
            {renderQuadrant(bottomSeats[0], false)}
            {renderColSplitter()}
            {renderQuadrant(bottomSeats[1], false)}
          </>
        ) : (
          bottomSeats.map((p) => renderQuadrant(p, false))
        )}
      </div>
    </section>
  );
}
