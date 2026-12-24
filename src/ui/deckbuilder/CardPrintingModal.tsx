import { useEffect, useMemo, useState } from 'react';
import { Check, Image as ImageIcon, Loader2, Search, X } from 'lucide-react';
import type { CardData } from '@/types';
import { scryfallService } from '@/services';
import { getCardImageUrl } from '@/ui/shared/ManaPips';

export interface CardPrintingModalProps {
  cardName: string;
  currentScryfallId?: string;
  onSelectPrinting: (printing: CardData) => void | Promise<void>;
  onClose: () => void;
}

function getRarityColor(rarity?: string): string {
  switch (rarity?.toLowerCase()) {
    case 'mythic':
      return 'var(--mana-r)';
    case 'rare':
      return 'var(--status-warning)';
    case 'uncommon':
      return 'var(--text-primary)';
    default:
      return 'var(--text-muted)';
  }
}

export function CardPrintingModal({
  cardName,
  currentScryfallId,
  onSelectPrinting,
  onClose,
}: CardPrintingModalProps) {
  const [printings, setPrintings] = useState<CardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [selectingId, setSelectingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void scryfallService
      .getCardPrintings(cardName)
      .then((results) => {
        if (cancelled) return;
        setPrintings(results);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Unable to load card printings.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [cardName]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const filteredPrintings = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return printings;
    return printings.filter(
      (p) =>
        p.set.toLowerCase().includes(q) ||
        p.collectorNumber.toLowerCase().includes(q) ||
        (p.rarity ?? '').toLowerCase().includes(q)
    );
  }, [printings, filterText]);

  const handleChoose = async (printing: CardData) => {
    setSelectingId(printing.id);
    try {
      await onSelectPrinting(printing);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save selected printing.');
      setSelectingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(6, 8, 12, 0.8)' }}
      role="dialog"
      aria-modal="true"
      aria-label={`Choose Art and Printing for ${cardName}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-4xl max-h-[90dvh] flex flex-col border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-3.5 sm:px-5 py-3 sm:py-3.5 border-b flex items-center justify-between gap-2.5 sm:gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <ImageIcon className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold truncate">
                Alt Art / Printings — {cardName}
              </h2>
              <p className="text-[11px] leading-snug" style={{ color: 'var(--text-muted)' }}>
                Pick a Scryfall printing (standard, showcase, borderless, retro, extended art) to
                use on the tabletop.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close printing picker"
            className="p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer hover:opacity-80 shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filter Bar */}
        {!loading && printings.length > 0 && (
          <div
            className="px-3.5 sm:px-5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2.5 sm:gap-3"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="relative flex-1 min-w-0 w-full sm:min-w-[200px] sm:max-w-sm">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                aria-label="Filter printings"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter by set code (e.g. cmm, sld) or #..."
                className="w-full pl-8 pr-3 py-2 sm:py-1.5 min-h-[38px] sm:min-h-0 text-xs border outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              />
            </div>
            <span
              className="text-xs shrink-0"
              style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
            >
              {filteredPrintings.length} of {printings.length} printing(s)
            </span>
          </div>
        )}

        {/* Body */}
        <div className="p-3.5 sm:p-5 overflow-y-auto flex-1">
          {loading ? (
            <div
              className="py-16 flex flex-col items-center justify-center gap-2.5 text-xs"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: 'var(--accent-primary)' }} />
              <span>Loading Scryfall printings for {cardName}...</span>
            </div>
          ) : error ? (
            <div
              role="alert"
              className="p-4 border text-xs"
              style={{
                backgroundColor: 'rgba(248, 113, 113, 0.08)',
                borderColor: 'var(--status-damage)',
                color: 'var(--status-damage)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {error}
            </div>
          ) : filteredPrintings.length === 0 ? (
            <p className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              No matching printings found.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 sm:gap-3.5">
              {filteredPrintings.map((printing) => {
                const isSelected = Boolean(currentScryfallId && printing.id === currentScryfallId);
                const isSavingThis = selectingId === printing.id;
                const imgUrl = getCardImageUrl(printing, 'normal');

                return (
                  <button
                    key={`${printing.id}-${printing.set}-${printing.collectorNumber}`}
                    type="button"
                    disabled={selectingId !== null}
                    onClick={() => void handleChoose(printing)}
                    aria-label={`Select ${printing.name} (${printing.set.toUpperCase()} #${printing.collectorNumber})`}
                    className="group text-left border overflow-hidden transition-all cursor-pointer hover:brightness-110 disabled:opacity-60 flex flex-col"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: isSelected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                      boxShadow: isSelected ? '0 0 0 1px var(--accent-primary)' : undefined,
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div
                      className="relative aspect-[63/88] w-full overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={`${printing.name} — ${printing.set.toUpperCase()} #${printing.collectorNumber}`}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div
                          className="w-full h-full flex items-center justify-center p-3 text-center text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {printing.name}
                        </div>
                      )}

                      {isSelected && (
                        <span
                          className="absolute top-2 right-2 px-1.5 py-0.5 text-[10px] font-semibold flex items-center gap-1"
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: '#ffffff',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <Check className="w-3 h-3" />
                          Selected
                        </span>
                      )}

                      {isSavingThis && (
                        <div
                          className="absolute inset-0 flex items-center justify-center"
                          style={{ backgroundColor: 'rgba(12, 14, 18, 0.65)' }}
                        >
                          <Loader2
                            className="w-5 h-5 animate-spin"
                            style={{ color: 'var(--accent-hover)' }}
                          />
                        </div>
                      )}
                    </div>

                    <div
                      className="px-2 sm:px-2.5 py-1.5 sm:py-2 border-t flex items-center justify-between gap-1 sm:gap-1.5 text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="px-1.5 py-0.5 font-semibold uppercase border"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                            fontFamily: 'var(--font-mono)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {printing.set}
                        </span>
                        <span
                          className="truncate"
                          style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
                        >
                          #{printing.collectorNumber}
                        </span>
                      </div>

                      {printing.rarity && (
                        <span
                          className="text-[10px] capitalize shrink-0"
                          style={{ color: getRarityColor(printing.rarity) }}
                        >
                          {printing.rarity}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
