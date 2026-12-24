import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  FastForward,
  LayoutGrid,
  Monitor,
  Palette,
  RotateCcw,
  Settings,
  Sparkles,
  Trees,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { soundService } from '@/services/soundService';
import { getAudioSettingsFromPrefs, type TableDisplayPrefs, type TableViewPreset } from './displayPrefs';

export interface TableSettingsPopoverProps {
  prefs: TableDisplayPrefs;
  onUpdatePrefs: (patch: Partial<TableDisplayPrefs>) => void;
  onApplyPreset: (preset: TableViewPreset) => void;
  onResetPrefs?: () => void;
  /** Compact button style for in-game TopControlBar vs standard style for AppShell header. */
  variant?: 'topbar' | 'shell';
}

export function TableSettingsPopover({
  prefs,
  onUpdatePrefs,
  onApplyPreset,
  onResetPrefs,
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
            : 'inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-semibold cursor-pointer transition-colors'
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

          {/* 4. Playmat Tint */}
          <div className="space-y-1">
            <span
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              <Palette className="w-3 h-3" />
              Playmat Tint
            </span>
            <div className="grid grid-cols-2 gap-1 rounded-[var(--radius-sm)] p-0.5" style={segTrackStyle}>
              <button
                type="button"
                aria-pressed={prefs.playmatTint === 'subtle'}
                onClick={() => onUpdatePrefs({ playmatTint: 'subtle' })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.playmatTint === 'subtle')}
              >
                Subtle (7%)
              </button>
              <button
                type="button"
                aria-pressed={prefs.playmatTint === 'matte'}
                onClick={() => onUpdatePrefs({ playmatTint: 'matte' })}
                className="rounded px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer transition-colors"
                style={segOptionStyle(prefs.playmatTint === 'matte')}
              >
                Pure Matte (0%)
              </button>
            </div>
          </div>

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

          {/* 7. Audio & Turn Chime */}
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
                onClick={onResetPrefs}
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
