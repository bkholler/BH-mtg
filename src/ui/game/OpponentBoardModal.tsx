import React, { useMemo, useState } from 'react';
import {
  Archive,
  Bot,
  Crown,
  Eye,
  Flame,
  Heart,
  Layers,
  Swords,
  X,
} from 'lucide-react';
import {
  canPlayerSeeFaceDownCard,
  getKnownHandCardsForViewer,
  getKnownTopLibraryCardForViewer,
  getPlayerBoardPower,
} from '@/engine';
import type { CardVfxPulse } from '@/ui/vfx';
import type { BotDifficulty, CardInstance, GameAction, GameState } from '@/types';
import { BattlefieldCard } from './BattlefieldCard';
import type { CardDisplayStyle, PlaymatTintMode, TableTheme } from './displayPrefs';
import {
  getCardFullImageUrl,
  getCommanderPlaymatStyle,
  getDedicatedZoneCategory,
  ManaPips,
} from './helpers';
import { PlayerMarkersBar } from './PlayerMarkersBar';

export interface OpponentBoardModalProps {
  gameState: GameState;
  opponentId: string;
  myPlayerId: string;
  cardStyle: CardDisplayStyle;
  playmatTint: PlaymatTintMode;
  tableTheme?: TableTheme;
  vfxCardPulses: Record<string, CardVfxPulse>;
  animationsEnabled: boolean;
  isCardTargetable: (instance: CardInstance) => boolean;
  isCardTargeted: (instanceId: string) => boolean;
  onTargetCard: (instance: CardInstance) => void;
  onInspectHover: (instanceId: string | null) => void;
  onInspectPin: (instanceId: string) => void;
  onOpenCardMods?: (instanceId: string) => void;
  onCardContextMenu?: (e: React.MouseEvent, instance: CardInstance) => void;
  onDispatchAction: (action: GameAction) => void;
  isSpectator?: boolean;
  onClose: () => void;
}

type ModalTab = 'battlefield' | 'graveyard' | 'exile';

export function OpponentBoardModal({
  gameState,
  opponentId,
  myPlayerId,
  cardStyle,
  playmatTint,
  tableTheme = 'obsidian',
  vfxCardPulses,
  animationsEnabled,
  isCardTargetable,
  isCardTargeted,
  onTargetCard,
  onInspectHover,
  onInspectPin,
  onOpenCardMods,
  onCardContextMenu,
  onDispatchAction,
  isSpectator = false,
  onClose,
}: OpponentBoardModalProps): React.JSX.Element | null {
  const [tab, setTab] = useState<ModalTab>('battlefield');
  const opp = gameState.players.find((p) => p.id === opponentId);

  const permanents = useMemo(
    () =>
      gameState.zones.battlefield
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c && c.controllerId === opponentId)),
    [gameState.zones.battlefield, gameState.cards, opponentId],
  );

  const grouped = useMemo(() => {
    const creatures: CardInstance[] = [];
    const artifacts: CardInstance[] = [];
    const enchantments: CardInstance[] = [];
    const other: CardInstance[] = [];
    const lands: CardInstance[] = [];
    for (const p of permanents) {
      const cat = getDedicatedZoneCategory(p, gameState.turnNumber);
      if (cat === 'creatures') creatures.push(p);
      else if (cat === 'artifacts') artifacts.push(p);
      else if (cat === 'enchantments') enchantments.push(p);
      else if (cat === 'lands') lands.push(p);
      else other.push(p);
    }
    return { creatures, artifacts, enchantments, other, lands };
  }, [permanents, gameState.turnNumber]);

  const graveyardCards = useMemo(
    () =>
      [...(gameState.zones.graveyards[opponentId] ?? [])]
        .reverse()
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c)),
    [gameState.zones.graveyards, gameState.cards, opponentId],
  );

  const exileCards = useMemo(
    () =>
      gameState.zones.exile
        .map((id) => gameState.cards[id])
        .filter((c): c is CardInstance => Boolean(c && c.ownerId === opponentId)),
    [gameState.zones.exile, gameState.cards, opponentId],
  );

  if (!opp) return null;

  const boardPower = getPlayerBoardPower(gameState, opp.id);
  const handCount = gameState.zones.hands[opp.id]?.length ?? 0;
  const knownHandCards = getKnownHandCardsForViewer(gameState, opp.id, myPlayerId);
  const knownTopLibCard = getKnownTopLibraryCardForViewer(gameState, opp.id, myPlayerId);
  const libCount = gameState.zones.libraries[opp.id]?.length ?? 0;
  const cmdZoneIds = gameState.zones.command[opp.id] ?? [];
  const playmatStyle = getCommanderPlaymatStyle(gameState, opp.id, playmatTint, tableTheme);
  const untappedLands = grouped.lands.filter((l) => !l.tapped).length;

  const renderPerm = (inst: CardInstance) => {
    const targetable = isCardTargetable(inst);
    return (
      <BattlefieldCard
        key={inst.instanceId}
        gameState={gameState}
        instance={inst}
        myPlayerId={myPlayerId}
        isOwnPermanent={false}
        isSpectator={isSpectator}
        cardStyle={cardStyle}
        size="lg"
        vfxPulse={vfxCardPulses[inst.instanceId]}
        animationsEnabled={animationsEnabled}
        isActiveAttacker={gameState.combat.attackers.some((a) => a.attackerId === inst.instanceId)}
        isActiveBlocker={gameState.combat.blockers.some((b) => b.blockerId === inst.instanceId)}
        isTargetable={targetable}
        isTargeted={isCardTargeted(inst.instanceId)}
        onInspectHover={onInspectHover}
        onInspectPin={onInspectPin}
        onPrimaryAction={
          targetable
            ? (card) => {
                onTargetCard(card);
                onClose();
              }
            : undefined
        }
        onOpenCardMods={onOpenCardMods}
        onCardContextMenu={onCardContextMenu}
        onDispatchAction={onDispatchAction}
      />
    );
  };

  const renderZoneCards = (cards: CardInstance[], emptyLabel: string) => {
    if (cards.length === 0) {
      return (
        <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
          {emptyLabel}
        </div>
      );
    }
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 sm:gap-3">
        {cards.map((inst) => {
          const isHiddenCard =
            inst.card.name === 'Hidden Card' ||
            (Boolean(inst.faceDown) && !canPlayerSeeFaceDownCard(gameState, inst, myPlayerId));
          const fullImg = isHiddenCard ? undefined : getCardFullImageUrl(inst.card);
          const targetable = isCardTargetable(inst);
          return (
            <button
              key={inst.instanceId}
              type="button"
              onClick={() => {
                if (targetable) {
                  onTargetCard(inst);
                  onClose();
                } else if (!isHiddenCard) {
                  onInspectPin(inst.instanceId);
                }
              }}
              onMouseEnter={() => {
                if (!isHiddenCard) onInspectHover(inst.instanceId);
              }}
              onMouseLeave={() => onInspectHover(null)}
              onContextMenu={(e) => !isHiddenCard && onCardContextMenu?.(e, inst)}
              className="relative w-full rounded-[7px] border overflow-hidden text-left mtg-table-card cursor-pointer"
              style={{
                backgroundColor: '#141821',
                borderColor: targetable ? 'var(--accent-hover)' : 'rgba(255,255,255,0.1)',
              }}
            >
              {inst.faceDown && (
                <span
                  className="absolute top-1.5 left-1.5 z-10 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase"
                  style={{ backgroundColor: 'rgba(88, 28, 135, 0.9)', color: '#e9d5ff' }}
                >
                  Face-Down
                </span>
              )}
              {fullImg ? (
                <img src={fullImg} alt={inst.card.name} className="w-full aspect-[5/7] object-cover" />
              ) : (
                <div className={`aspect-[5/7] p-2.5 flex flex-col justify-between ${inst.faceDown ? 'pt-7' : ''}`}>
                  <div className="space-y-1">
                    <div className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {isHiddenCard ? 'Face-Down Card (Hidden)' : inst.card.name}
                    </div>
                    {!isHiddenCard && <ManaPips manaCost={inst.card.manaCost} size="xs" />}
                  </div>
                  <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                    {isHiddenCard ? 'Private face-down card' : inst.card.typeLine}
                  </div>
                </div>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(8, 10, 14, 0.86)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label={`${opp.name}'s Full Board`}
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-6xl max-h-[92dvh] flex flex-col rounded-[var(--radius-lg)] border overflow-hidden shadow-2xl"
        style={{
          ...playmatStyle,
          borderColor: 'rgba(255, 255, 255, 0.14)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 px-3 sm:px-5 py-2.5 sm:py-3.5 border-b shrink-0"
          style={{
            backgroundColor: 'rgba(17, 20, 27, 0.92)',
            borderColor: 'rgba(255, 255, 255, 0.08)',
          }}
        >
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm sm:text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                {opp.name}&apos;s Full Board
              </h2>
              {opp.isBot && (() => {
                const resolved: BotDifficulty = opp.botDifficulty ?? 'standard';
                const chip =
                  resolved === 'casual'
                    ? { label: 'Casual', full: 'Casual', color: 'var(--status-success)', bg: 'rgba(52, 211, 153, 0.12)', border: 'rgba(52, 211, 153, 0.35)' }
                    : resolved === 'competitive'
                      ? { label: 'Sharp', full: 'Competitive', color: 'var(--status-damage)', bg: 'rgba(248, 113, 113, 0.14)', border: 'rgba(248, 113, 113, 0.42)' }
                      : { label: 'Standard', full: 'Standard', color: 'var(--accent-hover)', bg: 'var(--bg-canvas)', border: 'var(--border-subtle)' };
                return (
                  <>
                    <span
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase shrink-0 whitespace-nowrap"
                      style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--text-muted)' }}
                    >
                      <Bot className="w-3 h-3" />
                      Bot
                    </span>
                    <span
                      data-testid={`modal-bot-difficulty-chip-${opp.id}`}
                      title={`Bot Difficulty: ${chip.full}`}
                      className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium border shrink-0 whitespace-nowrap"
                      style={{
                        backgroundColor: chip.bg,
                        color: chip.color,
                        borderColor: chip.border,
                      }}
                    >
                      {chip.label}
                    </span>
                  </>
                );
              })()}
            </div>

            <span className="inline-flex items-center gap-1 font-mono text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              <Heart className="w-3.5 h-3.5" style={{ color: 'var(--status-damage)' }} />
              {opp.life}
            </span>
            {opp.poison > 0 && (
              <span className="font-mono text-xs font-semibold" style={{ color: 'var(--status-buff)' }}>
                ☠ {opp.poison}
              </span>
            )}
            <span className="inline-flex items-center gap-1 font-mono text-xs" style={{ color: 'var(--text-secondary)' }}>
              <Swords className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
              Power {boardPower}
            </span>
            <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
              Lands: <strong style={{ color: 'var(--status-buff)' }}>{untappedLands}</strong>/{grouped.lands.length} open
            </span>
            <span className="font-mono text-xs" style={{ color: 'var(--text-muted)' }}>
              Hand {handCount} · Library {libCount}
            </span>
            <PlayerMarkersBar
              gameState={gameState}
              player={opp}
              onInspectHover={onInspectHover}
              onInspectPin={onInspectPin}
            />
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-end">
            {/* Sub-tabs: Battlefield / Graveyard / Exile */}
            <div className="inline-flex items-center overflow-x-auto no-scrollbar [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-[var(--radius-sm)] p-0.5 border max-w-full" style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'rgba(255,255,255,0.08)' }}>
              <button
                type="button"
                onClick={() => setTab('battlefield')}
                className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
                style={
                  tab === 'battlefield'
                    ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <Layers className="w-3.5 h-3.5 shrink-0" />
                Battlefield ({permanents.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('graveyard')}
                className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
                style={
                  tab === 'graveyard'
                    ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <Archive className="w-3.5 h-3.5 shrink-0" />
                Graveyard ({graveyardCards.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('exile')}
                className="inline-flex items-center gap-1 rounded px-2.5 py-1.5 sm:py-1 min-h-[34px] sm:min-h-0 text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
                style={
                  tab === 'exile'
                    ? { backgroundColor: 'var(--accent-primary)', color: '#fff' }
                    : { color: 'var(--text-secondary)' }
                }
              >
                <Flame className="w-3.5 h-3.5 shrink-0" />
                Exile ({exileCards.length})
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Full Board"
              className="p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer shrink-0"
              style={{ color: 'var(--text-secondary)' }}
              title="Close Full Board"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:pb-5 space-y-4 sm:space-y-5">
          {tab === 'battlefield' && (
            <>
              {/* Known Hand Cards & Revealed Top of Library (MTG Arena Memory) */}
              {(knownHandCards.length > 0 || knownTopLibCard) && (
                <div
                  data-testid={`modal-known-hand-${opp.id}`}
                  className="rounded-[var(--radius-md)] border p-3 space-y-2"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.07)',
                    borderColor: 'rgba(251, 191, 36, 0.3)',
                  }}
                >
                  <h3
                    className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--status-warning)' }}
                  >
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                    Known Hand Cards ({knownHandCards.length}/{handCount})
                  </h3>
                  <div className="flex flex-wrap gap-2 items-center">
                    {knownHandCards.map((card) => {
                      const img = getCardFullImageUrl(card.card);
                      return (
                        <button
                          key={card.instanceId}
                          type="button"
                          onClick={() => onInspectPin(card.instanceId)}
                          onMouseEnter={() => onInspectHover(card.instanceId)}
                          onMouseLeave={() => onInspectHover(null)}
                          onContextMenu={(e) => onCardContextMenu?.(e, card)}
                          className="inline-flex items-center gap-2 rounded-[var(--radius-sm)] border p-1.5 pr-2.5 text-left cursor-pointer hover:brightness-110"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'rgba(251, 191, 36, 0.42)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {img && (
                            <img
                              src={img}
                              alt={card.card.name}
                              draggable={false}
                              className="w-8 h-11 rounded-[3px] object-cover shrink-0"
                            />
                          )}
                          <div className="min-w-0 space-y-0.5">
                            <div className="text-xs font-semibold truncate max-w-[160px]">
                              {card.card.name}
                            </div>
                            <ManaPips manaCost={card.card.manaCost} size="xs" />
                          </div>
                        </button>
                      );
                    })}
                    {knownTopLibCard && (
                      <button
                        type="button"
                        onClick={() => onInspectPin(knownTopLibCard.instanceId)}
                        onMouseEnter={() => onInspectHover(knownTopLibCard.instanceId)}
                        onMouseLeave={() => onInspectHover(null)}
                        onContextMenu={(e) => onCardContextMenu?.(e, knownTopLibCard)}
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium cursor-pointer hover:brightness-110"
                        style={{
                          backgroundColor: 'rgba(59, 130, 246, 0.14)',
                          borderColor: 'rgba(59, 130, 246, 0.4)',
                          color: 'var(--accent-hover)',
                        }}
                      >
                        <span>Top of Library: {knownTopLibCard.card.name}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Command Zone Row */}
              {opp.commanders.length > 0 && (
                <div className="space-y-2">
                  <h3 className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--status-warning)' }}>
                    <Crown className="w-3.5 h-3.5" />
                    Command Zone
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:flex lg:flex-wrap gap-2.5 sm:gap-3">
                    {opp.commanders.map((cmdId) => {
                      const cmd = gameState.cards[cmdId];
                      if (!cmd) return null;
                      const inCmd = cmdZoneIds.includes(cmdId);
                      const tax = opp.commanderTax[cmdId] ?? 0;
                      const img = getCardFullImageUrl(cmd.card);
                      return (
                        <button
                          key={cmdId}
                          type="button"
                          onClick={() => onInspectPin(cmdId)}
                          onMouseEnter={() => onInspectHover(cmdId)}
                          onMouseLeave={() => onInspectHover(null)}
                          onContextMenu={(e) => onCardContextMenu?.(e, cmd)}
                          className={`relative w-full lg:w-[132px] aspect-[5/7] rounded-[7px] border overflow-hidden cursor-pointer ${
                            inCmd ? '' : 'opacity-55'
                          }`}
                          style={{ borderColor: 'rgba(251, 191, 36, 0.45)', backgroundColor: '#141821' }}
                        >
                          {img ? (
                            <img src={img} alt={cmd.card.name} className="w-full h-full object-cover" />
                          ) : (
                            <div className="p-2 text-xs font-semibold">{cmd.card.name}</div>
                          )}
                          <span
                            className="absolute top-1 right-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                            style={{ backgroundColor: 'rgba(11,13,17,0.9)', color: 'var(--status-warning)' }}
                          >
                            Tax +{tax}
                          </span>
                          <span
                            className="absolute bottom-1 inset-x-1 rounded py-0.5 text-center text-[9px] font-semibold uppercase"
                            style={{ backgroundColor: 'rgba(11,13,17,0.88)', color: inCmd ? 'var(--text-primary)' : 'var(--status-buff)' }}
                          >
                            {inCmd ? 'In Command Zone' : `In ${cmd.zone}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Creatures Frontline */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                  Creatures ({grouped.creatures.length})
                </h3>
                {grouped.creatures.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>No creatures on battlefield.</p>
                ) : (
                  <div className="flex flex-wrap gap-3 items-center">{grouped.creatures.map(renderPerm)}</div>
                )}
              </div>

              {/* Dedicated Artifacts & Enchantments Row */}
              {(grouped.artifacts.length > 0 || grouped.enchantments.length > 0 || grouped.other.length > 0) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-[var(--radius-md)] p-3 mtg-zone-tray space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                      Artifacts ({grouped.artifacts.length})
                    </h3>
                    {grouped.artifacts.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>None</p>
                    ) : (
                      <div className="flex flex-wrap gap-3 items-center">{grouped.artifacts.map(renderPerm)}</div>
                    )}
                  </div>

                  <div className="rounded-[var(--radius-md)] p-3 mtg-zone-tray space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                      Enchantments &amp; Planeswalkers ({grouped.enchantments.length + grouped.other.length})
                    </h3>
                    {grouped.enchantments.length + grouped.other.length === 0 ? (
                      <p className="text-xs" style={{ color: 'var(--text-muted)' }}>None</p>
                    ) : (
                      <div className="flex flex-wrap gap-3 items-center">
                        {[...grouped.enchantments, ...grouped.other].map(renderPerm)}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Full Lands Backline (Every individual land visible with tapped rotation!) */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--text-secondary)' }}>
                  Lands ({grouped.lands.length} total · {untappedLands} untapped)
                </h3>
                {grouped.lands.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>No lands on battlefield.</p>
                ) : (
                  <div className="flex flex-wrap gap-3 items-center">{grouped.lands.map(renderPerm)}</div>
                )}
              </div>
            </>
          )}

          {tab === 'graveyard' && renderZoneCards(graveyardCards, 'Graveyard is empty.')}
          {tab === 'exile' && renderZoneCards(exileCards, 'No exiled cards.')}
        </div>
      </div>
    </div>
  );
}
