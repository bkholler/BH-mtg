import React, { useEffect, useState } from 'react';
import { BookOpen, Eye, EyeOff, Flame, Search, Shuffle, X } from 'lucide-react';
import type { GameAction, GameState } from '@/types';

export interface LibraryContextMenuState {
  targetPlayerId: string;
  x: number;
  y: number;
}

export interface LibraryContextMenuProps {
  gameState: GameState;
  menu: LibraryContextMenuState;
  myPlayerId: string;
  onClose: () => void;
  onDispatchAction: (action: GameAction) => void;
}

/**
 * Cockatrice-style right-click context menu for ANY player's Library pile:
 * Draw 1 / Draw N / Mill N / Peek Top N / Peek Bottom N / Search Full Library /
 * Exile Top N (Face-Up & Face-Down) / Reveal Top Card / Shuffle.
 */
export function LibraryContextMenu({
  gameState,
  menu,
  myPlayerId,
  onClose,
  onDispatchAction,
}: LibraryContextMenuProps): React.JSX.Element | null {
  const [count, setCount] = useState(3);
  const targetPlayer = gameState.players.find((p) => p.id === menu.targetPlayerId);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!targetPlayer) return null;

  const libLen = gameState.zones.libraries[targetPlayer.id]?.length ?? 0;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.max(8, Math.min(menu.x, vw - 244));
  const top = Math.max(8, Math.min(menu.y, vh - 360));

  const run = (action: GameAction) => {
    onDispatchAction(action);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70]"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        role="menu"
        aria-label={`Library actions for ${targetPlayer.name}`}
        data-testid="library-context-menu"
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="fixed w-[236px] rounded-[var(--radius-md)] border shadow-2xl text-xs py-1.5"
        style={{
          left: `${left}px`,
          top: `${top}px`,
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <div
          className="flex items-center justify-between gap-2 px-3 py-1.5 border-b mb-1"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-semibold truncate">
              {targetPlayer.name}&apos;s Library ({libLen})
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-0.5 cursor-pointer" style={{ color: 'var(--text-muted)' }}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-2.5 pb-1.5 mb-1 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <span className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>Count (N):</span>
          <input
            type="number"
            aria-label="Library action count"
            min={1}
            max={30}
            value={count}
            onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
            className="w-14 rounded px-1.5 py-0.5 font-mono text-xs"
            style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
          />
        </div>

        <div className="px-1.5 space-y-0.5">
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({ type: 'MANUAL_DRAW', playerId: myPlayerId, targetPlayerId: targetPlayer.id, count: 1 })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left font-semibold hover:bg-white/10 cursor-pointer"
            style={{ color: 'var(--status-buff)' }}
          >
            <BookOpen className="w-3.5 h-3.5" />
            Draw 1
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({ type: 'MANUAL_DRAW', playerId: myPlayerId, targetPlayerId: targetPlayer.id, count })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
            Draw {count}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({ type: 'MANUAL_MILL', playerId: myPlayerId, targetPlayerId: targetPlayer.id, count })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <BookOpen className="w-3.5 h-3.5" style={{ color: 'var(--text-muted)' }} />
            Mill {count}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({
                type: 'MANUAL_PEEK_LIBRARY',
                playerId: myPlayerId,
                targetPlayerId: targetPlayer.id,
                zone: 'library',
                count,
                from: 'top',
              })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left font-medium hover:bg-white/10 cursor-pointer"
            style={{ color: 'var(--status-warning)' }}
          >
            <Eye className="w-3.5 h-3.5" />
            Peek Top {count}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({
                type: 'MANUAL_PEEK_LIBRARY',
                playerId: myPlayerId,
                targetPlayerId: targetPlayer.id,
                zone: 'library',
                count: 'all',
                from: 'top',
              })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left font-medium hover:bg-white/10 cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
            Search Full Library
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({
                type: 'MANUAL_EXILE_TOP',
                playerId: myPlayerId,
                targetPlayerId: targetPlayer.id,
                count,
                faceDown: false,
              })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <Flame className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
            Exile Top {count}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({
                type: 'MANUAL_EXILE_TOP',
                playerId: myPlayerId,
                targetPlayerId: targetPlayer.id,
                count,
                faceDown: true,
                visibleToPlayerIds: [myPlayerId],
              })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
            style={{ color: '#c4b5fd' }}
          >
            <EyeOff className="w-3.5 h-3.5" />
            Exile Top {count} Face-Down
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({
                type: 'MANUAL_REVEAL_CARDS',
                playerId: myPlayerId,
                targetPlayerId: targetPlayer.id,
                revealTopLibrary: 1,
                toPlayers: 'all',
              })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
            Reveal Top Card
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({
                type: 'MANUAL_SHUFFLE_LIBRARY',
                playerId: myPlayerId,
                targetPlayerId: targetPlayer.id,
              })
            }
            className="w-full flex items-center gap-2 rounded px-2 py-1 text-left hover:bg-white/10 cursor-pointer"
          >
            <Shuffle className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
            Shuffle Library
          </button>
        </div>
      </div>
    </div>
  );
}
