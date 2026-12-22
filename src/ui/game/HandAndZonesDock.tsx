import React from 'react';
import {
  Archive,
  BookOpen,
  Crown,
  Flame,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { CardInstance, GameAction, GameState } from '@/types';
import type { CardDisplayStyle } from './displayPrefs';
import {
  AutomationBadge,
  getCardAccentColor,
  getCardArtUrl,
  getCardFullImageUrl,
  MANA_COLORS,
  MANA_TEXT_COLOR,
  MANA_TOKEN_VAR,
  ManaPips,
} from './helpers';

export interface HandAndZonesDockProps {
  gameState: GameState;
  myPlayerId: string;
  cardStyle: CardDisplayStyle;
  /** When true (e.g. 2x2 Quad layout), also show compact Command Zone & Zone piles in the dock. */
  showCompactZones?: boolean;
  playableLandIds: Set<string>;
  castableSpellIds: Set<string>;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onClickHandCard: (instance: CardInstance) => void;
  onClickCastCommander: (instance: CardInstance) => void;
  onOpenZoneViewer: (playerId: string, zone: 'graveyard' | 'exile' | 'library') => void;
  onDispatchAction: (action: GameAction) => void;
}

export function HandAndZonesDock({
  gameState,
  myPlayerId,
  cardStyle,
  showCompactZones = false,
  playableLandIds,
  castableSpellIds,
  onInspectHover,
  onInspectPin,
  onClickHandCard,
  onClickCastCommander,
  onOpenZoneViewer,
  onDispatchAction,
}: HandAndZonesDockProps): React.JSX.Element {
  const myPlayer = gameState.players.find((p) => p.id === myPlayerId);
  const handIds = gameState.zones.hands[myPlayerId] ?? [];
  const cmdZoneIds = gameState.zones.command[myPlayerId] ?? [];
  const libraryCount = gameState.zones.libraries[myPlayerId]?.length ?? 0;
  const graveyardIds = gameState.zones.graveyards[myPlayerId] ?? [];
  const myExileCount = gameState.zones.exile.filter(
    (id) => gameState.cards[id]?.ownerId === myPlayerId,
  ).length;

  const manaPool = myPlayer?.manaPool ?? { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
  const totalFloatingMana = MANA_COLORS.reduce((sum, c) => sum + manaPool[c], 0);

  return (
    <section
      aria-label="Mana Pool and Hand"
      className="relative z-20 border-t shrink-0"
      style={{
        backgroundColor: '#10131a',
        borderColor: 'rgba(255, 255, 255, 0.08)',
      }}
    >
      {/* Top thin utility bar: Mana Pool + Compact Zones (Quad) + Untap All */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b"
        style={{
          backgroundColor: '#141821',
          borderColor: 'rgba(255, 255, 255, 0.06)',
        }}
      >
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className="text-[10px] font-semibold uppercase tracking-wider mr-1"
            style={{ color: 'var(--text-muted)' }}
          >
            Mana Pool
          </span>
          {MANA_COLORS.map((color) => {
            const amount = manaPool[color];
            const active = amount > 0;
            return (
              <div
                key={color}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold transition-opacity"
                style={{
                  backgroundColor: active ? MANA_TOKEN_VAR[color] : 'rgba(11, 13, 17, 0.7)',
                  color: active ? MANA_TEXT_COLOR[color] : 'var(--text-muted)',
                  border: `1px solid ${active ? 'transparent' : 'rgba(255,255,255,0.08)'}`,
                  opacity: active ? 1 : 0.65,
                }}
                title={`${color} Mana: ${amount}`}
              >
                <span>{color}</span>
                <span>{amount}</span>
              </div>
            );
          })}
          {totalFloatingMana > 0 && (
            <span className="text-[11px] font-mono ml-1" style={{ color: 'var(--text-secondary)' }}>
              Total: {totalFloatingMana}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {showCompactZones && (
            <div className="flex items-center gap-1.5">
              {(myPlayer?.commanders ?? []).map((cmdId) => {
                const inst = gameState.cards[cmdId];
                if (!inst) return null;
                const inCmd = cmdZoneIds.includes(cmdId);
                const tax = myPlayer?.commanderTax[cmdId] ?? 0;
                const canCast = inCmd && castableSpellIds.has(cmdId);
                return (
                  <button
                    key={cmdId}
                    type="button"
                    onClick={() => (canCast ? onClickCastCommander(inst) : onInspectPin(cmdId))}
                    onMouseEnter={() => onInspectHover(cmdId)}
                    onMouseLeave={() => onInspectHover(null)}
                    className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold cursor-pointer"
                    style={{
                      backgroundColor: canCast ? 'var(--status-warning)' : 'rgba(255,255,255,0.06)',
                      color: canCast ? '#0c0e12' : 'var(--text-primary)',
                    }}
                  >
                    <Crown className="w-3 h-3" />
                    <span className="truncate max-w-[110px]">{inst.card.name}</span>
                    {tax > 0 && <span className="font-mono">+{tax}</span>}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => onOpenZoneViewer(myPlayerId, 'library')}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono cursor-pointer"
                style={{ backgroundColor: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }}
              >
                <BookOpen className="w-3 h-3" />
                Lib {libraryCount}
              </button>
              <button
                type="button"
                onClick={() => onOpenZoneViewer(myPlayerId, 'graveyard')}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono cursor-pointer"
                style={{ backgroundColor: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }}
              >
                <Archive className="w-3 h-3" />
                GY {graveyardIds.length}
              </button>
              <button
                type="button"
                onClick={() => onOpenZoneViewer(myPlayerId, 'exile')}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-mono cursor-pointer"
                style={{ backgroundColor: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }}
              >
                <Flame className="w-3 h-3" />
                Ex {myExileCount}
              </button>
            </div>
          )}

          <span className="text-[11px] font-mono" style={{ color: 'var(--text-secondary)' }}>
            Hand: <strong style={{ color: 'var(--text-primary)' }}>{handIds.length}</strong>
          </span>
          <button
            type="button"
            onClick={() => onDispatchAction({ type: 'UNTAP_ALL', playerId: myPlayerId })}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium cursor-pointer"
            style={{
              backgroundColor: 'rgba(255,255,255,0.05)',
              color: 'var(--text-secondary)',
              border: '1px solid rgba(255,255,255,0.08)',
            }}
            title="Untap all permanents you control (Tabletop Assist)"
          >
            <RotateCcw className="w-3 h-3" />
            Untap All
          </button>
        </div>
      </div>

      {/* Crisp 2D Slightly Fanned Physical Hand */}
      <div className="px-3 py-1.5 overflow-x-auto">
        {handIds.length === 0 ? (
          <div
            className="h-[92px] rounded-[var(--radius-md)] border border-dashed flex items-center justify-center text-xs"
            style={{
              borderColor: 'rgba(255,255,255,0.08)',
              color: 'var(--text-muted)',
            }}
          >
            Your hand is empty
          </div>
        ) : (
          <div className="flex items-end justify-center min-w-max py-0.5">
            {handIds.map((instanceId, idx) => {
              const inst = gameState.cards[instanceId];
              if (!inst) return null;
              const canPlayLand = playableLandIds.has(instanceId);
              const canCast = castableSpellIds.has(instanceId);
              const fullImg = getCardFullImageUrl(inst.card);
              const artCrop = getCardArtUrl(inst.card);
              const accent = getCardAccentColor(inst.card);

              // Subtle fan geometry (-4.5deg to +4.5deg, slight arc)
              const count = handIds.length;
              const mid = (count - 1) / 2;
              const offset = count > 1 ? (idx - mid) / Math.max(mid, 1) : 0;
              const angle = count > 2 ? offset * Math.min(4.5, count * 0.65) : 0;
              const dropY = count > 2 ? Math.abs(offset) * 5 : 0;
              const liftY = canPlayLand || canCast ? -4 : 0;
              const overlapClass = idx === 0 ? '' : count > 6 ? '-ml-3' : 'ml-1.5';

              return (
                <div key={instanceId} className={`mtg-hand-slot ${overlapClass}`}>
                  <button
                    type="button"
                    onClick={() => onClickHandCard(inst)}
                    onMouseEnter={() => onInspectHover(instanceId)}
                    onMouseLeave={() => onInspectHover(null)}
                    className={`relative shrink-0 rounded-[7px] border text-left overflow-hidden mtg-hand-card cursor-pointer focus:outline-none ${
                      cardStyle === 'full' ? 'w-[88px] xl:w-[96px] aspect-[5/7]' : 'w-[128px] flex flex-col'
                    } ${
                      canPlayLand
                        ? 'mtg-hand-playable-land'
                        : canCast
                          ? 'mtg-hand-playable-spell'
                          : ''
                    }`}
                    style={{
                      backgroundColor: '#151922',
                      borderColor: canPlayLand
                        ? 'rgba(52, 211, 153, 0.7)'
                        : canCast
                          ? 'rgba(96, 165, 250, 0.7)'
                          : 'rgba(255, 255, 255, 0.12)',
                      transform: `translateY(${dropY + liftY}px) rotate(${angle.toFixed(2)}deg)`,
                    }}
                  >
                    {cardStyle === 'full' ? (
                      <>
                        {fullImg ? (
                          <img
                            src={fullImg}
                            alt={inst.card.name}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full p-2 flex flex-col justify-between">
                            <div>
                              <div className="h-0.5 w-full rounded mb-1" style={{ backgroundColor: accent }} />
                              <div className="text-[11px] font-semibold leading-tight line-clamp-2" style={{ color: 'var(--text-primary)' }}>
                                {inst.card.name}
                              </div>
                              <div className="mt-1">
                                <ManaPips manaCost={inst.card.manaCost} size="xs" />
                              </div>
                            </div>
                            <div className="text-[9px] truncate" style={{ color: 'var(--text-muted)' }}>
                              {inst.card.typeLine}
                            </div>
                          </div>
                        )}
                        {(canPlayLand || canCast) && (
                          <span
                            className="absolute bottom-1 inset-x-1 rounded py-0.5 text-center text-[9px] font-bold uppercase tracking-wide shadow"
                            style={{
                              backgroundColor: canPlayLand
                                ? 'rgba(6, 78, 59, 0.92)'
                                : 'rgba(30, 58, 138, 0.92)',
                              color: canPlayLand ? '#d1fae5' : '#dbeafe',
                            }}
                          >
                            {canPlayLand ? 'Play Land' : 'Cast'}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="h-0.5 w-full" style={{ backgroundColor: accent }} />
                        <div className="flex items-center justify-between gap-1 px-2 py-1 border-b" style={{ borderColor: 'rgba(255,255,255,0.06)' }}>
                          <span className="text-[11px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                            {inst.card.name}
                          </span>
                          <ManaPips manaCost={inst.card.manaCost} size="xs" />
                        </div>
                        <div className="relative h-[54px] w-full overflow-hidden bg-[#101319]">
                          {artCrop ? (
                            <img src={artCrop} alt={inst.card.name} loading="lazy" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center px-1.5 text-center text-[9px]" style={{ color: 'var(--text-muted)' }}>
                              {inst.card.typeLine}
                            </div>
                          )}
                        </div>
                        <div className="px-2 py-1 flex items-center justify-between gap-1">
                          {canPlayLand ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold" style={{ color: 'var(--status-buff)' }}>
                              <Sparkles className="w-2.5 h-2.5" />
                              Play
                            </span>
                          ) : canCast ? (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold" style={{ color: 'var(--accent-hover)' }}>
                              <Sparkles className="w-2.5 h-2.5" />
                              Cast
                            </span>
                          ) : (
                            <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                              Inspect
                            </span>
                          )}
                          <AutomationBadge tier={inst.automationTier} compact />
                        </div>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
