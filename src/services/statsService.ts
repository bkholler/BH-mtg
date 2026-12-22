import { collection, doc, getDocs, setDoc } from 'firebase/firestore';
import type {
  CardPlayStats,
  CommanderStats,
  ManaColor,
  MatchRecord,
  PlayerStats,
  PodStatsSummary,
} from '@/types';
import { getSampleCardByName, getScryfallImageUris, SAMPLE_MATCH_HISTORY } from '@/data';
import { getFirebaseDb, isFirebaseConfigured, stripUndefinedDeep } from './firebaseClient';
import { localStore } from './localStore';

const LOCAL_MATCHES_STORAGE_KEY = 'bh-mtg:matches';

function readLocalMatches(): MatchRecord[] {
  try {
    const raw = localStore.getItem(LOCAL_MATCHES_STORAGE_KEY);
    if (!raw) {
      // Seed Local Dev Mode with realistic pod match history on first read
      localStore.setItem(LOCAL_MATCHES_STORAGE_KEY, JSON.stringify(SAMPLE_MATCH_HISTORY));
      return [...SAMPLE_MATCH_HISTORY];
    }
    const parsed = JSON.parse(raw) as MatchRecord[];
    return Array.isArray(parsed) ? parsed : [...SAMPLE_MATCH_HISTORY];
  } catch {
    return [...SAMPLE_MATCH_HISTORY];
  }
}

function writeLocalMatches(matches: MatchRecord[]): void {
  localStore.setItem(LOCAL_MATCHES_STORAGE_KEY, JSON.stringify(matches));
}

function sortMatchesNewestFirst(matches: MatchRecord[]): MatchRecord[] {
  return [...matches].sort((a, b) => {
    const cmp = b.completedAt.localeCompare(a.completedAt);
    if (cmp !== 0) return cmp;
    return b.id.localeCompare(a.id);
  });
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Pure deterministic aggregation of pod statistics from a list of completed matches.
 * - Excludes Solo Goldfish sessions (`isSoloGoldfish === true`) from multiplayer pod leaderboards.
 * - Computes player winrates (`0..1`), average placement, favorite commander, and recent W/L form.
 * - Computes commander (and Partner/Background pair) winrates and pilot rosters.
 * - Computes card popularity across BOTH decklist inclusions (`mostPlayedCards`) and actual
 *   in-game casts (`mostCastCards`).
 */
export function computePodStats(matches: MatchRecord[]): PodStatsSummary {
  const podMatches = sortMatchesNewestFirst(matches.filter((m) => !m.isSoloGoldfish));
  const totalMatches = podMatches.length;

  let totalTurnsPlayed = 0;
  let totalDurationSeconds = 0;

  interface PlayerAcc {
    uid: string;
    displayName: string;
    isBot: boolean;
    gamesPlayed: number;
    wins: number;
    losses: number;
    placementSum: number;
    commanderCounts: Map<string, number>;
    recentResults: Array<'W' | 'L'>;
  }

  interface CommanderAcc {
    commanderName: string;
    commanderNames: string[];
    imageUrl?: string;
    colorIdentity: Set<ManaColor>;
    gamesPlayed: number;
    wins: number;
    pilots: Set<string>;
  }

  interface CardAcc {
    cardName: string;
    deckAppearances: number;
    timesCast: number;
    gamesWithWin: number;
  }

  const playerMap = new Map<string, PlayerAcc>();
  const commanderMap = new Map<string, CommanderAcc>();
  const cardMap = new Map<string, CardAcc>();

  // Iterate newest-first so `recentResults` naturally collects most recent matches first
  for (const match of podMatches) {
    totalTurnsPlayed += Math.max(0, match.turnsPlayed || 0);
    totalDurationSeconds += Math.max(0, match.durationSeconds || 0);

    for (const p of match.players) {
      const uid = p.uid || p.playerId;
      let pAcc = playerMap.get(uid);
      if (!pAcc) {
        pAcc = {
          uid,
          displayName: p.displayName,
          isBot: Boolean(p.isBot),
          gamesPlayed: 0,
          wins: 0,
          losses: 0,
          placementSum: 0,
          commanderCounts: new Map(),
          recentResults: [],
        };
        playerMap.set(uid, pAcc);
      }

      pAcc.gamesPlayed += 1;
      if (p.isWinner) {
        pAcc.wins += 1;
      } else {
        pAcc.losses += 1;
      }
      pAcc.placementSum += p.placement > 0 ? p.placement : match.playerCount || match.players.length;
      if (pAcc.recentResults.length < 10) {
        pAcc.recentResults.push(p.isWinner ? 'W' : 'L');
      }

      // Commander aggregation (supports single commanders & Partner/Background pairs)
      const cleanedCommanders = (p.commanders ?? [])
        .map((c) => c.trim())
        .filter(Boolean);

      if (cleanedCommanders.length > 0) {
        const sortedNames = [...cleanedCommanders].sort((a, b) => a.localeCompare(b));
        const pairKey = sortedNames.join(' + ');
        pAcc.commanderCounts.set(pairKey, (pAcc.commanderCounts.get(pairKey) ?? 0) + 1);

        let cAcc = commanderMap.get(pairKey);
        if (!cAcc) {
          cAcc = {
            commanderName: pairKey,
            commanderNames: sortedNames,
            imageUrl:
              p.commanderImageUrl ??
              getSampleCardByName(sortedNames[0])?.imageUris?.artCrop ??
              getScryfallImageUris(sortedNames[0]).artCrop,
            colorIdentity: new Set<ManaColor>(),
            gamesPlayed: 0,
            wins: 0,
            pilots: new Set<string>(),
          };
          commanderMap.set(pairKey, cAcc);
        }
        cAcc.gamesPlayed += 1;
        if (p.isWinner) cAcc.wins += 1;
        cAcc.pilots.add(p.displayName);
        if (!cAcc.imageUrl && p.commanderImageUrl) {
          cAcc.imageUrl = p.commanderImageUrl;
        }
        for (const color of p.colorIdentity ?? []) {
          if (color !== 'C') cAcc.colorIdentity.add(color);
        }
      }

      // Card decklist inclusions (deduplicated per player deck per match)
      const uniqueDeckCards = new Set<string>(
        (p.deckCardNames ?? []).map((n) => n.trim()).filter(Boolean)
      );
      for (const cardName of uniqueDeckCards) {
        let cardAcc = cardMap.get(cardName);
        if (!cardAcc) {
          cardAcc = {
            cardName,
            deckAppearances: 0,
            timesCast: 0,
            gamesWithWin: 0,
          };
          cardMap.set(cardName, cardAcc);
        }
        cardAcc.deckAppearances += 1;
        if (p.isWinner) {
          cardAcc.gamesWithWin += 1;
        }
      }

      // Actual in-game casts
      for (const [rawCardName, castCount] of Object.entries(p.cardsCast ?? {})) {
        const cardName = rawCardName.trim();
        if (!cardName || typeof castCount !== 'number' || castCount <= 0) continue;
        let cardAcc = cardMap.get(cardName);
        if (!cardAcc) {
          cardAcc = {
            cardName,
            deckAppearances: 0,
            timesCast: 0,
            gamesWithWin: 0,
          };
          cardMap.set(cardName, cardAcc);
        }
        cardAcc.timesCast += castCount;
      }
    }
  }

  const players: PlayerStats[] = Array.from(playerMap.values())
    .map((acc) => {
      let favoriteCommander: string | undefined;
      let favoriteCommanderGames = 0;
      for (const [cmdName, count] of acc.commanderCounts.entries()) {
        if (
          count > favoriteCommanderGames ||
          (count === favoriteCommanderGames &&
            favoriteCommander &&
            cmdName.localeCompare(favoriteCommander) < 0)
        ) {
          favoriteCommander = cmdName;
          favoriteCommanderGames = count;
        }
      }

      return {
        uid: acc.uid,
        displayName: acc.displayName,
        isBot: acc.isBot,
        gamesPlayed: acc.gamesPlayed,
        wins: acc.wins,
        losses: acc.losses,
        winRate: acc.gamesPlayed > 0 ? roundTo(acc.wins / acc.gamesPlayed, 4) : 0,
        averagePlacement:
          acc.gamesPlayed > 0 ? roundTo(acc.placementSum / acc.gamesPlayed, 2) : 0,
        favoriteCommander,
        favoriteCommanderGames: favoriteCommander ? favoriteCommanderGames : undefined,
        recentResults: acc.recentResults,
      };
    })
    .sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      if (a.averagePlacement !== b.averagePlacement) {
        return a.averagePlacement - b.averagePlacement;
      }
      return a.displayName.localeCompare(b.displayName);
    });

  const colorOrder: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];
  const commanders: CommanderStats[] = Array.from(commanderMap.values())
    .map((acc) => ({
      commanderName: acc.commanderName,
      commanderNames: acc.commanderNames,
      imageUrl: acc.imageUrl,
      colorIdentity: colorOrder.filter((c) => acc.colorIdentity.has(c)),
      gamesPlayed: acc.gamesPlayed,
      wins: acc.wins,
      winRate: acc.gamesPlayed > 0 ? roundTo(acc.wins / acc.gamesPlayed, 4) : 0,
      pilots: Array.from(acc.pilots).sort((a, b) => a.localeCompare(b)),
    }))
    .sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      if (b.gamesPlayed !== a.gamesPlayed) return b.gamesPlayed - a.gamesPlayed;
      return a.commanderName.localeCompare(b.commanderName);
    });

  const allCardStats: CardPlayStats[] = Array.from(cardMap.values()).map((acc) => {
    const sample = getSampleCardByName(acc.cardName);
    return {
      cardName: acc.cardName,
      deckAppearances: acc.deckAppearances,
      timesCast: acc.timesCast,
      gamesWithWin: acc.gamesWithWin,
      winRateWhenIncluded:
        acc.deckAppearances > 0 ? roundTo(acc.gamesWithWin / acc.deckAppearances, 4) : 0,
      imageUrl: sample?.imageUris?.normal ?? getScryfallImageUris(acc.cardName).normal,
    };
  });

  const mostPlayedCards = allCardStats
    .filter((c) => c.deckAppearances > 0)
    .sort((a, b) => {
      if (b.deckAppearances !== a.deckAppearances) return b.deckAppearances - a.deckAppearances;
      if (b.timesCast !== a.timesCast) return b.timesCast - a.timesCast;
      return a.cardName.localeCompare(b.cardName);
    });

  const mostCastCards = allCardStats
    .filter((c) => c.timesCast > 0)
    .sort((a, b) => {
      if (b.timesCast !== a.timesCast) return b.timesCast - a.timesCast;
      if (b.deckAppearances !== a.deckAppearances) return b.deckAppearances - a.deckAppearances;
      return a.cardName.localeCompare(b.cardName);
    });

  return {
    totalMatches,
    totalTurnsPlayed,
    averageMatchTurns: totalMatches > 0 ? roundTo(totalTurnsPlayed / totalMatches, 1) : 0,
    averageMatchDurationSeconds:
      totalMatches > 0 ? Math.round(totalDurationSeconds / totalMatches) : 0,
    players,
    commanders,
    mostPlayedCards,
    mostCastCards,
    recentMatches: podMatches,
  };
}

export const statsService = {
  /** Persist a completed Commander match record to Firestore or Local Dev storage. */
  async recordMatch(record: MatchRecord): Promise<void> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) throw new Error('Firestore is not initialized.');
      await setDoc(doc(db, 'matches', record.id), stripUndefinedDeep(record));
      return;
    }

    const existing = readLocalMatches().filter((m) => m.id !== record.id);
    existing.unshift(record);
    writeLocalMatches(sortMatchesNewestFirst(existing));
  },

  /** Retrieve all recorded matches, newest first. */
  async listMatches(): Promise<MatchRecord[]> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return [];
      const snap = await getDocs(collection(db, 'matches'));
      const matches = snap.docs.map((d) => d.data() as MatchRecord);
      return sortMatchesNewestFirst(matches);
    }

    return sortMatchesNewestFirst(readLocalMatches());
  },

  computePodStats,

  /** Load all match records and compute the full Pod Stats Dashboard summary. */
  async getPodStats(): Promise<PodStatsSummary> {
    const matches = await this.listMatches();
    return computePodStats(matches);
  },
};
