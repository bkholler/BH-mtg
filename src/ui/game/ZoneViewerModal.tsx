import React, { useMemo, useState } from 'react';
import {
  Archive,
  BookOpen,
  Crosshair,
  Eye,
  EyeOff,
  Flame,
  Lock,
  Plus,
  Search,
  Shuffle,
  X,
} from 'lucide-react';
import { canPlayerSeeFaceDownCard } from '@/engine';
import type { CardInstance, GameAction, GameState, ZoneType } from '@/types';
import { getCardArtUrl, ManaPips } from './helpers';

export interface ZoneViewerModalProps {
  gameState: GameState;
  playerId: string;
  zone: 'graveyard' | 'exile' | 'library';
  myPlayerId: string;
  isCardTargetable?: (instance: CardInstance) => boolean;
  onTargetCard?: (instance: CardInstance) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onDispatchAction: (action: GameAction) => void;
  isSpectator?: boolean;
  onClose: () => void;
}

export function ZoneViewerModal({
  gameState,
  playerId,
  zone,
  myPlayerId,
  isCardTargetable,
  onTargetCard,
  onInspectHover,
  onInspectPin,
  onCardContextMenu,
  onDispatchAction,
  isSpectator = false,
  onClose,
}: ZoneViewerModalProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [exileCounterType, setExileCounterType] = useState('time');
  const owner = gameState.players.find((p) => p.id === playerId);
  const isOwnZone = playerId === myPlayerId;
  const isFullManual = gameState.settings.rulesMode === 'full_manual';

  const instanceIds = useMemo(() => {
    if (zone === 'graveyard') {
      // Show top of graveyard first
      return [...(gameState.zones.graveyards[playerId] ?? [])].reverse();
    }
    if (zone === 'library') {
      return gameState.zones.libraries[playerId] ?? [];
    }
    return gameState.zones.exile.filter((id) => gameState.cards[id]?.ownerId === playerId);
  }, [gameState, playerId, zone]);

  const cards = useMemo(() => {
    return instanceIds
      .map((id) => gameState.cards[id])
      .filter((c): c is CardInstance => Boolean(c));
  }, [instanceIds, gameState.cards]);

  const isHiddenCardForMe = (c: CardInstance): boolean =>
    c.card.name === 'Hidden Card' ||
    (Boolean(c.faceDown) && !canPlayerSeeFaceDownCard(gameState, c, myPlayerId));

  const allRedacted = cards.length > 0 && cards.every(isHiddenCardForMe);
  const hasAnyHiddenExile = zone === 'exile' && cards.some(isHiddenCardForMe);

  const filteredCards = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return cards;
    return cards.filter((c) => {
      if (isHiddenCardForMe(c)) {
        return 'face-down card (hidden)'.includes(q);
      }
      return (
        c.card.name.toLowerCase().includes(q) ||
        c.card.typeLine.toLowerCase().includes(q) ||
        c.card.oracleText.toLowerCase().includes(q)
      );
    });
  }, [cards, query, gameState, myPlayerId]);

  const moveCard = (
    instanceId: string,
    toZone: ZoneType,
    opts?: { position?: 'top' | 'bottom'; toOwnerId?: string; tapped?: boolean; faceDown?: boolean },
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

  const ZoneIcon = zone === 'library' ? BookOpen : zone === 'exile' ? Flame : Archive;
  const zoneTitle =
    zone === 'library' ? 'Library' : zone === 'exile' ? 'Exile' : 'Graveyard';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.8)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-4xl max-h-[92dvh] sm:max-h-[85dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-2.5 sm:py-3.5 border-b shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <ZoneIcon className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
            <h2 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
              {owner?.name ?? 'Player'}&apos;s {zoneTitle} ({cards.length})
            </h2>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            {!isSpectator && zone === 'library' && (isOwnZone || isFullManual) && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_DRAW',
                      playerId: myPlayerId,
                      targetPlayerId: playerId,
                      count: 1,
                    })
                  }
                  className="rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#fff',
                  }}
                >
                  Draw 1
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDispatchAction({
                      type: 'MANUAL_PEEK_LIBRARY',
                      playerId: myPlayerId,
                      targetPlayerId: playerId,
                      zone: 'library',
                      count: 3,
                      from: 'top',
                    });
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.16)',
                    color: 'var(--status-warning)',
                    border: '1px solid rgba(251, 191, 36, 0.35)',
                  }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  Peek Top 3
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_SHUFFLE_LIBRARY',
                      playerId: myPlayerId,
                      targetPlayerId: playerId,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  Shuffle
                </button>
              </>
            )}
            {!isSpectator && zone === 'exile' && isFullManual && hasAnyHiddenExile && (
              <button
                type="button"
                onClick={() => {
                  onDispatchAction({
                    type: 'MANUAL_PEEK_LIBRARY',
                    playerId: myPlayerId,
                    targetPlayerId: playerId,
                    zone: 'exile',
                    count: 'all',
                  });
                  onClose();
                }}
                className="inline-flex items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'rgba(139, 92, 246, 0.2)',
                  color: '#e9d5ff',
                  border: '1px solid rgba(167, 139, 250, 0.45)',
                }}
              >
                <Eye className="w-3.5 h-3.5" />
                Peek Face-Down Exile
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${zoneTitle}`}
              className="p-1.5 sm:p-1 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer shrink-0"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search Input */}
        {!allRedacted && cards.length > 0 && (
          <div className="px-3 sm:px-5 py-2 sm:py-2.5 border-b shrink-0" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${zoneTitle.toLowerCase()} by name, type, or oracle text...`}
                className="w-full rounded-[var(--radius-sm)] pl-8 pr-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
              />
            </div>
          </div>
        )}

        {/* Cards List */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4">
          {cards.length === 0 ? (
            <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>
              No cards in {zoneTitle.toLowerCase()}.
            </div>
          ) : allRedacted ? (
            <div className="flex flex-col items-center justify-center py-10 text-center space-y-3">
              <Lock className="w-6 h-6" style={{ color: 'var(--text-muted)' }} />
              <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Hidden {zoneTitle} ({cards.length} cards)
              </p>
              <p className="text-xs max-w-md" style={{ color: 'var(--text-secondary)' }}>
                {zone === 'exile'
                  ? 'These exiled cards are face-down and hidden from you for multiplayer privacy.'
                  : isSpectator
                    ? 'Library order is hidden for multiplayer privacy.'
                    : 'Library order is hidden for multiplayer privacy. Peek Top N or Search Full Library below to inspect cards privately (logged transparently to the table).'}
              </p>
              {!isSpectator && zone === 'exile' && isFullManual && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onDispatchAction({
                        type: 'MANUAL_PEEK_LIBRARY',
                        playerId: myPlayerId,
                        targetPlayerId: playerId,
                        zone: 'exile',
                        count: 'all',
                      });
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(139, 92, 246, 0.2)',
                      color: '#e9d5ff',
                      border: '1px solid rgba(167, 139, 250, 0.45)',
                    }}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Peek Face-Down Exile
                  </button>
                </div>
              )}
              {!isSpectator && zone === 'library' && (
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onDispatchAction({
                        type: 'MANUAL_PEEK_LIBRARY',
                        playerId: myPlayerId,
                        targetPlayerId: playerId,
                        zone: 'library',
                        count: 3,
                        from: 'top',
                      });
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.18)',
                      color: 'var(--status-warning)',
                      border: '1px solid rgba(251, 191, 36, 0.4)',
                    }}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    Peek Top 3
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onDispatchAction({
                        type: 'MANUAL_PEEK_LIBRARY',
                        playerId: myPlayerId,
                        targetPlayerId: playerId,
                        zone: 'library',
                        count: 'all',
                        from: 'top',
                      });
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 rounded px-3 py-1.5 text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                  >
                    <Search className="w-3.5 h-3.5" />
                    Search Full Library
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {!isSpectator && zone === 'exile' && (
                <div className="flex flex-wrap items-center justify-start sm:justify-end gap-1.5 text-[10px] pb-1">
                  <span style={{ color: 'var(--text-muted)' }}>Quick Exile Counter:</span>
                  {['time', 'collection', 'void', 'cage', 'hit', 'fellowship', 'page', 'quest', 'airbent'].map((ctr) => (
                    <button
                      key={ctr}
                      type="button"
                      onClick={() => setExileCounterType(ctr)}
                      className="rounded px-2 sm:px-1.5 py-1 sm:py-0.5 min-h-[28px] sm:min-h-0 font-mono cursor-pointer"
                      style={
                        exileCounterType === ctr
                          ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                          : { backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                      }
                    >
                      {ctr}
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {filteredCards.map((inst, idx) => {
                const isHiddenCard = isHiddenCardForMe(inst);
                const artUrl = isHiddenCard ? undefined : getCardArtUrl(inst.card);
                const canTarget = isCardTargetable ? isCardTargetable(inst) : false;
                const cardCounters = Object.entries(inst.counters).filter(
                  ([k, v]) => v !== 0 && !k.startsWith('__'),
                );

                return (
                  <div
                    key={inst.instanceId}
                    onMouseEnter={() => {
                      if (!isHiddenCard) onInspectHover(inst.instanceId);
                    }}
                    onMouseLeave={() => onInspectHover(null)}
                    onContextMenu={(e) => !isHiddenCard && onCardContextMenu?.(e, inst)}
                    className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-md)] border p-2.5 transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: canTarget ? 'var(--accent-hover)' : 'var(--border-subtle)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (canTarget && onTargetCard) {
                          onTargetCard(inst);
                          onClose();
                        } else if (!isHiddenCard) {
                          onInspectPin(inst.instanceId);
                        }
                      }}
                      className="flex items-center gap-2.5 text-left min-w-0 w-full cursor-pointer"
                    >
                      {artUrl && (
                        <img
                          src={artUrl}
                          alt={inst.card.name}
                          className="w-12 h-9 rounded object-cover shrink-0"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {zone === 'library' && (
                            <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              #{idx + 1}
                            </span>
                          )}
                          {inst.faceDown && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase"
                              style={{ backgroundColor: 'rgba(88, 28, 135, 0.35)', color: '#d8b4fe' }}
                            >
                              <EyeOff className="w-2.5 h-2.5" />
                              Face-Down
                            </span>
                          )}
                          <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {isHiddenCard ? 'Face-Down Card (Hidden)' : inst.card.name}
                          </span>
                          {!isHiddenCard && <ManaPips manaCost={inst.card.manaCost} size="xs" />}
                          {cardCounters.map(([k, v]) => (
                            <span
                              key={k}
                              className="rounded px-1 py-0.5 font-mono text-[9px] font-bold"
                              style={{ backgroundColor: 'rgba(251, 191, 36, 0.16)', color: 'var(--status-warning)' }}
                            >
                              {v} {k}
                            </span>
                          ))}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                          {isHiddenCard ? 'Private face-down card' : inst.card.typeLine}
                        </div>
                      </div>
                    </button>

                    {/* Quick Target / Full Manual Zone Move Buttons (hidden in read-only Spectator Mode) */}
                    {!isSpectator && (
                    <div className="flex items-center gap-1 flex-wrap">
                      {canTarget && onTargetCard && (
                        <button
                          type="button"
                          onClick={() => {
                            onTargetCard(inst);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 rounded px-2 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-bold uppercase cursor-pointer"
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: '#fff',
                          }}
                        >
                          <Crosshair className="w-3 h-3" />
                          Target
                        </button>
                      )}
                      {!isHiddenCard && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              moveCard(inst.instanceId, 'battlefield', { toOwnerId: myPlayerId })
                            }
                            className="rounded px-2 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--status-buff)',
                              border: '1px solid var(--border-subtle)',
                            }}
                            title="Put onto Battlefield under your control"
                          >
                            {isOwnZone ? 'To Field' : 'My Field'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              moveCard(inst.instanceId, 'battlefield', {
                                toOwnerId: myPlayerId,
                                tapped: true,
                              })
                            }
                            className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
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
                            onClick={() =>
                              moveCard(inst.instanceId, 'battlefield', {
                                toOwnerId: myPlayerId,
                                faceDown: true,
                              })
                            }
                            className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: '#c4b5fd',
                              border: '1px solid var(--border-subtle)',
                            }}
                            title="Put onto Battlefield face-down (2/2)"
                          >
                            2/2 FD
                          </button>
                          <button
                            type="button"
                            onClick={() => moveCard(inst.instanceId, 'stack')}
                            className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'rgba(59, 130, 246, 0.14)',
                              color: 'var(--accent-hover)',
                              border: '1px solid rgba(59, 130, 246, 0.35)',
                            }}
                            title="Put on Stack"
                          >
                            Stack
                          </button>
                          <button
                            type="button"
                            onClick={() => moveCard(inst.instanceId, 'hand')}
                            className="rounded px-2 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-subtle)',
                            }}
                          >
                            To Hand
                          </button>
                          {zone !== 'graveyard' && (
                            <button
                              type="button"
                              onClick={() => moveCard(inst.instanceId, 'graveyard')}
                              className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              GY
                            </button>
                          )}
                          {zone !== 'exile' && (
                            <button
                              type="button"
                              onClick={() => moveCard(inst.instanceId, 'exile')}
                              className="rounded px-2 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--status-warning)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              Exile
                            </button>
                          )}
                          {zone !== 'exile' && (
                            <button
                              type="button"
                              onClick={() =>
                                moveCard(inst.instanceId, 'exile', { faceDown: true })
                              }
                              className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: '#c4b5fd',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              Exile FD
                            </button>
                          )}
                          {zone !== 'library' && (
                            <button
                              type="button"
                              onClick={() =>
                                moveCard(inst.instanceId, 'library', { position: 'top' })
                              }
                              className="rounded px-2 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-muted)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              Top Lib
                            </button>
                          )}
                          {zone !== 'library' && (
                            <button
                              type="button"
                              onClick={() =>
                                moveCard(inst.instanceId, 'library', { position: 'bottom' })
                              }
                              className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-muted)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              Bot Lib
                            </button>
                          )}
                          {inst.isCommander && (
                            <button
                              type="button"
                              onClick={() => moveCard(inst.instanceId, 'command')}
                              className="rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-semibold cursor-pointer"
                              style={{
                                backgroundColor: 'rgba(251, 191, 36, 0.16)',
                                color: 'var(--status-warning)',
                                border: '1px solid rgba(251, 191, 36, 0.35)',
                              }}
                            >
                              Command
                            </button>
                          )}
                          {!isSpectator && zone === 'exile' && (
                            <button
                              type="button"
                              onClick={() =>
                                onDispatchAction({
                                  type: 'MANUAL_ADD_COUNTER',
                                  playerId: myPlayerId,
                                  instanceId: inst.instanceId,
                                  counterType: exileCounterType,
                                  delta: 1,
                                })
                              }
                              className="inline-flex items-center gap-0.5 rounded px-2 sm:px-1.5 py-1.5 sm:py-1 min-h-[30px] sm:min-h-0 text-[10px] font-mono font-semibold cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--status-warning)',
                                border: '1px solid var(--border-subtle)',
                              }}
                              title={`Add +1 ${exileCounterType} counter`}
                            >
                              <Plus className="w-2.5 h-2.5" />
                              {exileCounterType}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
