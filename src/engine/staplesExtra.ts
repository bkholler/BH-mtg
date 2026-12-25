import type {
  AutomationTier,
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';

/**
 * Expanded hand-authored Commander staples & iconic commanders registry (176 cards).
 *
 * Design principles:
 * - Zero overlap with `src/engine/staples.ts` (all 75 core staples, Signets, Talismans, and Basics live there).
 * - Pure deterministic TypeScript with zero React, DOM, CSS, `fetch`, Firebase, or `Math.random` usage.
 * - Every `scripted_handler` ID executes genuine game-state transitions in `runtimeHandlers.ts`, `effects.ts`,
 *   `replacements.ts`, `layers.ts`, `combat.ts`, or `mana.ts` (zero fake badges, zero unhandled scriptIds).
 * - Off-battlefield zone-restricted abilities (Channel, Cycling, Commander Ninjutsu) strictly use
 *   `timing: 'static'` without `activationCost` so they are never falsely exposed on the battlefield.
 */

type EffectFactory = () => CompiledCardEffect[];

const sh = (scriptId: string): CompiledEffectAction => ({ type: 'scripted_handler', scriptId });

function manaEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string,
  activationCost: CompiledCardEffect['activationCost'] = { tap: true }
): CompiledCardEffect {
  return { id, timing: 'mana_ability', activationCost, actions, description, tier: 'scripted' };
}

function spellEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'spell_resolution', actions, description, tier: 'scripted' };
}

function actEff(
  id: string,
  activationCost: CompiledCardEffect['activationCost'],
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'activated', activationCost, actions, description, tier: 'scripted' };
}

function trigEff(
  id: string,
  trigger: TriggerCondition | undefined,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'triggered', trigger, actions, description, tier: 'scripted' };
}

function staticEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return { id, timing: 'static', actions, description, tier: 'scripted' };
}

function manualStaticEff(id: string, description: string): CompiledCardEffect {
  return {
    id,
    timing: 'static',
    actions: [{ type: 'manual_fallback', oracleText: description }],
    description,
    tier: 'manual',
  };
}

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
  const filter = `${typeA.toLowerCase()}_${typeB.toLowerCase()}`;
  return [
    actEff(
      `${spec.idSlug}_fetch`,
      { tap: true, life: 1, sacrificeSelf: true },
      [sh(`typed_search:${filter}:battlefield:untapped:1`)],
      `{T}, Pay 1 life, Sacrifice ${spec.canonicalName}: Search your library for a ${typeA} or ${typeB} card, put it onto the battlefield, then shuffle.`
    ),
  ];
}

function makeShocklandEffects(spec: ShocklandSpec): CompiledCardEffect[] {
  const [c1, c2] = spec.colors;
  return [
    manaEff(
      `${spec.idSlug}_mana`,
      [{ type: 'add_mana', colors: [c1, c2], amount: 1 }],
      `{T}: Add {${c1}} or {${c2}}.`
    ),
    staticEff(
      `${spec.idSlug}_shock_etb`,
      [sh('static_engine:shockland_etb')],
      `As ${spec.canonicalName} enters, you may pay 2 life. If you don't, it enters tapped.`
    ),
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
  ...FETCHLANDS.map((spec) => ({
    canonicalName: spec.canonicalName,
    build: () => makeFetchlandEffects(spec),
  })),
  ...SHOCKLANDS.map((spec) => ({
    canonicalName: spec.canonicalName,
    build: () => makeShocklandEffects(spec),
  })),

  {
    canonicalName: 'Exotic Orchard',
    build: () => [
      manaEff(
        'exotic_orchard_mana',
        [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        '{T}: Add one mana of any color that a land an opponent controls could produce.'
      ),
    ],
  },
  {
    canonicalName: 'City of Brass',
    build: () => [
      manaEff(
        'city_of_brass_mana',
        [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        '{T}: Add one mana of any color.'
      ),
      manualStaticEff(
        'city_of_brass_tapped_damage',
        'Whenever City of Brass becomes tapped (non-mana tap; tapping for mana deals 1 damage automatically via mana.ts), it deals 1 damage to you.'
      ),
    ],
  },
  {
    canonicalName: 'Mana Confluence',
    build: () => [
      manaEff(
        'mana_confluence_mana',
        [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        '{T}, Pay 1 life: Add one mana of any color.',
        { tap: true, life: 1 }
      ),
    ],
  },
  {
    canonicalName: 'Ancient Tomb',
    build: () => [
      manaEff(
        'ancient_tomb_mana',
        [
          { type: 'add_mana', colors: ['C'], amount: 2 },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        '{T}: Add {C}{C}. Ancient Tomb deals 2 damage to you.'
      ),
    ],
  },
  {
    canonicalName: 'Bojuka Bog',
    build: () => [
      manaEff('bojuka_bog_mana', [{ type: 'add_mana', colors: ['B'], amount: 1 }], 'Bojuka Bog enters tapped. {T}: Add {B}.'),
      trigEff('bojuka_bog_etb', 'etb', [sh('exile_graveyard:target_player')], "When Bojuka Bog enters, exile target player's graveyard."),
    ],
  },
  {
    canonicalName: 'Strip Mine',
    build: () => [
      manaEff('strip_mine_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('strip_mine_destroy_land', { tap: true, sacrificeSelf: true }, [sh('destroy_bonus:land:none')], '{T}, Sacrifice Strip Mine: Destroy target land.'),
    ],
  },
  {
    canonicalName: 'Ghost Quarter',
    build: () => [
      manaEff('ghost_quarter_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff(
        'ghost_quarter_destroy_land',
        { tap: true, sacrificeSelf: true },
        [sh('destroy_bonus:land:basic_untapped')],
        '{T}, Sacrifice Ghost Quarter: Destroy target land. Its controller may search their library for a basic land card, put it onto the battlefield, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Field of the Dead',
    build: () => [
      manaEff('field_of_the_dead_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], 'Field of the Dead enters tapped. {T}: Add {C}.'),
      trigEff(
        'field_of_the_dead_landfall',
        'etb',
        [sh('field_of_the_dead_trigger')],
        'Whenever Field of the Dead or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.'
      ),
    ],
  },
  {
    canonicalName: "Rogue's Passage",
    build: () => [
      manaEff('rogues_passage_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('rogues_passage_unblockable', { mana: '{4}', tap: true }, [sh('cant_be_blocked_eot')], "{4}, {T}: Target creature can't be blocked this turn."),
    ],
  },
  {
    canonicalName: 'Urborg, Tomb of Yawgmoth',
    build: () => [
      staticEff('urborg_layer4_swamps', [sh('static_engine:urborg_swamps')], 'Each land is a Swamp in addition to its other land types.'),
      manaEff('urborg_swamp_mana', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
    ],
  },
  {
    canonicalName: 'Yavimaya, Cradle of Growth',
    build: () => [
      staticEff('yavimaya_layer4_forests', [sh('static_engine:yavimaya_forests')], 'Each land is a Forest in addition to its other land types.'),
      manaEff('yavimaya_forest_mana', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
    ],
  },
  {
    canonicalName: 'Cabal Coffers',
    build: () => [
      manaEff('cabal_coffers_mana', [sh('dynamic_mana:cabal_coffers')], '{2}, {T}: Add {B} for each Swamp you control.', { mana: '{2}', tap: true }),
    ],
  },
  {
    canonicalName: 'Nykthos, Shrine to Nyx',
    build: () => [
      manaEff('nykthos_colorless_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('nykthos_devotion_mana', [sh('dynamic_mana:nykthos')], '{2}, {T}: Choose a color. Add an amount of mana of that color equal to your devotion to that color.', { mana: '{2}', tap: true }),
    ],
  },
  {
    canonicalName: "Gaea's Cradle",
    build: () => [
      manaEff('gaeas_cradle_mana', [sh('dynamic_mana:gaeas_cradle')], '{T}: Add {G} for each creature you control.'),
    ],
  },
  {
    canonicalName: 'Vault of the Archangel',
    build: () => [
      manaEff('vault_of_the_archangel_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff(
        'vault_of_the_archangel_buff',
        { mana: '{2}{W}{B}', tap: true },
        [{ type: 'pump_until_eot', power: 0, toughness: 0, keywords: ['Deathtouch', 'Lifelink'], target: 'all_own_creatures' }],
        '{2}{W}{B}, {T}: Creatures you control gain deathtouch and lifelink until end of turn.'
      ),
    ],
  },
  {
    canonicalName: 'Kessig Wolf Run',
    build: () => [
      manaEff('kessig_wolf_run_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('kessig_wolf_run_pump', { mana: '{X}{R}{G}', tap: true }, [sh('kessig_wolf_run_pump')], '{X}{R}{G}, {T}: Target creature gets +X/+0 and gains trample until end of turn.'),
    ],
  },
  {
    canonicalName: "Alchemist's Refuge",
    build: () => [
      manaEff('alchemists_refuge_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('alchemists_refuge_flash', { mana: '{G}{U}', tap: true }, [sh('v4:alchemists_refuge_flash')], '{G}{U}, {T}: You may cast spells this turn as though they had flash.'),
    ],
  },
  {
    canonicalName: 'Boseiju, Who Endures',
    build: () => [
      manaEff('boseiju_who_endures_mana', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      staticEff(
        'boseiju_who_endures_channel',
        [sh('channel_boseiju')],
        'Channel — {1}{G}, Discard Boseiju, Who Endures: Destroy target artifact, enchantment, or nonbasic land an opponent controls. That player may search their library for a land card with a basic land type, put it onto the battlefield, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Otawara, Soaring City',
    build: () => [
      manaEff('otawara_soaring_city_mana', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      staticEff(
        'otawara_soaring_city_channel',
        [sh('channel_otawara')],
        "Channel — {3}{U}, Discard Otawara, Soaring City: Return target artifact, creature, enchantment, or planeswalker to its owner's hand."
      ),
    ],
  },

  // =========================================================================
  // 2. RAMP & MANA ROCKS / DORKS (31 cards)
  // =========================================================================
  {
    canonicalName: 'Mana Vault',
    build: () => [
      manaEff('mana_vault_mana', [{ type: 'add_mana', colors: ['C'], amount: 3 }], '{T}: Add {C}{C}{C}.'),
      staticEff('mana_vault_doesnt_untap', [sh('v4:static:ability:doesnt_untap')], "Mana Vault doesn't untap during your untap step."),
      trigEff('mana_vault_upkeep_untap', 'upkeep', [sh('v4:mana_vault_upkeep_untap')], 'At the beginning of your upkeep, you may pay {4}. If you do, untap Mana Vault.'),
      trigEff('mana_vault_draw_step_dmg', 'draw_step', [sh('v4:mana_vault_draw_damage')], 'At the beginning of your draw step, if Mana Vault is tapped, it deals 1 damage to you.'),
    ],
  },
  {
    canonicalName: 'Thought Vessel',
    build: () => [
      manaEff('thought_vessel_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}. You have no maximum hand size.'),
    ],
  },
  {
    canonicalName: "Commander's Sphere",
    build: () => [
      manaEff('commanders_sphere_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], "{T}: Add one mana of any color in your commander's color identity."),
      actEff('commanders_sphere_draw', { sacrificeSelf: true }, [{ type: 'draw', amount: 1, target: 'self' }], "Sacrifice Commander's Sphere: Draw a card."),
    ],
  },
  {
    canonicalName: 'Gilded Lotus',
    build: () => [
      manaEff('gilded_lotus_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 3, anyColor: true }], '{T}: Add three mana of any one color.'),
    ],
  },
  {
    canonicalName: 'Thran Dynamo',
    build: () => [
      manaEff('thran_dynamo_mana', [{ type: 'add_mana', colors: ['C'], amount: 3 }], '{T}: Add {C}{C}{C}.'),
    ],
  },
  {
    canonicalName: 'Worn Powerstone',
    build: () => [
      manaEff('worn_powerstone_mana', [{ type: 'add_mana', colors: ['C'], amount: 2 }], 'Worn Powerstone enters tapped. {T}: Add {C}{C}.'),
    ],
  },
  {
    canonicalName: 'Hedron Archive',
    build: () => [
      manaEff('hedron_archive_mana', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C}.'),
      actEff('hedron_archive_draw', { mana: '{2}', tap: true, sacrificeSelf: true }, [{ type: 'draw', amount: 2, target: 'self' }], '{2}, {T}, Sacrifice Hedron Archive: Draw two cards.'),
    ],
  },
  {
    canonicalName: 'Everflowing Chalice',
    build: () => [
      manaEff('everflowing_chalice_mana', [sh('dynamic_mana:add_c_2')], 'Multikicker {2}. Enters with a charge counter per kick. {T}: Add {C} for each charge counter on Everflowing Chalice.'),
    ],
  },
  {
    canonicalName: "Wayfarer's Bauble",
    build: () => [
      actEff(
        'wayfarers_bauble_ramp',
        { mana: '{2}', tap: true, sacrificeSelf: true },
        [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }],
        "{2}, {T}, Sacrifice Wayfarer's Bauble: Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle."
      ),
    ],
  },
  {
    canonicalName: 'Burnished Hart',
    build: () => [
      actEff(
        'burnished_hart_ramp',
        { mana: '{3}', sacrificeSelf: true },
        [{ type: 'ramp_basic_land', count: 2, tapped: true, toZone: 'battlefield' }],
        '{3}, Sacrifice Burnished Hart: Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: "Nature's Lore",
    build: () => [
      spellEff('natures_lore_resolve', [sh('typed_search:forest:battlefield:untapped:1')], 'Search your library for a Forest card, put that card onto the battlefield, then shuffle.'),
    ],
  },
  {
    canonicalName: 'Three Visits',
    build: () => [
      spellEff('three_visits_resolve', [sh('typed_search:forest:battlefield:untapped:1')], 'Search your library for a Forest card, put that card onto the battlefield, then shuffle.'),
    ],
  },
  {
    canonicalName: 'Skyshroud Claim',
    build: () => [
      spellEff('skyshroud_claim_resolve', [sh('typed_search:forest:battlefield:untapped:2')], 'Search your library for up to two Forest cards, put them onto the battlefield, then shuffle.'),
    ],
  },
  {
    canonicalName: 'Explosive Vegetation',
    build: () => [
      spellEff(
        'explosive_vegetation_resolve',
        [{ type: 'ramp_basic_land', count: 2, tapped: true, toZone: 'battlefield' }],
        'Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Migration Path',
    build: () => [
      spellEff(
        'migration_path_resolve',
        [{ type: 'ramp_basic_land', count: 2, tapped: true, toZone: 'battlefield' }],
        'Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle.'
      ),
      staticEff('migration_path_cycling', [sh('cycling:any:{2}')], 'Cycling {2} ({2}, Discard this card: Draw a card.)'),
    ],
  },
  {
    canonicalName: 'Harrow',
    build: () => [
      spellEff(
        'harrow_resolve',
        [
          { type: 'sacrifice', cardType: 'land', count: 1, target: 'self' },
          { type: 'ramp_basic_land', count: 2, tapped: false, toZone: 'battlefield' },
        ],
        'As an additional cost to cast this spell, sacrifice a land. Search your library for up to two basic land cards, put them onto the battlefield, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Crop Rotation',
    build: () => [
      spellEff(
        'crop_rotation_resolve',
        [
          { type: 'sacrifice', cardType: 'land', count: 1, target: 'self' },
          { type: 'search_library', filter: 'land', toZone: 'battlefield', tapped: false, reveal: false },
        ],
        'As an additional cost to cast this spell, sacrifice a land. Search your library for a land card, put that card onto the battlefield, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Elvish Mystic',
    build: () => [manaEff('elvish_mystic_mana', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.')],
  },
  {
    canonicalName: 'Fyndhorn Elves',
    build: () => [manaEff('fyndhorn_elves_mana', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.')],
  },
  {
    canonicalName: "Avacyn's Pilgrim",
    build: () => [manaEff('avacyns_pilgrim_mana', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.')],
  },
  {
    canonicalName: 'Elves of Deep Shadow',
    build: () => [
      manaEff(
        'elves_of_deep_shadow_mana',
        [
          { type: 'add_mana', colors: ['B'], amount: 1 },
          { type: 'lose_life', amount: 1, target: 'self' },
        ],
        '{T}: Add {B}. Elves of Deep Shadow deals 1 damage to you.'
      ),
    ],
  },
  {
    canonicalName: 'Noble Hierarch',
    build: () => [
      manaEff('noble_hierarch_mana', [{ type: 'add_mana', colors: ['G', 'W', 'U'], amount: 1 }], '{T}: Add {G}, {W}, or {U}.'),
      trigEff('noble_hierarch_exalted', 'attacks', [sh('exalted')], 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)'),
    ],
  },
  {
    canonicalName: 'Ignoble Hierarch',
    build: () => [
      manaEff('ignoble_hierarch_mana', [{ type: 'add_mana', colors: ['B', 'R', 'G'], amount: 1 }], '{T}: Add {B}, {R}, or {G}.'),
      trigEff('ignoble_hierarch_exalted', 'attacks', [sh('exalted')], 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)'),
    ],
  },
  {
    canonicalName: 'Delighted Halfling',
    build: () => [
      manaEff('delighted_halfling_colorless', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff(
        'delighted_halfling_legendary_mana',
        [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        "{T}: Add one mana of any color. Spend this mana only to cast a legendary spell, and that spell can't be countered."
      ),
    ],
  },
  {
    canonicalName: 'Bloom Tender',
    build: () => [manaEff('bloom_tender_mana', [sh('dynamic_mana:bloom_tender')], '{T}: For each color among permanents you control, add one mana of that color.')],
  },
  {
    canonicalName: 'Faeburrow Elder',
    build: () => [
      staticEff('faeburrow_elder_pt', [sh('static_engine:faeburrow_pt')], 'Faeburrow Elder gets +1/+1 for each color among permanents you control.'),
      manaEff('faeburrow_elder_mana', [sh('dynamic_mana:bloom_tender')], '{T}: For each color among permanents you control, add one mana of that color.'),
    ],
  },
  {
    canonicalName: 'Oracle of Mul Daya',
    build: () => [
      staticEff('oracle_of_mul_daya_extra_land', [{ type: 'extra_land_drop', amount: 1 }], 'You may play an additional land on each of your turns.'),
      staticEff('oracle_of_mul_daya_top_lands', [sh('static_engine:play_lands_top')], 'Play with the top card of your library revealed. You may play lands from the top of your library.'),
    ],
  },
  {
    canonicalName: 'Azusa, Lost but Seeking',
    build: () => [staticEff('azusa_extra_lands', [{ type: 'extra_land_drop', amount: 2 }], 'You may play two additional lands on each of your turns.')],
  },
  {
    canonicalName: 'Exploration',
    build: () => [staticEff('exploration_extra_land', [{ type: 'extra_land_drop', amount: 1 }], 'You may play an additional land on each of your turns.')],
  },
  {
    canonicalName: "Mirari's Wake",
    build: () => [
      staticEff('miraris_wake_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'own_creatures' }], 'Creatures you control get +1/+1.'),
      manualStaticEff('miraris_wake_mana_double', 'Whenever you tap a land for mana, add one mana of any type that land produced.'),
    ],
  },
  {
    canonicalName: "Smuggler's Share",
    build: () => [
      trigEff(
        'smugglers_share_end_step',
        'end_step',
        [sh('commander_effect:smugglers_share')],
        'At the beginning of each end step, draw a card for each opponent who drew two or more cards this turn, then create a Treasure token for each opponent who had two or more lands enter under their control this turn.'
      ),
    ],
  },

  // =========================================================================
  // 3. INTERACTION, COUNTERMAGIC, PROTECTION & WIPES (38 cards)
  // =========================================================================
  {
    canonicalName: 'Swan Song',
    build: () => [
      spellEff(
        'swan_song_resolve',
        [sh('counter_bonus:enchantment_instant_sorcery:bird')],
        'Counter target enchantment, instant, or sorcery spell. Its controller creates a 2/2 blue Bird creature token with flying.'
      ),
    ],
  },
  {
    canonicalName: 'Arcane Denial',
    build: () => [
      spellEff(
        'arcane_denial_resolve',
        [sh('counter_bonus:spell:arcane_denial')],
        "Counter target spell. Its controller may draw up to two cards at the beginning of the next turn's upkeep. You draw a card at the beginning of the next turn's upkeep."
      ),
    ],
  },
  {
    canonicalName: "An Offer You Can't Refuse",
    build: () => [
      spellEff(
        'an_offer_you_cant_refuse_resolve',
        [sh('counter_bonus:noncreature:two_treasures')],
        'Counter target noncreature spell. Its controller creates two Treasure tokens.'
      ),
    ],
  },
  {
    canonicalName: "Dovin's Veto",
    build: () => [
      spellEff('dovins_veto_resolve', [sh('counter_bonus:noncreature:uncounterable')], "This spell can't be countered. Counter target noncreature spell."),
    ],
  },
  {
    canonicalName: 'Mana Drain',
    build: () => [
      spellEff(
        'mana_drain_resolve',
        [sh('counter_bonus:spell:mana_drain')],
        "Counter target spell. At the beginning of your next main phase, add an amount of {C} equal to that spell's mana value."
      ),
    ],
  },
  {
    canonicalName: 'Force of Will',
    build: () => [
      spellEff(
        'force_of_will_resolve',
        [sh('counter_bonus:spell:alt_blue')],
        "You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost. Counter target spell."
      ),
    ],
  },
  {
    canonicalName: 'Force of Negation',
    build: () => [
      spellEff(
        'force_of_negation_resolve',
        [sh('counter_bonus:noncreature:exile')],
        "If it's not your turn, you may exile a blue card from your hand rather than pay this spell's mana cost. Counter target noncreature spell. If that spell is countered this way, exile it instead of putting it into its owner's graveyard."
      ),
    ],
  },
  {
    canonicalName: 'Fierce Guardianship',
    build: () => [
      spellEff(
        'fierce_guardianship_resolve',
        [{ type: 'counter_spell', target: 'target_noncreature_spell' }],
        'If you control a commander, you may cast this spell without paying its mana cost. Counter target noncreature spell.'
      ),
    ],
  },
  {
    canonicalName: 'Deflecting Swat',
    build: () => [
      spellEff(
        'deflecting_swat_resolve',
        [sh('deflecting_swat')],
        'If you control a commander, you may cast this spell without paying its mana cost. You may choose new targets for target spell or ability.'
      ),
    ],
  },
  {
    canonicalName: 'Heroic Intervention',
    build: () => [
      spellEff(
        'heroic_intervention_resolve',
        [sh('grant_eot:own_permanents:Hexproof+Indestructible:+0/+0')],
        'Permanents you control gain hexproof and indestructible until end of turn.'
      ),
    ],
  },
  {
    canonicalName: "Teferi's Protection",
    build: () => [
      spellEff(
        'teferis_protection_resolve',
        [sh('teferis_protection')],
        "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. Exile Teferi's Protection."
      ),
    ],
  },
  {
    canonicalName: 'Flawless Maneuver',
    build: () => [
      spellEff(
        'flawless_maneuver_resolve',
        [{ type: 'pump_until_eot', power: 0, toughness: 0, keywords: ['Indestructible'], target: 'all_own_creatures' }],
        'If you control a commander, you may cast this spell without paying its mana cost. Creatures you control gain indestructible until end of turn.'
      ),
    ],
  },
  {
    canonicalName: 'Boros Charm',
    build: () => [
      spellEff(
        'boros_charm_resolve',
        [sh('modal_default:boros_charm')],
        'Choose one — Boros Charm deals 4 damage to target player or planeswalker; OR permanents you control gain indestructible until end of turn; OR target creature gains double strike until end of turn.'
      ),
    ],
  },
  {
    canonicalName: 'Anguished Unmaking',
    build: () => [
      spellEff(
        'anguished_unmaking_resolve',
        [
          { type: 'exile', target: 'target_nonland_permanent' },
          { type: 'lose_life', amount: 3, target: 'self' },
        ],
        'Exile target nonland permanent. You lose 3 life.'
      ),
    ],
  },
  {
    canonicalName: "Assassin's Trophy",
    build: () => [
      spellEff(
        'assassins_trophy_resolve',
        [sh('destroy_bonus:opp_permanent:basic_untapped')],
        'Destroy target permanent an opponent controls. Its controller may search their library for a basic land card, put it onto the battlefield, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Despark',
    build: () => [
      spellEff('despark_resolve', [sh('exile_bonus:permanent_mv4:none')], 'Exile target permanent with mana value 4 or greater.'),
    ],
  },
  {
    canonicalName: 'Vindicate',
    build: () => [spellEff('vindicate_resolve', [{ type: 'destroy', target: 'target_permanent' }], 'Destroy target permanent.')],
  },
  {
    canonicalName: "Nature's Claim",
    build: () => [
      spellEff('natures_claim_resolve', [sh('destroy_bonus:artifact_or_enchantment:gain4')], 'Destroy target artifact or enchantment. Its controller gains 4 life.'),
    ],
  },
  {
    canonicalName: 'Krosan Grip',
    build: () => [
      spellEff('krosan_grip_resolve', [sh('destroy_bonus:artifact_or_enchantment:none')], 'Split second. Destroy target artifact or enchantment.'),
    ],
  },
  {
    canonicalName: 'Abrade',
    build: () => [
      spellEff('abrade_resolve', [sh('modal_default:abrade')], 'Choose one — Abrade deals 3 damage to target creature; OR destroy target artifact.'),
    ],
  },
  {
    canonicalName: 'Vandalblast',
    build: () => [
      spellEff('vandalblast_resolve', [sh('scaling:vandalblast:overload')], "Destroy target artifact you don't control. Overload {4}{R} (destroy each artifact you don't control)."),
    ],
  },
  {
    canonicalName: 'Reality Shift',
    build: () => [
      spellEff('reality_shift_resolve', [sh('exile_bonus:creature:manifest')], 'Exile target creature. Its controller manifests the top card of their library.'),
    ],
  },
  {
    canonicalName: 'Rapid Hybridization',
    build: () => [
      spellEff(
        'rapid_hybridization_resolve',
        [sh('destroy_bonus:creature:frog_lizard')],
        "Destroy target creature. It can't be regenerated. Its controller creates a 3/3 green Frog Lizard creature token."
      ),
    ],
  },
  {
    canonicalName: 'Pongify',
    build: () => [
      spellEff(
        'pongify_resolve',
        [sh('destroy_bonus:creature:ape')],
        "Destroy target creature. It can't be regenerated. Its controller creates a 3/3 green Ape creature token."
      ),
    ],
  },
  {
    canonicalName: 'Deadly Rollick',
    build: () => [
      spellEff(
        'deadly_rollick_resolve',
        [{ type: 'exile', target: 'target_creature' }],
        'If you control a commander, you may cast this spell without paying its mana cost. Exile target creature.'
      ),
    ],
  },
  {
    canonicalName: 'Toxic Deluge',
    build: () => [
      spellEff(
        'toxic_deluge_resolve',
        [sh('scaling:toxic_deluge:x')],
        'As an additional cost to cast this spell, pay X life. All creatures get -X/-X until end of turn.'
      ),
    ],
  },
  {
    canonicalName: 'Damnation',
    build: () => [spellEff('damnation_resolve', [{ type: 'destroy', target: 'all_creatures' }], "Destroy all creatures. They can't be regenerated.")],
  },
  {
    canonicalName: 'Farewell',
    build: () => [
      spellEff(
        'farewell_resolve',
        [sh('modal_default:farewell')],
        'Choose one or more — Exile all artifacts; Exile all creatures; Exile all enchantments; Exile all graveyards.'
      ),
    ],
  },
  {
    canonicalName: 'Austere Command',
    build: () => [
      spellEff(
        'austere_command_resolve',
        [sh('modal_default:austere_command')],
        'Choose two — Destroy all artifacts; Destroy all enchantments; Destroy all creatures with mana value 3 or less; Destroy all creatures with mana value 4 or greater.'
      ),
    ],
  },
  {
    canonicalName: 'Supreme Verdict',
    build: () => [spellEff('supreme_verdict_resolve', [{ type: 'destroy', target: 'all_creatures' }], "This spell can't be countered. Destroy all creatures.")],
  },
  {
    canonicalName: 'Vanquish the Horde',
    build: () => [
      spellEff(
        'vanquish_the_horde_resolve',
        [{ type: 'destroy', target: 'all_creatures' }],
        'This spell costs {1} less to cast for each creature on the battlefield. Destroy all creatures.'
      ),
    ],
  },
  {
    canonicalName: 'Merciless Eviction',
    build: () => [
      spellEff(
        'merciless_eviction_resolve',
        [sh('modal_default:merciless_eviction')],
        'Choose one — Exile all artifacts; Exile all creatures; Exile all enchantments; Exile all planeswalkers.'
      ),
    ],
  },
  {
    canonicalName: 'Terminate',
    build: () => [spellEff('terminate_resolve', [{ type: 'destroy', target: 'target_creature' }], "Destroy target creature. It can't be regenerated.")],
  },
  {
    canonicalName: 'Go for the Throat',
    build: () => [spellEff('go_for_the_throat_resolve', [sh('destroy_bonus:nonartifact_creature:none')], 'Destroy target nonartifact creature.')],
  },
  {
    canonicalName: 'Infernal Grasp',
    build: () => [
      spellEff(
        'infernal_grasp_resolve',
        [
          { type: 'destroy', target: 'target_creature' },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        'Destroy target creature. You lose 2 life.'
      ),
    ],
  },
  {
    canonicalName: 'Doom Blade',
    build: () => [spellEff('doom_blade_resolve', [sh('destroy_bonus:nonblack_creature:none')], 'Destroy target nonblack creature.')],
  },
  {
    canonicalName: 'Lightning Bolt',
    build: () => [spellEff('lightning_bolt_resolve', [{ type: 'deal_damage', amount: 3, target: 'any' }], 'Lightning Bolt deals 3 damage to any target.')],
  },
  {
    canonicalName: 'Chain Reaction',
    build: () => [
      spellEff('chain_reaction_resolve', [sh('scaling:chain_reaction:all_creatures')], 'Chain Reaction deals X damage to each creature, where X is the number of creatures on the battlefield.'),
    ],
  },

  // =========================================================================
  // 4. DRAW, TUTORS, GRAVEYARD & WINCONS (51 cards)
  // =========================================================================
  {
    canonicalName: 'Mystic Remora',
    build: () => [
      trigEff(
        'mystic_remora_cumulative_upkeep',
        'upkeep',
        [sh('v4:cumulative_upkeep:{1}')],
        'At the beginning of your upkeep, put an age counter on Mystic Remora, then sacrifice it unless you pay {1} for each age counter on it (Cumulative upkeep {1}).'
      ),
      trigEff('mystic_remora_draw_trigger', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent casts a noncreature spell, you may draw a card unless that player pays {4}.'),
    ],
  },
  {
    canonicalName: 'Esper Sentinel',
    build: () => [
      trigEff(
        'esper_sentinel_trigger',
        'cast_spell',
        [{ type: 'draw', amount: 1, target: 'self' }],
        "Whenever an opponent casts their first noncreature spell each turn, draw a card unless that player pays {X}, where X is Esper Sentinel's power. This ability triggers only once each turn."
      ),
    ],
  },
  {
    canonicalName: 'Sylvan Library',
    build: () => [
      trigEff(
        'sylvan_library_draw_step',
        'draw_step',
        [sh('sylvan_library_draw')],
        'At the beginning of your draw step, you may draw two additional cards. If you do, choose two cards in your hand drawn this turn. For each of those cards, pay 4 life or put the card on top of your library.'
      ),
    ],
  },
  {
    canonicalName: 'Phyrexian Arena',
    build: () => [
      trigEff(
        'phyrexian_arena_upkeep',
        'upkeep',
        [
          { type: 'draw', amount: 1, target: 'self' },
          { type: 'lose_life', amount: 1, target: 'self' },
        ],
        'At the beginning of your upkeep, you draw a card and you lose 1 life.'
      ),
    ],
  },
  {
    canonicalName: "Night's Whisper",
    build: () => [
      spellEff(
        'nights_whisper_resolve',
        [
          { type: 'draw', amount: 2, target: 'self' },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        'You draw two cards and you lose 2 life.'
      ),
    ],
  },
  {
    canonicalName: 'Sign in Blood',
    build: () => [
      spellEff(
        'sign_in_blood_resolve',
        [sh('sign_in_blood')],
        'Target player draws two cards and loses 2 life.'
      ),
    ],
  },
  {
    canonicalName: 'Read the Bones',
    build: () => [
      spellEff(
        'read_the_bones_resolve',
        [
          { type: 'lose_life', amount: 2, target: 'self' },
          sh('scry_then_draw:2:2'),
        ],
        'Scry 2, then draw two cards. You lose 2 life.'
      ),
    ],
  },
  {
    canonicalName: 'Harmonize',
    build: () => [spellEff('harmonize_resolve', [{ type: 'draw', amount: 3, target: 'self' }], 'Draw three cards.')],
  },
  {
    canonicalName: 'Fact or Fiction',
    build: () => [
      spellEff(
        'fact_or_fiction_resolve',
        [sh('look_top:5:2:graveyard:any')],
        'Reveal the top five cards of your library. An opponent separates those cards into two piles. Put one pile into your hand and the other into your graveyard.'
      ),
    ],
  },
  {
    canonicalName: 'Ponder',
    build: () => [
      spellEff('ponder_resolve', [sh('ponder_effect')], 'Look at the top three cards of your library, then put them back in any order. You may shuffle. Draw a card.'),
    ],
  },
  {
    canonicalName: 'Preordain',
    build: () => [spellEff('preordain_resolve', [sh('scry_then_draw:2:1')], 'Scry 2, then draw a card.')],
  },
  {
    canonicalName: 'Faithless Looting',
    build: () => [
      spellEff(
        'faithless_looting_resolve',
        [
          { type: 'draw', amount: 2, target: 'self' },
          { type: 'discard', amount: 2, target: 'self' },
        ],
        'Draw two cards, then discard two cards. Flashback {2}{R}.'
      ),
    ],
  },
  {
    canonicalName: 'Thrill of Possibility',
    build: () => [
      spellEff(
        'thrill_of_possibility_resolve',
        [
          { type: 'discard', amount: 1, target: 'self' },
          { type: 'draw', amount: 2, target: 'self' },
        ],
        'As an additional cost to cast this spell, discard a card. Draw two cards.'
      ),
    ],
  },
  {
    canonicalName: 'Wheel of Fortune',
    build: () => [spellEff('wheel_of_fortune_resolve', [sh('wheel:7')], 'Each player discards their hand, then draws seven cards.')],
  },
  {
    canonicalName: 'Windfall',
    build: () => [
      spellEff('windfall_resolve', [sh('wheel:windfall')], 'Each player discards their hand, then draws cards equal to the greatest number of cards a player discarded this way.'),
    ],
  },
  {
    canonicalName: 'Skullclamp',
    build: () => [
      staticEff('skullclamp_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: -1, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/-1.'),
      actEff('skullclamp_equip', { mana: '{1}' }, [{ type: 'equip', cost: '{1}', powerMod: 1, toughnessMod: -1 }], 'Equip {1}'),
      trigEff('skullclamp_dies_draw', 'dies', [{ type: 'draw', amount: 2, target: 'self' }], 'Whenever equipped creature dies, draw two cards.'),
    ],
  },
  {
    canonicalName: 'Guardian Project',
    build: () => [
      trigEff(
        'guardian_project_trigger',
        'etb',
        [sh('commander_effect:guardian_project_etb')],
        "Whenever a nontoken creature you control enters, if it doesn't have the same name as another creature you control or a creature card in your graveyard, draw a card."
      ),
    ],
  },
  {
    canonicalName: 'Beast Whisperer',
    build: () => [
      trigEff('beast_whisperer_trigger', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you cast a creature spell, draw a card.'),
    ],
  },
  {
    canonicalName: 'The Great Henge',
    build: () => [
      staticEff('the_great_henge_cost_reduction', [sh('static_engine:cost_reduction')], 'This spell costs {X} less to cast, where X is the greatest power among creatures you control.'),
      manaEff(
        'the_great_henge_mana',
        [
          { type: 'add_mana', colors: ['G'], amount: 2 },
          { type: 'gain_life', amount: 2, target: 'self' },
        ],
        '{T}: Add {G}{G}. You gain 2 life.'
      ),
      trigEff('the_great_henge_creature_etb', 'etb', [sh('commander_effect:great_henge_trigger')], 'Whenever a nontoken creature you control enters, put a +1/+1 counter on it and you draw a card.'),
    ],
  },
  {
    canonicalName: 'Consecrated Sphinx',
    build: () => [
      trigEff('consecrated_sphinx_trigger', 'draw_card', [{ type: 'draw', amount: 2, target: 'self' }], 'Whenever an opponent draws a card, you may draw two cards.'),
    ],
  },
  {
    canonicalName: 'Vampiric Tutor',
    build: () => [
      spellEff(
        'vampiric_tutor_resolve',
        [
          { type: 'search_library', filter: 'any', toZone: 'top_of_library', reveal: false },
          { type: 'lose_life', amount: 2, target: 'self' },
        ],
        'Search your library for a card, then shuffle and put that card on top. You lose 2 life.'
      ),
    ],
  },
  {
    canonicalName: 'Enlightened Tutor',
    build: () => [
      spellEff(
        'enlightened_tutor_resolve',
        [sh('typed_search:artifact_or_enchantment:top:untapped:1')],
        'Search your library for an artifact or enchantment card, reveal it, then shuffle and put it on top.'
      ),
    ],
  },
  {
    canonicalName: 'Worldly Tutor',
    build: () => [
      spellEff(
        'worldly_tutor_resolve',
        [{ type: 'search_library', filter: 'creature', toZone: 'top_of_library', reveal: true }],
        'Search your library for a creature card, reveal it, then shuffle and put it on top.'
      ),
    ],
  },
  {
    canonicalName: 'Mystical Tutor',
    build: () => [
      spellEff(
        'mystical_tutor_resolve',
        [{ type: 'search_library', filter: 'instant_or_sorcery', toZone: 'top_of_library', reveal: true }],
        'Search your library for an instant or sorcery card, reveal it, then shuffle and put it on top.'
      ),
    ],
  },
  {
    canonicalName: 'Diabolic Tutor',
    build: () => [
      spellEff(
        'diabolic_tutor_resolve',
        [{ type: 'search_library', filter: 'any', toZone: 'hand', reveal: false }],
        'Search your library for a card, put that card into your hand, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Chord of Calling',
    build: () => [
      spellEff(
        'chord_of_calling_resolve',
        [sh('typed_search:creature_mv_x:battlefield:untapped:1')],
        'Convoke. Search your library for a creature card with mana value X or less, put it onto the battlefield, then shuffle.'
      ),
    ],
  },
  {
    canonicalName: 'Reanimate',
    build: () => [
      spellEff('reanimate_resolve', [sh('reanimate_lose_life')], 'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.'),
    ],
  },
  {
    canonicalName: 'Animate Dead',
    build: () => [
      trigEff('animate_dead_etb', 'etb', [sh('animate_dead_etb')], "When Animate Dead enters, return target creature card from a graveyard to the battlefield under your control and attach Animate Dead to it."),
      staticEff('animate_dead_static_debuff', [{ type: 'static_anthem', powerMod: -1, toughnessMod: 0, scope: 'equipped_or_enchanted' }], 'Enchanted creature gets -1/-0.'),
    ],
  },
  {
    canonicalName: 'Exhume',
    build: () => [spellEff('exhume_resolve', [sh('reanimate_filtered:exhume_each:any:untapped:battlefield')], 'Each player puts a creature card from their graveyard onto the battlefield.')],
  },
  {
    canonicalName: 'Victimize',
    build: () => [
      spellEff('victimize_resolve', [sh('victimize')], 'Choose two target creature cards in your graveyard. Sacrifice a creature. If you do, return the chosen cards to the battlefield tapped.'),
    ],
  },
  {
    canonicalName: 'Living Death',
    build: () => [
      spellEff('living_death_resolve', [sh('living_death')], 'Each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield.'),
    ],
  },
  {
    canonicalName: 'Sun Titan',
    build: () => [
      trigEff('sun_titan_etb', 'etb', [sh('reanimate_filtered:permanent:3:untapped:battlefield')], 'When Sun Titan enters, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.'),
      trigEff('sun_titan_attacks', 'attacks', [sh('reanimate_filtered:permanent:3:untapped:battlefield')], 'Whenever Sun Titan attacks, you may return target permanent card with mana value 3 or less from your graveyard to the battlefield.'),
    ],
  },
  {
    canonicalName: 'Grave Titan',
    build: () => [
      trigEff('grave_titan_etb', 'etb', [{ type: 'create_token', count: 2, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' }], 'When Grave Titan enters, create two 2/2 black Zombie creature tokens.'),
      trigEff('grave_titan_attacks', 'attacks', [{ type: 'create_token', count: 2, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie' }], 'Whenever Grave Titan attacks, create two 2/2 black Zombie creature tokens.'),
    ],
  },
  {
    canonicalName: 'Avenger of Zendikar',
    build: () => [
      trigEff('avenger_of_zendikar_etb', 'etb', [sh('scaling:avenger_plants:own_lands')], 'When Avenger of Zendikar enters, create a 0/1 green Plant creature token for each land you control.'),
      trigEff('avenger_of_zendikar_landfall', 'landfall', [sh('avenger_plant_landfall')], 'Landfall — Whenever a land you control enters, you may put a +1/+1 counter on each Plant creature you control.'),
    ],
  },
  {
    canonicalName: 'Craterhoof Behemoth',
    build: () => [
      trigEff(
        'craterhoof_behemoth_etb',
        'etb',
        [sh('scaling:craterhoof:own_creatures')],
        'When Craterhoof Behemoth enters, creatures you control gain trample and get +X/+X until end of turn, where X is the number of creatures you control.'
      ),
    ],
  },
  {
    canonicalName: 'Impact Tremors',
    build: () => [
      trigEff('impact_tremors_trigger', 'etb', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever a creature you control enters, Impact Tremors deals 1 damage to each opponent.'),
    ],
  },
  {
    canonicalName: 'Purphoros, God of the Forge',
    build: () => [
      staticEff('purphoros_devotion_static', [sh('static_engine:devotion_not_creature')], "As long as your devotion to red is less than five, Purphoros isn't a creature."),
      trigEff('purphoros_etb_burn_trigger', 'etb', [{ type: 'deal_damage', amount: 2, target: 'each_opponent' }], 'Whenever another creature you control enters, Purphoros deals 2 damage to each opponent.'),
      actEff('purphoros_pump_activated', { mana: '{2}{R}' }, [{ type: 'pump_until_eot', power: 1, toughness: 0, target: 'all_own_creatures' }], '{2}{R}: Creatures you control get +1/+0 until end of turn.'),
    ],
  },
  {
    canonicalName: 'Blood Artist',
    build: () => [
      trigEff(
        'blood_artist_dies_trigger',
        'dies',
        [
          { type: 'lose_life', amount: 1, target: 'target_player' },
          { type: 'gain_life', amount: 1, target: 'self' },
        ],
        'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.'
      ),
    ],
  },
  {
    canonicalName: 'Zulaport Cutthroat',
    build: () => [
      trigEff(
        'zulaport_cutthroat_dies_trigger',
        'dies',
        [
          { type: 'lose_life', amount: 1, target: 'each_opponent' },
          { type: 'gain_life', amount: 1, target: 'self' },
        ],
        'Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.'
      ),
    ],
  },
  {
    canonicalName: "Ashnod's Altar",
    build: () => [actEff('ashnods_altar_sac_mana', undefined, [sh('altar_sac_mana:cc')], 'Sacrifice a creature: Add {C}{C}.')],
  },
  {
    canonicalName: 'Phyrexian Altar',
    build: () => [actEff('phyrexian_altar_sac_mana', undefined, [sh('altar_sac_mana:any')], 'Sacrifice a creature: Add one mana of any color.')],
  },
  {
    canonicalName: 'Viscera Seer',
    build: () => [actEff('viscera_seer_sac_scry', undefined, [sh('sac_creature_scry:1')], 'Sacrifice a creature: Scry 1.')],
  },
  {
    canonicalName: 'Panharmonicon',
    build: () => [
      staticEff('panharmonicon_static', [sh('static_engine:panharmonicon')], 'If an artifact or creature entering causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.'),
    ],
  },
  {
    canonicalName: 'Doubling Season',
    build: () => [
      staticEff('doubling_season_tokens', [sh('static_engine:doubling_season_tokens')], 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.'),
      staticEff('doubling_season_counters', [sh('static_engine:doubling_season_counters')], 'If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.'),
    ],
  },
  {
    canonicalName: 'Parallel Lives',
    build: () => [
      staticEff('parallel_lives_static', [sh('static_engine:parallel_lives')], 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.'),
    ],
  },
  {
    canonicalName: 'Anointed Procession',
    build: () => [
      staticEff('anointed_procession_static', [sh('static_engine:anointed_procession')], 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.'),
    ],
  },
  {
    canonicalName: 'Hardened Scales',
    build: () => [
      staticEff('hardened_scales_static', [sh('static_engine:hardened_scales')], 'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.'),
    ],
  },
  {
    canonicalName: "Cathars' Crusade",
    build: () => [
      trigEff('cathars_crusade_trigger', 'etb', [sh('cathars_crusade_trigger')], 'Whenever a creature you control enters, put a +1/+1 counter on each creature you control.'),
    ],
  },
  {
    canonicalName: 'Whispersilk Cloak',
    build: () => [
      staticEff(
        'whispersilk_cloak_static',
        [
          { type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Shroud'], scope: 'equipped_or_enchanted' },
          sh('static_engine:equipped_unblockable'),
        ],
        "Equipped creature can't be blocked and has shroud."
      ),
      actEff('whispersilk_cloak_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', keywords: ['Shroud'] }], 'Equip {2}'),
    ],
  },
  {
    canonicalName: 'Ghostly Prison',
    build: () => [
      staticEff('ghostly_prison_static', [sh('static_engine:ghostly_prison')], "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you."),
    ],
  },
  {
    canonicalName: 'Propaganda',
    build: () => [
      staticEff('propaganda_static', [sh('static_engine:propaganda')], "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you."),
    ],
  },

  // =========================================================================
  // 5. ICONIC COMMANDERS (17 cards)
  // =========================================================================
  {
    canonicalName: "Atraxa, Praetors' Voice",
    build: () => [trigEff('atraxa_end_step_proliferate', 'end_step', [sh('proliferate_all')], 'At the beginning of your end step, proliferate.')],
  },
  {
    canonicalName: 'The Ur-Dragon',
    build: () => [
      staticEff('ur_dragon_eminence', [sh('static_engine:cost_reduction')], 'Eminence — As long as The Ur-Dragon is in the command zone or on the battlefield, other Dragon spells you cast cost {1} less to cast.'),
      trigEff('ur_dragon_attacks', 'attacks', [sh('commander_effect:ur_dragon_attack')], 'Whenever one or more Dragons you control attack, draw that many cards, then you may put a permanent card from your hand onto the battlefield.'),
    ],
  },
  {
    canonicalName: 'Edgar Markov',
    build: () => [
      manualStaticEff('edgar_markov_eminence', 'Eminence — Whenever you cast another Vampire spell, if Edgar Markov is in the command zone or on the battlefield, create a 1/1 black Vampire creature token.'),
      trigEff('edgar_markov_attacks', 'attacks', [sh('commander_effect:edgar_counters')], 'Whenever Edgar Markov attacks, put a +1/+1 counter on each Vampire you control.'),
    ],
  },
  {
    canonicalName: 'Korvold, Fae-Cursed King',
    build: () => [
      trigEff('korvold_etb_sac', 'etb', [sh('commander_effect:korvold_sac')], 'When Korvold, Fae-Cursed King enters, sacrifice another permanent.'),
      trigEff('korvold_attacks_sac', 'attacks', [sh('commander_effect:korvold_sac')], 'Whenever Korvold, Fae-Cursed King attacks, sacrifice another permanent.'),
      trigEff('korvold_sac_payoff', 'sacrifice', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }, { type: 'draw', amount: 1, target: 'self' }], 'Whenever you sacrifice a permanent, put a +1/+1 counter on Korvold and draw a card.'),
    ],
  },
  {
    canonicalName: 'Krenko, Mob Boss',
    build: () => [
      actEff('krenko_mob_boss_goblins', { tap: true }, [sh('krenko_goblins')], '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.'),
    ],
  },
  {
    canonicalName: 'Lathril, Blade of the Elves',
    build: () => [
      trigEff('lathril_combat_damage_elves', 'deals_combat_damage_to_player', [sh('commander_effect:lathril_elves')], 'Whenever Lathril, Blade of the Elves deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.'),
      actEff('lathril_tap_ten_elves', { tap: true }, [sh('commander_effect:lathril_drain_10')], '{T}, Tap ten untapped Elves you control: Each opponent loses 10 life and you gain 10 life.'),
    ],
  },
  {
    canonicalName: "Yuriko, the Tiger's Shadow",
    build: () => [
      manualStaticEff('yuriko_commander_ninjutsu', 'Commander ninjutsu {U}{B}.'),
      trigEff('yuriko_ninja_combat_damage', 'deals_combat_damage_to_player', [sh('commander_effect:yuriko_flip')], "Whenever a Ninja you control deals combat damage to a player, reveal the top card of your library and put that card into your hand. Each opponent loses life equal to that card's mana value."),
    ],
  },
  {
    canonicalName: 'Isshin, Two Heavens as One',
    build: () => [
      staticEff('isshin_attack_doubler', [sh('static_engine:isshin_doubler')], 'If a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.'),
    ],
  },
  {
    canonicalName: 'Teysa Karlov',
    build: () => [
      staticEff('teysa_karlov_death_doubler', [sh('static_engine:teysa_doubler')], 'If a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.'),
      staticEff('teysa_karlov_token_keywords', [sh('static_engine:teysa_tokens')], 'Creature tokens you control have vigilance and lifelink.'),
    ],
  },
  {
    canonicalName: 'Muldrotha, the Gravetide',
    build: () => [
      manualStaticEff('muldrotha_graveyard_cast', 'During each of your turns, you may play a land and cast a permanent spell of each permanent type from your graveyard.'),
    ],
  },
  {
    canonicalName: 'Kinnan, Bonder Prodigy',
    build: () => [
      manualStaticEff('kinnan_nonland_mana_trigger', 'Whenever you tap a nonland permanent for mana, add one mana of any type that permanent produced.'),
      actEff('kinnan_flip_nonhuman', { mana: '{5}{G}{U}' }, [sh('commander_effect:kinnan_flip')], '{5}{G}{U}: Look at the top five cards of your library. You may put a non-Human creature card from among them onto the battlefield.'),
    ],
  },
  {
    canonicalName: 'Miirym, Sentinel Wyrm',
    build: () => [
      trigEff('miirym_dragon_copy_trigger', 'etb', [sh('v4:token_copy:target_creature:nonlegendary')], "Whenever another nontoken Dragon you control enters, create a token that's a copy of it, except the token isn't legendary."),
    ],
  },
  {
    canonicalName: 'Syr Konrad, the Grim',
    build: () => [
      trigEff('syr_konrad_burn_trigger', 'dies', [{ type: 'deal_damage', amount: 1, target: 'each_opponent' }], 'Whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, Syr Konrad, the Grim deals 1 damage to each opponent.'),
      actEff(
        'syr_konrad_mill_activated',
        { mana: '{1}{B}' },
        [
          { type: 'mill', amount: 1, target: 'self' },
          { type: 'mill', amount: 1, target: 'each_opponent' },
        ],
        '{1}{B}: Each player mills a card.'
      ),
    ],
  },
  {
    canonicalName: 'Nekusar, the Mindrazer',
    build: () => [
      trigEff('nekusar_draw_step_extra', 'draw_step', [sh('v4:draw:active_player:1')], "At the beginning of each player's draw step, that player draws an additional card."),
      trigEff('nekusar_opponent_draw_damage', 'draw_card', [sh('v4:damage:that_player:1')], 'Whenever an opponent draws a card, Nekusar, the Mindrazer deals 1 damage to that player.'),
    ],
  },
  {
    canonicalName: 'Wilhelt, the Rotcleaver',
    build: () => [
      trigEff('wilhelt_zombie_dies', 'dies', [{ type: 'create_token', count: 1, name: 'Zombie', power: 2, toughness: 2, colors: ['B'], typeLine: 'Token Creature — Zombie', keywords: ['Decayed'] }], "Whenever another Zombie you control dies, if it didn't have decayed, create a 2/2 black Zombie creature token with decayed."),
      trigEff('wilhelt_end_step_sac_draw', 'end_step', [sh('sac_zombie_draw:1')], 'At the beginning of your end step, you may sacrifice a Zombie. If you do, draw a card.'),
    ],
  },
  {
    canonicalName: 'Prosper, Tome-Bound',
    build: () => [
      trigEff('prosper_mystic_arcanum', 'end_step', [sh('impulse_draw:1')], 'Mystic Arcanum — At the beginning of your end step, exile the top card of your library. Until the end of your next turn, you may play that card.'),
      manualStaticEff('prosper_pact_boon', 'Pact Boon — Whenever you play a card from exile, create a Treasure token.'),
    ],
  },
  {
    canonicalName: 'Kenrith, the Returned King',
    build: () => [
      actEff('kenrith_red_haste_trample', { mana: '{R}' }, [sh('kenrith_all_haste_trample')], '{R}: All creatures gain trample and haste until end of turn.'),
      actEff('kenrith_green_counter', { mana: '{1}{G}' }, [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'target_creature' }], '{1}{G}: Put a +1/+1 counter on target creature.'),
      actEff('kenrith_white_life', { mana: '{2}{W}' }, [{ type: 'gain_life', amount: 5, target: 'target_player' }], '{2}{W}: Target player gains 5 life.'),
      actEff('kenrith_blue_draw', { mana: '{3}{U}' }, [{ type: 'draw', amount: 1, target: 'target_player' }], '{3}{U}: Target player draws a card.'),
      actEff('kenrith_black_reanimate', { mana: '{4}{B}' }, [sh('kenrith_reanimate_owner')], "{4}{B}: Put target creature card from a graveyard onto the battlefield under its owner's control."),
    ],
  },
];

function normalizeStapleKey(name: string): string {
  const s = name.trim().replace(/[’‘]/g, "'").toLowerCase();
  if (s.includes(' // ')) {
    const parts = s.split(' // ');
    if (parts.length === 2 && parts[0].trim() === parts[1].trim()) {
      return parts[0].trim();
    }
  }
  return s;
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
