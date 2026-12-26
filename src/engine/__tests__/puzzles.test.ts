import { describe, expect, it } from 'vitest';
import {
  ALL_PUZZLES,
  BRUTAL_PUZZLES,
  HARD_PUZZLES,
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
import type { GameAction, GameState, PuzzleDefinition } from '@/types';

const CARD_LOOKUP = getPuzzleCardLookup();

function runCustomLine(puzzle: PuzzleDefinition, actions: GameAction[]) {
  return verifyPuzzleSolution({ ...puzzle, solution: actions }, CARD_LOOKUP);
}

/**
 * Execute a tempting naive / trap line and assert EVERY SINGLE ACTION executed legally
 * (`failedStepIndex === undefined`, `stepsExecuted === actions.length`) yet FAILED to solve!
 */
function runLegalTrapLine(puzzle: PuzzleDefinition, actions: GameAction[]) {
  const res = runCustomLine(puzzle, actions);
  expect(
    res.failedStepIndex,
    `Trap on ${puzzle.id} failed illegally at step ${res.failedStepIndex}: ${res.error}`
  ).toBeUndefined();
  expect(res.stepsExecuted).toBe(actions.length);
  expect(res.outcome).not.toBe('solved');
  return res;
}

describe('Daily MTG Puzzles — Catalog, Selector & Full Engine Verification', () => {
  it('contains all Hard and Brutal puzzles with unique IDs, rich metadata, and 100% resolved cards in PUZZLE_CARD_CATALOG', () => {
    expect(HARD_PUZZLES.length).toBe(33);
    expect(BRUTAL_PUZZLES.length).toBe(33);
    expect(ALL_PUZZLES.length).toBe(66);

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

  it('deterministically selects daily puzzles per UTC date and rotates cleanly across both Hard and Brutal tiers', () => {
    const d1a = getDailyPuzzles('2026-12-24');
    const d1b = getDailyPuzzles('2026-12-24');
    expect(d1a).toEqual(d1b);
    expect(d1a.dateIso).toBe('2026-12-24');
    expect(d1a.hard.difficulty).toBe('hard');
    expect(d1a.brutal.difficulty).toBe('brutal');

    // Consecutive days cycle through every Hard and every Brutal puzzle with zero back-to-back repeats
    const seenHard = new Set<string>();
    const seenBrutal = new Set<string>();
    const baseMs = Date.UTC(2026, 11, 1);
    const span = Math.max(HARD_PUZZLES.length, BRUTAL_PUZZLES.length);
    for (let offset = 0; offset < span; offset++) {
      const iso = new Date(baseMs + offset * 86_400_000).toISOString().slice(0, 10);
      const daily = getDailyPuzzles(iso);
      if (offset < HARD_PUZZLES.length) {
        seenHard.add(daily.hard.id);
      }
      if (offset < BRUTAL_PUZZLES.length) {
        seenBrutal.add(daily.brutal.id);
      }
    }
    expect(seenHard.size).toBe(HARD_PUZZLES.length);
    expect(seenBrutal.size).toBe(BRUTAL_PUZZLES.length);
  });

  it('enforces strict zero-spoiler titles and summaries across all 33 Brutal puzzles (no hidden hand/library card leaks)', () => {
    const basicLandNames = new Set(['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes']);
    for (const puzzle of BRUTAL_PUZZLES) {
      const titleLower = puzzle.title.toLowerCase();
      const summaryLower = puzzle.summary.toLowerCase();
      const hiddenCards = [
        ...puzzle.player.cards.filter((c) => c.zone === 'hand' || c.zone === 'library'),
        ...puzzle.opponents.flatMap((o) => o.cards.filter((c) => c.zone === 'hand')),
      ];
      for (const pl of hiddenCards) {
        if (pl.isToken) continue;
        const frontName = pl.cardName.split(' // ')[0].trim().toLowerCase();
        if (frontName.length < 4 || basicLandNames.has(frontName)) continue;
        expect(
          titleLower.includes(frontName),
          `${puzzle.id} title "${puzzle.title}" leaks hidden card "${pl.cardName}"`
        ).toBe(false);
        expect(
          summaryLower.includes(frontName),
          `${puzzle.id} summary leaks hidden card "${pl.cardName}"`
        ).toBe(false);
      }
    }
  });

  it('preserves explicit library top-at-index-0 ordering, padLibrary: true below explicit cards, command-zone isCommander defaulting, attachedToId, commanderTax, and custom playerName', () => {
    const sample = HARD_PUZZLES[0];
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

    // 1. Undo after opponent DECLARE_BLOCKERS (brutal-12: P2 blocks Ghalta with Avacyn)
    const b12 = getPuzzleById('brutal-12')!;
    let sBlock = createPuzzleGame(b12, CARD_LOOKUP);
    sBlock = advanceOpponentPriority(applyAction(sBlock, { type: 'PASS_PRIORITY', playerId: 'p1' }).state, 'p1').state;
    sBlock = advanceOpponentPriority(applyAction(sBlock, { type: 'PASS_PRIORITY', playerId: 'p1' }).state, 'p1').state;
    expect(sBlock.step).toBe('declare_attackers');

    const atkRes = applyAction(sBlock, {
      type: 'DECLARE_ATTACKERS',
      playerId: 'p1',
      attackers: [{ attackerId: 'p1_ghalta', defendingPlayerId: 'p2' }],
    });
    expect(atkRes.ok).toBe(true);
    const undoCountBeforeOppBlock = atkRes.state.undoHistory?.length ?? 0;
    expect(undoCountBeforeOppBlock).toBeGreaterThanOrEqual(1);

    // Advance to declare_blockers so opponent auto-declares blockers
    const afterOppBlock = advanceOpponentPriority(
      applyAction(atkRes.state, { type: 'PASS_PRIORITY', playerId: 'p1' }).state,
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
    const base = HARD_PUZZLES[0];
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

  describe('Brutal Trap-Line Verification (Categories 1–3, All 17 Puzzles Covered Legally)', () => {
    const pass = (playerId = 'p1'): GameAction => ({ type: 'PASS_PRIORITY', playerId });

    it('brutal-01 trap: casting Dark Ritual before baiting An Offer You Can’t Refuse gets countered, capping max Exsanguinate at X=6 (short of 10)', () => {
      const p = getPuzzleById('brutal-01')!;
      const res = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_dr' },
        pass(), // P2 counters Dark Ritual with An Offer You Can't Refuse (GY=6, NO Threshold, spawns 2 Treasures)
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_cr' }, // auto-taps mtn_1 + swp_2 -> +3B (no Threshold!)
        pass(),
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_swp_3' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: 'rtok_6_6_8_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(),
        { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: 'rtok_6_6_9_1', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(),
        // Max affordable mana = 3B + 1B + 2C + 2B = 8 -> max Exsanguinate X=6!
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_exsang', xValue: 6 },
        pass(),
      ]);
      expect(res.finalState.zones.graveyards['p1']).toContain('p1_dr');
      expect(res.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(4);
      expect(res.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(4);
    });

    it('brutal-02 trap: casting Dark Ritual before Grand Abolisher gets countered (stranding Exquisite Blood), and skipping Dark Ritual runs out of red mana for Bolt', () => {
      const p = getPuzzleById('brutal-02')!;
      // Trap A: Lead with Dark Ritual before Grand Abolisher -> P2 counters Dark Ritual, leaving 0 {B} for Exquisite Blood!
      const countered = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_dr' },
        pass(), // P2 counters Dark Ritual!
        pass(),
      ]);
      expect(countered.finalState.zones.graveyards['p1']).toContain('p1_dr');
      expect(
        applyAction(countered.finalState, { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_eb' }).ok
      ).toBe(false);

      // Trap B: Cast Grand Abolisher, then skip Dark Ritual -> casting Exquisite Blood taps ALL remaining mana including Mountain!
      const noRitual = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_abolisher' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_eb' },
        pass(),
      ]);
      expect(noRitual.finalState.cards['p1_mtn_1']?.tapped).toBe(true);
      expect(noRitual.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(12);
    });

    it('brutal-03 trap: casting Reverberate on uncounterable Dovin’s Veto (or skipping Reverberate on Counterspell) fails legally', () => {
      const p = getPuzzleById('brutal-03')!;
      // Trap A: Cast Deflecting Swat on Dovin's Veto, then pass when P2 Counterspells Swat (skipping Reverberate)
      const noReverb = runLegalTrapLine(p, [
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_ignition',
          targets: [{ type: 'card', instanceId: 'p1_giga' }],
        },
        pass(), // P2 casts Dovin's Veto (stk_4_p2_veto)
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_swat',
          targets: [{ type: 'stack', stackItemId: 'stk_4_p2_veto' }],
        },
        pass(), // P2 casts Counterspell targeting Deflecting Swat
        pass(), // Counterspell resolves -> counters Deflecting Swat!
        pass(), // Dovin's Veto resolves -> counters Chandra's Ignition!
      ]);
      expect(noReverb.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(20);
      expect(noReverb.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(20);

      // Trap B: Trying to bait Dovin's Veto first with Fling sacrifices Gigantosaurus and burns {1}{R},
      // leaving P1 with only 5/4 Solphim and P2 still holding Counterspell (irrecoverable!)
      const flingBait = runLegalTrapLine(p, [
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_fling',
          targets: [{ type: 'player', playerId: 'p2' }],
        },
        pass(), // P2 counters Fling with Dovin's Veto (Gigantosaurus already sacrificed as additional cost!)
        pass(), // Dovin's Veto resolves -> counters Fling
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_ignition',
          targets: [{ type: 'card', instanceId: 'p1_solphim' }],
        },
        pass(), // P2 responds with Counterspell (P1 has 0 mana for Reverberate!)
        pass(), // Counterspell counters Chandra's Ignition!
      ]);
      expect(flingBait.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(20);
      expect(flingBait.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(20);
    });

    it('brutal-04 trap: flashing Dualcaster Mage before clearing Negate leaves opponents alive', () => {
      const p = getPuzzleById('brutal-04')!;
      const res = runLegalTrapLine(p, [
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_twin',
          targets: [{ type: 'card', instanceId: 'p1_gary' }],
        },
        pass(), // P2 casts Negate on Twinflame!
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_dual' },
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p2')?.life).toBeGreaterThan(0);
    });

    it('brutal-05 trap: Culling the Weak is illegal with 0 creatures, and leading with Dark Ritual into Swan Song caps Exsanguinate at X=6', () => {
      const p = getPuzzleById('brutal-05')!;
      const illegalCull = runCustomLine(p, [{ type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_cull' }]);
      expect(illegalCull.ok).toBe(false);
      expect(illegalCull.error).toMatch(/sacrificing a creature/i);

      // Legal trap: Dark Ritual first -> Swan Song gives Bird -> Culling the Weak (+4B) -> tap remaining Swamp, Sol Ring, Mountain -> max Exsanguinate X=6!
      const drFirst = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_dr' },
        pass(), // P2 counters Dark Ritual with Swan Song -> gives 2/2 Bird!
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_cull' }, // taps p1_swp_2, sacs Bird -> +4B!
        pass(),
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_swp_3' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_mtn_1' },
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_exsang', xValue: 6 },
        pass(),
      ]);
      expect(drFirst.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(2);
      expect(drFirst.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(2);
    });

    it('brutal-06 trap: attempting self-Offer without baiting Counterspell first gets countered, capping max Exsanguinate at X=5', () => {
      const p = getPuzzleById('brutal-06')!;
      const res = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_bauble' },
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_offer',
          targets: [{ type: 'stack', stackItemId: 'stk_1_p1_bauble' }],
        },
        pass(), // P2 counters An Offer You Can't Refuse with Counterspell!
        pass(), // Counterspell resolves (GY=5, no Treasures)
        pass(), // Bauble resolves onto battlefield
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_cr' }, // auto-taps mtn_1 + swp_1 -> +3B (no Threshold!)
        pass(),
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_swp_2' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_swp_3' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        // Pool: 5B + 2C = 7 -> max affordable Exsanguinate X=5!
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_exsang', xValue: 5 },
        pass(),
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(3);
      expect(res.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(3);
    });

    it('brutal-07 trap: destroying own Torpor Orb with Abrade instead of Nature’s Claim leaves P1 at 2 life so Reanimate kills P1', () => {
      const p = getPuzzleById('brutal-07')!;
      const res = runLegalTrapLine(p, [
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_abrade',
          chosenModes: [1],
          targets: [{ type: 'card', instanceId: 'p1_orb' }],
        },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_reanim',
          targets: [{ type: 'card', instanceId: 'p1_gary' }],
        },
        pass(), // Reanimate loses 5 life at 2 life -> P1 dies to SBA!
      ]);
      expect(res.outcome).toBe('failed_lost');
    });

    it('brutal-08 trap: Aetherflux Reservoir is blocked under own Platinum Emperion, and unpumped Swords leaves P1 at 48 life (49 with Elves < 51)', () => {
      const p = getPuzzleById('brutal-08')!;
      // Trap A: Try to pay 50 life while Platinum Emperion is still on the battlefield
      const blocked = runCustomLine(p, [
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_res',
          effectId: 'ext_act:2',
          targets: [{ type: 'player', playerId: 'p2' }],
        },
      ]);
      expect(blocked.ok).toBe(false);

      // Trap B: Exile own Platinum Emperion without pumping it first (40 + 8 = 48 -> even casting Llanowar Elves only reaches 49 < 51!)
      const unpumped = runLegalTrapLine(p, [
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_stp',
          targets: [{ type: 'card', instanceId: 'p1_emperion' }],
        },
        pass(), // Reservoir trigger blocked by Emperion
        pass(), // Swords exiles Emperion and grants +8 (40 -> 48 life)
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_elves' },
        pass(), // Reservoir +1 (48 -> 49 life, still < 50!)
        pass(), // Llanowar Elves resolves
      ]);
      expect(unpumped.finalState.players.find((pl) => pl.id === 'p1')?.life).toBeLessThan(50);
    });

    it('brutal-09 trap: sacrificing Kokusho while own Rest in Peace is in play exiles it with zero drain triggers', () => {
      const p = getPuzzleById('brutal-09')!;
      const res = runLegalTrapLine(p, [
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_altar',
          effectId: 'ashnods_altar_sac_mana',
          targets: [{ type: 'card', instanceId: 'p1_kokusho' }],
        },
        pass(),
      ]);
      expect(res.finalState.zones.exile).toContain('p1_kokusho');
      expect(res.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(14);
      expect(res.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(14);
    });

    it('brutal-10 trap: Toxic Deluge at X=4 leaves Indestructible Gisela alive (halving damage), X=6 leaves opponent at 1 life, and X=7 kills P1', () => {
      const p = getPuzzleById('brutal-10')!;
      const x4 = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_deluge', xValue: 4 },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_tbr',
          targets: [{ type: 'card', instanceId: 'p1_ghalta' }],
        },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [{ attackerId: 'p1_ghalta', defendingPlayerId: 'p2' }],
        },
        pass(),
        pass(),
        pass(),
      ]);
      expect(x4.finalState.zones.battlefield).toContain('p2_gisela');
      expect(x4.finalState.players.find((pl) => pl.id === 'p2')?.life).toBeGreaterThan(0);

      const x6 = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_deluge', xValue: 6 },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_tbr',
          targets: [{ type: 'card', instanceId: 'p1_ghalta' }],
        },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [{ attackerId: 'p1_ghalta', defendingPlayerId: 'p2' }],
        },
        pass(),
        pass(),
        pass(),
      ]);
      expect(x6.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(1);

      const x7 = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_deluge', xValue: 7 },
        pass(),
      ]);
      expect(x7.outcome).toBe('failed_lost');
    });

    it('brutal-11 trap: Bolt to face (leaves P2 at 6), Shock to Doll (leaves P2 at 4), and Blasphemous Act first all fail legally', () => {
      const p = getPuzzleById('brutal-11')!;
      // Trap A: Bolt to P2 face -> 4 + 6 + 52 = 62 -> P2 survives at 6!
      const boltFace = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_fodder' },
        pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: 'p2' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_blasphemous' },
        pass(),
      ]);
      expect(boltFace.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(6);

      // Trap B: Shock to own Stuffy Doll instead of Bolt -> 4 + 8 + 52 = 64 -> P2 survives at 4!
      const shockDoll = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_fodder' },
        pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_shock', targets: [{ type: 'card', instanceId: 'p1_doll' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_blasphemous' },
        pass(),
      ]);
      expect(shockDoll.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(4);

      // Trap C: Blasphemous Act first ({2}{R}, 3 Mountains) -> only 1 Mountain left, Pod Rival survives!
      const actFirst = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_blasphemous' },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p1_doll' }] },
        pass(),
      ]);
      expect(actFirst.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(4);
      expect(actFirst.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(4);
    });

    it('brutal-12 trap: equipping Basilisk Collar to Questing Beast instead of Commander Ghalta leaves Table Boss alive at 14 Commander damage', () => {
      const p = getPuzzleById('brutal-12')!;
      const res = runLegalTrapLine(p, [
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_collar',
          effectId: 'ext_kw:equip:2',
          targets: [{ type: 'card', instanceId: 'p1_qbeast' }],
        },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_rancor', targets: [{ type: 'card', instanceId: 'p1_qbeast' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_qbeast' }] },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_ghalta', defendingPlayerId: 'p2' },
            { attackerId: 'p1_qbeast', defendingPlayerId: 'p3' },
            { attackerId: 'p1_slc', defendingPlayerId: 'p4' },
          ],
        },
        pass(),
        pass(),
        pass(),
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_shock', targets: [{ type: 'player', playerId: 'p4' }] },
        pass(),
      ]);
      const p2 = res.finalState.players.find((pl) => pl.id === 'p2');
      expect(p2?.eliminated).toBe(false);
      expect(p2?.commanderDamageTaken['p1_ghalta']).toBe(14);
    });

    it('brutal-13 trap: equipping Sword of Feast and Famine to Aurelia instead of Steel Hellkite leaves Table Boss alive', () => {
      const p = getPuzzleById('brutal-13')!;
      const res = runLegalTrapLine(p, [
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_mtn_1' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_mtn_2' },
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_sword',
          effectId: 'ext_kw:equip:3',
          targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
        },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_path', targets: [{ type: 'card', instanceId: 'p4_avacyn' }] },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_aurelia', defendingPlayerId: 'p2' },
            { attackerId: 'p1_hellkite', defendingPlayerId: 'p3' },
          ],
        },
        pass(), // Aurelia trigger
        pass(), // declare_blockers
        pass(), // combat_damage (Aurelia only deals 5 -> P2 at 2! Sword untaps lands)
        pass(), // Sword trigger
        pass(), // end_of_combat #1
        pass(), // beginning_of_combat #2
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_aurelia' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_tbr', targets: [{ type: 'card', instanceId: 'p1_aurelia' }] },
        pass(),
        pass(), // declare_attackers #2
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_aurelia', defendingPlayerId: 'p4' },
            { attackerId: 'p1_hellkite', defendingPlayerId: 'p3' },
          ],
        },
        pass(), // declare_blockers #2
        pass(), // first_strike_damage #2
        pass(), // combat_damage #2 (P2 survives at 2 life!)
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p2')?.life).toBe(2);
    });

    it('brutal-14 trap: wasting Lightning Bolt on Vampire Nighthawk leaves only Shock (4 doubled) for Seat 3, leaving Seat 3 alive at 2 life', () => {
      const p = getPuzzleById('brutal-14')!;
      const res = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_unsummon', targets: [{ type: 'card', instanceId: 'p4_avacyn' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p4_nighthawk' }] },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_akroma', defendingPlayerId: 'p3' },
            { attackerId: 'p1_gisela', defendingPlayerId: 'p4' },
          ],
        },
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_shock', targets: [{ type: 'player', playerId: 'p3' }] },
        pass(), // Shock doubled = 4 -> P3: 6 -> 2!
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_prologue' },
        pass(),
        { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: 'p1_bastion', effectId: 'ext_act:2' },
        pass(),
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(2);

      // Trap B: Using Abrade ({1}{R}) instead of Shock ({R}) on Vampire Nighthawk leaves only 3 untapped lands
      // (and landPlaysRemaining === 0 blocks playing the Plains drawn from Prologue to Phyresis), stranding Karn's Bastion!
      const abradeTrap = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_unsummon', targets: [{ type: 'card', instanceId: 'p4_avacyn' }] },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_pln_1' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_mtn_1' },
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_abrade',
          chosenModes: [0],
          targets: [{ type: 'card', instanceId: 'p4_nighthawk' }],
        },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_akroma', defendingPlayerId: 'p3' },
            { attackerId: 'p1_gisela', defendingPlayerId: 'p4' },
          ],
        },
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: 'p3' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_prologue' },
        pass(),
      ]);
      expect(abradeTrap.finalState.players[0].landPlaysRemaining).toBe(0);
      expect(abradeTrap.finalState.players.find((pl) => pl.id === 'p2')?.poison).toBe(9);
      const tryBastion = applyAction(abradeTrap.finalState, {
        type: 'ACTIVATE_ABILITY',
        playerId: 'p1',
        instanceId: 'p1_bastion',
        effectId: 'ext_act:2',
      });
      expect(tryBastion.ok).toBe(false);
    });

    it('brutal-15 trap: skipping Slayers’ Stronghold in Combat #2 leaves Seat 3 alive at 2 life with strictly zero Combat #3', () => {
      const p = getPuzzleById('brutal-15')!;
      const res = runLegalTrapLine(p, [
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_mtn_1' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_pln_1' },
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_sword',
          effectId: 'ext_kw:equip:3',
          targets: [{ type: 'card', instanceId: 'p1_slc' }],
        },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_slc', defendingPlayerId: 'p2' },
            { attackerId: 'p1_aurelia', defendingPlayerId: 'p4' },
          ],
        },
        pass(), // Aurelia trigger
        pass(), // declare_blockers #1
        pass(), // combat_damage #1
        pass(), // Sword trigger
        pass(), // end_of_combat #1
        pass(), // beginning_of_combat #2
        // Trap: skip Slayers' Stronghold!
        pass(), // declare_attackers #2
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_slc', defendingPlayerId: 'p3' },
            { attackerId: 'p1_aurelia', defendingPlayerId: 'p4' },
          ],
        },
        pass(), // declare_blockers #2
        pass(), // combat_damage #2 (SLC deals only 7 -> P3 at 2 life!)
        pass(), // Sword trigger #2
        pass(), // -> end_of_combat #2
        pass(), // -> postcombat_main (NO Combat #3!)
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(2);
      expect(res.finalState.step).toBe('postcombat_main');
    });

    it('brutal-16 trap: swapping Berserk onto Elder Gargaroth lets Wurmcoil Engine gain 6 Lifelink life and save Seat 4', () => {
      const p = getPuzzleById('brutal-16')!;
      const res = runLegalTrapLine(p, [
        { type: 'CAST_SPELL', playerId: 'p1', instanceId: 'p1_overrun' },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_berserk',
          targets: [{ type: 'card', instanceId: 'p1_gargaroth' }],
        },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_tbr',
          targets: [{ type: 'card', instanceId: 'p1_tyrant' }],
        },
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [
            { attackerId: 'p1_slc', defendingPlayerId: 'p2' },
            { attackerId: 'p1_tyrant', defendingPlayerId: 'p3' },
            { attackerId: 'p1_gargaroth', defendingPlayerId: 'p4' },
          ],
        },
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p4')?.life).toBe(4);
    });

    it('brutal-17 trap: casting Berserk BEFORE equipping Blackblade Reforged yields only 10 power, and spending {R} on Brute Force strands Fling', () => {
      const p = getPuzzleById('brutal-17')!;
      const res = runLegalTrapLine(p, [
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_berserk',
          targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
        },
        pass(), // 3 * 2 = 6
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_for_2' },
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_blackblade',
          effectId: 't5_blackblade_equip',
          targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
        },
        pass(), // 6 + 4 = 10 (NOT 14!)
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: 'p2' }],
        },
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
        pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: 'p1',
          attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: 'p4' }],
        },
        pass(),
        pass(),
        pass(),
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_fling',
          targets: [{ type: 'player', playerId: 'p3' }],
        },
        pass(),
      ]);
      expect(res.finalState.players.find((pl) => pl.id === 'p2')?.eliminated).toBe(false);
      expect(res.finalState.players.find((pl) => pl.id === 'p3')?.life).toBe(4);
      expect(res.finalState.players.find((pl) => pl.id === 'p4')?.life).toBe(4);

      // Trap B: Spending {R} on Brute Force leaves only 1 Mountain untapped -> cannot afford {1}{R} Fling!
      const bruteTrap = runLegalTrapLine(p, [
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: 'p1', instanceId: 'p1_for_1' },
        {
          type: 'ACTIVATE_ABILITY',
          playerId: 'p1',
          instanceId: 'p1_blackblade',
          effectId: 't5_blackblade_equip',
          targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
        },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_brute',
          targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
        },
        pass(),
        {
          type: 'CAST_SPELL',
          playerId: 'p1',
          instanceId: 'p1_berserk',
          targets: [{ type: 'card', instanceId: 'p1_aurelia' }],
        },
        pass(),
      ]);
      const tryFling = applyAction(bruteTrap.finalState, {
        type: 'CAST_SPELL',
        playerId: 'p1',
        instanceId: 'p1_fling',
        targets: [{ type: 'player', playerId: 'p3' }],
      });
      expect(tryFling.ok).toBe(false);
    });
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

      // 1. Passing priority repeatedly (including resolving cleanup hand-size discard when >7 cards) must NOT solve the puzzle
      let idleState = initial;
      for (let i = 0; i < 40; i++) {
        if (checkPuzzleOutcome(idleState, puzzle) !== 'in_progress') break;
        if (idleState.pendingChoice && idleState.pendingChoice.playerId === puzzle.player.id) {
          const minSel = idleState.pendingChoice.minSelections ?? 0;
          const selectedIds = idleState.pendingChoice.options.slice(0, minSel).map((o) => o.id);
          const cRes = applyAction(idleState, {
            type: 'RESOLVE_CHOICE',
            playerId: puzzle.player.id,
            choiceId: idleState.pendingChoice.id,
            selectedIds,
          });
          if (!cRes.ok) break;
          idleState = advanceOpponentPriority(cRes.state, puzzle.player.id).state;
          continue;
        }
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
      expect(result.stepsExecuted).toBeGreaterThan(0);
      expect(result.stepsExecuted).toBeLessThanOrEqual(puzzle.solution.length);
      const trailingSteps = puzzle.solution.slice(result.stepsExecuted);
      expect(
        trailingSteps.every((step) => step.type === 'PASS_PRIORITY'),
        `Puzzle ${puzzle.id} solved early with non-pass steps remaining`
      ).toBe(true);
      expect(result.finalState.status).toBe('finished');
      expect(result.finalState.winnerId).toBe(puzzle.player.id);
      expect(result.finalState.turnNumber).toBe(puzzle.turnNumber ?? 5);
    });
  });
});
