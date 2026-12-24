import React, { useState } from 'react';
import {
  Bot,
  Check,
  Crosshair,
  Crown,
  Heart,
  Layers,
  Maximize2,
  Skull,
  Swords,
  WifiOff,
} from 'lucide-react';
import { getPlayerBoardPower } from '@/engine';
import type { CardVfxPulse } from '@/ui/vfx';
import type { CardInstance, GameAction, GameState, PlayerState, TargetRef } from '@/types';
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
  formatEliminationReason,
  getCommanderPlaymatStyle,
  getDedicatedZoneCategory,
  isBasicLandType,
  STEP_LABELS,
} from './helpers';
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
  canTapForManaIds: Set<string>;
  activatablePermanentIds: Set<string>;
  castableSpellIds: Set<string>;
  canAttackIds: Set<string>;
  canBlockIds: Set<string>;
  draftAttackers: Record<string, string>;
  defaultDefenderId: string | null;
  onChangeDefaultDefender: (playerId: string) => void;
  onToggleDraftAttacker: (attackerId: string) => void;
  onAssignAttackerDefender?: (attackerId: string, defenderId: string) => void;
  onAttackAll: () => void;
  onConfirmAttackers: () => void;
  draftBlockers: Record<string, string>;
  selectedBlockerId: string | null;
  onSelectBlocker: (blockerId: string | null) => void;
  onAssignBlockerToAttacker: (blockerId: string, attackerId: string) => void;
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
  onOpenZoneViewer: (playerId: string, zone: 'graveyard' | 'exile' | 'library') => void;
  onDispatchAction: (action: GameAction) => void;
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
  canPassPriority,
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
  onConfirmAttackers,
  draftBlockers,
  selectedBlockerId,
  onSelectBlocker,
  onAssignBlockerToAttacker,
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
  onOpenZoneViewer,
  onDispatchAction,
}: QuadTableLayoutProps): React.JSX.Element {
  const [dragOverZone, setDragOverZone] = useState<string | null>(null);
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

  const isDeclareAttackers =
    gameState.status === 'playing' &&
    gameState.step === 'declare_attackers' &&
    gameState.combat.attackers.length === 0 &&
    isMyTurn &&
    livingOpponents.length > 0;

  const incomingAttackers = gameState.combat.active
    ? gameState.combat.attackers.filter((a) => a.defendingPlayerId === myPlayerId)
    : [];
  const isDeclareBlockers =
    gameState.status === 'playing' &&
    gameState.step === 'declare_blockers' &&
    incomingAttackers.length > 0;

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
    const isActive = activePlayer?.id === player.id;
    const isDisconnected = !isMe && Boolean(disconnectedPlayerIds?.has(player.id));
    const targetable = isPlayerTargetable(player.id);
    const targeted = isPlayerTargeted(player.id);
    const isAttackTarget = !isMe && isDeclareAttackers && !player.eliminated;
    const isSelectedDefender = isAttackTarget && defaultDefenderId === player.id;
    const draftedOnSeatCount = isAttackTarget
      ? Object.values(draftAttackers).filter((defId) => defId === player.id).length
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
      const placement = resolveBoardPlacement(c);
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

    const relevantCmdDamage = allCommanders
      .filter((c) => c.ownerId !== player.id)
      .map((c) => ({ ...c, damage: player.commanderDamageTaken[c.instanceId] ?? 0 }))
      .filter((c) => c.damage > 0);

    const handleCardClick = (inst: CardInstance) => {
      if (isCardTargetable(inst)) {
        onTargetCard(inst);
        return;
      }
      if (isMe && isDeclareAttackers && canAttackIds.has(inst.instanceId)) {
        onToggleDraftAttacker(inst.instanceId);
        return;
      }
      if (isMe && isDeclareBlockers && canBlockIds.has(inst.instanceId)) {
        onSelectBlocker(selectedBlockerId === inst.instanceId ? null : inst.instanceId);
        return;
      }
      if (
        !isMe &&
        isDeclareBlockers &&
        selectedBlockerId &&
        incomingAttackers.some((a) => a.attackerId === inst.instanceId)
      ) {
        onAssignBlockerToAttacker(selectedBlockerId, inst.instanceId);
        return;
      }
      if (isMe && canTapForManaIds.has(inst.instanceId) && getDedicatedZoneCategory(inst) === 'lands') {
        onDispatchAction({ type: 'TAP_FOR_MANA', playerId: myPlayerId, instanceId: inst.instanceId });
        return;
      }
      onInspectPin(inst.instanceId);
    };

    const makeQuadTrayDrop = (zone: BoardZoneTarget) =>
      !isMe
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
                    customGroup: computeCustomGroupForZoneDrop(inst, zone),
                  });
                }
              }
              clearCardDrag();
              onCardDragChange?.(null);
            },
          };

    const renderPerm = (inst: CardInstance) => (
      <BattlefieldCard
        key={inst.instanceId}
        gameState={gameState}
        instance={inst}
        myPlayerId={myPlayerId}
        isOwnPermanent={isMe}
        cardStyle={cardStyle}
        size="sm"
        vfxPulse={vfxCardPulses[inst.instanceId]}
        animationsEnabled={animationsEnabled}
        isSelected={pinnedCardId === inst.instanceId || selectedBlockerId === inst.instanceId}
        canTapForMana={isMe && canTapForManaIds.has(inst.instanceId)}
        canActivate={isMe && activatablePermanentIds.has(inst.instanceId)}
        canAttack={isMe && isDeclareAttackers && canAttackIds.has(inst.instanceId)}
        isDraftAttacker={Boolean(draftAttackers[inst.instanceId])}
        draftDefenderName={
          draftAttackers[inst.instanceId]
            ? gameState.players.find((p) => p.id === draftAttackers[inst.instanceId])?.name
            : undefined
        }
        canBlock={isMe && isDeclareBlockers && canBlockIds.has(inst.instanceId)}
        isDraftBlocker={Boolean(draftBlockers[inst.instanceId])}
        isActiveAttacker={gameState.combat.attackers.some((a) => a.attackerId === inst.instanceId)}
        isActiveBlocker={gameState.combat.blockers.some((b) => b.blockerId === inst.instanceId)}
        isTargetable={isCardTargetable(inst)}
        isTargeted={isCardTargeted(inst.instanceId)}
        draggableCard={isMe}
        onCardDragChange={onCardDragChange}
        onDropOnCard={(payload, targetInst) => {
          if (payload.source === 'hand' || payload.source === 'command') {
            onDropCardToCast?.(payload, { type: 'card', instanceId: targetInst.instanceId });
          } else if (isMe && payload.source === 'battlefield') {
            const dragged = gameState.cards[payload.instanceId];
            if (!dragged || dragged.controllerId !== myPlayerId) return;
            const tp = resolveBoardPlacement(targetInst);
            const nextGroup =
              tp.kind === 'custom'
                ? tp.groupName
                : computeCustomGroupForZoneDrop(dragged, tp.zone);
            onDispatchAction({
              type: 'SET_CUSTOM_GROUP',
              playerId: myPlayerId,
              instanceId: dragged.instanceId,
              customGroup: nextGroup,
            });
          }
        }}
        onInspectHover={onInspectHover}
        onInspectPin={onInspectPin}
        onPrimaryAction={handleCardClick}
        onDispatchAction={onDispatchAction}
      />
    );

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
                canTapForManaIds={isMe ? canTapForManaIds : EMPTY_SET}
                myPlayerId={myPlayerId}
                cardStyle={cardStyle}
                size="xs"
                readOnly={!isMe}
                isTargetable={stack.some((s) => isCardTargetable(s))}
                onCardDragChange={isMe ? onCardDragChange : undefined}
                onInspectHover={onInspectHover}
                onInspectPin={onInspectPin}
                onTargetInstance={onTargetCard}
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

    const isDraggingMyBoard = Boolean(isMe && activeDrag?.source === 'battlefield');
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
        className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 border-b cursor-pointer"
        style={{
          backgroundColor: isActive
            ? 'var(--mtg-active-seat-bg, rgba(59, 130, 246, 0.14))'
            : 'var(--mtg-seat-header-bg, rgba(17, 20, 27, 0.78))',
          borderColor: 'var(--border-subtle)',
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (targetable) onTargetPlayer(player.id);
          else if (isAttackTarget) onChangeDefaultDefender(player.id);
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            {player.name} {isMe ? '(You)' : ''}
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
          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
            H{handCount}/L{libCount}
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

    return (
      <div
        key={player.id}
        className={`flex flex-col rounded-[var(--radius-md)] border overflow-hidden min-h-0 ${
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
          else if (isAttackTarget) onChangeDefaultDefender(player.id);
        }}
        onDragOver={(e) => {
          const payload = activeDrag ?? getActiveCardDrag();
          if (isMe && payload && (payload.source === 'hand' || payload.source === 'command')) {
            e.preventDefault();
          } else if (isAttackTarget && onAssignAttackerDefender && payload && payload.source === 'battlefield') {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          setDragOverZone(null);
          const payload = decodeCardDrag(e);
          if (!payload) return;
          if (isAttackTarget && onAssignAttackerDefender && payload.source === 'battlefield') {
            e.preventDefault();
            e.stopPropagation();
            onAssignAttackerDefender(payload.instanceId, player.id);
            clearCardDrag();
            onCardDragChange?.(null);
            return;
          }
          if (isMe && (payload.source === 'hand' || payload.source === 'command')) {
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

        {/* Command Zone + Commander Damage Matrix bar */}
        {(player.commanders.length > 0 || relevantCmdDamage.length > 0) && (
          <div className="px-2.5 py-1 flex items-center justify-between gap-1.5 flex-wrap border-b" style={{ borderColor: 'rgba(255,255,255,0.05)' }}>
            <div className="flex items-center gap-1 flex-wrap">
              {player.commanders.map((cmdId) => {
                const cmd = gameState.cards[cmdId];
                if (!cmd) return null;
                const inCmd = cmdZoneIds.includes(cmdId);
                const tax = player.commanderTax[cmdId] ?? 0;
                const canCastMyCmd = isMe && inCmd && castableSpellIds.has(cmdId);
                return (
                  <button
                    key={cmdId}
                    type="button"
                    draggable={isMe && inCmd}
                    onDragStart={(e) => {
                      if (!isMe || !inCmd) return;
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
                    onClick={() => (canCastMyCmd ? onClickCastCommander(cmd) : onInspectPin(cmdId))}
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

            {relevantCmdDamage.length > 0 && (
              <div className="flex items-center gap-1 flex-wrap">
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
            )}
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
    );
  };

  return (
    <section
      aria-label="4-Player Full Quad Commander Table"
      className="flex-1 min-h-0 flex flex-col gap-2 p-2.5 overflow-hidden"
      data-layout-mode="quad"
    >
      {/* Top Quadrants (Lands on outer top edge, Creatures facing center clash hub) */}
      {topSeats.length > 0 && (
        <div
          className={`flex-1 min-h-0 grid gap-2.5 ${
            topSeats.length === 1 ? 'grid-cols-1' : topSeats.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
          }`}
        >
          {topSeats.map((p) => renderQuadrant(p, true))}
        </div>
      )}

      {/* Central Phase / Stack / Combat Clash Hub (Single canonical Pass button stays in TopControlBar) */}
      <div
        className="rounded-[var(--radius-md)] border px-3 py-1 flex flex-wrap items-center justify-between gap-2 shrink-0"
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
          {isDeclareAttackers && (
            <>
              {livingOpponents.length > 0 && (
                <div className="inline-flex items-center gap-1 flex-wrap">
                  <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    Attack:
                  </span>
                  {livingOpponents.map((opp) => {
                    const cnt = Object.values(draftAttackers).filter((d) => d === opp.id).length;
                    return (
                      <button
                        key={opp.id}
                        type="button"
                        onClick={() => onChangeDefaultDefender(opp.id)}
                        className="rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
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
                        {opp.name}
                        {cnt > 0 ? ` (${cnt}⚔)` : ''}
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
                </button>
              )}
              <button
                type="button"
                onClick={onConfirmAttackers}
                className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--status-damage)', color: '#120909' }}
              >
                <Check className="w-3 h-3" />
                {Object.keys(draftAttackers).length > 0
                  ? `Confirm Attackers (${Object.keys(draftAttackers).length})`
                  : 'No Attacks'}
              </button>
            </>
          )}
          {gameState.status === 'playing' &&
            gameState.step === 'declare_attackers' &&
            gameState.combat.attackers.length > 0 &&
            isMyTurn && (
              <span className="text-[11px] font-semibold" style={{ color: 'var(--status-damage)' }}>
                {gameState.combat.attackers.length} attacker(s) declared — click &ldquo;To Blockers&rdquo;
              </span>
            )}
          {isDeclareBlockers && (
            <button
              type="button"
              onClick={onConfirmBlockers}
              className="inline-flex items-center gap-1 rounded px-2.5 py-0.5 text-[11px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
            >
              <Check className="w-3 h-3" />
              Confirm Blockers ({Object.keys(draftBlockers).length})
            </button>
          )}
        </div>
      </div>

      {/* Bottom Quadrants (Creatures facing center clash hub, Lands on bottom outer edge) */}
      <div
        className={`flex-1 min-h-0 grid gap-2.5 ${
          bottomSeats.length === 1 ? 'grid-cols-1' : 'grid-cols-2'
        }`}
      >
        {bottomSeats.map((p) => renderQuadrant(p, false))}
      </div>
    </section>
  );
}
