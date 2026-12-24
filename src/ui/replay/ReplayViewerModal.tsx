import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crown,
  Download,
  Film,
  Heart,
  Pause,
  Play,
  Skull,
  Swords,
  Trophy,
  X,
} from 'lucide-react';
import type { GameLogCategory, MatchReplay } from '@/types';
import {
  buildReplayFilename,
  exportReplayAsMarkdown,
  exportReplayAsText,
} from '@/services';

export interface ReplayViewerModalProps {
  replay: MatchReplay;
  onClose: () => void;
}

type TurnScopeFilter = 'only_turn' | 'up_to_turn' | 'all_turns';

const CATEGORY_COLORS: Record<GameLogCategory, string> = {
  system: 'var(--text-muted)',
  turn: 'var(--text-secondary)',
  cast: 'var(--accent-hover)',
  ability: 'var(--mana-u)',
  combat: 'var(--status-damage)',
  damage: 'var(--status-damage)',
  zone: 'var(--text-secondary)',
  manual: 'var(--status-warning)',
  chat: 'var(--status-buff)',
  undo: 'var(--status-warning)',
};

function triggerTextDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function ReplayViewerModal({
  replay,
  onClose,
}: ReplayViewerModalProps): React.JSX.Element {
  const checkpoints = useMemo(() => {
    if (replay.turnCheckpoints.length > 0) {
      return [...replay.turnCheckpoints].sort((a, b) => a.turn - b.turn);
    }
    return [
      {
        turn: 1,
        activePlayerId: replay.players[0]?.playerId ?? '',
        activePlayerName: replay.players[0]?.displayName ?? 'Player 1',
        step: 'untap' as const,
        timestamp: replay.createdAt,
        logIndex: 0,
        playerSnapshots: replay.players.map((p) => ({
          playerId: p.playerId,
          displayName: p.displayName,
          life: p.finalLife,
          poison: p.finalPoison,
          commanderDamageTotal: Object.values(p.commanderDamageTaken).reduce((s, v) => s + v, 0),
          commanderDamageBySource: p.commanderDamageTaken,
          eliminated: Boolean(p.eliminatedReason),
          handCount: 0,
          battlefieldCount: 0,
          graveyardCount: 0,
        })),
      },
    ];
  }, [replay]);

  const [checkpointIdx, setCheckpointIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playerFilter, setPlayerFilter] = useState<string>('all');
  const [turnScope, setTurnScope] = useState<TurnScopeFilter>('only_turn');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'cast' | 'combat' | 'manual' | 'chat'>('all');
  const [copiedFormat, setCopiedFormat] = useState<'md' | 'txt' | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const activeCheckpoint = checkpoints[Math.min(checkpointIdx, checkpoints.length - 1)] ?? checkpoints[0];

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!isPlaying) return;
    if (checkpointIdx >= checkpoints.length - 1) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setCheckpointIdx((prev) => Math.min(checkpoints.length - 1, prev + 1));
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [isPlaying, checkpointIdx, checkpoints.length]);

  const filteredEntries = useMemo(() => {
    return replay.logEntries.filter((entry) => {
      if (turnScope === 'only_turn' && entry.turn !== activeCheckpoint.turn) return false;
      if (turnScope === 'up_to_turn' && entry.turn > activeCheckpoint.turn) return false;
      if (playerFilter !== 'all') {
        const selectedPlayer = replay.players.find((p) => p.playerId === playerFilter);
        const matchesActor = entry.actorPlayerId === playerFilter;
        const matchesMention =
          selectedPlayer &&
          entry.message.toLowerCase().includes(selectedPlayer.displayName.toLowerCase());
        if (!matchesActor && !matchesMention) return false;
      }
      if (categoryFilter === 'cast' && entry.category !== 'cast' && entry.category !== 'ability') {
        return false;
      }
      if (categoryFilter === 'combat' && entry.category !== 'combat' && entry.category !== 'damage') {
        return false;
      }
      if (
        categoryFilter === 'manual' &&
        entry.category !== 'manual' &&
        !entry.isManualOverride &&
        entry.category !== 'undo'
      ) {
        return false;
      }
      if (categoryFilter === 'chat' && entry.category !== 'chat') return false;
      return true;
    });
  }, [replay.logEntries, replay.players, turnScope, activeCheckpoint.turn, playerFilter, categoryFilter]);

  const handleCopy = async (format: 'md' | 'txt') => {
    const text = format === 'md' ? exportReplayAsMarkdown(replay) : exportReplayAsText(replay);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
      }
      setCopiedFormat(format);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedFormat(null);
      }, 1800);
    } catch {
      setCopiedFormat(null);
    }
  };

  const handleDownload = (format: 'md' | 'txt') => {
    const content = format === 'md' ? exportReplayAsMarkdown(replay) : exportReplayAsText(replay);
    const filename = buildReplayFilename(replay, format);
    triggerTextDownload(
      filename,
      content,
      format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8',
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(6, 8, 12, 0.84)', backdropFilter: 'blur(4px)' }}
      role="dialog"
      aria-modal="true"
      aria-label={`Match Replay: ${replay.title}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-5xl max-h-[92dvh] flex flex-col border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        {/* Header */}
        <div
          className="px-4 sm:px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2.5 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Film className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
              <h2 className="text-sm sm:text-base font-semibold truncate">{replay.title}</h2>
              {replay.winnerName && (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold border"
                  style={{
                    backgroundColor: 'rgba(34, 197, 94, 0.14)',
                    borderColor: 'var(--status-success)',
                    color: 'var(--status-success)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <Trophy className="w-3 h-3" />
                  {replay.winnerName}
                </span>
              )}
            </div>
            <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {replay.totalTurns} Turns &middot; {replay.players.length} Players &middot;{' '}
              {replay.rulesMode === 'full_manual' ? 'Full Manual Tabletop' : 'Auto Rules'} &middot;{' '}
              {replay.logEntries.length} Log Entries
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => void handleCopy('md')}
              className="px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-medium border inline-flex items-center gap-1 cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: copiedFormat === 'md' ? 'var(--status-success)' : 'var(--text-primary)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              {copiedFormat === 'md' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedFormat === 'md' ? 'Copied MD' : 'Copy Log'}
            </button>
            <button
              type="button"
              onClick={() => handleDownload('md')}
              className="px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-medium border inline-flex items-center gap-1 cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <Download className="w-3.5 h-3.5" />
              .md
            </button>
            <button
              type="button"
              onClick={() => handleDownload('txt')}
              className="px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-medium border inline-flex items-center gap-1 cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <Download className="w-3.5 h-3.5" />
              .txt
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close replay viewer"
              className="p-1.5 min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Turn Timeline Scrubber */}
        <div
          className="px-4 sm:px-5 py-3 border-b space-y-2.5 shrink-0"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={checkpointIdx <= 0}
                onClick={() => {
                  setIsPlaying(false);
                  setCheckpointIdx((i) => Math.max(0, i - 1));
                }}
                aria-label="Previous turn"
                className="p-1.5 border cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={checkpoints.length <= 1}
                onClick={() => {
                  if (checkpointIdx >= checkpoints.length - 1) {
                    setCheckpointIdx(0);
                    setIsPlaying(true);
                  } else {
                    setIsPlaying((p) => !p);
                  }
                }}
                className="px-2.5 py-1 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#ffffff',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                disabled={checkpointIdx >= checkpoints.length - 1}
                onClick={() => {
                  setIsPlaying(false);
                  setCheckpointIdx((i) => Math.min(checkpoints.length - 1, i + 1));
                }}
                aria-label="Next turn"
                className="p-1.5 border cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              <span
                data-testid="replay-current-turn"
                className="ml-1.5 font-mono text-xs font-bold"
                style={{ color: 'var(--text-primary)' }}
              >
                Turn {activeCheckpoint.turn} / {replay.totalTurns}
              </span>
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                · Active: {activeCheckpoint.activePlayerName}
              </span>
            </div>

            {checkpoints.length > 1 && (
              <input
                type="range"
                aria-label="Scrub replay turn"
                min={0}
                max={checkpoints.length - 1}
                value={checkpointIdx}
                onChange={(e) => {
                  setIsPlaying(false);
                  setCheckpointIdx(Number(e.target.value));
                }}
                className="w-full sm:w-56 accent-[var(--accent-primary)] cursor-pointer"
              />
            )}
          </div>

          {/* Clickable Turn Pills */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar pb-0.5">
            {checkpoints.map((cp, idx) => {
              const selected = idx === checkpointIdx;
              return (
                <button
                  key={`${cp.turn}-${idx}`}
                  type="button"
                  onClick={() => {
                    setIsPlaying(false);
                    setCheckpointIdx(idx);
                  }}
                  className="px-2 py-0.5 text-[10px] font-mono font-semibold border shrink-0 cursor-pointer transition-colors"
                  style={
                    selected
                      ? {
                          backgroundColor: 'var(--accent-primary)',
                          borderColor: 'var(--accent-hover)',
                          color: '#ffffff',
                          borderRadius: 'var(--radius-sm)',
                        }
                      : {
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          borderRadius: 'var(--radius-sm)',
                        }
                  }
                >
                  T{cp.turn}
                </button>
              );
            })}
          </div>
        </div>

        {/* Body: Player Progression + Filterable Play-by-Play Log */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-5 space-y-4">
          {/* Player Life / Commander Damage Progression at Selected Turn */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {activeCheckpoint.playerSnapshots.map((snap) => {
              const summary = replay.players.find((p) => p.playerId === snap.playerId);
              const cmdEntries = Object.entries(snap.commanderDamageBySource).filter(([, dmg]) => dmg > 0);
              return (
                <div
                  key={snap.playerId}
                  data-testid={`replay-player-snap-${snap.playerId}`}
                  className="p-3 border space-y-1.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: snap.eliminated
                      ? 'rgba(248, 113, 113, 0.35)'
                      : summary?.isWinner && checkpointIdx === checkpoints.length - 1
                        ? 'var(--status-success)'
                        : 'var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                    opacity: snap.eliminated ? 0.72 : 1,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold truncate">{snap.displayName}</span>
                    {snap.eliminated ? (
                      <span
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[9px] font-bold uppercase"
                        style={{
                          backgroundColor: 'rgba(248, 113, 113, 0.16)',
                          color: 'var(--status-damage)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <Skull className="w-2.5 h-2.5" />
                        Out
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-mono text-sm font-bold">
                        <Heart className="w-3 h-3" style={{ color: 'var(--status-damage)' }} />
                        {snap.life}
                      </span>
                    )}
                  </div>

                  {summary && summary.commanders.length > 0 && (
                    <div
                      className="text-[10px] truncate flex items-center gap-1"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <Crown className="w-3 h-3 shrink-0" style={{ color: 'var(--status-warning)' }} />
                      <span className="truncate">{summary.commanders.join(' & ')}</span>
                    </div>
                  )}

                  <div
                    className="flex flex-wrap items-center gap-2 text-[10px] font-mono"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <span>Board {snap.battlefieldCount}</span>
                    <span>Hand {snap.handCount}</span>
                    <span>GY {snap.graveyardCount}</span>
                    {snap.poison > 0 && (
                      <span style={{ color: 'var(--status-buff)' }}>☠ {snap.poison}</span>
                    )}
                  </div>

                  {cmdEntries.length > 0 && (
                    <div
                      className="pt-1 border-t flex flex-wrap items-center gap-1 text-[10px] font-mono"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-warning)' }}
                    >
                      <Swords className="w-2.5 h-2.5 shrink-0" />
                      {cmdEntries.map(([src, dmg]) => (
                        <span key={src}>
                          {src.split(',')[0]}: {dmg}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter replay by player"
                value={playerFilter}
                onChange={(e) => setPlayerFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <option value="all">All Players</option>
                {replay.players.map((p) => (
                  <option key={p.playerId} value={p.playerId}>
                    {p.displayName}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter replay turn scope"
                value={turnScope}
                onChange={(e) => setTurnScope(e.target.value as TurnScopeFilter)}
                className="px-2.5 py-1.5 text-xs border outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <option value="only_turn">Only Turn {activeCheckpoint.turn}</option>
                <option value="up_to_turn">Up to Turn {activeCheckpoint.turn}</option>
                <option value="all_turns">All Turns</option>
              </select>
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              {(['all', 'cast', 'combat', 'manual', 'chat'] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className="px-2 py-1 text-[10px] font-medium capitalize border cursor-pointer"
                  style={
                    categoryFilter === cat
                      ? {
                          backgroundColor: 'var(--accent-primary)',
                          borderColor: 'var(--accent-hover)',
                          color: '#ffffff',
                          borderRadius: 'var(--radius-sm)',
                        }
                      : {
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          borderRadius: 'var(--radius-sm)',
                        }
                  }
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Phase & Action Feed */}
          <div
            className="border divide-y"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            {filteredEntries.length === 0 ? (
              <div className="p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No log entries match this turn or filter. Switch to &ldquo;All Turns&rdquo; or scrub another turn.
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const dotColor = CATEGORY_COLORS[entry.category] ?? 'var(--text-muted)';
                return (
                  <div
                    key={entry.id}
                    className="px-3 py-2 flex items-start gap-2 text-xs"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <span
                      className="w-2 h-2 rounded-full mt-1.5 shrink-0"
                      style={{ backgroundColor: dotColor }}
                    />
                    <div className="min-w-0 flex-1 leading-relaxed">
                      <span
                        className="font-mono text-[10px] mr-2 px-1.5 py-0.5 border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        T{entry.turn} · {entry.step}
                      </span>
                      {entry.isManualOverride && (
                        <span
                          className="mr-1.5 px-1 py-0.5 text-[9px] font-bold uppercase"
                          style={{
                            backgroundColor: 'rgba(251, 191, 36, 0.16)',
                            color: 'var(--status-warning)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          Assist
                        </span>
                      )}
                      <span style={{ color: 'var(--text-primary)' }}>{entry.message}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
