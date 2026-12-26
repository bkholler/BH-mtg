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

      // Spoiler-free summary check: NEVER name any key card from player's hand or library in summary
      const summaryLower = p.summary.toLowerCase();
      for (const pl of p.player.cards) {
        if (pl.zone === 'hand' || pl.zone === 'library') {
          const frontName = pl.cardName.split(' // ')[0].trim().toLowerCase();
          if (frontName.length >= 4 && !basicLandNames.has(frontName)) {
            expect(
              summaryLower.includes(frontName),
              `${p.id} summary leaks hand/library card "${pl.cardName}"`
            ).toBe(false);
          }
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

  describe('Concrete Trap & Naive Line Assertions (20+ tempting wrong lines proven to FAIL)', () => {
    it('brutal-18 trap A: casting Reanimate on Kokusho first at 4 life immediately kills you via SBA', () => {
      const res = runCustomLine('brutal-18', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(),
      ]);
      expect(res.outcome).toBe('failed_lost');
      expect(res.finalState.players[0].life).toBeLessThanOrEqual(0);
    });

    it('brutal-18 trap B: casting Toxic Deluge (X=5) instead of Infernal Grasp kills Teysa early and leaves opponents at 5 life', () => {
      const res = runCustomLine('brutal-18', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_teysa' },
        pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
        pass(), pass(), pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanim', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_deluge', xValue: 5 },
        pass(), pass(), pass(), pass(), pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
    });

    it('brutal-19 trap: casting Damnation instead of Living Death bounces off Avacyn and misses Mayhem Devil triggers', () => {
      const res = runCustomLine('brutal-19', [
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
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
    });

    it('brutal-20 trap: casting Karmic Guide BEFORE Panharmonicon misses the doubled reanimation and falls short', () => {
      const res = runCustomLine('brutal-20', [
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
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
    });

    it('brutal-21 trap: clamping BOTH Goblin tokens leaves fewer than 10 expendable tokens for Bolas’s Citadel', () => {
      const res = runCustomLine('brutal-21', [
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_clamp', effectId: 'skullclamp_equip', targets: [{ type: 'card', instanceId: 'p1_tok_1' }] },
        pass(), pass(), pass(), pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_clamp', effectId: 'skullclamp_equip', targets: [{ type: 'card', instanceId: 'p1_tok_2' }] },
        pass(), pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_plives' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatter' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_devil' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
        pass(),
      ]);
      // Clamping the 2nd Goblin spent 1 extra mana so Krenko's Command cannot even be cast!
      expect(res.ok).toBe(false);
      expect(res.outcome).not.toBe('solved');
    });

    it('brutal-22 trap: casting nonlegendary Spark Double on Kokusho never triggers the Legend Rule (opponents stay at 40)', () => {
      const res = runCustomLine('brutal-22', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dseason' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_teysa' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_spark', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(40);
    });

    it('brutal-23 trap: casting Damnation instead of The Meathook Massacre misses Meathook drain and leaves all 3 opponents alive', () => {
      const res = runCustomLine('brutal-23', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_marionette' },
        pass(), pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
        pass(), pass(), pass(), pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
        pass(), pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_damnation' },
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
    });

    it('brutal-24 trap A: casting Wrath of God WITHOUT Dress Down bounces off Avacyn’s Indestructible (all opposing lock pieces survive)', () => {
      const res = runCustomLine('brutal-24', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_heroic' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_wrath' },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.cards['p2_emperion']?.zone).toBe('battlefield');
      expect(res.finalState.cards['p2_avacyn']?.zone).toBe('battlefield');
      expect(res.finalState.cards['p2_norn']?.zone).toBe('battlefield');
    });

    it('brutal-24 trap B: casting Exsanguinate while Platinum Emperion is active changes P2’s life by 0', () => {
      const res = runCustomLine('brutal-24', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 6 },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(12);
    });

    it('brutal-25 trap A: casting Giant Growth + Chandra’s Ignition WITHOUT Blood Moon is completely prevented by Glacial Chasm', () => {
      const res = runCustomLine('brutal-25', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_tomb' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_stomping', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vents', color: 'R' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(13);
    });

    it('brutal-25 trap B: casting Blood Moon BEFORE activating Cabal Coffers overrides Urborg and strips Coffers (CR 613.8)', () => {
      const res = runCustomLine('brutal-25', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_tomb' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vents', color: 'R' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_moon' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_coffers' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      ]);
      expect(res.ok).toBe(false);
      expect(res.outcome).not.toBe('solved');
    });

    it('brutal-26 trap: trying to destroy Rest in Peace and Hushbringer WITHOUT Shadowspear fails against Avacyn’s Indestructible', () => {
      const res = runCustomLine('brutal-26', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_claim', targets: [{ type: 'card', instanceId: 'p2_rip' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_hush' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.cards['p2_rip']?.zone).toBe('battlefield');
      expect(res.finalState.cards['p2_hush']?.zone).toBe('battlefield');
      // Rest in Peace exiled Gray Merchant instead of putting it into the graveyard!
      expect(res.finalState.cards['p1_gary']?.zone).toBe('exile');
    });

    it('brutal-27 trap A: casting Prologue to Phyresis & Contentious Plan at 9 poison is completely blocked by Solemnity', () => {
      const res = runCustomLine('brutal-27', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cplan' },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.poison).toBe(9);
      expect(res.finalState.players.find((p) => p.id === P3)?.poison).toBe(9);
    });

    it('brutal-27 trap B: pumping Marit Lage with Might of Old Krosa (+2/+2) leaves both opponents alive at 1 life', () => {
      const res = runCustomLine('brutal-27', [
        { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_depths' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_krosa', targets: [{ type: 'card', instanceId: 'tok_marit_1_35' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'tok_marit_1_35' }] },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(1);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(1);
    });

    it('brutal-28 trap A: casting Entomb BEFORE killing Dauthi Voidwalker exiles Gray Merchant with a void counter', () => {
      const res = runCustomLine('brutal-28', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
        pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.cards['p1_gary']?.zone).toBe('exile');
    });

    it('brutal-28 trap B: reanimating Gray Merchant while Elesh Norn, Mother of Machines lives suppresses all ETB drain', () => {
      const res = runCustomLine('brutal-28', [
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
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBe(12);
    });

    it('brutal-29 trap: chaining High Tide + rituals + untaps WITHOUT Goblin Electromancer leaves you 4 mana short of lethal X=23', () => {
      const res = runCustomLine('brutal-29', [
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
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 23 },
        pass(),
      ]);
      // Without Electromancer's 6-mana cumulative discount, Exsanguinate X=23 cannot be afforded!
      expect(res.ok).toBe(false);
      expect(res.outcome).not.toBe('solved');
    });

    it('brutal-30 trap: reversing the Storm finisher order (Grapeshot first, Tendrils second) leaves P3 alive at 1 life', () => {
      const p30 = getExtraPuzzle('brutal-30');
      const tendrilsIdx = p30.solution.findIndex(
        (a) => a.type === 'CAST_SPELL' && a.instanceId === 'p1_tendrils'
      );
      const prefix = p30.solution.slice(0, tendrilsIdx);
      const res = runCustomLine('brutal-30', [
        ...prefix,
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_grape', targets: [{ type: 'player', playerId: P3 }] },
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tendrils', targets: [{ type: 'player', playerId: P2 }] },
        pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(),
      ]);
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBe(1);
    });

    it('brutal-31 trap A: exiling Gigantosaurus BEFORE Rhox Faithmender leaves you short of 101 life so firing twice kills YOU', () => {
      const res = runCustomLine('brutal-31', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_helm' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titanic', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swords', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_res', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P2 }] },
        pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_res', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P3 }] },
      ]);
      expect(res.ok).toBe(false);
      expect(res.outcome).not.toBe('solved');
    });

    it('brutal-31 trap B: destroying Helm of Awakening with Nature’s Claim BEFORE Rhox Faithmender costs you the discount', () => {
      const res = runCustomLine('brutal-31', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_helm' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_claim', targets: [{ type: 'card', instanceId: 'p1_helm' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_faith' },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_giant', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titanic', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_brute', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
        pass(), pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_swords', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      ]);
      expect(res.ok).toBe(false);
      expect(res.outcome).not.toBe('solved');
    });

    it('brutal-32 trap: cracking Lotus Petal directly (without self-Offering) leaves you short of X=8 Exsanguinate', () => {
      const res = runCustomLine('brutal-32', [
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
        pass(),
        { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_petal', effectId: 'ext_act:1', manaColorChoice: 'B' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dr' },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 8 },
      ]);
      expect(res.ok).toBe(false);
      expect(res.outcome).not.toBe('solved');
    });

    it('brutal-33 trap: skipping Gigantosaurus before Overwhelming Stampede falls 4 damage short on all three seats', () => {
      const res = runCustomLine('brutal-33', [
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_1' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_2' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_3' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_steelleaf' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_for_4' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_llanowar' },
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mystic' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_baloth' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
        pass(),
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dramatic' },
        pass(),
        { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_lotus', color: 'G' },
        { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_finale', xValue: 8 },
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
      expect(res.outcome).not.toBe('solved');
      expect(res.finalState.players.find((p) => p.id === P2)?.life).toBeGreaterThan(0);
      expect(res.finalState.players.find((p) => p.id === P3)?.life).toBeGreaterThan(0);
      expect(res.finalState.players.find((p) => p.id === P4)?.life).toBeGreaterThan(0);
    });
  });
});
