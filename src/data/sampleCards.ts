import type { CardData } from '@/types';
import { buildSampleCard, type CardSeed } from './cardBuilder';
import { CORE_CARD_SEEDS } from './cardsCore';
import { BOROS_CARD_SEEDS } from './cardsBoros';
import { SIMIC_CARD_SEEDS } from './cardsSimic';
import { GOLGARI_CARD_SEEDS } from './cardsGolgari';
import { IZZET_CARD_SEEDS } from './cardsIzzet';

const ALL_SEEDS: CardSeed[] = [
  ...CORE_CARD_SEEDS,
  ...BOROS_CARD_SEEDS,
  ...SIMIC_CARD_SEEDS,
  ...GOLGARI_CARD_SEEDS,
  ...IZZET_CARD_SEEDS,
];

const cardsByName: Record<string, CardData> = {};
const cardsByLowerName: Record<string, CardData> = {};

ALL_SEEDS.forEach((seed, idx) => {
  if (cardsByName[seed.name]) return;
  const card = buildSampleCard(seed, idx);
  cardsByName[card.name] = card;
  cardsByLowerName[card.name.toLowerCase()] = card;
  // Also index front face of split/DFC cards (e.g. "Wear // Tear" -> "wear")
  if (card.name.includes(' // ')) {
    const front = card.name.split(' // ')[0].trim().toLowerCase();
    if (!cardsByLowerName[front]) {
      cardsByLowerName[front] = card;
    }
  }
});

/** Rich bundled catalog of ~230+ Commander-legal cards with Scryfall-compatible metadata. */
export const SAMPLE_CARDS_BY_NAME: Record<string, CardData> = cardsByName;

/** Case-insensitive lookup helper against the bundled sample card catalog. */
export function getSampleCardByName(name: string): CardData | undefined {
  const exact = cardsByName[name];
  if (exact) return exact;
  return cardsByLowerName[name.trim().toLowerCase()];
}
