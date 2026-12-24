import React, { useMemo, useState } from 'react';
import {
  Archive,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Crosshair,
  Crown,
  Flame,
  Folder,
  FolderPlus,
  Heart,
  Layers,
  Shield,
  Swords,
  X,
} from 'lucide-react';
import { getEffectiveKeywords, getEffectivePowerToughness, getPlayerBoardPower } from '@/engine';
import type { CardVfxPulse } from '@/ui/vfx';
import type { CardInstance, GameAction, GameState, TargetRef } from '@/types';
import { BattlefieldCard, StackedLandTile } from './BattlefieldCard';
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
  formatTargetRef,
  getCardArtUrl,
  getCardFullImageUrl,
  getCommanderPlaymatStyle,
  getDedicatedZoneCategory,
  isBasicLandType,
  ManaPips,
  type SpellTargetPromptSpec,
} from './helpers';
import { PlayerMarkersBar } from './PlayerMarkersBar';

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
  activatablePermanentIds: Set<string>;
  castableSpellIds: Set<string>;
  canAttackIds: Set<string>;
  canBlockIds: Set<string>;
  /** Combat assignment draft state */
  draftAttackers: Record<string, string>;
  defaultDefenderId: string | null;
  onChangeDefaultDefender: (playerId: string) => void;
  onToggleDraftAttacker: (attackerId: string) => void;
  onAssignAttackerDefender: (attackerId: string, defenderId: string) => void;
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
  activatablePermanentIds,
  castableSpellIds,
  canAttackIds,
  canBlockIds,
  draftAttackers,
  defaultDefenderId,
  onChangeDefaultDefender,
  onToggleDraftAttacker,
  onAssignAttackerDefender,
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
}: YourBattlefieldProps): React.JSX.Element {
  const [stackBasicLands, setStackBasicLands] = useState(true);
  const [collapsedZones, setCollapsedZones] = useState<Record<string, boolean>>({});
  const [dragOverTray, setDragOverTray] = useState<string | null>(null);
  const [dragOverField, setDragOverField] = useState(false);
  const [cardOrder, setCardOrder] = useState<string[]>([]);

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

  const isDeclareAttackers =
    gameState.status === 'playing' &&
    gameState.step === 'declare_attackers' &&
    gameState.combat.attackers.length === 0 &&
    isMyTurn &&
    livingOpponents.length > 0;

  const hasDeclaredAttackersWaitingBlockers =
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
    gameState.status === 'playing' &&
    gameState.step === 'declare_blockers' &&
    incomingAttackers.length > 0;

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
      const placement = resolveBoardPlacement(inst);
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
  }, [myPermanents, stackBasicLands, cardOrder]);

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
      getDedicatedZoneCategory(instance) === 'lands'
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
    if (payload.source === 'hand' || payload.source === 'command') {
      onDropCardToCast?.(payload, { type: 'card', instanceId: targetInst.instanceId });
      return;
    }
    if (payload.source === 'battlefield') {
      const draggedInst = gameState.cards[payload.instanceId];
      if (!draggedInst || draggedInst.controllerId !== myPlayerId) return;
      // Move dragged card into the target card's current visual tray AND reorder before target card!
      const targetPlacement = resolveBoardPlacement(targetInst);
      const nextGroup =
        targetPlacement.kind === 'custom'
          ? targetPlacement.groupName
          : computeCustomGroupForZoneDrop(draggedInst, targetPlacement.zone);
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
  ) => ({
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
          nextGroup = computeCustomGroupForZoneDrop(inst, target.zone);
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
  });

  const renderCard = (inst: CardInstance, cardSize: 'sm' | 'md' = 'md') => {
    const defenderId = draftAttackers[inst.instanceId];
    const defenderName = defenderId
      ? gameState.players.find((p) => p.id === defenderId)?.name
      : undefined;
    const blockingAttackerId = draftBlockers[inst.instanceId];
    const blockingName = blockingAttackerId
      ? gameState.cards[blockingAttackerId]?.card.name
      : undefined;
    const isActiveAttacker = gameState.combat.attackers.some((a) => a.attackerId === inst.instanceId);
    const isActiveBlocker = gameState.combat.blockers.some((b) => b.blockerId === inst.instanceId);

    return (
      <BattlefieldCard
        key={inst.instanceId}
        gameState={gameState}
        instance={inst}
        myPlayerId={myPlayerId}
        isOwnPermanent
        cardStyle={cardStyle}
        size={cardSize}
        vfxPulse={vfxCardPulses[inst.instanceId]}
        animationsEnabled={animationsEnabled}
        isSelected={pinnedCardId === inst.instanceId || selectedBlockerId === inst.instanceId}
        canTapForMana={canTapForManaIds.has(inst.instanceId)}
        canActivate={activatablePermanentIds.has(inst.instanceId)}
        canAttack={isDeclareAttackers && canAttackIds.has(inst.instanceId)}
        isDraftAttacker={Boolean(defenderId)}
        draftDefenderName={defenderName}
        canBlock={isDeclareBlockers && canBlockIds.has(inst.instanceId)}
        isDraftBlocker={Boolean(blockingAttackerId)}
        draftBlockingName={blockingName}
        isActiveAttacker={isActiveAttacker}
        isActiveBlocker={isActiveBlocker}
        isTargetable={isCardTargetable(inst)}
        isTargeted={isCardTargeted(inst.instanceId)}
        draggableCard
        onCardDragChange={onCardDragChange}
        onDropOnCard={handleDropOnCard}
        onInspectHover={onInspectHover}
        onInspectPin={onInspectPin}
        onPrimaryAction={handleOwnPermanentClick}
        onOpenCardMods={onOpenCardMods}
        onCardContextMenu={onCardContextMenu}
        onDispatchAction={onDispatchAction}
      />
    );
  };

  const cmdThreshold = gameState.settings.commanderDamageThreshold;
  const draftAttackerEntries = Object.entries(draftAttackers);
  const draftBlockerEntries = Object.entries(draftBlockers);

  // Right-flank zone piles
  const cmdZoneIds = gameState.zones.command[myPlayerId] ?? [];
  const libraryCount = gameState.zones.libraries[myPlayerId]?.length ?? 0;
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
          className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b shrink-0"
          style={{
            backgroundColor: 'var(--mtg-seat-header-bg, rgba(17, 20, 27, 0.72))',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                {myPlayer.name}
              </span>
              <span className="text-[10px] uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                (You)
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

            <PlayerMarkersBar gameState={gameState} player={myPlayer} />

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
              ({canAttackIds.size} eligible) — Click creatures to toggle attack.
            </span>

            {livingOpponents.length > 0 && (
              <div className="inline-flex items-center gap-1 flex-wrap">
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Defending player:
                </span>
                {livingOpponents.map((opp) => {
                  const assignedCount = draftAttackerEntries.filter(([, defId]) => defId === opp.id).length;
                  return (
                    <button
                      key={opp.id}
                      type="button"
                      onClick={() => onChangeDefaultDefender(opp.id)}
                      className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
                      style={
                        defaultDefenderId === opp.id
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
                {defaultDefenderId
                  ? ` → ${livingOpponents.find((o) => o.id === defaultDefenderId)?.name ?? ''}`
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

          {draftAttackerEntries.length > 0 && livingOpponents.length > 1 && (
            <div className="w-full flex items-center gap-2 flex-wrap pt-1 border-t" style={{ borderColor: 'rgba(248, 113, 113, 0.25)' }}>
              {draftAttackerEntries.map(([attackerId, defenderId]) => {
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
                      value={defenderId}
                      onChange={(e) => onAssignAttackerDefender(attackerId, e.target.value)}
                      className="rounded px-1 py-0.5 text-[11px] outline-none"
                      style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                    >
                      {livingOpponents.map((opp) => (
                        <option key={opp.id} value={opp.id}>
                          {opp.name}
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
            <div className="flex items-center gap-2 text-xs">
              <Shield className="w-4 h-4" style={{ color: 'var(--accent-hover)' }} />
              <strong style={{ color: 'var(--text-primary)' }}>Declare Blockers</strong>
              <span style={{ color: 'var(--text-secondary)' }}>
                {selectedBlockerId
                  ? `Selected ${gameState.cards[selectedBlockerId]?.card.name ?? 'blocker'} — click an incoming attacker below to assign.`
                  : 'Click one of your highlighted creatures below, then click an incoming attacker.'}
              </span>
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
              const assignedBlockers = draftBlockerEntries.filter(
                ([, targetAtkId]) => targetAtkId === atk.attackerId,
              );

              return (
                <button
                  key={atk.attackerId}
                  type="button"
                  onClick={() => {
                    if (selectedBlockerId) {
                      onAssignBlockerToAttacker(selectedBlockerId, atk.attackerId);
                    } else {
                      onInspectPin(atk.attackerId);
                    }
                  }}
                  onMouseEnter={() => onInspectHover(atk.attackerId)}
                  onMouseLeave={() => onInspectHover(null)}
                  className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-left shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: selectedBlockerId
                      ? 'var(--status-warning)'
                      : 'rgba(248, 113, 113, 0.5)',
                  }}
                >
                  <div>
                    <div className="flex items-center gap-1.5">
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
                    </div>
                    {kws.length > 0 && (
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                        {kws.join(', ')}
                      </div>
                    )}
                    {assignedBlockers.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap mt-1">
                        <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          Blocked by:
                        </span>
                        {assignedBlockers.map(([blockerId]) => {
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

      {/* Active Combat Summary */}
      {gameState.combat.active &&
        gameState.combat.attackers.length > 0 &&
        gameState.step !== 'declare_attackers' &&
        gameState.step !== 'declare_blockers' && (
          <div
            className="flex flex-wrap items-center gap-2 px-3 py-1.5 border-b shrink-0 text-[11px]"
            style={{
              backgroundColor: 'rgba(248, 113, 113, 0.08)',
              borderColor: 'rgba(248, 113, 113, 0.28)',
            }}
          >
            <span className="inline-flex items-center gap-1 font-semibold uppercase text-[10px]" style={{ color: 'var(--status-damage)' }}>
              <Swords className="w-3.5 h-3.5" />
              Active Combat
            </span>
            {gameState.combat.attackers.map((atk) => {
              const attackerCard = gameState.cards[atk.attackerId];
              const defender = gameState.players.find((p) => p.id === atk.defendingPlayerId);
              const blockerNames = atk.blockerIds
                .map((bId) => gameState.cards[bId]?.card.name)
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
                  <span>{defender?.name ?? 'Player'}</span>
                  {blockerNames.length > 0 && (
                    <span style={{ color: 'var(--accent-hover)' }}>
                      [Blocked: {blockerNames.join(', ')}]
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        )}

      {/* =================================================================
          DEFAULT TABLETOP ZONE GEOMETRY
          Left Flank: Artifacts + Enchantments (+ Planeswalkers + Custom Groups)
          Center Arena: Creatures (Frontline ABOVE) + Lands (Backline BELOW)
          Right Flank: Command Zone + Stacked Library Pile + Graveyard & Exile
         ================================================================= */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        <div className="min-h-full flex flex-col lg:flex-row gap-2">
          {/* LEFT FLANK: Compact drop-rails when empty, smoothly expanding when populated or dragging */}
          <div
            className={`${
              grouped.artifacts.length === 0 &&
              grouped.enchantments.length === 0 &&
              grouped.customGroups.length === 0 &&
              grouped.other.length === 0 &&
              !isDraggingBoardCard
                ? 'lg:w-[138px] xl:w-[148px]'
                : 'lg:w-[192px] xl:w-[212px]'
            } shrink-0 flex flex-col gap-1.5 transition-all`}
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
                  className={`rounded-[var(--radius-md)] p-2 space-y-2 border transition-all ${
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
                className={`rounded-[var(--radius-md)] p-2 border border-dashed text-center text-[10px] font-semibold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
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
                className={`rounded-[var(--radius-md)] p-2 mtg-zone-tray space-y-1.5 transition-all ${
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

          {/* CENTER ARENA: Creatures Frontline (ABOVE) + Lands Backline (BELOW) */}
          <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
            {/* CREATURES FRONTLINE */}
            <div
              {...makeTrayDropHandlers('creatures', { kind: 'zone', zone: 'creatures' })}
              data-drop-tray="creatures"
              className={`rounded-[var(--radius-md)] p-2 mtg-zone-tray flex-1 flex flex-col gap-1.5 transition-all ${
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
                  <div className="flex flex-wrap gap-2.5 items-center py-0.5">
                    {grouped.creatures.map((c) => renderCard(c, 'md'))}
                  </div>
                ))}
            </div>

            {/* LANDS BACKLINE (BELOW CREATURES) */}
            <div
              {...makeTrayDropHandlers('lands', { kind: 'zone', zone: 'lands' })}
              data-drop-tray="lands"
              className={`rounded-[var(--radius-md)] p-2 mtg-zone-tray flex flex-col gap-1.5 transition-all ${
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
                  <div className="flex flex-wrap gap-2 items-center py-0.5">
                    {grouped.basicStacks.map((stack) => (
                      <StackedLandTile
                        key={stack[0].card.name}
                        instances={stack}
                        canTapForManaIds={canTapForManaIds}
                        myPlayerId={myPlayerId}
                        cardStyle={cardStyle}
                        size="sm"
                        isTargetable={stack.some((s) => isCardTargetable(s))}
                        onCardDragChange={onCardDragChange}
                        onInspectHover={onInspectHover}
                        onInspectPin={onInspectPin}
                        onTargetInstance={onTargetCard}
                        onCardContextMenu={onCardContextMenu}
                        onDispatchAction={onDispatchAction}
                      />
                    ))}
                    {grouped.individualLands.map((c) => renderCard(c, 'sm'))}
                  </div>
                ))}
            </div>
          </div>

          {/* RIGHT FLANK: Command Zone + Physical Stacked Library Pile + Graveyard & Exile */}
          <div className="lg:w-[132px] xl:w-[142px] shrink-0 flex flex-row lg:flex-col gap-1.5 items-start lg:items-stretch">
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
                    const canCast = inCmdZone && castableSpellIds.has(cmdId);
                    const fullImg = getCardFullImageUrl(inst.card);
                    const artCrop = getCardArtUrl(inst.card);

                    return (
                      <div
                        key={cmdId}
                        draggable={inCmdZone}
                        onDragStart={(e) => {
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
                        className={`w-[88px] rounded-[6px] border overflow-hidden flex flex-col transition-all ${
                          inCmdZone ? 'cursor-grab active:cursor-grabbing' : 'opacity-60'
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
                      >
                        <button
                          type="button"
                          onClick={() => (canCast ? onClickCastCommander(inst) : onInspectPin(cmdId))}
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

            {/* Physical Stacked Library Pile */}
            <button
              type="button"
              onClick={() => onOpenZoneViewer(myPlayerId, 'library')}
              onContextMenu={(e) => onLibraryContextMenu?.(e, myPlayerId)}
              className="w-[96px] lg:w-full rounded-[7px] border px-2 py-1.5 flex items-center justify-between gap-1.5 mtg-library-pile cursor-pointer transition-transform hover:-translate-y-0.5"
              style={{
                background: 'var(--mtg-library-bg, linear-gradient(145deg, #1b2230 0%, #10141c 100%))',
                borderColor: 'var(--border-subtle)',
              }}
              title="Inspect or search Library (Tabletop Assist)"
            >
              <div className="flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
                <span className="text-[10px] uppercase tracking-wider font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Library
                </span>
              </div>
              <span className="font-mono text-sm font-bold leading-none" style={{ color: 'var(--text-primary)' }}>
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
