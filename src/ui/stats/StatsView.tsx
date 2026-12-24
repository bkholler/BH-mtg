import { useEffect, useState } from 'react';
import {
  Award,
  ChevronDown,
  ChevronRight,
  Clock,
  Crown,
  Download,
  Film,
  Flame,
  Layers,
  RefreshCw,
  Swords,
  Trash2,
  Trophy,
  Users,
} from 'lucide-react';
import type { MatchReplay, PodStatsSummary, UserProfile } from '@/types';
import {
  buildReplayFilename,
  exportReplayAsMarkdown,
  replayService,
  statsService,
} from '@/services';
import { ReplayViewerModal } from '@/ui/replay/ReplayViewerModal';
import { ColorIdentityPips, formatDuration, sanitizeImageUrl } from '@/ui/shared/ManaPips';

function formatPercent(rate: number): string {
  const normalized = rate <= 1 ? rate * 100 : rate;
  return `${Math.round(normalized)}%`;
}

function formatShortDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatEliminationReason(reason?: string): string {
  if (!reason) return 'Survived';
  const labels: Record<string, string> = {
    life: '0 Life',
    commander_damage: '21 Cmd Dmg',
    poison: 'Poison',
    deck_out: 'Decked Out',
    concede: 'Conceded',
    effect: 'Card Effect',
  };
  return labels[reason] ?? reason;
}

export interface StatsViewProps {
  user?: UserProfile;
  mode?: 'firebase' | 'local-dev';
}

export function StatsView({ user, mode = 'local-dev' }: StatsViewProps = {}) {
  const [stats, setStats] = useState<PodStatsSummary | null>(null);
  const [replays, setReplays] = useState<MatchReplay[]>([]);
  const [activeReplay, setActiveReplay] = useState<MatchReplay | null>(null);
  const [replayActionError, setReplayActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cardTab, setCardTab] = useState<'included' | 'cast'>('included');
  const [expandedMatchIds, setExpandedMatchIds] = useState<Record<string, boolean>>({});

  const loadStats = async () => {
    setLoading(true);
    setError(null);
    setReplayActionError(null);
    try {
      const [data, savedReplays] = await Promise.all([
        statsService.getPodStats(),
        replayService.listReplays().catch(() => [] as MatchReplay[]),
      ]);
      setStats(data);
      setReplays(savedReplays);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pod statistics.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteReplay = async (replayId: string) => {
    setReplayActionError(null);
    try {
      await replayService.deleteReplay(replayId);
      setReplays((prev) => prev.filter((r) => r.id !== replayId));
      if (activeReplay?.id === replayId) {
        setActiveReplay(null);
      }
    } catch (err) {
      setReplayActionError(
        err instanceof Error ? err.message : 'Could not delete replay. Only the creator can delete it.'
      );
    }
  };

  const handleQuickExportMarkdown = (replay: MatchReplay) => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const content = exportReplayAsMarkdown(replay);
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildReplayFilename(replay, 'md');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    void loadStats();
  }, []);

  const toggleMatch = (matchId: string) => {
    setExpandedMatchIds((prev) => ({ ...prev, [matchId]: !prev[matchId] }));
  };

  if (loading && !stats) {
    return (
      <div
        className="p-10 border text-center text-sm"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--text-secondary)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        Loading pod statistics...
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="p-5 border text-sm space-y-3"
        style={{
          backgroundColor: 'rgba(248, 113, 113, 0.08)',
          borderColor: 'var(--status-damage)',
          color: 'var(--status-damage)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div>{error}</div>
        <button
          type="button"
          onClick={() => void loadStats()}
          className="px-3 py-1.5 text-xs border cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
            color: 'var(--text-primary)',
            borderRadius: 'var(--radius-sm)',
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  if (!stats) return null;

  const displayedCards =
    cardTab === 'included' ? stats.mostPlayedCards : stats.mostCastCards;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Pod Statistics &amp; History</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
            Lifetime Commander metrics across completed pod matches, commanders, and staples.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadStats()}
          className="px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium border flex items-center gap-1.5 cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
            borderRadius: 'var(--radius-md)',
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Stats
        </button>
      </div>

      {/* KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5" aria-label="Pod KPI summary">
        <div
          className="p-3 sm:p-4 border space-y-1 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="flex items-center justify-between gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="truncate">Total Matches</span>
            <Trophy className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
          </div>
          <div className="text-xl sm:text-2xl font-bold truncate" style={{ fontFamily: 'var(--font-mono)' }}>
            {stats.totalMatches}
          </div>
        </div>

        <div
          className="p-3 sm:p-4 border space-y-1 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="flex items-center justify-between gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="truncate">Avg Turns</span>
            <Swords className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
          </div>
          <div className="text-xl sm:text-2xl font-bold truncate" style={{ fontFamily: 'var(--font-mono)' }}>
            {stats.averageMatchTurns.toFixed(1)}
          </div>
        </div>

        <div
          className="p-3 sm:p-4 border space-y-1 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="flex items-center justify-between gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="truncate">Avg Duration</span>
            <Clock className="w-4 h-4 shrink-0" style={{ color: 'var(--status-buff)' }} />
          </div>
          <div className="text-xl sm:text-2xl font-bold truncate" style={{ fontFamily: 'var(--font-mono)' }}>
            {formatDuration(stats.averageMatchDurationSeconds)}
          </div>
        </div>

        <div
          className="p-3 sm:p-4 border space-y-1 min-w-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="flex items-center justify-between gap-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            <span className="truncate">Active Players</span>
            <Users className="w-4 h-4 shrink-0" style={{ color: 'var(--status-success)' }} />
          </div>
          <div className="text-xl sm:text-2xl font-bold truncate" style={{ fontFamily: 'var(--font-mono)' }}>
            {stats.players.length}
          </div>
        </div>
      </section>

      {/* Player Leaderboard */}
      <section
        className="border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Award className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
          <h2 className="text-sm font-semibold">Player Leaderboard</h2>
        </div>

        {stats.players.length === 0 ? (
          <p className="p-6 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
            Complete a match to populate the pod leaderboard.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] text-left text-xs border-collapse">
              <thead>
                <tr
                  className="border-b uppercase tracking-wider text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-muted)',
                  }}
                >
                  <th className="py-2.5 px-3 sm:px-4 whitespace-nowrap">Player</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Winrate</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">W / L</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Avg Place</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Favorite Commander</th>
                  <th className="py-2.5 px-3 sm:px-4 whitespace-nowrap">Recent Form</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {stats.players.map((p, idx) => {
                  const pctNum = p.winRate <= 1 ? p.winRate * 100 : p.winRate;
                  return (
                    <tr key={p.uid} style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-3 px-3 sm:px-4 font-medium whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-5 text-[11px]"
                            style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                          >
                            #{idx + 1}
                          </span>
                          <span>{p.displayName}</span>
                          {p.isBot && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 border"
                              style={{
                                color: 'var(--text-muted)',
                                borderColor: 'var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              Bot
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span
                            className="font-semibold w-9"
                            style={{ fontFamily: 'var(--font-mono)' }}
                          >
                            {formatPercent(p.winRate)}
                          </span>
                          <div
                            className="w-20 h-1.5 overflow-hidden hidden sm:block"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <div
                              className="h-full"
                              style={{
                                width: `${Math.min(100, Math.round(pctNum))}%`,
                                backgroundColor: 'var(--accent-primary)',
                              }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap" style={{ fontFamily: 'var(--font-mono)' }}>
                        <span style={{ color: 'var(--status-success)' }}>{p.wins}W</span>
                        {' / '}
                        <span style={{ color: 'var(--text-secondary)' }}>{p.losses}L</span>
                      </td>
                      <td
                        className="py-3 px-3 whitespace-nowrap"
                        style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
                      >
                        {p.averagePlacement.toFixed(2)}
                      </td>
                      <td className="py-3 px-3" style={{ color: 'var(--text-secondary)' }}>
                        {p.favoriteCommander ?? '—'}
                      </td>
                      <td className="py-3 px-3 sm:px-4 whitespace-nowrap">
                        <div className="flex items-center gap-1">
                          {p.recentResults.slice(0, 6).map((res, rIdx) => (
                            <span
                              key={rIdx}
                              className="w-5 h-5 inline-flex items-center justify-center text-[10px] font-bold border"
                              style={{
                                backgroundColor:
                                  res === 'W'
                                    ? 'rgba(34, 197, 94, 0.14)'
                                    : 'rgba(248, 113, 113, 0.10)',
                                borderColor:
                                  res === 'W' ? 'var(--status-success)' : 'var(--border-subtle)',
                                color:
                                  res === 'W' ? 'var(--status-success)' : 'var(--text-muted)',
                                fontFamily: 'var(--font-mono)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              {res}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Best Commanders + Most Played Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Best Commanders */}
        <section
          className="lg:col-span-7 border overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div
            className="px-4 py-3 border-b flex items-center gap-2"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <Crown className="w-4 h-4" style={{ color: 'var(--status-warning)' }} />
            <h2 className="text-sm font-semibold">Best Performing Commanders</h2>
          </div>

          {stats.commanders.length === 0 ? (
            <p className="p-6 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
              No commander records yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left text-xs border-collapse">
                <thead>
                  <tr
                    className="border-b uppercase tracking-wider text-[10px]"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                    }}
                  >
                    <th className="py-2.5 px-3 sm:px-4 whitespace-nowrap">Commander</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Colors</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Winrate</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Games</th>
                    <th className="py-2.5 px-3 sm:px-4 whitespace-nowrap">Pilots</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                  {stats.commanders.map((cmd) => {
                    const safeImageUrl = sanitizeImageUrl(cmd.imageUrl);
                    return (
                    <tr key={cmd.commanderName} style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-2.5 px-3 sm:px-4 font-medium">
                        <div className="flex items-center gap-2.5">
                          {safeImageUrl && (
                            <img
                              src={safeImageUrl}
                              alt=""
                              className="w-9 h-6 object-cover shrink-0 border"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            />
                          )}
                          <span>{cmd.commanderName}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <ColorIdentityPips colors={cmd.colorIdentity} size="xs" />
                      </td>
                      <td
                        className="py-2.5 px-3 font-semibold whitespace-nowrap"
                        style={{
                          color:
                            cmd.winRate >= 0.3 ? 'var(--status-success)' : 'var(--text-primary)',
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        {formatPercent(cmd.winRate)}
                      </td>
                      <td
                        className="py-2.5 px-3 whitespace-nowrap"
                        style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
                      >
                        {cmd.wins}W / {cmd.gamesPlayed}G
                      </td>
                      <td className="py-2.5 px-3 sm:px-4" style={{ color: 'var(--text-muted)' }}>
                        {cmd.pilots.join(', ')}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Most Played Cards */}
        <section
          className="lg:col-span-5 border overflow-hidden"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div
            className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2">
              {cardTab === 'included' ? (
                <Layers className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
              ) : (
                <Flame className="w-4 h-4" style={{ color: 'var(--status-warning)' }} />
              )}
              <h2 className="text-sm font-semibold">Most Played Cards</h2>
            </div>

            <div
              className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto border p-0.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <button
                type="button"
                onClick={() => setCardTab('included')}
                className="px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 font-medium text-center leading-tight cursor-pointer"
                style={{
                  backgroundColor: cardTab === 'included' ? 'var(--bg-elevated)' : 'transparent',
                  color: cardTab === 'included' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Most Included in Decks
              </button>
              <button
                type="button"
                onClick={() => setCardTab('cast')}
                className="px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 font-medium text-center leading-tight cursor-pointer"
                style={{
                  backgroundColor: cardTab === 'cast' ? 'var(--bg-elevated)' : 'transparent',
                  color: cardTab === 'cast' ? 'var(--text-primary)' : 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Most Frequently Cast
              </button>
            </div>
          </div>

          {displayedCards.length === 0 ? (
            <p className="p-6 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
              No card statistics recorded yet.
            </p>
          ) : (
            <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
              {displayedCards.slice(0, 12).map((card, idx) => (
                <div
                  key={card.cardName}
                  className="px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3 text-xs"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                    <span
                      className="w-5 text-[11px] shrink-0"
                      style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                    >
                      {idx + 1}.
                    </span>
                    <span className="font-medium truncate">{card.cardName}</span>
                  </div>

                  <div
                    className="flex items-center gap-2 sm:gap-3 shrink-0"
                    style={{ fontFamily: 'var(--font-mono)' }}
                  >
                    <span style={{ color: 'var(--text-primary)' }}>
                      {cardTab === 'included'
                        ? `${card.deckAppearances} decks`
                        : `${card.timesCast} casts`}
                    </span>
                    <span
                      className="text-[11px] px-1.5 py-0.5 border"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--status-buff)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                      title="Winrate when included"
                    >
                      {formatPercent(card.winRateWhenIncluded)} WR
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Past Match History */}
      <section
        className="border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div
          className="px-3.5 sm:px-4 py-3 border-b flex flex-wrap items-center justify-between gap-1.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <h2 className="text-sm font-semibold">Past Match History ({stats.recentMatches.length})</h2>
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Click a match to inspect seats, commanders, final life, and eliminations
          </span>
        </div>

        {stats.recentMatches.length === 0 ? (
          <p className="p-6 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
            No completed matches recorded yet.
          </p>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {stats.recentMatches.map((match) => {
              const isExpanded = Boolean(expandedMatchIds[match.id]);
              const sortedPlayers = [...match.players].sort((a, b) => a.placement - b.placement);
              return (
                <div key={match.id} style={{ borderColor: 'var(--border-subtle)' }}>
                  <button
                    type="button"
                    onClick={() => toggleMatch(match.id)}
                    aria-expanded={isExpanded}
                    className="w-full px-3 sm:px-4 py-3 text-left flex flex-wrap items-center justify-between gap-3 hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      ) : (
                        <ChevronRight className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold">
                            {match.roomName || 'Commander Pod Match'}
                          </span>
                          {match.winnerName && (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium border"
                              style={{
                                backgroundColor: 'rgba(34, 197, 94, 0.12)',
                                borderColor: 'var(--status-success)',
                                color: 'var(--status-success)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              <Trophy className="w-3 h-3" />
                              Winner: {match.winnerName}
                            </span>
                          )}
                        </div>
                        <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                          {formatShortDate(match.completedAt)} &middot; {match.playerCount} Players
                          &middot; {match.turnsPlayed} Turns &middot;{' '}
                          {formatDuration(match.durationSeconds)}
                        </div>
                      </div>
                    </div>

                    <div className="text-xs hidden md:block" style={{ color: 'var(--text-secondary)' }}>
                      {sortedPlayers.map((p) => p.commanders[0] || p.deckName).join(' vs ')}
                    </div>
                  </button>

                  {isExpanded && (
                    <div
                      className="px-3 sm:px-4 pb-4 pt-2 border-t"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[520px] text-left text-xs border-collapse">
                          <thead>
                            <tr
                              className="border-b text-[10px] uppercase tracking-wider"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-muted)',
                              }}
                            >
                              <th className="py-2 pr-3 whitespace-nowrap">Place</th>
                              <th className="py-2 px-3 whitespace-nowrap">Player</th>
                              <th className="py-2 px-3 whitespace-nowrap">Commander(s)</th>
                              <th className="py-2 px-3 whitespace-nowrap">Colors</th>
                              <th className="py-2 px-3 whitespace-nowrap">Final Life</th>
                              <th className="py-2 pl-3 whitespace-nowrap">Outcome</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                            {sortedPlayers.map((pl) => (
                              <tr key={pl.playerId} style={{ borderColor: 'var(--border-subtle)' }}>
                                <td
                                  className="py-2 pr-3 font-bold whitespace-nowrap"
                                  style={{
                                    color: pl.isWinner
                                      ? 'var(--status-success)'
                                      : 'var(--text-muted)',
                                    fontFamily: 'var(--font-mono)',
                                  }}
                                >
                                  #{pl.placement}
                                </td>
                                <td className="py-2 px-3 font-medium whitespace-nowrap">
                                  {pl.displayName}
                                  {pl.isBot ? ' (Bot)' : ''}
                                </td>
                                <td className="py-2 px-3" style={{ color: 'var(--text-secondary)' }}>
                                  <div>{pl.commanders.join(' + ') || pl.deckName}</div>
                                  {pl.commanders.length > 0 && pl.deckName && (
                                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                      {pl.deckName}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  <ColorIdentityPips colors={pl.colorIdentity} size="xs" />
                                </td>
                                <td
                                  className="py-2 px-3 whitespace-nowrap"
                                  style={{
                                    color:
                                      pl.finalLife <= 0
                                        ? 'var(--status-damage)'
                                        : 'var(--text-primary)',
                                    fontFamily: 'var(--font-mono)',
                                  }}
                                >
                                  {pl.finalLife}
                                </td>
                                <td className="py-2 pl-3 whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>
                                  {pl.isWinner
                                    ? 'Winner'
                                    : formatEliminationReason(pl.eliminatedReason)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Saved Match Replays & Exportable Game Logs */}
      <section
        aria-label="Saved Match Replays"
        className="border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div
          className="px-3.5 sm:px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <Film className="w-4 h-4" style={{ color: 'var(--accent-hover)' }} />
            <h2 className="text-sm font-semibold">Saved Match Replays ({replays.length})</h2>
          </div>
          <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            Scrub turn-by-turn progression or export play-by-play transcripts (.md / .txt)
          </span>
        </div>

        {replayActionError && (
          <div
            role="alert"
            className="mx-3.5 sm:mx-4 mt-3 px-3 py-2 border text-xs"
            style={{
              backgroundColor: 'rgba(248, 113, 113, 0.08)',
              borderColor: 'var(--status-damage)',
              color: 'var(--status-damage)',
              borderRadius: 'var(--radius-sm)',
            }}
          >
            {replayActionError}
          </div>
        )}

        {replays.length === 0 ? (
          <p className="p-6 text-xs text-center" style={{ color: 'var(--text-muted)' }}>
            No saved replays yet. Click &ldquo;Save Replay&rdquo; on the post-game victory screen to archive a match.
          </p>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
            {replays.map((replay) => {
              const canDelete =
                mode === 'local-dev' || !user || replay.savedByUid === user.uid;
              return (
              <div
                key={replay.id}
                className="px-3.5 sm:px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold truncate">{replay.title}</span>
                    {replay.winnerName && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold border"
                        style={{
                          backgroundColor: 'rgba(34, 197, 94, 0.12)',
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
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {formatShortDate(replay.createdAt)} &middot; {replay.players.length} Players
                    &middot; {replay.totalTurns} Turns &middot; {replay.logEntries.length} Log Entries
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setActiveReplay(replay)}
                    className="px-3 py-1.5 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:brightness-110"
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Film className="w-3.5 h-3.5" />
                    Watch Replay
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickExportMarkdown(replay)}
                    className="px-2.5 py-1.5 text-xs font-medium border inline-flex items-center gap-1 cursor-pointer hover:brightness-110"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                    title="Export Markdown transcript"
                  >
                    <Download className="w-3.5 h-3.5" />
                    .md
                  </button>
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteReplay(replay.id)}
                      aria-label={`Delete replay ${replay.title}`}
                      className="p-1.5 border cursor-pointer hover:brightness-110"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--status-damage)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                      title="Delete saved replay"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {activeReplay && (
        <ReplayViewerModal
          replay={activeReplay}
          onClose={() => setActiveReplay(null)}
        />
      )}
    </div>
  );
}
