import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  GripVertical,
  Layers,
  Sparkles,
} from 'lucide-react';
import type { GameAction, GameState, PendingTriggerOrder, StackItem } from '@/types';
import { getCardArtUrl } from './helpers';

export interface TriggerOrderModalProps {
  gameState: GameState;
  pending: PendingTriggerOrder;
  myPlayerId: string;
  onDispatchAction: (action: GameAction) => void;
}

/**
 * MTG Arena-style APNAP simultaneous trigger ordering modal.
 * Displays triggers visually from TOP (Resolves First) -> BOTTOM (Resolves Last),
 * supporting HTML5 drag-and-drop AND mobile-friendly Up/Down arrow buttons plus 1-click Auto-Order.
 */
export function TriggerOrderModal({
  gameState,
  pending,
  myPlayerId,
  onDispatchAction,
}: TriggerOrderModalProps): React.JSX.Element {
  // Visual list order: index 0 = TOP of stack (Resolves FIRST), last index = BOTTOM (Resolves LAST).
  // Engine `pending.items` is stored bottom-to-top (stack push order), so reverse for visual LIFO display.
  const [visualIds, setVisualIds] = useState<string[]>(() =>
    [...pending.items].reverse().map((i) => i.id),
  );
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [peekingBoard, setPeekingBoard] = useState(false);

  const latestPendingItemsRef = useRef(pending.items);
  latestPendingItemsRef.current = pending.items;
  const lastResetPendingIdRef = useRef(pending.id);

  // Key resets strictly on `pending.id` so unrelated room updates (chat, presence, auto-pass)
  // never wipe in-progress reordering or force-close "Peek Board".
  useEffect(() => {
    if (lastResetPendingIdRef.current === pending.id) return;
    lastResetPendingIdRef.current = pending.id;
    setVisualIds([...latestPendingItemsRef.current].reverse().map((i) => i.id));
    setDraggingId(null);
    setDragOverId(null);
    setPeekingBoard(false);
  }, [pending.id]);

  const canAct = pending.controllerId === myPlayerId;
  const controllerName =
    gameState.players.find((p) => p.id === pending.controllerId)?.name ?? 'Player';

  if (!canAct) {
    return (
      <div
        data-testid="trigger-order-waiting"
        className="fixed top-14 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100vw-1rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-1.5 shadow-lg text-xs flex items-center gap-2"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <span
          className="w-2 h-2 rounded-full animate-pulse shrink-0"
          style={{ backgroundColor: 'var(--accent-primary)' }}
        />
        <span className="truncate">
          Waiting for <strong>{controllerName}</strong> to order {pending.items.length} simultaneous triggers...
        </span>
      </div>
    );
  }

  if (peekingBoard) {
    return (
      <div
        className="fixed bottom-3 right-3 sm:bottom-5 sm:right-auto sm:left-1/2 sm:-translate-x-1/2 z-40 max-w-[calc(100vw-1.5rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-2 shadow-2xl flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 text-xs"
        style={{
          backgroundColor: 'rgba(17, 20, 27, 0.94)',
          borderColor: 'var(--accent-primary)',
          color: 'var(--text-primary)',
          marginBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <Eye className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
        <span className="min-w-0 truncate max-w-[220px] sm:max-w-[320px]">
          Peeking at board — <strong>Order {pending.items.length} Triggers</strong>
        </span>
        <button
          type="button"
          onClick={() => setPeekingBoard(false)}
          className="rounded-full px-3 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-semibold cursor-pointer shrink-0"
          style={{ backgroundColor: 'var(--accent-primary)', color: '#ffffff' }}
        >
          Return to Triggers
        </button>
      </div>
    );
  }

  const itemById = new Map<string, StackItem>(pending.items.map((item) => [item.id, item]));
  const orderedVisualItems = visualIds
    .map((id) => itemById.get(id))
    .filter((item): item is StackItem => Boolean(item));

  const moveItem = (index: number, delta: -1 | 1) => {
    setVisualIds((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, moved);
      return copy;
    });
  };

  const reorderByDrop = (sourceId: string, targetId: string) => {
    if (!sourceId || sourceId === targetId) return;
    setVisualIds((prev) => {
      const fromIdx = prev.indexOf(sourceId);
      const toIdx = prev.indexOf(targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy;
    });
  };

  const handleConfirm = () => {
    // Convert visual top-to-bottom order into engine bottom-to-top LIFO stack push order:
    // index 0 pushed first (Bottom / Resolves Last) -> last index pushed last (Top / Resolves First).
    const bottomToTopIds = [...visualIds].reverse();
    onDispatchAction({
      type: 'ORDER_TRIGGERS',
      playerId: myPlayerId,
      orderedItemIds: bottomToTopIds,
    });
  };

  const handleAutoOrder = () => {
    onDispatchAction({
      type: 'ORDER_TRIGGERS',
      playerId: myPlayerId,
      orderedItemIds: pending.items.map((i) => i.id),
      autoOrder: true,
    });
  };

  const formatTargetSummary = (item: StackItem): string | null => {
    if (!item.targets || item.targets.length === 0) return null;
    const names = item.targets.map((t) => {
      if (t.type === 'card') {
        return gameState.cards[t.instanceId]?.card.name ?? t.instanceId;
      }
      if (t.type === 'player') {
        return gameState.players.find((p) => p.id === t.playerId)?.name ?? t.playerId;
      }
      return gameState.stack.find((s) => s.id === t.stackItemId)?.cardName ?? t.stackItemId;
    });
    return `Target: ${names.join(', ')}`;
  };

  return (
    <div
      data-testid="trigger-order-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Order Simultaneous Triggers"
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.8)', backdropFilter: 'blur(4px)' }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-xl max-h-[92dvh] sm:max-h-[85dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
      >
        {/* Header */}
        <div
          className="px-3 sm:px-5 py-2.5 sm:py-3.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Layers className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                Order Simultaneous Triggers ({orderedVisualItems.length})
              </h2>
              <p className="text-[11px] sm:text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                Drag rows or use arrows. Top of stack resolves first (LIFO).
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPeekingBoard(true)}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
            title="Temporarily hide this dialog to inspect the battlefield"
          >
            <Eye className="w-3 h-3" />
            Peek Board
          </button>
        </div>

        {/* Stack Direction Legend */}
        <div
          className="px-3 sm:px-5 py-1.5 border-b flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider shrink-0"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <span style={{ color: 'var(--status-success)' }}>
            ▲ Resolves First (Top)
          </span>
          <span style={{ color: 'var(--text-muted)' }}>
            Resolves Last (Bottom) ▼
          </span>
        </div>

        {/* Reorderable Trigger List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-2">
          {orderedVisualItems.map((item, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === orderedVisualItems.length - 1;
            const sourceCard = item.card ?? gameState.cards[item.sourceInstanceId]?.card;
            const artUrl = sourceCard ? getCardArtUrl(sourceCard) : undefined;
            const targetSummary = formatTargetSummary(item);
            const isDragging = draggingId === item.id;
            const isDragOver = dragOverId === item.id && draggingId !== item.id;

            return (
              <div
                key={item.id}
                data-testid={`trigger-order-item-${item.id}`}
                draggable
                onDragStart={(e) => {
                  setDraggingId(item.id);
                  e.dataTransfer.effectAllowed = 'move';
                  try {
                    e.dataTransfer.setData('text/plain', item.id);
                  } catch {
                    // Ignore jsdom or sandboxed drag transfer restrictions
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverId !== item.id) {
                    setDragOverId(item.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverId === item.id) setDragOverId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const droppedId = draggingId || e.dataTransfer.getData('text/plain');
                  if (droppedId) {
                    reorderByDrop(droppedId, item.id);
                  }
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                className="flex items-center gap-2 sm:gap-2.5 rounded-[var(--radius-md)] border p-2 sm:p-2.5 transition-all select-none"
                style={{
                  backgroundColor: isFirst
                    ? 'rgba(34, 197, 94, 0.08)'
                    : 'var(--bg-elevated)',
                  borderColor: isDragOver
                    ? 'var(--accent-primary)'
                    : isFirst
                      ? 'rgba(34, 197, 94, 0.45)'
                      : 'var(--border-subtle)',
                  opacity: isDragging ? 0.55 : 1,
                }}
              >
                {/* Drag Handle + Rank */}
                <div className="flex flex-col items-center justify-center gap-0.5 shrink-0 cursor-grab active:cursor-grabbing">
                  <GripVertical className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
                  <span
                    className="font-mono text-[10px] font-bold"
                    style={{ color: isFirst ? 'var(--status-success)' : 'var(--text-muted)' }}
                  >
                    #{idx + 1}
                  </span>
                </div>

                {/* Card Art Thumbnail */}
                {artUrl && (
                  <img
                    src={artUrl}
                    alt=""
                    className="w-9 h-9 sm:w-11 sm:h-11 rounded-[var(--radius-sm)] object-cover shrink-0 border"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  />
                )}

                {/* Trigger Info */}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="text-xs sm:text-[13px] font-semibold truncate"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      {item.cardName}
                    </span>
                    {isFirst && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide shrink-0"
                        style={{
                          backgroundColor: 'rgba(34, 197, 94, 0.2)',
                          color: 'var(--status-success)',
                        }}
                      >
                        Resolves First (Top)
                      </span>
                    )}
                    {isLast && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          color: 'var(--text-muted)',
                          border: '1px solid var(--border-subtle)',
                        }}
                      >
                        Resolves Last (Bottom)
                      </span>
                    )}
                  </div>
                  {item.abilityText && (
                    <p
                      className="text-[11px] leading-snug line-clamp-2 mt-0.5"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {item.abilityText}
                    </p>
                  )}
                  {targetSummary && (
                    <p className="text-[10px] mt-0.5 truncate" style={{ color: 'var(--accent-hover)' }}>
                      {targetSummary}
                    </p>
                  )}
                </div>

                {/* Mobile-Friendly Up / Down Controls */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={isFirst}
                    onClick={() => moveItem(idx, -1)}
                    aria-label={`Move ${item.cardName} up (resolve earlier)`}
                    className="inline-flex items-center justify-center rounded-[var(--radius-sm)] min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] border transition-colors disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      borderColor: 'var(--border-subtle)',
                    }}
                    title="Move up (resolve earlier)"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => moveItem(idx, 1)}
                    aria-label={`Move ${item.cardName} down (resolve later)`}
                    className="inline-flex items-center justify-center rounded-[var(--radius-sm)] min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] border transition-colors disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      borderColor: 'var(--border-subtle)',
                    }}
                    title="Move down (resolve later)"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div
          className="px-3 sm:px-5 py-2.5 sm:py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={handleAutoOrder}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-strong)',
            }}
            title="Immediately stack all triggers in default APNAP order"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Auto-Order
          </button>

          <button
            type="button"
            onClick={handleConfirm}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#ffffff',
            }}
          >
            <Check className="w-3.5 h-3.5" />
            Confirm Stack Order
          </button>
        </div>
      </div>
    </div>
  );
}
