import type { GameAction, ManaColor, PuzzleCardPlacement, PuzzleDefinition } from '@/types';

const P1 = 'p1';
const P2 = 'p2';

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
 * 34 handcrafted, engine-verified Easy "Win This Turn" Commander puzzles (Phase 1 of 100).
 * Every puzzle tests a distinct Commander tactical concept in 1–3 crisp decisions.
 */
export const EASY_PUZZLES: PuzzleDefinition[] = [
  // =========================================================================
  // CATEGORY A: CLEARING THE BLOCKER & COMBAT MATH (easy-01 to easy-06)
  // =========================================================================
  {
    id: 'easy-01',
    title: 'Clear the Skies',
    difficulty: 'easy',
    theme: 'Removal & Flying Lethal',
    summary: 'Your opponent clings to 5 life behind a flying deathtouch blocker.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Vampire Nighthawk can block Lyra Dawnbringer in the air. Clear it before combat.',
    explanation:
      'Cast Lightning Bolt targeting Vampire Nighthawk (3 toughness) so the skies are clear, then attack with Lyra Dawnbringer for exact 5 lethal damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [{ id: 'p2_nighthawk', cardName: 'Vampire Nighthawk', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_nighthawk' }] },
      pass(), // resolve Bolt
      pass(), // precombat_main -> beginning_of_combat
      pass(), // beginning_of_combat -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_lyra', defendingPlayerId: P2 }] },
      pass(), // declare_attackers -> declare_blockers (opp declares 0 blockers)
      pass(), // declare_blockers -> first_strike_damage -> Lyra deals 5 lethal!
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-02',
    title: 'Bounce the Reach Giant',
    difficulty: 'easy',
    theme: 'Tempo Bounce & Flying',
    summary: 'Elder Gargaroth has Reach and enough toughness to absorb Akroma completely.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Reach lets Elder Gargaroth block flyers, and its 6 toughness eats all 6 of Akroma’s trample damage. Bounce it first!',
    explanation:
      'Cast Unsummon targeting Elder Gargaroth to return it to its owner’s hand, leaving the opponent completely open for Akroma, Angel of Wrath’s exact 6 damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Island', 1, 'p1_isl'),
        { id: 'p1_akroma', cardName: 'Akroma, Angel of Wrath', zone: 'battlefield' },
        { id: 'p1_unsummon', cardName: 'Unsummon', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 6,
        cards: [{ id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_unsummon', targets: [{ type: 'card', instanceId: 'p2_gargaroth' }] },
      pass(), // resolve Unsummon
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_akroma', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage -> Akroma deals 6 lethal!
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-03',
    title: 'Zero-Power Plowshares',
    difficulty: 'easy',
    theme: 'Trample Math & Swords to Plowshares',
    summary: 'Two blockers stand in front of Elder Gargaroth—picking the wrong Swords target saves your opponent.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Swords to Plowshares gives the opponent life equal to the exiled creature’s power. Which blocker has 0 power AND absorbs the most trample damage?',
    explanation:
      'Exile Wall of Omens (0/4) with Swords to Plowshares so your opponent gains 0 life. Then attack with Elder Gargaroth (6/6 Trample): even if Savannah Lions (2/1) chump-blocks, 5 trample damage spills over for exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Plains', 1, 'p1_pln'),
        { id: 'p1_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        { id: 'p1_stp', cardName: 'Swords to Plowshares', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_stp', targets: [{ type: 'card', instanceId: 'p2_wall' }] },
      pass(), // resolve Swords
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_gargaroth', defendingPlayerId: P2 }] },
      pass(), // resolve Elder Gargaroth attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (5 trample lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-04',
    title: 'Exile Beats Indestructible',
    difficulty: 'easy',
    theme: 'Indestructible vs Exile Removal',
    summary: 'Avacyn, Angel of Hope guards the skies with Indestructible. Pick the removal spell that actually removes her.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Destroy effects like Murder do nothing against Indestructible. Exile removal ignores Indestructible completely.',
    explanation:
      'Cast Path to Exile targeting Avacyn, Angel of Hope instead of Murder. With Avacyn exiled, Steel Hellkite (5/5) and Savannah Lions (2/1) attack together for exact 7 damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Plains', 1, 'p1_pln'),
        ...lands('Swamp', 3, 'p1_swp'),
        { id: 'p1_hellkite', cardName: 'Steel Hellkite', zone: 'battlefield' },
        { id: 'p1_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        { id: 'p1_path', cardName: 'Path to Exile', zone: 'hand' },
        { id: 'p1_murder', cardName: 'Murder', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_path', targets: [{ type: 'card', instanceId: 'p2_avacyn' }] },
      pass(), // resolve Path
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_hellkite', defendingPlayerId: P2 },
          { attackerId: 'p1_lions', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (7 lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-05',
    title: 'Borrowed Muscle',
    difficulty: 'easy',
    theme: 'Threaten / Act of Treason Swing',
    summary: 'Your Watchwolf alone is hopelessly outmatched by your opponent’s 6/6 Elder Gargaroth.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Act of Treason both removes their only blocker AND adds 6 hasty power to your attack.',
    explanation:
      'Cast Act of Treason on Elder Gargaroth to steal it with haste, then attack with both Elder Gargaroth (6) and Watchwolf (3) for exact 9 lethal damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
        { id: 'p1_treason', cardName: 'Act of Treason', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [{ id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_treason', targets: [{ type: 'card', instanceId: 'p2_gargaroth' }] },
      pass(), // resolve Act of Treason
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p2_gargaroth', defendingPlayerId: P2 },
          { attackerId: 'p1_wolf', defendingPlayerId: P2 },
        ],
      },
      pass(), // resolve Elder Gargaroth attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (9 lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-06',
    title: 'Go for the Living',
    difficulty: 'easy',
    theme: 'Target Restrictions & Flying',
    summary: 'Wurmcoil Engine looks scary, but only one creature on the opponent’s board can actually stop Lyra Dawnbringer.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Go for the Throat only kills nonartifact creatures—and Wurmcoil Engine can’t block flyers anyway!',
    explanation:
      'Target Deadly Recluse (Reach) with Go for the Throat. Wurmcoil Engine cannot block a flying creature, letting Lyra Dawnbringer fly over for exact 5 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Swamp', 2, 'p1_swp'),
        { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield' },
        { id: 'p1_gfth', cardName: 'Go for the Throat', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [
          { id: 'p2_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' },
          { id: 'p2_recluse', cardName: 'Deadly Recluse', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gfth', targets: [{ type: 'card', instanceId: 'p2_recluse' }] },
      pass(), // resolve Go for the Throat
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_lyra', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (5 lethal!)
    ],
    maxStepsHint: 2,
  },

  // =========================================================================
  // CATEGORY B: EVASION, EQUIPMENT & COMBAT TRICKS (easy-07 to easy-12)
  // =========================================================================
  {
    id: 'easy-07',
    title: 'Secret Passage',
    difficulty: 'easy',
    theme: "Utility Land Evasion (Rogue's Passage)",
    summary: 'A swarm of Deathtouch insects waits to trade with your 10/10 Gigantosaurus.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: "Check your lands! Rogue's Passage has an activated ability that makes a creature unblockable.",
    explanation:
      "Activate Rogue's Passage ({4}, {T}) targeting Gigantosaurus so none of the Deathtouch blockers can touch it, then attack for exact 10 lethal.",
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Forest', 4, 'p1_for'),
        { id: 'p1_passage', cardName: "Rogue's Passage", zone: 'battlefield' },
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [
          { id: 'p2_queen', cardName: 'Hornet Queen', zone: 'battlefield' },
          creatureToken('p2_ins_1', 'Insect', 1, 1, ['G'], 'Token Creature — Insect', { keywords: ['Flying', 'Deathtouch'] }),
          creatureToken('p2_ins_2', 'Insect', 1, 1, ['G'], 'Token Creature — Insect', { keywords: ['Flying', 'Deathtouch'] }),
        ],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_passage',
        effectId: 'rogues_passage_unblockable',
        targets: [{ type: 'card', instanceId: 'p1_giga' }],
      },
      pass(), // resolve Rogue's Passage
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_giga', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (10 lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-08',
    title: 'Cloak and Dagger',
    difficulty: 'easy',
    theme: 'Equipment Evasion (Whispersilk Cloak)',
    summary: 'Avacyn and Wall of Omens lock down the battlefield, but your equipment sits ready to attach.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Equip Whispersilk Cloak onto Sun Titan during your main phase to make it unblockable.',
    explanation:
      'Activate Whispersilk Cloak’s Equip {2} ability targeting Sun Titan. Equipped with Shroud and Unblockable, Sun Titan marches right past Avacyn for exact 6 lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 15,
      cards: [
        ...lands('Plains', 2, 'p1_pln'),
        { id: 'p1_titan', cardName: 'Sun Titan', zone: 'battlefield' },
        { id: 'p1_cloak', cardName: 'Whispersilk Cloak', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 6,
        cards: [
          { id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_cloak',
        effectId: 'whispersilk_cloak_equip',
        targets: [{ type: 'card', instanceId: 'p1_titan' }],
      },
      pass(), // resolve Equip
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_titan', defendingPlayerId: P2 }] },
      pass(), // resolve Sun Titan attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (6 lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-09',
    title: 'Spear of Piercing',
    difficulty: 'easy',
    theme: 'Granting Trample (Shadowspear)',
    summary: 'A humble 0/4 Wall of Blossoms chump-blocks your 10/10 vanilla Gigantosaurus all day unless you punch through.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Shadowspear grants +1/+1 AND Trample. Check the trample math once Gigantosaurus becomes an 11/11!',
    explanation:
      'Equip Shadowspear ({2}) onto Gigantosaurus to make it an 11/11 with Trample. Even when Wall of Blossoms (0/4) blocks, 11 - 4 = 7 trample damage hits for exact lethal.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Forest', 2, 'p1_for'),
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_spear', cardName: 'Shadowspear', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [{ id: 'p2_wall', cardName: 'Wall of Blossoms', zone: 'battlefield' }],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_spear',
        effectId: 't5_shadowspear_equip',
        targets: [{ type: 'card', instanceId: 'p1_giga' }],
      },
      pass(), // resolve Equip
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_giga', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (11 - 4 = 7 trample lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-10',
    title: 'Slip Past the Giant',
    difficulty: 'easy',
    theme: 'Unblockable Spell (Slip Through Space)',
    summary: 'Elder Gargaroth trades cleanly with Sun Titan in combat—don’t let it block.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Slip Through Space makes target creature unblockable this turn for just {U}.',
    explanation:
      'Cast Slip Through Space targeting Sun Titan during your main phase, then swing unblocked for exact 6 lethal damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Island', 1, 'p1_isl'),
        { id: 'p1_titan', cardName: 'Sun Titan', zone: 'battlefield' },
        { id: 'p1_slip', cardName: 'Slip Through Space', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 6,
        cards: [{ id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_slip', targets: [{ type: 'card', instanceId: 'p1_titan' }] },
      pass(), // resolve Slip Through Space
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_titan', defendingPlayerId: P2 }] },
      pass(), // resolve Sun Titan attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (6 lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-11',
    title: 'Hasty Boots',
    difficulty: 'easy',
    theme: 'Summoning Sickness & Haste Equipment',
    summary: 'Carnage Tyrant just entered the battlefield this turn and has summoning sickness.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'A summoning-sick creature cannot attack unless you give it Haste. Swiftfoot Boots costs just {1} to equip.',
    explanation:
      'Equip Swiftfoot Boots ({1}) onto Carnage Tyrant to grant Hexproof and Haste, allowing it to immediately attack for exact 7 lethal damage.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Forest', 1, 'p1_for'),
        { id: 'p1_tyrant', cardName: 'Carnage Tyrant', zone: 'battlefield', summoningSick: true },
        { id: 'p1_boots', cardName: 'Swiftfoot Boots', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_boots',
        effectId: 'swiftfoot_boots_equip',
        targets: [{ type: 'card', instanceId: 'p1_tyrant' }],
      },
      pass(), // resolve Equip
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_tyrant', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (7 lethal!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-12',
    title: 'Overrun the Wall',
    difficulty: 'easy',
    theme: 'Go-Wide Team Pump & Trample',
    summary: 'Your four small creatures look harmless against Watchwolf and Wall of Omens—until they stampede.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Overrun gives all four creatures +3/+3 and Trample, bringing your total power to 18 against only 7 total blocker toughness!',
    explanation:
      'Cast Overrun (+3/+3 and Trample to your whole team) and attack with all four creatures (4/4, 4/4, 5/4, 5/5 = 18 power). Watchwolf (3 toughness) and Wall of Omens (4 toughness) can absorb at most 7 damage, letting 11 trample through for exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Forest', 5, 'p1_for'),
        { id: 'p1_elf1', cardName: 'Llanowar Elves', zone: 'battlefield' },
        { id: 'p1_elf2', cardName: 'Elvish Mystic', zone: 'battlefield' },
        { id: 'p1_lions', cardName: 'Savannah Lions', zone: 'battlefield' },
        { id: 'p1_bears', cardName: 'Grizzly Bears', zone: 'battlefield' },
        { id: 'p1_overrun', cardName: 'Overrun', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 11,
        cards: [
          { id: 'p2_wolf', cardName: 'Watchwolf', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_overrun' },
      pass(), // resolve Overrun
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      {
        type: 'DECLARE_ATTACKERS',
        playerId: P1,
        attackers: [
          { attackerId: 'p1_elf1', defendingPlayerId: P2 },
          { attackerId: 'p1_elf2', defendingPlayerId: P2 },
          { attackerId: 'p1_lions', defendingPlayerId: P2 },
          { attackerId: 'p1_bears', defendingPlayerId: P2 },
        ],
      },
      pass(), // -> declare_blockers (opp blocks optimally)
      pass(), // -> combat_damage (11 trample lethal!)
    ],
    maxStepsHint: 2,
  },

  // =========================================================================
  // CATEGORY C: COMMANDER DAMAGE 21 & COMBAT TRICKS (easy-13 to easy-17)
  // =========================================================================
  {
    id: 'easy-13',
    title: 'Ferocious 21',
    difficulty: 'easy',
    theme: 'Commander Damage (21) + Double Strike & Trample',
    summary: 'Your opponent sits comfortably at 40 life—but has already taken 15 commander damage from Thrun, the Last Troll.',
    objective: 'Win via 21 Commander Damage this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Thrun has 4 power, unlocking Temur Battle Rage’s Ferocious bonus: BOTH Double Strike AND Trample!',
    explanation:
      'Cast Temur Battle Rage on your commander Thrun, the Last Troll (4/4). In First Strike combat damage, Thrun deals 2 lethal damage to Grizzly Bears and tramples 2 commander damage through (17 total). In regular combat damage, Thrun tramples all 4 through for exact 21 Commander Damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 18,
      cards: [
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_thrun', cardName: 'Thrun, the Last Troll', zone: 'battlefield', isCommander: true },
        { id: 'p1_tbr', cardName: 'Temur Battle Rage', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        commanderDamageTaken: { p1_thrun: 15 },
        cards: [{ id: 'p2_bears', cardName: 'Grizzly Bears', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_tbr', targets: [{ type: 'card', instanceId: 'p1_thrun' }] },
      pass(), // resolve Temur Battle Rage
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_thrun', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (kills Bears, 2 trample -> 17 cmd dmg)
      pass(), // -> combat_damage (4 trample -> 21 cmd dmg LETHAL!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-14',
    title: 'Giant Push to 21',
    difficulty: 'easy',
    theme: 'Pump Spell for Exact 21 Commander Damage',
    summary: 'Your opponent is at 40 life, yet 14 commander damage from Thrun puts them right on the edge.',
    objective: 'Win via 21 Commander Damage this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Thrun deals 4 commander damage on its own (18 total). One green mana is enough to pump it to 7!',
    explanation:
      'Cast Giant Growth ({G}) targeting Thrun, the Last Troll to make it 7/7, then attack for 7 commander damage (14 + 7 = 21 exact lethal despite 40 life).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Forest', 1, 'p1_for'),
        { id: 'p1_thrun', cardName: 'Thrun, the Last Troll', zone: 'battlefield', isCommander: true },
        { id: 'p1_gg', cardName: 'Giant Growth', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        commanderDamageTaken: { p1_thrun: 14 },
        cards: [],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gg', targets: [{ type: 'card', instanceId: 'p1_thrun' }] },
      pass(), // resolve Giant Growth
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_thrun', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (21 cmd dmg!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-15',
    title: 'Twin Assault from Command',
    difficulty: 'easy',
    theme: 'Command Zone Haste & Extra Combat (Aurelia)',
    summary: 'Your commander Aurelia, the Warleader waits in the Command Zone while your opponent sits at 15 commander damage.',
    objective: 'Win via 21 Commander Damage this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Aurelia has Haste AND creates an extra combat phase the first time she attacks each turn—3 damage twice equals 6!',
    explanation:
      'Cast Aurelia, the Warleader from your Command Zone. Attack in Combat 1 (3 commander damage -> 18 total, triggering an untap and extra combat phase), then attack again in Combat 2 for exact 21 Commander Damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 15,
      cards: [
        ...lands('Plains', 3, 'p1_pln'),
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_aurelia', cardName: 'Aurelia, the Warleader', zone: 'command', isCommander: true },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        commanderDamageTaken: { p1_aurelia: 15 },
        cards: [],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_aurelia', fromZone: 'command' },
      pass(), // resolve Aurelia
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: P2 }] },
      pass(), // resolve Aurelia's extra-combat attack trigger
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (15 + 3 = 18)
      pass(), // -> end_of_combat
      pass(), // -> extra beginning_of_combat!
      pass(), // -> extra declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_aurelia', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (18 + 3 = 21 LETHAL!)
    ],
    maxStepsHint: 3,
  },

  {
    id: 'easy-16',
    title: 'Blackblade Voltron',
    difficulty: 'easy',
    theme: 'Land-Scaling Equipment (Blackblade Reforged)',
    summary: 'Your commander Thrun needs 11 damage to reach 21 commander damage—and you have 7 lands in play.',
    objective: 'Win via 21 Commander Damage this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Blackblade Reforged equips to a Legendary creature for {3} and grants +1/+1 for each land you control (+7/+7)!',
    explanation:
      'Equip Blackblade Reforged ({3}) onto Thrun, the Last Troll. With 7 Forests in play, Thrun grows from 4/4 to 11/11 and deals 11 commander damage (10 + 11 = 21 exact lethal).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 16,
      cards: [
        ...lands('Forest', 7, 'p1_for'),
        { id: 'p1_thrun', cardName: 'Thrun, the Last Troll', zone: 'battlefield', isCommander: true },
        { id: 'p1_blackblade', cardName: 'Blackblade Reforged', zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        commanderDamageTaken: { p1_thrun: 10 },
        cards: [],
      },
    ],
    solution: [
      {
        type: 'ACTIVATE_ABILITY',
        playerId: P1,
        instanceId: 'p1_blackblade',
        effectId: 't5_blackblade_equip',
        targets: [{ type: 'card', instanceId: 'p1_thrun' }],
      },
      pass(), // resolve Equip
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_thrun', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage (10 + 11 = 21 cmd dmg!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-17',
    title: 'The Right Boros Mode',
    difficulty: 'easy',
    theme: 'Modal Spell Math (Boros Charm)',
    summary: 'Your opponent is at 10 life with no flyers. Boros Charm’s 4-damage burn mode leaves them alive at 1!',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: '4 burn + 5 combat = 9 (1 short!). Look at Boros Charm’s third mode: Double Strike turns 5 power into 10!',
    explanation:
      'Cast Boros Charm choosing mode 3 (target creature gains double strike until end of turn) on Lyra Dawnbringer (5/5 Flying). Attacking deals 5 first-strike damage and 5 regular combat damage for exact 10 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Plains', 1, 'p1_pln'),
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_lyra', cardName: 'Lyra Dawnbringer', zone: 'battlefield' },
        { id: 'p1_charm', cardName: 'Boros Charm', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [],
      },
    ],
    solution: [
      {
        type: 'CAST_SPELL',
        playerId: P1,
        instanceId: 'p1_charm',
        chosenModes: [2],
        targets: [{ type: 'card', instanceId: 'p1_lyra' }],
      },
      pass(), // resolve Boros Charm (mode 2: Double Strike)
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_lyra', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> first_strike_damage (10 -> 5)
      pass(), // -> combat_damage (5 -> 0 LETHAL!)
    ],
    maxStepsHint: 2,
  },

  // =========================================================================
  // CATEGORY D: DIRECT BURN, X-SPELLS, DRAIN & MULTIPLIERS (easy-18 to easy-23)
  // =========================================================================
  {
    id: 'easy-18',
    title: 'X Marks the Drain',
    difficulty: 'easy',
    theme: 'Big-Mana X-Spell (Exsanguinate)',
    summary: 'Avacyn makes combat impossible—drain your opponent directly using every drop of mana you have.',
    objective: 'Win the game this turn.',
    turnNumber: 7,
    initialStep: 'precombat_main',
    hint: 'Count your total mana including Sol Ring ({C}{C}): 9 total mana pays {X}{B}{B} with X = 7!',
    explanation:
      'Tap your 7 Swamps and Sol Ring (9 mana total) to cast Exsanguinate with X = 7, draining your opponent for exact 7 lethal life right past Avacyn.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 8,
      cards: [
        ...lands('Swamp', 7, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 7 },
      pass(), // resolve Exsanguinate X=7 -> lethal!
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-19',
    title: 'Devotion to Darkness',
    difficulty: 'easy',
    theme: 'Devotion ETB Drain (Gray Merchant)',
    summary: 'Your small black creatures cannot attack through Wurmcoil Engine, but their black mana symbols tell another story.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Gray Merchant of Asphodel counts its own {B}{B} devotion too! Count every {B} symbol on your permanents.',
    explanation:
      'Cast Gray Merchant of Asphodel ({3}{B}{B}). Including Gary’s own {B}{B}, your devotion to black is 2 (Vampire Nighthawk) + 2 (Nighthawk Scavenger) + 1 (Mirkwood Bats) + 1 (Blood Artist) + 2 (Gary) = 8 exact lethal drain!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Swamp', 5, 'p1_swp'),
        { id: 'p1_vn', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_ns', cardName: 'Nighthawk Scavenger', zone: 'battlefield' },
        { id: 'p1_bats', cardName: 'Mirkwood Bats', zone: 'battlefield' },
        { id: 'p1_ba', cardName: 'Blood Artist', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 8,
        cards: [{ id: 'p2_wurmcoil', cardName: 'Wurmcoil Engine', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gary' },
      pass(), // resolve Gary spell -> ETB trigger goes on stack
      pass(), // resolve Gary ETB drain 8 -> lethal!
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-20',
    title: 'Torment Calculation',
    difficulty: 'easy',
    theme: 'X-Spell Tax Math (Torment of Hailfire)',
    summary: 'Your opponent sits at 9 life with an empty hand and one nonland permanent. Make sure X is big enough!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'They can sacrifice Wall of Omens to absorb one Torment iteration! You need X = 4 (3 life + 3 life + sacrifice Wall + 3 life = lethal).',
    explanation:
      'With 4 Swamps and Sol Ring (6 mana total), cast Torment of Hailfire with X = 4. Even after sacrificing Wall of Omens to soak one iteration, the remaining three iterations drain 9 life for exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 9,
      cards: [
        ...lands('Swamp', 4, 'p1_swp'),
        { id: 'p1_sol', cardName: 'Sol Ring', zone: 'battlefield' },
        { id: 'p1_torment', cardName: 'Torment of Hailfire', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [{ id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_torment', xValue: 4 },
      pass(), // resolve Torment of Hailfire X=4 -> lethal!
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-21',
    title: 'Ignition Point',
    difficulty: 'easy',
    theme: 'Power-Based Sweeper Burn (Chandra’s Ignition)',
    summary: 'Wall of Omens and Elder Gargaroth wall off your massive 10/10 Gigantosaurus in combat.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Chandra’s Ignition turns your biggest creature’s power into direct damage to every opponent and every other creature!',
    explanation:
      'Cast Chandra’s Ignition targeting Gigantosaurus (10/10) to deal 10 direct damage to your opponent for exact lethal without ever entering combat.',
    player: {
      id: P1,
      name: 'Challenger',
      life: 14,
      cards: [
        ...lands('Mountain', 5, 'p1_mtn'),
        { id: 'p1_giga', cardName: 'Gigantosaurus', zone: 'battlefield' },
        { id: 'p1_ignition', cardName: "Chandra's Ignition", zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 10,
        cards: [
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
          { id: 'p2_gargaroth', cardName: 'Elder Gargaroth', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ignition', targets: [{ type: 'card', instanceId: 'p1_giga' }] },
      pass(), // resolve Chandra's Ignition -> 10 lethal!
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-22',
    title: 'Emancipated Bolt',
    difficulty: 'easy',
    theme: 'Damage Tripler (Fiery Emancipation)',
    summary: 'Your opponent feels safe at 9 life behind Avacyn, forgetting what Fiery Emancipation does to a single Lightning Bolt.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Fiery Emancipation triples ALL damage dealt by sources you control—including burn spells to the face!',
    explanation:
      'Cast Lightning Bolt targeting your opponent directly. Fiery Emancipation triples 3 damage into exact 9 lethal damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 7,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_emanc', cardName: 'Fiery Emancipation', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // resolve Bolt (3 * 3 = 9 lethal!)
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-23',
    title: 'Torbran’s Red Math',
    difficulty: 'easy',
    theme: 'Additive Red Burn (Torbran, Thane of Red Fell)',
    summary: 'Normally Bolt + Shock is only 5 damage—but with Torbran on the battlefield, every red spell hits much harder.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Torbran adds +2 damage to EACH separate red source! Lightning Bolt deals 5 and Shock deals 4.',
    explanation:
      'Point both Lightning Bolt (3 + 2 = 5) and Shock (2 + 2 = 4) directly at your opponent for exact 9 lethal damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 6,
      cards: [
        ...lands('Mountain', 2, 'p1_mtn'),
        { id: 'p1_torbran', cardName: 'Torbran, Thane of Red Fell', zone: 'battlefield', isCommander: true },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
        { id: 'p1_shock', cardName: 'Shock', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 9,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // resolve Bolt -> 5 dmg (9 -> 4)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_shock', targets: [{ type: 'player', playerId: P2 }] },
      pass(), // resolve Shock -> 4 dmg (4 -> 0 LETHAL!)
    ],
    maxStepsHint: 2,
  },

  // =========================================================================
  // CATEGORY E: ARISTOCRATS, SACRIFICE & TOKEN BURN (easy-24 to easy-28)
  // =========================================================================
  {
    id: 'easy-24',
    title: 'Altar of Blood',
    difficulty: 'easy',
    theme: 'Aristocrats Sacrifice Drain (Blood Artist + Ashnod’s Altar)',
    summary: 'Your four fresh Goblin tokens have summoning sickness and cannot attack—turn them into life drain instead.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: "Activate Ashnod's Altar four times to sacrifice all four summoning-sick Goblin tokens while Blood Artist is on the battlefield.",
    explanation:
      "Sacrifice all four Goblin tokens to Ashnod's Altar. Each death triggers Blood Artist to drain 1 life from your opponent, dealing exact 4 lethal life loss without attacking!",
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        creatureToken('p1_gob_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        creatureToken('p1_gob_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        creatureToken('p1_gob_4', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin', { summoningSick: true }),
        { id: 'p1_ba', cardName: 'Blood Artist', zone: 'battlefield' },
        { id: 'p1_altar', cardName: "Ashnod's Altar", zone: 'battlefield' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 4,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // resolve Altar #1 -> Blood Artist trigger on stack
      pass(), // resolve Blood Artist #1 (4 -> 3)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // resolve Altar #2
      pass(), // resolve Blood Artist #2 (3 -> 2)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // resolve Altar #3
      pass(), // resolve Blood Artist #3 (2 -> 1)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_altar', effectId: 'ashnods_altar_sac_mana' },
      pass(), // resolve Altar #4
      pass(), // resolve Blood Artist #4 (1 -> 0 LETHAL!)
    ],
    maxStepsHint: 4,
  },

  {
    id: 'easy-25',
    title: 'Impact of the Horde',
    difficulty: 'easy',
    theme: 'ETB Token Burn (Impact Tremors)',
    summary: 'Avacyn stands ready to block, but Impact Tremors turns every incoming Goblin into direct damage.',
    objective: 'Win the game this turn.',
    turnNumber: 4,
    initialStep: 'precombat_main',
    hint: 'Hordeling Outburst creates three Goblin tokens simultaneously—triggering Impact Tremors three times!',
    explanation:
      'Cast Hordeling Outburst ({1}{R}{R}) to create three 1/1 Goblin tokens. Each token entering triggers Impact Tremors for 1 damage, dealing exact 3 lethal damage!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Mountain', 3, 'p1_mtn'),
        { id: 'p1_tremors', cardName: 'Impact Tremors', zone: 'battlefield' },
        { id: 'p1_outburst', cardName: 'Hordeling Outburst', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 3,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_outburst' },
      pass(), // resolve Hordeling Outburst -> 3 Impact Tremors triggers
      pass(), // trigger #1 (3 -> 2)
      pass(), // trigger #2 (2 -> 1)
      pass(), // trigger #3 (1 -> 0 LETHAL!)
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-26',
    title: 'Krenko’s Explosive Mob',
    difficulty: 'easy',
    theme: 'Exponential Tokens + Purphoros Burn',
    summary: 'Krenko, Mob Boss is untapped alongside three Goblin tokens—and Purphoros, God of the Forge watches closely.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Krenko counts himself too! Four Goblins means tapping Krenko makes 4 new Goblins × 2 Purphoros damage = 8!',
    explanation:
      'Activate Krenko, Mob Boss ({T}) to create four 1/1 Goblin tokens (counting Krenko plus your three tokens). Each of the four triggers Purphoros, God of the Forge for 2 damage = exact 8 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        { id: 'p1_purphoros', cardName: 'Purphoros, God of the Forge', zone: 'battlefield' },
        { id: 'p1_krenko', cardName: 'Krenko, Mob Boss', zone: 'battlefield', isCommander: true },
        creatureToken('p1_gob_1', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_gob_2', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
        creatureToken('p1_gob_3', 'Goblin', 1, 1, ['R'], 'Token Creature — Goblin'),
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 8,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_krenko', effectId: 'krenko_mob_boss_goblins' },
      pass(), // resolve Krenko -> 4 Goblins enter -> 4 Purphoros triggers
      pass(), // trigger #1 (8 -> 6)
      pass(), // trigger #2 (6 -> 4)
      pass(), // trigger #3 (4 -> 2)
      pass(), // trigger #4 (2 -> 0 LETHAL!)
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-27',
    title: 'Double Harvest Burn',
    difficulty: 'easy',
    theme: 'Token Doubling (Second Harvest + Impact Tremors)',
    summary: 'Your four Soldier tokens are locked behind Avacyn, but Second Harvest copies every token you control.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Casting Second Harvest creates four fresh Soldier token copies, firing Impact Tremors four times!',
    explanation:
      'Cast Second Harvest ({2}{G}{G}) to double your four Soldier tokens. The four newly created tokens each trigger Impact Tremors for 1 damage = exact 4 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Forest', 4, 'p1_for'),
        { id: 'p1_tremors', cardName: 'Impact Tremors', zone: 'battlefield' },
        creatureToken('p1_sol_1', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
        creatureToken('p1_sol_2', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
        creatureToken('p1_sol_3', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
        creatureToken('p1_sol_4', 'Soldier', 1, 1, ['W'], 'Token Creature — Soldier'),
        { id: 'p1_harvest', cardName: 'Second Harvest', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 4,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_harvest' },
      pass(), // resolve Second Harvest -> 4 Impact Tremors triggers
      pass(), // #1 (4 -> 3)
      pass(), // #2 (3 -> 2)
      pass(), // #3 (2 -> 1)
      pass(), // #4 (1 -> 0 LETHAL!)
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-28',
    title: 'Slay Your Own Dragon',
    difficulty: 'easy',
    theme: 'Self-Removal Death Trigger (Kokusho, the Evening Star)',
    summary: 'Kokusho just entered with summoning sickness and cannot attack this turn—think creatively about who Go for the Throat can target!',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Go for the Throat can target YOUR OWN creature! What happens when Kokusho, the Evening Star dies?',
    explanation:
      'Cast Go for the Throat targeting your own summoning-sick Kokusho, the Evening Star. When Kokusho dies, its death trigger makes each opponent lose exact 5 lethal life right past Avacyn!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        ...lands('Swamp', 2, 'p1_swp'),
        { id: 'p1_kokusho', cardName: 'Kokusho, the Evening Star', zone: 'battlefield', summoningSick: true },
        { id: 'p1_gfth', cardName: 'Go for the Throat', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_gfth', targets: [{ type: 'card', instanceId: 'p1_kokusho' }] },
      pass(), // resolve Go for the Throat -> Kokusho dies -> dies trigger on stack
      pass(), // resolve Kokusho trigger -> opp loses 5 LETHAL!
    ],
    maxStepsHint: 1,
  },

  // =========================================================================
  // CATEGORY F: POISON 10 LETHAL & PROLIFERATE (easy-29 to easy-31)
  // =========================================================================
  {
    id: 'easy-29',
    title: 'Final Drop of Phyresis',
    difficulty: 'easy',
    theme: 'Poison 10 Lethal + Cast-Trigger Proliferate',
    summary: 'Your opponent is at 40 life, yet already holds 8 poison counters. One noncreature spell seals the deal.',
    objective: 'Win via 10 Poison Counters this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Casting Prologue to Phyresis triggers Flux Channeler to Proliferate (8 → 9), then Prologue resolves to add the 10th poison counter!',
    explanation:
      'Cast Prologue to Phyresis ({1}{U}). Flux Channeler triggers on cast and proliferates your opponent from 8 to 9 poison counters; then Prologue resolves to give the 10th lethal poison counter!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        ...lands('Island', 2, 'p1_isl'),
        { id: 'p1_flux', cardName: 'Flux Channeler', zone: 'battlefield' },
        { id: 'p1_prologue', cardName: 'Prologue to Phyresis', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 8,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_prologue' },
      pass(), // resolve Flux Channeler proliferate trigger (8 -> 9 poison)
      pass(), // resolve Prologue to Phyresis (9 -> 10 poison LETHAL!)
    ],
    maxStepsHint: 1,
  },

  {
    id: 'easy-30',
    title: 'Landfall Contagion',
    difficulty: 'easy',
    theme: 'Double Landfall Proliferate (Evolution Sage + Evolving Wilds)',
    summary: 'Your opponent has 40 life and 8 poison counters, and you have zero spells in hand—only a single fetchland.',
    objective: 'Win via 10 Poison Counters this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Playing Evolving Wilds triggers Evolution Sage once (8 → 9). Sacrificing it to fetch a basic land triggers Landfall a second time (9 → 10)!',
    explanation:
      'Play Evolving Wilds from hand (Landfall #1 proliferates opponent to 9 poison), then activate Evolving Wilds to fetch a basic Forest from your library (Landfall #2 proliferates opponent to 10 lethal poison!).',
    player: {
      id: P1,
      name: 'Challenger',
      life: 12,
      cards: [
        { id: 'p1_sage', cardName: 'Evolution Sage', zone: 'battlefield' },
        { id: 'p1_wilds', cardName: 'Evolving Wilds', zone: 'hand' },
        { id: 'p1_lib_for1', cardName: 'Forest', zone: 'library' },
        { id: 'p1_lib_for2', cardName: 'Forest', zone: 'library' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 8,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_wilds' },
      pass(), // resolve Evolution Sage landfall #1 (8 -> 9 poison)
      { type: 'ACTIVATE_ABILITY', playerId: P1, instanceId: 'p1_wilds', effectId: 'evolving_wilds_fetch' },
      pass(), // resolve Evolving Wilds -> Forest enters -> Evolution Sage landfall #2 on stack
      pass(), // resolve Evolution Sage landfall #2 (9 -> 10 poison LETHAL!)
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-31',
    title: 'Venomous Wings',
    difficulty: 'easy',
    theme: 'Fynn Deathtouch Poison Finish',
    summary: 'Your opponent is at 40 life with 9 poison counters—one hit from a Deathtouch flyer with Fynn ends the game.',
    objective: 'Win via 10 Poison Counters this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Deadly Recluse has Reach and will block Baleful Strix. Burn the spider first, then connect with Baleful Strix to trigger Fynn!',
    explanation:
      'Cast Lightning Bolt on Deadly Recluse so Baleful Strix (Flying, Deathtouch) attacks unblocked. Connecting triggers Fynn, the Fangbearer to push your opponent to lethal 10 poison counters!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 11,
      cards: [
        ...lands('Mountain', 1, 'p1_mtn'),
        { id: 'p1_fynn', cardName: 'Fynn, the Fangbearer', zone: 'battlefield', isCommander: true },
        { id: 'p1_strix', cardName: 'Baleful Strix', zone: 'battlefield' },
        { id: 'p1_bolt', cardName: 'Lightning Bolt', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 40,
        poison: 9,
        cards: [
          { id: 'p2_recluse', cardName: 'Deadly Recluse', zone: 'battlefield' },
          { id: 'p2_wall', cardName: 'Wall of Omens', zone: 'battlefield' },
        ],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_bolt', targets: [{ type: 'card', instanceId: 'p2_recluse' }] },
      pass(), // resolve Bolt
      pass(), // -> beginning_of_combat
      pass(), // -> declare_attackers
      { type: 'DECLARE_ATTACKERS', playerId: P1, attackers: [{ attackerId: 'p1_strix', defendingPlayerId: P2 }] },
      pass(), // -> declare_blockers
      pass(), // -> combat_damage -> Fynn trigger on stack
      pass(), // resolve Fynn trigger -> 10 poison LETHAL!
    ],
    maxStepsHint: 2,
  },

  // =========================================================================
  // CATEGORY G: RAMP SEQUENCING, BIG MANA & REANIMATOR (easy-32 to easy-34)
  // =========================================================================
  {
    id: 'easy-32',
    title: 'Ritual into Drain',
    difficulty: 'easy',
    theme: 'Fast Mana Sequencing (Dark Ritual)',
    summary: 'Five Swamps alone only fuel Exsanguinate for X = 3—two short of lethal.',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Cast Dark Ritual first! Turning {B} into {B}{B}{B} nets +2 black mana, lifting Exsanguinate to X = 5.',
    explanation:
      'Cast Dark Ritual ({B} -> {B}{B}{B}) to reach 7 total black mana across your pool and remaining four Swamps, then cast Exsanguinate with X = 5 for exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 9,
      cards: [
        ...lands('Swamp', 5, 'p1_swp'),
        { id: 'p1_ritual', cardName: 'Dark Ritual', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_ritual' },
      pass(), // resolve Dark Ritual (+BBB)
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 5 },
      pass(), // resolve Exsanguinate X=5 -> lethal!
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-33',
    title: 'Urborg Awakens Coffers',
    difficulty: 'easy',
    theme: 'Iconic Land Synergy (Urborg + Cabal Coffers)',
    summary: 'Cabal Coffers barely produces any mana with just one Swamp—until your land drop transforms the whole table.',
    objective: 'Win the game this turn.',
    turnNumber: 6,
    initialStep: 'precombat_main',
    hint: 'Play Urborg, Tomb of Yawgmoth first! Every land becomes a Swamp (5 total), turning Cabal Coffers into a 5-mana engine.',
    explanation:
      'Play Urborg, Tomb of Yawgmoth so all 5 of your lands count as Swamps. Now Cabal Coffers nets +3 black mana (7 total across your lands), letting you cast Exsanguinate for X = 5 exact lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 10,
      cards: [
        { id: 'p1_coffers', cardName: 'Cabal Coffers', zone: 'battlefield' },
        ...lands('Swamp', 1, 'p1_swp'),
        ...lands('Plains', 2, 'p1_pln'),
        { id: 'p1_urborg', cardName: 'Urborg, Tomb of Yawgmoth', zone: 'hand' },
        { id: 'p1_exsang', cardName: 'Exsanguinate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 5,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'PLAY_LAND', playerId: P1, instanceId: 'p1_urborg' },
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_exsang', xValue: 5 },
      pass(), // resolve Exsanguinate X=5 -> lethal!
    ],
    maxStepsHint: 2,
  },

  {
    id: 'easy-34',
    title: 'Rise from the Grave',
    difficulty: 'easy',
    theme: 'One-Mana Reanimator Finisher (Reanimate + Gary)',
    summary: 'You have just one untapped Swamp and zero attackers that can beat Avacyn—check your graveyard!',
    objective: 'Win the game this turn.',
    turnNumber: 5,
    initialStep: 'precombat_main',
    hint: 'Gray Merchant of Asphodel is sitting in your graveyard! Reanimate brings it back for {B} and fires its Devotion drain.',
    explanation:
      'Cast Reanimate ({B}) targeting Gray Merchant of Asphodel in your graveyard (you lose 5 life, staying safely at 10). Gary enters with 7 black devotion (Vampire Nighthawk 2 + Nighthawk Scavenger 2 + Blood Artist 1 + Gary 2), draining exact 7 lethal!',
    player: {
      id: P1,
      name: 'Challenger',
      life: 15,
      cards: [
        ...lands('Swamp', 1, 'p1_swp'),
        { id: 'p1_vn', cardName: 'Vampire Nighthawk', zone: 'battlefield' },
        { id: 'p1_ns', cardName: 'Nighthawk Scavenger', zone: 'battlefield' },
        { id: 'p1_ba', cardName: 'Blood Artist', zone: 'battlefield' },
        { id: 'p1_gary', cardName: 'Gray Merchant of Asphodel', zone: 'graveyard' },
        { id: 'p1_reanimate', cardName: 'Reanimate', zone: 'hand' },
      ],
    },
    opponents: [
      {
        id: P2,
        name: 'Table Boss',
        life: 7,
        cards: [{ id: 'p2_avacyn', cardName: 'Avacyn, Angel of Hope', zone: 'battlefield' }],
      },
    ],
    solution: [
      { type: 'CAST_SPELL', playerId: P1, instanceId: 'p1_reanimate', targets: [{ type: 'card', instanceId: 'p1_gary' }] },
      pass(), // resolve Reanimate -> Gary enters -> ETB trigger on stack
      pass(), // resolve Gary ETB -> drain 7 LETHAL!
    ],
    maxStepsHint: 1,
  },
];
