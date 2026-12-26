import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_CARDS_BY_NAME, SAMPLE_DECKS } from '@/data';
import { validateDeck } from '@/engine';
import {
  archidektService,
  buildDeckFromImportResult,
  extractArchidektDeckFromHtml,
  extractArchidektUsername,
  fetchArchidektProfileDecks,
  formatRefreshSummary,
  mergeRefreshedDeck,
} from '@/services/archidektService';
import { authService } from '@/services/authService';
import { deckService, getDeckVisibility } from '@/services/deckService';
import { localStore } from '@/services/localStore';
import { clearScryfallCaches, mapScryfallCard, scryfallService } from '@/services/scryfallService';

describe('Sample Data Catalog & Commander Deck Legality', () => {
  it('provides a rich catalog of 120+ Scryfall-compatible Commander cards with image URIs', () => {
    const cards = Object.values(SAMPLE_CARDS_BY_NAME);
    expect(cards.length).toBeGreaterThanOrEqual(120);

    for (const card of cards) {
      expect(card.id).toBeTruthy();
      expect(card.oracleId).toBeTruthy();
      expect(card.name).toBeTruthy();
      expect(card.typeLine).toBeTruthy();
      expect(card.imageUris?.normal).toContain('https://api.scryfall.com/cards/named');
      expect(card.imageUris?.artCrop).toContain('version=art_crop');
      expect(card.legalities.commander).toBe('legal');
    }
  });

  it('ships 4 complete, 100-card Commander-legal starter decks with zero validation errors', () => {
    expect(SAMPLE_DECKS).toHaveLength(4);

    const expectedCommanders = [
      'Aurelia, the Warleader',
      'Aesi, Tyrant of Gyre Strait',
      'Meren of Clan Nel Toth',
      'Niv-Mizzet, Parun',
    ];

    for (const [idx, deck] of SAMPLE_DECKS.entries()) {
      expect(deck.commanders).toHaveLength(1);
      expect(deck.commanders[0].cardName).toBe(expectedCommanders[idx]);
      expect(deck.customCategories).toEqual(
        expect.arrayContaining(['Commander', 'Ramp', 'Card Draw', 'Removal', 'Lands'])
      );

      const validation = validateDeck(deck);
      expect(validation.warnings, `Deck "${deck.name}" warnings: ${JSON.stringify(validation.warnings)}`).toEqual([]);
      expect(validation.isLegal).toBe(true);
      expect(validation.totalCards).toBe(100);
      expect(validation.commanderCount).toBe(1);
    }
  });
});

describe('Archidekt Text & URL Deck Importer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses Archidekt text exports preserving commander tags, multi-categories, and skipping Maybeboard', async () => {
    const exportText = `
1x Aurelia, the Warleader (gtc) 143 *F* [Commander{top}] ^Have,#37d67a^
1x Sol Ring (cmm) 410 [Ramp,Artifacts]
1x Arcane Signet (lcc) 299 [Ramp]
1x Swords to Plowshares (cmm) 61 [Removal]
2x Plains (mom) 277 [Lands]
1x Wrath of God (2xm) 39 [Board Wipes]
1x Lightning Bolt (2x2) 117 [Maybeboard]
1x Path to Exile [Sideboard]
`;

    const result = await archidektService.importFromArchidektText(
      exportText,
      'Aurelia Test\u0000 Brew'
    );

    expect(result.name).toBe('Aurelia Test Brew');
    expect(result.commanders).toHaveLength(1);
    expect(result.commanders[0].cardName).toBe('Aurelia, the Warleader');
    expect(result.commanders[0].card?.name).toBe('Aurelia, the Warleader');
    expect(result.commanders[0].isCommander).toBe(true);

    const cardNames = result.cards.map((c) => c.cardName);
    expect(cardNames).toContain('Sol Ring');
    expect(cardNames).toContain('Arcane Signet');
    expect(cardNames).toContain('Swords to Plowshares');
    expect(cardNames).toContain('Plains');
    expect(cardNames).toContain('Wrath of God');
    expect(cardNames).not.toContain('Lightning Bolt');
    expect(cardNames).not.toContain('Path to Exile');

    const solRing = result.cards.find((c) => c.cardName === 'Sol Ring')!;
    expect(solRing.categories).toEqual(['Ramp', 'Artifacts']);
    expect(solRing.card?.manaCost).toBe('{1}');

    const plains = result.cards.find((c) => c.cardName === 'Plains')!;
    expect(plains.quantity).toBe(2);

    expect(result.customCategories).toEqual(
      expect.arrayContaining(['Commander', 'Ramp', 'Artifacts', 'Removal', 'Lands', 'Board Wipes'])
    );
    expect(result.unresolvedCards).toEqual([]);
    expect(result.warnings.some((w) => /Maybeboard|Sideboard/i.test(w))).toBe(true);
  });

  it('parses plain MTGO / Moxfield format with COMMANDER section headers', async () => {
    const plainText = `
COMMANDER:
1 Meren of Clan Nel Toth

Ramp:
1 Sol Ring
1 Cultivate
1 Sakura-Tribe Elder

Lands:
5 Forest
5 Swamp
`;

    const result = await archidektService.importFromArchidektText(plainText);
    expect(result.commanders).toHaveLength(1);
    expect(result.commanders[0].cardName).toBe('Meren of Clan Nel Toth');
    expect(result.cards.reduce((s, c) => s + c.quantity, 0)).toBe(13);
    expect(result.cards.find((c) => c.cardName === 'Cultivate')?.categories).toContain('Ramp');
    expect(result.cards.find((c) => c.cardName === 'Forest')?.quantity).toBe(5);
  });

  it('round-trips a full 100-card Commander deck through exportDeckToArchidektText and importFromArchidektText', async () => {
    const sourceDeck = SAMPLE_DECKS[0];
    const exported = archidektService.exportDeckToArchidektText(sourceDeck);
    expect(exported).toContain('1x Aurelia, the Warleader [Commander{top}]');
    expect(exported).toContain('1x Sol Ring [Ramp]');

    const reimported = await archidektService.importFromArchidektText(exported, sourceDeck.name);
    expect(reimported.commanders).toHaveLength(1);
    expect(reimported.commanders[0].cardName).toBe('Aurelia, the Warleader');

    const totalCards =
      reimported.commanders.reduce((s, c) => s + c.quantity, 0) +
      reimported.cards.reduce((s, c) => s + c.quantity, 0);
    expect(totalCards).toBe(100);
    expect(reimported.unresolvedCards).toEqual([]);
    expect(reimported.customCategories).toEqual(
      expect.arrayContaining(['Commander', 'Ramp', 'Card Draw', 'Removal', 'Board Wipes', 'Lands'])
    );
  });

  it('imports a deck via Archidekt URL through the guarded proxy and surfaces helpful errors on network failure', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 555123,
          name: 'Simic Value Engine',
          categories: [
            { name: 'Commander', includedInDeck: true },
            { name: 'Ramp', includedInDeck: true },
            { name: 'Maybeboard', includedInDeck: false },
          ],
          cards: [
            {
              quantity: 1,
              categories: ['Commander'],
              card: { oracleCard: { name: 'Aesi, Tyrant of Gyre Strait' } },
            },
            {
              quantity: 1,
              categories: ['Ramp'],
              card: { oracleCard: { name: 'Cultivate' } },
            },
            {
              quantity: 1,
              categories: ['Maybeboard'],
              card: { oracleCard: { name: 'Counterspell' } },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const imported = await archidektService.importFromArchidektUrl(
      'https://archidekt.com/decks/555123/simic-value'
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/archidekt/decks/555123/',
      expect.objectContaining({ method: 'GET' })
    );
    expect(imported.name).toBe('Simic Value Engine');
    expect(imported.sourceUrl).toBe('https://archidekt.com/decks/555123');
    expect(imported.commanders[0].cardName).toBe('Aesi, Tyrant of Gyre Strait');
    expect(imported.cards.map((c) => c.cardName)).toEqual(['Cultivate']);

    // Network/CORS failure across both proxy and relay gives actionable fallback message
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(archidektService.importFromArchidektUrl('555123')).rejects.toThrow(
      /Export Deck.*Text/i
    );

    // Invalid/SSRF host is rejected before any fetch call
    const beforeCalls = fetchMock.mock.calls.length;
    await expect(
      archidektService.importFromArchidektUrl('https://evil.com/decks/555123')
    ).rejects.toThrow(/Invalid Archidekt URL/i);
    expect(fetchMock.mock.calls.length).toBe(beforeCalls);
  });

  it('recovers from static hosting SPA HTML fallback via relay, keeps "Tokens" category cards, and recreates exact Archidekt page categories', async () => {
    const archidektDeckJson = {
      id: 28445376,
      name: 'Chatterfang: Squirrel Stampede',
      categories: [
        { name: 'Commander', isPremier: true, includedInDeck: true },
        { name: 'Tokens', isPremier: false, includedInDeck: true },
        { name: 'Ramp', isPremier: false, includedInDeck: true },
        { name: 'Land', isPremier: false, includedInDeck: true },
        { name: 'Unused Template Cat', isPremier: false, includedInDeck: true },
        { name: 'Tokens & Extras', isPremier: false, includedInDeck: false },
        { name: 'Maybeboard', isPremier: false, includedInDeck: false },
      ],
      cards: [
        {
          quantity: 1,
          categories: ['Commander'],
          card: {
            edition: { editioncode: 'mh2' },
            collectorNumber: '151',
            oracleCard: {
              name: 'Meren of Clan Nel Toth',
              types: ['Creature'],
              superTypes: ['Legendary'],
              subTypes: ['Human', 'Shaman'],
              manaCost: '{2}{B}{G}',
              cmc: 4,
              colors: ['Black', 'Green'],
              colorIdentity: ['Black', 'Green'],
            },
          },
        },
        {
          quantity: 1,
          categories: ['Tokens'],
          card: {
            oracleCard: {
              name: 'Sol Ring',
              types: ['Artifact'],
              manaCost: '{1}',
              cmc: 1,
              colors: [],
              colorIdentity: [],
            },
          },
        },
        {
          quantity: 1,
          categories: ['Ramp'],
          card: {
            oracleCard: {
              name: 'Cultivate',
              types: ['Sorcery'],
              manaCost: '{2}{G}',
              cmc: 3,
              colors: ['Green'],
              colorIdentity: ['Green'],
            },
          },
        },
        {
          quantity: 2,
          categories: ['Land'],
          card: {
            oracleCard: {
              name: 'Forest',
              types: ['Land'],
              superTypes: ['Basic'],
              subTypes: ['Forest'],
            },
          },
        },
        {
          quantity: 1,
          categories: ['Tokens & Extras'],
          card: { oracleCard: { name: 'Squirrel Token', types: ['Creature'] } },
        },
        {
          quantity: 1,
          categories: ['Maybeboard'],
          card: { oracleCard: { name: 'Counterspell', types: ['Instant'] } },
        },
      ],
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      // Stage 1: Firebase Hosting SPA catch-all returns 200 HTML instead of JSON
      .mockResolvedValueOnce(
        new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        })
      )
      // Stage 2: Relay returns the full Archidekt API JSON inside data.content
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            status: 20000,
            data: {
              httpStatus: 200,
              content: JSON.stringify(archidektDeckJson),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const imported = await archidektService.importFromArchidektUrl(
      'https://archidekt.com/decks/28445376/chatterfang_squirrel_stampede'
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/archidekt/decks/28445376/');
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://r.jina.ai/https://archidekt.com/api/decks/28445376/'
    );

    expect(imported.name).toBe('Chatterfang: Squirrel Stampede');
    expect(imported.commanders).toHaveLength(1);
    expect(imported.cards.map((c) => c.cardName)).toEqual(['Sol Ring', 'Cultivate', 'Forest']);
    // "Tokens" card was kept (NOT deleted!), while "Tokens & Extras" + "Maybeboard" were skipped
    expect(imported.cards.find((c) => c.cardName === 'Sol Ring')?.categories).toEqual(['Tokens']);
    // Exact Archidekt page categories recreated without unused empty template categories
    expect(imported.customCategories).toEqual(['Commander', 'Tokens', 'Ramp', 'Land']);
    expect(imported.customCategories).not.toContain('Unused Template Cat');
    expect(imported.customCategories).not.toContain('Maybeboard');
    expect(imported.customCategories).not.toContain('Tokens & Extras');

    // Relay returning upstream 404 surfaces clear HTTP 404 message
    fetchMock
      .mockResolvedValueOnce(
        new Response('<!doctype html><html></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            data: {
              content: JSON.stringify({ error: 'Deck not found.' }),
              warning: 'Target URL returned error 404: Not Found',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    await expect(archidektService.importFromArchidektUrl('100000')).rejects.toThrow(
      /HTTP 404.*Deck not found/i
    );
  });

  it('extracts deck categories and cards cleanly from Archidekt __NEXT_DATA__ HTML pages', () => {
    const html = `<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
      props: {
        pageProps: {
          redux: {
            deck: {
              id: 28445376,
              name: 'Chatterfang HTML',
              categories: {
                Commander: { name: 'Commander', isPremier: true, includedInDeck: true },
                Tokens: { name: 'Tokens', isPremier: false, includedInDeck: true },
              },
              cardMap: {
                c1: {
                  name: 'Doubling Season',
                  qty: 1,
                  categories: ['Tokens'],
                  setCode: 'cmm',
                  collectorNumber: '283',
                  types: ['Enchantment'],
                },
              },
            },
          },
        },
      },
    })}</script></body></html>`;

    const extracted = extractArchidektDeckFromHtml(html);
    expect(extracted).not.toBeNull();
    expect(extracted?.name).toBe('Chatterfang HTML');
    expect(extracted?.categories?.map((c) => c.name)).toEqual(['Commander', 'Tokens']);
    expect(extracted?.cards?.[0]?.card?.oracleCard?.name).toBe('Doubling Season');
    expect(extracted?.cards?.[0]?.categories).toEqual(['Tokens']);
  });

  it('fetches paginated Archidekt profile decks, deduplicates IDs, derives Commander flag & WUBRG colors, and blocks invalid usernames before fetch', async () => {
    expect(extractArchidektUsername('https://archidekt.com/u/fdtomlin')).toBe('fdtomlin');
    expect(extractArchidektUsername('my_user-1')).toBe('my_user-1');

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            count: 3,
            next: 'https://archidekt.com/api/decks/v3/?ownerUsername=fdtomlin&pageSize=50&page=2',
            previous: null,
            results: [
              {
                id: 111001,
                name: 'Trostani Tokens',
                size: 100,
                deckFormat: 3,
                colors: { G: 30, W: 25, U: 0, B: 0, R: 0 },
                featured: 'https://cards.scryfall.io/art_crop/front/trostani.jpg',
                updatedAt: '2026-02-01T12:00:00.000Z',
                owner: { username: 'fdtomlin' },
              },
              {
                id: 111002,
                name: 'Pauper Burn',
                size: 60,
                deckFormat: 6,
                colors: { R: 40 },
                featured: 'javascript:alert(1)',
                owner: { username: 'fdtomlin' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            count: 3,
            next: null,
            previous: 'page=1',
            results: [
              // Duplicate ID from page 1 should be deduplicated
              {
                id: 111001,
                name: 'Trostani Tokens Duplicate',
                size: 100,
                deckFormat: 3,
                colors: { G: 30, W: 25 },
                owner: { username: 'fdtomlin' },
              },
              {
                id: 111003,
                name: 'Sultai Graveyard',
                size: 100,
                deckFormat: 3,
                colors: { G: 20, B: 22, U: 18 },
                owner: { username: 'fdtomlin' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const profile = await fetchArchidektProfileDecks('https://archidekt.com/u/fdtomlin/');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(
      '/api/archidekt/decks/v3/?ownerUsername=fdtomlin&pageSize=50&page=1'
    );
    expect(fetchMock.mock.calls[1][0]).toBe(
      '/api/archidekt/decks/v3/?ownerUsername=fdtomlin&pageSize=50&page=2'
    );

    expect(profile.username).toBe('fdtomlin');
    expect(profile.totalCount).toBe(3);
    expect(profile.truncated).toBeUndefined();
    expect(profile.decks).toHaveLength(3);

    expect(profile.decks[0]).toMatchObject({
      id: '111001',
      name: 'Trostani Tokens',
      sourceUrl: 'https://archidekt.com/decks/111001',
      size: 100,
      deckFormat: 3,
      isCommander: true,
      colorIdentity: ['W', 'G'],
      featuredImageUrl: 'https://cards.scryfall.io/art_crop/front/trostani.jpg',
      ownerUsername: 'fdtomlin',
    });
    expect(profile.decks[1]).toMatchObject({
      id: '111002',
      isCommander: false,
      colorIdentity: ['R'],
      featuredImageUrl: undefined, // sanitized javascript: URL stripped
    });
    expect(profile.decks[2].colorIdentity).toEqual(['U', 'B', 'G']);

    // Invalid username/SSRF host rejected BEFORE any fetch
    const callsBeforeInvalid = fetchMock.mock.calls.length;
    await expect(
      fetchArchidektProfileDecks('https://evil.com/u/fdtomlin')
    ).rejects.toThrow(/Invalid Archidekt profile/i);
    expect(fetchMock.mock.calls.length).toBe(callsBeforeInvalid);
  });

  it('recovers profile fetches via Stage 2 r.jina.ai relay on SPA HTML fallback and handles empty profiles & upstream errors', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      // Stage 1: SPA HTML fallback
      .mockResolvedValueOnce(
        new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })
      )
      // Stage 2: r.jina.ai JSON envelope
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            data: {
              httpStatus: 200,
              content: JSON.stringify({
                count: 1,
                next: null,
                results: [
                  {
                    id: 222001,
                    name: 'Boros Angels',
                    size: 100,
                    deckFormat: 3,
                    colors: { W: 30, R: 28 },
                    owner: { username: 'bkholler' },
                  },
                ],
              }),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const relayed = await fetchArchidektProfileDecks('bkholler');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://r.jina.ai/https://archidekt.com/api/decks/v3/?ownerUsername=bkholler&pageSize=50&page=1'
    );
    expect(relayed.decks).toHaveLength(1);
    expect(relayed.decks[0].name).toBe('Boros Angels');
    expect(relayed.decks[0].colorIdentity).toEqual(['W', 'R']);

    // Empty profile returns cleanly with 0 decks
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ count: 0, next: null, results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const empty = await fetchArchidektProfileDecks('emptyuser');
    expect(empty.decks).toEqual([]);
    expect(empty.totalCount).toBe(0);

    // Authoritative Stage 1 upstream error throws immediately without hitting Stage 2 relay
    const beforeErrCalls = fetchMock.mock.calls.length;
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'User not found.' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(fetchArchidektProfileDecks('missinguser')).rejects.toThrow(
      /HTTP 404.*User not found/i
    );
    expect(fetchMock.mock.calls.length).toBe(beforeErrCalls + 1);

    // Caps pagination at 10 pages and flags truncated: true when `next` remains set
    fetchMock.mockReset();
    let pageCounter = 0;
    fetchMock.mockImplementation(async () => {
      pageCounter += 1;
      return new Response(
        JSON.stringify({
          count: 600,
          next: `https://archidekt.com/api/decks/v3/?ownerUsername=biguser&pageSize=50&page=${pageCounter + 1}`,
          results: [
            {
              id: 900000 + pageCounter,
              name: `Deck ${pageCounter}`,
              size: 100,
              deckFormat: 3,
              colors: { G: 10 },
              owner: { username: 'biguser' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    const capped = await fetchArchidektProfileDecks('biguser');
    expect(fetchMock).toHaveBeenCalledTimes(10);
    expect(capped.decks).toHaveLength(10);
    expect(capped.totalCount).toBe(600);
    expect(capped.truncated).toBe(true);
  });

  it('merges refreshed Archidekt imports preserving identity/visibility/notes and computes exact card diff counts', () => {
    const existing = {
      ...SAMPLE_DECKS[0],
      id: 'deck-existing-aurelia',
      ownerUid: 'uid-ben',
      ownerName: 'Ben',
      visibility: 'public' as const,
      description: 'My favorite Boros pod deck',
      sourceUrl: 'https://archidekt.com/decks/777001',
      createdAt: '2025-05-01T00:00:00.000Z',
      commanders: [
        {
          cardName: 'Aurelia, the Warleader',
          scryfallId: SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'].id,
          quantity: 1,
          categories: ['Commander'],
          isCommander: true,
          card: SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'],
        },
      ],
      cards: [
        {
          cardName: 'Sol Ring',
          quantity: 1,
          categories: ['Ramp'],
          card: SAMPLE_CARDS_BY_NAME['Sol Ring'],
        },
        {
          cardName: 'Plains',
          quantity: 2,
          categories: ['Lands'],
          card: SAMPLE_CARDS_BY_NAME['Plains'],
        },
        {
          cardName: 'Wrath of God',
          quantity: 1,
          categories: ['Board Wipes'],
          card: SAMPLE_CARDS_BY_NAME['Wrath of God'],
        },
      ],
      customCategories: ['Commander', 'Ramp', 'Lands', 'Board Wipes'],
    };

    const refreshedImport = {
      name: 'Boros Angels v2',
      sourceUrl: 'https://archidekt.com/decks/777001',
      commanders: [
        {
          cardName: 'Aurelia, the Warleader',
          scryfallId: SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'].id,
          quantity: 1,
          categories: ['Commander'],
          isCommander: true,
          card: SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'],
        },
      ],
      cards: [
        {
          cardName: 'Sol Ring',
          quantity: 1,
          categories: ['Mana Rocks'],
          card: SAMPLE_CARDS_BY_NAME['Sol Ring'],
        },
        {
          cardName: 'Arcane Signet',
          quantity: 1,
          categories: ['Mana Rocks'],
          card: SAMPLE_CARDS_BY_NAME['Arcane Signet'],
        },
        {
          cardName: 'Swords to Plowshares',
          quantity: 1,
          categories: ['Interaction'],
          card: SAMPLE_CARDS_BY_NAME['Swords to Plowshares'],
        },
        {
          cardName: 'Plains',
          quantity: 3,
          categories: ['Land'],
          card: SAMPLE_CARDS_BY_NAME['Plains'],
        },
      ],
      customCategories: ['Commander', 'Mana Rocks', 'Interaction', 'Land'],
      unresolvedCards: [],
      warnings: [],
    };

    const merged = mergeRefreshedDeck(existing, refreshedImport, {
      now: '2026-04-01T10:00:00.000Z',
    });

    // Preserved identity, ownership, visibility, description, createdAt
    expect(merged.deck.id).toBe('deck-existing-aurelia');
    expect(merged.deck.ownerUid).toBe('uid-ben');
    expect(merged.deck.ownerName).toBe('Ben');
    expect(merged.deck.visibility).toBe('public');
    expect(merged.deck.description).toBe('My favorite Boros pod deck');
    expect(merged.deck.createdAt).toBe('2025-05-01T00:00:00.000Z');
    expect(merged.deck.updatedAt).toBe('2026-04-01T10:00:00.000Z');

    // Updated name, categories, cards, color identity, cover art
    expect(merged.deck.name).toBe('Boros Angels v2');
    expect(merged.deck.customCategories).toEqual(['Commander', 'Mana Rocks', 'Interaction', 'Land']);
    expect(merged.deck.colorIdentity).toEqual(['W', 'R']);
    expect(merged.deck.coverImageUrl).toBeTruthy();

    // Diff counts: +1 Arcane Signet, +1 Swords to Plowshares, +1 Plains => +3 added; -1 Wrath of God => -1 removed
    expect(merged.addedCards).toBe(3);
    expect(merged.removedCards).toBe(1);
    expect(merged.changedCards).toBe(4);
    expect(formatRefreshSummary(merged)).toBe(
      'Refreshed from Archidekt (+3 added, -1 removed, 7 cards)'
    );

    // Identical re-pull reports 0 diff and "already up to date"
    const noChange = mergeRefreshedDeck(merged.deck, refreshedImport);
    expect(noChange.addedCards).toBe(0);
    expect(noChange.removedCards).toBe(0);
    expect(formatRefreshSummary(noChange)).toBe(
      'Refreshed from Archidekt — already up to date (7 cards)'
    );

    // buildDeckFromImportResult creates a clean new deck
    const fresh = buildDeckFromImportResult({
      imported: refreshedImport,
      ownerUid: 'uid-ben',
      ownerName: 'Ben',
      visibility: 'private',
    });
    expect(fresh.id).not.toBe(existing.id);
    expect(fresh.visibility).toBe('private');
    expect(fresh.name).toBe('Boros Angels v2');
    expect(fresh.colorIdentity).toEqual(['W', 'R']);
  });

  it('handles live Archidekt count:-1 unknown user, r.jina.ai 429 & markdown-fenced JSON, HTTPS-only image URLs, colorless commanders, and commander swap/removal refresh edge cases', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    // 1. Live Archidekt HTTP 200 `{ count: -1, results: [], message: "No username ... was found" }` -> 404 error without hitting Stage 2
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          count: -1,
          next: null,
          results: [],
          message: 'No username ghost_user_999 was found',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await expect(fetchArchidektProfileDecks('ghost_user_999')).rejects.toThrow(
      /HTTP 404.*No username ghost_user_999 was found/i
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Stage 2 r.jina.ai rate-limit `httpStatus: 429` without warning string -> surfaces HTTP 429 (never HTTP 200!)
    fetchMock
      .mockResolvedValueOnce(
        new Response('<!doctype html><html></html>', { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            data: {
              httpStatus: 429,
              content: JSON.stringify({ error: 'Too many requests' }),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    await expect(fetchArchidektProfileDecks('rate_limited_user')).rejects.toThrow(
      /HTTP 429.*Too many requests/i
    );

    // 3. Stage 2 r.jina.ai markdown-fenced JSON + customFeatured HTTPS vs cleartext http:/userinfo rejection
    fetchMock
      .mockResolvedValueOnce(
        new Response('<!doctype html><html></html>', { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            data: {
              httpStatus: 200,
              content:
                'Title: Archidekt\n\n```json\n' +
                JSON.stringify({
                  count: 3,
                  next: null,
                  results: [
                    {
                      id: 3001,
                      name: 'HTTPS Custom Featured',
                      size: 100,
                      deckFormat: 3,
                      colors: { U: 10 },
                      customFeatured: 'https://cards.scryfall.io/art_crop/front/custom.jpg',
                    },
                    {
                      id: 3002,
                      name: 'Cleartext HTTP Rejected',
                      size: 100,
                      deckFormat: 3,
                      colors: { R: 10 },
                      featured: 'http://cards.scryfall.io/art_crop/front/insecure.jpg',
                    },
                    {
                      id: 3003,
                      name: 'Credentials Rejected',
                      size: 100,
                      deckFormat: 3,
                      colors: { G: 10 },
                      featured: 'https://user:pass@cards.scryfall.io/art_crop/front/cred.jpg',
                    },
                  ],
                }) +
                '\n```',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    const fenced = await fetchArchidektProfileDecks('fenced_user');
    expect(fenced.decks).toHaveLength(3);
    expect(fenced.decks[0].featuredImageUrl).toBe(
      'https://cards.scryfall.io/art_crop/front/custom.jpg'
    );
    expect(fenced.decks[1].featuredImageUrl).toBeUndefined();
    expect(fenced.decks[2].featuredImageUrl).toBeUndefined();

    // 4. Stage 2 non-JSON failure reports Stage 2 failure detail (NOT stale Stage 1 HTML message)
    fetchMock
      .mockResolvedValueOnce(
        new Response('<!doctype html><html></html>', { status: 200 })
      )
      .mockResolvedValueOnce(
        new Response('Service Unavailable', { status: 503 })
      );
    await expect(fetchArchidektProfileDecks('relay_down')).rejects.toThrow(/HTTP 503/);

    // 5. Merge edge cases: commander <-> mainboard swap reports commanderChanged & NOT "already up to date"
    const baseDeck = {
      ...SAMPLE_DECKS[0],
      id: 'deck-swap-test',
      sourceUrl: 'https://archidekt.com/decks/888001/slug?foo=bar',
      coverImageUrl: 'https://cards.scryfall.io/art_crop/front/old-aurelia.jpg',
      commanders: [
        {
          cardName: 'Aurelia, the Warleader',
          quantity: 1,
          categories: ['Commander'],
          isCommander: true,
          card: SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'],
        },
      ],
      cards: [
        {
          cardName: 'Sol Ring',
          quantity: 1,
          categories: ['Ramp'],
          card: SAMPLE_CARDS_BY_NAME['Sol Ring'],
        },
        {
          cardName: 'Meren of Clan Nel Toth',
          quantity: 1,
          categories: ['Creatures'],
          card: SAMPLE_CARDS_BY_NAME['Meren of Clan Nel Toth'],
        },
      ],
    };

    const swapped = mergeRefreshedDeck(baseDeck, {
      name: 'Swapped Commander',
      sourceUrl: 'https://archidekt.com/decks/888001/new-slug',
      commanders: [
        {
          cardName: 'Meren of Clan Nel Toth',
          quantity: 1,
          categories: ['Commander'],
          isCommander: true,
          card: SAMPLE_CARDS_BY_NAME['Meren of Clan Nel Toth'],
        },
      ],
      cards: [
        {
          cardName: 'Sol Ring',
          quantity: 1,
          categories: ['Ramp'],
          card: SAMPLE_CARDS_BY_NAME['Sol Ring'],
        },
        {
          cardName: 'Aurelia, the Warleader',
          quantity: 1,
          categories: ['Creatures'],
          card: SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'],
        },
      ],
      customCategories: ['Commander', 'Ramp', 'Creatures'],
      unresolvedCards: [],
      warnings: [],
    });
    expect(swapped.addedCards).toBe(0);
    expect(swapped.removedCards).toBe(0);
    expect(swapped.commanderChanged).toBe(true);
    expect(swapped.deck.sourceUrl).toBe('https://archidekt.com/decks/888001');
    expect(formatRefreshSummary(swapped)).toBe(
      'Refreshed from Archidekt — commander updated (3 cards)'
    );
    expect(swapped.deck.coverImageUrl).not.toBe(baseDeck.coverImageUrl);

    // 6. Removing commander clears stale coverImageUrl completely (no old commander art leaked)
    const removedCmd = mergeRefreshedDeck(baseDeck, {
      name: 'Commanderless Draft',
      sourceUrl: 'https://archidekt.com/decks/888001',
      commanders: [],
      cards: [
        {
          cardName: 'Sol Ring',
          quantity: 1,
          categories: ['Ramp'],
          card: SAMPLE_CARDS_BY_NAME['Sol Ring'],
        },
      ],
      customCategories: ['Ramp'],
      unresolvedCards: [],
      warnings: [],
    });
    expect(removedCmd.deck.coverImageUrl).toBeUndefined();
    expect(removedCmd.commanderChanged).toBe(true);

    // 7. Resolved colorless commander keeps colorIdentity: [] even if mainboard contains colored cards
    const colorlessDeck = buildDeckFromImportResult({
      imported: {
        name: 'Colorless Eldrazi',
        sourceUrl: 'https://evil.com/decks/123',
        commanders: [
          {
            cardName: 'Sol Ring',
            quantity: 1,
            categories: ['Commander'],
            isCommander: true,
            card: SAMPLE_CARDS_BY_NAME['Sol Ring'], // colorIdentity: []
          },
        ],
        cards: [
          {
            cardName: 'Plains',
            quantity: 1,
            categories: ['Lands'],
            card: SAMPLE_CARDS_BY_NAME['Plains'], // colorIdentity: ['W']
          },
        ],
        customCategories: ['Commander', 'Lands'],
        unresolvedCards: [],
        warnings: [],
      },
      ownerUid: 'uid-ben',
      ownerName: 'Ben',
    });
    expect(colorlessDeck.colorIdentity).toEqual([]);
    expect(colorlessDeck.sourceUrl).toBeUndefined(); // invalid foreign sourceUrl stripped
  });
});

describe('Deck Service Local Dev Storage & Scryfall Offline Fallback', () => {
  beforeEach(() => {
    localStore.clear();
    clearScryfallCaches();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('seeds all 4 starter Commander decks for a new user and supports save/get/delete', async () => {
    const { user } = await authService.signInLocalDev('ben@pod.local');
    expect(user).toBeDefined();

    const seeded = await deckService.ensureStarterDecksForUser(user!);
    expect(seeded).toHaveLength(4);
    expect(seeded.every((d) => d.ownerUid === user!.uid)).toBe(true);

    // Calling again should not duplicate decks
    const secondCall = await deckService.ensureStarterDecksForUser(user!);
    expect(secondCall).toHaveLength(4);

    // Save update and verify persistence
    const updated = await deckService.saveDeck({
      ...seeded[0],
      name: 'Updated Aurelia List',
    });
    expect((await deckService.getDeck(updated.id))?.name).toBe('Updated Aurelia List');

    // Delete and verify count drops to 3
    await deckService.deleteDeck(updated.id);
    expect(await deckService.getDeck(updated.id)).toBeNull();
    expect(await deckService.listDecks(user!.uid)).toHaveLength(3);
  });

  it('defaults decks to private and toggles public/private visibility cleanly across pod users', async () => {
    const ben = (await authService.signInLocalDev('ben@pod.local')).user!;
    const alex = (await authService.signInLocalDev('alex@pod.local')).user!;

    const benDecks = await deckService.ensureStarterDecksForUser(ben);
    expect(benDecks.every((d) => getDeckVisibility(d) === 'private')).toBe(true);

    // Private decks must NOT appear in another user's public pod decks list
    expect(await deckService.listPublicDecks(alex.uid)).toEqual([]);

    // Flip one of Ben's decks to Public -> immediately visible to Alex as a shared deck
    const madePublic = await deckService.setDeckVisibility(benDecks[0].id, 'public');
    expect(madePublic?.visibility).toBe('public');

    const alexView = await deckService.listAccessibleDecks(alex.uid);
    expect(alexView.sharedDecks).toHaveLength(1);
    expect(alexView.sharedDecks[0].id).toBe(benDecks[0].id);
    expect(alexView.sharedDecks[0].ownerUid).toBe(ben.uid);

    // Flip back to Private -> immediately hidden from Alex, still visible to Ben
    const madePrivate = await deckService.setDeckVisibility(benDecks[0].id, 'private');
    expect(madePrivate?.visibility).toBe('private');
    expect(await deckService.listPublicDecks(alex.uid)).toEqual([]);
    expect((await deckService.listDecks(ben.uid)).some((d) => d.id === benDecks[0].id)).toBe(true);
  });

  it('falls back to sample card search with Scryfall filters when offline', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Offline'));
    const res = await scryfallService.searchCards('t:angel id<=rw');
    expect(res.cards.length).toBeGreaterThan(0);
    expect(res.cards.every((c) => c.typeLine.toLowerCase().includes('angel'))).toBe(true);
    expect(
      res.cards.every((c) => c.colorIdentity.every((col) => col === 'R' || col === 'W'))
    ).toBe(true);
  });

  it('fetches, maps, caps, and caches Scryfall alt-art printings via getCardPrintings, with offline fallback', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'print-cmm-410',
              oracle_id: 'oracle-sol-ring',
              name: 'Sol Ring',
              mana_cost: '{1}',
              cmc: 1,
              type_line: 'Artifact',
              oracle_text: '{T}: Add {C}{C}.',
              colors: [],
              color_identity: [],
              keywords: [],
              set: 'cmm',
              collector_number: '410',
              rarity: 'uncommon',
              image_uris: {
                normal: 'https://cards.scryfall.io/normal/front/sol-cmm.jpg',
                art_crop: 'https://cards.scryfall.io/art_crop/front/sol-cmm.jpg',
              },
            },
            {
              id: 'print-sld-001',
              oracle_id: 'oracle-sol-ring',
              name: 'Sol Ring',
              mana_cost: '{1}',
              cmc: 1,
              type_line: 'Artifact',
              oracle_text: '{T}: Add {C}{C}.',
              colors: [],
              color_identity: [],
              keywords: [],
              set: 'sld',
              collector_number: '1',
              rarity: 'rare',
              image_uris: {
                normal: 'https://cards.scryfall.io/normal/front/sol-sld.jpg',
                art_crop: 'https://cards.scryfall.io/art_crop/front/sol-sld.jpg',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const first = await scryfallService.getCardPrintings('Sol Ring');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = String(fetchMock.mock.calls[0][0]);
    expect(requestedUrl).toContain('https://api.scryfall.com/cards/search?');
    expect(requestedUrl).toContain('unique=prints');
    expect(requestedUrl).toContain('order=released');
    expect(first).toHaveLength(2);
    expect(first[0].id).toBe('print-cmm-410');
    expect(first[0].set).toBe('cmm');
    expect(first[0].collectorNumber).toBe('410');
    expect(first[0].imageUris?.normal).toBe('https://cards.scryfall.io/normal/front/sol-cmm.jpg');
    expect(first[0].imageUris?.artCrop).toBe('https://cards.scryfall.io/art_crop/front/sol-cmm.jpg');
    expect(first[1].id).toBe('print-sld-001');
    expect(first[1].set).toBe('sld');

    // Second call (different casing/whitespace) MUST hit cache with zero additional fetches
    const cached = await scryfallService.getCardPrintings('  sol ring ');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cached).toHaveLength(2);
    expect(cached[1].id).toBe('print-sld-001');

    // Offline fallback returns the bundled SAMPLE_CARDS_BY_NAME entry gracefully
    clearScryfallCaches();
    fetchMock.mockRejectedValueOnce(new TypeError('Offline'));
    const offline = await scryfallService.getCardPrintings('Aurelia, the Warleader');
    expect(offline).toHaveLength(1);
    expect(offline[0].name).toBe('Aurelia, the Warleader');
    expect(offline[0].id).toBe(SAMPLE_CARDS_BY_NAME['Aurelia, the Warleader'].id);
  });

  it('preserves commas in Partner With names and checks front-face / non-solo Background rules in mapScryfallCard', () => {
    const pir = mapScryfallCard({
      id: 'pir-id',
      name: 'Pir, Imaginative Rascal',
      type_line: 'Legendary Creature — Human',
      oracle_text:
        'Partner with Toothy, Imaginary Friend (When this creature enters, target player may put Toothy into their hand from their library, then shuffle.)',
      keywords: ['Partner with'],
    });
    expect(pir.hasPartnerWith).toBe('Toothy, Imaginary Friend');
    expect(pir.hasPartner).toBeUndefined();
    expect(pir.canBeCommander).toBe(true);

    const background = mapScryfallCard({
      id: 'bg-id',
      name: 'Raised by Giants',
      type_line: 'Legendary Enchantment — Background',
      oracle_text: 'Commander creatures you own have base power and toughness 10/10.',
    });
    expect(background.isBackground).toBe(true);
    expect(background.canBeCommander).toBe(false);

    const elbrus = mapScryfallCard({
      id: 'elbrus-id',
      name: 'Elbrus, the Binding Blade // Withengar Unbound',
      type_line: 'Legendary Artifact — Equipment // Legendary Creature — Demon',
      card_faces: [
        { name: 'Elbrus, the Binding Blade', type_line: 'Legendary Artifact — Equipment' },
        { name: 'Withengar Unbound', type_line: 'Legendary Creature — Demon' },
      ],
    });
    expect(elbrus.canBeCommander).toBe(false);
  });

  it('recovers missing batch imports via fuzzy, Universes Beyond flavor_name, single-slash DFC, and non-Scryfall MTG API fallback', async () => {
    clearScryfallCaches();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/cards/collection')) {
        // Simulate Scryfall batch missing all 3 exotic/flavor/non-scryfall entries
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.includes('/cards/named?exact=Lim-Dul')) {
        return new Response(JSON.stringify({ status: 404 }), { status: 404 });
      }
      if (url.includes('/cards/named?fuzzy=Lim-Dul')) {
        return new Response(
          JSON.stringify({
            id: 'scry-lim-dul',
            oracle_id: 'oracle-lim-dul',
            name: "Lim-Dûl's Vault",
            mana_cost: '{U}{B}',
            cmc: 2,
            type_line: 'Instant',
            oracle_text: 'Look at the top five cards of your library.',
            colors: ['U', 'B'],
            color_identity: ['U', 'B'],
            set: 'c13',
            collector_number: '197',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/cards/search?q=flavor') && url.includes('Spacegodzilla')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'scry-void-beckoner',
                oracle_id: 'oracle-void-beckoner',
                name: 'Void Beckoner',
                flavor_name: 'Spacegodzilla, Death Corona',
                mana_cost: '{6}{B}{B}',
                cmc: 8,
                type_line: 'Creature — Nightmare Horror',
                oracle_text: 'Deathtouch\nCycling {2}{B}',
                colors: ['B'],
                color_identity: ['B'],
                power: '8',
                toughness: '8',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('api.magicthegathering.io/v1/cards')) {
        return new Response(
          JSON.stringify({
            cards: [
              {
                id: 'mtgio-custom-fallback',
                name: 'Fallback Dragon',
                manaCost: '{4}{R}{R}',
                cmc: 6,
                type: 'Creature — Dragon',
                text: 'Flying',
                colors: ['R'],
                colorIdentity: ['R'],
                power: '5',
                toughness: '5',
                set: 'M21',
                number: '999',
                imageUrl: 'http://gatherer.wizards.com/Handlers/Image.ashx?multiverseid=1&type=card',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 404 }), { status: 404 });
    });

    const imported = await archidektService.importFromArchidektText(`
1x Wear / Tear [Removal]
1x Lim-Dul’s Vault (c13) 197 [Tutors]
1x Spacegodzilla, Death Corona [Creatures]
1x Fallback Dragon [Creatures]
`);

    expect(imported.unresolvedCards).toEqual([]);
    const names = imported.cards.map((c) => c.cardName);
    expect(names).toContain('Wear // Tear');
    expect(names).toContain("Lim-Dûl's Vault");
    expect(names).toContain('Void Beckoner');
    expect(names).toContain('Fallback Dragon');
    const fallbackCard = imported.cards.find((c) => c.cardName === 'Fallback Dragon')?.card;
    expect(fallbackCard?.imageUris?.normal).toContain('https://gatherer.wizards.com/');
    expect(fetchMock).toHaveBeenCalled();
  });
});
