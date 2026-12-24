import { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Clock,
  Flame,
  Play,
  Puzzle,
  RotateCcw,
  Search,
  Sparkles,
  Swords,
  Trophy,
  X,
} from 'lucide-react';
import type { PuzzleDefinition, PuzzleDifficulty } from '@/types';
import { ALL_PUZZLES, EASY_PUZZLES, HARD_PUZZLES, MEDIUM_PUZZLES, getDailyPuzzles } from '@/data';
import {
  getEffectiveStreak,
  getSolvedTodayCount,
  isPuzzleSolved,
  loadPuzzleProgress,
  type PuzzleProgress,
} from './puzzleProgress';

export interface PuzzlesViewProps {
  /** Optional UTC `YYYY-MM-DD` override (defaults to today UTC). */
  dateIso?: string;
  /** Reactive progress state from parent; falls back to localStorage when omitted. */
  progress?: PuzzleProgress;
  /** Called when the player launches any puzzle into `GameTableView`. */
  onLaunchPuzzle: (puzzle: PuzzleDefinition) => void;
}

type DifficultyFilter = 'all' | PuzzleDifficulty;
type StatusFilter = 'all' | 'unsolved' | 'solved';

const BASIC_LAND_NAMES = new Set(['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes']);

export const DIFFICULTY_STYLES: Record<
  PuzzleDifficulty,
  {
    label: string;
    color: string;
    softBg: string;
    border: string;
    ctaBg: string;
    ctaText: string;
  }
> = {
  easy: {
    label: 'Easy',
    color: 'var(--status-success)',
    softBg: 'rgba(34, 197, 94, 0.14)',
    border: 'rgba(34, 197, 94, 0.42)',
    ctaBg: 'var(--status-success)',
    ctaText: '#08120c',
  },
  medium: {
    label: 'Medium',
    color: 'var(--status-warning)',
    softBg: 'rgba(251, 191, 36, 0.14)',
    border: 'rgba(251, 191, 36, 0.44)',
    ctaBg: 'var(--status-warning)',
    ctaText: '#141004',
  },
  hard: {
    label: 'Hard',
    color: 'var(--status-damage)',
    softBg: 'rgba(248, 113, 113, 0.14)',
    border: 'rgba(248, 113, 113, 0.44)',
    ctaBg: 'var(--status-damage)',
    ctaText: '#180909',
  },
};

function getHighlightCardNames(puzzle: PuzzleDefinition, limit = 3): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const c of puzzle.player.cards) {
    const key = c.cardName.trim().toLowerCase();
    if (BASIC_LAND_NAMES.has(key) || seen.has(key)) continue;
    seen.add(key);
    names.push(c.cardName);
    if (names.length >= limit) break;
  }
  return names;
}

function puzzleMatchesQuery(puzzle: PuzzleDefinition, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  if (puzzle.title.toLowerCase().includes(normalizedQuery)) return true;
  if (puzzle.theme.toLowerCase().includes(normalizedQuery)) return true;
  if (puzzle.summary.toLowerCase().includes(normalizedQuery)) return true;
  if (puzzle.id.toLowerCase().includes(normalizedQuery)) return true;
  for (const c of puzzle.player.cards) {
    if (c.cardName.toLowerCase().includes(normalizedQuery)) return true;
  }
  for (const opp of puzzle.opponents) {
    if (opp.name.toLowerCase().includes(normalizedQuery)) return true;
    for (const c of opp.cards) {
      if (c.cardName.toLowerCase().includes(normalizedQuery)) return true;
    }
  }
  return false;
}

export function PuzzlesView({ dateIso, progress: progressProp, onLaunchPuzzle }: PuzzlesViewProps) {
  const [difficultyFilter, setDifficultyFilter] = useState<DifficultyFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const fallbackProgress = useMemo(() => loadPuzzleProgress(), []);
  const progress = progressProp ?? fallbackProgress;

  const daily = useMemo(() => getDailyPuzzles(dateIso), [dateIso]);
  const dailyIdSet = useMemo(() => {
    const set = new Set<string>();
    if (daily.easy) set.add(daily.easy.id);
    if (daily.medium) set.add(daily.medium.id);
    if (daily.hard) set.add(daily.hard.id);
    return set;
  }, [daily]);

  const solvedTodayCount = useMemo(
    () => getSolvedTodayCount(progress, daily),
    [progress, daily]
  );
  const availableDailyCount = useMemo(
    () => [daily.easy, daily.medium, daily.hard].filter(Boolean).length,
    [daily]
  );
  const activeStreak = useMemo(
    () => getEffectiveStreak(progress, daily.dateIso),
    [progress, daily.dateIso]
  );

  const totalSolvedCount = useMemo(
    () => ALL_PUZZLES.filter((p) => isPuzzleSolved(progress, p.id)).length,
    [progress]
  );
  const completionPct =
    ALL_PUZZLES.length > 0 ? Math.round((totalSolvedCount / ALL_PUZZLES.length) * 100) : 0;

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredArchive = useMemo(() => {
    return ALL_PUZZLES.filter((puzzle) => {
      if (difficultyFilter !== 'all' && puzzle.difficulty !== difficultyFilter) {
        return false;
      }
      const solved = isPuzzleSolved(progress, puzzle.id);
      if (statusFilter === 'solved' && !solved) return false;
      if (statusFilter === 'unsolved' && solved) return false;
      return puzzleMatchesQuery(puzzle, normalizedQuery);
    });
  }, [difficultyFilter, statusFilter, progress, normalizedQuery]);

  const dailySlots: Array<{ difficulty: PuzzleDifficulty; puzzle: PuzzleDefinition | null }> = [
    { difficulty: 'easy', puzzle: daily.easy },
    { difficulty: 'medium', puzzle: daily.medium },
    { difficulty: 'hard', puzzle: daily.hard },
  ];

  const difficultyCounts: Record<DifficultyFilter, number> = {
    all: ALL_PUZZLES.length,
    easy: EASY_PUZZLES.length,
    medium: MEDIUM_PUZZLES.length,
    hard: HARD_PUZZLES.length,
  };

  const hasActiveFilters =
    difficultyFilter !== 'all' || statusFilter !== 'all' || normalizedQuery.length > 0;

  return (
    <div className="space-y-6 pb-4" data-testid="puzzles-view">
      {/* Page Header & Daily Stats Strip */}
      <section
        className="border p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <div
              className="w-8 h-8 flex items-center justify-center border shrink-0"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Puzzle className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
            </div>
            <h1 className="text-lg sm:text-xl font-bold tracking-tight">Daily Magic Puzzles</h1>
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                borderRadius: 'var(--radius-sm)',
                fontFamily: 'var(--font-mono)',
              }}
            >
              <Calendar className="w-3 h-3 shrink-0" aria-hidden="true" />
              UTC {daily.dateIso}
            </span>
          </div>
          <p className="text-xs sm:text-sm" style={{ color: 'var(--text-secondary)' }}>
            Find the exact &ldquo;Win This Turn&rdquo; Commander line — powered by the live rules
            engine with optimal opponent blocking.
          </p>
        </div>

        {/* Streak & Daily Progress Pills */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            data-testid="daily-streak-pill"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border"
            style={{
              backgroundColor:
                activeStreak > 0 ? 'rgba(251, 191, 36, 0.14)' : 'var(--bg-elevated)',
              borderColor:
                activeStreak > 0 ? 'rgba(251, 191, 36, 0.42)' : 'var(--border-subtle)',
              color: activeStreak > 0 ? 'var(--status-warning)' : 'var(--text-secondary)',
              borderRadius: 'var(--radius-md)',
            }}
            title={
              progress.bestStreak > 0
                ? `Best streak: ${progress.bestStreak} day${progress.bestStreak === 1 ? '' : 's'}`
                : 'Solve at least 1 daily puzzle to start your streak'
            }
          >
            <Flame className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{activeStreak} Day Streak</span>
          </div>

          <div
            data-testid="daily-solved-today-pill"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border"
            style={{
              backgroundColor:
                solvedTodayCount > 0 && solvedTodayCount >= availableDailyCount
                  ? 'rgba(34, 197, 94, 0.14)'
                  : 'var(--bg-elevated)',
              borderColor:
                solvedTodayCount > 0 && solvedTodayCount >= availableDailyCount
                  ? 'rgba(34, 197, 94, 0.42)'
                  : 'var(--border-subtle)',
              color:
                solvedTodayCount > 0 && solvedTodayCount >= availableDailyCount
                  ? 'var(--status-success)'
                  : 'var(--text-primary)',
              borderRadius: 'var(--radius-md)',
            }}
            title={
              availableDailyCount < 3
                ? `${availableDailyCount} of 3 daily tiers currently available`
                : 'Daily puzzles solved today'
            }
          >
            <Trophy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{solvedTodayCount} / 3 Solved Today</span>
          </div>
        </div>
      </section>

      {/* Section 1: Today's Daily Trio */}
      <section aria-labelledby="daily-trio-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} />
            <h2 id="daily-trio-heading" className="text-sm sm:text-base font-semibold">
              Today&apos;s Daily Trio
            </h2>
          </div>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Resets daily at 00:00 UTC
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
          {dailySlots.map(({ difficulty, puzzle }) => {
            const style = DIFFICULTY_STYLES[difficulty];

            if (!puzzle) {
              return (
                <article
                  key={`daily-${difficulty}-empty`}
                  data-testid={`daily-card-${difficulty}`}
                  className="border p-4 flex flex-col justify-between gap-4 opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: 'var(--radius-lg)',
                  }}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider border"
                        style={{
                          backgroundColor: style.softBg,
                          borderColor: style.border,
                          color: style.color,
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        {style.label}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 border"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <Clock className="w-3 h-3" aria-hidden="true" />
                        Coming Soon
                      </span>
                    </div>

                    <div className="space-y-1">
                      <h3 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {style.label} Daily Challenge
                      </h3>
                      <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {difficulty === 'medium'
                          ? '33 multi-step Commander combo & stack-interaction puzzles are on the way.'
                          : '33 master-level sequencing, layer, and multiplayer lethal puzzles are on the way.'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled
                    className="w-full min-h-[40px] px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1.5 border opacity-60 cursor-not-allowed"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-muted)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                    Coming Soon
                  </button>
                </article>
              );
            }

            const solvedToday = Boolean(progress.dailyCompletions[daily.dateIso]?.[difficulty]);
            const solvedInArchive = !solvedToday && isPuzzleSolved(progress, puzzle.id);
            const oppSummary =
              puzzle.opponents.length === 1
                ? `${puzzle.opponents[0].name} (${puzzle.opponents[0].life} life)`
                : `${puzzle.opponents.length} Opponents`;

            return (
              <article
                key={puzzle.id}
                data-testid={`daily-card-${difficulty}`}
                className="border p-4 flex flex-col justify-between gap-4 transition-colors"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: solvedToday ? 'rgba(34, 197, 94, 0.48)' : style.border,
                  borderRadius: 'var(--radius-lg)',
                }}
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                      <span
                        className="inline-flex items-center px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider border shrink-0"
                        style={{
                          backgroundColor: style.softBg,
                          borderColor: style.border,
                          color: style.color,
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        {style.label}
                      </span>
                      <span
                        className="text-[11px] px-2 py-0.5 border truncate max-w-[180px]"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                        title={puzzle.theme}
                      >
                        {puzzle.theme}
                      </span>
                    </div>

                    {solvedToday ? (
                      <span
                        data-testid={`daily-solved-today-badge-${difficulty}`}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 border shrink-0"
                        style={{
                          backgroundColor: 'rgba(34, 197, 94, 0.16)',
                          borderColor: 'rgba(34, 197, 94, 0.42)',
                          color: 'var(--status-success)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                        Solved Today
                      </span>
                    ) : solvedInArchive ? (
                      <span
                        data-testid={`daily-archive-solved-badge-${difficulty}`}
                        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 border shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-muted)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                        title="Previously solved in the archive — solve today's daily to earn your Daily Streak"
                      >
                        <CheckCircle2 className="w-3 h-3 opacity-70" aria-hidden="true" />
                        Solved in archive
                      </span>
                    ) : null}
                  </div>

                  <div className="space-y-1">
                    <h3 className="text-base font-bold leading-snug">{puzzle.title}</h3>
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {puzzle.summary}
                    </p>
                  </div>

                  <div
                    className="px-2.5 py-2 border text-[11px] space-y-1"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                      <Swords className="w-3 h-3 shrink-0" style={{ color: style.color }} aria-hidden="true" />
                      <span>{puzzle.objective}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      <span className="truncate">
                        You ({puzzle.player.life} life) vs {oppSummary}
                      </span>
                      <span className="shrink-0 font-mono">Turn {puzzle.turnNumber ?? 5}</span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onLaunchPuzzle(puzzle)}
                  className="w-full min-h-[40px] px-3 py-2 text-xs font-semibold flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90 cursor-pointer"
                  style={
                    solvedToday
                      ? {
                          backgroundColor: 'var(--bg-elevated)',
                          border: '1px solid var(--border-strong)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-md)',
                        }
                      : {
                          backgroundColor: style.ctaBg,
                          color: style.ctaText,
                          borderRadius: 'var(--radius-md)',
                        }
                  }
                >
                  {solvedToday ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      Replay Puzzle
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      Play Daily
                    </>
                  )}
                </button>
              </article>
            );
          })}
        </div>
      </section>

      {/* Section 2: Full Puzzle Archive */}
      <section aria-labelledby="archive-heading" className="space-y-3">
        <div
          className="border p-3.5 sm:p-4 space-y-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          {/* Archive Header & Completion Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id="archive-heading" className="text-sm sm:text-base font-semibold">
                Full Puzzle Archive
              </h2>
              <span
                data-testid="archive-progress-pill"
                className="text-xs font-semibold px-2 py-0.5 border font-mono"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                Solved {totalSolvedCount} / {ALL_PUZZLES.length}
              </span>
            </div>

            <div className="flex items-center gap-2.5 min-w-[160px] sm:w-56">
              <div
                className="flex-1 h-2 overflow-hidden border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: '9999px',
                }}
                aria-hidden="true"
              >
                <div
                  className="h-full transition-all duration-300"
                  style={{
                    width: `${completionPct}%`,
                    backgroundColor: 'var(--status-success)',
                  }}
                />
              </div>
              <span
                className="text-[11px] font-mono shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                {completionPct}%
              </span>
            </div>
          </div>

          {/* Filter & Search Bar */}
          <div className="flex flex-col md:flex-row md:items-center gap-2.5">
            {/* Difficulty segmented filter */}
            <div
              role="group"
              aria-label="Filter by difficulty"
              className="flex items-center gap-1 p-1 border overflow-x-auto no-scrollbar"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {(['all', 'easy', 'medium', 'hard'] as DifficultyFilter[]).map((diff) => {
                const active = difficultyFilter === diff;
                const label =
                  diff === 'all' ? 'All' : DIFFICULTY_STYLES[diff].label;
                return (
                  <button
                    key={diff}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDifficultyFilter(diff)}
                    className="px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                      color: active
                        ? diff === 'all'
                          ? 'var(--text-primary)'
                          : DIFFICULTY_STYLES[diff].color
                        : 'var(--text-secondary)',
                      border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {label}{' '}
                    <span className="opacity-70 font-mono text-[10px]">
                      ({difficultyCounts[diff]})
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Status segmented filter */}
            <div
              role="group"
              aria-label="Filter by status"
              className="flex items-center gap-1 p-1 border shrink-0"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'unsolved', label: 'Unsolved' },
                  { id: 'solved', label: 'Solved' },
                ] as Array<{ id: StatusFilter; label: string }>
              ).map((st) => {
                const active = statusFilter === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(st.id)}
                    className="flex-1 md:flex-none px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                      border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>

            {/* Search input */}
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-muted)' }}
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, theme, or card name..."
                aria-label="Search puzzles"
                className="w-full pl-8 pr-8 py-1.5 text-xs border focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-md)',
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Archive Results Grid */}
        {filteredArchive.length === 0 ? (
          <div
            className="border p-8 text-center space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {difficultyFilter !== 'all' && difficultyCounts[difficultyFilter] === 0
                ? `${DIFFICULTY_STYLES[difficultyFilter].label} puzzles are coming soon!`
                : 'No puzzles match your current filters.'}
            </p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              {difficultyFilter !== 'all' && difficultyCounts[difficultyFilter] === 0
                ? 'Try exploring the available puzzles in the archive while new tiers are added.'
                : 'Try adjusting your difficulty, status, or search keywords.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setDifficultyFilter('all');
                  setStatusFilter('all');
                  setSearchQuery('');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                Clear Filters
              </button>
            )}
          </div>
        ) : (
          <div
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
            data-testid="puzzle-archive-grid"
          >
            {filteredArchive.map((puzzle) => {
              const style = DIFFICULTY_STYLES[puzzle.difficulty];
              const solved = isPuzzleSolved(progress, puzzle.id);
              const isTodayDaily = dailyIdSet.has(puzzle.id);
              const featuredCards = getHighlightCardNames(puzzle, 3);

              return (
                <article
                  key={puzzle.id}
                  data-testid={`archive-card-${puzzle.id}`}
                  className="border p-3.5 flex flex-col justify-between gap-3 transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: solved ? 'rgba(34, 197, 94, 0.36)' : 'var(--border-subtle)',
                    borderRadius: 'var(--radius-lg)',
                  }}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <span
                          className="text-[10px] font-mono uppercase px-1.5 py-0.5 border"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-muted)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {puzzle.id}
                        </span>
                        <span
                          className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 border"
                          style={{
                            backgroundColor: style.softBg,
                            borderColor: style.border,
                            color: style.color,
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {style.label}
                        </span>
                        {isTodayDaily && (
                          <span
                            className="text-[10px] font-semibold px-1.5 py-0.5 border"
                            style={{
                              backgroundColor: 'rgba(59, 130, 246, 0.14)',
                              borderColor: 'rgba(59, 130, 246, 0.38)',
                              color: 'var(--accent-hover)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            Daily
                          </span>
                        )}
                      </div>

                      {solved && (
                        <CheckCircle2
                          className="w-4 h-4 shrink-0"
                          style={{ color: 'var(--status-success)' }}
                          aria-label="Solved"
                        />
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <h3 className="text-sm font-semibold leading-snug">{puzzle.title}</h3>
                      <p className="text-[11px] font-medium" style={{ color: 'var(--accent-hover)' }}>
                        {puzzle.theme}
                      </p>
                      <p
                        className="text-xs leading-relaxed line-clamp-2"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {puzzle.summary}
                      </p>
                    </div>

                    {featuredCards.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {featuredCards.map((name) => (
                          <span
                            key={name}
                            className="text-[10px] px-1.5 py-0.5 border truncate max-w-[160px]"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            {name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {puzzle.opponents.length === 1
                        ? `1v1 · ${puzzle.opponents[0].life} life`
                        : `${puzzle.opponents.length + 1}P Pod`}
                    </span>
                    <button
                      type="button"
                      onClick={() => onLaunchPuzzle(puzzle)}
                      aria-label={`${solved ? 'Replay' : 'Play'} puzzle: ${puzzle.title}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] text-xs font-semibold transition-opacity hover:opacity-90 cursor-pointer"
                      style={
                        solved
                          ? {
                              backgroundColor: 'var(--bg-elevated)',
                              border: '1px solid var(--border-strong)',
                              color: 'var(--text-primary)',
                              borderRadius: 'var(--radius-md)',
                            }
                          : {
                              backgroundColor: 'var(--accent-primary)',
                              color: '#ffffff',
                              borderRadius: 'var(--radius-md)',
                            }
                      }
                    >
                      {solved ? (
                        <>
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          Replay
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3" aria-hidden="true" />
                          Play
                        </>
                      )}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
