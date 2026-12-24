import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Heart, Mountain, Skull, X, Zap } from 'lucide-react';
import type { GameState } from '@/types';

export interface TurnTrackerPillProps {
  gameState: GameState;
  myPlayerId?: string;
}

/**
 * Compact, collapsible Cockatrice / MTG Arena live Turn-Tracker HUD pill.
 * Surfaces live Storm count (all players' spells cast this turn), Creatures Died,
 * Life Gained/Lost, and Lands Played at a glance, expanding on click/hover for a
 * full per-player breakdown.
 */
export function TurnTrackerPill({
  gameState,
  myPlayerId,
}: TurnTrackerPillProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [hoverOpen, setHoverOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const isExpanded = open || hoverOpen;

  useEffect(() => {
    if (!isExpanded) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setHoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setHoverOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isExpanded]);

  const stats = gameState.turnStats;
  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const focusPlayer =
    (myPlayerId ? gameState.players.find((p) => p.id === myPlayerId) : undefined) ??
    activePlayer ??
    gameState.players[0];

  const stormCount =
    stats?.spellsCastThisTurn ??
    gameState.players.reduce((sum, p) => sum + Math.max(0, p.spellsCastThisTurn ?? p.cardsCastThisTurn ?? 0), 0);
  const diedTotal =
    stats?.creaturesDiedThisTurn ??
    gameState.players.reduce((sum, p) => sum + Math.max(0, p.creaturesDiedThisTurn ?? 0), 0);

  const focusLifeGained =
    (focusPlayer ? stats?.lifeGainedByPlayer[focusPlayer.id] ?? focusPlayer.lifeGainedThisTurn : 0) ?? 0;
  const focusLifeLost =
    (focusPlayer ? stats?.lifeLostByPlayer[focusPlayer.id] ?? focusPlayer.lifeLostThisTurn : 0) ?? 0;

  const activeLandLimit = activePlayer?.landPlaysPerTurn ?? 1;
  const activeLandsPlayed =
    (activePlayer
      ? stats?.landsPlayedByPlayer[activePlayer.id] ??
        activePlayer.landsPlayedThisTurn ??
        Math.max(0, activeLandLimit - activePlayer.landPlaysRemaining)
      : 0) ?? 0;

  const hasAnyNonZeroLife = focusLifeGained > 0 || focusLifeLost > 0;
  const hasAnyActivity = stormCount > 0 || diedTotal > 0 || hasAnyNonZeroLife || activeLandsPlayed > 0;

  return (
    <div
      ref={containerRef}
      className="relative shrink-0"
      onMouseEnter={() => {
        if (
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(hover: hover) and (pointer: fine)').matches
        ) {
          setHoverOpen(true);
        }
      }}
      onMouseLeave={() => setHoverOpen(false)}
    >
      <button
        type="button"
        data-testid="turn-tracker-pill"
        aria-expanded={isExpanded}
        aria-haspopup="dialog"
        aria-label={`Turn ${gameState.turnNumber} tracker: Storm ${stormCount}, Died ${diedTotal}, Lands ${activeLandsPlayed}/${activeLandLimit}`}
        onClick={() => {
          if (open || hoverOpen) {
            setOpen(false);
            setHoverOpen(false);
          } else {
            setOpen(true);
          }
        }}
        className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 min-h-[26px] text-[10px] sm:text-[11px] font-mono font-semibold whitespace-nowrap transition-colors cursor-pointer"
        style={{
          backgroundColor: isExpanded
            ? 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.18))'
            : 'var(--bg-elevated)',
          color: 'var(--text-primary)',
          border: `1px solid ${
            isExpanded
              ? 'var(--accent-primary)'
              : hasAnyActivity
                ? 'var(--border-strong)'
                : 'var(--border-subtle)'
          }`,
        }}
        title="Live Turn Tracker (Storm, Creatures Died, Life Gained/Lost, Lands Played) — Click for per-player breakdown"
      >
        {/* Storm Count */}
        <span
          data-testid="turn-tracker-storm"
          className="inline-flex items-center gap-0.5"
          style={{ color: stormCount > 0 ? 'var(--accent-hover)' : 'var(--text-muted)' }}
        >
          <Zap className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span className="hidden 2xl:inline">Storm:</span>
          <span>{stormCount}</span>
        </span>

        {/* Creatures Died */}
        {diedTotal > 0 && (
          <>
            <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>·</span>
            <span
              data-testid="turn-tracker-died"
              className="inline-flex items-center gap-0.5"
              style={{ color: 'var(--status-damage)' }}
            >
              <Skull className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="hidden 2xl:inline">Died:</span>
              <span>{diedTotal}</span>
            </span>
          </>
        )}

        {/* Focus Player Life Gained / Lost */}
        {hasAnyNonZeroLife && (
          <>
            <span aria-hidden="true" className="hidden xl:inline" style={{ color: 'var(--border-strong)' }}>·</span>
            <span
              data-testid="turn-tracker-life"
              className="hidden xl:inline-flex items-center gap-0.5"
            >
              <Heart className="w-3 h-3 shrink-0" style={{ color: 'var(--status-buff)' }} aria-hidden="true" />
              <span style={{ color: focusLifeGained > 0 ? 'var(--status-buff)' : 'var(--text-muted)' }}>
                +{focusLifeGained}
              </span>
              <span style={{ color: 'var(--text-muted)' }}>/</span>
              <span style={{ color: focusLifeLost > 0 ? 'var(--status-damage)' : 'var(--text-muted)' }}>
                -{focusLifeLost}
              </span>
            </span>
          </>
        )}

        {/* Active Player Lands Played */}
        <span aria-hidden="true" style={{ color: 'var(--border-strong)' }}>·</span>
        <span
          data-testid="turn-tracker-lands"
          className="inline-flex items-center gap-0.5"
          style={{ color: activeLandsPlayed > 0 ? 'var(--status-warning)' : 'var(--text-secondary)' }}
        >
          <Mountain className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span>
            {activeLandsPlayed}/{activeLandLimit}
          </span>
        </span>

        <ChevronDown
          className={`w-3 h-3 shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
          style={{ color: 'var(--text-muted)' }}
          aria-hidden="true"
        />
      </button>

      {/* Expandable Per-Player Breakdown Popover (Viewport-Clamped across 375px–1023px) */}
      {isExpanded && (
        <div
          role="dialog"
          aria-label="Turn Tracker Breakdown"
          data-testid="turn-tracker-popover"
          className="fixed left-2 right-2 top-[48px] lg:absolute lg:left-0 lg:right-auto lg:top-full lg:mt-1.5 w-auto lg:w-[336px] max-w-[calc(100vw-1rem)] rounded-[var(--radius-md)] border p-3 shadow-2xl z-50 space-y-2.5 mtg-popover-panel"
          style={{
            backgroundColor: 'var(--mtg-popover-bg, var(--bg-surface))',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div
            className="flex items-center justify-between pb-1.5 border-b"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Zap className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
              <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                Turn {gameState.turnNumber} Activity
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setHoverOpen(false);
              }}
              aria-label="Close turn tracker"
              className="p-1 rounded hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Global Turn Summary Tiles */}
          <div className="grid grid-cols-3 gap-1.5 text-center">
            <div
              className="rounded-[var(--radius-sm)] border p-1.5"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Storm
              </div>
              <div
                className="font-mono text-sm font-bold"
                style={{ color: stormCount > 0 ? 'var(--accent-hover)' : 'var(--text-primary)' }}
              >
                {stormCount}
              </div>
            </div>
            <div
              className="rounded-[var(--radius-sm)] border p-1.5"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Died
              </div>
              <div
                className="font-mono text-sm font-bold"
                style={{ color: diedTotal > 0 ? 'var(--status-damage)' : 'var(--text-primary)' }}
              >
                {diedTotal}
              </div>
            </div>
            <div
              className="rounded-[var(--radius-sm)] border p-1.5"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="text-[9px] uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                Lands
              </div>
              <div
                className="font-mono text-sm font-bold"
                style={{ color: activeLandsPlayed > 0 ? 'var(--status-warning)' : 'var(--text-primary)' }}
              >
                {activeLandsPlayed}/{activeLandLimit}
              </div>
            </div>
          </div>

          {/* Per-Player Breakdown */}
          <div className="space-y-1">
            <div
              className="grid grid-cols-[minmax(0,1fr)_36px_36px_74px_42px] gap-1 px-1.5 text-[9px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>Player</span>
              <span className="text-right">Cast</span>
              <span className="text-right">Died</span>
              <span className="text-right">Life +/-</span>
              <span className="text-right">Land</span>
            </div>

            {gameState.players.map((p) => {
              const isAct = activePlayer?.id === p.id;
              const isMe = myPlayerId === p.id;
              const cast = p.spellsCastThisTurn ?? p.cardsCastThisTurn ?? 0;
              const died = stats?.creaturesDiedByPlayer[p.id] ?? p.creaturesDiedThisTurn ?? 0;
              const gain = stats?.lifeGainedByPlayer[p.id] ?? p.lifeGainedThisTurn ?? 0;
              const loss = stats?.lifeLostByPlayer[p.id] ?? p.lifeLostThisTurn ?? 0;
              const landLimit = p.landPlaysPerTurn ?? 1;
              const landPlayed = stats?.landsPlayedByPlayer[p.id] ?? p.landsPlayedThisTurn ?? 0;

              return (
                <div
                  key={p.id}
                  data-testid={`turn-tracker-player-${p.id}`}
                  className="grid grid-cols-[minmax(0,1fr)_36px_36px_74px_42px] items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-1 text-[11px]"
                  style={{
                    backgroundColor: isAct ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                    border: `1px solid ${isAct ? 'var(--accent-primary)' : 'var(--border-subtle)'}`,
                    opacity: p.eliminated ? 0.5 : 1,
                  }}
                >
                  <span
                    className="truncate font-medium"
                    style={{ color: isAct || isMe ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                    title={p.name}
                  >
                    {p.name}
                    {isAct ? ' ★' : ''}
                  </span>
                  <span
                    className="text-right font-mono"
                    style={{ color: cast > 0 ? 'var(--accent-hover)' : 'var(--text-muted)' }}
                  >
                    {cast}
                  </span>
                  <span
                    className="text-right font-mono"
                    style={{ color: died > 0 ? 'var(--status-damage)' : 'var(--text-muted)' }}
                  >
                    {died}
                  </span>
                  <span className="text-right font-mono whitespace-nowrap">
                    <span style={{ color: gain > 0 ? 'var(--status-buff)' : 'var(--text-muted)' }}>
                      +{gain}
                    </span>
                    <span style={{ color: 'var(--text-muted)' }}>/</span>
                    <span style={{ color: loss > 0 ? 'var(--status-damage)' : 'var(--text-muted)' }}>
                      -{loss}
                    </span>
                  </span>
                  <span
                    className="text-right font-mono"
                    style={{ color: landPlayed > 0 ? 'var(--status-warning)' : 'var(--text-muted)' }}
                  >
                    {landPlayed}/{landLimit}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
