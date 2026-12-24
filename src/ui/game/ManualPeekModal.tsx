import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  Search,
  Shuffle,
  X,
} from 'lucide-react';
import type { CardInstance, GameAction, GameState, PeekSession, ZoneType } from '@/types';
import { getCardArtUrl, ManaPips } from './helpers';

export interface ManualPeekModalProps {
  gameState: GameState;
  peek: PeekSession;
  myPlayerId: string;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onDismissLocal?: () => void;
  onDispatchAction: (action: GameAction) => void;
}

/**
 * Interactive non-blocking Scry / Peek / Search panel driven by `gameState.activePeeks`.
 * Works for YOUR library/hand/exile OR ANY OPPONENT'S library/hand/exile (Maralen, Evelyn,
 * Bribery, Etali, Gonti, Opposition Agent, Thoughtseize, Brainstorm, Ponder, Scry, Surveil).
 */
export function ManualPeekModal({
  gameState,
  peek,
  myPlayerId,
  onInspectHover,
  onInspectPin,
  onDismissLocal,
  onDispatchAction,
}: ManualPeekModalProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [orderedIds, setOrderedIds] = useState<string[]>(peek.cardInstanceIds);

  const isViewer = peek.viewerPlayerId === myPlayerId;
  const targetPlayer = gameState.players.find((p) => p.id === peek.targetPlayerId);
  const viewerPlayer = gameState.players.find((p) => p.id === peek.viewerPlayerId);

  const validPeekIds = useMemo(
    () =>
      peek.cardInstanceIds.filter((id) => {
        const c = gameState.cards[id];
        if (!c) return false;
        return c.zone === peek.zone && (peek.zone === 'exile' || c.ownerId === peek.targetPlayerId);
      }),
    [peek.cardInstanceIds, peek.zone, peek.targetPlayerId, gameState.cards],
  );
  const validPeekKey = validPeekIds.join(',');

  // Keep local top-order state in sync whenever cards are moved out of the peeked zone
  // or a new peek starts (works for both host state and redacted multiplayer views).
  useEffect(() => {
    setOrderedIds(validPeekIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peek.id, validPeekKey]);

  const cards = useMemo(() => {
    return orderedIds
      .map((id) => gameState.cards[id])
      .filter((c): c is CardInstance => Boolean(c));
  }, [orderedIds, gameState.cards]);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter(
      (c) =>
        c.card.name.toLowerCase().includes(q) ||
        c.card.typeLine.toLowerCase().includes(q) ||
        c.card.oracleText.toLowerCase().includes(q),
    );
  }, [cards, query]);

  const canReorderTop =
    isViewer &&
    peek.zone === 'library' &&
    peek.from !== 'bottom' &&
    cards.length > 1 &&
    cards.length <= 15 &&
    !query.trim();

  const moveOrder = (idx: number, delta: -1 | 1) => {
    setOrderedIds((prev) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  };

  const handleApplyTopOrder = () => {
    onDispatchAction({
      type: 'MANUAL_REORDER_LIBRARY_TOP',
      playerId: myPlayerId,
      targetPlayerId: peek.targetPlayerId,
      topOrderIds: orderedIds,
    });
  };

  const moveCard = (
    instanceId: string,
    toZone: ZoneType,
    opts?: { toOwnerId?: string; position?: 'top' | 'bottom'; tapped?: boolean; faceDown?: boolean },
  ) => {
    onDispatchAction({
      type: 'MANUAL_MOVE_CARD',
      playerId: myPlayerId,
      instanceId,
      toZone,
      toOwnerId: opts?.toOwnerId,
      position: opts?.position,
      tapped: opts?.tapped,
      faceDown: opts?.faceDown,
    });
  };

  const closePeek = (shuffleAfter = false) => {
    onDispatchAction({
      type: 'MANUAL_CLOSE_PEEK',
      playerId: myPlayerId,
      peekId: peek.id,
      shuffleAfter,
    });
  };

  const zoneLabel =
    peek.zone === 'library'
      ? peek.from === 'bottom'
        ? 'Bottom of Library'
        : 'Library'
      : peek.zone === 'hand'
        ? 'Hand'
        : 'Exile';

  return (
    <div
      role="dialog"
      aria-label={`Peek ${targetPlayer?.name ?? 'Player'}'s ${zoneLabel}`}
      className="fixed left-2 right-2 bottom-2 sm:left-auto sm:bottom-4 sm:right-4 lg:right-[360px] z-50 w-auto sm:w-[min(calc(100vw-2rem),660px)] max-w-[calc(100vw-1rem)] max-h-[82dvh] sm:max-h-[76dvh] flex flex-col rounded-[var(--radius-lg)] border shadow-2xl overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--status-warning)',
        marginBottom: 'env(safe-area-inset-bottom)',
      }}
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-b shrink-0"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Eye className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
          <div className="min-w-0">
            <h3 className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {isViewer ? 'Peeking' : `${viewerPlayer?.name ?? 'Player'} Revealed`}:{' '}
              {targetPlayer?.name ?? 'Player'}&apos;s {zoneLabel} ({cards.length})
            </h3>
            <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
              {peek.revealToAll ? 'Visible to entire table' : 'Private peek — only you see these cards'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canReorderTop && (
            <button
              type="button"
              onClick={handleApplyTopOrder}
              className="inline-flex items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'rgba(52, 211, 153, 0.16)',
                color: 'var(--status-buff)',
                border: '1px solid rgba(52, 211, 153, 0.35)',
              }}
              title="Apply new top-of-library order"
            >
              <Check className="w-3 h-3" />
              Apply Top Order
            </button>
          )}
          {isViewer && peek.zone === 'library' && (
            <button
              type="button"
              onClick={() => closePeek(true)}
              className="inline-flex items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-strong)',
              }}
            >
              <Shuffle className="w-3 h-3" />
              Done &amp; Shuffle
            </button>
          )}
          {isViewer ? (
            <button
              type="button"
              onClick={() => closePeek(false)}
              className="inline-flex items-center gap-1 rounded px-3 sm:px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
            >
              <X className="w-3 h-3" />
              Done
            </button>
          ) : (
            onDismissLocal && (
              <button
                type="button"
                onClick={onDismissLocal}
                className="inline-flex items-center gap-1 rounded px-3 sm:px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-strong)',
                }}
              >
                <X className="w-3 h-3" />
                Hide
              </button>
            )
          )}
        </div>
      </div>

      {/* Search filter */}
      {cards.length > 4 && (
        <div className="px-3 sm:px-4 py-2 border-b shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter peeked cards by name, type, or text..."
              className="w-full rounded-[var(--radius-sm)] pl-8 pr-3 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-subtle)',
              }}
            />
          </div>
        </div>
      )}

      {/* Cards list */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 sm:p-3">
        {filteredCards.length === 0 ? (
          <div className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No remaining cards in this peek view.
          </div>
        ) : (
          <div className={canReorderTop ? 'space-y-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-2'}>
          {filteredCards.map((inst, idx) => {
            const artUrl = getCardArtUrl(inst.card);
            return (
              <div
                key={inst.instanceId}
                onMouseEnter={() => onInspectHover(inst.instanceId)}
                onMouseLeave={() => onInspectHover(null)}
                className="flex flex-col justify-between gap-2 rounded-[var(--radius-sm)] border p-2.5 sm:p-2"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {canReorderTop && (
                    <div className="flex flex-col gap-1 sm:gap-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveOrder(idx, -1)}
                        className="p-1.5 sm:p-0.5 min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded disabled:opacity-30 cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                        title="Move closer to top"
                      >
                        <ArrowUp className="w-3 h-3 sm:w-2.5 sm:h-2.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === filteredCards.length - 1}
                        onClick={() => moveOrder(idx, 1)}
                        className="p-1.5 sm:p-0.5 min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded disabled:opacity-30 cursor-pointer"
                        style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                        title="Move lower"
                      >
                        <ArrowDown className="w-3 h-3 sm:w-2.5 sm:h-2.5" />
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => onInspectPin(inst.instanceId)}
                    className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
                  >
                    {artUrl && (
                      <img
                        src={artUrl}
                        alt={inst.card.name}
                        className="w-10 h-7 rounded object-cover shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          #{idx + 1}
                        </span>
                        <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {inst.card.name}
                        </span>
                        <ManaPips manaCost={inst.card.manaCost} size="xs" />
                      </div>
                      <div className="text-[10px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {inst.card.typeLine}
                      </div>
                    </div>
                  </button>
                </div>

                {/* 1-click destination buttons */}
                <div className="flex items-center gap-1 flex-wrap">
                  <button
                    type="button"
                    onClick={() =>
                      moveCard(inst.instanceId, 'hand', { toOwnerId: inst.ownerId })
                    }
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                    title="Move to owner's Hand"
                  >
                    Hand
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      moveCard(inst.instanceId, 'battlefield', { toOwnerId: myPlayerId })
                    }
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(52, 211, 153, 0.14)',
                      color: 'var(--status-buff)',
                      border: '1px solid rgba(52, 211, 153, 0.35)',
                    }}
                    title="Put onto Battlefield under your control"
                  >
                    Field
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      moveCard(inst.instanceId, 'battlefield', {
                        toOwnerId: myPlayerId,
                        tapped: true,
                      })
                    }
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                    title="Put onto Battlefield tapped"
                  >
                    Tapped
                  </button>
                  <button
                    type="button"
                    onClick={() => moveCard(inst.instanceId, 'stack')}
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(59, 130, 246, 0.16)',
                      color: 'var(--accent-hover)',
                      border: '1px solid rgba(59, 130, 246, 0.35)',
                    }}
                    title="Put onto Stack"
                  >
                    Stack
                  </button>
                  <button
                    type="button"
                    onClick={() => moveCard(inst.instanceId, 'graveyard')}
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    GY
                  </button>
                  <button
                    type="button"
                    onClick={() => moveCard(inst.instanceId, 'exile')}
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--status-warning)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    Exile
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      moveCard(inst.instanceId, 'exile', { faceDown: true })
                    }
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.14)',
                      color: 'var(--status-warning)',
                      border: '1px solid rgba(251, 191, 36, 0.35)',
                    }}
                    title="Exile face-down (privately visible to you)"
                  >
                    Exile FD
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      moveCard(inst.instanceId, 'library', { position: 'top' })
                    }
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-muted)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    Top
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      moveCard(inst.instanceId, 'library', { position: 'bottom' })
                    }
                    className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-muted)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    Bottom
                  </button>
                </div>
              </div>
            );
          })}
          </div>
        )}
      </div>
    </div>
  );
}
