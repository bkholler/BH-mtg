import React, { useState } from 'react';
import {
  Bot,
  ChevronRight,
  Flag,
  LogOut,
  ShieldAlert,
  SlidersHorizontal,
  Undo2,
  Wrench,
} from 'lucide-react';
import {
  getGoadConstraints,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
} from '@/engine';
import type { GameAction, GameRoom, GameState } from '@/types';
import type { TableDisplayPrefs, TableViewPreset } from './displayPrefs';
import { COMBAT_SUBSTEP_SHORT, PHASE_RAIL, STEP_LABELS } from './helpers';
import { TableSettingsPopover } from './TableSettingsPopover';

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
  onResetPrefs?: () => void;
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
  onResetPrefs,
  onToggleAssist,
  onDispatchAction,
  onExitGame,
}: TopControlBarProps): React.JSX.Element {
  const [confirmConcede, setConfirmConcede] = useState(false);

  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const priorityPlayer = gameState.players[gameState.priorityPlayerIndex];
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);

  const manualStackCount = gameState.stack.filter(
    (s) => s.requiresManualResolution || s.automationTier === 'manual' || s.automationTier === 'partial',
  ).length;

  const isMyTurn = activePlayer?.id === myPlayerId;
  const isPlaying = gameState.status === 'playing';

  const hasGoadedMustAttack =
    isPlaying &&
    isMyTurn &&
    gameState.step === 'declare_attackers' &&
    gameState.combat.attackers.length === 0 &&
    gameState.zones.battlefield.some((id) => {
      const c = gameState.cards[id];
      return Boolean(c && c.controllerId === myPlayerId && getGoadConstraints(gameState, id).mustAttack);
    });

  const isUndeclaredDefender =
    isPlaying &&
    gameState.step === 'declare_blockers' &&
    gameState.combat.attackers.some((a) => a.defendingPlayerId === myPlayerId) &&
    !hasDefenderDeclaredBlockers(gameState, myPlayerId);

  const combatHasFirstStrike =
    isPlaying && gameState.phase === 'combat' && hasFirstStrikeDamageStep(gameState);

  const primaryPassLabel = (() => {
    if (gameState.stack.length > 0) return 'Pass / Resolve';
    if (isUndeclaredDefender) return 'No Blocks / Pass';
    if (!isMyTurn) {
      switch (gameState.step) {
        case 'beginning_of_combat':
          return 'Pass to Attackers';
        case 'declare_attackers':
          return gameState.combat.attackers.length > 0 ? 'Pass to Blockers' : 'Pass Priority';
        case 'declare_blockers':
          return combatHasFirstStrike ? 'Pass to First Strike' : 'Pass to Damage';
        case 'first_strike_damage':
          return 'Pass to Combat Dmg';
        case 'combat_damage':
          return 'Pass to End Combat';
        case 'end_of_combat':
          return 'Pass to Main 2';
        default:
          return 'Pass Priority';
      }
    }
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
        if (gameState.combat.attackers.length > 0) return 'To Blockers';
        return hasGoadedMustAttack ? 'Must Attack (Goad)' : 'Skip Combat';
      case 'declare_blockers':
        return combatHasFirstStrike ? 'To First Strike' : 'To Damage';
      case 'first_strike_damage':
        return 'To Combat Dmg';
      case 'combat_damage':
        return 'End Combat';
      case 'end_of_combat':
        return 'To Main 2';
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
      className="relative z-30 flex flex-wrap xl:flex-nowrap items-center justify-between gap-2 px-3 py-1.5 min-h-[44px] border-b shrink-0 mtg-chrome-bar"
    >
      {/* Left: Room Title, Turn #, Active Player & Priority */}
      <div className="flex items-center gap-2 min-w-0 shrink">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="text-xs font-semibold tracking-tight truncate max-w-[128px]"
            style={{ color: 'var(--text-primary)' }}
            title={room.name}
          >
            {room.name}
          </span>
          {room.isSoloGoldfish && (
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase shrink-0"
              style={{
                backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.14))',
                color: 'var(--accent-hover)',
              }}
            >
              Goldfish
            </span>
          )}
        </div>

        <div
          className="h-3.5 w-px hidden sm:block shrink-0"
          style={{ backgroundColor: 'var(--border-subtle)' }}
        />

        {/* Turn & Active Player */}
        <div className="flex items-center gap-1.5 text-xs min-w-0">
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            T{gameState.turnNumber}
          </span>
          {activePlayer && (
            <span className="inline-flex items-center gap-1 text-xs min-w-0" style={{ color: 'var(--text-secondary)' }}>
              <strong
                className="truncate max-w-[124px]"
                style={{ color: isMyTurn ? 'var(--text-primary)' : 'var(--text-secondary)' }}
                title={`Active turn: ${activePlayer.name}`}
              >
                {activePlayer.name}
              </strong>
              {activePlayer.isBot && <Bot className="w-3 h-3 shrink-0" style={{ color: 'var(--text-muted)' }} />}
            </span>
          )}
        </div>

        {/* Priority Indicator */}
        {isPlaying && (
          <div
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold shrink-0 whitespace-nowrap"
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
                    border: '1px solid var(--border-subtle)',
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
      </div>

      {/* Center: Visual Phase & Step Rail */}
      <nav aria-label="Turn Phases" className="flex items-center gap-0.5 overflow-x-auto max-w-full shrink-0">
        {PHASE_RAIL.map((item) => {
          const isCurrent = item.steps.includes(gameState.step);
          const subStepLabel =
            isCurrent && item.id === 'combat'
              ? COMBAT_SUBSTEP_SHORT[gameState.step] ?? STEP_LABELS[gameState.step]
              : null;

          return (
            <div
              key={item.id}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap transition-colors"
              style={
                isCurrent
                  ? {
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                    }
                  : {
                      backgroundColor: 'var(--mtg-phase-chip-bg, rgba(28, 34, 45, 0.7))',
                      color: 'var(--text-muted)',
                      border: '1px solid var(--border-subtle)',
                    }
              }
              title={isCurrent ? `Current step: ${STEP_LABELS[gameState.step]}` : item.label}
            >
              <span>{item.shortLabel}</span>
              {subStepLabel && (
                <span
                  className="rounded px-1 py-0.2 text-[8px] font-semibold uppercase"
                  style={{ backgroundColor: 'rgba(11, 13, 17, 0.38)' }}
                >
                  {subStepLabel}
                </span>
              )}
            </div>
          );
        })}
      </nav>

      {/* Right: Primary Pass Action, Auto-Pass, Full Control, Settings, Undo, Assist, Concede, Leave */}
      <div className="flex items-center gap-1.5 shrink-0">
        {isPlaying && (
          <>
            <button
              type="button"
              disabled={!canPassPriority}
              onClick={() => onDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{
                backgroundColor: canPassPriority ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                color: canPassPriority ? '#ffffff' : 'var(--text-muted)',
                border: `1px solid ${canPassPriority ? 'var(--accent-hover)' : 'var(--border-subtle)'}`,
              }}
              title="Pass Priority (Space)"
            >
              <ChevronRight className="w-3.5 h-3.5" />
              {primaryPassLabel}
            </button>

            <button
              type="button"
              onClick={() => onDispatchAction({ type: 'TOGGLE_AUTO_PASS', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer"
              style={
                myPlayer?.autoPass
                  ? {
                      backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.16))',
                      color: 'var(--accent-hover)',
                      border: '1px solid var(--mtg-accent-border, rgba(59, 130, 246, 0.5))',
                    }
                  : {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }
              }
              title="Auto-Pass: automatically pass priority when you have no responses"
            >
              Auto
            </button>

            <button
              type="button"
              onClick={() => onDispatchAction({ type: 'TOGGLE_FULL_CONTROL', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-medium whitespace-nowrap cursor-pointer"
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
                      border: '1px solid var(--border-subtle)',
                    }
              }
              title="Full Control: hold priority at every step and after every cast"
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span className="hidden 2xl:inline">Hold</span>
            </button>
          </>
        )}

        {/* Consolidated Visual & Tabletop Settings Popover */}
        <TableSettingsPopover
          prefs={prefs}
          onUpdatePrefs={onUpdatePrefs}
          onApplyPreset={onApplyPreset}
          onResetPrefs={onResetPrefs}
          variant="topbar"
        />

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
              border: '1px solid var(--border-subtle)',
            }}
            title="Request host-approved undo"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Undo</span>
          </button>
        )}

        {/* Tabletop Assist Toggle */}
        <button
          type="button"
          onClick={onToggleAssist}
          className="relative inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[11px] font-semibold cursor-pointer"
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
                  border: '1px solid var(--border-subtle)',
                }
          }
          title="Open Tabletop Assist manual controls"
        >
          <Wrench className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">Assist</span>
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
            border: '1px solid var(--border-subtle)',
          }}
          title="Leave room and return to lobby"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">Leave</span>
        </button>
      </div>
    </header>
  );
}
