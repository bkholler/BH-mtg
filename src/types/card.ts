/** Canonical Magic: The Gathering mana color codes (WUBRG + Colorless). */
export type ManaColor = 'W' | 'U' | 'B' | 'R' | 'G' | 'C';

/** Five colored mana symbols (WUBRG). */
export type ColorSymbol = 'W' | 'U' | 'B' | 'R' | 'G';

/** Parsed representation of a mana cost string such as "{2}{U}{U}". */
export interface ManaCost {
  raw: string;
  generic: number;
  W: number;
  U: number;
  B: number;
  R: number;
  G: number;
  C: number;
  xCount: number;
  hybrid?: string[];
  phyrexian?: ManaColor[];
  cmc: number;
}

/** Scryfall-compatible image URI set for a card or card face. */
export interface CardImageUris {
  small?: string;
  normal?: string;
  large?: string;
  png?: string;
  artCrop?: string;
  borderCrop?: string;
}

/** Individual face of a multi-faced card (DFC, Transform, Split, Adventure, etc.). */
export interface CardFace {
  name: string;
  manaCost?: string;
  typeLine: string;
  oracleText?: string;
  colors?: ManaColor[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  imageUris?: CardImageUris;
}

export type CardLegality = 'legal' | 'not_legal' | 'restricted' | 'banned';

/**
 * How the hybrid rules engine executes a card's rules text:
 * - 'scripted': Hand-authored exact Commander staple handler.
 * - 'compiled': Automatically compiled from Oracle text patterns.
 * - 'partial': Core permanent/keywords automated, secondary text uses Tabletop Assist.
 * - 'manual': Resolved via Tabletop Assist manual controls with Oracle prompt.
 */
export type AutomationTier = 'scripted' | 'compiled' | 'partial' | 'manual';

/** Scryfall-compatible canonical card data model. */
export interface CardData {
  id: string;
  oracleId: string;
  name: string;
  manaCost: string;
  cmc: number;
  typeLine: string;
  oracleText: string;
  colors: ManaColor[];
  colorIdentity: ManaColor[];
  keywords: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  imageUris?: CardImageUris;
  cardFaces?: CardFace[];
  legalities: Record<string, CardLegality | string>;
  set: string;
  collectorNumber: string;
  layout: string;
  producedMana?: ManaColor[];
  rarity?: string;
  scryfallUri?: string;
  edhrecRank?: number;
  canBeCommander?: boolean;
  hasPartner?: boolean;
  hasPartnerWith?: string;
  hasChooseABackground?: boolean;
  isBackground?: boolean;
}
