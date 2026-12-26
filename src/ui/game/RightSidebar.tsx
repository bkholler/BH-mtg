import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Crosshair,
  Eye,
  FastForward,
  Layers,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  Send,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import {
  canPlayerSeeFaceDownCard,
  getEffectiveKeywords,
  getEffectiveManualBasePT,
  getEffectivePowerToughness,
  getEffectiveTypeLine,
  getManualCharacteristicsSummary,
  isManualTypeOverrideActive,
  isPhasedOut as isPermanentPhasedOut,
  type PriorityFlowState,
} from '@/engine';
import { KeywordBadgeStrip } from '@/ui/vfx';
import type { GameAction, GameLogCategory, GameState, StackItem } from '@/types';
import {
  AutomationBadge,
  formatTargetRef,
  getCardFullImageUrl,
  ManaPips,
  OracleTextView,
  STEP_LABELS,
} from './helpers';
import { getActiveCardFaceDisplay } from './manualPresets';
import {
  DEFAULT_PANEL_SIZES,
  PANEL_SIZE_BOUNDS,
  readStoredPanelSizes,
  useTablePanelLayout,
  type TablePanelLayoutApi,
} from './panelLayout';
import { ResizeHandle } from './ResizeHandle';

export type MobileSidebarTab = 'stack' | 'inspector' | 'log';

export interface RightSidebarProps {
  gameState: GameState;
  myPlayerId: string;
  canPassPriority: boolean;
  inspectedCardId: string | null;
  isPinned: boolean;
  mobileActiveTab?: MobileSidebarTab | null;
  onChangeMobileTab?: (tab: MobileSidebarTab | null) => void;
  onOpenCardActions?: (instanceId: string) => void;
  onTogglePin: (instanceId: string | null) => void;
  onInspectHover: (instanceId: string | null) => void;
  onHoverStackItem?: (item: StackItem | null) => void;
  isStackItemTargetable: (item: StackItem) => boolean;
  isStackItemTargeted: (stackItemId: string) => boolean;
  onTargetStackItem: (item: StackItem) => void;
  onStartPointArrowFromStack?: (item: StackItem) => void;
  onOpenTabletopAssist: () => void;
  priorityFlow?: PriorityFlowState;
  onResolveAllStack?: () => void;
  onCancelYield?: () => void;
  onYieldTriggerName?: (cardName: string) => void;
  onRemoveYieldTriggerName?: (cardName: string) => void;
  onDispatchAction: (action: GameAction) => void;
  /** Optional shared persistent panel layout controller (falls back to local hook if omitted). */
  panelLayout?: TablePanelLayoutApi;
  /** When true, sidebar operates strictly read-only (hiding Pass/Assist/Chat inputs). */
  isSpectator?: boolean;
}

type LogFilter = 'all' | 'cast' | 'combat' | 'manual' | 'chat';

const LOG_CATEGORY_COLORS: Record<GameLogCategory, string> = {
  system: 'var(--text-muted)',
  turn: 'var(--text-secondary)',
  cast: 'var(--accent-hover)',
  ability: 'var(--mana-u)',
  combat: 'var(--status-damage)',
  damage: 'var(--status-damage)',
  zone: 'var(--text-secondary)',
  manual: 'var(--status-warning)',
  chat: 'var(--status-buff)',
  undo: 'var(--status-warning)',
};

function formatMutedTriggerLabel(normalizedName: string): string {
  return normalizedName.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function RightSidebar({
  gameState,
  myPlayerId,
  canPassPriority,
  inspectedCardId,
  isPinned,
  mobileActiveTab = null,
  onChangeMobileTab,
  onOpenCardActions,
  onTogglePin,
  onInspectHover,
  onHoverStackItem,
  isStackItemTargetable,
  isStackItemTargeted,
  onTargetStackItem,
  onStartPointArrowFromStack,
  onOpenTabletopAssist,
  priorityFlow,
  onResolveAllStack,
  onCancelYield,
  onYieldTriggerName,
  onRemoveYieldTriggerName,
  onDispatchAction,
  panelLayout,
  isSpectator = false,
}: RightSidebarProps): React.JSX.Element {
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const internalLayout = useTablePanelLayout(!panelLayout);
  const layout = panelLayout ?? internalLayout;
  const { sizes } = layout;
  const [localResizing, setLocalResizing] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const isLogCollapsed = sizes.logHeight <= 44;
  const isLogExpanded = sizes.logHeight >= 220;

  const handleResizeStateChange = useCallback(
    (active: boolean) => {
      setLocalResizing(active);
      layout.setIsResizing(active);
    },
    [layout],
  );

  const cycleLogHeight = () => {
    const nextHeight = sizes.logHeight <= 44 ? 180 : sizes.logHeight < 220 ? 290 : 38;
    layout.setPanelSize('logHeight', nextHeight);
  };

  // Stack rendered LIFO (top of stack first!)
  const lifoStack = useMemo(() => [...gameState.stack].reverse(), [gameState.stack]);
  const showEmptyStackBody = lifoStack.length === 0 && sizes.stackEmptyExpanded;

  const handleStackResizePreview = useCallback(
    (next: number) => {
      if (lifoStack.length > 0) {
        layout.previewPanelSize('stackHeight', next);
        return;
      }
      if (!sizes.stackEmptyExpanded) {
        if (next <= PANEL_SIZE_BOUNDS.stackHeight.min) return;
        layout.previewPatch({ stackHeight: next, stackEmptyExpanded: true });
        return;
      }
      if (next <= PANEL_SIZE_BOUNDS.stackHeight.min) {
        layout.previewPatch({
          stackHeight: DEFAULT_PANEL_SIZES.stackHeight,
          stackEmptyExpanded: false,
        });
        return;
      }
      layout.previewPatch({ stackHeight: next, stackEmptyExpanded: true });
    },
    [layout, lifoStack.length, sizes.stackEmptyExpanded],
  );

  const handleStackResizeCommit = useCallback(
    (finalVal: number) => {
      if (lifoStack.length > 0) {
        layout.commitPanelSize('stackHeight', finalVal);
        return;
      }
      if (finalVal <= PANEL_SIZE_BOUNDS.stackHeight.min) {
        if (sizes.stackEmptyExpanded || readStoredPanelSizes().stackEmptyExpanded) {
          layout.updateSizes({
            stackHeight: DEFAULT_PANEL_SIZES.stackHeight,
            stackEmptyExpanded: false,
          });
        }
        return;
      }
      layout.updateSizes({ stackHeight: finalVal, stackEmptyExpanded: true });
    },
    [layout, lifoStack.length, sizes.stackEmptyExpanded],
  );

  // Inspected card instance
  const inspectedInstance = inspectedCardId ? gameState.cards[inspectedCardId] : undefined;
  const inspectedPt = inspectedInstance
    ? getEffectivePowerToughness(gameState, inspectedInstance.instanceId)
    : null;
  const inspectedKeywords = inspectedInstance
    ? getEffectiveKeywords(gameState, inspectedInstance.instanceId)
    : [];

  // Filter game log
  const filteredLog = useMemo(() => {
    const entries = gameState.log;
    if (logFilter === 'all') return entries.slice(-80);
    if (logFilter === 'cast') {
      return entries.filter((e) => e.category === 'cast' || e.category === 'ability').slice(-80);
    }
    if (logFilter === 'combat') {
      return entries.filter((e) => e.category === 'combat' || e.category === 'damage').slice(-80);
    }
    if (logFilter === 'manual') {
      return entries.filter((e) => e.category === 'manual' || e.isManualOverride || e.category === 'undo').slice(-80);
    }
    return entries.filter((e) => e.category === 'chat').slice(-80);
  }, [gameState.log, logFilter]);

  useEffect(() => {
    if (logEndRef.current && typeof logEndRef.current.scrollIntoView === 'function') {
      logEndRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [filteredLog.length]);

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = chatInput.trim();
    if (!trimmed) return;
    onDispatchAction({
      type: 'SEND_CHAT',
      playerId: myPlayerId,
      message: trimmed,
    });
    setChatInput('');
  };

  const isMobileSheetOpen = mobileActiveTab !== null;
  const showMobileStack = mobileActiveTab === 'stack';
  const showMobileInspector = mobileActiveTab === 'inspector';
  const showMobileLog = mobileActiveTab === 'log';

  return (
    <>
      {/* Mobile / Tablet Slide-Over Sheet Backdrop (<lg only) */}
      {isMobileSheetOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px] lg:hidden"
          onClick={() => onChangeMobileTab?.(null)}
          aria-hidden="true"
        />
      )}

      <aside
        aria-label="Stack, Card Inspector and Game Log"
        className={`${
          isMobileSheetOpen
            ? 'fixed inset-x-0 bottom-0 z-50 h-[74dvh] max-h-[84dvh] rounded-t-2xl border-t shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:h-dvh sm:max-h-none sm:w-[360px] sm:rounded-t-none sm:border-t-0 sm:border-l flex'
            : 'hidden lg:flex'
        } lg:relative lg:inset-auto lg:z-auto lg:h-auto lg:max-h-none lg:rounded-none lg:shadow-none lg:border-t-0 lg:border-l w-full mtg-right-sidebar shrink-0 flex-col min-h-0 overflow-hidden ${
          localResizing ? 'select-none' : ''
        }`}
        style={
          {
            '--sidebar-w': `${sizes.sidebarWidth}px`,
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          } as React.CSSProperties
        }
      >
        {/* Mobile Sheet Drag Handle & Quick Tab Switcher (<lg when sheet is open) */}
        {isMobileSheetOpen && (
          <div
            className="flex lg:hidden items-center justify-between gap-1.5 px-2.5 py-2 border-b shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center gap-1 flex-1 min-w-0">
              {(
                [
                  { id: 'stack' as const, label: 'Stack', count: gameState.stack.length },
                  { id: 'inspector' as const, label: 'Inspector', count: 0 },
                  { id: 'log' as const, label: 'Log & Chat', count: 0 },
                ]
              ).map((tab) => {
                const active = mobileActiveTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => onChangeMobileTab?.(tab.id)}
                    className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[11px] font-semibold flex-1 cursor-pointer whitespace-nowrap"
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--accent-primary)',
                            color: '#ffffff',
                          }
                        : {
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-secondary)',
                            border: '1px solid var(--border-subtle)',
                          }
                    }
                  >
                    <span>{tab.label}</span>
                    {tab.count > 0 && (
                      <span
                        className="rounded-full px-1.5 py-0.2 font-mono text-[10px] font-bold"
                        style={{
                          backgroundColor: active ? 'rgba(0,0,0,0.28)' : 'var(--accent-primary)',
                          color: '#ffffff',
                        }}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => onChangeMobileTab?.(null)}
              aria-label="Close sidebar panel"
              className="inline-flex items-center justify-center rounded-[var(--radius-sm)] p-1.5 cursor-pointer shrink-0"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

      {/* Draggable Left-Edge Sidebar Width Splitter */}
      <ResizeHandle
        orientation="vertical"
        variant="edge-left"
        label="Resize sidebar width"
        title="Drag left or right to resize Inspector sidebar"
        value={sizes.sidebarWidth}
        min={PANEL_SIZE_BOUNDS.sidebarWidth.min}
        max={PANEL_SIZE_BOUNDS.sidebarWidth.max}
        direction={-1}
        onChange={(next) => layout.previewPanelSize('sidebarWidth', next)}
        onCommit={(finalVal) => layout.commitPanelSize('sidebarWidth', finalVal)}
        onReset={() => layout.resetPanelSize('sidebarWidth')}
        onDragStateChange={handleResizeStateChange}
      />

      {/* 1. LIFO STACK PANEL (Compact 1-line bar when empty; resizable when spells hit the stack) */}
      <div
        className={`border-b flex-col shrink-0 ${
          isMobileSheetOpen
            ? showMobileStack
              ? 'flex mtg-right-sidebar-panel-mobile-fill border-b-0 lg:border-b'
              : 'hidden lg:flex'
            : 'flex'
        }`}
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-1.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderBottom:
              lifoStack.length > 0 || showEmptyStackBody
                ? '1px solid var(--border-subtle)'
                : undefined,
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-hover)' }} />
            <h2 className="text-xs font-semibold uppercase tracking-wide truncate" style={{ color: 'var(--text-primary)' }}>
              The Stack (LIFO)
            </h2>
            <span
              className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold shrink-0"
              style={{
                backgroundColor: gameState.stack.length > 0 ? 'var(--accent-primary)' : 'var(--bg-surface)',
                color: gameState.stack.length > 0 ? '#fff' : 'var(--text-muted)',
              }}
            >
              {gameState.stack.length}
            </span>
            {lifoStack.length === 0 && (
              <span className="text-[11px] ml-1 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                · Empty
              </span>
            )}
          </div>
          {gameState.stack.length > 0 && canPassPriority && !isSpectator && (
            <div className="flex items-center gap-1 shrink-0">
              {gameState.settings.rulesMode !== 'full_manual' && onResolveAllStack && (
                <button
                  type="button"
                  data-testid="stack-resolve-all-btn"
                  onClick={() => {
                    if (priorityFlow?.yieldMode === 'resolve_stack') {
                      onCancelYield?.();
                    } else {
                      onResolveAllStack();
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap cursor-pointer transition-colors hover:brightness-110"
                  style={
                    priorityFlow?.yieldMode === 'resolve_stack'
                      ? {
                          backgroundColor: 'rgba(251, 191, 36, 0.22)',
                          color: 'var(--status-warning)',
                          border: '1px solid rgba(251, 191, 36, 0.5)',
                        }
                      : {
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                        }
                  }
                  title={
                    priorityFlow?.yieldMode === 'resolve_stack'
                      ? 'Cancel Resolve All (Esc)'
                      : 'Pass priority repeatedly until the current stack empties (cancels if an opponent responds)'
                  }
                >
                  <FastForward className="w-3 h-3 shrink-0" />
                  {priorityFlow?.yieldMode === 'resolve_stack' ? 'Resolving…' : 'Resolve All'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId })}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#fff',
                }}
              >
                <Check className="w-3 h-3 shrink-0" />
                Pass / Resolve
              </button>
            </div>
          )}
        </div>

        {/* Removable Always-Yield Trigger Chips (bottom of Stack header) */}
        {!isSpectator && priorityFlow && priorityFlow.yieldedTriggerNames.length > 0 && (
          <div
            data-testid="yielded-triggers-bar"
            className="flex flex-wrap items-center gap-1 px-2.5 py-1 border-b"
            style={{
              backgroundColor: 'rgba(251, 191, 36, 0.08)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            {priorityFlow.yieldedTriggerNames.map((name) => {
              const display = formatMutedTriggerLabel(name);
              return (
                <span
                  key={name}
                  className="inline-flex items-center gap-1 max-w-full rounded-full px-2 py-0.5 text-[10px] font-medium border"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.14)',
                    borderColor: 'rgba(251, 191, 36, 0.4)',
                    color: 'var(--status-warning)',
                  }}
                >
                  <VolumeX className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">Muted: {display}</span>
                  {onRemoveYieldTriggerName && (
                    <button
                      type="button"
                      onClick={() => onRemoveYieldTriggerName(name)}
                      aria-label={`Remove muted trigger ${display}`}
                      className="rounded-full p-1 sm:p-0.5 shrink-0 hover:bg-white/15 cursor-pointer"
                      style={{ color: 'inherit' }}
                      title={`Stop automatically yielding to ${display} triggers`}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {lifoStack.length === 0 && showMobileStack && (
          <div className="lg:hidden flex-1 flex items-center justify-center px-4 py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            The stack is empty. Cast spells or activate abilities to see them resolve here in LIFO order.
          </div>
        )}

        {showEmptyStackBody && (
          <div
            data-testid="stack-panel-body"
            className="hidden lg:flex items-center justify-center px-3 py-2 text-center text-[11px] overflow-y-auto lg:max-h-[38vh]"
            style={{ height: `${sizes.stackHeight}px`, color: 'var(--text-muted)' }}
          >
            The stack is empty.
          </div>
        )}

        {lifoStack.length > 0 && (
        <div
          data-testid="stack-panel-body"
          className={`overflow-y-auto lg:max-h-[38vh] p-2 space-y-1.5 ${
            showMobileStack ? 'mtg-right-sidebar-panel-mobile-fill' : ''
          }`}
          style={{ height: `${sizes.stackHeight}px` }}
        >
          {lifoStack.map((item, idx) => {
              const isTop = idx === 0;
              const chainNumber = lifoStack.length - idx;
              const controller = gameState.players.find((p) => p.id === item.controllerId);
              const needsAssist =
                item.requiresManualResolution ||
                item.automationTier === 'manual' ||
                item.automationTier === 'partial';
              const targetable = isStackItemTargetable(item);
              const targeted = isStackItemTargeted(item.id);

              return (
                <div
                  key={item.id}
                  data-stack-id={item.id}
                  data-card-id={item.sourceInstanceId}
                  onMouseEnter={() => {
                    onInspectHover(item.sourceInstanceId);
                    onHoverStackItem?.(item);
                  }}
                  onMouseLeave={() => {
                    onInspectHover(null);
                    onHoverStackItem?.(null);
                  }}
                  onClick={() => {
                    if (targetable) {
                      onTargetStackItem(item);
                    } else {
                      onTogglePin(item.sourceInstanceId);
                    }
                  }}
                  className="rounded-[var(--radius-sm)] border p-2 space-y-1.5 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: isTop ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                    borderColor: targeted
                      ? 'var(--status-warning)'
                      : targetable
                        ? 'var(--accent-hover)'
                        : isTop
                          ? 'var(--border-strong)'
                          : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="rounded px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase"
                          style={
                            isTop
                              ? {
                                  backgroundColor: 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.22))',
                                  color: 'var(--accent-hover)',
                                  border: '1px solid var(--mtg-accent-border, rgba(59, 130, 246, 0.4))',
                                }
                              : {
                                  backgroundColor: 'rgba(255, 255, 255, 0.06)',
                                  color: 'var(--text-muted)',
                                }
                          }
                        >
                          #{chainNumber}
                          {isTop ? ' · Resolves Next' : ''}
                        </span>
                        <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                          {item.cardName}
                        </span>
                        {item.xValue !== undefined && (
                          <span className="font-mono text-[10px]" style={{ color: 'var(--status-warning)' }}>
                            (X={item.xValue})
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {item.kind === 'spell'
                          ? 'Spell'
                          : item.kind === 'activated_ability'
                            ? 'Activated Ability'
                            : 'Triggered Ability'}{' '}
                        · {controller?.name ?? 'Player'}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {!isSpectator &&
                        item.kind === 'triggered_ability' &&
                        gameState.settings.rulesMode !== 'full_manual' &&
                        onYieldTriggerName && (() => {
                          const normalized = item.cardName.trim().toLowerCase();
                          const isYielded = Boolean(
                            priorityFlow?.yieldedTriggerNames.includes(normalized),
                          );
                          return (
                            <button
                              type="button"
                              aria-pressed={isYielded}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isYielded) {
                                  onRemoveYieldTriggerName?.(item.cardName);
                                } else {
                                  onYieldTriggerName(item.cardName);
                                }
                              }}
                              aria-label={
                                isYielded
                                  ? `Stop yielding to ${item.cardName}`
                                  : `Always yield to ${item.cardName}`
                              }
                              title={
                                isYielded
                                  ? `Currently auto-yielding to ${item.cardName} — click to stop`
                                  : `Always yield to ${item.cardName} triggers for this match`
                              }
                              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9px] font-semibold cursor-pointer transition-colors hover:brightness-115"
                              style={
                                isYielded
                                  ? {
                                      backgroundColor: 'rgba(251, 191, 36, 0.24)',
                                      color: 'var(--status-warning)',
                                      border: '1px solid rgba(251, 191, 36, 0.55)',
                                    }
                                  : {
                                      backgroundColor: 'var(--bg-surface)',
                                      color: 'var(--text-secondary)',
                                      border: '1px solid var(--border-subtle)',
                                    }
                              }
                            >
                              <VolumeX className="w-2.5 h-2.5" aria-hidden="true" />
                              {isYielded ? 'Yielded' : 'Yield'}
                            </button>
                          );
                        })()}
                      {targetable && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold uppercase"
                          style={{
                            backgroundColor: targeted ? 'var(--status-warning)' : 'var(--accent-primary)',
                            color: '#0c0e12',
                          }}
                        >
                          <Crosshair className="w-2.5 h-2.5" />
                          {targeted ? 'Targeted' : 'Target'}
                        </span>
                      )}
                      <AutomationBadge tier={item.automationTier} compact />
                      {onStartPointArrowFromStack && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onStartPointArrowFromStack(item);
                          }}
                          className="p-0.5 rounded hover:bg-white/10 cursor-pointer"
                          style={{ color: 'var(--accent-hover)' }}
                          title={`Point arrow from ${item.cardName}`}
                          aria-label={`Point arrow from ${item.cardName}`}
                        >
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {item.targets.length > 0 && (
                    <div className="text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                      Targets:{' '}
                      <strong style={{ color: 'var(--text-primary)' }}>
                        {item.targets.map((t) => formatTargetRef(gameState, t)).join(', ')}
                      </strong>
                    </div>
                  )}

                  {item.abilityText && (
                    <p className="text-[10px] line-clamp-2" style={{ color: 'var(--text-secondary)' }}>
                      {item.abilityText}
                    </p>
                  )}

                  {/* Tabletop Assist & Stack Copy actions (available on ANY stack item in full_manual or top assist item!) */}
                  {!isSpectator &&
                    (gameState.settings.rulesMode === 'full_manual' || (isTop && needsAssist)) && (
                    <div className="flex flex-wrap items-center gap-1 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      {isTop && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenTabletopAssist();
                          }}
                          className="flex-1 inline-flex items-center justify-center gap-1 rounded px-2 py-1 text-[10px] font-semibold cursor-pointer"
                          style={{
                            backgroundColor: 'rgba(251, 191, 36, 0.18)',
                            color: 'var(--status-warning)',
                            border: '1px solid rgba(251, 191, 36, 0.45)',
                          }}
                        >
                          <Wrench className="w-3 h-3" />
                          Resolve with Tabletop Assist
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_CLONE_PERMANENT',
                            playerId: myPlayerId,
                            stackItemId: item.id,
                            controllerId: myPlayerId,
                          });
                        }}
                        className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[10px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: 'rgba(59, 130, 246, 0.16)',
                          color: 'var(--accent-hover)',
                          border: '1px solid rgba(59, 130, 246, 0.35)',
                        }}
                        title="Copy this spell or ability onto the stack"
                      >
                        <Copy className="w-2.5 h-2.5" />
                        Copy
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_RESOLVE_TOP_STACK',
                            playerId: myPlayerId,
                            mode: 'resolve',
                            stackItemId: item.id,
                          });
                        }}
                        className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--status-success)',
                          border: '1px solid var(--border-subtle)',
                        }}
                        title="Force-resolve this item off stack"
                      >
                        Done
                      </button>
                      {gameState.settings.rulesMode === 'full_manual' && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDispatchAction({
                                type: 'MANUAL_RESOLVE_TOP_STACK',
                                playerId: myPlayerId,
                                mode: 'counter',
                                stackItemId: item.id,
                              });
                            }}
                            className="rounded px-1.5 py-1 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              color: 'var(--status-damage)',
                              border: '1px solid var(--border-subtle)',
                            }}
                            title="Counter this item (put into graveyard)"
                          >
                            Counter
                          </button>
                          {item.kind === 'spell' && !item.isCopy && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onDispatchAction({
                                  type: 'MANUAL_RESOLVE_TOP_STACK',
                                  playerId: myPlayerId,
                                  mode: 'to_hand',
                                  stackItemId: item.id,
                                });
                              }}
                              className="rounded px-1.5 py-1 text-[10px] font-medium cursor-pointer"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--text-secondary)',
                                border: '1px solid var(--border-subtle)',
                              }}
                              title="Return this spell to owner's hand (Narset's Reversal / Remand)"
                            >
                              Hand
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
        </div>
        )}
      </div>

      {/* Draggable Stack <-> Inspector Horizontal Resize Handle (always available on desktop lg+) */}
      <ResizeHandle
        orientation="horizontal"
        variant="bar"
        label="Resize stack height"
        title="Drag up or down to resize Stack panel"
        value={
          lifoStack.length === 0 && !sizes.stackEmptyExpanded
            ? PANEL_SIZE_BOUNDS.stackHeight.min
            : sizes.stackHeight
        }
        min={PANEL_SIZE_BOUNDS.stackHeight.min}
        max={PANEL_SIZE_BOUNDS.stackHeight.max}
        direction={1}
        getStartValue={() =>
          lifoStack.length === 0 && !sizes.stackEmptyExpanded
            ? PANEL_SIZE_BOUNDS.stackHeight.min
            : sizes.stackHeight
        }
        onChange={handleStackResizePreview}
        onCommit={handleStackResizeCommit}
        onReset={() => layout.resetPanelSize('stackHeight')}
        onDragStateChange={handleResizeStateChange}
        className="border-t-0"
      />

      {/* 2. HERO CARD INSPECTOR PANEL (Dominant resizable card zoom & full Oracle text) */}
      <div
        className={`flex-1 min-h-[140px] flex-col overflow-hidden ${
          isMobileSheetOpen ? (showMobileInspector ? 'flex' : 'hidden lg:flex') : 'flex'
        }`}
      >
        <div
          className="flex items-center justify-between px-3 py-1.5 border-b shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
            <h2 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-primary)' }}>
              Card Inspector
            </h2>
          </div>
          {inspectedInstance && (
            <div className="flex items-center gap-1">
              {onOpenCardActions && (
                <button
                  type="button"
                  onClick={() => onOpenCardActions(inspectedInstance.instanceId)}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.14)',
                    color: 'var(--status-warning)',
                    border: '1px solid rgba(251, 191, 36, 0.4)',
                  }}
                  title="Open Cockatrice card actions menu"
                >
                  <MoreHorizontal className="w-3 h-3" />
                  Actions
                </button>
              )}
              <button
                type="button"
                onClick={() => onTogglePin(isPinned ? null : inspectedInstance.instanceId)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
                style={{
                  backgroundColor: isPinned
                    ? 'var(--mtg-accent-soft-bg, rgba(59, 130, 246, 0.16))'
                    : 'var(--bg-surface)',
                  color: isPinned ? 'var(--accent-hover)' : 'var(--text-muted)',
                  border: `1px solid ${isPinned ? 'var(--mtg-accent-border, var(--border-subtle))' : 'var(--border-subtle)'}`,
                }}
                title={isPinned ? 'Unpin card' : 'Pin card'}
              >
                {isPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
                {isPinned ? 'Pinned' : 'Hover'}
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 min-h-0 p-2.5 overflow-y-auto">
          {!inspectedInstance ? (
            <div className="text-center py-8 text-xs" style={{ color: 'var(--text-muted)' }}>
              Hover or click any card on the table, hand, or stack to inspect full Scryfall art &amp; Oracle text.
            </div>
          ) : (() => {
            const isHiddenFaceDown =
              Boolean(inspectedInstance.faceDown) &&
              !canPlayerSeeFaceDownCard(gameState, inspectedInstance, myPlayerId);
            const isHiddenNonBf = isHiddenFaceDown && inspectedInstance.zone !== 'battlefield';
            const face = getActiveCardFaceDisplay(inspectedInstance);
            const fullImg = isHiddenFaceDown
              ? undefined
              : getCardFullImageUrl(inspectedInstance.card, face.faceIndex);
            const attachedCard = inspectedInstance.attachedTo
              ? gameState.cards[inspectedInstance.attachedTo]
              : undefined;
            const attachedLabel = inspectedInstance.attachedTo
              ? attachedCard
                ? attachedCard.faceDown && !canPlayerSeeFaceDownCard(gameState, attachedCard, myPlayerId)
                  ? 'Face-Down (2/2)'
                  : getActiveCardFaceDisplay(attachedCard).name
                : gameState.players.find((p) => p.id === inspectedInstance.attachedTo)?.name ?? null
              : null;
            const isPhasedOut = isPermanentPhasedOut(inspectedInstance);
            const effTypeLine = getEffectiveTypeLine(inspectedInstance, gameState.turnNumber);
            const hasManualTypeOverride = isManualTypeOverrideActive(inspectedInstance, gameState.turnNumber);
            const charSummary = getManualCharacteristicsSummary(inspectedInstance, gameState.turnNumber);
            const activeManualBase = getEffectiveManualBasePT(inspectedInstance, gameState.turnNumber);
            const isStolen = inspectedInstance.ownerId !== inspectedInstance.controllerId;
            const ownerName = gameState.players.find((p) => p.id === inspectedInstance.ownerId)?.name;
            const controllerName = gameState.players.find((p) => p.id === inspectedInstance.controllerId)?.name;

            return (
            <div className="space-y-2.5">
              {/* Crisp Full Scryfall Card Preview (scales cleanly with sidebar width & resizable preview height) */}
              {fullImg && (
                <div className="space-y-1">
                  <div
                    data-testid="inspector-card-preview"
                    className="flex justify-center"
                    style={
                      {
                        '--inspector-img-max-h': `${sizes.inspectorImageMaxHeight}px`,
                      } as React.CSSProperties
                    }
                  >
                    <img
                      data-testid="inspector-preview-image"
                      src={fullImg}
                      alt={face.name}
                      draggable={false}
                      className="w-auto max-w-[min(100%,460px)] max-h-[260px] h-auto rounded-[9px] border shadow-xl object-contain mtg-inspector-preview-img"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    />
                  </div>
                  <ResizeHandle
                    orientation="horizontal"
                    variant="subtle-bar"
                    label="Resize card preview height"
                    title="Drag down or up to resize Card Inspector preview image"
                    value={sizes.inspectorImageMaxHeight}
                    min={PANEL_SIZE_BOUNDS.inspectorImageMaxHeight.min}
                    max={PANEL_SIZE_BOUNDS.inspectorImageMaxHeight.max}
                    direction={1}
                    onChange={(next) => layout.previewPanelSize('inspectorImageMaxHeight', next)}
                    onCommit={(finalVal) => layout.commitPanelSize('inspectorImageMaxHeight', finalVal)}
                    onReset={() => layout.resetPanelSize('inspectorImageMaxHeight')}
                    onDragStateChange={handleResizeStateChange}
                  />
                </div>
              )}

              {/* Crisp Card Metadata */}
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold leading-snug" style={{ color: 'var(--text-primary)' }}>
                    {isHiddenFaceDown
                      ? isHiddenNonBf
                        ? 'Face-Down Card (Hidden)'
                        : 'Face-Down Creature (2/2)'
                      : face.name}
                  </h3>
                  {!isHiddenFaceDown && <ManaPips manaCost={face.manaCost} size="sm" />}
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {isHiddenFaceDown
                      ? isHiddenNonBf
                        ? 'Private face-down card'
                        : hasManualTypeOverride
                          ? effTypeLine
                          : 'Creature — Face-Down'
                      : effTypeLine}
                  </span>
                  <AutomationBadge tier={inspectedInstance.automationTier} />
                </div>

                <div className="text-[11px] font-mono flex flex-wrap gap-x-1.5 gap-y-0.5" style={{ color: 'var(--text-muted)' }}>
                  <span>Zone: {inspectedInstance.zone}</span>
                  {isStolen && ownerName && controllerName && (
                    <span style={{ color: '#c4b5fd' }}>
                      · Owner: {ownerName} (Ctrl: {controllerName})
                    </span>
                  )}
                  {inspectedInstance.isCommander && <span>· Commander</span>}
                  {inspectedInstance.isToken && <span>· Token</span>}
                  {inspectedInstance.faceDown && (
                    <span style={{ color: '#c4b5fd' }}>
                      {inspectedInstance.zone === 'battlefield' ? '· Face-Down (2/2)' : '· Face-Down'}
                    </span>
                  )}
                  {isPhasedOut && <span style={{ color: '#7dd3fc' }}>· Phased Out</span>}
                  {inspectedInstance.cantUntapNextUntap && <span style={{ color: '#7dd3fc' }}>· Doesn&apos;t Untap</span>}
                  {attachedLabel && <span style={{ color: '#93c5fd' }}>· Attached to {attachedLabel}</span>}
                  {charSummary.colorBadge && (
                    <span style={{ color: '#fbcfe8' }}>· {charSummary.colorBadge}</span>
                  )}
                </div>

                {charSummary.abilitiesRemoved && (
                  <div
                    className="rounded px-2 py-1 text-[11px] font-semibold"
                    style={{
                      backgroundColor: 'rgba(248, 113, 113, 0.16)',
                      color: '#fecdd3',
                      border: '1px solid rgba(248, 113, 113, 0.4)',
                    }}
                  >
                    Loses all abilities
                    {charSummary.abilitiesRemovedUntilEot ? ' (until end of turn)' : ''}
                  </div>
                )}

                {!isHiddenFaceDown && inspectedInstance.note && (
                  <div
                    className="rounded px-2 py-1 text-[11px] font-medium"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.14)',
                      color: '#fde68a',
                      border: '1px solid rgba(251, 191, 36, 0.35)',
                    }}
                  >
                    Note: {inspectedInstance.note}
                  </div>
                )}

                {/* Effective P/T Breakdown */}
                {inspectedPt && !isHiddenNonBf && (
                  <div
                    className="rounded px-2.5 py-1.5 text-xs font-mono flex items-center justify-between gap-2"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>
                      {activeManualBase.basePower !== undefined ||
                      activeManualBase.baseToughness !== undefined
                        ? 'Base Override'
                        : 'Base'}{' '}
                      {inspectedPt.basePower}/{inspectedPt.baseToughness}
                      {inspectedInstance.damageMarked > 0
                        ? ` · ${inspectedInstance.damageMarked} dmg`
                        : ''}
                    </span>
                    <strong
                      className="text-sm"
                      style={{
                        color: inspectedPt.isDamaged
                          ? 'var(--status-damage)'
                          : inspectedPt.isBuffed
                            ? 'var(--status-buff)'
                            : 'var(--text-primary)',
                      }}
                    >
                      {inspectedPt.power}/{inspectedPt.toughness}
                    </strong>
                  </div>
                )}
              </div>

              {/* Effective Keywords (Full accessible SVG badges from @/ui/vfx) */}
              {!isHiddenFaceDown && inspectedKeywords.length > 0 && (
                <KeywordBadgeStrip keywords={inspectedKeywords} />
              )}

              {/* Compact Always-Visible Oracle Text */}
              <div
                className="rounded-[var(--radius-sm)] p-2 text-[11px] leading-snug border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {isHiddenFaceDown ? (
                  <span style={{ color: 'var(--text-muted)' }}>
                    {isHiddenNonBf ? 'Private face-down card.' : 'Face-down 2/2 creature with no abilities.'}
                  </span>
                ) : face.oracleText ? (
                  <div className={charSummary.abilitiesRemoved ? 'opacity-45 line-through' : ''}>
                    <OracleTextView text={face.oracleText} />
                  </div>
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>No rules text.</span>
                )}
              </div>
            </div>
            );
          })()}
        </div>
      </div>

      {/* Draggable Inspector <-> Game Log Horizontal Resize Handle */}
      <ResizeHandle
        orientation="horizontal"
        variant="bar"
        label="Resize game log height"
        title="Drag up or down to resize Game Log"
        value={sizes.logHeight}
        min={PANEL_SIZE_BOUNDS.logHeight.min}
        max={PANEL_SIZE_BOUNDS.logHeight.max}
        direction={-1}
        onChange={(next) => layout.previewPanelSize('logHeight', next)}
        onCommit={(finalVal) => layout.commitPanelSize('logHeight', finalVal)}
        onReset={() => layout.resetPanelSize('logHeight')}
        onDragStateChange={handleResizeStateChange}
      />

      {/* 3. ULTRA-COMPACT RESIZABLE GAME LOG + TABLE CHAT PANEL */}
      <div
        className={`flex-col overflow-hidden shrink-0 lg:max-h-[42vh] ${
          isMobileSheetOpen
            ? showMobileLog
              ? 'flex mtg-right-sidebar-panel-mobile-fill'
              : 'hidden lg:flex'
            : 'flex'
        }`}
        style={{ height: `${sizes.logHeight}px` }}
      >
        <div
          className="flex items-center justify-between gap-1 px-2.5 py-1 border-b shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-1.5">
            <MessageSquare className="w-3 h-3" style={{ color: 'var(--text-secondary)' }} />
            <h2 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-primary)' }}>
              Log
            </h2>
            <button
              type="button"
              onClick={cycleLogHeight}
              className="hidden lg:inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
              title="Cycle Game Log size (Hidden / Compact / Expanded) or drag the divider bar"
            >
              {isLogCollapsed ? (
                <ChevronUp className="w-3 h-3" />
              ) : isLogExpanded ? (
                <ChevronDown className="w-3 h-3" />
              ) : (
                <ChevronUp className="w-3 h-3" />
              )}
              {isLogCollapsed ? 'Show' : isLogExpanded ? 'Hide' : 'Expand'}
            </button>
          </div>
          <div className="flex items-center gap-1">
            {(['all', 'cast', 'combat', 'manual', 'chat'] as LogFilter[]).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setLogFilter(f)}
                className="rounded px-1.5 py-0.5 text-[10px] capitalize cursor-pointer"
                style={
                  logFilter === f
                    ? {
                        backgroundColor: 'var(--accent-primary)',
                        color: '#fff',
                      }
                    : {
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-muted)',
                      }
                }
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        {/* Log Entries */}
        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-1.5 text-[11px]">
          {filteredLog.length === 0 ? (
            <div className="text-center py-6 text-[11px]" style={{ color: 'var(--text-muted)' }}>
              No log entries yet.
            </div>
          ) : (
            filteredLog.map((entry) => {
              const dotColor = LOG_CATEGORY_COLORS[entry.category] ?? 'var(--text-muted)';
              return (
                <div key={entry.id} className="flex items-start gap-2 leading-snug">
                  <span
                    className="w-1.5 h-1.5 rounded-full mt-1.5 shrink-0"
                    style={{ backgroundColor: dotColor }}
                  />
                  <div className="min-w-0 flex-1">
                    <span className="font-mono text-[9px] mr-1.5" style={{ color: 'var(--text-muted)' }}>
                      T{entry.turn}·{STEP_LABELS[entry.step]}
                    </span>
                    {entry.isManualOverride && (
                      <span
                        className="rounded px-1 py-0.2 text-[9px] font-semibold uppercase mr-1"
                        style={{
                          backgroundColor: 'rgba(251, 191, 36, 0.16)',
                          color: 'var(--status-warning)',
                        }}
                      >
                        Assist
                      </span>
                    )}
                    <span style={{ color: entry.category === 'chat' ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                      {entry.message}
                    </span>
                  </div>
                </div>
              );
            })
          )}
          <div ref={logEndRef} />
        </div>

        {/* Table Chat Form (hidden in read-only Spectator Mode) */}
        {!isSpectator && (
          <form
            onSubmit={handleSendChat}
            className="flex items-center gap-1.5 px-2 py-1.5 border-t shrink-0"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Table chat..."
              className="flex-1 rounded-[var(--radius-sm)] px-2 py-1 text-xs outline-none"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-subtle)',
              }}
            />
            <button
              type="submit"
              disabled={!chatInput.trim()}
              className="inline-flex items-center justify-center rounded-[var(--radius-sm)] p-1 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
              title="Send chat message"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        )}
      </div>
    </aside>
    </>
  );
}
