import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  Minus,
  Plus,
  RotateCcw,
  Shield,
  Skull,
  Swords,
} from 'lucide-react';
import {
  computeDefaultDamageAssignment,
  validateCombatDamageAssignment,
} from '@/engine';
import type {
  CombatDamageAssignment,
  GameAction,
  GameState,
  PendingAttackerDamageInfo,
  PendingDamageAssignment,
} from '@/types';
import { getCardArtUrl } from './helpers';

export interface CombatDamageAssignModalProps {
  gameState: GameState;
  pending: PendingDamageAssignment;
  myPlayerId: string;
  onDispatchAction: (action: GameAction) => void;
}

function buildInitialAssignmentMap(
  gameState: GameState,
  pending: PendingDamageAssignment,
): Record<string, CombatDamageAssignment> {
  const out: Record<string, CombatDamageAssignment> = {};
  for (const atk of pending.attackers) {
    const computed =
      computeDefaultDamageAssignment(gameState, atk.attackerId) ?? atk.defaultAssignment;
    out[atk.attackerId] = {
      attackerId: atk.attackerId,
      blockerOrder: [...computed.blockerOrder],
      blockerDamage: { ...computed.blockerDamage },
      ...(atk.hasTrample ? { trampleOverflow: computed.trampleOverflow ?? 0 } : {}),
    };
  }
  return out;
}

/**
 * MTG Arena-style Multi-Blocker Combat Damage Assignment Stepper Modal.
 * Zero MTG rules math in JSX: relies strictly on engine-computed `lethalNeeded`,
 * `computeDefaultDamageAssignment`, and `validateCombatDamageAssignment`.
 */
export function CombatDamageAssignModal({
  gameState,
  pending,
  myPlayerId,
  onDispatchAction,
}: CombatDamageAssignModalProps): React.JSX.Element {
  const [assignmentsByAttacker, setAssignmentsByAttacker] = useState<
    Record<string, CombatDamageAssignment>
  >(() => buildInitialAssignmentMap(gameState, pending));
  const [peekingBoard, setPeekingBoard] = useState(false);

  const latestInputsRef = useRef({ gameState, pending });
  latestInputsRef.current = { gameState, pending };
  const lastResetPendingIdRef = useRef(pending.id);

  // Key resets strictly on `pending.id` so unrelated room updates (chat, presence, auto-pass)
  // never wipe in-progress damage stepper edits or force-close "Peek Board".
  useEffect(() => {
    if (lastResetPendingIdRef.current === pending.id) return;
    lastResetPendingIdRef.current = pending.id;
    const latest = latestInputsRef.current;
    setAssignmentsByAttacker(buildInitialAssignmentMap(latest.gameState, latest.pending));
    setPeekingBoard(false);
  }, [pending.id]);

  const canAct = pending.playerId === myPlayerId;
  const attackerPlayerName =
    gameState.players.find((p) => p.id === pending.playerId)?.name ?? 'Active Player';

  const assignmentList: CombatDamageAssignment[] = useMemo(
    () =>
      pending.attackers.map(
        (atk) => assignmentsByAttacker[atk.attackerId] ?? atk.defaultAssignment,
      ),
    [assignmentsByAttacker, pending.attackers],
  );

  // Instant engine-authoritative validation (zero rules duplication in UI!)
  const validation = useMemo(
    () => validateCombatDamageAssignment(gameState, pending, assignmentList),
    [assignmentList, gameState, pending],
  );

  if (!canAct) {
    return (
      <div
        data-testid="combat-damage-waiting"
        className="fixed top-14 left-1/2 -translate-x-1/2 z-40 w-max max-w-[calc(100vw-1rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-1.5 shadow-lg text-xs flex items-center gap-2"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        <span
          className="w-2 h-2 rounded-full animate-pulse shrink-0"
          style={{ backgroundColor: 'var(--status-damage)' }}
        />
        <span className="truncate">
          Waiting for <strong>{attackerPlayerName}</strong> to assign{' '}
          {pending.isFirstStrikeStep ? 'First Strike ' : ''}combat damage...
        </span>
      </div>
    );
  }

  if (peekingBoard) {
    return (
      <div
        className="fixed bottom-3 right-3 sm:bottom-5 sm:right-auto sm:left-1/2 sm:-translate-x-1/2 z-40 max-w-[calc(100vw-1.5rem)] rounded-2xl sm:rounded-full border px-3 sm:px-4 py-2 shadow-2xl flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 text-xs"
        style={{
          backgroundColor: 'rgba(17, 20, 27, 0.94)',
          borderColor: 'var(--status-damage)',
          color: 'var(--text-primary)',
          marginBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <Eye className="w-4 h-4 shrink-0" style={{ color: 'var(--status-damage)' }} />
        <span className="min-w-0 truncate max-w-[220px] sm:max-w-[320px]">
          Peeking at board — <strong>Assign Combat Damage</strong>
        </span>
        <button
          type="button"
          onClick={() => setPeekingBoard(false)}
          className="rounded-full px-3 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] font-semibold cursor-pointer shrink-0"
          style={{ backgroundColor: 'var(--accent-primary)', color: '#ffffff' }}
        >
          Return to Damage
        </button>
      </div>
    );
  }

  const updateAttackerAssignment = (
    attackerId: string,
    updater: (prev: CombatDamageAssignment) => CombatDamageAssignment,
  ) => {
    setAssignmentsByAttacker((prev) => {
      const atkInfo = pending.attackers.find((a) => a.attackerId === attackerId);
      if (!atkInfo) return prev;
      const current = prev[attackerId] ?? atkInfo.defaultAssignment;
      return { ...prev, [attackerId]: updater(current) };
    });
  };

  const handleReorderBlocker = (
    atkInfo: PendingAttackerDamageInfo,
    index: number,
    delta: -1 | 1,
  ) => {
    updateAttackerAssignment(atkInfo.attackerId, (curr) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= curr.blockerOrder.length) return curr;
      const newOrder = [...curr.blockerOrder];
      const [moved] = newOrder.splice(index, 1);
      newOrder.splice(nextIndex, 0, moved);
      // Re-seed legal default matching the newly chosen blocker order via engine helper
      const recomputed = computeDefaultDamageAssignment(gameState, atkInfo.attackerId, newOrder);
      if (recomputed) {
        return recomputed;
      }
      return { ...curr, blockerOrder: newOrder };
    });
  };

  const handleAdjustBlockerDamage = (
    atkInfo: PendingAttackerDamageInfo,
    blockerId: string,
    delta: number,
  ) => {
    updateAttackerAssignment(atkInfo.attackerId, (curr) => {
      const prevVal = curr.blockerDamage[blockerId] ?? 0;
      const nextVal = Math.max(0, Math.min(atkInfo.power, prevVal + delta));
      return {
        ...curr,
        blockerDamage: {
          ...curr.blockerDamage,
          [blockerId]: nextVal,
        },
      };
    });
  };

  const handleAdjustTrample = (atkInfo: PendingAttackerDamageInfo, delta: number) => {
    if (!atkInfo.hasTrample) return;
    updateAttackerAssignment(atkInfo.attackerId, (curr) => {
      const prevVal = curr.trampleOverflow ?? 0;
      const nextVal = Math.max(0, Math.min(atkInfo.power, prevVal + delta));
      return {
        ...curr,
        trampleOverflow: nextVal,
      };
    });
  };

  const handleResetAttackerDefault = (atkInfo: PendingAttackerDamageInfo) => {
    const curr = assignmentsByAttacker[atkInfo.attackerId];
    const recomputed =
      computeDefaultDamageAssignment(gameState, atkInfo.attackerId, curr?.blockerOrder) ??
      atkInfo.defaultAssignment;
    setAssignmentsByAttacker((prev) => ({
      ...prev,
      [atkInfo.attackerId]: {
        attackerId: atkInfo.attackerId,
        blockerOrder: [...recomputed.blockerOrder],
        blockerDamage: { ...recomputed.blockerDamage },
        ...(atkInfo.hasTrample ? { trampleOverflow: recomputed.trampleOverflow ?? 0 } : {}),
      },
    }));
  };

  const handleUseAllDefaults = () => {
    setAssignmentsByAttacker(buildInitialAssignmentMap(gameState, pending));
  };

  const handleConfirm = () => {
    if (!validation.ok) return;
    onDispatchAction({
      type: 'ASSIGN_COMBAT_DAMAGE',
      playerId: myPlayerId,
      assignments: assignmentList,
    });
  };

  return (
    <div
      data-testid="combat-damage-assign-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Assign Combat Damage"
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.82)', backdropFilter: 'blur(4px)' }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-2xl max-h-[92dvh] sm:max-h-[86dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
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
            <Swords className="w-4 h-4 shrink-0" style={{ color: 'var(--status-damage)' }} />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                {pending.isFirstStrikeStep
                  ? 'Assign First Strike Combat Damage'
                  : 'Assign Combat Damage'}
              </h2>
              <p className="text-[11px] sm:text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                Order blockers and assign lethal damage to each before moving to the next.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setPeekingBoard(true)}
            className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-[11px] cursor-pointer shrink-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Eye className="w-3 h-3" />
            Peek Board
          </button>
        </div>

        {/* Body: Multi-blocked Attackers */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-4">
          {pending.attackers.map((atkInfo) => {
            const asgn = assignmentsByAttacker[atkInfo.attackerId] ?? atkInfo.defaultAssignment;
            const blockerMap = new Map(atkInfo.blockers.map((b) => [b.blockerId, b]));
            const totalAssigned =
              asgn.blockerOrder.reduce((sum, bid) => sum + (asgn.blockerDamage[bid] ?? 0), 0) +
              (asgn.trampleOverflow ?? 0);
            const remainingToAssign = atkInfo.power - totalAssigned;
            const atkError = validation.perAttackerErrors[atkInfo.attackerId];
            const atkCard = gameState.cards[atkInfo.attackerId]?.card;
            const atkArt = atkCard ? getCardArtUrl(atkCard) : undefined;
            const trampleTargetName =
              atkInfo.defendingPlaneswalkerName ?? atkInfo.defendingPlayerName;

            return (
              <section
                key={atkInfo.attackerId}
                data-testid={`damage-attacker-${atkInfo.attackerId}`}
                className="rounded-[var(--radius-md)] border overflow-hidden"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: atkError ? 'rgba(248, 113, 113, 0.55)' : 'var(--border-subtle)',
                }}
              >
                {/* Attacker Banner */}
                <div
                  className="px-3 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {atkArt && (
                      <img
                        src={atkArt}
                        alt=""
                        className="w-9 h-9 rounded-[var(--radius-sm)] object-cover shrink-0 border"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="text-xs sm:text-sm font-semibold truncate"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {atkInfo.cardName}
                        </span>
                        <span
                          className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-primary)',
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          {atkInfo.power}/{atkInfo.toughness}
                        </span>
                        {atkInfo.hasDeathtouch && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                            style={{
                              backgroundColor: 'rgba(52, 211, 153, 0.16)',
                              color: 'var(--status-buff)',
                            }}
                          >
                            Deathtouch
                          </span>
                        )}
                        {atkInfo.hasTrample && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                            style={{
                              backgroundColor: 'rgba(251, 191, 36, 0.16)',
                              color: 'var(--status-warning)',
                            }}
                          >
                            Trample
                          </span>
                        )}
                        {atkInfo.hasDoubleStrike && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                            style={{
                              backgroundColor: 'rgba(59, 130, 246, 0.18)',
                              color: 'var(--accent-hover)',
                            }}
                          >
                            Double Strike
                          </span>
                        )}
                        {atkInfo.hasFirstStrike && !atkInfo.hasDoubleStrike && (
                          <span
                            className="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                            style={{
                              backgroundColor: 'rgba(59, 130, 246, 0.18)',
                              color: 'var(--accent-hover)',
                            }}
                          >
                            First Strike
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        Attacking {trampleTargetName} · Blocked by {atkInfo.blockers.length} creatures
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      data-testid={`damage-assigned-counter-${atkInfo.attackerId}`}
                      className="rounded-full px-2.5 py-0.5 font-mono text-[11px] font-bold"
                      style={
                        remainingToAssign === 0
                          ? {
                              backgroundColor: 'rgba(34, 197, 94, 0.16)',
                              color: 'var(--status-success)',
                              border: '1px solid rgba(34, 197, 94, 0.35)',
                            }
                          : {
                              backgroundColor: 'rgba(251, 191, 36, 0.16)',
                              color: 'var(--status-warning)',
                              border: '1px solid rgba(251, 191, 36, 0.4)',
                            }
                      }
                    >
                      {totalAssigned} / {atkInfo.power} DMG
                    </span>
                    <button
                      type="button"
                      onClick={() => handleResetAttackerDefault(atkInfo)}
                      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[10px] font-medium cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }}
                      title="Fill legal default damage split for this blocker order"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Default
                    </button>
                  </div>
                </div>

                {/* Ordered Blockers */}
                <div className="p-2.5 sm:p-3 space-y-2">
                  {asgn.blockerOrder.map((bid, bIdx) => {
                    const bInfo = blockerMap.get(bid);
                    if (!bInfo) return null;
                    const assigned = asgn.blockerDamage[bid] ?? 0;
                    const isLethal = assigned >= bInfo.lethalNeeded;
                    const bCard = gameState.cards[bid]?.card;
                    const bArt = bCard ? getCardArtUrl(bCard) : undefined;

                    return (
                      <div
                        key={bid}
                        data-testid={`damage-blocker-row-${bid}`}
                        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border p-2"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: isLethal
                            ? 'rgba(34, 197, 94, 0.38)'
                            : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {/* Order Reorder Arrows */}
                          <div className="flex flex-col gap-0.5 shrink-0">
                            <button
                              type="button"
                              disabled={bIdx === 0}
                              onClick={() => handleReorderBlocker(atkInfo, bIdx, -1)}
                              aria-label={`Move blocker ${bInfo.cardName} up`}
                              className="inline-flex items-center justify-center rounded min-h-[26px] min-w-[26px] border disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--text-secondary)',
                                borderColor: 'var(--border-subtle)',
                              }}
                              title="Assign damage earlier"
                            >
                              <ArrowUp className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              disabled={bIdx === asgn.blockerOrder.length - 1}
                              onClick={() => handleReorderBlocker(atkInfo, bIdx, 1)}
                              aria-label={`Move blocker ${bInfo.cardName} down`}
                              className="inline-flex items-center justify-center rounded min-h-[26px] min-w-[26px] border disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--text-secondary)',
                                borderColor: 'var(--border-subtle)',
                              }}
                              title="Assign damage later"
                            >
                              <ArrowDown className="w-3 h-3" />
                            </button>
                          </div>

                          <span
                            className="font-mono text-[10px] font-bold shrink-0"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            #{bIdx + 1}
                          </span>

                          {bArt && (
                            <img
                              src={bArt}
                              alt=""
                              className="w-8 h-8 rounded object-cover shrink-0 border"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            />
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="text-xs font-semibold truncate"
                                style={{ color: 'var(--text-primary)' }}
                              >
                                {bInfo.cardName}
                              </span>
                              <span
                                className="font-mono text-[10px] px-1 rounded"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {bInfo.power}/{bInfo.toughness}
                              </span>
                              {bInfo.damageMarked > 0 && (
                                <span
                                  className="font-mono text-[10px] px-1 rounded"
                                  style={{
                                    backgroundColor: 'rgba(248, 113, 113, 0.16)',
                                    color: 'var(--status-damage)',
                                  }}
                                >
                                  {bInfo.damageMarked} marked
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 mt-0.5 text-[10px]">
                              <span
                                className="inline-flex items-center gap-0.5 font-medium"
                                style={{
                                  color: isLethal ? 'var(--status-success)' : 'var(--text-muted)',
                                }}
                              >
                                <Skull className="w-3 h-3" />
                                {isLethal
                                  ? `Lethal (${bInfo.lethalNeeded} needed)`
                                  : `Needs ${bInfo.lethalNeeded} for lethal`}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Damage Stepper */}
                        <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                          <button
                            type="button"
                            disabled={assigned <= 0}
                            onClick={() => handleAdjustBlockerDamage(atkInfo, bid, -1)}
                            aria-label={`Decrease damage to ${bInfo.cardName}`}
                            className="inline-flex items-center justify-center rounded-[var(--radius-sm)] min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] border disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              color: 'var(--text-primary)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span
                            data-testid={`damage-value-${bid}`}
                            className="w-8 text-center font-mono text-sm font-bold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {assigned}
                          </span>
                          <button
                            type="button"
                            disabled={assigned >= atkInfo.power}
                            onClick={() => handleAdjustBlockerDamage(atkInfo, bid, 1)}
                            aria-label={`Increase damage to ${bInfo.cardName}`}
                            className="inline-flex items-center justify-center rounded-[var(--radius-sm)] min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] border disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              color: 'var(--text-primary)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {/* Trample Overflow Row */}
                  {atkInfo.hasTrample && (
                    <div
                      data-testid={`damage-trample-row-${atkInfo.attackerId}`}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border p-2"
                      style={{
                        backgroundColor: 'rgba(251, 191, 36, 0.08)',
                        borderColor: 'rgba(251, 191, 36, 0.35)',
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Shield className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate" style={{ color: 'var(--status-warning)' }}>
                            Trample Overflow → {trampleTargetName}
                          </div>
                          <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                            Excess combat damage after lethal is assigned to all blockers
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                        <button
                          type="button"
                          disabled={(asgn.trampleOverflow ?? 0) <= 0}
                          onClick={() => handleAdjustTrample(atkInfo, -1)}
                          aria-label={`Decrease trample damage to ${trampleTargetName}`}
                          className="inline-flex items-center justify-center rounded-[var(--radius-sm)] min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] border disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span
                          data-testid={`damage-trample-value-${atkInfo.attackerId}`}
                          className="w-8 text-center font-mono text-sm font-bold"
                          style={{ color: 'var(--status-warning)' }}
                        >
                          {asgn.trampleOverflow ?? 0}
                        </span>
                        <button
                          type="button"
                          disabled={(asgn.trampleOverflow ?? 0) >= atkInfo.power}
                          onClick={() => handleAdjustTrample(atkInfo, 1)}
                          aria-label={`Increase trample damage to ${trampleTargetName}`}
                          className="inline-flex items-center justify-center rounded-[var(--radius-sm)] min-h-[36px] min-w-[36px] sm:min-h-[30px] sm:min-w-[30px] border disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            color: 'var(--text-primary)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Engine Validation Message */}
                  {atkError && (
                    <div
                      role="alert"
                      data-testid={`damage-error-${atkInfo.attackerId}`}
                      className="flex items-start gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
                      style={{
                        backgroundColor: 'rgba(248, 113, 113, 0.12)',
                        borderColor: 'rgba(248, 113, 113, 0.45)',
                        color: 'var(--status-damage)',
                      }}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{atkError}</span>
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>

        {/* Footer */}
        <div
          className="px-3 sm:px-5 py-2.5 sm:py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={handleUseAllDefaults}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              color: 'var(--text-secondary)',
              border: '1px solid var(--border-strong)',
            }}
            title="Reset all attackers to the engine-computed legal default damage assignment"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Use Default
          </button>

          <button
            type="button"
            disabled={!validation.ok}
            onClick={handleConfirm}
            className="inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            style={{
              backgroundColor: validation.ok ? 'var(--accent-primary)' : 'var(--bg-surface)',
              color: validation.ok ? '#ffffff' : 'var(--text-muted)',
            }}
          >
            <Check className="w-3.5 h-3.5" />
            Confirm Damage
          </button>
        </div>
      </div>
    </div>
  );
}
