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

/**
 * A Commander deck owned by a pod member.
 *
 * Convention:
 * - `commanders` holds the 1–2 commander entries (Partner / Partner With / Choose a Background).
 * - `cards` holds the mainboard library entries (typically 99 cards, or 98 with two commanders).
 * - Total deck size = sum(commanders.quantity) + sum(cards.quantity).
 */
export interface Deck {
  id: string;
  name: string;
  ownerUid: string;
  ownerName: string;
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
