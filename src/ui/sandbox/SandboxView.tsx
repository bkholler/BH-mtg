import { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  FlaskConical,
  Hand,
  Layers,
  Loader2,
  Play,
  Plus,
  Search,
  Sparkles,
  Swords,
  Trash2,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import type { BotDifficulty, CardData, Deck, ManaPool, RulesMode, UserProfile, ZoneType } from '@/types';
import { SAMPLE_CARDS_BY_NAME, SAMPLE_DECKS } from '@/data';
import { getCardAutomationTier } from '@/engine';
import { scryfallService } from '@/services';
import {
  AutomationTierBadge,
  getCardImageUrl,
  ManaCostDisplay,
} from '@/ui/shared/ManaPips';

export interface SandboxLaunchPlacement {
  seatIndex: number;
  card: CardData;
  zone: ZoneType;
  count?: number;
  tapped?: boolean;
  isCommander?: boolean;
}

export interface SandboxLaunchConfig {
  title: string;
  seatCount: 2 | 4;
  seatDecks: Deck[];
  seatIsBot: boolean[];
  botDifficulty?: BotDifficulty;
  startingLife: number;
  startingMana: Partial<ManaPool>;
  clearOpeningHands: boolean;
  placements: SandboxLaunchPlacement[];
  rulesMode?: RulesMode;
}

export interface SandboxViewProps {
  user: UserProfile;
  decks: Deck[];
  sharedDecks?: Deck[];
  onLaunchSandbox: (config: SandboxLaunchConfig) => void;
}

interface PresetScenarioDef {
  id: string;
  title: string;
  badge: string;
  description: string;
  seatCount: 2 | 4;
  startingLife: number;
  startingMana: Partial<ManaPool>;
  cards: Array<{
    seatIndex: number;
    cardName: string;
    zone: ZoneType;
    count?: number;
    isCommander?: boolean;
  }>;
}

const TEN_EACH_MANA: Partial<ManaPool> = { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 };

const PRESET_SCENARIOS: PresetScenarioDef[] = [
  {
    id: 'stack-war',
    title: 'Stack, Priority & Counterspell War',
    badge: 'Stack / LIFO',
    description:
      'Test casting spells, responding from Opponent seat with Counterspell / Swords to Plowshares, Rhystic Study triggers, and LIFO stack resolution.',
    seatCount: 2,
    startingLife: 40,
    startingMana: TEN_EACH_MANA,
    cards: [
      { seatIndex: 0, cardName: 'Aurelia, the Warleader', zone: 'command', isCommander: true },
      { seatIndex: 0, cardName: 'Sol Ring', zone: 'hand' },
      { seatIndex: 0, cardName: 'Lightning Bolt', zone: 'hand' },
      { seatIndex: 0, cardName: 'Counterspell', zone: 'hand' },
      { seatIndex: 0, cardName: 'Cyclonic Rift', zone: 'hand' },
      { seatIndex: 0, cardName: 'Demonic Tutor', zone: 'hand' },
      { seatIndex: 0, cardName: 'Command Tower', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Niv-Mizzet, Parun', zone: 'command', isCommander: true },
      { seatIndex: 1, cardName: 'Rhystic Study', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Eternal Witness', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Counterspell', zone: 'hand' },
      { seatIndex: 1, cardName: 'Swords to Plowshares', zone: 'hand' },
      { seatIndex: 1, cardName: 'Island', zone: 'battlefield', count: 3 },
    ],
  },
  {
    id: 'combat-keywords',
    title: 'Combat, Keywords & Commander Damage',
    badge: 'Combat / 21 Cmd',
    description:
      'Test Flying, First Strike, Deathtouch, Lifelink, Trample, Equipment (Swiftfoot Boots), extra combats (Aurelia), and 21 Commander damage.',
    seatCount: 2,
    startingLife: 40,
    startingMana: TEN_EACH_MANA,
    cards: [
      { seatIndex: 0, cardName: 'Aurelia, the Warleader', zone: 'battlefield', isCommander: true },
      { seatIndex: 0, cardName: 'Swiftfoot Boots', zone: 'battlefield' },
      { seatIndex: 0, cardName: 'Craterhoof Behemoth', zone: 'hand' },
      { seatIndex: 0, cardName: 'Swords to Plowshares', zone: 'hand' },
      { seatIndex: 0, cardName: 'Llanowar Elves', zone: 'battlefield', count: 2 },
      { seatIndex: 1, cardName: 'Meren of Clan Nel Toth', zone: 'command', isCommander: true },
      { seatIndex: 1, cardName: 'Vampire Nighthawk', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Baneslayer Angel', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Path to Exile', zone: 'hand' },
    ],
  },
  {
    id: 'tokens-aristocrats',
    title: 'Tokens, Doublers & Sacrifice Triggers',
    badge: 'Chatterfang / Aristocrats',
    description:
      'Test Chatterfang + Doubling Season + Parallel Lives token replacement doubling, Blood Artist / Zulaport Cutthroat death triggers, and Ashnod’s Altar.',
    seatCount: 2,
    startingLife: 40,
    startingMana: TEN_EACH_MANA,
    cards: [
      { seatIndex: 0, cardName: 'Chatterfang, Squirrel General', zone: 'battlefield', isCommander: true },
      { seatIndex: 0, cardName: 'Doubling Season', zone: 'battlefield' },
      { seatIndex: 0, cardName: 'Parallel Lives', zone: 'battlefield' },
      { seatIndex: 0, cardName: 'Blood Artist', zone: 'battlefield' },
      { seatIndex: 0, cardName: "Ashnod's Altar", zone: 'battlefield' },
      { seatIndex: 0, cardName: 'Bitterblossom', zone: 'hand' },
      { seatIndex: 0, cardName: 'Second Harvest', zone: 'hand' },
      { seatIndex: 0, cardName: 'Skullclamp', zone: 'hand' },
      { seatIndex: 1, cardName: 'Aesi, Tyrant of Gyre Strait', zone: 'command', isCommander: true },
      { seatIndex: 1, cardName: 'Wrath of God', zone: 'hand' },
      { seatIndex: 1, cardName: 'Beast Within', zone: 'hand' },
      { seatIndex: 1, cardName: 'Sakura-Tribe Elder', zone: 'battlefield' },
    ],
  },
  {
    id: 'layers-planeswalkers',
    title: 'Layers, Replacements & Planeswalkers',
    badge: 'CR 613 / 614 / PW',
    description:
      'Test CR 613 continuous layers (Humility, Blood Moon), Planeswalker ETB loyalty doubling vs activation costs (Doubling Season + Jace), and Teferi’s Protection.',
    seatCount: 2,
    startingLife: 40,
    startingMana: TEN_EACH_MANA,
    cards: [
      { seatIndex: 0, cardName: 'Doubling Season', zone: 'battlefield' },
      { seatIndex: 0, cardName: 'Jace, the Mind Sculptor', zone: 'hand' },
      { seatIndex: 0, cardName: 'Humility', zone: 'hand' },
      { seatIndex: 0, cardName: 'Blood Moon', zone: 'hand' },
      { seatIndex: 0, cardName: "Teferi's Protection", zone: 'hand' },
      { seatIndex: 0, cardName: 'Command Tower', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Rest in Peace', zone: 'hand' },
      { seatIndex: 1, cardName: 'Sun Titan', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Command Tower', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Sol Ring', zone: 'battlefield' },
    ],
  },
  {
    id: 'modal-storm-cascade',
    title: 'Modal Spells, Storm, Cascade & 4-Player Pod',
    badge: '4P Multiplayer',
    description:
      'Test 4-player priority passing, Smothering Tithe / Rhystic Study across 3 opponents, modal choices (Austere Command), Storm, and Cascade.',
    seatCount: 4,
    startingLife: 40,
    startingMana: TEN_EACH_MANA,
    cards: [
      { seatIndex: 0, cardName: 'Maelstrom Wanderer', zone: 'command', isCommander: true },
      { seatIndex: 0, cardName: 'Austere Command', zone: 'hand' },
      { seatIndex: 0, cardName: 'Grapeshot', zone: 'hand' },
      { seatIndex: 0, cardName: 'Opt', zone: 'hand' },
      { seatIndex: 0, cardName: 'Sol Ring', zone: 'hand' },
      { seatIndex: 1, cardName: 'Smothering Tithe', zone: 'battlefield' },
      { seatIndex: 1, cardName: 'Counterspell', zone: 'hand' },
      { seatIndex: 2, cardName: 'Rhystic Study', zone: 'battlefield' },
      { seatIndex: 2, cardName: 'Swords to Plowshares', zone: 'hand' },
      { seatIndex: 3, cardName: 'Blood Artist', zone: 'battlefield' },
      { seatIndex: 3, cardName: 'Eternal Witness', zone: 'battlefield' },
    ],
  },
];

const PLACEMENT_ZONES: Array<{ value: ZoneType; label: string }> = [
  { value: 'battlefield', label: 'Battlefield' },
  { value: 'hand', label: 'Hand' },
  { value: 'command', label: 'Command Zone' },
  { value: 'graveyard', label: 'Graveyard' },
  { value: 'exile', label: 'Exile' },
  { value: 'library', label: 'Top of Library' },
];

export function buildBlankSandboxDeck(ownerUid: string, ownerName: string, label: string): Deck {
  const now = new Date().toISOString();
  const basics = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
  return {
    id: `sandbox-blank-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name: label,
    ownerUid,
    ownerName,
    visibility: 'private',
    format: 'commander',
    commanders: [],
    cards: basics.map((name) => ({
      cardName: name,
      quantity: 4,
      categories: ['Lands'],
      card: SAMPLE_CARDS_BY_NAME[name],
    })),
    customCategories: ['Lands'],
    colorIdentity: ['W', 'U', 'B', 'R', 'G'],
    createdAt: now,
    updatedAt: now,
  };
}

export function SandboxView({
  user,
  decks,
  sharedDecks = [],
  onLaunchSandbox,
}: SandboxViewProps) {
  const allDecks = useMemo(() => [...decks, ...sharedDecks], [decks, sharedDecks]);

  // Custom sandbox configuration state
  const [rulesMode, setRulesMode] = useState<RulesMode>('auto');
  const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>('standard');
  const [seatCount, setSeatCount] = useState<2 | 4>(2);
  const [seatDeckIds, setSeatDeckIds] = useState<string[]>([
    '__blank__',
    '__blank__',
    '__blank__',
    '__blank__',
  ]);
  const [opponentsAsBots, setOpponentsAsBots] = useState(false);
  const [startingLife, setStartingLife] = useState(40);
  const [startWithFullMana, setStartWithFullMana] = useState(true);
  const [clearOpeningHands, setClearOpeningHands] = useState(true);
  const [placements, setPlacements] = useState<SandboxLaunchPlacement[]>([]);

  // Live Scryfall card search for pre-populating boards & hands
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CardData[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [targetSeatIndex, setTargetSeatIndex] = useState(0);
  const [targetZone, setTargetZone] = useState<ZoneType>('battlefield');
  const [launchingPresetId, setLaunchingPresetId] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      void scryfallService
        .searchCards(trimmed, 1)
        .then((res) => {
          if (!cancelled) setSearchResults(res.cards.slice(0, 12));
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  const resolveDeckChoice = (deckId: string, seatIdx: number): Deck => {
    if (deckId === '__blank__') {
      return buildBlankSandboxDeck(
        user.uid,
        user.displayName,
        seatIdx === 0 ? 'Sandbox Library (You)' : `Sandbox Library (Opp ${seatIdx})`
      );
    }
    return (
      allDecks.find((d) => d.id === deckId) ??
      SAMPLE_DECKS[seatIdx % SAMPLE_DECKS.length] ??
      buildBlankSandboxDeck(user.uid, user.displayName, `Sandbox Seat ${seatIdx + 1}`)
    );
  };

  const handleLaunchBlank = (count: 2 | 4, botOpponents = false) => {
    const seatDecks = Array.from({ length: count }, (_, idx) =>
      buildBlankSandboxDeck(
        user.uid,
        user.displayName,
        idx === 0 ? 'Sandbox Library (You)' : `Sandbox Library (Opp ${idx})`
      )
    );
    const seatIsBot = Array.from({ length: count }, (_, idx) => (idx === 0 ? false : botOpponents));
    onLaunchSandbox({
      title: botOpponents
        ? `Test Lab — ${count}P vs AI`
        : rulesMode === 'full_manual'
          ? `Test Lab — ${count}P Full Manual Tabletop`
          : `Test Lab — ${count}P Manual Sandbox`,
      seatCount: count,
      seatDecks,
      seatIsBot,
      botDifficulty: botOpponents ? botDifficulty : undefined,
      startingLife: 40,
      startingMana: TEN_EACH_MANA,
      clearOpeningHands: true,
      placements: [],
      rulesMode,
    });
  };

  const handleLaunchCustom = () => {
    const seatDecks = Array.from({ length: seatCount }, (_, idx) =>
      resolveDeckChoice(seatDeckIds[idx] ?? '__blank__', idx)
    );
    const seatIsBot = Array.from({ length: seatCount }, (_, idx) =>
      idx === 0 ? false : opponentsAsBots
    );
    const filteredPlacements = placements.filter((p) => p.seatIndex < seatCount);
    onLaunchSandbox({
      title: `Test Lab — Custom ${seatCount}P Board`,
      seatCount,
      seatDecks,
      seatIsBot,
      botDifficulty: opponentsAsBots ? botDifficulty : undefined,
      startingLife: Math.max(1, startingLife || 40),
      startingMana: startWithFullMana ? TEN_EACH_MANA : {},
      clearOpeningHands,
      placements: filteredPlacements,
      rulesMode,
    });
  };

  const handleLaunchPreset = async (preset: PresetScenarioDef) => {
    setLaunchingPresetId(preset.id);
    try {
      const uniqueNames = Array.from(new Set(preset.cards.map((c) => c.cardName)));
      const resolved = await scryfallService.getCardsByNames(uniqueNames);

      const resolvedPlacements: SandboxLaunchPlacement[] = [];
      for (const spec of preset.cards) {
        const card = resolved[spec.cardName] ?? SAMPLE_CARDS_BY_NAME[spec.cardName];
        if (card) {
          resolvedPlacements.push({
            seatIndex: spec.seatIndex,
            card,
            zone: spec.zone,
            count: spec.count ?? 1,
            isCommander: spec.isCommander,
          });
        }
      }

      const seatDecks = Array.from({ length: preset.seatCount }, (_, idx) =>
        buildBlankSandboxDeck(
          user.uid,
          user.displayName,
          idx === 0 ? 'Sandbox Library (You)' : `Sandbox Library (Opp ${idx})`
        )
      );

      onLaunchSandbox({
        title: `Test Lab — ${preset.title}`,
        seatCount: preset.seatCount,
        seatDecks,
        seatIsBot: Array.from({ length: preset.seatCount }, () => false),
        startingLife: preset.startingLife,
        startingMana: preset.startingMana,
        clearOpeningHands: true,
        placements: resolvedPlacements,
        rulesMode,
      });
    } finally {
      setLaunchingPresetId(null);
    }
  };

  const addPlacement = (card: CardData) => {
    setPlacements((prev) => [
      ...prev,
      {
        seatIndex: Math.min(targetSeatIndex, seatCount - 1),
        card,
        zone: targetZone,
        count: 1,
        isCommander: targetZone === 'command',
      },
    ]);
  };

  const removePlacement = (index: number) => {
    setPlacements((prev) => prev.filter((_, i) => i !== index));
  };

  const seatLabel = (idx: number) => (idx === 0 ? `${user.displayName} (You)` : `Opponent ${idx}`);

  return (
    <div className="space-y-6">
      {/* Hero / Quick Launch Strip */}
      <section
        className="p-3.5 sm:p-5 border space-y-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl min-w-0">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-5 h-5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              <h1 className="text-base sm:text-lg font-semibold tracking-tight">
                Interactive Rules Testing Lab &amp; Board Sandbox
              </h1>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Spawn any Magic card from Scryfall onto your board or your opponent&rsquo;s board,
              switch seats in one click to play both sides of the stack, give yourself mana, jump to
              any phase, and test mechanics live without affecting Pod Stats.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => handleLaunchBlank(2, false)}
              className="px-3.5 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Play className="w-3.5 h-3.5" />
              Instant 2P Blank Sandbox
            </button>
            <button
              type="button"
              onClick={() => handleLaunchBlank(4, false)}
              className="px-3.5 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Users className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
              4P Blank Sandbox
            </button>
            <button
              type="button"
              onClick={() => handleLaunchBlank(2, true)}
              className="px-3.5 py-2.5 sm:py-2 min-h-[42px] sm:min-h-0 text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <Bot className="w-3.5 h-3.5" style={{ color: 'var(--status-warning)' }} />
              2P Sandbox vs AI Bot
            </button>
          </div>
        </div>

        {/* Sandbox Rules Mode Selector (Auto Rules vs Full Manual Tabletop) */}
        <div
          className="pt-3 border-t flex flex-wrap items-center justify-between gap-3"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2.5 flex-wrap w-full sm:w-auto">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Rules Mode:
            </span>
            <div
              role="group"
              aria-label="Sandbox rules mode"
              className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto p-0.5 border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              <button
                type="button"
                aria-pressed={rulesMode === 'auto'}
                onClick={() => setRulesMode('auto')}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight cursor-pointer transition-colors"
                style={{
                  backgroundColor: rulesMode === 'auto' ? 'var(--accent-primary)' : 'transparent',
                  color: rulesMode === 'auto' ? '#ffffff' : 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                Auto Rules
              </button>
              <button
                type="button"
                aria-pressed={rulesMode === 'full_manual'}
                onClick={() => setRulesMode('full_manual')}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight cursor-pointer transition-colors"
                style={{
                  backgroundColor:
                    rulesMode === 'full_manual' ? 'rgba(251, 191, 36, 0.22)' : 'transparent',
                  color:
                    rulesMode === 'full_manual'
                      ? 'var(--status-warning)'
                      : 'var(--text-secondary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <Hand className="w-3.5 h-3.5 shrink-0" />
                Full Manual Tabletop
              </button>
            </div>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {rulesMode === 'full_manual'
                ? 'Launches in Full Manual Tabletop mode — zero rules blocks, full manual toolbar active.'
                : 'Launches with full automated rules engine active to test triggers, combat, and layers.'}
            </span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap w-full sm:w-auto">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              Bot Difficulty:
            </span>
            <div
              role="group"
              aria-label="Sandbox bot difficulty"
              className="grid grid-cols-3 sm:inline-flex w-full sm:w-auto p-0.5 border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {(
                [
                  { value: 'casual' as const, label: 'Casual' },
                  { value: 'standard' as const, label: 'Standard' },
                  { value: 'competitive' as const, label: 'Competitive' },
                ] satisfies Array<{ value: BotDifficulty; label: string }>
              ).map((opt) => {
                const active = botDifficulty === opt.value;
                const activeBg =
                  opt.value === 'casual'
                    ? 'rgba(52, 211, 153, 0.22)'
                    : opt.value === 'competitive'
                      ? 'rgba(248, 113, 113, 0.22)'
                      : 'var(--accent-primary)';
                const activeColor =
                  opt.value === 'casual'
                    ? 'var(--status-success)'
                    : opt.value === 'competitive'
                      ? 'var(--status-damage)'
                      : '#ffffff';
                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setBotDifficulty(opt.value)}
                    className="inline-flex items-center justify-center px-2.5 sm:px-3 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-semibold leading-tight cursor-pointer transition-colors"
                    style={{
                      backgroundColor: active ? activeBg : 'transparent',
                      color: active ? activeColor : 'var(--text-secondary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Curated One-Click Test Scenarios */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Sparkles className="w-4 h-4 shrink-0" style={{ color: 'var(--status-warning)' }} />
            One-Click Mechanic Test Scenarios
          </h2>
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            All seats start in Main Phase 1 with 10 mana of each color &amp; manual seat switching
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {PRESET_SCENARIOS.map((preset) => {
            const loading = launchingPresetId === preset.id;
            return (
              <div
                key={preset.id}
                className="p-3.5 sm:p-4 border flex flex-col justify-between gap-3 min-w-0"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  borderRadius: 'var(--radius-lg)',
                }}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold min-w-0">{preset.title}</h3>
                    <span
                      className="px-1.5 py-0.5 text-[10px] font-medium border shrink-0"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--accent-hover)',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      {preset.badge}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    {preset.description}
                  </p>
                  <div className="flex flex-wrap gap-1 pt-1">
                    {Array.from(new Set(preset.cards.map((c) => c.cardName)))
                      .slice(0, 6)
                      .map((name) => (
                        <span
                          key={name}
                          className="px-1.5 py-0.5 text-[10px] border"
                          style={{
                            backgroundColor: 'var(--bg-canvas)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-muted)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          {name}
                        </span>
                      ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={launchingPresetId !== null}
                  onClick={() => void handleLaunchPreset(preset)}
                  className="w-full py-2.5 sm:py-2 px-3 min-h-[42px] sm:min-h-0 text-xs font-semibold border flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 hover:brightness-110"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  {loading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Swords className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
                  )}
                  {loading ? 'Loading Cards from Scryfall...' : 'Load Scenario'}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Custom Board & Hand Setup Builder */}
      <section
        className="p-3.5 sm:p-5 border space-y-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Wand2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} />
              Custom Board State Builder
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
              Pre-populate your board and opponent&rsquo;s board before launching (you can also spawn
              more cards live anytime inside the game table).
            </p>
          </div>
          <button
            type="button"
            onClick={handleLaunchCustom}
            className="w-full sm:w-auto min-h-[42px] sm:min-h-0 px-4 py-2.5 sm:py-2 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:brightness-110"
            style={{
              backgroundColor: 'var(--status-success)',
              color: '#08150d',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <Play className="w-3.5 h-3.5" />
            Launch Custom Sandbox ({placements.filter((p) => p.seatIndex < seatCount).length} staged)
          </button>
        </div>

        {/* Table Config Row */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <div
            className="p-3 border space-y-2"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
              Players &amp; Control
            </span>
            <div className="flex gap-1.5">
              {([2, 4] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => {
                    setSeatCount(cnt);
                    if (targetSeatIndex >= cnt) setTargetSeatIndex(0);
                  }}
                  className="flex-1 py-2 sm:py-1 min-h-[40px] sm:min-h-0 text-xs font-medium border cursor-pointer"
                  style={{
                    backgroundColor: seatCount === cnt ? 'var(--accent-primary)' : 'var(--bg-elevated)',
                    borderColor: seatCount === cnt ? 'var(--accent-primary)' : 'var(--border-subtle)',
                    color: seatCount === cnt ? '#ffffff' : 'var(--text-secondary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  {cnt} Players
                </button>
              ))}
            </div>
            <label className="flex items-center justify-between text-xs cursor-pointer pt-1 min-h-[36px] sm:min-h-0">
              <span style={{ color: 'var(--text-secondary)' }}>Opponents controlled by AI</span>
              <input
                type="checkbox"
                className="w-4 h-4 sm:w-auto sm:h-auto"
                checked={opponentsAsBots}
                onChange={(e) => setOpponentsAsBots(e.target.checked)}
              />
            </label>
            {opponentsAsBots && (
              <label className="flex items-center justify-between gap-2 text-xs min-h-[36px] sm:min-h-0">
                <span style={{ color: 'var(--text-secondary)' }}>AI Difficulty</span>
                <select
                  aria-label="Custom sandbox bot difficulty"
                  value={botDifficulty}
                  onChange={(e) => setBotDifficulty(e.target.value as BotDifficulty)}
                  className="px-2 py-1 text-xs border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <option value="casual">Casual</option>
                  <option value="standard">Standard</option>
                  <option value="competitive">Competitive</option>
                </select>
              </label>
            )}
          </div>

          <div
            className="p-3 border space-y-2"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
              Starting Conditions
            </span>
            <label className="flex items-center justify-between text-xs min-h-[36px] sm:min-h-0">
              <span style={{ color: 'var(--text-secondary)' }}>Starting Life</span>
              <input
                type="number"
                aria-label="Sandbox starting life"
                min={1}
                max={200}
                value={startingLife}
                onChange={(e) => setStartingLife(Math.max(1, Number(e.target.value) || 40))}
                className="w-16 px-2 py-1.5 sm:py-1 text-xs font-mono border outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                  borderRadius: 'var(--radius-sm)',
                }}
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs cursor-pointer min-h-[36px] sm:min-h-0">
              <span style={{ color: 'var(--text-secondary)' }}>Start with 10 mana of each color</span>
              <input
                type="checkbox"
                className="w-4 h-4 sm:w-auto sm:h-auto shrink-0"
                checked={startWithFullMana}
                onChange={(e) => setStartWithFullMana(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs cursor-pointer min-h-[36px] sm:min-h-0">
              <span style={{ color: 'var(--text-secondary)' }}>Empty opening hands (clean test)</span>
              <input
                type="checkbox"
                className="w-4 h-4 sm:w-auto sm:h-auto shrink-0"
                checked={clearOpeningHands}
                onChange={(e) => setClearOpeningHands(e.target.checked)}
              />
            </label>
          </div>

          <div
            className="md:col-span-2 p-3 border space-y-2 min-w-0"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
              Base Libraries (Optional — use Blank or load any Deck)
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {Array.from({ length: seatCount }).map((_, idx) => (
                <label key={idx} className="space-y-1 block text-xs min-w-0">
                  <span style={{ color: 'var(--text-secondary)' }}>{seatLabel(idx)}</span>
                  <select
                    aria-label={`Base deck for ${seatLabel(idx)}`}
                    value={seatDeckIds[idx] ?? '__blank__'}
                    onChange={(e) =>
                      setSeatDeckIds((prev) =>
                        prev.map((v, i) => (i === idx ? e.target.value : v))
                      )
                    }
                    className="w-full px-2 py-2 sm:py-1.5 min-h-[40px] sm:min-h-0 text-xs border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <option value="__blank__">Blank Library (20 Basic Lands)</option>
                    {decks.map((d) => (
                      <option key={d.id} value={d.id}>
                        My Deck: {d.name}
                      </option>
                    ))}
                    {sharedDecks.map((d) => (
                      <option key={d.id} value={d.id}>
                        Pod Shared: {d.name} ({d.ownerName})
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* Scryfall Card Picker for Pre-Staging Cards */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-0 w-full sm:w-auto sm:min-w-[240px]">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-muted)' }}
              />
              <input
                type="text"
                aria-label="Search any MTG card to stage in sandbox"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search any MTG card via Scryfall (e.g. Chatterfang, Doubling Season, Counterspell)..."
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
                  aria-label="Clear sandbox card search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              aria-label="Target seat for staged card"
              value={targetSeatIndex}
              onChange={(e) => setTargetSeatIndex(Number(e.target.value))}
              className="w-full sm:w-auto min-h-[40px] sm:min-h-0 px-3 py-2 text-xs border outline-none"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {Array.from({ length: seatCount }).map((_, idx) => (
                <option key={idx} value={idx}>
                  Seat: {seatLabel(idx)}
                </option>
              ))}
            </select>

            <select
              aria-label="Target zone for staged card"
              value={targetZone}
              onChange={(e) => setTargetZone(e.target.value as ZoneType)}
              className="w-full sm:w-auto min-h-[40px] sm:min-h-0 px-3 py-2 text-xs border outline-none"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {PLACEMENT_ZONES.map((z) => (
                <option key={z.value} value={z.value}>
                  Zone: {z.label}
                </option>
              ))}
            </select>
          </div>

          {(searchLoading || searchResults.length > 0) && (
            <div
              className="border p-2 space-y-1.5 max-h-64 overflow-y-auto"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {searchLoading && (
                <div className="px-2 py-1 text-xs flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Searching Scryfall...
                </div>
              )}
              {searchResults.map((card) => {
                const art = getCardImageUrl(card, 'artCrop');
                const tier = getCardAutomationTier(card);
                return (
                  <div
                    key={card.id}
                    className="p-2 sm:p-1.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {art && (
                        <img
                          src={art}
                          alt=""
                          className="w-9 h-6 object-cover border shrink-0"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center flex-wrap gap-1.5">
                          <span className="text-xs font-medium truncate max-w-full">
                            {card.name}
                          </span>
                          <ManaCostDisplay manaCost={card.manaCost} size="xs" />
                          <AutomationTierBadge tier={tier} />
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                          {card.typeLine}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => addPlacement(card)}
                      className="w-full sm:w-auto min-h-[38px] sm:min-h-0 px-2.5 py-1.5 sm:py-1 text-xs font-medium flex items-center justify-center gap-1 cursor-pointer shrink-0"
                      style={{
                        backgroundColor: 'var(--accent-primary)',
                        color: '#ffffff',
                        borderRadius: 'var(--radius-sm)',
                      }}
                    >
                      <Plus className="w-3 h-3" />
                      Add to {targetSeatIndex === 0 ? 'My' : `Opp ${targetSeatIndex}`} {targetZone}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Staged Seat Cards Preview */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {Array.from({ length: seatCount }).map((_, seatIdx) => {
              const seatItems = placements
                .map((p, globalIndex) => ({ ...p, globalIndex }))
                .filter((p) => p.seatIndex === seatIdx);
              return (
                <div
                  key={seatIdx}
                  className="p-3 border space-y-2"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" style={{ color: seatIdx === 0 ? 'var(--accent-primary)' : 'var(--status-warning)' }} />
                      {seatLabel(seatIdx)}
                    </span>
                    <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                      {seatItems.length} staged
                    </span>
                  </div>

                  {seatItems.length === 0 ? (
                    <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      No cards pre-staged. Search above or spawn live inside the sandbox table.
                    </p>
                  ) : (
                    <div className="space-y-1 max-h-40 overflow-y-auto">
                      {seatItems.map((item) => (
                        <div
                          key={`${item.card.id}-${item.globalIndex}`}
                          className="px-2 py-1 border flex items-center justify-between gap-2 text-xs"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            borderRadius: 'var(--radius-sm)',
                          }}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="px-1.5 py-0.2 text-[10px] uppercase border shrink-0"
                              style={{
                                backgroundColor: 'var(--bg-elevated)',
                                borderColor: 'var(--border-subtle)',
                                color: 'var(--accent-hover)',
                                borderRadius: 'var(--radius-sm)',
                              }}
                            >
                              {item.zone}
                            </span>
                            <span className="truncate font-medium">{item.card.name}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => removePlacement(item.globalIndex)}
                            aria-label={`Remove staged ${item.card.name}`}
                            className="p-1.5 sm:p-0.5 min-h-[32px] min-w-[32px] sm:min-h-0 sm:min-w-0 flex items-center justify-center cursor-pointer hover:opacity-80 shrink-0"
                            style={{ color: 'var(--status-damage)' }}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
