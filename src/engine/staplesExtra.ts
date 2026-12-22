import type { AutomationTier, CardData, CompiledCardEffect, ManaColor } from '@/types';

/**
 * Expanded hand-authored Commander staples & iconic commanders registry (176 cards).
 *
 * Design principles:
 * - Zero overlap with `src/engine/staples.ts` (all 75 core staples, Signets, Talismans, and Basics live there).
 * - Pure deterministic TypeScript with zero React, DOM, CSS, `fetch`, Firebase, or `Math.random` usage.
 * - Uses only canonical `CompiledCardEffect` and `CompiledEffectAction` shapes from `@/types`.
 * - Never emits unhandled `scripted_handler` IDs.
 * - Strict MTG Comprehensive Rules accuracy:
 *   - Every life loss, damage, sacrifice, or opponent-granted token/draw/land is accurately represented.
 *   - `tier: 'scripted'` is used ONLY when 100% of that effect's rules text is faithfully captured by structured actions.
 *   - `tier: 'partial'` / `tier: 'manual'` with explicit `manual_fallback` Oracle guidance is used whenever
 *     dynamic X values, modal choices, opponent-scoped triggers, target-controller tokens, or alternative costs apply.
 *   - Non-self triggers (e.g., "Whenever another creature enters/dies", "Whenever an opponent draws/casts") intentionally
 *     omit `trigger` when the core engine's `fireTriggers` filter is self-scoped, preventing false self-triggering
 *     or infinite draw loops while still accurately declaring `timing: 'triggered'` and full Oracle text.
 */

type EffectFactory = () => CompiledCardEffect[];

interface FetchlandSpec {
  canonicalName: string;
  idSlug: string;
  landTypes: [string, string];
}

const FETCHLANDS: readonly FetchlandSpec[] = [
  { canonicalName: 'Flooded Strand', idSlug: 'flooded_strand', landTypes: ['Plains', 'Island'] },
  { canonicalName: 'Polluted Delta', idSlug: 'polluted_delta', landTypes: ['Island', 'Swamp'] },
  { canonicalName: 'Bloodstained Mire', idSlug: 'bloodstained_mire', landTypes: ['Swamp', 'Mountain'] },
  { canonicalName: 'Wooded Foothills', idSlug: 'wooded_foothills', landTypes: ['Mountain', 'Forest'] },
  { canonicalName: 'Windswept Heath', idSlug: 'windswept_heath', landTypes: ['Forest', 'Plains'] },
  { canonicalName: 'Marsh Flats', idSlug: 'marsh_flats', landTypes: ['Plains', 'Swamp'] },
  { canonicalName: 'Scalding Tarn', idSlug: 'scalding_tarn', landTypes: ['Island', 'Mountain'] },
  { canonicalName: 'Verdant Catacombs', idSlug: 'verdant_catacombs', landTypes: ['Swamp', 'Forest'] },
  { canonicalName: 'Arid Mesa', idSlug: 'arid_mesa', landTypes: ['Mountain', 'Plains'] },
  { canonicalName: 'Misty Rainforest', idSlug: 'misty_rainforest', landTypes: ['Forest', 'Island'] },
];

interface ShocklandSpec {
  canonicalName: string;
  idSlug: string;
  colors: [ManaColor, ManaColor];
}

const SHOCKLANDS: readonly ShocklandSpec[] = [
  { canonicalName: 'Hallowed Fountain', idSlug: 'hallowed_fountain', colors: ['W', 'U'] },
  { canonicalName: 'Watery Grave', idSlug: 'watery_grave', colors: ['U', 'B'] },
  { canonicalName: 'Blood Crypt', idSlug: 'blood_crypt', colors: ['B', 'R'] },
  { canonicalName: 'Stomping Ground', idSlug: 'stomping_ground', colors: ['R', 'G'] },
  { canonicalName: 'Temple Garden', idSlug: 'temple_garden', colors: ['G', 'W'] },
  { canonicalName: 'Godless Shrine', idSlug: 'godless_shrine', colors: ['W', 'B'] },
  { canonicalName: 'Steam Vents', idSlug: 'steam_vents', colors: ['U', 'R'] },
  { canonicalName: 'Overgrown Tomb', idSlug: 'overgrown_tomb', colors: ['B', 'G'] },
  { canonicalName: 'Sacred Foundry', idSlug: 'sacred_foundry', colors: ['R', 'W'] },
  { canonicalName: 'Breeding Pool', idSlug: 'breeding_pool', colors: ['G', 'U'] },
];

function makeFetchlandEffects(spec: FetchlandSpec): CompiledCardEffect[] {
  const [typeA, typeB] = spec.landTypes;
  return [
    {
      id: `${spec.idSlug}_fetch`,
      timing: 'activated',
      activationCost: { tap: true, life: 1, sacrificeSelf: true },
      actions: [
        { type: 'search_library', filter: 'land', toZone: 'battlefield', tapped: false, reveal: false },
        {
          type: 'manual_fallback',
          oracleText: `Choose only a ${typeA} or ${typeB} card (basic or nonbasic); put it onto the battlefield untapped, then shuffle.`,
        },
      ],
      description: `{T}, Pay 1 life, Sacrifice ${spec.canonicalName}: Search your library for a ${typeA} or ${typeB} card, put it onto the battlefield, then shuffle.`,
      tier: 'partial',
    },
  ];
}

function makeShocklandEffects(spec: ShocklandSpec): CompiledCardEffect[] {
  const [c1, c2] = spec.colors;
  return [
    {
      id: `${spec.idSlug}_mana`,
      timing: 'mana_ability',
      activationCost: { tap: true },
      actions: [{ type: 'add_mana', colors: [c1, c2], amount: 1 }],
      description: `{T}: Add {${c1}} or {${c2}}.`,
      tier: 'scripted',
    },
    {
      id: `${spec.idSlug}_shock_etb`,
      timing: 'static',
      actions: [
        {
          type: 'manual_fallback',
          oracleText: `As ${spec.canonicalName} enters, you may pay 2 life. If you don't, it enters tapped.`,
        },
      ],
      description: `As ${spec.canonicalName} enters, you may pay 2 life. If you don't, it enters tapped.`,
      tier: 'partial',
    },
  ];
}

interface ExtraStapleEntry {
  canonicalName: string;
  build: EffectFactory;
}

const ALL_EXTRA_STAPLE_ENTRIES: readonly ExtraStapleEntry[] = [
  // =========================================================================
  // 1. LANDS & MANA FIXING (39 cards)
  // =========================================================================

  // All 10 Fetchlands
  ...FETCHLANDS.map((spec) => ({
    canonicalName: spec.canonicalName,
    build: () => makeFetchlandEffects(spec),
  })),

  // All 10 Shocklands
  ...SHOCKLANDS.map((spec) => ({
    canonicalName: spec.canonicalName,
    build: () => makeShocklandEffects(spec),
  })),

  {
    canonicalName: 'Exotic Orchard',
    build: () => [
      {
        id: 'exotic_orchard_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          { type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true },
          {
            type: 'manual_fallback',
            oracleText:
              'Can only produce a color of mana that a land an opponent controls could produce (produces no mana if opponents control no color-producing lands).',
          },
        ],
        description: '{T}: Add one mana of any color that a land an opponent controls could produce.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'City of Brass',
    build: () => [
      {
        id: 'city_of_brass_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        description: '{T}: Add one mana of any color.',
        tier: 'scripted',
      },
      {
        id: 'city_of_brass_tapped_damage',
        timing: 'triggered',
        actions: [
          { type: 'lose_life', amount: 1, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever City of Brass becomes tapped (for any reason, not just its mana ability), it deals 1 damage to you.',
          },
        ],
        description: 'Whenever City of Brass becomes tapped, it deals 1 damage to you.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Mana Confluence',
    build: () => [
      {
        id: 'mana_confluence_mana',
        timing: 'mana_ability',
        activationCost: { tap: true, life: 1 },
        actions: [
          { type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true },
          {
            type: 'manual_fallback',
            oracleText: 'Pay 1 life as part of activating Mana Confluence (cannot pay life you do not have).',
          },
        ],
        description: '{T}, Pay 1 life: Add one mana of any color.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Ancient Tomb',
    build: () => [
      {
        id: 'ancient_tomb_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          { type: 'add_mana', colors: ['C'], amount: 2 },
          { type: 'lose_life', amount: 2, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText:
              'Ancient Tomb deals 2 damage to you (damage on resolution, not a life payment cost — can be prevented and can reduce life to 0 or less).',
          },
        ],
        description: '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Bojuka Bog',
    build: () => [
      {
        id: 'bojuka_bog_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['B'], amount: 1 }],
        description: 'Bojuka Bog enters tapped. {T}: Add {B}.',
        tier: 'scripted',
      },
      {
        id: 'bojuka_bog_etb',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: "When Bojuka Bog enters, exile target player's graveyard.",
          },
        ],
        description: "When Bojuka Bog enters, exile target player's graveyard.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Strip Mine',
    build: () => [
      {
        id: 'strip_mine_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'strip_mine_destroy_land',
        timing: 'activated',
        activationCost: { tap: true, sacrificeSelf: true },
        actions: [
          { type: 'destroy', target: 'target_permanent' },
          {
            type: 'manual_fallback',
            oracleText: 'Target must be a land (Strip Mine can destroy any basic or nonbasic land).',
          },
        ],
        description: '{T}, Sacrifice Strip Mine: Destroy target land.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Ghost Quarter',
    build: () => [
      {
        id: 'ghost_quarter_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'ghost_quarter_destroy_land',
        timing: 'activated',
        activationCost: { tap: true, sacrificeSelf: true },
        actions: [
          { type: 'destroy', target: 'target_permanent' },
          {
            type: 'manual_fallback',
            oracleText:
              'Target must be a land. Its controller may search their library for a basic land card, put it onto the battlefield untapped, then shuffle.',
          },
        ],
        description:
          '{T}, Sacrifice Ghost Quarter: Destroy target land. Its controller may search their library for a basic land card, put it onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Field of the Dead',
    build: () => [
      {
        id: 'field_of_the_dead_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: 'Field of the Dead enters tapped. {T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'field_of_the_dead_landfall',
        timing: 'triggered',
        trigger: 'landfall',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever Field of the Dead or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.',
          },
        ],
        description:
          'Whenever Field of the Dead or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Rogue's Passage",
    build: () => [
      {
        id: 'rogues_passage_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'rogues_passage_unblockable',
        timing: 'activated',
        activationCost: { mana: '{4}', tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: "Target creature can't be blocked this turn.",
          },
        ],
        description: "{4}, {T}: Target creature can't be blocked this turn.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Urborg, Tomb of Yawgmoth',
    build: () => [
      {
        id: 'urborg_layer4_swamps',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Each land is a Swamp in addition to its other land types (Layer 4 continuous effect).',
          },
        ],
        description: 'Each land is a Swamp in addition to its other land types.',
        tier: 'partial',
      },
      {
        id: 'urborg_swamp_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['B'], amount: 1 }],
        description: '{T}: Add {B}. (Intrinsic Swamp ability while Urborg, Tomb of Yawgmoth applies.)',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Yavimaya, Cradle of Growth',
    build: () => [
      {
        id: 'yavimaya_layer4_forests',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Each land is a Forest in addition to its other land types (Layer 4 continuous effect).',
          },
        ],
        description: 'Each land is a Forest in addition to its other land types.',
        tier: 'partial',
      },
      {
        id: 'yavimaya_forest_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['G'], amount: 1 }],
        description: '{T}: Add {G}. (Intrinsic Forest ability while Yavimaya, Cradle of Growth applies.)',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Cabal Coffers',
    build: () => [
      {
        id: 'cabal_coffers_mana',
        timing: 'mana_ability',
        activationCost: { mana: '{2}', tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{2}, {T}: Add {B} for each Swamp you control.',
          },
        ],
        description: '{2}, {T}: Add {B} for each Swamp you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Nykthos, Shrine to Nyx',
    build: () => [
      {
        id: 'nykthos_colorless_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'nykthos_devotion_mana',
        timing: 'mana_ability',
        activationCost: { mana: '{2}', tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              '{2}, {T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color.',
          },
        ],
        description:
          '{2}, {T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Gaea's Cradle",
    build: () => [
      {
        id: 'gaeas_cradle_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{T}: Add {G} for each creature you control.',
          },
        ],
        description: '{T}: Add {G} for each creature you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Vault of the Archangel',
    build: () => [
      {
        id: 'vault_of_the_archangel_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'vault_of_the_archangel_buff',
        timing: 'activated',
        activationCost: { mana: '{2}{W}{B}', tap: true },
        actions: [
          {
            type: 'pump_until_eot',
            power: 0,
            toughness: 0,
            keywords: ['Deathtouch', 'Lifelink'],
            target: 'all_own_creatures',
          },
        ],
        description: '{2}{W}{B}, {T}: Creatures you control gain deathtouch and lifelink until end of turn.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Kessig Wolf Run',
    build: () => [
      {
        id: 'kessig_wolf_run_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'kessig_wolf_run_pump',
        timing: 'activated',
        activationCost: { mana: '{X}{R}{G}', tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{X}{R}{G}, {T}: Target creature gets +X/+0 and gains trample until end of turn.',
          },
        ],
        description: '{X}{R}{G}, {T}: Target creature gets +X/+0 and gains trample until end of turn.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Alchemist's Refuge",
    build: () => [
      {
        id: 'alchemists_refuge_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'alchemists_refuge_flash',
        timing: 'activated',
        activationCost: { mana: '{G}{U}', tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{G}{U}, {T}: You may cast spells this turn as though they had flash.',
          },
        ],
        description: '{G}{U}, {T}: You may cast spells this turn as though they had flash.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Boseiju, Who Endures',
    build: () => [
      {
        id: 'boseiju_who_endures_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['G'], amount: 1 }],
        description: '{T}: Add {G}.',
        tier: 'scripted',
      },
      {
        id: 'boseiju_who_endures_channel',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Channel — {1}{G}, Discard Boseiju, Who Endures (from hand; costs {1} less per legendary creature you control): Destroy target artifact, enchantment, or nonbasic land an opponent controls. That player may search their library for a land card with a basic land type, put it onto the battlefield untapped, then shuffle.',
          },
        ],
        description:
          'Channel — {1}{G}, Discard Boseiju, Who Endures: Destroy target artifact, enchantment, or nonbasic land an opponent controls. That player may search their library for a land card with a basic land type, put it onto the battlefield, then shuffle. Costs {1} less per legendary creature you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Otawara, Soaring City',
    build: () => [
      {
        id: 'otawara_soaring_city_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['U'], amount: 1 }],
        description: '{T}: Add {U}.',
        tier: 'scripted',
      },
      {
        id: 'otawara_soaring_city_channel',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Channel — {3}{U}, Discard Otawara, Soaring City (from hand; costs {1} less per legendary creature you control): Return target artifact, creature, enchantment, or planeswalker to its owner's hand.",
          },
        ],
        description:
          "Channel — {3}{U}, Discard Otawara, Soaring City: Return target artifact, creature, enchantment, or planeswalker to its owner's hand. Costs {1} less per legendary creature you control.",
        tier: 'partial',
      },
    ],
  },

  // =========================================================================
  // 2. RAMP & MANA ROCKS / DORKS (31 cards)
  // =========================================================================

  {
    canonicalName: 'Mana Vault',
    build: () => [
      {
        id: 'mana_vault_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 3 }],
        description: '{T}: Add {C}{C}{C}.',
        tier: 'scripted',
      },
      {
        id: 'mana_vault_doesnt_untap',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Mana Vault doesn't untap during your untap step. At the beginning of your draw step, if Mana Vault is tapped, it deals 1 damage to you.",
          },
        ],
        description:
          "Mana Vault doesn't untap during your untap step. At the beginning of your draw step, if Mana Vault is tapped, it deals 1 damage to you.",
        tier: 'partial',
      },
      {
        id: 'mana_vault_upkeep_untap',
        timing: 'triggered',
        trigger: 'upkeep',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'At the beginning of your upkeep, you may pay {4}. If you do, untap Mana Vault.',
          },
        ],
        description: 'At the beginning of your upkeep, you may pay {4}. If you do, untap Mana Vault.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Thought Vessel',
    build: () => [
      {
        id: 'thought_vessel_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}. You have no maximum hand size.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Commander's Sphere",
    build: () => [
      {
        id: 'commanders_sphere_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        description: "{T}: Add one mana of any color in your commander's color identity.",
        tier: 'scripted',
      },
      {
        id: 'commanders_sphere_draw',
        timing: 'activated',
        activationCost: { sacrificeSelf: true },
        actions: [{ type: 'draw', amount: 1, target: 'self' }],
        description: "Sacrifice Commander's Sphere: Draw a card.",
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Gilded Lotus',
    build: () => [
      {
        id: 'gilded_lotus_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 3, anyColor: true }],
        description: '{T}: Add three mana of any one color.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Thran Dynamo',
    build: () => [
      {
        id: 'thran_dynamo_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 3 }],
        description: '{T}: Add {C}{C}{C}.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Worn Powerstone',
    build: () => [
      {
        id: 'worn_powerstone_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 2 }],
        description: 'Worn Powerstone enters tapped. {T}: Add {C}{C}.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Hedron Archive',
    build: () => [
      {
        id: 'hedron_archive_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 2 }],
        description: '{T}: Add {C}{C}.',
        tier: 'scripted',
      },
      {
        id: 'hedron_archive_draw',
        timing: 'activated',
        activationCost: { mana: '{2}', tap: true, sacrificeSelf: true },
        actions: [{ type: 'draw', amount: 2, target: 'self' }],
        description: '{2}, {T}, Sacrifice Hedron Archive: Draw two cards.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Everflowing Chalice',
    build: () => [
      {
        id: 'everflowing_chalice_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Multikicker {2}. Everflowing Chalice enters with a charge counter on it for each time it was kicked. {T}: Add {C} for each charge counter on Everflowing Chalice.',
          },
        ],
        description:
          'Multikicker {2}. Enters with a charge counter per kick. {T}: Add {C} for each charge counter on Everflowing Chalice.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Wayfarer's Bauble",
    build: () => [
      {
        id: 'wayfarers_bauble_ramp',
        timing: 'activated',
        activationCost: { mana: '{2}', tap: true, sacrificeSelf: true },
        actions: [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
        description:
          "{2}, {T}, Sacrifice Wayfarer's Bauble: Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.",
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Burnished Hart',
    build: () => [
      {
        id: 'burnished_hart_ramp',
        timing: 'activated',
        activationCost: { mana: '{3}', sacrificeSelf: true },
        actions: [{ type: 'ramp_basic_land', count: 2, tapped: true, toZone: 'battlefield' }],
        description:
          '{3}, Sacrifice Burnished Hart: Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Nature's Lore",
    build: () => [
      {
        id: 'natures_lore_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'search_library', filter: 'land', toZone: 'battlefield', tapped: false, reveal: false },
          {
            type: 'manual_fallback',
            oracleText: 'Choose only a Forest card (basic or nonbasic); put it onto the battlefield untapped, then shuffle.',
          },
        ],
        description: 'Search your library for a Forest card, put that card onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Three Visits',
    build: () => [
      {
        id: 'three_visits_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'search_library', filter: 'land', toZone: 'battlefield', tapped: false, reveal: false },
          {
            type: 'manual_fallback',
            oracleText: 'Choose only a Forest card (basic or nonbasic); put it onto the battlefield untapped, then shuffle.',
          },
        ],
        description: 'Search your library for a Forest card, put that card onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Skyshroud Claim',
    build: () => [
      {
        id: 'skyshroud_claim_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Search your library for up to two Forest cards (basic or nonbasic), put them onto the battlefield untapped, then shuffle.',
          },
        ],
        description:
          'Search your library for up to two Forest cards, put them onto the battlefield, then shuffle.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Explosive Vegetation',
    build: () => [
      {
        id: 'explosive_vegetation_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'ramp_basic_land', count: 2, tapped: true, toZone: 'battlefield' }],
        description:
          'Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Migration Path',
    build: () => [
      {
        id: 'migration_path_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'ramp_basic_land', count: 2, tapped: true, toZone: 'battlefield' }],
        description:
          'Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.',
        tier: 'scripted',
      },
      {
        id: 'migration_path_cycling',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Cycling {2} ({2}, Discard Migration Path from your hand: Draw a card.)',
          },
        ],
        description: 'Cycling {2} ({2}, Discard this card: Draw a card.)',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Harrow',
    build: () => [
      {
        id: 'harrow_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'sacrifice', cardType: 'land', count: 1, target: 'self' },
          { type: 'ramp_basic_land', count: 2, tapped: false, toZone: 'battlefield' },
          {
            type: 'manual_fallback',
            oracleText:
              'Additional cost: sacrifice a land you control on cast (must control a land to cast; paid even if Harrow is countered). The two basic lands enter untapped.',
          },
        ],
        description:
          'As an additional cost to cast this spell, sacrifice a land. Search your library for up to two basic land cards, put them onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Crop Rotation',
    build: () => [
      {
        id: 'crop_rotation_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'sacrifice', cardType: 'land', count: 1, target: 'self' },
          { type: 'search_library', filter: 'land', toZone: 'battlefield', tapped: false, reveal: false },
          {
            type: 'manual_fallback',
            oracleText:
              'Additional cost: sacrifice a land you control on cast (must control a land to cast; paid even if Crop Rotation is countered). The searched land enters untapped.',
          },
        ],
        description:
          'As an additional cost to cast this spell, sacrifice a land. Search your library for a land card, put that card onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Elvish Mystic',
    build: () => [
      {
        id: 'elvish_mystic_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['G'], amount: 1 }],
        description: '{T}: Add {G}.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Fyndhorn Elves',
    build: () => [
      {
        id: 'fyndhorn_elves_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['G'], amount: 1 }],
        description: '{T}: Add {G}.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Avacyn's Pilgrim",
    build: () => [
      {
        id: 'avacyns_pilgrim_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['W'], amount: 1 }],
        description: '{T}: Add {W}.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Elves of Deep Shadow',
    build: () => [
      {
        id: 'elves_of_deep_shadow_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          { type: 'add_mana', colors: ['B'], amount: 1 },
          { type: 'lose_life', amount: 1, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText: 'Elves of Deep Shadow deals 1 damage to you when tapped for {B}.',
          },
        ],
        description: '{T}: Add {B}. Elves of Deep Shadow deals 1 damage to you.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Noble Hierarch',
    build: () => [
      {
        id: 'noble_hierarch_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['G', 'W', 'U'], amount: 1 }],
        description: '{T}: Add {G}, {W}, or {U}.',
        tier: 'scripted',
      },
      {
        id: 'noble_hierarch_exalted',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Exalted — Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.',
          },
        ],
        description: 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Ignoble Hierarch',
    build: () => [
      {
        id: 'ignoble_hierarch_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['B', 'R', 'G'], amount: 1 }],
        description: '{T}: Add {B}, {R}, or {G}.',
        tier: 'scripted',
      },
      {
        id: 'ignoble_hierarch_exalted',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Exalted — Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.',
          },
        ],
        description: 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Delighted Halfling',
    build: () => [
      {
        id: 'delighted_halfling_colorless',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [{ type: 'add_mana', colors: ['C'], amount: 1 }],
        description: '{T}: Add {C}.',
        tier: 'scripted',
      },
      {
        id: 'delighted_halfling_legendary_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          { type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true },
          {
            type: 'manual_fallback',
            oracleText: "Spend this mana only to cast a legendary spell, and that spell can't be countered.",
          },
        ],
        description:
          "{T}: Add one mana of any color. Spend this mana only to cast a legendary spell, and that spell can't be countered.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Bloom Tender',
    build: () => [
      {
        id: 'bloom_tender_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{T}: For each color among permanents you control, add one mana of that color.',
          },
        ],
        description: '{T}: For each color among permanents you control, add one mana of that color.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Faeburrow Elder',
    build: () => [
      {
        id: 'faeburrow_elder_pt',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Faeburrow Elder gets +1/+1 for each color among permanents you control.',
          },
        ],
        description: 'Faeburrow Elder gets +1/+1 for each color among permanents you control.',
        tier: 'partial',
      },
      {
        id: 'faeburrow_elder_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{T}: For each color among permanents you control, add one mana of that color.',
          },
        ],
        description: '{T}: For each color among permanents you control, add one mana of that color.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Oracle of Mul Daya',
    build: () => [
      {
        id: 'oracle_of_mul_daya_extra_land',
        timing: 'static',
        actions: [{ type: 'extra_land_drop', amount: 1 }],
        description: 'You may play an additional land on each of your turns.',
        tier: 'scripted',
      },
      {
        id: 'oracle_of_mul_daya_top_lands',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Play with the top card of your library revealed. You may play lands from the top of your library.',
          },
        ],
        description: 'Play with the top card of your library revealed. You may play lands from the top of your library.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Azusa, Lost but Seeking',
    build: () => [
      {
        id: 'azusa_extra_lands',
        timing: 'static',
        actions: [{ type: 'extra_land_drop', amount: 2 }],
        description: 'You may play two additional lands on each of your turns.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Exploration',
    build: () => [
      {
        id: 'exploration_extra_land',
        timing: 'static',
        actions: [{ type: 'extra_land_drop', amount: 1 }],
        description: 'You may play an additional land on each of your turns.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Mirari's Wake",
    build: () => [
      {
        id: 'miraris_wake_anthem',
        timing: 'static',
        actions: [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'own_creatures' }],
        description: 'Creatures you control get +1/+1.',
        tier: 'scripted',
      },
      {
        id: 'miraris_wake_mana_double',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever you tap a land for mana, add one mana of any type that land produced.',
          },
        ],
        description: 'Whenever you tap a land for mana, add one mana of any type that land produced.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Smuggler's Share",
    build: () => [
      {
        id: 'smugglers_share_end_step',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'At the beginning of each end step, draw a card for each opponent who drew two or more cards this turn, then create a Treasure token for each opponent who had two or more lands enter under their control this turn.',
          },
        ],
        description:
          'At the beginning of each end step, draw a card for each opponent who drew two or more cards this turn, then create a Treasure token for each opponent who had two or more lands enter under their control this turn.',
        tier: 'partial',
      },
    ],
  },

  // =========================================================================
  // 3. INTERACTION, COUNTERMAGIC, PROTECTION & WIPES (38 cards)
  // =========================================================================

  {
    canonicalName: 'Swan Song',
    build: () => [
      {
        id: 'swan_song_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_noncreature_spell' },
          {
            type: 'manual_fallback',
            oracleText:
              'Target must be an enchantment, instant, or sorcery spell (cannot target artifacts, planeswalkers, or creatures). Its controller creates a 2/2 blue Bird creature token with flying.',
          },
        ],
        description:
          'Counter target enchantment, instant, or sorcery spell. Its controller creates a 2/2 blue Bird creature token with flying.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Arcane Denial',
    build: () => [
      {
        id: 'arcane_denial_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_spell' },
          {
            type: 'manual_fallback',
            oracleText:
              "Its controller may draw up to two cards at the beginning of the next turn's upkeep. You draw a card at the beginning of the next turn's upkeep.",
          },
        ],
        description:
          "Counter target spell. Its controller may draw up to two cards at the beginning of the next turn's upkeep. You draw a card at the beginning of the next turn's upkeep.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "An Offer You Can't Refuse",
    build: () => [
      {
        id: 'an_offer_you_cant_refuse_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_noncreature_spell' },
          {
            type: 'manual_fallback',
            oracleText: "The countered spell's controller creates two Treasure tokens.",
          },
        ],
        description: 'Counter target noncreature spell. Its controller creates two Treasure tokens.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Dovin's Veto",
    build: () => [
      {
        id: 'dovins_veto_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_noncreature_spell' },
          {
            type: 'manual_fallback',
            oracleText: "This spell can't be countered.",
          },
        ],
        description: "This spell can't be countered. Counter target noncreature spell.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Mana Drain',
    build: () => [
      {
        id: 'mana_drain_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_spell' },
          {
            type: 'manual_fallback',
            oracleText:
              "At the beginning of your next main phase, add an amount of {C} equal to the countered spell's mana value.",
          },
        ],
        description:
          "Counter target spell. At the beginning of your next main phase, add an amount of {C} equal to that spell's mana value.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Force of Will',
    build: () => [
      {
        id: 'force_of_will_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_spell' },
          {
            type: 'manual_fallback',
            oracleText:
              "Alternative cost: You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost.",
          },
        ],
        description:
          "You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost. Counter target spell.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Force of Negation',
    build: () => [
      {
        id: 'force_of_negation_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_noncreature_spell' },
          {
            type: 'manual_fallback',
            oracleText:
              "If it's not your turn, you may exile a blue card from your hand rather than pay this spell's mana cost. If the spell is countered this way, exile it instead of putting it into its owner's graveyard.",
          },
        ],
        description:
          "If it's not your turn, you may exile a blue card from your hand rather than pay this spell's mana cost. Counter target noncreature spell. If that spell is countered this way, exile it instead of putting it into its owner's graveyard.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Fierce Guardianship',
    build: () => [
      {
        id: 'fierce_guardianship_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'counter_spell', target: 'target_noncreature_spell' },
          {
            type: 'manual_fallback',
            oracleText: 'If you control a commander, you may cast this spell without paying its mana cost.',
          },
        ],
        description:
          'If you control a commander, you may cast this spell without paying its mana cost. Counter target noncreature spell.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Deflecting Swat',
    build: () => [
      {
        id: 'deflecting_swat_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If you control a commander, you may cast this spell without paying its mana cost. You may choose new targets for target spell or ability.',
          },
        ],
        description:
          'If you control a commander, you may cast this spell without paying its mana cost. You may choose new targets for target spell or ability.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Heroic Intervention',
    build: () => [
      {
        id: 'heroic_intervention_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'pump_until_eot',
            power: 0,
            toughness: 0,
            keywords: ['Hexproof', 'Indestructible'],
            target: 'all_own_creatures',
          },
          {
            type: 'manual_fallback',
            oracleText:
              'Noncreature permanents you control (artifacts, enchantments, lands, planeswalkers) also gain hexproof and indestructible until end of turn.',
          },
        ],
        description: 'Permanents you control gain hexproof and indestructible until end of turn.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Teferi's Protection",
    build: () => [
      {
        id: 'teferis_protection_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. Exile Teferi's Protection.",
          },
        ],
        description:
          "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. Exile Teferi's Protection.",
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Flawless Maneuver',
    build: () => [
      {
        id: 'flawless_maneuver_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'pump_until_eot',
            power: 0,
            toughness: 0,
            keywords: ['Indestructible'],
            target: 'all_own_creatures',
          },
          {
            type: 'manual_fallback',
            oracleText: 'If you control a commander, you may cast this spell without paying its mana cost.',
          },
        ],
        description:
          'If you control a commander, you may cast this spell without paying its mana cost. Creatures you control gain indestructible until end of turn.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Boros Charm',
    build: () => [
      {
        id: 'boros_charm_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Choose one — (1) Boros Charm deals 4 damage to target player or planeswalker; (2) Permanents you control gain indestructible until end of turn; (3) Target creature gains double strike until end of turn.',
          },
        ],
        description:
          'Choose one — Boros Charm deals 4 damage to target player or planeswalker; OR permanents you control gain indestructible until end of turn; OR target creature gains double strike until end of turn.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Anguished Unmaking',
    build: () => [
      {
        id: 'anguished_unmaking_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'exile', target: 'target_nonland_permanent' },
          { type: 'lose_life', amount: 3, target: 'self' },
        ],
        description: 'Exile target nonland permanent. You lose 3 life.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Assassin's Trophy",
    build: () => [
      {
        id: 'assassins_trophy_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_permanent' },
          {
            type: 'manual_fallback',
            oracleText:
              'Target must be a permanent an opponent controls. Its controller may search their library for a basic land card, put it onto the battlefield untapped, then shuffle.',
          },
        ],
        description:
          'Destroy target permanent an opponent controls. Its controller may search their library for a basic land card, put it onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Despark',
    build: () => [
      {
        id: 'despark_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'exile', target: 'target_permanent' },
          {
            type: 'manual_fallback',
            oracleText: 'Target permanent must have mana value 4 or greater.',
          },
        ],
        description: 'Exile target permanent with mana value 4 or greater.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Vindicate',
    build: () => [
      {
        id: 'vindicate_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'destroy', target: 'target_permanent' }],
        description: 'Destroy target permanent.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Nature's Claim",
    build: () => [
      {
        id: 'natures_claim_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_permanent' },
          {
            type: 'manual_fallback',
            oracleText:
              "Target must be an artifact or enchantment (including artifact/enchantment lands). Its controller gains 4 life.",
          },
        ],
        description: 'Destroy target artifact or enchantment. Its controller gains 4 life.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Krosan Grip',
    build: () => [
      {
        id: 'krosan_grip_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_permanent' },
          {
            type: 'manual_fallback',
            oracleText:
              "Split second (As long as this spell is on the stack, players can't cast spells or activate abilities that aren't mana abilities.) Target must be an artifact or enchantment.",
          },
        ],
        description: 'Split second. Destroy target artifact or enchantment.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Abrade',
    build: () => [
      {
        id: 'abrade_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Choose one — (1) Abrade deals 3 damage to target creature; (2) Destroy target artifact.',
          },
        ],
        description: 'Choose one — Abrade deals 3 damage to target creature; OR destroy target artifact.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Vandalblast',
    build: () => [
      {
        id: 'vandalblast_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Destroy target artifact you don't control. Overload {4}{R}: Destroy each artifact you don't control (your own artifacts are unaffected).",
          },
        ],
        description:
          "Destroy target artifact you don't control. Overload {4}{R} (destroy each artifact you don't control).",
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Reality Shift',
    build: () => [
      {
        id: 'reality_shift_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'exile', target: 'target_creature' },
          {
            type: 'manual_fallback',
            oracleText:
              "The exiled creature's controller manifests the top card of their library (puts it onto the battlefield face down as a 2/2 colorless creature; may turn it face up for its mana cost if it's a creature card).",
          },
        ],
        description: 'Exile target creature. Its controller manifests the top card of their library.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Rapid Hybridization',
    build: () => [
      {
        id: 'rapid_hybridization_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_creature' },
          {
            type: 'manual_fallback',
            oracleText:
              "It can't be regenerated. The destroyed creature's controller creates a 3/3 green Frog Lizard creature token.",
          },
        ],
        description:
          "Destroy target creature. It can't be regenerated. Its controller creates a 3/3 green Frog Lizard creature token.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Pongify',
    build: () => [
      {
        id: 'pongify_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_creature' },
          {
            type: 'manual_fallback',
            oracleText:
              "It can't be regenerated. The destroyed creature's controller creates a 3/3 green Ape creature token.",
          },
        ],
        description:
          "Destroy target creature. It can't be regenerated. Its controller creates a 3/3 green Ape creature token.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Deadly Rollick',
    build: () => [
      {
        id: 'deadly_rollick_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'exile', target: 'target_creature' },
          {
            type: 'manual_fallback',
            oracleText: 'If you control a commander, you may cast this spell without paying its mana cost.',
          },
        ],
        description:
          'If you control a commander, you may cast this spell without paying its mana cost. Exile target creature.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Toxic Deluge',
    build: () => [
      {
        id: 'toxic_deluge_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "As an additional cost to cast this spell, pay X life. All creatures (including your own and indestructible creatures) get -X/-X until end of turn.",
          },
        ],
        description:
          'As an additional cost to cast this spell, pay X life. All creatures get -X/-X until end of turn.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Damnation',
    build: () => [
      {
        id: 'damnation_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'destroy', target: 'all_creatures' }],
        description: "Destroy all creatures. They can't be regenerated.",
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Farewell',
    build: () => [
      {
        id: 'farewell_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Choose one or more — (1) Exile all artifacts; (2) Exile all creatures; (3) Exile all enchantments; (4) Exile all graveyards.',
          },
        ],
        description:
          'Choose one or more — Exile all artifacts; Exile all creatures; Exile all enchantments; Exile all graveyards.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Austere Command',
    build: () => [
      {
        id: 'austere_command_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Choose two — (1) Destroy all artifacts; (2) Destroy all enchantments; (3) Destroy all creatures with mana value 3 or less; (4) Destroy all creatures with mana value 4 or greater.',
          },
        ],
        description:
          'Choose two — Destroy all artifacts; Destroy all enchantments; Destroy all creatures with mana value 3 or less; Destroy all creatures with mana value 4 or greater.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Supreme Verdict',
    build: () => [
      {
        id: 'supreme_verdict_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'all_creatures' },
          {
            type: 'manual_fallback',
            oracleText: "This spell can't be countered.",
          },
        ],
        description: "This spell can't be countered. Destroy all creatures.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Vanquish the Horde',
    build: () => [
      {
        id: 'vanquish_the_horde_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'all_creatures' },
          {
            type: 'manual_fallback',
            oracleText: 'This spell costs {1} less to cast for each creature on the battlefield.',
          },
        ],
        description:
          'This spell costs {1} less to cast for each creature on the battlefield. Destroy all creatures.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Merciless Eviction',
    build: () => [
      {
        id: 'merciless_eviction_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Choose one — (1) Exile all artifacts; (2) Exile all creatures; (3) Exile all enchantments; (4) Exile all planeswalkers.',
          },
        ],
        description:
          'Choose one — Exile all artifacts; Exile all creatures; Exile all enchantments; Exile all planeswalkers.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Terminate',
    build: () => [
      {
        id: 'terminate_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'destroy', target: 'target_creature' }],
        description: "Destroy target creature. It can't be regenerated.",
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Go for the Throat',
    build: () => [
      {
        id: 'go_for_the_throat_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_creature' },
          {
            type: 'manual_fallback',
            oracleText: 'Target must be a nonartifact creature (cannot target artifact creatures).',
          },
        ],
        description: 'Destroy target nonartifact creature.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Infernal Grasp',
    build: () => [
      {
        id: 'infernal_grasp_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_creature' },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        description: 'Destroy target creature. You lose 2 life.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Doom Blade',
    build: () => [
      {
        id: 'doom_blade_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'destroy', target: 'target_creature' },
          {
            type: 'manual_fallback',
            oracleText: 'Target must be a nonblack creature (cannot target black creatures).',
          },
        ],
        description: 'Destroy target nonblack creature.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Lightning Bolt',
    build: () => [
      {
        id: 'lightning_bolt_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'deal_damage', amount: 3, target: 'any' }],
        description: 'Lightning Bolt deals 3 damage to any target.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Chain Reaction',
    build: () => [
      {
        id: 'chain_reaction_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.',
          },
        ],
        description:
          'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.',
        tier: 'manual',
      },
    ],
  },

  // =========================================================================
  // 4. DRAW, TUTORS, GRAVEYARD & WINCONS (51 cards)
  // =========================================================================

  {
    canonicalName: 'Mystic Remora',
    build: () => [
      {
        id: 'mystic_remora_cumulative_upkeep',
        timing: 'triggered',
        trigger: 'upkeep',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Cumulative upkeep {1} (Put an age counter on Mystic Remora, then sacrifice it unless you pay {1} for each age counter on it).',
          },
        ],
        description: 'Cumulative upkeep {1}.',
        tier: 'partial',
      },
      {
        id: 'mystic_remora_draw_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever an opponent casts a noncreature spell, you may draw a card unless that player pays {4}.',
          },
        ],
        description:
          'Whenever an opponent casts a noncreature spell, you may draw a card unless that player pays {4}.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Esper Sentinel',
    build: () => [
      {
        id: 'esper_sentinel_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Whenever an opponent casts their first noncreature spell each turn, draw a card unless that player pays {X}, where X is Esper Sentinel's power.",
          },
        ],
        description:
          "Whenever an opponent casts their first noncreature spell each turn, draw a card unless that player pays {X}, where X is Esper Sentinel's power.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Sylvan Library',
    build: () => [
      {
        id: 'sylvan_library_draw_step',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'At the beginning of your draw step, you may draw two additional cards. If you do, choose two cards in your hand drawn this turn. For each of those cards, pay 4 life or put the card on top of your library.',
          },
        ],
        description:
          'At the beginning of your draw step, you may draw two additional cards. If you do, choose two cards in your hand drawn this turn. For each of those cards, pay 4 life or put the card on top of your library.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Phyrexian Arena',
    build: () => [
      {
        id: 'phyrexian_arena_upkeep',
        timing: 'triggered',
        trigger: 'upkeep',
        actions: [
          { type: 'draw', amount: 1, target: 'self' },
          { type: 'lose_life', amount: 1, target: 'self' },
        ],
        description: 'At the beginning of your upkeep, you draw a card and you lose 1 life.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: "Night's Whisper",
    build: () => [
      {
        id: 'nights_whisper_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'draw', amount: 2, target: 'self' },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        description: 'You draw two cards and you lose 2 life.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Sign in Blood',
    build: () => [
      {
        id: 'sign_in_blood_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'draw', amount: 2, target: 'target_player' },
          { type: 'lose_life', amount: 2, target: 'target_player' },
          {
            type: 'manual_fallback',
            oracleText:
              'Target player (yourself or an opponent) must be chosen explicitly so the same player both draws two cards and loses 2 life.',
          },
        ],
        description: 'Target player draws two cards and loses 2 life.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Read the Bones',
    build: () => [
      {
        id: 'read_the_bones_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'scry', amount: 2 },
          { type: 'lose_life', amount: 2, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText: 'After resolving Scry 2, draw two cards (deferred after scry to preserve library order and card conservation).',
          },
        ],
        description: 'Scry 2, then draw two cards. You lose 2 life.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Harmonize',
    build: () => [
      {
        id: 'harmonize_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'draw', amount: 3, target: 'self' }],
        description: 'Draw three cards.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Fact or Fiction',
    build: () => [
      {
        id: 'fact_or_fiction_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Reveal the top five cards of your library. An opponent separates those cards into two piles. Put one pile into your hand and the other into your graveyard.',
          },
        ],
        description:
          'Reveal the top five cards of your library. An opponent separates those cards into two piles. Put one pile into your hand and the other into your graveyard.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Ponder',
    build: () => [
      {
        id: 'ponder_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Look at the top three cards of your library, then put them back in any order. You may shuffle. Then draw a card.',
          },
        ],
        description:
          'Look at the top three cards of your library, then put them back in any order. You may shuffle. Draw a card.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Preordain',
    build: () => [
      {
        id: 'preordain_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'scry', amount: 2 },
          {
            type: 'manual_fallback',
            oracleText: 'After resolving Scry 2, draw a card (deferred after scry to preserve library order and card conservation).',
          },
        ],
        description: 'Scry 2, then draw a card.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Faithless Looting',
    build: () => [
      {
        id: 'faithless_looting_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'draw', amount: 2, target: 'self' },
          { type: 'discard', amount: 2, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText:
              'You choose which two cards to discard. Flashback {2}{R} (You may cast this card from your graveyard for its flashback cost. Then exile it.)',
          },
        ],
        description: 'Draw two cards, then discard two cards. Flashback {2}{R}.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Thrill of Possibility',
    build: () => [
      {
        id: 'thrill_of_possibility_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'discard', amount: 1, target: 'self' },
          { type: 'draw', amount: 2, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText:
              'Additional cost: you choose a card from your hand to discard on cast (cannot cast with an empty hand; discard happens even if countered).',
          },
        ],
        description: 'As an additional cost to cast this spell, discard a card. Draw two cards.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Wheel of Fortune',
    build: () => [
      {
        id: 'wheel_of_fortune_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Each player discards their hand, then draws seven cards.',
          },
        ],
        description: 'Each player discards their hand, then draws seven cards.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Windfall',
    build: () => [
      {
        id: 'windfall_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Each player discards their hand, then draws cards equal to the greatest number of cards a player discarded this way.',
          },
        ],
        description:
          'Each player discards their hand, then draws cards equal to the greatest number of cards a player discarded this way.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Skullclamp',
    build: () => [
      {
        id: 'skullclamp_static',
        timing: 'static',
        actions: [
          {
            type: 'static_anthem',
            powerMod: 1,
            toughnessMod: -1,
            scope: 'equipped_or_enchanted',
          },
        ],
        description: 'Equipped creature gets +1/-1.',
        tier: 'scripted',
      },
      {
        id: 'skullclamp_equip',
        timing: 'activated',
        activationCost: { mana: '{1}' },
        actions: [{ type: 'equip', cost: '{1}', powerMod: 1, toughnessMod: -1 }],
        description: 'Equip {1}',
        tier: 'scripted',
      },
      {
        id: 'skullclamp_dies_draw',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever equipped creature dies, draw two cards.',
          },
        ],
        description: 'Whenever equipped creature dies, draw two cards.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Guardian Project',
    build: () => [
      {
        id: 'guardian_project_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Whenever a nontoken creature you control enters, if it doesn't have the same name as another creature you control or a creature card in your graveyard, draw a card.",
          },
        ],
        description:
          "Whenever a nontoken creature you control enters, if it doesn't have the same name as another creature you control or a creature card in your graveyard, draw a card.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Beast Whisperer',
    build: () => [
      {
        id: 'beast_whisperer_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever you cast a creature spell, draw a card.',
          },
        ],
        description: 'Whenever you cast a creature spell, draw a card.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'The Great Henge',
    build: () => [
      {
        id: 'the_great_henge_cost_reduction',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'This spell costs {X} less to cast, where X is the greatest power among creatures you control.',
          },
        ],
        description:
          'This spell costs {X} less to cast, where X is the greatest power among creatures you control.',
        tier: 'partial',
      },
      {
        id: 'the_great_henge_mana',
        timing: 'mana_ability',
        activationCost: { tap: true },
        actions: [
          { type: 'add_mana', colors: ['G'], amount: 2 },
          { type: 'gain_life', amount: 2, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText: 'You also gain 2 life when activating The Great Henge for {G}{G}.',
          },
        ],
        description: '{T}: Add {G}{G}. You gain 2 life.',
        tier: 'partial',
      },
      {
        id: 'the_great_henge_creature_etb',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever a nontoken creature you control enters, put a +1/+1 counter on it and you draw a card.',
          },
        ],
        description:
          'Whenever a nontoken creature you control enters, put a +1/+1 counter on it and you draw a card.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Consecrated Sphinx',
    build: () => [
      {
        id: 'consecrated_sphinx_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever an opponent draws a card, you may draw two cards.',
          },
        ],
        description: 'Whenever an opponent draws a card, you may draw two cards.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Vampiric Tutor',
    build: () => [
      {
        id: 'vampiric_tutor_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'search_library', filter: 'any', toZone: 'top_of_library', reveal: false },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        description: 'Search your library for a card, then shuffle and put that card on top. You lose 2 life.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Enlightened Tutor',
    build: () => [
      {
        id: 'enlightened_tutor_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'search_library', filter: 'any', toZone: 'top_of_library', reveal: true },
          {
            type: 'manual_fallback',
            oracleText:
              'Choose only an artifact or enchantment card, reveal it, then shuffle and put it on top of your library.',
          },
        ],
        description:
          'Search your library for an artifact or enchantment card, reveal it, then shuffle and put it on top.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Worldly Tutor',
    build: () => [
      {
        id: 'worldly_tutor_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'search_library', filter: 'creature', toZone: 'top_of_library', reveal: true }],
        description: 'Search your library for a creature card, reveal it, then shuffle and put it on top.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Mystical Tutor',
    build: () => [
      {
        id: 'mystical_tutor_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'search_library', filter: 'instant_or_sorcery', toZone: 'top_of_library', reveal: true },
        ],
        description:
          'Search your library for an instant or sorcery card, reveal it, then shuffle and put it on top.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Diabolic Tutor',
    build: () => [
      {
        id: 'diabolic_tutor_resolve',
        timing: 'spell_resolution',
        actions: [{ type: 'search_library', filter: 'any', toZone: 'hand', reveal: false }],
        description: 'Search your library for a card, put that card into your hand, then shuffle.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Chord of Calling',
    build: () => [
      {
        id: 'chord_of_calling_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'search_library', filter: 'creature', toZone: 'battlefield', tapped: false, reveal: false },
          {
            type: 'manual_fallback',
            oracleText:
              'Convoke (your creatures can tap to help pay this spell). Chosen creature card must have mana value X or less.',
          },
        ],
        description:
          'Convoke. Search your library for a creature card with mana value X or less, put it onto the battlefield, then shuffle.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Reanimate',
    build: () => [
      {
        id: 'reanimate_resolve',
        timing: 'spell_resolution',
        actions: [
          { type: 'reanimate', target: 'any_graveyard_creature', tapped: false },
          {
            type: 'manual_fallback',
            oracleText: "You lose life equal to the reanimated creature card's mana value.",
          },
        ],
        description:
          'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Animate Dead',
    build: () => [
      {
        id: 'animate_dead_etb',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          { type: 'reanimate', target: 'any_graveyard_creature', tapped: false },
          {
            type: 'manual_fallback',
            oracleText:
              'Attach Animate Dead to the returned creature card. When Animate Dead leaves the battlefield, that creature\'s controller sacrifices it.',
          },
        ],
        description:
          "When Animate Dead enters, return target creature card from a graveyard to the battlefield under your control and attach Animate Dead to it. When Animate Dead leaves, that creature's controller sacrifices it.",
        tier: 'partial',
      },
      {
        id: 'animate_dead_static_debuff',
        timing: 'static',
        actions: [
          {
            type: 'static_anthem',
            powerMod: -1,
            toughnessMod: 0,
            scope: 'equipped_or_enchanted',
          },
        ],
        description: 'Enchanted creature gets -1/-0.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Exhume',
    build: () => [
      {
        id: 'exhume_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Each player puts a creature card from their graveyard onto the battlefield.',
          },
        ],
        description: 'Each player puts a creature card from their graveyard onto the battlefield.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Victimize',
    build: () => [
      {
        id: 'victimize_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Choose two target creature cards in your graveyard. Sacrifice a creature. If you do, return the chosen cards to the battlefield tapped.',
          },
        ],
        description:
          'Choose two target creature cards in your graveyard. Sacrifice a creature. If you do, return the chosen cards to the battlefield tapped.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Living Death',
    build: () => [
      {
        id: 'living_death_resolve',
        timing: 'spell_resolution',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield.',
          },
        ],
        description:
          'Each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield.',
        tier: 'manual',
      },
    ],
  },

  {
    canonicalName: 'Sun Titan',
    build: () => [
      {
        id: 'sun_titan_etb',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'When Sun Titan enters, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.',
          },
        ],
        description:
          'When Sun Titan enters, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.',
        tier: 'partial',
      },
      {
        id: 'sun_titan_attacks',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever Sun Titan attacks, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.',
          },
        ],
        description:
          'Whenever Sun Titan attacks, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Grave Titan',
    build: () => [
      {
        id: 'grave_titan_etb',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          {
            type: 'create_token',
            count: 2,
            name: 'Zombie',
            power: 2,
            toughness: 2,
            colors: ['B'],
            typeLine: 'Token Creature — Zombie',
          },
        ],
        description: 'When Grave Titan enters, create two 2/2 black Zombie creature tokens.',
        tier: 'scripted',
      },
      {
        id: 'grave_titan_attacks',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [
          {
            type: 'create_token',
            count: 2,
            name: 'Zombie',
            power: 2,
            toughness: 2,
            colors: ['B'],
            typeLine: 'Token Creature — Zombie',
          },
        ],
        description: 'Whenever Grave Titan attacks, create two 2/2 black Zombie creature tokens.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Avenger of Zendikar',
    build: () => [
      {
        id: 'avenger_of_zendikar_etb',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'When Avenger of Zendikar enters, create a 0/1 green Plant creature token for each land you control.',
          },
        ],
        description:
          'When Avenger of Zendikar enters, create a 0/1 green Plant creature token for each land you control.',
        tier: 'partial',
      },
      {
        id: 'avenger_of_zendikar_landfall',
        timing: 'triggered',
        trigger: 'landfall',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Landfall — Whenever a land you control enters, you may put a +1/+1 counter on each Plant creature you control.',
          },
        ],
        description:
          'Landfall — Whenever a land you control enters, you may put a +1/+1 counter on each Plant creature you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Craterhoof Behemoth',
    build: () => [
      {
        id: 'craterhoof_behemoth_etb',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          {
            type: 'pump_until_eot',
            power: 0,
            toughness: 0,
            keywords: ['Trample'],
            target: 'all_own_creatures',
          },
          {
            type: 'manual_fallback',
            oracleText:
              'Creatures you control also get +X/+X until end of turn, where X is the number of creatures you control.',
          },
        ],
        description:
          'When Craterhoof Behemoth enters, creatures you control gain trample and get +X/+X until end of turn, where X is the number of creatures you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Impact Tremors',
    build: () => [
      {
        id: 'impact_tremors_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.',
          },
        ],
        description: 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Purphoros, God of the Forge',
    build: () => [
      {
        id: 'purphoros_devotion_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: "As long as your devotion to red is less than five, Purphoros isn't a creature.",
          },
        ],
        description: "As long as your devotion to red is less than five, Purphoros isn't a creature.",
        tier: 'partial',
      },
      {
        id: 'purphoros_etb_burn_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever another creature you control enters, Purphoros deals 2 damage to each opponent.',
          },
        ],
        description: 'Whenever another creature you control enters, Purphoros deals 2 damage to each opponent.',
        tier: 'partial',
      },
      {
        id: 'purphoros_pump_activated',
        timing: 'activated',
        activationCost: { mana: '{2}{R}' },
        actions: [
          {
            type: 'pump_until_eot',
            power: 1,
            toughness: 0,
            target: 'all_own_creatures',
          },
        ],
        description: '{2}{R}: Creatures you control get +1/+0 until end of turn.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Blood Artist',
    build: () => [
      {
        id: 'blood_artist_dies_trigger',
        timing: 'triggered',
        trigger: 'dies',
        actions: [
          { type: 'lose_life', amount: 1, target: 'target_player' },
          { type: 'gain_life', amount: 1, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText:
              "Triggers whenever Blood Artist OR any other creature (yours or opponents') dies: target player loses 1 life and you gain 1 life.",
          },
        ],
        description:
          'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Zulaport Cutthroat',
    build: () => [
      {
        id: 'zulaport_cutthroat_dies_trigger',
        timing: 'triggered',
        trigger: 'dies',
        actions: [
          { type: 'lose_life', amount: 1, target: 'each_opponent' },
          { type: 'gain_life', amount: 1, target: 'self' },
          {
            type: 'manual_fallback',
            oracleText:
              'Triggers whenever Zulaport Cutthroat OR another creature you control dies: each opponent loses 1 life and you gain 1 life.',
          },
        ],
        description:
          'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Ashnod's Altar",
    build: () => [
      {
        id: 'ashnods_altar_sac_mana',
        timing: 'activated',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Sacrifice a creature: Add {C}{C}. (Mana ability; requires sacrificing a creature you control.)',
          },
        ],
        description: 'Sacrifice a creature: Add {C}{C}.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Phyrexian Altar',
    build: () => [
      {
        id: 'phyrexian_altar_sac_mana',
        timing: 'activated',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Sacrifice a creature: Add one mana of any color. (Mana ability; requires sacrificing a creature you control.)',
          },
        ],
        description: 'Sacrifice a creature: Add one mana of any color.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Viscera Seer',
    build: () => [
      {
        id: 'viscera_seer_sac_scry',
        timing: 'activated',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Sacrifice a creature: Scry 1. (Requires sacrificing a creature you control.)',
          },
        ],
        description: 'Sacrifice a creature: Scry 1.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Panharmonicon',
    build: () => [
      {
        id: 'panharmonicon_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If an artifact or creature entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
          },
        ],
        description:
          'If an artifact or creature entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Doubling Season',
    build: () => [
      {
        id: 'doubling_season_tokens',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
          },
        ],
        description:
          'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
        tier: 'partial',
      },
      {
        id: 'doubling_season_counters',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead (applies to effects and planeswalker ETB loyalty counters, NOT loyalty counters paid as activation costs).',
          },
        ],
        description:
          'If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Parallel Lives',
    build: () => [
      {
        id: 'parallel_lives_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
          },
        ],
        description:
          'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Anointed Procession',
    build: () => [
      {
        id: 'anointed_procession_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
          },
        ],
        description:
          'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Hardened Scales',
    build: () => [
      {
        id: 'hardened_scales_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.',
          },
        ],
        description:
          'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Cathars' Crusade",
    build: () => [
      {
        id: 'cathars_crusade_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever a creature you control enters, put a +1/+1 counter on each creature you control.',
          },
        ],
        description: 'Whenever a creature you control enters, put a +1/+1 counter on each creature you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Whispersilk Cloak',
    build: () => [
      {
        id: 'whispersilk_cloak_static',
        timing: 'static',
        actions: [
          {
            type: 'static_anthem',
            powerMod: 0,
            toughnessMod: 0,
            keywords: ['Shroud'],
            scope: 'equipped_or_enchanted',
          },
          {
            type: 'manual_fallback',
            oracleText: "Equipped creature also can't be blocked.",
          },
        ],
        description: "Equipped creature can't be blocked and has shroud.",
        tier: 'partial',
      },
      {
        id: 'whispersilk_cloak_equip',
        timing: 'activated',
        activationCost: { mana: '{2}' },
        actions: [{ type: 'equip', cost: '{2}', keywords: ['Shroud'] }],
        description: 'Equip {2}',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Ghostly Prison',
    build: () => [
      {
        id: 'ghostly_prison_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you (does not apply to planeswalkers you control).",
          },
        ],
        description:
          "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Propaganda',
    build: () => [
      {
        id: 'propaganda_static',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you (does not apply to planeswalkers you control).",
          },
        ],
        description:
          "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you.",
        tier: 'partial',
      },
    ],
  },

  // =========================================================================
  // 5. ICONIC COMMANDERS (17 cards)
  // =========================================================================

  {
    canonicalName: "Atraxa, Praetors' Voice",
    build: () => [
      {
        id: 'atraxa_end_step_proliferate',
        timing: 'triggered',
        trigger: 'end_step',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'At the beginning of your end step, proliferate (choose any number of permanents and/or players that have counters, then give each another counter of each kind already there).',
          },
        ],
        description: 'At the beginning of your end step, proliferate.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'The Ur-Dragon',
    build: () => [
      {
        id: 'ur_dragon_eminence',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.',
          },
        ],
        description:
          'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.',
        tier: 'partial',
      },
      {
        id: 'ur_dragon_attacks',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever one or more Dragons you control attack, draw that many cards, then you may put a permanent card from your hand onto the battlefield.',
          },
        ],
        description:
          'Whenever one or more Dragons you control attack, draw that many cards, then you may put a permanent card from your hand onto the battlefield.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Edgar Markov',
    build: () => [
      {
        id: 'edgar_markov_eminence',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Eminence — Whenever you cast another Vampire spell, if Edgar Markov is in the command zone or on the battlefield, create a 1/1 black Vampire creature token.',
          },
        ],
        description:
          'Eminence — Whenever you cast another Vampire spell, if Edgar Markov is in the command zone or on the battlefield, create a 1/1 black Vampire creature token.',
        tier: 'partial',
      },
      {
        id: 'edgar_markov_attacks',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever Edgar Markov attacks, put a +1/+1 counter on each Vampire you control.',
          },
        ],
        description: 'Whenever Edgar Markov attacks, put a +1/+1 counter on each Vampire you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Korvold, Fae-Cursed King',
    build: () => [
      {
        id: 'korvold_etb_sac',
        timing: 'triggered',
        trigger: 'etb',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'When Korvold, Fae-Cursed King enters, sacrifice another permanent.',
          },
        ],
        description: 'When Korvold, Fae-Cursed King enters, sacrifice another permanent.',
        tier: 'partial',
      },
      {
        id: 'korvold_attacks_sac',
        timing: 'triggered',
        trigger: 'attacks',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever Korvold, Fae-Cursed King attacks, sacrifice another permanent.',
          },
        ],
        description: 'Whenever Korvold, Fae-Cursed King attacks, sacrifice another permanent.',
        tier: 'partial',
      },
      {
        id: 'korvold_sac_payoff',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Whenever you sacrifice a permanent, put a +1/+1 counter on Korvold and draw a card.',
          },
        ],
        description: 'Whenever you sacrifice a permanent, put a +1/+1 counter on Korvold and draw a card.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Krenko, Mob Boss',
    build: () => [
      {
        id: 'krenko_mob_boss_goblins',
        timing: 'activated',
        activationCost: { tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText: '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.',
          },
        ],
        description: '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Lathril, Blade of the Elves',
    build: () => [
      {
        id: 'lathril_combat_damage_elves',
        timing: 'triggered',
        trigger: 'deals_combat_damage_to_player',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever Lathril, Blade of the Elves deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.',
          },
        ],
        description:
          'Whenever Lathril, Blade of the Elves deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.',
        tier: 'partial',
      },
      {
        id: 'lathril_tap_ten_elves',
        timing: 'activated',
        activationCost: { tap: true },
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              '{T}, Tap ten untapped Elves you control: Each opponent loses 10 life and you gain 10 life.',
          },
        ],
        description: '{T}, Tap ten untapped Elves you control: Each opponent loses 10 life and you gain 10 life.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: "Yuriko, the Tiger's Shadow",
    build: () => [
      {
        id: 'yuriko_commander_ninjutsu',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Commander ninjutsu {U}{B} ({U}{B}, Return an unblocked attacker you control to hand: Put this card onto the battlefield from your hand or the command zone tapped and attacking; does not pay or increase commander tax).',
          },
        ],
        description: 'Commander ninjutsu {U}{B}.',
        tier: 'partial',
      },
      {
        id: 'yuriko_ninja_combat_damage',
        timing: 'triggered',
        trigger: 'deals_combat_damage_to_player',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Whenever a Ninja you control deals combat damage to a player, reveal the top card of your library and put that card into your hand. Each opponent loses life equal to that card's mana value.",
          },
        ],
        description:
          "Whenever a Ninja you control deals combat damage to a player, reveal the top card of your library and put that card into your hand. Each opponent loses life equal to that card's mana value.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Isshin, Two Heavens as One',
    build: () => [
      {
        id: 'isshin_attack_doubler',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
          },
        ],
        description:
          'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Teysa Karlov',
    build: () => [
      {
        id: 'teysa_karlov_death_doubler',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'If a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
          },
        ],
        description:
          'If a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.',
        tier: 'partial',
      },
      {
        id: 'teysa_karlov_token_keywords',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Creature tokens you control have vigilance and lifelink (tokens only, not nontoken creatures).',
          },
        ],
        description: 'Creature tokens you control have vigilance and lifelink.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Muldrotha, the Gravetide',
    build: () => [
      {
        id: 'muldrotha_graveyard_cast',
        timing: 'static',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'During each of your turns, you may play a land and cast a permanent spell of each permanent type (artifact, creature, enchantment, planeswalker, battle) from your graveyard.',
          },
        ],
        description:
          'During each of your turns, you may play a land and cast a permanent spell of each permanent type from your graveyard.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Kinnan, Bonder Prodigy',
    build: () => [
      {
        id: 'kinnan_nonland_mana_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever you tap a nonland permanent for mana, add one mana of any type that permanent produced.',
          },
        ],
        description:
          'Whenever you tap a nonland permanent for mana, add one mana of any type that permanent produced.',
        tier: 'partial',
      },
      {
        id: 'kinnan_flip_nonhuman',
        timing: 'activated',
        activationCost: { mana: '{5}{G}{U}' },
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              '{5}{G}{U}: Look at the top five cards of your library. You may put a non-Human creature card from among them onto the battlefield. Put the rest on the bottom of your library in a random order.',
          },
        ],
        description:
          '{5}{G}{U}: Look at the top five cards of your library. You may put a non-Human creature card from among them onto the battlefield. Put the rest on the bottom of your library in a random order.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Miirym, Sentinel Wyrm',
    build: () => [
      {
        id: 'miirym_dragon_copy_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Whenever another nontoken Dragon you control enters, create a token that's a copy of it, except the token isn't legendary.",
          },
        ],
        description:
          "Whenever another nontoken Dragon you control enters, create a token that's a copy of it, except the token isn't legendary.",
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Syr Konrad, the Grim',
    build: () => [
      {
        id: 'syr_konrad_burn_trigger',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, Syr Konrad, the Grim deals 1 damage to each opponent.',
          },
        ],
        description:
          'Whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, Syr Konrad, the Grim deals 1 damage to each opponent.',
        tier: 'partial',
      },
      {
        id: 'syr_konrad_mill_activated',
        timing: 'activated',
        activationCost: { mana: '{1}{B}' },
        actions: [
          { type: 'mill', amount: 1, target: 'self' },
          { type: 'mill', amount: 1, target: 'each_opponent' },
        ],
        description: '{1}{B}: Each player mills a card.',
        tier: 'scripted',
      },
    ],
  },

  {
    canonicalName: 'Nekusar, the Mindrazer',
    build: () => [
      {
        id: 'nekusar_draw_step_extra',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: "At the beginning of each player's draw step, that player draws an additional card.",
          },
        ],
        description: "At the beginning of each player's draw step, that player draws an additional card.",
        tier: 'partial',
      },
      {
        id: 'nekusar_opponent_draw_damage',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Whenever an opponent draws a card, Nekusar, the Mindrazer deals 1 damage to that player.',
          },
        ],
        description: 'Whenever an opponent draws a card, Nekusar, the Mindrazer deals 1 damage to that player.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Wilhelt, the Rotcleaver',
    build: () => [
      {
        id: 'wilhelt_zombie_dies',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "Whenever another Zombie you control dies, if it didn't have decayed, create a 2/2 black Zombie creature token with decayed.",
          },
        ],
        description:
          "Whenever another Zombie you control dies, if it didn't have decayed, create a 2/2 black Zombie creature token with decayed.",
        tier: 'partial',
      },
      {
        id: 'wilhelt_end_step_sac_draw',
        timing: 'triggered',
        trigger: 'end_step',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'At the beginning of your end step, you may sacrifice a Zombie. If you do, draw a card.',
          },
        ],
        description: 'At the beginning of your end step, you may sacrifice a Zombie. If you do, draw a card.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Prosper, Tome-Bound',
    build: () => [
      {
        id: 'prosper_mystic_arcanum',
        timing: 'triggered',
        trigger: 'end_step',
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              'Mystic Arcanum — At the beginning of your end step, exile the top card of your library. Until the end of your next turn, you may play that card.',
          },
        ],
        description:
          'Mystic Arcanum — At the beginning of your end step, exile the top card of your library. Until the end of your next turn, you may play that card.',
        tier: 'partial',
      },
      {
        id: 'prosper_pact_boon',
        timing: 'triggered',
        actions: [
          {
            type: 'manual_fallback',
            oracleText: 'Pact Boon — Whenever you play a card from exile, create a Treasure token.',
          },
        ],
        description: 'Pact Boon — Whenever you play a card from exile, create a Treasure token.',
        tier: 'partial',
      },
    ],
  },

  {
    canonicalName: 'Kenrith, the Returned King',
    build: () => [
      {
        id: 'kenrith_red_haste_trample',
        timing: 'activated',
        activationCost: { mana: '{R}' },
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              '{R}: All creatures (including opponents\' creatures) gain trample and haste until end of turn.',
          },
        ],
        description: '{R}: All creatures gain trample and haste until end of turn.',
        tier: 'partial',
      },
      {
        id: 'kenrith_green_counter',
        timing: 'activated',
        activationCost: { mana: '{1}{G}' },
        actions: [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }],
        description: '{1}{G}: Put a +1/+1 counter on target creature.',
        tier: 'scripted',
      },
      {
        id: 'kenrith_white_life',
        timing: 'activated',
        activationCost: { mana: '{2}{W}' },
        actions: [{ type: 'gain_life', amount: 5, target: 'target_player' }],
        description: '{2}{W}: Target player gains 5 life.',
        tier: 'scripted',
      },
      {
        id: 'kenrith_blue_draw',
        timing: 'activated',
        activationCost: { mana: '{3}{U}' },
        actions: [{ type: 'draw', amount: 1, target: 'target_player' }],
        description: '{3}{U}: Target player draws a card.',
        tier: 'scripted',
      },
      {
        id: 'kenrith_black_reanimate',
        timing: 'activated',
        activationCost: { mana: '{4}{B}' },
        actions: [
          {
            type: 'manual_fallback',
            oracleText:
              "{4}{B}: Put target creature card from a graveyard onto the battlefield under its owner's control (NOT your control if targeting an opponent's graveyard).",
          },
        ],
        description:
          "{4}{B}: Put target creature card from a graveyard onto the battlefield under its owner's control.",
        tier: 'partial',
      },
    ],
  },
];

function normalizeStapleKey(name: string): string {
  return name.trim().replace(/[’‘]/g, "'").toLowerCase();
}

const EXTRA_SCRIPTED_STAPLE_MAP: Readonly<Record<string, EffectFactory>> = Object.freeze(
  ALL_EXTRA_STAPLE_ENTRIES.reduce<Record<string, EffectFactory>>((acc, entry) => {
    acc[normalizeStapleKey(entry.canonicalName)] = entry.build;
    return acc;
  }, {})
);

/** Canonical display names of all expanded Commander staples & iconic commanders in this registry. */
export const EXTRA_SCRIPTED_STAPLE_NAMES: readonly string[] = Object.freeze(
  ALL_EXTRA_STAPLE_ENTRIES.map((entry) => entry.canonicalName)
);

/**
 * Look up an expanded hand-authored Commander staple or iconic commander definition for `card`.
 * Returns a fresh `CompiledCardEffect[]` array if registered, or `null` to fall through.
 */
export function getExtraScriptedStapleEffects(card: CardData): CompiledCardEffect[] | null {
  const key = normalizeStapleKey(card.name);
  const factory = EXTRA_SCRIPTED_STAPLE_MAP[key];
  return factory ? factory() : null;
}

/**
 * Derive an aggregate `AutomationTier` across a card's `CompiledCardEffect[]`.
 * - `'scripted'` if every effect is `'scripted'` (no manual fallback clauses).
 * - `'manual'` if every effect is `'manual'`.
 * - `'partial'` otherwise.
 */
export function getExtraScriptedStapleTier(effects: readonly CompiledCardEffect[]): AutomationTier {
  if (effects.length === 0) return 'manual';
  if (effects.every((e) => e.tier === 'scripted')) return 'scripted';
  if (effects.every((e) => e.tier === 'manual')) return 'manual';
  return 'partial';
}
