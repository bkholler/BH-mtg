/**
 * Resilient browser `localStorage` wrapper with automatic in-memory fallback.
 * Handles restricted browsers, SSR, and Node 25+ Vitest/jsdom environments where
 * Node's unconfigured `--localstorage-file` stub exposes an object without Storage methods.
 */
const memoryStore = new Map<string, string>();

function getWorkingStorage(): Storage | null {
  try {
    if (
      typeof globalThis !== 'undefined' &&
      'localStorage' in globalThis &&
      globalThis.localStorage &&
      typeof globalThis.localStorage.getItem === 'function' &&
      typeof globalThis.localStorage.setItem === 'function' &&
      typeof globalThis.localStorage.removeItem === 'function'
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Access denied in sandboxed iframe / private mode
  }
  return null;
}

export const localStore = {
  getItem(key: string): string | null {
    const storage = getWorkingStorage();
    if (storage) {
      try {
        return storage.getItem(key);
      } catch {
        // fall through to memory store
      }
    }
    return memoryStore.get(key) ?? null;
  },

  setItem(key: string, value: string): void {
    const storage = getWorkingStorage();
    if (storage) {
      try {
        storage.setItem(key, value);
        return;
      } catch {
        // fall through to memory store
      }
    }
    memoryStore.set(key, value);
  },

  removeItem(key: string): void {
    const storage = getWorkingStorage();
    if (storage) {
      try {
        storage.removeItem(key);
        return;
      } catch {
        // fall through to memory store
      }
    }
    memoryStore.delete(key);
  },

  clear(): void {
    const storage = getWorkingStorage();
    if (storage && typeof storage.clear === 'function') {
      try {
        storage.clear();
      } catch {
        // ignore
      }
    }
    memoryStore.clear();
  },
};
