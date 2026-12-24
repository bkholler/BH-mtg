import React, { useState } from 'react';
import { Bot, Check, Crown, Download, Eye, Film, LogOut, Save, Trophy } from 'lucide-react';
import type { GameRoom, GameState, MatchReplay } from '@/types';
import { formatEliminationReason } from './helpers';

export interface VictoryOverlayProps {
  room: GameRoom;
  gameState: GameState;
  myPlayerId: string;
  isSpectator?: boolean;
  onReviewBoard: () => void;
  onExitGame: () => void;
  /** Optional replay save & export actions offered right on the Victory screen. */
  savedReplay?: MatchReplay | null;
  onSaveReplay?: () => Promise<MatchReplay | null>;
  onOpenReplayViewer?: () => void;
  onExportGameLog?: (format: 'md' | 'txt') => void;
}

export function VictoryOverlay({
  room,
  gameState,
  myPlayerId,
  isSpectator = false,
  onReviewBoard,
  onExitGame,
  savedReplay = null,
  onSaveReplay,
  onOpenReplayViewer,
  onExportGameLog,
}: VictoryOverlayProps): React.JSX.Element {
  const [savingReplay, setSavingReplay] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleSaveReplayClick = async () => {
    if (!onSaveReplay || savingReplay) return;
    setSavingReplay(true);
    setSaveError(null);
    try {
      await onSaveReplay();
    } catch (err) {
      setSaveError(
        err instanceof Error ? err.message : 'Could not save replay. Please try again or export locally.',
      );
    } finally {
      setSavingReplay(false);
    }
  };
  const winner =
    gameState.players.find((p) => p.id === gameState.winnerId) ??
    gameState.players.find((p) => !p.eliminated);

  // Rank players: winner first, then remaining ordered by reverse elimination order
  const standings = [...gameState.players].sort((a, b) => {
    if (a.id === winner?.id) return -1;
    if (b.id === winner?.id) return 1;
    if (!a.eliminated && b.eliminated) return -1;
    if (a.eliminated && !b.eliminated) return 1;
    return (b.eliminationOrder ?? 0) - (a.eliminationOrder ?? 0);
  });

  const winnerCommanders = (winner?.commanders ?? [])
    .map((id) => gameState.cards[id]?.card.name)
    .filter(Boolean);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.86)', backdropFilter: 'blur(6px)' }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-2xl max-h-[92dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
      >
        {/* Victory Banner */}
        <div
          className="px-4 sm:px-6 py-3.5 sm:py-5 border-b text-center space-y-1.5 sm:space-y-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="inline-flex items-center justify-center w-9 h-9 sm:w-11 sm:h-11 rounded-full mx-auto" style={{ backgroundColor: 'rgba(251, 191, 36, 0.16)' }}>
            <Trophy className="w-5 h-5 sm:w-6 sm:h-6" style={{ color: 'var(--status-warning)' }} />
          </div>
          <div className="text-[11px] font-semibold uppercase tracking-widest truncate" style={{ color: 'var(--text-muted)' }}>
            Match Complete · {room.name}
          </div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {winner
              ? !isSpectator && winner.id === myPlayerId
                ? 'Victory!'
                : `${winner.name} Wins!`
              : 'Match Ended'}
          </h2>
          <div className="flex items-center justify-center gap-2 sm:gap-3 text-xs flex-wrap" style={{ color: 'var(--text-secondary)' }}>
            <span>
              Turns Played: <strong className="font-mono" style={{ color: 'var(--text-primary)' }}>{gameState.turnNumber}</strong>
            </span>
            {winnerCommanders.length > 0 && (
              <>
                <span style={{ color: 'var(--border-strong)' }}>·</span>
                <span className="inline-flex items-center gap-1">
                  <Crown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-warning)' }} />
                  <strong style={{ color: 'var(--text-primary)' }}>{winnerCommanders.join(' & ')}</strong>
                </span>
              </>
            )}
          </div>
        </div>

        {/* Final Standings Table */}
        <div className="flex-1 min-h-0 p-3 sm:p-5 space-y-2.5 overflow-y-auto">
          <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
            Final Standings
          </h3>
          <div className="space-y-2">
            {standings.map((player, idx) => {
              const isWinner = player.id === winner?.id;
              const cmdNames = player.commanders
                .map((id) => gameState.cards[id]?.card.name)
                .filter(Boolean);
              const totalSpellsCast = Object.values(player.cardsCastThisGame).reduce(
                (sum, n) => sum + n,
                0,
              );

              return (
                <div
                  key={player.id}
                  className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 rounded-[var(--radius-md)] border px-3 sm:px-3.5 py-2 sm:py-2.5"
                  style={{
                    backgroundColor: isWinner ? 'rgba(34, 197, 94, 0.08)' : 'var(--bg-canvas)',
                    borderColor: isWinner ? 'rgba(34, 197, 94, 0.4)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                    <span
                      className="w-6 h-6 rounded-full font-mono text-xs font-bold flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: isWinner ? 'var(--status-warning)' : 'var(--bg-elevated)',
                        color: isWinner ? '#0c0e12' : 'var(--text-secondary)',
                      }}
                    >
                      #{idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {player.name}
                        </span>
                        {!isSpectator && player.id === myPlayerId && (
                          <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            (You)
                          </span>
                        )}
                        {player.isBot && <Bot className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />}
                      </div>
                      {cmdNames.length > 0 && (
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                          {cmdNames.join(' & ')}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 sm:gap-3 flex-wrap text-xs font-mono">
                    <span style={{ color: 'var(--text-secondary)' }}>
                      Life: <strong style={{ color: 'var(--text-primary)' }}>{player.life}</strong>
                    </span>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      Casts: <strong style={{ color: 'var(--text-primary)' }}>{totalSpellsCast}</strong>
                    </span>
                    {isWinner ? (
                      <span
                        className="rounded px-2 py-0.5 text-[10px] font-sans font-bold uppercase"
                        style={{
                          backgroundColor: 'rgba(34, 197, 94, 0.18)',
                          color: 'var(--status-success)',
                        }}
                      >
                        Winner
                      </span>
                    ) : (
                      <span
                        className="rounded px-2 py-0.5 text-[10px] font-sans font-medium"
                        style={{
                          backgroundColor: 'rgba(248, 113, 113, 0.14)',
                          color: 'var(--status-damage)',
                        }}
                      >
                        {formatEliminationReason(player.eliminatedReason)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Replay & Export Strip */}
        {(onSaveReplay || onExportGameLog) && (
          <div
            className="px-3.5 sm:px-6 py-2.5 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center gap-1.5 flex-wrap">
              {onSaveReplay && (
                <button
                  type="button"
                  disabled={savingReplay || Boolean(savedReplay)}
                  onClick={() => void handleSaveReplayClick()}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold border cursor-pointer disabled:opacity-75 hover:brightness-110"
                  style={
                    savedReplay
                      ? {
                          backgroundColor: 'rgba(34, 197, 94, 0.14)',
                          borderColor: 'var(--status-success)',
                          color: 'var(--status-success)',
                        }
                      : {
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                        }
                  }
                >
                  {savedReplay ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
                  {savedReplay ? 'Replay Saved' : savingReplay ? 'Saving…' : 'Save Replay'}
                </button>
              )}
              {onOpenReplayViewer && (
                <button
                  type="button"
                  onClick={onOpenReplayViewer}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-medium border cursor-pointer hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--accent-hover)',
                  }}
                >
                  <Film className="w-3.5 h-3.5" />
                  Inspect Replay
                </button>
              )}
            </div>

            {onExportGameLog && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onExportGameLog('md')}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs font-medium border cursor-pointer hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Game Log (.md)
                </button>
                <button
                  type="button"
                  onClick={() => onExportGameLog('txt')}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1.5 text-xs font-medium border cursor-pointer hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                  title="Download plain-text game log"
                >
                  .txt
                </button>
              </div>
            )}
            {saveError && (
              <div
                role="alert"
                className="w-full rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
                style={{
                  backgroundColor: 'rgba(248, 113, 113, 0.1)',
                  borderColor: 'var(--status-damage)',
                  color: 'var(--status-damage)',
                }}
              >
                {saveError}
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div
          className="px-3.5 sm:px-6 py-3 sm:py-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={onReviewBoard}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] px-3.5 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-strong)',
            }}
          >
            <Eye className="w-3.5 h-3.5 shrink-0" />
            Review Final Board
          </button>

          <button
            type="button"
            onClick={onExitGame}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] px-4 py-2 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#ffffff',
            }}
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            Return to Lobby / View Pod Stats
          </button>
        </div>
      </div>
    </div>
  );
}
