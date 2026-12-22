import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

export type AppMode = 'firebase' | 'local-dev';

function readEnv(key: string): string {
  const env = import.meta.env as Record<string, string | undefined> | undefined;
  const val = env?.[key];
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * Returns true only when required Firebase client configuration keys are present.
 * When absent (default right after `git clone`), the app automatically runs in Local Dev Mode.
 */
export function isFirebaseConfigured(): boolean {
  return Boolean(readEnv('VITE_FIREBASE_API_KEY') && readEnv('VITE_FIREBASE_PROJECT_ID'));
}

/** Returns the active runtime backend mode: `'firebase'` or `'local-dev'`. */
export function getAppMode(): AppMode {
  return isFirebaseConfigured() ? 'firebase' : 'local-dev';
}

/** Parse optional `VITE_ALLOWED_EMAILS` env var into normalized lowercase emails. */
export function getEnvAllowedEmails(): string[] {
  const raw = readEnv('VITE_ALLOWED_EMAILS');
  if (!raw) return [];
  return Array.from(
    new Set(
      raw
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.length > 0 && e.includes('@'))
    )
  );
}

/** Return the configured Archidekt proxy base URL (defaults to Vite dev proxy `/api/archidekt`). */
export function getArchidektProxyBase(): string {
  const configured = readEnv('VITE_ARCHIDEKT_PROXY_URL');
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return '/api/archidekt';
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp | null {
  if (!isFirebaseConfigured()) return null;
  if (cachedApp) return cachedApp;
  if (getApps().length > 0) {
    cachedApp = getApp();
    return cachedApp;
  }

  cachedApp = initializeApp({
    apiKey: readEnv('VITE_FIREBASE_API_KEY'),
    authDomain: readEnv('VITE_FIREBASE_AUTH_DOMAIN') || undefined,
    projectId: readEnv('VITE_FIREBASE_PROJECT_ID'),
    storageBucket: readEnv('VITE_FIREBASE_STORAGE_BUCKET') || undefined,
    messagingSenderId: readEnv('VITE_FIREBASE_MESSAGING_SENDER_ID') || undefined,
    appId: readEnv('VITE_FIREBASE_APP_ID') || undefined,
  });
  return cachedApp;
}

export function getFirebaseAuth(): Auth | null {
  const app = getFirebaseApp();
  if (!app) return null;
  if (!cachedAuth) {
    cachedAuth = getAuth(app);
  }
  return cachedAuth;
}

export function getFirebaseDb(): Firestore | null {
  const app = getFirebaseApp();
  if (!app) return null;
  if (!cachedDb) {
    cachedDb = getFirestore(app);
  }
  return cachedDb;
}

/**
 * Recursively strips `undefined` values from plain objects/arrays because Firestore
 * rejects documents containing explicit `undefined` property values.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = stripUndefinedDeep(v);
    }
  }
  return out as T;
}
