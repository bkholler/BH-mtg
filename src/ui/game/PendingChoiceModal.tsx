import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Crown,
  Eye,
  Search,
  Undo2,
  Wrench,
  X,
} from 'lucide-react';
import type { GameAction, GameState, PendingChoice } from '@/types';
import { getCardArtUrl, ManaPips, OracleTextView } from './helpers';

export interface PendingChoiceModalProps {
  gameState: GameState;
  choice: PendingChoice;
  myPlayerId: string;
  isHost: boolean;
  minimized: boolean;
  onSetMinimized: (minimized: boolean) => void;
  onOpenTabletopAssist: () => void;
  onDispatchAction: (action: GameAction) => void;
}

export function PendingChoiceModal({
  gameState,
  choice,
  myPlayerId,
  isHost,
  minimized,
  onSetMinimized,
  onOpenTabletopAssist,
  onDispatchAction,
}: PendingChoiceModalProps): React.JSX.Element {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [scryTopIds, setScryTopIds] = useState<string[]>([]);
  const [scryBottomIds, setScryBottomIds] = useState<string[]>([]);
  const [peekingBoard, setPeekingBoard] = useState(false);

  const isUndoApproval = choice.kind === 'undo_approval';
  const canAct = isUndoApproval
    ? choice.playerId === myPlayerId || isHost
    : choice.playerId === myPlayerId;
  const actingPlayerName =
    gameState.players.find((p) => p.id === choice.playerId)?.name ?? 'Player';

  // Reset local selection state when a new choice arrives
  useEffect(() => {
    setSelectedIds([]);
    setSearchQuery('');
    setPeekingBoard(false);
    if (choice.kind === 'scry') {
      const initialIds =
        choice.candidateInstanceIds && choice.candidateInstanceIds.length > 0
          ? choice.candidateInstanceIds
          : choice.options.map((o) => o.instanceId ?? o.id);
      setScryTopIds(initialIds);
      setScryBottomIds([]);
    } else {
      setScryTopIds([]);
      setScryBottomIds([]);
    }
  }, [choice.id, choice.kind, choice.candidateInstanceIds, choice.options]);

  const filteredOptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return choice.options;
    return choice.options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.description && opt.description.toLowerCase().includes(q)),
    );
  }, [choice.options, searchQuery]);

  // If another player owns this choice, show a clean non-blocking status bar
  if (!canAct) {
    return (
      <div
        className="fixed top-14 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100vw-1rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-1.5 shadow-lg text-xs flex items-center gap-2"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <span
          className="w-2 h-2 rounded-full animate-pulse shrink-0"
          style={{ backgroundColor: 'var(--status-warning)' }}
        />
        <span className="truncate">
          Waiting for <strong>{actingPlayerName}</strong>: {choice.prompt}
        </span>
      </div>
    );
  }

  // "Peek Board" floating pill so players can inspect the full tabletop before choosing targets/modes/discards
  if (peekingBoard) {
    return (
      <div
        className="fixed bottom-3 right-3 sm:bottom-5 sm:right-auto sm:left-1/2 sm:-translate-x-1/2 z-40 max-w-[calc(100vw-1.5rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-2 shadow-2xl flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 text-xs"
        style={{
          backgroundColor: 'rgba(17, 20, 27, 0.94)',
          borderColor: 'var(--accent-primary)',
          color: 'var(--text-primary)',
          marginBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <Eye className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
        <span className="min-w-0 truncate max-w-[210px] sm:max-w-[320px]">
          Peeking at board — <strong>{choice.prompt}</strong>
        </span>
        <button
          type="button"
          onClick={() => setPeekingBoard(false)}
          className="rounded-full px-3 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-semibold cursor-pointer shrink-0"
          style={{ backgroundColor: 'var(--accent-primary)', color: '#fff' }}
        >
          Return to Prompt
        </button>
      </div>
    );
  }

  // Minimized pill for manual_resolve so player can use Tabletop Assist on the board freely
  if (minimized && choice.kind === 'manual_resolve') {
    return (
      <div
        className="fixed bottom-3 right-3 z-40 max-w-[calc(100vw-1.5rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-2 shadow-xl flex flex-wrap items-center gap-2 sm:gap-3 text-xs"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--status-warning)',
          color: 'var(--text-primary)',
          marginBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 max-w-full">
          <Wrench className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
          <span className="truncate">
            Manual Resolution: <strong>{choice.cardName ?? 'Card Effect'}</strong>
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
          <button
            type="button"
            onClick={() => onSetMinimized(false)}
            className="rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            Reopen Prompt
          </button>
          <button
            type="button"
            onClick={() =>
              onDispatchAction({
                type: 'RESOLVE_CHOICE',
                playerId: myPlayerId,
                choiceId: choice.id,
                approved: true,
              })
            }
            className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-semibold cursor-pointer"
            style={{
              backgroundColor: 'var(--status-success)',
              color: '#09150e',
            }}
          >
            <Check className="w-3.5 h-3.5" />
            Done Resolving
          </button>
        </div>
      </div>
    );
  }

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      if (choice.maxSelections === 1) {
        return [id];
      }
      if (prev.length >= choice.maxSelections) {
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
  };

  const moveScryCard = (id: string, to: 'top' | 'bottom') => {
    if (to === 'bottom') {
      setScryTopIds((prev) => prev.filter((x) => x !== id));
      setScryBottomIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    } else {
      setScryBottomIds((prev) => prev.filter((x) => x !== id));
      setScryTopIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    }
  };

  const reorderScryTop = (index: number, delta: -1 | 1) => {
    setScryTopIds((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(nextIndex, 0, moved);
      return copy;
    });
  };

  const selectionCountValid =
    selectedIds.length >= choice.minSelections &&
    selectedIds.length <= Math.max(choice.maxSelections, choice.minSelections);

  const kindHeaderLabel: Record<PendingChoice['kind'], string> = {
    targeting: 'Choose Target',
    modal: 'Choose Mode',
    scry: 'Scry Library',
    discard: 'Discard Cards',
    tutor: 'Search Library',
    undo_approval: 'Undo Approval Request',
    manual_resolve: 'Tabletop Assist Resolution',
    mulligan_bottom: 'Put Cards on Bottom',
    commander_zone_replacement: 'Commander Replacement',
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.78)', backdropFilter: 'blur(4px)' }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-2xl max-h-[92dvh] sm:max-h-[85dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
      >
        {/* Header */}
        <div
          className="px-3 sm:px-5 py-2.5 sm:py-3.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {choice.kind === 'commander_zone_replacement' && (
              <Crown className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
            )}
            {choice.kind === 'undo_approval' && (
              <Undo2 className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
            )}
            {choice.kind === 'manual_resolve' && (
              <Wrench className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
            )}
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                {kindHeaderLabel[choice.kind]}
                {choice.cardName ? ` — ${choice.cardName}` : ''}
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                {choice.prompt}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setPeekingBoard(true)}
              className="inline-flex items-center gap-1 rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-surface)',
                color: 'var(--text-secondary)',
                border: '1px solid var(--border-subtle)',
              }}
              title="Temporarily hide this prompt to inspect the battlefield"
            >
              <Eye className="w-3 h-3" />
              Peek Board
            </button>
            {choice.kind === 'manual_resolve' && (
              <button
                type="button"
                onClick={() => onSetMinimized(true)}
                className="rounded px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                Minimize
              </button>
            )}
          </div>
        </div>

        {/* Body by Choice Kind */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5 space-y-3 sm:space-y-4">
          {/* 1. UNDO APPROVAL */}
          {choice.kind === 'undo_approval' && (
            <div className="space-y-3 text-sm">
              <div
                className="rounded-[var(--radius-md)] border p-3 space-y-1"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <p style={{ color: 'var(--text-primary)' }}>
                  Requested by:{' '}
                  <strong>
                    {gameState.players.find(
                      (p) => p.id === choice.undoRequest?.requestedByPlayerId,
                    )?.name ?? 'A player'}
                  </strong>
                </p>
                {choice.undoRequest?.reason && (
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    Reason: {choice.undoRequest.reason}
                  </p>
                )}
              </div>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                Approving will roll back the game state to the previous snapshot.
              </p>
            </div>
          )}

          {/* 2. MANUAL RESOLVE */}
          {choice.kind === 'manual_resolve' && (
            <div className="space-y-3">
              {choice.oracleText && (
                <div
                  className="rounded-[var(--radius-md)] border p-3.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <div
                    className="text-[10px] font-semibold uppercase tracking-wider mb-1.5"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    Oracle Text
                  </div>
                  <OracleTextView text={choice.oracleText} />
                </div>
              )}

              <div
                className="rounded-[var(--radius-md)] border p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
                style={{
                  backgroundColor: 'rgba(251, 191, 36, 0.08)',
                  borderColor: 'rgba(251, 191, 36, 0.35)',
                }}
              >
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  This card uses Tabletop Assist for its rules text. Apply any life, token, counter, or zone changes using Tabletop Assist, then mark resolution complete.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    onOpenTabletopAssist();
                    onSetMinimized(true);
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded px-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 w-full sm:w-auto text-xs font-semibold shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--status-warning)',
                    color: '#0c0e12',
                  }}
                >
                  <Wrench className="w-3.5 h-3.5" />
                  Open Assist
                </button>
              </div>
            </div>
          )}

          {/* 3. SCRY */}
          {choice.kind === 'scry' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Top of Library */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--status-buff)' }}>
                  Keep on Top ({scryTopIds.length}) — Top First
                </h3>
                <div className="space-y-1.5">
                  {scryTopIds.length === 0 && (
                    <div
                      className="rounded border border-dashed p-3 text-xs text-center"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                    >
                      No cards staying on top
                    </div>
                  )}
                  {scryTopIds.map((id, idx) => {
                    const inst = gameState.cards[id];
                    const opt = choice.options.find((o) => (o.instanceId ?? o.id) === id);
                    return (
                      <div
                        key={id}
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border p-2"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                            #{idx + 1} {inst?.card.name ?? opt?.label ?? id}
                          </div>
                          {inst && (
                            <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                              {inst.card.typeLine}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => reorderScryTop(idx, -1)}
                            className="p-1 rounded disabled:opacity-30 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                            title="Move higher"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === scryTopIds.length - 1}
                            onClick={() => reorderScryTop(idx, 1)}
                            className="p-1 rounded disabled:opacity-30 cursor-pointer"
                            style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
                            title="Move lower"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveScryCard(id, 'bottom')}
                            className="rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer"
                            style={{
                              backgroundColor: 'rgba(248, 113, 113, 0.16)',
                              color: 'var(--status-damage)',
                            }}
                          >
                            Bottom
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bottom of Library */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                  Put on Bottom ({scryBottomIds.length})
                </h3>
                <div className="space-y-1.5">
                  {scryBottomIds.length === 0 && (
                    <div
                      className="rounded border border-dashed p-3 text-xs text-center"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}
                    >
                      No cards going to bottom
                    </div>
                  )}
                  {scryBottomIds.map((id) => {
                    const inst = gameState.cards[id];
                    const opt = choice.options.find((o) => (o.instanceId ?? o.id) === id);
                    return (
                      <div
                        key={id}
                        className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border p-2"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate" style={{ color: 'var(--text-secondary)' }}>
                            {inst?.card.name ?? opt?.label ?? id}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => moveScryCard(id, 'top')}
                          className="rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer"
                          style={{
                            backgroundColor: 'rgba(52, 211, 153, 0.16)',
                            color: 'var(--status-buff)',
                          }}
                        >
                          Move Top
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 4. STANDARD OPTION LIST (targeting, modal, discard, tutor, mulligan_bottom, commander_zone_replacement) */}
          {choice.kind !== 'undo_approval' &&
            choice.kind !== 'manual_resolve' &&
            choice.kind !== 'scry' && (
              <div className="space-y-3">
                {/* Search input for tutor or large lists */}
                {(choice.kind === 'tutor' || choice.options.length > 8) && (
                  <div className="relative">
                    <Search
                      className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                      style={{ color: 'var(--text-muted)' }}
                    />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter options..."
                      className="w-full rounded-[var(--radius-sm)] pl-8 pr-3 py-1.5 text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--text-primary)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    />
                  </div>
                )}

                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Select{' '}
                  {choice.minSelections === choice.maxSelections
                    ? `${choice.minSelections}`
                    : `${choice.minSelections}–${choice.maxSelections}`}{' '}
                  ({selectedIds.length} selected)
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {filteredOptions.map((opt) => {
                    const isSelected = selectedIds.includes(opt.id);
                    const resolvedInstId =
                      opt.instanceId ??
                      (opt.target?.type === 'card' ? opt.target.instanceId : undefined);
                    const inst = resolvedInstId ? gameState.cards[resolvedInstId] : undefined;
                    const artUrl = inst ? getCardArtUrl(inst.card) : undefined;

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => toggleSelection(opt.id)}
                        className="flex items-center gap-2.5 rounded-[var(--radius-md)] border p-2.5 text-left transition-all cursor-pointer"
                        style={{
                          backgroundColor: isSelected
                            ? 'rgba(59, 130, 246, 0.16)'
                            : 'var(--bg-elevated)',
                          borderColor: isSelected
                            ? 'var(--accent-primary)'
                            : 'var(--border-subtle)',
                        }}
                      >
                        {artUrl && (
                          <img
                            src={artUrl}
                            alt=""
                            className="w-11 h-11 rounded object-cover shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                              {opt.label}
                            </span>
                            {inst && <ManaPips manaCost={inst.card.manaCost} size="xs" />}
                          </div>
                          {(opt.description || inst?.card.typeLine) && (
                            <p className="text-[11px] truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                              {opt.description ?? inst?.card.typeLine}
                            </p>
                          )}
                        </div>
                        <div
                          className="w-4 h-4 rounded-full border flex items-center justify-center shrink-0"
                          style={{
                            borderColor: isSelected
                              ? 'var(--accent-primary)'
                              : 'var(--border-strong)',
                            backgroundColor: isSelected ? 'var(--accent-primary)' : 'transparent',
                          }}
                        >
                          {isSelected && <Check className="w-3 h-3 text-white" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
        </div>

        {/* Footer Buttons */}
        <div
          className="px-3 sm:px-5 py-2.5 sm:py-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:pb-3 border-t flex flex-wrap items-center justify-end gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {choice.kind === 'undo_approval' ? (
            <>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'RESPOND_UNDO',
                    playerId: myPlayerId,
                    choiceId: choice.id,
                    approved: false,
                  })
                }
                className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-strong)',
                }}
              >
                <X className="w-3.5 h-3.5" />
                Deny
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'RESPOND_UNDO',
                    playerId: myPlayerId,
                    choiceId: choice.id,
                    approved: true,
                  })
                }
                className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--status-success)',
                  color: '#09150e',
                }}
              >
                <Check className="w-3.5 h-3.5" />
                Approve Undo
              </button>
            </>
          ) : choice.kind === 'manual_resolve' ? (
            <>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'RESOLVE_CHOICE',
                    playerId: myPlayerId,
                    choiceId: choice.id,
                    approved: false,
                  })
                }
                className="rounded-[var(--radius-sm)] px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-secondary)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                Skip Effect
              </button>
              <button
                type="button"
                onClick={() =>
                  onDispatchAction({
                    type: 'RESOLVE_CHOICE',
                    playerId: myPlayerId,
                    choiceId: choice.id,
                    approved: true,
                  })
                }
                className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer"
                style={{
                  backgroundColor: 'var(--status-success)',
                  color: '#09150e',
                }}
              >
                <Check className="w-3.5 h-3.5" />
                Finish Resolution
              </button>
            </>
          ) : choice.kind === 'scry' ? (
            <button
              type="button"
              onClick={() =>
                onDispatchAction({
                  type: 'RESOLVE_CHOICE',
                  playerId: myPlayerId,
                  choiceId: choice.id,
                  scryTopOrderIds: scryTopIds,
                  scryBottomIds,
                })
              }
              className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#fff',
              }}
            >
              <Check className="w-3.5 h-3.5" />
              Confirm Scry
            </button>
          ) : (
            <button
              type="button"
              disabled={!selectionCountValid}
              onClick={() =>
                onDispatchAction({
                  type: 'RESOLVE_CHOICE',
                  playerId: myPlayerId,
                  choiceId: choice.id,
                  selectedIds,
                })
              }
              className="inline-flex items-center justify-center gap-1 rounded-[var(--radius-sm)] px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-semibold disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              style={{
                backgroundColor: selectionCountValid ? 'var(--accent-primary)' : 'var(--bg-surface)',
                color: selectionCountValid ? '#fff' : 'var(--text-muted)',
              }}
            >
              <Check className="w-3.5 h-3.5" />
              Confirm Selection
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
