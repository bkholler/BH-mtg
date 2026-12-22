import React, { useMemo, useState } from 'react';
import {
  Archive,
  BookOpen,
  Crosshair,
  Flame,
  Lock,
  Search,
  Shuffle,
  X,
} from 'lucide-react';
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
  onDispatchAction: (action: GameAction) => void;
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
  onDispatchAction,
  onClose,
}: ZoneViewerModalProps): React.JSX.Element {
  const [query, setQuery] = useState('');
  const owner = gameState.players.find((p) => p.id === playerId);
  const isOwnZone = playerId === myPlayerId;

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

  const allRedacted =
    cards.length > 0 && cards.every((c) => c.faceDown || c.card.name === 'Hidden Card');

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

  const moveCard = (instanceId: string, toZone: ZoneType, position?: 'top' | 'bottom') => {
    onDispatchAction({
      type: 'MANUAL_MOVE_CARD',
      playerId: myPlayerId,
      instanceId,
      toZone,
      position,
    });
  };

  const ZoneIcon = zone === 'library' ? BookOpen : zone === 'exile' ? Flame : Archive;
  const zoneTitle =
    zone === 'library' ? 'Library' : zone === 'exile' ? 'Exile' : 'Graveyard';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.8)', backdropFilter: 'blur(4px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[85vh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-2 px-5 py-3.5 border-b"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2">
            <ZoneIcon className="w-4 h-4" style={{ color: 'var(--accent-hover)' }} />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {owner?.name ?? 'Player'}&apos;s {zoneTitle} ({cards.length})
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {zone === 'library' && isOwnZone && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_DRAW',
                      playerId: myPlayerId,
                      targetPlayerId: myPlayerId,
                      count: 1,
                    })
                  }
                  className="rounded px-2.5 py-1 text-xs font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#fff',
                  }}
                >
                  Draw 1
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDispatchAction({
                      type: 'MANUAL_SHUFFLE_LIBRARY',
                      playerId: myPlayerId,
                      targetPlayerId: myPlayerId,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium cursor-pointer"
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
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Search Input */}
        {!allRedacted && cards.length > 0 && (
          <div className="px-5 py-2.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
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
                className="w-full rounded-[var(--radius-sm)] pl-8 pr-3 py-1.5 text-xs outline-none"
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
        <div className="flex-1 overflow-y-auto p-4">
          {cards.length === 0 ? (
            <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>
              No cards in {zoneTitle.toLowerCase()}.
            </div>
          ) : allRedacted ? (
            <div className="flex flex-col items-center justify-center py-10 text-center space-y-2">
              <Lock className="w-6 h-6" style={{ color: 'var(--text-muted)' }} />
              <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
                Hidden Library ({cards.length} cards)
              </p>
              <p className="text-xs max-w-md" style={{ color: 'var(--text-secondary)' }}>
                Library order is hidden for multiplayer privacy. Use Tabletop Assist to draw, mill, or shuffle.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredCards.map((inst, idx) => {
                const artUrl = getCardArtUrl(inst.card);
                const canTarget = isCardTargetable ? isCardTargetable(inst) : false;

                return (
                  <div
                    key={inst.instanceId}
                    onMouseEnter={() => onInspectHover(inst.instanceId)}
                    onMouseLeave={() => onInspectHover(null)}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border p-2.5 transition-colors"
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
                        } else {
                          onInspectPin(inst.instanceId);
                        }
                      }}
                      className="flex items-center gap-2.5 text-left min-w-0 flex-1 cursor-pointer"
                    >
                      {artUrl && (
                        <img
                          src={artUrl}
                          alt={inst.card.name}
                          className="w-12 h-9 rounded object-cover shrink-0"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {zone === 'library' && (
                            <span className="font-mono text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              #{idx + 1}
                            </span>
                          )}
                          <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {inst.card.name}
                          </span>
                          <ManaPips manaCost={inst.card.manaCost} size="xs" />
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                          {inst.card.typeLine}
                        </div>
                      </div>
                    </button>

                    {/* Quick Target / Tabletop Assist Move Buttons */}
                    <div className="flex items-center gap-1 flex-wrap shrink-0">
                      {canTarget && onTargetCard && (
                        <button
                          type="button"
                          onClick={() => {
                            onTargetCard(inst);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-bold uppercase cursor-pointer"
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: '#fff',
                          }}
                        >
                          <Crosshair className="w-3 h-3" />
                          Target
                        </button>
                      )}
                      {isOwnZone && (
                        <>
                          <button
                            type="button"
                            onClick={() => moveCard(inst.instanceId, 'hand')}
                            className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-subtle)',
                            }}
                          >
                            To Hand
                          </button>
                          <button
                            type="button"
                            onClick={() => moveCard(inst.instanceId, 'battlefield')}
                            className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--status-buff)',
                              border: '1px solid var(--border-subtle)',
                            }}
                          >
                            To Field
                          </button>
                          {zone !== 'exile' && (
                            <button
                              type="button"
                              onClick={() => moveCard(inst.instanceId, 'exile')}
                              className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              Exile
                            </button>
                          )}
                          {zone !== 'library' && (
                            <button
                              type="button"
                              onClick={() => moveCard(inst.instanceId, 'library', 'top')}
                              className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-muted)',
                                border: '1px solid var(--border-subtle)',
                              }}
                            >
                              Top Lib
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
