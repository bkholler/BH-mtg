import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
} from 'firebase/firestore';
import type {
  GameAction,
  GameRoom,
  GameState,
  MatchReplay,
  ReplayActionRecord,
  ReplayPlayerCheckpoint,
  ReplayPlayerSummary,
  ReplayTurnCheckpoint,
} from '@/types';
import { getFirebaseDb, isFirebaseConfigured, stripUndefinedDeep } from './firebaseClient';
import { localStore } from './localStore';

const LOCAL_REPLAYS_KEY = 'bh-mtg:replays';
const MAX_LOCAL_REPLAYS = 20;
/** Keep serialized MatchReplay safely beneath Firestore's 1 MiB document ceiling. */
const MAX_REPLAY_JSON_BYTES = 650_000;
const MAX_TURN_CHECKPOINTS = 100;
const MAX_LOG_ENTRIES = 700;
const MAX_ACTION_HISTORY = 300;

function generateReplayId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `replay-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `replay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function safeIsoCompareDesc(a: string | undefined, b: string | undefined): number {
  const sa = typeof a === 'string' ? a : '';
  const sb = typeof b === 'string' ? b : '';
  return sb.localeCompare(sa);
}

function sanitizeStoredReplay(raw: unknown): MatchReplay | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<MatchReplay>;
  if (typeof candidate.id !== 'string' || !candidate.id) return null;
  return {
    id: candidate.id,
    roomId: typeof candidate.roomId === 'string' ? candidate.roomId : '',
    title: typeof candidate.title === 'string' ? candidate.title : 'Commander Replay',
    createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : '',
    savedByUid: typeof candidate.savedByUid === 'string' ? candidate.savedByUid : '',
    savedByName: typeof candidate.savedByName === 'string' ? candidate.savedByName : undefined,
    players: Array.isArray(candidate.players) ? candidate.players : [],
    winnerName: typeof candidate.winnerName === 'string' ? candidate.winnerName : undefined,
    totalTurns: typeof candidate.totalTurns === 'number' ? candidate.totalTurns : 1,
    rulesMode: candidate.rulesMode === 'full_manual' ? 'full_manual' : 'auto',
    turnCheckpoints: Array.isArray(candidate.turnCheckpoints) ? candidate.turnCheckpoints : [],
    logEntries: Array.isArray(candidate.logEntries) ? candidate.logEntries : [],
    actionHistory: Array.isArray(candidate.actionHistory) ? candidate.actionHistory : [],
  };
}

function readLocalReplays(): MatchReplay[] {
  try {
    const raw = localStore.getItem(LOCAL_REPLAYS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(sanitizeStoredReplay)
      .filter((r): r is MatchReplay => r !== null);
  } catch {
    return [];
  }
}

function writeLocalReplays(replays: MatchReplay[]): void {
  const sorted = [...replays]
    .sort((a, b) => safeIsoCompareDesc(a.createdAt, b.createdAt))
    .slice(0, MAX_LOCAL_REPLAYS);

  // Gracefully evict oldest replays under localStorage quota pressure instead of throwing
  let candidate = sorted;
  while (candidate.length > 0) {
    try {
      localStore.setItem(LOCAL_REPLAYS_KEY, JSON.stringify(candidate));
      return;
    } catch {
      if (candidate.length === 1) {
        // Trim the single replay aggressively if storage quota is extremely tight
        const compactSingle = enforceReplayPayloadBudget(candidate[0], 120_000);
        try {
          localStore.setItem(LOCAL_REPLAYS_KEY, JSON.stringify([compactSingle]));
          return;
        } catch {
          return;
        }
      }
      candidate = candidate.slice(0, candidate.length - 1);
    }
  }
  try {
    localStore.setItem(LOCAL_REPLAYS_KEY, '[]');
  } catch {
    // Ignore storage write errors in restricted browsing contexts
  }
}

function sampleTurnCheckpoints(
  checkpoints: ReplayTurnCheckpoint[],
  maxCount: number,
): ReplayTurnCheckpoint[] {
  if (checkpoints.length <= maxCount) return checkpoints;
  if (maxCount <= 2) {
    return [checkpoints[0], checkpoints[checkpoints.length - 1]];
  }
  const result: ReplayTurnCheckpoint[] = [checkpoints[0]];
  const interiorTarget = maxCount - 2;
  const lastIdx = checkpoints.length - 1;
  for (let i = 1; i <= interiorTarget; i += 1) {
    const idx = Math.round((i * (lastIdx - 1)) / (interiorTarget + 1));
    const cp = checkpoints[Math.min(lastIdx - 1, Math.max(1, idx))];
    if (result[result.length - 1]?.turn !== cp.turn) {
      result.push(cp);
    }
  }
  result.push(checkpoints[lastIdx]);
  return result;
}

/**
 * Enforces a strict serialized JSON byte budget (default <= 650 KB) so every saved replay
 * fits reliably under Firestore's 1 MiB protobuf document limit and browser localStorage limits.
 */
export function enforceReplayPayloadBudget(
  replay: MatchReplay,
  maxBytes = MAX_REPLAY_JSON_BYTES,
): MatchReplay {
  let bounded: MatchReplay = {
    ...replay,
    turnCheckpoints: sampleTurnCheckpoints(replay.turnCheckpoints, MAX_TURN_CHECKPOINTS),
    logEntries: replay.logEntries.slice(-MAX_LOG_ENTRIES),
    actionHistory: replay.actionHistory.slice(-MAX_ACTION_HISTORY),
  };

  if (JSON.stringify(bounded).length <= maxBytes) {
    return bounded;
  }

  // Stage 1: trim redundant actionHistory first (logEntries already carries the full play-by-play)
  while (bounded.actionHistory.length > 0 && JSON.stringify(bounded).length > maxBytes) {
    const nextLen = bounded.actionHistory.length <= 20 ? 0 : Math.floor(bounded.actionHistory.length / 2);
    bounded = {
      ...bounded,
      actionHistory: nextLen === 0 ? [] : bounded.actionHistory.slice(-nextLen),
    };
  }

  // Stage 2: progressively keep most recent log entries
  while (bounded.logEntries.length > 25 && JSON.stringify(bounded).length > maxBytes) {
    bounded = {
      ...bounded,
      logEntries: bounded.logEntries.slice(-Math.max(25, Math.floor(bounded.logEntries.length * 0.7))),
    };
  }

  // Stage 3: downsample turn checkpoints while always preserving first and final turn
  let maxCp = Math.min(40, bounded.turnCheckpoints.length);
  while (bounded.turnCheckpoints.length > 2 && JSON.stringify(bounded).length > maxBytes) {
    bounded = {
      ...bounded,
      turnCheckpoints: sampleTurnCheckpoints(bounded.turnCheckpoints, maxCp),
    };
    if (maxCp <= 2) break;
    maxCp = Math.max(2, Math.floor(maxCp / 2));
  }

  return bounded;
}

function buildPlayerSnapshotsFromState(gameState: GameState): ReplayPlayerCheckpoint[] {
  return gameState.players.map((p) => {
    const cmdBySource: Record<string, number> = {};
    let cmdTotal = 0;
    for (const [cmdId, dmg] of Object.entries(p.commanderDamageTaken)) {
      if (dmg > 0) {
        const cmdCard = gameState.cards[cmdId];
        const cmdName =
          cmdCard && !cmdCard.faceDown && cmdCard.card.name !== 'Hidden Card'
            ? cmdCard.card.name
            : cmdId;
        cmdBySource[cmdName] = dmg;
        cmdTotal += dmg;
      }
    }
    const bfCount = gameState.zones.battlefield.filter(
      (id) => gameState.cards[id]?.controllerId === p.id,
    ).length;
    return {
      playerId: p.id,
      displayName: p.name,
      life: p.life,
      poison: p.poison,
      commanderDamageTotal: cmdTotal,
      commanderDamageBySource: cmdBySource,
      eliminated: p.eliminated,
      handCount: gameState.zones.hands[p.id]?.length ?? 0,
      battlefieldCount: bfCount,
      graveyardCount: gameState.zones.graveyards[p.id]?.length ?? 0,
    };
  });
}

/** Captures a turn-level checkpoint snapshot from a live GameState for step-by-step replay scrubbing. */
export function captureTurnCheckpoint(gameState: GameState): ReplayTurnCheckpoint {
  const active = gameState.players[gameState.activePlayerIndex];
  return {
    turn: Math.max(1, gameState.turnNumber),
    activePlayerId: active?.id ?? gameState.players[0]?.id ?? '',
    activePlayerName: active?.name ?? 'Unknown',
    step: gameState.step,
    timestamp: new Date().toISOString(),
    logIndex: gameState.log.length,
    playerSnapshots: buildPlayerSnapshotsFromState(gameState),
  };
}

/**
 * Produces a privacy-safe, human-readable summary of a GameAction for replay action history.
 * Strictly redacts face-down cards and hidden-zone moves so private hand/library/morph cards
 * can NEVER leak into shared Firestore replays.
 */
export function summarizeActionForReplay(gameState: GameState, action: GameAction): string {
  const inst =
    'instanceId' in action && action.instanceId
      ? gameState.cards[action.instanceId]
      : undefined;

  const isActionFaceDown = 'faceDown' in action && action.faceDown === true;
  const isInstHidden = Boolean(
    inst &&
      (inst.faceDown ||
        inst.card.name === 'Hidden Card' ||
        ((inst.zone === 'hand' || inst.zone === 'library') && !inst.revealedToAll)),
  );

  const safePublicCardName =
    inst && !inst.faceDown && !isActionFaceDown && inst.card.name !== 'Hidden Card'
      ? inst.card.name
      : undefined;

  switch (action.type) {
    case 'PLAY_LAND':
      return `Played land ${safePublicCardName ?? ''}`.trim();
    case 'CAST_SPELL':
      return `Cast ${safePublicCardName ?? 'spell'}`;
    case 'ACTIVATE_ABILITY':
      return `Activated ${safePublicCardName ?? 'ability'}`;
    case 'TAP_FOR_MANA':
      return `Tapped ${safePublicCardName ?? 'mana source'} for mana`;
    case 'DECLARE_ATTACKERS':
      return `Declared ${action.attackers.length} attacker(s)`;
    case 'DECLARE_BLOCKERS':
      return `Declared ${action.blockers.length} blocker(s)`;
    case 'PASS_PRIORITY':
      return 'Passed priority';
    case 'KEEP_HAND':
      return 'Kept opening hand';
    case 'TAKE_MULLIGAN':
      return 'Took London Mulligan';
    case 'CONCEDE':
      return 'Conceded the match';
    case 'SEND_CHAT':
      return `Chat: ${action.message.slice(0, 80)}`;
    case 'MANUAL_ADJUST_LIFE':
      return action.setLife !== undefined
        ? `Set life to ${action.setLife}`
        : `Adjusted life by ${action.delta ?? 0}`;
    case 'MANUAL_ADJUST_COMMANDER_DAMAGE':
      return `Adjusted commander damage by ${action.delta}`;
    case 'MANUAL_ADJUST_POISON':
      return `Adjusted poison by ${action.delta}`;
    case 'MANUAL_MOVE_CARD': {
      const toHiddenZone =
        action.toZone === 'hand' ||
        action.toZone === 'library' ||
        (isActionFaceDown && (action.toZone === 'battlefield' || action.toZone === 'exile'));
      const label =
        isActionFaceDown || isInstHidden || toHiddenZone
          ? 'a hidden card'
          : safePublicCardName ?? 'card';
      return `Moved ${label} to ${action.toZone}`;
    }
    case 'MANUAL_TOGGLE_FACE_DOWN':
      return 'Flipped a permanent face-down/face-up';
    case 'MANUAL_CREATE_TOKEN':
      return `Created ${action.count ?? 1}x ${action.name} token`;
    default:
      return action.type.replace(/_/g, ' ').toLowerCase();
  }
}

/**
 * Builds a complete, privacy-safe, payload-bounded `MatchReplay` from a finished (or active) `GameState`,
 * synthesizing per-turn checkpoints cleanly if incremental checkpoints were not recorded for every turn.
 */
export function buildMatchReplayFromGame(params: {
  room: GameRoom;
  gameState: GameState;
  savedByUid: string;
  savedByName?: string;
  turnCheckpoints?: ReplayTurnCheckpoint[];
  actionHistory?: ReplayActionRecord[];
  title?: string;
}): MatchReplay {
  const { room, gameState, savedByUid, savedByName } = params;
  const winner =
    gameState.players.find((p) => p.id === gameState.winnerId) ??
    (gameState.status === 'finished' ? gameState.players.find((p) => !p.eliminated) : undefined);

  const players: ReplayPlayerSummary[] = gameState.players.map((p) => {
    const cmdNames = p.commanders
      .map((id) => gameState.cards[id]?.card.name)
      .filter((n): n is string => Boolean(n && n !== 'Hidden Card'));
    const cmdDmg: Record<string, number> = {};
    for (const [cmdId, dmg] of Object.entries(p.commanderDamageTaken)) {
      if (dmg > 0) {
        const card = gameState.cards[cmdId];
        const name = card && !card.faceDown && card.card.name !== 'Hidden Card' ? card.card.name : cmdId;
        cmdDmg[name] = dmg;
      }
    }
    const casts = Object.values(p.cardsCastThisGame).reduce((sum, n) => sum + n, 0);
    return {
      playerId: p.id,
      uid: p.uid,
      displayName: p.name,
      isBot: p.isBot,
      seatIndex: p.seatIndex,
      deckName: p.deckName,
      commanders: cmdNames,
      startingLife: gameState.settings.startingLife,
      finalLife: p.life,
      finalPoison: p.poison,
      commanderDamageTaken: cmdDmg,
      isWinner: Boolean(winner && p.id === winner.id),
      eliminatedReason: p.eliminatedReason,
      cardsCastCount: casts,
    };
  });

  // Merge provided checkpoints (strictly >= Turn 1 and <= maxTurn) with synthesized turn checkpoints
  const maxTurn = Math.max(
    1,
    gameState.turnNumber,
    ...gameState.log.map((e) => e.turn),
  );

  const checkpointByTurn = new Map<number, ReplayTurnCheckpoint>();
  for (const cp of params.turnCheckpoints ?? []) {
    if (cp.turn >= 1 && cp.turn <= maxTurn) {
      checkpointByTurn.set(cp.turn, cp);
    }
  }

  // Ensure Turn 1 and final turn checkpoints always exist
  if (!checkpointByTurn.has(1)) {
    const firstTurnEntry = gameState.log.find((e) => e.turn === 1);
    checkpointByTurn.set(1, {
      turn: 1,
      activePlayerId: gameState.players[0]?.id ?? '',
      activePlayerName: gameState.players[0]?.name ?? 'Player 1',
      step: firstTurnEntry?.step ?? 'untap',
      timestamp: firstTurnEntry?.timestamp ?? gameState.startedAt,
      logIndex: 0,
      playerSnapshots: gameState.players.map((p) => ({
        playerId: p.id,
        displayName: p.name,
        life: gameState.settings.startingLife,
        poison: 0,
        commanderDamageTotal: 0,
        commanderDamageBySource: {},
        eliminated: false,
        handCount: 7,
        battlefieldCount: 0,
        graveyardCount: 0,
      })),
    });
  }

  for (let turn = 2; turn < maxTurn; turn += 1) {
    if (!checkpointByTurn.has(turn)) {
      const turnEntries = gameState.log.filter((e) => e.turn === turn);
      if (turnEntries.length > 0) {
        const prev = checkpointByTurn.get(turn - 1);
        const actor = gameState.players.find((p) => p.id === turnEntries[0].actorPlayerId);
        const firstIdx = gameState.log.findIndex((e) => e.turn === turn);
        checkpointByTurn.set(turn, {
          turn,
          activePlayerId: actor?.id ?? prev?.activePlayerId ?? gameState.players[0]?.id ?? '',
          activePlayerName: actor?.name ?? prev?.activePlayerName ?? 'Player',
          step: turnEntries[0].step,
          timestamp: turnEntries[0].timestamp,
          logIndex: firstIdx >= 0 ? firstIdx : 0,
          playerSnapshots: prev ? prev.playerSnapshots.map((s) => ({ ...s })) : buildPlayerSnapshotsFromState(gameState),
        });
      }
    }
  }

  // Always capture accurate final state checkpoint at maxTurn
  checkpointByTurn.set(maxTurn, {
    ...captureTurnCheckpoint(gameState),
    turn: maxTurn,
    timestamp: gameState.completedAt ?? new Date().toISOString(),
  });

  const turnCheckpoints = Array.from(checkpointByTurn.values()).sort((a, b) => a.turn - b.turn);

  // Derive actionHistory from the already-redacted public gameState.log unless caller supplies a compact public history
  const boundedLog = gameState.log.slice(-MAX_LOG_ENTRIES);
  const actionHistory: ReplayActionRecord[] =
    params.actionHistory && params.actionHistory.length > 0
      ? params.actionHistory.slice(-MAX_ACTION_HISTORY)
      : boundedLog.slice(-MAX_ACTION_HISTORY).map((entry, idx) => {
          const actor = gameState.players.find((p) => p.id === entry.actorPlayerId);
          return {
            sequence: idx + 1,
            turn: entry.turn,
            step: entry.step,
            timestamp: entry.timestamp,
            playerId: entry.actorPlayerId ?? 'system',
            playerName: actor?.name ?? 'System',
            actionType: entry.category.toUpperCase(),
            summary: entry.message,
          };
        });

  const now = new Date().toISOString();
  const rawReplay: MatchReplay = {
    id: generateReplayId(),
    roomId: room.id,
    title: params.title?.trim() || `${room.name} (${maxTurn} Turns)`,
    createdAt: now,
    savedByUid,
    savedByName,
    players,
    winnerName: winner?.name,
    totalTurns: maxTurn,
    rulesMode: gameState.settings.rulesMode ?? 'auto',
    turnCheckpoints,
    logEntries: boundedLog,
    actionHistory,
  };

  return enforceReplayPayloadBudget(rawReplay);
}

/** Sanitizes a replay title and date into a strictly safe download filename (`.md` or `.txt`). */
export function buildReplayFilename(replay: MatchReplay, format: 'md' | 'txt'): string {
  const slug =
    replay.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'commander-replay';
  const rawDate = (typeof replay.createdAt === 'string' ? replay.createdAt : '').slice(0, 10);
  const datePart = rawDate.replace(/[^a-z0-9-]/gi, '') || 'match';
  return `${slug}-${datePart}.${format}`;
}

function escapeMarkdownInline(value: string): string {
  return value.replace(/\r?\n+/g, ' ').trim();
}

function escapeMarkdownTableCell(value: string): string {
  return escapeMarkdownInline(value).replace(/\|/g, '\\|');
}

/** Exports a saved MatchReplay as a clean, readable plain-text play-by-play transcript. */
export function exportReplayAsText(replay: MatchReplay): string {
  const lines: string[] = [];
  lines.push(`=== BH-MTG COMMANDER MATCH REPLAY ===`);
  lines.push(`Title: ${escapeMarkdownInline(replay.title)}`);
  lines.push(`Date: ${escapeMarkdownInline(replay.createdAt)}`);
  lines.push(`Rules Mode: ${replay.rulesMode === 'full_manual' ? 'Full Manual Tabletop' : 'Auto Rules'}`);
  lines.push(`Total Turns: ${replay.totalTurns}`);
  if (replay.winnerName) {
    lines.push(`Winner: ${escapeMarkdownInline(replay.winnerName)}`);
  }
  lines.push('');
  lines.push('--- PLAYERS & STANDINGS ---');
  for (const p of replay.players) {
    const cmdText = p.commanders.length > 0 ? ` [${p.commanders.join(' & ')}]` : '';
    const outcome = p.isWinner
      ? 'WINNER'
      : p.eliminatedReason
        ? `Eliminated (${p.eliminatedReason})`
        : 'Active';
    lines.push(
      `- ${p.displayName}${p.isBot ? ' (Bot)' : ''}${cmdText} | Life: ${p.finalLife} | Poison: ${p.finalPoison} | Casts: ${p.cardsCastCount} | ${outcome}`,
    );
  }
  lines.push('');
  lines.push('--- PLAY-BY-PLAY GAME LOG ---');
  let currentTurn = -1;
  for (const entry of replay.logEntries) {
    if (entry.turn !== currentTurn) {
      currentTurn = entry.turn;
      lines.push('');
      lines.push(`[Turn ${currentTurn}]`);
    }
    const timeShort = entry.timestamp.includes('T')
      ? entry.timestamp.slice(11, 19)
      : entry.timestamp;
    const tag = entry.isManualOverride ? ' [ASSIST]' : '';
    lines.push(`  (${timeShort}) [${entry.step}]${tag} ${escapeMarkdownInline(entry.message)}`);
  }
  return lines.join('\n').trim() + '\n';
}

/** Exports a saved MatchReplay as a structured, sanitized GitHub-Flavored Markdown transcript. */
export function exportReplayAsMarkdown(replay: MatchReplay): string {
  const lines: string[] = [];
  lines.push(`# ${escapeMarkdownInline(replay.title)}`);
  lines.push('');
  lines.push(`- **Date:** ${escapeMarkdownInline(replay.createdAt)}`);
  lines.push(`- **Rules Mode:** ${replay.rulesMode === 'full_manual' ? 'Full Manual Tabletop' : 'Auto Rules'}`);
  lines.push(`- **Total Turns:** ${replay.totalTurns}`);
  lines.push(`- **Winner:** ${escapeMarkdownInline(replay.winnerName ?? 'Undecided')}`);
  lines.push('');
  lines.push('## Final Standings');
  lines.push('');
  lines.push('| Player | Commander(s) | Final Life | Poison | Spells Cast | Result |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | :--- |');
  for (const p of replay.players) {
    const playerLabel = escapeMarkdownTableCell(`${p.displayName}${p.isBot ? ' (Bot)' : ''}`);
    const cmds = escapeMarkdownTableCell(p.commanders.join(' & ') || p.deckName || '—');
    const result = escapeMarkdownTableCell(
      p.isWinner
        ? '**Winner**'
        : p.eliminatedReason
          ? `Eliminated (${p.eliminatedReason})`
          : 'Survived',
    );
    lines.push(
      `| ${playerLabel} | ${cmds} | ${p.finalLife} | ${p.finalPoison} | ${p.cardsCastCount} | ${result} |`,
    );
  }
  lines.push('');
  lines.push('## Turn-by-Turn Play Log');

  let currentTurn = -1;
  for (const entry of replay.logEntries) {
    if (entry.turn !== currentTurn) {
      currentTurn = entry.turn;
      lines.push('');
      lines.push(`### Turn ${currentTurn}`);
      lines.push('');
    }
    const badge = entry.isManualOverride ? ' *(Assist)*' : '';
    lines.push(`- **\`${entry.step}\`**${badge}: ${escapeMarkdownInline(entry.message)}`);
  }

  return lines.join('\n').trim() + '\n';
}

export const replayService = {
  MAX_LOCAL_REPLAYS,
  MAX_REPLAY_JSON_BYTES,
  captureTurnCheckpoint,
  summarizeActionForReplay,
  buildMatchReplayFromGame,
  enforceReplayPayloadBudget,
  buildReplayFilename,
  exportReplayAsText,
  exportReplayAsMarkdown,

  /** Save a budget-enforced MatchReplay to Firestore (`replays/{replayId}`) or bounded Local Dev storage (max 20). */
  async saveReplay(replay: MatchReplay): Promise<MatchReplay> {
    const bounded = enforceReplayPayloadBudget(replay);

    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) throw new Error('Firestore is not initialized.');
      await setDoc(doc(db, 'replays', bounded.id), stripUndefinedDeep(bounded));
      return bounded;
    }

    const existing = readLocalReplays().filter((r) => r.id !== bounded.id);
    writeLocalReplays([bounded, ...existing]);
    return bounded;
  },

  /** List saved replays newest-first. */
  async listReplays(): Promise<MatchReplay[]> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return [];
      const snap = await getDocs(collection(db, 'replays'));
      return snap.docs
        .map((d) => sanitizeStoredReplay(d.data()))
        .filter((r): r is MatchReplay => r !== null)
        .sort((a, b) => safeIsoCompareDesc(a.createdAt, b.createdAt));
    }

    return readLocalReplays().sort((a, b) => safeIsoCompareDesc(a.createdAt, b.createdAt));
  },

  /** Fetch a single saved replay by ID. */
  async getReplay(replayId: string): Promise<MatchReplay | null> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return null;
      const snap = await getDoc(doc(db, 'replays', replayId));
      return snap.exists() ? sanitizeStoredReplay(snap.data()) : null;
    }

    return readLocalReplays().find((r) => r.id === replayId) ?? null;
  },

  /** Delete a saved replay by ID. */
  async deleteReplay(replayId: string): Promise<void> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return;
      await deleteDoc(doc(db, 'replays', replayId));
      return;
    }

    const remaining = readLocalReplays().filter((r) => r.id !== replayId);
    writeLocalReplays(remaining);
  },
};
