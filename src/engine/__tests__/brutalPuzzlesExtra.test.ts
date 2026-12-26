import { describe, expect, it } from 'vitest';
import {
  BRUTAL_PUZZLES,
  BRUTAL_PUZZLES_EXTRA,
  PUZZLE_CARD_CATALOG,
  getPuzzleById,
  getPuzzleCardLookup,
} from '@/data/puzzles';
import {
  advanceOpponentPriority,
  applyAction,
  checkPuzzleOutcome,
  createPuzzleGame,
  getLegalActions,
  verifyPuzzleSolution,
} from '@/engine';
import type { GameAction, PuzzleDefinition } from '@/types';

const CARD_LOOKUP = getPuzzleCardLookup();

const P1 = 'p1';
const P2 = 'p2';
const P3 = 'p3';
const P4 = 'p4';
const pass = (playerId = P1): GameAction => ({ type: 'PASS_PRIORITY', playerId });

function getExtraPuzzle(id: string): PuzzleDefinition {
  const found = BRUTAL_PUZZLES_EXTRA.find((p) => p.id === id);
  if (!found) throw new Error(`Missing brutal puzzle ${id}`);
  return found;
}

function runCustomLine(id: string, actions: GameAction[]) {
  const puzzle = getExtraPuzzle(id);
  return verifyPuzzleSolution({ ...puzzle, solution: actions }, CARD_LOOKUP);
}

/**
 * Execute a tempting trap line and verify EVERY SINGLE STEP executes legally
 * (`failedStepIndex === undefined`, `stepsExecuted === actions.length`) yet FAILS to solve!
 */
function runLegalTrapLine(id: string, actions: GameAction[]) {
  const res = runCustomLine(id, actions);
  expect(
    res.failedStepIndex,
    `Trap on ${id} failed illegally at step ${res.failedStepIndex}: ${res.error}`
  ).toBeUndefined();
  expect(res.stepsExecuted).toBe(actions.length);
  expect(res.outcome).not.toBe('solved');
  return res;
}

describe('Brutal Puzzles Batch 2 (brutal-18 through brutal-33)', () => {
  it('contains all 16 unique brutal puzzles (brutal-18..33) with authentic Scryfall cards, rich decoys, and zero spoiler leaks in summary', () => {
    expect(BRUTAL_PUZZLES_EXTRA.length).toBe(16);
    const expectedIds = Array.from({ length: 16 }, (_, i) => `brutal-${18 + i}`);
    expect(BRUTAL_PUZZLES_EXTRA.map((p) => p.id)).toEqual(expectedIds);

    const seenTitles = new Set<string>();
    const basicLandNames = new Set(['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes']);

    for (const p of BRUTAL_PUZZLES_EXTRA) {
      expect(p.difficulty).toBe('brutal');
      expect(p.title.trim().length).toBeGreaterThan(0);
      expect(seenTitles.has(p.title)).toBe(false);
      seenTitles.add(p.title);
      expect(p.theme.trim().length).toBeGreaterThan(0);
      expect(p.summary.trim().length).toBeGreaterThan(0);
      expect(p.objective.trim().length).toBeGreaterThan(0);
      expect(p.hint.trim().length).toBeGreaterThan(0);
      expect(p.explanation.trim().length).toBeGreaterThan(0);
      expect(p.opponents.length).toBeGreaterThanOrEqual(1);
      expect(p.solution.length).toBeGreaterThanOrEqual(3);

      // Every puzzle has substantial hand/board complexity including decoys
      const nonLandHandCount = p.player.cards.filter((c) => c.zone === 'hand').length;
      expect(nonLandHandCount, `${p.id} should have rich hand choices & decoys`).toBeGreaterThanOrEqual(5);

      // Every non-token card resolves in canonical PUZZLE_CARD_CATALOG with authentic Scryfall imagery
      const allPlacements = [...p.player.cards, ...p.opponents.flatMap((o) => o.cards)];
      for (const pl of allPlacements) {
        if (pl.isToken) continue;
        const card = PUZZLE_CARD_CATALOG[pl.cardName];
        expect(card, `${p.id} missing card "${pl.cardName}" in PUZZLE_CARD_CATALOG`).toBeDefined();
        expect(card.imageUris?.normal || card.imageUris?.small).toBeTruthy();
      }

      // Every extra puzzle is registered in unified BRUTAL_PUZZLES & getPuzzleById
      expect(getPuzzleById(p.id)).toBe(p);

      // Spoiler-free title & summary check: NEVER name any hidden card from player's hand/library or opponents' hands
      const titleLower = p.title.toLowerCase();
      const summaryLower = p.summary.toLowerCase();
      const hiddenCards = [
        ...p.player.cards.filter((c) => c.zone === 'hand' || c.zone === 'library'),
        ...p.opponents.flatMap((o) => o.cards.filter((c) => c.zone === 'hand')),
      ];
      for (const pl of hiddenCards) {
        if (pl.isToken) continue;
        const frontName = pl.cardName.split(' // ')[0].trim().toLowerCase();
        if (frontName.length >= 4 && !basicLandNames.has(frontName)) {
          expect(
            titleLower.includes(frontName),
            `${p.id} title "${p.title}" leaks hidden card "${pl.cardName}"`
          ).toBe(false);
          expect(
            summaryLower.includes(frontName),
            `${p.id} summary leaks hidden card "${pl.cardName}"`
          ).toBe(false);
        }
      }
    }

    // Unified Brutal tier has all 33 puzzles (brutal-01..brutal-33)
    expect(BRUTAL_PUZZLES.length).toBe(33);
  });

  describe.each(BRUTAL_PUZZLES_EXTRA)('Puzzle $id — $title', (puzzle) => {
    it('fails idle passing and blind alpha-striking, then solves cleanly on exact starting turn via verifyPuzzleSolution', () => {
      const initial = createPuzzleGame(puzzle, CARD_LOOKUP);
      expect(initial.status).toBe('playing');
      expect(checkPuzzleOutcome(initial, puzzle)).toBe('in_progress');

      // 1. Idle passing (auto-resolving cleanup hand-size discard if >7 cards) must NOT solve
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
      expect(checkPuzzleOutcome(idleState, puzzle)).toBe('failed_turn_ended');

      // 2. Blind alpha-striking must NOT solve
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

      // 3. Canonical solution solves cleanly on exact starting turn with no premature non-pass steps
      const res = verifyPuzzleSolution(puzzle, CARD_LOOKUP);
      const diag = [
        res.error ? `ERR: ${res.error}` : '',
        `outcome=${res.outcome}`,
        `steps=${res.stepsExecuted}/${puzzle.solution.length}`,
        `failedStep=${res.failedStepIndex}`,
        `players=${res.finalState.players.map((p) => `${p.id}:life=${p.life},poison=${p.poison},elim=${p.eliminated}`).join(' | ')}`,
        `pool=${JSON.stringify(res.finalState.players[0]?.manaPool)}`,
        `stack=${res.finalState.stack.map((s) => `${s.id}:${s.cardName}`).join(', ')}`,
      ].join('\n');
      expect(res.ok, diag).toBe(true);
      expect(res.outcome, diag).toBe('solved');
      const trailingSteps = puzzle.solution.slice(res.stepsExecuted);
      expect(
        trailingSteps.every((step) => step.type === 'PASS_PRIORITY'),
        `Puzzle ${puzzle.id} solved early with non-pass steps remaining`
      ).toBe(true);
      expect(res.finalState.winnerId).toBe(puzzle.player.id);
      expect(res.finalState.turnNumber).toBe(puzzle.turnNumber ?? 5);
    });
  });

  describe('Concrete Trap & Naive Line Assertions (All 16 Batch 2 Puzzles Proven to FAIL Legally)', () => {
    it('brutal-18 trap A: casting Reanimate on Kokusho first at 4 life immediately kills you via SBA', () => {
      const res = runLegalTrapLine('brutal-18', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(),
      ]);
      expect(res.outcome).toBe('failed_lost');
      expect(res.finalState.players[0].life).toBeLessThanOrEqual(0);
    });

    it('brutal-18 trap B: casting Languish (-4/-4) kills 2/4 Teysa while leaving 4/5 animated Kokusho alive at 0/1 (zero Kokusho triggers)', () => {
      const res = runLegalTrapLine('brutal-18', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_teysa' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_languish' },
        pass(), pass(), pass(), // Languish kills 2/4 Teysa (Bastion triggers), Kokusho survives at 0/1!
      ]);
      expect(res.finalState.cards['p1_teysa']?.zone).toBe('graveyard');
      expect(res.finalState.cards['p1_kokusho']?.zone).toBe('battlefield');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(20);
    });

    it('brutal-19 trap: casting Damnation instead of Living Death bounces off Avacyn and misses Mayhem Devil triggers', () => {
      const res = runLegalTrapLine('brutal-19', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 0 },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_damnation' },
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
    });

    it('brutal-20 trap: casting Karmic Guide BEFORE Panharmonicon misses the doubled reanimation and falls short', () => {
      const res = runLegalTrapLine('brutal-20', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_karmic' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_panh' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
        pass(), pass(), pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
    });

    it('brutal-21 trap: clamping BOTH Goblin tokens safely draws without decking out, yet burns 1 mana leaving you unable to afford Bolas’s Citadel alongside the full engine', () => {
      // Every legal step executes cleanly without deckout (library has 8 cards)
      const legalPrefix = runLegalTrapLine('brutal-21', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_clamp', effectId: 'skullclamp_equip', targets: [{ type: 'card', instanceId: 'p1_tok_1' }] },
        pass(), pass(), pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_clamp', effectId: 'skullclamp_equip', targets: [{ type: 'card', instanceId: 'p1_tok_2' }] },
        pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_plives' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatter' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
        pass(),
      ]);
      expect(legalPrefix.finalState.players[0].eliminated).toBe(false);
      // landPlaysRemaining === 0 blocks playing the drawn Swamp, and only 5 mana remains -> Bolas's Citadel ({3}{B}{B}{B} = 6) cannot be cast!
      expect(legalPrefix.finalState.players[0].landPlaysRemaining).toBe(0);
      const playDrawnSwamp = applyAction(legalPrefix.finalState, { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_lib_1' });
      expect(playDrawnSwamp.ok).toBe(false);
      const castCitadel = applyAction(legalPrefix.finalState, { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_citadel' });
      expect(castCitadel.ok).toBe(false);
    });

    it('brutal-22 trap: casting nonlegendary Spark Double on Kokusho resolves legally with zero Legend Rule deaths (opponents stay at 40)', () => {
      const res = runLegalTrapLine('brutal-22', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dseason' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_spark', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(40);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(40);
      expect(res.finalState.players.find((p) => p.id === P4)?.life).toBe(40);
    });

    it('brutal-23 trap A: skipping self-Bolt on Goblin #2 caps The Meathook Massacre at X=3 (1/4 Plunderer survives at 1/1), leaving all three opponents alive at 3 life', () => {
      const afterSweep = runLegalTrapLine('brutal-23', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bastion' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'card', instanceId: 'p1_tok_1' }] },
        pass(), pass(), pass(), pass(), pass(), // -3 each -> 27, +2 Treasures
        // Trap: skip self-Bolt on tok_2 -> only 5 mana available (Swp2, Swp3, Mtn2, +2 Treasures) -> max Meathook X=3!
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_2' },
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_35_7_43_0', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'tok_35_7_44_1', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 3 },
        pass(), pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(),
      ]);
      expect(afterSweep.finalState.stack).toHaveLength(0);
      expect(afterSweep.finalState.cards['p1_plunderer']?.zone).toBe('battlefield');
      expect(afterSweep.finalState.players.find((p) => p.id === P2)?.life).toBe(3);
      expect(afterSweep.finalState.players.find((p) => p.id === P3)?.life).toBe(3);
      expect(afterSweep.finalState.players.find((p) => p.id === P4)?.life).toBe(3);
    });

    it('brutal-23 trap B: casting Damnation instead of The Meathook Massacre misses Meathook’s death triggers, leaving all three opponents alive at 6 life', () => {
      const res = runLegalTrapLine('brutal-23', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bastion' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_damnation' },
        pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(),
      ]);
      expect(res.finalState.stack).toHaveLength(0);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(6);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(6);
      expect(res.finalState.players.find((p) => p.id === P4)?.life).toBe(6);
    });

    it('brutal-24 trap A: casting Wrath of God WITHOUT Dress Down bounces off Avacyn’s Indestructible (all opposing lock pieces survive)', () => {
      const res = runLegalTrapLine('brutal-24', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_heroic' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_wrath' },
        pass(),
      ]);
      expect(res.finalState.cards['p2_emperion']?.zone).toBe('battlefield');
      expect(res.finalState.cards['p2_avacyn']?.zone).toBe('battlefield');
      expect(res.finalState.cards['p2_norn']?.zone).toBe('battlefield');
    });

    it('brutal-24 trap B: casting Exsanguinate while Platinum Emperion is active changes P2’s life by 0', () => {
      const res = runLegalTrapLine('brutal-24', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 6 },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(12);
    });

    it('brutal-25 trap A: casting Giant Growth + Chandra’s Ignition legally WITHOUT Blood Moon kills P3 but is completely prevented by Glacial Chasm on P2', () => {
      const res = runLegalTrapLine('brutal-25', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_tomb' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_stomping', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vents', color: 'R' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_crypt', color: 'R' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(13);
      expect(res.finalState.players.find((p) => p.id === P3)?.eliminated).toBe(true);
    });

    it('brutal-25 trap B: casting Blood Moon BEFORE activating Cabal Coffers overrides Urborg and strips Coffers (CR 613.8)', () => {
      const legalPrefix = runLegalTrapLine('brutal-25', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_tomb' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vents', color: 'R' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_moon' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' }, // taps as Mountain (+1R) instead of Coffers!
      ]);
      // Every nonbasic is now a Mountain -> zero {G} available for Giant Growth!
      const castGiant = applyAction(legalPrefix.finalState, {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_giant',
        targets: [{ type: 'card', instanceId: 'p1_giga' }],
      });
      expect(castGiant.ok).toBe(false);
    });

    it('brutal-25 trap C: pumping Gigantosaurus with Rancor (+2/+0) instead of Giant Growth (+3/+3) leaves both seats at 1 life', () => {
      const res = runLegalTrapLine('brutal-25', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_tomb' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_stomping', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_rancor', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vents', color: 'R' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_moon' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_urborg', color: 'R' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_crypt', color: 'R' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(1);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(1);
    });

    it('brutal-26 trap: trying to destroy Rest in Peace and Hushbringer WITHOUT Shadowspear fails against Avacyn’s Indestructible', () => {
      const res = runLegalTrapLine('brutal-26', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_claim', targets: [{ type: 'card', instanceId: 'p2_rip' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_hush' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
        pass(),
      ]);
      expect(res.finalState.cards['p2_rip']?.zone).toBe('battlefield');
      expect(res.finalState.cards['p2_hush']?.zone).toBe('battlefield');
      // Rest in Peace exiled Gray Merchant instead of putting it into the graveyard!
      expect(res.finalState.cards['p1_gary']?.zone).toBe('exile');
    });

    it('brutal-27 trap A: casting BOTH Prologue to Phyresis & Contentious Plan legally at 9 poison is completely blocked by Solemnity', () => {
      const res = runLegalTrapLine('brutal-27', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cplan' },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.poison).toBe(9);
      expect(res.finalState.players.find((p) => p.id === P3)?.poison).toBe(9);
    });

    it('brutal-27 trap B: pumping Marit Lage with Rancor (+2/+0) leaves both opponents alive at 1 life', () => {
      const res = runLegalTrapLine('brutal-27', [
        { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_depths' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_rancor', targets: [{ type: 'card', instanceId: 'tok_marit_1_35' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'tok_marit_1_35' }] },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(1);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(1);
    });

    it('brutal-28 trap A: casting Entomb BEFORE killing Dauthi Voidwalker exiles Gray Merchant with a void counter', () => {
      const res = runLegalTrapLine('brutal-28', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
        pass(),
      ]);
      expect(res.finalState.cards['p1_gary']?.zone).toBe('exile');
    });

    it('brutal-28 trap B: reanimating Gray Merchant while Elesh Norn, Mother of Machines lives suppresses all ETB drain', () => {
      const res = runLegalTrapLine('brutal-28', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_arbiter' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'card', instanceId: 'p2_voidwalker' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
        pass(), pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(12);
    });

    it('brutal-29 trap: chaining High Tide + rituals + untaps WITHOUT Birgi caps Exsanguinate at X=19 (5 short of 24)', () => {
      const res = runLegalTrapLine('brutal-29', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ht' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_fs' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p3_gargaroth' }] },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'B' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'B' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        // Total mana without Birgi = 21 -> max Exsanguinate X=19!
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 19 },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(5);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(5);
    });

    it('brutal-30 trap A: reversing the Storm finisher order (Grapeshot first, Tendrils second) leaves P3 alive at 1 life', () => {
      const p30 = getExtraPuzzle('brutal-30');
      const tendrilsIdx = p30.solution.findIndex(
        (a) => a.type === 'CAST_SPELL' && a.instanceId === 'p1_tendrils'
      );
      const prefix = p30.solution.slice(0, tendrilsIdx);
      const res = runLegalTrapLine('brutal-30', [
        ...prefix,
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grape', targets: [{ type: 'player', playerId: P3 }] },
        pass(), pass(), pass(), pass(), pass(), // Storm 4 -> 5 Grapeshot -> P3 survives at 1!
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tendrils', targets: [{ type: 'player', playerId: P2 }] },
        pass(), pass(), pass(), pass(), pass(), pass(), // Storm 5 -> 6 Tendrils kills P2, P3 still at 1!
      ]);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(1);
    });

    it('brutal-30 trap B: skipping Evolving Wilds leaves graveyard at 6 (< 7 Threshold), stranding you 2 mana short of casting both finishers', () => {
      const legalPrefix = runLegalTrapLine('brutal-30', [
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(), // GY=3
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' }, // GY=4
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_2' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' }, // GY=5
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_desp' }, // GY=6 (< 7!)
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cr' }, // NO Threshold -> only +3B (total pool: 6 mana!)
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tendrils', targets: [{ type: 'player', playerId: P2 }] },
        pass(), pass(), pass(), pass(), pass(), // P2 dies, only 1 mana left in pool!
      ]);
      // Pod Rival still at 6 life, and Grand Arbiter keeps Grapeshot at {2}{R} (3 mana) with only 1 mana left!
      expect(legalPrefix.finalState.players.find((p) => p.id === P3)?.life).toBe(6);
      const tryGrape = applyAction(legalPrefix.finalState, {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_grape',
        targets: [{ type: 'player', playerId: P3 }],
      });
      expect(tryGrape.ok).toBe(false);
    });

    it('brutal-31 trap A: exiling Gigantosaurus BEFORE Rhox Faithmender drains only 40 instead of 80', () => {
      const res = runLegalTrapLine('brutal-31', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_helm' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_4' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bond' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titanic', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swords', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(), pass(), // +20 life -> Vito (-20) + Sanguine Bond (-20) -> P2 at 40!
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(40);
    });

    it('brutal-31 trap B: skipping Helm of Awakening runs 1 mana short (forcing you to skip Brute Force, draining only 68 < 80)', () => {
      const res = runLegalTrapLine('brutal-31', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pln_1' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_faith' }, // full {3}{W} = 4 mana!
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_4' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_5' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_6' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bond' }, // full {3}{B}{B} = 5 mana!
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titanic', targets: [{ type: 'card', instanceId: 'p1_giga' }] }, // full {1}{G} uses remaining Forest + Mountain, saving Plains #2!
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swords', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(), pass(), // 17/17 -> +34 life -> Vito (-34) + Sanguine Bond (-34) = 68 -> P2 survives at 12!
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(12);
    });

    it('brutal-32 trap: cracking Lotus Petal directly (without Parallel Lives self-Offering) caps Exsanguinate at X=8 (leaving both 10-life seats at 2)', () => {
      const res = runLegalTrapLine('brutal-32', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
        pass(), // P2 lets Petal resolve
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(), // P2 taps both Islands to Counterspell Dark Ritual (stk_11_p2_cs)!
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swan', targets: [{ type: 'stack', stackItemId: 'stk_11_p2_cs' }] },
        pass(), // Swan Song counters Counterspell!
        pass(), // Dark Ritual resolves (+3B)
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2' },
        // Max total mana = 3B + 1B + 2C + 3C + 1U = 10 -> max Exsanguinate X=8!
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 8 },
        pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(2);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(2);
    });

    it('brutal-33 trap: skipping Gigantosaurus before Overwhelming Stampede falls short across all three seats', () => {
      const res = runLegalTrapLine('brutal-33', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_3' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_steelleaf' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_4' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_5' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_6' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_baloth' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_hoof' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stampede' },
        pass(),
        pass(), pass(),
        {
          type: 'DECLARE_ATTACKERS',
          playerId: P1,
          attackers: [
            { attackerId: 'p1_hoof', defendingPlayerId: P2 },
            { attackerId: 'p1_gargaroth', defendingPlayerId: P3 },
            { attackerId: 'p1_akroma', defendingPlayerId: P4 },
          ],
        },
        pass(), pass(), pass(), pass(), pass(),
      ]);
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBeGreaterThan(0);
      expect(res.finalState.players.find((p) => p.id === P4)?.life).toBeGreaterThan(0);
    });
  });
});
