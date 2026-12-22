import { beforeEach, describe, expect, it } from 'vitest';
import type { MatchRecord } from '@/types';
import { SAMPLE_MATCH_HISTORY } from '@/data';
import { localStore } from '@/services/localStore';
import { computePodStats, statsService } from '@/services/statsService';

const syntheticMatches: MatchRecord[] = [
  {
    id: 'm1',
    roomName: 'Pod 1',
    format: 'commander',
    recordedByUid: 'u-ben',
    participantUids: ['u-ben', 'u-alex'],
    playerCount: 2,
    turnsPlayed: 8,
    durationSeconds: 1800,
    winnerUid: 'u-ben',
    winnerName: 'Ben',
    startedAt: '2026-03-01T18:00:00.000Z',
    completedAt: '2026-03-01T18:30:00.000Z',
    players: [
      {
        playerId: 'u-ben',
        uid: 'u-ben',
        displayName: 'Ben',
        isBot: false,
        seatIndex: 0,
        deckName: 'Aurelia Deck',
        commanders: ['Aurelia, the Warleader'],
        colorIdentity: ['W', 'R'],
        placement: 1,
        isWinner: true,
        finalLife: 28,
        deckCardNames: ['Sol Ring', 'Arcane Signet', 'Swords to Plowshares', 'Sol Ring'],
        cardsCast: { 'Sol Ring': 1, 'Swords to Plowshares': 2 },
      },
      {
        playerId: 'u-alex',
        uid: 'u-alex',
        displayName: 'Alex',
        isBot: false,
        seatIndex: 1,
        deckName: 'Partner Deck',
        commanders: ['Tymna the Weaver', 'Thrasios, Triton Hero'],
        colorIdentity: ['W', 'U', 'B', 'G'],
        placement: 2,
        isWinner: false,
        eliminatedReason: 'life',
        finalLife: 0,
        deckCardNames: ['Sol Ring', 'Counterspell'],
        cardsCast: { 'Counterspell': 3 },
      },
    ],
  },
  {
    id: 'm2',
    roomName: 'Pod 2',
    format: 'commander',
    recordedByUid: 'u-alex',
    participantUids: ['u-ben', 'u-alex'],
    playerCount: 2,
    turnsPlayed: 12,
    durationSeconds: 2400,
    winnerUid: 'u-alex',
    winnerName: 'Alex',
    startedAt: '2026-03-05T18:00:00.000Z',
    completedAt: '2026-03-05T18:40:00.000Z',
    players: [
      {
        playerId: 'u-alex',
        uid: 'u-alex',
        displayName: 'Alex',
        isBot: false,
        seatIndex: 0,
        deckName: 'Partner Deck',
        // Reversed commander order to verify partner pair normalization
        commanders: ['Thrasios, Triton Hero', 'Tymna the Weaver'],
        colorIdentity: ['W', 'U', 'B', 'G'],
        placement: 1,
        isWinner: true,
        finalLife: 22,
        deckCardNames: ['Sol Ring', 'Counterspell', 'Rhystic Study'],
        cardsCast: { 'Sol Ring': 1, 'Rhystic Study': 1 },
      },
      {
        playerId: 'u-ben',
        uid: 'u-ben',
        displayName: 'Ben',
        isBot: false,
        seatIndex: 1,
        deckName: 'Aurelia Deck',
        commanders: ['Aurelia, the Warleader'],
        colorIdentity: ['W', 'R'],
        placement: 2,
        isWinner: false,
        eliminatedReason: 'commander_damage',
        finalLife: 15,
        deckCardNames: ['Sol Ring', 'Arcane Signet'],
        cardsCast: { 'Sol Ring': 1, 'Arcane Signet': 1 },
      },
    ],
  },
  {
    id: 'm3-goldfish',
    roomName: 'Solo Goldfish',
    format: 'commander',
    recordedByUid: 'u-ben',
    participantUids: ['u-ben'],
    playerCount: 1,
    turnsPlayed: 6,
    durationSeconds: 600,
    isSoloGoldfish: true,
    winnerUid: 'u-ben',
    winnerName: 'Ben',
    startedAt: '2026-03-06T12:00:00.000Z',
    completedAt: '2026-03-06T12:10:00.000Z',
    players: [
      {
        playerId: 'u-ben',
        uid: 'u-ben',
        displayName: 'Ben',
        isBot: false,
        seatIndex: 0,
        deckName: 'Aurelia Deck',
        commanders: ['Aurelia, the Warleader'],
        colorIdentity: ['W', 'R'],
        placement: 1,
        isWinner: true,
        finalLife: 40,
        deckCardNames: ['Sol Ring'],
        cardsCast: { 'Sol Ring': 5 },
      },
    ],
  },
];

describe('Pod Statistics Aggregation (computePodStats & statsService)', () => {
  beforeEach(() => {
    localStore.clear();
  });

  it('handles an empty match list cleanly', () => {
    const empty = computePodStats([]);
    expect(empty.totalMatches).toBe(0);
    expect(empty.totalTurnsPlayed).toBe(0);
    expect(empty.averageMatchTurns).toBe(0);
    expect(empty.averageMatchDurationSeconds).toBe(0);
    expect(empty.players).toEqual([]);
    expect(empty.commanders).toEqual([]);
    expect(empty.mostPlayedCards).toEqual([]);
    expect(empty.mostCastCards).toEqual([]);
    expect(empty.recentMatches).toEqual([]);
  });

  it('accurately computes player winrates, placements, commanders, card inclusions, casts, and excludes Solo Goldfish', () => {
    const summary = computePodStats(syntheticMatches);

    // Solo goldfish excluded -> 2 multiplayer matches
    expect(summary.totalMatches).toBe(2);
    expect(summary.totalTurnsPlayed).toBe(20);
    expect(summary.averageMatchTurns).toBe(10);
    expect(summary.averageMatchDurationSeconds).toBe(2100);

    // Recent matches sorted newest first
    expect(summary.recentMatches.map((m) => m.id)).toEqual(['m2', 'm1']);

    // Player stats
    const ben = summary.players.find((p) => p.uid === 'u-ben')!;
    const alex = summary.players.find((p) => p.uid === 'u-alex')!;
    expect(ben.gamesPlayed).toBe(2);
    expect(ben.wins).toBe(1);
    expect(ben.losses).toBe(1);
    expect(ben.winRate).toBe(0.5);
    expect(ben.averagePlacement).toBe(1.5);
    expect(ben.favoriteCommander).toBe('Aurelia, the Warleader');
    expect(ben.recentResults).toEqual(['L', 'W']); // m2 (newest) = L, m1 = W

    expect(alex.wins).toBe(1);
    expect(alex.winRate).toBe(0.5);
    expect(alex.recentResults).toEqual(['W', 'L']);

    // Partner commander pair normalized regardless of order
    const partnerStat = summary.commanders.find(
      (c) => c.commanderName === 'Thrasios, Triton Hero + Tymna the Weaver'
    )!;
    expect(partnerStat).toBeDefined();
    expect(partnerStat.gamesPlayed).toBe(2);
    expect(partnerStat.wins).toBe(1);
    expect(partnerStat.winRate).toBe(0.5);
    expect(partnerStat.pilots).toEqual(['Alex']);

    // Card decklist inclusions (Sol Ring deduplicated per player deck -> 4 appearances across 2 matches x 2 players)
    const solRingIncluded = summary.mostPlayedCards[0];
    expect(solRingIncluded.cardName).toBe('Sol Ring');
    expect(solRingIncluded.deckAppearances).toBe(4);
    expect(solRingIncluded.timesCast).toBe(3); // 1 + 1 + 1 (excludes goldfish casts)
    expect(solRingIncluded.winRateWhenIncluded).toBe(0.5);

    // Most cast cards ranking: Sol Ring (3) and Counterspell (3) ahead of Swords to Plowshares (2)
    expect(summary.mostCastCards[0].timesCast).toBe(3);
    const counterspell = summary.mostCastCards.find((c) => c.cardName === 'Counterspell')!;
    expect(counterspell.timesCast).toBe(3);
    const swords = summary.mostCastCards.find((c) => c.cardName === 'Swords to Plowshares')!;
    expect(swords.timesCast).toBe(2);
    expect(swords.winRateWhenIncluded).toBe(1);
  });

  it('seeds SAMPLE_MATCH_HISTORY in Local Dev Mode and persists newly recorded matches', async () => {
    const initialMatches = await statsService.listMatches();
    expect(initialMatches).toHaveLength(SAMPLE_MATCH_HISTORY.length);
    expect(initialMatches.length).toBe(6);

    const initialStats = await statsService.getPodStats();
    expect(initialStats.totalMatches).toBe(6);
    expect(initialStats.players.length).toBe(5);
    expect(initialStats.commanders.length).toBe(4);
    expect(initialStats.mostPlayedCards.length).toBeGreaterThan(20);
    expect(initialStats.mostCastCards.length).toBeGreaterThan(10);

    // Record a brand new match and verify it appears first
    await statsService.recordMatch(syntheticMatches[1]);
    const afterRecord = await statsService.listMatches();
    expect(afterRecord).toHaveLength(7);
    expect(afterRecord.some((m) => m.id === 'm2')).toBe(true);

    // Recording same match ID again updates without duplicating
    await statsService.recordMatch(syntheticMatches[1]);
    expect(await statsService.listMatches()).toHaveLength(7);
  });
});
