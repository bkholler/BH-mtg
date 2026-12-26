import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Crown,
  Eye,
  Flame,
  Folder,
  FolderPlus,
  Heart,
  Layers,
  Shield,
  Sparkles,
  Swords,
  X,
} from 'lucide-react';
import {
  getBlockIneligibilityReason,
  getCurrentLoyalty,
  getEffectiveKeywords,
  getEffectivePowerToughness,
  getGoadConstraints,
  getKnownTopLibraryCardForViewer,
  getPlayerBoardPower,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
} from '@/engine';
import type { CardVfxPulse } from '@/ui/vfx';
import type { CardInstance, GameAction, GameState, RoomTablePing, TargetRef } from '@/types';
import {
  BattlefieldCard,
  createTouchContextEvent,
  StackedLandTile,
  useItemTouchLongPress,
  useTouchLongPress,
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
  formatTargetRef,
  getCardArtUrl,
  getCardFullImageUrl,
  getCommanderPlaymatStyle,
  getDedicatedZoneCategory,
  getRecentCombatDamageSummary,
  isBasicLandType,
  isSameAttackTarget,
  ManaPips,
  STEP_LABELS,
  type DraftAttackTarget,
  type SpellTargetPromptSpec,
} from './helpers';
import { PlayerMarkersBar } from './PlayerMarkersBar';
import { DEFAULT_PANEL_SIZES, PANEL_SIZE_BOUNDS } from './panelLayout';
import { ResizeHandle } from './ResizeHandle';
import { SeatPingBubble } from './tablePings';

const EMPTY_ID_SET = new Set<string>();

export interface PendingCastDraft {
  instanceId: string;
  cardName: string;
  fromZone: 'hand' | 'command';
  targetSpec: SpellTargetPromptSpec | null;
  targets: TargetRef[];
  needsX: boolean;
  xValue: number;
}

export interface YourBattlefieldProps {
  gameState: GameState;
  myPlayerId: string;
  cardStyle: CardDisplayStyle;
  playmatTint: PlaymatTintMode;
  tableTheme?: TableTheme;
  vfxCardPulses: Record<string, CardVfxPulse>;
  playerLifeDeltas: Record<string, { delta: number; id: string }>;
  animationsEnabled: boolean;
  pinnedCardId: string | null;
  canTapForManaIds: Set<string>;
  autoTapPreviewIds?: Set<string>;
  activatablePermanentIds: Set<string>;
  castableSpellIds: Set<string>;
  canAttackIds: Set<string>;
  canBlockIds: Set<string>;
  hasPriority: boolean;
  /** Combat assignment draft state */
  draftAttackers: Record<string, DraftAttackTarget>;
  defaultAttackTarget: DraftAttackTarget | null;
  attackablePlaneswalkerIds?: Set<string>;
  onChangeDefaultAttackTarget: (target: DraftAttackTarget) => void;
  onToggleDraftAttacker: (attackerId: string) => void;
  onAssignAttackerTarget: (attackerId: string, target: DraftAttackTarget) => void;
  onAttackAll: () => void;
  onClearAttackers: () => void;
  onConfirmAttackers: () => void;
  draftBlockers: Record<string, string>;
  selectedBlockerId: string | null;
  onSelectBlocker: (blockerId: string | null) => void;
  onAssignBlockerToAttacker: (blockerId: string, attackerId: string) => void;
  onClearBlockers: () => void;
  onConfirmBlockers: () => void;
  /** Pre-cast targeting draft state */
  pendingCast: PendingCastDraft | null;
  onChangePendingCastX: (x: number) => void;
  onClearPendingCastTargets: () => void;
  onConfirmPendingCast: () => void;
  onCancelPendingCast: () => void;
  isCardTargetable: (instance: CardInstance) => boolean;
  isCardTargeted: (instanceId: string) => boolean;
  onTargetCard: (instance: CardInstance) => void;
  /** Right-flank Command Zone & Piles callbacks */
  onClickCastCommander: (instance: CardInstance) => void;
  onOpenZoneViewer: (playerId: string, zone: 'graveyard' | 'exile' | 'library') => void;
  /** Drag-and-drop cast & board reorganization */
  activeDrag?: CardDragPayload | null;
  onCardDragChange?: (payload: CardDragPayload | null) => void;
  onDropCardToCast?: (payload: CardDragPayload, targetRef?: TargetRef) => void;
  /** Inspection & dispatch */
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onOpenCardMods?: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onLibraryContextMenu?: (e: React.MouseEvent, targetPlayerId: string) => void;
  onDispatchAction: (action: GameAction) => void;
  /** Resizable desktop battlefield zone dimensions & callbacks (Focus layout, lg+). */
  leftFlankWidth?: number;
  rightFlankWidth?: number;
  landsHeight?: number;
  onResizeLeftFlank?: (width: number) => void;
  onCommitLeftFlank?: (width: number) => void;
  onResizeRightFlank?: (width: number) => void;
  onCommitRightFlank?: (width: number) => void;
  onResizeLandsHeight?: (height: number) => void;
  onCommitLandsHeight?: (height: number) => void;
  onResetFieldZone?: (zone: 'leftFlankWidth' | 'rightFlankWidth' | 'landsHeight') => void;
  onResizeStateChange?: (active: boolean) => void;
  /** Optional read-only spectator mode flag & active table ping speech bubble for this seat. */
  isSpectator?: boolean;
  activePing?: RoomTablePing | null;
}

export function YourBattlefield({
  gameState,
  myPlayerId,
  cardStyle,
  playmatTint,
  tableTheme = 'obsidian',
  vfxCardPulses,
  playerLifeDeltas,
  animationsEnabled,
  pinnedCardId,
  canTapForManaIds,
  autoTapPreviewIds,
  activatablePermanentIds,
  castableSpellIds,
  canAttackIds,
  canBlockIds,
  hasPriority,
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
  onChangePendingCastX,
  onClearPendingCastTargets,
  onConfirmPendingCast,
  onCancelPendingCast,
  isCardTargetable,
  isCardTargeted,
  onTargetCard,
  onClickCastCommander,
  onOpenZoneViewer,
  activeDrag,
  onCardDragChange,
  onDropCardToCast,
  onInspectHover,
  onInspectPin,
  onOpenCardMods,
  onCardContextMenu,
  onLibraryContextMenu,
  onDispatchAction,
  leftFlankWidth = DEFAULT_PANEL_SIZES.leftFlankWidth,
  rightFlankWidth = DEFAULT_PANEL_SIZES.rightFlankWidth,
  landsHeight = DEFAULT_PANEL_SIZES.landsHeight,
  onResizeLeftFlank,
  onCommitLeftFlank,
  onResizeRightFlank,
  onCommitRightFlank,
  onResizeLandsHeight,
  onCommitLandsHeight,
  onResetFieldZone,
  onResizeStateChange,
  isSpectator = false,
  activePing = null,
}: YourBattlefieldProps): React.JSX.Element {
  const [stackBasicLands, setStackBasicLands] = useState(true);
  const [collapsedZones, setCollapsedZones] = useState<Record<string, boolean>>({});
  const [dragOverTray, setDragOverTray] = useState<string | null>(null);
  const [dragOverField, setDragOverField] = useState(false);
  const [cardOrder, setCardOrder] = useState<string[]>([]);
  const leftFlankRef = useRef<HTMLDivElement | null>(null);
  const landsTrayRef = useRef<HTMLDivElement | null>(null);

  const cmdLongPress = useItemTouchLongPress<CardInstance>(
    onCardContextMenu
      ? (inst, { clientX, clientY }) => {
          onCardContextMenu(createTouchContextEvent(clientX, clientY), inst);
        }
      : undefined,
  );

  const libLongPress = useTouchLongPress(
    onLibraryContextMenu
      ? ({ clientX, clientY }) => {
          onLibraryContextMenu(createTouchContextEvent(clientX, clientY), myPlayerId);
        }
      : undefined,
  );

  const isDraggingToCast = Boolean(
    activeDrag && (activeDrag.source === 'hand' || activeDrag.source === 'command'),
  );
  const isDraggingBoardCard = Boolean(activeDrag && activeDrag.source === 'battlefield');

  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);
  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const isMyTurn = activePlayer?.id === myPlayerId;
  const livingOpponents = gameState.players.filter((p) => p.id !== myPlayerId && !p.eliminated);
  const myBoardPower = getPlayerBoardPower(gameState, myPlayerId);
  const myLifeDelta = playerLifeDeltas[myPlayerId];
  const playmatStyle = getCommanderPlaymatStyle(gameState, myPlayerId, playmatTint, tableTheme);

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

  const hasDeclaredAttackersWaitingBlockers =
    !isSpectator &&
    gameState.status === 'playing' &&
    gameState.step === 'declare_attackers' &&
    gameState.combat.attackers.length > 0 &&
    isMyTurn;

  const incomingAttackers = useMemo(
    () =>
      gameState.combat.active
        ? gameState.combat.attackers.filter((a) => a.defendingPlayerId === myPlayerId)
        : [],
    [gameState.combat.active, gameState.combat.attackers, myPlayerId],
  );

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

  const myPermanents = useMemo(
    () =>
      gameState.zones.battlefield
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c && c.controllerId === myPlayerId)),
    [gameState.zones.battlefield, gameState.cards, myPlayerId],
  );

  // Organize into Dedicated Tabletop Zone Geometry (honoring drag-and-drop zone overrides & custom order):
  // Frontline: Creatures | Backline: Lands | Left Flank: Artifacts + Enchantments + Other + Custom Groups
  const grouped = useMemo(() => {
    const orderIndex = new Map<string, number>();
    cardOrder.forEach((id, i) => orderIndex.set(id, i));
    const orderedPermanents = [...myPermanents].sort((a, b) => {
      const ia = orderIndex.get(a.instanceId);
      const ib = orderIndex.get(b.instanceId);
      if (ia !== undefined && ib !== undefined) return ia - ib;
      if (ia !== undefined) return -1;
      if (ib !== undefined) return 1;
      return 0;
    });

    const customGroups = new Map<string, CardInstance[]>();
    const creatures: CardInstance[] = [];
    const artifacts: CardInstance[] = [];
    const enchantments: CardInstance[] = [];
    const other: CardInstance[] = [];
    const lands: CardInstance[] = [];

    for (const inst of orderedPermanents) {
      const placement = resolveBoardPlacement(inst, gameState.turnNumber);
      if (placement.kind === 'custom') {
        const arr = customGroups.get(placement.groupName) ?? [];
        arr.push(inst);
        customGroups.set(placement.groupName, arr);
        continue;
      }
      if (placement.zone === 'creatures') creatures.push(inst);
      else if (placement.zone === 'lands') lands.push(inst);
      else if (placement.zone === 'artifacts') artifacts.push(inst);
      else if (placement.zone === 'enchantments') enchantments.push(inst);
      else other.push(inst);
    }

    const basicStacks = new Map<string, CardInstance[]>();
    const individualLands: CardInstance[] = [];

    if (stackBasicLands) {
      for (const land of lands) {
        const hasCounters = Object.values(land.counters).some((v) => v !== 0);
        if (isBasicLandType(land.card.typeLine) && !hasCounters && !land.attachedTo && !land.customGroup) {
          const list = basicStacks.get(land.card.name) ?? [];
          list.push(land);
          basicStacks.set(land.card.name, list);
        } else {
          individualLands.push(land);
        }
      }
    } else {
      individualLands.push(...lands);
    }

    return {
      customGroups: Array.from(customGroups.entries()),
      creatures,
      artifacts,
      enchantments,
      other,
      basicStacks: Array.from(basicStacks.values()),
      individualLands,
      totalLands: lands.length,
      untappedLands: lands.filter((l) => !l.tapped).length,
    };
  }, [myPermanents, stackBasicLands, cardOrder, gameState.turnNumber]);

  const toggleZone = (key: string) =>
    setCollapsedZones((prev) => ({ ...prev, [key]: !prev[key] }));

  const opposingCommanders = useMemo(() => {
    if (!myPlayer) return [];
    const result: Array<{ instanceId: string; name: string; ownerName: string; damage: number }> = [];
    for (const p of gameState.players) {
      if (p.id === myPlayerId) continue;
      for (const cmdId of p.commanders) {
        const card = gameState.cards[cmdId];
        if (card) {
          result.push({
            instanceId: cmdId,
            name: card.card.name,
            ownerName: p.name,
            damage: myPlayer.commanderDamageTaken[cmdId] ?? 0,
          });
        }
      }
    }
    return result;
  }, [gameState.players, gameState.cards, myPlayer, myPlayerId]);

  const handleOwnPermanentClick = (instance: CardInstance) => {
    if (isSpectator) {
      onInspectPin(instance.instanceId);
      return;
    }
    if (isCardTargetable(instance)) {
      onTargetCard(instance);
      return;
    }
    if (isDeclareAttackers && canAttackIds.has(instance.instanceId)) {
      onToggleDraftAttacker(instance.instanceId);
      return;
    }
    if (isDeclareBlockers && canBlockIds.has(instance.instanceId)) {
      if (selectedBlockerId === instance.instanceId) {
        onSelectBlocker(null);
      } else {
        onSelectBlocker(instance.instanceId);
      }
      return;
    }
    if (
      canTapForManaIds.has(instance.instanceId) &&
      getDedicatedZoneCategory(instance, gameState.turnNumber) === 'lands'
    ) {
      onDispatchAction({
        type: 'TAP_FOR_MANA',
        playerId: myPlayerId,
        instanceId: instance.instanceId,
      });
      return;
    }
    onInspectPin(instance.instanceId);
  };

  const handleDropOnCard = (payload: CardDragPayload, targetInst: CardInstance) => {
    if (isSpectator) return;
    if (payload.source === 'hand' || payload.source === 'command') {
      onDropCardToCast?.(payload, { type: 'card', instanceId: targetInst.instanceId });
      return;
    }
    if (payload.source === 'battlefield') {
      const draggedInst = gameState.cards[payload.instanceId];
      if (!draggedInst || draggedInst.controllerId !== myPlayerId) return;
      // Move dragged card into the target card's current visual tray AND reorder before target card!
      const targetPlacement = resolveBoardPlacement(targetInst, gameState.turnNumber);
      const nextGroup =
        targetPlacement.kind === 'custom'
          ? targetPlacement.groupName
          : computeCustomGroupForZoneDrop(draggedInst, targetPlacement.zone, gameState.turnNumber);
      if ((draggedInst.customGroup ?? null) !== nextGroup) {
        onDispatchAction({
          type: 'SET_CUSTOM_GROUP',
          playerId: myPlayerId,
          instanceId: draggedInst.instanceId,
          customGroup: nextGroup,
        });
      }
      setCardOrder((prev) => {
        const allIds = myPermanents.map((p) => p.instanceId);
        const merged = [...prev.filter((id) => allIds.includes(id)), ...allIds.filter((id) => !prev.includes(id))];
        const withoutDragged = merged.filter((id) => id !== draggedInst.instanceId);
        const targetIdx = withoutDragged.indexOf(targetInst.instanceId);
        if (targetIdx === -1) return [...withoutDragged, draggedInst.instanceId];
        withoutDragged.splice(targetIdx, 0, draggedInst.instanceId);
        return withoutDragged;
      });
    }
  };

  const makeTrayDropHandlers = (
    trayKey: string,
    target: { kind: 'zone'; zone: BoardZoneTarget } | { kind: 'custom'; groupName: string } | { kind: 'new_group' },
  ) =>
    isSpectator
      ? {}
      : {
    onDragOver: (e: React.DragEvent) => {
      const payload = activeDrag ?? getActiveCardDrag();
      if (!payload) return;
      e.preventDefault();
      if (payload.source === 'battlefield') {
        e.stopPropagation();
        setDragOverTray(trayKey);
      }
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setDragOverTray((prev) => (prev === trayKey ? null : prev));
      }
    },
    onDrop: (e: React.DragEvent) => {
      setDragOverTray(null);
      setDragOverField(false);
      const payload = decodeCardDrag(e);
      if (!payload) return;
      e.preventDefault();
      e.stopPropagation();

      if (payload.source === 'hand' || payload.source === 'command') {
        onDropCardToCast?.(payload);
        clearCardDrag();
        onCardDragChange?.(null);
        return;
      }

      if (payload.source === 'battlefield') {
        const inst = gameState.cards[payload.instanceId];
        if (!inst || inst.controllerId !== myPlayerId) return;
        let nextGroup: string | null = null;
        if (target.kind === 'zone') {
          nextGroup = computeCustomGroupForZoneDrop(inst, target.zone, gameState.turnNumber);
        } else if (target.kind === 'custom') {
          nextGroup = target.groupName;
        } else {
          const existingNames = new Set(grouped.customGroups.map(([name]) => name));
          let idx = 1;
          while (existingNames.has(`Group ${idx}`)) idx += 1;
          nextGroup = `Group ${idx}`;
        }
        onDispatchAction({
          type: 'SET_CUSTOM_GROUP',
          playerId: myPlayerId,
          instanceId: inst.instanceId,
          customGroup: nextGroup,
        });
        clearCardDrag();
        onCardDragChange?.(null);
      }
    },
  };

  const renderCard = (inst: CardInstance, cardSize: 'sm' | 'md' = 'md') => {
    const draftTarget = draftAttackers[inst.instanceId];
    const defenderName = draftTarget
      ? formatAttackTargetName(gameState, draftTarget)
      : undefined;
    const blockingAttackerId = draftBlockers[inst.instanceId];
    const blockingName = blockingAttackerId
      ? gameState.cards[blockingAttackerId]?.card.name
      : undefined;
    const isActiveAttacker = gameState.combat.attackers.some((a) => a.attackerId === inst.instanceId);
    const activeBlock = gameState.combat.blockers.find((b) => b.blockerId === inst.instanceId);
    const isActiveBlocker = Boolean(activeBlock);

    // 1-based damage-assignment order badge when 2+ blockers share the same attacker
    let blockOrderIndex: number | undefined;
    if (blockingAttackerId) {
      const siblingDraftIds = Object.entries(draftBlockers)
        .filter(([, atkId]) => atkId === blockingAttackerId)
        .map(([bId]) => bId);
      if (siblingDraftIds.length > 1) {
        const idx = siblingDraftIds.indexOf(inst.instanceId);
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

    return (
      <BattlefieldCard
        key={inst.instanceId}
        gameState={gameState}
        instance={inst}
        myPlayerId={myPlayerId}
        isOwnPermanent={!isSpectator}
        isSpectator={isSpectator}
        cardStyle={cardStyle}
        size={cardSize}
        vfxPulse={vfxCardPulses[inst.instanceId]}
        animationsEnabled={animationsEnabled}
        isSelected={pinnedCardId === inst.instanceId || selectedBlockerId === inst.instanceId}
        canTapForMana={!isSpectator && canTapForManaIds.has(inst.instanceId)}
        canActivate={!isSpectator && activatablePermanentIds.has(inst.instanceId)}
        canAttack={isDeclareAttackers && canAttackIds.has(inst.instanceId)}
        isDraftAttacker={Boolean(draftTarget)}
        draftDefenderName={defenderName}
        canBlock={isDeclareBlockers && canBlockIds.has(inst.instanceId)}
        isDraftBlocker={Boolean(blockingAttackerId)}
        draftBlockingName={blockingName}
        isActiveAttacker={isActiveAttacker}
        isActiveBlocker={isActiveBlocker}
        blockOrderIndex={blockOrderIndex}
        isTargetable={isCardTargetable(inst)}
        isTargeted={isCardTargeted(inst.instanceId)}
        isAutoTapPreview={!isSpectator && Boolean(autoTapPreviewIds?.has(inst.instanceId))}
        draggableCard={!isSpectator}
        onCardDragChange={isSpectator ? undefined : onCardDragChange}
        onDropOnCard={isSpectator ? undefined : handleDropOnCard}
        onInspectHover={onInspectHover}
        onInspectPin={onInspectPin}
        onPrimaryAction={isSpectator ? (c) => onInspectPin(c.instanceId) : handleOwnPermanentClick}
        onOpenCardMods={isSpectator ? undefined : onOpenCardMods}
        onCardContextMenu={isSpectator ? undefined : onCardContextMenu}
        onDispatchAction={onDispatchAction}
      />
    );
  };

  const cmdThreshold = gameState.settings.commanderDamageThreshold;
  const draftAttackerEntries = Object.entries(draftAttackers);
  const draftBlockerEntries = Object.entries(draftBlockers);
  const draftTotalPower = draftAttackerEntries.reduce((sum, [atkId]) => {
    const pt = getEffectivePowerToughness(gameState, atkId);
    return sum + Math.max(0, pt?.power ?? 0);
  }, 0);
  const hasIncompleteMenaceDraft = useMemo(() => {
    if (!isDeclareBlockers) return false;
    return incomingAttackers.some((atk) => {
      const kws = getEffectiveKeywords(gameState, atk.attackerId);
      if (!kws.some((k) => k.toLowerCase() === 'menace')) return false;
      const count = draftBlockerEntries.filter(([, targetAtkId]) => targetAtkId === atk.attackerId).length;
      return count === 1;
    });
  }, [draftBlockerEntries, gameState, incomingAttackers, isDeclareBlockers]);

  // Right-flank zone piles
  const cmdZoneIds = gameState.zones.command[myPlayerId] ?? [];
  const libraryCount = gameState.zones.libraries[myPlayerId]?.length ?? 0;
  const knownOwnTopLib = getKnownTopLibraryCardForViewer(gameState, myPlayerId, myPlayerId);
  const graveyardIds = gameState.zones.graveyards[myPlayerId] ?? [];
  const topGraveyardCard =
    graveyardIds.length > 0 ? gameState.cards[graveyardIds[graveyardIds.length - 1]] : undefined;
  const myExileCount = gameState.zones.exile.filter(
    (id) => gameState.cards[id]?.ownerId === myPlayerId,
  ).length;

  return (
    <section
      aria-label="Your Battlefield"
      className={`relative flex-1 min-h-0 flex flex-col overflow-hidden transition-shadow ${
        dragOverField && isDraggingToCast ? 'ring-2 ring-inset ring-emerald-400/75' : ''
      }`}
      style={playmatStyle}
      data-playmat-tint={playmatTint}
      onDragOver={(e) => {
        const payload = activeDrag ?? getActiveCardDrag();
        if (payload && (payload.source === 'hand' || payload.source === 'command')) {
          e.preventDefault();
          setDragOverField(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOverField(false);
        }
      }}
      onDrop={(e) => {
        setDragOverField(false);
        setDragOverTray(null);
        const payload = decodeCardDrag(e);
        if (!payload) return;
        if (payload.source === 'hand' || payload.source === 'command') {
          e.preventDefault();
          onDropCardToCast?.(payload);
          clearCardDrag();
          onCardDragChange?.(null);
        }
      }}
    >
      {/* Visual Drop-to-Cast Banner while dragging from Hand or Command Zone */}
      {isDraggingToCast && activeDrag && (
        <div
          className="pointer-events-none absolute top-11 left-1/2 -translate-x-1/2 z-30 rounded-full px-4 py-1 text-xs font-semibold shadow-xl border"
          style={{
            backgroundColor: dragOverField ? 'rgba(6, 78, 59, 0.94)' : 'rgba(17, 24, 39, 0.92)',
            borderColor: dragOverField ? 'rgba(52, 211, 153, 0.85)' : 'rgba(96, 165, 250, 0.6)',
            color: dragOverField ? '#d1fae5' : '#dbeafe',
          }}
        >
          Drop on Battlefield to {activeDrag.isLand ? 'Play Land' : 'Cast'}: {activeDrag.cardName}
        </div>
      )}
      {/* Your Seat HUD Bar */}
      {myPlayer && (
        <div
          data-player-id={myPlayerId}
          data-arrow-player={myPlayerId}
          className="relative flex flex-wrap items-center justify-between gap-1.5 md:gap-2 px-2 py-1 md:px-3 md:py-1.5 border-b shrink-0"
          style={{
            backgroundColor: 'var(--mtg-seat-header-bg, rgba(17, 20, 27, 0.72))',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {activePing && <SeatPingBubble key={activePing.id} ping={activePing} align="left" />}
          <div className="flex items-center gap-1.5 sm:gap-2.5 md:gap-3 flex-wrap">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                {myPlayer.name}
              </span>
              <span className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                {isSpectator ? '(Focused Seat)' : '(You)'}
              </span>
            </div>

            <div
              data-vfx-player={myPlayerId}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-sm font-bold"
              style={{
                backgroundColor: 'rgba(11, 13, 17, 0.7)',
                color:
                  myPlayer.life <= 10
                    ? 'var(--status-damage)'
                    : myPlayer.life <= 20
                      ? 'var(--status-warning)'
                      : 'var(--text-primary)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
              }}
              title="Your Life Total"
            >
              <Heart className="w-3.5 h-3.5" style={{ color: 'var(--status-damage)' }} />
              {myPlayer.life}
              {myLifeDelta && animationsEnabled && (
                <span
                  key={myLifeDelta.id}
                  className="text-[10px] ml-0.5"
                  style={{ color: myLifeDelta.delta > 0 ? 'var(--status-buff)' : 'var(--status-damage)' }}
                >
                  {myLifeDelta.delta > 0 ? `+${myLifeDelta.delta}` : myLifeDelta.delta}
                </span>
              )}
            </div>

            {myPlayer.poison > 0 && (
              <span
                className="rounded px-2 py-0.5 font-mono text-xs font-bold"
                style={{
                  backgroundColor: 'rgba(248, 113, 113, 0.16)',
                  color: 'var(--status-damage)',
                }}
              >
                ☠ Poison {myPlayer.poison}/{gameState.settings.poisonThreshold}
              </span>
            )}

            <span
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-xs"
              style={{
                backgroundColor: 'rgba(11, 13, 17, 0.65)',
                color: 'var(--text-secondary)',
                border: '1px solid rgba(255, 255, 255, 0.06)',
              }}
            >
              <Swords className="w-3 h-3" style={{ color: 'var(--status-buff)' }} />
              Board Power <strong style={{ color: 'var(--text-primary)' }}>{myBoardPower}</strong>
            </span>

            <span className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              Land Drops: <strong style={{ color: 'var(--text-secondary)' }}>{myPlayer.landPlaysRemaining}</strong>
            </span>

            {knownOwnTopLib && (
              <button
                type="button"
                data-card-id={knownOwnTopLib.instanceId}
                data-testid={`own-known-top-lib-${knownOwnTopLib.instanceId}`}
                onClick={() => onInspectPin(knownOwnTopLib.instanceId)}
                onMouseEnter={() => onInspectHover(knownOwnTopLib.instanceId)}
                onMouseLeave={() => onInspectHover(null)}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer hover:brightness-115 max-w-[180px]"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.16)',
                  color: 'var(--accent-hover)',
                  border: '1px solid rgba(59, 130, 246, 0.42)',
                }}
                title={`Revealed top card of your library: ${knownOwnTopLib.card.name}`}
              >
                <Eye className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span className="truncate">Top: {knownOwnTopLib.card.name}</span>
              </button>
            )}

            <PlayerMarkersBar
              gameState={gameState}
              player={myPlayer}
              onInspectHover={onInspectHover}
              onInspectPin={onInspectPin}
            />

            {opposingCommanders.some((c) => c.damage > 0) && (
              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-[10px] uppercase" style={{ color: 'var(--text-muted)' }}>
                  Cmd Dmg:
                </span>
                {opposingCommanders
                  .filter((c) => c.damage > 0)
                  .map((c) => {
                    const lethal = c.damage >= cmdThreshold;
                    const warning = c.damage >= Math.min(15, cmdThreshold - 6);
                    return (
                      <span
                        key={c.instanceId}
                        className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                        style={{
                          backgroundColor: lethal
                            ? 'rgba(248, 113, 113, 0.22)'
                            : warning
                              ? 'rgba(251, 191, 36, 0.18)'
                              : 'rgba(11, 13, 17, 0.6)',
                          color: lethal
                            ? 'var(--status-damage)'
                            : warning
                              ? 'var(--status-warning)'
                              : 'var(--text-primary)',
                        }}
                        title={`${c.damage}/${cmdThreshold} combat damage from ${c.name}`}
                      >
                        {c.ownerName}: {c.damage}
                      </span>
                    );
                  })}
              </div>
            )}
          </div>

          <label
            className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer select-none"
            style={{ color: 'var(--text-secondary)' }}
          >
            <input
              type="checkbox"
              checked={stackBasicLands}
              onChange={(e) => setStackBasicLands(e.target.checked)}
              className="accent-[var(--accent-primary)]"
            />
            Stack Basics
          </label>
        </div>
      )}

      {/* Contextual Pre-Cast Spell Targeting / X-Value Banner */}
      {pendingCast && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b shrink-0"
          style={{
            backgroundColor: 'rgba(59, 130, 246, 0.14)',
            borderColor: 'var(--accent-primary)',
          }}
        >
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <Crosshair className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
            <strong style={{ color: 'var(--text-primary)' }}>Casting {pendingCast.cardName}</strong>
            {pendingCast.targetSpec && (
              <span style={{ color: 'var(--text-secondary)' }}>
                — Click {pendingCast.targetSpec.label.toLowerCase()} on the table
                {pendingCast.targetSpec.allowStack ? ' (or on the Stack)' : ''}
              </span>
            )}
            {pendingCast.targets.length > 0 && (
              <span
                className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                style={{ backgroundColor: 'rgba(251, 191, 36, 0.2)', color: 'var(--status-warning)' }}
              >
                Target: {pendingCast.targets.map((t) => formatTargetRef(gameState, t)).join(', ')}
              </span>
            )}
            {pendingCast.needsX && (
              <label className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--text-primary)' }}>
                <span>X =</span>
                <input
                  type="number"
                  min={0}
                  max={40}
                  value={pendingCast.xValue}
                  onChange={(e) => onChangePendingCastX(Math.max(0, Number(e.target.value) || 0))}
                  className="w-14 rounded px-1.5 py-0.5 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
              </label>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {pendingCast.targets.length > 0 && (
              <button
                type="button"
                onClick={onClearPendingCastTargets}
                className="rounded px-2 py-1 text-[11px] cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                Clear Target
              </button>
            )}
            <button
              type="button"
              onClick={onConfirmPendingCast}
              className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
            >
              <Check className="w-3.5 h-3.5" />
              {pendingCast.targetSpec && pendingCast.targets.length === 0
                ? 'Cast (Prompt Target)'
                : 'Confirm Cast'}
            </button>
            <button
              type="button"
              onClick={onCancelPendingCast}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] cursor-pointer"
              style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
            >
              <X className="w-3.5 h-3.5" />
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Contextual Combat Banner: Beginning of Combat */}
      {isBeginningOfCombat && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b shrink-0 text-xs"
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.1)',
            borderColor: 'rgba(251, 191, 36, 0.35)',
          }}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <Swords className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
            <strong style={{ color: 'var(--text-primary)' }}>Beginning of Combat</strong>
            <span style={{ color: 'var(--text-secondary)' }}>
              — Cast instant-speed combat tricks or click &ldquo;To Attackers&rdquo; (Space) to choose attackers.
            </span>
          </div>
        </div>
      )}

      {/* Contextual Combat Banner: Declare Attackers */}
      {isDeclareAttackers && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b shrink-0"
          style={{
            backgroundColor: 'rgba(248, 113, 113, 0.12)',
            borderColor: 'rgba(248, 113, 113, 0.4)',
          }}
        >
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <Swords className="w-4 h-4 shrink-0" style={{ color: 'var(--status-damage)' }} />
            <strong style={{ color: 'var(--text-primary)' }}>Declare Attackers</strong>
            <span style={{ color: 'var(--text-secondary)' }}>
              ({canAttackIds.size} eligible) — Click creatures to attack or drag them onto an opponent / Planeswalker.
            </span>
            {draftAttackerEntries.length > 0 && (
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[11px] font-bold"
                style={{
                  backgroundColor: 'rgba(248, 113, 113, 0.22)',
                  color: 'var(--status-damage)',
                }}
              >
                {draftAttackerEntries.length}⚔ · {draftTotalPower} Pwr
              </span>
            )}

            {livingOpponents.length > 0 && (
              <div className="inline-flex items-center gap-1 flex-wrap">
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Attack target:
                </span>
                {livingOpponents.map((opp) => {
                  const target: DraftAttackTarget = { defendingPlayerId: opp.id };
                  const assignedCount = draftAttackerEntries.filter(([, t]) =>
                    isSameAttackTarget(t, target),
                  ).length;
                  const isSelectedTarget = isSameAttackTarget(defaultAttackTarget, target);
                  return (
                    <button
                      key={opp.id}
                      type="button"
                      onClick={() => onChangeDefaultAttackTarget(target)}
                      className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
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
                      {assignedCount > 0 ? ` · ${assignedCount}⚔` : ''}
                    </button>
                  );
                })}
                {attackablePlaneswalkers.map(({ instance: pw, controllerName, loyalty }) => {
                  const target: DraftAttackTarget = {
                    defendingPlayerId: pw.controllerId,
                    defendingPlaneswalkerId: pw.instanceId,
                  };
                  const assignedCount = draftAttackerEntries.filter(([, t]) =>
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
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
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
                      <Sparkles className="w-3 h-3" />
                      ◆ {pw.card.name} ({loyalty})
                      {assignedCount > 0 ? ` · ${assignedCount}⚔` : ''}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {canAttackIds.size > 0 && (
              <button
                type="button"
                onClick={onAttackAll}
                className="rounded px-2 py-1 text-[11px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--status-warning)',
                  border: '1px solid rgba(251, 191, 36, 0.4)',
                }}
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
                className="rounded px-2 py-1 text-[11px] cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={onConfirmAttackers}
              className="inline-flex items-center gap-1 rounded px-3 py-1 text-[11px] font-semibold cursor-pointer"
              style={{
                backgroundColor:
                  draftAttackerEntries.length > 0 ? 'var(--status-damage)' : 'var(--accent-primary)',
                color: draftAttackerEntries.length > 0 ? '#120909' : '#fff',
              }}
            >
              <Check className="w-3.5 h-3.5" />
              {draftAttackerEntries.length > 0
                ? `Confirm Attackers (${draftAttackerEntries.length})`
                : 'No Attacks'}
            </button>
          </div>

          {goadedAttackersInfo.length > 0 && (
            <div
              className="w-full flex items-center gap-1.5 flex-wrap pt-1 border-t text-[11px]"
              style={{ borderColor: 'rgba(251, 191, 36, 0.28)', color: 'var(--status-warning)' }}
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <strong>Goaded:</strong>
              {goadedAttackersInfo.map((g) => (
                <span key={g.instanceId}>
                  {g.name} must attack
                  {g.goaderNames.length > 0 ? ` (other than ${g.goaderNames.join(', ')} if able)` : ''}.
                </span>
              ))}
            </div>
          )}

          {draftAttackerEntries.length > 0 &&
            (livingOpponents.length > 1 || attackablePlaneswalkers.length > 0) && (
              <div
                className="w-full flex items-center gap-2 flex-wrap pt-1 border-t"
                style={{ borderColor: 'rgba(248, 113, 113, 0.25)' }}
              >
                {draftAttackerEntries.map(([attackerId, target]) => {
                  const card = gameState.cards[attackerId];
                  if (!card) return null;
                  return (
                    <div
                      key={attackerId}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <span style={{ color: 'var(--text-primary)' }}>{card.card.name}</span>
                      <span style={{ color: 'var(--text-muted)' }}>→</span>
                      <select
                        aria-label={`Attack target for ${card.card.name}`}
                        value={encodeAttackTargetKey(target)}
                        onChange={(e) =>
                          onAssignAttackerTarget(attackerId, decodeAttackTargetKey(e.target.value))
                        }
                        className="rounded px-1 py-0.5 text-[11px] outline-none"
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
        </div>
      )}

      {/* Post-Declaration Combat Status Banner (Attackers locked in, passing priority to Blockers) */}
      {hasDeclaredAttackersWaitingBlockers && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b shrink-0 text-xs"
          style={{
            backgroundColor: 'rgba(248, 113, 113, 0.1)',
            borderColor: 'rgba(248, 113, 113, 0.32)',
          }}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <Swords className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-damage)' }} />
            <strong style={{ color: 'var(--text-primary)' }}>
              {gameState.combat.attackers.length} Attacker{gameState.combat.attackers.length === 1 ? '' : 's'} Declared
            </strong>
            <span style={{ color: 'var(--text-secondary)' }}>
              — Cast instant-speed responses or click &ldquo;To Blockers&rdquo; (Space) to continue combat.
            </span>
            {gameState.combat.attackers.map((atk) => {
              const c = gameState.cards[atk.attackerId];
              return (
                <span
                  key={atk.attackerId}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)' }}
                >
                  <strong>{c?.card.name ?? 'Attacker'}</strong>
                  <span style={{ color: 'var(--text-muted)' }}>→</span>
                  <span>
                    {formatAttackTargetName(gameState, {
                      defendingPlayerId: atk.defendingPlayerId,
                      defendingPlaneswalkerId: atk.defendingPlaneswalkerId,
                    })}
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Contextual Combat Banner: Declare Blockers */}
      {isDeclareBlockers && (
        <div
          className="flex flex-col gap-2 px-3 py-2 border-b shrink-0"
          style={{
            backgroundColor: 'rgba(59, 130, 246, 0.12)',
            borderColor: 'var(--accent-primary)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap text-xs">
              <Shield className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
              <strong style={{ color: 'var(--text-primary)' }}>Declare Blockers</strong>
              <span style={{ color: 'var(--text-secondary)' }}>
                {selectedBlockerId
                  ? `Selected ${gameState.cards[selectedBlockerId]?.card.name ?? 'blocker'} — click a legal incoming attacker below (or on the board) to block.`
                  : 'Click one of your highlighted creatures below, then click an incoming attacker (or drag a blocker onto one).'}
              </span>
              {hasIncompleteMenaceDraft && (
                <span
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.2)',
                    color: 'var(--status-warning)',
                  }}
                >
                  <AlertTriangle className="w-3 h-3" />
                  Menace requires 2+ blockers
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {draftBlockerEntries.length > 0 && (
                <button
                  type="button"
                  onClick={onClearBlockers}
                  className="rounded px-2 py-1 text-[11px] cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  Clear Blocks
                </button>
              )}
              <button
                type="button"
                onClick={onConfirmBlockers}
                className="inline-flex items-center gap-1 rounded px-3 py-1 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                <Check className="w-3.5 h-3.5" />
                {draftBlockerEntries.length > 0
                  ? `Confirm Blockers (${draftBlockerEntries.length})`
                  : 'No Blocks'}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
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
              const canAssignSelected = Boolean(selectedBlockerId && !blockReason);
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
                  onMouseEnter={() => onInspectHover(atk.attackerId)}
                  onMouseLeave={() => onInspectHover(null)}
                  className={`flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left shrink-0 cursor-pointer ${
                    blockReason ? 'opacity-60' : ''
                  }`}
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: canAssignSelected
                      ? 'var(--status-warning)'
                      : blockReason
                        ? 'var(--border-subtle)'
                        : 'rgba(248, 113, 113, 0.5)',
                  }}
                  title={blockReason ? `Cannot block: ${blockReason}` : undefined}
                >
                  <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {inst.card.name}
                      </span>
                      {inst.isCommander && (
                        <span className="text-[9px] font-bold uppercase" style={{ color: 'var(--status-warning)' }}>
                          ★ CMD
                        </span>
                      )}
                      {pt && (
                        <span className="font-mono text-xs font-bold" style={{ color: 'var(--status-damage)' }}>
                          {pt.power}/{pt.toughness}
                        </span>
                      )}
                      <span
                        className="rounded px-1 py-0.5 text-[9px] font-semibold"
                        style={{
                          backgroundColor: pwTarget
                            ? 'rgba(251, 191, 36, 0.16)'
                            : 'rgba(248, 113, 113, 0.14)',
                          color: pwTarget ? 'var(--status-warning)' : 'var(--text-secondary)',
                        }}
                      >
                        → {pwTarget ? `◆ ${pwTarget.card.name}` : 'You'}
                      </span>
                    </div>
                    {kws.length > 0 && (
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {kws.join(', ')}
                      </div>
                    )}
                    {blockReason && (
                      <div className="text-[10px] font-semibold mt-0.5" style={{ color: 'var(--status-damage)' }}>
                        Can&apos;t block: {blockReason}
                      </div>
                    )}
                    {canAssignSelected && (
                      <div className="text-[10px] font-semibold mt-0.5" style={{ color: 'var(--status-warning)' }}>
                        Click to assign block
                      </div>
                    )}
                    {hasMenace && assignedBlockers.length === 1 && (
                      <div className="text-[10px] font-semibold mt-0.5" style={{ color: 'var(--status-warning)' }}>
                        Menace: needs 1 more blocker (1/2)
                      </div>
                    )}
                    {assignedBlockers.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap mt-1">
                        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Blocked by:
                        </span>
                        {assignedBlockers.map(([blockerId], idx) => {
                          const bName = gameState.cards[blockerId]?.card.name ?? 'Blocker';
                          return (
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
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium"
                              style={{
                                backgroundColor: 'rgba(59, 130, 246, 0.2)',
                                color: 'var(--accent-hover)',
                              }}
                              title="Click to unassign blocker"
                            >
                              {assignedBlockers.length > 1 ? `#${idx + 1} ` : ''}
                              {bName} ×
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Waiting for defending players / Blockers locked summary */}
      {isWaitingOtherBlockers && (
        <div
          className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b shrink-0 text-[11px]"
          style={{
            backgroundColor: 'rgba(59, 130, 246, 0.1)',
            borderColor: 'rgba(59, 130, 246, 0.32)',
          }}
        >
          <Shield className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
          <strong style={{ color: 'var(--text-primary)' }}>Declare Blockers</strong>
          <span style={{ color: 'var(--text-secondary)' }}>
            {(() => {
              const prioPlayer = gameState.players[gameState.priorityPlayerIndex];
              if (prioPlayer && prioPlayer.id !== myPlayerId) {
                return `— Waiting on ${prioPlayer.name} to declare blockers or pass.`;
              }
              const nextStepLabel = hasFirstStrikeDamageStep(gameState)
                ? 'To First Strike'
                : 'To Damage';
              return `— Blockers set. Cast instant-speed responses or click "${nextStepLabel}" (Space).`;
            })()}
          </span>
        </div>
      )}

      {/* Active Combat / Damage Substep Summary + Damage Feedback Recap */}
      {((gameState.combat.active &&
        gameState.combat.attackers.length > 0 &&
        gameState.step !== 'declare_attackers' &&
        gameState.step !== 'declare_blockers') ||
        recentCombatDamage.length > 0) && (
        <div
          className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b shrink-0 text-[11px]"
          style={{
            backgroundColor: 'rgba(248, 113, 113, 0.08)',
            borderColor: 'rgba(248, 113, 113, 0.28)',
          }}
        >
          <span
            className="inline-flex items-center gap-1 font-semibold uppercase text-[10px]"
            style={{ color: 'var(--status-damage)' }}
          >
            <Swords className="w-3.5 h-3.5" />
            {STEP_LABELS[gameState.step]}
          </span>
          {gameState.combat.attackers.map((atk) => {
            const attackerCard = gameState.cards[atk.attackerId];
            const targetLabel = formatAttackTargetName(gameState, {
              defendingPlayerId: atk.defendingPlayerId,
              defendingPlaneswalkerId: atk.defendingPlaneswalkerId,
            });
            const blockerLabels = atk.blockerIds
              .map((bId, idx) => {
                const name = gameState.cards[bId]?.card.name;
                if (!name) return null;
                return atk.blockerIds.length > 1 ? `#${idx + 1} ${name}` : name;
              })
              .filter(Boolean);
            const pt = attackerCard
              ? getEffectivePowerToughness(gameState, attackerCard.instanceId)
              : null;
            return (
              <span
                key={atk.attackerId}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  color: 'var(--text-primary)',
                }}
              >
                <strong>{attackerCard?.card.name ?? 'Attacker'}</strong>
                {pt && (
                  <span className="font-mono text-[10px]" style={{ color: 'var(--status-damage)' }}>
                    ({pt.power}/{pt.toughness})
                  </span>
                )}
                <span style={{ color: 'var(--text-muted)' }}>→</span>
                <span>{targetLabel}</span>
                {blockerLabels.length > 0 && (
                  <span style={{ color: 'var(--accent-hover)' }}>
                    [Blocked: {blockerLabels.join(', ')}]
                  </span>
                )}
              </span>
            );
          })}
          {recentCombatDamage.map((summary, idx) => (
            <span
              key={`dmg-${idx}-${summary}`}
              data-testid="combat-damage-recap-chip"
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium"
              style={{
                backgroundColor: 'rgba(248, 113, 113, 0.16)',
                color: '#fecaca',
                border: '1px solid rgba(248, 113, 113, 0.35)',
              }}
            >
              {summary}
            </span>
          ))}
        </div>
      )}

      {/* =================================================================
          DEFAULT TABLETOP ZONE GEOMETRY
          Left Flank: Artifacts + Enchantments (+ Planeswalkers + Custom Groups)
          Center Arena: Creatures (Frontline ABOVE) + Lands (Backline BELOW)
          Right Flank: Command Zone + Stacked Library Pile + Graveyard & Exile
         ================================================================= */}
      <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-x-auto p-1.5 md:p-2">
        <div className="min-h-full flex flex-col lg:flex-row gap-1.5 md:gap-2">
          {/* LEFT FLANK: Compact drop-rails when empty, smoothly expanding when populated or dragging (placed below Creatures/Lands on <lg so frontline is immediately visible!) */}
          <div
            ref={leftFlankRef}
            data-testid="bf-left-flank"
            data-custom-width={leftFlankWidth > 0 ? 'true' : 'false'}
            style={
              leftFlankWidth > 0
                ? ({ '--bf-left-w': `${leftFlankWidth}px` } as React.CSSProperties)
                : undefined
            }
            className={`order-2 lg:order-1 mtg-bf-left-flank ${
              leftFlankWidth > 0
                ? ''
                : grouped.artifacts.length === 0 &&
                    grouped.enchantments.length === 0 &&
                    grouped.customGroups.length === 0 &&
                    grouped.other.length === 0 &&
                    !isDraggingBoardCard
                  ? 'lg:w-[138px] xl:w-[148px]'
                  : 'lg:w-[192px] xl:w-[212px]'
            } shrink-0 grid grid-cols-2 lg:flex lg:flex-col gap-1.5 transition-colors`}
          >
            {/* Custom Groups (when player tags or drops permanents into custom groups) */}
            {grouped.customGroups.map(([groupName, cards]) => {
              const key = `custom:${groupName}`;
              const collapsed = Boolean(collapsedZones[key]);
              const isOver = dragOverTray === key;
              return (
                <div
                  key={key}
                  {...makeTrayDropHandlers(key, { kind: 'custom', groupName })}
                  data-drop-tray={key}
                  className={`col-span-2 lg:col-span-1 rounded-[var(--radius-md)] p-2 space-y-2 border transition-all ${
                    isOver ? 'ring-2 ring-amber-400/80' : ''
                  }`}
                  style={{
                    backgroundColor: isOver
                      ? 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.16))'
                      : 'var(--mtg-tray-bg, rgba(16, 19, 25, 0.56))',
                    borderColor: isOver
                      ? 'var(--accent-hover)'
                      : 'var(--mtg-accent-border, rgba(59, 130, 246, 0.28))',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => toggleZone(key)}
                    className="flex items-center justify-between w-full text-left cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--accent-hover)' }}>
                      {collapsed ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      <Folder className="w-3 h-3" />
                      {groupName} ({cards.length})
                    </span>
                  </button>
                  {!collapsed && (
                    <div className="flex flex-wrap gap-2 items-center">
                      {cards.map((c) => renderCard(c, 'sm'))}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Drop target to spin up a new Custom Group while dragging any battlefield permanent */}
            {isDraggingBoardCard && (
              <div
                {...makeTrayDropHandlers('new_group', { kind: 'new_group' })}
                data-drop-tray="new_group"
                className={`col-span-2 lg:col-span-1 rounded-[var(--radius-md)] p-2 border border-dashed text-center text-[10px] font-semibold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                  dragOverTray === 'new_group' ? 'ring-2 ring-sky-400 bg-sky-500/20 text-sky-200' : 'text-sky-300/80 bg-sky-500/5 border-sky-400/40'
                }`}
              >
                <FolderPlus className="w-3.5 h-3.5" />
                Drop for New Group
              </div>
            )}

            {/* Dedicated Artifacts Tray */}
            <div
              {...makeTrayDropHandlers('artifacts', { kind: 'zone', zone: 'artifacts' })}
              data-drop-tray="artifacts"
              className={`rounded-[var(--radius-md)] p-1.5 mtg-zone-tray space-y-1 transition-all ${
                dragOverTray === 'artifacts' ? 'ring-2 ring-sky-400/80 bg-sky-500/15' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => toggleZone('artifacts')}
                className="flex items-center justify-between w-full text-left cursor-pointer"
              >
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                  {collapsedZones.artifacts ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  Artifacts ({grouped.artifacts.length})
                </span>
              </button>
              {!collapsedZones.artifacts &&
                (grouped.artifacts.length === 0 ? (
                  <div className="py-1 text-[10px] text-center" style={{ color: 'var(--text-muted)' }}>
                    {isDraggingBoardCard ? 'Drop card here' : 'No artifacts'}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 items-center">
                    {grouped.artifacts.map((c) => renderCard(c, 'sm'))}
                  </div>
                ))}
            </div>

            {/* Dedicated Enchantments Tray */}
            <div
              {...makeTrayDropHandlers('enchantments', { kind: 'zone', zone: 'enchantments' })}
              data-drop-tray="enchantments"
              className={`rounded-[var(--radius-md)] p-1.5 mtg-zone-tray space-y-1 transition-all ${
                dragOverTray === 'enchantments' ? 'ring-2 ring-sky-400/80 bg-sky-500/15' : ''
              }`}
            >
              <button
                type="button"
                onClick={() => toggleZone('enchantments')}
                className="flex items-center justify-between w-full text-left cursor-pointer"
              >
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                  {collapsedZones.enchantments ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  Enchantments ({grouped.enchantments.length})
                </span>
              </button>
              {!collapsedZones.enchantments &&
                (grouped.enchantments.length === 0 ? (
                  <div className="py-1 text-[10px] text-center" style={{ color: 'var(--text-muted)' }}>
                    {isDraggingBoardCard ? 'Drop card here' : 'No enchantments'}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 items-center">
                    {grouped.enchantments.map((c) => renderCard(c, 'sm'))}
                  </div>
                ))}
            </div>

            {/* Planeswalkers & Other Permanents */}
            {(grouped.other.length > 0 || isDraggingBoardCard) && (
              <div
                {...makeTrayDropHandlers('other', { kind: 'zone', zone: 'other' })}
                data-drop-tray="other"
                className={`col-span-2 lg:col-span-1 rounded-[var(--radius-md)] p-2 mtg-zone-tray space-y-1.5 transition-all ${
                  dragOverTray === 'other' ? 'ring-2 ring-sky-400/80 bg-sky-500/15' : ''
                }`}
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider block" style={{ color: 'var(--text-secondary)' }}>
                  Planeswalkers &amp; Other ({grouped.other.length})
                </span>
                {grouped.other.length === 0 ? (
                  <div className="py-1 text-[10px] text-center" style={{ color: 'var(--text-muted)' }}>
                    Drop card here
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2 items-center">
                    {grouped.other.map((c) => renderCard(c, 'sm'))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Draggable Left Flank <-> Center Arena Vertical Splitter (desktop lg+) */}
          {onResizeLeftFlank && (
            <ResizeHandle
              orientation="vertical"
              variant="subtle-bar"
              label="Resize artifacts and enchantments width"
              title="Drag left or right to resize Artifacts & Enchantments column"
              value={leftFlankWidth}
              min={PANEL_SIZE_BOUNDS.leftFlankWidth.min}
              max={PANEL_SIZE_BOUNDS.leftFlankWidth.max}
              direction={1}
              getStartValue={() => {
                if (leftFlankWidth > 0) return leftFlankWidth;
                const measured = leftFlankRef.current?.getBoundingClientRect().width ?? 0;
                if (measured > 0) return Math.round(measured);
                const hasLeftContent =
                  grouped.artifacts.length > 0 ||
                  grouped.enchantments.length > 0 ||
                  grouped.customGroups.length > 0 ||
                  grouped.other.length > 0 ||
                  isDraggingBoardCard;
                return hasLeftContent ? 212 : 148;
              }}
              onChange={onResizeLeftFlank}
              onCommit={onCommitLeftFlank}
              onReset={() => onResetFieldZone?.('leftFlankWidth')}
              onDragStateChange={onResizeStateChange}
              className="lg:order-2"
            />
          )}

          {/* CENTER ARENA: Creatures Frontline (ABOVE) + Lands Backline (BELOW) — top priority on mobile/tablet! */}
          <div className="order-1 lg:order-3 flex-1 min-w-0 lg:min-w-[260px] flex flex-col justify-between gap-1.5 md:gap-2">
            {/* CREATURES FRONTLINE */}
            <div
              {...makeTrayDropHandlers('creatures', { kind: 'zone', zone: 'creatures' })}
              data-drop-tray="creatures"
              className={`rounded-[var(--radius-md)] p-1.5 md:p-2 mtg-zone-tray flex-1 flex flex-col gap-1.5 transition-all ${
                dragOverTray === 'creatures' ? 'ring-2 ring-sky-400/80 bg-sky-500/15' : ''
              }`}
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => toggleZone('creatures')}
                  className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {collapsedZones.creatures ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  <span>Creatures ({grouped.creatures.length})</span>
                </button>
                <span
                  className="rounded px-1.5 py-0.5 font-mono text-[10px]"
                  style={{ backgroundColor: 'var(--mtg-hud-chip-bg, rgba(11, 13, 17, 0.65))', color: 'var(--status-buff)' }}
                >
                  Total Power: {myBoardPower}
                </span>
              </div>

              {!collapsedZones.creatures &&
                (grouped.creatures.length === 0 ? (
                  <div
                    className="flex-1 min-h-[72px] flex flex-col items-center justify-center text-center rounded border border-dashed px-3 py-2"
                    style={{ borderColor: 'rgba(255,255,255,0.06)', color: 'var(--text-muted)' }}
                  >
                    <Layers className="w-4 h-4 mb-0.5 opacity-40" />
                    <span className="text-[11px]">
                      {isDraggingBoardCard ? 'Drop permanent into Creatures' : 'Creatures frontline — drag or click cards from hand to cast'}
                    </span>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 md:gap-2.5 items-center py-0.5">
                    {grouped.creatures.map((c) => renderCard(c, 'md'))}
                  </div>
                ))}
            </div>

            {/* Draggable Creatures <-> Lands Horizontal Splitter (desktop lg+; hidden while Lands is collapsed) */}
            {onResizeLandsHeight && !collapsedZones.lands && (
              <ResizeHandle
                orientation="horizontal"
                variant="subtle-bar"
                label="Resize lands height"
                title="Drag up or down to resize Lands vs Creatures split"
                value={landsHeight}
                min={PANEL_SIZE_BOUNDS.landsHeight.min}
                max={PANEL_SIZE_BOUNDS.landsHeight.max}
                direction={-1}
                getStartValue={() => {
                  if (landsHeight > 0) return landsHeight;
                  const measured = landsTrayRef.current?.getBoundingClientRect().height ?? 0;
                  return measured > 0 ? Math.round(measured) : 124;
                }}
                onChange={onResizeLandsHeight}
                onCommit={onCommitLandsHeight}
                onReset={() => onResetFieldZone?.('landsHeight')}
                onDragStateChange={onResizeStateChange}
              />
            )}

            {/* LANDS BACKLINE (BELOW CREATURES) */}
            <div
              ref={landsTrayRef}
              {...makeTrayDropHandlers('lands', { kind: 'zone', zone: 'lands' })}
              data-drop-tray="lands"
              data-testid="bf-lands-tray"
              data-custom-height={landsHeight > 0 && !collapsedZones.lands ? 'true' : 'false'}
              style={
                landsHeight > 0 && !collapsedZones.lands
                  ? ({ '--bf-lands-h': `${landsHeight}px` } as React.CSSProperties)
                  : undefined
              }
              className={`rounded-[var(--radius-md)] p-1.5 md:p-2 mtg-zone-tray mtg-bf-lands-tray flex flex-col gap-1.5 transition-colors ${
                dragOverTray === 'lands' ? 'ring-2 ring-sky-400/80 bg-sky-500/15' : ''
              }`}
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => toggleZone('lands')}
                  className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {collapsedZones.lands ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  <span>Lands ({grouped.totalLands})</span>
                </button>
                <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                  <strong style={{ color: 'var(--status-buff)' }}>{grouped.untappedLands}</strong> open
                </span>
              </div>

              {!collapsedZones.lands &&
                (grouped.totalLands === 0 ? (
                  <div className="py-1.5 text-center text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {isDraggingBoardCard ? 'Drop permanent into Lands' : 'Drag or click lands from your hand below to play'}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 md:gap-2 items-center py-0.5">
                    {grouped.basicStacks.map((stack) => (
                      <StackedLandTile
                        key={stack[0].card.name}
                        instances={stack}
                        canTapForManaIds={isSpectator ? EMPTY_ID_SET : canTapForManaIds}
                        autoTapPreviewIds={isSpectator ? undefined : autoTapPreviewIds}
                        animationsEnabled={animationsEnabled}
                        myPlayerId={myPlayerId}
                        cardStyle={cardStyle}
                        size="sm"
                        readOnly={isSpectator}
                        isTargetable={!isSpectator && stack.some((s) => isCardTargetable(s))}
                        onCardDragChange={isSpectator ? undefined : onCardDragChange}
                        onInspectHover={onInspectHover}
                        onInspectPin={onInspectPin}
                        onTargetInstance={onTargetCard}
                        onCardContextMenu={isSpectator ? undefined : onCardContextMenu}
                        onDispatchAction={onDispatchAction}
                      />
                    ))}
                    {grouped.individualLands.map((c) => renderCard(c, 'sm'))}
                  </div>
                ))}
            </div>
          </div>

          {/* Draggable Center Arena <-> Right Flank Vertical Splitter (desktop lg+) */}
          {onResizeRightFlank && (
            <ResizeHandle
              orientation="vertical"
              variant="subtle-bar"
              label="Resize command zone and piles width"
              title="Drag left or right to resize Command Zone & Piles column"
              value={rightFlankWidth}
              min={PANEL_SIZE_BOUNDS.rightFlankWidth.min}
              max={PANEL_SIZE_BOUNDS.rightFlankWidth.max}
              direction={-1}
              onChange={onResizeRightFlank}
              onCommit={onCommitRightFlank}
              onReset={() => onResetFieldZone?.('rightFlankWidth')}
              onDragStateChange={onResizeStateChange}
              className="lg:order-4"
            />
          )}

          {/* RIGHT FLANK: Command Zone + Physical Stacked Library Pile + Graveyard & Exile (hidden on <md where Hand Dock shows compact zones for 100% battlefield width!) */}
          <div
            data-testid="bf-right-flank"
            style={{ '--bf-right-w': `${rightFlankWidth}px` } as React.CSSProperties}
            className="hidden md:flex order-3 lg:order-5 mtg-bf-right-flank shrink-0 flex-row lg:flex-col gap-1.5 items-start lg:items-stretch"
          >
            {/* Command Zone */}
            <div className="rounded-[var(--radius-md)] p-1.5 mtg-zone-tray space-y-1 flex-1 lg:flex-none">
              <div className="flex items-center justify-between gap-1">
                <span
                  className="inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--status-warning)' }}
                >
                  <Crown className="w-3 h-3" />
                  Command
                </span>
                {(myPlayer?.commanders ?? []).length === 1 && (
                  <span
                    className="rounded px-1 py-0.2 font-mono text-[9px] font-semibold"
                    style={{
                      backgroundColor: 'var(--mtg-hud-chip-bg, rgba(11, 13, 17, 0.65))',
                      color:
                        (myPlayer?.commanderTax[myPlayer.commanders[0]] ?? 0) > 0
                          ? 'var(--status-warning)'
                          : 'var(--text-muted)',
                    }}
                    title="Commander Tax"
                  >
                    +{myPlayer?.commanderTax[myPlayer.commanders[0]] ?? 0}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap lg:flex-col gap-1.5 items-center">
                {(myPlayer?.commanders ?? []).length === 0 ? (
                  <div className="py-2 text-[10px] text-center" style={{ color: 'var(--text-muted)' }}>
                    No Commander
                  </div>
                ) : (
                  (myPlayer?.commanders ?? []).map((cmdId) => {
                    const inst = gameState.cards[cmdId];
                    if (!inst) return null;
                    const inCmdZone = cmdZoneIds.includes(cmdId);
                    const tax = myPlayer?.commanderTax[cmdId] ?? 0;
                    const canCast = !isSpectator && inCmdZone && castableSpellIds.has(cmdId);
                    const fullImg = getCardFullImageUrl(inst.card);
                    const artCrop = getCardArtUrl(inst.card);

                    return (
                      <div
                        key={cmdId}
                        data-card-id={cmdId}
                        draggable={!isSpectator && inCmdZone}
                        onDragStart={(e) => {
                          if (isSpectator) return;
                          if (e.shiftKey) {
                            e.preventDefault();
                            return;
                          }
                          if (!inCmdZone) return;
                          const payload: CardDragPayload = {
                            source: 'command',
                            instanceId: cmdId,
                            cardName: inst.card.name,
                            isLand: false,
                          };
                          encodeCardDrag(e, payload);
                          onCardDragChange?.(payload);
                        }}
                        onDragEnd={() => {
                          clearCardDrag();
                          onCardDragChange?.(null);
                        }}
                        className={`w-[88px] mtg-bf-cmd-card rounded-[6px] border overflow-hidden flex flex-col transition-all ${
                          !isSpectator && inCmdZone
                            ? 'cursor-grab active:cursor-grabbing'
                            : inCmdZone
                              ? ''
                              : 'opacity-60'
                        }`}
                        style={{
                          backgroundColor: 'var(--mtg-card-bg, #141821)',
                          borderColor: canCast
                            ? 'rgba(251, 191, 36, 0.75)'
                            : 'var(--border-subtle)',
                        }}
                        onMouseEnter={() => onInspectHover(cmdId)}
                        onMouseLeave={() => onInspectHover(null)}
                        onContextMenu={(e) => onCardContextMenu?.(e, inst)}
                        {...cmdLongPress.bind(inst)}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (cmdLongPress.consumeLongPressClick()) return;
                            if (canCast) {
                              onClickCastCommander(inst);
                            } else {
                              onInspectPin(cmdId);
                            }
                          }}
                          className="relative w-full text-left cursor-pointer focus:outline-none"
                        >
                          {cardStyle === 'full' && fullImg ? (
                            <div className="aspect-[5/7] w-full overflow-hidden">
                              <img src={fullImg} alt={inst.card.name} draggable={false} className="w-full h-full object-cover" />
                            </div>
                          ) : (
                            <div>
                              <div className="h-[46px] w-full overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
                                {artCrop ? (
                                  <img src={artCrop} alt={inst.card.name} draggable={false} className="w-full h-full object-cover" />
                                ) : (
                                  <div className="w-full h-full flex items-center justify-center text-[9px] px-1 text-center" style={{ color: 'var(--text-muted)' }}>
                                    {inst.card.name}
                                  </div>
                                )}
                              </div>
                              <div className="px-1 py-1 space-y-0.5">
                                <div className="text-[9px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                                  {inst.card.name}
                                </div>
                                <div className="flex items-center justify-between gap-1 text-[9px] font-mono" style={{ color: 'var(--text-muted)' }}>
                                  <span>MV {inst.card.cmc}</span>
                                  {tax > 0 && <span style={{ color: 'var(--status-warning)' }}>+{tax}</span>}
                                </div>
                              </div>
                            </div>
                          )}

                          {(myPlayer?.commanders ?? []).length > 1 && tax > 0 && (
                            <span
                              className="absolute bottom-0.5 right-0.5 rounded px-1 py-0.5 font-mono text-[8px] font-bold shadow"
                              style={{
                                backgroundColor: 'rgba(11, 13, 17, 0.9)',
                                color: 'var(--status-warning)',
                              }}
                              title={`Commander tax: +${tax} generic`}
                            >
                              +{tax}
                            </span>
                          )}
                          {!inCmdZone && (
                            <span
                              className="absolute bottom-0.5 inset-x-0.5 rounded py-0.5 text-center text-[8px] font-semibold uppercase"
                              style={{ backgroundColor: 'rgba(11,13,17,0.88)', color: 'var(--status-buff)' }}
                            >
                              In {inst.zone}
                            </span>
                          )}
                        </button>

                        {canCast && (
                          <div className="flex w-full">
                            <button
                              type="button"
                              onClick={() => onClickCastCommander(inst)}
                              className="flex-1 py-0.5 text-[9px] font-bold uppercase tracking-wide cursor-pointer"
                              style={{ backgroundColor: 'var(--status-warning)', color: '#0c0e12' }}
                            >
                              Cast {tax > 0 ? `(+${tax})` : ''}
                            </button>
                            {gameState.settings.rulesMode === 'full_manual' && (
                              <button
                                type="button"
                                onClick={() =>
                                  onDispatchAction({
                                    type: 'MANUAL_MOVE_CARD',
                                    playerId: myPlayerId,
                                    instanceId: inst.instanceId,
                                    toZone: 'battlefield',
                                    toOwnerId: myPlayerId,
                                  })
                                }
                                className="px-1.5 py-0.5 text-[9px] font-bold uppercase cursor-pointer"
                                style={{ backgroundColor: 'rgba(6, 78, 59, 0.94)', color: '#d1fae5' }}
                                title="Put Commander straight onto Battlefield"
                              >
                                Field
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Physical Stacked Library Pile (styled with active CSS Card Sleeve) */}
            <button
              type="button"
              onClick={() => {
                if (libLongPress.consumeLongPressClick()) return;
                onOpenZoneViewer(myPlayerId, 'library');
              }}
              onContextMenu={(e) => onLibraryContextMenu?.(e, myPlayerId)}
              {...libLongPress.handlers}
              className="w-[96px] lg:w-full rounded-[7px] border px-2 py-1.5 flex items-center justify-between gap-1.5 mtg-library-pile mtg-card-back cursor-pointer transition-transform hover:-translate-y-0.5"
              title="Inspect or search Library (Tabletop Assist)"
            >
              <div className="flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
                <span className="text-[10px] uppercase tracking-wider font-medium" style={{ color: 'var(--text-primary)' }}>
                  Library
                </span>
              </div>
              <span className="font-mono text-sm font-bold leading-none px-1 rounded" style={{ backgroundColor: 'rgba(11, 13, 17, 0.65)', color: 'var(--text-primary)' }}>
                {libraryCount}
              </span>
            </button>

            {/* Graveyard & Exile Piles */}
            <div className="grid grid-cols-2 gap-1.5 w-[136px] lg:w-full">
              <button
                type="button"
                onClick={() => onOpenZoneViewer(myPlayerId, 'graveyard')}
                onMouseEnter={() =>
                  topGraveyardCard ? onInspectHover(topGraveyardCard.instanceId) : undefined
                }
                onMouseLeave={() => onInspectHover(null)}
                className="relative rounded-[7px] border px-1.5 py-1.5 flex flex-col items-center justify-center gap-0.5 overflow-hidden cursor-pointer hover:border-white/25 transition-colors"
                style={{
                  backgroundColor: 'var(--mtg-graveyard-bg, #131720)',
                  borderColor: 'var(--border-subtle)',
                }}
                title="Open Graveyard"
              >
                {topGraveyardCard && getCardArtUrl(topGraveyardCard.card) && (
                  <img
                    src={getCardArtUrl(topGraveyardCard.card)}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover opacity-20"
                  />
                )}
                <Archive className="relative w-3 h-3" style={{ color: 'var(--text-secondary)' }} />
                <span className="relative font-mono text-xs font-bold leading-none" style={{ color: 'var(--text-primary)' }}>
                  {graveyardIds.length}
                </span>
                <span className="relative text-[8px] uppercase" style={{ color: 'var(--text-muted)' }}>
                  Graveyard
                </span>
              </button>

              <button
                type="button"
                onClick={() => onOpenZoneViewer(myPlayerId, 'exile')}
                className="rounded-[7px] border px-1.5 py-1.5 flex flex-col items-center justify-center gap-0.5 cursor-pointer hover:border-amber-400/50 transition-colors mtg-exile-portal"
                title="Open Exile"
              >
                <Flame className="w-3 h-3" style={{ color: 'var(--status-warning)' }} />
                <span className="font-mono text-xs font-bold leading-none" style={{ color: 'var(--text-primary)' }}>
                  {myExileCount}
                </span>
                <span className="text-[8px] uppercase" style={{ color: 'var(--text-muted)' }}>
                  Exile
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
