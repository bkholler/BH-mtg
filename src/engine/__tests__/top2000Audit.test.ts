import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CardData, CompiledCardEffect, GameState, StackItem, TriggerCondition } from '@/types';
import { SAMPLE_CARDS_BY_NAME } from '@/data';
import { compileCard } from '../compiler';
import {
  COMMANDERS_TOP1000_NAMES,
  getCommandersTop1000Effects,
} from '../commandersTop1000';
import {
  COMMANDERS_TOP2000_NAMES,
  getCommandersTop2000Effects,
} from '../commandersTop2000';
import { executeDynamicScriptedHandler } from '../dynamicRuntime';
import { drawCardsForPlayer, fireTriggers } from '../effects';
import { createGame, getLegalActions } from '../reducer';
import { executeExtendedScriptedHandler } from '../runtimeHandlers';
import { getScriptedStapleEffects, getScriptedStapleNames } from '../staples';
import {
  EXTRA_SCRIPTED_STAPLE_NAMES,
  getExtraScriptedStapleEffects,
} from '../staplesExtra';
import { TOP500_STAPLE_NAMES, getTop500StapleEffects } from '../staplesTop500';
import { TOP2000_STAPLE_NAMES, getTop2000StapleEffects } from '../staplesTop2000';
import {
  advanceToStep,
  CARDS,
  keepAllHands,
  makeCard,
  makeSimpleDeck,
  mustApply,
} from './testHelpers';

/** Exact `case` handlers inside `src/engine/effects.ts` (`executeScriptedHandler`). */
const CORE_EFFECTS_HANDLER_IDS = new Set<string>([
  'swords_to_plowshares',
  'path_to_exile',
  'cultivate',
  'farseek',
  'beast_within',
  'generous_gift',
  'destroy_artifact_or_enchantment',
  'chaos_warp',
  'cyclonic_rift',
  'brainstorm',
  'rhystic_study',
  'smothering_tithe',
  'eternal_witness',
  'aurelia_attacks',
  'meren_experience',
  'meren_end_step',
  'niv_mizzet_ping',
  'niv_mizzet_spell_draw',
  'act_of_treason',
  'gain_control_creature_eot',
  'gain_control_creature',
  'gain_control_permanent',
  'gain_control_nonland_permanent',
  'agent_of_treachery',
  'control_magic',
  'evoke_sacrifice',
]);

const VALID_TRIGGERS = new Set<TriggerCondition>([
  'etb',
  'dies',
  'leaves_battlefield',
  'attacks',
  'deals_combat_damage_to_player',
  'upkeep',
  'end_step',
  'cast_spell',
  'landfall',
  'draw_card',
  'gain_life',
  'beginning_of_combat',
  'draw_step',
  'sacrifice',
  'discard',
  'becomes_target',
  'tap_for_mana',
  'counters_put',
  'lose_life',
  'precombat_main',
  'postcombat_main',
]);

interface RegistrySpec {
  readonly name: string;
  readonly names: readonly string[];
  readonly lookup: (card: CardData) => CompiledCardEffect[] | null;
}

const ALL_SIX_REGISTRIES: readonly RegistrySpec[] = [
  { name: 'staples.ts', names: getScriptedStapleNames(), lookup: getScriptedStapleEffects },
  { name: 'staplesExtra.ts', names: EXTRA_SCRIPTED_STAPLE_NAMES, lookup: getExtraScriptedStapleEffects },
  { name: 'staplesTop500.ts', names: TOP500_STAPLE_NAMES, lookup: getTop500StapleEffects },
  { name: 'staplesTop2000.ts', names: TOP2000_STAPLE_NAMES, lookup: getTop2000StapleEffects },
  { name: 'commandersTop1000.ts', names: COMMANDERS_TOP1000_NAMES, lookup: getCommandersTop1000Effects },
  { name: 'commandersTop2000.ts', names: COMMANDERS_TOP2000_NAMES, lookup: getCommandersTop2000Effects },
];

function setupAuditGame(p1Extras: CardData[] = [], p2Extras: CardData[] = []): GameState {
  const p1Deck = makeSimpleDeck('AuditP1', CARDS.aesi, [
    { card: CARDS.plains, quantity: 6 },
    { card: CARDS.island, quantity: 6 },
    { card: CARDS.swamp, quantity: 6 },
    { card: CARDS.mountain, quantity: 6 },
    { card: CARDS.forest, quantity: 6 },
    { card: CARDS.solRing, quantity: 2 },
    { card: CARDS.grizzlyBears, quantity: 6 },
    ...p1Extras.map((card) => ({ card, quantity: 1 })),
  ]);
  const p2Deck = makeSimpleDeck('AuditP2', CARDS.aurelia, [
    { card: CARDS.plains, quantity: 8 },
    { card: CARDS.mountain, quantity: 8 },
    { card: CARDS.serraAngel, quantity: 3 },
    { card: CARDS.grizzlyBears, quantity: 4 },
    { card: CARDS.solRing, quantity: 2 },
    ...p2Extras.map((card) => ({ card, quantity: 1 })),
  ]);

  let state = createGame({
    players: [
      { id: 'p1', uid: 'u1', name: 'Alice', deck: p1Deck },
      { id: 'p2', uid: 'u2', name: 'Bob', deck: p2Deck },
    ],
    rngSeed: 202604,
  });
  state = keepAllHands(state);
  state = advanceToStep(state, 'precombat_main', 1);

  for (const pid of ['p1', 'p2']) {
    const owned = Object.values(state.cards).filter((c) => c.ownerId === pid && c.zone === 'library');
    const cBear = owned.find((c) => c.card.name === 'Grizzly Bears');
    const cSol = owned.find((c) => c.card.name === 'Sol Ring');
    const cLand = owned.find((c) => c.card.typeLine.includes('Land'));
    const cGy = owned.find((c) => c.card.name === 'Grizzly Bears' && c.instanceId !== cBear?.instanceId);
    for (const c of [cBear, cSol, cLand].filter((x): x is NonNullable<typeof x> => Boolean(x))) {
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: pid,
        instanceId: c.instanceId,
        toZone: 'battlefield',
      });
    }
    if (cGy) {
      state = mustApply(state, {
        type: 'MANUAL_MOVE_CARD',
        playerId: pid,
        instanceId: cGy.instanceId,
        toZone: 'graveyard',
      });
    }
  }
  return state;
}

describe('Top-2,000 Adversarial QA Audit — Permanent CI Invariants', () => {
  it('enforces zero duplicate card names, zero cross-registry collisions, zero duplicate effect IDs, and strict Honest Tier Integrity across all 6 registries', () => {
    const globalNames = new Map<string, string>();
    const globalEffectIds = new Map<string, string>();
    const defects: string[] = [];

    for (const reg of ALL_SIX_REGISTRIES) {
      expect(reg.names.length, `${reg.name} should be non-empty`).toBeGreaterThan(0);
      const localSeen = new Set<string>();

      for (const rawName of reg.names) {
        const key = rawName.trim().toLowerCase();
        if (localSeen.has(key)) {
          defects.push(`Duplicate card name "${rawName}" inside ${reg.name}`);
        }
        localSeen.add(key);

        const existingOwner = globalNames.get(key);
        if (existingOwner) {
          defects.push(`Cross-registry collision "${rawName}" (${existingOwner} vs ${reg.name})`);
        } else {
          globalNames.set(key, reg.name);
        }

        const effects = reg.lookup(makeCard({ name: rawName }));
        if (!effects || effects.length === 0) {
          defects.push(`Empty/null lookup for "${rawName}" in ${reg.name}`);
          continue;
        }

        for (const eff of effects) {
          const prevEffOwner = globalEffectIds.get(eff.id);
          if (prevEffOwner) {
            defects.push(`Duplicate effect.id "${eff.id}" (${prevEffOwner} vs ${reg.name}:${rawName})`);
          } else {
            globalEffectIds.set(eff.id, `${reg.name}:${rawName}`);
          }

          if (eff.tier !== 'scripted' && eff.tier !== 'partial' && eff.tier !== 'manual') {
            defects.push(`Invalid tier "${eff.tier}" on ${reg.name}:${rawName} (${eff.id})`);
          }
          if (eff.timing === 'static' && eff.activationCost) {
            defects.push(`Static effect has activationCost on ${reg.name}:${rawName} (${eff.id})`);
          }
          if (!eff.actions || eff.actions.length === 0) {
            defects.push(`Empty actions[] on ${reg.name}:${rawName} (${eff.id})`);
          }
          const isSagaChapter = eff.id.startsWith('saga_ch_') || /_ch\d+_/.test(eff.id);
          if (eff.timing === 'triggered') {
            if (eff.trigger && !VALID_TRIGGERS.has(eff.trigger)) {
              defects.push(`Invalid trigger "${eff.trigger}" on ${reg.name}:${rawName} (${eff.id})`);
            }
            if (!eff.trigger && eff.tier === 'scripted' && !isSagaChapter) {
              defects.push(`Scripted triggered effect missing TriggerCondition on ${reg.name}:${rawName} (${eff.id})`);
            }
          }
          const hasManualFallback = eff.actions.some((a) => a.type === 'manual_fallback');
          if (eff.tier === 'scripted' && hasManualFallback) {
            defects.push(`Forbidden manual_fallback inside scripted effect ${reg.name}:${rawName} (${eff.id})`);
          }
          if ((eff.tier === 'manual' || eff.tier === 'partial') && !hasManualFallback) {
            defects.push(`Tier "${eff.tier}" missing manual_fallback on ${reg.name}:${rawName} (${eff.id})`);
          }
        }
      }
    }

    expect(globalNames.size).toBeGreaterThanOrEqual(3000);
    expect(defects, `Registry integrity defects:\n${defects.slice(0, 25).join('\n')}`).toEqual([]);
  });

  it('blocks off-battlefield abilities (Channel/Cycling/Ninjutsu/Eminence/Flashback/Escape/Unearth/GY-self) and Planeswalker loyalty abilities from leaking as timing: activated', () => {
    const leaks: string[] = [];

    const checkEffects = (sourceLabel: string, cardName: string, effects: CompiledCardEffect[]) => {
      const escName = cardName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const shortName = cardName.split(',')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const discardSelfRe = new RegExp(`discard\\s+(?:${escName}|${shortName}|~|this card)\\b`, 'i');
      const exileSelfFromGyRe = new RegExp(
        `exile\\s+(?:${escName}|${shortName}|~|this card)\\s+from\\s+your\\s+graveyard`,
        'i'
      );
      const activateFromGyRe =
        /activate\s+only\s+if\s+[^.]*\s+in\s+your\s+graveyard|activate\s+only\s+from\s+your\s+graveyard/i;
      const offBfKwRe =
        /\b(channel|cycling|plainscycling|islandcycling|swampcycling|mountaincycling|forestcycling|landcycling|wizardcycling|ninjutsu|commander ninjutsu|eminence|flashback|escape|unearth|eternalize|embalm|encore|bloodrush|transmute|forecast|suspend|foretell|plot|reinforce|scavenge)\b/i;

      for (const eff of effects) {
        if (eff.timing !== 'activated') continue;
        const desc = (eff.description ?? '').trim();
        const costPart = desc.includes(':') ? desc.split(':')[0] : desc;

        // Planeswalker loyalty abilities MUST NOT use timing: 'activated' unless gated via `ext_loyalty:`
        if (/^(?:[+\-−](?:\d+|X)|0):/i.test(desc) && !eff.id.startsWith('ext_loyalty:')) {
          leaks.push(`PW loyalty as activated: ${sourceLabel}:${cardName} (${eff.id}) "${desc.slice(0, 70)}"`);
        }

        // Off-battlefield zone abilities MUST NEVER use timing: 'activated'
        if (
          discardSelfRe.test(costPart) ||
          exileSelfFromGyRe.test(costPart) ||
          activateFromGyRe.test(desc) ||
          offBfKwRe.test(costPart)
        ) {
          leaks.push(`Off-BF activated leak: ${sourceLabel}:${cardName} (${eff.id}) "${desc.slice(0, 70)}"`);
        }

        // Zero-cost Station abilities must not allow free infinite charge counters
        if (/^station\b/i.test(desc) && !eff.activationCost) {
          leaks.push(`Free Station activated loop: ${sourceLabel}:${cardName} (${eff.id})`);
        }
      }
    };

    for (const reg of ALL_SIX_REGISTRIES) {
      for (const rawName of reg.names) {
        const effs = reg.lookup(makeCard({ name: rawName }));
        if (effs) checkEffects(reg.name, rawName, effs);
      }
    }
    for (const sampleCard of Object.values(SAMPLE_CARDS_BY_NAME)) {
      checkEffects('SAMPLE_DECKS', sampleCard.name, compileCard(sampleCard).effects);
    }

    expect(leaks, `Activated ability leaks:\n${leaks.slice(0, 25).join('\n')}`).toEqual([]);

    // Live CR 606 regression check: Elspeth, Sun's Champion CANNOT activate twice in one turn via getLegalActions!
    const elspeth = makeCard({
      name: "Elspeth, Sun's Champion",
      manaCost: '{4}{W}{W}',
      cmc: 6,
      typeLine: 'Legendary Planeswalker — Elspeth',
      oracleText:
        '+1: Create three 1/1 white Soldier creature tokens.\n−3: Destroy all creatures with power 4 or greater.\n−7: You get an emblem with "Creatures you control get +2/+2 and have flying."',
      colors: ['W'],
      colorIdentity: ['W'],
      loyalty: '4',
    });
    let state = setupAuditGame([elspeth]);
    const elspethId = Object.keys(state.cards).find((id) => state.cards[id].card.name === "Elspeth, Sun's Champion")!;
    state = mustApply(state, { type: 'MANUAL_MOVE_CARD', playerId: 'p1', instanceId: elspethId, toZone: 'battlefield' });
    state.cards[elspethId].counters['loyalty'] = 4;

    expect(getLegalActions(state, 'p1').activatablePermanentIds).toContain(elspethId);
    state = mustApply(state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: elspethId, abilityIndex: 0 });
    // After activating +1 once this turn, Elspeth MUST NOT remain in activatablePermanentIds!
    expect(getLegalActions(state, 'p1').activatablePermanentIds).not.toContain(elspethId);
  });

  it('executes 100% of scripted_handler IDs across all 6 registries, nested v4:multi/v4:cond, and bundled decks with zero unhandled IDs, zero crashes, zero NaNs, and strict fail-closed rejection', () => {
    const scriptIdOwners = new Map<string, string>();
    const collectScriptIds = (owner: string, effects: CompiledCardEffect[]) => {
      const addNested = (sid: string, src: string) => {
        if (!scriptIdOwners.has(sid)) scriptIdOwners.set(sid, src);
        if (sid.startsWith('v4:multi:')) {
          for (const seg of sid.slice('v4:multi:'.length).split(';;')) {
            const t = seg.trim();
            if (t) addNested(t, `${src} [multi]`);
          }
        } else if (sid.startsWith('v4:cond:')) {
          const rest = sid.slice('v4:cond:'.length);
          const idx = rest.indexOf(':');
          if (idx > 0) {
            const inner = rest.slice(idx + 1).trim();
            if (inner) addNested(inner, `${src} [cond]`);
          }
        }
      };

      for (const eff of effects) {
        for (const act of eff.actions) {
          if (act.type === 'scripted_handler') {
            addNested(act.scriptId, owner);
          }
        }
      }
    };

    for (const reg of ALL_SIX_REGISTRIES) {
      for (const rawName of reg.names) {
        const effs = reg.lookup(makeCard({ name: rawName }));
        if (effs) collectScriptIds(`${reg.name}:${rawName}`, effs);
      }
    }
    for (const sampleCard of Object.values(SAMPLE_CARDS_BY_NAME)) {
      collectScriptIds(`SAMPLE:${sampleCard.name}`, compileCard(sampleCard).effects);
    }

    const baseState = setupAuditGame();
    const cb = {
      drawCards: drawCardsForPlayer,
      fireTrigger: (
        st: GameState,
        cond: 'etb' | 'dies' | 'landfall' | 'gain_life',
        ctx: { sourceInstanceId?: string; actorPlayerId?: string },
        evs: string[]
      ) => fireTriggers(st, cond, ctx, evs),
    };

    const unhandled: string[] = [];
    const crashes: string[] = [];
    const corruptions: string[] = [];

    for (const [scriptId, owner] of scriptIdOwners) {
      if (CORE_EFFECTS_HANDLER_IDS.has(scriptId)) continue;

      const probe = structuredClone(baseState);
      const srcId = Object.keys(probe.cards).find(
        (id) => probe.cards[id].ownerId === 'p1' && probe.cards[id].zone === 'battlefield'
      )!;
      const oppCreature = Object.keys(probe.cards).find(
        (id) =>
          probe.cards[id].ownerId === 'p2' &&
          probe.cards[id].zone === 'battlefield' &&
          probe.cards[id].card.typeLine.includes('Creature')
      );
      const stackItem: StackItem = {
        id: 'stk_audit_probe',
        kind: 'spell',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: owner.split(':').pop() ?? 'Audit Card',
        targets: oppCreature ? [{ type: 'card', instanceId: oppCreature }] : [],
        xValue: 2,
        automationTier: 'scripted',
        createdAtTurn: 1,
      };
      const events: string[] = [];

      try {
        const okExt = executeExtendedScriptedHandler(probe, scriptId, stackItem, events, cb);
        const okDyn = okExt ? true : executeDynamicScriptedHandler(probe, scriptId, stackItem, events, cb);
        if (!okDyn) {
          unhandled.push(`${scriptId} (${owner})`);
          continue;
        }
        for (const p of probe.players) {
          if (!Number.isFinite(p.life) || !Number.isFinite(p.poison)) {
            corruptions.push(`Non-finite life/poison after ${scriptId} (${owner})`);
          }
          for (const [mk, mv] of Object.entries(p.manaPool)) {
            if (!Number.isFinite(mv)) {
              corruptions.push(`Non-finite manaPool.${mk} after ${scriptId} (${owner})`);
            }
          }
        }
        for (const c of Object.values(probe.cards)) {
          if (
            !Number.isFinite(c.tempPowerMod) ||
            !Number.isFinite(c.tempToughnessMod) ||
            !Number.isFinite(c.powerMod) ||
            !Number.isFinite(c.toughnessMod) ||
            !Number.isFinite(c.damageMarked)
          ) {
            corruptions.push(`Non-finite card stats after ${scriptId} (${owner})`);
          }
        }
      } catch (err) {
        crashes.push(`${scriptId} (${owner}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    expect(scriptIdOwners.size).toBeGreaterThanOrEqual(800);
    expect(unhandled, `Unhandled scriptIds:\n${unhandled.slice(0, 20).join('\n')}`).toEqual([]);
    expect(crashes, `Handler crashes:\n${crashes.slice(0, 20).join('\n')}`).toEqual([]);
    expect(corruptions, `NaN/Infinity corruptions:\n${corruptions.slice(0, 20).join('\n')}`).toEqual([]);

    // Fail-closed invariant: bogus/typo/unimplemented static scriptIds MUST return false!
    const bogusIds = [
      'v4:totally_fake_handler:123',
      'totally_bogus_script_id',
      'v4:unknown_prefix',
      'v4:multi:v4:totally_fake_a;;v4:totally_fake_b',
      'v4:cond:own_turn:v4:totally_fake_inner',
      'v4:cond:metalcraft:v4:totally_fake_inner',
      'v4:static:bogus_static_kind:foo',
      'v4:static:ability:unimplemented_placeholder_xyz',
      'static_engine:unimplemented_placeholder_xyz',
    ];
    for (const bid of bogusIds) {
      const probe = structuredClone(baseState);
      const srcId = Object.keys(probe.cards).find(
        (id) => probe.cards[id].ownerId === 'p1' && probe.cards[id].zone === 'battlefield'
      )!;
      const si: StackItem = {
        id: 'stk_bogus',
        kind: 'spell',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Bogus',
        targets: [],
        automationTier: 'scripted',
        createdAtTurn: 1,
      };
      expect(executeExtendedScriptedHandler(probe, bid, si, [], cb), `ext fail-closed: ${bid}`).toBe(false);
      expect(executeDynamicScriptedHandler(probe, bid, si, [], cb), `dyn fail-closed: ${bid}`).toBe(false);
    }
  });

  it('wires supported Commander TriggerConditions cleanly (Marneus Calgar, Kambal, Edric, Gix, Vraan, Fumulus, Deekah, Aang)', () => {
    const expectedTriggers: ReadonlyArray<readonly [string, TriggerCondition]> = [
      ['Marneus Calgar', 'etb'],
      ['Kambal, Profiteering Mayor', 'etb'],
      ['Satoru, the Infiltrator', 'etb'],
      ['Celes, Rune Knight', 'etb'],
      ['Edric, Spymaster of Trest', 'deals_combat_damage_to_player'],
      ['Gix, Yawgmoth Praetor', 'deals_combat_damage_to_player'],
      ['Grazilaxx, Illithid Scholar', 'deals_combat_damage_to_player'],
      ['Alela, Cunning Conqueror', 'deals_combat_damage_to_player'],
      ['Olivia, Opulent Outlaw', 'deals_combat_damage_to_player'],
      ['Vraan, Executioner Thane', 'dies'],
      ['Éomer, Marshal of Rohan', 'dies'],
      ['Fumulus, the Infestation', 'attacks'],
      ['Aang, Airbending Master', 'leaves_battlefield'],
      ['Deekah, Fractal Theorist', 'cast_spell'],
    ];

    for (const [name, expectedTrigger] of expectedTriggers) {
      const effs = getCommandersTop1000Effects(makeCard({ name }));
      expect(effs, `Missing entry for "${name}" in commandersTop1000.ts`).not.toBeNull();
      const hasTrigger = (effs ?? []).some((e) => e.timing === 'triggered' && e.trigger === expectedTrigger);
      expect(hasTrigger, `"${name}" must wire trigger="${expectedTrigger}" so fireTriggers fires it`).toBe(true);
    }
  });

  it('achieves >= 90% honest Full Auto coverage across all bundled 4 Commander decks (SAMPLE_CARDS_BY_NAME) with zero crashes', () => {
    const sampleCards = Object.values(SAMPLE_CARDS_BY_NAME);
    expect(sampleCards.length).toBeGreaterThanOrEqual(250);

    let fullAuto = 0;
    for (const card of sampleCards) {
      const res = compileCard(card);
      if (res.tier === 'scripted' || res.tier === 'compiled') {
        fullAuto++;
      }
    }
    const rate = fullAuto / sampleCards.length;
    expect(rate, `Expected >= 90% honest Full Auto on bundled decks (got ${(rate * 100).toFixed(1)}%)`).toBeGreaterThanOrEqual(0.90);
  });

  it('strictly enforces AGENTS.md architectural boundaries across src/engine/ and src/services/', () => {
    const engineDir = path.resolve(__dirname, '..');
    const servicesDir = path.resolve(__dirname, '../../services');
    const violations: string[] = [];

    const engineForbidden: ReadonlyArray<{ label: string; re: RegExp }> = [
      { label: 'React import', re: /\bfrom\s+['"](?:react|react-dom)['"]|\brequire\(['"](?:react|react-dom)['"]\)/ },
      { label: 'Firebase import', re: /\bfrom\s+['"]firebase/ },
      { label: 'UI/Services import', re: /\bfrom\s+['"]@\/(?:ui|services)/ },
      { label: 'CSS import', re: /\.css['"]/ },
      { label: 'DOM global (window/document)', re: /\b(?:window|document)\./ },
      { label: 'fetch() call', re: /\bfetch\s*\(/ },
      { label: 'Browser storage/IndexedDB', re: /\b(?:indexedDB|localStorage|sessionStorage)\b/ },
      { label: 'Non-deterministic Math.random', re: /\bMath\.random\b/ },
    ];

    const engineFiles = fs.readdirSync(engineDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
    expect(engineFiles.length).toBeGreaterThanOrEqual(20);
    for (const file of engineFiles) {
      if (file.endsWith('.tsx')) {
        violations.push(`TSX/JSX file forbidden in src/engine/: ${file}`);
      }
      const raw = fs.readFileSync(path.join(engineDir, file), 'utf8');
      const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
      for (const rule of engineForbidden) {
        if (rule.re.test(codeOnly)) {
          violations.push(`src/engine/${file}: ${rule.label}`);
        }
      }
    }

    const serviceForbidden: ReadonlyArray<{ label: string; re: RegExp }> = [
      { label: 'React import', re: /\bfrom\s+['"](?:react|react-dom)['"]/ },
      { label: 'UI import', re: /\bfrom\s+['"]@\/ui/ },
      { label: 'CSS import', re: /\.css['"]/ },
    ];
    const serviceFiles = fs.readdirSync(servicesDir).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'));
    for (const file of serviceFiles) {
      if (file.endsWith('.tsx')) {
        violations.push(`TSX/JSX file forbidden in src/services/: ${file}`);
      }
      const raw = fs.readFileSync(path.join(servicesDir, file), 'utf8');
      const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
      for (const rule of serviceForbidden) {
        if (rule.re.test(codeOnly)) {
          violations.push(`src/services/${file}: ${rule.label}`);
        }
      }
    }

    expect(violations, `AGENTS.md boundary violations:\n${violations.join('\n')}`).toEqual([]);
  });
});
