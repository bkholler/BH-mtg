import React, { useState } from 'react';
import {
  Bot,
  Box,
  ChevronRight,
  FastForward,
  Flag,
  LayoutGrid,
  LogOut,
  Monitor,
  Palette,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Trees,
  Undo2,
  Wrench,
} from 'lucide-react';
import { getPlayerBoardPower } from '@/engine';
import type { GameAction, GameRoom, GameState } from '@/types';
import {
  getActivePreset,
  type TableDisplayPrefs,
  type TableViewPreset,
} from './displayPrefs';
import { PHASE_RAIL, STEP_LABELS } from './helpers';

export interface TopControlBarProps {
  room: GameRoom;
  gameState: GameState;
  myPlayerId: string;
  hasPriority: boolean;
  canPassPriority: boolean;
  assistOpen: boolean;
  prefs: TableDisplayPrefs;
  onUpdatePrefs: (patch: Partial<TableDisplayPrefs>) => void;
  onApplyPreset: (preset: TableViewPreset) => void;
  onToggleAssist: () => void;
  onDispatchAction: (action: GameAction) => void;
  onExitGame: () => void;
}

export function TopControlBar({
  room,
  gameState,
  myPlayerId,
  hasPriority,
  canPassPriority,
  assistOpen,
  prefs,
  onUpdatePrefs,
  onApplyPreset,
  onToggleAssist,
  onDispatchAction,
  onExitGame,
}: TopControlBarProps): React.JSX.Element {
  const [confirmConcede, setConfirmConcede] = useState(false);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const activePreset = getActivePreset(prefs);

  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const priorityPlayer = gameState.players[gameState.priorityPlayerIndex];
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);
  const myBoardPower = getPlayerBoardPower(gameState, myPlayerId);

  const manualStackCount = gameState.stack.filter(
    (s) => s.requiresManualResolution || s.automationTier === 'manual' || s.automationTier === 'partial',
  ).length;

  const isMyTurn = activePlayer?.id === myPlayerId;
  const isPlaying = gameState.status === 'playing';

  const primaryPassLabel = (() => {
    if (gameState.stack.length > 0) return 'Pass / Resolve';
    if (!isMyTurn) return 'Pass Priority';
    switch (gameState.step) {
      case 'upkeep':
        return 'To Draw';
      case 'draw':
        return 'To Main 1';
      case 'precombat_main':
        return 'To Combat';
      case 'beginning_of_combat':
        return 'To Attackers';
      case 'declare_attackers':
        return 'Skip Combat';
      case 'postcombat_main':
        return 'End Turn';
      case 'end_step':
        return 'Pass Turn';
      default:
        return 'Pass Priority';
    }
  })();

  return (
    <header
      className="relative z-30 flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b shrink-0 mtg-chrome-bar"
    >
      {/* Left: Room Title, Turn #, Active Player & Priority */}
      <div className="flex items-center gap-2.5 flex-wrap">
        <div className="flex items-center gap-1.5">
          <span
            className="text-xs font-semibold tracking-tight truncate max-w-[160px]"
            style={{ color: 'var(--text-primary)' }}
            title={room.name}
          >
            {room.name}
          </span>
          {room.isSoloGoldfish && (
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
              style={{
                backgroundColor: 'rgba(59, 130, 246, 0.14)',
                color: 'var(--accent-hover)',
              }}
            >
              Goldfish
            </span>
          )}
        </div>

        <div
          className="h-4 w-px hidden sm:block"
          style={{ backgroundColor: 'rgba(255, 255, 255, 0.08)' }}
        />

        {/* Turn & Active Player */}
        <div className="flex items-center gap-1.5 text-xs">
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
          >
            T{gameState.turnNumber}
          </span>
          {activePlayer && (
            <span className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <span style={{ color: 'var(--text-muted)' }}>Turn:</span>
              <strong style={{ color: isMyTurn ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                {activePlayer.name}
              </strong>
              {activePlayer.isBot && <Bot className="w-3 h-3" style={{ color: 'var(--text-muted)' }} />}
            </span>
          )}
        </div>

        {/* Priority Indicator */}
        {isPlaying && (
          <div
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
            style={
              hasPriority
                ? {
                    backgroundColor: 'rgba(34, 197, 94, 0.14)',
                    color: 'var(--status-success)',
                    border: '1px solid rgba(34, 197, 94, 0.35)',
                  }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                  }
            }
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                backgroundColor: hasPriority ? 'var(--status-success)' : 'var(--text-muted)',
              }}
            />
            {hasPriority
              ? 'Your Priority'
              : `Priority: ${priorityPlayer?.name ?? '—'}`}
          </div>
        )}

        {/* Your Live Board Power Quick Readout */}
        <div
          className="hidden md:inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-mono"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}
          title="Total power of creatures you control"
        >
          <Swords className="w-3 h-3" style={{ color: 'var(--status-buff)' }} />
          <span>Power</span>
          <strong style={{ color: 'var(--text-primary)' }}>{myBoardPower}</strong>
        </div>
      </div>

      {/* Center: Visual Phase & Step Rail */}
      <nav aria-label="Turn Phases" className="flex items-center gap-1 overflow-x-auto max-w-full">
        {PHASE_RAIL.map((item) => {
          const isCurrent = item.steps.includes(gameState.step);
          const subStepLabel =
            isCurrent && item.id === 'combat' && gameState.step !== 'beginning_of_combat'
              ? STEP_LABELS[gameState.step]
              : null;

          return (
            <div
              key={item.id}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors"
              style={
                isCurrent
                  ? {
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                    }
                  : {
                      backgroundColor: 'rgba(28, 34, 45, 0.7)',
                      color: 'var(--text-muted)',
                      border: '1px solid rgba(255, 255, 255, 0.06)',
                    }
              }
              title={isCurrent ? `Current step: ${STEP_LABELS[gameState.step]}` : item.label}
            >
              <span>{item.shortLabel}</span>
              {subStepLabel && (
                <span
                  className="rounded px-1 py-0.2 text-[9px] font-semibold uppercase"
                  style={{ backgroundColor: 'rgba(11, 13, 17, 0.38)' }}
                >
                  {subStepLabel}
                </span>
              )}
            </div>
          );
        })}
      </nav>

      {/* Right: Priority, Step, Modes, Display Options, Undo, Tabletop Assist, Concede, Leave */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {isPlaying && (
          <>
            <button
              type="button"
              disabled={!canPassPriority}
              onClick={() => onDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{
                backgroundColor: canPassPriority ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                color: canPassPriority ? '#ffffff' : 'var(--text-muted)',
                border: `1px solid ${canPassPriority ? 'var(--accent-hover)' : 'rgba(255,255,255,0.08)'}`,
              }}
              title="Pass Priority (Space)"
            >
              <ChevronRight className="w-3.5 h-3.5" />
              {primaryPassLabel}
            </button>

            <button
              type="button"
              disabled={!hasPriority && !isMyTurn}
              onClick={() => onDispatchAction({ type: 'ADVANCE_STEP', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
              }}
              title="Advance to next step"
            >
              <FastForward className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Next Step</span>
            </button>

            <button
              type="button"
              onClick={() => onDispatchAction({ type: 'TOGGLE_AUTO_PASS', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium cursor-pointer"
              style={
                myPlayer?.autoPass
                  ? {
                      backgroundColor: 'rgba(59, 130, 246, 0.16)',
                      color: 'var(--accent-hover)',
                      border: '1px solid rgba(59, 130, 246, 0.5)',
                    }
                  : {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                    }
              }
              title="Automatically pass priority when you have no responses"
            >
              Auto-Pass
            </button>

            <button
              type="button"
              onClick={() => onDispatchAction({ type: 'TOGGLE_FULL_CONTROL', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium cursor-pointer"
              style={
                myPlayer?.holdFullControl
                  ? {
                      backgroundColor: 'rgba(251, 191, 36, 0.16)',
                      color: 'var(--status-warning)',
                      border: '1px solid rgba(251, 191, 36, 0.45)',
                    }
                  : {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                    }
              }
              title="Hold priority at every step and after every cast"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span className="hidden 2xl:inline">Full Control</span>
            </button>
          </>
        )}

        {/* 1-Click Tabletop View Preset Switcher: 3D Focus | 4-Player Full Quad | 3D Tilted Quad */}
        <div
          role="group"
          aria-label="Tabletop View Presets"
          className="inline-flex items-center rounded-[var(--radius-sm)] p-0.5 border"
          style={{
            backgroundColor: '#0c0e13',
            borderColor: 'rgba(255, 255, 255, 0.1)',
          }}
        >
          {(
            [
              { id: 'focus3d', label: '3D Focus', title: 'Option 3: Subtle ~14° 3D Focus-Seat tabletop with hover-to-enlarge opponent boards' },
              { id: 'quad2d', label: '4-Player Full Quad', title: 'Option 2: Four spacious equal rectangular playmats showing all boards simultaneously' },
              { id: 'quad3d', label: '3D Tilted Quad', title: 'Option 2+3 Hybrid: Four full simultaneous playmats with subtle ~11° 3D tabletop depth' },
            ] as const
          ).map((preset) => {
            const active = activePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => onApplyPreset(preset.id)}
                className="rounded px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap transition-colors cursor-pointer"
                style={
                  active
                    ? { backgroundColor: 'var(--accent-primary)', color: '#ffffff' }
                    : { color: 'var(--text-secondary)' }
                }
                title={preset.title}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        {/* 1-Click Table Aesthetic Switcher (Obsidian Matte <-> Rustic Wood Table) */}
        <button
          type="button"
          aria-pressed={prefs.tableTheme === 'rustic'}
          onClick={() =>
            onUpdatePrefs({
              tableTheme: prefs.tableTheme === 'rustic' ? 'obsidian' : 'rustic',
            })
          }
          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-semibold cursor-pointer transition-colors"
          style={
            prefs.tableTheme === 'rustic'
              ? {
                  backgroundColor: 'rgba(192, 119, 44, 0.24)',
                  color: '#f3d199',
                  border: '1px solid rgba(229, 163, 82, 0.55)',
                }
              : {
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }
          }
          title={
            prefs.tableTheme === 'rustic'
              ? 'Switch back to Obsidian Matte table aesthetic'
              : 'Switch to Rustic Wood Table aesthetic'
          }
        >
          <Trees className="w-3.5 h-3.5" />
          <span className="hidden xl:inline">
            {prefs.tableTheme === 'rustic' ? 'Rustic Wood' : 'Wood Table'}
          </span>
        </button>

        {/* Display Options Popover Button */}
        <div className="relative">
          <button
            type="button"
            aria-expanded={displayMenuOpen}
            aria-haspopup="dialog"
            onClick={() => setDisplayMenuOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
            style={
              displayMenuOpen
                ? {
                    backgroundColor: 'rgba(59, 130, 246, 0.2)',
                    color: 'var(--accent-hover)',
                    border: '1px solid rgba(59, 130, 246, 0.5)',
                  }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
            title="Tabletop Display Options (Aesthetic, Card Style, Layout, 3D Tilt, Playmat Tint, Animations)"
          >
            <Monitor className="w-3.5 h-3.5" />
            <span>Display</span>
          </button>

          {displayMenuOpen && (
            <div
              role="dialog"
              aria-label="Tabletop Display Preferences"
              className="absolute right-0 mt-2 w-[310px] rounded-[var(--radius-md)] border p-3.5 shadow-2xl space-y-3 z-50 mtg-popover-panel"
            >
              <div className="flex items-center justify-between pb-1.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                  Tabletop Display
                </span>
                <button
                  type="button"
                  onClick={() => setDisplayMenuOpen(false)}
                  className="text-[11px] cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  Close
                </button>
              </div>

              {/* 0. Table Aesthetic */}
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <Trees className="w-3 h-3" />
                  Table Aesthetic
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={prefs.tableTheme === 'obsidian'}
                    onClick={() => onUpdatePrefs({ tableTheme: 'obsidian' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.tableTheme === 'obsidian'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    Obsidian Matte
                  </button>
                  <button
                    type="button"
                    aria-pressed={prefs.tableTheme === 'rustic'}
                    onClick={() => onUpdatePrefs({ tableTheme: 'rustic' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.tableTheme === 'rustic'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    Rustic Wood
                  </button>
                </div>
              </div>

              {/* 1. Card Style */}
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <Monitor className="w-3 h-3" />
                  Card Style
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={prefs.cardStyle === 'full'}
                    onClick={() => onUpdatePrefs({ cardStyle: 'full' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.cardStyle === 'full'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Full Card
                  </button>
                  <button
                    type="button"
                    aria-pressed={prefs.cardStyle === 'arena'}
                    onClick={() => onUpdatePrefs({ cardStyle: 'arena' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.cardStyle === 'arena'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Arena Art Tile
                  </button>
                </div>
              </div>

              {/* 2. Table Layout */}
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <LayoutGrid className="w-3 h-3" />
                  Table Layout
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={prefs.layout === 'focus'}
                    onClick={() => onUpdatePrefs({ layout: 'focus' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.layout === 'focus'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Focus-Seat
                  </button>
                  <button
                    type="button"
                    aria-pressed={prefs.layout === 'quad'}
                    onClick={() => onUpdatePrefs({ layout: 'quad' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.layout === 'quad'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    2×2 Quad
                  </button>
                </div>
              </div>

              {/* 3. Perspective */}
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <Box className="w-3 h-3" />
                  Perspective
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={prefs.perspective === 'tilt3d'}
                    onClick={() => onUpdatePrefs({ perspective: 'tilt3d' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.perspective === 'tilt3d'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    3D Slight-Tilt
                  </button>
                  <button
                    type="button"
                    aria-pressed={prefs.perspective === 'flat2d'}
                    onClick={() => onUpdatePrefs({ perspective: 'flat2d' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.perspective === 'flat2d'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Flat 2D
                  </button>
                </div>
              </div>

              {/* 4. Playmat Tint */}
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <Palette className="w-3 h-3" />
                  Playmat Tint
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={prefs.playmatTint === 'subtle'}
                    onClick={() => onUpdatePrefs({ playmatTint: 'subtle' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.playmatTint === 'subtle'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Subtle (7%)
                  </button>
                  <button
                    type="button"
                    aria-pressed={prefs.playmatTint === 'matte'}
                    onClick={() => onUpdatePrefs({ playmatTint: 'matte' })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.playmatTint === 'matte'
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Pure Matte (0%)
                  </button>
                </div>
              </div>

              {/* 5. Animations / VFX */}
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-muted)' }}>
                  <Sparkles className="w-3 h-3" />
                  Animations &amp; VFX
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={prefs.animations}
                    onClick={() => onUpdatePrefs({ animations: true })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      prefs.animations
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    On
                  </button>
                  <button
                    type="button"
                    aria-pressed={!prefs.animations}
                    onClick={() => onUpdatePrefs({ animations: false })}
                    className="rounded px-2 py-1.5 text-[11px] font-medium cursor-pointer"
                    style={
                      !prefs.animations
                        ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                        : { backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)', border: '1px solid rgba(255,255,255,0.08)' }
                    }
                  >
                    Reduced / Off
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Undo Request */}
        {gameState.settings.allowUndo && isPlaying && (
          <button
            type="button"
            disabled={!gameState.undoHistory || gameState.undoHistory.length === 0}
            onClick={() =>
              onDispatchAction({
                type: 'REQUEST_UNDO',
                playerId: myPlayerId,
                reason: 'Requested rollback',
              })
            }
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
              border: '1px solid rgba(255, 255, 255, 0.08)',
            }}
            title="Request host-approved undo"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Undo</span>
          </button>
        )}

        {/* Tabletop Assist Toggle */}
        <button
          type="button"
          onClick={onToggleAssist}
          className="relative inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
          style={
            assistOpen
              ? {
                  backgroundColor: 'rgba(251, 191, 36, 0.18)',
                  color: 'var(--status-warning)',
                  border: '1px solid rgba(251, 191, 36, 0.5)',
                }
              : {
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                }
          }
          title="Open Tabletop Assist manual controls"
        >
          <Wrench className="w-3.5 h-3.5" />
          <span>Assist</span>
          {manualStackCount > 0 && (
            <span
              className="inline-flex items-center justify-center h-4 min-w-4 rounded-full px-1 text-[9px] font-bold"
              style={{
                backgroundColor: 'var(--status-warning)',
                color: '#0c0e12',
              }}
            >
              {manualStackCount}
            </span>
          )}
        </button>

        {/* Concede */}
        {isPlaying && myPlayer && !myPlayer.eliminated && (
          confirmConcede ? (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setConfirmConcede(false);
                  onDispatchAction({ type: 'CONCEDE', playerId: myPlayerId });
                }}
                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--status-damage)', color: '#0c0e12' }}
              >
                <ShieldAlert className="w-3 h-3" />
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmConcede(false)}
                className="rounded-[var(--radius-sm)] px-1.5 py-1 text-[11px] cursor-pointer"
                style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
              >
                No
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmConcede(true)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-muted)',
                border: '1px solid rgba(255, 255, 255, 0.08)',
              }}
              title="Concede the current match"
            >
              <Flag className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Concede</span>
            </button>
          )
        )}

        {/* Leave Room */}
        <button
          type="button"
          onClick={onExitGame}
          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium cursor-pointer"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            color: 'var(--text-secondary)',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}
          title="Leave room and return to lobby"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Leave</span>
        </button>
      </div>
    </header>
  );
}
