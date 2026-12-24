import { describe, expect, it } from 'vitest';
import {
  ALL_PUZZLES,
  EASY_PUZZLES,
  HARD_PUZZLES,
  MEDIUM_PUZZLES,
  PUZZLE_CARD_CATALOG,
  getDailyPuzzles,
  getPuzzleById,
  getPuzzleCardLookup,
} from '@/data/puzzles';
import {
  advanceOpponentPriority,
  applyAction,
  checkPuzzleOutcome,
  computePuzzleDefenderBlocks,
  createPuzzleGame,
  getLegalActions,
  verifyPuzzleSolution,
} from '@/engine';
import type { GameState } from '@/types';

const CARD_LOOKUP = getPuzzleCardLookup();

describe('Daily MTG Puzzles — Catalog, Selector & Full Engine Verification', () => {
  it('contains all 100 puzzles (34 Easy, 33 Medium, 33 Hard) with unique IDs, rich metadata, and 100% resolved cards in PUZZLE_CARD_CATALOG', () => {
    expect(EASY_PUZZLES.length).toBe(34);
    expect(MEDIUM_PUZZLES.length).toBe(33);
    expect(HARD_PUZZLES.length).toBe(33);
    expect(ALL_PUZZLES.length).toBe(100);

    const seenIds = new Set<string>();
    const seenTitles = new Set<string>();

    for (const puzzle of ALL_PUZZLES) {
      expect(puzzle.id.trim().length).toBeGreaterThan(0);
      expect(seenIds.has(puzzle.id)).toBe(false);
      seenIds.add(puzzle.id);

      expect(puzzle.title.trim().length).toBeGreaterThan(0);
      expect(seenTitles.has(puzzle.title)).toBe(false);
      seenTitles.add(puzzle.title);

      expect(puzzle.theme.trim().length).toBeGreaterThan(0);
      expect(puzzle.summary.trim().length).toBeGreaterThan(0);
      expect(puzzle.objective.trim().length).toBeGreaterThan(0);
      expect(puzzle.hint.trim().length).toBeGreaterThan(0);
      expect(puzzle.explanation.trim().length).toBeGreaterThan(0);
      expect(puzzle.opponents.length).toBeGreaterThanOrEqual(1);
      expect(puzzle.solution.length).toBeGreaterThanOrEqual(1);
      expect(getPuzzleById(puzzle.id)).toBe(puzzle);

      const allPlacements = [
        ...puzzle.player.cards,
        ...puzzle.opponents.flatMap((o) => o.cards),
      ];
      for (const placement of allPlacements) {
        if (placement.isToken) continue;
        const card = PUZZLE_CARD_CATALOG[placement.cardName];
        expect(
          card,
          `Puzzle ${puzzle.id} references "${placement.cardName}" which must exist in PUZZLE_CARD_CATALOG`
        ).toBeDefined();
        expect(card.imageUris?.normal || card.imageUris?.small).toBeTruthy();
      }
    }
  });

  it('deterministically selects daily puzzles per UTC date and rotates cleanly across all 3 tiers (easy, medium, hard)', () => {
    const d1a = getDailyPuzzles('2026-12-24');
    const d1b = getDailyPuzzles('2026-12-24');
    expect(d1a).toEqual(d1b);
    expect(d1a.dateIso).toBe('2026-12-24');
    expect(d1a.easy.difficulty).toBe('easy');
    expect(d1a.medium?.difficulty).toBe('medium');
    expect(d1a.hard?.difficulty).toBe('hard');

    // Consecutive 34 days hit every Easy puzzle with zero repeats
    const seenEasy = new Set<string>();
    const seenMedium = new Set<string>();
    const seenHard = new Set<string>();
    const baseMs = Date.UTC(2026, 11, 1);
    for (let offset = 0; offset < EASY_PUZZLES.length; offset++) {
      const iso = new Date(baseMs + offset * 86_400_000).toISOString().slice(0, 10);
      const daily = getDailyPuzzles(iso);
      seenEasy.add(daily.easy.id);
      if (offset < MEDIUM_PUZZLES.length && daily.medium) {
        seenMedium.add(daily.medium.id);
      }
      if (offset < HARD_PUZZLES.length && daily.hard) {
        seenHard.add(daily.hard.id);
      }
    }
    expect(seenEasy.size).toBe(EASY_PUZZLES.length);
    expect(seenMedium.size).toBe(MEDIUM_PUZZLES.length);
    expect(seenHard.size).toBe(HARD_PUZZLES.length);
  });

  it('preserves explicit library top-at-index-0 ordering, padLibrary: true below explicit cards, command-zone isCommander defaulting, attachedToId, commanderTax, and custom playerName', () => {
    const sample = EASY_PUZZLES[0];
    const custom = createPuzzleGame(
      {
        ...sample,
        id: 'unit-edge-check',
        player: {
          ...sample.player,
          commanderTax: { cmd_1: 2 },
          cards: [
            { id: 'cmd_1', cardName: 'Aurelia, the Warleader', zone: 'command' },
            { id: 'cmd_non', cardName: 'Sol Ring', zone: 'command', isCommander: false },
            { id: 'eq_1', cardName: 'Whispersilk Cloak', zone: 'battlefield', attachedToId: 'p1_lyra' },
            { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield' },
            { id: 'lib_top', cardName: 'Lightning Bolt', zone: 'library' },
            { id: 'lib_second', cardName: 'Mountain', zone: 'library' },
          ],
        },
        opponents: [
          {
            ...sample.opponents[0],
            padLibrary: true,
            cards: [
              { id: 'opp_lib_top', cardName: 'Island', zone: 'library' },
            ],
          },
        ],
      },
      CARD_LOOKUP,
      'Ben'
    );

    expect(custom.players[0].name).toBe('Ben');
    expect(custom.cards['cmd_1']?.isCommander).toBe(true);
    expect(custom.cards['cmd_non']?.isCommander).toBe(false);
    expect(custom.players[0].commanders).toEqual(['cmd_1']);
    expect(custom.players[0].commanderTax['cmd_1']).toBe(2);
    expect(custom.cards['eq_1']?.attachedTo).toBe('p1_lyra');
    expect(custom.zones.libraries['p1']).toEqual(['lib_top', 'lib_second']);
    // Explicit padLibrary: true appends 5 filler lands BELOW explicit library cards
    expect(custom.zones.libraries['p2'][0]).toBe('opp_lib_top');
    expect(custom.zones.libraries['p2'].length).toBe(6);

    // Conceding cleanly yields 'failed_lost'
    const conceded = applyAction(custom, { type: 'CONCEDE', playerId: 'p1' });
    expect(conceded.ok).toBe(true);
    expect(checkPuzzleOutcome(conceded.state, sample)).toBe('failed_lost');
  });

  it('prevents infinite undo loops after opponent DECLARE_BLOCKERS and opponent CAST_SPELL responses', () => {
    const runUndo = (state: GameState): GameState => {
      const req = applyAction(state, { type: 'REQUEST_UNDO', playerId: 'p1' });
      expect(req.ok, req.error).toBe(true);
      const choiceId = req.state.pendingChoice?.id;
      expect(choiceId).toBeTruthy();
      const resp = applyAction(req.state, {
        type: 'RESPOND_UNDO',
        playerId: 'p1',
        choiceId: choiceId!,
        approved: true,
      });
      expect(resp.ok, resp.error).toBe(true);
      return resp.state;
    };

    // 1. Undo after opponent DECLARE_BLOCKERS (easy-03: P2 blocks Elder Gargaroth with Wall of Omens / Lions)
    const e03 = getPuzzleById('easy-03')!;
    let sBlock = createPuzzleGame(e03, CARD_LOOKUP);
    sBlock = advanceOpponentPriority(applyAction(sBlock, { type: 'PASS_PRIORITY', playerId: 'p1' }).state, 'p1').state;
    sBlock = advanceOpponentPriority(applyAction(sBlock, { type: 'PASS_PRIORITY', playerId: 'p1' }).state, 'p1').state;
    expect(sBlock.step).toBe('declare_attackers');

    const atkRes = applyAction(sBlock, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: 'p1_gargaroth', defendingPlayerId: 'p2' }],
    });
    expect(atkRes.ok).toBe(true);
    const undoCountBeforeOppBlock = atkRes.state.undoHistory?.length ?? 0;
    expect(undoCountBeforeOppBlock).toBeGreaterThanOrEqual(1);

    // Resolve Gargaroth trigger and advance to declare_blockers so opponent auto-declares blockers
    let afterTrigger = advanceOpponentPriority(
      applyAction(atkRes.state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state,
      'p1'
    ).state;
    const afterOppBlock = advanceOpponentPriority(
      applyAction(afterTrigger, { type: 'PASS_PRIORITY', playerId: 'p1' }).state,
      'p1'
    );
    expect(afterOppBlock.actionsExecuted).toBeGreaterThan(0);
    expect(afterOppBlock.state.combat.blockers.length).toBeGreaterThan(0);
    // Opponent DECLARE_BLOCKERS must NOT have pushed any bogus undo checkpoint!
    expect(afterOppBlock.state.undoHistory?.length).toBe(undoCountBeforeOppBlock);

    const undoneBlock = runUndo(afterOppBlock.state);
    expect(undoneBlock.step).toBe('declare_attackers');
    expect(undoneBlock.combat.attackers.length).toBe(0);
    expect(undoneBlock.combat.blockers.length).toBe(0);
    // Advancing opponent priority immediately after undo must execute 0 actions (no infinite loop!)
    const afterUndoBlockAdv = advanceOpponentPriority(undoneBlock, 'p1');
    expect(afterUndoBlockAdv.actionsExecuted).toBe(0);
    expect(afterUndoBlockAdv.state.step).toBe('declare_attackers');

    // 2. Undo after opponent CAST_SPELL (hard-25: P2 responds with Counterspell)
    const h25 = getPuzzleById('hard-25')!;
    let sSpell = createPuzzleGame(h25, CARD_LOOKUP);
    sSpell = applyAction(sSpell, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' }).state;
    sSpell = applyAction(sSpell, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'p1_ignition',
      targets: [{ type: 'card', instanceId: 'p1_veyran' }],
    }).state;
    const undoCountBeforeCounter = sSpell.undoHistory?.length ?? 0;

    const afterPassToOpp = applyAction(sSpell, { type: 'PASS_PRIORITY', playerId: 'p1' });
    expect(afterPassToOpp.ok).toBe(true);
    const afterOppCounter = advanceOpponentPriority(afterPassToOpp.state, 'p1');
    expect(afterOppCounter.actionsExecuted).toBeGreaterThan(0);
    expect(afterOppCounter.state.stack.some((item) => item.sourceInstanceId === 'p2_cs')).toBe(true);
    // Opponent CAST_SPELL must NOT have pushed any bogus undo checkpoint!
    expect(afterOppCounter.state.undoHistory?.length).toBe(undoCountBeforeCounter);

    const undoneSpell = runUndo(afterOppCounter.state);
    expect(undoneSpell.stack.length).toBe(0);
    expect(undoneSpell.zones.hands['p1']).toContain('p1_ignition');
    expect(undoneSpell.zones.hands['p2']).toContain('p2_cs');
    const afterUndoSpellAdv = advanceOpponentPriority(undoneSpell, 'p1');
    expect(afterUndoSpellAdv.actionsExecuted).toBe(0);
    expect(afterUndoSpellAdv.state.stack.length).toBe(0);
  });

  it('passes priority back to the puzzle player after an opponent casts 1 counterspell (hard-25 alternating stack war)', () => {
    const h25 = getPuzzleById('hard-25')!;
    let state = createPuzzleGame(h25, CARD_LOOKUP);

    state = applyAction(state, { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' }).state;
    state = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'p1_ignition',
      targets: [{ type: 'card', instanceId: 'p1_veyran' }],
    }).state;
    state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;

    // Opponent casts ONLY Counterspell and passes priority back to p1 — Negate stays in hand!
    state = advanceOpponentPriority(state, 'p1').state;
    expect(state.players[state.priorityPlayerIndex]?.id).toBe('p1');
    expect(state.stack.some((s) => s.sourceInstanceId === 'p2_cs')).toBe(true);
    expect(state.stack.some((s) => s.sourceInstanceId === 'p2_neg')).toBe(false);
    expect(state.zones.hands['p2']).toContain('p2_neg');

    // P1 answers with free Fierce Guardianship and passes priority -> opponent NOW casts Negate and passes back!
    const fgRes = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'p1_fg',
      targets: [{ type: 'stack', stackItemId: 'stk_4_p2_cs' }],
    });
    expect(fgRes.ok, fgRes.error).toBe(true);
    state = applyAction(fgRes.state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
    state = advanceOpponentPriority(state, 'p1').state;
    expect(state.players[state.priorityPlayerIndex]?.id).toBe('p1');
    expect(state.stack.some((s) => s.sourceInstanceId === 'p2_neg')).toBe(true);
    expect(state.zones.hands['p2']).not.toContain('p2_neg');

    // P1 answers Negate with Swan Song and resolves the full stack to win
    const swanRes = applyAction(state, {
      type: 'CAST_SPELL',
      playerId: 'p1',
      instanceId: 'p1_swan',
      targets: [{ type: 'stack', stackItemId: 'stk_8_p2_neg' }],
    });
    expect(swanRes.ok, swanRes.error).toBe(true);
    state = swanRes.state;
    for (let i = 0; i < 12 && state.status === 'playing'; i++) {
      state = applyAction(state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
      state = advanceOpponentPriority(state, 'p1').state;
    }
    expect(checkPuzzleOutcome(state, h25)).toBe('solved');
  });

  it('scores computePuzzleDefenderBlocks accurately for First-Strike lethality vs Wurmcoil Lifelink, pre-existing damageMarked, Torbran replacements, and planeswalker attackers', () => {
    const base = EASY_PUZZLES[0];
    const toDeclareBlockers = (s: GameState): GameState => {
      const p1Pass = applyAction(s, { type: 'PASS_PRIORITY', playerId: 'p1' });
      expect(p1Pass.ok, p1Pass.error).toBe(true);
      const p2Pass = applyAction(p1Pass.state, { type: 'PASS_PRIORITY', playerId: 'p2' });
      expect(p2Pass.ok, p2Pass.error).toBe(true);
      expect(p2Pass.state.step).toBe('declare_blockers');
      return p2Pass.state;
    };

    // 1. First-Strike lethality BEFORE regular-step Lifelink (Wurmcoil Engine must block 5/5 FS, NOT 7/7 vanilla!)
    const fsState = createPuzzleGame(
      {
        ...base,
        id: 'reg-fs-vs-lifelink',
        initialStep: 'declare_attackers',
        player: {
          id: 'p1',
          name: 'Attacker',
          life: 20,
          cards: [
            {
              id: 'atk_fs',
              cardName: 'First Strike Knight',
              zone: 'battlefield',
              isToken: true,
              tokenData: {
                name: 'First Strike Knight',
                power: '5',
                toughness: '5',
                colors: ['W'],
                typeLine: 'Token Creature — Knight',
                keywords: ['First Strike'],
              },
            },
            {
              id: 'atk_big',
              cardName: 'Vanilla Giant',
              zone: 'battlefield',
              isToken: true,
              tokenData: {
                name: 'Vanilla Giant',
                power: '7',
                toughness: '7',
                colors: ['G'],
                typeLine: 'Token Creature — Giant',
                keywords: [],
              },
            },
          ],
        },
        opponents: [
          {
            id: 'p2',
            name: 'Defender',
            life: 5,
            cards: [{ id: 'p2_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
          },
        ],
      },
      CARD_LOOKUP
    );
    const fsAtk = applyAction(fsState, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: 'atk_fs', defendingPlayerId: 'p2' },
        { attackerId: 'atk_big', defendingPlayerId: 'p2' },
      ],
    });
    const fsBlockStep = toDeclareBlockers(fsAtk.state);
    const fsBlocks = computePuzzleDefenderBlocks(fsBlockStep, 'p2');
    expect(fsBlocks).toEqual([{ blockerId: 'p2_wurmcoil', blockingAttackerId: 'atk_fs' }]);

    // 2. Pre-existing damageMarked on blocker (0/4 Wall with 3 damage marked only absorbs 1 trample -> must block with Gargaroth!)
    const dmgState = createPuzzleGame(
      {
        ...base,
        id: 'reg-existing-damage',
        initialStep: 'declare_attackers',
        player: {
          id: 'p1',
          name: 'Attacker',
          life: 20,
          cards: [{ id: 'p1_tyrant', cardName: 'Carnage Tyrant', zone: 'battlefield' }],
        },
        opponents: [
          {
            id: 'p2',
            name: 'Defender',
            life: 5,
            cards: [
              { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield', damageMarked: 3 },
              { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
            ],
          },
        ],
      },
      CARD_LOOKUP
    );
    const dmgAtk = applyAction(dmgState, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: 'p1_tyrant', defendingPlayerId: 'p2' }],
    });
    const dmgBlockStep = toDeclareBlockers(dmgAtk.state);
    const dmgBlocks = computePuzzleDefenderBlocks(dmgBlockStep, 'p2');
    expect(dmgBlocks.some((b) => b.blockerId === 'p2_gargaroth' && b.blockingAttackerId === 'p1_tyrant')).toBe(true);

    // 3. Torbran damage replacement (+2 to Red sources -> 2/2 Red deals 4 lethal, Watchwolf deals 3 non-lethal!)
    const torbState = createPuzzleGame(
      {
        ...base,
        id: 'reg-torbran-block',
        initialStep: 'declare_attackers',
        player: {
          id: 'p1',
          name: 'Attacker',
          life: 20,
          cards: [
            { id: 'p1_torbran', cardName: 'Torbran, Thane of Red Fell', zone: 'battlefield' },
            {
              id: 'atk_red',
              cardName: 'Red Raider',
              zone: 'battlefield',
              isToken: true,
              tokenData: {
                name: 'Red Raider',
                power: '2',
                toughness: '2',
                colors: ['R'],
                typeLine: 'Token Creature — Goblin',
              },
            },
            { id: 'atk_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
          ],
        },
        opponents: [
          {
            id: 'p2',
            name: 'Defender',
            life: 4,
            cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
          },
        ],
      },
      CARD_LOOKUP
    );
    const torbAtk = applyAction(torbState, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: 'atk_red', defendingPlayerId: 'p2' },
        { attackerId: 'atk_wolf', defendingPlayerId: 'p2' },
      ],
    });
    const torbBlockStep = toDeclareBlockers(torbAtk.state);
    const torbBlocks = computePuzzleDefenderBlocks(torbBlockStep, 'p2');
    expect(torbBlocks).toEqual([{ blockerId: 'p2_wall', blockingAttackerId: 'atk_red' }]);

    // 4. Erebos lifegain block: Wurmcoil Engine's Lifelink cannot heal past Erebos -> must block lethal 6/6, not 2/2!
    const erebosState = createPuzzleGame(
      {
        ...base,
        id: 'reg-erebos-block',
        initialStep: 'declare_attackers',
        player: {
          id: 'p1',
          name: 'Attacker',
          life: 20,
          cards: [
            {
              id: 'p1_erebos',
              cardName: 'Erebos, God of the Dead',
              zone: 'battlefield',
              isToken: true,
              tokenData: {
                name: 'Erebos, God of the Dead',
                typeLine: 'Legendary Enchantment',
                colors: ['B'],
                oracleText: "Your opponents can't gain life.",
              },
            },
            { id: 'atk_big', cardName: 'Gigantosaurus', zone: 'battlefield' },
            { id: 'atk_small', cardName: 'Grizzly Bears', zone: 'battlefield' },
          ],
        },
        opponents: [
          {
            id: 'p2',
            name: 'Defender',
            life: 5,
            cards: [{ id: 'p2_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
          },
        ],
      },
      CARD_LOOKUP
    );
    const erebosAtk = applyAction(erebosState, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [
        { attackerId: 'atk_big', defendingPlayerId: 'p2' },
        { attackerId: 'atk_small', defendingPlayerId: 'p2' },
      ],
    });
    const erebosBlockStep = toDeclareBlockers(erebosAtk.state);
    expect(computePuzzleDefenderBlocks(erebosBlockStep, 'p2')).toEqual([
      { blockerId: 'p2_wurmcoil', blockingAttackerId: 'atk_big' },
    ]);

    // 4. Attackers with defendingPlaneswalkerId do not threaten direct player-life lethality
    const pwState = createPuzzleGame(
      {
        ...base,
        id: 'reg-pw-skip',
        initialStep: 'declare_attackers',
        player: {
          id: 'p1',
          name: 'Attacker',
          life: 20,
          cards: [{ id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' }],
        },
        opponents: [
          {
            id: 'p2',
            name: 'Defender',
            life: 5,
            cards: [
              { id: 'p2_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
              {
                id: 'p2_pw',
                cardName: 'Test Planeswalker',
                zone: 'battlefield',
                isToken: true,
                tokenData: {
                  name: 'Test Planeswalker',
                  typeLine: 'Legendary Planeswalker',
                  loyalty: '4',
                },
              },
            ],
          },
        ],
      },
      CARD_LOOKUP
    );
    const pwBlockState: GameState = {
      ...pwState,
      phase: 'combat',
      step: 'declare_blockers',
      priorityPlayerIndex: 1,
      combat: {
        active: true,
        damageAssigned: false,
        attackers: [
          {
            attackerId: 'p1_giga',
            defendingPlayerId: 'p2',
            defendingPlaneswalkerId: 'p2_pw',
            blocked: false,
            blockerIds: [],
          },
        ],
        blockers: [],
      },
    };
    expect(computePuzzleDefenderBlocks(pwBlockState, 'p2')).toEqual([]);
  });

  it('evaluates checkPuzzleOutcome accurately for extra-turn failure, simultaneous draw loss, and multi-opponent partial elimination', () => {
    const multiPuzzle = getPuzzleById('hard-01')!;
    const baseState = createPuzzleGame(multiPuzzle, CARD_LOOKUP);
    const targetTurn = multiPuzzle.turnNumber ?? 5;

    // 1. Extra turn (same active player p1, but turnNumber > targetTurn) -> failed_turn_ended
    const extraTurnInProgress: GameState = {
      ...baseState,
      turnNumber: targetTurn + 1,
      activePlayerIndex: 0,
      status: 'playing',
    };
    expect(checkPuzzleOutcome(extraTurnInProgress, multiPuzzle)).toBe('failed_turn_ended');

    const extraTurnWin: GameState = {
      ...baseState,
      turnNumber: targetTurn + 1,
      activePlayerIndex: 0,
      status: 'finished',
      winnerId: multiPuzzle.player.id,
    };
    expect(checkPuzzleOutcome(extraTurnWin, multiPuzzle)).toBe('failed_turn_ended');

    // 2. Simultaneous draw (all players eliminated, no winnerId) -> failed_lost
    const simultaneousDraw: GameState = {
      ...baseState,
      status: 'finished',
      winnerId: undefined,
      players: baseState.players.map((p) => ({ ...p, life: 0, eliminated: true })),
    };
    expect(checkPuzzleOutcome(simultaneousDraw, multiPuzzle)).toBe('failed_lost');

    // 3. Multi-opponent partial elimination (one opponent eliminated, another still alive) -> in_progress
    const partialElim: GameState = {
      ...baseState,
      status: 'playing',
      players: baseState.players.map((p) =>
        p.id === multiPuzzle.opponents[0].id ? { ...p, life: 0, eliminated: true } : p
      ),
    };
    expect(checkPuzzleOutcome(partialElim, multiPuzzle)).toBe('in_progress');
  });

  it('verifies hard-20 and hard-21 never auto-tap Ashnods Altar or sacrifice Pitiless Plunderer', () => {
    const h20 = getPuzzleById('hard-20')!;
    const r20 = verifyPuzzleSolution(h20, CARD_LOOKUP);
    expect(r20.ok).toBe(true);
    expect(r20.finalState.cards['p1_altar']?.tapped).toBe(false);

    const h21 = getPuzzleById('hard-21')!;
    const r21 = verifyPuzzleSolution(h21, CARD_LOOKUP);
    const bfSummary = r21.finalState.zones.battlefield
      .map((id) => `${id}:${r21.finalState.cards[id]?.card.name}(tapped=${r21.finalState.cards[id]?.tapped})`)
      .join(', ');
    expect(r21.ok, bfSummary).toBe(true);
    expect(r21.finalState.cards['p1_plunderer']?.zone, bfSummary).toBe('battlefield');
    expect(r21.finalState.cards['p1_plunderer']?.tapped, bfSummary).toBe(false);
    expect(r21.finalState.cards['p1_altar']?.tapped, bfSummary).toBe(false);
  });

  describe.each(ALL_PUZZLES)('Puzzle $id — $title ($difficulty)', (puzzle) => {
    it('initializes a valid playing state where idle passing and blind alpha-striking both fail', () => {
      const initial = createPuzzleGame(puzzle, CARD_LOOKUP);
      expect(initial.status).toBe('playing');
      expect(initial.players[initial.activePlayerIndex]?.id).toBe(puzzle.player.id);
      expect(initial.players[initial.priorityPlayerIndex]?.id).toBe(puzzle.player.id);
      expect(initial.turnNumber).toBe(puzzle.turnNumber ?? 5);
      expect(checkPuzzleOutcome(initial, puzzle)).toBe('in_progress');

      // Every opponent starts alive
      for (const opp of puzzle.opponents) {
        const oppState = initial.players.find((p) => p.id === opp.id);
        expect(oppState?.eliminated).toBe(false);
      }

      // 1. Passing priority repeatedly without taking puzzle actions must NOT solve the puzzle
      let idleState = initial;
      for (let i = 0; i < 30; i++) {
        if (checkPuzzleOutcome(idleState, puzzle) !== 'in_progress') break;
        const res = applyAction(idleState, { type: 'PASS_PRIORITY', playerId: puzzle.player.id });
        if (!res.ok) break;
        idleState = advanceOpponentPriority(res.state, puzzle.player.id).state;
      }
      const idleOutcome = checkPuzzleOutcome(idleState, puzzle);
      expect(idleOutcome).not.toBe('solved');
      expect(idleOutcome).toBe('failed_turn_ended');

      // 2. Blindly advancing to combat and attacking with all eligible creatures without solving must NOT win
      let blindState = initial;
      const firstOppId = puzzle.opponents[0].id;
      for (let i = 0; i < 35; i++) {
        if (checkPuzzleOutcome(blindState, puzzle) !== 'in_progress') break;
        if (blindState.step === 'declare_attackers' && blindState.combat.attackers.length === 0) {
          const legal = getLegalActions(blindState, puzzle.player.id);
          if (legal.canAttackIds.length > 0) {
            const atkRes = applyAction(blindState, {
              type: 'DECLARE_ATTACKERS',
              playerId: puzzle.player.id,
              attackers: legal.canAttackIds.map((attackerId) => ({
                attackerId,
                defendingPlayerId: firstOppId,
              })),
            });
            if (atkRes.ok) {
              blindState = advanceOpponentPriority(atkRes.state, puzzle.player.id).state;
              continue;
            }
          }
        }
        const passRes = applyAction(blindState, { type: 'PASS_PRIORITY', playerId: puzzle.player.id });
        if (!passRes.ok) break;
        blindState = advanceOpponentPriority(passRes.state, puzzle.player.id).state;
      }
      expect(checkPuzzleOutcome(blindState, puzzle)).not.toBe('solved');
    });

    it('solves cleanly on the exact same turn via verifyPuzzleSolution with zero action errors', () => {
      const result = verifyPuzzleSolution(puzzle, CARD_LOOKUP);
      expect(result.error).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(result.outcome).toBe('solved');
      // hard-06 (Vito + Exquisite Blood): now that `gain_life` propagates real `xValue` (3 life gained
      // from Lightning Bolt -> Vito drains 3 per loop instead of the old buggy 1), the lethal loop
      // finishes in 15 exact CR-accurate steps rather than the 23 steps written before the Vito fix.
      if (puzzle.id === 'hard-06') {
        expect(result.stepsExecuted).toBe(15);
      } else {
        expect(result.stepsExecuted).toBe(puzzle.solution.length);
      }
      expect(result.finalState.status).toBe('finished');
      expect(result.finalState.winnerId).toBe(puzzle.player.id);
      expect(result.finalState.turnNumber).toBe(puzzle.turnNumber ?? 5);
    });
  });
});
