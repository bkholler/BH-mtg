import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Dices,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { Deck, ManaColor } from '@/types';
import {
  computeOpeningHandOdds,
  createSampleHandSession,
  drawNextSampleCard,
  keepSampleHand,
  mulliganSampleHand,
  type SampleHandCard,
  type SampleHandState,
} from '@/engine';
import { getCardImageUrl, ManaCostDisplay } from '@/ui/shared/ManaPips';

export interface SampleHandModalProps {
  deck: Deck;
  initialSeed?: number;
  onClose: () => void;
}

const COLOR_BAR_META: Record<ManaColor, { label: string; token: string }> = {
  W: { label: 'W', token: 'var(--mana-w)' },
  U: { label: 'U', token: 'var(--mana-u)' },
  B: { label: 'B', token: 'var(--mana-b)' },
  R: { label: 'R', token: 'var(--mana-r)' },
  G: { label: 'G', token: 'var(--mana-g)' },
  C: { label: 'C', token: 'var(--mana-c)' },
};

function formatPct(prob: number): string {
  return `${Math.round(Math.max(0, Math.min(1, prob)) * 100)}%`;
}

function nextSeedFrom(current: number): number {
  return ((Math.imul(current ^ 0x9e3779b9, 1664525) + 1013904223) >>> 0) || 1;
}

export function SampleHandModal({
  deck,
  initialSeed,
  onClose,
}: SampleHandModalProps): React.JSX.Element {
  const [freeFirstMulligan, setFreeFirstMulligan] = useState(true);
  const [session, setSession] = useState<SampleHandState>(() =>
    createSampleHandSession(
      deck,
      initialSeed ?? (Date.now() >>> 0),
      { freeFirstMulligan: true },
    ),
  );
  const [selectedBottomUids, setSelectedBottomUids] = useState<string[]>([]);

  const odds = useMemo(() => computeOpeningHandOdds(deck), [deck]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleNewSeven = (overrideFreeFirst?: boolean) => {
    const nextFree = overrideFreeFirst ?? freeFirstMulligan;
    const seed = nextSeedFrom(session.seed + session.mulliganCount + 7);
    setSession(createSampleHandSession(deck, seed, { freeFirstMulligan: nextFree }));
    setSelectedBottomUids([]);
  };

  const handleMulligan = () => {
    const next = mulliganSampleHand(deck, { ...session, freeFirstMulligan });
    setSession(next);
    setSelectedBottomUids([]);
  };

  const handleToggleBottom = (card: SampleHandCard) => {
    if (session.hasKept || session.cardsToBottom <= 0) return;
    setSelectedBottomUids((prev) => {
      if (prev.includes(card.uid)) {
        return prev.filter((id) => id !== card.uid);
      }
      if (prev.length >= session.cardsToBottom) {
        return [...prev.slice(1), card.uid];
      }
      return [...prev, card.uid];
    });
  };

  const handleKeep = () => {
    if (session.hasKept) return;
    if (selectedBottomUids.length !== session.cardsToBottom) return;
    setSession((prev) => keepSampleHand(prev, selectedBottomUids));
    setSelectedBottomUids([]);
  };

  const handleDrawNext = () => {
    if (!session.hasKept && session.cardsToBottom > 0) return;
    setSession((prev) => drawNextSampleCard(prev));
  };

  const landsInHand = session.hand.filter((c) => c.isLand).length;
  const spellsInHand = session.hand.length - landsInHand;
  const canKeep = !session.hasKept && selectedBottomUids.length === session.cardsToBottom;
  const canDraw = session.library.length > 0 && (session.hasKept || session.cardsToBottom === 0);

  const nextMulliganBottomCount = freeFirstMulligan
    ? Math.max(0, session.mulliganCount)
    : session.mulliganCount + 1;
  const mulliganButtonLabel =
    session.mulliganCount === 0 && freeFirstMulligan
      ? 'Mulligan (Free 1st)'
      : `Mulligan (Bottom ${Math.min(7, nextMulliganBottomCount)})`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(6, 8, 12, 0.82)', backdropFilter: 'blur(4px)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Sample Hand & Mulligan Tester"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-5xl max-h-[92dvh] flex flex-col border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        {/* Header */}
        <div
          className="px-4 sm:px-5 py-3 border-b flex items-center justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Dices className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-hover)' }} />
              <h2 className="text-sm sm:text-base font-semibold truncate">
                Sample Hand &amp; Mulligan Tester
              </h2>
              <span
                className="px-2 py-0.5 text-[10px] font-mono border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                {deck.name} &middot; {odds.librarySize} Library ({odds.landCount} Lands)
              </span>
            </div>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Test opening hands with London Mulligans, Turn 1–4 draws, and exact hypergeometric mana curve odds.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sample hand tester"
            className="p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center rounded hover:bg-white/10 cursor-pointer shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-5 space-y-4">
          {odds.librarySize === 0 ? (
            <div
              className="p-8 border border-dashed text-center text-xs"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-muted)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              Add cards to your deck mainboard to test opening hands and hypergeometric odds.
            </div>
          ) : (
            <>
              {/* Controls & Status Bar */}
              <div
                className="p-3 border flex flex-wrap items-center justify-between gap-2.5"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className="px-2 py-0.5 font-mono font-semibold border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    Hand: {session.hand.length} ({landsInHand} Lands · {spellsInHand} Spells)
                  </span>
                  <span
                    className="px-2 py-0.5 font-mono text-[11px] border"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    Mulligans: {session.mulliganCount}
                  </span>
                  {session.turnDraws > 0 && (
                    <span
                      className="px-2 py-0.5 font-mono text-[11px] border"
                      style={{
                        backgroundColor: 'rgba(52, 211, 153, 0.12)',
                        borderColor: 'rgba(52, 211, 153, 0.4)',
                        color: 'var(--status-buff)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      +{session.turnDraws} Draw{session.turnDraws === 1 ? '' : 's'} (Turn {session.turnDraws + 1})
                    </span>
                  )}
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer ml-1">
                    <input
                      type="checkbox"
                      checked={freeFirstMulligan}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setFreeFirstMulligan(checked);
                        handleNewSeven(checked);
                      }}
                      className="w-3.5 h-3.5 accent-[var(--accent-primary)]"
                    />
                    <span style={{ color: 'var(--text-secondary)' }}>Free 1st Mulligan</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => handleNewSeven()}
                    className="flex-1 sm:flex-none min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium border inline-flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    New 7
                  </button>

                  <button
                    type="button"
                    disabled={session.mulliganCount >= 6}
                    onClick={handleMulligan}
                    className="flex-1 sm:flex-none min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-medium border inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 hover:brightness-110"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.14)',
                      borderColor: 'rgba(251, 191, 36, 0.45)',
                      color: 'var(--status-warning)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Dices className="w-3.5 h-3.5" />
                    {mulliganButtonLabel}
                  </button>

                  {!session.hasKept && (
                    <button
                      type="button"
                      disabled={!canKeep}
                      onClick={handleKeep}
                      className="flex-1 sm:flex-none min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                      style={{
                        backgroundColor: 'var(--status-success)',
                        color: '#0c0e12',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Check className="w-3.5 h-3.5" />
                      {session.cardsToBottom > 0
                        ? `Keep & Bottom ${session.cardsToBottom}`
                        : 'Keep Hand'}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!canDraw}
                    onClick={handleDrawNext}
                    className="flex-1 sm:flex-none min-h-[38px] sm:min-h-0 px-3 py-1.5 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                      borderRadius: 'var(--radius-sm)',
                    }}
                    title="Draw the next card from the top of your library"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Draw Next Card
                  </button>
                </div>
              </div>

              {/* London Mulligan Bottom-Selection Prompt */}
              {!session.hasKept && session.cardsToBottom > 0 && (
                <div
                  role="status"
                  className="px-3 py-2 border text-xs flex flex-wrap items-center justify-between gap-2"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.12)',
                    borderColor: 'rgba(251, 191, 36, 0.45)',
                    color: 'var(--status-warning)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <span className="font-medium">
                    London Mulligan: Click {session.cardsToBottom} card{session.cardsToBottom === 1 ? '' : 's'} below to put on the bottom of your library.
                  </span>
                  <span className="font-mono font-semibold">
                    Selected: {selectedBottomUids.length} / {session.cardsToBottom}
                  </span>
                </div>
              )}

              {/* Sample Hand Card Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2.5">
                {session.hand.map((card, idx) => {
                  const bottomIndex = selectedBottomUids.indexOf(card.uid);
                  const isSelectedBottom = bottomIndex >= 0;
                  const selectable = !session.hasKept && session.cardsToBottom > 0;
                  const imgUrl = card.card ? getCardImageUrl(card.card, 'normal') : undefined;
                  const isTurnDraw = session.hasKept && idx >= session.hand.length - session.turnDraws;

                  return (
                    <button
                      key={card.uid}
                      type="button"
                      onClick={() => handleToggleBottom(card)}
                      disabled={!selectable}
                      data-testid={`sample-hand-card-${idx}`}
                      className={`relative group flex flex-col rounded-[var(--radius-md)] border overflow-hidden text-left transition-all ${
                        selectable ? 'cursor-pointer hover:-translate-y-0.5' : 'cursor-default'
                      }`}
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: isSelectedBottom
                          ? 'var(--status-warning)'
                          : isTurnDraw
                            ? 'var(--status-buff)'
                            : card.isLand
                              ? 'rgba(52, 211, 153, 0.45)'
                              : 'var(--border-subtle)',
                        boxShadow: isSelectedBottom
                          ? '0 0 0 2px rgba(251, 191, 36, 0.45)'
                          : undefined,
                        opacity: isSelectedBottom ? 0.72 : 1,
                      }}
                    >
                      <div className="relative aspect-[5/7] w-full overflow-hidden bg-[#101319]">
                        {imgUrl ? (
                          <img
                            src={imgUrl}
                            alt={card.cardName}
                            loading="lazy"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full p-2.5 flex flex-col justify-between">
                            <div>
                              <div className="text-[11px] font-semibold leading-tight line-clamp-3">
                                {card.cardName}
                              </div>
                              {card.manaCost && (
                                <div className="mt-1">
                                  <ManaCostDisplay manaCost={card.manaCost} size="xs" />
                                </div>
                              )}
                            </div>
                            <div className="text-[10px] truncate" style={{ color: 'var(--text-muted)' }}>
                              {card.typeLine || (card.isLand ? 'Land' : 'Spell')}
                            </div>
                          </div>
                        )}

                        {isSelectedBottom && (
                          <div
                            className="absolute inset-0 flex items-center justify-center"
                            style={{ backgroundColor: 'rgba(12, 14, 18, 0.62)' }}
                          >
                            <span
                              className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide"
                              style={{
                                backgroundColor: 'var(--status-warning)',
                                color: '#0c0e12',
                              }}
                            >
                              Bottom #{bottomIndex + 1}
                            </span>
                          </div>
                        )}

                        {isTurnDraw && !isSelectedBottom && (
                          <span
                            className="absolute top-1 left-1 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase"
                            style={{
                              backgroundColor: 'rgba(6, 78, 59, 0.92)',
                              color: '#d1fae5',
                            }}
                          >
                            Draw
                          </span>
                        )}
                      </div>

                      <div className="px-2 py-1.5 space-y-0.5">
                        <div
                          className="text-[11px] font-medium truncate"
                          style={{ color: 'var(--text-primary)' }}
                          title={card.cardName}
                        >
                          {card.cardName}
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px]">
                          <span
                            style={{
                              color: card.isLand ? 'var(--status-buff)' : 'var(--text-muted)',
                            }}
                          >
                            {card.isLand ? 'Land' : `CMC ${card.cmc}`}
                          </span>
                          {card.manaCost && <ManaCostDisplay manaCost={card.manaCost} size="xs" />}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {session.bottomed.length > 0 && (
                <div
                  className="px-3 py-2 border text-[11px] flex flex-wrap items-center gap-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                    Bottomed ({session.bottomed.length}):
                  </span>
                  {session.bottomed.map((c) => (
                    <span
                      key={c.uid}
                      className="px-1.5 py-0.5 border"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {c.cardName}
                    </span>
                  ))}
                </div>
              )}

              {/* Hypergeometric Turn 1–4 Opening Odds Panel */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
                {/* Land Drop Hit Probabilities */}
                <div
                  className="p-3.5 border space-y-2.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 gap-y-1">
                    <h3 className="text-xs font-semibold uppercase tracking-wide flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" style={{ color: 'var(--status-buff)' }} />
                      Hypergeometric Land Curve Odds
                    </h3>
                    <span
                      className="px-2 py-0.5 text-[11px] font-mono border"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      Avg Non-Land CMC: <strong style={{ color: 'var(--text-primary)' }}>{odds.averageNonLandCmc.toFixed(2)}</strong>
                    </span>
                  </div>

                  <div className="space-y-2">
                    {[
                      {
                        label: '≥ 2 Lands in Opening 7 (Turn 1)',
                        prob: odds.pAtLeast2LandsOpening7,
                        color: 'var(--status-buff)',
                      },
                      {
                        label: '≥ 3 Lands by Turn 3 (9 seen)',
                        prob: odds.pAtLeast3LandsByTurn3,
                        color: 'var(--accent-primary)',
                      },
                      {
                        label: '≥ 4 Lands by Turn 4 (10 seen)',
                        prob: odds.pAtLeast4LandsByTurn4,
                        color: 'var(--status-warning)',
                      },
                    ].map((row) => (
                      <div key={row.label} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span style={{ color: 'var(--text-secondary)' }}>{row.label}</span>
                          <span className="font-mono font-semibold" style={{ color: 'var(--text-primary)' }}>
                            {formatPct(row.prob)}
                          </span>
                        </div>
                        <div
                          className="h-2 w-full overflow-hidden"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <div
                            className="h-full transition-all"
                            style={{
                              width: formatPct(row.prob),
                              backgroundColor: row.color,
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Per-Color WUBRG Pip Availability on Curve */}
                <div
                  className="p-3.5 border space-y-2.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 gap-y-1">
                    <h3 className="text-xs font-semibold uppercase tracking-wide flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
                      Color Source Hit Odds (T1–T4)
                    </h3>
                    <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                      ≥1 source by Turn 1 / 2 / 3 / 4
                    </span>
                  </div>

                  {odds.colorOdds.length === 0 ? (
                    <p className="text-xs py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                      Colorless deck — no colored mana pips required.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {odds.colorOdds.map((row) => {
                        const meta = COLOR_BAR_META[row.color];
                        return (
                          <div key={row.color} className="space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2 gap-y-1 text-[11px]">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="w-4 h-4 rounded-full inline-flex items-center justify-center font-mono text-[10px] font-bold"
                                  style={{
                                    backgroundColor: meta.token,
                                    color: row.color === 'B' ? '#f4f1fa' : '#0c0e12',
                                  }}
                                >
                                  {meta.label}
                                </span>
                                <span style={{ color: 'var(--text-secondary)' }}>
                                  {row.sources} sources · {row.cardsRequiringColor} spells
                                </span>
                              </div>
                              <div className="font-mono text-[10px] flex items-center gap-1.5" style={{ color: 'var(--text-primary)' }}>
                                <span title="Turn 1 (7 cards)">T1 {formatPct(row.pTurn1)}</span>
                                <span style={{ color: 'var(--text-muted)' }}>·</span>
                                <span title="Turn 2 (8 cards)">T2 {formatPct(row.pTurn2)}</span>
                                <span style={{ color: 'var(--text-muted)' }}>·</span>
                                <span title="Turn 3 (9 cards)">T3 {formatPct(row.pTurn3)}</span>
                                <span style={{ color: 'var(--text-muted)' }}>·</span>
                                <span title="Turn 4 (10 cards)">T4 {formatPct(row.pTurn4)}</span>
                              </div>
                            </div>
                            <div
                              className="h-1.5 w-full overflow-hidden"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              <div
                                className="h-full transition-all"
                                style={{
                                  width: formatPct(row.pTurn3),
                                  backgroundColor: meta.token,
                                }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
