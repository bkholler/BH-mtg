import type {
  DailyPuzzleSet,
  GameAction,
  PuzzleDefinition,
  PuzzleDifficulty,
  TargetRef,
} from '@/types';

export const PUZZLE_PROGRESS_STORAGE_KEY = 'bh-mtg.puzzle-progress.v1';

export interface DailyCompletionEntry {
  hard?: boolean;
  brutal?: boolean;
  /** Puzzle IDs solved on this UTC date (daily or archive). */
  solvedIds?: string[];
}

export interface PuzzleProgress {
  /** Map of `puzzleId` -> ISO timestamp when first solved. */
  solvedPuzzles: Record<string, string>;
  /** Map of UTC `YYYY-MM-DD` -> daily difficulty completion flags. */
  dailyCompletions: Record<string, DailyCompletionEntry>;
  /** Current consecutive UTC day streak with at least 1 daily puzzle solved. */
  currentStreak: number;
  /** Longest consecutive UTC day streak achieved. */
  bestStreak: number;
  /** Most recent UTC `YYYY-MM-DD` date on which a daily puzzle was solved. */
  lastDailySolveDate?: string;
}

export function getTodayUtcDateIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function createEmptyPuzzleProgress(): PuzzleProgress {
  return {
    solvedPuzzles: {},
    dailyCompletions: {},
    currentStreak: 0,
    bestStreak: 0,
  };
}

function parseUtcDateToDayNumber(dateIso: string): number | null {
  const m = dateIso.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const day = parseInt(m[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function hasDailyCompletion(entry: DailyCompletionEntry | undefined): boolean {
  return Boolean(entry && (entry.hard || entry.brutal));
}

function computeStreaks(
  dailyCompletions: Record<string, DailyCompletionEntry>,
  referenceDateIso: string
): { currentStreak: number; bestStreak: number; lastDailySolveDate?: string } {
  const completedDays: Array<{ dateIso: string; dayNum: number }> = [];
  for (const [dateIso, entry] of Object.entries(dailyCompletions)) {
    if (!hasDailyCompletion(entry)) continue;
    const dayNum = parseUtcDateToDayNumber(dateIso);
    if (dayNum !== null) {
      completedDays.push({ dateIso, dayNum });
    }
  }

  if (completedDays.length === 0) {
    return { currentStreak: 0, bestStreak: 0, lastDailySolveDate: undefined };
  }

  completedDays.sort((a, b) => a.dayNum - b.dayNum);
  const dayNumSet = new Set(completedDays.map((d) => d.dayNum));
  const lastDailySolveDate = completedDays[completedDays.length - 1].dateIso;

  // Best streak across all recorded UTC days
  let bestStreak = 1;
  let run = 1;
  for (let i = 1; i < completedDays.length; i += 1) {
    if (completedDays[i].dayNum === completedDays[i - 1].dayNum + 1) {
      run += 1;
      if (run > bestStreak) bestStreak = run;
    } else if (completedDays[i].dayNum !== completedDays[i - 1].dayNum) {
      run = 1;
    }
  }

  // Current streak: active if solved today OR yesterday (streak stays alive until today ends)
  const refDayNum = parseUtcDateToDayNumber(referenceDateIso);
  let currentStreak = 0;
  if (refDayNum !== null) {
    let cursor: number | null = null;
    if (dayNumSet.has(refDayNum)) {
      cursor = refDayNum;
    } else if (dayNumSet.has(refDayNum - 1)) {
      cursor = refDayNum - 1;
    }
    while (cursor !== null && dayNumSet.has(cursor)) {
      currentStreak += 1;
      cursor -= 1;
    }
  }

  return { currentStreak, bestStreak, lastDailySolveDate };
}

function normalizeProgress(raw: unknown): PuzzleProgress {
  if (!raw || typeof raw !== 'object') {
    return createEmptyPuzzleProgress();
  }
  const obj = raw as Record<string, unknown>;
  const solvedPuzzles: Record<string, string> = {};
  if (obj.solvedPuzzles && typeof obj.solvedPuzzles === 'object') {
    for (const [k, v] of Object.entries(obj.solvedPuzzles as Record<string, unknown>)) {
      if (typeof v === 'string' && k.trim().length > 0) {
        solvedPuzzles[k] = v;
      }
    }
  }

  const dailyCompletions: Record<string, DailyCompletionEntry> = {};
  if (obj.dailyCompletions && typeof obj.dailyCompletions === 'object') {
    for (const [dateKey, entryRaw] of Object.entries(
      obj.dailyCompletions as Record<string, unknown>
    )) {
      if (!entryRaw || typeof entryRaw !== 'object') continue;
      const e = entryRaw as Record<string, unknown>;
      const solvedIds = Array.isArray(e.solvedIds)
        ? e.solvedIds.filter((x): x is string => typeof x === 'string')
        : undefined;
      const hard = e.hard === true ? true : undefined;
      const brutal = e.brutal === true ? true : undefined;
      const dedupSolvedIds =
        solvedIds && solvedIds.length > 0 ? Array.from(new Set(solvedIds)) : undefined;
      if (hard || brutal || dedupSolvedIds) {
        dailyCompletions[dateKey] = {
          hard,
          brutal,
          solvedIds: dedupSolvedIds,
        };
      }
    }
  }

  const streaks = computeStreaks(dailyCompletions, getTodayUtcDateIso());
  const storedBest = typeof obj.bestStreak === 'number' && Number.isFinite(obj.bestStreak)
    ? Math.max(0, Math.floor(obj.bestStreak))
    : 0;

  return {
    solvedPuzzles,
    dailyCompletions,
    currentStreak: streaks.currentStreak,
    bestStreak: Math.max(streaks.bestStreak, storedBest),
    lastDailySolveDate: streaks.lastDailySolveDate,
  };
}

export function loadPuzzleProgress(): PuzzleProgress {
  if (typeof window === 'undefined') {
    return createEmptyPuzzleProgress();
  }
  try {
    const raw = window.localStorage.getItem(PUZZLE_PROGRESS_STORAGE_KEY);
    if (!raw) return createEmptyPuzzleProgress();
    return normalizeProgress(JSON.parse(raw));
  } catch {
    return createEmptyPuzzleProgress();
  }
}

export function savePuzzleProgress(progress: PuzzleProgress): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PUZZLE_PROGRESS_STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Ignore storage quota or privacy-mode errors cleanly
  }
}

export function isPuzzleSolved(progress: PuzzleProgress, puzzleId: string): boolean {
  return Boolean(progress.solvedPuzzles[puzzleId]);
}

export function getEffectiveStreak(
  progress: PuzzleProgress,
  todayIso = getTodayUtcDateIso()
): number {
  return computeStreaks(progress.dailyCompletions, todayIso).currentStreak;
}

export function getSolvedTodayCount(
  progress: PuzzleProgress,
  daily: DailyPuzzleSet
): number {
  const entry = progress.dailyCompletions[daily.dateIso];
  let count = 0;
  const tiers: Array<{ key: PuzzleDifficulty; puzzle: PuzzleDefinition }> = [
    { key: 'hard', puzzle: daily.hard },
    { key: 'brutal', puzzle: daily.brutal },
  ];
  for (const { key, puzzle } of tiers) {
    if (!puzzle) continue;
    if (Boolean(entry?.[key])) {
      count += 1;
    }
  }
  return count;
}

export function computeNextPuzzleProgress(
  current: PuzzleProgress,
  puzzle: PuzzleDefinition,
  daily: DailyPuzzleSet,
  nowIso = new Date().toISOString()
): PuzzleProgress {
  const dateIso = daily.dateIso;
  const solvedPuzzles: Record<string, string> = {
    ...current.solvedPuzzles,
    [puzzle.id]: current.solvedPuzzles[puzzle.id] ?? nowIso,
  };

  const prevDay = current.dailyCompletions[dateIso] ?? {};
  const nextSolvedIds = Array.from(new Set([...(prevDay.solvedIds ?? []), puzzle.id]));
  const nextDay: DailyCompletionEntry = {
    ...prevDay,
    solvedIds: nextSolvedIds,
  };

  if (daily.hard && puzzle.id === daily.hard.id) {
    nextDay.hard = true;
  }
  if (daily.brutal && puzzle.id === daily.brutal.id) {
    nextDay.brutal = true;
  }

  const dailyCompletions: Record<string, DailyCompletionEntry> = {
    ...current.dailyCompletions,
    [dateIso]: nextDay,
  };

  const streaks = computeStreaks(dailyCompletions, dateIso);

  return {
    solvedPuzzles,
    dailyCompletions,
    currentStreak: streaks.currentStreak,
    bestStreak: Math.max(current.bestStreak, streaks.bestStreak),
    lastDailySolveDate: streaks.lastDailySolveDate ?? current.lastDailySolveDate,
  };
}

export function recordPuzzleSolved(
  puzzle: PuzzleDefinition,
  daily: DailyPuzzleSet,
  currentProgress?: PuzzleProgress,
  nowIso?: string
): PuzzleProgress;
export function recordPuzzleSolved(
  puzzle: PuzzleDefinition,
  daily: DailyPuzzleSet,
  nowIso?: string,
  currentProgress?: PuzzleProgress
): PuzzleProgress;
export function recordPuzzleSolved(
  puzzle: PuzzleDefinition,
  daily: DailyPuzzleSet,
  third?: string | PuzzleProgress,
  fourth?: string | PuzzleProgress
): PuzzleProgress {
  let current: PuzzleProgress | undefined;
  let nowIso: string | undefined;

  if (typeof third === 'string') {
    nowIso = third;
    if (fourth && typeof fourth !== 'string') {
      current = fourth;
    }
  } else if (third) {
    current = third;
    if (typeof fourth === 'string') {
      nowIso = fourth;
    }
  }

  const base = current ?? loadPuzzleProgress();
  const next = computeNextPuzzleProgress(base, puzzle, daily, nowIso ?? new Date().toISOString());
  savePuzzleProgress(next);
  return next;
}

export function pickNextPuzzle(
  currentPuzzle: PuzzleDefinition,
  allPuzzles: PuzzleDefinition[],
  daily: DailyPuzzleSet,
  progress: PuzzleProgress
): PuzzleDefinition | null {
  // 1. Prefer the next puzzle not yet solved today in today's Daily Duo (Hard -> Brutal)
  const entry = progress.dailyCompletions[daily.dateIso];
  const dailyTiers: Array<{ key: PuzzleDifficulty; puzzle: PuzzleDefinition }> = [
    { key: 'hard', puzzle: daily.hard },
    { key: 'brutal', puzzle: daily.brutal },
  ];
  const unsolvedDaily = dailyTiers.find(
    ({ key, puzzle }) =>
      puzzle.id !== currentPuzzle.id && !Boolean(entry?.[key])
  )?.puzzle;
  if (unsolvedDaily) return unsolvedDaily;

  // 2. Otherwise pick the next unsolved puzzle in the archive after the current puzzle
  if (allPuzzles.length <= 1) return null;
  const currentIdx = allPuzzles.findIndex((p) => p.id === currentPuzzle.id);
  const startIdx = currentIdx >= 0 ? currentIdx : 0;

  for (let offset = 1; offset < allPuzzles.length; offset += 1) {
    const candidate = allPuzzles[(startIdx + offset) % allPuzzles.length];
    if (!isPuzzleSolved(progress, candidate.id)) {
      return candidate;
    }
  }

  // 3. All puzzles solved — cycle cleanly to the next archive puzzle
  return allPuzzles[(startIdx + 1) % allPuzzles.length] ?? null;
}

/**
 * Pure presentation formatter turning a puzzle's `solution` action list into readable
 * human-friendly steps using card names and seat names from the puzzle definition.
 */
export function formatPuzzleSolutionSteps(puzzle: PuzzleDefinition): string[] {
  const cardNameById = new Map<string, string>();
  const seatNameById = new Map<string, string>();

  const allSeats = [puzzle.player, ...puzzle.opponents];
  for (const seat of allSeats) {
    seatNameById.set(seat.id, seat.name);
    const zoneCounters: Record<string, number> = {};
    for (const placement of seat.cards) {
      const zIdx = zoneCounters[placement.zone] ?? 0;
      zoneCounters[placement.zone] = zIdx + 1;
      const resolvedId = placement.id ?? `puz_${seat.id}_${placement.zone}_${zIdx}`;
      cardNameById.set(resolvedId, placement.cardName);
    }
  }

  const describeCard = (id: string, action?: GameAction): string => {
    const known = cardNameById.get(id);
    if (known) return known;
    if (/^tok_marit_/i.test(id)) return 'Marit Lage token';
    if (/^r?tok_/i.test(id)) {
      if (action && action.type === 'ACTIVATE_ABILITY' && action.manaColorChoice) {
        return 'Treasure token';
      }
      return 'Token';
    }
    return id;
  };
  const describeSeat = (id: string): string => seatNameById.get(id) ?? id;
  const describeTarget = (t: TargetRef): string => {
    if (t.type === 'player') return describeSeat(t.playerId);
    if (t.type === 'card') return describeCard(t.instanceId);
    return 'spell on the stack';
  };

  const describeAction = (action: GameAction): string => {
    switch (action.type) {
      case 'PLAY_LAND':
        return `Play land ${describeCard(action.instanceId)}`;
      case 'TAP_FOR_MANA':
        return `Tap ${describeCard(action.instanceId)} for ${action.color ? `{${action.color}}` : 'mana'}`;
      case 'CAST_SPELL': {
        const name = describeCard(action.instanceId);
        const parts: string[] = [`Cast ${name}`];
        if (action.fromZone === 'command') {
          parts.push('from the Command Zone');
        }
        if (typeof action.xValue === 'number') {
          parts.push(`with X = ${action.xValue}`);
        }
        if (action.chosenModes && action.chosenModes.length > 0) {
          parts.push(`(mode ${action.chosenModes.map((m) => m + 1).join(', ')})`);
        }
        if (action.targets && action.targets.length > 0) {
          parts.push(`targeting ${action.targets.map(describeTarget).join(', ')}`);
        }
        return parts.join(' ');
      }
      case 'ACTIVATE_ABILITY': {
        const name = describeCard(action.instanceId, action);
        const parts: string[] = [`Activate ${name}`];
        if (action.targets && action.targets.length > 0) {
          parts.push(`targeting ${action.targets.map(describeTarget).join(', ')}`);
        }
        if (action.manaColorChoice) {
          parts.push(`choosing {${action.manaColorChoice}}`);
        }
        return parts.join(' ');
      }
      case 'DECLARE_ATTACKERS': {
        if (action.attackers.length === 0) {
          return 'Declare no attackers';
        }
        const byDefender = new Map<string, string[]>();
        for (const atk of action.attackers) {
          const defLabel = atk.defendingPlaneswalkerId
            ? `${describeCard(atk.defendingPlaneswalkerId)} (${describeSeat(atk.defendingPlayerId)})`
            : describeSeat(atk.defendingPlayerId);
          const list = byDefender.get(defLabel) ?? [];
          list.push(describeCard(atk.attackerId));
          byDefender.set(defLabel, list);
        }
        const segments = Array.from(byDefender.entries()).map(
          ([defLabel, names]) => `${names.join(', ')} → ${defLabel}`
        );
        return `Attack with ${segments.join('; ')}`;
      }
      case 'DECLARE_BLOCKERS': {
        if (action.blockers.length === 0) return 'Declare no blockers';
        const pairs = action.blockers.map(
          (b) => `${describeCard(b.blockerId)} blocks ${describeCard(b.blockingAttackerId)}`
        );
        return `Block: ${pairs.join('; ')}`;
      }
      case 'RESOLVE_CHOICE': {
        if (action.selectedIds && action.selectedIds.length > 0) {
          const labels = action.selectedIds.map((id) => cardNameById.get(id) ?? seatNameById.get(id) ?? id);
          return `Choose ${labels.join(', ')}`;
        }
        return 'Confirm prompt choice';
      }
      case 'PASS_PRIORITY':
        return 'Pass priority / resolve stack';
      default:
        return action.type.replace(/_/g, ' ').toLowerCase();
    }
  };

  // Collapse consecutive PASS_PRIORITY steps so the walkthrough stays crisp and scannable
  const steps: string[] = [];
  let passRun = 0;

  const flushPasses = (isTrailing: boolean) => {
    if (passRun === 0) return;
    if (isTrailing) {
      steps.push(
        passRun === 1
          ? 'Pass priority to resolve lethal'
          : `Advance through remaining combat / stack steps (×${passRun})`
      );
    } else {
      steps.push(
        passRun === 1
          ? 'Pass priority to resolve'
          : `Pass priority / advance phases (×${passRun})`
      );
    }
    passRun = 0;
  };

  for (const action of puzzle.solution) {
    if (action.type === 'PASS_PRIORITY') {
      passRun += 1;
    } else {
      flushPasses(false);
      steps.push(describeAction(action));
    }
  }
  flushPasses(true);

  return steps;
}
