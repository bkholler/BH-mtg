import type { GameAction, ManaColor, PuzzleCardPlacement, PuzzleDefinition } from '@/types';

const P1 = 'p1';
const P2 = 'p2';
const P3 = 'p3';
const P4 = 'p4';

const pass = (playerId = P1): GameAction => ({ type: 'PASS_PRIORITY', playerId });

function lands(cardName: string, count: number, idPrefix: string, tapped = false): PuzzleCardPlacement[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${idPrefix}_${i + 1}`,
    cardName,
    zone: 'battlefield' as const,
    tapped,
  }));
}

function creatureToken(
  id: string,
  name: string,
  power: number,
  toughness: number,
  colors: ManaColor[],
  typeLine: string,
  opts?: { keywords?: string[]; tapped?: boolean; summoningSick?: boolean }
): PuzzleCardPlacement {
  return {
    id,
    cardName: name,
    zone: 'battlefield',
    isToken: true,
    tapped: opts?.tapped ?? false,
    summoningSick: opts?.summoningSick ?? false,
    tokenData: {
      name,
      power: String(power),
      toughness: String(toughness),
      colors,
      colorIdentity: colors,
      typeLine,
      keywords: opts?.keywords ?? [],
    },
  };
}

/**
 * 33 handcrafted, engine-verified Medium "Win This Turn" Commander puzzles (Phase 2 of 100).
 * Each puzzle demands 3–6 crisp tactical decisions across Aristocrats, ETB/Token Doublers,
 * Reanimation, Extra Combats, Voltron, Board Wipes, Lifegain/Aetherflux, Poison/Proliferate,
 * Mana/Storm Sequencing, and Multi-Opponent Stack Interactions.
 */
export const MEDIUM_PUZZLES: PuzzleDefinition[] = [
  // =========================================================================
  // THEME 1: ARISTOCRATS & SACRIFICE SEQUENCING (medium-01 to medium-04)
  // =========================================================================
  {
    id: 'medium-01',
    title: 'Altar Fuels the Horde',
    difficulty: 'medium',
    theme: 'Aristocrats Mana & Token-Doubling Sequencing',
    summary: 'Three summoning-sick Goblins only drain for 6 on their own—convert bodies into mana to multiply your army first.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: "Sacrifice one Goblin to Ashnod's Altar to fund Raise the Alarm FIRST, then sacrifice one more to fund Second Harvest before sacrificing all remaining tokens!",
    explanation:
      "Sacrifice 1 Goblin to Ashnod's Altar (+{C}{C}, Bastion + Meathook drain 2 -> 14), cast Raise the Alarm using {C} + Plains (+2 Soldiers = 4 tokens), sacrifice 1 more token (+{C}{C}, drain 2 -> 12, 3 tokens left), cast Second Harvest using {C}{C} + 2 Forests (doubles 3 tokens into 6), then sacrifice all 6 tokens (6 × 2 = 12 drain -> exact 0 lethal)!",
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        creatureToken('p1_gob_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        creatureToken('p1_gob_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_raise', cardName: 'Raise the Alarm', zone: 'hand' },
        { id: 'p1_harvest', cardName: 'Second Harvest', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 16,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Altar #1 resolves (+CC, 2 death triggers on stack)
      pass(),
      pass(), // life 16 -> 14
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_raise' },
      pass(), // +2 Soldier tokens (4 tokens total, 1 C left)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Altar #2 resolves (+CC -> 3 C, 3 tokens left)
      pass(),
      pass(), // life 14 -> 12
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_harvest' },
      pass(), // Second Harvest doubles 3 tokens -> 6 tokens!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // 12 -> 10
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // 10 -> 8
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // 8 -> 6
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // 6 -> 4
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // 4 -> 2
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), pass(), pass(), // 2 -> 0 LETHAL!
    ],
    maxStepsHint: 5,
  },

  {
    id: 'medium-02',
    title: 'Devil’s Double Dip',
    difficulty: 'medium',
    theme: 'Mayhem Devil + Fetchland + Aristocrats Pod Finish',
    summary: 'Two opponents hide behind massive walls—turn every single sacrifice, including lands and Sakura-Tribe Elder, into lethal triggers.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: "Mayhem Devil triggers on ANY permanent sacrificed—including Evolving Wilds and Sakura-Tribe Elder! Use Ashnod's Altar to fund Sakura-Tribe Elder and keep Mayhem Devil alive until the end.",
    explanation:
      "Play and crack Evolving Wilds (Mayhem Devil pings Boss 7 -> 6). Sacrifice Goblin #1 to Ashnod's Altar (+{C}{C}, Zulaport drains both, Mayhem pings Boss 5 -> 4). Cast Sakura-Tribe Elder with {C} + Forest and sacrifice it (Zulaport drains both, Mayhem pings Boss 3 -> 2). Sacrifice Goblin #2 (Boss 2 -> 0, Ally 2 -> 1), then sacrifice Zulaport Cutthroat itself to finish Ally!",
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        creatureToken('p1_gob_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        { id: 'p1_zc', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        { id: 'p1_devil', cardName: 'Mayhem Devil', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        ...lands('Forest', 1, 'p1_for'),
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'hand' },
        { id: 'p1_ste', cardName: 'Sakura-Tribe Elder', zone: 'hand' },
        { id: 'p1_lib_1', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_2', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_3', cardName: 'Mountain', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 4,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_wilds' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // Mayhem Devil trigger on sac (P2: 7 -> 6)
      pass(), // Evolving Wilds fetch resolves
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Altar #1 (+CC) -> Zulaport + Mayhem triggers
      pass(),
      pass(), // P2: 4, P3: 3
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ste' },
      pass(), // Sakura-Tribe Elder enters
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_ste', effectId: 'sakura_tribe_elder_sac' },
      pass(), // Mayhem + Zulaport triggers
      pass(),
      pass(), // STE resolves (P2: 2, P3: 2)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Altar #2 (Goblin #2)
      pass(),
      pass(), // P2: 0 DEAD!, P3: 1
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Altar #3 (Zulaport Cutthroat)
      pass(), // P3: 0 DEAD!
    ],
    maxStepsHint: 6,
  },

  {
    id: 'medium-03',
    title: 'Citadel of Ten Souls',
    difficulty: 'medium',
    theme: 'Bolas’s Citadel 10-Sacrifice 4-Player Pod Finish',
    summary: 'All three opponents sit at 19 life behind towering blockers—assemble ten nonland permanents for Bolas’s Citadel in the right order.',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Chatterfang, Squirrel General BEFORE Krenko’s Command so Parallel Lives + Chatterfang create 8 tokens at once, fueling Bolas’s Citadel + Bastion of Remembrance for 19 life loss each!',
    explanation:
      'Cast Chatterfang first, then Krenko’s Command. Parallel Lives doubles the 2 Goblins to 4 and Chatterfang adds 4 Squirrels (+8 creature tokens). Activating Bolas’s Citadel sacrifices 10 nonlands (all 9 creature tokens plus Bastion), dealing 10 from Citadel plus 9 from Bastion of Remembrance = exact 19 lethal to all three opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        creatureToken('p1_sol_1', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier', { summoningSick: true }),
        { id: 'p1_citadel', cardName: "Bolas's Citadel", zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        { id: 'p1_lives', cardName: 'Parallel Lives', zone: 'battlefield' },
        ...lands('Forest', 3, 'p1_for'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_chatterfang', cardName: 'Chatterfang, Squirrel General', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 19,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Green Mage',
        life: 19,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Artifact Lord',
        life: 19,
        cards: [{ id: 'p4_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatterfang' },
      pass(), // Chatterfang resolves
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(), // Krenko's Command -> 4 Goblins + 4 Squirrels = 8 tokens (+1 Soldier = 9 tokens!)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_citadel', effectId: 't5_bolas_citadel_drain' },
      pass(), // Citadel resolves: all 3 opps drop 19 -> 9, 9 Bastion triggers go on stack!
      pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), // 9 Bastion triggers -> all 3 opps 9 -> 0 LETHAL!
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-04',
    title: 'Blasphemous Harvest',
    difficulty: 'medium',
    theme: 'Blasphemous Act Cost Reduction & Simultaneous Wipe Drain',
    summary: 'With only two Mountains, you look hopelessly short of casting Blasphemous Act—and short on death triggers too.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Pyretic Ritual first, then Krenko’s Command to add two more creatures (cutting Blasphemous Act to {R} AND raising your creature count to 5 × 3 drainers = 15!).',
    explanation:
      'Cast Pyretic Ritual ({1}{R} -> {R}{R}{R}), then Krenko’s Command ({1}{R}, leaving {R}) to put 2 Goblin tokens onto the battlefield. Total creatures on board jump from 8 to 10 (reducing Blasphemous Act to {R}), and wiping all 5 of your creatures simultaneously triggers Cruel Celebrant, Zulaport Cutthroat, and Bastion of Remembrance for 5 × 3 = exact 15 lethal to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 9,
      cards: [
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        { id: 'p1_cc', cardName: 'Cruel Celebrant', zone: 'battlefield' },
        { id: 'p1_zc', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        { id: 'p1_bastion', cardName: 'Bastion of Remembrance', zone: 'battlefield' },
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'hand' },
        { id: 'p1_bact', cardName: 'Blasphemous Act', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 15,
        cards: [
          { id: 'p2_w1', cardName: 'Watchwolf', zone: 'battlefield' },
          { id: 'p2_w2', cardName: 'Watchwolf', zone: 'battlefield' },
          { id: 'p2_w3', cardName: 'Watchwolf', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 15,
        cards: [
          { id: 'p3_w1', cardName: 'Watchwolf', zone: 'battlefield' },
          { id: 'p3_w2', cardName: 'Watchwolf', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(), // +RRR
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(), // +2 Goblins (5 own creatures, 10 total -> Blasphemous Act costs {R}!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bact' },
      pass(), // Blasphemous Act wipes 5 own creatures -> 15 simultaneous drain triggers!
      pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), // 15 -> 0 LETHAL TO BOTH!
    ],
    maxStepsHint: 3,
  },

  // =========================================================================
  // THEME 2: ETB / TOKEN BURST & TRIGGER DOUBLERS (medium-05 to medium-08)
  // =========================================================================
  {
    id: 'medium-05',
    title: 'Panharmonicon Overdrive',
    difficulty: 'medium',
    theme: 'ETB Trigger Doubler + Fast Mana Sequencing',
    summary: 'Seven mana is two short of casting both Panharmonicon and Siege-Gang Commander—unless you sequence your ritual and doubler cleanly.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Seething Song to reach 9 total mana, drop Panharmonicon BEFORE Siege-Gang Commander, and watch Impact Tremors fire 14 times!',
    explanation:
      'Cast Seething Song ({2}{R} -> {R}{R}{R}{R}{R}) for 9 total mana with Sol Ring and remaining Mountains. Cast Panharmonicon ({4}) BEFORE Siege-Gang Commander ({3}{R}{R}). Siege-Gang triggers Impact Tremors twice (2) and spawns 6 Goblins that each trigger Impact Tremors twice (12) for exact 14 lethal to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Mountain', 5, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_tremors', cardName: 'Impact Tremors', zone: 'battlefield' },
        { id: 'p1_song', cardName: 'Seething Song', zone: 'hand' },
        { id: 'p1_pan', cardName: 'Panharmonicon', zone: 'hand' },
        { id: 'p1_sgc', cardName: 'Siege-Gang Commander', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 14,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 14,
        cards: [{ id: 'p3_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_song' },
      pass(), // +RRRRR
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pan' },
      pass(), // Panharmonicon enters
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_sgc' },
      pass(), // Siege-Gang resolves -> 2 Tremors + 2 Siege-Gang ETB triggers
      pass(), pass(), pass(), pass(), // resolve first wave + 6 Goblins
      pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), // 14 exact damage to both!
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-06',
    title: 'Squirrel Mob Boss',
    difficulty: 'medium',
    theme: 'Chatterfang + Parallel Lives + Haste Krenko + Purphoros',
    summary: 'Two opponents sit at 20 life behind Avacyn—sequence your token multipliers and Haste boots before tapping Krenko.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast BOTH Chatterfang and Krenko BEFORE equipping Swiftfoot Boots and tapping Krenko so Parallel Lives + Chatterfang flood Purphoros with 8 tokens!',
    explanation:
      'Cast Chatterfang, Squirrel General (Purphoros deals 2 -> 18) and Krenko, Mob Boss (Purphoros deals 2 -> 16), then equip Swiftfoot Boots ({1}) onto Krenko for Haste. Tapping Krenko with 2 Goblins creates 4 Goblins (Parallel Lives) plus 4 Squirrels (Chatterfang) = 8 tokens × 2 Purphoros damage = exact 16 lethal to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 13,
      cards: [
        ...lands('Forest', 3, 'p1_for'),
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_purphoros', cardName: 'Purphoros, God of the Forge', zone: 'battlefield' },
        { id: 'p1_lives', cardName: 'Parallel Lives', zone: 'battlefield' },
        { id: 'p1_boots', cardName: 'Swiftfoot Boots', zone: 'battlefield' },
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        { id: 'p1_chatterfang', cardName: 'Chatterfang, Squirrel General', zone: 'hand' },
        { id: 'p1_krenko', cardName: 'Krenko, Mob Boss', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 20,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 20,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_chatterfang' },
      pass(), // Chatterfang resolves -> Purphoros trigger
      pass(), // 20 -> 18
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_krenko' },
      pass(), // Krenko resolves -> Purphoros trigger
      pass(), // 18 -> 16
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_boots', effectId: 'swiftfoot_boots_equip', targets: [{ type: 'card', instanceId: 'p1_krenko' }] },
      pass(), // Equip resolves
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_krenko', effectId: 'krenko_mob_boss_goblins' },
      pass(), // Krenko creates 4 Goblins + 4 Squirrels = 8 Purphoros triggers!
      pass(), pass(), pass(), pass(), pass(), pass(), pass(), pass(), // 16 -> 0 LETHAL TO BOTH!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-07',
    title: 'Hoof on the Plants',
    difficulty: 'medium',
    theme: 'Avenger of Zendikar + Craterhoof Behemoth Pod Split',
    summary: 'Two opponents stand behind Elder Gargaroth and Avacyn—even summoning-sick Plants supercharge Craterhoof Behemoth.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Tap Elvish Archdruid and Priest of Titania for 8 green mana (keeping your other Elves untapped to attack!), cast Avenger of Zendikar FIRST, then Craterhoof Behemoth for +14/+14 Trample!',
    explanation:
      'Tap Elvish Archdruid (4 {G}) and Priest of Titania (4 {G}) alongside your 7 Forests for 15 {G} while keeping Llanowar Elves, Elvish Mystic, and Leatherback Baloth untapped. Cast Avenger of Zendikar FIRST (7 Plants -> 13 creatures), then Craterhoof Behemoth (+14/+14 & Trample to all 14 creatures). Send Craterhoof (19/19) + Llanowar Elves (16/16) at Avacyn’s seat (35 - 8 = 27 >= 26) and Baloth (18/19) + Elvish Mystic (16/16) at Gargaroth’s seat (34 - 6 = 28 exact)!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Forest', 7, 'p1_for'),
        { id: 'p1_archdruid', cardName: 'Elvish Archdruid', zone: 'battlefield' },
        { id: 'p1_priest', cardName: 'Priest of Titania', zone: 'battlefield' },
        { id: 'p1_llanowar', cardName: 'Llanowar Elves', zone: 'battlefield' },
        { id: 'p1_mystic', cardName: 'Elvish Mystic', zone: 'battlefield' },
        { id: 'p1_baloth', cardName: 'Leatherback Baloth', zone: 'battlefield' },
        { id: 'p1_avenger', cardName: 'Avenger of Zendikar', zone: 'hand' },
        { id: 'p1_hoof', cardName: 'Craterhoof Behemoth', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 28,
        cards: [{ id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Sky Warden',
        life: 26,
        cards: [{ id: 'p3_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_archdruid', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_priest', color: 'G' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_avenger' },
      pass(), // Avenger resolves -> ETB trigger
      pass(), // 7 Plants created!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_hoof' },
      pass(), // Craterhoof resolves -> ETB trigger
      pass(), // +14/+14 & Trample to all 14 creatures!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_baloth', defendingPlayerId: P2 },
          { attackerId: 'p1_mystic', defendingPlayerId: P2 },
          { attackerId: 'p1_hoof', defendingPlayerId: P3 },
          { attackerId: 'p1_llanowar', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers (both opps block optimally; Elder Gargaroth block trigger goes on stack)
      pass(), // -> Elder Gargaroth CR 509.4 block trigger resolves
      pass(), // -> combat_damage -> BOTH OPPS ELIMINATED!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-08',
    title: 'Ghalta’s Twin Terror',
    difficulty: 'medium',
    theme: 'Power Cost-Reduction + Terror of the Peaks + Twinflame',
    summary: 'Your opponent is safe from combat at 24 life behind Avacyn, and you have just five lands to cast three spells.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Giant Growth on Leatherback Baloth FIRST! Raising your board power from 9 to 12 cuts Ghalta down to {G}{G}, leaving exact {1}{R} for Twinflame to trigger Terror of the Peaks twice!',
    explanation:
      'Cast Giant Growth ({G}) on Leatherback Baloth (4 -> 7 power; total power 5 + 7 = 12), reducing Ghalta, Primal Hunger to just {G}{G}. Cast Ghalta (Terror of the Peaks deals 12 -> 12), then cast Twinflame ({1}{R}) copying Ghalta so Terror of the Peaks fires a second 12-damage blast for exact 24 noncombat lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Forest', 3, 'p1_for'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_terror', cardName: 'Terror of the Peaks', zone: 'battlefield' },
        { id: 'p1_baloth', cardName: 'Leatherback Baloth', zone: 'battlefield' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_ghalta', cardName: 'Ghalta, Primal Hunger', zone: 'hand' },
        { id: 'p1_twinflame', cardName: 'Twinflame', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 24,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_baloth' }] },
      pass(), // Baloth 7/8 -> total power 12!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ghalta' },
      pass(), // Ghalta enters -> Terror of the Peaks triggers for 12!
      pass(), // 24 -> 12
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_twinflame', targets: [{ type: 'card', instanceId: 'p1_ghalta' }] },
      pass(), // Twinflame creates 12/12 token copy -> Terror triggers for 12!
      pass(), // 12 -> 0 LETHAL!
    ],
    maxStepsHint: 3,
  },

  // =========================================================================
  // THEME 3: REANIMATION & GRAVEYARD LINES (medium-09 to medium-12)
  // =========================================================================
  {
    id: 'medium-09',
    title: 'Life Before Reanimation',
    difficulty: 'medium',
    theme: 'SBA Life-Loss Trap & Double Gary Reanimation',
    summary: 'At 5 life, casting Reanimate on Gray Merchant of Asphodel kills you before its drain trigger can ever resolve!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Animate Dead FIRST (0 life lost, plus +1 black devotion!) to buffer your life total, destroy your own Gary with Go for the Throat, then safely Reanimate it for exact lethal!',
    explanation:
      'At 5 life, Reanimate on a 5-MV creature kills you to state-based actions immediately. Cast Animate Dead ({1}{B}) on Gray Merchant first (devotion 2+2+1+2 = 7 -> opp 13 -> 6, you 5 -> 12). Destroy your own Gary with Go for the Throat ({1}{B}), then cast Reanimate ({B}, lose 5 safely -> 7 life) to drain the final 6 devotion for exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 5,
      cards: [
        ...lands('Swamp', 5, 'p1_swp'),
        { id: 'p1_vn', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_ns', cardName: 'Nighthawk Scavenger', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'graveyard' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_gfth', cardName: 'Go for the Throat', zone: 'hand' },
        { id: 'p1_reanimate', cardName: 'Reanimate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 13,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Animate Dead enters -> ETB trigger
      pass(), // Gary returns -> Gary ETB trigger
      pass(), // Drain 7! Opp 13 -> 6, You 5 -> 12!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gfth', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Gary sent back to graveyard
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanimate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // Reanimate resolves (lose 5 -> 7 life) -> Gary ETB trigger
      pass(), // Drain 6! Opp 6 -> 0 LETHAL!
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-10',
    title: 'Living Death Masquerade',
    difficulty: 'medium',
    theme: 'Entomb + Living Death Bypassing Indestructible',
    summary: 'Indestructible Avacyn and Elder Gargaroth dominate the board, while your summoning-sick Kokusho cannot attack.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Entomb FIRST to bin Akroma, Angel of Wrath from your library, then cast Living Death to sacrifice Avacyn, trigger Kokusho for 5, and swing with hasty Akroma!',
    explanation:
      'Cast Entomb ({B}) to send Akroma, Angel of Wrath from your library to the graveyard. Then cast Living Death ({3}{B}{B}): it forces every player to sacrifice all creatures (bypassing Avacyn’s Indestructible AND triggering your Kokusho for 5 life loss: 11 -> 6) and puts Akroma (6/6 Flying, Haste) onto an empty board for exact 6 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Swamp', 6, 'p1_swp'),
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'battlefield', summoningSick: true },
        { id: 'p1_entomb', cardName: 'Entomb', zone: 'hand' },
        { id: 'p1_ld', cardName: 'Living Death', zone: 'hand' },
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'library' },
        { id: 'p1_lib_1', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_2', cardName: 'Swamp', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_entomb' },
      pass(), // Entomb puts Akroma in graveyard
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ld' },
      pass(), // Living Death swaps creatures -> Kokusho dies trigger on stack, Akroma enters!
      pass(), // Kokusho drains 5 (11 -> 6)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_akroma', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (6 lethal!)
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-11',
    title: 'Witness the Encore',
    difficulty: 'medium',
    theme: 'Eternal Witness Double Burn Recursion + Torbran',
    summary: 'Only one Lightning Bolt sits in your graveyard, yet Torbran needs you to cast it TWICE plus Shock for exact 14.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Eternal Witness to return Lightning Bolt, destroy your own Witness with Go for the Throat, cast Bolt so it sits on top of your graveyard, then Animate Dead Witness to buy back Bolt a second time!',
    explanation:
      'With Torbran on board, Lightning Bolt deals 5 and Shock deals 4. Cast Eternal Witness ({1}{G}{G}) to recur Bolt, destroy Witness with Go for the Throat ({1}{B}), cast Bolt (14 -> 9), return Witness with Animate Dead ({1}{B}) to recur Bolt a second time, cast Bolt (9 -> 4), and finish with Shock (4 -> 0 exact lethal)!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Mountain', 3, 'p1_mtn'),
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_torbran', cardName: 'Torbran, Thane of Red Fell', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'graveyard' },
        { id: 'p1_ewit', cardName: 'Eternal Witness', zone: 'hand' },
        { id: 'p1_gfth', cardName: 'Go for the Throat', zone: 'hand' },
        { id: 'p1_animate', cardName: 'Animate Dead', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 14,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol', color: 'C' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ewit' },
      pass(), // Witness enters -> ETB trigger
      pass(), // Bolt returns to hand
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gfth', targets: [{ type: 'card', instanceId: 'p1_ewit' }] },
      pass(), // Witness goes to graveyard
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Bolt deals 5 (14 -> 9) and lands on top of graveyard
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2', color: 'B' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3', color: 'B' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_animate', targets: [{ type: 'card', instanceId: 'p1_ewit' }] },
      pass(), // Animate Dead enters -> ETB trigger
      pass(), // Witness returns -> Witness ETB trigger
      pass(), // Bolt returns to hand a second time!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Bolt deals 5 (9 -> 4)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Shock deals 4 (4 -> 0 LETHAL!)
    ],
    maxStepsHint: 6,
  },

  {
    id: 'medium-12',
    title: 'Shroud Goes Last',
    difficulty: 'medium',
    theme: 'Sun Titan Recursion & Shroud Equipment Ordering',
    summary: 'Equipping Lightning Greaves onto Sun Titan too early will lock out every spell and equipment that needs to target it!',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Sun Titan (returning Fireshrieker), equip Fireshrieker and cast Slip Through Space BEFORE equipping Lightning Greaves—because Shroud stops even your own targeting!',
    explanation:
      'Cast Sun Titan ({4}{W}{W}) to return Fireshrieker from your graveyard. Equip Fireshrieker ({2}) for Double Strike and cast Slip Through Space ({U}) for Unblockable FIRST, then equip Lightning Greaves ({0}) LAST for Haste so Shroud never blocks your own effects. Sun Titan swings unblockably for 6 + 6 = exact 12 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Plains', 6, 'p1_pln'),
        ...lands('Island', 1, 'p1_isl'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_greaves', cardName: 'Lightning Greaves', zone: 'battlefield' },
        { id: 'p1_shrieker', cardName: 'Fireshrieker', zone: 'graveyard' },
        { id: 'p1_titan', cardName: 'Sun Titan', zone: 'hand' },
        { id: 'p1_slip', cardName: 'Slip Through Space', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_titan' },
      pass(), // Sun Titan enters -> ETB trigger
      pass(), // Fireshrieker returns to battlefield!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_shrieker', effectId: 'ext_kw:equip:2', targets: [{ type: 'card', instanceId: 'p1_titan' }] },
      pass(), // Fireshrieker attached (Double Strike!)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p1_titan' }] },
      pass(), // Sun Titan is Unblockable!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_greaves', effectId: 'lightning_greaves_equip', targets: [{ type: 'card', instanceId: 'p1_titan' }] },
      pass(), // Greaves attached LAST (Haste + Shroud!)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_titan', defendingPlayerId: P2 }] },
      pass(), // Sun Titan attack trigger (empty GY)
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (12 -> 6)
      pass(), // -> combat_damage (6 -> 0 LETHAL!)
    ],
    maxStepsHint: 5,
  },

  // =========================================================================
  // THEME 4: EXTRA COMBATS, VOLTRON & COMBAT TRICKS (medium-13 to medium-16)
  // =========================================================================
  {
    id: 'medium-13',
    title: 'Stripping the Shield',
    difficulty: 'medium',
    theme: 'Shadowspear Hexproof/Indestructible Strip + Equip Voltron',
    summary: 'Avacyn wears Swiftfoot Boots—giving her BOTH Hexproof and Indestructible against your Terminate.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Tap a Plains to activate Shadowspear’s {1} ability first so Avacyn loses Hexproof AND Indestructible, Terminate her, then equip Shadowspear onto Zetalpa for +1/+1!',
    explanation:
      'Tap a Plains to activate Shadowspear ({1}), stripping both Hexproof (from Swiftfoot Boots) and Indestructible (from Avacyn). Cast Terminate ({B}{R}) to destroy Avacyn, then equip Shadowspear ({2}) onto Zetalpa, Primal Dawn (4/8 -> 5/9 Flying, Double Strike) to fly in for 5 + 5 = exact 10 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Plains', 3, 'p1_pln'),
        ...lands('Swamp', 1, 'p1_swp'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_zetalpa', cardName: 'Zetalpa, Primal Dawn', zone: 'battlefield' },
        { id: 'p1_spear', cardName: 'Shadowspear', zone: 'battlefield' },
        { id: 'p1_terminate', cardName: 'Terminate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_boots', cardName: 'Swiftfoot Boots', zone: 'battlefield', attachedToId: 'p2_avacyn' },
        ],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_pln_1', color: 'W' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_spear', effectId: 't5_shadowspear_strip' },
      pass(), // Avacyn loses Hexproof & Indestructible!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_terminate', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
      pass(), // Avacyn destroyed!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_spear', effectId: 't5_shadowspear_equip', targets: [{ type: 'card', instanceId: 'p1_zetalpa' }] },
      pass(), // Zetalpa becomes 5/9 Flying Double Strike!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_zetalpa', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (10 -> 5)
      pass(), // -> combat_damage (5 -> 0 LETHAL!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-14',
    title: 'Isshin’s Triple Assault',
    difficulty: 'medium',
    theme: 'Isshin Attack Doubler + Aurelia Three-Combat Split',
    summary: 'Two combats from Aurelia only deal 18 flying damage—short of eliminating both 14-life and 8-life opponents.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Cast Isshin, Two Heavens as One BEFORE combat so Aurelia queues TWO extra combat phases! Remember: both untaps happen in Combat 1, so only Vigilant Aurelia can attack in Combat 3—plan your splits accordingly!',
    explanation:
      'Cast Isshin ({R}{W}{B}) precombat. Lyra boosts Aurelia to 4/5 Vigilance. Isshin doubles Aurelia’s attack trigger for THREE combats, though Lyra taps in Combat 2 while Vigilant Aurelia swings all three times: Lyra hits Boss in Combats 1 & 2 (5 + 5 = 10), Aurelia eliminates Ally in Combats 1 & 2 (4 + 4 = 8), then Vigilant Aurelia finishes Boss in Combat 3 (4 -> 0 exact lethal)!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Plains', 1, 'p1_pln'),
        ...lands('Mountain', 1, 'p1_mtn'),
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_aurelia', cardName: 'Aurelia, the Warleader', zone: 'battlefield', isCommander: true },
        { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield' },
        { id: 'p1_isshin', cardName: 'Isshin, Two Heavens as One', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 14,
        cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 8,
        cards: [{ id: 'p3_wolf', cardName: 'Watchwolf', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_isshin' },
      pass(), // Isshin enters
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers (Combat 1)
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_lyra', defendingPlayerId: P2 },
          { attackerId: 'p1_aurelia', defendingPlayerId: P3 },
        ],
      },
      pass(), // Aurelia trigger #1
      pass(), // Aurelia trigger #2 (2 extra combats queued!)
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Lyra 5 -> P2: 9)
      pass(), // -> combat_damage (Aurelia 4 -> P3: 4)
      pass(), // -> end_of_combat
      pass(), // -> extra combat 1 beginning_of_combat!
      pass(), // -> declare_attackers (Combat 2)
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_lyra', defendingPlayerId: P2 },
          { attackerId: 'p1_aurelia', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (Lyra 5 -> P2: 4)
      pass(), // -> combat_damage (Aurelia 4 -> P3: 0 DEAD!)
      pass(), // -> end_of_combat
      pass(), // -> extra combat 2 beginning_of_combat!
      pass(), // -> declare_attackers (Combat 3 — Vigilant Aurelia finishes P2!)
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: P2 }],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (Aurelia 4 -> P2: 0 DEAD!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-15',
    title: 'Helm of Infinite Angels',
    difficulty: 'medium',
    theme: 'Helm of the Host + Aurelia Exponential Extra Combats',
    summary: 'Your opponent is comfortable at 27 life while Aurelia only hits for 3—until Helm of the Host starts cloning her every combat.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Equip Helm of the Host ({5}) onto Aurelia! At the beginning of EACH combat, Helm spawns a fresh hasty Aurelia token whose first attack triggers yet another combat phase!',
    explanation:
      'Equip Helm of the Host ({5}) onto Aurelia, the Warleader. Combat 1 spawns Token #1 (2 Aurelias hit for 6 -> 21 and queue extra combats). Combat 2 spawns Token #2 (3 Aurelias hit for 9 -> 12). Combat 3 spawns Token #3 (4 Aurelias hit for 12 -> 0 exact lethal: 6 + 9 + 12 = 27)!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 15,
      cards: [
        ...lands('Plains', 3, 'p1_pln'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_aurelia', cardName: 'Aurelia, the Warleader', zone: 'battlefield', isCommander: true },
        { id: 'p1_helm', cardName: 'Helm of the Host', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 27,
        cards: [
          { id: 'p2_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_helm', effectId: 't5_helm_of_the_host_equip', targets: [{ type: 'card', instanceId: 'p1_aurelia' }] },
      pass(), // Helm equipped
      pass(), // -> beginning_of_combat #1 -> Helm trigger on stack
      pass(), // Token Aurelia #1 enters!
      pass(), // -> declare_attackers #1
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'tcopy_7_7_19_0', defendingPlayerId: P2 },
        ],
      },
      pass(), // attack trigger #1
      pass(), // attack trigger #2
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (27 -> 21)
      pass(), // -> end_of_combat
      pass(), // -> extra combat #2 beginning_of_combat (Helm triggers!)
      pass(), // Token Aurelia #2 enters!
      pass(), // -> declare_attackers #2
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'tcopy_7_7_19_0', defendingPlayerId: P2 },
          { attackerId: 'tcopy_25_7_20_0', defendingPlayerId: P2 },
        ],
      },
      pass(), // Token #2 attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (21 -> 12)
      pass(), // -> end_of_combat
      pass(), // -> extra combat #3 beginning_of_combat (Helm triggers!)
      pass(), // Token Aurelia #3 enters!
      pass(), // -> declare_attackers #3
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_aurelia', defendingPlayerId: P2 },
          { attackerId: 'tcopy_7_7_19_0', defendingPlayerId: P2 },
          { attackerId: 'tcopy_25_7_20_0', defendingPlayerId: P2 },
          { attackerId: 'tcopy_41_7_21_0', defendingPlayerId: P2 },
        ],
      },
      pass(), // Token #3 attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (12 -> 0 LETHAL!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-16',
    title: 'Sunhome Commander Knockout',
    difficulty: 'medium',
    theme: '0-to-21 Commander Damage via Utility Lands & Karlach',
    summary: 'Your opponent has 40 life and 0 commander damage, and Karlach just arrived with summoning sickness—check your utility lands!',
    objective: 'Win via 21 Commander Damage from zero this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Exile Wall of Omens with Path to Exile, use Slayers’ Stronghold (+2/+0 & Haste) AND Sunhome (Double Strike) on Karlach, then swing across both combats for 7 + 7 + 7 = 21!',
    explanation:
      'Cast Path to Exile ({W}) on Wall of Omens. Activate Slayers’ Stronghold ({R}{W}) on Karlach (7/4 Vigilance, Haste) and Sunhome, Fortress of the Legion ({2}{R}{W}) on Karlach (Double Strike). Combat 1 deals 7 + 7 = 14 commander damage and unlocks Karlach’s extra combat; Combat 2’s first strike hits for exact 21 Commander Damage from zero!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Plains', 3, 'p1_pln'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_stronghold', cardName: "Slayers' Stronghold", zone: 'battlefield' },
        { id: 'p1_sunhome', cardName: 'Sunhome, Fortress of the Legion', zone: 'battlefield' },
        { id: 'p1_karlach', cardName: 'Karlach, Fury of Avernus', zone: 'battlefield', isCommander: true, summoningSick: true },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_path', targets: [{ type: 'card', instanceId: 'p2_wall' }] },
      pass(), // Wall exiled
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_stronghold', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p1_karlach' }] },
      pass(), // Karlach 7/4 Vigilance, Haste!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sunhome', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p1_karlach' }] },
      pass(), // Karlach gains Double Strike!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers #1
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_karlach', defendingPlayerId: P2 }] },
      pass(), // Karlach extra-combat attack trigger
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (7 cmd)
      pass(), // -> combat_damage (14 cmd)
      pass(), // -> end_of_combat
      pass(), // -> extra beginning_of_combat!
      pass(), // -> declare_attackers #2
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_karlach', defendingPlayerId: P2 }] },
      pass(), // Karlach trigger #2
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (21 cmd LETHAL!)
    ],
    maxStepsHint: 5,
  },

  // =========================================================================
  // THEME 5: INTERACTION, BOARD CLEARING & THREATEN (medium-17 to medium-20)
  // =========================================================================
  {
    id: 'medium-17',
    title: 'Indestructible Wrath',
    difficulty: 'medium',
    theme: 'Boros Charm Mode 2 + One-Sided Wrath of God Pod Split',
    summary: 'Both opponents wall off your board completely, and Wrath of God would sweep your own attackers too—unless you protect them first.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Boros Charm choosing Mode 2 (Indestructible) BEFORE Wrath of God! Your three creatures survive the wipe and split exact 7 + 3 = 10 across both open opponents.',
    explanation:
      'Cast Boros Charm ({R}{W}) choosing Mode 2 so permanents you control gain Indestructible, then cast Wrath of God ({2}{W}{W}). All four opposing blockers are destroyed while your entire board survives to send Steel Hellkite (5) + Savannah Lions (2) = 7 at Boss and Watchwolf (3) = 3 at Ally!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Plains', 4, 'p1_pln'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_hellkite', cardName: 'Steel Hellkite', zone: 'battlefield' },
        { id: 'p1_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
        { id: 'p1_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        { id: 'p1_charm', cardName: 'Boros Charm', zone: 'hand' },
        { id: 'p1_wrath', cardName: 'Wrath of God', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p2_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 3,
        cards: [
          { id: 'p3_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p3_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_charm', chosenModes: [1] },
      pass(), // Own permanents gain Indestructible!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_wrath' },
      pass(), // Wrath destroys all four opponent blockers while your team survives!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_hellkite', defendingPlayerId: P2 },
          { attackerId: 'p1_lions', defendingPlayerId: P2 },
          { attackerId: 'p1_wolf', defendingPlayerId: P3 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage -> BOTH OPPS ELIMINATED!
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-18',
    title: 'Morbid Tragedy',
    difficulty: 'medium',
    theme: 'Morbid Enabler + -13/-13 vs Indestructible Aura Chain',
    summary: 'Avacyn grants Indestructible to Vampire Nighthawk too—Bolting Nighthawk first does nothing, and Tragic Slip isn’t lethal without Morbid.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Sacrifice your summoning-sick Goblin to Ashnod’s Altar to turn on Morbid, Tragic Slip Avacyn (-13/-13 kills Indestructible!), THEN Lightning Bolt Nighthawk once it loses Indestructible!',
    explanation:
      'Sacrifice the Goblin token to Ashnod’s Altar to enable Morbid. Cast Tragic Slip ({B}) on Avacyn (-13/-13 kills her via 0 toughness, removing Indestructible from Vampire Nighthawk). Now Lightning Bolt ({R}) destroys Nighthawk, clearing the sky for Lyra Dawnbringer’s exact 5 lethal damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
        { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield' },
        ...lands('Swamp', 1, 'p1_swp'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_slip', cardName: 'Tragic Slip', zone: 'hand' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // Goblin dies -> Morbid is ON!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
      pass(), // Avacyn dies to -13/-13 -> Nighthawk loses Indestructible!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_nighthawk' }] },
      pass(), // Nighthawk destroyed!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_lyra', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (5 lethal!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-19',
    title: 'Borrow Their Titan',
    difficulty: 'medium',
    theme: 'Act of Treason + Overwhelming Stampede 40-Life Kill',
    summary: 'Your opponent is at a full 40 life behind a 10/10 Gigantosaurus and Wall of Omens while you only control two tiny 2-power creatures.',
    objective: 'Win the game this turn.',
    turnNumber: 8,
    initialStep: 'precombat_main',
    hint: 'Cast Act of Treason on Gigantosaurus BEFORE Overwhelming Stampede! Stealing the 10/10 turns Stampede from +2/+2 into a massive +10/+10 & Trample for all three attackers!',
    explanation:
      'Cast Act of Treason ({2}{R}) to steal your opponent’s 10/10 Gigantosaurus first. Now casting Overwhelming Stampede ({3}{G}{G}) sees greatest power 10, pumping your team into 20/20, 12/11, and 12/12 Trample (44 total power). Even after Wall of Omens absorbs 4, exact 40 trample damage ends the game from full Commander life!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 8,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        ...lands('Forest', 5, 'p1_for'),
        { id: 'p1_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        { id: 'p1_bears', cardName: 'Grizzly Bears', zone: 'battlefield' },
        { id: 'p1_treason', cardName: 'Act of Treason', zone: 'hand' },
        { id: 'p1_stampede', cardName: 'Overwhelming Stampede', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        cards: [
          { id: 'p2_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_treason', targets: [{ type: 'card', instanceId: 'p2_giga' }] },
      pass(), // Gigantosaurus stolen with Haste!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stampede' },
      pass(), // All 3 creatures get +10/+10 and Trample!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p2_giga', defendingPlayerId: P2 },
          { attackerId: 'p1_lions', defendingPlayerId: P2 },
          { attackerId: 'p1_bears', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers (Wall blocks 4)
      pass(), // -> combat_damage (44 - 4 = 40 exact lethal!)
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-20',
    title: 'Sharpshooter’s Symphony',
    difficulty: 'medium',
    theme: 'Goblin Sharpshooter Untap Chain + Torbran + Blood Artist',
    summary: 'Firing Goblin Sharpshooter straight at your opponent’s face only deals 3—find the chain of creature kills that resets it every time.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'With Torbran, each Sharpshooter ping deals 3! Shoot all three 3-or-less toughness opposing creatures AND your own Goblin token to rack up 4 Blood Artist triggers before shooting face for 3!',
    explanation:
      'Torbran boosts Goblin Sharpshooter’s ping from 1 to 3 damage. Chain-kill Vampire Nighthawk, Grizzly Bears, Savannah Lions, and your own summoning-sick Goblin token—each death triggers Blood Artist (-1 life, 4 total: 7 -> 3) AND untaps Sharpshooter! Finally, ping your opponent directly for exact 3 lethal damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        { id: 'p1_sharp', cardName: 'Goblin Sharpshooter', zone: 'battlefield' },
        { id: 'p1_torbran', cardName: 'Torbran, Thane of Red Fell', zone: 'battlefield' },
        { id: 'p1_ba', cardName: 'Blood Artist', zone: 'battlefield' },
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [
          { id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
          { id: 'p2_bears', cardName: 'Grizzly Bears', zone: 'battlefield' },
          { id: 'p2_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_nighthawk' }] },
      pass(), pass(), pass(), // Nighthawk dies -> Blood Artist (7->6) + Sharpshooter untaps!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_bears' }] },
      pass(), pass(), pass(), // Bears die -> Blood Artist (6->5) + untaps!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p2_lions' }] },
      pass(), pass(), pass(), // Lions die -> Blood Artist (5->4) + untaps!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'card', instanceId: 'p1_gob_1' }] },
      pass(), pass(), pass(), // Own Goblin dies -> Blood Artist (4->3) + untaps!
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_sharp', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // 3 lethal damage to Boss (3 -> 0)!
    ],
    maxStepsHint: 5,
  },

  // =========================================================================
  // THEME 6: LIFEGAIN, DRAIN & AETHERFLUX ENGINES (medium-21 to medium-23)
  // =========================================================================
  {
    id: 'medium-21',
    title: 'Laser at Fifty-One',
    difficulty: 'medium',
    theme: 'Self-Targeted Lifegain + Aetherflux Reservoir 50-Damage Laser',
    summary: 'At 34 life against a 40-life opponent behind Avacyn, you need 17+ life this turn to fire Aetherflux Reservoir and survive.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Target YOUR OWN permanents! Nature’s Claim your own Sol Ring (+4 life), Giant Growth your own Gigantosaurus (13/13), then Swords to Plowshares your own Gigantosaurus (+13 life) to cross 51 life for Aetherflux Reservoir!',
    explanation:
      'Destroy your own Sol Ring with Nature’s Claim (+4 life plus Reservoir trigger -> 39), cast Giant Growth on your own Gigantosaurus (10/10 -> 13/13, +Reservoir -> 40), and exile your own Gigantosaurus with Swords to Plowshares (+13 life plus Reservoir -> 54 life!). Now activate Aetherflux Reservoir (pay 50 life, surviving cleanly) for 50 lethal damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 34,
      cards: [
        ...lands('Forest', 2, 'p1_for'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_aetherflux', cardName: 'Aetherflux Reservoir', zone: 'battlefield' },
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield', summoningSick: true },
        { id: 'p1_claim', cardName: "Nature's Claim", zone: 'hand' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_stp', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_claim', targets: [{ type: 'card', instanceId: 'p1_sol' }] },
      pass(), // Reservoir trigger (+1 -> 35)
      pass(), // Sol Ring destroyed (+4 -> 39)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Reservoir trigger (+1 -> 40)
      pass(), // Gigantosaurus 13/13!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stp', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Reservoir trigger (+1 -> 41)
      pass(), // Swords exiles Gigantosaurus (+13 -> 54 life!)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_aetherflux', effectId: 'ext_act:2', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Pay 50 (survive at 4 life!), deal 50 LETHAL!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-22',
    title: 'Thune’s Rising Choir',
    difficulty: 'medium',
    theme: 'Archangel of Thune + Elas il-Kor Lifegain Team Pump',
    summary: 'Archangel of Thune and Vampire Nighthawk only represent 5 flying power—unless every incoming token becomes a separate lifegain trigger.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Elas il-Kor, Sadistic Pilgrim FIRST! Then Hordeling Outburst (3 triggers) and Raise the Alarm (2 triggers) give Archangel of Thune FIVE separate +1/+1 counter waves across your flyers!',
    explanation:
      'Cast Elas il-Kor ({W}{B}) before your token spells so every token entering triggers a separate 1-life gain. Hordeling Outburst (+3 counters to all creatures) and Raise the Alarm (+2 more counters) grow Archangel of Thune to 8/9 Flying and Vampire Nighthawk to 7/8 Flying—swinging over the ground blockers for exact 15 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Plains', 3, 'p1_pln'),
        ...lands('Swamp', 1, 'p1_swp'),
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_thune', cardName: 'Archangel of Thune', zone: 'battlefield' },
        { id: 'p1_vn', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_elas', cardName: 'Elas il-Kor, Sadistic Pilgrim', zone: 'hand' },
        { id: 'p1_outburst', cardName: 'Hordeling Outburst', zone: 'hand' },
        { id: 'p1_raise', cardName: 'Raise the Alarm', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 15,
        cards: [
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_elas' },
      pass(), // Elas enters
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mtn_1', color: 'R' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_outburst' },
      pass(), // 3 Goblins -> 3 Elas lifegain triggers -> 3 Archangel +1/+1 waves!
      pass(), pass(), pass(), pass(), pass(), pass(),
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_raise' },
      pass(), // 2 Soldiers -> 2 Elas lifegain triggers -> 2 Archangel +1/+1 waves!
      pass(), pass(), pass(), pass(),
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_thune', defendingPlayerId: P2 },
          { attackerId: 'p1_vn', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (8 + 7 = 15 exact lethal!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-23',
    title: 'Meathook Calculation',
    difficulty: 'medium',
    theme: 'The Meathook Massacre X-Value & Toughness Breakpoint',
    summary: 'Both opponents are at 12 life—casting The Meathook Massacre for X = 1 leaves Cruel Celebrant alive and falls 3 short.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Sequence Dark Ritual -> Krenko’s Command -> The Meathook Massacre for X = 2 so both 1/1 Goblins, Zulaport (1/1), AND Cruel Celebrant (1/2) all die together for 4 × 3 = 12!',
    explanation:
      'Cast Dark Ritual ({B} -> {B}{B}{B}) to reach 7 total mana, then Krenko’s Command ({1}{R}) for two 1/1 Goblins. Now cast The Meathook Massacre with X = 2 ({2}{B}{B}) to kill all four 1- and 2-toughness creatures on your side simultaneously—triggering Zulaport, Cruel Celebrant, and Meathook for 4 × 3 = exact 12 lethal to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Swamp', 3, 'p1_swp'),
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_zc', cardName: 'Zulaport Cutthroat', zone: 'battlefield' },
        { id: 'p1_cc', cardName: 'Cruel Celebrant', zone: 'battlefield' },
        { id: 'p1_vn', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_ritual', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_kcmd', cardName: "Krenko's Command", zone: 'hand' },
        { id: 'p1_meathook', cardName: 'The Meathook Massacre', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 12,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 12,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ritual' },
      pass(), // +BBB
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_kcmd' },
      pass(), // +2 Goblins
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_meathook', xValue: 2 },
      pass(), // Meathook enters -> ETB -2/-2 trigger
      pass(), // 4 own creatures die simultaneously -> 12 drain triggers!
      pass(), pass(), pass(), pass(), pass(), pass(),
      pass(), pass(), pass(), pass(), pass(), pass(), // 12 -> 0 LETHAL TO BOTH!
    ],
    maxStepsHint: 3,
  },

  // =========================================================================
  // THEME 7: POISON & PROLIFERATE MULTI-STEP (medium-24 to medium-26)
  // =========================================================================
  {
    id: 'medium-24',
    title: 'Zero to Ten in One Turn',
    difficulty: 'medium',
    theme: '0-to-10 Poison Sequencing + Atraxa End-Step Finish',
    summary: 'Both opponents sit at 40 life and ZERO poison counters—proliferating before they have their first counter wastes every trigger!',
    objective: 'Eliminate both opponents via 10 Poison Counters this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast Prologue to Phyresis FIRST to plant the initial poison counter (0 -> 1), then chain Infectious Inquiry (1 -> 4), Contentious Plan (4 -> 7), Evolving Wilds play + fetch (7 -> 9), and let Atraxa proliferate to 10 at your End Step!',
    explanation:
      'Proliferate does nothing until a player has at least 1 poison counter. Cast Prologue to Phyresis first (0 -> 1). Next cast Infectious Inquiry (Flux Channeler + Inexorable Tide + Inquiry = 1 -> 4) and Contentious Plan (Flux + Tide + Plan = 4 -> 7). Play and crack Evolving Wilds for two Evolution Sage landfalls (7 -> 9), then pass to your End Step where Atraxa delivers the 10th lethal poison counter to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Island', 4, 'p1_isl'),
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_flux', cardName: 'Flux Channeler', zone: 'battlefield' },
        { id: 'p1_tide', cardName: 'Inexorable Tide', zone: 'battlefield' },
        { id: 'p1_sage', cardName: 'Evolution Sage', zone: 'battlefield' },
        { id: 'p1_atraxa', cardName: "Atraxa, Praetors' Voice", zone: 'battlefield', isCommander: true },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
        { id: 'p1_inquiry', cardName: 'Infectious Inquiry', zone: 'hand' },
        { id: 'p1_plan', cardName: 'Contentious Plan', zone: 'hand' },
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'hand' },
        { id: 'p1_lib_1', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_2', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_3', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_4', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_5', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_6', cardName: 'Forest', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 0,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 40,
        poison: 0,
        cards: [{ id: 'p3_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
      pass(), // Flux trigger (0->0)
      pass(), // Tide trigger (0->0)
      pass(), // Prologue resolves (0 -> 1 poison!)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_1', color: 'B' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_2', color: 'B' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_swp_3', color: 'B' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_inquiry' },
      pass(), // 1 -> 2
      pass(), // 2 -> 3
      pass(), // 3 -> 4
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_plan' },
      pass(), // 4 -> 5
      pass(), // 5 -> 6
      pass(), // 6 -> 7
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_wilds' },
      pass(), // Evolution Sage #1 (7 -> 8)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // Fetch resolves -> Forest enters -> Sage #2
      pass(), // Evolution Sage #2 (8 -> 9)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      pass(), // -> end_of_combat
      pass(), // -> postcombat_main
      pass(), // -> end_step (Atraxa triggers!)
      pass(), // Atraxa proliferates 9 -> 10 LETHAL TO BOTH!
    ],
    maxStepsHint: 6,
  },

  {
    id: 'medium-25',
    title: 'Engine of Contagion',
    difficulty: 'medium',
    theme: 'Dramatic Reversal + Mana Rocks + Double Contagion Engine',
    summary: 'Both opponents sit at 40 life and 5 poison counters—activate Contagion Engine twice in one turn using artifact untap sequencing.',
    objective: 'Eliminate both opponents via 10 Poison Counters this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Tap Mana Vault + Sol Ring to activate Contagion Engine (+2 poison), cast Dramatic Reversal to untap ALL your artifacts, activate Contagion Engine AGAIN (+2), then finish with Prologue to Phyresis!',
    explanation:
      'Tap Mana Vault ({C}{C}{C}) and Sol Ring ({C}{C}), leaving {C} floating after activating Contagion Engine (5 -> 7 poison). Cast Dramatic Reversal ({1}{U} using floating {C} + Island) to untap Contagion Engine, Mana Vault, and Sol Ring. Tap both rocks again for a second Contagion Engine activation (7 -> 9, {C} floating), then cast Prologue to Phyresis ({1}{U}) for exact 10 poison on both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        { id: 'p1_engine', cardName: 'Contagion Engine', zone: 'battlefield' },
        { id: 'p1_vault', cardName: 'Mana Vault', zone: 'battlefield' },
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_reversal', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 5,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 40,
        poison: 5,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault', color: 'C' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol', color: 'C' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_engine', effectId: 't2k_contagion_engine_prolif' },
      pass(), // Proliferate twice (5 -> 7, 1 C floating)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reversal' },
      pass(), // Untaps Engine, Mana Vault, Sol Ring!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_vault', color: 'C' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol', color: 'C' },
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_engine', effectId: 't2k_contagion_engine_prolif' },
      pass(), // Proliferate twice (7 -> 9, 1 C floating)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
      pass(), // 9 -> 10 POISON LETHAL TO BOTH!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-26',
    title: 'Phyrexian Air Strike',
    difficulty: 'medium',
    theme: 'Double-Strike Thrummingbird + Flux Channeler Proliferate',
    summary: 'Your opponent sits at 40 life and 6 poison counters behind Deadly Recluse—combine spell proliferation with a double-striking Thrummingbird!',
    objective: 'Win via 10 Poison Counters this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Bolt Deadly Recluse (Flux Channeler: 6 -> 7), give Thrummingbird Double Strike with Boros Charm Mode 3 (Flux Channeler: 7 -> 8), then connect TWICE in combat (8 -> 9 -> 10)!',
    explanation:
      'Cast Lightning Bolt on Deadly Recluse (Flux Channeler proliferates 6 -> 7 and clears the Reach blocker). Cast Boros Charm choosing Mode 3 (Double Strike) on Thrummingbird (Flux Channeler proliferates 7 -> 8). Attack with Thrummingbird: First Strike combat damage proliferates 8 -> 9, and Regular combat damage proliferates 9 -> 10 exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Mountain', 2, 'p1_mtn'),
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_bird', cardName: 'Thrummingbird', zone: 'battlefield' },
        { id: 'p1_flux', cardName: 'Flux Channeler', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_charm', cardName: 'Boros Charm', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 6,
        cards: [
          { id: 'p2_recluse', cardName: 'Deadly Recluse', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_recluse' }] },
      pass(), // Flux Channeler (6 -> 7)
      pass(), // Recluse destroyed!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_charm', chosenModes: [2], targets: [{ type: 'card', instanceId: 'p1_bird' }] },
      pass(), // Flux Channeler (7 -> 8)
      pass(), // Thrummingbird gains Double Strike!
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_bird', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage -> Thrummingbird trigger #1
      pass(), // 8 -> 9 poison
      pass(), // -> combat_damage -> Thrummingbird trigger #2
      pass(), // 9 -> 10 POISON LETHAL!
    ],
    maxStepsHint: 3,
  },

  // =========================================================================
  // THEME 8: MANA SEQUENCING & STORM (medium-27 to medium-30)
  // =========================================================================
  {
    id: 'medium-27',
    title: 'Threshold of the Cabal',
    difficulty: 'medium',
    theme: 'Cabal Ritual Exact 7-Card Threshold Sequencing',
    summary: 'Only five cards sit in your graveyard—casting Cabal Ritual before reaching Threshold leaves Exsanguinate two mana short.',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Crack Evolving Wilds (card #6 in graveyard) and cast Dark Ritual (card #7 = Threshold!) BEFORE casting Cabal Ritual for {B}{B}{B}{B}{B} -> Exsanguinate X = 7!',
    explanation:
      'Activate Evolving Wilds (puts card #6 into your graveyard), then cast Dark Ritual ({B} -> {B}{B}{B}, card #7 unlocks Threshold!). Now Cabal Ritual ({1}{B}) produces {B}{B}{B}{B}{B} instead of {B}{B}{B}, giving you 9 total black mana with your remaining 3 Swamps to cast Exsanguinate for X = 7 exact lethal to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Swamp', 4, 'p1_swp'),
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'battlefield' },
        { id: 'p1_gy_1', cardName: 'Sign in Blood', zone: 'graveyard' },
        { id: 'p1_gy_2', cardName: "Night's Whisper", zone: 'graveyard' },
        { id: 'p1_gy_3', cardName: 'Go for the Throat', zone: 'graveyard' },
        { id: 'p1_gy_4', cardName: 'Murder', zone: 'graveyard' },
        { id: 'p1_gy_5', cardName: 'Feed the Swarm', zone: 'graveyard' },
        { id: 'p1_dark', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_cabal', cardName: 'Cabal Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
        { id: 'p1_lib_1', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_2', cardName: 'Swamp', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 7,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // GY now has 6 cards!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dark' },
      pass(), // +BBB, GY now has 7 cards = THRESHOLD!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_cabal' },
      pass(), // Threshold +BBBBB! (6 B in pool + 3 Swamps = 9 B)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 7 },
      pass(), // Exsanguinate X = 7 -> BOTH OPPS ELIMINATED!
    ],
    maxStepsHint: 4,
  },

  {
    id: 'medium-28',
    title: 'Rising Tide',
    difficulty: 'medium',
    theme: 'High Tide + Snap + Dramatic Reversal Big-Mana Chain',
    summary: 'Just four lands and two mana rocks look miles away from a 10-damage Banefire—multiply your blue mana before untapping everything.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Cast High Tide first, float {U}{U}{U}{U} from your remaining Islands BEFORE casting Snap (untapping 2 Islands!), float your mana rocks BEFORE Dramatic Reversal, then fire Banefire for X = 10!',
    explanation:
      'Cast High Tide ({U} from Island #1). Tap Islands #2 and #3 for {U}{U}{U}{U}, then cast Snap ({1}{U}) bouncing Avacyn and untapping 2 Islands. Tap both Islands ({U}×4 -> {U}×6), Sol Ring ({C}{C}), and Arcane Signet ({U}). Cast Dramatic Reversal ({1}{U}) untapping Sol Ring and Arcane Signet, tap them plus Mountain for 11 total mana, and cast Banefire for X = 10 exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Island', 3, 'p1_isl'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_signet', cardName: 'Arcane Signet', zone: 'battlefield' },
        { id: 'p1_tide', cardName: 'High Tide', zone: 'hand' },
        { id: 'p1_snap', cardName: 'Snap', zone: 'hand' },
        { id: 'p1_reversal', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_banefire', cardName: 'Banefire', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1', color: 'U' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tide' },
      pass(), // High Tide active!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2', color: 'U' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_3', color: 'U' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_snap', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
      pass(), // Snap bounces Avacyn and untaps 2 Islands!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_1', color: 'U' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_isl_2', color: 'U' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol', color: 'C' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'U' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reversal' },
      pass(), // Untaps Sol Ring & Arcane Signet!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol', color: 'C' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_signet', color: 'U' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_banefire', xValue: 10, targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Banefire X = 10 LETHAL!
    ],
    maxStepsHint: 5,
  },

  {
    id: 'medium-29',
    title: 'Birgi’s Storm Count',
    difficulty: 'medium',
    theme: 'Birgi, God of Storytelling + Cantrip Draw + Storm 4 Tendrils',
    summary: 'You have just one Swamp—chain Birgi’s red mana triggers and Crash Through off Lotus Petal into a Storm-4 Tendrils of Agony!',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Cast Lotus Petal (Birgi adds {R}!), spend that {R} on Crash Through (drawing Dark Ritual AND triggering Birgi again!), chain Dark Ritual and Pyretic Ritual, then cast Tendrils of Agony for 5 × 2 = 10!',
    explanation:
      'Cast Lotus Petal ({0}, Storm 1 -> Birgi adds {R}) and immediately spend {R} to cast Crash Through (Storm 2 -> Birgi adds {R}, draws Dark Ritual!). Cast Dark Ritual with your lone Swamp (Storm 3 -> +BBB + Birgi {R}) and Pyretic Ritual (Storm 4 -> +RRR + Birgi {R}), then cast Tendrils of Agony ({2}{B}{B}) with 4 Storm copies for 5 × 2 = exact 10 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_birgi', cardName: 'Birgi, God of Storytelling // Harnfel, Horn of Bounty', zone: 'battlefield' },
        { id: 'p1_petal', cardName: 'Lotus Petal', zone: 'hand' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
        { id: 'p1_pyretic', cardName: 'Pyretic Ritual', zone: 'hand' },
        { id: 'p1_tendrils', cardName: 'Tendrils of Agony', zone: 'hand' },
        { id: 'p1_dark', cardName: 'Dark Ritual', zone: 'library' },
        { id: 'p1_lib_1', cardName: 'Swamp', zone: 'library' },
        { id: 'p1_lib_2', cardName: 'Swamp', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_petal' },
      pass(), // Birgi +R
      pass(), // Petal enters
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), // Birgi +R
      pass(), // Crash Through draws Dark Ritual!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dark' },
      pass(), // Birgi +R
      pass(), // Dark Ritual +BBB
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_pyretic' },
      pass(), // Birgi +R
      pass(), // Pyretic Ritual +RRR
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tendrils', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Birgi +R
      pass(), // Storm copy #4 (10 -> 8)
      pass(), // Storm copy #3 (8 -> 6)
      pass(), // Storm copy #2 (6 -> 4)
      pass(), // Storm copy #1 (4 -> 2)
      pass(), // Original Tendrils (2 -> 0 LETHAL!)
    ],
    maxStepsHint: 5,
  },

  {
    id: 'medium-30',
    title: 'Titania’s Reversal',
    difficulty: 'medium',
    theme: 'Priest of Titania + Elvish Archdruid + Dramatic Reversal Pod Drain',
    summary: 'Both opponents sit at 23 life behind Avacyn and Gargaroth—remember that Priest of Titania counts OPPONENTS’ Elves too!',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Float ALL mana from Priest of Titania (6 {G} counting opponents’ Elves!), Elvish Archdruid (4 {G}), Llanowar Elves, and Elvish Mystic BEFORE casting Dramatic Reversal, then tap them all again for Exsanguinate X = 23!',
    explanation:
      'Priest of Titania counts all 6 Elves across the whole table (4 yours + 2 opponents’ = 6 {G}!). Tap Priest (6), Archdruid (4), Llanowar (1), and Mystic (1) = 12 {G}, cast Dramatic Reversal ({1}{U} using {G} + Island, leaving 11 {G}), tap all four Elves AGAIN (+12 {G} = 23 {G}!), and cast Exsanguinate with your 2 Swamps for exact X = 23 lethal to both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Swamp', 2, 'p1_swp'),
        { id: 'p1_priest', cardName: 'Priest of Titania', zone: 'battlefield' },
        { id: 'p1_archdruid', cardName: 'Elvish Archdruid', zone: 'battlefield' },
        { id: 'p1_llanowar', cardName: 'Llanowar Elves', zone: 'battlefield' },
        { id: 'p1_mystic', cardName: 'Elvish Mystic', zone: 'battlefield' },
        { id: 'p1_reversal', cardName: 'Dramatic Reversal', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 23,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_elf', cardName: 'Llanowar Elves', zone: 'battlefield' },
        ],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 23,
        cards: [
          { id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
          { id: 'p3_elf', cardName: 'Elvish Mystic', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_priest', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_archdruid', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_llanowar', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mystic', color: 'G' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reversal' },
      pass(), // All 4 Elves untap! (11 G floating)
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_priest', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_archdruid', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_llanowar', color: 'G' },
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_mystic', color: 'G' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 23 },
      pass(), // Exsanguinate X = 23 -> BOTH OPPS ELIMINATED!
    ],
    maxStepsHint: 4,
  },

  // =========================================================================
  // THEME 9: SPELLSLINGER, COPY & STACK MASTERY (medium-31 to medium-33)
  // =========================================================================
  {
    id: 'medium-31',
    title: 'Blood & Parun',
    difficulty: 'medium',
    theme: 'Offensive Sign in Blood + Sheoldred + Niv-Mizzet, Parun',
    summary: 'Targeting yourself with Sign in Blood only yields 7 total Niv-Mizzet pings—remember Sign in Blood says TARGET PLAYER!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Point Sign in Blood at your OPPONENT! They lose 2 life AND draw 2 cards into Sheoldred (4 more life loss), plus Niv-Mizzet pings from every cast and cantrip!',
    explanation:
      'Cast Sign in Blood targeting your opponent: Niv-Mizzet draws on cast (1 ping -> 10), then Sign in Blood makes them lose 2 (8) and draw 2 cards triggering Sheoldred twice (4 more -> 4). Follow up with Slip Through Space (cast draw + spell draw = 2 -> 2) and Crash Through (cast draw + spell draw = 2 -> 0 exact lethal)!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 2, 'p1_swp'),
        ...lands('Island', 1, 'p1_isl'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_niv', cardName: 'Niv-Mizzet, Parun', zone: 'battlefield', isCommander: true },
        { id: 'p1_sheoldred', cardName: 'Sheoldred, the Apocalypse', zone: 'battlefield' },
        { id: 'p1_sign', cardName: 'Sign in Blood', zone: 'hand' },
        { id: 'p1_slip', cardName: 'Slip Through Space', zone: 'hand' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_sign', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Niv cast draw -> draw trigger + Sheoldred gain
      pass(), pass(), // Niv ping (11 -> 10) + Sheoldred gain
      pass(), // Sign resolves: opp loses 2 (10 -> 8) & draws 2 -> 2x Sheoldred triggers!
      pass(), // Sheoldred #1 (8 -> 6)
      pass(), // Sheoldred #2 (6 -> 4)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p1_niv' }] },
      pass(), pass(), pass(), // Niv cast draw -> ping (4 -> 3)
      pass(), pass(), pass(), // Slip draw -> ping (3 -> 2)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), pass(), pass(), // Niv cast draw -> ping (2 -> 1)
      pass(), pass(), pass(), // Crash draw -> ping (1 -> 0 LETHAL!)
    ],
    maxStepsHint: 3,
  },

  {
    id: 'medium-32',
    title: 'Solphim’s Tempo Tap',
    difficulty: 'medium',
    theme: 'Thermo-Alchemist Tap Discipline + Guttersnipe + Solphim Doubler',
    summary: 'Two opponents sit at 18 and 14 life behind Avacyn—squeeze three Solphim-doubled taps out of Thermo-Alchemist between your spells!',
    objective: 'Eliminate both opponents this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Solphim doubles ALL noncombat damage! Tap Thermo-Alchemist BEFORE each instant/sorcery (Tap 2 -> Crash Through + Guttersnipe 4 -> Tap 2 -> Shock 4 at Boss + Guttersnipe 4 -> Tap 2) for exact 18 and 14!',
    explanation:
      'With Solphim doubling all noncombat damage, Thermo-Alchemist pings for 2 each and Guttersnipe deals 4 each. Tap Alchemist first (Boss 16, Ally 12), cast Crash Through (Guttersnipe: Boss 12, Ally 8; Alchemist untaps), tap Alchemist second (Boss 10, Ally 6), cast Shock at Boss (Guttersnipe + Shock: Boss 2, Ally 2; Alchemist untaps), and tap Alchemist a third time for exact lethal on both opponents!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_alch', cardName: 'Thermo-Alchemist', zone: 'battlefield' },
        { id: 'p1_gutter', cardName: 'Guttersnipe', zone: 'battlefield' },
        { id: 'p1_solphim', cardName: 'Solphim, Mayhem Dominus', zone: 'battlefield' },
        { id: 'p1_crash', cardName: 'Crash Through', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 18,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Table Ally',
        life: 14,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_alch', effectId: 'ext_act:1' },
      pass(), // Tap #1 (Boss 16, Ally 12)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_crash' },
      pass(), // Guttersnipe / Untap
      pass(), // Guttersnipe / Untap (Boss 12, Ally 8)
      pass(), // Crash Through resolves
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_alch', effectId: 'ext_act:1' },
      pass(), // Tap #2 (Boss 10, Ally 6)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // Guttersnipe / Untap
      pass(), // Guttersnipe / Untap (Boss 6, Ally 2)
      pass(), // Shock hits Boss for 4 (Boss 2, Ally 2)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_alch', effectId: 'ext_act:1' },
      pass(), // Tap #3 (Boss 0, Ally 0 — BOTH DEAD!)
    ],
    maxStepsHint: 5,
  },

  {
    id: 'medium-33',
    title: 'Double Ignition on the Stack',
    difficulty: 'medium',
    theme: 'Hold Priority + Dualcaster Mage Copying Chandra’s Ignition',
    summary: 'All three opponents sit at 26 life behind titanic blockers—pump Gigantosaurus, then hold priority to copy Chandra’s Ignition on the stack!',
    objective: 'Eliminate all three opponents this turn.',
    turnNumber: 8,
    initialStep: 'precombat_main',
    hint: 'Cast Giant Growth on Gigantosaurus (13/13), cast Chandra’s Ignition on Gigantosaurus, and DO NOT PASS—flash in Dualcaster Mage immediately to copy Ignition for 13 + 13 = 26 to every opponent!',
    explanation:
      'Cast Giant Growth ({G}) targeting Gigantosaurus (10/10 -> 13/13). Cast Chandra’s Ignition ({3}{R}{R}) targeting Gigantosaurus and hold priority! Flash in Dualcaster Mage ({1}{R}{R}) while Ignition is still on the stack to copy it. The copy deals 13 to all three opponents (26 -> 13) and the original deals 13 more (13 -> 0) for 78 total table-wiping damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 6, 'p1_mtn'),
        ...lands('Forest', 1, 'p1_for'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
        { id: 'p1_dualcaster', cardName: 'Dualcaster Mage', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 26,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
      {
        id: P3,
        name: 'Green Mage',
        life: 26,
        cards: [{ id: 'p3_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
      {
        id: P4,
        name: 'Artifact Lord',
        life: 26,
        cards: [{ id: 'p4_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // Gigantosaurus 13/13!
      { type: 'TAP_FOR_MANA', playerId: P1, instanceId: 'p1_sol', color: 'C' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      // HOLD PRIORITY — flash in Dualcaster Mage while Chandra's Ignition is still on the stack!
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_dualcaster' },
      pass(), // Dualcaster Mage resolves -> ETB copy trigger on stack
      pass(), // ETB copy trigger resolves -> copy of Chandra's Ignition placed on stack
      pass(), // Copy of Chandra's Ignition resolves -> 13 damage to all 3 opps (26 -> 13)!
      pass(), // Original Chandra's Ignition resolves -> 13 damage to all 3 opps (13 -> 0 LETHAL!)
      pass(), // State-based actions complete -> all 3 opponents eliminated!
    ],
    maxStepsHint: 3,
  },
];
