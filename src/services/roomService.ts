import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  BotDifficulty,
  Deck,
  GameAction,
  GameRoom,
  GameSettings,
  GameState,
  PlayerPrivateView,
  QuickTablePingId,
  RoomActionIntent,
  RoomSeat,
  RoomSpectator,
  RoomTablePing,
  TableArrow,
  TableArrowAnchor,
  UserProfile,
} from '@/types';
import { DEFAULT_GAME_SETTINGS, redactGameStateForPublic } from '@/engine';
import { SAMPLE_DECKS } from '@/data';
import { sanitizeImportText } from './archidektService';
import { getFirebaseDb, isFirebaseConfigured, stripUndefinedDeep } from './firebaseClient';
import { localStore } from './localStore';

const LOCAL_ROOMS_KEY = 'bh-mtg:rooms';
const LOCAL_PRIVATE_VIEWS_PREFIX = 'bh-mtg:privateViews:';
const LOCAL_SEAT_DECKS_PREFIX = 'bh-mtg:seatDecks:';
const LOCAL_ACTIONS_PREFIX = 'bh-mtg:roomActions:';
const ROOM_CHANNEL_NAME = 'bh-mtg-rooms';

const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const MAX_ACTIVE_TABLE_ARROWS = 12;
export const DEFAULT_TABLE_ARROW_TTL_MS = 12_000;

/** Distinct high-contrast player seat palette for Cockatrice-style pointing arrows. */
export const SEAT_ARROW_COLORS = [
  '#38bdf8', // Sky
  '#fbbf24', // Amber
  '#34d399', // Emerald
  '#fb7185', // Rose
  '#a78bfa', // Violet
  '#fb923c', // Orange
] as const;

export function getSeatArrowColor(seatIndex: number): string {
  const safe = Number.isFinite(seatIndex) ? Math.abs(Math.trunc(seatIndex)) : 0;
  return SEAT_ARROW_COLORS[safe % SEAT_ARROW_COLORS.length];
}

function sanitizeArrowAnchor(raw: unknown): TableArrowAnchor | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as { kind?: unknown; id?: unknown };
  if (rec.kind !== 'card' && rec.kind !== 'player' && rec.kind !== 'stack') return null;
  if (typeof rec.id !== 'string') return null;
  const id = sanitizeImportText(rec.id, 120);
  if (!id) return null;
  return { kind: rec.kind, id };
}

/** Drop expired non-pinned arrows and enforce the strict 12-arrow cap. */
export function pruneTableArrows(arrows: TableArrow[] | undefined, now = Date.now()): TableArrow[] {
  if (!Array.isArray(arrows) || arrows.length === 0) return [];
  const active = arrows.filter(
    (a) =>
      Boolean(a && a.id && a.from?.id && a.to?.id) &&
      (Boolean(a.pinned) || typeof a.expiresAt !== 'number' || a.expiresAt > now)
  );
  return active.slice(-MAX_ACTIVE_TABLE_ARROWS);
}

/** Pure, sanitized mutation helper applying a `TABLE_ARROW` op onto an existing arrow list. */
export function applyTableArrowMutation(
  existing: TableArrow[] | undefined,
  action: Extract<GameAction, { type: 'TABLE_ARROW' }>,
  authorName: string,
  seatIndex: number,
  now = Date.now()
): TableArrow[] {
  const current = pruneTableArrows(existing, now);
  if (!action || typeof action !== 'object') return current;

  if (action.op === 'clear') {
    return [];
  }

  if (action.op === 'remove') {
    const removeId = typeof action.arrowId === 'string' ? action.arrowId.trim() : '';
    if (!removeId) return current;
    return current.filter((a) => a.id !== removeId);
  }

  if (action.op === 'add' && action.arrow && typeof action.arrow === 'object') {
    const from = sanitizeArrowAnchor(action.arrow.from);
    const to = sanitizeArrowAnchor(action.arrow.to);
    if (!from || !to) return current;
    if (from.kind === to.kind && from.id === to.id) return current;

    const rawPlayerId = typeof action.playerId === 'string' ? action.playerId : '';
    const rawAuthorName = typeof authorName === 'string' ? authorName : '';
    const rawId = typeof action.arrow.id === 'string' ? action.arrow.id : '';
    const rawLabel = typeof action.arrow.label === 'string' ? action.arrow.label : '';

    const authorPlayerId = sanitizeImportText(rawPlayerId, 80) || 'player';
    let arrowId = sanitizeImportText(rawId, 80) || generateId('arr');
    // Never allow a client-supplied arrow ID to collide with and overwrite another author's arrow
    if (current.some((a) => a.id === arrowId && a.authorPlayerId !== authorPlayerId)) {
      arrowId = generateId('arr');
    }

    const label = rawLabel ? sanitizeImportText(rawLabel, 48) : undefined;
    const pinned = Boolean(action.arrow.pinned);
    const arrow: TableArrow = {
      id: arrowId,
      authorPlayerId,
      authorName: sanitizeImportText(rawAuthorName, 40) || 'Player',
      // Always pin color strictly to the author's seat palette (ignore untrusted client color)
      color: getSeatArrowColor(seatIndex),
      from,
      to,
      label: label || undefined,
      pinned,
      createdAt: now,
      expiresAt: pinned ? null : now + DEFAULT_TABLE_ARROW_TTL_MS,
    };

    // Deduplicate identical from->to (or same-author matching ID) cleanly without touching other authors' arrows
    const deduped = current.filter(
      (a) =>
        !(a.id === arrow.id && a.authorPlayerId === arrow.authorPlayerId) &&
        !(
          a.authorPlayerId === arrow.authorPlayerId &&
          a.from.kind === arrow.from.kind &&
          a.from.id === arrow.from.id &&
          a.to.kind === arrow.to.kind &&
          a.to.id === arrow.to.id
        )
    );
    return [...deduped, arrow].slice(-MAX_ACTIVE_TABLE_ARROWS);
  }

  return current;
}

type LocalSyncMessage =
  | { kind: 'room'; roomId: string }
  | { kind: 'privateView'; roomId: string; playerId: string }
  | { kind: 'actions'; roomId: string };

const roomSubscribers = new Map<string, Set<(room: GameRoom | null) => void>>();
const privateViewSubscribers = new Map<string, Set<(view: PlayerPrivateView | null) => void>>();
const actionsSubscribers = new Map<string, Set<(intents: RoomActionIntent[]) => void>>();
const arrowWriteQueueByRoom = new Map<string, Promise<unknown>>();

function enqueueRoomArrowWrite<T>(roomId: string, task: () => Promise<T>): Promise<T> {
  const prev = arrowWriteQueueByRoom.get(roomId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanup = next.catch(() => undefined).finally(() => {
    if (arrowWriteQueueByRoom.get(roomId) === cleanup) {
      arrowWriteQueueByRoom.delete(roomId);
    }
  });
  arrowWriteQueueByRoom.set(roomId, cleanup);
  return next;
}

let broadcastChannel: BroadcastChannel | null = null;
let storageListenerAttached = false;

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function generateJoinCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    const idx = Math.floor(Math.random() * JOIN_CODE_ALPHABET.length);
    code += JOIN_CODE_ALPHABET[idx];
  }
  return code;
}

function readLocalRooms(): Record<string, GameRoom> {
  try {
    const raw = localStore.getItem(LOCAL_ROOMS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, GameRoom>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalRooms(map: Record<string, GameRoom>): void {
  localStore.setItem(LOCAL_ROOMS_KEY, JSON.stringify(map));
}

function readLocalPrivateViews(roomId: string): Record<string, PlayerPrivateView> {
  try {
    const raw = localStore.getItem(`${LOCAL_PRIVATE_VIEWS_PREFIX}${roomId}`);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, PlayerPrivateView>;
  } catch {
    return {};
  }
}

function writeLocalPrivateViews(
  roomId: string,
  views: Record<string, PlayerPrivateView>
): void {
  localStore.setItem(`${LOCAL_PRIVATE_VIEWS_PREFIX}${roomId}`, JSON.stringify(views));
}

function readLocalSeatDecks(roomId: string): Record<string, Deck> {
  try {
    const raw = localStore.getItem(`${LOCAL_SEAT_DECKS_PREFIX}${roomId}`);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, Deck>;
  } catch {
    return {};
  }
}

function writeLocalSeatDecks(roomId: string, seatDecks: Record<string, Deck>): void {
  localStore.setItem(`${LOCAL_SEAT_DECKS_PREFIX}${roomId}`, JSON.stringify(seatDecks));
}

async function saveSeatDeckSnapshot(roomId: string, playerId: string, deck: Deck): Promise<void> {
  if (isFirebaseConfigured()) {
    const db = getFirebaseDb();
    if (!db) throw new Error('Firestore is not initialized.');
    await setDoc(doc(db, 'rooms', roomId, 'seatDecks', playerId), stripUndefinedDeep(deck));
    return;
  }
  const map = readLocalSeatDecks(roomId);
  map[playerId] = deck;
  writeLocalSeatDecks(roomId, map);
}

function readLocalRoomActions(roomId: string): RoomActionIntent[] {
  try {
    const raw = localStore.getItem(`${LOCAL_ACTIONS_PREFIX}${roomId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RoomActionIntent[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalRoomActions(roomId: string, intents: RoomActionIntent[]): void {
  localStore.setItem(`${LOCAL_ACTIONS_PREFIX}${roomId}`, JSON.stringify(intents));
}

function notifyLocalSubscribers(msg: LocalSyncMessage): void {
  if (msg.kind === 'room') {
    const subs = roomSubscribers.get(msg.roomId);
    if (subs && subs.size > 0) {
      const room = readLocalRooms()[msg.roomId] ?? null;
      for (const cb of subs) cb(room);
    }
  } else if (msg.kind === 'privateView') {
    const key = `${msg.roomId}::${msg.playerId}`;
    const subs = privateViewSubscribers.get(key);
    if (subs && subs.size > 0) {
      const view = readLocalPrivateViews(msg.roomId)[msg.playerId] ?? null;
      for (const cb of subs) cb(view);
    }
  } else if (msg.kind === 'actions') {
    const subs = actionsSubscribers.get(msg.roomId);
    if (subs && subs.size > 0) {
      const intents = readLocalRoomActions(msg.roomId);
      for (const cb of subs) cb(intents);
    }
  }
}

function ensureLocalSyncBridge(): void {
  if (!broadcastChannel && typeof BroadcastChannel !== 'undefined') {
    try {
      broadcastChannel = new BroadcastChannel(ROOM_CHANNEL_NAME);
      broadcastChannel.onmessage = (event: MessageEvent<LocalSyncMessage>) => {
        if (event.data && typeof event.data === 'object') {
          notifyLocalSubscribers(event.data);
        }
      };
    } catch {
      broadcastChannel = null;
    }
  }

  if (!storageListenerAttached && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    storageListenerAttached = true;
    window.addEventListener('storage', (event: StorageEvent) => {
      if (!event.key) return;
      if (event.key === LOCAL_ROOMS_KEY) {
        for (const roomId of roomSubscribers.keys()) {
          notifyLocalSubscribers({ kind: 'room', roomId });
        }
      } else if (event.key.startsWith(LOCAL_PRIVATE_VIEWS_PREFIX)) {
        const roomId = event.key.slice(LOCAL_PRIVATE_VIEWS_PREFIX.length);
        for (const key of privateViewSubscribers.keys()) {
          if (key.startsWith(`${roomId}::`)) {
            const playerId = key.slice(roomId.length + 2);
            notifyLocalSubscribers({ kind: 'privateView', roomId, playerId });
          }
        }
      } else if (event.key.startsWith(LOCAL_ACTIONS_PREFIX)) {
        const roomId = event.key.slice(LOCAL_ACTIONS_PREFIX.length);
        notifyLocalSubscribers({ kind: 'actions', roomId });
      }
    });
  }
}

function broadcastLocalUpdate(msg: LocalSyncMessage): void {
  ensureLocalSyncBridge();
  notifyLocalSubscribers(msg);
  try {
    broadcastChannel?.postMessage(msg);
  } catch {
    // Ignore channel closed errors
  }
}

async function getRoomInternal(roomId: string): Promise<GameRoom | null> {
  if (isFirebaseConfigured()) {
    const db = getFirebaseDb();
    if (!db) return null;
    const snap = await getDoc(doc(db, 'rooms', roomId));
    return snap.exists() ? (snap.data() as GameRoom) : null;
  }
  return readLocalRooms()[roomId] ?? null;
}

async function persistRoomInternal(room: GameRoom): Promise<void> {
  if (isFirebaseConfigured()) {
    const db = getFirebaseDb();
    if (!db) throw new Error('Firestore is not initialized.');
    await setDoc(doc(db, 'rooms', room.id), stripUndefinedDeep(room));
    return;
  }
  const map = readLocalRooms();
  map[room.id] = room;
  writeLocalRooms(map);
  broadcastLocalUpdate({ kind: 'room', roomId: room.id });
}

function extractHumanSeatUids(seats: RoomSeat[]): string[] {
  const seen = new Set<string>();
  const uids: string[] = [];
  for (const s of seats) {
    if (!s.isBot && s.uid && !seen.has(s.uid)) {
      seen.add(s.uid);
      uids.push(s.uid);
    }
  }
  return uids;
}

/**
 * Update ONLY `seats` (and `seatUids` / optional spectator removal during lobby) + `updatedAt`
 * in Firestore so non-host players stay strictly within the locked-down `firestore.rules` allowlist.
 */
async function updateRoomSeatsInternal(
  room: GameRoom,
  seats: RoomSeat[],
  updatedAt: string,
  options?: { updateSeatUids?: boolean; spectators?: RoomSpectator[] }
): Promise<GameRoom> {
  const nextSeatUids = options?.updateSeatUids ? extractHumanSeatUids(seats) : room.seatUids;
  const updated: GameRoom = {
    ...room,
    seats,
    ...(options?.updateSeatUids ? { seatUids: nextSeatUids } : {}),
    ...(options?.spectators !== undefined ? { spectators: options.spectators } : {}),
    updatedAt,
  };
  if (isFirebaseConfigured()) {
    const db = getFirebaseDb();
    if (!db) throw new Error('Firestore is not initialized.');
    const patch: Record<string, unknown> = { seats, updatedAt };
    if (options?.updateSeatUids) {
      patch.seatUids = nextSeatUids;
    }
    if (options?.spectators !== undefined) {
      patch.spectators = options.spectators;
    }
    await updateDoc(doc(db, 'rooms', room.id), stripUndefinedDeep(patch));
    return updated;
  }
  const map = readLocalRooms();
  map[room.id] = updated;
  writeLocalRooms(map);
  broadcastLocalUpdate({ kind: 'room', roomId: room.id });
  return updated;
}

/**
 * Update a single strictly-allowlisted non-host room field (`spectators`,
 * `allowSpectatorHandView`, or `recentPings`) alongside `updatedAt`.
 */
async function updateRoomSafeFieldInternal<
  K extends 'spectators' | 'allowSpectatorHandView' | 'recentPings',
>(
  room: GameRoom,
  field: K,
  value: GameRoom[K],
  updatedAt: string
): Promise<GameRoom> {
  const updated: GameRoom = { ...room, [field]: value, updatedAt };
  if (isFirebaseConfigured()) {
    const db = getFirebaseDb();
    if (!db) throw new Error('Firestore is not initialized.');
    await updateDoc(
      doc(db, 'rooms', room.id),
      stripUndefinedDeep({ [field]: value, updatedAt })
    );
    return updated;
  }
  const map = readLocalRooms();
  map[room.id] = updated;
  writeLocalRooms(map);
  broadcastLocalUpdate({ kind: 'room', roomId: room.id });
  return updated;
}

function reindexSeats(seats: RoomSeat[]): RoomSeat[] {
  return seats.map((seat, idx) => ({ ...seat, seatIndex: idx }));
}

function extractDeckSeatSummary(deck: Deck): {
  deckId: string;
  deckName: string;
  commanderNames: string[];
  commanderImageUrl?: string;
} {
  const firstCmd = deck.commanders[0]?.card;
  return {
    deckId: deck.id,
    deckName: deck.name,
    commanderNames: deck.commanders.map((c) => c.cardName),
    commanderImageUrl:
      deck.coverImageUrl ?? firstCmd?.imageUris?.artCrop ?? firstCmd?.imageUris?.normal,
  };
}

export const roomService = {
  /** Create a new Commander multiplayer or Solo Goldfish room. */
  async createRoom(params: {
    host: UserProfile;
    name: string;
    maxPlayers: number;
    settings?: Partial<GameSettings>;
    isSoloGoldfish?: boolean;
  }): Promise<GameRoom> {
    const now = new Date().toISOString();
    const isSolo = Boolean(params.isSoloGoldfish);
    const maxPlayers = isSolo ? 1 : Math.min(6, Math.max(2, Math.floor(params.maxPlayers || 4)));

    const settings: GameSettings = {
      ...DEFAULT_GAME_SETTINGS,
      ...(params.settings ?? {}),
      format: 'commander',
    };

    const hostSeat: RoomSeat = {
      seatIndex: 0,
      playerId: params.host.uid,
      uid: params.host.uid,
      displayName: params.host.displayName,
      photoURL: params.host.photoURL,
      isBot: false,
      ready: false,
      connected: true,
    };

    const room: GameRoom = {
      id: generateId('room'),
      code: generateJoinCode(),
      name: sanitizeImportText(params.name, 80) || `${params.host.displayName}'s Commander Pod`,
      hostUid: params.host.uid,
      hostName: params.host.displayName,
      status: 'lobby',
      maxPlayers,
      isSoloGoldfish: isSolo || undefined,
      settings,
      seats: [hostSeat],
      seatUids: [params.host.uid],
      publicState: null,
      actionSequence: 0,
      createdAt: now,
      updatedAt: now,
    };

    await persistRoomInternal(room);
    return room;
  },

  /** Join an existing lobby room using its 6-character join code. */
  async joinRoomByCode(code: string, user: UserProfile): Promise<GameRoom> {
    const normalizedCode = code.trim().toUpperCase();
    if (!normalizedCode) {
      throw new Error('Please enter a room join code.');
    }

    let targetRoom: GameRoom | null = null;
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) throw new Error('Firestore is not initialized.');
      const q = query(collection(db, 'rooms'), where('code', '==', normalizedCode));
      const snap = await getDocs(q);
      const matches = snap.docs
        .map((d) => d.data() as GameRoom)
        .filter((r) => r.status !== 'finished');
      targetRoom = matches[0] ?? null;
    } else {
      const rooms = Object.values(readLocalRooms());
      targetRoom =
        rooms.find((r) => r.code.toUpperCase() === normalizedCode && r.status !== 'finished') ??
        null;
    }

    if (!targetRoom) {
      throw new Error(`No active room found with code "${normalizedCode}".`);
    }

    const existingSeatIdx = targetRoom.seats.findIndex(
      (s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid)
    );
    const now = new Date().toISOString();

    if (existingSeatIdx >= 0) {
      const updatedSeats = targetRoom.seats.map((s, idx) =>
        idx === existingSeatIdx ? { ...s, connected: true, leftAt: undefined } : s
      );
      return updateRoomSeatsInternal(targetRoom, updatedSeats, now);
    }

    if (targetRoom.status !== 'lobby') {
      throw new Error('This Commander game has already started.');
    }

    if (targetRoom.seats.length >= targetRoom.maxPlayers) {
      throw new Error('This Commander room is full.');
    }

    const newSeat: RoomSeat = {
      seatIndex: targetRoom.seats.length,
      playerId: user.uid,
      uid: user.uid,
      displayName: user.displayName,
      photoURL: user.photoURL,
      isBot: false,
      ready: false,
      connected: true,
    };

    const hadSpectatorEntry = (targetRoom.spectators ?? []).some((s) => s.uid === user.uid);
    const cleanedSpectators = hadSpectatorEntry
      ? (targetRoom.spectators ?? []).filter((s) => s.uid !== user.uid)
      : undefined;

    return updateRoomSeatsInternal(targetRoom, [...targetRoom.seats, newSeat], now, {
      updateSeatUids: true,
      ...(cleanedSpectators !== undefined ? { spectators: cleanedSpectators } : {}),
    });
  },

  /** Join an active room (lobby or in-progress) as a read-only whitelisted spectator. */
  async joinRoomAsSpectator(roomId: string, user: UserProfile): Promise<GameRoom> {
    const room = await getRoomInternal(roomId);
    if (!room) {
      throw new Error('Room not found.');
    }
    if (room.status === 'finished') {
      throw new Error('This Commander match has already finished.');
    }
    if (room.seats.some((s) => !s.isBot && (s.uid === user.uid || s.playerId === user.uid))) {
      throw new Error('You are already seated in this Commander room.');
    }

    const now = new Date().toISOString();
    const existing = (room.spectators ?? []).filter((s) => s.uid !== user.uid);
    if (existing.length >= 24) {
      throw new Error('This room already has the maximum of 24 spectators.');
    }
    const entry: RoomSpectator = {
      uid: user.uid,
      displayName: sanitizeImportText(user.displayName, 60) || 'Spectator',
      joinedAt: now,
    };
    const nextSpectators = [...existing, entry];
    return updateRoomSafeFieldInternal(room, 'spectators', nextSpectators, now);
  },

  /** Remove the given user from a room's spectator roster without altering game seats or closing the room. */
  async leaveRoomAsSpectator(roomId: string, uid: string): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) return;
    const prev = room.spectators ?? [];
    if (!prev.some((s) => s.uid === uid)) return;
    const nextSpectators = prev.filter((s) => s.uid !== uid);
    await updateRoomSafeFieldInternal(room, 'spectators', nextSpectators, new Date().toISOString());
  },

  /** Per-player opt-in toggle controlling whether whitelisted spectators may see that player's hand (default false). */
  async setSpectatorHandVisibility(
    roomId: string,
    playerId: string,
    allow: boolean
  ): Promise<GameRoom> {
    const room = await getRoomInternal(roomId);
    if (!room) {
      throw new Error('Room not found.');
    }
    const now = new Date().toISOString();
    const nextMap: Record<string, boolean> = {
      ...(room.allowSpectatorHandView ?? {}),
      [playerId]: Boolean(allow),
    };
    const updated: GameRoom = {
      ...room,
      allowSpectatorHandView: nextMap,
      updatedAt: now,
    };
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) throw new Error('Firestore is not initialized.');
      // Dot-notation field-path update prevents concurrent toggles by two seats from clobbering each other
      await updateDoc(doc(db, 'rooms', room.id), {
        [`allowSpectatorHandView.${playerId}`]: Boolean(allow),
        updatedAt: now,
      });
      return updated;
    }
    const map = readLocalRooms();
    map[room.id] = updated;
    writeLocalRooms(map);
    broadcastLocalUpdate({ kind: 'room', roomId: room.id });
    return updated;
  },

  /** Send a lightweight MTG Arena-style quick table ping synced across room participants. */
  async sendTablePing(
    roomId: string,
    sender: { uid: string; playerId: string; displayName: string },
    pingId: QuickTablePingId,
    message: string
  ): Promise<RoomTablePing> {
    const room = await getRoomInternal(roomId);
    if (!room) {
      throw new Error('Room not found.');
    }
    const isSeated = room.seats.some(
      (s) => !s.isBot && (s.uid === sender.uid || s.playerId === sender.playerId)
    );
    if (!isSeated) {
      throw new Error('Only seated players may send table pings.');
    }
    const now = new Date().toISOString();
    const ping: RoomTablePing = {
      id: generateId('ping'),
      senderUid: sender.uid,
      senderPlayerId: sender.playerId,
      senderName: sanitizeImportText(sender.displayName, 60) || 'Player',
      pingId,
      message: sanitizeImportText(message, 80) || 'Ping!',
      createdAt: now,
    };
    const prevPings = room.recentPings ?? [];
    const nextPings = prevPings.length >= 12 ? [...prevPings.slice(1), ping] : [...prevPings, ping];
    await updateRoomSafeFieldInternal(room, 'recentPings', nextPings, now);
    return ping;
  },

  /** List active (lobby and in-progress) rooms, newest updated first. */
  async listActiveRooms(): Promise<GameRoom[]> {
    let rooms: GameRoom[] = [];
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return [];
      const snap = await getDocs(collection(db, 'rooms'));
      rooms = snap.docs.map((d) => d.data() as GameRoom);
    } else {
      rooms = Object.values(readLocalRooms());
    }

    return rooms
      .filter((r) => r.status !== 'finished')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  /** Subscribe to live updates for a single room document. */
  subscribeRoom(roomId: string, onRoom: (room: GameRoom | null) => void): () => void {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) {
        onRoom(null);
        return () => undefined;
      }
      return onSnapshot(doc(db, 'rooms', roomId), (snap) => {
        onRoom(snap.exists() ? (snap.data() as GameRoom) : null);
      });
    }

    ensureLocalSyncBridge();
    let set = roomSubscribers.get(roomId);
    if (!set) {
      set = new Set();
      roomSubscribers.set(roomId, set);
    }
    set.add(onRoom);
    onRoom(readLocalRooms()[roomId] ?? null);

    return () => {
      set?.delete(onRoom);
      if (set && set.size === 0) roomSubscribers.delete(roomId);
    };
  },

  /** Subscribe to a player's hidden information slice (`rooms/{roomId}/privateViews/{playerId}`). */
  subscribePrivateView(
    roomId: string,
    playerId: string,
    onView: (view: PlayerPrivateView | null) => void
  ): () => void {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) {
        onView(null);
        return () => undefined;
      }
      return onSnapshot(
        doc(db, 'rooms', roomId, 'privateViews', playerId),
        (snap) => {
          onView(snap.exists() ? (snap.data() as PlayerPrivateView) : null);
        },
        () => {
          // Permission revoked (e.g. player disabled allowSpectatorHandView) -> clear view cleanly
          onView(null);
        }
      );
    }

    ensureLocalSyncBridge();
    const key = `${roomId}::${playerId}`;
    let set = privateViewSubscribers.get(key);
    if (!set) {
      set = new Set();
      privateViewSubscribers.set(key, set);
    }
    set.add(onView);
    onView(readLocalPrivateViews(roomId)[playerId] ?? null);

    return () => {
      set?.delete(onView);
      if (set && set.size === 0) privateViewSubscribers.delete(key);
    };
  },

  /** Subscribe to player action intents (`rooms/{roomId}/actions`) for host-authoritative execution. */
  subscribeRoomActions(
    roomId: string,
    onIntents: (intents: RoomActionIntent[]) => void
  ): () => void {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) {
        onIntents([]);
        return () => undefined;
      }
      return onSnapshot(collection(db, 'rooms', roomId, 'actions'), (snap) => {
        const intents = snap.docs
          .map((d) => d.data() as RoomActionIntent)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        onIntents(intents);
      });
    }

    ensureLocalSyncBridge();
    let set = actionsSubscribers.get(roomId);
    if (!set) {
      set = new Set();
      actionsSubscribers.set(roomId, set);
    }
    set.add(onIntents);
    onIntents(readLocalRoomActions(roomId));

    return () => {
      set?.delete(onIntents);
      if (set && set.size === 0) actionsSubscribers.delete(roomId);
    };
  },

  /** Assign a selected Commander deck to a player's seat (and store a host-readable seat snapshot for Private decks). */
  async updateSeatDeck(roomId: string, playerId: string, deck: Deck): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) throw new Error('Room not found.');

    const summary = extractDeckSeatSummary(deck);
    const nextSeats = room.seats.map((seat) =>
      seat.playerId === playerId ? { ...seat, ...summary } : seat
    );
    await saveSeatDeckSnapshot(roomId, playerId, deck);
    await updateRoomSeatsInternal(room, nextSeats, new Date().toISOString());
  },

  /** Retrieve the deck snapshot submitted for a seated player (readable only by that player or the room host). */
  async getSeatDeck(roomId: string, playerId: string): Promise<Deck | null> {
    if (!roomId || !playerId) return null;
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return null;
      try {
        const snap = await getDoc(doc(db, 'rooms', roomId, 'seatDecks', playerId));
        return snap.exists() ? (snap.data() as Deck) : null;
      } catch {
        return null;
      }
    }
    return readLocalSeatDecks(roomId)[playerId] ?? null;
  },

  /** Toggle a seat's ready state in the lobby. */
  async toggleSeatReady(roomId: string, playerId: string, ready: boolean): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) throw new Error('Room not found.');

    const nextSeats = room.seats.map((seat) =>
      seat.playerId === playerId ? { ...seat, ready } : seat
    );
    await updateRoomSeatsInternal(room, nextSeats, new Date().toISOString());
  },

  /** Add a local AI bot seat to an open lobby slot. */
  async addBotToRoom(
    roomId: string,
    botName?: string,
    deck?: Deck,
    botDifficulty: BotDifficulty = 'standard'
  ): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) throw new Error('Room not found.');
    if (room.seats.length >= room.maxPlayers) {
      throw new Error('Room is already at maximum player capacity.');
    }

    const botIndex = room.seats.filter((s) => s.isBot).length + 1;
    const chosenDeck = deck ?? SAMPLE_DECKS[(room.seats.length) % SAMPLE_DECKS.length];
    const summary = chosenDeck ? extractDeckSeatSummary(chosenDeck) : {};
    const botId = generateId('bot');

    const botSeat: RoomSeat = {
      seatIndex: room.seats.length,
      playerId: botId,
      uid: botId,
      displayName: sanitizeImportText(botName ?? `AI Bot ${botIndex}`, 50) || `AI Bot ${botIndex}`,
      isBot: true,
      botDifficulty,
      ready: true,
      connected: true,
      ...summary,
    };

    const updated: GameRoom = {
      ...room,
      seats: [...room.seats, botSeat],
      updatedAt: new Date().toISOString(),
    };
    if (chosenDeck) {
      await saveSeatDeckSnapshot(roomId, botId, chosenDeck);
    }
    await persistRoomInternal(updated);
  },

  /** Remove a player or bot seat from a lobby room. */
  async removeSeatFromRoom(roomId: string, playerId: string): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) return;

    const remaining = reindexSeats(room.seats.filter((s) => s.playerId !== playerId));
    const updated: GameRoom = {
      ...room,
      seats: remaining,
      seatUids: extractHumanSeatUids(remaining),
      updatedAt: new Date().toISOString(),
    };
    await persistRoomInternal(updated);
  },

  /** Update configurable Commander pod settings in the lobby. */
  async updateRoomSettings(roomId: string, settings: Partial<GameSettings>): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) throw new Error('Room not found.');

    const updated: GameRoom = {
      ...room,
      settings: {
        ...room.settings,
        ...settings,
        format: 'commander',
      },
      updatedAt: new Date().toISOString(),
    };
    await persistRoomInternal(updated);
  },

  /** Transition a lobby room to active gameplay and publish initial redacted state + private views. */
  async startRoomGame(roomId: string, hostFullState: GameState): Promise<void> {
    await this.publishHostGameState(roomId, hostFullState);
  },

  /**
   * Host-authoritative state publisher:
   * 1. Redacts all hands, libraries, undo snapshots, and private choices via `redactGameStateForPublic`.
   * 2. Writes `publicState` to `rooms/{roomId}`.
   * 3. Writes each player's `PlayerPrivateView` to `rooms/{roomId}/privateViews/{playerId}`.
   */
  async publishHostGameState(roomId: string, fullState: GameState): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) throw new Error('Room not found.');

    const { publicState, privateViews } = redactGameStateForPublic({
      ...fullState,
      roomId,
    });
    const now = new Date().toISOString();
    const nextStatus = fullState.status === 'finished' ? 'finished' : 'playing';
    const nextSeatUids = extractHumanSeatUids(room.seats);

    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) throw new Error('Firestore is not initialized.');

      // Partial updateDoc avoids clobbering concurrent tableArrows, allowSpectatorHandView, spectators, or recentPings updates
      await updateDoc(
        doc(db, 'rooms', roomId),
        stripUndefinedDeep({
          status: nextStatus,
          seatUids: nextSeatUids,
          publicState,
          actionSequence: fullState.actionSequence,
          updatedAt: now,
        })
      );

      await Promise.all(
        Object.entries(privateViews).map(([playerId, view]) =>
          setDoc(
            doc(db, 'rooms', roomId, 'privateViews', playerId),
            stripUndefinedDeep({ ...view, roomId, updatedAt: now })
          )
        )
      );
      return;
    }

    // Re-read fresh local room right before committing so we never overwrite concurrent fields
    const rooms = readLocalRooms();
    const latestRoom = rooms[roomId] ?? room;
    const updatedRoom: GameRoom = {
      ...latestRoom,
      status: nextStatus,
      seatUids: nextSeatUids,
      publicState,
      tableArrows: pruneTableArrows(latestRoom.tableArrows),
      actionSequence: fullState.actionSequence,
      updatedAt: now,
    };
    rooms[roomId] = updatedRoom;
    writeLocalRooms(rooms);

    const existingViews = readLocalPrivateViews(roomId);
    for (const [playerId, view] of Object.entries(privateViews)) {
      existingViews[playerId] = { ...view, roomId, updatedAt: now };
    }
    writeLocalPrivateViews(roomId, existingViews);

    broadcastLocalUpdate({ kind: 'room', roomId });
    for (const playerId of Object.keys(privateViews)) {
      broadcastLocalUpdate({ kind: 'privateView', roomId, playerId });
    }
  },

  /** Submit a typed `GameAction` intent from a non-host player for the host engine to execute. */
  async submitPlayerAction(
    roomId: string,
    senderUid: string,
    playerId: string,
    action: GameAction
  ): Promise<void> {
    const intent: RoomActionIntent = {
      id: generateId('act'),
      roomId,
      senderUid,
      playerId,
      action,
      createdAt: new Date().toISOString(),
      processed: false,
    };

    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) throw new Error('Firestore is not initialized.');
      await setDoc(
        doc(db, 'rooms', roomId, 'actions', intent.id),
        stripUndefinedDeep(intent)
      );
      return;
    }

    const intents = readLocalRoomActions(roomId);
    intents.push(intent);
    // Keep bounded history in localStorage
    const bounded = intents.slice(-200);
    writeLocalRoomActions(roomId, bounded);
    broadcastLocalUpdate({ kind: 'actions', roomId });
  },

  /** Mark a player's submitted action intent as processed (with optional error message). */
  async markActionProcessed(roomId: string, actionId: string, error?: string): Promise<void> {
    if (isFirebaseConfigured()) {
      const db = getFirebaseDb();
      if (!db) return;
      await updateDoc(
        doc(db, 'rooms', roomId, 'actions', actionId),
        stripUndefinedDeep({
          processed: true,
          error,
        })
      );
      return;
    }

    const intents = readLocalRoomActions(roomId);
    const updated = intents.map((intent) =>
      intent.id === actionId
        ? { ...intent, processed: true, error }
        : intent
    );
    writeLocalRoomActions(roomId, updated);
    broadcastLocalUpdate({ kind: 'actions', roomId });
  },

  /**
   * Host-side update of ephemeral Cockatrice-style table arrows on `rooms/{roomId}`.
   * Enforces strict seat verification, serialization, sanitization, TTL pruning, and the max-12 active arrows cap
   * without touching `firestore.rules`.
   */
  async applyHostTableArrowAction(
    roomId: string,
    action: Extract<GameAction, { type: 'TABLE_ARROW' }>
  ): Promise<TableArrow[]> {
    return enqueueRoomArrowWrite(roomId, async () => {
      const room = await getRoomInternal(roomId);
      if (!room) return [];

      // Reject unseated or bot-spoofed authors strictly — never fall back to 'Player' / seatIndex 0!
      if (!action || typeof action.playerId !== 'string') {
        return pruneTableArrows(room.tableArrows);
      }
      const seat = room.seats.find((s) => s.playerId === action.playerId && !s.isBot);
      if (!seat) {
        return pruneTableArrows(room.tableArrows);
      }

      const nextArrows = applyTableArrowMutation(
        room.tableArrows,
        action,
        seat.displayName,
        seat.seatIndex
      );
      const nowIso = new Date().toISOString();

      if (isFirebaseConfigured()) {
        const db = getFirebaseDb();
        if (!db) return nextArrows;
        await updateDoc(
          doc(db, 'rooms', roomId),
          stripUndefinedDeep({ tableArrows: nextArrows, updatedAt: nowIso })
        );
        return nextArrows;
      }

      const rooms = readLocalRooms();
      const latest = rooms[roomId];
      if (!latest) return nextArrows;
      rooms[roomId] = { ...latest, tableArrows: nextArrows, updatedAt: nowIso };
      writeLocalRooms(rooms);
      broadcastLocalUpdate({ kind: 'room', roomId });
      return nextArrows;
    });
  },

  /**
   * Sync a table arrow operation (`add` / `remove` / `clear`) for both hosts and non-hosts.
   * - Host (or Local Dev Mode): updates `rooms/{roomId}.tableArrows` directly.
   * - Non-host in Firebase Mode: writes a sanitized `TABLE_ARROW` intent to `rooms/{roomId}/actions/{actionId}`
   *   so existing `firestore.rules` remain 100% untouched.
   */
  async sendTableArrowAction(
    room: GameRoom,
    senderUid: string,
    playerId: string,
    action: Extract<GameAction, { type: 'TABLE_ARROW' }>
  ): Promise<void> {
    const pinnedAction: Extract<GameAction, { type: 'TABLE_ARROW' }> = {
      ...action,
      playerId,
    };
    if (!isFirebaseConfigured() || room.hostUid === senderUid) {
      await this.applyHostTableArrowAction(room.id, pinnedAction);
      return;
    }
    await this.submitPlayerAction(room.id, senderUid, playerId, pinnedAction);
  },

  /** Leave a room, or close/delete it if the host leaves an unstarted/empty room. */
  async leaveOrCloseRoom(roomId: string, userUid: string): Promise<void> {
    const room = await getRoomInternal(roomId);
    if (!room) return;

    const isHost = room.hostUid === userUid;
    const otherConnectedHumans = room.seats.filter(
      (s) => !s.isBot && s.uid !== userUid && s.connected
    );

    if (isHost && (room.status === 'lobby' || otherConnectedHumans.length === 0)) {
      if (isFirebaseConfigured()) {
        const db = getFirebaseDb();
        if (db) {
          await deleteDoc(doc(db, 'rooms', roomId));
        }
        return;
      }
      const rooms = readLocalRooms();
      delete rooms[roomId];
      writeLocalRooms(rooms);
      broadcastLocalUpdate({ kind: 'room', roomId });
      return;
    }

    const now = new Date().toISOString();
    if (room.status === 'lobby') {
      const nextSeats = reindexSeats(
        room.seats.filter((s) => s.uid !== userUid && s.playerId !== userUid)
      );
      await updateRoomSeatsInternal(room, nextSeats, now, { updateSeatUids: true });
    } else {
      const nextSeats = room.seats.map((s) =>
        s.uid === userUid || s.playerId === userUid ? { ...s, connected: false, leftAt: now } : s
      );
      await updateRoomSeatsInternal(room, nextSeats, now);
    }
  },
};
