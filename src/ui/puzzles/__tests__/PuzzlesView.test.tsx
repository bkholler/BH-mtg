import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DailyPuzzleSet, PuzzleDefinition, UserProfile } from '@/types';
import { ALL_PUZZLES, EASY_PUZZLES, getDailyPuzzles, getPuzzleById } from '@/data';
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

describe('puzzleProgress persistence, streak math & solution formatting', () => {
  it('handles missing or malformed localStorage gracefully without throwing', () => {
    expect(loadPuzzleProgress()).toEqual(createEmptyPuzzleProgress());

    window.localStorage.setItem(PUZZLE_PROGRESS_STORAGE_KEY, '{broken-json');
    expect(loadPuzzleProgress()).toEqual(createEmptyPuzzleProgress());

    window.localStorage.setItem(PUZZLE_PROGRESS_STORAGE_KEY, 'null');
    expect(loadPuzzleProgress()).toEqual(createEmptyPuzzleProgress());
  });

  it('records solved puzzle IDs in localStorage and computes consecutive UTC day streaks accurately', () => {
    const day1 = getDailyPuzzles('2026-05-10');
    const day2 = getDailyPuzzles('2026-05-11');
    const day3 = getDailyPuzzles('2026-05-12');

    let progress = recordPuzzleSolved(day1.easy, day1, '2026-05-10T10:00:00.000Z');
    expect(progress.solvedPuzzles[day1.easy.id]).toBe('2026-05-10T10:00:00.000Z');
    expect(getEffectiveStreak(progress, '2026-05-10')).toBe(1);
    expect(getSolvedTodayCount(progress, day1)).toBe(1);

    // Solving on consecutive days increments streak cleanly
    progress = computeNextPuzzleProgress(progress, day2.easy, day2, '2026-05-11T12:00:00.000Z');
    expect(getEffectiveStreak(progress, '2026-05-11')).toBe(2);
    expect(progress.bestStreak).toBe(2);

    // Streak remains alive on day 3 before solving day 3
    expect(getEffectiveStreak(progress, '2026-05-12')).toBe(2);

    // Solving day 3 brings streak to 3
    progress = computeNextPuzzleProgress(progress, day3.easy, day3, '2026-05-12T15:00:00.000Z');
    expect(getEffectiveStreak(progress, '2026-05-12')).toBe(3);
    expect(progress.bestStreak).toBe(3);

    // Skipping a full day resets effective active streak to 0 while preserving bestStreak
    expect(getEffectiveStreak(progress, '2026-05-14')).toBe(0);
    expect(progress.bestStreak).toBe(3);

    // Persisted value reloads from localStorage
    const reloaded = loadPuzzleProgress();
    expect(reloaded.solvedPuzzles[day1.easy.id]).toBeTruthy();
  });

  it('formats puzzle solution actions into readable card & target names without raw internal IDs', () => {
    const easy01 = getPuzzleById('easy-01')!;
    const steps = formatPuzzleSolutionSteps(easy01);
    expect(steps.length).toBeGreaterThanOrEqual(2);
    expect(steps.some((s) => /Cast Lightning Bolt targeting Vampire Nighthawk/i.test(s))).toBe(true);
    expect(steps.some((s) => /Attack with Lyra Dawnbringer → Table Boss/i.test(s))).toBe(true);
    expect(steps.join(' ')).not.toContain('p1_bolt');
    expect(steps.join(' ')).not.toContain('p2_nighthawk');
  });

  it('does NOT count prior archive solves as Solved Today and allows earning today’s Daily Streak on replay', () => {
    const todayIso = '2026-06-15';
    const earlierIso = '2026-05-01';
    const todayDaily = getDailyPuzzles(todayIso);
    const earlierDaily = getDailyPuzzles(earlierIso);

    // Solve today's Easy puzzle via the archive on an earlier date when it was NOT today's daily
    let progress = createEmptyPuzzleProgress();
    progress = computeNextPuzzleProgress(
      progress,
      todayDaily.easy,
      { ...earlierDaily, easy: EASY_PUZZLES.find((p) => p.id !== todayDaily.easy.id)!, medium: null, hard: null },
      '2026-05-01T10:00:00.000Z',
    );

    expect(progress.solvedPuzzles[todayDaily.easy.id]).toBe('2026-05-01T10:00:00.000Z');
    // Must NOT inflate today's Solved Today counter or streak!
    expect(getSolvedTodayCount(progress, todayDaily)).toBe(0);
    expect(getEffectiveStreak(progress, todayIso)).toBe(0);

    // Solving it today as part of Today's Daily Trio DOES count for today & starts streak!
    const afterTodaySolve = computeNextPuzzleProgress(
      progress,
      todayDaily.easy,
      todayDaily,
      '2026-06-15T14:00:00.000Z',
    );
    expect(getSolvedTodayCount(afterTodaySolve, todayDaily)).toBe(1);
    expect(getEffectiveStreak(afterTodaySolve, todayIso)).toBe(1);
  });

  it('preserves multi-puzzle in-session progress via recordPuzzleSolved even when localStorage.setItem throws', () => {
    const daily = getDailyPuzzles('2026-05-10');
    const p1 = EASY_PUZZLES[0];
    const p2 = EASY_PUZZLES[1];

    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const first = recordPuzzleSolved(p1, daily, createEmptyPuzzleProgress(), '2026-05-10T10:00:00.000Z');
    expect(first.solvedPuzzles[p1.id]).toBeTruthy();

    const second = recordPuzzleSolved(p2, daily, first, '2026-05-10T10:05:00.000Z');
    expect(second.solvedPuzzles[p1.id]).toBeTruthy();
    expect(second.solvedPuzzles[p2.id]).toBeTruthy();
  });

  it('pickNextPuzzle prioritizes remaining unsolved daily puzzles before archive puzzles', () => {
    const p1 = EASY_PUZZLES[0];
    const p2 = EASY_PUZZLES[1];
    const syntheticDaily: DailyPuzzleSet = {
      dateIso: '2026-05-10',
      easy: p1,
      medium: p2,
      hard: null,
    };
    const next = pickNextPuzzle(p1, ALL_PUZZLES, syntheticDaily, createEmptyPuzzleProgress());
    expect(next?.id).toBe(p2.id);
  });
});

describe('PuzzlesView Daily Trio, Archive Filters & Mobile Layout', () => {
  it('renders UTC date, Daily Streak, X / 3 Solved Today, Daily Trio cards, and Archive filters', () => {
    const onLaunchPuzzle = vi.fn<(p: PuzzleDefinition) => void>();
    const fixedDate = '2026-06-15';
    const daily = getDailyPuzzles(fixedDate);

    render(
      <PuzzlesView
        dateIso={fixedDate}
        progress={createEmptyPuzzleProgress()}
        onLaunchPuzzle={onLaunchPuzzle}
      />,
    );

    expect(screen.getByText('Daily Magic Puzzles')).toBeInTheDocument();
    expect(screen.getByText(`UTC ${fixedDate}`)).toBeInTheDocument();
    expect(screen.getByTestId('daily-streak-pill')).toHaveTextContent('0 Day Streak');
    expect(screen.getByTestId('daily-solved-today-pill')).toHaveTextContent('0 / 3 Solved Today');

    // Easy daily card is always live and launchable
    const easyCard = screen.getByTestId('daily-card-easy');
    expect(within(easyCard).getByText(daily.easy.title)).toBeInTheDocument();
    expect(within(easyCard).getByText(daily.easy.theme)).toBeInTheDocument();
    expect(within(easyCard).getByText(daily.easy.objective)).toBeInTheDocument();

    // Medium & Hard daily cards render cleanly whether populated or null ("Coming Soon")
    const mediumCard = screen.getByTestId('daily-card-medium');
    const hardCard = screen.getByTestId('daily-card-hard');
    if (daily.medium) {
      expect(within(mediumCard).getByText(daily.medium.title)).toBeInTheDocument();
    } else {
      expect(within(mediumCard).getAllByText(/Coming Soon/i).length).toBeGreaterThanOrEqual(1);
    }
    if (daily.hard) {
      expect(within(hardCard).getByText(daily.hard.title)).toBeInTheDocument();
    } else {
      expect(within(hardCard).getAllByText(/Coming Soon/i).length).toBeGreaterThanOrEqual(1);
    }

    // Launching Easy daily puzzle triggers callback with exact PuzzleDefinition
    fireEvent.click(within(easyCard).getByRole('button', { name: /Play Daily/i }));
    expect(onLaunchPuzzle).toHaveBeenCalledWith(daily.easy);

    // Archive completion pill
    expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
      `Solved 0 / ${ALL_PUZZLES.length}`,
    );

    // Search archive by card name ("Lyra Dawnbringer")
    const searchInput = screen.getByLabelText('Search puzzles');
    fireEvent.change(searchInput, { target: { value: 'Lyra Dawnbringer' } });
    expect(screen.getByTestId('archive-card-easy-01')).toBeInTheDocument();
    expect(screen.queryByTestId('archive-card-easy-02')).not.toBeInTheDocument();

    // Clear search and filter by Status -> Solved (empty right now)
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    fireEvent.click(within(statusGroup).getByRole('button', { name: 'Solved' }));
    expect(screen.getByText(/No puzzles match your current filters/i)).toBeInTheDocument();

    // Clear filters restores full archive
    fireEvent.click(screen.getByRole('button', { name: 'Clear Filters' }));
    expect(screen.getByTestId('archive-card-easy-01')).toBeInTheDocument();
    expect(screen.getByTestId('archive-card-easy-02')).toBeInTheDocument();
  });

  it('shows "Solved in archive" and keeps "Play Daily" available when a prior archive solve rotates into Today’s Daily Trio', () => {
    const onLaunchPuzzle = vi.fn<(p: PuzzleDefinition) => void>();
    const fixedDate = '2026-06-15';
    const daily = getDailyPuzzles(fixedDate);

    // Prior archive solve on an earlier date (NOT recorded in dailyCompletions[fixedDate])
    const priorArchiveProgress = {
      ...createEmptyPuzzleProgress(),
      solvedPuzzles: {
        [daily.easy.id]: '2026-05-01T10:00:00.000Z',
      },
      dailyCompletions: {
        '2026-05-01': { solvedIds: [daily.easy.id] },
      },
    };

    const { rerender } = render(
      <PuzzlesView
        dateIso={fixedDate}
        progress={priorArchiveProgress}
        onLaunchPuzzle={onLaunchPuzzle}
      />,
    );

    expect(screen.getByTestId('daily-solved-today-pill')).toHaveTextContent('0 / 3 Solved Today');
    expect(screen.getByTestId('daily-streak-pill')).toHaveTextContent('0 Day Streak');
    expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
      `Solved 1 / ${ALL_PUZZLES.length}`,
    );

    const easyCard = screen.getByTestId('daily-card-easy');
    expect(within(easyCard).queryByTestId('daily-solved-today-badge-easy')).not.toBeInTheDocument();
    expect(within(easyCard).getByTestId('daily-archive-solved-badge-easy')).toHaveTextContent(
      /Solved in archive/i,
    );

    const playDailyBtn = within(easyCard).getByRole('button', { name: /Play Daily/i });
    expect(within(easyCard).queryByRole('button', { name: /Replay Puzzle/i })).not.toBeInTheDocument();
    fireEvent.click(playDailyBtn);
    expect(onLaunchPuzzle).toHaveBeenCalledWith(daily.easy);

    // Once solved today, badge flips to "Solved Today", pill updates to 1 / 3, and CTA becomes "Replay Puzzle"
    const afterDailySolve = computeNextPuzzleProgress(
      priorArchiveProgress,
      daily.easy,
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

    expect(screen.getByTestId('daily-solved-today-pill')).toHaveTextContent('1 / 3 Solved Today');
    expect(screen.getByTestId('daily-streak-pill')).toHaveTextContent('1 Day Streak');
    expect(within(easyCard).getByTestId('daily-solved-today-badge-easy')).toHaveTextContent(
      /Solved Today/i,
    );
    expect(within(easyCard).getByRole('button', { name: /Replay Puzzle/i })).toBeInTheDocument();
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

describe('Live Engine Integration: Play, Hint/Solution, Fail/Reset & Solve Daily Puzzle in GameTableView', () => {
  it('launches Clear the Skies (easy-01) from Daily Puzzles tab, toggles Hint/Solution, handles Turn Ended + Reset, and plays the real winning sequence to Solved + localStorage persistence', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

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

    // 3. Filter to easy-01 ("Clear the Skies") and launch it into GameTableView
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Clear the Skies' },
    });
    const easy01Card = screen.getByTestId('archive-card-easy-01');
    fireEvent.click(within(easy01Card).getByRole('button', { name: /Play puzzle: Clear the Skies/i }));

    // 4. Verify Puzzle Mode HUD Banner appears inside GameTableView
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });
    const hud = screen.getByTestId('puzzle-hud-banner');
    expect(within(hud).getByText('Clear the Skies')).toBeInTheDocument();
    expect(within(hud).getByText(/Win the game this turn\./i)).toBeInTheDocument();
    // Puzzle Mode must NOT display the misleading Solo Goldfish badge
    expect(screen.queryByText(/^Goldfish$/i)).not.toBeInTheDocument();

    // 5. Toggle Hint and Solution drawers
    fireEvent.click(within(hud).getByRole('button', { name: /^Hint$/i }));
    expect(screen.getByTestId('puzzle-hint-panel')).toHaveTextContent(
      /Vampire Nighthawk can block Lyra Dawnbringer/i,
    );

    fireEvent.click(within(hud).getByRole('button', { name: /^Solution$/i }));
    const solutionPanel = screen.getByTestId('puzzle-solution-panel');
    expect(solutionPanel).toHaveTextContent(/Cast Lightning Bolt targeting Vampire Nighthawk/i);
    expect(solutionPanel).toHaveTextContent(/Attack with Lyra Dawnbringer → Table Boss/i);

    // Hide Solution and Hint before playing
    fireEvent.click(screen.getByRole('button', { name: 'Hide solution' }));
    expect(screen.queryByTestId('puzzle-solution-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide hint' }));
    expect(screen.queryByTestId('puzzle-hint-panel')).not.toBeInTheDocument();

    // 6. Test Turn Ended failure flow: pass priority through all steps without attacking -> failed_turn_ended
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

    // precombat_main -> beginning_of_combat -> declare_attackers -> end_of_combat -> postcombat_main -> end_step -> opponent turn
    for (let i = 0; i < 8; i += 1) {
      if (screen.queryByTestId('puzzle-failed-banner')) break;
      clickPassButton();
    }

    await waitFor(() => {
      expect(screen.getByTestId('puzzle-failed-banner')).toBeInTheDocument();
    });
    const failedBanner = screen.getByTestId('puzzle-failed-banner');
    expect(failedBanner).toHaveTextContent(
      /Turn ended without lethal — try another line!/i,
    );
    expect(failedBanner.className).toContain('max-h-[38vh]');
    expect(failedBanner.className).toContain('overflow-y-auto');

    // Click Show Hint from failure banner
    fireEvent.click(
      within(screen.getByTestId('puzzle-failed-banner')).getByRole('button', { name: /Show Hint/i }),
    );
    expect(screen.getByTestId('puzzle-hint-panel')).toBeInTheDocument();

    // Click Reset Puzzle -> failure banner clears and Turn 5 Main 1 board is cleanly restored
    fireEvent.click(
      within(screen.getByTestId('puzzle-failed-banner')).getByRole('button', {
        name: /Reset Puzzle/i,
      }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId('puzzle-failed-banner')).not.toBeInTheDocument();
    });

    // 7. Play the REAL winning sequence for Clear the Skies (easy-01) through live UI controls!
    // Step A: Click Lightning Bolt in Hand to start targeting
    const handDock = screen.getByLabelText('Mana Pool and Hand');
    fireEvent.click(within(handDock).getByAltText('Lightning Bolt'));

    // Step B: Click Vampire Nighthawk on Opponent's board to cast Bolt targeting it
    const opponentsSection = screen.getByLabelText('Opponents');
    fireEvent.click(within(opponentsSection).getByAltText('Vampire Nighthawk'));

    // Step C: Resolve Lightning Bolt on the stack (advanceOpponentPriority auto-passes Table Boss)
    await waitFor(() => {
      expect(within(priorityRegion).getByRole('button', { name: /Pass \/ Resolve/i })).toBeInTheDocument();
    });
    clickPassButton();

    // Vampire Nighthawk is destroyed by Bolt!
    await waitFor(() => {
      expect(within(opponentsSection).queryByAltText('Vampire Nighthawk')).not.toBeInTheDocument();
    });

    // Step D: Advance Main 1 -> Beginning of Combat -> Declare Attackers
    clickPassButton(); // To Combat
    clickPassButton(); // To Attackers

    // Step E: Attack with Lyra Dawnbringer and confirm attackers
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Attack All/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers/i }));

    // Step F: Advance Declare Attackers -> Declare Blockers (opponent auto-declares 0 blocks) -> First Strike lethal!
    clickPassButton(); // To Blockers
    clickPassButton(); // To First Strike -> 5 lethal damage!

    // 8. Celebratory Puzzle Solved! banner renders (without generic Match Complete VictoryOverlay)
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-solved-banner')).toBeInTheDocument();
    });
    const solvedBanner = screen.getByTestId('puzzle-solved-banner');
    expect(solvedBanner).toHaveTextContent('Puzzle Solved!');
    expect(solvedBanner).toHaveTextContent(/Cast Lightning Bolt targeting Vampire Nighthawk/i);
    expect(solvedBanner.className).toContain('max-h-[38vh]');
    expect(solvedBanner.className).toContain('overflow-y-auto');
    expect(within(solvedBanner).getByRole('button', { name: /Next Puzzle/i })).toBeInTheDocument();
    // Hint toggle button is hidden when solved so aria-expanded never disagrees with panel visibility
    expect(within(hud).queryByRole('button', { name: /^Hint$/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Match Complete/i)).not.toBeInTheDocument();

    // 9. Completion is persisted in localStorage!
    await waitFor(() => {
      const saved = loadPuzzleProgress();
      expect(saved.solvedPuzzles['easy-01']).toBeTruthy();
    });

    // 10. Return Back to Puzzles and confirm UI reflects solved progress immediately
    fireEvent.click(within(solvedBanner).getByRole('button', { name: /Back to Puzzles/i }));
    await waitFor(() => {
      expect(screen.getByTestId('puzzles-view')).toBeInTheDocument();
    });
    expect(screen.getByTestId('archive-progress-pill')).toHaveTextContent(
      `Solved 1 / ${ALL_PUZZLES.length}`,
    );
  });

  it('accumulates multiple puzzle solves in React state during one session even if localStorage.setItem throws', async () => {
    const whitelist = authService.getLocalDevWhitelist();
    const friend = whitelist[0];

    render(<App />);

    // Sign in before forcing localStorage write errors (so Local Dev auth session works normally)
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

    // Solve #1: easy-01 ("Clear the Skies")
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Clear the Skies' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-easy-01')).getByRole('button', {
        name: /Play puzzle: Clear the Skies/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });

    fireEvent.click(within(screen.getByLabelText('Mana Pool and Hand')).getByAltText('Lightning Bolt'));
    fireEvent.click(within(screen.getByLabelText('Opponents')).getByAltText('Vampire Nighthawk'));
    clickPassInPriorityRegion(); // resolve Bolt
    clickPassInPriorityRegion(); // To Combat
    clickPassInPriorityRegion(); // To Attackers
    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers/i }));
    clickPassInPriorityRegion(); // To Blockers
    clickPassInPriorityRegion(); // To First Strike -> Solved!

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

    // Solve #2: easy-02 ("Bounce the Reach Giant") while localStorage.setItem is STILL throwing
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Bounce the Reach Giant' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-easy-02')).getByRole('button', {
        name: /Play puzzle: Bounce the Reach Giant/i,
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('puzzle-hud-banner')).toBeInTheDocument();
    });

    fireEvent.click(within(screen.getByLabelText('Mana Pool and Hand')).getByAltText('Unsummon'));
    fireEvent.click(within(screen.getByLabelText('Opponents')).getByAltText('Elder Gargaroth'));
    clickPassInPriorityRegion(); // resolve Unsummon
    clickPassInPriorityRegion(); // To Combat
    clickPassInPriorityRegion(); // To Attackers
    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers/i }));
    clickPassInPriorityRegion(); // To Blockers
    clickPassInPriorityRegion(); // To First Strike -> Solved!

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

    // Launch easy-01 ("Clear the Skies") where opponent has Vampire Nighthawk ready to block Lyra
    fireEvent.change(screen.getByLabelText('Search puzzles'), {
      target: { value: 'Clear the Skies' },
    });
    fireEvent.click(
      within(screen.getByTestId('archive-card-easy-01')).getByRole('button', {
        name: /Play puzzle: Clear the Skies/i,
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

    // Skip removal and attack directly into Vampire Nighthawk
    clickPass(); // precombat_main -> beginning_of_combat
    clickPass(); // beginning_of_combat -> declare_attackers
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Attack All/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Attack All/i }));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Attackers/i }));

    // Advance into declare_blockers -> opponent auto-declares Vampire Nighthawk blocking Lyra!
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
    // No remaining snapshots after rolling back our single DECLARE_ATTACKERS action -> zero infinite Undo loop
    expect(screen.getByTitle('Request host-approved undo')).toBeDisabled();
  });
});
