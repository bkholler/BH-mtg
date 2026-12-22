import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  Layers,
  MessageSquare,
  Pin,
  PinOff,
  Send,
  Wrench,
} from 'lucide-react';
import { getEffectiveKeywords, getEffectivePowerToughness } from '@/engine';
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

export interface RightSidebarProps {
  gameState: GameState;
  myPlayerId: string;
  canPassPriority: boolean;
  inspectedCardId: string | null;
  isPinned: boolean;
  onTogglePin: (instanceId: string | null) => void;
  onInspectHover: (instanceId: string | null) => void;
  onHoverStackItem?: (item: StackItem | null) => void;
  isStackItemTargetable: (item: StackItem) => boolean;
  isStackItemTargeted: (stackItemId: string) => boolean;
  onTargetStackItem: (item: StackItem) => void;
  onOpenTabletopAssist: () => void;
  onDispatchAction: (action: GameAction) => void;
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

export function RightSidebar({
  gameState,
  myPlayerId,
  canPassPriority,
  inspectedCardId,
  isPinned,
  onTogglePin,
  onInspectHover,
  onHoverStackItem,
  isStackItemTargetable,
  isStackItemTargeted,
  onTargetStackItem,
  onOpenTabletopAssist,
  onDispatchAction,
}: RightSidebarProps): React.JSX.Element {
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [logExpanded, setLogExpanded] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const logEndRef = useRef<HTMLDivElement | null>(null);

  // Stack rendered LIFO (top of stack first!)
  const lifoStack = useMemo(() => [...gameState.stack].reverse(), [gameState.stack]);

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

  return (
    <aside
      aria-label="Stack, Card Inspector and Game Log"
      className="w-full lg:w-[376px] xl:w-[420px] shrink-0 border-l flex flex-col min-h-0 overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      {/* 1. LIFO STACK PANEL (Compact 1-line bar when empty; expands immediately when spells hit the stack) */}
      <div
        className="border-b flex flex-col shrink-0"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="flex items-center justify-between px-3 py-1.5"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderBottom: lifoStack.length > 0 ? '1px solid var(--border-subtle)' : undefined,
          }}
        >
          <div className="flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
            <h2 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-primary)' }}>
              The Stack (LIFO)
            </h2>
            <span
              className="rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold"
              style={{
                backgroundColor: gameState.stack.length > 0 ? 'var(--accent-primary)' : 'var(--bg-surface)',
                color: gameState.stack.length > 0 ? '#fff' : 'var(--text-muted)',
              }}
            >
              {gameState.stack.length}
            </span>
            {lifoStack.length === 0 && (
              <span className="text-[11px] ml-1" style={{ color: 'var(--text-muted)' }}>
                · Empty
              </span>
            )}
          </div>
          {gameState.stack.length > 0 && canPassPriority && (
            <button
              type="button"
              onClick={() => onDispatchAction({ type: 'PASS_PRIORITY', playerId: myPlayerId })}
              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              <Check className="w-3 h-3" />
              Pass / Resolve
            </button>
          )}
        </div>

        {lifoStack.length > 0 && (
        <div className="max-h-[185px] overflow-y-auto p-2 space-y-1.5">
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
                                  backgroundColor: 'rgba(59, 130, 246, 0.22)',
                                  color: 'var(--accent-hover)',
                                  border: '1px solid rgba(59, 130, 246, 0.4)',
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

                  {/* Prominent Tabletop Assist action for manual / partial top-of-stack items */}
                  {isTop && needsAssist && (
                    <div className="flex items-center gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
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
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDispatchAction({
                            type: 'MANUAL_RESOLVE_TOP_STACK',
                            playerId: myPlayerId,
                            mode: 'resolve',
                          });
                        }}
                        className="rounded px-2 py-1 text-[10px] font-medium cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          color: 'var(--status-success)',
                          border: '1px solid var(--border-subtle)',
                        }}
                        title="Force-resolve top item off stack"
                      >
                        Done
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
        </div>
        )}
      </div>

      {/* 2. HERO CARD INSPECTOR PANEL (Dominant readable card zoom & full Oracle text) */}
      <div
        className={`border-b flex flex-col min-h-0 overflow-hidden ${logExpanded ? 'max-h-[300px] shrink-0' : 'flex-1'}`}
        style={{ borderColor: 'var(--border-subtle)' }}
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
            <button
              type="button"
              onClick={() => onTogglePin(isPinned ? null : inspectedInstance.instanceId)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
              style={{
                backgroundColor: isPinned ? 'rgba(59, 130, 246, 0.16)' : 'var(--bg-surface)',
                color: isPinned ? 'var(--accent-hover)' : 'var(--text-muted)',
                border: '1px solid var(--border-subtle)',
              }}
              title={isPinned ? 'Unpin card' : 'Pin card'}
            >
              {isPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
              {isPinned ? 'Pinned' : 'Hover'}
            </button>
          )}
        </div>

        <div className="flex-1 min-h-0 p-3 overflow-y-auto">
          {!inspectedInstance ? (
            <div className="text-center py-10 text-xs" style={{ color: 'var(--text-muted)' }}>
              Hover or click any card on the table, hand, or stack to inspect full Scryfall art &amp; Oracle text.
            </div>
          ) : (
            <div className="space-y-3">
              {/* Large, Crystal-Clear Full Scryfall Card Preview */}
              {(() => {
                const fullImg = getCardFullImageUrl(
                  inspectedInstance.card,
                  inspectedInstance.activeFaceIndex ?? 0,
                );
                return fullImg ? (
                  <div className="flex justify-center">
                    <img
                      src={fullImg}
                      alt={inspectedInstance.card.name}
                      className="w-[232px] xl:w-[264px] max-w-full rounded-[10px] border shadow-xl object-contain"
                      style={{ borderColor: 'rgba(255, 255, 255, 0.14)' }}
                    />
                  </div>
                ) : null;
              })()}

              {/* Crisp Card Metadata */}
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold leading-snug" style={{ color: 'var(--text-primary)' }}>
                    {inspectedInstance.card.name}
                  </h3>
                  <ManaPips manaCost={inspectedInstance.card.manaCost} size="sm" />
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    {inspectedInstance.card.typeLine}
                  </span>
                  <AutomationBadge tier={inspectedInstance.automationTier} />
                </div>

                <div className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
                  Zone: {inspectedInstance.zone}
                  {inspectedInstance.isCommander ? ' · Commander' : ''}
                  {inspectedInstance.isToken ? ' · Token' : ''}
                </div>

                {/* Effective P/T Breakdown */}
                {inspectedPt && (
                  <div
                    className="rounded px-2.5 py-1.5 text-xs font-mono flex items-center justify-between gap-2"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>
                      Base {inspectedPt.basePower}/{inspectedPt.baseToughness}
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
              {inspectedKeywords.length > 0 && (
                <KeywordBadgeStrip keywords={inspectedKeywords} />
              )}

              {/* Readable Oracle Text */}
              <div
                className="rounded-[var(--radius-sm)] p-2.5 text-xs leading-relaxed border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {inspectedInstance.card.oracleText ? (
                  <OracleTextView text={inspectedInstance.card.oracleText} />
                ) : (
                  <span style={{ color: 'var(--text-muted)' }}>No rules text.</span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3. COMPACT COLLAPSIBLE GAME LOG + TABLE CHAT PANEL */}
      <div
        className={`flex flex-col overflow-hidden ${
          logExpanded ? 'flex-1 min-h-[200px]' : 'h-[156px] shrink-0'
        }`}
      >
        <div
          className="flex items-center justify-between gap-1 px-3 py-1.5 border-b shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-1.5">
            <MessageSquare className="w-3.5 h-3.5" style={{ color: 'var(--text-secondary)' }} />
            <h2 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-primary)' }}>
              Game Log
            </h2>
            <button
              type="button"
              onClick={() => setLogExpanded((prev) => !prev)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
              title={logExpanded ? 'Compact Game Log to give Card Inspector more room' : 'Expand Game Log'}
            >
              {logExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
              {logExpanded ? 'Compact' : 'Expand'}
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

        {/* Table Chat Form */}
        <form
          onSubmit={handleSendChat}
          className="flex items-center gap-1.5 p-2 border-t shrink-0"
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
            className="flex-1 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
          />
          <button
            type="submit"
            disabled={!chatInput.trim()}
            className="inline-flex items-center justify-center rounded-[var(--radius-sm)] p-1.5 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: '#fff',
            }}
            title="Send chat message"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </aside>
  );
}
