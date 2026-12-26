import type { CardData, ManaColor } from './card';

/** A single card entry inside a Commander decklist (Archidekt-compatible categories). */
export interface DeckCardEntry {
  cardName: string;
  scryfallId?: string;
  quantity: number;
  categories: string[];
  isCommander?: boolean;
  card?: CardData;
}

/** Visibility of a Commander deck within the whitelisted friend pod. */
export type DeckVisibility = 'public' | 'private';

/**
 * A Commander deck owned by a pod member.
 *
 * Convention:
 * - `commanders` holds the 1–2 commander entries (Partner / Partner With / Choose a Background).
 * - `cards` holds the mainboard library entries (typically 99 cards, or 98 with two commanders).
 * - Total deck size = sum(commanders.quantity) + sum(cards.quantity).
 * - `visibility`: `'public'` is visible/playable/cloneable by whitelisted pod members;
 *   `'private'` (default) is visible only to `ownerUid`.
 */
export interface Deck {
  id: string;
  name: string;
  ownerUid: string;
  ownerName: string;
  visibility?: DeckVisibility;
  format: 'commander';
  commanders: DeckCardEntry[];
  cards: DeckCardEntry[];
  customCategories: string[];
  sourceUrl?: string;
  description?: string;
  colorIdentity?: ManaColor[];
  coverImageUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export type DeckValidationSeverity = 'error' | 'warning' | 'info';

export type DeckValidationCode =
  | 'DECK_SIZE'
  | 'MISSING_COMMANDER'
  | 'INVALID_COMMANDER'
  | 'INVALID_PARTNER'
  | 'COLOR_IDENTITY'
  | 'DUPLICATE_CARD'
  | 'BANNED_CARD'
  | 'UNRESOLVED_CARD';

export interface DeckValidationWarning {
  code: DeckValidationCode | string;
  severity: DeckValidationSeverity;
  message: string;
  cardName?: string;
}

export interface DeckValidationResult {
  isLegal: boolean;
  totalCards: number;
  commanderCount: number;
  colorIdentity: ManaColor[];
  warnings: DeckValidationWarning[];
}

export type DeckGroupBy = 'category' | 'type' | 'cmc' | 'color';

/** Parsed result returned when importing a deck from Archidekt URL or text export. */
export interface DeckImportResult {
  name: string;
  commanders: DeckCardEntry[];
  cards: DeckCardEntry[];
  customCategories: string[];
  sourceUrl?: string;
  unresolvedCards: string[];
  warnings: string[];
}

/** Summary of a public deck listed on an Archidekt user profile. */
export interface ArchidektProfileDeckSummary {
  id: string;
  name: string;
  sourceUrl: string;
  size: number;
  deckFormat: number;
  isCommander: boolean;
  colorIdentity: ManaColor[];
  featuredImageUrl?: string;
  updatedAt?: string;
  ownerUsername: string;
}

/** Paginated public deck listing fetched from an Archidekt user profile. */
export interface ArchidektProfileFetchResult {
  username: string;
  totalCount: number;
  decks: ArchidektProfileDeckSummary[];
  truncated?: boolean;
}
