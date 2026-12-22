import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import type { Deck, ManaColor, UserProfile } from '@/types';
import { SAMPLE_DECKS } from '@/data';
import { sanitizeImportText } from './archidektService';
import { getFirebaseDb, isFirebaseConfigured, stripUndefinedDeep } from './firebaseClient';
import { localStore } from './localStore';

const LOCAL_DECKS_STORAGE_KEY = 'bh-mtg:decks';

function readLocalDecks(): Record<string, Deck> {
  try {
    const raw = localStore.getItem(LOCAL_DECKS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Deck>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalDecks(map: Record<string, Deck>): void {
  localStore.setItem(LOCAL_DECKS_STORAGE_KEY, JSON.stringify(map));
}

function deriveDeckColorIdentity(deck: Deck): ManaColor[] {
  const order: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
  const set = new Set<ManaColor>();
  for (const cmd of deck.commanders) {
    for (const c of cmd.card?.colorIdentity ?? []) {
      if (c !== 'C') set.add(c);
    }
  }
  if (set.size === 0) {
    for (const entry of deck.cards) {
      for (const c of entry.card?.colorIdentity ?? []) {
        if (c !== 'C') set.add(c);
      }
    }
  }
  if (set.size === 0 && deck.colorIdentity) {
    for (const c of deck.colorIdentity) {
      if (c !== 'C') set.add(c);
    }
  }
  return order.filter((c) => set.has(c));
}

function normalizeDeckForSave(deck: Deck): Deck {
  const now = new Date().toISOString();
  const cleanName = sanitizeImportText(deck.name, 100) || 'Untitled Commander Deck';
  const cleanDesc = deck.description ? sanitizeImportText(deck.description, 400) : undefined;
  const categories = Array.from(
    new Set([
      ...(deck.customCategories ?? []),
      ...deck.commanders.flatMap((c) => c.categories ?? []),
      ...deck.cards.flatMap((c) => c.categories ?? []),
    ])
  )
    .map((c) => sanitizeImportText(c, 40))
    .filter(Boolean);

  const firstCommanderCard = deck.commanders[0]?.card;
  const coverImageUrl =
    deck.coverImageUrl ??
    firstCommanderCard?.imageUris?.artCrop ??
    firstCommanderCard?.imageUris?.normal;

  return {
    ...deck,
    name: cleanName,
    description: cleanDesc,
    format: 'commander',
    customCategories: categories,
    colorIdentity: deriveDeckColorIdentity(deck),
    coverImageUrl,
    createdAt: deck.createdAt || now,
    updatedAt: now,
  };
}

function sortByUpdatedDesc(decks: Deck[]): Deck[] {
  return [...decks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const deckService = {
  /** List Commander decks (optionally scoped to a single `ownerUid`), newest first. */
  async listDecks(ownerUid?: string): Promise<Deck[]> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return [];
      const colRef = collection(db, 'decks');
      const q = ownerUid ? query(colRef, where('ownerUid', '==', ownerUid)) : colRef;
      const snap = await getDocs(q);
      const decks = snap.docs.map((d) => d.data() as Deck);
      return sortByUpdatedDesc(decks);
    }

    const all = Object.values(readLocalDecks());
    const filtered = ownerUid ? all.filter((d) => d.ownerUid === ownerUid) : all;
    return sortByUpdatedDesc(filtered);
  },

  /** Fetch a single deck by ID. */
  async getDeck(deckId: string): Promise<Deck | null> {
    if (!deckId) return null;

    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return null;
      const snap = await getDoc(doc(db, 'decks', deckId));
      return snap.exists() ? (snap.data() as Deck) : null;
    }

    const local = readLocalDecks()[deckId];
    if (local) return local;
    return SAMPLE_DECKS.find((d) => d.id === deckId) ?? null;
  },

  /** Create or update a Commander deck in Firestore or Local Dev storage. */
  async saveDeck(deck: Deck): Promise<Deck> {
    const normalized = normalizeDeckForSave(deck);

    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) {
        throw new Error('Firestore is not initialized.');
      }
      await setDoc(doc(db, 'decks', normalized.id), stripUndefinedDeep(normalized));
      return normalized;
    }

    const map = readLocalDecks();
    map[normalized.id] = normalized;
    writeLocalDecks(map);
    return normalized;
  },

  /** Delete a deck by ID. */
  async deleteDeck(deckId: string): Promise<void> {
    if (!deckId) return;

    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return;
      await deleteDoc(doc(db, 'decks', deckId));
      return;
    }

    const map = readLocalDecks();
    delete map[deckId];
    writeLocalDecks(map);
  },

  /**
   * Ensure a newly signed-in user has starter Commander decks immediately available.
   * If the user already owns one or more decks, returns them unchanged.
   */
  async ensureStarterDecksForUser(user: UserProfile): Promise<Deck[]> {
    const existing = await this.listDecks(user.uid);
    if (existing.length > 0) {
      return existing;
    }

    const now = new Date().toISOString();
    const seeded: Deck[] = [];
    for (const template of SAMPLE_DECKS) {
      const clone: Deck = {
        ...JSON.parse(JSON.stringify(template)),
        id: `${template.id}-${user.uid}`,
        ownerUid: user.uid,
        ownerName: user.displayName,
        createdAt: now,
        updatedAt: now,
      };
      const saved = await this.saveDeck(clone);
      seeded.push(saved);
    }

    return sortByUpdatedDesc(seeded);
  },
};
