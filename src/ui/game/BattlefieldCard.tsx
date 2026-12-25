import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Copy,
  Crosshair,
  Crown,
  EyeOff,
  FolderPlus,
  Ghost,
  Link2,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCw,
  Shield,
  Snowflake,
  Sparkles,
  StickyNote,
  Swords,
  Wrench,
  Zap,
} from 'lucide-react';
import {
  canPlayerSeeFaceDownCard,
  getEffectiveColors,
  getEffectiveKeywords,
  getEffectiveManualBasePT,
  getEffectivePowerToughness,
  getEffectiveTypeLine,
  getGoadConstraints,
  getManualCharacteristicsSummary,
  isManualColorOverrideActive,
  isPhasedOut as isPermanentPhasedOut,
} from '@/engine';
import { getCardVfxClass, KeywordBadgeStrip, type CardVfxPulse } from '@/ui/vfx';
import type { CardInstance, GameAction, GameState, ManaColor } from '@/types';
import type { CardDisplayStyle } from './displayPrefs';
import {
  clearCardDrag,
  decodeCardDrag,
  encodeCardDrag,
  type CardDragPayload,
} from './dragTypes';
import {
  formatAttackTargetName,
  getCardAccentColor,
  getCardArtUrl,
  getCardFullImageUrl,
  isCreatureType,
  isPlaneswalkerType,
  MANA_TOKEN_VAR,
  ManaPips,
} from './helpers';
import { getActiveCardFaceDisplay } from './manualPresets';

export interface BattlefieldCardProps {
  gameState: GameState;
  instance: CardInstance;
  myPlayerId: string;
  isOwnPermanent: boolean;
  isSpectator?: boolean;
  cardStyle?: CardDisplayStyle;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  compact?: boolean;
  /** VFX props */
  vfxPulse?: CardVfxPulse;
  animationsEnabled?: boolean;
  /** Highlight / interaction states */
  isSelected?: boolean;
  canTapForMana?: boolean;
  canActivate?: boolean;
  canAttack?: boolean;
  isDraftAttacker?: boolean;
  draftDefenderName?: string;
  canBlock?: boolean;
  isDraftBlocker?: boolean;
  draftBlockingName?: string;
  isActiveAttacker?: boolean;
  isActiveBlocker?: boolean;
  blockOrderIndex?: number;
  isAttackablePlaneswalker?: boolean;
  isSelectedAttackTarget?: boolean;
  draftedAttackersOnThisCount?: number;
  isSelectableIncomingAttacker?: boolean;
  blockIneligibilityReason?: string | null;
  isTargetable?: boolean;
  isTargeted?: boolean;
  /** True when hovering/selecting a castable spell indicates this permanent will be tapped to pay mana. */
  isAutoTapPreview?: boolean;
  /** Callbacks */
  draggableCard?: boolean;
  onCardDragChange?: (payload: CardDragPayload | null) => void;
  onDropOnCard?: (payload: CardDragPayload, targetInstance: CardInstance) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onPrimaryAction?: (instance: CardInstance) => void;
  onOpenCardMods?: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onDispatchAction: (action: GameAction) => void;
}

const CUSTOM_GROUP_PRESETS = ['Combo Pieces', 'Tokens', 'Ramp', 'Value Engine', 'Protection'];

const TOUCH_LONG_PRESS_MS = 450;
const TOUCH_LONG_PRESS_MOVE_PX = 10;

export function createTouchContextEvent(clientX: number, clientY: number): React.MouseEvent {
  return {
    clientX,
    clientY,
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as React.MouseEvent;
}

/**
 * Touch long-press (450ms, cancels cleanly if finger moves >10px while scrolling)
 * so touchscreen players can trigger Cockatrice card & library context menus effortlessly.
 */
export function useTouchLongPress(
  onLongPress?: (point: { clientX: number; clientY: number }) => void,
) {
  const timerRef = useRef<number | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  const firedAtRef = useRef(0);
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPointRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const onTouchStart = useCallback((e: React.TouchEvent) => {
    if (!callbackRef.current || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const clientX = touch.clientX;
    const clientY = touch.clientY;
    firedRef.current = false;
    startPointRef.current = { x: clientX, y: clientY };
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      firedRef.current = true;
      firedAtRef.current = Date.now();
      callbackRef.current?.({ clientX, clientY });
    }, TOUCH_LONG_PRESS_MS);
  }, []);

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!startPointRef.current || e.touches.length !== 1) {
        cancel();
        return;
      }
      const touch = e.touches[0];
      const dx = touch.clientX - startPointRef.current.x;
      const dy = touch.clientY - startPointRef.current.y;
      if (Math.hypot(dx, dy) > TOUCH_LONG_PRESS_MOVE_PX) {
        cancel();
      }
    },
    [cancel],
  );

  const onTouchEnd = useCallback(() => {
    cancel();
  }, [cancel]);

  const consumeLongPressClick = useCallback(() => {
    if (firedRef.current || Date.now() - firedAtRef.current < 500) {
      firedRef.current = false;
      firedAtRef.current = 0;
      return true;
    }
    return false;
  }, []);

  const isWithinLongPressWindow = useCallback(() => {
    return firedRef.current || (firedAtRef.current > 0 && Date.now() - firedAtRef.current < 650);
  }, []);

  return {
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: cancel,
    },
    consumeLongPressClick,
    isWithinLongPressWindow,
  };
}

/** List-friendly touch long-press hook that binds individual items without violating Hook rules. */
export function useItemTouchLongPress<T>(
  onLongPress?: (item: T, point: { clientX: number; clientY: number }) => void,
) {
  const timerRef = useRef<number | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const firedRef = useRef(false);
  const firedAtRef = useRef(0);
  const callbackRef = useRef(onLongPress);
  callbackRef.current = onLongPress;

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPointRef.current = null;
  }, []);

  useEffect(() => cancel, [cancel]);

  const bind = useCallback(
    (item: T) => ({
      onTouchStart: (e: React.TouchEvent) => {
        if (!callbackRef.current || e.touches.length !== 1) return;
        const touch = e.touches[0];
        const clientX = touch.clientX;
        const clientY = touch.clientY;
        firedRef.current = false;
        startPointRef.current = { x: clientX, y: clientY };
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          firedRef.current = true;
          firedAtRef.current = Date.now();
          callbackRef.current?.(item, { clientX, clientY });
        }, TOUCH_LONG_PRESS_MS);
      },
      onTouchMove: (e: React.TouchEvent) => {
        if (!startPointRef.current || e.touches.length !== 1) {
          cancel();
          return;
        }
        const touch = e.touches[0];
        const dx = touch.clientX - startPointRef.current.x;
        const dy = touch.clientY - startPointRef.current.y;
        if (Math.hypot(dx, dy) > TOUCH_LONG_PRESS_MOVE_PX) {
          cancel();
        }
      },
      onTouchEnd: () => {
        cancel();
      },
      onTouchCancel: cancel,
    }),
    [cancel],
  );

  const consumeLongPressClick = useCallback(() => {
    if (firedRef.current || Date.now() - firedAtRef.current < 500) {
      firedRef.current = false;
      firedAtRef.current = 0;
      return true;
    }
    return false;
  }, []);

  const isWithinLongPressWindow = useCallback(() => {
    return firedRef.current || (firedAtRef.current > 0 && Date.now() - firedAtRef.current < 650);
  }, []);

  return { bind, consumeLongPressClick, isWithinLongPressWindow };
}

export function BattlefieldCard({
  gameState,
  instance,
  myPlayerId,
  isOwnPermanent,
  isSpectator = false,
  cardStyle = 'full',
  size,
  compact = false,
  vfxPulse,
  animationsEnabled = true,
  isSelected = false,
  canTapForMana = false,
  canActivate = false,
  canAttack = false,
  isDraftAttacker = false,
  draftDefenderName,
  canBlock = false,
  isDraftBlocker = false,
  draftBlockingName,
  isActiveAttacker = false,
  isActiveBlocker = false,
  blockOrderIndex,
  isAttackablePlaneswalker = false,
  isSelectedAttackTarget = false,
  draftedAttackersOnThisCount = 0,
  isSelectableIncomingAttacker = false,
  blockIneligibilityReason = null,
  isTargetable = false,
  isTargeted = false,
  isAutoTapPreview = false,
  draggableCard,
  onCardDragChange,
  onDropOnCard,
  onInspectHover,
  onInspectPin,
  onPrimaryAction,
  onOpenCardMods,
  onCardContextMenu,
  onDispatchAction,
}: BattlefieldCardProps): React.JSX.Element {
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [manualMenuOpen, setManualMenuOpen] = useState(false);
  const [customGroupInput, setCustomGroupInput] = useState(instance.customGroup ?? '');
  const [isDragOverCard, setIsDragOverCard] = useState(false);

  const longPress = useTouchLongPress(
    onCardContextMenu
      ? ({ clientX, clientY }) => {
          onCardContextMenu(createTouchContextEvent(clientX, clientY), instance);
        }
      : undefined,
  );

  const isFullManual = gameState.settings.rulesMode === 'full_manual';
  const showManualQuickBar = !isSpectator && (isOwnPermanent || isFullManual);
  const canDragThisCard = !isSpectator && Boolean(draggableCard ?? isOwnPermanent);

  const handleDragStart = (e: React.DragEvent) => {
    if (e.shiftKey) {
      e.preventDefault();
      return;
    }
    if (!canDragThisCard) return;
    const payload: CardDragPayload = {
      source: 'battlefield',
      instanceId: instance.instanceId,
      cardName: instance.card.name,
    };
    encodeCardDrag(e, payload);
    onCardDragChange?.(payload);
  };

  const handleDragEnd = () => {
    clearCardDrag();
    onCardDragChange?.(null);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (isSpectator || !onDropOnCard) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDragOverCard(true);
  };

  const handleDragLeave = () => {
    setIsDragOverCard(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    setIsDragOverCard(false);
    if (isSpectator || !onDropOnCard) return;
    const payload = decodeCardDrag(e);
    if (!payload || payload.instanceId === instance.instanceId) return;
    e.preventDefault();
    e.stopPropagation();
    onDropOnCard(payload, instance);
    clearCardDrag();
    onCardDragChange?.(null);
  };

  const resolvedSize = size ?? (compact ? 'sm' : 'md');
  const faceDisplay = getActiveCardFaceDisplay(instance);
  const isFaceDown = Boolean(instance.faceDown);
  const canPrivatelyPeekFaceDown =
    isFaceDown && canPlayerSeeFaceDownCard(gameState, instance, myPlayerId);
  const displayName = isFaceDown ? 'Face-Down Creature (2/2)' : faceDisplay.name;
  const effTypeLine = getEffectiveTypeLine(instance, gameState.turnNumber);
  const displayTypeLine = isFaceDown ? 'Creature (Face-Down 2/2)' : effTypeLine;
  const charSummary = getManualCharacteristicsSummary(instance, gameState.turnNumber);
  const isPhasedOut = isPermanentPhasedOut(instance);
  const activeManualBase = getEffectiveManualBasePT(instance, gameState.turnNumber);
  const hasBasePtOverride =
    activeManualBase.basePower !== undefined || activeManualBase.baseToughness !== undefined;
  const attachedCard = instance.attachedTo ? gameState.cards[instance.attachedTo] : undefined;
  const attachedTargetLabel = instance.attachedTo
    ? attachedCard
      ? attachedCard.faceDown && !canPlayerSeeFaceDownCard(gameState, attachedCard, myPlayerId)
        ? 'Face-Down (2/2)'
        : getActiveCardFaceDisplay(attachedCard).name
      : gameState.players.find((p) => p.id === instance.attachedTo)?.name ?? null
    : null;

  const pt = getEffectivePowerToughness(gameState, instance.instanceId);
  const keywords = getEffectiveKeywords(gameState, instance.instanceId);
  const vfxClass = animationsEnabled
    ? getCardVfxClass(keywords, vfxPulse)
    : '';

  const artCropUrl = isFaceDown ? undefined : getCardArtUrl(instance.card, faceDisplay.faceIndex);
  const fullImgUrl = isFaceDown ? undefined : getCardFullImageUrl(instance.card, faceDisplay.faceIndex);
  const effectiveColors = getEffectiveColors(instance, gameState.turnNumber);
  const accentColor = isFaceDown
    ? 'var(--mana-c)'
    : isManualColorOverrideActive(instance, gameState.turnNumber)
      ? effectiveColors.length === 0
        ? 'var(--mana-c)'
        : effectiveColors.length === 1
          ? MANA_TOKEN_VAR[effectiveColors[0]]
          : 'var(--status-warning)'
      : getCardAccentColor(instance.card);
  const showCreatureStats =
    isFaceDown || hasBasePtOverride || pt !== null || isCreatureType(displayTypeLine);
  const loyaltyCount = instance.counters.loyalty;
  const counterEntries = Object.entries(instance.counters).filter(
    ([key, value]) => value !== 0 && key !== 'loyalty' && !key.startsWith('__'),
  );

  const isPtModifiedOrDamaged = Boolean(
    hasBasePtOverride ||
      isFaceDown ||
      (pt &&
        (pt.isBuffed ||
          pt.isDamaged ||
          pt.power !== pt.basePower ||
          pt.toughness !== pt.baseToughness ||
          instance.damageMarked > 0)),
  );
  const isStolen = instance.controllerId !== instance.ownerId;
  const originalOwnerName = isStolen
    ? gameState.players.find((p) => p.id === instance.ownerId)?.name ?? 'Opponent'
    : null;

  // Live combat relationship badges (derived straight from GameState + draft labels)
  const activeAtkEntry = gameState.combat.active
    ? gameState.combat.attackers.find((a) => a.attackerId === instance.instanceId)
    : undefined;
  const resolvedAttackTargetLabel =
    draftDefenderName ??
    (activeAtkEntry ? formatAttackTargetName(gameState, activeAtkEntry) : undefined);
  const activeBlockerCount = activeAtkEntry?.blockerIds.length ?? 0;

  const activeBlkEntry = gameState.combat.active
    ? gameState.combat.blockers.find((b) => b.blockerId === instance.instanceId)
    : undefined;
  const resolvedBlockingLabel =
    draftBlockingName ??
    (activeBlkEntry ? gameState.cards[activeBlkEntry.blockingAttackerId]?.card.name : undefined);
  const resolvedBlockOrder =
    blockOrderIndex ??
    (activeBlkEntry
      ? (() => {
          const atk = gameState.combat.attackers.find(
            (a) => a.attackerId === activeBlkEntry.blockingAttackerId,
          );
          if (!atk || atk.blockerIds.length < 2) return undefined;
          const idx = atk.blockerIds.indexOf(instance.instanceId);
          return idx >= 0 ? idx + 1 : undefined;
        })()
      : undefined);

  const goadInfo =
    showCreatureStats && instance.zone === 'battlefield'
      ? getGoadConstraints(gameState, instance.instanceId)
      : null;

  // Subtle matte ring highlights — never loud neon clutter
  let borderColor = 'rgba(255, 255, 255, 0.1)';
  let boxShadow: string | undefined;

  if (isTargeted) {
    borderColor = 'var(--status-warning)';
    boxShadow = '0 0 0 2px rgba(251, 191, 36, 0.42)';
  } else if (isTargetable) {
    borderColor = 'var(--accent-hover)';
    boxShadow = '0 0 0 2px rgba(96, 165, 250, 0.36)';
  } else if (isAutoTapPreview) {
    borderColor = 'var(--status-warning)';
    boxShadow = '0 0 0 2px rgba(251, 191, 36, 0.85), 0 0 14px rgba(56, 189, 248, 0.45)';
  } else if (isSelectedAttackTarget || draftedAttackersOnThisCount > 0) {
    borderColor = 'var(--status-damage)';
    boxShadow = '0 0 0 2px rgba(248, 113, 113, 0.5)';
  } else if (isAttackablePlaneswalker) {
    borderColor = 'rgba(248, 113, 113, 0.65)';
    boxShadow = '0 0 0 1px rgba(248, 113, 113, 0.32)';
  } else if (isSelectableIncomingAttacker && !blockIneligibilityReason) {
    borderColor = 'var(--status-warning)';
    boxShadow = '0 0 0 2px rgba(251, 191, 36, 0.48)';
  } else if (isDraftAttacker || isActiveAttacker) {
    borderColor = 'var(--status-damage)';
    boxShadow = '0 0 0 2px rgba(248, 113, 113, 0.38)';
  } else if (isDraftBlocker || isActiveBlocker) {
    borderColor = 'var(--accent-primary)';
    boxShadow = '0 0 0 2px rgba(59, 130, 246, 0.38)';
  } else if (canAttack || canBlock) {
    borderColor = 'rgba(251, 191, 36, 0.65)';
  } else if (isSelected) {
    borderColor = 'rgba(96, 165, 250, 0.75)';
  }

  // Color-code P/T pill using restrained emerald / crimson semantic tokens
  let ptBg = 'rgba(13, 16, 22, 0.9)';
  let ptColor = 'var(--text-primary)';
  let ptBorder = 'rgba(255, 255, 255, 0.18)';
  if (pt) {
    if (pt.isDamaged || pt.power < pt.basePower || pt.toughness < pt.baseToughness) {
      ptColor = '#fecdd3';
      ptBorder = 'rgba(248, 113, 113, 0.72)';
      ptBg = 'rgba(127, 29, 29, 0.92)';
    } else if (pt.isBuffed || pt.power > pt.basePower || pt.toughness > pt.baseToughness) {
      ptColor = '#d1fae5';
      ptBorder = 'rgba(52, 211, 153, 0.72)';
      ptBg = 'rgba(6, 78, 59, 0.92)';
    }
  }

  const handleCardClick = (e: React.MouseEvent) => {
    if (longPress.consumeLongPressClick()) {
      e.stopPropagation();
      return;
    }
    if (isSpectator) {
      onInspectPin(instance.instanceId);
      return;
    }
    if (onPrimaryAction) {
      e.stopPropagation();
      onPrimaryAction(instance);
    } else {
      onInspectPin(instance.instanceId);
    }
  };

  const applyCustomGroup = (groupName: string | null) => {
    onDispatchAction({
      type: 'SET_CUSTOM_GROUP',
      playerId: myPlayerId,
      instanceId: instance.instanceId,
      customGroup: groupName && groupName.trim() ? groupName.trim() : null,
    });
    setGroupMenuOpen(false);
  };

  const renderManualCardMenu = () => {
    if (!manualMenuOpen) return null;
    return (
      <div
        role="dialog"
        aria-label={`Quick manual actions for ${displayName}`}
        className="absolute right-0 bottom-8 z-50 w-52 rounded-[var(--radius-md)] border p-2 shadow-2xl space-y-1.5 text-[10px]"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b pb-1" style={{ borderColor: 'var(--border-subtle)' }}>
          <span className="font-semibold uppercase truncate" style={{ color: 'var(--status-warning)' }}>
            Quick Card Actions
          </span>
          <button
            type="button"
            onClick={() => setManualMenuOpen(false)}
            className="text-[10px] px-1 cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            ✕
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            onClick={() => {
              onDispatchAction({ type: 'MANUAL_TOGGLE_TAP', playerId: myPlayerId, instanceId: instance.instanceId });
              setManualMenuOpen(false);
            }}
            className="rounded px-1.5 py-1 text-left cursor-pointer hover:brightness-110"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
          >
            {instance.tapped ? 'Untap' : 'Tap'}
          </button>
          <button
            type="button"
            onClick={() => {
              onDispatchAction({ type: 'MANUAL_TOGGLE_CANT_UNTAP', playerId: myPlayerId, instanceId: instance.instanceId });
              setManualMenuOpen(false);
            }}
            className="rounded px-1.5 py-1 text-left cursor-pointer hover:brightness-110"
            style={{ backgroundColor: 'var(--bg-surface)', color: instance.cantUntapNextUntap ? '#7dd3fc' : 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
          >
            {instance.cantUntapNextUntap ? 'Allow Untap' : "Doesn't Untap"}
          </button>
          <button
            type="button"
            onClick={() => {
              onDispatchAction({ type: 'MANUAL_TOGGLE_FACE_DOWN', playerId: myPlayerId, instanceId: instance.instanceId });
              setManualMenuOpen(false);
            }}
            className="rounded px-1.5 py-1 text-left cursor-pointer hover:brightness-110"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
          >
            {isFaceDown ? 'Turn Face-Up' : 'Turn Face-Down'}
          </button>
          <button
            type="button"
            onClick={() => {
              onDispatchAction({ type: 'MANUAL_TOGGLE_PHASE_OUT', playerId: myPlayerId, instanceId: instance.instanceId });
              setManualMenuOpen(false);
            }}
            className="rounded px-1.5 py-1 text-left cursor-pointer hover:brightness-110"
            style={{ backgroundColor: 'var(--bg-surface)', color: '#7dd3fc', border: '1px solid var(--border-subtle)' }}
          >
            {isPhasedOut ? 'Phase In' : 'Phase Out'}
          </button>
          {faceDisplay.hasMultipleFaces && (
            <button
              type="button"
              onClick={() => {
                onDispatchAction({ type: 'MANUAL_TOGGLE_DFC_FACE', playerId: myPlayerId, instanceId: instance.instanceId });
                setManualMenuOpen(false);
              }}
              className="rounded px-1.5 py-1 text-left cursor-pointer hover:brightness-110"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-warning)', border: '1px solid var(--border-subtle)' }}
            >
              Flip / Transform
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onDispatchAction({
                type: 'MANUAL_CLONE_PERMANENT',
                playerId: myPlayerId,
                instanceId: instance.instanceId,
                controllerId: myPlayerId,
                count: 1,
              });
              setManualMenuOpen(false);
            }}
            className="rounded px-1.5 py-1 text-left cursor-pointer hover:brightness-110"
            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--status-buff)', border: '1px solid var(--border-subtle)' }}
          >
            Clone Copy
          </button>
        </div>

        <div className="pt-1 border-t space-y-1" style={{ borderColor: 'var(--border-subtle)' }}>
          <span className="text-[9px] uppercase font-semibold block" style={{ color: 'var(--text-muted)' }}>
            Move Card To
          </span>
          <div className="grid grid-cols-3 gap-1">
            {([
              { label: 'Hand', toZone: 'hand' as const },
              { label: 'GY', toZone: 'graveyard' as const },
              { label: 'Exile', toZone: 'exile' as const },
              { label: 'Exile FD', toZone: 'exile' as const, faceDown: true },
              { label: 'Lib Top', toZone: 'library' as const, position: 'top' as const },
              { label: 'Lib Bot', toZone: 'library' as const, position: 'bottom' as const },
            ]).map((dest) => (
              <button
                key={dest.label}
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_MOVE_CARD',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                    toZone: dest.toZone,
                    position: 'position' in dest ? dest.position : undefined,
                    faceDown: 'faceDown' in dest ? dest.faceDown : undefined,
                  });
                  setManualMenuOpen(false);
                }}
                className="rounded px-1 py-0.5 text-center cursor-pointer hover:brightness-110"
                style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
              >
                {dest.label}
              </button>
            ))}
          </div>
          {instance.isCommander && (
            <button
              type="button"
              onClick={() => {
                onDispatchAction({
                  type: 'MANUAL_MOVE_CARD',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                  toZone: 'command',
                });
                setManualMenuOpen(false);
              }}
              className="w-full rounded px-1.5 py-0.5 text-center font-semibold cursor-pointer"
              style={{ backgroundColor: 'rgba(251, 191, 36, 0.16)', color: 'var(--status-warning)', border: '1px solid rgba(251, 191, 36, 0.35)' }}
            >
              To Command Zone
            </button>
          )}
        </div>

        {onOpenCardMods && (
          <button
            type="button"
            onClick={() => {
              setManualMenuOpen(false);
              onOpenCardMods(instance.instanceId);
            }}
            className="w-full inline-flex items-center justify-center gap-1 rounded py-1 font-semibold cursor-pointer"
            style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
          >
            <Wrench className="w-3 h-3" />
            All Card Mods (P/T, Attach, Note...)
          </button>
        )}
      </div>
    );
  };

  // =========================================================================
  // MODE 1: FULL PHYSICAL MTG CARD (DEFAULT)
  // =========================================================================
  if (cardStyle === 'full') {
    const widthClass =
      resolvedSize === 'xs'
        ? 'w-[60px] sm:w-[68px] lg:w-[72px]'
        : resolvedSize === 'sm'
          ? 'w-[68px] sm:w-[82px] lg:w-[92px]'
          : resolvedSize === 'lg'
            ? 'w-[110px] sm:w-[128px] lg:w-[144px]'
            : 'w-[74px] sm:w-[92px] lg:w-[104px] xl:w-[114px]';

    const tappedMarginClass = instance.tapped
      ? resolvedSize === 'xs'
        ? 'mx-2 lg:mx-2.5'
        : resolvedSize === 'sm'
          ? 'mx-2.5 sm:mx-3 lg:mx-3.5'
          : resolvedSize === 'lg'
            ? 'mx-4 sm:mx-5 lg:mx-6'
            : 'mx-2.5 sm:mx-3.5 lg:mx-4'
      : '';

    return (
      <div
        className={`group relative inline-flex flex-col items-center select-none transition-all duration-200 ${tappedMarginClass} ${
          isDragOverCard ? 'ring-2 ring-sky-400 rounded-[8px]' : ''
        }`}
        draggable={canDragThisCard}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onMouseEnter={() => onInspectHover(instance.instanceId)}
        onMouseLeave={() => onInspectHover(null)}
        onContextMenu={(e) => onCardContextMenu?.(e, instance)}
        {...longPress.handlers}
        data-card-id={instance.instanceId}
        data-card-style="full"
        data-tapped={instance.tapped ? 'true' : 'false'}
        data-face-down={isFaceDown ? 'true' : 'false'}
        data-phased-out={isPhasedOut ? 'true' : 'false'}
        data-auto-tap-preview={isAutoTapPreview ? 'true' : 'false'}
      >
        <div className={`relative ${widthClass} aspect-[5/7]`} data-vfx-card={instance.instanceId}>
          {/* Only the physical card frame rotates 90deg when tapped so all status badges remain upright & legible */}
          <button
            type="button"
            onClick={handleCardClick}
            className={`relative w-full h-full block text-left rounded-[7px] overflow-hidden border mtg-table-card cursor-pointer focus:outline-none ${
              instance.tapped ? 'mtg-card-tapped-frame opacity-85' : 'mtg-card-untapped-frame'
            } ${isPhasedOut ? 'opacity-45 border-dashed' : ''} ${
              isAutoTapPreview && animationsEnabled ? 'mtg-auto-tap-preview' : ''
            } ${vfxClass}`}
            style={{
              backgroundColor: isFaceDown ? '#12101a' : 'var(--mtg-card-bg, #13161d)',
              borderColor: isPhasedOut ? 'rgba(56, 189, 248, 0.72)' : borderColor,
              boxShadow,
            }}
            title={`${displayName}${canPrivatelyPeekFaceDown ? ` [Peek: ${faceDisplay.name}]` : ''}${instance.tapped ? ' (Tapped)' : ''}${isPhasedOut ? ' (Phased Out)' : ''}`}
          >
            {isFaceDown ? (
              <div
                className="w-full h-full p-1.5 flex flex-col items-center justify-between text-center mtg-card-back"
              >
                <span className="text-[8px] font-bold uppercase tracking-wider px-1 rounded" style={{ backgroundColor: 'rgba(11, 13, 17, 0.72)', color: '#e9d5ff' }}>
                  Face-Down
                </span>
                <div className="flex flex-col items-center gap-0.5 rounded px-2 py-1" style={{ backgroundColor: 'rgba(11, 13, 17, 0.65)' }}>
                  <EyeOff className="w-5 h-5 opacity-85" style={{ color: '#c4b5fd' }} />
                  <span className="font-mono text-xs font-bold" style={{ color: 'var(--text-primary)' }}>
                    2/2
                  </span>
                </div>
                <span className="text-[8px] truncate max-w-full px-1 rounded" style={{ backgroundColor: 'rgba(11, 13, 17, 0.72)', color: 'var(--text-secondary)' }}>
                  {canPrivatelyPeekFaceDown ? `👁 ${faceDisplay.name}` : 'Hidden Creature'}
                </span>
              </div>
            ) : fullImgUrl ? (
              <img
                src={fullImgUrl}
                alt={displayName}
                draggable={false}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            ) : (
              /* Clean matte physical card fallback when image URI is absent */
              <div className="w-full h-full p-1.5 flex flex-col justify-between" style={{ backgroundColor: 'var(--mtg-card-bg, #151922)' }}>
                <div>
                  <div className="h-0.5 w-full rounded-full mb-1" style={{ backgroundColor: accentColor }} />
                  <div className="text-[10px] font-semibold leading-tight line-clamp-2" style={{ color: 'var(--text-primary)' }}>
                    {displayName}
                  </div>
                  <div className="mt-0.5">
                    <ManaPips manaCost={faceDisplay.manaCost} size="xs" />
                  </div>
                </div>
                <div className="text-[9px] leading-tight line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                  {displayTypeLine}
                </div>
              </div>
            )}
          </button>

          {/* Non-rotated overlay layer: counters, Commander ★, combat tags, and modified P/T ALWAYS stay horizontal */}
          <div className="pointer-events-none absolute inset-0 z-10">
            {/* Subtle top-left badges: Commander ★ / Token / Sick / Will Tap */}
            <div className="absolute top-1 left-1 flex items-center gap-0.5 flex-wrap max-w-[88%]">
              {isAutoTapPreview && (
                <span
                  data-testid={`auto-tap-badge-${instance.instanceId}`}
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none shadow"
                  style={{
                    backgroundColor: 'rgba(245, 158, 11, 0.96)',
                    color: '#0c0e12',
                    border: '1px solid rgba(125, 211, 252, 0.9)',
                  }}
                >
                  <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                  Will Tap
                </span>
              )}
              {instance.isCommander && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold leading-none"
                  style={{
                    backgroundColor: 'rgba(11, 13, 17, 0.86)',
                    color: 'var(--status-warning)',
                    border: '1px solid rgba(251, 191, 36, 0.48)',
                  }}
                  title="Commander"
                >
                  ★
                </span>
              )}
              {instance.isToken && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-semibold uppercase leading-none"
                  style={{
                    backgroundColor: 'rgba(11, 13, 17, 0.84)',
                    color: 'var(--text-secondary)',
                    border: '1px solid rgba(255,255,255,0.14)',
                  }}
                >
                  Token
                </span>
              )}
              {isStolen && originalOwnerName && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-semibold leading-none truncate max-w-[82px]"
                  style={{
                    backgroundColor: 'rgba(28, 22, 48, 0.92)',
                    color: '#c4b5fd',
                    border: '1px solid rgba(167, 139, 250, 0.45)',
                  }}
                  title={`Stolen from ${originalOwnerName}`}
                >
                  Stolen · {originalOwnerName}
                </span>
              )}
              {isFaceDown && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none"
                  style={{
                    backgroundColor: 'rgba(88, 28, 135, 0.92)',
                    color: '#e9d5ff',
                    border: '1px solid rgba(192, 132, 252, 0.5)',
                  }}
                  title="Face-Down (2/2)"
                >
                  2/2 FD
                </span>
              )}
              {isPhasedOut && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none"
                  style={{
                    backgroundColor: 'rgba(12, 74, 110, 0.94)',
                    color: '#bae6fd',
                    border: '1px solid rgba(56, 189, 248, 0.55)',
                  }}
                  title="Phased Out"
                >
                  <Ghost className="w-2.5 h-2.5" />
                  Phased Out
                </span>
              )}
              {instance.cantUntapNextUntap && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold leading-none"
                  style={{
                    backgroundColor: 'rgba(14, 116, 144, 0.92)',
                    color: '#cffafe',
                    border: '1px solid rgba(34, 211, 238, 0.45)',
                  }}
                  title="Doesn't untap during next untap step"
                >
                  <Snowflake className="w-2.5 h-2.5" />
                  Frozen
                </span>
              )}
              {attachedTargetLabel && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-semibold leading-none truncate max-w-[92px]"
                  style={{
                    backgroundColor: 'rgba(17, 24, 39, 0.92)',
                    color: '#93c5fd',
                    border: '1px solid rgba(96, 165, 250, 0.45)',
                  }}
                  title={`Attached to ${attachedTargetLabel}`}
                >
                  <Link2 className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">{attachedTargetLabel}</span>
                </span>
              )}
              {(!isFaceDown || canPrivatelyPeekFaceDown) && instance.note && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-semibold leading-none truncate max-w-[96px]"
                  style={{
                    backgroundColor: 'rgba(45, 31, 10, 0.94)',
                    color: '#fde68a',
                    border: '1px solid rgba(251, 191, 36, 0.5)',
                  }}
                  title={instance.note}
                >
                  <StickyNote className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">{instance.note}</span>
                </span>
              )}
              {charSummary.abilitiesRemoved && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none"
                  style={{
                    backgroundColor: 'rgba(127, 29, 29, 0.94)',
                    color: '#fecdd3',
                    border: '1px solid rgba(248, 113, 113, 0.55)',
                  }}
                  title="Loses all abilities (manual override)"
                >
                  No Abilities
                </span>
              )}
              {charSummary.colorBadge && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-semibold leading-none"
                  style={{
                    backgroundColor: 'rgba(83, 24, 62, 0.92)',
                    color: '#fbcfe8',
                    border: '1px solid rgba(244, 114, 182, 0.5)',
                  }}
                  title={`Color override: ${charSummary.colorBadge}`}
                >
                  {charSummary.colorBadge}
                </span>
              )}
              {charSummary.typeBadge && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-semibold leading-none truncate max-w-full"
                  style={{
                    backgroundColor: 'rgba(15, 23, 42, 0.94)',
                    color: '#a5f3fc',
                    border: '1px solid rgba(34, 211, 238, 0.45)',
                  }}
                  title={`Type override: ${effTypeLine}`}
                >
                  {charSummary.typeBadge}
                </span>
              )}
              {goadInfo?.isGoaded && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none"
                  style={{
                    backgroundColor: 'rgba(180, 83, 9, 0.94)',
                    color: '#fef3c7',
                    border: '1px solid rgba(251, 191, 36, 0.6)',
                  }}
                  title={`Goaded — must attack if able${
                    goadInfo.forbiddenDefendingPlayerIds.length > 0
                      ? ` (not ${goadInfo.forbiddenDefendingPlayerIds
                          .map((pid) => gameState.players.find((p) => p.id === pid)?.name ?? pid)
                          .join(', ')})`
                      : ''
                  }`}
                >
                  Goaded
                </span>
              )}
              {instance.summoningSick && showCreatureStats && !instance.tapped && (
                <span
                  className="rounded px-1 py-0.5 text-[8px] font-medium leading-none"
                  style={{
                    backgroundColor: 'rgba(11, 13, 17, 0.84)',
                    color: 'var(--text-muted)',
                  }}
                  title="Summoning Sickness"
                >
                  Sick
                </span>
              )}
            </div>

            {/* Clean counter chip ONLY when counters > 0 */}
            {counterEntries.length > 0 && (
              <div className="absolute top-1 right-1 flex flex-col items-end gap-0.5">
                {counterEntries.slice(0, 2).map(([counterType, amount]) => (
                  <span
                    key={counterType}
                    className="rounded px-1 py-0.5 font-mono text-[9px] font-bold leading-none shadow"
                    style={{
                      backgroundColor:
                        counterType === '+1/+1'
                          ? 'rgba(6, 78, 59, 0.92)'
                          : counterType === '-1/-1'
                            ? 'rgba(127, 29, 29, 0.92)'
                            : 'rgba(15, 19, 26, 0.92)',
                      color:
                        counterType === '+1/+1'
                          ? '#d1fae5'
                          : counterType === '-1/-1'
                            ? '#fecdd3'
                            : 'var(--text-primary)',
                      border: '1px solid rgba(255, 255, 255, 0.16)',
                    }}
                    title={`${amount} ${counterType} counter(s)`}
                  >
                    {amount > 0 && counterType.startsWith('+') ? amount : `${amount}`}
                    {counterType === '+1/+1' ? ' +1' : counterType === '-1/-1' ? ' -1' : ` ${counterType}`}
                  </span>
                ))}
              </div>
            )}

            {/* Combat / Target state overlay */}
            {(isDraftAttacker ||
              isActiveAttacker ||
              isDraftBlocker ||
              isActiveBlocker ||
              isAttackablePlaneswalker ||
              isSelectableIncomingAttacker ||
              isTargetable) && (
              <div className="absolute inset-x-1 bottom-7 flex flex-col items-center gap-0.5">
                {(isDraftAttacker || isActiveAttacker) && (
                  <span
                    className="inline-flex items-center gap-0.5 max-w-full rounded px-1.5 py-0.5 text-[8px] font-bold uppercase shadow truncate"
                    style={{ backgroundColor: 'rgba(225, 29, 72, 0.94)', color: '#fff' }}
                    title={
                      resolvedAttackTargetLabel
                        ? `Attacking ${resolvedAttackTargetLabel}${
                            activeBlockerCount > 0 ? ` (${activeBlockerCount} blocker${activeBlockerCount === 1 ? '' : 's'})` : ''
                          }`
                        : 'Attacking'
                    }
                  >
                    <Swords className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate">
                      {resolvedAttackTargetLabel ? `→ ${resolvedAttackTargetLabel}` : 'ATK'}
                    </span>
                    {activeBlockerCount > 0 && (
                      <span className="ml-0.5 rounded bg-blue-950/80 px-1 text-[7px] text-sky-200 shrink-0">
                        {activeBlockerCount}B
                      </span>
                    )}
                  </span>
                )}
                {(isDraftBlocker || isActiveBlocker) && (
                  <span
                    className="inline-flex items-center gap-0.5 max-w-full rounded px-1.5 py-0.5 text-[8px] font-bold uppercase shadow truncate"
                    style={{ backgroundColor: 'rgba(37, 99, 235, 0.94)', color: '#fff' }}
                    title={
                      resolvedBlockingLabel
                        ? `Blocking ${resolvedBlockingLabel}${resolvedBlockOrder ? ` (Damage order #${resolvedBlockOrder})` : ''}`
                        : 'Blocking'
                    }
                  >
                    <Shield className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate">
                      {resolvedBlockOrder ? `#${resolvedBlockOrder} ` : ''}
                      {resolvedBlockingLabel ? `→ ${resolvedBlockingLabel}` : 'BLK'}
                    </span>
                  </span>
                )}
                {isAttackablePlaneswalker && !isTargetable && (
                  <span
                    className="inline-flex items-center gap-0.5 max-w-full rounded px-1.5 py-0.5 text-[8px] font-bold uppercase shadow truncate"
                    style={{
                      backgroundColor:
                        draftedAttackersOnThisCount > 0 || isSelectedAttackTarget
                          ? 'rgba(225, 29, 72, 0.95)'
                          : 'rgba(127, 29, 29, 0.9)',
                      color: '#fff',
                    }}
                  >
                    <Swords className="w-2.5 h-2.5 shrink-0" />
                    {draftedAttackersOnThisCount > 0
                      ? `ATK (${draftedAttackersOnThisCount})`
                      : isSelectedAttackTarget
                        ? 'Target PW'
                        : 'Attack PW'}
                  </span>
                )}
                {isSelectableIncomingAttacker && !isTargetable && (
                  <span
                    className="inline-flex items-center gap-0.5 max-w-full rounded px-1.5 py-0.5 text-[8px] font-bold uppercase shadow truncate"
                    style={
                      blockIneligibilityReason
                        ? { backgroundColor: 'rgba(17, 20, 27, 0.92)', color: 'var(--text-muted)' }
                        : { backgroundColor: 'var(--status-warning)', color: '#120909' }
                    }
                    title={blockIneligibilityReason ?? 'Click to block this attacker'}
                  >
                    <Shield className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate">
                      {blockIneligibilityReason ? blockIneligibilityReason : 'Block'}
                    </span>
                  </span>
                )}
                {isTargetable && !isDraftAttacker && !isDraftBlocker && (
                  <span
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[8px] font-bold uppercase shadow"
                    style={{
                      backgroundColor: isTargeted ? 'var(--status-warning)' : 'var(--accent-primary)',
                      color: '#0c0e12',
                    }}
                  >
                    <Crosshair className="w-2.5 h-2.5" />
                    {isTargeted ? 'Targeted' : 'Target'}
                  </span>
                )}
              </div>
            )}

            {/*
              Restrained bottom-right P/T override pill ONLY when buffed or damaged/debuffed
              (or when no card image is present to display base stats).
            */}
            {pt && (isPtModifiedOrDamaged || !fullImgUrl) && (
              <div
                className="absolute bottom-1 right-1 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[11px] font-bold leading-none shadow"
                style={{
                  backgroundColor: ptBg,
                  color: ptColor,
                  border: `1px solid ${ptBorder}`,
                }}
                title={`Effective ${pt.power}/${pt.toughness} (${hasBasePtOverride ? 'Base Override' : 'Base'} ${pt.basePower}/${pt.baseToughness}${
                  instance.damageMarked > 0 ? `, ${instance.damageMarked} dmg` : ''
                })`}
              >
                {hasBasePtOverride && (
                  <span className="text-[8px] uppercase opacity-80 mr-0.5">B</span>
                )}
                <span>
                  {pt.power}/{pt.toughness}
                </span>
                {instance.damageMarked > 0 && (
                  <span className="text-[9px] opacity-90">(-{instance.damageMarked})</span>
                )}
              </div>
            )}

            {!pt && isPlaneswalkerType(instance.card.typeLine) && loyaltyCount !== undefined && (
              <div
                className="absolute bottom-1 right-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none shadow"
                style={{
                  backgroundColor: 'rgba(12, 14, 18, 0.92)',
                  color: 'var(--status-warning)',
                  border: '1px solid rgba(251, 191, 36, 0.45)',
                }}
              >
                ◆ {loyaltyCount}
              </div>
            )}
          </div>

          {/* Unobtrusive touch ⋯ menu trigger on mobile/tablet (<lg) for 1-tap Cockatrice actions */}
          {onCardContextMenu && resolvedSize !== 'xs' && (showManualQuickBar || isFullManual) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onCardContextMenu(
                  createTouchContextEvent(rect.left, rect.bottom + 4),
                  instance,
                );
              }}
              className="lg:hidden absolute bottom-1 left-1 z-20 inline-flex items-center justify-center w-5 h-5 rounded-full border shadow-md cursor-pointer"
              style={{
                backgroundColor: 'rgba(13, 16, 23, 0.88)',
                borderColor: isFullManual ? 'rgba(251, 191, 36, 0.55)' : 'rgba(255, 255, 255, 0.24)',
                color: isFullManual ? 'var(--status-warning)' : 'var(--text-primary)',
              }}
              aria-label={`Card actions menu for ${displayName}`}
              title="Card actions (or long-press card)"
            >
              <MoreHorizontal className="w-3 h-3" />
            </button>
          )}
        </div>

        {/* Floating restrained hover action bar for your own permanents (desktop lg+ hover; mobile uses long-press / ⋯) */}
        {showManualQuickBar && resolvedSize !== 'xs' && (
          <div
            className="hidden lg:flex opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity absolute -bottom-2.5 left-1/2 -translate-x-1/2 z-30 items-center gap-0.5 rounded-full px-1.5 py-0.5 border shadow-lg"
            style={{
              backgroundColor: 'rgba(16, 19, 25, 0.95)',
              borderColor: 'rgba(255, 255, 255, 0.14)',
            }}
          >
            {isOwnPermanent && canTapForMana && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'TAP_FOR_MANA',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                  });
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--status-success)' }}
                title="Tap for mana"
              >
                <Zap className="w-3 h-3" />
              </button>
            )}
            {isOwnPermanent && canActivate && !canTapForMana && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'ACTIVATE_ABILITY',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                  });
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--accent-hover)' }}
                title="Activate ability"
              >
                <Sparkles className="w-3 h-3" />
              </button>
            )}
            {showCreatureStats && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDispatchAction({
                      type: 'MANUAL_ADD_COUNTER',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      counterType: '+1/+1',
                      delta: 1,
                    });
                  }}
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                  style={{ color: 'var(--status-buff)' }}
                  title="Add +1/+1 counter"
                >
                  <Plus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDispatchAction({
                      type: 'MANUAL_ADD_COUNTER',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      counterType: '+1/+1',
                      delta: -1,
                    });
                  }}
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                  title="Remove +1/+1 counter"
                >
                  <Minus className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDispatchAction({
                  type: 'MANUAL_TOGGLE_TAP',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                });
              }}
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title={instance.tapped ? 'Untap' : 'Tap'}
            >
              <RotateCw className="w-3 h-3" />
            </button>
            {faceDisplay.hasMultipleFaces && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'MANUAL_TOGGLE_DFC_FACE',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                  });
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--status-warning)' }}
                title="Flip / Transform double-faced card"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            )}
            {isFullManual && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'MANUAL_CLONE_PERMANENT',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                    controllerId: myPlayerId,
                    count: 1,
                  });
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--accent-hover)' }}
                title="Create token copy of this permanent"
              >
                <Copy className="w-3 h-3" />
              </button>
            )}
            {isOwnPermanent && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setManualMenuOpen(false);
                  setCustomGroupInput(instance.customGroup ?? '');
                  setGroupMenuOpen((prev) => !prev);
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: instance.customGroup ? 'var(--accent-hover)' : 'var(--text-muted)' }}
                title="Assign custom group"
              >
                <FolderPlus className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setGroupMenuOpen(false);
                setManualMenuOpen((prev) => !prev);
              }}
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: manualMenuOpen ? 'var(--status-warning)' : 'var(--text-muted)' }}
              title="More manual card actions"
              aria-label={`More actions for ${displayName}`}
            >
              <MoreHorizontal className="w-3 h-3" />
            </button>
          </div>
        )}

        {renderManualCardMenu()}

        {/* Custom Group Popover */}
        {groupMenuOpen && (
          <div
            className="absolute right-0 bottom-8 z-40 w-48 rounded-[var(--radius-md)] border p-2 shadow-2xl space-y-1.5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
                Custom Group
              </span>
              {instance.customGroup && (
                <button
                  type="button"
                  onClick={() => applyCustomGroup(null)}
                  className="text-[10px] underline cursor-pointer"
                  style={{ color: 'var(--status-damage)' }}
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {CUSTOM_GROUP_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => applyCustomGroup(preset)}
                  className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {preset}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                applyCustomGroup(customGroupInput);
              }}
              className="flex gap-1"
            >
              <input
                type="text"
                value={customGroupInput}
                onChange={(e) => setCustomGroupInput(e.target.value)}
                placeholder="Group name..."
                className="w-full rounded px-1.5 py-1 text-[11px] outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              />
              <button
                type="submit"
                className="rounded px-2 py-1 text-[10px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
              >
                Set
              </button>
            </form>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // MODE 2: ARENA ART TILE (Scryfall artCrop + SVG KeywordBadgeStrip + Bold P/T)
  // =========================================================================
  const tileWidthClass =
    resolvedSize === 'xs'
      ? 'w-[90px] sm:w-[98px] lg:w-[106px]'
      : resolvedSize === 'sm'
        ? 'w-[96px] sm:w-[116px] lg:w-[130px]'
        : resolvedSize === 'lg'
          ? 'w-[140px] sm:w-[164px] lg:w-[184px]'
          : 'w-[108px] sm:w-[126px] lg:w-[144px] xl:w-[154px]';

  const artHeightClass =
    resolvedSize === 'xs'
      ? 'h-[42px] sm:h-[46px] lg:h-[50px]'
      : resolvedSize === 'sm'
        ? 'h-[48px] sm:h-[56px] lg:h-[62px]'
        : resolvedSize === 'lg'
          ? 'h-[72px] sm:h-[82px] lg:h-[92px]'
          : 'h-[54px] sm:h-[66px] lg:h-[78px]';

  return (
    <div
      className={`group relative flex flex-col rounded-[var(--radius-md)] border select-none mtg-table-card ${tileWidthClass} ${
        instance.tapped ? 'mtg-card-tapped-arena opacity-80 my-1.5 sm:my-2 mx-0.5 sm:mx-1' : 'mtg-card-untapped-frame opacity-100'
      } ${isPhasedOut ? 'opacity-45 border-dashed' : ''} ${isDragOverCard ? 'ring-2 ring-sky-400' : ''} ${
        isAutoTapPreview && animationsEnabled ? 'mtg-auto-tap-preview' : ''
      } ${vfxClass}`}
      style={{
        backgroundColor: isFaceDown ? '#12101a' : 'var(--mtg-card-bg, #141821)',
        borderColor: isPhasedOut ? 'rgba(56, 189, 248, 0.72)' : borderColor,
        boxShadow,
      }}
      draggable={canDragThisCard}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onMouseEnter={() => onInspectHover(instance.instanceId)}
      onMouseLeave={() => onInspectHover(null)}
      onContextMenu={(e) => onCardContextMenu?.(e, instance)}
      {...longPress.handlers}
      data-card-id={instance.instanceId}
      data-card-style="arena"
      data-tapped={instance.tapped ? 'true' : 'false'}
      data-face-down={isFaceDown ? 'true' : 'false'}
      data-phased-out={isPhasedOut ? 'true' : 'false'}
      data-auto-tap-preview={isAutoTapPreview ? 'true' : 'false'}
      data-vfx-card={instance.instanceId}
    >
      {/* Subtle mana identity top accent */}
      <div
        className="h-0.5 w-full rounded-t-[calc(var(--radius-md)-1px)]"
        style={{ backgroundColor: accentColor }}
      />

      <button
        type="button"
        onClick={handleCardClick}
        className="flex flex-col text-left w-full focus:outline-none cursor-pointer"
      >
        {/* Title Row */}
        <div
          className="flex items-center justify-between gap-1 px-2 py-1 border-b"
          style={{ borderColor: 'rgba(255, 255, 255, 0.06)' }}
        >
          <span
            className="text-[11px] font-semibold truncate"
            style={{ color: 'var(--text-primary)' }}
            title={displayName}
          >
            {displayName}
          </span>
          {resolvedSize !== 'xs' && !isFaceDown && (
            <div className="shrink-0">
              <ManaPips manaCost={faceDisplay.manaCost} size="xs" />
            </div>
          )}
        </div>

        {/* Cropped Scryfall artCrop Frame */}
        <div
          className={`relative w-full overflow-hidden ${artHeightClass}`}
          style={{ backgroundColor: '#101319' }}
        >
          {isFaceDown ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-0.5 px-2 text-center mtg-card-back">
              <EyeOff className="w-4 h-4" style={{ color: '#e9d5ff' }} />
              <span className="text-[9px] truncate max-w-full px-1 rounded" style={{ backgroundColor: 'rgba(11, 13, 17, 0.7)', color: '#e9d5ff' }}>
                {canPrivatelyPeekFaceDown ? `👁 ${faceDisplay.name}` : 'Face-Down 2/2'}
              </span>
            </div>
          ) : artCropUrl ? (
            <img
              src={artCropUrl}
              alt={displayName}
              draggable={false}
              loading="lazy"
              className="w-full h-full object-cover object-center"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center px-2 text-center">
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                {displayTypeLine}
              </span>
            </div>
          )}

          {/* Top-left badges */}
          <div className="absolute top-1 left-1 flex items-center gap-1 flex-wrap max-w-[85%]">
            {isAutoTapPreview && (
              <span
                data-testid={`auto-tap-badge-${instance.instanceId}`}
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none shadow"
                style={{
                  backgroundColor: 'rgba(245, 158, 11, 0.96)',
                  color: '#0c0e12',
                  border: '1px solid rgba(125, 211, 252, 0.9)',
                }}
              >
                <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                Will Tap
              </span>
            )}
            {instance.isCommander && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none"
                style={{
                  backgroundColor: 'rgba(11, 13, 17, 0.86)',
                  color: 'var(--status-warning)',
                  border: '1px solid rgba(251, 191, 36, 0.45)',
                }}
              >
                <Crown className="w-2.5 h-2.5" />
                CMD
              </span>
            )}
            {instance.isToken && (
              <span
                className="rounded px-1 py-0.5 text-[9px] font-semibold uppercase leading-none"
                style={{
                  backgroundColor: 'rgba(11, 13, 17, 0.85)',
                  color: 'var(--text-secondary)',
                }}
              >
                Token
              </span>
            )}
            {isStolen && originalOwnerName && (
              <span
                className="rounded px-1 py-0.5 text-[9px] font-semibold leading-none truncate max-w-[96px]"
                style={{
                  backgroundColor: 'rgba(28, 22, 48, 0.92)',
                  color: '#c4b5fd',
                  border: '1px solid rgba(167, 139, 250, 0.45)',
                }}
                title={`Stolen from ${originalOwnerName}`}
              >
                Stolen · {originalOwnerName}
              </span>
            )}
            {isFaceDown && (
              <span
                className="rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none"
                style={{
                  backgroundColor: 'rgba(88, 28, 135, 0.92)',
                  color: '#e9d5ff',
                }}
              >
                2/2 FD
              </span>
            )}
            {isPhasedOut && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none"
                style={{
                  backgroundColor: 'rgba(12, 74, 110, 0.94)',
                  color: '#bae6fd',
                }}
              >
                <Ghost className="w-2.5 h-2.5" />
                Phased Out
              </span>
            )}
            {instance.cantUntapNextUntap && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold leading-none"
                style={{
                  backgroundColor: 'rgba(14, 116, 144, 0.92)',
                  color: '#cffafe',
                }}
              >
                <Snowflake className="w-2.5 h-2.5" />
                Frozen
              </span>
            )}
            {goadInfo?.isGoaded && (
              <span
                className="rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none"
                style={{
                  backgroundColor: 'rgba(180, 83, 9, 0.94)',
                  color: '#fef3c7',
                  border: '1px solid rgba(251, 191, 36, 0.6)',
                }}
                title="Goaded — must attack if able"
              >
                Goaded
              </span>
            )}
            {instance.tapped && (
              <span
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-semibold uppercase leading-none"
                style={{
                  backgroundColor: 'rgba(11, 13, 17, 0.88)',
                  color: 'var(--text-secondary)',
                }}
              >
                <RotateCw className="w-2.5 h-2.5" />
                Tap
              </span>
            )}
            {instance.summoningSick && showCreatureStats && !instance.tapped && (
              <span
                className="rounded px-1 py-0.5 text-[9px] leading-none"
                style={{
                  backgroundColor: 'rgba(11, 13, 17, 0.85)',
                  color: 'var(--text-muted)',
                }}
              >
                Sick
              </span>
            )}
          </div>

          {/* Combat / Targeting status */}
          {(isDraftAttacker ||
            isActiveAttacker ||
            isDraftBlocker ||
            isActiveBlocker ||
            isAttackablePlaneswalker ||
            isSelectableIncomingAttacker ||
            isTargetable) && (
            <div className="absolute bottom-1 left-1 right-12 flex items-center gap-1 flex-wrap">
              {(isDraftAttacker || isActiveAttacker) && (
                <span
                  className="inline-flex items-center gap-0.5 max-w-full rounded px-1.5 py-0.5 text-[9px] font-bold uppercase truncate"
                  style={{ backgroundColor: 'rgba(225, 29, 72, 0.94)', color: '#fff' }}
                  title={resolvedAttackTargetLabel ? `Attacking ${resolvedAttackTargetLabel}` : 'Attacking'}
                >
                  <Swords className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">
                    {resolvedAttackTargetLabel ? `→ ${resolvedAttackTargetLabel}` : 'ATK'}
                  </span>
                  {activeBlockerCount > 0 && (
                    <span className="ml-0.5 rounded bg-blue-950/80 px-1 text-[8px] text-sky-200 shrink-0">
                      {activeBlockerCount}B
                    </span>
                  )}
                </span>
              )}
              {(isDraftBlocker || isActiveBlocker) && (
                <span
                  className="inline-flex items-center gap-0.5 max-w-full rounded px-1.5 py-0.5 text-[9px] font-bold uppercase truncate"
                  style={{ backgroundColor: 'rgba(37, 99, 235, 0.94)', color: '#fff' }}
                  title={resolvedBlockingLabel ? `Blocking ${resolvedBlockingLabel}` : 'Blocking'}
                >
                  <Shield className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">
                    {resolvedBlockOrder ? `#${resolvedBlockOrder} ` : ''}
                    {resolvedBlockingLabel ? `→ ${resolvedBlockingLabel}` : 'BLK'}
                  </span>
                </span>
              )}
              {isAttackablePlaneswalker && !isTargetable && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                  style={{
                    backgroundColor:
                      draftedAttackersOnThisCount > 0 || isSelectedAttackTarget
                        ? 'rgba(225, 29, 72, 0.95)'
                        : 'rgba(127, 29, 29, 0.9)',
                    color: '#fff',
                  }}
                >
                  <Swords className="w-2.5 h-2.5 shrink-0" />
                  {draftedAttackersOnThisCount > 0
                    ? `ATK (${draftedAttackersOnThisCount})`
                    : isSelectedAttackTarget
                      ? 'Target PW'
                      : 'Attack PW'}
                </span>
              )}
              {isSelectableIncomingAttacker && !isTargetable && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase truncate"
                  style={
                    blockIneligibilityReason
                      ? { backgroundColor: 'rgba(17, 20, 27, 0.92)', color: 'var(--text-muted)' }
                      : { backgroundColor: 'var(--status-warning)', color: '#120909' }
                  }
                >
                  <Shield className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">
                    {blockIneligibilityReason ? blockIneligibilityReason : 'Block'}
                  </span>
                </span>
              )}
              {isTargetable && !isDraftAttacker && !isDraftBlocker && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                  style={{
                    backgroundColor: isTargeted ? 'var(--status-warning)' : 'var(--accent-primary)',
                    color: '#0c0e12',
                  }}
                >
                  <Crosshair className="w-2.5 h-2.5" />
                  {isTargeted ? 'Targeted' : 'Target'}
                </span>
              )}
            </div>
          )}

          {/* Bold bottom-right P/T Box (Always shown on Arena Art Tiles) */}
          {pt && (
            <div
              className="absolute bottom-1 right-1 flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-xs font-bold shadow"
              style={{
                backgroundColor: ptBg,
                color: ptColor,
                border: `1px solid ${ptBorder}`,
              }}
              title={`Base ${pt.basePower}/${pt.baseToughness}${
                instance.damageMarked > 0 ? ` • ${instance.damageMarked} damage marked` : ''
              }`}
            >
              <span>
                {pt.power}/{pt.toughness}
              </span>
              {instance.damageMarked > 0 && (
                <span className="text-[9px] opacity-90">(-{instance.damageMarked})</span>
              )}
            </div>
          )}

          {!pt && isPlaneswalkerType(instance.card.typeLine) && loyaltyCount !== undefined && (
            <div
              className="absolute bottom-1 right-1 rounded px-1.5 py-0.5 font-mono text-xs font-bold"
              style={{
                backgroundColor: 'rgba(11, 13, 17, 0.9)',
                color: 'var(--status-warning)',
                border: '1px solid rgba(251, 191, 36, 0.45)',
              }}
            >
              ◆ {loyaltyCount}
            </div>
          )}
        </div>

        {/* Footer: SVG KeywordBadgeStrip + Counters + Automation */}
        <div className="px-2 py-1 space-y-1">
          {keywords.length > 0 && (
            <KeywordBadgeStrip
              keywords={keywords}
              compact
              maxVisible={resolvedSize === 'xs' ? 2 : resolvedSize === 'sm' ? 3 : 5}
            />
          )}

          <div className="flex items-center justify-between gap-1 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {counterEntries.map(([counterType, amount]) => (
                <span
                  key={counterType}
                  className="rounded px-1 py-0.5 font-mono text-[9px] font-semibold leading-none"
                  style={{
                    backgroundColor:
                      counterType === '+1/+1'
                        ? 'rgba(52, 211, 153, 0.16)'
                        : counterType === '-1/-1'
                          ? 'rgba(248, 113, 113, 0.16)'
                          : 'var(--bg-elevated)',
                    color:
                      counterType === '+1/+1'
                        ? 'var(--status-buff)'
                        : counterType === '-1/-1'
                          ? 'var(--status-damage)'
                          : 'var(--text-secondary)',
                  }}
                >
                  {amount > 0 ? `+${amount}` : amount} {counterType}
                </span>
              ))}
              {attachedTargetLabel && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] leading-none truncate max-w-[116px]"
                  style={{
                    backgroundColor: 'rgba(59, 130, 246, 0.16)',
                    color: '#93c5fd',
                  }}
                  title={`Attached to ${attachedTargetLabel}`}
                >
                  <Link2 className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">{attachedTargetLabel}</span>
                </span>
              )}
              {(!isFaceDown || canPrivatelyPeekFaceDown) && instance.note && (
                <span
                  className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] leading-none truncate max-w-[120px]"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.16)',
                    color: '#fde68a',
                  }}
                  title={instance.note}
                >
                  <StickyNote className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">{instance.note}</span>
                </span>
              )}
              {charSummary.abilitiesRemoved && (
                <span
                  className="rounded px-1 py-0.5 text-[9px] font-bold uppercase leading-none"
                  style={{
                    backgroundColor: 'rgba(248, 113, 113, 0.18)',
                    color: '#fecdd3',
                  }}
                  title="Loses all abilities (manual override)"
                >
                  No Abilities
                </span>
              )}
              {charSummary.colorBadge && (
                <span
                  className="rounded px-1 py-0.5 text-[9px] font-semibold leading-none"
                  style={{
                    backgroundColor: 'rgba(244, 114, 182, 0.18)',
                    color: '#fbcfe8',
                  }}
                  title={`Color override: ${charSummary.colorBadge}`}
                >
                  {charSummary.colorBadge}
                </span>
              )}
              {charSummary.typeBadge && (
                <span
                  className="rounded px-1 py-0.5 text-[9px] font-semibold leading-none truncate max-w-full"
                  style={{
                    backgroundColor: 'rgba(34, 211, 238, 0.16)',
                    color: '#a5f3fc',
                  }}
                  title={`Type override: ${effTypeLine}`}
                >
                  {charSummary.typeBadge}
                </span>
              )}
              {instance.customGroup && (
                <span
                  className="rounded px-1 py-0.5 text-[9px] leading-none"
                  style={{
                    backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.14))',
                    color: 'var(--accent-hover)',
                  }}
                >
                  {instance.customGroup}
                </span>
              )}
            </div>
          </div>
        </div>
      </button>

      {/* Unobtrusive touch ⋯ trigger on Arena Art Tiles (<lg) — sibling of primary button for clean HTML semantics */}
      {onCardContextMenu && resolvedSize !== 'xs' && (showManualQuickBar || isFullManual) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onCardContextMenu(
              createTouchContextEvent(rect.left, rect.bottom + 4),
              instance,
            );
          }}
          className="lg:hidden absolute top-7 right-1 z-20 inline-flex items-center justify-center w-5 h-5 rounded-full border shadow-md cursor-pointer"
          style={{
            backgroundColor: 'rgba(13, 16, 23, 0.88)',
            borderColor: isFullManual ? 'rgba(251, 191, 36, 0.55)' : 'rgba(255, 255, 255, 0.24)',
            color: isFullManual ? 'var(--status-warning)' : 'var(--text-primary)',
          }}
          aria-label={`Card actions menu for ${displayName}`}
          title="Card actions (or long-press card)"
        >
          <MoreHorizontal className="w-3 h-3" />
        </button>
      )}

      {/* Own permanent quick action strip (also enabled on any permanent in Full Manual mode) */}
      {showManualQuickBar && resolvedSize !== 'xs' && (isFullManual || resolvedSize !== 'sm') && (
        <div
          className="flex items-center justify-between gap-1 px-1.5 py-1 border-t"
          style={{
            borderColor: 'rgba(255, 255, 255, 0.06)',
            backgroundColor: 'rgba(11, 13, 17, 0.45)',
            borderBottomLeftRadius: 'calc(var(--radius-md) - 1px)',
            borderBottomRightRadius: 'calc(var(--radius-md) - 1px)',
          }}
        >
          <div className="flex items-center gap-1">
            {isOwnPermanent && canTapForMana && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'TAP_FOR_MANA',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                  });
                }}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'rgba(34, 197, 94, 0.14)',
                  color: 'var(--status-success)',
                }}
                title="Tap for mana"
              >
                <Zap className="w-2.5 h-2.5" />
                Mana
              </button>
            )}
            {isOwnPermanent && canActivate && !canTapForMana && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'ACTIVATE_ABILITY',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                  });
                }}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer"
                style={{
                  backgroundColor: 'rgba(59, 130, 246, 0.14)',
                  color: 'var(--accent-hover)',
                }}
                title="Activate ability"
              >
                <Sparkles className="w-2.5 h-2.5" />
                Use
              </button>
            )}
          </div>

          <div className="flex items-center gap-0.5">
            {showCreatureStats && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDispatchAction({
                      type: 'MANUAL_ADD_COUNTER',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      counterType: '+1/+1',
                      delta: 1,
                    });
                  }}
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                  style={{ color: 'var(--status-buff)' }}
                  title="Add +1/+1 counter"
                >
                  <Plus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDispatchAction({
                      type: 'MANUAL_ADD_COUNTER',
                      playerId: myPlayerId,
                      instanceId: instance.instanceId,
                      counterType: '+1/+1',
                      delta: -1,
                    });
                  }}
                  className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                  title="Remove +1/+1 counter"
                >
                  <Minus className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDispatchAction({
                  type: 'MANUAL_TOGGLE_TAP',
                  playerId: myPlayerId,
                  instanceId: instance.instanceId,
                });
              }}
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title={instance.tapped ? 'Untap' : 'Tap'}
            >
              <RotateCw className="w-3 h-3" />
            </button>
            {faceDisplay.hasMultipleFaces && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'MANUAL_TOGGLE_DFC_FACE',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                  });
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--status-warning)' }}
                title="Flip / Transform double-faced card"
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            )}
            {isFullManual && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDispatchAction({
                    type: 'MANUAL_CLONE_PERMANENT',
                    playerId: myPlayerId,
                    instanceId: instance.instanceId,
                    controllerId: myPlayerId,
                    count: 1,
                  });
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--accent-hover)' }}
                title="Create token copy of this permanent"
              >
                <Copy className="w-3 h-3" />
              </button>
            )}
            {isOwnPermanent && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setManualMenuOpen(false);
                  setCustomGroupInput(instance.customGroup ?? '');
                  setGroupMenuOpen((prev) => !prev);
                }}
                className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                style={{ color: instance.customGroup ? 'var(--accent-hover)' : 'var(--text-muted)' }}
                title="Assign to custom battlefield group"
              >
                <FolderPlus className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setGroupMenuOpen(false);
                setManualMenuOpen((prev) => !prev);
              }}
              className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: manualMenuOpen ? 'var(--status-warning)' : 'var(--text-muted)' }}
              title="More manual card actions"
              aria-label={`More actions for ${displayName}`}
            >
              <MoreHorizontal className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {renderManualCardMenu()}

      {/* Inline custom group popover */}
      {groupMenuOpen && (
        <div
          className="absolute right-0 bottom-8 z-40 w-48 rounded-[var(--radius-md)] border p-2 shadow-xl space-y-1.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase" style={{ color: 'var(--text-secondary)' }}>
              Custom Group
            </span>
            {instance.customGroup && (
              <button
                type="button"
                onClick={() => applyCustomGroup(null)}
                className="text-[10px] underline cursor-pointer"
                style={{ color: 'var(--status-damage)' }}
              >
                Clear
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1">
            {CUSTOM_GROUP_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => applyCustomGroup(preset)}
                className="rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {preset}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyCustomGroup(customGroupInput);
            }}
            className="flex gap-1"
          >
            <input
              type="text"
              value={customGroupInput}
              onChange={(e) => setCustomGroupInput(e.target.value)}
              placeholder="Group name..."
              className="w-full rounded px-1.5 py-1 text-[11px] outline-none"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-subtle)',
              }}
            />
            <button
              type="submit"
              className="rounded px-2 py-1 text-[10px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
            >
              Set
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

/** Auto-stacked Basic Land tile displaying identical basic lands with physical tap readability & one-click tap for mana. */
export function StackedLandTile({
  instances,
  canTapForManaIds,
  autoTapPreviewIds,
  animationsEnabled = true,
  myPlayerId,
  cardStyle = 'full',
  size = 'md',
  readOnly = false,
  isTargetable = false,
  onCardDragChange,
  onInspectHover,
  onInspectPin,
  onTargetInstance,
  onCardContextMenu,
  onDispatchAction,
}: {
  instances: CardInstance[];
  canTapForManaIds: Set<string>;
  autoTapPreviewIds?: Set<string>;
  animationsEnabled?: boolean;
  myPlayerId: string;
  cardStyle?: CardDisplayStyle;
  size?: 'xs' | 'sm' | 'md';
  readOnly?: boolean;
  isTargetable?: boolean;
  onCardDragChange?: (payload: CardDragPayload | null) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onTargetInstance?: (instance: CardInstance) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onDispatchAction: (action: GameAction) => void;
}): React.JSX.Element {
  const sample = instances[0];
  const untapped = instances.filter((i) => !i.tapped);
  const tappedCount = instances.length - untapped.length;
  const allTapped = untapped.length === 0;
  const previewTapCount = autoTapPreviewIds
    ? instances.filter((i) => autoTapPreviewIds.has(i.instanceId)).length
    : 0;
  const hasAutoTapPreview = previewTapCount > 0;
  const tapCandidate = untapped.find((i) => canTapForManaIds.has(i.instanceId)) ?? untapped[0];
  const artCropUrl = getCardArtUrl(sample.card);
  const fullImgUrl = getCardFullImageUrl(sample.card);
  const manaColor: ManaColor = sample.card.producedMana?.[0] ?? sample.card.colorIdentity[0] ?? 'C';
  const accent = MANA_TOKEN_VAR[manaColor] ?? 'var(--mana-c)';

  const longPress = useTouchLongPress(
    onCardContextMenu
      ? ({ clientX, clientY }) => {
          onCardContextMenu(createTouchContextEvent(clientX, clientY), sample);
        }
      : undefined,
  );

  const handleClick = () => {
    if (longPress.consumeLongPressClick()) return;
    if (isTargetable && onTargetInstance) {
      onTargetInstance(sample);
      return;
    }
    if (!readOnly && tapCandidate && canTapForManaIds.has(tapCandidate.instanceId)) {
      onDispatchAction({
        type: 'TAP_FOR_MANA',
        playerId: myPlayerId,
        instanceId: tapCandidate.instanceId,
      });
    } else {
      onInspectPin(sample.instanceId);
    }
  };

  if (cardStyle === 'full') {
    const widthClass =
      size === 'xs'
        ? 'w-[54px] sm:w-[58px] lg:w-[62px]'
        : size === 'sm'
          ? 'w-[66px] sm:w-[72px] lg:w-[78px]'
          : 'w-[74px] sm:w-[86px] lg:w-[96px]';
    const tappedMargin = allTapped ? (size === 'xs' ? 'mx-2 lg:mx-3' : 'mx-2.5 lg:mx-4') : '';

    return (
      <div
        className={`relative inline-flex flex-col items-center select-none ${tappedMargin}`}
        draggable={!readOnly}
        onDragStart={(e) => {
          if (e.shiftKey) {
            e.preventDefault();
            return;
          }
          if (readOnly) return;
          const payload: CardDragPayload = {
            source: 'battlefield',
            instanceId: sample.instanceId,
            cardName: sample.card.name,
            isLand: true,
          };
          encodeCardDrag(e, payload);
          onCardDragChange?.(payload);
        }}
        onDragEnd={() => {
          clearCardDrag();
          onCardDragChange?.(null);
        }}
        onMouseEnter={() => onInspectHover(sample.instanceId)}
        onMouseLeave={() => onInspectHover(null)}
        onContextMenu={(e) => onCardContextMenu?.(e, sample)}
        {...longPress.handlers}
        data-card-id={sample.instanceId}
        data-card-style="full"
        data-auto-tap-preview={hasAutoTapPreview ? 'true' : 'false'}
        data-auto-tap-count={previewTapCount > 0 ? String(previewTapCount) : undefined}
      >
        <div className={`relative ${widthClass} aspect-[5/7]`}>
          {/* Only the card art rotates 90deg when tapped; stack counts & open/T pills stay crisp horizontal */}
          <button
            type="button"
            onClick={handleClick}
            className={`relative w-full h-full block rounded-[7px] overflow-hidden border mtg-table-card cursor-pointer focus:outline-none ${
              allTapped ? 'mtg-card-tapped-frame opacity-75' : 'mtg-card-untapped-frame'
            } ${hasAutoTapPreview && animationsEnabled ? 'mtg-auto-tap-preview' : ''}`}
            style={{
              backgroundColor: 'var(--mtg-card-bg, #13161d)',
              borderColor: isTargetable
                ? 'var(--accent-hover)'
                : hasAutoTapPreview
                  ? 'var(--status-warning)'
                  : untapped.length > 0
                    ? 'rgba(255, 255, 255, 0.16)'
                    : 'rgba(255, 255, 255, 0.08)',
              boxShadow: hasAutoTapPreview
                ? '0 0 0 2px rgba(251, 191, 36, 0.85), 0 0 14px rgba(56, 189, 248, 0.45)'
                : instances.length > 1
                  ? '2px 2px 0 #1c222e, 4px 4px 0 #12161e, 0 6px 16px rgba(0,0,0,0.55)'
                  : undefined,
            }}
            title={`${sample.card.name} x${instances.length} (${untapped.length} untapped, ${tappedCount} tapped)`}
          >
            {fullImgUrl ? (
              <img
                src={fullImgUrl}
                alt={sample.card.name}
                draggable={false}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full p-1.5 flex flex-col justify-between" style={{ backgroundColor: 'var(--mtg-card-bg, #151922)' }}>
                <div className="h-0.5 w-full rounded" style={{ backgroundColor: accent }} />
                <span className="text-[10px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {sample.card.name}
                </span>
                <span className="text-[9px]" style={{ color: 'var(--text-muted)' }}>
                  Basic Land
                </span>
              </div>
            )}
          </button>

          {/* Upright horizontal stack count & mana open/tapped readability badges (hug rotated card bounds cleanly) */}
          <div className="pointer-events-none absolute inset-0 z-10">
            {hasAutoTapPreview && (
              <span
                className="absolute top-6 left-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none shadow whitespace-nowrap"
                style={{
                  backgroundColor: 'rgba(245, 158, 11, 0.96)',
                  color: '#0c0e12',
                  border: '1px solid rgba(125, 211, 252, 0.9)',
                }}
              >
                <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                {size === 'xs'
                  ? previewTapCount > 1
                    ? `Tap ×${previewTapCount}`
                    : 'Tap'
                  : previewTapCount > 1
                    ? `Will Tap ×${previewTapCount}`
                    : 'Will Tap'}
              </span>
            )}
            <span
              className={`absolute ${allTapped ? 'top-3.5 -right-1.5' : 'top-1 right-1'} rounded px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none shadow whitespace-nowrap`}
              style={{
                backgroundColor: 'rgba(11, 13, 17, 0.92)',
                color: 'var(--text-primary)',
                border: '1px solid rgba(255, 255, 255, 0.18)',
              }}
            >
              x{instances.length}
            </span>

            <div
              className={`absolute ${
                allTapped ? 'bottom-3.5 -inset-x-1.5' : 'bottom-1 inset-x-1'
              } flex items-center justify-between gap-0.5`}
            >
              <span
                className="rounded px-1 py-0.5 font-mono text-[9px] font-semibold leading-none shadow whitespace-nowrap"
                style={{
                  backgroundColor: 'rgba(11, 13, 17, 0.92)',
                  color: untapped.length > 0 ? 'var(--status-buff)' : 'var(--text-muted)',
                }}
              >
                {size === 'xs' ? `${untapped.length}/${instances.length}` : `${untapped.length} open`}
              </span>
              {tappedCount > 0 && (
                <span
                  className="rounded px-1 py-0.5 font-mono text-[9px] leading-none shadow whitespace-nowrap"
                  style={{
                    backgroundColor: 'rgba(11, 13, 17, 0.9)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {tappedCount}T
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Arena Art Tile Basic Land Stack
  const widthClass =
    size === 'xs'
      ? 'w-[90px] sm:w-[98px] lg:w-[104px]'
      : size === 'sm'
        ? 'w-[98px] sm:w-[114px] lg:w-[126px]'
        : 'w-[112px] sm:w-[132px] lg:w-[148px]';
  return (
    <div
      className={`relative ${widthClass} rounded-[var(--radius-md)] border transition-all select-none mtg-table-card ${
        hasAutoTapPreview && animationsEnabled ? 'mtg-auto-tap-preview' : ''
      }`}
      draggable={!readOnly}
      onDragStart={(e) => {
        if (e.shiftKey) {
          e.preventDefault();
          return;
        }
        if (readOnly) return;
        const payload: CardDragPayload = {
          source: 'battlefield',
          instanceId: sample.instanceId,
          cardName: sample.card.name,
          isLand: true,
        };
        encodeCardDrag(e, payload);
        onCardDragChange?.(payload);
      }}
      onDragEnd={() => {
        clearCardDrag();
        onCardDragChange?.(null);
      }}
      style={{
        backgroundColor: 'var(--mtg-card-bg, #141821)',
        borderColor: isTargetable
          ? 'var(--accent-hover)'
          : hasAutoTapPreview
            ? 'var(--status-warning)'
            : untapped.length > 0
              ? 'rgba(255, 255, 255, 0.14)'
              : 'rgba(255, 255, 255, 0.06)',
        boxShadow: hasAutoTapPreview
          ? '0 0 0 2px rgba(251, 191, 36, 0.85), 0 0 14px rgba(56, 189, 248, 0.45)'
          : instances.length > 1
            ? '3px 3px 0 #1b202b, 4px 4px 0 rgba(255,255,255,0.06)'
            : undefined,
      }}
      onMouseEnter={() => onInspectHover(sample.instanceId)}
      onMouseLeave={() => onInspectHover(null)}
      onContextMenu={(e) => onCardContextMenu?.(e, sample)}
      {...longPress.handlers}
      data-card-id={sample.instanceId}
      data-card-style="arena"
      data-auto-tap-preview={hasAutoTapPreview ? 'true' : 'false'}
      data-auto-tap-count={previewTapCount > 0 ? String(previewTapCount) : undefined}
    >
      <div
        className="h-0.5 w-full rounded-t-[calc(var(--radius-md)-1px)]"
        style={{ backgroundColor: accent }}
      />
      <button
        type="button"
        onClick={handleClick}
        className="w-full text-left cursor-pointer focus:outline-none"
      >
        <div className="flex items-center justify-between px-2 py-1 border-b" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
          <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
            {sample.card.name}
          </span>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
            style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
          >
            x{instances.length}
          </span>
        </div>

        <div className="relative h-[48px] w-full overflow-hidden" style={{ backgroundColor: '#101319' }}>
          {artCropUrl ? (
            <img
              src={artCropUrl}
              alt={sample.card.name}
              draggable={false}
              loading="lazy"
              className={`w-full h-full object-cover ${allTapped ? 'opacity-45 grayscale-[30%]' : ''}`}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-[10px]" style={{ color: 'var(--text-muted)' }}>
              Basic Land
            </div>
          )}
          {hasAutoTapPreview && (
            <span
              className="absolute top-1 left-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[8px] font-bold uppercase leading-none shadow whitespace-nowrap"
              style={{
                backgroundColor: 'rgba(245, 158, 11, 0.96)',
                color: '#0c0e12',
                border: '1px solid rgba(125, 211, 252, 0.9)',
              }}
            >
              <Zap className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
              {previewTapCount > 1 ? `Will Tap ×${previewTapCount}` : 'Will Tap'}
            </span>
          )}
          <div className="absolute bottom-1 left-1 flex items-center gap-1">
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold"
              style={{
                backgroundColor: 'rgba(11, 13, 17, 0.88)',
                color: untapped.length > 0 ? 'var(--status-buff)' : 'var(--text-muted)',
              }}
            >
              {untapped.length} open
            </span>
            {tappedCount > 0 && (
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[9px]"
                style={{
                  backgroundColor: 'rgba(11, 13, 17, 0.82)',
                  color: 'var(--text-secondary)',
                }}
              >
                {tappedCount}T
              </span>
            )}
          </div>
        </div>
      </button>

      {!readOnly && size !== 'xs' && (
        <div
          className="flex items-center justify-between px-2 py-1 border-t"
          style={{
            borderColor: 'rgba(255, 255, 255, 0.06)',
            backgroundColor: 'rgba(11, 13, 17, 0.4)',
            borderBottomLeftRadius: 'calc(var(--radius-md) - 1px)',
            borderBottomRightRadius: 'calc(var(--radius-md) - 1px)',
          }}
        >
          <button
            type="button"
            disabled={!tapCandidate || !canTapForManaIds.has(tapCandidate.instanceId)}
            onClick={() => {
              if (tapCandidate) {
                onDispatchAction({
                  type: 'TAP_FOR_MANA',
                  playerId: myPlayerId,
                  instanceId: tapCandidate.instanceId,
                });
              }
            }}
            className="inline-flex items-center gap-1 text-[10px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            style={{ color: 'var(--status-success)' }}
          >
            <Zap className="w-3 h-3" />
            Tap +{'{' + manaColor + '}'}
          </button>
          <button
            type="button"
            onClick={() => onInspectPin(sample.instanceId)}
            className="text-[10px] hover:underline cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            Inspect
          </button>
        </div>
      )}
    </div>
  );
}
