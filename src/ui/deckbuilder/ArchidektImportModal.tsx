import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Globe,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  Upload,
  User,
  X,
} from 'lucide-react';
import type {
  ArchidektProfileDeckSummary,
  ArchidektProfileFetchResult,
  Deck,
  DeckImportResult,
  DeckVisibility,
  UserProfile,
} from '@/types';
import { archidektService } from '@/services';
import { ColorIdentityPips } from '@/ui/shared/ManaPips';

export interface ArchidektImportModalProps {
  user: UserProfile;
  existingDecks?: Deck[];
  onClose: () => void;
  onImportDeck: (deck: Deck, options?: { select?: boolean }) => Promise<void>;
}

const SAMPLE_EXPORT_PLACEHOLDER = `1x Aurelia, the Warleader [Commander{top}]
1x Sol Ring (cmm) 410 [Ramp]
1x Arcane Signet [Ramp]
1x Swords to Plowshares [Removal]
1x Command Tower [Lands]`;

const ARCHIDEKT_FORMAT_LABELS: Record<number, string> = {
  1: 'Standard',
  2: 'Modern',
  3: 'Commander',
  4: 'Legacy',
  5: 'Vintage',
  6: 'Pauper',
  7: 'Custom',
  8: 'Frontier',
  9: 'Future Standard',
  10: 'Penny Dreadful',
  11: '1v1 Commander',
  12: 'Dual Commander',
  13: 'Brawl',
  14: 'Oathbreaker',
  15: 'Pioneer',
  16: 'Historic',
  17: 'Pauper EDH',
  18: 'Alchemy',
  19: 'Explorer',
  20: 'Historic Brawl',
  21: 'Gladiator',
  22: 'Premodern',
  23: 'Predh',
  24: 'Timeless',
};

function getArchidektFormatLabel(deckFormat: number): string {
  return ARCHIDEKT_FORMAT_LABELS[deckFormat] ?? `Format #${deckFormat}`;
}

type BatchDeckStatus =
  | { state: 'importing' }
  | { state: 'imported' }
  | { state: 'refreshed' }
  | { state: 'failed'; error: string }
  | { state: 'cancelled' };

interface BatchSummary {
  importedNew: number;
  updatedExisting: number;
  failed: number;
  cancelled: boolean;
}

export function ArchidektImportModal({
  user,
  existingDecks = [],
  onClose,
  onImportDeck,
}: ArchidektImportModalProps) {
  const [tab, setTab] = useState<'url' | 'profile' | 'text'>('url');
  const [urlInput, setUrlInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [customDeckName, setCustomDeckName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<DeckImportResult | null>(null);
  const [finalName, setFinalName] = useState('');
  const [visibility, setVisibility] = useState<DeckVisibility>('private');
  const [saving, setSaving] = useState(false);

  // Profile batch import state
  const [profileInput, setProfileInput] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileResult, setProfileResult] = useState<ArchidektProfileFetchResult | null>(null);
  const [commanderOnly, setCommanderOnly] = useState(true);
  const [selectedProfileIds, setSelectedProfileIds] = useState<Set<string>>(() => new Set());
  const [updateExistingInPlace, setUpdateExistingInPlace] = useState(true);
  const [profileVisibility, setProfileVisibility] = useState<DeckVisibility>('private');
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchCancelling, setBatchCancelling] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    currentName: string;
  } | null>(null);
  const [deckStatuses, setDeckStatuses] = useState<Record<string, BatchDeckStatus>>({});
  const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null);

  const cancelBatchRef = useRef(false);
  const mountedRef = useRef(true);
  const activeTabRef = useRef<'url' | 'profile' | 'text'>(tab);
  const urlRequestIdRef = useRef(0);
  const textRequestIdRef = useRef(0);
  const profileRequestIdRef = useRef(0);

  activeTabRef.current = tab;

  const isBusy = loading || profileLoading || saving || batchRunning;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelBatchRef.current = true;
      urlRequestIdRef.current += 1;
      textRequestIdRef.current += 1;
      profileRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isBusy, onClose]);

  const existingDeckByArchidektId = useMemo(() => {
    const map = new Map<string, Deck>();
    for (const deck of existingDecks) {
      if (deck.ownerUid !== user.uid || !deck.sourceUrl) continue;
      const id = archidektService.extractArchidektDeckId(deck.sourceUrl);
      if (id && !map.has(id)) {
        map.set(id, deck);
      }
    }
    return map;
  }, [existingDecks, user.uid]);

  const extractedId = urlInput.trim()
    ? archidektService.extractArchidektDeckId(urlInput.trim())
    : null;

  const extractedUsername = profileInput.trim()
    ? archidektService.extractArchidektUsername(profileInput.trim())
    : null;

  const previewArchidektId = preview?.sourceUrl
    ? archidektService.extractArchidektDeckId(preview.sourceUrl)
    : null;
  const matchedExistingDeck =
    tab === 'url' && previewArchidektId
      ? (existingDeckByArchidektId.get(previewArchidektId) ?? null)
      : null;

  const commanderProfileDecksCount = useMemo(
    () => (profileResult ? profileResult.decks.filter((d) => d.isCommander).length : 0),
    [profileResult]
  );

  const visibleProfileDecks: ArchidektProfileDeckSummary[] = useMemo(() => {
    if (!profileResult) return [];
    if (commanderOnly) {
      return profileResult.decks.filter((d) => d.isCommander);
    }
    return profileResult.decks;
  }, [profileResult, commanderOnly]);

  const selectedVisibleDecks = useMemo(
    () => visibleProfileDecks.filter((d) => selectedProfileIds.has(d.id)),
    [visibleProfileDecks, selectedProfileIds]
  );

  const switchTab = (nextTab: 'url' | 'profile' | 'text') => {
    if (isBusy || nextTab === tab) return;
    urlRequestIdRef.current += 1;
    textRequestIdRef.current += 1;
    profileRequestIdRef.current += 1;
    setTab(nextTab);
    setError(null);
    setPreview(null);
  };

  const handleParseUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || isBusy) return;
    const reqId = ++urlRequestIdRef.current;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const result = await archidektService.importFromArchidektUrl(urlInput.trim());
      if (
        !mountedRef.current ||
        urlRequestIdRef.current !== reqId ||
        activeTabRef.current !== 'url'
      ) {
        return;
      }
      setPreview(result);
      setFinalName(result.name || 'Imported Archidekt Deck');
    } catch (err) {
      if (
        !mountedRef.current ||
        urlRequestIdRef.current !== reqId ||
        activeTabRef.current !== 'url'
      ) {
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to fetch from Archidekt. Try pasting the Archidekt text export instead.'
      );
    } finally {
      if (mountedRef.current && urlRequestIdRef.current === reqId) {
        setLoading(false);
      }
    }
  };

  const handleParseText = async (e: FormEvent) => {
    e.preventDefault();
    if (!textInput.trim() || isBusy) return;
    const reqId = ++textRequestIdRef.current;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const result = await archidektService.importFromArchidektText(
        textInput,
        customDeckName.trim() || undefined
      );
      if (
        !mountedRef.current ||
        textRequestIdRef.current !== reqId ||
        activeTabRef.current !== 'text'
      ) {
        return;
      }
      setPreview(result);
      setFinalName(result.name || customDeckName.trim() || 'Imported Deck');
    } catch (err) {
      if (
        !mountedRef.current ||
        textRequestIdRef.current !== reqId ||
        activeTabRef.current !== 'text'
      ) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Failed to parse decklist text.');
    } finally {
      if (mountedRef.current && textRequestIdRef.current === reqId) {
        setLoading(false);
      }
    }
  };

  const handleFetchProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!profileInput.trim() || batchRunning || saving || loading) return;
    const reqId = ++profileRequestIdRef.current;
    setProfileLoading(true);
    setError(null);
    setProfileResult(null);
    setDeckStatuses({});
    setBatchSummary(null);
    setBatchProgress(null);
    try {
      const result = await archidektService.fetchArchidektProfileDecks(profileInput.trim());
      if (
        !mountedRef.current ||
        profileRequestIdRef.current !== reqId ||
        activeTabRef.current !== 'profile'
      ) {
        return;
      }
      const hasCommanderDecks = result.decks.some((d) => d.isCommander);
      const defaultCommanderOnly = hasCommanderDecks;
      const initialVisible = defaultCommanderOnly
        ? result.decks.filter((d) => d.isCommander)
        : result.decks;

      setProfileResult(result);
      setCommanderOnly(defaultCommanderOnly);
      setSelectedProfileIds(new Set(initialVisible.map((d) => d.id)));
    } catch (err) {
      if (
        !mountedRef.current ||
        profileRequestIdRef.current !== reqId ||
        activeTabRef.current !== 'profile'
      ) {
        return;
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to load decks from Archidekt profile.'
      );
    } finally {
      if (mountedRef.current && profileRequestIdRef.current === reqId) {
        setProfileLoading(false);
      }
    }
  };

  const handleConfirmImport = async (mode: 'new' | 'refresh') => {
    if (!preview || saving) return;
    setSaving(true);
    setError(null);
    try {
      if (mode === 'refresh' && matchedExistingDeck) {
        const merged = archidektService.mergeRefreshedDeck(matchedExistingDeck, preview, {
          nameOverride: finalName.trim() || undefined,
        });
        await onImportDeck(merged.deck, { select: true });
      } else {
        const newDeck = archidektService.buildDeckFromImportResult({
          imported: preview,
          ownerUid: user.uid,
          ownerName: user.displayName,
          visibility,
          nameOverride: finalName.trim() || undefined,
        });
        await onImportDeck(newDeck, { select: true });
      }
      if (mountedRef.current) {
        onClose();
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to save imported deck.');
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const toggleProfileDeckSelection = (deckId: string) => {
    setSelectedProfileIds((prev) => {
      const next = new Set(prev);
      if (next.has(deckId)) {
        next.delete(deckId);
      } else {
        next.add(deckId);
      }
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    setSelectedProfileIds((prev) => {
      const next = new Set(prev);
      for (const d of visibleProfileDecks) {
        next.add(d.id);
      }
      return next;
    });
  };

  const handleClearVisible = () => {
    setSelectedProfileIds((prev) => {
      const next = new Set(prev);
      for (const d of visibleProfileDecks) {
        next.delete(d.id);
      }
      return next;
    });
  };

  const handleRunProfileBatchImport = async () => {
    const queue = [...selectedVisibleDecks];
    if (queue.length === 0 || batchRunning) return;

    cancelBatchRef.current = false;
    setBatchRunning(true);
    setBatchCancelling(false);
    setError(null);
    setBatchSummary(null);
    setDeckStatuses({});

    let importedNew = 0;
    let updatedExisting = 0;
    let failed = 0;
    let cancelled = false;

    const markRemainingCancelled = (startIndex: number) => {
      if (!mountedRef.current) return;
      setDeckStatuses((prev) => {
        const next = { ...prev };
        for (let j = startIndex; j < queue.length; j += 1) {
          next[queue[j].id] = { state: 'cancelled' };
        }
        return next;
      });
    };

    for (let i = 0; i < queue.length; i += 1) {
      const summary = queue[i];
      if (cancelBatchRef.current) {
        cancelled = true;
        markRemainingCancelled(i);
        break;
      }

      if (mountedRef.current) {
        setBatchProgress({
          current: i + 1,
          total: queue.length,
          currentName: summary.name,
        });
        setDeckStatuses((prev) => ({
          ...prev,
          [summary.id]: { state: 'importing' },
        }));
      }

      try {
        const imported = await archidektService.importFromArchidektUrl(summary.sourceUrl);
        if (cancelBatchRef.current) {
          cancelled = true;
          markRemainingCancelled(i);
          break;
        }

        const existingMatch = existingDeckByArchidektId.get(summary.id);
        if (existingMatch && updateExistingInPlace) {
          const merged = archidektService.mergeRefreshedDeck(existingMatch, imported);
          await onImportDeck(merged.deck, { select: false });
          updatedExisting += 1;
          if (mountedRef.current) {
            setDeckStatuses((prev) => ({
              ...prev,
              [summary.id]: { state: 'refreshed' },
            }));
          }
        } else {
          const built = archidektService.buildDeckFromImportResult({
            imported,
            ownerUid: user.uid,
            ownerName: user.displayName,
            visibility: profileVisibility,
          });
          await onImportDeck(built, { select: false });
          importedNew += 1;
          if (mountedRef.current) {
            setDeckStatuses((prev) => ({
              ...prev,
              [summary.id]: { state: 'imported' },
            }));
          }
        }
      } catch (err) {
        if (cancelBatchRef.current) {
          cancelled = true;
          markRemainingCancelled(i);
          break;
        }
        failed += 1;
        const message = err instanceof Error ? err.message : 'Failed to import deck';
        if (mountedRef.current) {
          setDeckStatuses((prev) => ({
            ...prev,
            [summary.id]: { state: 'failed', error: message },
          }));
        }
      }
    }

    if (mountedRef.current) {
      setBatchRunning(false);
      setBatchCancelling(false);
      setBatchProgress(null);
      setBatchSummary({ importedNew, updatedExisting, failed, cancelled });
    }
  };

  const handleCancelBatch = () => {
    cancelBatchRef.current = true;
    setBatchCancelling(true);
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
              Import from Archidekt
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              cancelBatchRef.current = true;
              onClose();
            }}
            aria-label="Close import modal"
            className="p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer hover:opacity-80 shrink-0"
            style={{ color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3 Clean Responsive Tabs */}
        <div
          role="tablist"
          aria-label="Archidekt import methods"
          className="px-3 sm:px-5 pt-2.5 sm:pt-3 border-b grid grid-cols-3 sm:flex gap-1 sm:gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'url'}
            disabled={isBusy}
            onClick={() => switchTab('url')}
            className="px-2 sm:px-3 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center sm:justify-start gap-1.5 border-b-2 text-center leading-tight cursor-pointer disabled:opacity-50"
            style={{
              borderColor: tab === 'url' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'url' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>Deck URL / ID</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'profile'}
            disabled={isBusy}
            onClick={() => switchTab('profile')}
            className="px-2 sm:px-3 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center sm:justify-start gap-1.5 border-b-2 text-center leading-tight cursor-pointer disabled:opacity-50"
            style={{
              borderColor: tab === 'profile' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'profile' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <User className="w-3.5 h-3.5 shrink-0" />
            <span>Archidekt Profile</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'text'}
            disabled={isBusy}
            onClick={() => switchTab('text')}
            className="px-2 sm:px-3 py-2 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center sm:justify-start gap-1.5 border-b-2 text-center leading-tight cursor-pointer disabled:opacity-50"
            style={{
              borderColor: tab === 'text' ? 'var(--accent-primary)' : 'transparent',
              color: tab === 'text' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>Decklist Text</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-3.5 sm:p-5 overflow-y-auto space-y-4">
          {tab === 'url' && (
            <form onSubmit={handleParseUrl} className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Archidekt Deck URL or Numeric Deck ID
                </span>
                <input
                  type="text"
                  value={urlInput}
                  disabled={isBusy}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://archidekt.com/decks/1234567/my-commander-deck or 1234567"
                  className="w-full px-3 py-2 text-sm border outline-none disabled:opacity-60"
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
                    : 'Automatically imports the Archidekt deck and recreates all of its page categories.'}
                </span>
                <button
                  type="submit"
                  disabled={isBusy || !urlInput.trim()}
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
          )}

          {tab === 'profile' && (
            <div className="space-y-4">
              <form onSubmit={handleFetchProfile} className="space-y-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    Archidekt Profile URL or Username
                  </span>
                  <input
                    type="text"
                    value={profileInput}
                    disabled={batchRunning || saving || loading}
                    onChange={(e) => setProfileInput(e.target.value)}
                    placeholder="https://archidekt.com/u/fdtomlin or fdtomlin"
                    className="w-full px-3 py-2 text-sm border outline-none disabled:opacity-60"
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
                    {profileInput.trim()
                      ? extractedUsername
                        ? `Valid Archidekt profile detected: @${extractedUsername}`
                        : 'Enter an official archidekt.com/u/<username> URL or valid Archidekt username.'
                      : 'Pull all public decks from an Archidekt profile to import or refresh in one batch.'}
                  </span>
                  <button
                    type="submit"
                    disabled={batchRunning || saving || loading || !profileInput.trim()}
                    className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3.5 py-2 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: '#ffffff',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    {profileLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Find Decks
                  </button>
                </div>
              </form>

              {profileResult && (
                <div
                  className="p-3.5 sm:p-4 border space-y-3"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-strong)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs sm:text-sm font-semibold">
                      @{profileResult.username} &middot; {profileResult.decks.length} deck
                      {profileResult.decks.length === 1 ? '' : 's'} found
                    </div>
                    {profileResult.truncated && (
                      <span className="text-[11px]" style={{ color: 'var(--status-warning)' }}>
                        Showing first {profileResult.decks.length} of {profileResult.totalCount}
                      </span>
                    )}
                  </div>

                  {profileResult.decks.length === 0 ? (
                    <p className="text-xs py-3 text-center" style={{ color: 'var(--text-muted)' }}>
                      No public decks found for @{profileResult.username}.
                    </p>
                  ) : (
                    <>
                      {/* Filter & Batch Options */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={commanderOnly}
                            disabled={batchRunning}
                            onChange={(e) => setCommanderOnly(e.target.checked)}
                          />
                          <span>Commander only ({commanderProfileDecksCount})</span>
                        </label>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={batchRunning || visibleProfileDecks.length === 0}
                            onClick={handleSelectAllVisible}
                            className="px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] border cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            disabled={batchRunning || selectedVisibleDecks.length === 0}
                            onClick={handleClearVisible}
                            className="px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] border cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={updateExistingInPlace}
                            disabled={batchRunning}
                            onChange={(e) => setUpdateExistingInPlace(e.target.checked)}
                          />
                          <span>Update existing linked decks in place</span>
                        </label>

                        <div
                          className="inline-flex border p-0.5"
                          role="group"
                          aria-label="Visibility for newly imported profile decks"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            borderRadius: 'var(--radius-md)',
                          }}
                        >
                          <button
                            type="button"
                            disabled={batchRunning}
                            aria-pressed={profileVisibility === 'private'}
                            onClick={() => setProfileVisibility('private')}
                            className="px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor:
                                profileVisibility === 'private'
                                  ? 'var(--bg-elevated)'
                                  : 'transparent',
                              color:
                                profileVisibility === 'private'
                                  ? 'var(--text-primary)'
                                  : 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <Lock className="w-3 h-3" />
                            Private
                          </button>
                          <button
                            type="button"
                            disabled={batchRunning}
                            aria-pressed={profileVisibility === 'public'}
                            onClick={() => setProfileVisibility('public')}
                            className="px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor:
                                profileVisibility === 'public'
                                  ? 'rgba(34, 197, 94, 0.16)'
                                  : 'transparent',
                              color:
                                profileVisibility === 'public'
                                  ? 'var(--status-success)'
                                  : 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <Globe className="w-3 h-3" />
                            Public
                          </button>
                        </div>
                      </div>

                      {/* Scrollable Deck Checklist */}
                      <div
                        className="max-h-[250px] overflow-y-auto space-y-1.5 pr-0.5"
                        aria-label="Profile decks list"
                      >
                        {visibleProfileDecks.length === 0 ? (
                          <p
                            className="text-xs py-4 text-center"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            No decks match the current filter. Uncheck &ldquo;Commander only&rdquo;
                            to see all formats.
                          </p>
                        ) : (
                          visibleProfileDecks.map((deck) => {
                            const checked = selectedProfileIds.has(deck.id);
                            const existingMatch = existingDeckByArchidektId.get(deck.id);
                            const status = deckStatuses[deck.id];

                            return (
                              <label
                                key={deck.id}
                                className="p-2.5 border flex flex-col gap-1.5 cursor-pointer transition-colors"
                                style={{
                                  backgroundColor: checked
                                    ? 'var(--bg-surface)'
                                    : 'var(--bg-canvas)',
                                  borderColor: checked
                                    ? 'var(--accent-primary)'
                                    : 'var(--border-subtle)',
                                  borderRadius: 'var(--radius-sm)',
                                }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={batchRunning}
                                      aria-label={`Select ${deck.name}`}
                                      onChange={() => toggleProfileDeckSelection(deck.id)}
                                      className="shrink-0"
                                    />
                                    <span className="text-xs font-semibold truncate">
                                      {deck.name}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <ColorIdentityPips colors={deck.colorIdentity} size="xs" />
                                    <span
                                      className="text-[11px]"
                                      style={{
                                        color: 'var(--text-muted)',
                                        fontFamily: 'var(--font-mono)',
                                      }}
                                    >
                                      {deck.size} cards
                                    </span>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-1.5 pl-5 text-[11px]">
                                  <div className="flex items-center flex-wrap gap-1.5">
                                    {!deck.isCommander && (
                                      <span
                                        className="px-1.5 py-0.5 border"
                                        style={{
                                          backgroundColor: 'var(--bg-canvas)',
                                          borderColor: 'var(--border-subtle)',
                                          color: 'var(--text-muted)',
                                          borderRadius: 'var(--radius-sm)',
                                        }}
                                      >
                                        {getArchidektFormatLabel(deck.deckFormat)}
                                      </span>
                                    )}
                                    {existingMatch && (
                                      <span
                                        className="px-1.5 py-0.5 border font-medium"
                                        style={{
                                          backgroundColor: 'rgba(59, 130, 246, 0.12)',
                                          borderColor: 'var(--accent-primary)',
                                          color: 'var(--accent-hover)',
                                          borderRadius: 'var(--radius-sm)',
                                        }}
                                      >
                                        Already Imported
                                      </span>
                                    )}
                                  </div>

                                  {status && (
                                    <span className="inline-flex items-center gap-1 font-medium">
                                      {status.state === 'importing' && (
                                        <>
                                          <Loader2
                                            className="w-3 h-3 animate-spin"
                                            style={{ color: 'var(--accent-primary)' }}
                                          />
                                          <span style={{ color: 'var(--accent-hover)' }}>
                                            Importing...
                                          </span>
                                        </>
                                      )}
                                      {status.state === 'imported' && (
                                        <>
                                          <CheckCircle2
                                            className="w-3 h-3"
                                            style={{ color: 'var(--status-success)' }}
                                          />
                                          <span style={{ color: 'var(--status-success)' }}>
                                            Imported
                                          </span>
                                        </>
                                      )}
                                      {status.state === 'refreshed' && (
                                        <>
                                          <RefreshCw
                                            className="w-3 h-3"
                                            style={{ color: 'var(--status-success)' }}
                                          />
                                          <span style={{ color: 'var(--status-success)' }}>
                                            Refreshed
                                          </span>
                                        </>
                                      )}
                                      {status.state === 'failed' && (
                                        <>
                                          <AlertCircle
                                            className="w-3 h-3 shrink-0"
                                            style={{ color: 'var(--status-damage)' }}
                                          />
                                          <span style={{ color: 'var(--status-damage)' }}>
                                            Failed: {status.error}
                                          </span>
                                        </>
                                      )}
                                      {status.state === 'cancelled' && (
                                        <span style={{ color: 'var(--text-muted)' }}>
                                          Cancelled
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </div>
                              </label>
                            );
                          })
                        )}
                      </div>

                      {/* Live Progress Bar */}
                      {batchRunning && batchProgress && (
                        <div className="space-y-1.5 pt-1" role="status" aria-live="polite">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                              Importing {batchProgress.current} / {batchProgress.total}: &ldquo;
                              {batchProgress.currentName}&rdquo;
                            </span>
                            <button
                              type="button"
                              disabled={batchCancelling}
                              onClick={handleCancelBatch}
                              className="px-2.5 sm:px-2 py-1.5 sm:py-0.5 min-h-[36px] sm:min-h-0 text-[11px] border cursor-pointer shrink-0 disabled:opacity-50"
                              style={{
                                backgroundColor: 'var(--bg-canvas)',
                                borderColor: 'var(--status-damage)',
                                color: 'var(--status-damage)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              {batchCancelling ? 'Cancelling...' : 'Cancel'}
                            </button>
                          </div>
                          <div
                            role="progressbar"
                            aria-label="Profile batch import progress"
                            aria-valuenow={batchProgress.current}
                            aria-valuemin={0}
                            aria-valuemax={batchProgress.total}
                            className="w-full h-2 overflow-hidden"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <div
                              className="h-full transition-all"
                              style={{
                                width: `${Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100)}%`,
                                backgroundColor: 'var(--accent-primary)',
                              }}
                            />
                          </div>
                        </div>
                      )}

                      {/* Batch Completion Summary */}
                      {!batchRunning && batchSummary && (
                        <div
                          role="status"
                          aria-live="polite"
                          className="p-2.5 border text-xs flex flex-wrap items-center justify-between gap-2"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor:
                              batchSummary.failed > 0
                                ? 'var(--status-warning)'
                                : 'var(--status-success)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <span style={{ color: 'var(--text-primary)' }}>
                            Imported {batchSummary.importedNew} new &middot; Updated{' '}
                            {batchSummary.updatedExisting} existing &middot; {batchSummary.failed}{' '}
                            failed
                            {batchSummary.cancelled ? ' (cancelled)' : ''}
                          </span>
                        </div>
                      )}

                      {/* Batch Footer Actions */}
                      <div className="flex flex-wrap justify-end gap-2 pt-1">
                        {!batchRunning && batchSummary && (
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium border cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                              borderRadius: 'var(--radius-md)',
                            }}
                          >
                            Done
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={batchRunning || selectedVisibleDecks.length === 0}
                          onClick={() => void handleRunProfileBatchImport()}
                          className="px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--status-success)',
                            color: '#08150d',
                            borderRadius: 'var(--radius-md)',
                          }}
                        >
                          {batchRunning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {batchRunning
                            ? 'Importing...'
                            : `Import Selected (${selectedVisibleDecks.length})`}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'text' && (
            <form onSubmit={handleParseText} className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  Deck Name (optional)
                </span>
                <input
                  type="text"
                  value={customDeckName}
                  disabled={isBusy}
                  onChange={(e) => setCustomDeckName(e.target.value)}
                  placeholder="My Commander Brew"
                  className="w-full px-3 py-2 text-sm border outline-none disabled:opacity-60"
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
                  disabled={isBusy}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder={SAMPLE_EXPORT_PLACEHOLDER}
                  className="w-full px-3 py-2 text-xs border outline-none resize-y disabled:opacity-60"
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
                  disabled={isBusy || !textInput.trim()}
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
                    disabled={isBusy}
                    onClick={() => switchTab('text')}
                    className="underline cursor-pointer disabled:opacity-50"
                    style={{ color: 'var(--accent-hover)' }}
                  >
                    Switch to Decklist Text
                  </button>
                )}
              </div>
            </div>
          )}

          {tab !== 'profile' && preview && (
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
                  <CheckCircle2
                    className="w-4 h-4 shrink-0"
                    style={{ color: 'var(--status-success)' }}
                  />
                  Ready to Import ({totalImportedCount} cards)
                </div>
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {preview.commanders.length} commander(s) &middot; {preview.customCategories.length}{' '}
                  categories
                </span>
              </div>

              {matchedExistingDeck && (
                <div
                  className="px-3 py-2 border text-xs flex items-center gap-2"
                  style={{
                    backgroundColor: 'rgba(59, 130, 246, 0.1)',
                    borderColor: 'var(--accent-primary)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <RefreshCw
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--accent-hover)' }}
                  />
                  <span>
                    Linked to existing deck: <strong>&ldquo;{matchedExistingDeck.name}&rdquo;</strong>
                  </span>
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Save As Deck Name
                </span>
                <input
                  type="text"
                  value={finalName}
                  disabled={saving}
                  onChange={(e) => setFinalName(e.target.value)}
                  className="w-full px-3 py-2 sm:py-1.5 text-sm border outline-none min-h-[40px] sm:min-h-0 disabled:opacity-60"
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
                  {matchedExistingDeck ? 'New Copy Visibility' : 'Deck Visibility'}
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
                    disabled={saving}
                    aria-pressed={visibility === 'private'}
                    onClick={() => setVisibility('private')}
                    className="px-2 sm:px-2.5 py-1.5 sm:py-1 min-h-[38px] sm:min-h-0 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                    disabled={saving}
                    aria-pressed={visibility === 'public'}
                    onClick={() => setVisibility('public')}
                    className="px-2 sm:px-2.5 py-1.5 sm:py-1 min-h-[38px] sm:min-h-0 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                  disabled={saving}
                  onClick={() => setPreview(null)}
                  className="px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs border cursor-pointer disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-secondary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  Reset
                </button>
                {matchedExistingDeck ? (
                  <>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleConfirmImport('new')}
                      className="px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium border cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      Import as New Copy
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleConfirmImport('refresh')}
                      className="px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--status-success)',
                        color: '#08150d',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {saving ? 'Refreshing...' : 'Refresh Existing Deck'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleConfirmImport('new')}
                    className="px-4 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium cursor-pointer disabled:opacity-50"
                    style={{
                      backgroundColor: 'var(--status-success)',
                      color: '#08150d',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    {saving ? 'Saving...' : 'Import Deck'}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
