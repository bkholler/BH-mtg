import { useCallback, useEffect, useRef, useState } from 'react';
import { VALID_PHASE_STOP_KEYS, type PhaseStopKey } from '@/engine';
import { localStore } from '@/services/localStore';
import type { AudioSettings } from '@/services/soundService';

export type CardDisplayStyle = 'full' | 'arena';
export type TableLayoutMode = 'focus' | 'quad';
export type TablePerspectiveMode = 'tilt3d' | 'flat2d';
export type CardSleeveStyle = 'classic' | 'obsidian' | 'gilded' | 'emerald' | 'arcane' | 'crimson';
export type PlaymatTintMode = 'default' | 'slate' | 'forest' | 'velvet' | 'amber' | 'midnight';
export type TableTheme = 'obsidian' | 'rustic';

/** The 3 first-class 1-click tabletop view presets in the top HUD. */
export type TableViewPreset = 'focus3d' | 'quad2d' | 'quad3d';

export const CARD_SLEEVE_OPTIONS: Array<{
  id: CardSleeveStyle;
  label: string;
  description: string;
}> = [
  { id: 'classic', label: 'Classic', description: 'Cobalt oval crest with warm brass trim' },
  { id: 'obsidian', label: 'Obsidian', description: 'Matte carbon crosshatch with silver inlay' },
  { id: 'gilded', label: 'Gilded', description: 'Antique brass diamond filigree lattice' },
  { id: 'emerald', label: 'Emerald', description: 'Sylvan jade canopy with woven border' },
  { id: 'arcane', label: 'Arcane', description: 'Astral amethyst concentric rune rings' },
  { id: 'crimson', label: 'Crimson', description: 'Ember velvet chevron crest' },
];

export const PLAYMAT_TINT_OPTIONS: Array<{
  id: PlaymatTintMode;
  label: string;
  swatch: string;
  description: string;
}> = [
  { id: 'default', label: 'Default', swatch: 'linear-gradient(135deg, #3b82f6, #34d399)', description: 'Commander color-identity ambient glow' },
  { id: 'slate', label: 'Slate', swatch: '#475569', description: 'Clean neutral matte slate felt' },
  { id: 'forest', label: 'Forest', swatch: '#1f6f4a', description: 'Deep sylvan emerald tabletop wash' },
  { id: 'velvet', label: 'Velvet', swatch: '#6d3b8e', description: 'Royal violet velvet tabletop wash' },
  { id: 'amber', label: 'Amber', swatch: '#b46924', description: 'Warm candlelit bronze-amber glow' },
  { id: 'midnight', label: 'Midnight', swatch: '#1d3b75', description: 'Deep starry midnight cosmic wash' },
];

const VALID_CARD_SLEEVES = new Set<CardSleeveStyle>([
  'classic',
  'obsidian',
  'gilded',
  'emerald',
  'arcane',
  'crimson',
]);

const VALID_PLAYMAT_TINTS = new Set<PlaymatTintMode>([
  'default',
  'slate',
  'forest',
  'velvet',
  'amber',
  'midnight',
]);

export interface TableDisplayPrefs {
  cardStyle: CardDisplayStyle;
  layout: TableLayoutMode;
  perspective: TablePerspectiveMode;
  cardSleeve: CardSleeveStyle;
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
  /** Master audio mute toggle. */
  audioMuted: boolean;
  /** Master audio volume (0–100). */
  audioVolume: number;
  /** Subtle 2-note chime when priority/turn transfers to you (and phase reminders). */
  audioTurnChime: boolean;
  /** Gameplay SFX (spell cast, combat, card draw, damage, victory). */
  audioGameplaySfx: boolean;
}

export const DEFAULT_DISPLAY_PREFS: TableDisplayPrefs = {
  cardStyle: 'full',
  layout: 'focus',
  perspective: 'tilt3d',
  cardSleeve: 'classic',
  playmatTint: 'default',
  tableTheme: 'obsidian',
  animations: true,
  autoSkipEmptyUpkeepDraw: true,
  autoYieldWhenTappedOut: false,
  defaultPhaseStops: {},
  manualTriggerOrdering: false,
  manualCombatDamageAssignment: false,
  audioMuted: false,
  audioVolume: 65,
  audioTurnChime: true,
  audioGameplaySfx: true,
};

/** Extract normalized `AudioSettings` for `soundService` from `TableDisplayPrefs`. */
export function getAudioSettingsFromPrefs(prefs: TableDisplayPrefs): AudioSettings {
  return {
    muted: prefs.audioMuted,
    volume: prefs.audioVolume,
    turnPriorityChime: prefs.audioTurnChime,
    gameplaySfx: prefs.audioGameplaySfx,
  };
}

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

function normalizePlaymatTint(raw: unknown): PlaymatTintMode {
  if (typeof raw === 'string') {
    if (VALID_PLAYMAT_TINTS.has(raw as PlaymatTintMode)) {
      return raw as PlaymatTintMode;
    }
    // Graceful backward compatibility with v1 saved prefs ('subtle' | 'matte')
    if (raw === 'matte') return 'slate';
    if (raw === 'subtle') return 'default';
  }
  return DEFAULT_DISPLAY_PREFS.playmatTint;
}

function normalizeCardSleeve(raw: unknown): CardSleeveStyle {
  if (typeof raw === 'string' && VALID_CARD_SLEEVES.has(raw as CardSleeveStyle)) {
    return raw as CardSleeveStyle;
  }
  return DEFAULT_DISPLAY_PREFS.cardSleeve;
}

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
      cardSleeve: normalizeCardSleeve(parsed.cardSleeve),
      playmatTint: normalizePlaymatTint(parsed.playmatTint),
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
      audioMuted: typeof parsed.audioMuted === 'boolean' ? parsed.audioMuted : false,
      audioVolume:
        typeof parsed.audioVolume === 'number' && Number.isFinite(parsed.audioVolume)
          ? Math.max(0, Math.min(100, Math.round(parsed.audioVolume)))
          : 65,
      audioTurnChime:
        typeof parsed.audioTurnChime === 'boolean' ? parsed.audioTurnChime : true,
      audioGameplaySfx:
        typeof parsed.audioGameplaySfx === 'boolean' ? parsed.audioGameplaySfx : true,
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
