import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Eye,
  FastForward,
  Layers,
  LayoutGrid,
  Monitor,
  Move,
  OctagonAlert,
  Palette,
  RotateCcw,
  Settings,
  Sparkles,
  Swords,
  Trees,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { togglePhaseStop, type PhaseStopKey } from '@/engine';
import { soundService } from '@/services/soundService';
import type { GameAction, GameState } from '@/types';
import {
  CARD_SLEEVE_OPTIONS,
  getAudioSettingsFromPrefs,
  PLAYMAT_TINT_OPTIONS,
  type TableDisplayPrefs,
  type TableViewPreset,
} from './displayPrefs';
import { resetPanelSizes } from './panelLayout';

export interface TableSettingsPopoverProps {
  prefs: TableDisplayPrefs;
  onUpdatePrefs: (patch: Partial<TableDisplayPrefs>) => void;
  onApplyPreset: (preset: TableViewPreset) => void;
  onResetPrefs?: () => void;
  /** Optional callback to reset all custom resizable tabletop panel dimensions. */
  onResetPanelSizes?: () => void;
  /** Optional per-player opt-in toggle allowing whitelisted spectators to view this player's hand. */
  allowSpectatorHandView?: boolean;
  onToggleSpectatorHandView?: (allow: boolean) => void;
  /** Optional in-game engine state and dispatcher for live per-player stack & combat preferences. */
  gameState?: GameState;
  myPlayerId?: string;
  onDispatchAction?: (action: GameAction) => void;
  /** Compact button style for in-game TopControlBar vs standard style for AppShell header. */
  variant?: 'topbar' | 'shell';
}

export function TableSettingsPopover({
  prefs,
  onUpdatePrefs,
  onApplyPreset,
  onResetPrefs,
  onResetPanelSizes,
  allowSpectatorHandView = false,
  onToggleSpectatorHandView,
  gameState,
  myPlayerId,
  onDispatchAction,
  variant = 'topbar',
}: TableSettingsPopoverProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open]);

  const myPlayer =
    gameState && myPlayerId
      ? gameState.players.find((p) => p.id === myPlayerId)
      : undefined;
  const manualTriggersOn = myPlayer
    ? Boolean(myPlayer.manualTriggerOrdering)
    : prefs.manualTriggerOrdering;
  const manualDamageOn = myPlayer
    ? Boolean(myPlayer.manualCombatDamageAssignment)
    : prefs.manualCombatDamageAssignment;

  const setManualTriggers = (enabled: boolean) => {
    onUpdatePrefs({ manualTriggerOrdering: enabled });
    if (onDispatchAction && myPlayerId) {
      onDispatchAction({
        type: 'SET_PLAYER_PREFERENCES',
        playerId: myPlayerId,
        manualTriggerOrdering: enabled,
      });
    }
  };

  const setManualDamage = (enabled: boolean) => {
    onUpdatePrefs({ manualCombatDamageAssignment: enabled });
    if (onDispatchAction && myPlayerId) {
      onDispatchAction({
        type: 'SET_PLAYER_PREFERENCES',
        playerId: myPlayerId,
        manualCombatDamageAssignment: enabled,
      });
    }
  };

  const handleResetPanelSizes = () => {
    if (onResetPanelSizes) {
      onResetPanelSizes();
    } else {
      resetPanelSizes();
    }
  };

  const handleResetDefaults = () => {
    onResetPrefs?.();
    handleResetPanelSizes();
    if (onDispatchAction && myPlayerId) {
      onDispatchAction({
        type: 'SET_PLAYER_PREFERENCES',
        playerId: myPlayerId,
        manualTriggerOrdering: false,
        manualCombatDamageAssignment: false,
      });
    }
  };

  // Bespoke recessed segmented control thumb styling (adapts seamlessly to Obsidian & Rustic themes)
  const segTrackStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-canvas)',
    border: '1px solid var(--border-subtle)',
  };

  const segOptionStyle = (selected: boolean): React.CSSProperties =>
    selected
      ? {
          backgroundColor: 'var(--bg-elevated)',
          color: 'var(--text-primary)',
          border: '1px solid var(--accent-primary)',
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.35)',
        }
      : {
          backgroundColor: 'transparent',
          color: 'var(--text-muted)',
          border: '1px solid transparent',
        };

  const viewOptions: Array<{
    id: 'focus3d' | 'focus2d' | 'quad2d' | 'quad3d';
    label: string;
    title: string;
    active: boolean;
    onSelect: () => void;
  }> = [
    {
      id: 'focus3d',
      label: '3D Focus',
      title: 'Subtle ~9° 3D Focus-Seat tabletop with hover-to-enlarge opponent boards',
      active: prefs.layout === 'focus' && prefs.perspective === 'tilt3d',
      onSelect: () => onApplyPreset('focus3d'),
    },
    {
      id: 'focus2d',
      label: 'Flat Focus',
      title: 'Crisp top-down Flat 2D Focus-Seat tabletop',
      active: prefs.layout === 'focus' && prefs.perspective === 'flat2d',
      onSelect: () => onUpdatePrefs({ layout: 'focus', perspective: 'flat2d' }),
    },
    {
      id: 'quad2d',
      label: '4-Player Full Quad',
      title: 'Four equal rectangular playmats showing all boards simultaneously',
      active: prefs.layout === 'quad' && prefs.perspective === 'flat2d',
      onSelect: () => onApplyPreset('quad2d'),
    },
    {
      id: 'quad3d',
      label: '3D Tilted Quad',
      title: 'Four simultaneous playmats with subtle ~7° 3D tabletop depth',
      active: prefs.layout === 'quad' && prefs.perspective === 'tilt3d',
      onSelect: () => onApplyPreset('quad3d'),
    },
  ];

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        className={
          variant === 'shell'
            ? 'px-2.5 py-1.5 text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer hover:brightness-110'
            : 'inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 min-h-[30px] lg:min-h-0 text-[11px] font-semibold cursor-pointer transition-colors'
        }
        style={
          open
            ? {
                backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.2))',
                color: 'var(--accent-hover)',
                border: '1px solid var(--mtg-accent-border, rgba(59, 130, 246, 0.5))',
                borderRadius: variant === 'shell' ? 'var(--radius-md)' : undefined,
              }
            : variant === 'shell'
              ? {
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  borderRadius: 'var(--radius-md)',
                }
              : {
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }
        }
        title="Visual & Tabletop Settings"
      >
        <Settings className="w-3.5 h-3.5" />
        <span className={variant === 'shell' ? 'hidden md:inline' : 'hidden lg:inline'}>Settings</span>
      </button>

      {open && (
        <>
          {/* Mobile backdrop scrim so Settings renders cleanly as a bottom sheet on <sm phones */}
          <div
            aria-hidden="true"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px] sm:hidden"
          />
          <div
            role="dialog"
            aria-label="Visual & Tabletop Settings"
            className="fixed left-2 right-2 bottom-2 sm:left-auto sm:bottom-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 w-auto sm:w-[324px] max-w-[calc(100vw-1rem)] max-h-[85dvh] sm:max-h-[calc(100dvh-4.5rem)] overflow-y-auto rounded-[var(--radius-lg)] sm:rounded-[var(--radius-md)] border p-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:pb-3.5 shadow-2xl space-y-2.5 z-50 mtg-popover-panel"
            style={{
              backgroundColor: 'var(--mtg-popover-bg, var(--bg-surface))',
              borderColor: 'var(--border-strong)',
            }}
          >
            {/* Mobile drag pill indicator */}
            <div className="sm:hidden flex justify-center -mt-1 pb-1" aria-hidden="true">
              <span
                className="w-10 h-1 rounded-full"
                style={{ backgroundColor: 'var(--border-strong)' }}
              />
            </div>

            {/* Header */}
            <div
              className="flex items-center justify-between pb-2 border-b"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-1.5">
                <Settings className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Visual &amp; Tabletop Settings
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1.5 sm:p-0.5 min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                aria-label="Close settings"
              >
                <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              </button>
            </div>

          {/* 1. Table Aesthetic */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Trees className="w-3 h-3" />
              Table Aesthetic
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5" style={segTrackStyle}>
              <button
                type="button"
                aria-pressed={prefs.tableTheme === 'obsidian'}
                onClick={() => onUpdatePrefs({ tableTheme: 'obsidian' })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.tableTheme === 'obsidian')}
              >
                Obsidian Matte
              </button>
              <button
                type="button"
                aria-pressed={prefs.tableTheme === 'rustic'}
                onClick={() => onUpdatePrefs({ tableTheme: 'rustic' })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.tableTheme === 'rustic')}
              >
                Rustic Wood
              </button>
            </div>
          </div>

          {/* 2. Unified 4-Way Tabletop View (Zero Redundant Layout/Perspective Duplication) */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <LayoutGrid className="w-3 h-3" />
              Tabletop View
            </span>
            <div
              role="group"
              aria-label="Tabletop View Presets"
              className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              {viewOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={opt.active}
                  onClick={opt.onSelect}
                  className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium text-center transition-colors cursor-pointer"
                  style={segOptionStyle(opt.active)}
                  title={opt.title}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 3. Card Style */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Monitor className="w-3 h-3" />
              Card Style
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5" style={segTrackStyle}>
              <button
                type="button"
                aria-pressed={prefs.cardStyle === 'full'}
                onClick={() => onUpdatePrefs({ cardStyle: 'full' })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.cardStyle === 'full')}
              >
                Full Card
              </button>
              <button
                type="button"
                aria-pressed={prefs.cardStyle === 'arena'}
                onClick={() => onUpdatePrefs({ cardStyle: 'arena' })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.cardStyle === 'arena')}
              >
                Arena Art Tile
              </button>
            </div>
          </div>

          {/* 4. Card Sleeves (Pure CSS Card Backs) */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Layers className="w-3 h-3" />
              Card Sleeves
            </span>
            <div
              role="group"
              aria-label="Card Sleeves"
              className="grid grid-cols-3 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              {CARD_SLEEVE_OPTIONS.map((opt) => {
                const selected = prefs.cardSleeve === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onUpdatePrefs({ cardSleeve: opt.id })}
                    className="inline-flex items-center justify-center gap-1.5 rounded px-1.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-medium cursor-pointer transition-colors"
                    style={segOptionStyle(selected)}
                    title={opt.description}
                  >
                    <span
                      aria-hidden="true"
                      data-card-sleeve={opt.id}
                      className="w-3 h-4 rounded-[2px] border shrink-0 mtg-card-back"
                    />
                    <span className="truncate">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 5. Playmat Tint */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Palette className="w-3 h-3" />
              Playmat Tint
            </span>
            <div
              role="group"
              aria-label="Playmat Tint"
              className="grid grid-cols-3 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              {PLAYMAT_TINT_OPTIONS.map((opt) => {
                const selected = prefs.playmatTint === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onUpdatePrefs({ playmatTint: opt.id })}
                    className="inline-flex items-center justify-center gap-1.5 rounded px-1.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[10px] font-medium cursor-pointer transition-colors"
                    style={segOptionStyle(selected)}
                    title={opt.description}
                  >
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/25"
                      style={{ background: opt.swatch }}
                    />
                    <span className="truncate">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Spectator Hand Privacy Opt-In (Seated Players Only) */}
          {onToggleSpectatorHandView && (
            <div
              className="space-y-1 pt-1 border-t"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <span
                className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-muted)' }}
              >
                <Eye className="w-3 h-3" />
                Spectator Privacy
              </span>
              <label className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 cursor-pointer border" style={{ backgroundColor: 'var(--bg-canvas)', borderColor: allowSpectatorHandView ? 'var(--status-buff)' : 'var(--border-subtle)' }}>
                <span className="text-[11px] font-medium" style={{ color: 'var(--text-primary)' }}>
                  Let spectators see my hand
                </span>
                <input
                  type="checkbox"
                  aria-label="Let spectators see my hand"
                  checked={allowSpectatorHandView}
                  onChange={(e) => onToggleSpectatorHandView(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent-primary)] cursor-pointer"
                />
              </label>
              <p className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                Off by default. Only whitelisted spectators may see your hidden hand when enabled.
              </p>
            </div>
          )}

          {/* 5. Animations & VFX */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Sparkles className="w-3 h-3" />
              Animations &amp; VFX
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5" style={segTrackStyle}>
              <button
                type="button"
                aria-pressed={prefs.animations}
                onClick={() => onUpdatePrefs({ animations: true })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.animations)}
              >
                On
              </button>
              <button
                type="button"
                aria-pressed={!prefs.animations}
                onClick={() => onUpdatePrefs({ animations: false })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(!prefs.animations)}
              >
                Reduced / Off
              </button>
            </div>
          </div>

          {/* 6. Phase Flow: Auto-Skip Empty Upkeep & Draw */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <FastForward className="w-3 h-3" />
              Auto-Skip Empty Upkeep &amp; Draw
            </span>
            <div
              role="group"
              aria-label="Auto-Skip Empty Upkeep and Draw"
              className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              <button
                type="button"
                aria-pressed={prefs.autoSkipEmptyUpkeepDraw}
                onClick={() => onUpdatePrefs({ autoSkipEmptyUpkeepDraw: true })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.autoSkipEmptyUpkeepDraw)}
                title="Automatically advance past empty Upkeep & Draw steps when you have no responses or triggers"
              >
                Skip Empty
              </button>
              <button
                type="button"
                aria-pressed={!prefs.autoSkipEmptyUpkeepDraw}
                onClick={() => onUpdatePrefs({ autoSkipEmptyUpkeepDraw: false })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(!prefs.autoSkipEmptyUpkeepDraw)}
                title="Always stop on Upkeep and Draw steps"
              >
                Stop Every Step
              </button>
            </div>
            <p className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              Never skips Main 1/2, Combat with creatures, End Step with instants/triggers, or stack responses.
            </p>
          </div>

          {/* 7. Smart Auto-Yield When Tapped Out (MTGO F8) */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Zap className="w-3 h-3" />
              Smart Auto-Yield When Tapped Out (F8)
            </span>
            <div
              role="group"
              aria-label="Smart Auto-Yield When Tapped Out (F8)"
              className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              <button
                type="button"
                aria-pressed={!prefs.autoYieldWhenTappedOut}
                onClick={() => onUpdatePrefs({ autoYieldWhenTappedOut: false })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(!prefs.autoYieldWhenTappedOut)}
                title="Require manual priority passes on opponents' turns unless Yield or Auto is active"
              >
                Off
              </button>
              <button
                type="button"
                aria-pressed={prefs.autoYieldWhenTappedOut}
                onClick={() => onUpdatePrefs({ autoYieldWhenTappedOut: true })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.autoYieldWhenTappedOut)}
                title="Automatically pass on opponents' turns when tapped out with zero legal casts, activations, or floating mana"
              >
                Auto-Yield (F8)
              </button>
            </div>
            <p className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              Auto-passes opponents&apos; turns when you have zero instant plays, abilities, or floating mana (respects Phase Stops &amp; blockers).
            </p>
          </div>

          {/* 8. Persistent Phase Stops */}
          {(() => {
            const activeStopCount = Object.values(prefs.defaultPhaseStops ?? {}).filter(Boolean).length;
            const quickStops: Array<{ key: PhaseStopKey; label: string }> = [
              { key: 'my:upkeep', label: 'My Upkeep' },
              { key: 'my:beginning_of_combat', label: 'My Beg. Combat' },
              { key: 'opp:end_step', label: 'Opp End Step' },
            ];
            return (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <OctagonAlert className="w-3 h-3" />
                    Phase Stops{activeStopCount > 0 ? ` (${activeStopCount})` : ''}
                  </span>
                  <button
                    type="button"
                    disabled={activeStopCount === 0}
                    onClick={() => onUpdatePrefs({ defaultPhaseStops: {} })}
                    className="rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed hover:brightness-110"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--status-warning)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    Clear All Stops
                  </button>
                </div>
                <div
                  role="group"
                  aria-label="Persistent Phase Stops"
                  className="grid grid-cols-1 gap-1"
                >
                  {quickStops.map((stop) => {
                    const checked = Boolean(prefs.defaultPhaseStops?.[stop.key]);
                    return (
                      <label
                        key={stop.key}
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-medium cursor-pointer border transition-colors"
                        style={
                          checked
                            ? {
                                backgroundColor: 'rgba(251, 191, 36, 0.14)',
                                borderColor: 'rgba(251, 191, 36, 0.45)',
                                color: 'var(--text-primary)',
                              }
                            : {
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--text-secondary)',
                              }
                        }
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              backgroundColor: checked ? 'var(--status-warning)' : 'rgba(255,255,255,0.16)',
                              boxShadow: checked ? '0 0 6px rgba(251, 191, 36, 0.8)' : undefined,
                            }}
                          />
                          {stop.label}
                        </span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            onUpdatePrefs({
                              defaultPhaseStops: togglePhaseStop(prefs.defaultPhaseStops ?? {}, stop.key),
                            })
                          }
                          className="accent-[var(--status-warning)] cursor-pointer"
                        />
                      </label>
                    );
                  })}
                </div>
                <p className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                  Tip: Right-click (or Shift+Click / long-press) any phase pill in the top bar to toggle a stop.
                </p>
              </div>
            );
          })()}

          {/* 9. Stack Control: Manual Trigger Ordering (APNAP) */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Layers className="w-3 h-3" />
              Manual Trigger Ordering
            </span>
            <div
              role="group"
              aria-label="Manual Trigger Ordering"
              className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              <button
                type="button"
                aria-pressed={!manualTriggersOn}
                onClick={() => setManualTriggers(false)}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(!manualTriggersOn)}
                title="Automatically stack simultaneous triggers in default APNAP order"
              >
                Auto-Order
              </button>
              <button
                type="button"
                aria-pressed={manualTriggersOn}
                onClick={() => setManualTriggers(true)}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(manualTriggersOn)}
                title="Prompt to choose stack order whenever 2+ of your triggers happen simultaneously"
              >
                Manual Order
              </button>
            </div>
          </div>

          {/* 10. Combat Control: Multi-Blocker Damage Assignment */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Swords className="w-3 h-3" />
              Multi-Blocker Combat Damage
            </span>
            <div
              role="group"
              aria-label="Multi-Blocker Combat Damage Assignment"
              className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5"
              style={segTrackStyle}
            >
              <button
                type="button"
                aria-pressed={!manualDamageOn}
                onClick={() => setManualDamage(false)}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(!manualDamageOn)}
                title="Automatically assign lethal combat damage across multiple blockers"
              >
                Auto-Assign
              </button>
              <button
                type="button"
                aria-pressed={manualDamageOn}
                onClick={() => setManualDamage(true)}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(manualDamageOn)}
                title="Prompt with damage stepper whenever an attacker is blocked by 2+ creatures"
              >
                Manual Split
              </button>
            </div>
          </div>

          {/* 11. Audio & Turn Chime */}
          <div
            className="space-y-2 pt-2 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-muted)' }}
              >
                {prefs.audioMuted ? (
                  <VolumeX className="w-3 h-3" style={{ color: 'var(--status-damage)' }} />
                ) : (
                  <Volume2 className="w-3 h-3" style={{ color: 'var(--status-buff)' }} />
                )}
                Audio &amp; Alerts
              </span>
              <button
                type="button"
                aria-pressed={prefs.audioMuted}
                onClick={() => {
                  const nextMuted = !prefs.audioMuted;
                  onUpdatePrefs({ audioMuted: nextMuted });
                  if (!nextMuted) {
                    soundService.unlock();
                    soundService.play('turn_priority', {
                      ...getAudioSettingsFromPrefs(prefs),
                      muted: false,
                    });
                  }
                }}
                className="rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
                style={
                  prefs.audioMuted
                    ? {
                        backgroundColor: 'rgba(248, 113, 113, 0.16)',
                        color: 'var(--status-damage)',
                        border: '1px solid rgba(248, 113, 113, 0.4)',
                      }
                    : {
                        backgroundColor: 'rgba(52, 211, 153, 0.14)',
                        color: 'var(--status-buff)',
                        border: '1px solid rgba(52, 211, 153, 0.35)',
                      }
                }
              >
                {prefs.audioMuted ? 'Muted' : 'Sound On'}
              </button>
            </div>

            {/* Master Volume Slider */}
            <div className="flex items-center gap-2">
              <label
                htmlFor="settings-audio-volume"
                className="text-[10px] font-medium shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                Volume
              </label>
              <input
                id="settings-audio-volume"
                type="range"
                min={0}
                max={100}
                step={5}
                value={prefs.audioVolume}
                disabled={prefs.audioMuted}
                onChange={(e) => {
                  const vol = Number(e.target.value);
                  onUpdatePrefs({ audioVolume: vol });
                }}
                onPointerUp={() => {
                  if (!prefs.audioMuted && prefs.audioVolume > 0) {
                    soundService.unlock();
                    soundService.play('turn_priority', getAudioSettingsFromPrefs(prefs));
                  }
                }}
                onKeyUp={() => {
                  if (!prefs.audioMuted && prefs.audioVolume > 0) {
                    soundService.unlock();
                    soundService.play('turn_priority', getAudioSettingsFromPrefs(prefs));
                  }
                }}
                className="flex-1 accent-[var(--accent-primary)] cursor-pointer disabled:opacity-40"
              />
              <span
                className="font-mono text-[10px] w-8 text-right shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                {prefs.audioMuted ? '0%' : `${prefs.audioVolume}%`}
              </span>
            </div>

            {/* Individual Category Toggles */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                aria-pressed={prefs.audioTurnChime}
                disabled={prefs.audioMuted}
                onClick={() => {
                  const next = !prefs.audioTurnChime;
                  onUpdatePrefs({ audioTurnChime: next });
                  if (next && !prefs.audioMuted) {
                    soundService.play('turn_priority', {
                      ...getAudioSettingsFromPrefs(prefs),
                      turnPriorityChime: true,
                    });
                  }
                }}
                className="inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 sm:py-1 text-[10px] font-medium cursor-pointer disabled:opacity-40"
                style={segOptionStyle(prefs.audioTurnChime && !prefs.audioMuted)}
                title="Gentle 2-note chime when priority or active turn transfers to you"
              >
                <Bell className="w-3 h-3 shrink-0" />
                <span>Turn/Priority</span>
              </button>
              <button
                type="button"
                aria-pressed={prefs.audioGameplaySfx}
                disabled={prefs.audioMuted}
                onClick={() => {
                  const next = !prefs.audioGameplaySfx;
                  onUpdatePrefs({ audioGameplaySfx: next });
                  if (next && !prefs.audioMuted) {
                    soundService.play('spell_cast', {
                      ...getAudioSettingsFromPrefs(prefs),
                      gameplaySfx: true,
                    });
                  }
                }}
                className="inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 sm:py-1 text-[10px] font-medium cursor-pointer disabled:opacity-40"
                style={segOptionStyle(prefs.audioGameplaySfx && !prefs.audioMuted)}
                title="Subtle SFX for spells, combat, card draws, damage hits, and victory"
              >
                <Volume2 className="w-3 h-3 shrink-0" />
                <span>Gameplay SFX</span>
              </button>
            </div>
          </div>

          {/* 12. Resizable Tabletop Panels */}
          <div
            className="space-y-1.5 pt-2 border-t"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
                style={{ color: 'var(--text-muted)' }}
              >
                <Move className="w-3 h-3" />
                Panel Sizes
              </span>
              <button
                type="button"
                onClick={handleResetPanelSizes}
                className="inline-flex items-center gap-1 rounded px-2 py-1 sm:py-0.5 text-[10px] font-medium cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-subtle)',
                }}
                title="Restore all resizable tabletop panels to their default sizes"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                Reset Panel Sizes
              </button>
            </div>
            <p className="text-[10px] leading-snug" style={{ color: 'var(--text-muted)' }}>
              Drag any panel border to resize · Double-click a border to reset.
            </p>
          </div>

          {/* Footer: Reset Defaults */}
          {onResetPrefs && (
            <div
              className="pt-2 border-t flex items-center justify-between"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                Saved automatically
              </span>
              <button
                type="button"
                onClick={handleResetDefaults}
                className="inline-flex items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] sm:text-[10px] font-medium cursor-pointer hover:brightness-110"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <RotateCcw className="w-3 h-3" />
                Reset Defaults
              </button>
            </div>
          )}
          </div>
        </>
      )}
    </div>
  );
}
