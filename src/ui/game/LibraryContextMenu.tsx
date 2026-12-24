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
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const targetPlayer = gameState.players.find((p) => p.id === menu.targetPlayerId);

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  if (!targetPlayer) return null;

  const libLen = gameState.zones.libraries[targetPlayer.id]?.length ?? 0;
  const vw = viewport.w || 1280;
  const vh = viewport.h || 800;
  const menuW = Math.min(236, Math.max(200, vw - 16));
  const menuMaxH = Math.min(360, Math.max(160, Math.floor(vh * 0.82)));
  const left = Math.max(8, Math.min(menu.x, Math.max(8, vw - menuW - 8)));
  const top = Math.max(8, Math.min(menu.y, Math.max(8, vh - menuMaxH - 8)));

  const rowBtnClass =
    'w-full flex items-center gap-2 rounded px-3 md:px-2 py-2 md:py-1 min-h-[40px] md:min-h-0 text-left hover:bg-white/10 cursor-pointer';

  const run = (action: GameAction) => {
    onDispatchAction(action);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/55 backdrop-blur-[2px] md:bg-transparent md:backdrop-blur-none"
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
        className="fixed left-0 right-0 bottom-0 md:right-auto md:bottom-auto md:left-[var(--ctx-left)] md:top-[var(--ctx-top)] w-full md:w-[236px] md:max-w-[calc(100vw-16px)] max-h-[82dvh] overflow-y-auto rounded-t-2xl md:rounded-[var(--radius-md)] border-t md:border shadow-2xl text-sm md:text-xs pt-2 md:py-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-1.5"
        style={
          {
            '--ctx-left': `${left}px`,
            '--ctx-top': `${top}px`,
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
          } as React.CSSProperties
        }
      >
        {/* Mobile bottom-sheet drag pill */}
        <div className="md:hidden flex justify-center pb-2" aria-hidden="true">
          <span
            className="w-10 h-1 rounded-full"
            style={{ backgroundColor: 'var(--border-strong)' }}
          />
        </div>

        <div
          className="flex items-center justify-between gap-2 px-3.5 md:px-3 py-2 md:py-1.5 border-b mb-1"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="text-xs md:text-[11px] font-semibold truncate">
              {targetPlayer.name}&apos;s Library ({libLen})
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close library menu"
            className="p-1.5 md:p-0.5 min-h-[36px] min-w-[36px] md:min-h-0 md:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4 md:w-3.5 md:h-3.5" />
          </button>
        </div>

        <div className="px-3.5 md:px-2.5 pb-2 md:pb-1.5 mb-1 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <span className="text-xs md:text-[10px]" style={{ color: 'var(--text-secondary)' }}>Count (N):</span>
          <input
            type="number"
            aria-label="Library action count"
            min={1}
            max={30}
            value={count}
            onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))}
            className="w-16 md:w-14 rounded px-2 md:px-1.5 py-1.5 md:py-0.5 font-mono text-sm md:text-xs"
            style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }}
          />
        </div>

        <div className="px-2 md:px-1.5 space-y-0.5">
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({ type: 'MANUAL_DRAW', playerId: myPlayerId, targetPlayerId: targetPlayer.id, count: 1 })
            }
            className={`${rowBtnClass} font-semibold`}
            style={{ color: 'var(--status-buff)' }}
          >
            <BookOpen className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
            Draw 1
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({ type: 'MANUAL_DRAW', playerId: myPlayerId, targetPlayerId: targetPlayer.id, count })
            }
            className={rowBtnClass}
          >
            <BookOpen className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
            Draw {count}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() =>
              run({ type: 'MANUAL_MILL', playerId: myPlayerId, targetPlayerId: targetPlayer.id, count })
            }
            className={rowBtnClass}
          >
            <BookOpen className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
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
            className={`${rowBtnClass} font-medium`}
            style={{ color: 'var(--status-warning)' }}
          >
            <Eye className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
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
            className={`${rowBtnClass} font-medium`}
          >
            <Search className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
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
            className={rowBtnClass}
          >
            <Flame className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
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
            className={rowBtnClass}
            style={{ color: '#c4b5fd' }}
          >
            <EyeOff className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" />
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
            className={rowBtnClass}
          >
            <Eye className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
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
            className={rowBtnClass}
          >
            <Shuffle className="w-4 h-4 md:w-3.5 md:h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
            Shuffle Library
          </button>
        </div>
      </div>
    </div>
  );
}
