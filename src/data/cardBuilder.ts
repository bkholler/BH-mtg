import type { CardData, CardImageUris, ManaColor } from '@/types';

/**
 * Build official Scryfall named image URLs for any card name.
 * These resolve live card artwork directly from Scryfall's image endpoint.
 */
export function getScryfallImageUris(cardName: string): CardImageUris {
  const encoded = encodeURIComponent(cardName);
  return {
    small: `https://api.scryfall.com/cards/named?exact=${encoded}&format=image&version=small`,
    normal: `https://api.scryfall.com/cards/named?exact=${encoded}&format=image&version=normal`,
    large: `https://api.scryfall.com/cards/named?exact=${encoded}&format=image&version=large`,
    artCrop: `https://api.scryfall.com/cards/named?exact=${encoded}&format=image&version=art_crop`,
    borderCrop: `https://api.scryfall.com/cards/named?exact=${encoded}&format=image&version=border_crop`,
  };
}

function slugifyCardName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function extractManaColors(text: string): ManaColor[] {
  const order: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
  const found = new Set<ManaColor>();
  const regex = /\{([WUBRG])(?:\/[WUBRGP2])?\}/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    found.add(match[1].toUpperCase() as ManaColor);
  }
  const secondRegex = /\{[WUBRG2]\/([WUBRG])\}/gi;
  while ((match = secondRegex.exec(text)) !== null) {
    found.add(match[1].toUpperCase() as ManaColor);
  }
  return order.filter((c) => found.has(c));
}

function computeCmcFromCost(manaCost: string): number {
  if (!manaCost) return 0;
  let total = 0;
  const regex = /\{([^}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(manaCost)) !== null) {
    const sym = match[1].toUpperCase();
    if (sym === 'X' || sym === 'Y' || sym === 'Z') continue;
    if (/^\d+$/.test(sym)) {
      total += parseInt(sym, 10);
    } else if (sym.startsWith('2/')) {
      total += 2;
    } else {
      total += 1;
    }
  }
  return total;
}

export interface CardSeed {
  name: string;
  manaCost?: string;
  cmc?: number;
  typeLine: string;
  oracleText?: string;
  colors?: ManaColor[];
  colorIdentity?: ManaColor[];
  keywords?: string[];
  power?: string;
  toughness?: string;
  loyalty?: string;
  producedMana?: ManaColor[];
  set?: string;
  collectorNumber?: string;
  rarity?: string;
  canBeCommander?: boolean;
  hasPartner?: boolean;
  hasPartnerWith?: string;
  hasChooseABackground?: boolean;
  isBackground?: boolean;
}

/** Construct a normalized Scryfall-compatible CardData record from a compact seed. */
export function buildSampleCard(seed: CardSeed, index: number): CardData {
  const manaCost = seed.manaCost ?? '';
  const oracleText = seed.oracleText ?? '';
  const colors = seed.colors ?? extractManaColors(manaCost);
  const derivedIdentity =
    seed.colorIdentity ??
    Array.from(
      new Set<ManaColor>([
        ...colors,
        ...extractManaColors(oracleText),
      ])
    );
  const slug = slugifyCardName(seed.name);
  const isLegendaryCreature =
    seed.typeLine.toLowerCase().includes('legendary') &&
    seed.typeLine.toLowerCase().includes('creature');

  return {
    id: `sample-${slug}`,
    oracleId: `oracle-${slug}`,
    name: seed.name,
    manaCost,
    cmc: seed.cmc ?? computeCmcFromCost(manaCost),
    typeLine: seed.typeLine,
    oracleText,
    colors,
    colorIdentity: derivedIdentity,
    keywords: seed.keywords ?? [],
    power: seed.power,
    toughness: seed.toughness,
    loyalty: seed.loyalty,
    imageUris: getScryfallImageUris(seed.name),
    legalities: {
      commander: 'legal',
      legacy: 'legal',
      vintage: 'legal',
    },
    set: seed.set ?? 'cmm',
    collectorNumber: seed.collectorNumber ?? String(index + 1),
    layout: 'normal',
    producedMana: seed.producedMana,
    rarity: seed.rarity ?? 'rare',
    scryfallUri: `https://scryfall.com/search?q=!%22${encodeURIComponent(seed.name)}%22`,
    canBeCommander: seed.canBeCommander ?? isLegendaryCreature,
    hasPartner: seed.hasPartner,
    hasPartnerWith: seed.hasPartnerWith,
    hasChooseABackground: seed.hasChooseABackground,
    isBackground: seed.isBackground,
  };
}
