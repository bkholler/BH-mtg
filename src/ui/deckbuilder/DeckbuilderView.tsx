import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Download,
  FolderPlus,
  Globe,
  Image as ImageIcon,
  Info,
  Loader2,
  Lock,
  Minus,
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

  const [groupBy, setGroupBy] = useState<DeckGroupBy>('category');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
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

  const isOwnDeck = Boolean(draftDeck && draftDeck.ownerUid === user.uid);
  const currentVisibility: DeckVisibility = getDeckVisibility(draftDeck);

  // Keep selected deck synced when decks/sharedDecks props update (e.g. initial async load)
  useEffect(() => {
    if (!selectedDeckId && allDecks.length > 0) {
      setSelectedDeckId(allDecks[0].id);
      setDraftDeck(allDecks[0]);
      setDirty(false);
    } else if (selectedDeckId && !allDecks.some((d) => d.id === selectedDeckId)) {
      const next = allDecks[0] ?? null;
      setSelectedDeckId(next?.id ?? null);
      setDraftDeck(next);
      setDirty(false);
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
    setInspectedCard(deck.commanders[0]?.card ?? deck.cards[0]?.card ?? null);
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
    if (!draftDeck || !isOwnDeck) return;
    await onDeleteDeck(draftDeck.id);
    setDirty(false);
  };

  const handleImportDeck = async (imported: Deck) => {
    const saved = await onSaveDeck(imported);
    selectDeck(saved);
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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left Sidebar: Deck List */}
      <aside
        className="lg:col-span-3 xl:col-span-2 border p-3.5 space-y-3"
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
            className="px-2 py-1 text-xs font-medium flex items-center gap-1 cursor-pointer"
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
          className="w-full py-2 px-3 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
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

        <div className="space-y-1.5 max-h-[340px] overflow-y-auto pr-0.5">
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
                className="py-1.5 px-2 text-[11px] border flex items-center justify-center gap-1 cursor-pointer"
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
                className="py-1.5 px-2 text-[11px] border flex items-center justify-center gap-1 cursor-pointer"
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
              className="w-full py-1.5 px-2.5 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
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
              className="w-full py-1.5 px-2.5 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                onClick={() => void handleDeleteCurrent()}
                className="w-full py-1.5 px-2 text-[11px] border flex items-center justify-center gap-1 cursor-pointer"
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
      <section className="lg:col-span-9 xl:col-span-7 space-y-4 min-w-0">
        {!draftDeck ? (
          <div
            className="p-10 border text-center space-y-3"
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
          </div>
        ) : (
          <>
            {/* Deck Header Bar */}
            <div
              className="p-4 border space-y-3"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                borderRadius: 'var(--radius-lg)',
              }}
            >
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
                    className="px-2.5 py-1 text-xs font-medium flex items-center gap-1 cursor-pointer"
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
                <div className="flex-1 min-w-[200px] space-y-1">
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
                  <div className="flex items-center flex-wrap gap-2.5 text-xs">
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
                </div>

                <div className="flex items-center gap-2 flex-wrap">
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
                        className="px-2.5 py-1 text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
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
                        className="px-2.5 py-1 text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50"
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
                    className="inline-flex border p-0.5"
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
                        className="px-2.5 py-1 text-xs font-medium capitalize cursor-pointer"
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

                  {isOwnDeck && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave()}
                      className="px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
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
                </div>
              </div>

              {/* Scryfall Live Search Bar (Owner Only) */}
              {isOwnDeck && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <div className="relative flex-1 min-w-[220px]">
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
                      className="w-full pl-9 pr-8 py-2 text-sm border outline-none"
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
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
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
                    className="px-2.5 py-2 text-xs border outline-none"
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

                  <div className="flex items-center gap-1">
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
                      className="w-32 px-2.5 py-2 text-xs border outline-none"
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
                      className="p-2 border cursor-pointer"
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
                    className="border p-2 space-y-1.5 max-h-72 overflow-y-auto"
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
                          onClick={() => setInspectedCard(card)}
                          className="p-1.5 border flex items-center justify-between gap-2.5 hover:brightness-110"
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
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-medium truncate">{card.name}</span>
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
                              className="px-2 py-1 text-[11px] font-medium cursor-pointer"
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
                              className="px-2 py-1 text-[11px] font-medium border cursor-pointer flex items-center gap-1"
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
            </div>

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
              <div className="flex items-center justify-between">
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
                        onClick={() => cmd.card && setInspectedCard(cmd.card)}
                        className="p-2.5 border flex items-center justify-between gap-3 cursor-pointer"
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
                        <div className="flex items-center gap-1 shrink-0">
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
                            className="px-2 py-1 text-[11px] border flex items-center gap-1 cursor-pointer"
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
                            className="px-2 py-1 text-[11px] border cursor-pointer"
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
                            className="p-1 cursor-pointer"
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
                            onClick={() => entry.card && setInspectedCard(entry.card)}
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

                            <div className="flex items-center justify-between gap-1.5 pt-0.5">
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
                                className="flex items-center gap-0.5 shrink-0"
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
                                  className="px-1 py-0.5 text-[10px] border flex items-center gap-0.5 hover:opacity-90 cursor-pointer mr-0.5"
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
                                  className="p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => adjustQuantity(entry.cardName, 1)}
                                  aria-label={`Increase quantity of ${entry.cardName}`}
                                  className="p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => promoteToCommander(entry)}
                                  title="Set as Commander"
                                  aria-label={`Set ${entry.cardName} as Commander`}
                                  className="p-0.5 hover:opacity-80 cursor-pointer"
                                  style={{ color: 'var(--status-warning)' }}
                                >
                                  <Crown className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => adjustQuantity(entry.cardName, -entry.quantity)}
                                  title="Remove card"
                                  aria-label={`Remove ${entry.cardName}`}
                                  className="p-0.5 hover:opacity-80 cursor-pointer"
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
          </>
        )}
      </section>

      {/* Right Sidebar: Card Inspector */}
      <aside
        className="lg:col-span-12 xl:col-span-3 border p-4 space-y-3 xl:sticky xl:top-[72px]"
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

      {/* Archidekt Import Modal */}
      {showImportModal && (
        <ArchidektImportModal
          user={user}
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
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(6, 8, 12, 0.78)' }}
          role="dialog"
          aria-modal="true"
          aria-label="Export Archidekt Decklist"
        >
          <div
            className="w-full max-w-xl border p-5 space-y-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              borderRadius: 'var(--radius-lg)',
            }}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Export to Archidekt Text</h2>
              <button
                type="button"
                onClick={() => setExportText(null)}
                aria-label="Close export dialog"
                className="cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              readOnly
              rows={12}
              value={exportText}
              className="w-full p-3 text-xs border outline-none"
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
                className="px-3.5 py-1.5 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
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
  );
}
