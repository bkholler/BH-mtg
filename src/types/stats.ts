import type { ManaColor } from './card';
import type { EliminationReason, GameLogEntry, RulesMode, Step } from './game';

/** Per-player outcome recorded at the end of a Commander match. */
export interface MatchPlayerResult {
  playerId: string;
  uid: string;
  displayName: string;
  isBot: boolean;
  seatIndex: number;
  deckId?: string;
  deckName: string;
  commanders: string[];
  commanderImageUrl?: string;
  colorIdentity: ManaColor[];
  placement: number;
  isWinner: boolean;
  eliminatedReason?: EliminationReason;
  finalLife: number;
  commanderDamageDealt?: number;
  deckCardNames: string[];
  cardsCast: Record<string, number>;
}

/** Persistent match history document stored in Firestore `matches/{matchId}`. */
export interface MatchRecord {
  id: string;
  roomId?: string;
  roomName?: string;
  format: 'commander';
  recordedByUid: string;
  participantUids: string[];
  playerCount: number;
  turnsPlayed: number;
  durationSeconds: number;
  isSoloGoldfish?: boolean;
  winnerUid?: string;
  winnerName?: string;
  players: MatchPlayerResult[];
  startedAt: string;
  completedAt: string;
}

/** Aggregated lifetime statistics for one pod player. */
export interface PlayerStats {
  uid: string;
  displayName: string;
  isBot?: boolean;
  gamesPlayed: number;
  wins: number;
  losses: number;
  winRate: number;
  averagePlacement: number;
  favoriteCommander?: string;
  favoriteCommanderGames?: number;
  recentResults: Array<'W' | 'L'>;
}

/** Aggregated winrate and play count statistics per Commander (or Partner/Background pair). */
export interface CommanderStats {
  commanderName: string;
  commanderNames: string[];
  imageUrl?: string;
  colorIdentity: ManaColor[];
  gamesPlayed: number;
  wins: number;
  winRate: number;
  pilots: string[];
}

/** Card popularity statistics across both decklist inclusions and actual casts in games. */
export interface CardPlayStats {
  cardName: string;
  deckAppearances: number;
  timesCast: number;
  gamesWithWin: number;
  winRateWhenIncluded: number;
  imageUrl?: string;
}

/** Full pod dashboard summary computed from match history. */
export interface PodStatsSummary {
  totalMatches: number;
  totalTurnsPlayed: number;
  averageMatchTurns: number;
  averageMatchDurationSeconds: number;
  players: PlayerStats[];
  commanders: CommanderStats[];
  mostPlayedCards: CardPlayStats[];
  mostCastCards: CardPlayStats[];
  recentMatches: MatchRecord[];
}

/** Compact per-player metadata recorded inside a saved MatchReplay. */
export interface ReplayPlayerSummary {
  playerId: string;
  uid: string;
  displayName: string;
  isBot: boolean;
  seatIndex: number;
  deckName?: string;
  commanders: string[];
  startingLife: number;
  finalLife: number;
  finalPoison: number;
  commanderDamageTaken: Record<string, number>;
  isWinner: boolean;
  eliminatedReason?: EliminationReason;
  cardsCastCount: number;
}

/** Per-player board and life snapshot at a specific replay turn checkpoint. */
export interface ReplayPlayerCheckpoint {
  playerId: string;
  displayName: string;
  life: number;
  poison: number;
  commanderDamageTotal: number;
  commanderDamageBySource: Record<string, number>;
  eliminated: boolean;
  handCount: number;
  battlefieldCount: number;
  graveyardCount: number;
}

/** Turn-level checkpoint enabling step-by-step / turn-by-turn replay scrubbing. */
export interface ReplayTurnCheckpoint {
  turn: number;
  activePlayerId: string;
  activePlayerName: string;
  step: Step;
  timestamp: string;
  logIndex: number;
  playerSnapshots: ReplayPlayerCheckpoint[];
}

/** Lightweight chronological record of dispatched player actions during a match. */
export interface ReplayActionRecord {
  sequence: number;
  turn: number;
  step: Step;
  timestamp: string;
  playerId: string;
  playerName: string;
  actionType: string;
  summary: string;
}

/** Saved match replay with turn checkpoints, play-by-play log entries, and action history. */
export interface MatchReplay {
  id: string;
  roomId: string;
  title: string;
  createdAt: string;
  savedByUid: string;
  savedByName?: string;
  players: ReplayPlayerSummary[];
  winnerName?: string;
  totalTurns: number;
  rulesMode: RulesMode;
  turnCheckpoints: ReplayTurnCheckpoint[];
  logEntries: GameLogEntry[];
  actionHistory: ReplayActionRecord[];
}
