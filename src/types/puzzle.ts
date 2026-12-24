import type { CardData } from './card';
import type { GameAction, GameState, ManaPool } from './game';

export type PuzzleDifficulty = 'easy' | 'medium' | 'hard';

export type PuzzleZone = 'battlefield' | 'hand' | 'graveyard' | 'exile' | 'command' | 'library';

export type PuzzleInitialStep =
  | 'precombat_main'
  | 'beginning_of_combat'
  | 'declare_attackers'
  | 'postcombat_main';

/** Placement of a single card or token in a deterministic Commander puzzle setup. */
export interface PuzzleCardPlacement {
  id?: string;
  cardName: string;
  zone: PuzzleZone;
  tapped?: boolean;
  summoningSick?: boolean;
  counters?: Record<string, number>;
  powerMod?: number;
  toughnessMod?: number;
  tempPowerMod?: number;
  tempToughnessMod?: number;
  damageMarked?: number;
  attachedToId?: string;
  isCommander?: boolean;
  isToken?: boolean;
  tokenData?: Partial<CardData>;
}

/** Starting seat configuration for the puzzle player or an opponent seat. */
export interface PuzzleSeatSetup {
  id: string;
  name: string;
  life: number;
  poison?: number;
  commanderDamageTaken?: Record<string, number>;
  commanderTax?: Record<string, number>;
  manaPool?: Partial<ManaPool>;
  landPlaysRemaining?: number;
  /** Defaults to true when no explicit `library` cards are placed so unrelated draws do not deck out. */
  padLibrary?: boolean;
  cards: PuzzleCardPlacement[];
}

/** Canonical definition of a single "Win This Turn" Commander puzzle. */
export interface PuzzleDefinition {
  id: string;
  title: string;
  difficulty: PuzzleDifficulty;
  theme: string;
  summary: string;
  objective: string;
  turnNumber?: number;
  initialStep?: PuzzleInitialStep;
  hint: string;
  explanation: string;
  player: PuzzleSeatSetup;
  opponents: PuzzleSeatSetup[];
  solution: GameAction[];
  maxStepsHint?: number;
}

/** Deterministic daily selection across difficulty tiers for a UTC date (`YYYY-MM-DD`). */
export interface DailyPuzzleSet {
  dateIso: string;
  easy: PuzzleDefinition;
  medium: PuzzleDefinition | null;
  hard: PuzzleDefinition | null;
}

/** Live evaluation of a puzzle session's progress. */
export type PuzzleOutcome = 'in_progress' | 'solved' | 'failed_turn_ended' | 'failed_lost';

/** Result of running a puzzle's canonical solution through the pure rules engine. */
export interface PuzzleVerificationResult {
  puzzleId: string;
  ok: boolean;
  outcome: PuzzleOutcome;
  stepsExecuted: number;
  failedStepIndex?: number;
  failedAction?: GameAction;
  error?: string;
  finalState: GameState;
}
