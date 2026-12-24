export { PuzzlesView, DIFFICULTY_STYLES, type PuzzlesViewProps } from './PuzzlesView';
export {
  PUZZLE_PROGRESS_STORAGE_KEY,
  createEmptyPuzzleProgress,
  loadPuzzleProgress,
  savePuzzleProgress,
  isPuzzleSolved,
  getTodayUtcDateIso,
  getEffectiveStreak,
  getSolvedTodayCount,
  computeNextPuzzleProgress,
  recordPuzzleSolved,
  pickNextPuzzle,
  formatPuzzleSolutionSteps,
  type DailyCompletionEntry,
  type PuzzleProgress,
} from './puzzleProgress';
