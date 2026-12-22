import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import type { UserProfile } from '@/types';
import { LOCAL_DEV_WHITELIST, type LocalDevWhitelistEntry } from '@/data';
import {
  getEnvAllowedEmails,
  getFirebaseAuth,
  getFirebaseDb,
  isFirebaseConfigured,
  stripUndefinedDeep,
} from './firebaseClient';
import { localStore } from './localStore';

export const ACCESS_DENIED_MESSAGE =
  'Access denied: this email is not on the private pod whitelist.';

export const UNVERIFIED_EMAIL_MESSAGE =
  'Access denied: your Google account email must be verified to enter this private pod.';

const LOCAL_AUTH_STORAGE_KEY = 'bh-mtg:local-auth-user';

export interface AuthSnapshot {
  user: UserProfile | null;
  loading: boolean;
  error: string | null;
  deniedEmail: string | null;
}

export interface AuthActionResult {
  ok: boolean;
  user?: UserProfile;
  error?: string;
  deniedEmail?: string;
}

/** Normalize an email address for strict whitelist comparisons. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Basic email format validator rejecting whitespace, control chars, Firestore path separators, or malformed addresses. */
export function isValidEmailFormat(email: string): boolean {
  if (!email || email.length > 254) return false;
  if (/[\u0000-\u001F\u007F\s/\\#?]/.test(email)) return false;
  if (email.includes('..')) return false;
  return /^[^\s@/\\#?]+@[^\s@/\\#?]+\.[^\s@/\\#?]+$/.test(email);
}

function sanitizeDisplayName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return cleaned || fallback;
}

function sanitizePhotoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'https:' || protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Pure strict whitelist verification routine used by both Firebase `signInWithGoogle`
 * and `onAuthStateChanged` listeners (exported for deterministic security unit testing).
 * Guarantees that any non-whitelisted, unverified, or permission-denied user is
 * IMMEDIATELY signed out and NEVER granted a session.
 */
export async function verifyAndEnforceFirebaseUser(params: {
  fbUser: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
    displayName: string | null;
    photoURL: string | null;
  };
  checkWhitelistDoc: (normalizedEmail: string) => Promise<boolean>;
  envAllowedEmails?: string[];
  forceSignOut: () => Promise<void>;
}): Promise<AuthActionResult> {
  const { fbUser, checkWhitelistDoc, forceSignOut } = params;
  const rawEmail = fbUser.email ?? '';
  const normalized = normalizeEmail(rawEmail);

  if (!normalized || !isValidEmailFormat(normalized)) {
    await forceSignOut();
    return {
      ok: false,
      deniedEmail: normalized || undefined,
      error: ACCESS_DENIED_MESSAGE,
    };
  }

  if (fbUser.emailVerified !== true) {
    await forceSignOut();
    return {
      ok: false,
      deniedEmail: normalized,
      error: UNVERIFIED_EMAIL_MESSAGE,
    };
  }

  const envAllowed = (params.envAllowedEmails ?? [])
    .map((e) => normalizeEmail(e))
    .filter((e) => e.length > 0);
  if (envAllowed.length > 0 && !envAllowed.includes(normalized)) {
    await forceSignOut();
    return {
      ok: false,
      deniedEmail: normalized,
      error: ACCESS_DENIED_MESSAGE,
    };
  }

  let whitelisted = false;
  try {
    whitelisted = await checkWhitelistDoc(normalized);
  } catch {
    // Firestore permission-denied or transient check failure MUST fail closed!
    whitelisted = false;
  }

  if (!whitelisted) {
    await forceSignOut();
    return {
      ok: false,
      deniedEmail: normalized,
      error: ACCESS_DENIED_MESSAGE,
    };
  }

  const now = new Date().toISOString();
  const profile: UserProfile = {
    uid: fbUser.uid,
    email: normalized,
    displayName: sanitizeDisplayName(
      fbUser.displayName,
      normalized.split('@')[0] || 'Pod Member'
    ),
    photoURL: sanitizePhotoUrl(fbUser.photoURL),
    isLocalDev: false,
    createdAt: now,
    lastSeenAt: now,
  };

  return { ok: true, user: profile };
}

function getEffectiveLocalDevWhitelist(): LocalDevWhitelistEntry[] {
  const map = new Map<string, LocalDevWhitelistEntry>();
  for (const entry of LOCAL_DEV_WHITELIST) {
    map.set(normalizeEmail(entry.email), {
      uid: entry.uid,
      email: normalizeEmail(entry.email),
      displayName: entry.displayName,
    });
  }
  for (const extraEmail of getEnvAllowedEmails()) {
    const norm = normalizeEmail(extraEmail);
    if (!map.has(norm) && isValidEmailFormat(norm)) {
      const prefix = norm.split('@')[0] || 'friend';
      const displayName = prefix.charAt(0).toUpperCase() + prefix.slice(1);
      map.set(norm, {
        uid: `local-${prefix.replace(/[^a-z0-9_-]/g, '') || 'user'}`,
        email: norm,
        displayName,
      });
    }
  }
  return Array.from(map.values());
}

function safeReadLocalUser(): UserProfile | null {
  try {
    const raw = localStore.getItem(LOCAL_AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    if (!parsed || typeof parsed.email !== 'string' || typeof parsed.uid !== 'string') {
      localStore.removeItem(LOCAL_AUTH_STORAGE_KEY);
      return null;
    }
    const norm = normalizeEmail(parsed.email);
    const whitelist = getEffectiveLocalDevWhitelist();
    const match = whitelist.find((w) => w.email === norm);
    if (!match) {
      // Purge tampered or stale non-whitelisted session immediately!
      localStore.removeItem(LOCAL_AUTH_STORAGE_KEY);
      return null;
    }
    return {
      // Always pin uid to the canonical whitelist entry (never trust tampered localStorage uid)
      uid: match.uid,
      email: match.email,
      displayName: sanitizeDisplayName(parsed.displayName, match.displayName),
      photoURL: sanitizePhotoUrl(parsed.photoURL),
      isLocalDev: true,
      createdAt:
        typeof parsed.createdAt === 'string' && parsed.createdAt.length > 0
          ? parsed.createdAt
          : new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };
  } catch {
    // Purge corrupted JSON payload immediately
    localStore.removeItem(LOCAL_AUTH_STORAGE_KEY);
    return null;
  }
}

function safeWriteLocalUser(user: UserProfile | null): void {
  if (!user) {
    localStore.removeItem(LOCAL_AUTH_STORAGE_KEY);
  } else {
    localStore.setItem(LOCAL_AUTH_STORAGE_KEY, JSON.stringify(user));
  }
}

// In-memory state and listener registry for reactive subscribers
let currentState: AuthSnapshot = {
  user: null,
  loading: true,
  error: null,
  deniedEmail: null,
};
let firebaseVerifySeq = 0;
let latestFirebaseUid: string | null = null;

const listeners = new Set<(state: AuthSnapshot) => void>();

function emitState(next: AuthSnapshot): void {
  currentState = next;
  for (const listener of listeners) {
    listener({ ...currentState });
  }
}

async function checkFirestoreWhitelistDoc(normalizedEmail: string): Promise<boolean> {
  const db = getFirebaseDb();
  if (!db) return false;
  const snap = await getDoc(doc(db, 'whitelist', normalizedEmail));
  if (!snap.exists()) return false;
  const data = snap.data() as { enabled?: boolean } | undefined;
  return data?.enabled !== false;
}

async function upsertFirestoreUserProfile(profile: UserProfile): Promise<void> {
  const db = getFirebaseDb();
  if (!db) return;
  try {
    await setDoc(
      doc(db, 'users', profile.uid),
      stripUndefinedDeep({
        uid: profile.uid,
        email: profile.email,
        displayName: profile.displayName,
        photoURL: profile.photoURL,
        lastSeenAt: profile.lastSeenAt,
        createdAt: profile.createdAt,
      }),
      { merge: true }
    );
  } catch {
    // Profile upsert failure should not break an already-verified whitelisted session
  }
}

async function handleFirebaseUserSession(fbUser: FirebaseUser): Promise<AuthActionResult> {
  const auth = getFirebaseAuth();
  if (!auth) {
    return { ok: false, error: 'Firebase Auth is not initialized.' };
  }

  const seq = ++firebaseVerifySeq;
  latestFirebaseUid = fbUser.uid;

  const result = await verifyAndEnforceFirebaseUser({
    fbUser: {
      uid: fbUser.uid,
      email: fbUser.email,
      emailVerified: fbUser.emailVerified,
      displayName: fbUser.displayName,
      photoURL: fbUser.photoURL,
    },
    checkWhitelistDoc: checkFirestoreWhitelistDoc,
    envAllowedEmails: getEnvAllowedEmails(),
    forceSignOut: async () => {
      try {
        await signOut(auth);
      } catch {
        // Ensure denial still propagates even if network signOut fails
      }
    },
  });

  if (seq !== firebaseVerifySeq) {
    return result;
  }

  if (!result.ok || !result.user) {
    emitState({
      user: null,
      loading: false,
      error: result.error ?? ACCESS_DENIED_MESSAGE,
      deniedEmail: result.deniedEmail ?? null,
    });
    return result;
  }

  // If the user signed out or switched away while verification was in flight, drop stale login
  if (latestFirebaseUid !== fbUser.uid) {
    return result;
  }

  await upsertFirestoreUserProfile(result.user);
  if (seq !== firebaseVerifySeq || latestFirebaseUid !== fbUser.uid) {
    return result;
  }
  emitState({
    user: result.user,
    loading: false,
    error: null,
    deniedEmail: null,
  });
  return result;
}

export const authService = {
  /** Subscribe to authenticated user state. Enforces strict email whitelist on every session. */
  subscribeAuth(cb: (state: AuthSnapshot) => void): () => void {
    listeners.add(cb);

    if (isFirebaseConfigured()) {
      const auth = getFirebaseAuth();
      if (!auth) {
        cb({
          user: null,
          loading: false,
          error: 'Firebase Auth failed to initialize.',
          deniedEmail: null,
        });
        return () => {
          listeners.delete(cb);
        };
      }

      cb({ ...currentState, loading: true });

      const unsubFirebase = onAuthStateChanged(auth, (fbUser) => {
        if (!fbUser) {
          latestFirebaseUid = null;
          // Preserve explicit Access Denied feedback if we just force-signed-out an unauthorized account
          // (Do NOT bump firebaseVerifySeq here so in-flight denial emitState is not suppressed.)
          emitState({
            user: null,
            loading: false,
            error: currentState.deniedEmail ? currentState.error : null,
            deniedEmail: currentState.deniedEmail,
          });
          return;
        }
        latestFirebaseUid = fbUser.uid;
        // Clear any prior user session immediately and enter loading before awaiting whitelist verification
        if (!currentState.user || currentState.user.uid !== fbUser.uid) {
          emitState({
            user: null,
            loading: true,
            error: null,
            deniedEmail: null,
          });
        }
        void handleFirebaseUserSession(fbUser);
      });

      return () => {
        listeners.delete(cb);
        unsubFirebase();
      };
    }

    // Local Dev Mode: immediately verify persisted session against strict local whitelist
    const existing = safeReadLocalUser();
    currentState = {
      user: existing,
      loading: false,
      error: existing ? null : currentState.error,
      deniedEmail: existing ? null : currentState.deniedEmail,
    };
    cb({ ...currentState });

    return () => {
      listeners.delete(cb);
    };
  },

  /** Sign in with Google via Firebase Auth and strictly enforce email verification + whitelist. */
  async signInWithGoogle(): Promise<AuthActionResult> {
    if (!isFirebaseConfigured()) {
      return {
        ok: false,
        error: 'Firebase is not configured. Use Local Dev Mode sign-in instead.',
      };
    }

    const auth = getFirebaseAuth();
    if (!auth) {
      return { ok: false, error: 'Firebase Auth is unavailable.' };
    }

    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    try {
      const credential = await signInWithPopup(auth, provider);
      return await handleFirebaseUserSession(credential.user);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.';
      emitState({
        user: null,
        loading: false,
        error: message,
        deniedEmail: null,
      });
      return { ok: false, error: message };
    }
  },

  /**
   * Local Dev Mode sign-in enforcing the exact same strict email whitelist validation.
   * Any non-whitelisted email (e.g. `stranger@example.com`) is rejected with Access Denied.
   */
  async signInLocalDev(email: string, displayName?: string): Promise<AuthActionResult> {
    const normalized = normalizeEmail(email);

    if (!normalized || !isValidEmailFormat(normalized)) {
      safeWriteLocalUser(null);
      emitState({
        user: null,
        loading: false,
        error: ACCESS_DENIED_MESSAGE,
        deniedEmail: normalized || null,
      });
      return {
        ok: false,
        deniedEmail: normalized || undefined,
        error: ACCESS_DENIED_MESSAGE,
      };
    }

    const whitelist = getEffectiveLocalDevWhitelist();
    const match = whitelist.find((entry) => entry.email === normalized);

    if (!match) {
      safeWriteLocalUser(null);
      emitState({
        user: null,
        loading: false,
        error: ACCESS_DENIED_MESSAGE,
        deniedEmail: normalized,
      });
      return {
        ok: false,
        deniedEmail: normalized,
        error: ACCESS_DENIED_MESSAGE,
      };
    }

    const now = new Date().toISOString();
    const profile: UserProfile = {
      uid: match.uid,
      email: match.email,
      displayName: sanitizeDisplayName(displayName, match.displayName),
      isLocalDev: true,
      createdAt: now,
      lastSeenAt: now,
    };

    safeWriteLocalUser(profile);
    emitState({
      user: profile,
      loading: false,
      error: null,
      deniedEmail: null,
    });
    return { ok: true, user: profile };
  },

  /** Sign out of the active Firebase or Local Dev session and clear any denial banners. */
  async signOutUser(): Promise<void> {
    firebaseVerifySeq += 1;
    latestFirebaseUid = null;
    safeWriteLocalUser(null);
    if (isFirebaseConfigured()) {
      const auth = getFirebaseAuth();
      if (auth) {
        try {
          await signOut(auth);
        } catch {
          // Proceed with clearing local state regardless
        }
      }
    }
    emitState({
      user: null,
      loading: false,
      error: null,
      deniedEmail: null,
    });
  },

  /** Check whether an email address is on the active strict whitelist (Firebase or Local Dev). */
  async checkEmailWhitelisted(email: string): Promise<boolean> {
    const normalized = normalizeEmail(email);
    if (!normalized || !isValidEmailFormat(normalized)) return false;

    if (isFirebaseConfigured()) {
      const envAllowed = getEnvAllowedEmails();
      if (envAllowed.length > 0 && !envAllowed.includes(normalized)) {
        return false;
      }
      try {
        return await checkFirestoreWhitelistDoc(normalized);
      } catch {
        return false;
      }
    }

    const whitelist = getEffectiveLocalDevWhitelist();
    return whitelist.some((entry) => entry.email === normalized);
  },

  /** Return the 5 sample pod friends (plus any `VITE_ALLOWED_EMAILS`) for Local Dev Mode. */
  getLocalDevWhitelist(): LocalDevWhitelistEntry[] {
    return getEffectiveLocalDevWhitelist();
  },
};
