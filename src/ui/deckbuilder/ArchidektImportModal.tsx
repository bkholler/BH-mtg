import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Globe,
  Link2,
  Loader2,
  Lock,
  Upload,
  X,
} from 'lucide-react';
import type { Deck, DeckImportResult, DeckVisibility, ManaColor, UserProfile } from '@/types';
import { archidektService } from '@/services';
import { getCardImageUrl } from '@/ui/shared/ManaPips';

export interface ArchidektImportModalProps {
  user: UserProfile;
  onClose: () => void;
  onImportDeck: (deck: Deck) => Promise<void>;
}

const SAMPLE_EXPORT_PLACEHOLDER = `1x Aurelia, the Warleader [Commander{top}]
1x Sol Ring (cmm) 410 [Ramp]
1x Arcane Signet [Ramp]
1x Swords to Plowshares [Removal]
1x Command Tower [Lands]`;

export function ArchidektImportModal({ user, onClose, onImportDeck }: ArchidektImportModalProps) {
  const [tab, setTab] = useState<'url' | 'text'>('url');
  const [urlInput, setUrlInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [customDeckName, setCustomDeckName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DeckImportResult | null>(null);
  const [finalName, setFinalName] = useState('');
  const [visibility, setVisibility] = useState<DeckVisibility>('private');
  const [saving, setSaving] = useState(false);

  const extractedId = urlInput.trim() ? archidektService.extractArchidektDeckId(urlInput.trim()) : null;

  const handleParseUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const result = await archidektService.importFromArchidektUrl(urlInput.trim());
      setPreview(result);
      setFinalName(result.name || 'Imported Archidekt Deck');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to fetch from Archidekt. Try pasting the Archidekt text export instead.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleParseText = async (e: FormEvent) => {
    e.preventDefault();
    if (!textInput.trim()) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const result = await archidektService.importFromArchidektText(
        textInput,
        customDeckName.trim() || undefined
      );
      setPreview(result);
      setFinalName(result.name || customDeckName.trim() || 'Imported Deck');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse decklist text.');
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview) return;
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const identitySet = new Set<ManaColor>();
      for (const cmd of preview.commanders) {
        for (const c of cmd.card?.colorIdentity ?? []) {
          identitySet.add(c);
        }
      }
      if (identitySet.size === 0) {
        for (const entry of preview.cards) {
          for (const c of entry.card?.colorIdentity ?? []) {
            identitySet.add(c);
          }
        }
      }

      const firstCmd = preview.commanders[0]?.card;
      const newDeck: Deck = {
        id: `deck-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: finalName.trim() || preview.name || 'Imported Deck',
        ownerUid: user.uid,
        ownerName: user.displayName,
        visibility,
        format: 'commander',
        commanders: preview.commanders,
        cards: preview.cards,
        customCategories: Array.from(
          new Set([
            ...preview.customCategories,
            ...preview.cards.map((c) => c.categories[0]).filter(Boolean),
          ])
        ).filter(Boolean),
        sourceUrl: preview.sourceUrl,
        colorIdentity: Array.from(identitySet),
        coverImageUrl: firstCmd ? getCardImageUrl(firstCmd, 'artCrop') : undefined,
        createdAt: now,
        updatedAt: now,
      };
      await onImportDeck(newDeck);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save imported deck.');
    } finally {
      setSaving(false);
    }
  };

  const totalImportedCount = preview
    ? preview.commanders.reduce((sum, c) => sum + c.quantity, 0) +
      preview.cards.reduce((sum, c) => sum + c.quantity, 0)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(6, 8, 12, 0.78)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Import from Archidekt"
    >
      <div
        className="w-full max-w-[calc(100vw-1rem)] sm:max-w-2xl max-h-[90dvh] flex flex-col border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        {/* Header */}
        <div
          className="px-3.5 sm:px-5 py-3 sm:py-3.5 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Upload className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <h2 className="text-sm sm:text-base font-semibold truncate">
              Import Deck from Archidekt
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close import modal"
            className="p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer hover:opacity-80 shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div
          className="px-3 sm:px-5 pt-2.5 sm:pt-3 border-b grid grid-cols-2 sm:flex gap-1 sm:gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button
            type="button"
            onClick={() => {
              setTab('url');
              setError(null);
            }}
            className="px-2 sm:px-3 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center sm:justify-start gap-1.5 border-b-2 text-center leading-tight cursor-pointer"
            style={{
              borderColor: tab === 'url' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'url' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>Paste Archidekt URL / ID</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('text');
              setError(null);
            }}
            className="px-2 sm:px-3 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center sm:justify-start gap-1.5 border-b-2 text-center leading-tight cursor-pointer"
            style={{
              borderColor: tab === 'text' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'text' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>Paste Archidekt Decklist Text</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 sm:p-5 overflow-y-auto space-y-4">
          {tab === 'url' ? (
            <form onSubmit={handleParseUrl} className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Archidekt Deck URL or Numeric Deck ID
                </span>
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://archidekt.com/decks/1234567/my-commander-deck or 1234567"
                  className="w-full px-3 py-2 text-sm border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                />
              </label>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-2 text-xs">
                <span style={{ color: 'var(--text-muted)' }}>
                  {urlInput.trim()
                    ? extractedId
                      ? `Valid Archidekt Deck ID detected: #${extractedId}`
                      : 'Enter an official archidekt.com/decks/<id> URL or numeric deck ID.'
                    : 'Automatically scrapes the Archidekt deck and recreates all of its page categories.'}
                </span>
                <button
                  type="submit"
                  disabled={loading || !urlInput.trim()}
                  className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3.5 py-2 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#ffffff',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Fetch Deck
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleParseText} className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Deck Name (optional)
                </span>
                <input
                  type="text"
                  value={customDeckName}
                  onChange={(e) => setCustomDeckName(e.target.value)}
                  placeholder="My Commander Brew"
                  className="w-full px-3 py-2 text-sm border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Archidekt / MTGO / Moxfield Text Export (preserves [Category] tags)
                </span>
                <textarea
                  rows={8}
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder={SAMPLE_EXPORT_PLACEHOLDER}
                  className="w-full px-3 py-2 text-xs border outline-none resize-y"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    fontFamily: 'var(--font-mono)',
                    borderRadius: 'var(--radius-md)',
                  }}
                />
              </label>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={loading || !textInput.trim()}
                  className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3.5 py-2 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--accent-primary)',
                    color: '#ffffff',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Parse Decklist
                </button>
              </div>
            </form>
          )}

          {error && (
            <div
              role="alert"
              className="p-3 border flex items-start gap-2.5 text-xs"
              style={{
                backgroundColor: 'rgba(248, 113, 113, 0.08)',
                borderColor: 'var(--status-damage)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <AlertCircle
                className="w-4 h-4 shrink-0 mt-0.5"
                style={{ color: 'var(--status-damage)' }}
              />
              <div className="space-y-1">
                <div className="font-semibold" style={{ color: 'var(--status-damage)' }}>
                  Import Notice
                </div>
                <p>{error}</p>
                {tab === 'url' && (
                  <button
                    type="button"
                    onClick={() => {
                      setTab('text');
                      setError(null);
                    }}
                    className="underline cursor-pointer"
                    style={{ color: 'var(--accent-hover)' }}
                  >
                    Switch to Paste Archidekt Decklist Text
                  </button>
                )}
              </div>
            </div>
          )}

          {preview && (
            <div
              className="p-4 border space-y-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--status-success)' }} />
                  Ready to Import ({totalImportedCount} cards)
                </div>
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {preview.commanders.length} commander(s) &middot; {preview.customCategories.length}{' '}
                  categories
                </span>
              </div>

              <label className="block space-y-1">
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Save As Deck Name
                </span>
                <input
                  type="text"
                  value={finalName}
                  onChange={(e) => setFinalName(e.target.value)}
                  className="w-full px-3 py-2 sm:py-1.5 text-sm border outline-none min-h-[40px] sm:min-h-0"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Deck Visibility
                </span>
                <div
                  className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto border p-0.5"
                  role="group"
                  aria-label="Imported deck visibility"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setVisibility('private')}
                    className="px-2 sm:px-2.5 py-1.5 sm:py-1 min-h-[38px] sm:min-h-0 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor:
                        visibility === 'private' ? 'var(--bg-elevated)' : 'transparent',
                      color:
                        visibility === 'private'
                          ? 'var(--text-primary)'
                          : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Lock className="w-3 h-3 shrink-0" />
                    Private (Only Me)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility('public')}
                    className="px-2 sm:px-2.5 py-1.5 sm:py-1 min-h-[38px] sm:min-h-0 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor:
                        visibility === 'public' ? 'rgba(34, 197, 94, 0.16)' : 'transparent',
                      color:
                        visibility === 'public'
                          ? 'var(--status-success)'
                          : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <Globe className="w-3 h-3 shrink-0" />
                    Public (Pod Shared)
                  </button>
                </div>
              </div>

              {preview.customCategories.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {preview.customCategories.map((cat) => (
                    <span
                      key={cat}
                      className="px-2 py-0.5 text-[11px] border"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {cat}
                    </span>
                  ))}
                </div>
              )}

              {preview.unresolvedCards.length > 0 && (
                <div
                  className="p-2.5 border text-xs space-y-1"
                  style={{
                    backgroundColor: 'rgba(251, 191, 36, 0.08)',
                    borderColor: 'var(--status-warning)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <div className="font-semibold" style={{ color: 'var(--status-warning)' }}>
                    Unresolved Cards ({preview.unresolvedCards.length})
                  </div>
                  <p style={{ color: 'var(--text-secondary)' }}>
                    {preview.unresolvedCards.join(', ')}
                  </p>
                </div>
              )}

              {preview.warnings.length > 0 && (
                <ul className="space-y-1 text-xs" style={{ color: 'var(--status-warning)' }}>
                  {preview.warnings.map((w, i) => (
                    <li key={i}>&bull; {w}</li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs border cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  Reset
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleConfirmImport()}
                  className="px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--status-success)',
                    color: '#08150d',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  {saving ? 'Saving...' : 'Import Deck'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
