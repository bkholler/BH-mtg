import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FastForward,
  Flag,
  Hammer,
  Hand,
  HelpCircle,
  Layers,
  LogOut,
  Megaphone,
  MessageSquare,
  Moon,
  MoreVertical,
  OctagonAlert,
  RotateCw,
  ShieldAlert,
  SlidersHorizontal,
  Sun,
  Undo2,
  Volume2,
  VolumeX,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  getGoadConstraints,
  hasDefenderDeclaredBlockers,
  hasFirstStrikeDamageStep,
  isFutureStepInCurrentTurn,
  type PhaseStopKey,
  type PhaseStopScope,
  type PhaseStopStep,
  type PriorityFlowState,
  type YieldMode,
} from '@/engine';
import { soundService } from '@/services/soundService';
import type { GameAction, GameRoom, GameState, QuickTablePingId, Step } from '@/types';
import { useItemTouchLongPress } from './BattlefieldCard';
import type { TableDisplayPrefs, TableViewPreset } from './displayPrefs';
import { COMBAT_SUBSTEP_SHORT, PHASE_RAIL, STEP_LABELS } from './helpers';
import type { MobileSidebarTab } from './RightSidebar';
import { QUICK_TABLE_PINGS } from './tablePings';
import { TableSettingsPopover } from './TableSettingsPopover';
import { TurnTrackerPill } from './TurnTrackerPill';

const PHASE_RAIL_FLOW_META: Record<
  string,
  {
    skipTargetStep?: Step;
    stopStep?: PhaseStopStep;
    stopCheckSteps?: PhaseStopStep[];
  }
> = {
  untap: {},
  upkeep: { skipTargetStep: 'upkeep', stopStep: 'upkeep', stopCheckSteps: ['upkeep'] },
  draw: { skipTargetStep: 'draw', stopStep: 'draw', stopCheckSteps: ['draw'] },
  main1: {
    skipTargetStep: 'precombat_main',
    stopStep: 'precombat_main',
    stopCheckSteps: ['precombat_main'],
  },
  combat: {
    skipTargetStep: 'beginning_of_combat',
    stopStep: 'beginning_of_combat',
    stopCheckSteps: ['beginning_of_combat', 'declare_attackers', 'declare_blockers', 'combat_damage'],
  },
  main2: {
    skipTargetStep: 'postcombat_main',
    stopStep: 'postcombat_main',
    stopCheckSteps: ['postcombat_main'],
  },
  end: {
    skipTargetStep: 'end_step',
    stopStep: 'end_step',
    stopCheckSteps: ['end_step'],
  },
};

function formatYieldStatusLabel(flow: PriorityFlowState): string {
  switch (flow.yieldMode) {
    case 'until_phase': {
      const target = flow.targetStep;
      const label =
        target === 'beginning_of_combat'
          ? 'Combat'
          : target === 'postcombat_main'
            ? 'Main 2'
            : target === 'end_step'
              ? 'End'
              : target
                ? STEP_LABELS[target]
                : 'Phase';
      return `Skipping → ${label}`;
    }
    case 'until_response':
      return 'Yield → Response';
    case 'end_of_turn':
      return 'Yield → End Turn';
    case 'until_my_turn':
      return 'Yielding → My Turn';
    case 'resolve_stack':
      return 'Resolving Stack';
    default:
      return '';
  }
}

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
  onResetPanelSizes?: () => void;
  onToggleAssist: () => void;
  mobileSidebarTab?: MobileSidebarTab | null;
  onToggleMobileSidebar?: (tab: MobileSidebarTab) => void;
  hasPinnedCard?: boolean;
  manualToolbarOpen?: boolean;
  onToggleManualToolbar?: () => void;
  guideOpen?: boolean;
  onOpenGuide?: () => void;
  reminderCount?: number;
  remindersOpen?: boolean;
  onOpenReminders?: () => void;
  priorityFlow?: PriorityFlowState;
  onStartYieldMode?: (mode: YieldMode, targetStep?: Step) => void;
  onCancelYield?: () => void;
  onTogglePhaseStop?: (key: PhaseStopKey) => void;
  onDispatchAction: (action: GameAction) => void;
  onExitGame: () => void;
  /** Live Spectator Mode & Privacy controls */
  isSpectator?: boolean;
  spectatorCount?: number;
  allowSpectatorHandView?: boolean;
  onToggleSpectatorHandView?: (allow: boolean) => void;
  /** MTG Arena-style quick table pings */
  onSendPing?: (pingId: QuickTablePingId, message: string) => void;
  pingCooldownActive?: boolean;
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
  onResetPanelSizes,
  onToggleAssist,
  mobileSidebarTab = null,
  onToggleMobileSidebar,
  hasPinnedCard = false,
  manualToolbarOpen = false,
  onToggleManualToolbar,
  guideOpen = false,
  onOpenGuide,
  reminderCount = 0,
  remindersOpen = false,
  onOpenReminders,
  priorityFlow,
  onStartYieldMode,
  onCancelYield,
  onTogglePhaseStop,
  onDispatchAction,
  onExitGame,
  isSpectator = false,
  spectatorCount = 0,
  allowSpectatorHandView = false,
  onToggleSpectatorHandView,
  onSendPing,
  pingCooldownActive = false,
}: TopControlBarProps): React.JSX.Element {
  const [confirmConcede, setConfirmConcede] = useState(false);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [pingPickerOpen, setPingPickerOpen] = useState(false);
  const pingPickerRef = useRef<HTMLDivElement | null>(null);
  const [yieldMenuOpen, setYieldMenuOpen] = useState(false);
  const yieldMenuRef = useRef<HTMLDivElement | null>(null);

  const phaseStopLongPress = useItemTouchLongPress<PhaseStopKey>(
    !isSpectator && onTogglePhaseStop
      ? (key) => {
          onTogglePhaseStop(key);
        }
      : undefined,
  );

  useEffect(() => {
    if (!pingPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (pingPickerRef.current && !pingPickerRef.current.contains(e.target as Node)) {
        setPingPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPingPickerOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [pingPickerOpen]);

  useEffect(() => {
    if (!mobileMoreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setMobileMoreOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [mobileMoreOpen]);

  useEffect(() => {
    if (!yieldMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (yieldMenuRef.current && !yieldMenuRef.current.contains(e.target as Node)) {
        setYieldMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setYieldMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [yieldMenuOpen]);

  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const priorityPlayer = gameState.players[gameState.priorityPlayerIndex];
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);

  const manualStackCount = gameState.stack.filter(
    (s) => s.requiresManualResolution || s.automationTier === 'manual' || s.automationTier === 'partial',
  ).length;

  const isMyTurn = activePlayer?.id === myPlayerId;
  const isPlaying = gameState.status === 'playing';
  const isFullManual = gameState.settings.rulesMode === 'full_manual';
  const dayNight = gameState.markers?.dayNight ?? null;

  const hasGoadedMustAttack =
    isPlaying &&
    !isFullManual &&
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
      className="relative z-30 flex flex-wrap 2xl:flex-nowrap items-center justify-between gap-1.5 lg:gap-2 px-2 py-1 lg:px-3 lg:py-1.5 min-h-[44px] border-b shrink-0 mtg-chrome-bar"
    >
      {/* Left: Room Title, Turn #, Active Player & Priority */}
      <div className="order-1 lg:order-1 flex flex-wrap sm:flex-nowrap items-center gap-1.5 lg:gap-2 min-w-0 shrink">
        <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
          <span
            className="hidden sm:inline text-xs font-semibold tracking-tight truncate max-w-[128px]"
            style={{ color: 'var(--text-primary)' }}
            title={room.name}
          >
            {room.name}
          </span>
          {room.isSoloGoldfish && (
            <span
              className="hidden sm:inline rounded px-1.5 py-0.5 text-[10px] font-medium uppercase shrink-0"
              style={{
                backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.14))',
                color: 'var(--accent-hover)',
              }}
            >
              Goldfish
            </span>
          )}
          {isFullManual && (
            <span
              data-testid="full-manual-badge"
              className="inline-flex items-center gap-0.5 sm:gap-1 rounded px-1 sm:px-1.5 py-0.5 text-[9px] sm:text-[10px] font-bold uppercase tracking-wide shrink-0"
              style={{
                backgroundColor: 'rgba(251, 191, 36, 0.2)',
                color: 'var(--status-warning)',
                border: '1px solid rgba(251, 191, 36, 0.45)',
              }}
              title="Full Manual Tabletop Mode — zero mana/timing/trigger restrictions"
            >
              <Hand className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
              <span>
                <span className="hidden sm:inline">Full </span>Manual
              </span>
            </span>
          )}
          {dayNight && (
            <span
              className="inline-flex items-center gap-0.5 rounded px-1 sm:px-1.5 py-0.5 text-[9px] sm:text-[10px] font-semibold uppercase shrink-0"
              style={{
                backgroundColor:
                  dayNight === 'day' ? 'rgba(251, 191, 36, 0.16)' : 'rgba(99, 102, 241, 0.2)',
                color: dayNight === 'day' ? '#fde68a' : '#c7d2fe',
              }}
              title={`Current cycle: ${dayNight}`}
            >
              {dayNight === 'day' ? <Sun className="w-3 h-3" /> : <Moon className="w-3 h-3" />}
              <span className="hidden sm:inline">{dayNight}</span>
            </span>
          )}
        </div>

        <div
          className="h-3.5 w-px hidden sm:block shrink-0"
          style={{ backgroundColor: 'var(--border-subtle)' }}
        />

        {/* Turn & Active Player */}
        <div className="flex items-center gap-1 sm:gap-1.5 text-xs min-w-0">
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
                className="truncate max-w-[68px] sm:max-w-[124px]"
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
            className="inline-flex items-center gap-1 sm:gap-1.5 rounded-full px-1.5 sm:px-2 py-0.5 text-[10px] sm:text-[11px] font-semibold shrink-0 whitespace-nowrap"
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
            title={hasPriority ? 'Your Priority' : `Priority: ${priorityPlayer?.name ?? '—'}`}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor: hasPriority ? 'var(--status-success)' : 'var(--text-muted)',
              }}
            />
            <span className="hidden sm:inline">
              {hasPriority
                ? 'Your Priority'
                : `Priority: ${priorityPlayer?.name ?? '—'}`}
            </span>
            <span aria-hidden="true" className="sm:hidden truncate max-w-[52px]">
              {hasPriority ? 'You' : priorityPlayer?.name ?? '—'}
            </span>
          </div>
        )}

        {/* Live Turn-Tracker Pill (Storm, Creatures Died, Life +/-, Lands) */}
        {isPlaying && (
          <TurnTrackerPill gameState={gameState} myPlayerId={myPlayerId} />
        )}
      </div>

      {/* Center (Row 2 on <lg): Horizontally Scrollable Single-Line Phase Rail + Compact Mobile Drawer Triggers */}
      <div className="order-3 lg:order-2 w-full lg:w-auto flex items-center justify-between gap-1.5 border-t border-white/5 pt-1 lg:border-t-0 lg:pt-0 min-w-0 shrink">
        <nav
          aria-label="Turn Phases"
          className="flex items-center gap-1 lg:gap-0.5 overflow-x-auto no-scrollbar flex-nowrap max-w-full min-w-0 flex-1 lg:flex-none"
        >
        {isFullManual && !isSpectator ? (
          ([
            { step: 'untap' as const, label: 'Untap', title: 'Jump to Untap Step' },
            { step: 'upkeep' as const, label: 'Upkeep', title: 'Jump to Upkeep Step' },
            { step: 'draw' as const, label: 'Draw', title: 'Jump to Draw Step' },
            { step: 'precombat_main' as const, label: 'Main 1', title: 'Jump to Main Phase 1' },
            { step: 'beginning_of_combat' as const, label: 'Beg. Combat', title: 'Jump to Beginning of Combat' },
            { step: 'declare_attackers' as const, label: 'Attackers', title: 'Jump to Declare Attackers' },
            { step: 'declare_blockers' as const, label: 'Blockers', title: 'Jump to Declare Blockers' },
            { step: 'combat_damage' as const, label: 'Damage', title: 'Jump to Combat Damage' },
            { step: 'end_of_combat' as const, label: 'End Combat', title: 'Jump to End of Combat' },
            { step: 'postcombat_main' as const, label: 'Main 2', title: 'Jump to Main Phase 2' },
            { step: 'end_step' as const, label: 'End Step', title: 'Jump to End Step' },
          ]).map((chip) => {
            const isCurrent =
              gameState.step === chip.step ||
              (chip.step === 'combat_damage' && gameState.step === 'first_strike_damage') ||
              (chip.step === 'end_step' && gameState.step === 'cleanup');
            return (
              <button
                key={chip.step}
                type="button"
                aria-current={isCurrent ? 'step' : undefined}
                onClick={() =>
                  onDispatchAction({
                    type: 'MANUAL_SET_STEP',
                    playerId: myPlayerId,
                    step: chip.step,
                  })
                }
                className="inline-flex items-center gap-0.5 rounded-[var(--radius-sm)] px-2 py-1 lg:px-1.5 lg:py-0.5 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer hover:brightness-110"
                style={
                  isCurrent
                    ? {
                        backgroundColor: 'var(--accent-primary)',
                        color: '#ffffff',
                      }
                    : {
                        backgroundColor: 'var(--mtg-phase-chip-bg, rgba(28, 34, 45, 0.7))',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }
                }
                title={chip.title}
              >
                {chip.label}
              </button>
            );
          })
        ) : (
          PHASE_RAIL.map((item) => {
            const isCurrent = item.steps.includes(gameState.step);
            const subStepLabel =
              isCurrent && item.id === 'combat'
                ? COMBAT_SUBSTEP_SHORT[gameState.step] ?? STEP_LABELS[gameState.step]
                : null;
            const meta = PHASE_RAIL_FLOW_META[item.id] ?? {};
            const currentScope: PhaseStopScope = isMyTurn ? 'my' : 'opp';
            const stopKey: PhaseStopKey | null = meta.stopStep
              ? (`${currentScope}:${meta.stopStep}` as PhaseStopKey)
              : null;
            const phaseStops = isSpectator
              ? {}
              : (priorityFlow?.phaseStops ?? prefs.defaultPhaseStops ?? {});
            const hasStop = Boolean(
              !isSpectator &&
                meta.stopCheckSteps?.some((s) => Boolean(phaseStops[`${currentScope}:${s}` as PhaseStopKey])),
            );
            const isSkipTarget = Boolean(
              !isSpectator &&
                priorityFlow?.yieldMode === 'until_phase' &&
                meta.skipTargetStep &&
                priorityFlow.targetStep === meta.skipTargetStep,
            );
            const canSkipToThis = Boolean(
              !isSpectator &&
                isPlaying &&
                isMyTurn &&
                meta.skipTargetStep &&
                isFutureStepInCurrentTurn(gameState.step, meta.skipTargetStep) &&
                onStartYieldMode,
            );
            const canToggleStop = Boolean(!isSpectator && stopKey && onTogglePhaseStop);
            const isInteractive = Boolean(canSkipToThis || canToggleStop);

            const tooltipParts: string[] = [
              isCurrent ? `Current step: ${STEP_LABELS[gameState.step]}` : item.label,
            ];
            if (canSkipToThis) {
              tooltipParts.push(isSkipTarget ? 'Click to cancel Skip to Phase' : `Click to skip to ${item.label}`);
            }
            if (canToggleStop) {
              tooltipParts.push(
                hasStop
                  ? `Phase Stop ON (${isMyTurn ? 'Your' : "Opponent's"} turn) — Right-click / Shift+Click to remove`
                  : `Right-click / Shift+Click to set Phase Stop (${isMyTurn ? 'Your' : "Opponent's"} turn)`,
              );
            }

            const pillAriaLabel = [
              item.label,
              isCurrent ? '(current)' : null,
              isSkipTarget ? '— skip target' : null,
              hasStop ? '— phase stop active' : null,
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <button
                key={item.id}
                type="button"
                disabled={!isInteractive}
                aria-current={isCurrent ? 'step' : undefined}
                aria-label={pillAriaLabel}
                data-phase-pill={item.id}
                data-phase-stop={hasStop ? 'true' : 'false'}
                data-skip-target={isSkipTarget ? 'true' : 'false'}
                onClick={(e) => {
                  if (isSpectator) return;
                  if (phaseStopLongPress.consumeLongPressClick()) return;
                  if (e.shiftKey && stopKey && onTogglePhaseStop) {
                    e.preventDefault();
                    onTogglePhaseStop(stopKey);
                    return;
                  }
                  if (canSkipToThis && meta.skipTargetStep) {
                    if (isSkipTarget) {
                      onCancelYield?.();
                    } else {
                      onStartYieldMode?.('until_phase', meta.skipTargetStep);
                    }
                  }
                }}
                onContextMenu={(e) => {
                  if (!canToggleStop || !stopKey || !onTogglePhaseStop) return;
                  e.preventDefault();
                  if (phaseStopLongPress.isWithinLongPressWindow()) return;
                  onTogglePhaseStop(stopKey);
                }}
                {...(canToggleStop && stopKey ? phaseStopLongPress.bind(stopKey) : {})}
                className={`inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 lg:px-1.5 lg:py-0.5 text-[10px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  isInteractive ? 'cursor-pointer hover:brightness-115' : 'cursor-default'
                }`}
                style={
                  isCurrent
                    ? {
                        backgroundColor: 'var(--accent-primary)',
                        color: '#ffffff',
                        border: hasStop ? '1px solid var(--status-warning)' : '1px solid transparent',
                      }
                    : isSkipTarget
                      ? {
                          backgroundColor: 'rgba(59, 130, 246, 0.24)',
                          color: 'var(--accent-hover)',
                          border: '1px solid var(--accent-hover)',
                          boxShadow: '0 0 0 1px rgba(96, 165, 250, 0.45)',
                        }
                      : {
                          backgroundColor: 'var(--mtg-phase-chip-bg, rgba(28, 34, 45, 0.7))',
                          color: canSkipToThis ? 'var(--text-secondary)' : 'var(--text-muted)',
                          border: hasStop
                            ? '1px solid rgba(251, 191, 36, 0.55)'
                            : '1px solid var(--border-subtle)',
                        }
                }
                title={tooltipParts.join(' · ')}
              >
                {hasStop && (
                  <span
                    data-testid={`phase-stop-dot-${item.id}`}
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: 'var(--status-warning)',
                      boxShadow: '0 0 6px rgba(251, 191, 36, 0.9)',
                    }}
                  />
                )}
                {isSkipTarget && (
                  <ArrowRight className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                )}
                <span>{item.shortLabel}</span>
                {subStepLabel && (
                  <span
                    className="rounded px-1 py-0.2 text-[8px] font-semibold uppercase"
                    style={{ backgroundColor: 'rgba(11, 13, 17, 0.38)' }}
                  >
                    {subStepLabel}
                  </span>
                )}
              </button>
            );
          })
        )}
        </nav>

        {/* Compact Mobile / Tablet RightSidebar Sheet Triggers + Manual Toolbar Toggle (<lg only) */}
        {onToggleMobileSidebar && (
          <div
            className="flex lg:hidden items-center gap-1 shrink-0 pl-1.5 border-l"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <button
              type="button"
              onClick={() => onToggleMobileSidebar('stack')}
              aria-label={`Open Stack (${gameState.stack.length})`}
              className="relative inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 sm:px-2 py-1 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
              style={
                mobileSidebarTab === 'stack'
                  ? {
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                      border: '1px solid var(--accent-hover)',
                    }
                  : gameState.stack.length > 0
                    ? {
                        backgroundColor: 'rgba(59, 130, 246, 0.22)',
                        color: 'var(--accent-hover)',
                        border: '1px solid rgba(96, 165, 250, 0.65)',
                        boxShadow: '0 0 10px rgba(59, 130, 246, 0.35)',
                      }
                    : {
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }
              }
              title="Open Stack (LIFO)"
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Stack</span>
              {gameState.stack.length > 0 && (
                <span
                  className="inline-flex items-center justify-center min-w-4 h-4 rounded-full px-1 font-mono text-[9px] font-bold"
                  style={{
                    backgroundColor:
                      mobileSidebarTab === 'stack' ? 'rgba(0,0,0,0.28)' : 'var(--accent-primary)',
                    color: '#ffffff',
                  }}
                >
                  {gameState.stack.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => onToggleMobileSidebar('inspector')}
              aria-label="Open Card Inspector"
              className="relative inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 sm:px-2 py-1 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
              style={
                mobileSidebarTab === 'inspector'
                  ? {
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                      border: '1px solid var(--accent-hover)',
                    }
                  : hasPinnedCard
                    ? {
                        backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.16))',
                        color: 'var(--accent-hover)',
                        border: '1px solid var(--mtg-accent-border, rgba(59, 130, 246, 0.45))',
                      }
                    : {
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }
              }
              title="Open Card Inspector"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Inspect</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleMobileSidebar('log')}
              aria-label="Open Game Log and Chat"
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 sm:px-2 py-1 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
              style={
                mobileSidebarTab === 'log'
                  ? {
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                      border: '1px solid var(--accent-hover)',
                    }
                  : {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-subtle)',
                    }
              }
              title="Open Game Log & Chat"
            >
              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Log</span>
            </button>

            {onToggleManualToolbar && !isSpectator && (isFullManual || manualToolbarOpen) && (
              <button
                type="button"
                onClick={onToggleManualToolbar}
                aria-label="Toggle Manual Tools"
                aria-pressed={manualToolbarOpen}
                className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 sm:px-2 py-1 text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                style={
                  manualToolbarOpen
                    ? {
                        backgroundColor: 'rgba(251, 191, 36, 0.22)',
                        color: 'var(--status-warning)',
                        border: '1px solid rgba(251, 191, 36, 0.5)',
                      }
                    : {
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--status-warning)',
                        border: '1px solid rgba(251, 191, 36, 0.35)',
                      }
                }
                title="Show or hide Full Manual Tabletop Toolbar"
              >
                <Hammer className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Tools</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Right: Primary Pass Action, Yield, Pings, Settings, Assist, and Secondary Controls (inline via lg:contents on desktop; overflow popover on <lg) */}
      <div className="order-2 lg:order-3 flex flex-wrap items-center justify-end gap-1 lg:gap-1.5 max-w-full min-w-0 shrink">
        {isPlaying && !isSpectator && (
          <div data-tutorial-target="table-priority-controls" className="inline-flex flex-wrap items-center gap-1 sm:gap-1.5 max-w-full lg:order-1">
            <button
              type="button"
              disabled={!canPassPriority}
              onClick={() => onDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 sm:px-2.5 py-1 min-h-[30px] lg:min-h-0 text-[11px] font-semibold whitespace-nowrap transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{
                backgroundColor: canPassPriority ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                color: canPassPriority ? '#ffffff' : 'var(--text-muted)',
                border: `1px solid ${canPassPriority ? 'var(--accent-hover)' : 'var(--border-subtle)'}`,
              }}
              title="Pass Priority (Space)"
            >
              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
              {primaryPassLabel}
            </button>

            {/* Active Yield Status & 1-Click Cancel Pill (Auto mode) */}
            {!isFullManual && priorityFlow && priorityFlow.yieldMode !== 'none' && onCancelYield && (() => {
              const yieldLabel = formatYieldStatusLabel(priorityFlow);
              return (
                <button
                  type="button"
                  data-testid="active-yield-pill"
                  aria-label={`Cancel ${yieldLabel}`}
                  onClick={onCancelYield}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 min-h-[30px] lg:min-h-0 text-[10px] sm:text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors hover:brightness-110 max-w-[136px] xl:max-w-[164px] 2xl:max-w-none"
                  style={
                    priorityFlow.yieldMode === 'until_phase'
                      ? {
                          backgroundColor: 'rgba(59, 130, 246, 0.2)',
                          color: 'var(--accent-hover)',
                          border: '1px solid rgba(96, 165, 250, 0.55)',
                        }
                      : {
                          backgroundColor: 'rgba(251, 191, 36, 0.18)',
                          color: 'var(--status-warning)',
                          border: '1px solid rgba(251, 191, 36, 0.5)',
                        }
                  }
                  title="Active priority yield — click or press Escape to cancel"
                >
                  <span className="truncate">{yieldLabel}</span>
                  <X className="w-3 h-3 shrink-0" aria-hidden="true" />
                </button>
              );
            })()}

            {/* Yield Control Dropdown Menu (Auto mode) */}
            {!isFullManual && onStartYieldMode && (
              <div ref={yieldMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="yield-menu-trigger"
                  aria-haspopup="menu"
                  aria-expanded={yieldMenuOpen}
                  aria-label="Yield priority options"
                  onClick={() => setYieldMenuOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 sm:px-2 py-1 min-h-[30px] lg:min-h-0 text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors hover:brightness-110"
                  style={
                    yieldMenuOpen || (priorityFlow && priorityFlow.yieldMode !== 'none')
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
                  title="Yield & Auto-Pass Presets (F4, Shift+Enter, F6)"
                >
                  <FastForward className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Yield</span>
                  {prefs.autoYieldWhenTappedOut && (
                    <span
                      className="hidden sm:inline rounded px-1 py-0.2 font-mono text-[9px] font-bold"
                      style={{
                        backgroundColor: 'rgba(59, 130, 246, 0.22)',
                        color: 'var(--accent-hover)',
                      }}
                      title="Smart Auto-Yield When Tapped Out (F8) is active"
                    >
                      F8
                    </span>
                  )}
                  <ChevronDown className="w-3 h-3 shrink-0 opacity-80" aria-hidden="true" />
                </button>

                {yieldMenuOpen && (
                  <>
                    <div
                      aria-hidden="true"
                      onClick={() => setYieldMenuOpen(false)}
                      className="fixed inset-0 z-40 bg-black/45 lg:hidden"
                    />
                    <div
                      role="menu"
                      aria-label="Priority Yield Options"
                      className="fixed left-2 right-2 bottom-2 w-auto sm:left-auto sm:right-3 sm:bottom-3 sm:w-[264px] lg:absolute lg:left-0 lg:right-auto lg:bottom-auto lg:top-full lg:mt-1.5 lg:w-[252px] max-w-[calc(100vw-1rem)] max-h-[80dvh] lg:max-h-[calc(100dvh-4.5rem)] overflow-y-auto rounded-[var(--radius-lg)] lg:rounded-[var(--radius-md)] border p-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:pb-1.5 shadow-2xl space-y-1 z-50 mtg-popover-panel"
                      style={{
                        backgroundColor: 'var(--mtg-popover-bg, var(--bg-surface))',
                        borderColor: 'var(--border-strong)',
                      }}
                    >
                      <div
                        className="flex items-center justify-between px-2 py-1 border-b text-[10px] font-semibold uppercase tracking-wide"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                      >
                        <span>Priority Yield</span>
                        {prefs.autoYieldWhenTappedOut && (
                          <span
                            className="inline-flex items-center gap-0.5 rounded px-1 py-0.2 font-mono text-[9px]"
                            style={{
                              backgroundColor: 'rgba(59, 130, 246, 0.18)',
                              color: 'var(--accent-hover)',
                            }}
                          >
                            <Zap className="w-2.5 h-2.5" />
                            F8 On
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onStartYieldMode('until_response');
                          setYieldMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between gap-2 rounded px-2 py-2 sm:py-1.5 text-left text-xs font-medium cursor-pointer hover:bg-white/10 transition-colors"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
                          <span className="truncate">Pass Until Response</span>
                        </span>
                        <kbd
                          className="rounded px-1.5 py-0.5 font-mono text-[9px] shrink-0"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            color: 'var(--text-muted)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          F4
                        </kbd>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onStartYieldMode('end_of_turn');
                          setYieldMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between gap-2 rounded px-2 py-2 sm:py-1.5 text-left text-xs font-medium cursor-pointer hover:bg-white/10 transition-colors"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <FastForward className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
                          <span className="truncate">Pass Rest of Turn</span>
                        </span>
                        <kbd
                          className="rounded px-1.5 py-0.5 font-mono text-[9px] shrink-0"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            color: 'var(--text-muted)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          Shift+Enter
                        </kbd>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          onStartYieldMode('until_my_turn');
                          setYieldMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between gap-2 rounded px-2 py-2 sm:py-1.5 text-left text-xs font-semibold cursor-pointer hover:brightness-115 transition-colors border"
                        style={{
                          backgroundColor: 'rgba(251, 191, 36, 0.12)',
                          borderColor: 'rgba(251, 191, 36, 0.38)',
                          color: 'var(--status-warning)',
                        }}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <RotateCw className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">Yield Until My Turn</span>
                        </span>
                        <kbd
                          className="rounded px-1.5 py-0.5 font-mono text-[9px] shrink-0"
                          style={{
                            backgroundColor: 'rgba(11, 13, 17, 0.65)',
                            color: 'var(--status-warning)',
                            border: '1px solid rgba(251, 191, 36, 0.4)',
                          }}
                        >
                          F6
                        </kbd>
                      </button>

                      <button
                        type="button"
                        role="menuitem"
                        disabled={gameState.stack.length === 0}
                        onClick={() => {
                          onStartYieldMode('resolve_stack');
                          setYieldMenuOpen(false);
                        }}
                        className="w-full flex items-center justify-between gap-2 rounded px-2 py-2 sm:py-1.5 text-left text-xs font-medium cursor-pointer hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
                          <span className="truncate">Resolve All Stack</span>
                        </span>
                        {gameState.stack.length > 0 && (
                          <span
                            className="rounded-full px-1.5 py-0.2 font-mono text-[9px] font-bold shrink-0"
                            style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
                          >
                            {gameState.stack.length}
                          </span>
                        )}
                      </button>

                      <div className="my-1 border-t" style={{ borderColor: 'var(--border-subtle)' }} />

                      {onTogglePhaseStop && (() => {
                        const oppEndStop = Boolean(
                          (priorityFlow?.phaseStops ?? prefs.defaultPhaseStops)?.['opp:end_step'],
                        );
                        return (
                          <button
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={oppEndStop}
                            onClick={() => {
                              onTogglePhaseStop('opp:end_step');
                              setYieldMenuOpen(false);
                            }}
                            className="w-full flex items-center justify-between gap-2 rounded px-2 py-2 sm:py-1.5 text-left text-xs font-medium cursor-pointer hover:bg-white/10 transition-colors"
                            style={{ color: oppEndStop ? 'var(--status-warning)' : 'var(--text-secondary)' }}
                          >
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <OctagonAlert className="w-3.5 h-3.5 shrink-0" />
                              <span className="truncate">Stop on Opp End Step</span>
                            </span>
                            {oppEndStop && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </button>
                        );
                      })()}

                      {onCancelYield && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!priorityFlow || priorityFlow.yieldMode === 'none'}
                          onClick={() => {
                            onCancelYield();
                            setYieldMenuOpen(false);
                          }}
                          className="w-full flex items-center justify-between gap-2 rounded px-2 py-2 sm:py-1.5 text-left text-xs font-medium cursor-pointer hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                          style={{ color: 'var(--status-damage)' }}
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <X className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">Clear Active Yield</span>
                          </span>
                          <kbd
                            className="rounded px-1.5 py-0.5 font-mono text-[9px] shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              color: 'var(--text-muted)',
                              border: '1px solid var(--border-subtle)',
                            }}
                          >
                            Esc
                          </kbd>
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Quick Table Pings Picker (MTG Arena-style preset emotes, throttled ~2s) */}
        {!isSpectator && onSendPing && (
          <div ref={pingPickerRef} className="relative lg:order-3">
            <button
              type="button"
              aria-expanded={pingPickerOpen}
              aria-haspopup="menu"
              aria-label="Quick Table Pings"
              disabled={pingCooldownActive}
              onClick={() => setPingPickerOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 min-h-[30px] lg:min-h-0 text-[11px] font-semibold cursor-pointer disabled:opacity-50 transition-colors"
              style={
                pingPickerOpen
                  ? {
                      backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.2))',
                      color: 'var(--accent-hover)',
                      border: '1px solid var(--mtg-accent-border, rgba(59, 130, 246, 0.5))',
                    }
                  : {
                      backgroundColor: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      border: '1px solid var(--border-subtle)',
                    }
              }
              title={pingCooldownActive ? 'Ping cooldown (2s)…' : 'Send a quick table ping'}
            >
              <Megaphone className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Ping</span>
            </button>

            {pingPickerOpen && (
              <>
                <div
                  aria-hidden="true"
                  onClick={() => setPingPickerOpen(false)}
                  className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] sm:hidden"
                />
                <div
                  role="menu"
                  aria-label="Quick Table Ping Presets"
                  className="fixed left-2 right-2 bottom-2 sm:left-auto sm:bottom-auto sm:absolute sm:right-0 sm:top-full sm:mt-1.5 z-50 w-auto sm:w-52 max-w-[calc(100vw-1rem)] rounded-[var(--radius-lg)] sm:rounded-[var(--radius-md)] border p-2 sm:p-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-1.5 shadow-2xl space-y-1 mtg-popover-panel"
                  style={{
                    backgroundColor: 'var(--mtg-popover-bg, var(--bg-surface))',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  <div className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    Quick Table Pings
                  </div>
                  {QUICK_TABLE_PINGS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="menuitem"
                      disabled={pingCooldownActive}
                      onClick={() => {
                        onSendPing(preset.id, preset.label);
                        setPingPickerOpen(false);
                      }}
                      className="w-full text-left flex items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs font-medium hover:bg-white/10 cursor-pointer disabled:opacity-45"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: preset.accent }}
                      />
                      <span>{preset.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* Quick Seated-Player Spectator Hand Toggle Chip (visible when spectators are watching) */}
        {!isSpectator && spectatorCount > 0 && onToggleSpectatorHandView && (
          <button
            type="button"
            aria-pressed={allowSpectatorHandView}
            onClick={() => onToggleSpectatorHandView(!allowSpectatorHandView)}
            className="hidden md:inline-flex lg:order-4 items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[10px] font-semibold cursor-pointer"
            style={
              allowSpectatorHandView
                ? {
                    backgroundColor: 'rgba(52, 211, 153, 0.16)',
                    color: 'var(--status-buff)',
                    border: '1px solid rgba(52, 211, 153, 0.45)',
                  }
                : {
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-subtle)',
                  }
            }
            title={
              allowSpectatorHandView
                ? 'Spectators can currently see your hand (click to hide)'
                : 'Your hand is hidden from spectators (click to share)'
            }
          >
            {allowSpectatorHandView ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>{spectatorCount}</span>
          </button>
        )}

        {/* Quick Audio Mute Toggle */}
        <button
          type="button"
          onClick={() => {
            const nextMuted = !prefs.audioMuted;
            onUpdatePrefs({ audioMuted: nextMuted });
            if (!nextMuted) {
              soundService.unlock();
            }
          }}
          aria-label={prefs.audioMuted ? 'Unmute tabletop audio' : 'Mute tabletop audio'}
          aria-pressed={prefs.audioMuted}
          data-testid="topbar-mute-btn"
          className="lg:order-4 inline-flex items-center justify-center rounded-[var(--radius-sm)] px-1.5 py-1 min-h-[30px] lg:min-h-0 cursor-pointer transition-colors"
          style={
            prefs.audioMuted
              ? {
                  backgroundColor: 'rgba(248, 113, 113, 0.14)',
                  color: 'var(--status-damage)',
                  border: '1px solid rgba(248, 113, 113, 0.35)',
                }
              : {
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }
          }
          title={prefs.audioMuted ? 'Audio Muted (click to unmute)' : `Audio On (${prefs.audioVolume}%) — click to mute`}
        >
          {prefs.audioMuted ? (
            <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>

        {/* Personal Phase Reminders Toggle (seated players only) */}
        {!isSpectator && onOpenReminders && (
          <button
            type="button"
            onClick={onOpenReminders}
            aria-label={
              reminderCount > 0
                ? `Phase Reminders (${reminderCount} active)`
                : 'Phase Reminders'
            }
            aria-expanded={remindersOpen}
            data-testid="topbar-reminders-btn"
            className="lg:order-4 relative inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 sm:px-2 py-1 min-h-[30px] lg:min-h-0 text-[11px] font-semibold cursor-pointer transition-colors"
            style={
              remindersOpen || reminderCount > 0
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
            title="Pin personal phase reminder notes"
          >
            <Bell className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden 2xl:inline">Notes</span>
            {reminderCount > 0 && (
              <span
                data-testid="topbar-reminders-badge"
                className="inline-flex items-center justify-center h-4 min-w-4 rounded-full px-1 font-mono text-[9px] font-bold"
                style={{
                  backgroundColor: 'var(--status-warning)',
                  color: '#0c0e12',
                }}
              >
                {reminderCount}
              </span>
            )}
          </button>
        )}

        {/* Consolidated Visual & Tabletop Settings Popover */}
        <div className="lg:order-4">
          <TableSettingsPopover
            prefs={prefs}
            onUpdatePrefs={onUpdatePrefs}
            onApplyPreset={onApplyPreset}
            onResetPrefs={onResetPrefs}
            onResetPanelSizes={onResetPanelSizes}
            allowSpectatorHandView={allowSpectatorHandView}
            onToggleSpectatorHandView={isSpectator ? undefined : onToggleSpectatorHandView}
            gameState={gameState}
            myPlayerId={myPlayerId}
            onDispatchAction={isSpectator ? undefined : onDispatchAction}
            variant="topbar"
          />
        </div>

        {/* Tabletop Assist Toggle (hidden for read-only spectators) */}
        {!isSpectator && (
          <button
            type="button"
            onClick={onToggleAssist}
            className="lg:order-6 relative inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 min-h-[30px] lg:min-h-0 text-[11px] font-semibold cursor-pointer"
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
        )}

        {/* Mobile / Tablet Overflow Menu Trigger (<lg only) */}
        <button
          type="button"
          onClick={() => setMobileMoreOpen((prev) => !prev)}
          aria-expanded={mobileMoreOpen}
          aria-label="More table controls"
          className="lg:hidden inline-flex items-center justify-center rounded-[var(--radius-sm)] px-1.5 py-1 min-h-[30px] cursor-pointer"
          style={
            mobileMoreOpen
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
          title="Auto-Pass, Full Control, Undo, Guide, Concede & Leave"
        >
          <MoreVertical className="w-3.5 h-3.5" />
        </button>

        {mobileMoreOpen && (
          <div
            className="fixed inset-0 z-40 lg:hidden"
            onClick={() => setMobileMoreOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* Secondary Controls: Inline in exact original desktop order via `lg:contents`; clean popover on `<lg` */}
        <div
          className={
            mobileMoreOpen
              ? 'absolute right-2 top-full mt-1 z-50 w-52 rounded-[var(--radius-md)] border p-2 shadow-2xl flex flex-col gap-1.5 mtg-popover-panel lg:static lg:w-auto lg:p-0 lg:border-0 lg:shadow-none lg:bg-transparent lg:contents'
              : 'hidden lg:contents'
          }
        >
          {isPlaying && !isSpectator && (
            <>
              <button
                type="button"
                aria-pressed={Boolean(myPlayer?.autoPass)}
                onClick={() => {
                  onDispatchAction({ type: 'TOGGLE_AUTO_PASS', playerId: myPlayerId });
                  setMobileMoreOpen(false);
                }}
                className="lg:order-2 inline-flex items-center justify-between lg:justify-center gap-1.5 lg:gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 lg:px-2 lg:py-1 text-xs lg:text-[11px] font-medium whitespace-nowrap cursor-pointer w-full lg:w-auto"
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
                title="Auto-Pass: skips empty steps and opponent priority when you have no responses, while always stopping on Main 1, Combat (with creatures or instants), Main 2, and triggers"
              >
                Auto
              </button>

              <button
                type="button"
                aria-pressed={Boolean(myPlayer?.holdFullControl)}
                onClick={() => {
                  onDispatchAction({ type: 'TOGGLE_FULL_CONTROL', playerId: myPlayerId });
                  setMobileMoreOpen(false);
                }}
                className="lg:order-3 inline-flex items-center gap-1.5 lg:gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 lg:px-2 lg:py-1 text-xs lg:text-[11px] font-medium whitespace-nowrap cursor-pointer w-full lg:w-auto"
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
                <SlidersHorizontal className="w-3.5 h-3.5 lg:w-3 lg:h-3" />
                <span className="lg:hidden 2xl:inline">Hold</span>
              </button>
            </>
          )}

          {/* Undo Request */}
          {gameState.settings.allowUndo && isPlaying && !isSpectator && (
            <button
              type="button"
              disabled={!gameState.undoHistory || gameState.undoHistory.length === 0}
              onClick={() => {
                onDispatchAction({
                  type: 'REQUEST_UNDO',
                  playerId: myPlayerId,
                  reason: 'Requested rollback',
                });
                setMobileMoreOpen(false);
              }}
              className="lg:order-5 inline-flex items-center gap-1.5 lg:gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 lg:px-2 lg:py-1 text-xs lg:text-[11px] font-medium disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed w-full lg:w-auto"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
              title="Request host-approved undo"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span className="lg:hidden 2xl:inline">Undo</span>
            </button>
          )}

          {/* Interactive Guide Toggle */}
          {onOpenGuide && (
            <button
              type="button"
              data-tutorial-target="table-guide-btn"
              onClick={() => {
                setMobileMoreOpen(false);
                onOpenGuide();
              }}
              aria-label="Open Table Guide"
              title="Interactive Table Controls Guide"
              className="lg:order-7 inline-flex items-center gap-1.5 lg:gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 lg:px-2 lg:py-1 text-xs lg:text-[11px] font-medium cursor-pointer w-full lg:w-auto"
              style={
                guideOpen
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
            >
              <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Guide</span>
            </button>
          )}

          {/* Concede */}
          {isPlaying && !isSpectator && myPlayer && !myPlayer.eliminated && (
            confirmConcede ? (
              <div className="lg:order-8 inline-flex items-center gap-1 w-full lg:w-auto">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmConcede(false);
                    setMobileMoreOpen(false);
                    onDispatchAction({ type: 'CONCEDE', playerId: myPlayerId });
                  }}
                  className="flex-1 lg:flex-none inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-2 py-1.5 lg:py-1 text-xs lg:text-[11px] font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--status-damage)', color: '#0c0e12' }}
                >
                  <ShieldAlert className="w-3 h-3" />
                  Confirm
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmConcede(false)}
                  className="rounded-[var(--radius-sm)] px-2 lg:px-1.5 py-1.5 lg:py-1 text-xs lg:text-[11px] cursor-pointer"
                  style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                >
                  No
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmConcede(true)}
                className="lg:order-8 inline-flex items-center gap-1.5 lg:gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 lg:px-2 lg:py-1 text-xs lg:text-[11px] font-medium cursor-pointer w-full lg:w-auto"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-muted)',
                  border: '1px solid rgba(255, 255, 255, 0.08)',
                }}
                title="Concede the current match"
              >
                <Flag className="w-3.5 h-3.5" />
                <span className="lg:hidden 2xl:inline">Concede</span>
              </button>
            )
          )}

          {/* Leave Room */}
          <button
            type="button"
            onClick={() => {
              setMobileMoreOpen(false);
              onExitGame();
            }}
            className="lg:order-9 inline-flex items-center gap-1.5 lg:gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 lg:px-2 lg:py-1 text-xs lg:text-[11px] font-medium cursor-pointer w-full lg:w-auto"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
            title="Leave room and return to lobby"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="lg:hidden 2xl:inline">Leave</span>
          </button>
        </div>
      </div>
    </header>
  );
}
