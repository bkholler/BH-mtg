import React, { useEffect, useState } from 'react';
import { Bot, Check, CheckCircle2, RefreshCw, Sparkles } from 'lucide-react';
import type { GameAction, GameState } from '@/types';
import { getCardFullImageUrl, ManaPips, OracleTextView } from './helpers';

export interface MulliganOverlayProps {
  gameState: GameState;
  myPlayerId: string;
  onDispatchAction: (action: GameAction) => void;
}

export function MulliganOverlay({
  gameState,
  myPlayerId,
  onDispatchAction,
}: MulliganOverlayProps): React.JSX.Element | null {
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);
  const handIds = gameState.zones.hands[myPlayerId] ?? [];
  const [selectedBottomIds, setSelectedBottomIds] = useState<string[]>([]);
  const [inspectedId, setInspectedId] = useState<string | null>(null);

  // Reset bottom selections whenever mulligan count or hand changes
  useEffect(() => {
    setSelectedBottomIds([]);
  }, [myPlayer?.mulliganCount, handIds.join(',')]);

  if (!myPlayer) return null;

  const isFreeFirst =
    myPlayer.mulliganCount === 0 && gameState.settings.freeFirstMulligan;
  const rawBottomRequired = Math.max(
    0,
    myPlayer.mulliganCount - (gameState.settings.freeFirstMulligan ? 1 : 0),
  );
  const requiredBottomCount = Math.min(rawBottomRequired, Math.max(0, handIds.length - 1));

  const toggleBottomSelection = (instanceId: string) => {
    if (requiredBottomCount <= 0 || myPlayer.hasKeptHand) return;
    setSelectedBottomIds((prev) => {
      if (prev.includes(instanceId)) {
        return prev.filter((id) => id !== instanceId);
      }
      if (prev.length >= requiredBottomCount) {
        return [...prev.slice(1), instanceId];
      }
      return [...prev, instanceId];
    });
  };

  const canKeep =
    !myPlayer.hasKeptHand && selectedBottomIds.length === requiredBottomCount;
  const inspectedCard = inspectedId ? gameState.cards[inspectedId] : undefined;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(12, 14, 18, 0.88)', backdropFilter: 'blur(6px)' }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-5xl max-h-[92dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
        }}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 px-3 sm:px-5 py-2.5 sm:py-4 border-b shrink-0"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <h2 className="text-sm sm:text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
                Opening Hand — London Mulligan
              </h2>
              {isFreeFirst && (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'rgba(34, 197, 94, 0.16)',
                    color: 'var(--status-success)',
                    border: '1px solid rgba(34, 197, 94, 0.35)',
                  }}
                >
                  <Sparkles className="w-3 h-3" />
                  Free First Mulligan
                </span>
              )}
              {myPlayer.mulliganCount > 0 && (
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-mono"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  Mulligans taken: {myPlayer.mulliganCount}
                </span>
              )}
            </div>
            <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
              {myPlayer.hasKeptHand
                ? 'You have kept your opening hand. Waiting for remaining players...'
                : requiredBottomCount > 0
                  ? `Select ${requiredBottomCount} card${requiredBottomCount > 1 ? 's' : ''} to put on the bottom of your library before keeping (${selectedBottomIds.length}/${requiredBottomCount} selected).`
                  : 'Inspect your opening 7 cards, then keep or take a London mulligan.'}
            </p>
          </div>

          {/* Pod Readiness Chips */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {gameState.players.map((player) => (
              <div
                key={player.id}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
                style={
                  player.hasKeptHand
                    ? {
                        backgroundColor: 'rgba(34, 197, 94, 0.14)',
                        color: 'var(--status-success)',
                        border: '1px solid rgba(34, 197, 94, 0.3)',
                      }
                    : {
                        backgroundColor: 'var(--bg-elevated)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-subtle)',
                      }
                }
              >
                {player.hasKeptHand ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <span className="w-2 h-2 rounded-full animate-pulse" style={{ backgroundColor: 'var(--status-warning)' }} />
                )}
                <span>{player.name}</span>
                {player.isBot && <Bot className="w-3 h-3 opacity-70" />}
              </div>
            ))}
          </div>
        </div>

        {/* Opening Hand Cards Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5">
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 sm:gap-3">
            {handIds.map((instanceId) => {
              const inst = gameState.cards[instanceId];
              if (!inst) return null;
              const imgUrl = getCardFullImageUrl(inst.card);
              const isSelectedBottom = selectedBottomIds.includes(instanceId);

              return (
                <button
                  key={instanceId}
                  type="button"
                  onClick={() => {
                    if (requiredBottomCount > 0 && !myPlayer.hasKeptHand) {
                      toggleBottomSelection(instanceId);
                    }
                    setInspectedId(instanceId);
                  }}
                  onMouseEnter={() => setInspectedId(instanceId)}
                  className="group relative flex flex-col rounded-[10px] border overflow-hidden text-left transition-all duration-150 cursor-pointer hover:-translate-y-1.5"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: isSelectedBottom
                      ? 'var(--status-warning)'
                      : 'var(--border-subtle)',
                    boxShadow: isSelectedBottom
                      ? '0 0 0 2px rgba(251, 191, 36, 0.5), 0 12px 24px rgba(0, 0, 0, 0.65)'
                      : '0 8px 20px rgba(0, 0, 0, 0.55)',
                    transform: isSelectedBottom ? 'translateY(-6px)' : undefined,
                  }}
                >
                  {imgUrl ? (
                    <div className="aspect-[5/7] w-full bg-black/40 overflow-hidden">
                      <img
                        src={imgUrl}
                        alt={inst.card.name}
                        draggable={false}
                        className={`w-full h-full object-cover ${isSelectedBottom ? 'opacity-65' : ''}`}
                      />
                    </div>
                  ) : (
                    <div className="aspect-[5/7] w-full p-2.5 flex flex-col justify-between">
                      <div className="space-y-1">
                        <div className="text-xs font-semibold leading-tight" style={{ color: 'var(--text-primary)' }}>
                          {inst.card.name}
                        </div>
                        <ManaPips manaCost={inst.card.manaCost} size="xs" />
                        <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                          {inst.card.typeLine}
                        </div>
                      </div>
                      <p className="text-[10px] line-clamp-4" style={{ color: 'var(--text-secondary)' }}>
                        {inst.card.oracleText}
                      </p>
                    </div>
                  )}

                  {isSelectedBottom && (
                    <div
                      className="absolute inset-x-0 top-1/2 -translate-y-1/2 py-1 text-center text-[10px] font-bold uppercase tracking-wider"
                      style={{
                        backgroundColor: 'rgba(251, 191, 36, 0.94)',
                        color: '#0c0e12',
                      }}
                    >
                      Bottom #{selectedBottomIds.indexOf(instanceId) + 1}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* Focused Card Oracle Preview */}
          {inspectedCard && (
            <div
              className="mt-3 sm:mt-4 rounded-[var(--radius-md)] border p-2.5 sm:p-3 flex flex-wrap items-start justify-between gap-3 sm:gap-4"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div className="space-y-1 flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {inspectedCard.card.name}
                  </span>
                  <ManaPips manaCost={inspectedCard.card.manaCost} size="sm" />
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {inspectedCard.card.typeLine}
                  </span>
                </div>
                <OracleTextView
                  text={inspectedCard.card.oracleText}
                  className="text-xs text-[var(--text-secondary)]"
                />
              </div>
              {inspectedCard.card.power !== undefined && (
                <span
                  className="rounded px-2 py-1 font-mono text-xs font-bold"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {inspectedCard.card.power}/{inspectedCard.card.toughness}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Action Footer */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 px-3 sm:px-5 py-2.5 sm:py-3.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:pb-3.5 border-t shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2 sm:gap-2.5 text-xs min-w-0" style={{ color: 'var(--text-secondary)' }}>
            {myPlayer.commanders.map((cmdId) => {
              const cmd = gameState.cards[cmdId];
              const thumb = cmd ? getCardFullImageUrl(cmd.card) : undefined;
              return thumb ? (
                <img
                  key={cmdId}
                  src={thumb}
                  alt={cmd?.card.name ?? 'Commander'}
                  draggable={false}
                  className="w-7 h-10 rounded-[3px] object-cover border shrink-0 shadow"
                  style={{ borderColor: 'rgba(251, 191, 36, 0.45)' }}
                />
              ) : null;
            })}
            <div className="min-w-0 truncate">
              Command Zone:{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                {myPlayer.commanders
                  .map((id) => gameState.cards[id]?.card.name)
                  .filter(Boolean)
                  .join(' & ') || 'None'}
              </strong>
            </div>
          </div>

          {!myPlayer.hasKeptHand && (
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 w-full sm:w-auto justify-end">
              <button
                type="button"
                disabled={myPlayer.mulliganCount >= 6}
                onClick={() =>
                  onDispatchAction({
                    type: 'TAKE_MULLIGAN',
                    playerId: myPlayerId,
                  })
                }
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] px-3 sm:px-4 py-2 min-h-[40px] sm:min-h-0 text-xs font-semibold transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-strong)',
                }}
              >
                <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                {isFreeFirst ? 'Take Free Mulligan (Draw 7)' : 'Take Mulligan (Draw 7)'}
              </button>

              <button
                type="button"
                disabled={!canKeep}
                onClick={() =>
                  onDispatchAction({
                    type: 'KEEP_HAND',
                    playerId: myPlayerId,
                    bottomInstanceIds: requiredBottomCount > 0 ? selectedBottomIds : undefined,
                  })
                }
                className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-md)] px-3 sm:px-4 py-2 min-h-[40px] sm:min-h-0 text-xs font-semibold transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                style={{
                  backgroundColor: canKeep ? 'var(--status-success)' : 'var(--bg-surface)',
                  color: canKeep ? '#09150e' : 'var(--text-muted)',
                  border: '1px solid transparent',
                }}
              >
                <Check className="w-3.5 h-3.5 shrink-0" />
                {requiredBottomCount > 0
                  ? `Keep Hand (Bottom ${requiredBottomCount})`
                  : 'Keep 7 Cards'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
