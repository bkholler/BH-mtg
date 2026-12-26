import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CardData, Deck, DeckImportResult, UserProfile } from '@/types';
import { archidektService } from '@/services';
import { ArchidektImportModal } from '@/ui/deckbuilder/ArchidektImportModal';
import { DeckbuilderView } from '@/ui/deckbuilder/DeckbuilderView';

const TEST_USER: UserProfile = {
  uid: 'local-ben',
  email: 'ben@pod.local',
  displayName: 'Ben',
  isLocalDev: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSeenAt: '2026-01-01T00:00:00.000Z',
};

const AURELIA: CardData = {
  id: 'card-aurelia',
  oracleId: 'oracle-aurelia',
  name: 'Aurelia, the Warleader',
  manaCost: '{2}{R}{R}{W}{W}',
  cmc: 6,
  typeLine: 'Legendary Creature — Angel',
  oracleText: 'Flying, vigilance, haste',
  colors: ['R', 'W'],
  colorIdentity: ['R', 'W'],
  keywords: ['Flying', 'Vigilance', 'Haste'],
  power: '3',
  toughness: '4',
  legalities: { commander: 'legal' },
  set: 'gtc',
  collectorNumber: '143',
  layout: 'normal',
  canBeCommander: true,
};

const SOL_RING: CardData = {
  id: 'card-sol-ring',
  oracleId: 'oracle-sol-ring',
  name: 'Sol Ring',
  manaCost: '{1}',
  cmc: 1,
  typeLine: 'Artifact',
  oracleText: '{T}: Add {C}{C}.',
  colors: [],
  colorIdentity: [],
  keywords: [],
  legalities: { commander: 'legal' },
  set: 'cmm',
  collectorNumber: '410',
  layout: 'normal',
};

const ARCANE_SIGNET: CardData = {
  id: 'card-arcane-signet',
  oracleId: 'oracle-arcane-signet',
  name: 'Arcane Signet',
  manaCost: '{2}',
  cmc: 2,
  typeLine: 'Artifact',
  oracleText: '{T}: Add one mana of any color in your commander’s color identity.',
  colors: [],
  colorIdentity: [],
  keywords: [],
  legalities: { commander: 'legal' },
  set: 'lcc',
  collectorNumber: '299',
  layout: 'normal',
};

const SWORDS: CardData = {
  id: 'card-swords',
  oracleId: 'oracle-swords',
  name: 'Swords to Plowshares',
  manaCost: '{W}',
  cmc: 1,
  typeLine: 'Instant',
  oracleText: 'Exile target creature.',
  colors: ['W'],
  colorIdentity: ['W'],
  keywords: [],
  legalities: { commander: 'legal' },
  set: 'cmm',
  collectorNumber: '61',
  layout: 'normal',
};

function makeDeck(overrides?: Partial<Deck>): Deck {
  return {
    id: 'deck-linked-1',
    name: 'Boros Angels',
    ownerUid: TEST_USER.uid,
    ownerName: TEST_USER.displayName,
    visibility: 'public',
    format: 'commander',
    sourceUrl: 'https://archidekt.com/decks/1001',
    description: 'Pod favorite',
    commanders: [
      {
        cardName: AURELIA.name,
        scryfallId: AURELIA.id,
        quantity: 1,
        categories: ['Commander'],
        isCommander: true,
        card: AURELIA,
      },
    ],
    cards: [
      {
        cardName: SOL_RING.name,
        scryfallId: SOL_RING.id,
        quantity: 1,
        categories: ['Ramp'],
        card: SOL_RING,
      },
    ],
    customCategories: ['Commander', 'Ramp'],
    colorIdentity: ['W', 'R'],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeImportResult(overrides?: Partial<DeckImportResult>): DeckImportResult {
  return {
    name: 'Boros Angels Updated',
    sourceUrl: 'https://archidekt.com/decks/1001',
    commanders: [
      {
        cardName: AURELIA.name,
        scryfallId: AURELIA.id,
        quantity: 1,
        categories: ['Commander'],
        isCommander: true,
        card: AURELIA,
      },
    ],
    cards: [
      {
        cardName: SOL_RING.name,
        scryfallId: SOL_RING.id,
        quantity: 1,
        categories: ['Mana Rocks'],
        card: SOL_RING,
      },
      {
        cardName: ARCANE_SIGNET.name,
        scryfallId: ARCANE_SIGNET.id,
        quantity: 1,
        categories: ['Mana Rocks'],
        card: ARCANE_SIGNET,
      },
      {
        cardName: SWORDS.name,
        scryfallId: SWORDS.id,
        quantity: 1,
        categories: ['Removal'],
        card: SWORDS,
      },
    ],
    customCategories: ['Commander', 'Mana Rocks', 'Removal'],
    unresolvedCards: [],
    warnings: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ArchidektImportModal — Profile Batch Import & Deck URL Refresh', () => {
  it('lists profile decks, filters Commander decks, badges already-imported decks, and imports new + refreshes linked decks in place', async () => {
    const existingLinkedDeck = makeDeck({
      id: 'deck-existing-1001',
      name: 'Old Boros Angels',
      visibility: 'public',
      sourceUrl: 'https://archidekt.com/decks/1001',
    });

    vi.spyOn(archidektService, 'fetchArchidektProfileDecks').mockResolvedValueOnce({
      username: 'fdtomlin',
      totalCount: 3,
      decks: [
        {
          id: '1001',
          name: 'Boros Angels Updated',
          sourceUrl: 'https://archidekt.com/decks/1001',
          size: 100,
          deckFormat: 3,
          isCommander: true,
          colorIdentity: ['W', 'R'],
          ownerUsername: 'fdtomlin',
        },
        {
          id: '2002',
          name: 'New Simic Value',
          sourceUrl: 'https://archidekt.com/decks/2002',
          size: 100,
          deckFormat: 3,
          isCommander: true,
          colorIdentity: ['U', 'G'],
          ownerUsername: 'fdtomlin',
        },
        {
          id: '3003',
          name: 'Standard Mono-Red',
          sourceUrl: 'https://archidekt.com/decks/3003',
          size: 60,
          deckFormat: 1,
          isCommander: false,
          colorIdentity: ['R'],
          ownerUsername: 'fdtomlin',
        },
      ],
    });

    const importUrlSpy = vi
      .spyOn(archidektService, 'importFromArchidektUrl')
      .mockImplementation(async (url) => {
        if (url.includes('1001')) {
          return makeImportResult({
            name: 'Boros Angels Updated',
            sourceUrl: 'https://archidekt.com/decks/1001',
          });
        }
        return makeImportResult({
          name: 'New Simic Value',
          sourceUrl: 'https://archidekt.com/decks/2002',
        });
      });

    const onImportDeck = vi.fn(async (_deck: Deck) => undefined);
    const onClose = vi.fn();

    render(
      <ArchidektImportModal
        user={TEST_USER}
        existingDecks={[existingLinkedDeck]}
        onClose={onClose}
        onImportDeck={onImportDeck}
      />
    );

    // Switch to Archidekt Profile tab
    fireEvent.click(screen.getByRole('tab', { name: /Archidekt Profile/i }));
    const profileInput = screen.getByLabelText(/Archidekt Profile URL or Username/i);
    fireEvent.change(profileInput, { target: { value: 'https://archidekt.com/u/fdtomlin' } });
    expect(screen.getByText(/Valid Archidekt profile detected: @fdtomlin/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Find Decks/i }));

    // Commander filter defaults ON -> hides Standard Mono-Red, shows 2 Commander decks + Already Imported badge
    await waitFor(() => {
      expect(screen.getByText(/Boros Angels Updated/i)).toBeInTheDocument();
      expect(screen.getByText(/New Simic Value/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Standard Mono-Red/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Already Imported/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Import Selected \(2\)/i })).toBeInTheDocument();

    // Unchecking Commander only reveals Standard Mono-Red (without auto-selecting it)
    fireEvent.click(screen.getByLabelText(/Commander only/i));
    expect(screen.getByText(/Standard Mono-Red/i)).toBeInTheDocument();
    expect(screen.getByText('Standard')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Commander only/i));

    // Batch import both Commander decks (1 refresh in place + 1 new)
    fireEvent.click(screen.getByRole('button', { name: /Import Selected \(2\)/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Imported 1 new · Updated 1 existing · 0 failed/i)
      ).toBeInTheDocument();
    });

    expect(importUrlSpy).toHaveBeenCalledTimes(2);
    expect(onImportDeck).toHaveBeenCalledTimes(2);

    // First saved deck refreshed existingLinkedDeck in place (same ID + visibility preserved!)
    const refreshedSaved = onImportDeck.mock.calls[0][0];
    expect(refreshedSaved.id).toBe('deck-existing-1001');
    expect(refreshedSaved.visibility).toBe('public');
    expect(refreshedSaved.name).toBe('Boros Angels Updated');
    expect(refreshedSaved.customCategories).toEqual(['Commander', 'Mana Rocks', 'Removal']);

    // Second saved deck created a new deck with a distinct ID
    const newSaved = onImportDeck.mock.calls[1][0];
    expect(newSaved.id).not.toBe('deck-existing-1001');
    expect(newSaved.name).toBe('New Simic Value');
    expect(newSaved.sourceUrl).toBe('https://archidekt.com/decks/2002');

    // Modal stays open until user clicks Done
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Done$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers Refresh Existing Deck (preserving ID & visibility) and Import as New Copy on Deck URL tab when deck is already linked', async () => {
    const existingLinkedDeck = makeDeck({
      id: 'deck-keep-id',
      name: 'Original Boros',
      visibility: 'public',
      sourceUrl: 'https://archidekt.com/decks/1001',
    });

    vi.spyOn(archidektService, 'importFromArchidektUrl').mockResolvedValue(makeImportResult());

    // 1. Refresh Existing Deck path
    const onImportRefresh = vi.fn(async (_deck: Deck) => undefined);
    const onCloseRefresh = vi.fn();
    const { unmount } = render(
      <ArchidektImportModal
        user={TEST_USER}
        existingDecks={[existingLinkedDeck]}
        onClose={onCloseRefresh}
        onImportDeck={onImportRefresh}
      />
    );

    fireEvent.change(screen.getByLabelText(/Archidekt Deck URL or Numeric Deck ID/i), {
      target: { value: 'https://archidekt.com/decks/1001/boros' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Fetch Deck/i }));

    await waitFor(() => {
      expect(screen.getByText(/Linked to existing deck:/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Refresh Existing Deck/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Import as New Copy/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Refresh Existing Deck/i }));
    await waitFor(() => {
      expect(onImportRefresh).toHaveBeenCalledTimes(1);
    });
    const refreshedDeck = onImportRefresh.mock.calls[0][0];
    expect(refreshedDeck.id).toBe('deck-keep-id');
    expect(refreshedDeck.visibility).toBe('public');
    expect(refreshedDeck.name).toBe('Boros Angels Updated');
    expect(onCloseRefresh).toHaveBeenCalledTimes(1);
    unmount();

    // 2. Import as New Copy path creates a brand-new ID
    const onImportCopy = vi.fn(async (_deck: Deck) => undefined);
    render(
      <ArchidektImportModal
        user={TEST_USER}
        existingDecks={[existingLinkedDeck]}
        onClose={vi.fn()}
        onImportDeck={onImportCopy}
      />
    );

    fireEvent.change(screen.getByLabelText(/Archidekt Deck URL or Numeric Deck ID/i), {
      target: { value: '1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Fetch Deck/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Import as New Copy/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /Import as New Copy/i }));

    await waitFor(() => {
      expect(onImportCopy).toHaveBeenCalledTimes(1);
    });
    const copiedDeck = onImportCopy.mock.calls[0][0];
    expect(copiedDeck.id).not.toBe('deck-keep-id');
    expect(copiedDeck.visibility).toBe('private');
  });

  it('continues batch profile import when one deck fails and surfaces per-deck error + summary', async () => {
    vi.spyOn(archidektService, 'fetchArchidektProfileDecks').mockResolvedValueOnce({
      username: 'fdtomlin',
      totalCount: 2,
      decks: [
        {
          id: '4001',
          name: 'Private Deck',
          sourceUrl: 'https://archidekt.com/decks/4001',
          size: 100,
          deckFormat: 3,
          isCommander: true,
          colorIdentity: ['B'],
          ownerUsername: 'fdtomlin',
        },
        {
          id: '4002',
          name: 'Public Deck',
          sourceUrl: 'https://archidekt.com/decks/4002',
          size: 100,
          deckFormat: 3,
          isCommander: true,
          colorIdentity: ['G'],
          ownerUsername: 'fdtomlin',
        },
      ],
    });

    vi.spyOn(archidektService, 'importFromArchidektUrl').mockImplementation(async (url) => {
      if (url.includes('4001')) {
        throw new Error('Deck is private');
      }
      return makeImportResult({
        name: 'Public Deck',
        sourceUrl: 'https://archidekt.com/decks/4002',
      });
    });

    const onImportDeck = vi.fn(async (_deck: Deck) => undefined);
    render(
      <ArchidektImportModal
        user={TEST_USER}
        existingDecks={[]}
        onClose={vi.fn()}
        onImportDeck={onImportDeck}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Archidekt Profile/i }));
    fireEvent.change(screen.getByLabelText(/Archidekt Profile URL or Username/i), {
      target: { value: 'fdtomlin' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Find Decks/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Import Selected \(2\)/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Import Selected \(2\)/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/Imported 1 new · Updated 0 existing · 1 failed/i)
      ).toBeInTheDocument();
    });

    expect(screen.getByText(/Failed: Deck is private/i)).toBeInTheDocument();
    expect(onImportDeck).toHaveBeenCalledTimes(1);
    expect(onImportDeck.mock.calls[0][0].name).toBe('Public Deck');
  });

  it('discards out-of-order stale profile fetch responses when a newer search completes first', async () => {
    let resolveFirst!: (val: {
      username: string;
      totalCount: number;
      decks: Array<{
        id: string;
        name: string;
        sourceUrl: string;
        size: number;
        deckFormat: number;
        isCommander: boolean;
        colorIdentity: Array<'W' | 'U' | 'B' | 'R' | 'G'>;
        ownerUsername: string;
      }>;
    }) => void;
    let resolveSecond!: typeof resolveFirst;

    const fetchSpy = vi
      .spyOn(archidektService, 'fetchArchidektProfileDecks')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      );

    render(
      <ArchidektImportModal
        user={TEST_USER}
        existingDecks={[]}
        onClose={vi.fn()}
        onImportDeck={vi.fn(async (_deck: Deck) => undefined)}
      />
    );

    fireEvent.click(screen.getByRole('tab', { name: /Archidekt Profile/i }));
    const input = screen.getByLabelText(/Archidekt Profile URL or Username/i);

    // Trigger first slow request
    fireEvent.change(input, { target: { value: 'slow_user' } });
    fireEvent.click(screen.getByRole('button', { name: /Find Decks/i }));

    // Tabs must be disabled while profile fetch is in flight
    expect(screen.getByRole('tab', { name: /Deck URL \/ ID/i })).toBeDisabled();

    // Immediately trigger second request before first resolves
    fireEvent.change(input, { target: { value: 'fast_user' } });
    fireEvent.click(screen.getByRole('button', { name: /Find Decks/i }));
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Resolve second request first
    resolveSecond({
      username: 'fast_user',
      totalCount: 1,
      decks: [
        {
          id: '7001',
          name: 'Fast User Commander',
          sourceUrl: 'https://archidekt.com/decks/7001',
          size: 100,
          deckFormat: 3,
          isCommander: true,
          colorIdentity: ['U'],
          ownerUsername: 'fast_user',
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByText(/Fast User Commander/i)).toBeInTheDocument();
    });

    // Now resolve stale first request -> must NOT overwrite fast_user's result!
    resolveFirst({
      username: 'slow_user',
      totalCount: 1,
      decks: [
        {
          id: '6001',
          name: 'Stale Slow Deck',
          sourceUrl: 'https://archidekt.com/decks/6001',
          size: 100,
          deckFormat: 3,
          isCommander: true,
          colorIdentity: ['R'],
          ownerUsername: 'slow_user',
        },
      ],
    });

    await waitFor(() => {
      expect(screen.getByText(/Fast User Commander/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Stale Slow Deck/i)).not.toBeInTheDocument();
  });
});

describe('DeckbuilderView — One-Click Archidekt Refresh & Link Management', () => {
  it('refreshes a linked own deck from Archidekt, preserves ID & visibility, updates categories, and displays exact card diff summary', async () => {
    const linkedDeck = makeDeck();
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    vi.spyOn(archidektService, 'importFromArchidektUrl').mockResolvedValueOnce(makeImportResult());

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[linkedDeck]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    expect(screen.getByRole('link', { name: /Archidekt #1001/i })).toHaveAttribute(
      'href',
      'https://archidekt.com/decks/1001'
    );

    fireEvent.click(screen.getByRole('button', { name: /Refresh from Archidekt/i }));

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });

    const saved = onSaveDeck.mock.calls[0][0];
    expect(saved.id).toBe(linkedDeck.id);
    expect(saved.visibility).toBe('public');
    expect(saved.description).toBe('Pod favorite');
    expect(saved.name).toBe('Boros Angels Updated');
    expect(saved.customCategories).toEqual(['Commander', 'Mana Rocks', 'Removal']);

    expect(
      screen.getByText(/Refreshed from Archidekt \(\+2 added, -0 removed, 4 cards\)/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Mana Rocks' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Removal' })).toBeInTheDocument();
  });

  it('prompts inline confirmation when refreshing a dirty deck, keeps edits on Cancel, and overwrites on Confirm Refresh', async () => {
    const linkedDeck = makeDeck();
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    const importSpy = vi
      .spyOn(archidektService, 'importFromArchidektUrl')
      .mockResolvedValue(makeImportResult());

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[linkedDeck]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    // Make a local unsaved edit
    const nameInput = screen.getByLabelText('Deck name');
    fireEvent.change(nameInput, { target: { value: 'Unsaved Local Title' } });
    expect(screen.getByText(/Unsaved changes/i)).toBeInTheDocument();

    // Clicking Refresh shows inline confirmation instead of immediately fetching
    fireEvent.click(screen.getByRole('button', { name: /Refresh from Archidekt/i }));
    const confirmBox = screen.getByRole('alertdialog', { name: /Confirm Archidekt refresh/i });
    expect(confirmBox).toHaveTextContent(/You have unsaved edits/i);
    expect(importSpy).not.toHaveBeenCalled();

    // Cancel keeps local edits untouched
    fireEvent.click(within(confirmBox).getByRole('button', { name: /^Cancel$/i }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Unsaved Local Title')).toBeInTheDocument();
    expect(onSaveDeck).not.toHaveBeenCalled();

    // Trigger again and Confirm Refresh -> overwrites cleanly
    fireEvent.click(screen.getByRole('button', { name: /Refresh from Archidekt/i }));
    const confirmBox2 = screen.getByRole('alertdialog', { name: /Confirm Archidekt refresh/i });
    fireEvent.click(within(confirmBox2).getByRole('button', { name: /Confirm Refresh/i }));

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByDisplayValue('Boros Angels Updated')).toBeInTheDocument();
    expect(screen.queryByText(/Unsaved changes/i)).not.toBeInTheDocument();
  });

  it('allows linking an unlinked own deck with an Archidekt URL and immediately refreshing it', async () => {
    const unlinkedDeck = makeDeck({
      id: 'deck-unlinked',
      sourceUrl: undefined,
      name: 'Manual Brew',
    });
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    vi.spyOn(archidektService, 'importFromArchidektUrl').mockResolvedValueOnce(
      makeImportResult({
        name: 'Linked From Archidekt',
        sourceUrl: 'https://archidekt.com/decks/998877',
      })
    );

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[unlinkedDeck]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    expect(screen.queryByRole('button', { name: /Refresh from Archidekt/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Link Archidekt URL/i }));

    const urlInput = screen.getByLabelText(/Archidekt deck URL or ID/i);
    fireEvent.change(urlInput, {
      target: { value: 'https://archidekt.com/decks/998877/manual-brew' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Link & Refresh/i }));

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });

    const saved = onSaveDeck.mock.calls[0][0];
    expect(saved.id).toBe('deck-unlinked');
    expect(saved.sourceUrl).toBe('https://archidekt.com/decks/998877');
    expect(saved.name).toBe('Linked From Archidekt');
    expect(screen.getByRole('button', { name: /Refresh from Archidekt/i })).toBeInTheDocument();
  });

  it('hides refresh and link editing controls on read-only Pod Shared decks', () => {
    const ownDeck = makeDeck({ id: 'own-deck' });
    const sharedDeck = makeDeck({
      id: 'friend-shared-deck',
      name: "Alex's Linked Deck",
      ownerUid: 'local-alex',
      ownerName: 'Alex',
      visibility: 'public',
      sourceUrl: 'https://archidekt.com/decks/5555',
    });

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[ownDeck]}
        sharedDecks={[sharedDeck]}
        onSaveDeck={vi.fn(async (d) => d)}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    // Switch to friend's shared deck
    fireEvent.click(screen.getByText("Alex's Linked Deck"));

    expect(screen.getByText(/Public Pod Deck \(Read-Only\)/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Refresh from Archidekt/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit Link/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Link Archidekt URL/i })).not.toBeInTheDocument();
  });

  it('surfaces inline dismissible error banner when Archidekt refresh fails without corrupting current deck', async () => {
    const linkedDeck = makeDeck();
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    vi.spyOn(archidektService, 'importFromArchidektUrl').mockRejectedValueOnce(
      new Error('Archidekt returned HTTP 404 for deck #1001')
    );

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[linkedDeck]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Refresh from Archidekt/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Archidekt returned HTTP 404 for deck #1001/i
      );
    });
    expect(onSaveDeck).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Boros Angels')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Dismiss Archidekt error/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('requires inline dirty-edit confirmation for Link & Refresh on an unlinked dirty deck', async () => {
    const unlinkedDeck = makeDeck({
      id: 'deck-unlinked-dirty',
      sourceUrl: undefined,
      name: 'Manual Brew',
    });
    const onSaveDeck = vi.fn(async (d: Deck) => d);
    const importSpy = vi
      .spyOn(archidektService, 'importFromArchidektUrl')
      .mockResolvedValueOnce(
        makeImportResult({
          name: 'Remote Archidekt Deck',
          sourceUrl: 'https://archidekt.com/decks/444555',
        })
      );

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[unlinkedDeck]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    // Make unsaved local edit
    fireEvent.change(screen.getByLabelText('Deck name'), {
      target: { value: 'Unsaved Manual Edit' },
    });
    expect(screen.getByText(/Unsaved changes/i)).toBeInTheDocument();

    // Open link editor -> Save Link Only disabled while input is empty and deck is unlinked
    fireEvent.click(screen.getByRole('button', { name: /Link Archidekt URL/i }));
    expect(screen.getByRole('button', { name: /Save Link Only/i })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Archidekt deck URL or ID/i), {
      target: { value: 'https://archidekt.com/decks/444555' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Link & Refresh/i }));

    // Must ask confirmation before overwriting unsaved local edits
    const confirmBox = screen.getByRole('alertdialog', { name: /Confirm Archidekt refresh/i });
    expect(importSpy).not.toHaveBeenCalled();

    fireEvent.click(within(confirmBox).getByRole('button', { name: /Confirm Refresh/i }));

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });
    expect(onSaveDeck.mock.calls[0][0].sourceUrl).toBe('https://archidekt.com/decks/444555');
    expect(screen.getByDisplayValue('Remote Archidekt Deck')).toBeInTheDocument();
  });

  it('does not clobber Deck B or disable Deck B controls when switching decks mid-refresh, and disables Delete Deck while refreshing', async () => {
    const deckA = makeDeck({
      id: 'deck-a',
      name: 'Deck A',
      sourceUrl: 'https://archidekt.com/decks/1001',
    });
    const deckB = makeDeck({
      id: 'deck-b',
      name: 'Deck B',
      sourceUrl: 'https://archidekt.com/decks/2002',
    });

    let resolveDeckA!: (res: DeckImportResult) => void;
    vi.spyOn(archidektService, 'importFromArchidektUrl').mockImplementationOnce(
      () =>
        new Promise<DeckImportResult>((resolve) => {
          resolveDeckA = resolve;
        })
    );
    const onSaveDeck = vi.fn(async (d: Deck) => d);

    render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[deckA, deckB]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    // Start refreshing Deck A -> Delete Deck must be disabled while Deck A is refreshing
    fireEvent.click(screen.getByRole('button', { name: /Refresh from Archidekt/i }));
    expect(screen.getByRole('button', { name: /Delete Deck/i })).toBeDisabled();

    // Switch to Deck B while Deck A's refresh is still in flight
    fireEvent.click(screen.getByText('Deck B'));
    expect(screen.getByDisplayValue('Deck B')).toBeInTheDocument();
    // Deck B's Refresh & Delete buttons remain enabled!
    expect(screen.getByRole('button', { name: /Refresh from Archidekt/i })).not.toBeDisabled();
    expect(screen.getByRole('button', { name: /Delete Deck/i })).not.toBeDisabled();

    // Now Deck A's refresh resolves -> must save Deck A without overwriting Deck B's UI state!
    resolveDeckA(
      makeImportResult({
        name: 'Deck A Refreshed Late',
        sourceUrl: 'https://archidekt.com/decks/1001',
      })
    );

    await waitFor(() => {
      expect(onSaveDeck).toHaveBeenCalledTimes(1);
    });
    expect(onSaveDeck.mock.calls[0][0].id).toBe('deck-a');
    expect(screen.getByDisplayValue('Deck B')).toBeInTheDocument();
    expect(screen.queryByText(/Refreshed from Archidekt/i)).not.toBeInTheDocument();
  });

  it('aborts saving and never resurrects a deck if it is deleted while a refresh is in flight', async () => {
    const deckA = makeDeck({
      id: 'deck-a-del',
      name: 'Deck A To Delete',
      sourceUrl: 'https://archidekt.com/decks/1001',
    });
    const deckB = makeDeck({
      id: 'deck-b-stay',
      name: 'Deck B Stays',
      sourceUrl: 'https://archidekt.com/decks/2002',
    });

    let resolveRefresh!: (res: DeckImportResult) => void;
    vi.spyOn(archidektService, 'importFromArchidektUrl').mockImplementationOnce(
      () =>
        new Promise<DeckImportResult>((resolve) => {
          resolveRefresh = resolve;
        })
    );
    const onSaveDeck = vi.fn(async (d: Deck) => d);

    const { rerender } = render(
      <DeckbuilderView
        user={TEST_USER}
        decks={[deckA, deckB]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Refresh from Archidekt/i }));

    // Deck A is removed while its Archidekt refresh is still pending
    rerender(
      <DeckbuilderView
        user={TEST_USER}
        decks={[deckB]}
        onSaveDeck={onSaveDeck}
        onDeleteDeck={vi.fn(async () => undefined)}
        onQuickSoloGoldfish={vi.fn(async () => undefined)}
        onQuickBotPod={vi.fn(async () => undefined)}
      />
    );

    expect(screen.getByDisplayValue('Deck B Stays')).toBeInTheDocument();

    // Resolve Deck A's stale refresh -> must NOT call onSaveDeck to resurrect Deck A!
    await act(async () => {
      resolveRefresh(makeImportResult({ name: 'Resurrected Deck A' }));
      await Promise.resolve();
    });

    expect(onSaveDeck).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Deck B Stays')).toBeInTheDocument();
  });
});
