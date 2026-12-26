import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Dices,
  Download,
  ExternalLink,
  FolderPlus,
  Globe,
  Image as ImageIcon,
  Info,
  Link2,
  Loader2,
  Lock,
  Minus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type {
  CardData,
  Deck,
  DeckCardEntry,
  DeckGroupBy,
  DeckVisibility,
  ManaColor,
  UserProfile,
} from '@/types';
import { getCardAutomationTier, validateDeck } from '@/engine';
import { archidektService, getDeckVisibility, scryfallService } from '@/services';
import {
  AutomationTierBadge,
  ColorIdentityPips,
  getCardImageUrl,
  getPrimaryCardType,
  ManaCostDisplay,
  parseManaSymbols,
} from '@/ui/shared/ManaPips';
import { ArchidektImportModal } from './ArchidektImportModal';
import { CardPrintingModal } from './CardPrintingModal';
import { SampleHandModal } from './SampleHandModal';

export interface DeckbuilderViewProps {
  user: UserProfile;
  decks: Deck[];
  sharedDecks?: Deck[];
  onRefreshSharedDecks?: () => Promise<void>;
  onSaveDeck: (deck: Deck) => Promise<Deck>;
  onDeleteDeck: (deckId: string) => Promise<void>;
  onQuickSoloGoldfish: (deck: Deck) => Promise<void>;
  onQuickBotPod: (deck: Deck) => Promise<void>;
}

const DEFAULT_CATEGORIES = [
  'Ramp',
  'Card Draw',
  'Removal',
  'Board Wipes',
  'Synergy',
  'Creatures',
  'Lands',
];

const PIP_COLORS: Array<{ key: ManaColor; label: string; token: string }> = [
  { key: 'W', label: 'White', token: 'var(--mana-w)' },
  { key: 'U', label: 'Blue', token: 'var(--mana-u)' },
  { key: 'B', label: 'Black', token: 'var(--mana-b)' },
  { key: 'R', label: 'Red', token: 'var(--mana-r)' },
  { key: 'G', label: 'Green', token: 'var(--mana-g)' },
  { key: 'C', label: 'Colorless', token: 'var(--mana-c)' },
];

function getColorBucket(entry: DeckCardEntry): string {
  const typeLine = entry.card?.typeLine?.toLowerCase() ?? '';
  if (typeLine.includes('land')) return 'Lands';
  const colors = (entry.card?.colors ?? []).filter((c) => c !== 'C');
  if (colors.length === 0) return 'Colorless';
  if (colors.length > 1) return 'Multicolor';
  const map: Record<string, string> = {
    W: 'White',
    U: 'Blue',
    B: 'Black',
    R: 'Red',
    G: 'Green',
  };
  return map[colors[0]] ?? 'Colorless';
}

function getCmcBucket(entry: DeckCardEntry): string {
  const typeLine = entry.card?.typeLine?.toLowerCase() ?? '';
  if (typeLine.includes('land')) return 'Lands';
  const cmc = Math.floor(entry.card?.cmc ?? 0);
  if (cmc >= 7) return 'CMC 7+';
  return `CMC ${Math.max(0, cmc)}`;
}

function inferDefaultCategory(card: CardData): string {
  const lower = card.typeLine.toLowerCase();
  if (lower.includes('land')) return 'Lands';
  if (lower.includes('creature')) return 'Creatures';
  return 'Synergy';
}

export function DeckbuilderView({
  user,
  decks,
  sharedDecks = [],
  onRefreshSharedDecks,
  onSaveDeck,
  onDeleteDeck,
  onQuickSoloGoldfish,
  onQuickBotPod,
}: DeckbuilderViewProps) {
  const allDecks = useMemo(() => [...decks, ...sharedDecks], [decks, sharedDecks]);
  const [selectedDeckId, setSelectedDeckId] = useState<string | null>(decks[0]?.id ?? sharedDecks[0]?.id ?? null);
  const [draftDeck, setDraftDeck] = useState<Deck | null>(decks[0] ?? sharedDecks[0] ?? null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshingShared, setRefreshingShared] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [launchingMode, setLaunchingMode] = useState<'solo' | 'bots' | null>(null);

  // Archidekt link & one-click refresh state (per-deck concurrency safe)
  const [refreshingDeckId, setRefreshingDeckId] = useState<string | null>(null);
  const [pendingRefreshUrl, setPendingRefreshUrl] = useState<string | null>(null);
  const [archidektError, setArchidektError] = useState<string | null>(null);
  const [editingArchidektLink, setEditingArchidektLink] = useState(false);
  const [archidektLinkInput, setArchidektLinkInput] = useState('');

  const mountedRef = useRef(true);
  const selectedDeckIdRef = useRef<string | null>(selectedDeckId);
  const currentDeckIdsRef = useRef<Set<string>>(new Set());
  const deletedDeckIdsRef = useRef<Set<string>>(new Set());
  const refreshTokenRef = useRef(0);

  selectedDeckIdRef.current = selectedDeckId;
  currentDeckIdsRef.current = new Set(decks.map((d) => d.id));

  const [groupBy, setGroupBy] = useState<DeckGroupBy>('category');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [showSampleHandModal, setShowSampleHandModal] = useState(false);
  const [exportText, setExportText] = useState<string | null>(null);
  const [copiedExport, setCopiedExport] = useState(false);

  // Scryfall search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CardData[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchCategory, setSearchCategory] = useState<string>('Auto');

  // Card Inspector & Alt-Art Printing Modal
  const [inspectedCard, setInspectedCard] = useState<CardData | null>(null);
  const [printingTarget, setPrintingTarget] = useState<{
    cardName: string;
    currentScryfallId?: string;
  } | null>(null);

  // Mobile/tablet pane switcher (<lg) & compact mobile inspector modal
  const [mobilePane, setMobilePane] = useState<'decks' | 'decklist' | 'add'>(
    decks.length > 0 || sharedDecks.length > 0 ? 'decklist' : 'decks'
  );
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);

  const isOwnDeck = Boolean(draftDeck && draftDeck.ownerUid === user.uid);
  const isRefreshingCurrent = Boolean(draftDeck && refreshingDeckId === draftDeck.id);
  const currentVisibility: DeckVisibility = getDeckVisibility(draftDeck);
  const linkedArchidektId = useMemo(
    () =>
      draftDeck?.sourceUrl
        ? archidektService.extractArchidektDeckId(draftDeck.sourceUrl)
        : null,
    [draftDeck?.sourceUrl]
  );
  const parsedLinkInputId = useMemo(
    () =>
      archidektLinkInput.trim()
        ? archidektService.extractArchidektDeckId(archidektLinkInput.trim())
        : null,
    [archidektLinkInput]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!mobileInspectorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileInspectorOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileInspectorOpen]);

  // Keep selected deck synced when decks/sharedDecks props update (e.g. initial async load or deletion)
  useEffect(() => {
    if (!selectedDeckId && allDecks.length > 0) {
      const next = allDecks[0];
      setSelectedDeckId(next.id);
      setDraftDeck(next);
      setDirty(false);
      setPendingRefreshUrl(null);
      setArchidektError(null);
      setEditingArchidektLink(false);
      setArchidektLinkInput('');
      setInspectedCard(next.commanders[0]?.card ?? next.cards[0]?.card ?? null);
    } else if (selectedDeckId && !allDecks.some((d) => d.id === selectedDeckId)) {
      const next = allDecks[0] ?? null;
      setSelectedDeckId(next?.id ?? null);
      setDraftDeck(next);
      setDirty(false);
      setPendingRefreshUrl(null);
      setArchidektError(null);
      setEditingArchidektLink(false);
      setArchidektLinkInput('');
      setInspectedCard(next?.commanders[0]?.card ?? next?.cards[0]?.card ?? null);
    }
  }, [allDecks, selectedDeckId]);

  // Set default inspected card to the deck's commander when switching decks
  useEffect(() => {
    if (!draftDeck) {
      setInspectedCard(null);
      return;
    }
    const firstCard = draftDeck.commanders[0]?.card ?? draftDeck.cards[0]?.card ?? null;
    setInspectedCard((prev) => prev ?? firstCard);
  }, [draftDeck]);

  // Debounced Scryfall search
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearchTotal(0);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      void scryfallService
        .searchCards(trimmed, 1)
        .then((res) => {
          if (cancelled) return;
          setSearchResults(res.cards.slice(0, 15));
          setSearchTotal(res.totalCards);
        })
        .catch(() => {
          if (cancelled) return;
          setSearchResults([]);
          setSearchTotal(0);
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false);
        });
    }, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  const selectDeck = (deck: Deck) => {
    setSelectedDeckId(deck.id);
    setDraftDeck(deck);
    setDirty(false);
    setSaveMessage(null);
    setPendingRefreshUrl(null);
    setArchidektError(null);
    setEditingArchidektLink(false);
    setArchidektLinkInput('');
    setInspectedCard(deck.commanders[0]?.card ?? deck.cards[0]?.card ?? null);
    setMobilePane('decklist');
    setMobileInspectorOpen(false);
    setMobileActionsOpen(false);
  };

  const updateDraft = (updater: (prev: Deck) => Deck) => {
    if (!isOwnDeck) return;
    setDraftDeck((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      return { ...next, updatedAt: new Date().toISOString() };
    });
    setDirty(true);
    setSaveMessage(null);
  };

  const handleCreateNewDeck = async () => {
    const now = new Date().toISOString();
    const blankDeck: Deck = {
      id: `deck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `New Commander Deck ${decks.length + 1}`,
      ownerUid: user.uid,
      ownerName: user.displayName,
      visibility: 'private',
      format: 'commander',
      commanders: [],
      cards: [],
      customCategories: [...DEFAULT_CATEGORIES],
      colorIdentity: [],
      createdAt: now,
      updatedAt: now,
    };
    const saved = await onSaveDeck(blankDeck);
    selectDeck(saved);
  };

  const handleDuplicateDeck = async () => {
    if (!draftDeck) return;
    const now = new Date().toISOString();
    const copy: Deck = {
      ...draftDeck,
      id: `deck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${draftDeck.name} (Copy)`,
      ownerUid: user.uid,
      ownerName: user.displayName,
      visibility: 'private',
      createdAt: now,
      updatedAt: now,
    };
    const saved = await onSaveDeck(copy);
    selectDeck(saved);
    setSaveMessage('Copied to your decks (Private)');
  };

  const handleToggleVisibility = async (nextVisibility: DeckVisibility) => {
    if (!draftDeck || !isOwnDeck || currentVisibility === nextVisibility) return;
    setSaving(true);
    try {
      const validationResult = validateDeck(draftDeck);
      const firstCmd = draftDeck.commanders[0]?.card;
      const toSave: Deck = {
        ...draftDeck,
        visibility: nextVisibility,
        colorIdentity: validationResult.colorIdentity,
        coverImageUrl: firstCmd ? getCardImageUrl(firstCmd, 'artCrop') : draftDeck.coverImageUrl,
        updatedAt: new Date().toISOString(),
      };
      const saved = await onSaveDeck(toSave);
      setDraftDeck(saved);
      setDirty(false);
      setSaveMessage(
        nextVisibility === 'public'
          ? 'Public — shared with your pod'
          : 'Private — only visible to you'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshPodDecks = async () => {
    if (!onRefreshSharedDecks) return;
    setRefreshingShared(true);
    try {
      await onRefreshSharedDecks();
    } finally {
      setRefreshingShared(false);
    }
  };

  const handleSave = async () => {
    if (!draftDeck || !isOwnDeck) return;
    setSaving(true);
    try {
      const validationResult = validateDeck(draftDeck);
      const firstCmd = draftDeck.commanders[0]?.card;
      const toSave: Deck = {
        ...draftDeck,
        visibility: currentVisibility,
        colorIdentity: validationResult.colorIdentity,
        coverImageUrl: firstCmd ? getCardImageUrl(firstCmd, 'artCrop') : draftDeck.coverImageUrl,
        updatedAt: new Date().toISOString(),
      };
      const saved = await onSaveDeck(toSave);
      setDraftDeck(saved);
      setDirty(false);
      setSaveMessage('Saved');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!draftDeck || !isOwnDeck || isRefreshingCurrent) return;
    const targetId = draftDeck.id;
    deletedDeckIdsRef.current.add(targetId);
    try {
      await onDeleteDeck(targetId);
      if (mountedRef.current && selectedDeckIdRef.current === targetId) {
        setDirty(false);
      }
    } catch (err) {
      deletedDeckIdsRef.current.delete(targetId);
      throw err;
    }
  };

  const handleImportDeck = async (imported: Deck, options?: { select?: boolean }) => {
    const saved = await onSaveDeck(imported);
    if (!mountedRef.current) return;
    if (options?.select !== false) {
      selectDeck(saved);
    } else if (selectedDeckIdRef.current === saved.id && !dirty) {
      setDraftDeck(saved);
      setInspectedCard(saved.commanders[0]?.card ?? saved.cards[0]?.card ?? null);
    }
  };

  const executeArchidektRefresh = async (urlOrId: string) => {
    if (!draftDeck || !isOwnDeck) return;
    const targetDeck = draftDeck;
    const targetDeckId = targetDeck.id;
    if (refreshingDeckId === targetDeckId) return;

    const token = ++refreshTokenRef.current;
    setRefreshingDeckId(targetDeckId);
    setArchidektError(null);
    setPendingRefreshUrl(null);
    try {
      const imported = await archidektService.importFromArchidektUrl(urlOrId);
      if (
        deletedDeckIdsRef.current.has(targetDeckId) ||
        !currentDeckIdsRef.current.has(targetDeckId)
      ) {
        return;
      }
      const merged = archidektService.mergeRefreshedDeck(targetDeck, imported);
      if (
        deletedDeckIdsRef.current.has(targetDeckId) ||
        !currentDeckIdsRef.current.has(targetDeckId)
      ) {
        return;
      }
      const saved = await onSaveDeck(merged.deck);
      if (
        !mountedRef.current ||
        selectedDeckIdRef.current !== targetDeckId ||
        refreshTokenRef.current !== token
      ) {
        return;
      }
      setDraftDeck(saved);
      setDirty(false);
      setEditingArchidektLink(false);
      setArchidektLinkInput('');
      setInspectedCard(saved.commanders[0]?.card ?? saved.cards[0]?.card ?? null);
      setSaveMessage(archidektService.formatRefreshSummary(merged));
    } catch (err) {
      if (
        !mountedRef.current ||
        selectedDeckIdRef.current !== targetDeckId ||
        refreshTokenRef.current !== token
      ) {
        return;
      }
      setArchidektError(
        err instanceof Error ? err.message : 'Failed to refresh deck from Archidekt.'
      );
    } finally {
      if (mountedRef.current) {
        setRefreshingDeckId((curr) =>
          curr === targetDeckId && refreshTokenRef.current === token ? null : curr
        );
      }
    }
  };

  const handleRequestArchidektRefresh = () => {
    if (!draftDeck || !isOwnDeck || !linkedArchidektId || isRefreshingCurrent || saving) return;
    setArchidektError(null);
    const canonicalUrl = `https://archidekt.com/decks/${linkedArchidektId}`;
    if (dirty) {
      setPendingRefreshUrl(canonicalUrl);
      return;
    }
    void executeArchidektRefresh(canonicalUrl);
  };

  const openLinkEditor = () => {
    if (!draftDeck || !isOwnDeck || isRefreshingCurrent) return;
    setArchidektLinkInput(draftDeck.sourceUrl ?? '');
    setArchidektError(null);
    setPendingRefreshUrl(null);
    setEditingArchidektLink(true);
  };

  const handleSaveArchidektLinkOnly = async (overrideUrl?: string) => {
    if (!draftDeck || !isOwnDeck || isRefreshingCurrent || saving) return;
    const targetDeck = draftDeck;
    const targetDeckId = targetDeck.id;
    const raw = (overrideUrl ?? archidektLinkInput).trim();
    if (!raw && !linkedArchidektId) return;
    setArchidektError(null);

    let nextSourceUrl: string | undefined;
    if (raw) {
      const extracted = archidektService.extractArchidektDeckId(raw);
      if (!extracted) {
        setArchidektError(
          'Invalid Archidekt URL or deck ID. Provide an official https://archidekt.com/decks/<id> URL or numeric deck ID.'
        );
        return;
      }
      nextSourceUrl = `https://archidekt.com/decks/${extracted}`;
    }

    setSaving(true);
    try {
      if (
        deletedDeckIdsRef.current.has(targetDeckId) ||
        !currentDeckIdsRef.current.has(targetDeckId)
      ) {
        return;
      }
      const validationResult = validateDeck(targetDeck);
      const firstCmd = targetDeck.commanders[0]?.card;
      const toSave: Deck = {
        ...targetDeck,
        visibility: currentVisibility,
        sourceUrl: nextSourceUrl,
        colorIdentity: validationResult.colorIdentity,
        coverImageUrl: firstCmd ? getCardImageUrl(firstCmd, 'artCrop') : targetDeck.coverImageUrl,
        updatedAt: new Date().toISOString(),
      };
      const saved = await onSaveDeck(toSave);
      if (!mountedRef.current || selectedDeckIdRef.current !== targetDeckId) {
        return;
      }
      setDraftDeck(saved);
      setDirty(false);
      setEditingArchidektLink(false);
      setArchidektLinkInput('');
      setSaveMessage(nextSourceUrl ? 'Archidekt link saved' : 'Archidekt link removed');
    } catch (err) {
      if (!mountedRef.current || selectedDeckIdRef.current !== targetDeckId) {
        return;
      }
      setArchidektError(
        err instanceof Error ? err.message : 'Failed to save Archidekt link.'
      );
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleLinkAndRefresh = () => {
    if (!draftDeck || !isOwnDeck || isRefreshingCurrent || saving) return;
    const trimmed = archidektLinkInput.trim();
    const extracted = archidektService.extractArchidektDeckId(trimmed);
    if (!extracted) {
      setArchidektError(
        'Invalid Archidekt URL or deck ID. Provide an official https://archidekt.com/decks/<id> URL or numeric deck ID.'
      );
      return;
    }
    const canonicalUrl = `https://archidekt.com/decks/${extracted}`;
    setArchidektError(null);
    if (dirty) {
      setPendingRefreshUrl(canonicalUrl);
      return;
    }
    void executeArchidektRefresh(canonicalUrl);
  };

  const handleSelectPrinting = async (printing: CardData) => {
    if (!draftDeck || !printingTarget) return;
    const targetLower = printingTarget.cardName.toLowerCase();

    const updatedCommanders = draftDeck.commanders.map((cmd) =>
      cmd.cardName.toLowerCase() === targetLower
        ? { ...cmd, scryfallId: printing.id, card: printing }
        : cmd
    );
    const updatedCards = draftDeck.cards.map((entry) =>
      entry.cardName.toLowerCase() === targetLower
        ? { ...entry, scryfallId: printing.id, card: printing }
        : entry
    );

    const firstCmd = updatedCommanders[0]?.card;
    const nextDeck: Deck = {
      ...draftDeck,
      commanders: updatedCommanders,
      cards: updatedCards,
      coverImageUrl: firstCmd ? getCardImageUrl(firstCmd, 'artCrop') : draftDeck.coverImageUrl,
      updatedAt: new Date().toISOString(),
    };

    setInspectedCard(printing);
    const saved = await onSaveDeck(nextDeck);
    setDraftDeck(saved);
    setDirty(false);
    setSaveMessage('Printing updated & saved');
  };

  const handleLaunchPlaytest = async (mode: 'solo' | 'bots') => {
    if (!draftDeck) return;
    setLaunchingMode(mode);
    try {
      const targetDeck = isOwnDeck && dirty ? await onSaveDeck(draftDeck) : draftDeck;
      if (isOwnDeck && dirty) {
        setDraftDeck(targetDeck);
        setDirty(false);
      }
      if (mode === 'solo') {
        await onQuickSoloGoldfish(targetDeck);
      } else {
        await onQuickBotPod(targetDeck);
      }
    } finally {
      setLaunchingMode(null);
    }
  };

  const availableCategories = useMemo(() => {
    if (!draftDeck) return DEFAULT_CATEGORIES;
    const set = new Set<string>([
      ...DEFAULT_CATEGORIES,
      ...draftDeck.customCategories,
      ...draftDeck.cards.flatMap((c) => c.categories),
    ]);
    return Array.from(set).filter((c) => c && c.toLowerCase() !== 'commander');
  }, [draftDeck]);

  const validation = useMemo(() => {
    if (!draftDeck) return null;
    return validateDeck(draftDeck);
  }, [draftDeck]);

  const manaCurve = useMemo(() => {
    const buckets = [0, 0, 0, 0, 0, 0, 0, 0]; // 0..6, 7+
    if (!draftDeck) return buckets;
    const allEntries = [...draftDeck.commanders, ...draftDeck.cards];
    for (const entry of allEntries) {
      if (entry.card?.typeLine?.toLowerCase().includes('land')) continue;
      const cmc = Math.min(7, Math.max(0, Math.floor(entry.card?.cmc ?? 0)));
      buckets[cmc] += entry.quantity;
    }
    return buckets;
  }, [draftDeck]);

  const maxCurveCount = Math.max(1, ...manaCurve);

  const pipBreakdown = useMemo(() => {
    const counts: Record<ManaColor, number> = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 };
    if (!draftDeck) return counts;
    for (const entry of [...draftDeck.commanders, ...draftDeck.cards]) {
      const symbols = parseManaSymbols(entry.card?.manaCost);
      for (const sym of symbols) {
        for (const color of ['W', 'U', 'B', 'R', 'G', 'C'] as ManaColor[]) {
          if (sym === color || sym.includes(`${color}/`) || sym.includes(`/${color}`)) {
            counts[color] += entry.quantity;
          }
        }
      }
    }
    return counts;
  }, [draftDeck]);

  const totalPips = Math.max(
    1,
    pipBreakdown.W + pipBreakdown.U + pipBreakdown.B + pipBreakdown.R + pipBreakdown.G + pipBreakdown.C
  );

  const groupedCards = useMemo(() => {
    if (!draftDeck) return [];
    const groups = new Map<string, DeckCardEntry[]>();

    if (groupBy === 'category') {
      for (const cat of draftDeck.customCategories) {
        if (cat && cat.toLowerCase() !== 'commander') {
          groups.set(cat, []);
        }
      }
    }

    for (const entry of draftDeck.cards) {
      let key: string;
      if (groupBy === 'category') {
        key = entry.categories[0] || 'Uncategorized';
      } else if (groupBy === 'type') {
        key = getPrimaryCardType(entry.card?.typeLine);
      } else if (groupBy === 'cmc') {
        key = getCmcBucket(entry);
      } else {
        key = getColorBucket(entry);
      }
      const list = groups.get(key) ?? [];
      list.push(entry);
      groups.set(key, list);
    }

    const entries = Array.from(groups.entries()).map(([label, cards]) => ({
      label,
      cards: [...cards].sort((a, b) => a.cardName.localeCompare(b.cardName)),
      count: cards.reduce((sum, c) => sum + c.quantity, 0),
    }));

    if (groupBy === 'cmc') {
      const order = ['CMC 0', 'CMC 1', 'CMC 2', 'CMC 3', 'CMC 4', 'CMC 5', 'CMC 6', 'CMC 7+', 'Lands'];
      entries.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
    } else if (groupBy === 'category') {
      entries.sort((a, b) => {
        const aIsLand = a.label.toLowerCase() === 'land' || a.label.toLowerCase() === 'lands';
        const bIsLand = b.label.toLowerCase() === 'land' || b.label.toLowerCase() === 'lands';
        if (aIsLand && !bIsLand) return 1;
        if (bIsLand && !aIsLand) return -1;
        return a.label.localeCompare(b.label);
      });
    } else {
      entries.sort((a, b) => a.label.localeCompare(b.label));
    }

    return entries;
  }, [draftDeck, groupBy]);

  // Card mutation helpers
  const addCardToDeck = (card: CardData, asCommander = false) => {
    updateDraft((prev) => {
      if (asCommander) {
        const exists = prev.commanders.some(
          (c) => c.cardName.toLowerCase() === card.name.toLowerCase()
        );
        if (exists) return prev;
        const filteredMain = prev.cards.filter(
          (c) => c.cardName.toLowerCase() !== card.name.toLowerCase()
        );
        return {
          ...prev,
          commanders: [
            ...prev.commanders,
            {
              cardName: card.name,
              scryfallId: card.id,
              quantity: 1,
              categories: ['Commander'],
              isCommander: true,
              card,
            },
          ],
          cards: filteredMain,
        };
      }

      const targetCategory =
        searchCategory === 'Auto' ? inferDefaultCategory(card) : searchCategory;
      const existingIdx = prev.cards.findIndex(
        (c) => c.cardName.toLowerCase() === card.name.toLowerCase()
      );
      const customCategories = prev.customCategories.includes(targetCategory)
        ? prev.customCategories
        : [...prev.customCategories, targetCategory];

      if (existingIdx >= 0) {
        const nextCards = prev.cards.map((c, idx) =>
          idx === existingIdx ? { ...c, quantity: c.quantity + 1, card: c.card ?? card } : c
        );
        return { ...prev, cards: nextCards, customCategories };
      }

      return {
        ...prev,
        cards: [
          ...prev.cards,
          {
            cardName: card.name,
            scryfallId: card.id,
            quantity: 1,
            categories: [targetCategory],
            card,
          },
        ],
        customCategories,
      };
    });
    setInspectedCard(card);
  };

  const adjustQuantity = (cardName: string, delta: number) => {
    updateDraft((prev) => {
      const nextCards: DeckCardEntry[] = [];
      for (const c of prev.cards) {
        if (c.cardName === cardName) {
          const nextQty = c.quantity + delta;
          if (nextQty > 0) nextCards.push({ ...c, quantity: nextQty });
        } else {
          nextCards.push(c);
        }
      }
      return { ...prev, cards: nextCards };
    });
  };

  const moveCardCategory = (cardName: string, nextCategory: string) => {
    updateDraft((prev) => ({
      ...prev,
      customCategories: prev.customCategories.includes(nextCategory)
        ? prev.customCategories
        : [...prev.customCategories, nextCategory],
      cards: prev.cards.map((c) =>
        c.cardName === cardName ? { ...c, categories: [nextCategory] } : c
      ),
    }));
  };

  const promoteToCommander = (entry: DeckCardEntry) => {
    updateDraft((prev) => {
      const remaining = prev.cards.filter((c) => c.cardName !== entry.cardName);
      const alreadyCmd = prev.commanders.some((c) => c.cardName === entry.cardName);
      if (alreadyCmd) return prev;
      return {
        ...prev,
        commanders: [
          ...prev.commanders,
          { ...entry, quantity: 1, isCommander: true, categories: ['Commander'] },
        ],
        cards: remaining,
      };
    });
  };

  const demoteCommander = (entry: DeckCardEntry) => {
    updateDraft((prev) => ({
      ...prev,
      commanders: prev.commanders.filter((c) => c.cardName !== entry.cardName),
      cards: [
        ...prev.cards,
        {
          ...entry,
          quantity: 1,
          isCommander: false,
          categories: [entry.card ? inferDefaultCategory(entry.card) : 'Synergy'],
        },
      ],
    }));
  };

  const removeCommander = (cardName: string) => {
    updateDraft((prev) => ({
      ...prev,
      commanders: prev.commanders.filter((c) => c.cardName !== cardName),
    }));
  };

  const handleAddCategory = () => {
    const clean = newCategoryName.trim();
    if (!clean || !draftDeck) return;
    if (!draftDeck.customCategories.includes(clean)) {
      updateDraft((prev) => ({
        ...prev,
        customCategories: [...prev.customCategories, clean],
      }));
    }
    setNewCategoryName('');
  };

  const openExportModal = () => {
    if (!draftDeck) return;
    setExportText(archidektService.exportDeckToArchidektText(draftDeck));
    setCopiedExport(false);
  };

  const handleCopyExport = async () => {
    if (!exportText) return;
    try {
      await navigator.clipboard.writeText(exportText);
      setCopiedExport(true);
    } catch {
      setCopiedExport(false);
    }
  };

  const openCardInspector = (card?: CardData | null) => {
    if (!card) return;
    setInspectedCard(card);
    setMobileInspectorOpen(true);
  };

  return (
    <div className="space-y-3 lg:space-y-0">
      {/* Mobile / Tablet Pane Switcher (<lg only) */}
      <div
        role="tablist"
        aria-label="Deckbuilder sections"
        className="lg:hidden grid grid-cols-3 gap-1 p-1 border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        {(
          [
            { id: 'decks' as const, label: 'My Decks', badge: `${decks.length}` },
            {
              id: 'decklist' as const,
              label: 'Decklist',
              badge: validation ? `${validation.totalCards}` : undefined,
            },
            { id: 'add' as const, label: 'Add Cards', badge: undefined },
          ] as const
        ).map((pane) => {
          const active = mobilePane === pane.id;
          return (
            <button
              key={pane.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setMobilePane(pane.id)}
              className="min-h-[40px] px-2 py-1.5 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                border: active ? '1px solid var(--border-strong)' : '1px solid transparent',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <span className="truncate">{pane.label}</span>
              {pane.badge !== undefined && (
                <span
                  className="px-1.5 py-0.2 text-[10px]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    color: active ? 'var(--accent-hover)' : 'var(--text-muted)',
                    fontFamily: 'var(--font-mono)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  {pane.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Sidebar: Deck List */}
        <aside
          className={`${mobilePane === 'decks' ? 'block' : 'hidden lg:block'} lg:col-span-3 xl:col-span-2 border p-3.5 space-y-3 min-w-0`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            borderRadius: 'var(--radius-lg)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
              Your Decks ({decks.length})
            </h2>
            <button
              type="button"
              onClick={() => void handleCreateNewDeck()}
              className="px-2.5 lg:px-2 py-1.5 lg:py-1 min-h-[36px] lg:min-h-0 text-xs font-medium flex items-center gap-1 cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              New
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="w-full py-2.5 lg:py-2 px-3 min-h-[42px] lg:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <Upload className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
            Import from Archidekt
          </button>

          <div className="space-y-1.5 max-h-[52dvh] lg:max-h-[340px] overflow-y-auto pr-0.5">
          {decks.map((deck) => {
            const isSelected = deck.id === selectedDeckId;
            const total =
              deck.commanders.reduce((s, c) => s + c.quantity, 0) +
              deck.cards.reduce((s, c) => s + c.quantity, 0);
            const cmdLabel =
              deck.commanders.map((c) => c.cardName).join(' + ') || 'No commander';
            const isPublic = getDeckVisibility(deck) === 'public';

            return (
              <button
                key={deck.id}
                type="button"
                onClick={() => selectDeck(deck)}
                className="w-full p-2.5 text-left border transition-colors cursor-pointer space-y-1"
                style={{
                  backgroundColor: isSelected ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                  borderColor: isSelected ? 'var(--accent-primary)' : 'var(--border-subtle)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold truncate">{deck.name}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      title={isPublic ? 'Public — visible to pod' : 'Private — only visible to you'}
                      aria-label={isPublic ? 'Public deck' : 'Private deck'}
                      style={{
                        color: isPublic ? 'var(--status-success)' : 'var(--text-muted)',
                      }}
                    >
                      {isPublic ? (
                        <Globe className="w-3 h-3" />
                      ) : (
                        <Lock className="w-3 h-3" />
                      )}
                    </span>
                    <span
                      className="text-[10px]"
                      style={{
                        color: total === 100 ? 'var(--status-success)' : 'var(--status-warning)',
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      {total}/100
                    </span>
                  </div>
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {cmdLabel}
                </div>
                {deck.colorIdentity && (
                  <div className="pt-0.5">
                    <ColorIdentityPips colors={deck.colorIdentity} size="xs" />
                  </div>
                )}
              </button>
            );
          })}

          {decks.length === 0 && (
            <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
              No decks yet. Create one or import from Archidekt.
            </p>
          )}
        </div>

        {/* Pod Shared Public Decks */}
        <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between gap-2">
            <h2
              className="text-xs font-semibold uppercase tracking-wider flex items-center gap-1"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Users className="w-3 h-3" style={{ color: 'var(--status-success)' }} />
              Pod Shared ({sharedDecks.length})
            </h2>
            {onRefreshSharedDecks && (
              <button
                type="button"
                onClick={() => void handleRefreshPodDecks()}
                disabled={refreshingShared}
                aria-label="Refresh pod shared decks"
                title="Refresh pod shared decks"
                className="p-1 cursor-pointer hover:opacity-80 disabled:opacity-50"
                style={{ color: 'var(--text-muted)' }}
              >
                <RefreshCw className={`w-3 h-3 ${refreshingShared ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>

          {sharedDecks.length > 0 ? (
            <div className="space-y-1.5 max-h-[220px] overflow-y-auto pr-0.5">
              {sharedDecks.map((deck) => {
                const isSelected = deck.id === selectedDeckId;
                const total =
                  deck.commanders.reduce((s, c) => s + c.quantity, 0) +
                  deck.cards.reduce((s, c) => s + c.quantity, 0);
                const cmdLabel =
                  deck.commanders.map((c) => c.cardName).join(' + ') || 'No commander';

                return (
                  <button
                    key={deck.id}
                    type="button"
                    onClick={() => selectDeck(deck)}
                    className="w-full p-2.5 text-left border transition-colors cursor-pointer space-y-1"
                    style={{
                      backgroundColor: isSelected ? 'var(--bg-elevated)' : 'var(--bg-canvas)',
                      borderColor: isSelected ? 'var(--status-success)' : 'var(--border-subtle)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-semibold truncate">{deck.name}</span>
                      <span
                        className="text-[10px] shrink-0"
                        style={{
                          color: total === 100 ? 'var(--status-success)' : 'var(--status-warning)',
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        {total}/100
                      </span>
                    </div>
                    <div className="text-[10px] truncate" style={{ color: 'var(--status-success)' }}>
                      by {deck.ownerName}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                      {cmdLabel}
                    </div>
                    {deck.colorIdentity && (
                      <div className="pt-0.5">
                        <ColorIdentityPips colors={deck.colorIdentity} size="xs" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              Public decks from friends in your pod appear here.
            </p>
          )}
        </div>

        {draftDeck && (
          <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => void handleDuplicateDeck()}
                className="py-2 lg:py-1.5 px-2 min-h-[38px] lg:min-h-0 text-[11px] border flex items-center justify-center gap-1 cursor-pointer"
                style={{
                  backgroundColor: isOwnDeck ? 'var(--bg-canvas)' : 'var(--accent-primary)',
                  borderColor: isOwnDeck ? 'var(--border-subtle)' : 'var(--accent-primary)',
                  color: isOwnDeck ? 'var(--text-secondary)' : '#ffffff',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Copy className="w-3 h-3" />
                {isOwnDeck ? 'Duplicate' : 'Copy Deck'}
              </button>
              <button
                type="button"
                onClick={openExportModal}
                className="py-2 lg:py-1.5 px-2 min-h-[38px] lg:min-h-0 text-[11px] border flex items-center justify-center gap-1 cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Download className="w-3 h-3" />
                Export
              </button>
            </div>
            <button
              type="button"
              disabled={launchingMode !== null}
              onClick={() => void handleLaunchPlaytest('solo')}
              className="w-full py-2 lg:py-1.5 px-2.5 min-h-[40px] lg:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <Play className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
              {launchingMode === 'solo' ? 'Starting...' : 'Solo Goldfish'}
            </button>
            <button
              type="button"
              disabled={launchingMode !== null}
              onClick={() => void handleLaunchPlaytest('bots')}
              className="w-full py-2 lg:py-1.5 px-2.5 min-h-[40px] lg:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <Bot className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
              {launchingMode === 'bots' ? 'Starting...' : 'Playtest vs Bots'}
            </button>
            {isOwnDeck && (
              <button
                type="button"
                disabled={isRefreshingCurrent}
                onClick={() => void handleDeleteCurrent()}
                className="w-full py-2 lg:py-1.5 px-2 min-h-[38px] lg:min-h-0 text-[11px] border flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'transparent',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-damage)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Trash2 className="w-3 h-3" />
                Delete Deck
              </button>
            )}
          </div>
        )}
      </aside>

      {/* Main Workspace */}
      <section
        className={`${mobilePane === 'decklist' || mobilePane === 'add' ? 'block' : 'hidden lg:block'} lg:col-span-9 xl:col-span-7 space-y-4 min-w-0`}
      >
        {!draftDeck ? (
          <div
            className="p-6 sm:p-10 border text-center space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <h2 className="text-base font-semibold">Select or Create a Commander Deck</h2>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              Import directly from Archidekt (URL or text export) or build from live Scryfall search.
            </p>
            <button
              type="button"
              onClick={() => setMobilePane('decks')}
              className="lg:hidden px-4 py-2 min-h-[40px] text-xs font-semibold cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                borderRadius: 'var(--radius-md)',
              }}
            >
              Browse My Decks
            </button>
          </div>
        ) : (
          <>
            {/* Deck Header Bar */}
            <div
              className="p-3.5 sm:p-4 border space-y-3"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-lg)',
              }}
            >
              <div className={mobilePane === 'decklist' ? 'space-y-3' : 'hidden lg:block space-y-3'}>
                {!isOwnDeck && (
                  <div
                    className="px-3 py-2 border flex flex-wrap items-center justify-between gap-2 text-xs"
                    style={{
                      backgroundColor: 'rgba(34, 197, 94, 0.08)',
                      borderColor: 'var(--status-success)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-success)' }} />
                      <span>
                        Shared by <strong>{draftDeck.ownerName}</strong> &middot; Public Pod Deck
                        (Read-Only)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDuplicateDeck()}
                      className="px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium flex items-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-primary)',
                        color: '#ffffff',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Copy className="w-3 h-3" />
                      Copy to My Decks
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex-1 min-w-0 w-full sm:w-auto sm:min-w-[200px] space-y-1">
                    <input
                      type="text"
                      aria-label="Deck name"
                      readOnly={!isOwnDeck}
                      value={draftDeck.name}
                      onChange={(e) => updateDraft((prev) => ({ ...prev, name: e.target.value }))}
                      className="w-full text-lg font-semibold bg-transparent border-b border-transparent focus:border-[var(--accent-primary)] outline-none pb-0.5"
                    />
                    <input
                      type="text"
                      aria-label="Deck description"
                      readOnly={!isOwnDeck}
                      value={draftDeck.description ?? ''}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, description: e.target.value }))
                      }
                      placeholder={
                        isOwnDeck
                          ? 'Add deck notes, gameplan, or power level...'
                          : 'No deck description.'
                      }
                      className="w-full text-xs bg-transparent outline-none"
                      style={{ color: 'var(--text-muted)' }}
                    />
                    <div className="flex items-center flex-wrap gap-2 sm:gap-2.5 text-xs">
                      {validation && (
                        <>
                          <ColorIdentityPips colors={validation.colorIdentity} size="sm" />
                          <span
                            className="px-2 py-0.5 font-semibold border"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor:
                                validation.totalCards === 100
                                  ? 'var(--status-success)'
                                  : 'var(--status-warning)',
                              color:
                                validation.totalCards === 100
                                  ? 'var(--status-success)'
                                  : 'var(--status-warning)',
                              fontFamily: 'var(--font-mono)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            {validation.totalCards} / 100
                          </span>
                        </>
                      )}
                      {saveMessage && (
                        <span style={{ color: 'var(--status-success)' }}>{saveMessage}</span>
                      )}
                      {isOwnDeck && dirty && (
                        <span style={{ color: 'var(--status-warning)' }}>Unsaved changes</span>
                      )}
                    </div>

                    {/* Archidekt Source Link Row */}
                    {(linkedArchidektId || isOwnDeck) && (
                      <div className="flex items-center flex-wrap gap-1.5 pt-0.5 text-[11px]">
                        {linkedArchidektId && (
                          <a
                            href={`https://archidekt.com/decks/${linkedArchidektId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-0.5 border hover:brightness-110"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <ExternalLink
                              className="w-3 h-3 shrink-0"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                            <span>Archidekt #{linkedArchidektId}</span>
                          </a>
                        )}
                        {isOwnDeck && linkedArchidektId && !editingArchidektLink && (
                          <button
                            type="button"
                            disabled={isRefreshingCurrent}
                            onClick={openLinkEditor}
                            className="inline-flex items-center gap-1 px-2 sm:px-1.5 py-1.5 sm:py-0.5 min-h-[36px] sm:min-h-0 border cursor-pointer hover:brightness-110 disabled:opacity-50"
                            style={{
                              backgroundColor: 'transparent',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-muted)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <Pencil className="w-2.5 h-2.5" />
                            Edit Link
                          </button>
                        )}
                        {isOwnDeck && !linkedArchidektId && !editingArchidektLink && (
                          <button
                            type="button"
                            disabled={isRefreshingCurrent}
                            onClick={openLinkEditor}
                            className="inline-flex items-center gap-1 px-2.5 sm:px-2 py-1.5 sm:py-0.5 min-h-[36px] sm:min-h-0 border cursor-pointer hover:brightness-110 disabled:opacity-50"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <Link2
                              className="w-3 h-3 shrink-0"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                            Link Archidekt URL
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
                    {isOwnDeck && (
                      <div
                        className="inline-flex border p-0.5"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          borderRadius: 'var(--radius-md)',
                        }}
                        role="group"
                        aria-label="Deck visibility"
                      >
                        <button
                          type="button"
                          disabled={saving}
                          aria-pressed={currentVisibility === 'private'}
                          onClick={() => void handleToggleVisibility('private')}
                          title="Only visible to you"
                          className="px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor:
                              currentVisibility === 'private'
                                ? 'var(--bg-elevated)'
                                : 'transparent',
                            color:
                              currentVisibility === 'private'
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
                          disabled={saving}
                          aria-pressed={currentVisibility === 'public'}
                          onClick={() => void handleToggleVisibility('public')}
                          title="Shared with everyone in your whitelisted pod"
                          className="px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor:
                              currentVisibility === 'public'
                                ? 'rgba(34, 197, 94, 0.16)'
                                : 'transparent',
                            color:
                              currentVisibility === 'public'
                                ? 'var(--status-success)'
                                : 'var(--text-secondary)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <Globe className="w-3 h-3" />
                          Public
                        </button>
                      </div>
                    )}

                    <div
                      className="grid grid-cols-4 sm:inline-flex w-full sm:w-auto border p-0.5"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        borderRadius: 'var(--radius-md)',
                      }}
                      role="group"
                      aria-label="Group cards by"
                    >
                      {(['category', 'type', 'cmc', 'color'] as DeckGroupBy[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setGroupBy(mode)}
                          className="px-2 sm:px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium capitalize text-center cursor-pointer"
                          style={{
                            backgroundColor:
                              groupBy === mode ? 'var(--bg-elevated)' : 'transparent',
                            color:
                              groupBy === mode ? 'var(--text-primary)' : 'var(--text-secondary)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {mode === 'cmc' ? 'CMC' : mode}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowSampleHandModal(true)}
                      className="px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-md)',
                      }}
                      title="Test opening hands, London Mulligans, and Turn 1–4 hypergeometric odds"
                    >
                      <Dices className="w-3.5 h-3.5" style={{ color: 'var(--accent-hover)' }} />
                      Sample Hand
                    </button>

                    {isOwnDeck && linkedArchidektId && (
                      <button
                        type="button"
                        disabled={isRefreshingCurrent || saving}
                        onClick={handleRequestArchidektRefresh}
                        title={`Re-pull latest decklist from Archidekt #${linkedArchidektId}`}
                        className="px-3 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110 disabled:opacity-50"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isRefreshingCurrent ? 'animate-spin' : ''}`}
                          style={{ color: 'var(--accent-primary)' }}
                        />
                        {isRefreshingCurrent ? 'Refreshing...' : 'Refresh from Archidekt'}
                      </button>
                    )}

                    {isOwnDeck && (
                      <button
                        type="button"
                        disabled={saving || isRefreshingCurrent}
                        onClick={() => void handleSave()}
                        className="flex-1 sm:flex-none px-3.5 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: dirty ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                          color: dirty ? '#ffffff' : 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <Save className="w-3.5 h-3.5" />
                        {saving ? 'Saving...' : 'Save Deck'}
                      </button>
                    )}

                    <button
                      type="button"
                      aria-expanded={mobileActionsOpen}
                      onClick={() => setMobileActionsOpen((prev) => !prev)}
                      className="lg:hidden px-3 py-2 min-h-[40px] text-xs font-medium border flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: mobileActionsOpen
                          ? 'var(--bg-elevated)'
                          : 'var(--bg-canvas)',
                        borderColor: mobileActionsOpen
                          ? 'var(--accent-primary)'
                          : 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      {mobileActionsOpen ? 'Hide Tools' : 'Play / Tools'}
                    </button>
                  </div>
                </div>

                {/* Inline Archidekt Link / Edit Form (Owner Only) */}
                {isOwnDeck && editingArchidektLink && (
                  <div
                    className="p-2.5 border space-y-2"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-strong)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        type="text"
                        aria-label="Archidekt deck URL or ID"
                        value={archidektLinkInput}
                        disabled={isRefreshingCurrent || saving}
                        onChange={(e) => setArchidektLinkInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleLinkAndRefresh();
                          }
                        }}
                        placeholder="https://archidekt.com/decks/1234567 or 1234567"
                        className="flex-1 min-w-0 px-2.5 py-1.5 min-h-[38px] sm:min-h-0 text-xs border outline-none"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      />
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={isRefreshingCurrent || saving || !archidektLinkInput.trim()}
                          onClick={handleLinkAndRefresh}
                          className="px-2.5 py-1.5 min-h-[36px] sm:min-h-0 text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--accent-primary)',
                            color: '#ffffff',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${isRefreshingCurrent ? 'animate-spin' : ''}`}
                          />
                          {isRefreshingCurrent ? 'Refreshing...' : 'Link & Refresh'}
                        </button>
                        <button
                          type="button"
                          disabled={
                            isRefreshingCurrent ||
                            saving ||
                            (!archidektLinkInput.trim() && !linkedArchidektId)
                          }
                          onClick={() => void handleSaveArchidektLinkOnly()}
                          className="px-2.5 py-1.5 min-h-[36px] sm:min-h-0 text-xs border cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          Save Link Only
                        </button>
                        {linkedArchidektId && (
                          <button
                            type="button"
                            disabled={isRefreshingCurrent || saving}
                            onClick={() => void handleSaveArchidektLinkOnly('')}
                            className="px-2 py-1.5 min-h-[36px] sm:min-h-0 text-xs border cursor-pointer disabled:opacity-50"
                            style={{
                              backgroundColor: 'transparent',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--status-damage)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            Unlink
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isRefreshingCurrent}
                          onClick={() => {
                            setEditingArchidektLink(false);
                            setArchidektError(null);
                          }}
                          className="px-2 py-1.5 min-h-[36px] sm:min-h-0 text-xs border cursor-pointer disabled:opacity-50"
                          style={{
                            backgroundColor: 'transparent',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-secondary)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                    {archidektLinkInput.trim() && (
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {parsedLinkInputId
                          ? `Detected Archidekt deck #${parsedLinkInputId}`
                          : 'Enter a valid archidekt.com/decks/<id> URL or numeric deck ID.'}
                      </div>
                    )}
                  </div>
                )}

                {/* Inline Unsaved-Edits Refresh Confirmation (Owner Only — works for both Refresh & Link & Refresh) */}
                {isOwnDeck && pendingRefreshUrl && (
                  <div
                    role="alertdialog"
                    aria-label="Confirm Archidekt refresh"
                    className="p-2.5 border flex flex-wrap items-center justify-between gap-2 text-xs"
                    style={{
                      backgroundColor: 'rgba(251, 191, 36, 0.08)',
                      borderColor: 'var(--status-warning)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <AlertTriangle
                        className="w-4 h-4 shrink-0"
                        style={{ color: 'var(--status-warning)' }}
                      />
                      <span>
                        You have unsaved edits. Overwrite with latest Archidekt deck?
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isRefreshingCurrent}
                        onClick={() => void executeArchidektRefresh(pendingRefreshUrl)}
                        className="px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs font-medium cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: 'var(--status-warning)',
                          color: '#1a1304',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        Confirm Refresh
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingRefreshUrl(null)}
                        className="px-2.5 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-xs border cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline Archidekt Error Banner */}
                {archidektError && (
                  <div
                    role="alert"
                    className="p-2.5 border flex items-start justify-between gap-2 text-xs"
                    style={{
                      backgroundColor: 'rgba(248, 113, 113, 0.08)',
                      borderColor: 'var(--status-damage)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertCircle
                        className="w-4 h-4 shrink-0 mt-0.5"
                        style={{ color: 'var(--status-damage)' }}
                      />
                      <span>{archidektError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setArchidektError(null)}
                      aria-label="Dismiss Archidekt error"
                      className="p-1.5 sm:p-0.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer shrink-0 hover:opacity-80"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Mobile quick deck actions drawer (collapsed by default so zero duplicate controls in desktop/tests) */}
                {mobileActionsOpen && (
                  <div
                    className="lg:hidden pt-2.5 border-t flex flex-wrap gap-2"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <button
                      type="button"
                      disabled={launchingMode !== null}
                      onClick={() => void handleLaunchPlaytest('solo')}
                      className="flex-1 min-w-[130px] min-h-[40px] px-3 py-1.5 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Play className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
                      {launchingMode === 'solo' ? 'Starting...' : 'Solo'}
                    </button>
                    <button
                      type="button"
                      disabled={launchingMode !== null}
                      onClick={() => void handleLaunchPlaytest('bots')}
                      className="flex-1 min-w-[130px] min-h-[40px] px-3 py-1.5 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Bot className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                      {launchingMode === 'bots' ? 'Starting...' : 'vs Bots'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowImportModal(true)}
                      className="flex-1 min-w-[110px] min-h-[40px] px-2.5 py-1.5 text-xs border flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Upload className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                      Import
                    </button>
                    {isOwnDeck && linkedArchidektId && (
                      <button
                        type="button"
                        disabled={isRefreshingCurrent || saving}
                        onClick={() => {
                          setMobileActionsOpen(false);
                          handleRequestArchidektRefresh();
                        }}
                        className="flex-1 min-w-[140px] min-h-[40px] px-2.5 py-1.5 text-xs border flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${isRefreshingCurrent ? 'animate-spin' : ''}`}
                          style={{ color: 'var(--accent-primary)' }}
                        />
                        {isRefreshingCurrent ? 'Refreshing...' : 'Refresh Archidekt'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={openExportModal}
                      className="flex-1 min-w-[96px] min-h-[40px] px-2.5 py-1.5 text-xs border flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Download className="w-3 h-3" />
                      Export
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDuplicateDeck()}
                      className="flex-1 min-w-[96px] min-h-[40px] px-2.5 py-1.5 text-xs border flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Copy className="w-3 h-3" />
                      {isOwnDeck ? 'Clone' : 'Copy'}
                    </button>
                    {isOwnDeck && (
                      <button
                        type="button"
                        disabled={isRefreshingCurrent}
                        onClick={() => void handleDeleteCurrent()}
                        className="flex-1 min-w-[96px] min-h-[40px] px-2.5 py-1.5 text-xs border flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                        style={{
                          backgroundColor: 'transparent',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--status-damage)',
                          borderRadius: 'var(--radius-sm)',
                        }}
                      >
                        <Trash2 className="w-3 h-3" />
                        Delete
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Mobile-only header when viewing Add Cards pane */}
              {mobilePane === 'add' && (
                <div className="lg:hidden flex items-center justify-between gap-2 pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{draftDeck.name}</div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {isOwnDeck
                        ? 'Search Scryfall to add cards or create custom categories'
                        : 'Read-only shared deck — copy to your decks to edit'}
                    </div>
                  </div>
                  {validation && (
                    <span
                      className="px-2 py-0.5 text-xs font-semibold border shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor:
                          validation.totalCards === 100
                            ? 'var(--status-success)'
                            : 'var(--status-warning)',
                        color:
                          validation.totalCards === 100
                            ? 'var(--status-success)'
                            : 'var(--status-warning)',
                        fontFamily: 'var(--font-mono)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {validation.totalCards}/100
                    </span>
                  )}
                </div>
              )}

              {/* Scryfall Live Search Bar (Owner Only) */}
              {isOwnDeck && (
                <div className={mobilePane === 'add' ? 'space-y-2.5' : 'hidden lg:block space-y-2'}>
                  <div className="flex flex-wrap gap-2">
                    <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[220px]">
                      <Search
                        className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                        style={{ color: 'var(--text-muted)' }}
                      />
                      <input
                        type="text"
                        aria-label="Scryfall card search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Scryfall search (e.g. Sol Ring, t:creature id<=rw cmc<=3)..."
                        className="w-full pl-9 pr-8 py-2 min-h-[42px] sm:min-h-0 text-sm border outline-none"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          aria-label="Clear search"
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    <select
                      aria-label="Target category for added cards"
                      value={searchCategory}
                      onChange={(e) => setSearchCategory(e.target.value)}
                      className="w-full sm:w-auto min-h-[40px] sm:min-h-0 px-2.5 py-2 text-xs border outline-none"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      <option value="Auto">Add to: Auto</option>
                      {availableCategories.map((cat) => (
                        <option key={cat} value={cat}>
                          Add to: {cat}
                        </option>
                      ))}
                    </select>

                    <div className="flex items-center gap-1 w-full sm:w-auto">
                      <input
                        type="text"
                        aria-label="New custom category"
                        value={newCategoryName}
                        onChange={(e) => setNewCategoryName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCategory();
                          }
                        }}
                        placeholder="New category..."
                        className="flex-1 sm:flex-none min-w-0 sm:w-32 min-h-[40px] sm:min-h-0 px-2.5 py-2 text-xs border outline-none"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      />
                      <button
                        type="button"
                        onClick={handleAddCategory}
                        title="Add custom category"
                        className="p-2 min-h-[40px] min-w-[40px] sm:min-h-0 sm:min-w-0 flex items-center justify-center border cursor-pointer shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-primary)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Live Search Results Dropdown */}
                  {(searchLoading || searchResults.length > 0) && (
                    <div
                      className="border p-2 space-y-1.5 max-h-[58dvh] lg:max-h-72 overflow-y-auto"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        borderColor: 'var(--border-strong)',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      <div
                        className="px-2 py-1 flex items-center justify-between text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span>
                          {searchLoading
                            ? 'Searching Scryfall...'
                            : `Showing ${searchResults.length} of ${searchTotal} matches`}
                        </span>
                        {searchLoading && <Loader2 className="w-3 h-3 animate-spin" />}
                      </div>

                      {searchResults.map((card) => {
                        const tier = getCardAutomationTier(card);
                        const art = getCardImageUrl(card, 'artCrop');
                        return (
                          <div
                            key={card.id}
                            onMouseEnter={() => setInspectedCard(card)}
                            onClick={() => openCardInspector(card)}
                            className="p-2 sm:p-1.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-2.5 hover:brightness-110 cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {art && (
                                <img
                                  src={art}
                                  alt=""
                                  className="w-10 h-7 object-cover shrink-0 border"
                                  style={{
                                    borderColor: 'var(--border-subtle)',
                                    borderRadius: 'var(--radius-sm)',
                                  }}
                                />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center flex-wrap gap-1.5 sm:gap-2">
                                  <span className="text-xs font-medium truncate max-w-full">
                                    {card.name}
                                  </span>
                                  <ManaCostDisplay manaCost={card.manaCost} size="xs" />
                                  <AutomationTierBadge tier={tier} />
                                </div>
                                <div
                                  className="text-[11px] truncate"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  {card.typeLine}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addCardToDeck(card, false);
                                }}
                                className="flex-1 sm:flex-none px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium cursor-pointer"
                                style={{
                                  backgroundColor: 'var(--accent-primary)',
                                  color: '#ffffff',
                                  borderRadius: 'var(--radius-sm)',
                                }}
                              >
                                + Add
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  addCardToDeck(card, true);
                                }}
                                title="Set as Commander"
                                className="flex-1 sm:flex-none px-2.5 sm:px-2 py-1.5 sm:py-1 min-h-[36px] sm:min-h-0 text-[11px] font-medium border cursor-pointer flex items-center justify-center gap-1"
                                style={{
                                  backgroundColor: 'var(--bg-elevated)',
                                  borderColor: 'var(--border-strong)',
                                  color: 'var(--status-warning)',
                                  borderRadius: 'var(--radius-sm)',
                                }}
                              >
                                <Crown className="w-3 h-3" />
                                Cmd
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {!isOwnDeck && mobilePane === 'add' && (
                <div className="lg:hidden py-4 text-center space-y-2.5">
                  <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                    This is a read-only Pod Shared deck by <strong>{draftDeck.ownerName}</strong>.
                    Copy it to your own decks to add or remove cards.
                  </p>
                  <button
                    type="button"
                    onClick={() => setMobilePane('decklist')}
                    className="px-3.5 py-2 min-h-[40px] text-xs font-medium border cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    Back to Decklist
                  </button>
                </div>
              )}
            </div>

            <div className={mobilePane === 'decklist' ? 'space-y-4' : 'hidden lg:block space-y-4'}>

            {/* Analytics + Soft Legality Strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* Mana Curve */}
              <div
                className="p-3.5 border space-y-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-lg)',
                }}
              >
                <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                  Mana Curve
                </div>
                <div className="h-20 flex items-end gap-1.5 pt-2">
                  {manaCurve.map((count, idx) => {
                    const pct = Math.round((count / maxCurveCount) * 100);
                    return (
                      <div key={idx} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                        <span
                          className="text-[10px]"
                          style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                        >
                          {count > 0 ? count : ''}
                        </span>
                        <div
                          className="w-full transition-all"
                          style={{
                            height: `${Math.max(count > 0 ? 10 : 2, pct)}%`,
                            backgroundColor:
                              count > 0 ? 'var(--accent-primary)' : 'var(--border-subtle)',
                            borderRadius: '2px 2px 0 0',
                          }}
                        />
                        <span
                          className="text-[10px]"
                          style={{ color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)' }}
                        >
                          {idx === 7 ? '7+' : idx}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Color Pip Summary */}
              <div
                className="p-3.5 border space-y-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-lg)',
                }}
              >
                <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-secondary)' }}>
                  Mana Pip Breakdown
                </div>
                <div className="space-y-1.5">
                  {PIP_COLORS.map(({ key, token }) => {
                    const count = pipBreakdown[key];
                    if (count === 0 && key === 'C') return null;
                    const pct = Math.round((count / totalPips) * 100);
                    return (
                      <div key={key} className="flex items-center gap-2 text-[11px]">
                        <span
                          className="w-4 font-bold text-center"
                          style={{ color: token, fontFamily: 'var(--font-mono)' }}
                        >
                          {key}
                        </span>
                        <div
                          className="flex-1 h-2 overflow-hidden"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <div
                            className="h-full"
                            style={{ width: `${pct}%`, backgroundColor: token }}
                          />
                        </div>
                        <span
                          className="w-7 text-right"
                          style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                        >
                          {count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Soft Legality Warnings */}
              <div
                className="p-3.5 border space-y-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-lg)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-xs font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    Legality (Soft)
                  </span>
                  {validation?.isLegal ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-medium"
                      style={{ color: 'var(--status-success)' }}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Commander Legal
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] font-medium"
                      style={{ color: 'var(--status-warning)' }}
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      {validation?.warnings.length ?? 0} Notice(s)
                    </span>
                  )}
                </div>

                {validation && validation.warnings.length > 0 ? (
                  <ul className="space-y-1.5 max-h-24 overflow-y-auto pr-1 text-[11px]">
                    {validation.warnings.map((w, idx) => (
                      <li key={`${w.code}-${idx}`} className="flex items-start gap-1.5">
                        {w.severity === 'error' ? (
                          <AlertTriangle
                            className="w-3.5 h-3.5 shrink-0 mt-0.5"
                            style={{ color: 'var(--status-damage)' }}
                          />
                        ) : w.severity === 'warning' ? (
                          <AlertTriangle
                            className="w-3.5 h-3.5 shrink-0 mt-0.5"
                            style={{ color: 'var(--status-warning)' }}
                          />
                        ) : (
                          <Info
                            className="w-3.5 h-3.5 shrink-0 mt-0.5"
                            style={{ color: 'var(--text-muted)' }}
                          />
                        )}
                        <span style={{ color: 'var(--text-secondary)' }}>{w.message}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    All Commander format guidelines met. House-rule &amp; WIP decks remain playable
                    even with warnings.
                  </p>
                )}
              </div>
            </div>

            {/* Commander Zone Slot */}
            <div
              className="p-3.5 border space-y-2.5"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-lg)',
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider">
                  <Crown className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
                  <span>Command Zone ({draftDeck.commanders.length})</span>
                </div>
                <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Supports single Commander, Partner, Partner With, or Background pairings
                </span>
              </div>

              {draftDeck.commanders.length === 0 ? (
                <div
                  className="p-3 border border-dashed text-xs text-center"
                  style={{
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-muted)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  Use the Scryfall search bar (&ldquo;Cmd&rdquo;) or promote any card below to set
                  your Commander.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {draftDeck.commanders.map((cmd) => {
                    const art = getCardImageUrl(cmd.card, 'artCrop');
                    const tier = cmd.card ? getCardAutomationTier(cmd.card) : 'manual';
                    return (
                      <div
                        key={cmd.cardName}
                        onMouseEnter={() => cmd.card && setInspectedCard(cmd.card)}
                        onClick={() => openCardInspector(cmd.card)}
                        className="p-2.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 cursor-pointer"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-strong)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {art && (
                            <img
                              src={art}
                              alt=""
                              className="w-12 h-9 object-cover shrink-0 border"
                              style={{
                                borderColor: 'var(--border-subtle)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            />
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-sm font-semibold truncate">{cmd.cardName}</span>
                              <ManaCostDisplay manaCost={cmd.card?.manaCost} size="xs" />
                            </div>
                            <div className="flex items-center gap-2 mt-0.5">
                              <span
                                className="text-[11px] truncate"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {cmd.card?.typeLine ?? 'Commander'}
                              </span>
                              <AutomationTierBadge tier={tier} />
                            </div>
                          </div>
                        </div>

                        {isOwnDeck && (
                        <div className="flex items-center gap-1.5 sm:gap-1 flex-wrap shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPrintingTarget({
                                cardName: cmd.cardName,
                                currentScryfallId: cmd.scryfallId ?? cmd.card?.id,
                              });
                            }}
                            title="Art / Printing"
                            aria-label={`Art / Printing for ${cmd.cardName}`}
                            className="px-2 py-1.5 sm:py-1 text-[11px] border flex items-center gap-1 cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            <ImageIcon className="w-3 h-3" style={{ color: 'var(--accent-primary)' }} />
                            Art / Printing
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              demoteCommander(cmd);
                            }}
                            title="Move to Mainboard"
                            className="px-2 py-1.5 sm:py-1 text-[11px] border cursor-pointer"
                            style={{
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                              borderRadius: 'var(--radius-sm)',
                            }}
                          >
                            99
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeCommander(cmd.cardName);
                            }}
                            title="Remove Commander"
                            className="p-1.5 sm:p-1 cursor-pointer"
                            style={{ color: 'var(--status-damage)' }}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Archidekt Multi-Column Categorized View */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
              {groupedCards.map((group) => (
                <div
                  key={group.label}
                  className="border flex flex-col overflow-hidden"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: 'var(--radius-lg)',
                  }}
                >
                  <div
                    className="px-3 py-2 border-b flex items-center justify-between"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <h3 className="text-xs font-semibold tracking-wide">{group.label}</h3>
                    <span
                      className="text-[11px] px-1.5 py-0.5"
                      style={{
                        backgroundColor: 'var(--bg-canvas)',
                        color: 'var(--text-secondary)',
                        fontFamily: 'var(--font-mono)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {group.count}
                    </span>
                  </div>

                  <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                    {group.cards.length === 0 ? (
                      <div className="p-3 text-[11px] text-center" style={{ color: 'var(--text-muted)' }}>
                        No cards in {group.label} yet.
                      </div>
                    ) : (
                      group.cards.map((entry) => {
                        const tier = entry.card ? getCardAutomationTier(entry.card) : 'manual';
                        return (
                          <div
                            key={entry.cardName}
                            onMouseEnter={() => entry.card && setInspectedCard(entry.card)}
                            onClick={() => openCardInspector(entry.card)}
                            className="px-2.5 py-2 space-y-1 hover:bg-[var(--bg-elevated)] transition-colors cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className="text-[11px] font-semibold w-4 text-center shrink-0"
                                  style={{
                                    color: 'var(--text-secondary)',
                                    fontFamily: 'var(--font-mono)',
                                  }}
                                >
                                  {entry.quantity}
                                </span>
                                <span className="text-xs font-medium truncate">
                                  {entry.cardName}
                                </span>
                              </div>
                              <ManaCostDisplay manaCost={entry.card?.manaCost} size="xs" />
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                              <div className="flex items-center gap-1 flex-wrap min-w-0">
                                <AutomationTierBadge tier={tier} />
                                {isOwnDeck ? (
                                  <select
                                    aria-label={`Category for ${entry.cardName}`}
                                    value={entry.categories[0] || 'Uncategorized'}
                                    onClick={(e) => e.stopPropagation()}
                                    onChange={(e) => moveCardCategory(entry.cardName, e.target.value)}
                                    className="text-[10px] px-1 py-0.5 border outline-none max-w-[100px]"
                                    style={{
                                      backgroundColor: 'var(--bg-canvas)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-muted)',
                                      borderRadius: 'var(--radius-sm)',
                                    }}
                                  >
                                    {!availableCategories.includes('Uncategorized') && (
                                      <option value="Uncategorized">Uncategorized</option>
                                    )}
                                    {availableCategories.map((cat) => (
                                      <option key={cat} value={cat}>
                                        {cat}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <span
                                    className="text-[10px] px-1.5 py-0.5 border"
                                    style={{
                                      backgroundColor: 'var(--bg-canvas)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-muted)',
                                      borderRadius: 'var(--radius-sm)',
                                    }}
                                  >
                                    {entry.categories[0] || 'Uncategorized'}
                                  </span>
                                )}
                                {entry.categories.slice(1, 3).map((extraCat) => (
                                  <span
                                    key={extraCat}
                                    className="text-[9px] px-1 py-0.5 border"
                                    style={{
                                      backgroundColor: 'var(--bg-canvas)',
                                      borderColor: 'var(--border-subtle)',
                                      color: 'var(--text-muted)',
                                      borderRadius: 'var(--radius-sm)',
                                    }}
                                  >
                                    {extraCat}
                                  </span>
                                ))}
                              </div>

                              {isOwnDeck && (
                              <div
                                className="flex items-center gap-1 sm:gap-0.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPrintingTarget({
                                      cardName: entry.cardName,
                                      currentScryfallId: entry.scryfallId ?? entry.card?.id,
                                    })
                                  }
                                  title="Art / Printing"
                                  aria-label={`Art / Printing for ${entry.cardName}`}
                                  className="px-1.5 sm:px-1 py-1 sm:py-0.5 text-[10px] border flex items-center gap-0.5 hover:opacity-90 cursor-pointer mr-0.5"
                                  style={{
                                    backgroundColor: 'var(--bg-canvas)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--text-secondary)',
                                    borderRadius: 'var(--radius-sm)',
                                  }}
                                >
                                  <ImageIcon className="w-2.5 h-2.5" style={{ color: 'var(--accent-primary)' }} />
                                  Art
                                </button>
                                <button
                                  type="button"
                                  onClick={() => adjustQuantity(entry.cardName, -1)}
                                  aria-label={`Decrease quantity of ${entry.cardName}`}
                                  className="p-1 sm:p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => adjustQuantity(entry.cardName, 1)}
                                  aria-label={`Increase quantity of ${entry.cardName}`}
                                  className="p-1 sm:p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => promoteToCommander(entry)}
                                  title="Set as Commander"
                                  aria-label={`Set ${entry.cardName} as Commander`}
                                  className="p-1 sm:p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--status-warning)' }}
                                >
                                  <Crown className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => adjustQuantity(entry.cardName, -entry.quantity)}
                                  title="Remove card"
                                  aria-label={`Remove ${entry.cardName}`}
                                  className="p-1 sm:p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--status-damage)' }}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              ))}
            </div>
            </div>
          </>
        )}
      </section>

      {/* Right Sidebar: Card Inspector (Desktop lg+) */}
      <aside
        className="hidden lg:block lg:col-span-12 xl:col-span-3 border p-4 space-y-3 xl:sticky xl:top-[72px]"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div
          className="text-xs font-semibold uppercase tracking-wider"
          style={{ color: 'var(--text-secondary)' }}
        >
          Card Inspector
        </div>

        {inspectedCard ? (
          <div className="space-y-3">
            <div
              className="aspect-[63/88] max-w-[260px] mx-auto overflow-hidden border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <img
                src={getCardImageUrl(inspectedCard, 'normal')}
                alt={inspectedCard.name}
                className="w-full h-full object-cover"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold leading-snug">{inspectedCard.name}</h3>
                <ManaCostDisplay manaCost={inspectedCard.manaCost} size="sm" />
              </div>
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {inspectedCard.typeLine}
              </div>
              <div className="flex items-center flex-wrap gap-1.5 pt-0.5">
                <AutomationTierBadge tier={getCardAutomationTier(inspectedCard)} verbose />
                {inspectedCard.power !== undefined && inspectedCard.toughness !== undefined && (
                  <span
                    className="px-1.5 py-0.5 text-[11px] font-semibold border"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      fontFamily: 'var(--font-mono)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {inspectedCard.power}/{inspectedCard.toughness}
                  </span>
                )}
              </div>
            </div>

            <div
              className="p-3 border text-xs leading-relaxed whitespace-pre-line"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {inspectedCard.oracleText || 'No oracle text.'}
            </div>

            {isOwnDeck &&
              draftDeck &&
              (draftDeck.commanders.some(
                (c) => c.cardName.toLowerCase() === inspectedCard.name.toLowerCase()
              ) ||
                draftDeck.cards.some(
                  (c) => c.cardName.toLowerCase() === inspectedCard.name.toLowerCase()
                )) && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span
                    className="text-[11px] uppercase"
                    style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                  >
                    {inspectedCard.set} #{inspectedCard.collectorNumber}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPrintingTarget({
                        cardName: inspectedCard.name,
                        currentScryfallId: inspectedCard.id,
                      })
                    }
                    className="px-2.5 py-1.5 text-xs font-medium border flex items-center gap-1.5 cursor-pointer hover:brightness-110"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-md)',
                    }}
                  >
                    <ImageIcon className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                    Art / Printing
                  </button>
                </div>
              )}
          </div>
        ) : (
          <p className="text-xs py-8 text-center" style={{ color: 'var(--text-muted)' }}>
            Hover or click any card in your deck or search results to inspect artwork, Oracle text,
            and rules automation tier.
          </p>
        )}
      </aside>

      {/* Mobile / Tablet Card Inspector Sheet (<lg) */}
      {mobileInspectorOpen && inspectedCard && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex items-end sm:items-center justify-center p-2 sm:p-4"
          style={{ backgroundColor: 'rgba(6, 8, 12, 0.78)' }}
          role="dialog"
          aria-modal="true"
          aria-label={`Inspect ${inspectedCard.name}`}
          onClick={() => setMobileInspectorOpen(false)}
        >
          <div
            className="w-full max-w-[calc(100vw-1rem)] sm:max-w-md max-h-[90dvh] flex flex-col border overflow-hidden"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              borderRadius: 'var(--radius-lg)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-3.5 py-2.5 border-b flex items-center justify-between gap-2 shrink-0"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <h2 className="text-sm font-semibold truncate">{inspectedCard.name}</h2>
                <ManaCostDisplay manaCost={inspectedCard.manaCost} size="xs" />
              </div>
              <button
                type="button"
                onClick={() => setMobileInspectorOpen(false)}
                aria-label="Close card details"
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center cursor-pointer shrink-0"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 overflow-y-auto space-y-3 safe-bottom">
              <div
                className="aspect-[63/88] max-w-[230px] mx-auto overflow-hidden border"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                <img
                  src={getCardImageUrl(inspectedCard, 'normal')}
                  alt={inspectedCard.name}
                  className="w-full h-full object-cover"
                />
              </div>

              <div className="space-y-1.5">
                <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {inspectedCard.typeLine}
                </div>
                <div className="flex items-center flex-wrap gap-1.5">
                  <AutomationTierBadge tier={getCardAutomationTier(inspectedCard)} verbose />
                  {inspectedCard.power !== undefined && inspectedCard.toughness !== undefined && (
                    <span
                      className="px-1.5 py-0.5 text-[11px] font-semibold border"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        fontFamily: 'var(--font-mono)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {inspectedCard.power}/{inspectedCard.toughness}
                    </span>
                  )}
                </div>
              </div>

              <div
                className="p-3 border text-xs leading-relaxed whitespace-pre-line"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                {inspectedCard.oracleText || 'No oracle text.'}
              </div>

              {isOwnDeck &&
                draftDeck &&
                (draftDeck.commanders.some(
                  (c) => c.cardName.toLowerCase() === inspectedCard.name.toLowerCase()
                ) ||
                  draftDeck.cards.some(
                    (c) => c.cardName.toLowerCase() === inspectedCard.name.toLowerCase()
                  )) && (
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span
                      className="text-[11px] uppercase"
                      style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}
                    >
                      {inspectedCard.set} #{inspectedCard.collectorNumber}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileInspectorOpen(false);
                        setPrintingTarget({
                          cardName: inspectedCard.name,
                          currentScryfallId: inspectedCard.id,
                        });
                      }}
                      className="px-3 py-2 min-h-[40px] text-xs font-medium border flex items-center gap-1.5 cursor-pointer hover:brightness-110"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-primary)',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      <ImageIcon className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                      Swap Printing
                    </button>
                  </div>
                )}
            </div>
          </div>
        </div>
      )}

      {/* Sample Hand & Mulligan Tester Modal */}
      {showSampleHandModal && draftDeck && (
        <SampleHandModal
          deck={draftDeck}
          onClose={() => setShowSampleHandModal(false)}
        />
      )}

      {/* Archidekt Import Modal */}
      {showImportModal && (
        <ArchidektImportModal
          user={user}
          existingDecks={decks}
          onClose={() => setShowImportModal(false)}
          onImportDeck={handleImportDeck}
        />
      )}

      {/* Alt-Art / Printing Picker Modal */}
      {printingTarget && (
        <CardPrintingModal
          cardName={printingTarget.cardName}
          currentScryfallId={printingTarget.currentScryfallId}
          onSelectPrinting={handleSelectPrinting}
          onClose={() => setPrintingTarget(null)}
        />
      )}

      {/* Export Text Modal */}
      {exportText !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
          style={{ backgroundColor: 'rgba(6, 8, 12, 0.78)' }}
          role="dialog"
          aria-modal="true"
          aria-label="Export Archidekt Decklist"
        >
          <div
            className="w-full max-w-[calc(100vw-1rem)] sm:max-w-xl max-h-[90dvh] flex flex-col border p-4 sm:p-5 space-y-3 overflow-y-auto"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Export to Archidekt Text</h2>
              <button
                type="button"
                onClick={() => setExportText(null)}
                aria-label="Close export dialog"
                className="p-1.5 min-h-[36px] min-w-[36px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              readOnly
              rows={12}
              value={exportText}
              className="w-full p-3 text-xs border outline-none flex-1 min-h-[200px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
                fontFamily: 'var(--font-mono)',
                borderRadius: 'var(--radius-md)',
              }}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleCopyExport()}
                className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-3.5 py-2 sm:py-1.5 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: '#ffffff',
                  borderRadius: 'var(--radius-md)',
                }}
              >
                {copiedExport ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedExport ? 'Copied' : 'Copy to Clipboard'}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
