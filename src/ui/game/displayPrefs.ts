import { useCallback, useEffect, useState } from 'react';

export type CardDisplayStyle = 'full' | 'arena';
export type TableLayoutMode = 'focus' | 'quad';
export type TablePerspectiveMode = 'tilt3d' | 'flat2d';
export type PlaymatTintMode = 'subtle' | 'matte';
export type TableTheme = 'obsidian' | 'rustic';

/** The 3 first-class 1-click tabletop view presets in the top HUD. */
export type TableViewPreset = 'focus3d' | 'quad2d' | 'quad3d';

export interface TableDisplayPrefs {
  cardStyle: CardDisplayStyle;
  layout: TableLayoutMode;
  perspective: TablePerspectiveMode;
  playmatTint: PlaymatTintMode;
  tableTheme: TableTheme;
  animations: boolean;
}

export const DEFAULT_DISPLAY_PREFS: TableDisplayPrefs = {
  cardStyle: 'full',
  layout: 'focus',
  perspective: 'tilt3d',
  playmatTint: 'subtle',
  tableTheme: 'obsidian',
  animations: true,
};

/** Derives which of the 3 named HUD presets is currently active (or null for flat 2D focus). */
export function getActivePreset(prefs: TableDisplayPrefs): TableViewPreset | null {
  if (prefs.layout === 'focus' && prefs.perspective === 'tilt3d') return 'focus3d';
  if (prefs.layout === 'quad' && prefs.perspective === 'flat2d') return 'quad2d';
  if (prefs.layout === 'quad' && prefs.perspective === 'tilt3d') return 'quad3d';
  return null;
}

export function getPresetPatch(preset: TableViewPreset): Partial<TableDisplayPrefs> {
  switch (preset) {
    case 'focus3d':
      return { layout: 'focus', perspective: 'tilt3d' };
    case 'quad2d':
      return { layout: 'quad', perspective: 'flat2d' };
    case 'quad3d':
      return { layout: 'quad', perspective: 'tilt3d' };
  }
}

const STORAGE_KEY = 'bh-mtg:table-display-prefs:v1';
const PREFS_SYNC_EVENT = 'bh-mtg:display-prefs-changed';

function readStoredPrefs(): TableDisplayPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_DISPLAY_PREFS;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DISPLAY_PREFS;
    const parsed = JSON.parse(raw) as Partial<TableDisplayPrefs>;
    return {
      cardStyle: parsed.cardStyle === 'arena' ? 'arena' : 'full',
      layout: parsed.layout === 'quad' ? 'quad' : 'focus',
      perspective: parsed.perspective === 'flat2d' ? 'flat2d' : 'tilt3d',
      playmatTint: parsed.playmatTint === 'matte' ? 'matte' : 'subtle',
      tableTheme: parsed.tableTheme === 'rustic' ? 'rustic' : 'obsidian',
      animations: typeof parsed.animations === 'boolean' ? parsed.animations : true,
    };
  } catch {
    return DEFAULT_DISPLAY_PREFS;
  }
}

function writeStoredPrefs(prefs: TableDisplayPrefs): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    // Ignore storage quota or private browsing errors gracefully
  }
}

/** Hook managing instant-toggleable tabletop display preferences persisted to localStorage. */
export function useTableDisplayPrefs(): {
  prefs: TableDisplayPrefs;
  updatePrefs: (patch: Partial<TableDisplayPrefs>) => void;
  applyPreset: (preset: TableViewPreset) => void;
  resetPrefs: () => void;
} {
  const [prefs, setPrefs] = useState<TableDisplayPrefs>(() => readStoredPrefs());

  useEffect(() => {
    writeStoredPrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleSync = (e: Event) => {
      const detail = (e as CustomEvent<TableDisplayPrefs>).detail;
      if (detail) {
        setPrefs(detail);
      }
    };
    window.addEventListener(PREFS_SYNC_EVENT, handleSync);
    return () => window.removeEventListener(PREFS_SYNC_EVENT, handleSync);
  }, []);

  const broadcast = (next: TableDisplayPrefs) => {
    writeStoredPrefs(next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PREFS_SYNC_EVENT, { detail: next }));
    }
  };

  const updatePrefs = useCallback((patch: Partial<TableDisplayPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      broadcast(next);
      return next;
    });
  }, []);

  const applyPreset = useCallback((preset: TableViewPreset) => {
    setPrefs((prev) => {
      const next = { ...prev, ...getPresetPatch(preset) };
      broadcast(next);
      return next;
    });
  }, []);

  const resetPrefs = useCallback(() => {
    broadcast(DEFAULT_DISPLAY_PREFS);
    setPrefs(DEFAULT_DISPLAY_PREFS);
  }, []);

  return { prefs, updatePrefs, applyPreset, resetPrefs };
}
