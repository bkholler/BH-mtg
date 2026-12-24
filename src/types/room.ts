import type { BotDifficulty, CardInstance, GameAction, GameSettings, GameState, PeekSession } from './game';

/** Authenticated user profile stored in Firestore `users/{uid}` or Local Dev Mode. */
export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  isLocalDev?: boolean;
  createdAt: string;
  lastSeenAt: string;
}

export interface RoomSeat {
  seatIndex: number;
  playerId: string;
  uid?: string;
  displayName: string;
  photoURL?: string;
  isBot: boolean;
  botDifficulty?: BotDifficulty;
  deckId?: string;
  deckName?: string;
  commanderNames?: string[];
  commanderImageUrl?: string;
  ready: boolean;
  connected: boolean;
  /** ISO timestamp recorded when a seated human player leaves an active match. */
  leftAt?: string;
}

export type RoomStatus = 'lobby' | 'playing' | 'finished';

/** Endpoint anchor for a Cockatrice-style table pointing / politics arrow. */
export type TableArrowAnchor =
  | { kind: 'card'; id: string }
  | { kind: 'player'; id: string }
  | { kind: 'stack'; id: string };

/** Ephemeral table pointing / politics arrow synced across a multiplayer room. */
export interface TableArrow {
  id: string;
  authorPlayerId: string;
  authorName: string;
  color: string;
  from: TableArrowAnchor;
  to: TableArrowAnchor;
  label?: string;
  pinned?: boolean;
  /** Epoch milliseconds when created. */
  createdAt: number;
  /** Epoch milliseconds when auto-expiring (null/undefined when pinned). */
  expiresAt?: number | null;
}

/** Multiplayer (2–6 player) or Solo Goldfish game room synced via Firestore or Local Dev store. */
export interface GameRoom {
  id: string;
  code: string;
  name: string;
  hostUid: string;
  hostName: string;
  status: RoomStatus;
  maxPlayers: number;
  isSoloGoldfish?: boolean;
  settings: GameSettings;
  seats: RoomSeat[];
  /** Redacted public game state; each player's hidden cards come from PlayerPrivateView. */
  publicState?: GameState | null;
  /** Ephemeral Cockatrice-style table arrows (sanitized & capped at 12 active). */
  tableArrows?: TableArrow[];
  actionSequence: number;
  createdAt: string;
  updatedAt: string;
}

/** Action intent written by a non-host player to `rooms/{roomId}/actions/{actionId}` for host execution. */
export interface RoomActionIntent {
  id: string;
  roomId: string;
  senderUid: string;
  playerId: string;
  action: GameAction;
  createdAt: string;
  processed: boolean;
  error?: string;
}

/** Per-player hidden view written by host to `rooms/{roomId}/privateViews/{playerId}`. */
export interface PlayerPrivateView {
  roomId: string;
  playerId: string;
  actionSequence: number;
  handCards: CardInstance[];
  handOrder: string[];
  revealedCards?: CardInstance[];
  /** Maps redacted opponent hand placeholder IDs (`hidden_hand_<owner>_<idx>`) to real instanceIds privately revealed to this viewer. */
  knownHandSlotMap?: Record<string, string>;
  /** Maps redacted library placeholder IDs (`hidden_lib_<owner>_<idx>`) to real instanceIds privately revealed to this viewer. */
  knownLibrarySlotMap?: Record<string, string>;
  /** Exact card instanceIds belonging to a private scry/tutor PendingChoice (isolated from Morph/Exile/Peek reveals). */
  pendingChoiceCardIds?: string[];
  activePeeks?: PeekSession[];
  updatedAt: string;
}
