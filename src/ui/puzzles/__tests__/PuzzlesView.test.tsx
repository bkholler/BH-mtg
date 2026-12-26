import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DailyPuzzleSet, PuzzleDefinition, UserProfile } from '@/types';
import { ALL_PUZZLES, BRUTAL_PUZZLES, HARD_PUZZLES, getDailyPuzzles, getPuzzleById } from '@/data';
import { authService } from '@/services';
import { App } from '@/App';
import { AppShell } from '@/ui/layout/AppShell';
import {
  PUZZLE_PROGRESS_STORAGE_KEY,
  PuzzlesView,
  computeNextPuzzleProgress,
  createEmptyPuzzleProgress,
  formatPuzzleSolutionSteps,
  getEffectiveStreak,
  getSolvedTodayCount,
  loadPuzzleProgress,
  pickNextPuzzle,
  recordPuzzleSolved,
} from '../index';

const ORIGINAL_INNER_WIDTH = window.innerWidth;
const ORIGINAL_INNER_HEIGHT = window.innerHeight;
const ORIGINAL_STORAGE_DESCRIPTOR = Object.getOwnPropertyDescriptor(window, 'localStorage');

function installMemoryStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const fakeStorage: Storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(window, 'localStorage', {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });
  return store;
}

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
  window.dispatchEvent(new Event('resize'));
}

const TEST_USER: UserProfile = {
  uid: 'puzzle-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(async () => {
  installMemoryStorage();
  await authService.signOutUser();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setViewport(ORIGINAL_INNER_WIDTH, ORIGINAL_INNER_HEIGHT);
  if (ORIGINAL_STORAGE_DESCRIPTOR) {
    Object.defineProperty(window, 'localStorage', ORIGINAL_STORAGE_DESCRIPTOR);
  }
});

describe('puzzleProgress persistence, legacy migration, streak math & solution formatting', () => {
  it('handles missing or malformed localStorage gracefully without throwing', () => {
    expect(loadPuzzleProgress()).toEqual(createEmptyPuzzleProgress());

    window.localStorage.setItem(PUZZLE_PROGRESS_STORAGE_KEY, '{broken-json');
    expect(loadPuzzleProgress()).toEqual(createEmptyPuzzleProgress());

    window.localStorage.setItem(PUZZLE_PROGRESS_STORAGE_KEY, 'null');
    expect(loadPuzzleProgress()).toEqual(createEmptyPuzzleProgress());
  });

  it('migrates legacy localStorage containing easy/medium fields without crashing, ignoring legacy daily slots while preserving bestStreak and solved hard-* puzzles', () => {
    const legacyPayload = {
      solvedPuzzles: {
        'easy-01': '2026-05-01T10:00:00.000Z',
        'medium-02': '2026-05-01T11:00:00.000Z',
        'hard-01': '2026-05-02T12:00:00.000Z',
      },
      dailyCompletions: {
        '2026-04-30': { easy: true },
        '2026-05-01': { easy: true, medium: true, solvedIds: ['easy-01', 'medium-02'] },
        '2026-05-02': { hard: true, solvedIds: ['hard-01'] },
      },
      currentStreak: 2,
      bestStreak: 6,
      lastDailySolveDate: '2026-05-02',
    };
    window.localStorage.setItem(PUZZLE_PROGRESS_STORAGE_KEY, JSON.stringify(legacyPayload));

    const loaded = loadPuzzleProgress();
    expect(loaded.bestStreak).toBe(6);
    expect(loaded.solvedPuzzles['hard-01']).toBe('2026-05-02T12:00:00.000Z');
    // Legacy-only empty dailyCompletions entries (no hard/brutal/solvedIds) are omitted cleanly
    expect(loaded.dailyCompletions['2026-04-30']).toBeUndefined();

    // Legacy day with ONLY easy/medium flags does NOT count toward current Hard/Brutal daily completions
    const day1 = getDailyPuzzles('2026-05-01');
    const day2 = getDailyPuzzles('2026-05-02');
    expect(getSolvedTodayCount(loaded, day1)).toBe(0);
    expect(getSolvedTodayCount(loaded, day2)).toBe(1);
    expect(getEffectiveStreak(loaded, '2026-05-01')).toBe(0);
    expect(getEffectiveStreak(loaded, '2026-05-02')).toBe(1);
  });

  it('records solved puzzle IDs in localStorage and computes consecutive UTC day streaks accurately across Hard & Brutal', () => {
    const day1 = getDailyPuzzles('2026-05-10');
    const day2 = getDailyPuzzles('2026-05-11');
    const day3 = getDailyPuzzles('2026-05-12');

    let progress = recordPuzzleSolved(day1.hard, day1, '2026-05-10T10:00:00.000Z');
    expect(progress.solvedPuzzles[day1.hard.id]).toBe('2026-05-10T10:00:00.000Z');
    expect(getEffectiveStreak(progress, '2026-05-10')).toBe(1);
    expect(getSolvedTodayCount(progress, day1)).toBe(1);

    // Solving Brutal on same day reaches 2 / 2
    progress = computeNextPuzzleProgress(progress, day1.brutal, day1, '2026-05-10T11:00:00.000Z');
    expect(getSolvedTodayCount(progress, day1)).toBe(2);

    // Solving on consecutive days increments streak cleanly
    progress = computeNextPuzzleProgress(progress, day2.brutal, day2, '2026-05-11T12:00:00.000Z');
    expect(getEffectiveStreak(progress, '2026-05-11')).toBe(2);
    expect(progress.bestStreak).toBe(2);

    // Streak remains alive on day 3 before solving day 3
    expect(getEffectiveStreak(progress, '2026-05-12')).toBe(2);

    // Solving day 3 brings streak to 3
    progress = computeNextPuzzleProgress(progress, day3.hard, day3, '2026-05-12T15:00:00.000Z');
    expect(getEffectiveStreak(progress, '2026-05-12')).toBe(3);
    expect(progress.bestStreak).toBe(3);

    // Skipping a full day resets effective active streak to 0 while preserving bestStreak
    expect(getEffectiveStreak(progress, '2026-05-14')).toBe(0);
    expect(progress.bestStreak).toBe(3);

    // Persisted value reloads from localStorage
    const reloaded = loadPuzzleProgress();
    expect(reloaded.solvedPuzzles[day1.hard.id]).toBeTruthy();
  });

  it('formats puzzle solution actions into readable card & target names without raw internal IDs (including dynamic tokens across all 66 puzzles)', () => {
    const brutal08 = getPuzzleById('brutal-08')!;
    const steps = formatPuzzleSolutionSteps(brutal08);
    expect(steps.length).toBeGreaterThanOrEqual(3);
    expect(steps.some((s) => /Cast Giant Growth targeting Platinum Emperion/i.test(s))).toBe(true);
    expect(steps.some((s) => /Cast Swords to Plowshares targeting Platinum Emperion/i.test(s))).toBe(true);
    expect(steps.some((s) => /Activate Aetherflux Reservoir targeting Table Boss/i.test(s))).toBe(true);
    expect(steps.join(' ')).not.toContain('p1_emperion');
    expect(steps.join(' ')).not.toContain('p1_stp');

    // Dynamic mid-solution token IDs format cleanly as Treasure / Marit Lage tokens (zero raw tok_/rtok_ IDs across all 66 puzzles!)
    const b01Steps = formatPuzzleSolutionSteps(getPuzzleById('brutal-01')!).join(' ');
    expect(b01Steps).toContain('Treasure token');
    const b27Steps = formatPuzzleSolutionSteps(getPuzzleById('brutal-27')!).join(' ');
    expect(b27Steps).toContain('Marit Lage token');

    for (const puzzle of ALL_PUZZLES) {
      const joined = formatPuzzleSolutionSteps(puzzle).join('\n');
      expect(joined, `${puzzle.id} leaked raw dynamic token ID`).not.toMatch(/\br?tok_[a-z0-9_]+\b/i);
    }
  });

  it('does NOT count prior archive solves as Solved Today and allows earning today’s Daily Streak on replay', () => {
    const todayIso = '2026-06-15';
    const earlierIso = '2026-05-01';
    const todayDaily = getDailyPuzzles(todayIso);
    const earlierDaily = getDailyPuzzles(earlierIso);

    // Solve today's Hard puzzle via the archive on an earlier date when it was NOT today's daily
    let progress = createEmptyPuzzleProgress();
    progress = computeNextPuzzleProgress(
      progress,
      todayDaily.hard,
      {
        ...earlierDaily,
        hard: HARD_PUZZLES.find((p) => p.id !== todayDaily.hard.id)!,
        brutal: BRUTAL_PUZZLES.find((p) => p.id !== todayDaily.hard.id)!,
      },
      '2026-05-01T10:00:00.000Z',
    );

    expect(progress.solvedPuzzles[todayDaily.hard.id]).toBe('2026-05-01T10:00:00.000Z');
    // Must NOT inflate today's Solved Today counter or streak!
    expect(getSolvedTodayCount(progress, todayDaily)).toBe(0);
    expect(getEffectiveStreak(progress, todayIso)).toBe(0);

    // Solving it today as part of Today's Daily Duo DOES count for today & starts streak!
    const afterTodaySolve = computeNextPuzzleProgress(
      progress,
      todayDaily.hard,
      todayDaily,
      '2026-06-15T14:00:00.000Z',
    );
    expect(getSolvedTodayCount(afterTodaySolve, todayDaily)).toBe(1);
    expect(getEffectiveStreak(afterTodaySolve, todayIso)).toBe(1);
  });

  it('preserves multi-puzzle in-session progress via recordPuzzleSolved even when localStorage.setItem throws', () => {
    const daily = getDailyPuzzles('2026-05-10');
    const p1 = HARD_PUZZLES[0];
    const p2 = BRUTAL_PUZZLES[0];

    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const first = recordPuzzleSolved(p1, daily, createEmptyPuzzleProgress(), '2026-05-10T10:00:00.000Z');
    expect(first.solvedPuzzles[p1.id]).toBeTruthy();

    const second = recordPuzzleSolved(p2, daily, first, '2026-05-10T10:05:00.000Z');
    expect(second.solvedPuzzles[p1.id]).toBeTruthy();
    expect(second.solvedPuzzles[p2.id]).toBeTruthy();
  });

  it('pickNextPuzzle prioritizes remaining unsolved daily puzzle in the Daily Duo (Hard -> Brutal) before archive puzzles', () => {
    const pHard = HARD_PUZZLES[0];
    const pBrutal = BRUTAL_PUZZLES[0];
    const syntheticDaily: DailyPuzzleSet = {
      dateIso: '2026-05-10',
      hard: pHard,
      brutal: pBrutal,
    };
    const next = pickNextPuzzle(pHard, ALL_PUZZLES, syntheticDaily, createEmptyPuzzleProgress());
    expect(next?.id).toBe(pBrutal.id);
  });
});

describe('PuzzlesView Daily Duo, Spoiler Protection, Archive Filters & Mobile Layout', () => {
  it('renders Daily Duo (Hard + Brutal only, zero Easy/Medium), hides unsolved themes, and reveals themes once solved', () => {
    const onLaunchPuzzle = vi.fn<(p: PuzzleDefinition) => void>();
    const fixedDate = '2026-06-15';
    const daily = getDailyPuzzles(fixedDate);

    const { rerender } = render(
      <PuzzlesView
        dateIso={fixedDate}
        progress={createEmptyPuzzleProgress()}
        onLaunchPuzzle={onLaunchPuzzle}
      />,
    );

    expect(screen.getByText('Daily Magic Puzzles')).toBeInTheDocument();
    expect(screen.getByText(`UTC ${fixedDate}`)).toBeInTheDocument();
    expect(screen.getByText(/Today's Daily Duo/i)).toBeInTheDocument();
    expect(screen.getByTestId('daily-streak-pill')).toHaveTextContent('0 Day Streak');
    expect(screen.getByTestId('daily-solved-today-pill')).toHaveTextContent('0 / 2 Solved Today');

    // Zero Easy or Medium cards or difficulty filter tabs exist
    expect(screen.queryByTestId('daily-card-easy')).not.toBeInTheDocument();
    expect(screen.queryByTestId('daily-card-medium')).not.toBeInTheDocument();
    const diffGroup = screen.getByRole('group', { name: 'Filter by difficulty' });
    expect(within(diffGroup).getByRole('button', { name: /^All/i })).toBeInTheDocument();
    expect(within(diffGroup).getByRole('button', { name: /^Hard/i })).toBeInTheDocument();
    expect(within(diffGroup).getByRole('button', { name: /^Brutal/i })).toBeInTheDocument();
    expect(within(diffGroup).queryByRole('button', { name: /^Easy/i })).not.toBeInTheDocument();
    expect(within(diffGroup).queryByRole('button', { name: /^Medium/i })).not.toBeInTheDocument();

    // Both Hard & Brutal daily cards are live and launchable, and HIDE puzzle.theme while unsolved!
    const hardCard = screen.getByTestId('daily-card-hard');
    const brutalCard = screen.getByTestId('daily-card-brutal');
    expect(within(hardCard).getByText(daily.hard.title)).toBeInTheDocument();
    expect(within(hardCard).getByText(daily.hard.objective)).toBeInTheDocument();
    expect(within(hardCard).queryByText(daily.hard.theme)).not.toBeInTheDocument();
    expect(within(hardCard).getByText(/Theme revealed on solve/i)).toBeInTheDocument();

    expect(within(brutalCard).getByText(daily.brutal.title)).toBeInTheDocument();
    expect(within(brutalCard).queryByText(daily.brutal.theme)).not.toBeInTheDocument();
    expect(within(brutalCard).getByText(/Theme revealed on solve/i)).toBeInTheDocument();

    // Unsolved archive cards also HIDE puzzle.theme
    const hard01 = getPuzzleById('hard-01')!;
    const brutal01 = getPuzzleById('brutal-01')!;
    expect(within(screen.getByTestId('archive-card-hard-01')).queryByText(hard01.theme)).not.toBeInTheDocument();
    expect(within(screen.getByTestId('archive-card-brutal-01')).queryByText(brutal01.theme)).not.toBeInTheDocument();

    // Searching by secret unsolved theme does NOT leak the puzzle
    const searchInput = screen.getByLabelText('Search puzzles');
    fireEvent.change(searchInput, { target: { value: 'High Tide Untap Mana Engine' } });
    expect(screen.queryByTestId('archive-card-hard-01')).not.toBeInTheDocument();

    // Launching Hard daily puzzle triggers callback with exact PuzzleDefinition
    fireEvent.click(within(hardCard).getByRole('button', { name: /Play Daily/i }));
    expect(onLaunchPuzzle).toHaveBeenCalledWith(daily.hard);

    // Search archive by card name ("Stuffy Doll") finds brutal-11
    fireEvent.change(searchInput, { target: { value: 'Stuffy Doll' } });
    expect(screen.getByTestId('archive-card-brutal-11')).toBeInTheDocument();
    expect(screen.queryByTestId('archive-card-hard-01')).not.toBeInTheDocument();

    // Clear search and filter by Status -> Solved (empty right now)
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: 'Solved' }));
    expect(screen.getByText(/No puzzles match your current filters/i)).toBeInTheDocument();

    // Clear filters restores full archive
    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(screen.getByTestId('archive-card-hard-01')).toBeInTheDocument();
    expect(screen.getByTestId('archive-card-brutal-01')).toBeInTheDocument();

    // Once solved, puzzle.theme IS cleanly revealed on BOTH daily card and archive card!
    let solvedProgress = computeNextPuzzleProgress(
      createEmptyPuzzleProgress(),
      daily.hard,
      daily,
      '2026-06-15T12:00:00.000Z',
    );
    solvedProgress = computeNextPuzzleProgress(
      solvedProgress,
      hard01,
      daily,
      '2026-06-15T12:05:00.000Z',
    );
    rerender(
      <PuzzlesView
        dateIso={fixedDate}
        progress={solvedProgress}
        onLaunchPuzzle={onLaunchPuzzle}
      />,
    );

    expect(within(screen.getByTestId('daily-card-hard')).getByTestId('daily-theme-hard')).toHaveTextContent(
      daily.hard.theme,
    );
    expect(within(screen.getByTestId('archive-card-hard-01')).getByTestId('archive-theme-hard-01')).toHaveTextContent(
      hard01.theme,
    );
    // Still unsolved Brutal daily card continues hiding its theme!
    expect(within(screen.getByTestId('daily-card-brutal')).queryByText(daily.brutal.theme)).not.toBeInTheDocument();
  });

  it('shows "Solved in archive" and keeps "Play Daily" available when a prior archive solve rotates into Today’s Daily Duo', () => {
    const onLaunchPuzzle = vi.fn<(p: PuzzleDefinition) => void>();
    const fixedDate = '2026-06-15';
    const daily = getDailyPuzzles(fixedDate);

    // Prior archive solve on an earlier date (NOT recorded in dailyCompletions[fixedDate])
    const priorArchiveProgress = {
      ...createEmptyPuzzleProgress(),
      solvedPuzzles: {
        [daily.hard.id]: '2026-05-01T10:00:00.000Z',
      },
      dailyCompletions: {
        '2026-05-01': { solvedIds: [daily.hard.id] },
      },
    };

    const { rerender } = render(
      <PuzzlesView
        dateIso={fixedDate}
        progress={priorArchiveProgress}
        onLaunchPuzzle={onLaunchPuzzle}
      />,
    );

    expect(screen.getByTestId('daily-solved-today-pill')).toHaveTextContent('0 / 2 Solved Today');
    expect(screen.getByTestId('daily-streak-pill')).toHaveTextContent('0 Day Streak');
    expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
      `Solved 1 / ${ALL_PUZZLES.length}`,
    );

    const hardCard = screen.getByTestId('daily-card-hard');
    expect(within(hardCard).queryByTestId('daily-solved-today-badge-hard')).not.toBeInTheDocument();
    expect(within(hardCard).getByTestId('daily-archive-solved-badge-hard')).toHaveTextContent(
      /Solved in archive/i,
    );

    const playDailyBtn = within(hardCard).getByRole('button', { name: /Play Daily/i });
    expect(within(hardCard).queryByRole('button', { name: /Replay Puzzle/i })).not.toBeInTheDocument();
    fireEvent.click(playDailyBtn);
    expect(onLaunchPuzzle).toHaveBeenCalledWith(daily.hard);

    // Once solved today, badge flips to "Solved Today", pill updates to 1 / 2, and CTA becomes "Replay Puzzle"
    const afterDailySolve = computeNextPuzzleProgress(
      priorArchiveProgress,
      daily.hard,
      daily,
      '2026-06-15T12:00:00.000Z',
    );
    rerender(
      <PuzzlesView
        dateIso={fixedDate}
        progress={afterDailySolve}
        onLaunchPuzzle={onLaunchPuzzle}
      />,
    );

    expect(screen.getByTestId('daily-solved-today-pill')).toHaveTextContent('1 / 2 Solved Today');
    expect(screen.getByTestId('daily-streak-pill')).toHaveTextContent('1 Day Streak');
    expect(within(hardCard).getByTestId('daily-solved-today-badge-hard')).toHaveTextContent(
      /Solved Today/i,
    );
    expect(within(hardCard).getByRole('button', { name: /Replay Puzzle/i })).toBeInTheDocument();
  });

  it('uses compact shortLabel nav text through md (768px) and expands full labels at lg+ in AppShell without duplicating tutorial targets', () => {
    setViewport(768, 900);
    const { container } = render(
      <AppShell
        activeTab="puzzles"
        onSelectTab={vi.fn()}
        user={TEST_USER}
        mode="local-dev"
        activeRoom={null}
        onSignOut={async () => {}}
      >
        <PuzzlesView progress={createEmptyPuzzleProgress()} onLaunchPuzzle={vi.fn()} />
      </AppShell>,
    );

    const puzzlesNavBtn = container.querySelector('[data-tutorial-target="nav-puzzles"]') as HTMLElement;
    expect(puzzlesNavBtn).toBeTruthy();
    const spans = puzzlesNavBtn.querySelectorAll('span');
    expect(spans).toHaveLength(2);
    expect(spans[0].textContent).toBe('Puzzles');
    expect(spans[0].className).toContain('lg:hidden');
    expect(spans[1].textContent).toBe('Daily Puzzles');
    expect(spans[1].className).toContain('hidden lg:inline');
  });

  it('renders cleanly on a 375px mobile viewport inside AppShell with all 5 bottom nav tabs', () => {
    setViewport(375, 812);
    const onSelectTab = vi.fn();

    const { container } = render(
      <AppShell
        activeTab="puzzles"
        onSelectTab={onSelectTab}
        user={TEST_USER}
        mode="local-dev"
        activeRoom={null}
        onSignOut={async () => {}}
      >
        <PuzzlesView progress={createEmptyPuzzleProgress()} onLaunchPuzzle={vi.fn()} />
      </AppShell>,
    );

    expect(container.querySelectorAll('[data-tutorial-target="nav-lobby"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-decks"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-puzzles"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-sandbox"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-tutorial-target="nav-stats"]')).toHaveLength(1);

    expect(screen.getByRole('button', { name: 'Daily Puzzles' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
  });
});

describe('Live Engine Integration: Spoiler-Free HUD, Hint/Solution, Fail/Reset & Solve Brutal Puzzle in GameTableView', () => {
  it('launches Four Mountains, Sixty-Eight Life (brutal-11), hides theme until Solution/Solved, handles Turn Ended + Reset, and plays the real winning line to Solved + localStorage persistence', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];
    const b11 = getPuzzleById('brutal-11')!;

    render(<App />);

    // 1. Sign in via Local Dev whitelist
    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(friend.email));

    // 2. Navigate to Daily Puzzles tab
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Daily Puzzles/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Daily Puzzles/i }));

    await waitFor(() => {
      expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
    });

    // 3. Search brutal-11 ("Four Mountains, Sixty-Eight Life") and launch it into GameTableView
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Four Mountains, Sixty-Eight Life' },
    });
    const b11Card = screen.getByTestId('archive-card-brutal-11');
    expect(within(b11Card).queryByText(b11.theme)).not.toBeInTheDocument();
    fireEvent.click(within(b11Card).getByRole('button', { name: /Play puzzle: Four Mountains, Sixty-Eight Life/i }));

    // 4. Verify Puzzle Mode HUD Banner appears inside GameTableView AND hides puzzle.theme before solve!
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });
    const hud = screen.getByTestId('puzzle-hud-banner');
    expect(within(hud).getByText('Four Mountains, Sixty-Eight Life')).toBeInTheDocument();
    expect(within(hud).getByText(/Win the game this turn\./i)).toBeInTheDocument();
    expect(within(hud).queryByTestId('puzzle-hud-theme')).not.toBeInTheDocument();
    expect(within(hud).queryByText(b11.theme)).not.toBeInTheDocument();
    // Puzzle Mode must NOT display the misleading Solo Goldfish badge
    expect(screen.queryByText(/^Goldfish$/i)).not.toBeInTheDocument();

    // 5. Toggle Hint (theme remains hidden!) and Solution (theme reveals while open, hides on close!)
    fireEvent.click(within(hud).getByRole('button', { name: /^Hint$/i }));
    expect(screen.getByTestId('puzzle-hint-panel')).toHaveTextContent(/Dictate of the Twin Gods/i);
    expect(within(hud).queryByTestId('puzzle-hud-theme')).not.toBeInTheDocument();

    fireEvent.click(within(hud).getByRole('button', { name: /^Solution$/i }));
    const solutionPanel = screen.getByTestId('puzzle-solution-panel');
    expect(solutionPanel).toHaveTextContent(/Cast Dragon Fodder/i);
    expect(solutionPanel).toHaveTextContent(/Cast Lightning Bolt targeting Stuffy Doll/i);
    expect(within(hud).getByTestId('puzzle-hud-theme')).toHaveTextContent(b11.theme);

    // Hide Solution and Hint before playing -> theme hides again!
    fireEvent.click(screen.getByRole('button', { name: 'Hide solution' }));
    expect(screen.queryByTestId('puzzle-solution-panel')).not.toBeInTheDocument();
    expect(within(hud).queryByTestId('puzzle-hud-theme')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide hint' }));
    expect(screen.queryByTestId('puzzle-hint-panel')).not.toBeInTheDocument();

    // 6. Test Turn Ended failure flow: pass priority through all steps -> failed_turn_ended
    const priorityRegion = document.querySelector(
      '[data-tutorial-target="table-priority-controls"]',
    ) as HTMLElement;
    expect(priorityRegion).toBeTruthy();

    const clickPassButton = () => {
      const btn = within(priorityRegion).getByRole('button', {
        name: /Pass \/ Resolve|To Combat|To Attackers|Skip Combat|To Blockers|To First Strike|To Damage|End Combat|To Main 2|End Turn|Pass Turn|Pass Priority/i,
      });
      fireEvent.click(btn);
    };

    for (let i = 0; i < 8; i += 1) {
      if (screen.queryByTestId('puzzle-failed-banner')) break;
      clickPassButton();
    }

    await waitFor(() => {
      expect(screen.getByTestId('puzzle-failed-banner')).toBeInTheDocument();
    });
    const failedBanner = screen.getByTestId('puzzle-failed-banner');
    expect(failedBanner).toHaveTextContent(/Turn ended without lethal — try another line!/i);
    expect(failedBanner.className).toContain('max-h-[38vh]');
    expect(failedBanner.className).toContain('overflow-y-auto');

    // Click Show Hint from failure banner
    fireEvent.click(
      within(screen.getByTestId('puzzle-failed-banner')).getByRole('button', { name: /Show Hint/i }),
    );
    expect(screen.getByTestId('puzzle-hint-panel')).toBeInTheDocument();

    // Click Reset Puzzle -> failure banner clears and board is cleanly restored
    fireEvent.click(
      within(screen.getByTestId('puzzle-failed-banner')).getByRole('button', {
        name: /Reset Puzzle/i,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId('puzzle-failed-banner')).not.toBeInTheDocument();
    });

    // 7. Play the REAL winning sequence for brutal-11 through live UI controls!
    const handDock = screen.getByLabelText('Mana Pool and Hand');
    // Step A: Cast Dragon Fodder (kills Pod Rival via Impact Tremors × Dictate AND discounts Blasphemous Act to {R})
    fireEvent.click(within(handDock).getByAltText('Dragon Fodder'));
    clickPassButton(); // resolve Dragon Fodder
    clickPassButton(); // resolve Impact Tremors #1
    clickPassButton(); // resolve Impact Tremors #2 -> Pod Rival eliminated!

    // Step B: Cast Lightning Bolt targeting YOUR OWN Stuffy Doll!
    fireEvent.click(within(handDock).getByAltText('Lightning Bolt'));
    fireEvent.click(screen.getByAltText('Stuffy Doll'));
    clickPassButton(); // resolve Bolt -> 6 to Stuffy Doll -> 12 to Table Boss!

    // Step C: Cast Blasphemous Act for {R}!
    fireEvent.click(within(handDock).getByAltText('Blasphemous Act'));
    clickPassButton(); // resolve Blasphemous Act -> 26 to Stuffy Doll -> 52 lethal to Table Boss!

    // 8. Celebratory Puzzle Solved! banner renders AND HUD reveals puzzle.theme!
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-solved-banner')).toBeInTheDocument();
    });
    const solvedBanner = screen.getByTestId('puzzle-solved-banner');
    expect(solvedBanner).toHaveTextContent('Puzzle Solved!');
    expect(within(hud).getByTestId('puzzle-hud-theme')).toHaveTextContent(b11.theme);
    expect(solvedBanner.className).toContain('max-h-[38vh]');
    expect(solvedBanner.className).toContain('overflow-y-auto');
    expect(within(solvedBanner).getByRole('button', { name: /Next Puzzle/i })).toBeInTheDocument();
    expect(within(hud).queryByRole('button', { name: /^Hint$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Match Complete/i)).not.toBeInTheDocument();

    // 9. Completion is persisted in localStorage!
    await waitFor(() => {
      const saved = loadPuzzleProgress();
      expect(saved.solvedPuzzles['brutal-11']).toBeTruthy();
    });

    // 10. Return Back to Puzzles and confirm UI reflects solved progress & now reveals theme on archive card!
    fireEvent.click(within(solvedBanner).getByRole('button', { name: /Back to Puzzles/i }));
    await waitFor(() => {
      expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
    });
    expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
      `Solved 1 / ${ALL_PUZZLES.length}`,
    );
    expect(
      within(screen.getByTestId('archive-card-brutal-11')).getByTestId('archive-theme-brutal-11'),
    ).toHaveTextContent(b11.theme);
  });

  it('accumulates multiple puzzle solves in React state during one session even if localStorage.setItem throws', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(friend.email));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Daily Puzzles/i })).toBeInTheDocument();
    });

    // Simulate QuotaExceededError / private browsing write failure on localStorage
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    fireEvent.click(screen.getByRole('button', { name: /Daily Puzzles/i }));
    await waitFor(() => {
      expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
    });

    const clickPassInPriorityRegion = () => {
      const priorityRegion = document.querySelector(
        '[data-tutorial-target="table-priority-controls"]',
      ) as HTMLElement;
      const btn = within(priorityRegion).getByRole('button', {
        name: /Pass \/ Resolve|To Combat|To Attackers|Skip Combat|To Blockers|To First Strike|To Damage|End Combat|To Main 2|End Turn|Pass Turn|Pass Priority/i,
      });
      fireEvent.click(btn);
    };

    // Solve #1: brutal-11 ("Four Mountains, Sixty-Eight Life")
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Four Mountains, Sixty-Eight Life' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-brutal-11')).getByRole('button', {
        name: /Play puzzle: Four Mountains, Sixty-Eight Life/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });

    const handDock1 = screen.getByLabelText('Mana Pool and Hand');
    fireEvent.click(within(handDock1).getByAltText('Dragon Fodder'));
    clickPassInPriorityRegion();
    clickPassInPriorityRegion();
    clickPassInPriorityRegion();
    fireEvent.click(within(handDock1).getByAltText('Lightning Bolt'));
    fireEvent.click(screen.getByAltText('Stuffy Doll'));
    clickPassInPriorityRegion();
    fireEvent.click(within(handDock1).getByAltText('Blasphemous Act'));
    clickPassInPriorityRegion();

    await waitFor(() => {
      expect(screen.getByTestId('puzzle-solved-banner')).toBeInTheDocument();
    });
    fireEvent.click(
      within(screen.getByTestId('puzzle-solved-banner')).getByRole('button', {
        name: /Back to Puzzles/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
        `Solved 1 / ${ALL_PUZZLES.length}`,
      );
    });

    // Solve #2: brutal-02 ("Wall of Five Islands") while localStorage.setItem is STILL throwing
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Wall of Five Islands' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-brutal-02')).getByRole('button', {
        name: /Play puzzle: Wall of Five Islands/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });

    const handDock2 = screen.getByLabelText('Mana Pool and Hand');
    fireEvent.click(within(handDock2).getByAltText('Grand Abolisher'));
    clickPassInPriorityRegion(); // resolve Grand Abolisher
    fireEvent.click(within(handDock2).getByAltText('Dark Ritual'));
    clickPassInPriorityRegion(); // resolve Dark Ritual
    const solRingCard = screen.getByAltText('Sol Ring').closest('.group') as HTMLElement;
    fireEvent.click(within(solRingCard).getByTitle('Tap for mana')); // tap Sol Ring for {C}{C} so Mountain stays untapped for Bolt!
    fireEvent.click(within(handDock2).getByAltText('Exquisite Blood'));
    clickPassInPriorityRegion(); // resolve Exquisite Blood
    fireEvent.click(within(handDock2).getByAltText('Lightning Bolt'));
    const opponentsSection2 = screen.getByLabelText('Opponents');
    fireEvent.click(within(opponentsSection2).getByText('Blue Control Mage'));
    for (let i = 0; i < 12; i += 1) {
      if (screen.queryByTestId('puzzle-solved-banner')) break;
      clickPassInPriorityRegion();
    }

    await waitFor(() => {
      expect(screen.getByTestId('puzzle-solved-banner')).toBeInTheDocument();
    });
    fireEvent.click(
      within(screen.getByTestId('puzzle-solved-banner')).getByRole('button', {
        name: /Back to Puzzles/i,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
        `Solved 2 / ${ALL_PUZZLES.length}`,
      );
    });
  });

  it('clicking Undo after opponent DECLARE_BLOCKERS cleanly rolls back player state with no infinite Undo loop', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(friend.email));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Daily Puzzles/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Daily Puzzles/i }));

    await waitFor(() => {
      expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
    });

    // Launch brutal-12 ("One Point of Venom") where opponents hold blockers ready for combat
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'One Point of Venom' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-brutal-12')).getByRole('button', {
        name: /Play puzzle: One Point of Venom/i,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });

    const priorityRegion = document.querySelector(
      '[data-tutorial-target="table-priority-controls"]',
    ) as HTMLElement;
    const clickPass = () => {
      const btn = within(priorityRegion).getByRole('button', {
        name: /Pass \/ Resolve|To Combat|To Attackers|Skip Combat|To Blockers|To First Strike|To Damage|End Combat|To Main 2|End Turn|Pass Turn|Pass Priority/i,
      });
      fireEvent.click(btn);
    };

    // Skip precombat setup and attack directly into opponent blockers
    clickPass(); // precombat_main -> beginning_of_combat
    clickPass(); // beginning_of_combat -> declare_attackers
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Attack All/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers/i }));

    // Advance into declare_blockers -> opponent auto-declares blockers!
    clickPass(); // declare_attackers -> declare_blockers
    await waitFor(() => {
      expect(
        within(priorityRegion).getByRole('button', { name: /To First Strike|To Damage/i }),
      ).toBeInTheDocument();
    });

    // Click Undo: must roll back cleanly to player's pre-DECLARE_ATTACKERS state (NOT loop in declare_blockers!)
    const undoBtn = screen.getByTitle('Request host-approved undo');
    expect(undoBtn).not.toBeDisabled();
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Attack All/i })).toBeInTheDocument();
    });
    expect(screen.getByTitle('Request host-approved undo')).toBeDisabled();
  });

  it('clicking Next Puzzle with Solution panel open never leaks Solution or theme onto the next unsolved puzzle', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(friend.email)).toBeInTheDocument();
    });
    fireEvent.click(screen.getByText(friend.email));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Daily Puzzles/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Daily Puzzles/i }));

    await waitFor(() => {
      expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
    });

    // Launch brutal-11, open Solution panel, then solve it and click Next Puzzle
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Four Mountains, Sixty-Eight Life' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-brutal-11')).getByRole('button', {
        name: /Play puzzle: Four Mountains, Sixty-Eight Life/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });

    // Open Solution panel while on brutal-11
    fireEvent.click(within(screen.getByTestId('puzzle-hud-banner')).getByRole('button', { name: /^Solution$/i }));
    expect(screen.getByTestId('puzzle-solution-panel')).toBeInTheDocument();

    // Solve brutal-11 while Solution panel is still open
    const priorityRegion = document.querySelector(
      '[data-tutorial-target="table-priority-controls"]',
    ) as HTMLElement;
    const clickPass = () => {
      const btn = within(priorityRegion).getByRole('button', {
        name: /Pass \/ Resolve|To Combat|To Attackers|Skip Combat|To Blockers|To First Strike|To Damage|End Combat|To Main 2|End Turn|Pass Turn|Pass Priority/i,
      });
      fireEvent.click(btn);
    };
    const handDock = screen.getByLabelText('Mana Pool and Hand');
    fireEvent.click(within(handDock).getByAltText('Dragon Fodder'));
    clickPass();
    clickPass();
    clickPass();
    fireEvent.click(within(handDock).getByAltText('Lightning Bolt'));
    fireEvent.click(screen.getByAltText('Stuffy Doll'));
    clickPass();
    fireEvent.click(within(handDock).getByAltText('Blasphemous Act'));
    clickPass();

    await waitFor(() => {
      expect(screen.getByTestId('puzzle-solved-banner')).toBeInTheDocument();
    });

    // Click Next Puzzle while Solution panel was open -> next puzzle MUST start with Solution & Theme hidden!
    fireEvent.click(
      within(screen.getByTestId('puzzle-solved-banner')).getByRole('button', {
        name: /Next Puzzle/i,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByTestId('puzzle-solved-banner')).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId('puzzle-solution-panel')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('puzzle-hud-banner')).queryByTestId('puzzle-hud-theme')).not.toBeInTheDocument();
  });
});
