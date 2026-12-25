import React from 'react';
import { Compass, Crown, Flame, Link2, Radiation, ScrollText, Shield, Sparkles, Zap } from 'lucide-react';
import { isPhasedOut } from '@/engine';
import type { CardInstance, GameState, PlayerState } from '@/types';
import { getActiveCardFaceDisplay } from './manualPresets';

export interface PlayerMarkersBarProps {
  gameState: GameState;
  player: PlayerState;
  compact?: boolean;
  onInspectHover?: (instanceId: string | null) => void;
  onInspectPin?: (instanceId: string) => void;
}

/**
 * Pure presentation strip showing Commander/tabletop player markers, player counters,
 * and Emblems cleanly on any seat HUD (YourBattlefield, OpponentsStrip, QuadTableLayout, OpponentBoardModal).
 */
export function PlayerMarkersBar({
  gameState,
  player,
  compact = false,
  onInspectHover,
  onInspectPin,
}: PlayerMarkersBarProps): React.JSX.Element | null {
  const markers = gameState.markers;
  const isMonarch = (markers?.monarchPlayerId ?? gameState.monarchPlayerId) === player.id;
  const isInitiative = markers?.initiativePlayerId === player.id;
  const dungeonRoom = markers?.dungeonRoomByPlayer?.[player.id];
  const ringLevel = markers?.ringLevelByPlayer?.[player.id] ?? 0;
  const hasCitysBlessing = Boolean(markers?.citysBlessingByPlayer?.[player.id]);
  const emblems = player.emblems ?? [];
  const attachedCurses = gameState.zones.battlefield
    .map((id) => gameState.cards[id])
    .filter(
      (c): c is CardInstance =>
        Boolean(c && c.attachedTo === player.id && !isPhasedOut(c)),
    );
  const counterEntries = Object.entries(player.playerCounters ?? {}).filter(
    ([key, val]) => val !== 0 && key !== 'poison',
  );

  const hasAny =
    isMonarch ||
    isInitiative ||
    Boolean(dungeonRoom) ||
    ringLevel > 0 ||
    hasCitysBlessing ||
    emblems.length > 0 ||
    attachedCurses.length > 0 ||
    counterEntries.length > 0;

  if (!hasAny) return null;

  const chipPad = compact ? 'px-1 py-0.5 text-[9px]' : 'px-1.5 py-0.5 text-[10px]';

  return (
    <div
      className="flex items-center gap-1 flex-wrap"
      data-testid={`player-markers-${player.id}`}
    >
      {isMonarch && (
        <span
          className={`inline-flex items-center gap-0.5 rounded font-semibold leading-none ${chipPad}`}
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.2)',
            color: 'var(--status-warning)',
            border: '1px solid rgba(251, 191, 36, 0.45)',
          }}
          title="The Monarch"
        >
          <Crown className="w-2.5 h-2.5 shrink-0" />
          Monarch
        </span>
      )}

      {isInitiative && (
        <span
          className={`inline-flex items-center gap-0.5 rounded font-semibold leading-none ${chipPad}`}
          style={{
            backgroundColor: 'rgba(16, 185, 129, 0.18)',
            color: 'var(--status-buff)',
            border: '1px solid rgba(16, 185, 129, 0.42)',
          }}
          title={dungeonRoom ? `Has the Initiative — Room: ${dungeonRoom}` : 'Has the Initiative'}
        >
          <Compass className="w-2.5 h-2.5 shrink-0" />
          Initiative{dungeonRoom ? ` · ${dungeonRoom}` : ''}
        </span>
      )}

      {!isInitiative && dungeonRoom && (
        <span
          className={`inline-flex items-center gap-0.5 rounded font-medium leading-none ${chipPad}`}
          style={{
            backgroundColor: 'rgba(16, 185, 129, 0.12)',
            color: 'var(--text-secondary)',
            border: '1px solid rgba(16, 185, 129, 0.28)',
          }}
          title={`Dungeon Room: ${dungeonRoom}`}
        >
          <Compass className="w-2.5 h-2.5 shrink-0" />
          {dungeonRoom}
        </span>
      )}

      {ringLevel > 0 && (
        <span
          className={`inline-flex items-center gap-0.5 rounded font-mono font-semibold leading-none ${chipPad}`}
          style={{
            backgroundColor: 'rgba(245, 158, 11, 0.18)',
            color: '#fcd34d',
            border: '1px solid rgba(245, 158, 11, 0.4)',
          }}
          title={`The Ring Tempts You — Level ${ringLevel}`}
        >
          <Flame className="w-2.5 h-2.5 shrink-0" />
          Ring {ringLevel}
        </span>
      )}

      {hasCitysBlessing && (
        <span
          className={`inline-flex items-center gap-0.5 rounded font-semibold leading-none ${chipPad}`}
          style={{
            backgroundColor: 'rgba(167, 139, 250, 0.18)',
            color: '#c4b5fd',
            border: '1px solid rgba(167, 139, 250, 0.42)',
          }}
          title="Ascend — City's Blessing"
        >
          <Shield className="w-2.5 h-2.5 shrink-0" />
          City&apos;s Blessing
        </span>
      )}

      {counterEntries.map(([key, count]) => {
        const lower = key.toLowerCase();
        const isRad = lower === 'rad';
        const isEnergy = lower === 'energy';
        const isStorm = lower === 'storm';
        const label =
          lower === 'energy'
            ? 'Energy'
            : lower === 'experience'
              ? 'XP'
              : lower === 'rad'
                ? 'Rad'
                : lower === 'storm'
                  ? 'Storm'
                  : lower === 'ticket'
                    ? 'Tickets'
                    : lower === 'speed'
                      ? 'Speed'
                      : key;

        return (
          <span
            key={key}
            className={`inline-flex items-center gap-0.5 rounded font-mono font-semibold leading-none ${chipPad}`}
            style={{
              backgroundColor: isRad
                ? 'rgba(248, 113, 113, 0.16)'
                : isEnergy
                  ? 'rgba(56, 189, 248, 0.16)'
                  : isStorm
                    ? 'rgba(192, 132, 252, 0.18)'
                    : 'rgba(255, 255, 255, 0.08)',
              color: isRad
                ? 'var(--status-damage)'
                : isEnergy
                  ? '#7dd3fc'
                  : isStorm
                    ? '#d8b4fe'
                    : 'var(--text-primary)',
              border: '1px solid rgba(255, 255, 255, 0.12)',
            }}
            title={`${player.name}: ${count} ${key} counter(s)`}
          >
            {isRad ? (
              <Radiation className="w-2.5 h-2.5 shrink-0" />
            ) : isEnergy ? (
              <Zap className="w-2.5 h-2.5 shrink-0" />
            ) : (
              <Sparkles className="w-2.5 h-2.5 shrink-0" />
            )}
            {label} {count}
          </span>
        );
      })}

      {emblems.map((emblem) => (
        <span
          key={emblem.id}
          className={`inline-flex items-center gap-0.5 rounded font-medium leading-none max-w-[160px] truncate ${chipPad}`}
          style={{
            backgroundColor: 'rgba(251, 191, 36, 0.12)',
            color: '#fde68a',
            border: '1px solid rgba(251, 191, 36, 0.35)',
          }}
          title={`${emblem.name}: ${emblem.text}`}
        >
          <ScrollText className="w-2.5 h-2.5 shrink-0" />
          <span className="truncate">Emblem: {emblem.name}</span>
        </span>
      ))}

      {attachedCurses.map((curse) => {
        const ctrlName =
          gameState.players.find((p) => p.id === curse.controllerId)?.name ?? curse.controllerId;
        const isFaceDownCurse = Boolean(curse.faceDown);
        const face = isFaceDownCurse ? null : getActiveCardFaceDisplay(curse);
        const label = isFaceDownCurse ? 'Face-Down Permanent' : face!.name;
        const oracleText = isFaceDownCurse ? '' : face!.oracleText;
        return (
          <button
            key={curse.instanceId}
            type="button"
            data-testid={`player-curse-${player.id}-${curse.instanceId}`}
            onClick={(e) => {
              e.stopPropagation();
              onInspectPin?.(curse.instanceId);
            }}
            onMouseEnter={() => onInspectHover?.(curse.instanceId)}
            onMouseLeave={() => onInspectHover?.(null)}
            className={`inline-flex items-center gap-0.5 rounded font-semibold leading-none max-w-[170px] truncate cursor-pointer hover:brightness-115 ${chipPad}`}
            style={{
              backgroundColor: 'rgba(168, 85, 247, 0.18)',
              color: '#e9d5ff',
              border: '1px solid rgba(192, 132, 252, 0.45)',
            }}
            title={`Enchanted by ${label} (controlled by ${ctrlName})${
              oracleText ? ` — ${oracleText}` : ''
            }`}
          >
            <Link2 className="w-2.5 h-2.5 shrink-0" />
            <span className="truncate">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
