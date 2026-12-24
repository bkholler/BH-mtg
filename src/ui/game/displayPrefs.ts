import { useCallback, useEffect, useRef, useState } from 'react';
import { VALID_PHASE_STOP_KEYS, type PhaseStopKey } from '@/engine';
import { localStore } from '@/services/localStore';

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
  /** Skip empty Upkeep & Draw steps automatically when stack is empty and you have no responses/triggers. */
  autoSkipEmptyUpkeepDraw: boolean;
  /** Optional MTGO F8: auto-yield on opponents' turns when tapped out with zero legal casts/activations/floating mana. */
  autoYieldWhenTappedOut: boolean;
  /** Persistent phase stops applied across matches (e.g., { 'opp:end_step': true, 'my:upkeep': true }). */
  defaultPhaseStops: Partial<Record<PhaseStopKey, boolean>>;
  /** Opt-in MTG Arena-style manual ordering when 2+ simultaneous triggered abilities enter the stack. */
  manualTriggerOrdering: boolean;
  /** Opt-in MTG Arena-style manual combat damage assignment when an attacker is blocked by 2+ creatures. */
  manualCombatDamageAssignment: boolean;
}

export const DEFAULT_DISPLAY_PREFS: TableDisplayPrefs = {
  cardStyle: 'full',
  layout: 'focus',
  perspective: 'tilt3d',
  playmatTint: 'subtle',
  tableTheme: 'obsidian',
  animations: true,
  autoSkipEmptyUpkeepDraw: true,
  autoYieldWhenTappedOut: false,
  defaultPhaseStops: {},
  manualTriggerOrdering: false,
  manualCombatDamageAssignment: false,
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

function sanitizeStoredPhaseStops(
  raw: unknown,
): Partial<Record<PhaseStopKey, boolean>> {
  const clean: Partial<Record<PhaseStopKey, boolean>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return clean;
  }
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === true && VALID_PHASE_STOP_KEYS.has(key as PhaseStopKey)) {
      clean[key as PhaseStopKey] = true;
    }
  }
  return clean;
}

function readStoredPrefs(): TableDisplayPrefs {
  try {
    const raw = localStore.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DISPLAY_PREFS;
    const parsed = JSON.parse(raw) as Partial<TableDisplayPrefs>;
    return {
      cardStyle: parsed.cardStyle === 'arena' ? 'arena' : 'full',
      layout: parsed.layout === 'quad' ? 'quad' : 'focus',
      perspective: parsed.perspective === 'flat2d' ? 'flat2d' : 'tilt3d',
      playmatTint: parsed.playmatTint === 'matte' ? 'matte' : 'subtle',
      tableTheme: parsed.tableTheme === 'rustic' ? 'rustic' : 'obsidian',
      animations: typeof parsed.animations === 'boolean' ? parsed.animations : true,
      autoSkipEmptyUpkeepDraw:
        typeof parsed.autoSkipEmptyUpkeepDraw === 'boolean'
          ? parsed.autoSkipEmptyUpkeepDraw
          : true,
      autoYieldWhenTappedOut:
        typeof parsed.autoYieldWhenTappedOut === 'boolean'
          ? parsed.autoYieldWhenTappedOut
          : false,
      defaultPhaseStops: sanitizeStoredPhaseStops(parsed.defaultPhaseStops),
      manualTriggerOrdering:
        typeof parsed.manualTriggerOrdering === 'boolean'
          ? parsed.manualTriggerOrdering
          : false,
      manualCombatDamageAssignment:
        typeof parsed.manualCombatDamageAssignment === 'boolean'
          ? parsed.manualCombatDamageAssignment
          : false,
    };
  } catch {
    return DEFAULT_DISPLAY_PREFS;
  }
}

function writeStoredPrefs(prefs: TableDisplayPrefs): void {
  try {
    localStore.setItem(STORAGE_KEY, JSON.stringify(prefs));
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
  const prefsRef = useRef<TableDisplayPrefs>(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    writeStoredPrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleSync = (e: Event) => {
      const detail = (e as CustomEvent<TableDisplayPrefs>).detail;
      if (detail) {
        prefsRef.current = detail;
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
    const next = { ...prefsRef.current, ...patch };
    prefsRef.current = next;
    setPrefs(next);
    broadcast(next);
  }, []);

  const applyPreset = useCallback((preset: TableViewPreset) => {
    const next = { ...prefsRef.current, ...getPresetPatch(preset) };
    prefsRef.current = next;
    setPrefs(next);
    broadcast(next);
  }, []);

  const resetPrefs = useCallback(() => {
    const defaults: TableDisplayPrefs = {
      ...DEFAULT_DISPLAY_PREFS,
      defaultPhaseStops: {},
    };
    prefsRef.current = defaults;
    setPrefs(defaults);
    broadcast(defaults);
  }, []);

  return { prefs, updatePrefs, applyPreset, resetPrefs };
}
