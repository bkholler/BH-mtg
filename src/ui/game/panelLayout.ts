import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { localStore } from '@/services/localStore';

export const PANEL_LAYOUT_STORAGE_KEY = 'bh-mtg:table-panel-layout:v1';
export const LEGACY_SIDEBAR_STORAGE_KEY = 'bh-mtg:sidebar-layout';
export const PANEL_LAYOUT_SYNC_EVENT = 'bh-mtg:panel-layout-changed';

export interface TablePanelSizes {
  /** Right Sidebar width in px (desktop lg+). */
  sidebarWidth: number;
  /** The Stack scrollable list height in px. */
  stackHeight: number;
  /** True when the user explicitly expanded an empty Stack panel on desktop. */
  stackEmptyExpanded: boolean;
  /** Card Inspector full Scryfall image max-height in px. */
  inspectorImageMaxHeight: number;
  /** Game Log & Chat height in px. */
  logHeight: number;
  /** Bottom Hand tray height in px (drives proportional hand card scaling). */
  handHeight: number;
  /** Mana Pool utility bar minimum height in px (drives mana chip scaling). */
  manaBarHeight: number;
  /** Opponents Strip target height in px (`0` = smart auto, `64..380` explicit). */
  opponentsHeight: number;
  /** Left Flank (Artifacts / Enchantments / Planeswalkers / Custom Groups) width in px (`0` = smart auto). */
  leftFlankWidth: number;
  /** Right Flank (Command Zone / Library / Graveyard / Exile) width in px. */
  rightFlankWidth: number;
  /** Lands Backline height in px (`0` = auto fit). */
  landsHeight: number;
  /** 4-Player Quad layout top row percentage (25..75%). */
  quadRowSplitPct: number;
  /** 4-Player Quad layout left column percentage (25..75%). */
  quadColSplitPct: number;
}

export type PanelSizeKey = Exclude<keyof TablePanelSizes, 'stackEmptyExpanded'>;

export interface PanelSizeBound {
  min: number;
  max: number;
  default: number;
  /** When true, `0` is preserved as an explicit "auto-fit" sentinel value. */
  allowAutoZero?: boolean;
}

export const PANEL_SIZE_BOUNDS: Record<PanelSizeKey, PanelSizeBound> = {
  sidebarWidth: { min: 260, max: 680, default: 336 },
  stackHeight: { min: 44, max: 420, default: 152 },
  inspectorImageMaxHeight: { min: 120, max: 560, default: 260 },
  logHeight: { min: 36, max: 480, default: 180 },
  handHeight: { min: 116, max: 340, default: 204 },
  manaBarHeight: { min: 28, max: 112, default: 36 },
  opponentsHeight: { min: 64, max: 380, default: 0, allowAutoZero: true },
  leftFlankWidth: { min: 136, max: 440, default: 0, allowAutoZero: true },
  rightFlankWidth: { min: 124, max: 280, default: 140 },
  landsHeight: { min: 72, max: 360, default: 0, allowAutoZero: true },
  quadRowSplitPct: { min: 25, max: 75, default: 50 },
  quadColSplitPct: { min: 25, max: 75, default: 50 },
};

const NUMERIC_PANEL_KEYS: PanelSizeKey[] = Object.keys(PANEL_SIZE_BOUNDS) as PanelSizeKey[];

export const DEFAULT_PANEL_SIZES: TablePanelSizes = {
  sidebarWidth: PANEL_SIZE_BOUNDS.sidebarWidth.default,
  stackHeight: PANEL_SIZE_BOUNDS.stackHeight.default,
  stackEmptyExpanded: false,
  inspectorImageMaxHeight: PANEL_SIZE_BOUNDS.inspectorImageMaxHeight.default,
  logHeight: PANEL_SIZE_BOUNDS.logHeight.default,
  handHeight: PANEL_SIZE_BOUNDS.handHeight.default,
  manaBarHeight: PANEL_SIZE_BOUNDS.manaBarHeight.default,
  opponentsHeight: PANEL_SIZE_BOUNDS.opponentsHeight.default,
  leftFlankWidth: PANEL_SIZE_BOUNDS.leftFlankWidth.default,
  rightFlankWidth: PANEL_SIZE_BOUNDS.rightFlankWidth.default,
  landsHeight: PANEL_SIZE_BOUNDS.landsHeight.default,
  quadRowSplitPct: PANEL_SIZE_BOUNDS.quadRowSplitPct.default,
  quadColSplitPct: PANEL_SIZE_BOUNDS.quadColSplitPct.default,
};

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function clampPanelSize<K extends PanelSizeKey>(key: K, value: number): number {
  const bound = PANEL_SIZE_BOUNDS[key];
  if (!Number.isFinite(value)) return bound.default;
  if (bound.allowAutoZero && value === 0) return 0;
  return clampNumber(value, bound.min, bound.max);
}

export function sanitizePanelSizes(
  raw: Partial<Record<keyof TablePanelSizes, unknown>> | null | undefined,
): TablePanelSizes {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PANEL_SIZES };
  }
  const result: TablePanelSizes = { ...DEFAULT_PANEL_SIZES };
  NUMERIC_PANEL_KEYS.forEach((key) => {
    const val = raw[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      result[key] = clampPanelSize(key, val);
    }
  });
  if (typeof raw.stackEmptyExpanded === 'boolean') {
    result.stackEmptyExpanded = raw.stackEmptyExpanded;
  }
  return result;
}

export function hasCustomPanelSizes(sizes: TablePanelSizes): boolean {
  return (
    sizes.stackEmptyExpanded !== DEFAULT_PANEL_SIZES.stackEmptyExpanded ||
    NUMERIC_PANEL_KEYS.some((key) => sizes[key] !== DEFAULT_PANEL_SIZES[key])
  );
}

/**
 * Derive proportional hand card dimensions from the resizable Hand tray height (desktop lg+).
 * Budgeted strictly against vertical tray padding + fan drop (~34–36px) and Arena card chrome (~56px)
 * so cards never clip off the bottom at any height from `min` to `max`.
 */
export function computeHandCardMetrics(handHeight: number): {
  fullCardWidth: number;
  arenaCardWidth: number;
  arenaArtHeight: number;
} {
  const clamped = clampPanelSize('handHeight', handHeight);
  // Guarantees 1.4 * fullCardWidth + 36 <= clamped across [116..340] (120px at default 204px)
  const fullCardWidth = clampNumber(Math.floor((clamped - 36) / 1.4), 56, 216);
  // Guarantees 56 (Arena header+footer chrome) + arenaArtHeight + 36 (tray chrome) <= clamped
  const arenaArtHeight = clampNumber(
    Math.min(Math.floor(clamped - 92), Math.round(clamped * 0.45)),
    24,
    168,
  );
  const arenaCardWidth = clampNumber(Math.round(clamped * 0.72), 104, 246);
  return { fullCardWidth, arenaCardWidth, arenaArtHeight };
}

/** Derive smooth Mana Pool pill typography & padding from the resizable Mana Pool bar height (desktop lg+). */
export function computeManaBarMetrics(manaBarHeight: number): {
  chipFontPx: number;
  chipPadXPx: number;
  chipPadYPx: number;
} {
  const clamped = clampPanelSize('manaBarHeight', manaBarHeight);
  const ratio = (clamped - 36) / (112 - 36);
  const chipFontPx = clampNumber(11 + ratio * 7, 10, 18);
  const chipPadXPx = clampNumber(8 + ratio * 8, 6, 16);
  const chipPadYPx = clampNumber(2 + ratio * 6, 1, 8);
  return { chipFontPx, chipPadXPx, chipPadYPx };
}

export function readStoredPanelSizes(): TablePanelSizes {
  try {
    const rawV1 = localStore.getItem(PANEL_LAYOUT_STORAGE_KEY);
    if (rawV1) {
      const parsed = JSON.parse(rawV1) as Partial<Record<PanelSizeKey, unknown>>;
      return sanitizePanelSizes(parsed);
    }

    // Graceful one-time backward-compatible migration from legacy RightSidebar layout key
    const rawLegacy = localStore.getItem(LEGACY_SIDEBAR_STORAGE_KEY);
    if (rawLegacy) {
      const parsedLegacy = JSON.parse(rawLegacy) as Partial<{
        sidebarWidth: unknown;
        stackHeight: unknown;
        logHeight: unknown;
      }>;
      return sanitizePanelSizes({
        sidebarWidth: parsedLegacy.sidebarWidth,
        stackHeight: parsedLegacy.stackHeight,
        logHeight: parsedLegacy.logHeight,
      });
    }
  } catch {
    // Ignore storage / malformed JSON errors gracefully
  }
  return { ...DEFAULT_PANEL_SIZES };
}

export function writeStoredPanelSizes(sizes: TablePanelSizes): void {
  try {
    localStore.setItem(PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(sanitizePanelSizes(sizes)));
  } catch {
    // Ignore storage quota or restricted-mode errors gracefully
  }
}

function broadcastPanelSizes(sizes: TablePanelSizes): void {
  const clean = sanitizePanelSizes(sizes);
  writeStoredPanelSizes(clean);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<TablePanelSizes>(PANEL_LAYOUT_SYNC_EVENT, { detail: clean }));
  }
}

/**
 * Reset all tabletop panel sizes to their defaults, persist, and immediately sync every mounted component.
 */
export function resetPanelSizes(): TablePanelSizes {
  const defaults: TablePanelSizes = { ...DEFAULT_PANEL_SIZES };
  try {
    localStore.removeItem(LEGACY_SIDEBAR_STORAGE_KEY);
  } catch {
    // ignore
  }
  broadcastPanelSizes(defaults);
  return defaults;
}

export interface TablePanelLayoutApi {
  sizes: TablePanelSizes;
  /** Update a single panel size immediately during active drag (no storage write until commit). */
  previewPanelSize: <K extends PanelSizeKey>(key: K, value: number) => void;
  /** Update multiple panel fields immediately during active drag (no storage write until commit). */
  previewPatch: (patch: Partial<TablePanelSizes>) => void;
  /** Commit and persist a single panel size (e.g. on drag end or keyboard nudge). */
  commitPanelSize: <K extends PanelSizeKey>(key: K, value: number) => void;
  /** Update and immediately persist a single panel size. */
  setPanelSize: <K extends PanelSizeKey>(key: K, value: number) => void;
  /** Functional or partial update with immediate persistence & cross-component sync. */
  updateSizes: (updater: Partial<TablePanelSizes> | ((prev: TablePanelSizes) => TablePanelSizes)) => void;
  /** Reset a single panel back to its default size and persist. */
  resetPanelSize: (key: PanelSizeKey) => void;
  /** Reset ALL panels back to their defaults and persist. */
  resetAll: () => void;
  /** True while any panel resize handle is actively being dragged. */
  isResizing: boolean;
  setIsResizing: (active: boolean) => void;
  /** True when at least one panel differs from its default size. */
  hasCustomSizes: boolean;
}

/**
 * Persistent tabletop panel layout hook synchronized across components via `bh-mtg:panel-layout-changed`.
 * Pass `enabled = false` when a parent already provides a shared `TablePanelLayoutApi` to avoid duplicate window listeners.
 */
export function useTablePanelLayout(enabled = true): TablePanelLayoutApi {
  const [sizes, setSizes] = useState<TablePanelSizes>(() =>
    enabled ? readStoredPanelSizes() : { ...DEFAULT_PANEL_SIZES },
  );
  const [isResizing, setIsResizing] = useState(false);
  const sizesRef = useRef<TablePanelSizes>(sizes);
  sizesRef.current = sizes;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const handleSync = (e: Event) => {
      const detail = (e as CustomEvent<TablePanelSizes>).detail;
      if (detail && typeof detail === 'object') {
        const clean = sanitizePanelSizes(detail);
        sizesRef.current = clean;
        setSizes(clean);
      }
    };
    window.addEventListener(PANEL_LAYOUT_SYNC_EVENT, handleSync);
    return () => window.removeEventListener(PANEL_LAYOUT_SYNC_EVENT, handleSync);
  }, [enabled]);

  const previewPanelSize = useCallback(<K extends PanelSizeKey>(key: K, value: number) => {
    const clamped = clampPanelSize(key, value);
    if (sizesRef.current[key] === clamped) return;
    const next: TablePanelSizes = { ...sizesRef.current, [key]: clamped };
    sizesRef.current = next;
    setSizes(next);
  }, []);

  const previewPatch = useCallback((patch: Partial<TablePanelSizes>) => {
    const next = sanitizePanelSizes({ ...sizesRef.current, ...patch });
    sizesRef.current = next;
    setSizes(next);
  }, []);

  const commitPanelSize = useCallback(<K extends PanelSizeKey>(key: K, value: number) => {
    const clamped = clampPanelSize(key, value);
    const next: TablePanelSizes = { ...sizesRef.current, [key]: clamped };
    sizesRef.current = next;
    setSizes(next);
    broadcastPanelSizes(next);
  }, []);

  const setPanelSize = useCallback(
    <K extends PanelSizeKey>(key: K, value: number) => {
      commitPanelSize(key, value);
    },
    [commitPanelSize],
  );

  const updateSizes = useCallback(
    (updater: Partial<TablePanelSizes> | ((prev: TablePanelSizes) => TablePanelSizes)) => {
      const rawNext =
        typeof updater === 'function'
          ? updater(sizesRef.current)
          : { ...sizesRef.current, ...updater };
      const clean = sanitizePanelSizes(rawNext);
      sizesRef.current = clean;
      setSizes(clean);
      broadcastPanelSizes(clean);
    },
    [],
  );

  const resetPanelSize = useCallback((key: PanelSizeKey) => {
    const next: TablePanelSizes = {
      ...sizesRef.current,
      [key]: DEFAULT_PANEL_SIZES[key],
      ...(key === 'stackHeight' ? { stackEmptyExpanded: false } : {}),
    };
    sizesRef.current = next;
    setSizes(next);
    broadcastPanelSizes(next);
  }, []);

  const resetAll = useCallback(() => {
    const defaults = resetPanelSizes();
    sizesRef.current = defaults;
    setSizes(defaults);
  }, []);

  const hasCustomSizes = useMemo(() => hasCustomPanelSizes(sizes), [sizes]);

  return {
    sizes,
    previewPanelSize,
    previewPatch,
    commitPanelSize,
    setPanelSize,
    updateSizes,
    resetPanelSize,
    resetAll,
    isResizing,
    setIsResizing,
    hasCustomSizes,
  };
}
