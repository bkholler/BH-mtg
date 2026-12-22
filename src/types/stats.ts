import type { ManaColor } from './card';
import type { EliminationReason } from './game';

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
