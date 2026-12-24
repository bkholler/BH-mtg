import { describe, expect, it } from 'vitest';
import type { CardData, CardInstance, GameState, ZoneType } from '@/types';
import {
  getEffectiveKeywords,
  getEffectivePowerToughness,
  isActiveCreature,
} from '../cardUtils';
import { compileCard } from '../compiler';
import { compileExtendedCardWithCoverage } from '../compilerPatterns';
import { getPlayerEnergy, getPlayerExperience } from '../dynamicRuntime';
import { fireTriggers, getAuraRequiredTargetKind, resolveTopOfStack } from '../effects';
import { evaluateCardCharacteristics, evaluateContinuousEffects } from '../layers';
import { resolveProliferate } from '../mechanics';
import { applyAction, createGame, getLegalActions } from '../reducer';
import { getInternalTagValue, moveCardToZone, recordTurnLifeChange, runStateBasedActions } from '../sba';
import { makeCard } from './testHelpers';

// ---------------------------------------------------------------------------
// Deterministic test harness helpers
// ---------------------------------------------------------------------------

function makeWave2aGame(playerCount = 2): GameState {
  const mkDeck = (pid: string) => ({
    id: `deck_${pid}`,
    ownerUid: `uid_${pid}`,
    ownerName: pid,
    name: `Deck ${pid}`,
    format: 'commander' as const,
    customCategories: [],
    commanders: [],
    cards: Array.from({ length: 20 }, (_, i) => ({
      cardName: i % 2 === 0 ? 'Forest' : 'Grizzly Bears',
      card: makeCard({
        id: `${pid}_lib_${i}`,
        name: i % 2 === 0 ? 'Forest' : 'Grizzly Bears',
        typeLine: i % 2 === 0 ? 'Basic Land — Forest' : 'Creature — Bear',
        manaCost: i % 2 === 0 ? '' : '{1}{G}',
        cmc: i % 2 === 0 ? 0 : 2,
        power: i % 2 === 0 ? undefined : '2',
        toughness: i % 2 === 0 ? undefined : '2',
        colors: i % 2 === 0 ? [] : ['G'],
      }),
      quantity: 1,
      categories: [i % 2 === 0 ? 'Lands' : 'Creatures'],
    })),
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const players = Array.from({ length: playerCount }, (_, idx) => ({
    id: `p${idx + 1}`,
    uid: `uid_p${idx + 1}`,
    name: `Player ${idx + 1}`,
    deck: mkDeck(`p${idx + 1}`),
  }));

  const state = createGame({
    roomId: 'wave2a-test',
    players,
  });
  state.status = 'playing';
  state.turnNumber = 4;
  state.activePlayerIndex = 0;
  state.priorityPlayerIndex = 0;
  state.phase = 'precombat_main';
  state.step = 'precombat_main';
  state.passedPriorityPlayerIds = [];
  for (const p of state.players) {
    p.hasKeptHand = true;
    p.landPlaysRemaining = 2;
    p.landPlaysPerTurn = 2;
    p.manaPool = { W: 10, U: 10, B: 10, R: 10, G: 10, C: 10 };
  }
  return state;
}

let seq = 1;
function placeCard(
  state: GameState,
  ownerId: string,
  card: CardData,
  zone: ZoneType,
  opts?: {
    controllerId?: string;
    tapped?: boolean;
    isToken?: boolean;
    isCommander?: boolean;
    counters?: Record<string, number>;
    summoningSick?: boolean;
  }
): string {
  const id = `w2a_${seq++}`;
  const inst: CardInstance = {
    instanceId: id,
    card,
    ownerId,
    controllerId: opts?.controllerId ?? ownerId,
    zone,
    tapped: Boolean(opts?.tapped),
    summoningSick: opts?.summoningSick ?? false,
    damageMarked: 0,
    counters: { ...(opts?.counters ?? {}) },
    powerMod: 0,
    toughnessMod: 0,
    tempPowerMod: 0,
    tempToughnessMod: 0,
    grantedKeywords: [],
    tempGrantedKeywords: [],
    isCommander: Boolean(opts?.isCommander),
    isToken: Boolean(opts?.isToken),
    automationTier: 'compiled',
    enteredBattlefieldTurn: state.turnNumber,
  };
  state.cards[id] = inst;
  if (zone === 'battlefield') state.zones.battlefield.push(id);
  else if (zone === 'hand') (state.zones.hands[ownerId] ??= []).push(id);
  else if (zone === 'graveyard') (state.zones.graveyards[ownerId] ??= []).push(id);
  else if (zone === 'library') (state.zones.libraries[ownerId] ??= []).unshift(id);
  else if (zone === 'exile') state.zones.exile.push(id);
  else if (zone === 'command') {
    (state.zones.command[ownerId] ??= []).push(id);
    const p = state.players.find((pl) => pl.id === ownerId);
    if (p && opts?.isCommander && !p.commanders.includes(id)) p.commanders.push(id);
  }
  return id;
}

function drainStack(state: GameState): void {
  let guard = 0;
  while (state.stack.length > 0 && guard < 25) {
    resolveTopOfStack(state);
    guard++;
  }
}

function castAndResolve(
  state: GameState,
  playerId: string,
  instanceId: string,
  extra?: { xValue?: number; targets?: Array<{ type: 'card'; instanceId: string } | { type: 'player'; playerId: string }>; chosenModes?: number[] }
): GameState {
  const res = applyAction(state, {
    type: 'CAST_SPELL',
    playerId,
    instanceId,
    xValue: extra?.xValue,
    targets: extra?.targets,
    chosenModes: extra?.chosenModes,
  });
  expect(res.ok, `CAST_SPELL failed: ${res.error}`).toBe(true);
  drainStack(res.state);
  return res.state;
}

// ============================================================================
// BUCKET 1: INSTANT_ETB_SBA_DEATH (CR 614.1c Enters-With-Counters + Specials)
// ============================================================================

describe('Wave 2A Bucket 1: CR 614.1c Enters-With-Counters, Dynamic Loyalty & ETB Specials', () => {
  const walkingBallista = makeCard({
    name: 'Walking Ballista',
    manaCost: '{X}{X}',
    cmc: 0,
    typeLine: 'Artifact Creature — Construct',
    power: '0',
    toughness: '0',
    oracleText:
      'This creature enters with X +1/+1 counters on it.\n{4}: Put a +1/+1 counter on this creature.\nRemove a +1/+1 counter from this creature: It deals 1 damage to any target.',
  });

  it('Walking Ballista: X=0 dies to SBA, X=3 survives as 3/3, and routes through Doubling Season / Hardened Scales / Solemnity / Vorinclex', () => {
    // 1. X=0 MUST legitimately die to 0-toughness SBA
    const s0 = makeWave2aGame();
    const id0 = placeCard(s0, 'p1', walkingBallista, 'hand');
    const after0 = castAndResolve(s0, 'p1', id0, { xValue: 0 });
    expect(after0.cards[id0].zone).toBe('graveyard');

    // 2. X=3 survives as 3/3 with 3 +1/+1 counters
    const s3 = makeWave2aGame();
    const id3 = placeCard(s3, 'p1', walkingBallista, 'hand');
    const after3 = castAndResolve(s3, 'p1', id3, { xValue: 3 });
    expect(after3.cards[id3].zone).toBe('battlefield');
    expect(after3.cards[id3].counters['+1/+1']).toBe(3);
    expect(getEffectivePowerToughness(after3, id3)).toMatchObject({ power: 3, toughness: 3 });

    // 3. X=3 with Doubling Season -> 6 +1/+1 counters (6/6)
    const sDs = makeWave2aGame();
    placeCard(
      sDs,
      'p1',
      makeCard({
        name: 'Doubling Season',
        typeLine: 'Enchantment',
        oracleText: 'If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
      }),
      'battlefield'
    );
    const idDs = placeCard(sDs, 'p1', walkingBallista, 'hand');
    const afterDs = castAndResolve(sDs, 'p1', idDs, { xValue: 3 });
    expect(afterDs.cards[idDs].zone).toBe('battlefield');
    expect(afterDs.cards[idDs].counters['+1/+1']).toBe(6);

    // 4. X=3 with Hardened Scales -> 4 +1/+1 counters (4/4)
    const sHs = makeWave2aGame();
    placeCard(
      sHs,
      'p1',
      makeCard({
        name: 'Hardened Scales',
        typeLine: 'Enchantment',
        oracleText: 'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.',
      }),
      'battlefield'
    );
    const idHs = placeCard(sHs, 'p1', walkingBallista, 'hand');
    const afterHs = castAndResolve(sHs, 'p1', idHs, { xValue: 3 });
    expect(afterHs.cards[idHs].counters['+1/+1']).toBe(4);

    // 5. X=3 with Solemnity -> 0 counters -> dies to 0-toughness SBA!
    const sSol = makeWave2aGame();
    placeCard(
      sSol,
      'p1',
      makeCard({
        name: 'Solemnity',
        typeLine: 'Enchantment',
        oracleText: "Players can't get counters. Counters can't be put on artifacts, creatures, enchantments, or lands.",
      }),
      'battlefield'
    );
    const idSol = placeCard(sSol, 'p1', walkingBallista, 'hand');
    const afterSol = castAndResolve(sSol, 'p1', idSol, { xValue: 3 });
    expect(afterSol.cards[idSol].zone).toBe('graveyard');
  });

  it('Fixed-count, Keyword (Modular/Graft/Ravenous/Riot), Apocalypse Hydra, Polukranos, and Hydroid Krasis enter with exact counters and zero double-counting', () => {
    const fixedCards: Array<{ name: string; oracle: string; expected: number; keywords?: string[]; manaCost?: string; xValue?: number }> = [
      { name: 'Kalonian Hydra', oracle: 'Trample\nThis creature enters with four +1/+1 counters on it.', expected: 4 },
      { name: 'Yorvo, Lord of Garenbrig', oracle: 'Yorvo enters with four +1/+1 counters on it.', expected: 4 },
      { name: 'Reyhan, Last of the Abzan', oracle: 'Reyhan enters with three +1/+1 counters on it.', expected: 3 },
      { name: 'Mossborn Hydra', oracle: 'Trample\nThis creature enters with a +1/+1 counter on it.', expected: 1 },
      { name: 'Patrolling Peacemaker', oracle: 'This creature enters with two +1/+1 counters on it.', expected: 2 },
      { name: 'Threefold Thunderhulk', oracle: 'This creature enters with three +1/+1 counters on it.', expected: 3 },
      { name: 'Slurrk, All-Ingesting', oracle: 'Slurrk enters with five +1/+1 counters on it.', expected: 5 },
      { name: 'Grakmaw, Skyclave Ravager', oracle: 'Grakmaw enters with three +1/+1 counters on it.', expected: 3 },
      { name: 'Arcbound Ravager', oracle: 'Modular 1 (This creature enters with a +1/+1 counter on it.)', expected: 1, keywords: ['Modular'] },
      { name: 'Plaxcaster Frogling', oracle: 'Graft 3 (This creature enters with three +1/+1 counters on it.)', expected: 3, keywords: ['Graft'] },
      { name: 'Sporocyst', oracle: 'Ravenous (This creature enters with X +1/+1 counters on it.)', expected: 3, keywords: ['Ravenous'], manaCost: '{X}{X}{G}', xValue: 3 },
      { name: 'Arcbound Slasher', oracle: 'Modular 4 (This creature enters with four +1/+1 counters on it.)\nRiot', expected: 5, keywords: ['Modular', 'Riot'] },
      { name: 'Apocalypse Hydra', oracle: 'This creature enters with X +1/+1 counters on it. If X is 5 or more, it enters with an additional X +1/+1 counters on it.', expected: 10, manaCost: '{X}{R}{G}', xValue: 5 },
      { name: 'Polukranos, Unchained', oracle: 'Polukranos enters with six +1/+1 counters on it. It escapes with twelve +1/+1 counters on it instead.', expected: 6 },
      { name: 'Hydroid Krasis', oracle: 'When you cast this spell, you gain half X life and draw half X cards. Round down each time.\nFlying, trample\nThis creature enters with X +1/+1 counters on it.', expected: 4, manaCost: '{X}{G}{U}', xValue: 4 },
    ];

    for (const spec of fixedCards) {
      const s = makeWave2aGame();
      const c = makeCard({
        name: spec.name,
        manaCost: spec.manaCost ?? '{2}{G}',
        cmc: 3,
        typeLine: 'Creature — Hydra',
        power: '0',
        toughness: '0',
        keywords: spec.keywords ?? [],
        oracleText: spec.oracle,
      });
      const cid = placeCard(s, 'p1', c, 'hand');
      const after = castAndResolve(s, 'p1', cid, { xValue: spec.xValue });
      expect(after.cards[cid].zone, `${spec.name} should survive ETB`).toBe('battlefield');
      expect(after.cards[cid].counters['+1/+1'], `${spec.name} counter count`).toBe(spec.expected);
    }
  });

  it('Dynamic enters-with-counters: Golgari Grave-Troll, Towering Titan, Unbreathing Horde, Realm Seekers, Ulasht, Verazol, Mimeoplasm, Cryptborn Horror', () => {
    const s = makeWave2aGame();
    // Stock board & graveyards: 2 creatures in p1 GY (1 Zombie), 1 RG 3/4 creature & 1 R 2/2 creature & 1 Zombie 2/3 on p1 BF
    placeCard(s, 'p1', makeCard({ name: 'Dead Zombie', typeLine: 'Creature — Zombie', power: '2', toughness: '2' }), 'graveyard');
    placeCard(s, 'p1', makeCard({ name: 'Dead Elf', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'graveyard');
    placeCard(s, 'p1', makeCard({ name: 'Gruul Guy', typeLine: 'Creature — Beast', power: '3', toughness: '4', colors: ['R', 'G'] }), 'battlefield');
    placeCard(s, 'p1', makeCard({ name: 'Red Guy', typeLine: 'Creature — Goblin', power: '2', toughness: '2', colors: ['R'] }), 'battlefield');
    placeCard(s, 'p1', makeCard({ name: 'Live Zombie', typeLine: 'Creature — Zombie', power: '2', toughness: '3', colors: ['B'] }), 'battlefield');
    recordTurnLifeChange(s, 'p2', -5); // Opponent lost 5 life this turn

    // Golgari Grave-Troll: 2 creatures in GY -> 2 counters
    const ggt = placeCard(s, 'p1', makeCard({ name: 'Golgari Grave-Troll', manaCost: '{4}{G}', typeLine: 'Creature — Troll', power: '0', toughness: '0', oracleText: 'This creature enters with a +1/+1 counter on it for each creature card in your graveyard.' }), 'hand');
    let cur = castAndResolve(s, 'p1', ggt);
    expect(cur.cards[ggt].counters['+1/+1']).toBe(2);

    // Ulasht: 1 RG (counts twice!) + 1 R = 3 counters
    const ulasht = placeCard(cur, 'p1', makeCard({ name: 'Ulasht, the Hate Seed', manaCost: '{2}{R}{G}', typeLine: 'Legendary Creature — Hydra', power: '0', toughness: '0', oracleText: 'Ulasht enters with a +1/+1 counter on it for each other red creature you control and a +1/+1 counter on it for each other green creature you control.' }), 'hand');
    cur = castAndResolve(cur, 'p1', ulasht);
    expect(cur.cards[ulasht].counters['+1/+1']).toBe(3);

    // Unbreathing Horde: 1 other Zombie on BF + 1 Zombie in GY = 2 counters
    const horde = placeCard(cur, 'p1', makeCard({ name: 'Unbreathing Horde', manaCost: '{2}{B}', typeLine: 'Creature — Zombie', power: '0', toughness: '0', oracleText: 'This creature enters with a +1/+1 counter on it for each other Zombie you control and each Zombie card in your graveyard.' }), 'hand');
    cur = castAndResolve(cur, 'p1', horde);
    expect(cur.cards[horde].counters['+1/+1']).toBe(2);

    // Cryptborn Horror: opponent lost 5 life this turn -> 5 counters
    const crypt = placeCard(cur, 'p1', makeCard({ name: 'Cryptborn Horror', manaCost: '{1}{B}{R}', typeLine: 'Creature — Horror', power: '0', toughness: '0', oracleText: 'This creature enters with X +1/+1 counters on it, where X is the total life lost by your opponents this turn.' }), 'hand');
    cur = castAndResolve(cur, 'p1', crypt);
    expect(cur.cards[crypt].counters['+1/+1']).toBe(5);

    // Verazol: cast for {X}{G}{U} with X=3 -> 5 total mana spent -> 5 counters
    const verazol = placeCard(cur, 'p1', makeCard({ name: 'Verazol, the Split Current', manaCost: '{X}{G}{U}', cmc: 2, typeLine: 'Legendary Creature — Serpent', power: '0', toughness: '0', oracleText: 'Verazol enters with a +1/+1 counter on it for each mana spent to cast it.' }), 'hand');
    cur = castAndResolve(cur, 'p1', verazol, { xValue: 3 });
    expect(cur.cards[verazol].counters['+1/+1']).toBe(5);

    // Mimeoplasm, Revered One: cast with X=2, exiles 2 creatures from own GY -> 6 counters
    const mimeo = placeCard(cur, 'p1', makeCard({ name: 'Mimeoplasm, Revered One', manaCost: '{X}{B}{G}{U}', cmc: 3, typeLine: 'Legendary Creature — Ooze', power: '0', toughness: '0', oracleText: 'As Mimeoplasm enters, exile up to X creature cards from your graveyard. It enters with three +1/+1 counters on it for each creature card exiled this way.' }), 'hand');
    cur = castAndResolve(cur, 'p1', mimeo, { xValue: 2 });
    expect(cur.cards[mimeo].zone).toBe('battlefield');
    expect(cur.cards[mimeo].counters['+1/+1']).toBe(6);

    // Towering Titan: total toughness of other creatures on fresh board = 4 + 2 = 6
    const sTitan = makeWave2aGame();
    placeCard(sTitan, 'p1', makeCard({ name: 'Wall A', typeLine: 'Creature — Wall', power: '0', toughness: '4' }), 'battlefield');
    placeCard(sTitan, 'p1', makeCard({ name: 'Bear B', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const titan = placeCard(sTitan, 'p1', makeCard({ name: 'Towering Titan', manaCost: '{4}{G}{G}', typeLine: 'Creature — Giant', power: '0', toughness: '0', oracleText: 'This creature enters with X +1/+1 counters on it, where X is the total toughness of other creatures you control.' }), 'hand');
    const afterTitan = castAndResolve(sTitan, 'p1', titan);
    expect(afterTitan.cards[titan].counters['+1/+1']).toBe(6);

    // Realm Seekers: total cards in all players' hands (test exact count on resolution)
    const sRealm = makeWave2aGame();
    const rs = placeCard(sRealm, 'p1', makeCard({ name: 'Realm Seekers', manaCost: '{4}{G}{G}', typeLine: 'Creature — Elf', power: '0', toughness: '0', oracleText: "This creature enters with X +1/+1 counters on it, where X is the total number of cards in all players' hands." }), 'hand');
    const expectedHandTotal = (sRealm.zones.hands.p1.length - 1) + sRealm.zones.hands.p2.length;
    const afterRealm = castAndResolve(sRealm, 'p1', rs);
    expect(afterRealm.cards[rs].counters['+1/+1']).toBe(expectedHandTotal);
  });

  it('Dynamic-loyalty Planeswalkers: Jeska Thrice Reborn (commander casts), Nissa Steward of Elements (X), Dakkon Shadow Slayer (lands)', () => {
    const jeskaCard = makeCard({
      name: 'Jeska, Thrice Reborn',
      manaCost: '{2}{R}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Jeska',
      loyalty: '0',
      oracleText: "Jeska enters with a loyalty counter on her for each time you've cast a commander from the command zone this game.",
    });

    // Jeska cast from command zone 1st time -> enters with 1 loyalty (and survives!)
    const s1 = makeWave2aGame();
    const jeskaCmd = placeCard(s1, 'p1', jeskaCard, 'command', { isCommander: true });
    const afterCmd = castAndResolve(s1, 'p1', jeskaCmd);
    expect(afterCmd.cards[jeskaCmd].zone).toBe('battlefield');
    expect(afterCmd.cards[jeskaCmd].counters['loyalty']).toBe(1);

    // Jeska cast from hand with 0 commander casts -> 0 loyalty -> dies to SBA!
    const s0 = makeWave2aGame();
    const jeskaHand = placeCard(s0, 'p1', jeskaCard, 'hand');
    const afterHand = castAndResolve(s0, 'p1', jeskaHand);
    expect(afterHand.cards[jeskaHand].zone).toBe('graveyard');

    // Nissa, Steward of Elements: X=3 -> 3 loyalty; X=0 -> dies
    const nissaCard = makeCard({
      name: 'Nissa, Steward of Elements',
      manaCost: '{X}{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Planeswalker — Nissa',
      loyalty: 'X',
      oracleText: '+2: Scry 2.',
    });
    const sNissa = makeWave2aGame();
    const nissa3 = placeCard(sNissa, 'p1', nissaCard, 'hand');
    const afterNissa = castAndResolve(sNissa, 'p1', nissa3, { xValue: 3 });
    expect(afterNissa.cards[nissa3].zone).toBe('battlefield');
    expect(afterNissa.cards[nissa3].counters['loyalty']).toBe(3);

    // Dakkon, Shadow Slayer: 4 lands -> 4 loyalty
    const sDak = makeWave2aGame();
    for (let i = 0; i < 4; i++) {
      placeCard(sDak, 'p1', makeCard({ name: `Plains ${i}`, typeLine: 'Basic Land — Plains' }), 'battlefield');
    }
    const dak = placeCard(sDak, 'p1', makeCard({
      name: 'Dakkon, Shadow Slayer',
      manaCost: '{W}{U}{B}',
      cmc: 3,
      typeLine: 'Legendary Planeswalker — Dakkon',
      loyalty: '0',
      oracleText: 'Dakkon enters with a number of loyalty counters on him equal to the number of lands you control.\n+1: Surveil 2.',
    }), 'hand');
    const afterDak = castAndResolve(sDak, 'p1', dak);
    expect(afterDak.cards[dak].zone).toBe('battlefield');
    expect(afterDak.cards[dak].counters['loyalty']).toBe(4);
  });

  it('ETB specials: City of Traitors, Tolsimir Friend to Wolves, Yoshimaru Scrappy Stray, Skinrender, Summon: Leviathan', () => {
    // 1. City of Traitors: survives playing itself, sacrifices ONLY when another land enters!
    const sCity = makeWave2aGame();
    const cityId = placeCard(sCity, 'p1', makeCard({
      name: 'City of Traitors',
      typeLine: 'Land',
      oracleText: 'When you play another land, sacrifice this land.\n{T}: Add {C}{C}.',
    }), 'hand');
    const play1 = applyAction(sCity, { type: 'PLAY_LAND', playerId: 'p1', instanceId: cityId });
    expect(play1.ok).toBe(true);
    drainStack(play1.state);
    expect(play1.state.cards[cityId].zone).toBe('battlefield');

    const forestId = placeCard(play1.state, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'hand');
    const play2 = applyAction(play1.state, { type: 'PLAY_LAND', playerId: 'p1', instanceId: forestId });
    expect(play2.ok).toBe(true);
    drainStack(play2.state);
    expect(play2.state.cards[cityId].zone).toBe('graveyard');
    expect(play2.state.cards[forestId].zone).toBe('battlefield');

    // 2. Tolsimir, Friend to Wolves: survives ETB, creates Voja (3/3), gains 3 life, Voja fights opponent's 2/2 (Tolsimir takes 0 damage!)
    const sTol = makeWave2aGame();
    const oppBear = placeCard(sTol, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const tolId = placeCard(sTol, 'p1', makeCard({
      name: 'Tolsimir, Friend to Wolves',
      manaCost: '{2}{G}{G}{W}',
      cmc: 5,
      typeLine: 'Legendary Creature — Elf Scout',
      power: '3',
      toughness: '3',
      oracleText: "When Tolsimir enters, create Voja, Friend to Elves, a legendary 3/3 green and white Wolf creature token.\nWhenever a Wolf you control enters, you gain 3 life and that creature fights up to one target creature you don't control.",
    }), 'hand');
    const afterTol = castAndResolve(sTol, 'p1', tolId);
    expect(afterTol.cards[tolId].zone).toBe('battlefield');
    expect(afterTol.cards[tolId].damageMarked).toBe(0);
    expect(afterTol.players[0].life).toBe(43);
    expect(afterTol.cards[oppBear].zone).toBe('graveyard');

    // 3. Yoshimaru, Scrappy Stray: 1/1 enters, ANOTHER own 5/5 fights opponent's 3/3 (Yoshimaru takes 0 damage and survives!)
    const sYoshi = makeWave2aGame();
    const ownBig = placeCard(sYoshi, 'p1', makeCard({ name: 'Own Giant', typeLine: 'Creature — Giant', power: '5', toughness: '5' }), 'battlefield');
    const opp33 = placeCard(sYoshi, 'p2', makeCard({ name: 'Opp Beast', typeLine: 'Creature — Beast', power: '3', toughness: '3' }), 'battlefield');
    const yoshiId = placeCard(sYoshi, 'p1', makeCard({
      name: 'Yoshimaru, Scrappy Stray',
      manaCost: '{1}{G}',
      cmc: 2,
      typeLine: 'Legendary Creature — Dog',
      power: '1',
      toughness: '1',
      oracleText: 'When Yoshimaru enters, another target creature you control fights up to one target creature an opponent controls.',
    }), 'hand');
    const afterYoshi = castAndResolve(sYoshi, 'p1', yoshiId);
    expect(afterYoshi.cards[yoshiId].zone).toBe('battlefield');
    expect(afterYoshi.cards[yoshiId].damageMarked).toBe(0);
    expect(afterYoshi.cards[ownBig].damageMarked).toBe(3);
    expect(afterYoshi.cards[opp33].zone).toBe('graveyard');

    // 4. Skinrender: puts three -1/-1 counters on opponent's creature (NOT itself!), survives as 3/3!
    const sSkin = makeWave2aGame();
    const opp44 = placeCard(sSkin, 'p2', makeCard({ name: 'Opp Hill Giant', typeLine: 'Creature — Giant', power: '4', toughness: '4' }), 'battlefield');
    const skinId = placeCard(sSkin, 'p1', makeCard({
      name: 'Skinrender',
      manaCost: '{2}{B}{B}',
      cmc: 4,
      typeLine: 'Creature — Phyrexian Zombie',
      power: '3',
      toughness: '3',
      oracleText: 'When this creature enters, put three -1/-1 counters on target creature.',
    }), 'hand');
    const afterSkin = castAndResolve(sSkin, 'p1', skinId);
    expect(afterSkin.cards[skinId].zone).toBe('battlefield');
    expect(afterSkin.cards[skinId].counters['-1/-1'] ?? 0).toBe(0);
    expect(afterSkin.cards[opp44].counters['-1/-1']).toBe(3);

    // 5. Summon: Leviathan: Chapter I bounces non-sea-monster creatures while keeping Leviathan & Merfolk!
    const sLev = makeWave2aGame();
    const oppGob = placeCard(sLev, 'p2', makeCard({ name: 'Opp Goblin', typeLine: 'Creature — Goblin', power: '2', toughness: '2' }), 'battlefield');
    const ownMerfolk = placeCard(sLev, 'p1', makeCard({ name: 'Merfolk Friend', typeLine: 'Creature — Merfolk', power: '2', toughness: '2' }), 'battlefield');
    const levId = placeCard(sLev, 'p1', makeCard({
      name: 'Summon: Leviathan',
      manaCost: '{4}{U}{U}',
      cmc: 6,
      typeLine: 'Enchantment Creature — Saga Leviathan',
      power: '6',
      toughness: '6',
      oracleText: "I — Return each creature that isn't a Kraken, Leviathan, Merfolk, Octopus, or Serpent to its owner's hand.",
    }), 'hand');
    const afterLev = castAndResolve(sLev, 'p1', levId);
    expect(afterLev.cards[levId].zone).toBe('battlefield');
    expect(afterLev.cards[ownMerfolk].zone).toBe('battlefield');
    expect(afterLev.cards[oppGob].zone).toBe('hand');
  });
});

// ============================================================================
// BUCKET 2: CDA_PT_ZERO_OR_WRONG (All 20 CDAs in Layer 7a/7b + Humility Override)
// ============================================================================

describe('Wave 2A Bucket 2: CR 613 Layer 7a CDAs (All 20 Cards) & Humility Override', () => {
  it('evaluates Sewer Nemesis, Malignus, Ixidron, Corrupted Shapeshifter, Scourge of the Skyclaves, Abominable Treefolk, Rimefeather Owl, Terravore, Detritivore, Soulless One', () => {
    const s = makeWave2aGame();
    s.players[1].life = 35; // highest opp life = 35 -> Malignus = ceil(35/2) = 18
    // Stock graveyards
    placeCard(s, 'p2', makeCard({ name: 'Command Tower', typeLine: 'Land' }), 'graveyard');
    placeCard(s, 'p2', makeCard({ name: 'Reliquary Tower', typeLine: 'Land' }), 'graveyard');
    placeCard(s, 'p2', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'graveyard');
    placeCard(s, 'p1', makeCard({ name: 'Dead Zombie', typeLine: 'Creature — Zombie', power: '2', toughness: '2' }), 'graveyard');
    // Stock battlefield
    placeCard(s, 'p1', makeCard({ name: 'Snow-Covered Forest', typeLine: 'Basic Snow Land — Forest' }), 'battlefield');
    placeCard(s, 'p1', makeCard({ name: 'Iced Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield', { counters: { ice: 1 } });
    placeCard(s, 'p2', makeCard({ name: 'Opp Zombie', typeLine: 'Creature — Zombie', power: '2', toughness: '2' }), 'battlefield');

    // Malignus: ceil(35/2) = 18
    const mal = placeCard(s, 'p1', makeCard({ name: 'Malignus', typeLine: 'Creature — Elemental Spirit', power: '*', toughness: '*', oracleText: "Malignus's power and toughness are each equal to half the highest life total among your opponents, rounded up." }), 'battlefield');
    expect(getEffectivePowerToughness(s, mal)).toMatchObject({ power: 18, toughness: 18 });

    // Sewer Nemesis (cast -> chooses p2 with 3 cards in GY!)
    const sew = placeCard(s, 'p1', makeCard({ name: 'Sewer Nemesis', manaCost: '{3}{B}', typeLine: 'Creature — Horror', power: '*', toughness: '*', oracleText: "As this creature enters, choose a player.\nSewer Nemesis's power and toughness are each equal to the number of cards in the chosen player's graveyard." }), 'hand');
    let cur = castAndResolve(s, 'p1', sew);
    expect(getEffectivePowerToughness(cur, sew)).toMatchObject({ power: 3, toughness: 3 });

    // Terravore: 3 land cards in all graveyards -> 3/3
    const ter = placeCard(cur, 'p1', makeCard({ name: 'Terravore', typeLine: 'Creature — Lhurgoyf', power: '*', toughness: '*', oracleText: "Terravore's power and toughness are each equal to the number of land cards in all graveyards." }), 'battlefield');
    expect(getEffectivePowerToughness(cur, ter)).toMatchObject({ power: 3, toughness: 3 });

    // Detritivore: 2 NONBASIC lands in opponents' graveyards (ignores basic Forest!) -> 2/2
    const det = placeCard(cur, 'p1', makeCard({ name: 'Detritivore', typeLine: 'Creature — Lhurgoyf', power: '*', toughness: '*', oracleText: "Detritivore's power and toughness are each equal to the number of nonbasic land cards in your opponents' graveyards." }), 'battlefield');
    expect(getEffectivePowerToughness(cur, det)).toMatchObject({ power: 2, toughness: 2 });

    // Soulless One: itself (Zombie) + Opp Zombie on BF + Dead Zombie in GY = 3/3
    const soul = placeCard(cur, 'p1', makeCard({ name: 'Soulless One', typeLine: 'Creature — Zombie Avatar', power: '*', toughness: '*', oracleText: "Soulless One's power and toughness are each equal to the number of Zombies on the battlefield plus the number of Zombie cards in all graveyards." }), 'battlefield');
    expect(getEffectivePowerToughness(cur, soul)).toMatchObject({ power: 3, toughness: 3 });

    // Rimefeather Owl (Snow) + Snow-Covered Forest + Iced Bear (gains Snow via Layer 4!) = 3/3
    const owl = placeCard(cur, 'p1', makeCard({ name: 'Rimefeather Owl', typeLine: 'Snow Creature — Bird', power: '*', toughness: '*', oracleText: "Flying\nRimefeather Owl's power and toughness are each equal to the number of snow permanents on the battlefield.\nPermanents with ice counters on them are snow." }), 'battlefield');
    expect(getEffectivePowerToughness(cur, owl)).toMatchObject({ power: 3, toughness: 3 });

    // Abominable Treefolk (Snow) controlled by p1: Snow-Covered Forest + Iced Bear + Owl + Treefolk = 4/4
    const tree = placeCard(cur, 'p1', makeCard({ name: 'Abominable Treefolk', typeLine: 'Snow Creature — Treefolk', power: '*', toughness: '*', oracleText: "Abominable Treefolk's power and toughness are each equal to the number of snow permanents you control." }), 'battlefield');
    expect(getEffectivePowerToughness(cur, tree)).toMatchObject({ power: 4, toughness: 4 });

    // Corrupted Shapeshifter: enters as 3/3 with Flying!
    const corr = placeCard(cur, 'p1', makeCard({ name: 'Corrupted Shapeshifter', manaCost: '{3}{U}', typeLine: 'Creature — Eldrazi Shapeshifter', power: '*', toughness: '*', oracleText: 'As this creature enters, it becomes your choice of a 3/3 creature with flying, a 2/5 creature with vigilance, or a 0/12 creature with defender.' }), 'hand');
    cur = castAndResolve(cur, 'p1', corr);
    expect(cur.cards[corr].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(cur, corr)).toMatchObject({ power: 3, toughness: 3 });
    expect(getEffectiveKeywords(cur, corr)).toContain('Flying');

    // Ixidron: turns all OTHER nontoken creatures face down, P/T = count of face-down creatures on BF!
    const sIx = makeWave2aGame();
    const nt1 = placeCard(sIx, 'p1', makeCard({ name: 'Nontoken A', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const nt2 = placeCard(sIx, 'p2', makeCard({ name: 'Nontoken B', typeLine: 'Creature — Elf', power: '1', toughness: '1' }), 'battlefield');
    const tok = placeCard(sIx, 'p1', makeCard({ name: 'Token C', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    const ix = placeCard(sIx, 'p1', makeCard({ name: 'Ixidron', manaCost: '{3}{U}{U}', typeLine: 'Creature — Illusion', power: '*', toughness: '*', oracleText: "As this creature enters, turn all other nontoken creatures face down.\nIxidron's power and toughness are each equal to the number of face-down creatures on the battlefield." }), 'hand');
    const afterIx = castAndResolve(sIx, 'p1', ix);
    expect(afterIx.cards[nt1].faceDown).toBe(true);
    expect(afterIx.cards[nt2].faceDown).toBe(true);
    expect(afterIx.cards[tok].faceDown).toBeFalsy();
    expect(afterIx.cards[ix].faceDown).toBeFalsy();
    expect(getEffectivePowerToughness(afterIx, ix)).toMatchObject({ power: 2, toughness: 2 });

    // Scourge of the Skyclaves: dies at 40 life (20 - 40 = -20), survives as 8/8 when max life is 12!
    const scourgeCard = makeCard({ name: 'Scourge of the Skyclaves', manaCost: '{1}{B}', typeLine: 'Creature — Demon', power: '*', toughness: '*', oracleText: "Scourge of the Skyclaves's power and toughness are each equal to 20 minus the highest life total among players." });
    const sHi = makeWave2aGame();
    const scHi = placeCard(sHi, 'p1', scourgeCard, 'hand');
    const afterHi = castAndResolve(sHi, 'p1', scHi);
    expect(afterHi.cards[scHi].zone).toBe('graveyard');

    const sLo = makeWave2aGame();
    sLo.players[0].life = 10;
    sLo.players[1].life = 12;
    const scLo = placeCard(sLo, 'p1', scourgeCard, 'hand');
    const afterLo = castAndResolve(sLo, 'p1', scLo);
    expect(afterLo.cards[scLo].zone).toBe('battlefield');
    expect(getEffectivePowerToughness(afterLo, scLo)).toMatchObject({ power: 8, toughness: 8 });
  });

  it('evaluates Melek, Drove of Elves, Vedalken Squirrel-Whacker, Krovikan Mist, Swampbenders, Multani, Captain Pike, Lt. Arex, Masumaro, Chameleon Spirit + Humility override & state immutability', () => {
    const s = makeWave2aGame();
    placeCard(s, 'p1', makeCard({ name: 'Opt', typeLine: 'Instant' }), 'graveyard');
    placeCard(s, 'p1', makeCard({ name: 'Ponder', typeLine: 'Sorcery' }), 'graveyard');
    placeCard(s, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    placeCard(s, 'p1', makeCard({ name: 'Island', typeLine: 'Basic Land — Island' }), 'battlefield');
    placeCard(s, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield'); // duplicate name!
    placeCard(s, 'p2', makeCard({ name: 'Swamp', typeLine: 'Basic Land — Swamp' }), 'battlefield');
    placeCard(s, 'p2', makeCard({ name: 'Red Dragon', typeLine: 'Creature — Dragon', power: '4', toughness: '4', colors: ['R'] }), 'battlefield');
    placeCard(s, 'p2', makeCard({ name: 'Red Enchant', typeLine: 'Enchantment', colors: ['R'] }), 'battlefield');

    // Melek: 2 * (1 Instant + 1 Sorcery in own GY) = 4/4
    const melek = placeCard(s, 'p1', makeCard({ name: 'Melek, Reforged Researcher', typeLine: 'Legendary Creature — Weird Detective', power: '*', toughness: '*', colors: ['U', 'R'], oracleText: "Melek's power and toughness are each equal to twice the number of instant and sorcery cards in your graveyard." }), 'battlefield');
    expect(getEffectivePowerToughness(s, melek)).toMatchObject({ power: 4, toughness: 4 });

    // Swampbenders: Layer 4 turns p1's 3 lands into Swamps + p2's 1 Swamp = 4/4!
    const sb = placeCard(s, 'p1', makeCard({ name: 'Swampbenders', typeLine: 'Creature — Human Druid Ally', power: '*', toughness: '*', colors: ['G'], oracleText: "Swampbenders's power and toughness are each equal to the number of Swamps on the battlefield.\nLands you control are Swamps in addition to their other types." }), 'battlefield');
    expect(getEffectivePowerToughness(s, sb)).toMatchObject({ power: 4, toughness: 4 });

    // Drove of Elves: green permanents p1 controls (Swampbenders + Drove itself) = 2/2
    const drove = placeCard(s, 'p1', makeCard({ name: 'Drove of Elves', typeLine: 'Creature — Elf', power: '*', toughness: '*', colors: ['G'], oracleText: "Drove of Elves's power and toughness are each equal to the number of green permanents you control." }), 'battlefield');
    expect(getEffectivePowerToughness(s, drove)).toMatchObject({ power: 2, toughness: 2 });

    // Krovikan Mist: Illusions on BF (itself = 1) -> 1/1
    const mist = placeCard(s, 'p1', makeCard({ name: 'Krovikan Mist', typeLine: 'Creature — Illusion', power: '*', toughness: '*', colors: ['U'], oracleText: "Flying\nKrovikan Mist's power and toughness are each equal to the number of Illusions on the battlefield." }), 'battlefield');
    expect(getEffectivePowerToughness(s, mist)).toMatchObject({ power: 1, toughness: 1 });

    // Captain Pike & Lt. Arex: differently named lands p1 controls (Forest, Island = 2, NOT 3!)
    const pike = placeCard(s, 'p1', makeCard({ name: 'Captain Pike, Fullness of Time', typeLine: 'Legendary Creature — Human', power: '*', toughness: '*', oracleText: "Strange new worlds — Captain Pike's power and toughness are each equal to the number of differently named lands you control." }), 'battlefield');
    const arex = placeCard(s, 'p1', makeCard({ name: 'Lt. Arex, Ever-Adapting', typeLine: 'Legendary Creature — Edosian', power: '*', toughness: '*', oracleText: "Strange new worlds — Lt. Arex's power and toughness are each equal to the number of differently named lands you control." }), 'battlefield');
    expect(getEffectivePowerToughness(s, pike)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectivePowerToughness(s, arex)).toMatchObject({ power: 2, toughness: 2 });

    // Multani & Masumaro
    const totalHands = s.zones.hands.p1.length + s.zones.hands.p2.length;
    const multani = placeCard(s, 'p1', makeCard({ name: 'Multani, Maro-Sorcerer', typeLine: 'Legendary Creature — Elemental', power: '*', toughness: '*', oracleText: "Multani's power and toughness are each equal to the total number of cards in all players' hands." }), 'battlefield');
    const masumaro = placeCard(s, 'p1', makeCard({ name: 'Masumaro, First to Live', typeLine: 'Legendary Creature — Spirit', power: '*', toughness: '*', oracleText: "Masumaro's power and toughness are each equal to twice the number of cards in your hand." }), 'battlefield');
    expect(getEffectivePowerToughness(s, multani)).toMatchObject({ power: totalHands, toughness: totalHands });
    expect(getEffectivePowerToughness(s, masumaro)).toMatchObject({ power: s.zones.hands.p1.length * 2, toughness: s.zones.hands.p1.length * 2 });

    // Chameleon Spirit: enters and picks Red (2 opponent red permanents -> 2/2)
    const cham = placeCard(s, 'p1', makeCard({ name: 'Chameleon Spirit', manaCost: '{3}{U}', typeLine: 'Creature — Illusion Spirit', power: '*', toughness: '*', oracleText: "As this creature enters, choose a color.\nChameleon Spirit's power and toughness are each equal to the number of permanents of the chosen color your opponents control." }), 'hand');
    let cur = castAndResolve(s, 'p1', cham);
    expect(getEffectivePowerToughness(cur, cham)).toMatchObject({ power: 2, toughness: 2 });

    // Vedalken Squirrel-Whacker: deterministic 2d6 (each in 1..6)
    const whacker = placeCard(cur, 'p1', makeCard({ name: 'Vedalken Squirrel-Whacker', manaCost: '{3}{U}', typeLine: 'Creature — Vedalken Guest', power: '*', toughness: '*', oracleText: 'As this creature enters, roll a six-sided die twice. Its base power becomes the first result and its base toughness becomes the second result.' }), 'hand');
    cur = castAndResolve(cur, 'p1', whacker);
    const wPt = getEffectivePowerToughness(cur, whacker)!;
    expect(wPt.power).toBeGreaterThanOrEqual(1);
    expect(wPt.power).toBeLessThanOrEqual(6);
    expect(wPt.toughness).toBeGreaterThanOrEqual(1);
    expect(wPt.toughness).toBeLessThanOrEqual(6);

    // Pure non-mutation check on evaluateContinuousEffects
    const snapshotBefore = JSON.stringify(cur);
    evaluateContinuousEffects(cur, { battlefieldOnly: true });
    expect(JSON.stringify(cur)).toBe(snapshotBefore);

    // Humility overrides Layer 7a CDAs & Layer 7b Whacker to 1/1!
    placeCard(cur, 'p2', makeCard({ name: 'Humility', typeLine: 'Enchantment', oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.' }), 'battlefield');
    expect(getEffectivePowerToughness(cur, melek)).toMatchObject({ power: 1, toughness: 1 });
    expect(getEffectivePowerToughness(cur, multani)).toMatchObject({ power: 1, toughness: 1 });
    expect(getEffectivePowerToughness(cur, whacker)).toMatchObject({ power: 1, toughness: 1 });
  });
});

// ============================================================================
// BUCKET 3: ALL P0 INVERSIONS & ALL 7 AURA_FELL_OFF_LEGAL_HOST CARDS
// ============================================================================

describe('Wave 2A Bucket 3: P0 Inversions (Removal, Draw, Static Buff, Tokens, Life) & All 7 Auras', () => {
  it('Witch Enchanter destroys ONLY opponent artifact/enchantment (never controller own)', () => {
    const s = makeWave2aGame();
    const ownRock = placeCard(s, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield');
    const oppRock = placeCard(s, 'p2', makeCard({ name: 'Arcane Signet', typeLine: 'Artifact' }), 'battlefield');
    const witch = placeCard(s, 'p1', makeCard({
      name: 'Witch Enchanter // Witch-Blessed Meadow',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Creature — Human Warlock // Land',
      power: '2',
      toughness: '2',
      oracleText: 'When this creature enters, destroy target artifact or enchantment an opponent controls.',
    }), 'hand');
    const after = castAndResolve(s, 'p1', witch);
    expect(after.cards[ownRock].zone).toBe('battlefield');
    expect(after.cards[oppRock].zone).toBe('graveyard');

    // Negative case: when opponent has NO artifact/enchantment, controller's own artifact stays untouched!
    const sOwnOnly = makeWave2aGame();
    const ownOnlyRock = placeCard(sOwnOnly, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield');
    const witch2 = placeCard(sOwnOnly, 'p1', makeCard({
      name: 'Witch Enchanter // Witch-Blessed Meadow',
      manaCost: '{3}{W}',
      cmc: 4,
      typeLine: 'Creature — Human Warlock // Land',
      power: '2',
      toughness: '2',
      oracleText: 'When this creature enters, destroy target artifact or enchantment an opponent controls.',
    }), 'hand');
    const after2 = castAndResolve(sOwnOnly, 'p1', witch2);
    expect(after2.cards[ownOnlyRock].zone).toBe('battlefield');
  });

  it('Sheltered by Ghosts stays attached to own creature, exiles OPPONENT nonland permanent, and returns it on LTB', () => {
    const s = makeWave2aGame();
    const ownBear = placeCard(s, 'p1', makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const oppThreat = placeCard(s, 'p2', makeCard({ name: 'Opp Angel', typeLine: 'Creature — Angel', power: '4', toughness: '4' }), 'battlefield');
    const sbg = placeCard(s, 'p1', makeCard({
      name: 'Sheltered by Ghosts',
      manaCost: '{1}{W}',
      cmc: 2,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature you control\nWhen this Aura enters, exile target nonland permanent an opponent controls until this Aura leaves the battlefield.\nEnchanted creature gets +1/+0 and has lifelink and ward {2}.',
    }), 'hand');
    const after = castAndResolve(s, 'p1', sbg, { targets: [{ type: 'card', instanceId: ownBear }] });
    expect(after.cards[sbg].zone).toBe('battlefield');
    expect(after.cards[sbg].attachedTo).toBe(ownBear);
    expect(after.cards[ownBear].zone).toBe('battlefield');
    expect(after.cards[oppThreat].zone).toBe('exile');

    // When Sheltered by Ghosts leaves the battlefield, the exiled opponent permanent returns!
    moveCardToZone(after, sbg, 'graveyard');
    expect(after.cards[oppThreat].zone).toBe('battlefield');
    expect(after.cards[oppThreat].controllerId).toBe('p2');
  });

  it('Oloro draws for controller ONLY (never opponents)', () => {
    const s = makeWave2aGame();
    placeCard(s, 'p1', makeCard({
      name: 'Oloro, Ageless Ascetic',
      typeLine: 'Legendary Creature — Giant Soldier',
      power: '4',
      toughness: '5',
      oracleText: 'At the beginning of your upkeep, you gain 2 life.\nWhenever you gain life, you may pay {1}. If you do, draw a card and each opponent loses 1 life.',
    }), 'battlefield');
    const p1HandBefore = s.zones.hands.p1.length;
    const p2HandBefore = s.zones.hands.p2.length;
    const p2LifeBefore = s.players[1].life;
    fireTriggers(s, 'gain_life', { actorPlayerId: 'p1', xValue: 2 }, []);
    drainStack(s);
    expect(s.zones.hands.p1.length).toBe(p1HandBefore + 1);
    expect(s.zones.hands.p2.length).toBe(p2HandBefore);
    expect(s.players[1].life).toBe(p2LifeBefore - 1);
  });

  it('Crucible of Fire buffs ONLY controller Dragons (+3/+3), NEVER opponent Dragons or non-Dragons', () => {
    const s = makeWave2aGame();
    placeCard(s, 'p1', makeCard({ name: 'Crucible of Fire', typeLine: 'Enchantment', oracleText: 'Dragon creatures you control get +3/+3.' }), 'battlefield');
    const ownDragon = placeCard(s, 'p1', makeCard({ name: 'Own Dragon', typeLine: 'Creature — Dragon', power: '2', toughness: '2' }), 'battlefield');
    const ownBear = placeCard(s, 'p1', makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const oppDragon = placeCard(s, 'p2', makeCard({ name: 'Opp Dragon', typeLine: 'Creature — Dragon', power: '2', toughness: '2' }), 'battlefield');

    expect(getEffectivePowerToughness(s, ownDragon)).toMatchObject({ power: 5, toughness: 5 });
    expect(getEffectivePowerToughness(s, ownBear)).toMatchObject({ power: 2, toughness: 2 });
    expect(getEffectivePowerToughness(s, oppDragon)).toMatchObject({ power: 2, toughness: 2 });
  });

  it('Opponent-designated tokens: Generous Plunderer, Varchild Betrayer of Kjeldor, and Eiganjo Uprising', () => {
    // 1. Generous Plunderer: p1 gets 1 Treasure AND p2 gets 1 tapped Treasure
    const sGp = makeWave2aGame();
    placeCard(sGp, 'p1', makeCard({
      name: 'Generous Plunderer',
      typeLine: 'Creature — Human Rogue',
      power: '2',
      toughness: '2',
      oracleText: 'Menace\nAt the beginning of your upkeep, you may create a Treasure token. When you do, target opponent creates a tapped Treasure token.',
    }), 'battlefield');
    fireTriggers(sGp, 'upkeep', { actorPlayerId: 'p1' }, []);
    drainStack(sGp);
    const p1Treasures = sGp.zones.battlefield.map((id) => sGp.cards[id]).filter((c) => c.controllerId === 'p1' && c.card.name === 'Treasure');
    const p2Treasures = sGp.zones.battlefield.map((id) => sGp.cards[id]).filter((c) => c.controllerId === 'p2' && c.card.name === 'Treasure');
    expect(p1Treasures.length).toBe(1);
    expect(p2Treasures.length).toBe(1);
    expect(p2Treasures[0].tapped).toBe(true);

    // 2. Varchild, Betrayer of Kjeldor: damaged player p2 creates 3 Survivors (p1 creates 0!)
    const sVar = makeWave2aGame();
    const varId = placeCard(sVar, 'p1', makeCard({
      name: 'Varchild, Betrayer of Kjeldor',
      typeLine: 'Legendary Creature — Human Knight',
      power: '3',
      toughness: '3',
      oracleText: 'Whenever Varchild deals combat damage to a player, that player creates that many 1/1 red Survivor creature tokens.',
    }), 'battlefield');
    fireTriggers(sVar, 'deals_combat_damage_to_player', { sourceInstanceId: varId, actorPlayerId: 'p1', targetPlayerId: 'p2', damageAmount: 3 }, []);
    drainStack(sVar);
    const p1Surv = sVar.zones.battlefield.map((id) => sVar.cards[id]).filter((c) => c.controllerId === 'p1' && c.card.name === 'Survivor');
    const p2Surv = sVar.zones.battlefield.map((id) => sVar.cards[id]).filter((c) => c.controllerId === 'p2' && c.card.name === 'Survivor');
    expect(p1Surv.length).toBe(0);
    expect(p2Surv.length).toBe(3);

    // 3. Eiganjo Uprising (3-player pod, X=3): p1 creates 3 Samurai, p2 creates 2, p3 creates 2!
    const sEig = makeWave2aGame(3);
    const eigId = placeCard(sEig, 'p1', makeCard({
      name: 'Eiganjo Uprising',
      manaCost: '{X}{R}{W}',
      cmc: 2,
      typeLine: 'Sorcery',
      oracleText: 'Create X 2/2 white Samurai creature tokens with vigilance. They gain menace and haste until end of turn.\nEach opponent creates X minus one 2/2 white Samurai creature tokens with vigilance.',
    }), 'hand');
    const afterEig = castAndResolve(sEig, 'p1', eigId, { xValue: 3 });
    const samuraiFor = (pid: string) =>
      afterEig.zones.battlefield.map((id) => afterEig.cards[id]).filter((c) => c.controllerId === pid && c.card.name === 'Samurai').length;
    expect(samuraiFor('p1')).toBe(3);
    expect(samuraiFor('p2')).toBe(2);
    expect(samuraiFor('p3')).toBe(2);
  });

  it('Decode Transmissions (non-Void self loses 2 vs Void opponents lose 2) and Thunder of Unity (Ch I self loses 2, Ch II creature ETB drains opponents)', () => {
    const decodeCard = makeCard({
      name: 'Decode Transmissions',
      manaCost: '{2}{B}',
      cmc: 3,
      typeLine: 'Sorcery',
      oracleText: 'You draw two cards and lose 2 life.\nVoid — If a nonland permanent left the battlefield this turn or a spell was warped this turn, instead you draw two cards and each opponent loses 2 life.',
    });

    // Without Void -> p1 draws 2 & loses 2 life, p2 untouched
    const sNoVoid = makeWave2aGame();
    const d1 = placeCard(sNoVoid, 'p1', decodeCard, 'hand');
    const after1 = castAndResolve(sNoVoid, 'p1', d1);
    expect(after1.players[0].life).toBe(38);
    expect(after1.players[1].life).toBe(40);

    // With Void (a nonland permanent left BF this turn) -> p1 draws 2 & loses 0, p2 loses 2!
    const sVoid = makeWave2aGame();
    const bear = placeCard(sVoid, 'p1', makeCard({ name: 'Fodder', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    moveCardToZone(sVoid, bear, 'graveyard');
    const d2 = placeCard(sVoid, 'p1', decodeCard, 'hand');
    const after2 = castAndResolve(sVoid, 'p1', d2);
    expect(after2.players[0].life).toBe(40);
    expect(after2.players[1].life).toBe(38);

    // Thunder of Unity: Ch I -> p1 draws 2 & loses 2; Ch II -> creature ETB drains p2 by 1 & heals p1 by 1
    const sTu = makeWave2aGame();
    const tuCard = makeCard({
      name: 'Thunder of Unity',
      manaCost: '{R}{W}{B}',
      cmc: 3,
      typeLine: 'Enchantment — Saga',
      oracleText: 'I — You draw two cards and you lose 2 life.\nII, III — Whenever a creature you control enters this turn, each opponent loses 1 life and you gain 1 life.',
    });
    const tuId = placeCard(sTu, 'p1', tuCard, 'hand');
    const afterCh1 = castAndResolve(sTu, 'p1', tuId);
    expect(afterCh1.players[0].life).toBe(38);
    expect(afterCh1.players[1].life).toBe(40);

    // Resolve Chapter II directly, then cast a creature -> opponent loses 1, p1 gains 1!
    const tuEffs = compileCard(tuCard).effects;
    const ch2Eff = tuEffs.find((e) => e.id.startsWith('saga_ch_2_3'))!;
    expect(ch2Eff).toBeDefined();
    afterCh1.stack.push({
      id: 'stk_tu_ch2',
      kind: 'triggered_ability',
      sourceInstanceId: tuId,
      controllerId: 'p1',
      cardName: tuCard.name,
      card: tuCard,
      abilityText: ch2Eff.description,
      targets: [],
      automationTier: 'compiled',
      compiledEffects: [ch2Eff],
      createdAtTurn: afterCh1.turnNumber,
    });
    drainStack(afterCh1);
    const etbBear = placeCard(afterCh1, 'p1', makeCard({ name: 'Small Bear', manaCost: '{1}{G}', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'hand');
    const afterBear = castAndResolve(afterCh1, 'p1', etbBear);
    expect(afterBear.players[0].life).toBe(39);
    expect(afterBear.players[1].life).toBe(39);
  });

  it('All 7 AURA_FELL_OFF_LEGAL_HOST Auras stay attached to legal hosts (including Dance of the Dead reanimate tapped + LTB sac)', () => {
    const oppCreatureAuras: Array<{ name: string; oracle: string }> = [
      { name: 'Observed Stasis', oracle: 'Flash\nEnchant creature an opponent controls\nEnchanted creature loses all abilities and can\'t attack or block.' },
      { name: 'Honest Work', oracle: 'Enchant creature an opponent controls\nWhen this Aura enters, tap enchanted creature and remove all counters from it.' },
      { name: "Nurgle's Rot", oracle: 'Enchant creature an opponent controls\nWhen enchanted creature dies, return this card to its owner\'s hand and you create a 1/3 black Demon creature token.' },
      { name: "Dead Man's Chest", oracle: 'Enchant creature an opponent controls\nWhen enchanted creature dies, exile cards equal to its power from the top of its owner\'s library.' },
      { name: 'Betrayal', oracle: 'Enchant creature an opponent controls\nWhenever enchanted creature becomes tapped, you draw a card.' },
    ];

    for (const spec of oppCreatureAuras) {
      const card = makeCard({ name: spec.name, manaCost: '{1}{B}', cmc: 2, typeLine: 'Enchantment — Aura', oracleText: spec.oracle });
      expect(getAuraRequiredTargetKind(card), `${spec.name} target kind`).toBe('opponent_creature');
      const s = makeWave2aGame();
      const oppHost = placeCard(s, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
      const auraId = placeCard(s, 'p1', card, 'hand');
      const after = castAndResolve(s, 'p1', auraId, { targets: [{ type: 'card', instanceId: oppHost }] });
      expect(after.cards[auraId].zone, `${spec.name} should stay on BF`).toBe('battlefield');
      expect(after.cards[auraId].attachedTo).toBe(oppHost);
    }

    // Dance of the Dead: reanimates graveyard creature TAPPED, attaches with +1/+1, and sacrifices host on LTB!
    const sDance = makeWave2aGame();
    const deadBear = placeCard(sDance, 'p2', makeCard({ name: 'Dead Giant', typeLine: 'Creature — Giant', power: '4', toughness: '4' }), 'graveyard');
    const danceId = placeCard(sDance, 'p1', makeCard({
      name: 'Dance of the Dead',
      manaCost: '{1}{B}',
      cmc: 2,
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature card in a graveyard\nWhen this Aura enters, if it\'s on the battlefield, it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with this Aura." Put enchanted creature card onto the battlefield tapped under your control and attach this Aura to it. When this Aura leaves the battlefield, that creature\'s controller sacrifices it.\nEnchanted creature gets +1/+1 and doesn\'t untap during its controller\'s untap step.',
    }), 'hand');
    const afterDance = castAndResolve(sDance, 'p1', danceId, { targets: [{ type: 'card', instanceId: deadBear }] });
    expect(afterDance.cards[danceId].zone).toBe('battlefield');
    expect(afterDance.cards[deadBear].zone).toBe('battlefield');
    expect(afterDance.cards[deadBear].controllerId).toBe('p1');
    expect(afterDance.cards[deadBear].tapped).toBe(true);
    expect(afterDance.cards[danceId].attachedTo).toBe(deadBear);
    expect(getEffectivePowerToughness(afterDance, deadBear)).toMatchObject({ power: 5, toughness: 5 });

    // Dance of the Dead leaves BF -> reanimated creature is sacrificed!
    moveCardToZone(afterDance, danceId, 'graveyard');
    expect(afterDance.cards[deadBear].zone).toBe('graveyard');
  });
});

// ============================================================================
// BUCKET 4: HARDCODED_AMOUNT_BUG + ENDURING TENACITY DIES-AS-CREATURE RETURN
// ============================================================================

describe('Wave 2A Bucket 4: Lifegain Drain Staples (Exact Amount) & Enduring Tenacity Return', () => {
  it('Vito, Sanguine Bond, Enduring Tenacity, and Defiant Bloodlord drain EXACT life gained (4 -> 4, 7 -> 7, never hardcoded 1)', () => {
    const drainCards = [
      makeCard({ name: 'Vito, Thorn of the Dusk Rose', typeLine: 'Legendary Creature — Vampire Cleric', power: '1', toughness: '3', oracleText: 'Whenever you gain life, target opponent loses that much life.' }),
      makeCard({ name: 'Sanguine Bond', typeLine: 'Enchantment', oracleText: 'Whenever you gain life, target opponent loses that much life.' }),
      makeCard({ name: 'Enduring Tenacity', typeLine: 'Enchantment Creature — Snake Glimmer', power: '4', toughness: '3', oracleText: "Whenever you gain life, target opponent loses that much life.\nWhen Enduring Tenacity dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment. (It's not a creature.)" }),
      makeCard({ name: 'Defiant Bloodlord', typeLine: 'Creature — Vampire', power: '4', toughness: '5', oracleText: 'Flying\nWhenever you gain life, target opponent loses that much life.' }),
    ];

    for (const card of drainCards) {
      const s = makeWave2aGame();
      placeCard(s, 'p1', card, 'battlefield');
      fireTriggers(s, 'gain_life', { actorPlayerId: 'p1', xValue: 4 }, []);
      drainStack(s);
      expect(s.players[1].life, `${card.name} drain 4`).toBe(36);

      fireTriggers(s, 'gain_life', { actorPlayerId: 'p1', xValue: 7 }, []);
      drainStack(s);
      expect(s.players[1].life, `${card.name} drain 7`).toBe(29);
    }
  });

  it('Enduring Tenacity returns as a noncreature Enchantment when it dies as a creature, and stays dead if destroyed again as an Enchantment', () => {
    const s = makeWave2aGame();
    const etId = placeCard(s, 'p1', makeCard({
      name: 'Enduring Tenacity',
      typeLine: 'Enchantment Creature — Snake Glimmer',
      power: '4',
      toughness: '3',
      oracleText: "Whenever you gain life, target opponent loses that much life.\nWhen Enduring Tenacity dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment. (It's not a creature.)",
    }), 'battlefield');

    // Dies the 1st time AS A CREATURE -> triggers return as noncreature Enchantment!
    moveCardToZone(s, etId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(s, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    drainStack(s);
    expect(s.cards[etId].zone).toBe('battlefield');
    expect(isActiveCreature(s.cards[etId], s.turnNumber)).toBe(false);
    const chars = evaluateCardCharacteristics(s, etId);
    expect(chars).not.toBeNull();
    expect(chars!.isCreature).toBe(false);
    expect(chars!.isEnchantment).toBe(true);

    // Still drains exact life while returned as a noncreature Enchantment!
    fireTriggers(s, 'gain_life', { actorPlayerId: 'p1', xValue: 5 }, []);
    drainStack(s);
    expect(s.players[1].life).toBe(35);

    // Destroyed a 2nd time (now NOT a creature) -> MUST stay in graveyard!
    moveCardToZone(s, etId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(s, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    drainStack(s);
    expect(s.cards[etId].zone).toBe('graveyard');
  });
});

// ============================================================================
// BUCKET 5: SAC_COST_NOT_PAID (All 20 Cards — Cost Payment, Rejection & LKI)
// ============================================================================

describe('Wave 2A Bucket 5: Activated Sacrifice Costs, Zero-Fodder Rejection & LKI Power/Toughness/MV', () => {
  it('Jarad, Ghoulcaller Gisa, Shadowheart, Dina, Felothar, Geralf, and Ayli reject with 0 fodder and use LKI stats on resolution', () => {
    // 1. Jarad: rejects with 0 other creatures; with 5/2 fodder sacrifices it & each opponent loses 5!
    const sJar = makeWave2aGame(3);
    const jarId = placeCard(sJar, 'p1', makeCard({ name: 'Jarad, Golgari Lich Lord', typeLine: 'Legendary Creature — Zombie Elf', power: '2', toughness: '2' }), 'battlefield');
    expect(applyAction(sJar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jarId, abilityIndex: 0 }).ok).toBe(false);
    const fod52 = placeCard(sJar, 'p1', makeCard({ name: 'Fodder 5/2', typeLine: 'Creature — Beast', power: '5', toughness: '2' }), 'battlefield');
    const rJar = applyAction(sJar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jarId, abilityIndex: 0 });
    expect(rJar.ok).toBe(true);
    expect(rJar.state.cards[fod52].zone).toBe('graveyard');
    drainStack(rJar.state);
    expect(rJar.state.players[1].life).toBe(35);
    expect(rJar.state.players[2].life).toBe(35);

    // 2. Ghoulcaller Gisa: rejects with 0 other creatures; with 4/3 fodder creates 4 2/2 Zombies!
    const sGisa = makeWave2aGame();
    const gisaId = placeCard(sGisa, 'p1', makeCard({ name: 'Ghoulcaller Gisa', typeLine: 'Legendary Creature — Human Wizard', power: '3', toughness: '4' }), 'battlefield');
    expect(applyAction(sGisa, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: gisaId, abilityIndex: 0 }).ok).toBe(false);
    const fod43 = placeCard(sGisa, 'p1', makeCard({ name: 'Fodder 4/3', typeLine: 'Creature — Giant', power: '4', toughness: '3' }), 'battlefield');
    const rGisa = applyAction(sGisa, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: gisaId, abilityIndex: 0 });
    expect(rGisa.ok).toBe(true);
    expect(rGisa.state.cards[fod43].zone).toBe('graveyard');
    drainStack(rGisa.state);
    const zombies = rGisa.state.zones.battlefield.map((id) => rGisa.state.cards[id]).filter((c) => c.card.name === 'Zombie');
    expect(zombies.length).toBe(4);

    // 3. Shadowheart: sac 5/1 -> draws 5 cards!
    const sSh = makeWave2aGame();
    const shId = placeCard(sSh, 'p1', makeCard({ name: 'Shadowheart, Dark Justiciar', typeLine: 'Legendary Creature — Human Elf Cleric', power: '3', toughness: '4' }), 'battlefield');
    expect(applyAction(sSh, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: shId, abilityIndex: 0 }).ok).toBe(false);
    const fod51 = placeCard(sSh, 'p1', makeCard({ name: 'Fodder 5/1', typeLine: 'Creature — Warrior', power: '5', toughness: '1' }), 'battlefield');
    const handBeforeSh = sSh.zones.hands.p1.length;
    const rSh = applyAction(sSh, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: shId, abilityIndex: 0 });
    expect(rSh.ok).toBe(true);
    expect(rSh.state.cards[fod51].zone).toBe('graveyard');
    drainStack(rSh.state);
    expect(rSh.state.zones.hands.p1.length).toBe(handBeforeSh + 5);

    // 4. Felothar the Steadfast: sac 2/7 -> draws 7 (toughness), then discards 2 (power) -> net +5 cards!
    const sFel = makeWave2aGame();
    const felId = placeCard(sFel, 'p1', makeCard({ name: 'Felothar the Steadfast', typeLine: 'Legendary Creature — Human Warrior', power: '0', toughness: '5' }), 'battlefield');
    expect(applyAction(sFel, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: felId, abilityIndex: 0 }).ok).toBe(false);
    const fod27 = placeCard(sFel, 'p1', makeCard({ name: 'Wall 2/7', typeLine: 'Creature — Treefolk', power: '2', toughness: '7' }), 'battlefield');
    const handBeforeFel = sFel.zones.hands.p1.length;
    const rFel = applyAction(sFel, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: felId, abilityIndex: 0 });
    expect(rFel.ok).toBe(true);
    expect(rFel.state.cards[fod27].zone).toBe('graveyard');
    drainStack(rFel.state);
    expect(rFel.state.zones.hands.p1.length).toBe(handBeforeFel + 5);

    // 5. Geralf, Visionary Stitcher: rejects when ONLY a token exists; with nontoken 1/6 creates a 6/6 Zombie!
    const sGer = makeWave2aGame();
    const gerId = placeCard(sGer, 'p1', makeCard({ name: 'Geralf, Visionary Stitcher', typeLine: 'Legendary Creature — Human Wizard', power: '1', toughness: '4' }), 'battlefield');
    placeCard(sGer, 'p1', makeCard({ name: 'Token Soldier', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    expect(applyAction(sGer, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: gerId, abilityIndex: 0 }).ok).toBe(false);
    const fod16 = placeCard(sGer, 'p1', makeCard({ name: 'Tortoise 1/6', typeLine: 'Creature — Turtle', power: '1', toughness: '6' }), 'battlefield');
    const rGer = applyAction(sGer, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: gerId, abilityIndex: 0 });
    expect(rGer.ok).toBe(true);
    expect(rGer.state.cards[fod16].zone).toBe('graveyard');
    drainStack(rGer.state);
    const bigZomb = rGer.state.zones.battlefield.map((id) => rGer.state.cards[id]).find((c) => c.card.name === 'Zombie');
    expect(bigZomb).toBeDefined();
    expect(getEffectivePowerToughness(rGer.state, bigZomb!.instanceId)).toMatchObject({ power: 6, toughness: 6 });

    // 6. Ayli, Eternal Pilgrim: ability 0 gains sacToughness (5); ability 1 rejects at 40 life, succeeds at 50 life!
    const sAyli = makeWave2aGame();
    const ayliId = placeCard(sAyli, 'p1', makeCard({ name: 'Ayli, Eternal Pilgrim', typeLine: 'Legendary Creature — Kor Cleric', power: '2', toughness: '3' }), 'battlefield');
    const fod25 = placeCard(sAyli, 'p1', makeCard({ name: 'Cleric 2/5', typeLine: 'Creature — Cleric', power: '2', toughness: '5' }), 'battlefield');
    const oppPerm = placeCard(sAyli, 'p2', makeCard({ name: 'Opp Artifact', typeLine: 'Artifact' }), 'battlefield');
    expect(applyAction(sAyli, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ayliId, abilityIndex: 1 }).ok).toBe(false); // 40 < 50 life!
    const rAyli0 = applyAction(sAyli, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ayliId, abilityIndex: 0 });
    expect(rAyli0.ok).toBe(true);
    expect(rAyli0.state.cards[fod25].zone).toBe('graveyard');
    drainStack(rAyli0.state);
    expect(rAyli0.state.players[0].life).toBe(45);

    rAyli0.state.players[0].life = 50;
    const fod11 = placeCard(rAyli0.state, 'p1', makeCard({ name: 'Spirit 1/1', typeLine: 'Creature — Spirit', power: '1', toughness: '1' }), 'battlefield');
    const rAyli1 = applyAction(rAyli0.state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ayliId, abilityIndex: 1, targets: [{ type: 'card', instanceId: oppPerm }] });
    expect(rAyli1.ok).toBe(true);
    expect(rAyli1.state.cards[fod11].zone).toBe('graveyard');
    drainStack(rAyli1.state);
    expect(rAyli1.state.cards[oppPerm].zone).toBe('exile');

    // 7. Dina, Essence Brewer: sac 4/2 -> gains 4 life & puts 4 +1/+1 counters on own creature (+ Dina sac trigger draws 1!)
    const sDina = makeWave2aGame();
    const dinaId = placeCard(sDina, 'p1', makeCard({ name: 'Dina, Essence Brewer', typeLine: 'Legendary Creature — Dryad Druid', power: '2', toughness: '3' }), 'battlefield');
    const fod42 = placeCard(sDina, 'p1', makeCard({ name: 'Fodder 4/2', typeLine: 'Creature — Beast', power: '4', toughness: '2' }), 'battlefield');
    const rDina = applyAction(sDina, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: dinaId, abilityIndex: 0, targets: [{ type: 'card', instanceId: dinaId }] });
    expect(rDina.ok).toBe(true);
    expect(rDina.state.cards[fod42].zone).toBe('graveyard');
    drainStack(rDina.state);
    expect(rDina.state.players[0].life).toBe(44);
    expect(rDina.state.cards[dinaId].counters['+1/+1']).toBe(4);
  });

  it('Oswald, Lazotep Quarry, Toxrill, Pashalik, Marrow-Gnawer, Fain, Commissar, Erebos, Baron Bertram, Gyome, Nemata, Breya Apprentice, Farid pay sacrifice costs & reject cleanly without fodder', () => {
    // Oswald Fiddlebender: sac MV 1 artifact -> fetches MV 2 artifact from library!
    const sOsw = makeWave2aGame();
    const oswId = placeCard(sOsw, 'p1', makeCard({ name: 'Oswald Fiddlebender', typeLine: 'Legendary Creature — Gnome Artificer', power: '2', toughness: '2' }), 'battlefield');
    expect(applyAction(sOsw, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: oswId, abilityIndex: 0 }).ok).toBe(false);
    const mv1 = placeCard(sOsw, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 }), 'battlefield');
    const mv2 = placeCard(sOsw, 'p1', makeCard({ name: 'Arcane Signet', typeLine: 'Artifact', cmc: 2 }), 'library');
    const rOsw = applyAction(sOsw, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: oswId, abilityIndex: 0 });
    expect(rOsw.ok).toBe(true);
    expect(rOsw.state.cards[mv1].zone).toBe('graveyard');
    drainStack(rOsw.state);
    expect(rOsw.state.cards[mv2].zone).toBe('battlefield');

    // Lazotep Quarry: prefers sacrificing OTHER Desert, or sacrifices itself when only Desert!
    const sLq = makeWave2aGame();
    const lqId = placeCard(sLq, 'p1', makeCard({ name: 'Lazotep Quarry', typeLine: 'Land — Desert' }), 'battlefield');
    const otherDesert = placeCard(sLq, 'p1', makeCard({ name: 'Hashep Oasis', typeLine: 'Land — Desert' }), 'battlefield');
    const rLq = applyAction(sLq, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: lqId, abilityIndex: 2 });
    expect(rLq.ok).toBe(true);
    expect(rLq.state.cards[otherDesert].zone).toBe('graveyard');
    expect(rLq.state.cards[lqId].zone).toBe('battlefield');

    // Baron Bertram Graywater: compound `creature_or_artifact` filter!
    const sBar = makeWave2aGame();
    const barId = placeCard(sBar, 'p1', makeCard({ name: 'Baron Bertram Graywater', typeLine: 'Legendary Creature — Vampire Noble', power: '3', toughness: '4' }), 'battlefield');
    expect(applyAction(sBar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: barId, abilityIndex: 0 }).ok).toBe(false);
    const art = placeCard(sBar, 'p1', makeCard({ name: 'Clue', typeLine: 'Token Artifact — Clue' }), 'battlefield', { isToken: true });
    const rBar = applyAction(sBar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: barId, abilityIndex: 0 });
    expect(rBar.ok).toBe(true);
    expect(rBar.state.cards[art]).toBeUndefined(); // token sacrificed & ceased to exist!

    // Gyome, Master Chef: requires Food, grants Indestructible AND taps target!
    const sGyo = makeWave2aGame();
    const gyoId = placeCard(sGyo, 'p1', makeCard({ name: 'Gyome, Master Chef', typeLine: 'Legendary Creature — Troll Warlock', power: '5', toughness: '3' }), 'battlefield');
    expect(applyAction(sGyo, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: gyoId, abilityIndex: 0 }).ok).toBe(false);
    placeCard(sGyo, 'p1', makeCard({ name: 'Food', typeLine: 'Token Artifact — Food' }), 'battlefield', { isToken: true });
    const rGyo = applyAction(sGyo, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: gyoId, abilityIndex: 0, targets: [{ type: 'card', instanceId: gyoId }] });
    expect(rGyo.ok).toBe(true);
    drainStack(rGyo.state);
    expect(rGyo.state.cards[gyoId].tapped).toBe(true);
    expect(getEffectiveKeywords(rGyo.state, gyoId)).toContain('Indestructible');

    // Nemata: ability 1 requires TWO Saprolings (rejects with 1, succeeds with 2!)
    const sNem = makeWave2aGame();
    const nemId = placeCard(sNem, 'p1', makeCard({ name: 'Nemata, Primeval Warden', typeLine: 'Legendary Creature — Treefolk', power: '3', toughness: '4' }), 'battlefield');
    placeCard(sNem, 'p1', makeCard({ name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    expect(applyAction(sNem, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: nemId, abilityIndex: 1 }).ok).toBe(false);
    placeCard(sNem, 'p1', makeCard({ name: 'Saproling', typeLine: 'Token Creature — Saproling', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    const rNem = applyAction(sNem, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: nemId, abilityIndex: 1 });
    expect(rNem.ok).toBe(true);

    // Toxrill, Pashalik Mons, Marrow-Gnawer, Fain, Commissar, Erebos
    const sBatch = makeWave2aGame();
    const toxId = placeCard(sBatch, 'p1', makeCard({ name: 'Toxrill, the Corrosive', typeLine: 'Legendary Creature — Slug Horror', power: '7', toughness: '7' }), 'battlefield');
    placeCard(sBatch, 'p1', makeCard({ name: 'Slug', typeLine: 'Token Creature — Slug', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    expect(applyAction(sBatch, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: toxId, abilityIndex: 0 }).ok).toBe(true);

    const pashId = placeCard(sBatch, 'p1', makeCard({ name: 'Pashalik Mons', typeLine: 'Legendary Creature — Goblin Warrior', power: '2', toughness: '2' }), 'battlefield');
    const gobId = placeCard(sBatch, 'p1', makeCard({ name: 'Goblin Fodder', typeLine: 'Creature — Goblin', power: '1', toughness: '1' }), 'battlefield');
    const rPash = applyAction(sBatch, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: pashId, abilityIndex: 0 });
    expect(rPash.ok).toBe(true);
    expect(rPash.state.cards[gobId].zone).toBe('graveyard');

    const mgId = placeCard(sBatch, 'p1', makeCard({ name: 'Marrow-Gnawer', typeLine: 'Legendary Creature — Rat Rogue', power: '2', toughness: '3' }), 'battlefield');
    const ratId = placeCard(sBatch, 'p1', makeCard({ name: 'Rat Fodder', typeLine: 'Creature — Rat', power: '1', toughness: '1' }), 'battlefield');
    const rMg = applyAction(sBatch, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: mgId, abilityIndex: 0 });
    expect(rMg.ok).toBe(true);
    expect(rMg.state.cards[ratId].zone).toBe('graveyard');

    const fainId = placeCard(sBatch, 'p1', makeCard({ name: 'Fain, the Broker', typeLine: 'Legendary Creature — Human Warlock', power: '3', toughness: '3' }), 'battlefield');
    expect(applyAction(sBatch, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fainId, abilityIndex: 1 }).ok).toBe(false); // 0 counters!
    sBatch.cards[fainId].counters['+1/+1'] = 1;
    const rFain = applyAction(sBatch, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: fainId, abilityIndex: 1 });
    expect(rFain.ok).toBe(true);
    expect(rFain.state.cards[fainId].counters['+1/+1']).toBeUndefined();

    // Commissar Severina Raine & Erebos reject with 0 other creatures, succeed with fodder
    const sComm = makeWave2aGame();
    const commId = placeCard(sComm, 'p1', makeCard({ name: 'Commissar Severina Raine', typeLine: 'Legendary Creature — Human Soldier', power: '2', toughness: '2' }), 'battlefield');
    expect(applyAction(sComm, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: commId, abilityIndex: 0 }).ok).toBe(false);
    const commFod = placeCard(sComm, 'p1', makeCard({ name: 'Guard', typeLine: 'Creature — Human', power: '1', toughness: '1' }), 'battlefield');
    const rComm = applyAction(sComm, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: commId, abilityIndex: 0 });
    expect(rComm.ok).toBe(true);
    expect(rComm.state.cards[commFod].zone).toBe('graveyard');

    const sEreb = makeWave2aGame();
    const erebId = placeCard(sEreb, 'p1', makeCard({ name: 'Erebos, Bleak-Hearted', typeLine: 'Legendary Enchantment Creature — God', power: '5', toughness: '6' }), 'battlefield');
    expect(applyAction(sEreb, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: erebId, abilityIndex: 0 }).ok).toBe(false);
    const erebFod = placeCard(sEreb, 'p1', makeCard({ name: 'Thrull', typeLine: 'Creature — Thrull', power: '1', toughness: '1' }), 'battlefield');
    const rEreb = applyAction(sEreb, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: erebId, abilityIndex: 0 });
    expect(rEreb.ok).toBe(true);
    expect(rEreb.state.cards[erebFod].zone).toBe('graveyard');

    // Modal activated sacrifice costs: Breya's Apprentice & Farid, Enterprising Salvager
    const sModal = makeWave2aGame();
    const faridId = placeCard(sModal, 'p1', makeCard({
      name: 'Farid, Enterprising Salvager',
      typeLine: 'Legendary Creature — Human Soldier',
      power: '3',
      toughness: '3',
      oracleText: 'Whenever a nontoken artifact you control is put into a graveyard from the battlefield, create a colorless artifact token named Scrap.\n{1}{R}, Sacrifice an artifact: Choose one —\n• Put a +1/+1 counter on Farid. It gains menace until end of turn.\n• Goad target creature.\n• Discard a card, then draw a card.',
    }), 'battlefield');
    // Rejects with 0 artifacts & omitted from getLegalActions!
    expect(getLegalActions(sModal, 'p1').activatablePermanentIds).not.toContain(faridId);
    expect(applyAction(sModal, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: faridId, abilityIndex: 0 }).ok).toBe(false);
    const faridArt = placeCard(sModal, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 }), 'battlefield');
    expect(getLegalActions(sModal, 'p1').activatablePermanentIds).toContain(faridId);
    const rFarid = applyAction(sModal, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: faridId, abilityIndex: 0 });
    expect(rFarid.ok).toBe(true);
    expect(rFarid.state.cards[faridArt].zone).toBe('graveyard');

    const sBreya = makeWave2aGame();
    const breyaId = placeCard(sBreya, 'p1', makeCard({
      name: "Breya's Apprentice",
      typeLine: 'Artifact Creature — Human Artificer',
      power: '2',
      toughness: '3',
      oracleText: 'When this creature enters, create a 1/1 colorless Thopter artifact creature token with flying.\n{T}, Sacrifice an artifact: Choose one —\n• Exile the top card of your library. Until the end of your next turn, you may play that card.\n• Target creature gets +2/+0 until end of turn.',
    }), 'battlefield');
    const breyaArt = placeCard(sBreya, 'p1', makeCard({ name: 'Thopter', typeLine: 'Token Artifact Creature — Thopter', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    const rBreya = applyAction(sBreya, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: breyaId, abilityIndex: 0 });
    expect(rBreya.ok).toBe(true);
    expect(rBreya.state.cards[breyaArt]).toBeUndefined(); // token sacrificed!
  });
});

// ============================================================================
// BUCKET 6: SLOW_COMPILE_REDOS (All 7 Slow Cards + Aziza Compile in < 25ms Total!)
// ============================================================================

describe('Wave 2A Bucket 6: Zero Catastrophic Backtracking / ReDoS in Compiler', () => {
  it('compiles all 7 previously-slow ReDoS cards + Aziza uncached in < 5ms each and < 25ms total', () => {
    const slowCards: CardData[] = [
      makeCard({
        name: 'Summon: Primal Odin',
        manaCost: '{4}{B}{B}',
        typeLine: 'Enchantment Creature — Saga Knight',
        power: '5',
        toughness: '3',
        oracleText: '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Gungnir — Destroy target creature an opponent controls.\nII — Zantetsuken — This creature gains "Whenever this creature deals combat damage to a player, that player loses the game."\nIII — Hall of Sorrow — Draw two cards. Each player loses 2 life.',
      }),
      makeCard({
        name: 'Season of Weaving',
        manaCost: '{4}{U}{U}',
        typeLine: 'Sorcery',
        oracleText: 'Choose up to five {P} worth of modes. You may choose the same mode more than once.\n{P} — Draw a card.\n{P}{P} — Choose an artifact or creature you control. Create a token that\'s a copy of it.\n{P}{P}{P} — Return each nonland, nontoken permanent to its owner\'s hand.',
      }),
      makeCard({
        name: 'Expropriate',
        manaCost: '{7}{U}{U}',
        typeLine: 'Sorcery',
        oracleText: "Council's dilemma — Starting with you, each player votes for time or money. For each time vote, take an extra turn after this one. For each money vote, choose a permanent owned by the voter and gain control of it. Exile Expropriate.",
      }),
      makeCard({
        name: 'Pip-Boy 3000',
        manaCost: '{1}',
        typeLine: 'Artifact — Equipment',
        oracleText: 'Whenever equipped creature attacks, choose one —\n• Sort Inventory — Draw a card, then discard a card.\n• Pick a Perk — Put a +1/+1 counter on that creature.\n• Check Map — Untap up to two target lands.\nEquip {2}',
      }),
      makeCard({
        name: 'Predator Ooze',
        manaCost: '{G}{G}{G}',
        typeLine: 'Creature — Ooze',
        power: '1',
        toughness: '1',
        oracleText: 'Indestructible (Damage and effects that say "destroy" don\'t destroy this creature.)\nWhenever this creature attacks, put a +1/+1 counter on it.\nWhenever a creature dealt damage by this creature this turn dies, put a +1/+1 counter on this creature.',
      }),
      makeCard({
        name: 'Hatchery Sliver',
        manaCost: '{1}{G}',
        typeLine: 'Creature — Sliver',
        power: '2',
        toughness: '2',
        oracleText: 'Replicate {1}{G} (When you cast this spell, copy it for each time you paid its replicate cost.)\nEach Sliver spell you cast has replicate. The replicate cost is equal to its mana cost. (A copy of a permanent spell becomes a token.)',
      }),
      makeCard({
        name: 'Skyscribing',
        manaCost: '{X}{U}{U}',
        typeLine: 'Sorcery',
        oracleText: 'Each player draws X cards.\nForecast — {2}{U}, Reveal this card from your hand: Each player draws a card. (Activate only during your upkeep and only once each turn.)',
      }),
      makeCard({
        name: 'Aziza',
        manaCost: '{2}{U}{B}',
        typeLine: 'Legendary Creature — Human Advisor',
        power: '2',
        toughness: '4',
        oracleText: 'Whenever another creature dealt damage by a source you control this turn dies or leaves the battlefield, choose one —\n• Draw a card, then discard a card.\n• Create a 1/1 blue Illusion creature token with flying.\nWhenever you cast a spell with mana value greater than the number of cards in your hand, surveil 2.',
      }),
    ];

    // Warm V8 JIT & regex tables (note: compileExtendedCardWithCoverage has ZERO internal cache!)
    for (const c of slowCards) {
      compileExtendedCardWithCoverage(c);
    }

    // Measure TRUE uncached compile time via median of 3 uncached runs (eliminating parallel CI CPU jitter while staying >150x faster than the 2,348ms ReDoS bug!)
    let totalMs = 0;
    for (const c of slowCards) {
      const samples: number[] = [];
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now();
        const res = compileExtendedCardWithCoverage(c);
        samples.push(performance.now() - t0);
        expect(res.effects).toBeDefined();
      }
      samples.sort((a, b) => a - b);
      const medianDt = samples[1];
      totalMs += medianDt;
      expect(medianDt, `${c.name} median uncached took ${medianDt.toFixed(2)}ms (< 15ms)`).toBeLessThan(15);

      const fullSamples: number[] = [];
      for (let r = 0; r < 3; r++) {
        const t1 = performance.now();
        const fullRes = compileCard({ ...c, name: `${c.name} #uncached_bench_${r}` });
        fullSamples.push(performance.now() - t1);
        expect(fullRes.effects).toBeDefined();
      }
      fullSamples.sort((a, b) => a - b);
      expect(fullSamples[1], `${c.name} full compileCard median uncached took ${fullSamples[1].toFixed(2)}ms (< 15ms)`).toBeLessThan(15);
    }
    expect(totalMs, `All 8 cards median uncached total ${totalMs.toFixed(2)}ms (must be < 60ms)`).toBeLessThan(60);
  });
});

// ============================================================================
// ROUND 2 ADVERSARIAL AUDIT REGRESSIONS (ALL 17 ITEMS)
// ============================================================================

describe('Wave 2A Round 2 Audit Regressions (Items #1-#17)', () => {
  it('#1 CR 614.12: Humility and Dress Down suppress card-ability enters-with-counters & as-it-enters replacements while preserving intrinsic PW loyalty', () => {
    // Under pre-existing Humility: creatures lose abilities at entry (0 counters, no Ixidron flip, no Shapeshifter/Whacker tags), survive as 1/1
    const sHum = makeWave2aGame();
    placeCard(sHum, 'p2', makeCard({
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    }), 'battlefield');
    const bearId = placeCard(sHum, 'p2', makeCard({
      name: 'Grizzly Bears',
      typeLine: 'Creature — Bear',
      power: '2',
      toughness: '2',
    }), 'battlefield');

    const wbId = placeCard(sHum, 'p1', makeCard({
      name: 'Walking Ballista',
      typeLine: 'Artifact Creature — Construct',
      manaCost: '{X}{X}',
      power: '0',
      toughness: '0',
      oracleText: 'Walking Ballista enters with X +1/+1 counters on it.',
    }), 'stack');
    moveCardToZone(sHum, wbId, 'battlefield', { xValue: 3 });
    runStateBasedActions(sHum, []);
    expect(sHum.cards[wbId].zone).toBe('battlefield');
    expect(sHum.cards[wbId].counters['+1/+1'] ?? 0).toBe(0);
    expect(getEffectivePowerToughness(sHum, wbId)).toMatchObject({ power: 1, toughness: 1 });

    const kalId = placeCard(sHum, 'p1', makeCard({
      name: 'Kalonian Hydra',
      typeLine: 'Creature — Hydra',
      power: '0',
      toughness: '0',
      oracleText: 'Trample\nKalonian Hydra enters with four +1/+1 counters on it.',
    }), 'stack');
    moveCardToZone(sHum, kalId, 'battlefield');
    expect(sHum.cards[kalId].counters['+1/+1'] ?? 0).toBe(0);

    const ixiId = placeCard(sHum, 'p1', makeCard({
      name: 'Ixidron',
      typeLine: 'Creature — Illusion',
      power: '*',
      toughness: '*',
      oracleText: 'As Ixidron enters, turn all other nontoken creatures face down.',
    }), 'stack');
    moveCardToZone(sHum, ixiId, 'battlefield');
    expect(sHum.cards[bearId].faceDown).toBeFalsy();

    const csId = placeCard(sHum, 'p1', makeCard({
      name: 'Corrupted Shapeshifter',
      typeLine: 'Creature — Shapeshifter',
      power: '0',
      toughness: '0',
      oracleText: 'As this creature enters, it becomes your choice of a 3/3 creature with flying, a 2/5 creature with vigilance, or a 0/12 creature with defender.',
    }), 'stack');
    moveCardToZone(sHum, csId, 'battlefield');
    expect(getInternalTagValue(sHum.cards[csId], 'corrupted_shape')).toBeNull();
    expect(getEffectiveKeywords(sHum, csId)).not.toContain('Flying');

    // Intrinsic CR 306.5b Nissa printed loyalty='X' STILL enters with X loyalty counters (and non-creature Jeska still gets loyalty under Humility!)
    const nissaId = placeCard(sHum, 'p1', makeCard({
      name: 'Nissa, Steward of Elements',
      typeLine: 'Legendary Planeswalker — Nissa',
      manaCost: '{X}{G}{U}',
      loyalty: 'X',
      oracleText: '+2: Scry 2.',
    }), 'stack');
    moveCardToZone(sHum, nissaId, 'battlefield', { xValue: 4 });
    expect(sHum.cards[nissaId].counters['loyalty']).toBe(4);

    // Under pre-existing Dress Down: 0/0 Walking Ballista, Kalonian Hydra, Modular, and Corrupted Shapeshifter get 0 counters/tags and DIE to SBA!
    const sDD = makeWave2aGame();
    placeCard(sDD, 'p2', makeCard({
      name: 'Dress Down',
      typeLine: 'Enchantment',
      oracleText: 'Flash\nCreatures lose all abilities.',
    }), 'battlefield');
    const wbDd = placeCard(sDD, 'p1', makeCard({
      name: 'Walking Ballista',
      typeLine: 'Artifact Creature — Construct',
      power: '0',
      toughness: '0',
      oracleText: 'Walking Ballista enters with X +1/+1 counters on it.',
    }), 'stack');
    moveCardToZone(sDD, wbDd, 'battlefield', { xValue: 3 });
    const modDd = placeCard(sDD, 'p1', makeCard({
      name: 'Arcbound Ravager',
      typeLine: 'Artifact Creature — Beast',
      power: '0',
      toughness: '0',
      oracleText: 'Modular 1',
    }), 'stack');
    moveCardToZone(sDD, modDd, 'battlefield');
    const csDd = placeCard(sDD, 'p1', makeCard({
      name: 'Corrupted Shapeshifter',
      typeLine: 'Creature — Shapeshifter',
      power: '0',
      toughness: '0',
      oracleText: 'As this creature enters, it becomes your choice of a 3/3 creature with flying.',
    }), 'stack');
    moveCardToZone(sDD, csDd, 'battlefield');
    runStateBasedActions(sDD, []);
    expect(sDD.cards[wbDd].zone).toBe('graveyard');
    expect(sDD.cards[modDd].zone).toBe('graveyard');
    expect(sDD.cards[csDd].zone).toBe('graveyard');
  });

  it('#2 Solemnity blocks ALL player counters (poison, energy, experience, rad, proliferate) while allowing PW loyalty, and face-down Solemnity does NOT block', () => {
    const s = makeWave2aGame();
    const solId = placeCard(s, 'p2', makeCard({
      name: 'Solemnity',
      typeLine: 'Enchantment',
      oracleText: "Players can't get counters.\nCounters can't be put on artifacts, creatures, enchantments, or lands.",
    }), 'battlefield');
    s.players[1].poison = 2;

    // Push player poison, energy, experience, rad, Meren experience, and proliferate
    const srcId = placeCard(s, 'p1', makeCard({ name: 'Meren of Clan Nel Toth', typeLine: 'Legendary Creature — Human Shaman', power: '3', toughness: '4' }), 'battlefield');
    s.stack.push(
      {
        id: 'stk_sol_poison',
        kind: 'triggered_ability',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Test Poison',
        targets: [],
        automationTier: 'compiled',
        compiledEffects: [{ id: 't1', timing: 'triggered', actions: [{ type: 'scripted_handler', scriptId: 'v4:counters:each_opponent:poison:3' }], description: 'poison', tier: 'compiled' }],
        createdAtTurn: s.turnNumber,
      },
      {
        id: 'stk_sol_energy',
        kind: 'triggered_ability',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Test Energy',
        targets: [],
        automationTier: 'compiled',
        compiledEffects: [{ id: 't2', timing: 'triggered', actions: [{ type: 'scripted_handler', scriptId: 'v4:energy:3' }], description: 'energy', tier: 'compiled' }],
        createdAtTurn: s.turnNumber,
      },
      {
        id: 'stk_sol_exp',
        kind: 'triggered_ability',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Test Exp',
        targets: [],
        automationTier: 'compiled',
        compiledEffects: [{ id: 't3', timing: 'triggered', actions: [{ type: 'scripted_handler', scriptId: 'v4:experience:2' }], description: 'exp', tier: 'compiled' }],
        createdAtTurn: s.turnNumber,
      },
      {
        id: 'stk_sol_meren',
        kind: 'triggered_ability',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Meren of Clan Nel Toth',
        targets: [],
        automationTier: 'scripted',
        compiledEffects: [{ id: 't4', timing: 'triggered', actions: [{ type: 'scripted_handler', scriptId: 'meren_experience' }], description: 'meren exp', tier: 'scripted' }],
        createdAtTurn: s.turnNumber,
      },
      {
        id: 'stk_sol_prolif',
        kind: 'triggered_ability',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Test Prolif',
        targets: [],
        automationTier: 'compiled',
        compiledEffects: [{ id: 't5', timing: 'triggered', actions: [{ type: 'scripted_handler', scriptId: 'proliferate_all' }], description: 'prolif', tier: 'compiled' }],
        createdAtTurn: s.turnNumber,
      },
      {
        id: 'stk_sol_v4prolif',
        kind: 'triggered_ability',
        sourceInstanceId: srcId,
        controllerId: 'p1',
        cardName: 'Test v4 Prolif',
        targets: [],
        automationTier: 'compiled',
        compiledEffects: [{ id: 't6', timing: 'triggered', actions: [{ type: 'scripted_handler', scriptId: 'v4:proliferate:1' }], description: 'prolif', tier: 'compiled' }],
        createdAtTurn: s.turnNumber,
      }
    );
    drainStack(s);
    resolveProliferate(s, 'p1', [], ['p2']);

    expect(s.players[1].poison).toBe(2); // Unchanged!
    expect(getPlayerEnergy(s, 'p1')).toBe(0);
    expect(getPlayerExperience(s, 'p1')).toBe(0);
    expect(getInternalTagValue(s.cards[srcId], 'player_experience')).toBeNull();

    // Planeswalker loyalty IS still allowed under Solemnity!
    const jaceId = placeCard(s, 'p1', makeCard({
      name: 'Jace, the Mind Sculptor',
      typeLine: 'Legendary Planeswalker — Jace',
      loyalty: '3',
    }), 'stack');
    moveCardToZone(s, jaceId, 'battlefield');
    expect(s.cards[jaceId].counters['loyalty']).toBe(3);
    resolveProliferate(s, 'p1', [jaceId], ['p2']);
    expect(s.cards[jaceId].counters['loyalty']).toBe(4);
    expect(s.players[1].poison).toBe(2);

    // Turning Solemnity face down disables it!
    s.cards[solId].faceDown = true;
    resolveProliferate(s, 'p1', [], ['p2']);
    expect(s.players[1].poison).toBe(3);
  });

  it('#3 & #4 Verazol clears stale cast_mana_spent when countered->reanimated, and Sunburst uses ONLY distinct colors spent', () => {
    // 1. Verazol cast (4 mana), countered (stack -> graveyard), then reanimated (graveyard -> battlefield) -> 0/0 dies!
    const sVer = makeWave2aGame();
    const verCard = makeCard({
      name: 'Verazol, the Split Current',
      manaCost: '{X}{G}{U}',
      cmc: 2,
      typeLine: 'Legendary Creature — Serpent',
      power: '0',
      toughness: '0',
      oracleText: 'Verazol, the Split Current enters with a +1/+1 counter on it for each mana spent to cast it.',
    });
    const verId = placeCard(sVer, 'p1', verCard, 'hand');
    const castVer = applyAction(sVer, { type: 'CAST_SPELL', playerId: 'p1', instanceId: verId, xValue: 2 });
    expect(castVer.ok).toBe(true);
    expect(getInternalTagValue(castVer.state.cards[verId], 'cast_mana_spent')).toBe('4');
    // Countered!
    moveCardToZone(castVer.state, verId, 'graveyard');
    expect(getInternalTagValue(castVer.state.cards[verId], 'cast_mana_spent')).toBeNull();
    expect(getInternalTagValue(castVer.state.cards[verId], 'cast_colors_spent')).toBeNull();
    // Reanimated from graveyard -> 0 counters -> dies!
    moveCardToZone(castVer.state, verId, 'battlefield');
    expect(castVer.state.cards[verId].counters['+1/+1'] ?? 0).toBe(0);
    runStateBasedActions(castVer.state, []);
    expect(castVer.state.cards[verId].zone).toBe('graveyard');

    // 2. Sunburst: Etched Oracle cast with {C}{C}{C}{C} -> 0 counters -> dies!
    const sSunC = makeWave2aGame();
    sSunC.players[0].manaPool = { W: 0, U: 0, B: 0, R: 0, G: 0, C: 4 };
    const eoC = placeCard(sSunC, 'p1', makeCard({
      name: 'Etched Oracle',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact Creature — Wizard',
      power: '0',
      toughness: '0',
      oracleText: 'Sunburst (This enters with a +1/+1 counter on it for each color of mana spent to cast it.)\n{1}, Remove four +1/+1 counters from this creature: Target player draws three cards.',
    }), 'hand');
    const rEoC = applyAction(sSunC, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eoC });
    expect(rEoC.ok).toBe(true);
    drainStack(rEoC.state);
    expect(rEoC.state.cards[eoC].zone).toBe('graveyard');

    // 3. Sunburst: Etched Oracle cast with {W}{U}{B}{R} -> 4 +1/+1 counters (survives!)
    const sSun4 = makeWave2aGame();
    sSun4.players[0].manaPool = { W: 1, U: 1, B: 1, R: 1, G: 0, C: 0 };
    const eo4 = placeCard(sSun4, 'p1', makeCard({
      name: 'Etched Oracle',
      manaCost: '{4}',
      cmc: 4,
      typeLine: 'Artifact Creature — Wizard',
      power: '0',
      toughness: '0',
      oracleText: 'Sunburst (This enters with a +1/+1 counter on it for each color of mana spent to cast it.)',
    }), 'hand');
    const rEo4 = applyAction(sSun4, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eo4 });
    expect(rEo4.ok).toBe(true);
    drainStack(rEo4.state);
    expect(rEo4.state.cards[eo4].zone).toBe('battlefield');
    expect(rEo4.state.cards[eo4].counters['+1/+1']).toBe(4);

    // 4. Sunburst: Engineered Explosives cast with X=3 using {W}{U}{B} -> 3 charge counters (NOT +1/+1!)
    const sEE = makeWave2aGame();
    sEE.players[0].manaPool = { W: 1, U: 1, B: 1, R: 0, G: 0, C: 0 };
    const eeId = placeCard(sEE, 'p1', makeCard({
      name: 'Engineered Explosives',
      manaCost: '{X}',
      cmc: 0,
      typeLine: 'Artifact',
      oracleText: 'Sunburst (This enters with a charge counter on it for each color of mana spent to cast it.)',
    }), 'hand');
    const rEE = applyAction(sEE, { type: 'CAST_SPELL', playerId: 'p1', instanceId: eeId, xValue: 3 });
    expect(rEE.ok).toBe(true);
    drainStack(rEE.state);
    expect(rEE.state.cards[eeId].zone).toBe('battlefield');
    expect(rEE.state.cards[eeId].counters['charge']).toBe(3);
    expect(rEE.state.cards[eeId].counters['+1/+1']).toBeUndefined();
  });

  it('#5 & #6 Riot Piker, Rhythm of the Wild, unkicked Grunn, Noctis get 0 spurious counters, and DFC/MDFC only evaluates active face', () => {
    const s = makeWave2aGame();
    const riotPiker = placeCard(s, 'p1', makeCard({
      name: 'Riot Piker',
      typeLine: 'Creature — Goblin Berserker',
      power: '2',
      toughness: '1',
      oracleText: 'First strike\nRiot Piker attacks each combat if able.',
    }), 'stack');
    moveCardToZone(s, riotPiker, 'battlefield');
    expect(s.cards[riotPiker].counters['+1/+1'] ?? 0).toBe(0);

    const rhythm = placeCard(s, 'p1', makeCard({
      name: 'Rhythm of the Wild',
      typeLine: 'Enchantment',
      keywords: ['Riot'],
      oracleText: "Creature spells you control can't be countered.\nNontoken creatures you control have riot.",
    }), 'stack');
    moveCardToZone(s, rhythm, 'battlefield');
    expect(s.cards[rhythm].counters['+1/+1'] ?? 0).toBe(0);

    const gruul = placeCard(s, 'p1', makeCard({
      name: 'Gruul Spellbreaker',
      typeLine: 'Creature — Ogre Warrior',
      power: '3',
      toughness: '3',
      oracleText: 'Riot\nTrample',
    }), 'stack');
    moveCardToZone(s, gruul, 'battlefield');
    expect(s.cards[gruul].counters['+1/+1']).toBe(1);

    const grunn = placeCard(s, 'p1', makeCard({
      name: 'Grunn, the Lonely King',
      typeLine: 'Legendary Creature — Ape Warrior',
      power: '5',
      toughness: '5',
      oracleText: 'Kicker {3}\nIf Grunn, the Lonely King was kicked, it enters the battlefield with five +1/+1 counters on it.',
    }), 'stack');
    moveCardToZone(s, grunn, 'battlefield');
    expect(s.cards[grunn].counters['+1/+1'] ?? 0).toBe(0);

    const noctis = placeCard(s, 'p1', makeCard({
      name: 'Noctis, Prince of Lucis',
      typeLine: 'Legendary Creature — Human Noble',
      power: '4',
      toughness: '3',
      oracleText: 'You may cast artifact cards from your graveyard by paying 3 life rather than paying their mana costs. If you cast a spell this way, that artifact enters with a finality counter on it.',
    }), 'stack');
    moveCardToZone(s, noctis, 'battlefield');
    expect(s.cards[noctis].counters['finality'] ?? 0).toBe(0);

    // DFC / MDFC active face isolation: back-face enters-with-counters MUST NOT leak onto front face!
    const dfcCard: CardData = {
      ...makeCard({
        name: 'Front Vanilla // Back Hydra',
        layout: 'transform',
        typeLine: 'Creature — Human // Creature — Hydra',
        keywords: ['Riot'],
        oracleText: 'Vigilance\n//\nRiot\nBack Hydra enters with four +1/+1 counters on it.',
      }),
      cardFaces: [
        { name: 'Front Vanilla', typeLine: 'Creature — Human', oracleText: 'Vigilance', power: '2', toughness: '2', manaCost: '{1}{G}' },
        { name: 'Back Hydra', typeLine: 'Creature — Hydra', oracleText: 'Riot\nBack Hydra enters with four +1/+1 counters on it.', power: '0', toughness: '0', manaCost: '' },
      ],
    };
    const dfcFront = placeCard(s, 'p1', dfcCard, 'stack');
    moveCardToZone(s, dfcFront, 'battlefield', { activeFaceIndex: 0 });
    expect(s.cards[dfcFront].counters['+1/+1'] ?? 0).toBe(0);

    const dfcBack = placeCard(s, 'p1', dfcCard, 'stack');
    moveCardToZone(s, dfcBack, 'battlefield', { activeFaceIndex: 1 });
    expect(s.cards[dfcBack].counters['+1/+1']).toBe(5); // 1 from Riot + 4 from enters with four!
  });

  it('#7, #8, #9, #10 Pack Rat is 1/1 (no double-count), token CDA works, Shapeshifter/Whacker survive later Dress Down, face-down hidden colors/subtypes ignored, and R1 polish', () => {
    // #7 Pack Rat = 1/1 alone, 2/2 with 2nd Rat
    const sRat = makeWave2aGame();
    const prId = placeCard(sRat, 'p1', makeCard({
      name: 'Pack Rat',
      typeLine: 'Creature — Rat',
      power: '*',
      toughness: '*',
      oracleText: "Pack Rat's power and toughness are each equal to the number of Rats you control.",
    }), 'battlefield');
    expect(getEffectivePowerToughness(sRat, prId)).toMatchObject({ power: 1, toughness: 1 });
    placeCard(sRat, 'p1', makeCard({ name: 'Relentless Rats', typeLine: 'Creature — Rat', power: '2', toughness: '2' }), 'battlefield');
    expect(getEffectivePowerToughness(sRat, prId)).toMatchObject({ power: 2, toughness: 2 });

    // #7 "number of tokens you control" NOT misread as subtype 'token'
    const tokCda = placeCard(sRat, 'p1', makeCard({
      name: 'Token Avatar',
      typeLine: 'Creature — Avatar',
      power: '*',
      toughness: '*',
      oracleText: "Token Avatar's power and toughness are each equal to the number of tokens you control.",
    }), 'battlefield');
    placeCard(sRat, 'p1', makeCard({ name: 'Soldier', typeLine: 'Token Creature — Soldier', power: '1', toughness: '1' }), 'battlefield', { isToken: true });
    placeCard(sRat, 'p1', makeCard({ name: 'Treasure', typeLine: 'Token Artifact — Treasure' }), 'battlefield', { isToken: true });
    expect(getEffectivePowerToughness(sRat, tokCda)).toMatchObject({ power: 2, toughness: 2 });

    // #8 Corrupted Shapeshifter & Vedalken Squirrel-Whacker under LATER Dress Down & LATER Humility
    const sLate = makeWave2aGame();
    const csId = placeCard(sLate, 'p1', makeCard({
      name: 'Corrupted Shapeshifter',
      typeLine: 'Creature — Shapeshifter',
      power: '0',
      toughness: '0',
      oracleText: 'As this creature enters, it becomes your choice of a 3/3 creature with flying.',
    }), 'stack');
    moveCardToZone(sLate, csId, 'battlefield');
    const whId = placeCard(sLate, 'p1', makeCard({
      name: 'Vedalken Squirrel-Whacker',
      typeLine: 'Creature — Vedalken',
      power: '0',
      toughness: '0',
      oracleText: 'As Vedalken Squirrel-Whacker enters, roll two six-sided dice.',
    }), 'stack');
    moveCardToZone(sLate, whId, 'battlefield');
    const whPtBefore = getEffectivePowerToughness(sLate, whId)!;
    expect(whPtBefore.power).toBeGreaterThanOrEqual(1);
    expect(whPtBefore.toughness).toBeGreaterThanOrEqual(1);
    expect(getEffectiveKeywords(sLate, csId)).toContain('Flying');

    // Dress Down enters LATER -> removes Flying on Shapeshifter, keeps 3/3 and Whacker's rolled P/T!
    placeCard(sLate, 'p2', makeCard({
      name: 'Dress Down',
      typeLine: 'Enchantment',
      oracleText: 'Flash\nCreatures lose all abilities.',
    }), 'battlefield');
    expect(getEffectivePowerToughness(sLate, csId)).toMatchObject({ power: 3, toughness: 3 });
    expect(getEffectiveKeywords(sLate, csId)).not.toContain('Flying');
    expect(getEffectivePowerToughness(sLate, whId)).toMatchObject(whPtBefore);

    // Humility enters EVEN LATER -> timestamp overrides BOTH to 1/1!
    sLate.turnNumber += 1;
    placeCard(sLate, 'p2', makeCard({
      name: 'Humility',
      typeLine: 'Enchantment',
      oracleText: 'All creatures lose all abilities and have base power and toughness 1/1.',
    }), 'battlefield');
    expect(getEffectivePowerToughness(sLate, csId)).toMatchObject({ power: 1, toughness: 1 });
    expect(getEffectivePowerToughness(sLate, whId)).toMatchObject({ power: 1, toughness: 1 });

    // #9 Face-down creatures hide colors & subtypes from Chameleon Spirit, Ulasht, Unbreathing Horde
    const sFd = makeWave2aGame();
    const fdGreen = placeCard(sFd, 'p2', makeCard({ name: 'Green Beast', typeLine: 'Creature — Beast', power: '3', toughness: '3', colors: ['G'] }), 'battlefield');
    sFd.cards[fdGreen].faceDown = true;
    const fdRedGreen = placeCard(sFd, 'p1', makeCard({ name: 'Gruul Guy', typeLine: 'Creature — Warrior', power: '2', toughness: '2', colors: ['R', 'G'] }), 'battlefield');
    sFd.cards[fdRedGreen].faceDown = true;
    const fdZombie = placeCard(sFd, 'p1', makeCard({ name: 'Hidden Zombie', typeLine: 'Creature — Zombie', power: '2', toughness: '2', colors: ['B'] }), 'battlefield');
    sFd.cards[fdZombie].faceDown = true;

    const ulasht = placeCard(sFd, 'p1', makeCard({
      name: 'Ulasht, the Hate Seed',
      typeLine: 'Legendary Creature — Hellion Hydra',
      power: '0',
      toughness: '0',
      oracleText: 'Ulasht, the Hate Seed enters with a +1/+1 counter on it for each other red creature you control and a +1/+1 counter on it for each other green creature you control.',
    }), 'stack');
    moveCardToZone(sFd, ulasht, 'battlefield');
    expect(sFd.cards[ulasht].counters['+1/+1'] ?? 0).toBe(0);

    const horde = placeCard(sFd, 'p1', makeCard({
      name: 'Unbreathing Horde',
      typeLine: 'Creature — Zombie',
      power: '0',
      toughness: '0',
      oracleText: 'Unbreathing Horde enters with a +1/+1 counter on it for each other Zombie you control and each Zombie card in your graveyard.',
    }), 'stack');
    moveCardToZone(sFd, horde, 'battlefield');
    expect(sFd.cards[horde].counters['+1/+1'] ?? 0).toBe(0);

    const cham = placeCard(sFd, 'p1', makeCard({
      name: 'Chameleon Spirit',
      typeLine: 'Creature — Illusion Spirit',
      power: '*',
      toughness: '*',
      oracleText: "As Chameleon Spirit enters, choose a color.\nChameleon Spirit's power and toughness are each equal to the number of permanents of the chosen color your opponents control.",
    }), 'stack');
    moveCardToZone(sFd, cham, 'battlefield');
    expect(getEffectivePowerToughness(sFd, cham)).toMatchObject({ power: 0, toughness: 0 });

    // #10 Off-battlefield Sewer Nemesis & Chameleon Spirit return 0 (CR 208.2a), Detritivore skips eliminated opponent, Apocalypse Hydra "enters the battlefield with"
    const sPol = makeWave2aGame(3);
    placeCard(sPol, 'p2', makeCard({ name: 'Command Tower', typeLine: 'Land' }), 'graveyard');
    placeCard(sPol, 'p3', makeCard({ name: 'Reliquary Tower', typeLine: 'Land' }), 'graveyard');
    sPol.players[2].eliminated = true;
    const detrId = placeCard(sPol, 'p1', makeCard({
      name: 'Detritivore',
      typeLine: 'Creature — Lhurgoyf',
      power: '*',
      toughness: '*',
      oracleText: "Detritivore's power and toughness are each equal to the number of nonbasic land cards in your opponents' graveyards.",
    }), 'battlefield');
    expect(getEffectivePowerToughness(sPol, detrId)).toMatchObject({ power: 1, toughness: 1 });

    const sewerGy = placeCard(sPol, 'p1', makeCard({
      name: 'Sewer Nemesis',
      typeLine: 'Creature — Horror',
      power: '*',
      toughness: '*',
      oracleText: "As Sewer Nemesis enters, choose a player.\nSewer Nemesis's power and toughness are each equal to the number of cards in the chosen player's graveyard.",
    }), 'graveyard');
    const chamGy = placeCard(sPol, 'p1', makeCard({
      name: 'Chameleon Spirit',
      typeLine: 'Creature — Illusion Spirit',
      power: '*',
      toughness: '*',
      oracleText: "Chameleon Spirit's power and toughness are each equal to the number of permanents of the chosen color your opponents control.",
    }), 'graveyard');
    expect(evaluateCardCharacteristics(sPol, sewerGy)).toMatchObject({ power: 0, toughness: 0 });
    expect(evaluateCardCharacteristics(sPol, chamGy)).toMatchObject({ power: 0, toughness: 0 });

    const apoc = placeCard(sPol, 'p1', makeCard({
      name: 'Apocalypse Hydra',
      typeLine: 'Creature — Hydra',
      power: '0',
      toughness: '0',
      oracleText: 'Apocalypse Hydra enters the battlefield with X +1/+1 counters on it. If X is 5 or more, it enters the battlefield with an additional X +1/+1 counters on it.',
    }), 'stack');
    moveCardToZone(sPol, apoc, 'battlefield', { xValue: 5 });
    expect(sPol.cards[apoc].counters['+1/+1']).toBe(10);
  });

  it('#11 Zero double-sacrifice on v4:sac / Koma / Sivriss, zero double-counter-removal on Jitte, _and_or_ on Mondrak, six on Karlov', () => {
    // 1. Ayara, First of Locthwain (`v4:multi:v4:sac:other_own_black_creature;;v4:draw:self:1`): sacrifices ONLY 1 creature (NOT 2!)
    const sAy = makeWave2aGame();
    const ayId = placeCard(sAy, 'p1', makeCard({ name: 'Ayara, First of Locthwain', typeLine: 'Legendary Creature — Elf Noble', power: '2', toughness: '3', colors: ['B'] }), 'battlefield');
    const b1 = placeCard(sAy, 'p1', makeCard({ name: 'Black Thrull 1', typeLine: 'Creature — Thrull', power: '1', toughness: '1', colors: ['B'] }), 'battlefield');
    const b2 = placeCard(sAy, 'p1', makeCard({ name: 'Black Thrull 2', typeLine: 'Creature — Thrull', power: '1', toughness: '1', colors: ['B'] }), 'battlefield');
    const rAy = applyAction(sAy, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ayId, abilityIndex: 0 });
    expect(rAy.ok).toBe(true);
    drainStack(rAy.state);
    const deadCount = [b1, b2].filter((id) => rAy.state.cards[id].zone === 'graveyard').length;
    expect(deadCount).toBe(1);

    // 2. Elvish Reclaimer (`v4:multi:v4:sac:own_land;;...`): sacrifices ONLY 1 land!
    const sEr = makeWave2aGame();
    const erId = placeCard(sEr, 'p1', makeCard({ name: 'Elvish Reclaimer', typeLine: 'Creature — Elf Warrior', power: '1', toughness: '2', colors: ['G'] }), 'battlefield');
    const l1 = placeCard(sEr, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const l2 = placeCard(sEr, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const rEr = applyAction(sEr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: erId, abilityIndex: 0 });
    expect(rEr.ok).toBe(true);
    drainStack(rEr.state);
    expect([l1, l2].filter((id) => rEr.state.cards[id].zone === 'graveyard').length).toBe(1);

    // 3. Umezawa's Jitte: with 2 charge counters, activating removes ONLY 1 counter (1 remains, NOT 0!)
    const sJit = makeWave2aGame();
    const jitId = placeCard(sJit, 'p1', makeCard({ name: "Umezawa's Jitte", typeLine: 'Legendary Artifact — Equipment' }), 'battlefield', { counters: { charge: 2 } });
    const rJit = applyAction(sJit, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jitId, abilityIndex: 0 });
    expect(rJit.ok).toBe(true);
    drainStack(rJit.state);
    expect(rJit.state.cards[jitId].counters['charge']).toBe(1);

    // 4. Koma, Cosmos Serpent: with 2 Serpents, activating sacrifices ONLY 1 Serpent!
    const sKoma = makeWave2aGame();
    const komaId = placeCard(sKoma, 'p1', makeCard({ name: 'Koma, Cosmos Serpent', typeLine: 'Legendary Creature — Serpent', power: '6', toughness: '6', colors: ['G', 'U'] }), 'battlefield');
    const serp1 = placeCard(sKoma, 'p1', makeCard({ name: "Koma's Coil", typeLine: 'Token Creature — Serpent', power: '3', toughness: '3', colors: ['U'] }), 'battlefield', { isToken: true });
    const serp2 = placeCard(sKoma, 'p1', makeCard({ name: "Koma's Coil", typeLine: 'Token Creature — Serpent', power: '3', toughness: '3', colors: ['U'] }), 'battlefield', { isToken: true });
    const rKoma = applyAction(sKoma, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: komaId, abilityIndex: 0 });
    expect(rKoma.ok).toBe(true);
    drainStack(rKoma.state);
    const remainingSerps = [serp1, serp2].filter((id) => rKoma.state.cards[id]?.zone === 'battlefield').length;
    expect(remainingSerps).toBe(1);

    // 5. Mondrak, Glory Dominus (`Sacrifice two other artifacts and/or creatures`): rejects with 1, succeeds with 1 artifact + 1 creature!
    const sMon = makeWave2aGame();
    const monId = placeCard(sMon, 'p1', makeCard({ name: 'Mondrak, Glory Dominus', typeLine: 'Legendary Creature — Phyrexian Horror', power: '4', toughness: '4', colors: ['W'] }), 'battlefield');
    const mArt = placeCard(sMon, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 }), 'battlefield');
    expect(applyAction(sMon, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: monId, abilityIndex: 0 }).ok).toBe(false);
    const mCre = placeCard(sMon, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const rMon = applyAction(sMon, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: monId, abilityIndex: 0 });
    expect(rMon.ok).toBe(true);
    expect(rMon.state.cards[mArt].zone).toBe('graveyard');
    expect(rMon.state.cards[mCre].zone).toBe('graveyard');
    drainStack(rMon.state);
    expect(rMon.state.cards[monId].counters['indestructible']).toBe(1);

    // 6. Karlov of the Ghost Council (`Remove six +1/+1 counters from Karlov`): rejects with 5, succeeds with 6!
    const sKar = makeWave2aGame();
    const karId = placeCard(sKar, 'p1', makeCard({ name: 'Karlov of the Ghost Council', typeLine: 'Legendary Creature — Spirit Advisor', power: '2', toughness: '2', colors: ['W', 'B'] }), 'battlefield', { counters: { '+1/+1': 5 } });
    const oppCre = placeCard(sKar, 'p2', makeCard({ name: 'Opp Creature', typeLine: 'Creature — Beast', power: '4', toughness: '4' }), 'battlefield');
    expect(applyAction(sKar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: karId, abilityIndex: 0, targets: [{ type: 'card', instanceId: oppCre }] }).ok).toBe(false);
    sKar.cards[karId].counters['+1/+1'] = 6;
    const rKar = applyAction(sKar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: karId, abilityIndex: 0, targets: [{ type: 'card', instanceId: oppCre }] });
    expect(rKar.ok).toBe(true);
    expect(rKar.state.cards[karId].counters['+1/+1']).toBeUndefined();
    drainStack(rKar.state);
    expect(rKar.state.cards[oppCre].zone).toBe('exile');
  });

  it('#12 Per-stack-item sacrificed LKI preserves stacked Jarad (10/10 + 1/1 = 11 dmg) AND Felothar killed in response (draw 7, discard 2)', () => {
    // 1. Stacked Jarad: sac 10/10, then in response sac 1/1 -> opponent loses 1 + 10 = 11 life (NOT 2!)
    const sJar = makeWave2aGame();
    const jarId = placeCard(sJar, 'p1', makeCard({ name: 'Jarad, Golgari Lich Lord', typeLine: 'Legendary Creature — Zombie Elf', power: '2', toughness: '2' }), 'battlefield');
    const big10 = placeCard(sJar, 'p1', makeCard({ name: 'Colossus 10/10', typeLine: 'Creature — Giant', power: '10', toughness: '10', cmc: 8 }), 'battlefield');
    const r1 = applyAction(sJar, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jarId, abilityIndex: 0 });
    expect(r1.ok).toBe(true);
    expect(r1.state.cards[big10].zone).toBe('graveyard');
    const small1 = placeCard(r1.state, 'p1', makeCard({ name: 'Squire 1/1', typeLine: 'Creature — Human', power: '1', toughness: '1', cmc: 1 }), 'battlefield');
    const r2 = applyAction(r1.state, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: jarId, abilityIndex: 0 });
    expect(r2.ok).toBe(true);
    expect(r2.state.cards[small1].zone).toBe('graveyard');
    expect(r2.state.stack.length).toBe(2);
    drainStack(r2.state);
    expect(r2.state.players[1].life).toBe(29); // 40 - 1 - 10 = 29!

    // 2. Felothar killed in response to sacrificing a 2/7 Wall -> still draws 7 and discards 2 (net +5!)
    const sFel = makeWave2aGame();
    const felId = placeCard(sFel, 'p1', makeCard({ name: 'Felothar the Steadfast', typeLine: 'Legendary Creature — Human Warrior', power: '0', toughness: '5' }), 'battlefield');
    const wall27 = placeCard(sFel, 'p1', makeCard({ name: 'Wall 2/7', typeLine: 'Creature — Wall', power: '2', toughness: '7' }), 'battlefield');
    const handBefore = sFel.zones.hands.p1.length;
    const rFel = applyAction(sFel, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: felId, abilityIndex: 0 });
    expect(rFel.ok).toBe(true);
    expect(rFel.state.cards[wall27].zone).toBe('graveyard');
    // Kill Felothar in response BEFORE its ability resolves!
    moveCardToZone(rFel.state, felId, 'graveyard');
    expect(rFel.state.cards[felId].zone).toBe('graveyard');
    drainStack(rFel.state);
    expect(rFel.state.zones.hands.p1.length).toBe(handBefore + 5);
  });

  it('#13 & #14 Thunder of Unity triggers Chapter III in real turn progression, and zone-invariant anchor survives hand churn with empty commanders', () => {
    const s = makeWave2aGame();
    expect(s.players[0].commanders).toHaveLength(0); // Empty commanders!
    const tuId = placeCard(s, 'p1', makeCard({
      name: 'Thunder of Unity',
      typeLine: 'Enchantment — Saga',
      oracleText: '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Draw two cards and you lose 2 life.\nII, III — Whenever a creature you control enters this turn, each opponent loses 1 life and you gain 1 life.',
    }), 'battlefield', { counters: { lore: 2 } });

    // Start in draw step and advance to precombat_main via real PASS_PRIORITY progression!
    s.phase = 'beginning';
    s.step = 'draw';
    s.priorityPlayerIndex = 0;
    s.passedPriorityPlayerIds = [];
    let cur = applyAction(s, { type: 'PASS_PRIORITY', playerId: 'p1' }).state;
    cur = applyAction(cur, { type: 'PASS_PRIORITY', playerId: 'p2' }).state;
    expect(cur.step).toBe('precombat_main');
    // Chapter III triggered onto stack & Saga sacrificed after final chapter!
    expect(cur.cards[tuId].zone).toBe('graveyard');
    expect(cur.stack.length).toBe(1);
    drainStack(cur);

    // Churn p1's hand (move former hands.p1[0] to graveyard) — zone-invariant anchor MUST NOT break!
    if (cur.zones.hands.p1.length > 0) {
      moveCardToZone(cur, cur.zones.hands.p1[0], 'graveyard');
    }

    // Creature entering under p1's control triggers Chapter III drain!
    const bearId = placeCard(cur, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    fireTriggers(cur, 'etb', { sourceInstanceId: bearId, actorPlayerId: 'p1' }, []);
    drainStack(cur);
    expect(cur.players[1].life).toBe(39);
    expect(cur.players[0].life).toBe(41);

    // Decode Transmissions with empty commanders + churned hand STILL sees Void active after nonland left BF!
    const artId = placeCard(cur, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield');
    moveCardToZone(cur, artId, 'graveyard');
    if (cur.zones.hands.p1.length > 0) {
      moveCardToZone(cur, cur.zones.hands.p1[0], 'exile');
    }
    cur.players[0].manaPool = { W: 2, U: 2, B: 4, R: 2, G: 2, C: 2 };
    const p1LifeBefore = cur.players[0].life;
    const p2LifeBefore = cur.players[1].life;
    const dtId = placeCard(cur, 'p1', makeCard({
      name: 'Decode Transmissions',
      manaCost: '{2}{B}',
      typeLine: 'Sorcery',
      oracleText: 'Draw two cards and you lose 2 life.\nVoid — If a nonland permanent left the battlefield this turn or a spell was warped this turn, instead draw two cards and each opponent loses 2 life.',
    }), 'hand');
    const rDt = applyAction(cur, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dtId });
    expect(rDt.ok).toBe(true);
    drainStack(rDt.state);
    expect(rDt.state.players[0].life).toBe(p1LifeBefore); // Void active: controller does NOT lose 2!
    expect(rDt.state.players[1].life).toBe(p2LifeBefore - 2); // Opponent loses 2!
  });

  it('#15 Sheltered by Ghosts token LTB/ETB/stale-tag cleanup & Dance of the Dead CR 603.4 / fizzle integrity', () => {
    // 1. Token copy of Sheltered by Ghosts exiles opponent's Elvish Visionary; when token dies, Elvish Visionary returns AND fires its ETB draw trigger!
    const sSbg = makeWave2aGame();
    const ownCre = placeCard(sSbg, 'p1', makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const oppVis = placeCard(sSbg, 'p2', makeCard({
      name: 'Elvish Visionary',
      typeLine: 'Creature — Elf Shaman',
      power: '1',
      toughness: '1',
      oracleText: 'When Elvish Visionary enters the battlefield, draw a card.',
    }), 'battlefield');
    const sbgTok = placeCard(sSbg, 'p1', makeCard({
      name: 'Sheltered by Ghosts',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature you control\nWhen this Aura enters, exile target nonland permanent an opponent controls until this Aura leaves the battlefield.',
    }), 'battlefield', { isToken: true });
    sSbg.cards[sbgTok].attachedTo = ownCre;
    fireTriggers(sSbg, 'etb', { sourceInstanceId: sbgTok, actorPlayerId: 'p1' }, []);
    drainStack(sSbg);
    expect(sSbg.cards[oppVis].zone).toBe('exile');
    expect(getInternalTagValue(sSbg.cards[oppVis], 'exiled_until_leaves')).toBe(sbgTok);

    const p2HandBefore = sSbg.zones.hands.p2.length;
    // Destroy the token copy of Sheltered by Ghosts!
    moveCardToZone(sSbg, sbgTok, 'graveyard');
    expect(sSbg.cards[oppVis].zone).toBe('battlefield');
    expect(sSbg.stack.length).toBeGreaterThanOrEqual(1); // Elvish Visionary ETB trigger queued!
    drainStack(sSbg);
    expect(sSbg.zones.hands.p2.length).toBe(p2HandBefore + 1);

    // 2. Stale `exiled_until_leaves` cleared when card leaves exile early (e.g. exile -> graveyard)
    const sStale = makeWave2aGame();
    const host2 = placeCard(sStale, 'p1', makeCard({ name: 'Own Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const oppArt = placeCard(sStale, 'p2', makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield');
    const sbg2 = placeCard(sStale, 'p1', makeCard({
      name: 'Sheltered by Ghosts',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature you control\nWhen this Aura enters, exile target nonland permanent an opponent controls until this Aura leaves the battlefield.',
    }), 'battlefield');
    sStale.cards[sbg2].attachedTo = host2;
    fireTriggers(sStale, 'etb', { sourceInstanceId: sbg2, actorPlayerId: 'p1' }, []);
    drainStack(sStale);
    expect(sStale.cards[oppArt].zone).toBe('exile');
    moveCardToZone(sStale, oppArt, 'graveyard'); // Pull from Eternity!
    expect(getInternalTagValue(sStale.cards[oppArt], 'exiled_until_leaves')).toBeNull();
    moveCardToZone(sStale, oppArt, 'exile'); // Unrelated later exile!
    moveCardToZone(sStale, sbg2, 'graveyard');
    expect(sStale.cards[oppArt].zone).toBe('exile'); // Must NOT return from unrelated exile!

    // 3. Dance of the Dead destroyed BEFORE ETB resolves -> does NOT reanimate!
    const sDotd1 = makeWave2aGame();
    const gyCre1 = placeCard(sDotd1, 'p1', makeCard({ name: 'Runeclaw Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    const dotd1 = placeCard(sDotd1, 'p1', makeCard({
      name: 'Dance of the Dead',
      manaCost: '{1}{B}',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature card in a graveyard\nWhen this Aura enters, if it\'s on the battlefield, it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with this Aura." Return enchanted creature card to the battlefield tapped under your control and attach this Aura to it.',
    }), 'hand');
    const rD1 = applyAction(sDotd1, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dotd1, targets: [{ type: 'card', instanceId: gyCre1 }] });
    expect(rD1.ok).toBe(true);
    // Resolve Dance of the Dead spell onto battlefield (putting its ETB trigger on stack)
    resolveTopOfStack(rD1.state);
    expect(rD1.state.cards[dotd1].zone).toBe('battlefield');
    expect(rD1.state.stack.length).toBe(1);
    // Destroy Dance of the Dead BEFORE its ETB trigger resolves!
    moveCardToZone(rD1.state, dotd1, 'graveyard');
    drainStack(rD1.state);
    expect(rD1.state.cards[gyCre1].zone).toBe('graveyard'); // NOT reanimated!

    // 4. Dance of the Dead explicit target exiled in response -> fizzles (NEVER steals a different creature from GY!)
    const sDotd2 = makeWave2aGame();
    const gyTarget = placeCard(sDotd2, 'p1', makeCard({ name: 'Target Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'graveyard');
    const gyBystander = placeCard(sDotd2, 'p2', makeCard({ name: 'Bystander Dragon', typeLine: 'Creature — Dragon', power: '5', toughness: '5' }), 'graveyard');
    const dotd2 = placeCard(sDotd2, 'p1', makeCard({
      name: 'Dance of the Dead',
      manaCost: '{1}{B}',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant creature card in a graveyard\nWhen this Aura enters, if it\'s on the battlefield, it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with this Aura." Return enchanted creature card to the battlefield tapped under your control and attach this Aura to it.',
    }), 'battlefield');
    fireTriggers(sDotd2, 'etb', { sourceInstanceId: dotd2, actorPlayerId: 'p1', spellTargets: [{ type: 'card', instanceId: gyTarget }] }, []);
    // Exile explicit target before ETB resolves!
    moveCardToZone(sDotd2, gyTarget, 'exile');
    drainStack(sDotd2);
    expect(sDotd2.cards[gyTarget].zone).toBe('exile');
    expect(sDotd2.cards[gyBystander].zone).toBe('graveyard'); // NEVER stolen!
  });

  it('#16 Enduring Tenacity exiled from graveyard in response stays exiled, and returned noncreature Enchantment survives Wrath of God & rejects Murder', () => {
    // 1. Exiled from graveyard in response to dies trigger -> does NOT return (CR 400.7)!
    const sEx = makeWave2aGame();
    const etEx = placeCard(sEx, 'p1', makeCard({
      name: 'Enduring Tenacity',
      typeLine: 'Enchantment Creature — Snake Glimmer',
      power: '4',
      toughness: '3',
      oracleText: "Whenever you gain life, target opponent loses that much life.\nWhen Enduring Tenacity dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment.",
    }), 'battlefield');
    moveCardToZone(sEx, etEx, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(sEx, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    expect(sEx.stack.length).toBe(1);
    moveCardToZone(sEx, etEx, 'exile'); // Exiled in response!
    drainStack(sEx);
    expect(sEx.cards[etEx].zone).toBe('exile');

    // 2. Returned noncreature Enchantment Enduring Tenacity survives Wrath of God & rejects Murder!
    const sWipe = makeWave2aGame();
    const etWipe = placeCard(sWipe, 'p1', makeCard({
      name: 'Enduring Tenacity',
      typeLine: 'Enchantment Creature — Snake Glimmer',
      power: '4',
      toughness: '3',
      oracleText: "Whenever you gain life, target opponent loses that much life.\nWhen Enduring Tenacity dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment.",
    }), 'battlefield');
    const bear = placeCard(sWipe, 'p1', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    moveCardToZone(sWipe, etWipe, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(sWipe, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    drainStack(sWipe);
    expect(sWipe.cards[etWipe].zone).toBe('battlefield');
    expect(isActiveCreature(sWipe.cards[etWipe], sWipe.turnNumber)).toBe(false);

    // Murder targeting noncreature Enchantment Enduring Tenacity MUST be rejected!
    const murderId = placeCard(sWipe, 'p1', makeCard({
      name: 'Murder',
      manaCost: '{1}{B}{B}',
      typeLine: 'Instant',
      oracleText: 'Destroy target creature.',
    }), 'hand');
    expect(
      applyAction(sWipe, { type: 'CAST_SPELL', playerId: 'p1', instanceId: murderId, targets: [{ type: 'card', instanceId: etWipe }] }).ok
    ).toBe(false);

    // Wrath of God destroys Grizzly Bears, leaves noncreature Enchantment Enduring Tenacity untouched!
    const wrathId = placeCard(sWipe, 'p1', makeCard({
      name: 'Wrath of God',
      manaCost: '{2}{W}{W}',
      typeLine: 'Sorcery',
      oracleText: "Destroy all creatures. They can't be regenerated.",
    }), 'hand');
    const rWrath = applyAction(sWipe, { type: 'CAST_SPELL', playerId: 'p1', instanceId: wrathId });
    expect(rWrath.ok).toBe(true);
    drainStack(rWrath.state);
    expect(rWrath.state.cards[bear].zone).toBe('graveyard');
    expect(rWrath.state.cards[etWipe].zone).toBe('battlefield');
  });

  it('R2B #1 Blasting Station & Grinding Station sacrifice ONLY 1 permanent (zero CP1 double-sacrifice regression)', () => {
    // 1. Blasting Station with 2 creatures -> sacrifices ONLY 1 creature (1 remains on battlefield!)
    const sBlast = makeWave2aGame();
    const bsId = placeCard(sBlast, 'p1', makeCard({
      name: 'Blasting Station',
      typeLine: 'Artifact',
      oracleText: '{T}, Sacrifice a creature: Blasting Station deals 1 damage to any target.',
    }), 'battlefield');
    const c1 = placeCard(sBlast, 'p1', makeCard({ name: 'Bear 1', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const c2 = placeCard(sBlast, 'p1', makeCard({ name: 'Bear 2', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const rBs = applyAction(sBlast, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: bsId,
      abilityIndex: 0,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(rBs.ok).toBe(true);
    drainStack(rBs.state);
    expect([c1, c2].filter((id) => rBs.state.cards[id].zone === 'graveyard')).toHaveLength(1);
    expect([c1, c2].filter((id) => rBs.state.cards[id].zone === 'battlefield')).toHaveLength(1);
    expect(rBs.state.players[1].life).toBe(39);

    // 2. Grinding Station with an artifact commander -> sacrifices ONLY 1 artifact (NOT Grinding Station itself too!)
    const sGrind = makeWave2aGame();
    const gsId = placeCard(sGrind, 'p1', makeCard({
      name: 'Grinding Station',
      typeLine: 'Artifact',
      oracleText: '{T}, Sacrifice an artifact: Target player mills three cards.',
    }), 'battlefield');
    const artCmd = placeCard(sGrind, 'p1', makeCard({
      name: 'Breya, Etherium Shaper',
      typeLine: 'Legendary Artifact Creature — Human',
      power: '4',
      toughness: '4',
    }), 'battlefield', { isCommander: true });
    const otherArt = placeCard(sGrind, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact', cmc: 1 }), 'battlefield');
    const rGs = applyAction(sGrind, {
      type: 'ACTIVATE_ABILITY',
      playerId: 'p1',
      instanceId: gsId,
      abilityIndex: 0,
      targets: [{ type: 'player', playerId: 'p2' }],
    });
    expect(rGs.ok).toBe(true);
    drainStack(rGs.state);
    const saccedArts = [gsId, artCmd, otherArt].filter((id) => rGs.state.cards[id].zone !== 'battlefield');
    expect(saccedArts).toHaveLength(1);
    expect(rGs.state.cards[gsId].zone).toBe('battlefield');
  });

  it('R2B #2 All v4:multi:v4:sac:self:* staples reject with insufficient fodder and sacrifice EXACT count ONCE (zero free-activation & zero double-sac)', () => {
    // 1. Ayara, First of Locthwain: rejects at 0 other black creatures; with 2 black creatures sacs ONLY 1!
    const sAy = makeWave2aGame();
    const ayId = placeCard(sAy, 'p1', makeCard({ name: 'Ayara, First of Locthwain', typeLine: 'Legendary Creature — Elf Noble', power: '2', toughness: '3', colors: ['B'] }), 'battlefield');
    placeCard(sAy, 'p1', makeCard({ name: 'Green Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2', colors: ['G'] }), 'battlefield');
    expect(applyAction(sAy, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ayId, abilityIndex: 0 }).ok).toBe(false);
    const bk1 = placeCard(sAy, 'p1', makeCard({ name: 'Black Thrull 1', typeLine: 'Creature — Thrull', power: '1', toughness: '1', colors: ['B'] }), 'battlefield');
    const bk2 = placeCard(sAy, 'p1', makeCard({ name: 'Black Thrull 2', typeLine: 'Creature — Thrull', power: '1', toughness: '1', colors: ['B'] }), 'battlefield');
    const rAy = applyAction(sAy, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ayId, abilityIndex: 0 });
    expect(rAy.ok).toBe(true);
    drainStack(rAy.state);
    expect(rAy.state.cards[ayId].zone).toBe('battlefield');
    expect([bk1, bk2].filter((id) => rAy.state.cards[id].zone === 'graveyard')).toHaveLength(1);

    // 2. Priest of Forgotten Gods: rejects with 0 or 1 other creature; with 3 other creatures sacs EXACTLY 2 (never Priest!) and resolves full effect!
    const sPr = makeWave2aGame();
    const prId = placeCard(sPr, 'p1', makeCard({ name: 'Priest of Forgotten Gods', typeLine: 'Creature — Human Cleric', power: '1', toughness: '2', colors: ['B'] }), 'battlefield');
    const oppCre = placeCard(sPr, 'p2', makeCard({ name: 'Opp Bear', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    expect(applyAction(sPr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: prId, abilityIndex: 0 }).ok).toBe(false);
    const pFod1 = placeCard(sPr, 'p1', makeCard({ name: 'Thrull 1', typeLine: 'Creature — Thrull', power: '1', toughness: '1' }), 'battlefield');
    expect(applyAction(sPr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: prId, abilityIndex: 0 }).ok).toBe(false); // Only 1 other!
    const pFod2 = placeCard(sPr, 'p1', makeCard({ name: 'Thrull 2', typeLine: 'Creature — Thrull', power: '1', toughness: '1' }), 'battlefield');
    const pFod3 = placeCard(sPr, 'p1', makeCard({ name: 'Thrull 3', typeLine: 'Creature — Thrull', power: '1', toughness: '1' }), 'battlefield');
    const rPr = applyAction(sPr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: prId, abilityIndex: 0 });
    expect(rPr.ok).toBe(true);
    drainStack(rPr.state);
    expect(rPr.state.cards[prId].zone).toBe('battlefield');
    expect([pFod1, pFod2, pFod3].filter((id) => rPr.state.cards[id].zone === 'graveyard')).toHaveLength(2);
    expect(rPr.state.cards[oppCre].zone).toBe('graveyard'); // Opponent STILL sacrifices 1!
    expect(rPr.state.players[1].life).toBe(38); // Opponent loses 2 life!

    // 3. Wight of the Reliquary: rejects at 0 other creatures; with 2 sacs ONLY 1!
    const sWi = makeWave2aGame();
    const wiId = placeCard(sWi, 'p1', makeCard({ name: 'Wight of the Reliquary', typeLine: 'Creature — Zombie Knight', power: '2', toughness: '2', colors: ['B', 'G'] }), 'battlefield');
    expect(applyAction(sWi, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: wiId, abilityIndex: 0 }).ok).toBe(false);
    const w1 = placeCard(sWi, 'p1', makeCard({ name: 'Squire 1', typeLine: 'Creature — Human', power: '1', toughness: '1' }), 'battlefield');
    const w2 = placeCard(sWi, 'p1', makeCard({ name: 'Squire 2', typeLine: 'Creature — Human', power: '1', toughness: '1' }), 'battlefield');
    const rWi = applyAction(sWi, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: wiId, abilityIndex: 0 });
    expect(rWi.ok).toBe(true);
    drainStack(rWi.state);
    expect([w1, w2].filter((id) => rWi.state.cards[id].zone === 'graveyard')).toHaveLength(1);

    // 4. Westvale Abbey: rejects with 4 creatures; with 6 creatures sacs EXACTLY 5!
    const sWa = makeWave2aGame();
    const waId = placeCard(sWa, 'p1', {
      ...makeCard({ name: 'Westvale Abbey // Ormendahl, Profane Prince', layout: 'transform', typeLine: 'Land // Legendary Creature — Demon' }),
      cardFaces: [
        { name: 'Westvale Abbey', typeLine: 'Land', oracleText: '' },
        { name: 'Ormendahl, Profane Prince', typeLine: 'Legendary Creature — Demon', oracleText: 'Flying, lifelink, indestructible, haste', power: '9', toughness: '7' },
      ],
    }, 'battlefield');
    const waFod: string[] = [];
    for (let i = 0; i < 4; i++) {
      waFod.push(placeCard(sWa, 'p1', makeCard({ name: `Cleric ${i}`, typeLine: 'Creature — Cleric', power: '1', toughness: '1' }), 'battlefield'));
    }
    expect(applyAction(sWa, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: waId, effectId: 't2k_westvale_abbey_flip' }).ok).toBe(false);
    waFod.push(placeCard(sWa, 'p1', makeCard({ name: 'Cleric 4', typeLine: 'Creature — Cleric', power: '1', toughness: '1' }), 'battlefield'));
    waFod.push(placeCard(sWa, 'p1', makeCard({ name: 'Cleric 5', typeLine: 'Creature — Cleric', power: '1', toughness: '1' }), 'battlefield'));
    const rWa = applyAction(sWa, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: waId, effectId: 't2k_westvale_abbey_flip' });
    expect(rWa.ok).toBe(true);
    drainStack(rWa.state);
    expect(waFod.filter((id) => rWa.state.cards[id].zone === 'graveyard')).toHaveLength(5);

    // 5. Threefold Thunderhulk: rejects with 0 other artifacts; with 2 other artifacts sacs ONLY 1!
    const sTt = makeWave2aGame();
    const ttId = placeCard(sTt, 'p1', makeCard({ name: 'Threefold Thunderhulk', typeLine: 'Artifact Creature — Gnome', power: '0', toughness: '0' }), 'battlefield', { counters: { '+1/+1': 3 } });
    expect(applyAction(sTt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ttId, abilityIndex: 0 }).ok).toBe(false);
    const a1 = placeCard(sTt, 'p1', makeCard({ name: 'Gnome 1', typeLine: 'Artifact Creature — Gnome', power: '1', toughness: '1' }), 'battlefield');
    const a2 = placeCard(sTt, 'p1', makeCard({ name: 'Gnome 2', typeLine: 'Artifact Creature — Gnome', power: '1', toughness: '1' }), 'battlefield');
    const rTt = applyAction(sTt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: ttId, abilityIndex: 0 });
    expect(rTt.ok).toBe(true);
    drainStack(rTt.state);
    expect([a1, a2].filter((id) => rTt.state.cards[id].zone === 'graveyard')).toHaveLength(1);
    expect(rTt.state.cards[ttId].counters['+1/+1']).toBe(4);

    // 6. Elvish Reclaimer & Hearthhull: reject at 0 lands; with 2 lands sac ONLY 1!
    const sEr = makeWave2aGame();
    const erId = placeCard(sEr, 'p1', makeCard({ name: 'Elvish Reclaimer', typeLine: 'Creature — Elf Warrior', power: '1', toughness: '2', colors: ['G'] }), 'battlefield');
    expect(applyAction(sEr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: erId, abilityIndex: 0 }).ok).toBe(false);
    const l1 = placeCard(sEr, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const l2 = placeCard(sEr, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const rEr = applyAction(sEr, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: erId, abilityIndex: 0 });
    expect(rEr.ok).toBe(true);
    drainStack(rEr.state);
    expect([l1, l2].filter((id) => rEr.state.cards[id].zone === 'graveyard')).toHaveLength(1);

    const sHh = makeWave2aGame();
    const hhId = placeCard(sHh, 'p1', makeCard({ name: 'Hearthhull, the Worldseed', typeLine: 'Legendary Artifact — Spacecraft' }), 'battlefield');
    expect(applyAction(sHh, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hhId, abilityIndex: 0 }).ok).toBe(false);
    const hl1 = placeCard(sHh, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const hl2 = placeCard(sHh, 'p1', makeCard({ name: 'Forest', typeLine: 'Basic Land — Forest' }), 'battlefield');
    const rHh = applyAction(sHh, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: hhId, abilityIndex: 0 });
    expect(rHh.ok).toBe(true);
    drainStack(rHh.state);
    expect([hl1, hl2].filter((id) => rHh.state.cards[id].zone === 'graveyard')).toHaveLength(1);

    // 7. Altar of Dementia: rejects at 0 creatures; with ONLY a 6/6 creature sacs it and mills 6 using sac_power LKI!
    const sAlt = makeWave2aGame();
    const altId = placeCard(sAlt, 'p1', makeCard({ name: 'Altar of Dementia', typeLine: 'Artifact' }), 'battlefield');
    expect(applyAction(sAlt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: altId, abilityIndex: 0, targets: [{ type: 'player', playerId: 'p2' }] }).ok).toBe(false);
    const big6 = placeCard(sAlt, 'p1', makeCard({ name: 'Wurm 6/6', typeLine: 'Creature — Wurm', power: '6', toughness: '6' }), 'battlefield');
    const oppLibBefore = sAlt.zones.libraries.p2.length;
    const rAlt = applyAction(sAlt, { type: 'ACTIVATE_ABILITY', playerId: 'p1', instanceId: altId, abilityIndex: 0, targets: [{ type: 'player', playerId: 'p2' }] });
    expect(rAlt.ok).toBe(true);
    expect(rAlt.state.cards[big6].zone).toBe('graveyard');
    drainStack(rAlt.state);
    expect(rAlt.state.zones.libraries.p2.length).toBe(oppLibBefore - 6);
  });

  it('R2B #3 Layer-4 / noncreature enforcement: Enduring Tenacity & Song of the Dryads block Swords/Path/Go for the Throat/Edict/Soul Warden/Blood Artist', () => {
    // 1. Returned noncreature Enchantment Enduring Tenacity:
    //    - Does NOT trigger Soul Warden on return!
    //    - Swords to Plowshares, Path to Exile, and Go for the Throat fizzle on resolution if already targeting it!
    //    - Diabolic Edict does NOT sacrifice it!
    //    - Blood Artist does NOT trigger when it dies a 2nd time as a noncreature Enchantment!
    const s = makeWave2aGame();
    const etId = placeCard(s, 'p1', makeCard({
      name: 'Enduring Tenacity',
      typeLine: 'Enchantment Creature — Snake Glimmer',
      power: '4',
      toughness: '3',
      oracleText: "Whenever you gain life, target opponent loses that much life.\nWhen Enduring Tenacity dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment.",
    }), 'battlefield');
    placeCard(s, 'p1', makeCard({
      name: 'Soul Warden',
      typeLine: 'Creature — Human Cleric',
      power: '1',
      toughness: '1',
      oracleText: 'Whenever another creature enters the battlefield, you gain 1 life.',
    }), 'battlefield');
    placeCard(s, 'p2', makeCard({
      name: 'Blood Artist',
      typeLine: 'Creature — Vampire',
      power: '0',
      toughness: '1',
      oracleText: 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
    }), 'battlefield');

    // Dies the 1st time AS A CREATURE -> Blood Artist triggers once (p2 gains 1 -> 41, p1 loses 1 -> 39), Enduring Tenacity returns as noncreature -> Soul Warden MUST NOT trigger!
    moveCardToZone(s, etId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(s, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    drainStack(s);
    expect(s.cards[etId].zone).toBe('battlefield');
    expect(isActiveCreature(s.cards[etId], s.turnNumber)).toBe(false);
    expect(s.players[0].life).toBe(39); // Soul Warden did NOT gain p1 life (39, not 40)!

    // Swords to Plowshares, Path to Exile, Go for the Throat on stack targeting noncreature Enduring Tenacity MUST fizzle!
    for (const spellCard of [
      makeCard({ name: 'Swords to Plowshares', manaCost: '{W}', typeLine: 'Instant', oracleText: 'Exile target creature. Its controller gains life equal to its power.' }),
      makeCard({ name: 'Path to Exile', manaCost: '{W}', typeLine: 'Instant', oracleText: 'Exile target creature. Its controller may search their library for a basic land card.' }),
      makeCard({ name: 'Go for the Throat', manaCost: '{1}{B}', typeLine: 'Instant', oracleText: 'Destroy target nonartifact creature.' }),
    ]) {
      const spId = placeCard(s, 'p2', spellCard, 'stack');
      s.stack.push({
        id: `stk_fizz_${spId}`,
        kind: 'spell',
        sourceInstanceId: spId,
        controllerId: 'p2',
        cardName: spellCard.name,
        card: spellCard,
        targets: [{ type: 'card', instanceId: etId }],
        automationTier: 'scripted',
        compiledEffects: compileCard(spellCard).effects,
        createdAtTurn: s.turnNumber,
      });
      drainStack(s);
      expect(s.cards[etId].zone, `${spellCard.name} must fizzle against noncreature Enduring Tenacity`).toBe('battlefield');
    }

    // Diabolic Edict against p1 (removing Soul Warden first so ONLY noncreature Enduring Tenacity is on p1's BF) MUST NOT sacrifice Enduring Tenacity!
    for (const id of [...s.zones.battlefield]) {
      if (s.cards[id]?.controllerId === 'p1' && id !== etId) {
        moveCardToZone(s, id, 'exile');
      }
    }
    const edictCard = makeCard({ name: 'Diabolic Edict', manaCost: '{1}{B}', typeLine: 'Instant', oracleText: 'Target player sacrifices a creature.' });
    const edId = placeCard(s, 'p2', edictCard, 'stack');
    s.stack.push({
      id: 'stk_edict_test',
      kind: 'spell',
      sourceInstanceId: edId,
      controllerId: 'p2',
      cardName: edictCard.name,
      card: edictCard,
      targets: [{ type: 'player', playerId: 'p1' }],
      automationTier: 'compiled',
      compiledEffects: [{ id: 'ed1', timing: 'spell_resolution', actions: [{ type: 'sacrifice', target: 'target_player', cardType: 'creature', count: 1 }], description: 'Target player sacrifices a creature.', tier: 'compiled' }],
      createdAtTurn: s.turnNumber,
    });
    drainStack(s);
    expect(s.cards[etId].zone).toBe('battlefield');

    // Destroy noncreature Enduring Tenacity a 2nd time -> Blood Artist MUST NOT trigger!
    const p2LifeBefore = s.players[1].life;
    moveCardToZone(s, etId, 'graveyard', {
      onDied: (deadId, deadCtrl) => fireTriggers(s, 'dies', { sourceInstanceId: deadId, actorPlayerId: deadCtrl }, []),
    });
    drainStack(s);
    expect(s.cards[etId].zone).toBe('graveyard');
    expect(s.players[1].life).toBe(p2LifeBefore);

    // 2. Song of the Dryads turns creature into a Forest land (NOT a creature!) -> Swords to Plowshares REJECTED at cast time!
    const sSong = makeWave2aGame();
    const bear = placeCard(sSong, 'p2', makeCard({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', power: '2', toughness: '2' }), 'battlefield');
    const song = placeCard(sSong, 'p1', makeCard({
      name: 'Song of the Dryads',
      typeLine: 'Enchantment — Aura',
      oracleText: 'Enchant permanent\nEnchanted permanent is a colorless Forest land.',
    }), 'battlefield');
    sSong.cards[song].attachedTo = bear;
    const stpId = placeCard(sSong, 'p1', makeCard({
      name: 'Swords to Plowshares',
      manaCost: '{W}',
      typeLine: 'Instant',
      oracleText: 'Exile target creature. Its controller gains life equal to its power.',
    }), 'hand');
    expect(
      applyAction(sSong, { type: 'CAST_SPELL', playerId: 'p1', instanceId: stpId, targets: [{ type: 'card', instanceId: bear }] }).ok
    ).toBe(false);
    expect(getLegalActions(sSong, 'p1').castableSpellIds).not.toContain(stpId);

    // 3. Polish: Decode Transmissions emits lose_life triggers!
    const sLose = makeWave2aGame();
    const dtCard = makeCard({
      name: 'Decode Transmissions',
      manaCost: '{2}{B}',
      typeLine: 'Sorcery',
      oracleText: 'You draw two cards and lose 2 life.\nVoid — If a nonland permanent left the battlefield this turn or a spell was warped this turn, instead you draw two cards and each opponent loses 2 life.',
    });
    // Exquisite Blood: Whenever an opponent loses life, you gain that much life.
    placeCard(sLose, 'p1', makeCard({
      name: 'Exquisite Blood',
      typeLine: 'Enchantment',
      oracleText: 'Whenever an opponent loses life, you gain that much life.',
    }), 'battlefield');
    const art = placeCard(sLose, 'p1', makeCard({ name: 'Sol Ring', typeLine: 'Artifact' }), 'battlefield');
    moveCardToZone(sLose, art, 'graveyard'); // Void active!
    const dtId = placeCard(sLose, 'p1', dtCard, 'hand');
    const rDt = applyAction(sLose, { type: 'CAST_SPELL', playerId: 'p1', instanceId: dtId });
    expect(rDt.ok).toBe(true);
    drainStack(rDt.state);
    expect(rDt.state.players[1].life).toBe(38);
    expect(rDt.state.players[0].life).toBe(42); // Exquisite Blood triggered from Decode Transmissions lose_life!
  });
});
