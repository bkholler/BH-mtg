import type {
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';

/**
 * High-playrate EDHREC Top-500 Commander staples & bundled-deck staples registry.
 *
 * Pure deterministic TypeScript with zero React, DOM, CSS, `fetch`, Firebase, or `Math.random` usage.
 * Every `scripted_handler` ID executes real game-state transitions in `runtimeHandlers.ts`, `effects.ts`,
 * `mana.ts`, `replacements.ts`, `layers.ts`, or `combat.ts`.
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

// ---------------------------------------------------------------------------
// Data-Driven Land Cycles (Ravnica Bouncelands, Tainted Lands, Verge Lands)
// ---------------------------------------------------------------------------
const BOUNCELANDS: ReadonlyArray<[string, [ManaColor, ManaColor]]> = [
  ['Azorius Chancery', ['W', 'U']],
  ['Dimir Aqueduct', ['U', 'B']],
  ['Rakdos Carnarium', ['B', 'R']],
  ['Gruul Turf', ['R', 'G']],
  ['Selesnya Sanctuary', ['G', 'W']],
  ['Orzhov Basilica', ['W', 'B']],
  ['Izzet Boilerworks', ['U', 'R']],
  ['Golgari Rot Farm', ['B', 'G']],
  ['Boros Garrison', ['R', 'W']],
  ['Simic Growth Chamber', ['G', 'U']],
];

const TAINTED_LANDS: ReadonlyArray<[string, ManaColor]> = [
  ['Tainted Field', 'W'],
  ['Tainted Isle', 'U'],
  ['Tainted Peak', 'R'],
  ['Tainted Wood', 'G'],
];

const VERGE_LANDS: ReadonlyArray<[string, ManaColor, ManaColor]> = [
  ['Blazemire Verge', 'B', 'R'],
  ['Floodfarm Verge', 'W', 'U'],
  ['Gloomlake Verge', 'U', 'B'],
  ['Hushwood Verge', 'G', 'W'],
  ['Thornspire Verge', 'R', 'G'],
  ['Bleachbone Verge', 'B', 'W'],
  ['Riverpyre Verge', 'R', 'U'],
  ['Sunbillow Verge', 'W', 'R'],
  ['Wastewood Verge', 'G', 'B'],
  ['Willowrush Verge', 'U', 'G'],
];

const TRIBAL_ANY_COLOR_LANDS: readonly string[] = [
  'Cavern of Souls',
  'Secluded Courtyard',
  'Unclaimed Territory',
];

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

const TOP500_ENTRIES: ReadonlyArray<[string, EffectFactory]> = [
  // ---- Land Cycles ----
  ...BOUNCELANDS.map<[string, EffectFactory]>(([name, [c1, c2]]) => [
    name,
    () => [
      trigEff(`t5_${slug(name)}_etb`, 'etb', [sh('bounce_own_land_etb')], `When ${name} enters, return a land you control to its owner's hand.`),
      manaEff(`t5_${slug(name)}_mana`, [{ type: 'add_mana', colors: [c1, c2], amount: 2 }], `{T}: Add {${c1}}{${c2}}.`),
    ],
  ]),
  ...TAINTED_LANDS.map<[string, EffectFactory]>(([name, col]) => [
    name,
    () => [
      manaEff(`t5_${slug(name)}_c`, [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff(`t5_${slug(name)}_col`, [{ type: 'add_mana', colors: ['B', col], amount: 1 }], `{T}: Add {B} or {${col}}. Activate only if you control a Swamp.`),
    ],
  ]),
  ...VERGE_LANDS.map<[string, EffectFactory]>(([name, primary, secondary]) => [
    name,
    () => [
      manaEff(`t5_${slug(name)}_p`, [{ type: 'add_mana', colors: [primary], amount: 1 }], `{T}: Add {${primary}}.`),
      manaEff(`t5_${slug(name)}_s`, [{ type: 'add_mana', colors: [secondary], amount: 1 }], `{T}: Add {${secondary}}.`),
    ],
  ]),
  ...TRIBAL_ANY_COLOR_LANDS.map<[string, EffectFactory]>((name) => [
    name,
    () => [
      manaEff(`t5_${slug(name)}_c`, [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff(
        `t5_${slug(name)}_any`,
        [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }],
        '{T}: Add one mana of any color to cast a creature spell of the chosen type.'
      ),
    ],
  ]),

  // ---- High-Playrate Utility & Special Lands ----
  [
    'Path of Ancestry',
    () => [
      manaEff('t5_path_of_ancestry_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], "{T}: Add one mana of any color in your commander's color identity."),
    ],
  ],
  [
    'Fabled Passage',
    () => [
      actEff('t5_fabled_passage_fetch', { tap: true, sacrificeSelf: true }, [sh('typed_search:basic_land:battlefield:tapped:1:untap_if_4_lands')], '{T}, Sacrifice Fabled Passage: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle. Then if you control four or more lands, untap that land.'),
    ],
  ],
  [
    'Temple of the False God',
    () => [
      manaEff('t5_temple_false_god_mana', [{ type: 'add_mana', colors: ['C'], amount: 2 }], '{T}: Add {C}{C}. Activate only if you control five or more lands.'),
    ],
  ],
  [
    'War Room',
    () => [
      manaEff('t5_war_room_mana', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_war_room_draw', { mana: '{3}', tap: true }, [sh('war_room_draw')], '{3}, {T}, Pay life equal to the number of colors in your commanders\' color identity: Draw a card.'),
    ],
  ],
  [
    'Reflecting Pool',
    () => [
      manaEff('t5_reflecting_pool_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add one mana of any type that a land you control could produce.'),
    ],
  ],
  [
    'Mystic Sanctuary',
    () => [
      manaEff('t5_mystic_sanctuary_mana', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      trigEff('t5_mystic_sanctuary_etb', 'etb', [sh('reanimate_filtered:instant_or_sorcery:any:untapped:top_of_library')], 'When Mystic Sanctuary enters untapped, you may put target instant or sorcery card from your graveyard on top of your library.'),
    ],
  ],
  [
    'Gemstone Caverns',
    () => [
      manaEff('t5_gemstone_caverns_mana', [{ type: 'add_mana', colors: ['C', 'W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add {C} (or one mana of any color with a luck counter).'),
    ],
  ],
  [
    'Three Tree City',
    () => [
      manaEff('t5_three_tree_city_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t5_three_tree_city_scaled', [sh('dynamic_mana:three_tree_city')], '{2}, {T}: Add mana of the chosen color equal to creatures of chosen type.', { mana: '{2}', tap: true }),
    ],
  ],
  [
    'Command Beacon',
    () => [
      manaEff('t5_command_beacon_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_command_beacon_hand', { tap: true, sacrificeSelf: true }, [sh('command_beacon_etb_hand')], '{T}, Sacrifice Command Beacon: Put your commander into your hand from the command zone.'),
    ],
  ],
  [
    'Mosswort Bridge',
    () => [
      manaEff('t5_mosswort_bridge_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      trigEff('t5_mosswort_bridge_etb', 'etb', [sh('v4:hideaway:4')], 'Hideaway 4 — When Mosswort Bridge enters, look at the top four cards of your library, exile one face down, then put the rest on the bottom in a random order.'),
    ],
  ],
  [
    'Takenuma, Abandoned Mire',
    () => [
      manaEff('t5_takenuma_b', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
      staticEff('t5_takenuma_channel', [sh('reanimate_filtered:creature:any:untapped:hand')], 'Channel — {3}{B}, Discard Takenuma: Mill three cards, then return a creature or planeswalker card from your graveyard to your hand.'),
    ],
  ],
  [
    'Eiganjo, Seat of the Empire',
    () => [
      manaEff('t5_eiganjo_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.'),
      staticEff('t5_eiganjo_channel', [sh('channel_eiganjo')], 'Channel — {2}{W}, Discard Eiganjo: Deal 4 damage to target attacking or blocking creature.'),
    ],
  ],
  [
    "Inventors' Fair",
    () => [
      trigEff('t5_inventors_fair_upkeep', 'upkeep', [{ type: 'gain_life', amount: 1, target: 'self' }], 'At the beginning of your upkeep, if you control three or more artifacts, you gain 1 life.'),
      manaEff('t5_inventors_fair_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_inventors_fair_tutor', { mana: '{4}', tap: true, sacrificeSelf: true }, [sh('typed_search:artifact:hand:untapped:1')], '{4}, {T}, Sacrifice: Search your library for an artifact card, reveal it, put it into your hand, then shuffle.'),
    ],
  ],
  [
    'Spire of Industry',
    () => [
      manaEff('t5_spire_of_industry_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      manaEff('t5_spire_of_industry_any', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}, Pay 1 life: Add one mana of any color. Activate only if you control an artifact.', { tap: true, life: 1 }),
    ],
  ],
  [
    'Academy Ruins',
    () => [
      manaEff('t5_academy_ruins_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_academy_ruins_top', { mana: '{1}{U}', tap: true }, [sh('reanimate_filtered:artifact:any:untapped:top_of_library')], '{1}{U}, {T}: Put target artifact card from your graveyard on top of your library.'),
    ],
  ],
  [
    "Hall of Heliod's Generosity",
    () => [
      manaEff('t5_hall_heliod_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_hall_heliod_top', { mana: '{1}{W}', tap: true }, [sh('reanimate_filtered:enchantment:any:untapped:top_of_library')], '{1}{W}, {T}: Put target enchantment card from your graveyard on top of your library.'),
    ],
  ],
  [
    'Plaza of Heroes',
    () => [
      manaEff('t5_plaza_of_heroes_mana', [{ type: 'add_mana', colors: ['C', 'W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add {C} or one mana of any color among legendary permanents you control.'),
      actEff('t5_plaza_of_heroes_protect', { mana: '{3}', tap: true, sacrificeSelf: true }, [sh('grant_eot:own_creatures:Hexproof+Indestructible:+0/+0')], '{3}, {T}, Exile Plaza of Heroes: Target legendary creature gains hexproof and indestructible until end of turn.'),
    ],
  ],
  [
    "Bonders' Enclave",
    () => [
      manaEff('t5_bonders_enclave_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_bonders_enclave_draw', { mana: '{3}', tap: true }, [sh('draw_power_or_count:garruks_uprising_etb')], '{3}, {T}: Draw a card. Activate only if you control a creature with power 4 or greater.'),
    ],
  ],
  [
    'Minas Tirith',
    () => [
      manaEff('t5_minas_tirith_w', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.'),
      actEff('t5_minas_tirith_draw', { mana: '{1}{W}', tap: true }, [{ type: 'draw', amount: 1, target: 'self' }], '{1}{W}, {T}: Draw a card. Activate only if you attacked with two or more creatures this turn.'),
    ],
  ],
  [
    'Mistrise Village',
    () => [
      manaEff('t5_mistrise_village_u', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
      actEff('t5_mistrise_village_unc', { mana: '{U}', tap: true }, [sh('v4:next_spell_uncounterable')], "{U}, {T}: The next spell you cast this turn can't be countered."),
    ],
  ],
  [
    'Shifting Woodland',
    () => [
      manaEff('t5_shifting_woodland_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      actEff('t5_shifting_woodland_delirium', { mana: '{2}{G}{G}' }, [sh('v4:shifting_woodland_copy')], 'Delirium — {2}{G}{G}: Shifting Woodland becomes a copy of target permanent card in your graveyard until end of turn.'),
    ],
  ],
  [
    'Arena of Glory',
    () => [
      manaEff('t5_arena_of_glory_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
      manaEff('t5_arena_of_glory_exert', [{ type: 'add_mana', colors: ['R'], amount: 2 }], '{R}, {T}, Exert Arena of Glory: Add {R}{R}.', { mana: '{R}', tap: true }),
    ],
  ],
  [
    "Urza's Saga",
    () => [
      manaEff('t5_urzas_saga_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_urzas_saga_construct', { mana: '{2}', tap: true }, [sh('urzas_saga_construct')], '{2}, {T}: Create a 0/0 colorless Construct artifact creature token with +1/+1 per artifact you control.'),
      trigEff('saga_ch_3_urzas_saga', undefined, [sh('typed_search:saga_artifact_mv1:battlefield:untapped:1')], 'III — Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.'),
    ],
  ],

  // ---- MDFCs & Split Cards ----
  [
    'Sink into Stupor // Soporific Springs',
    () => [
      spellEff('t5_sink_into_stupor', [sh('bounce_filtered:spell_or_nonland')], "Return target spell or nonland permanent an opponent controls to its owner's hand."),
      manaEff('t5_soporific_springs', [{ type: 'add_mana', colors: ['U'], amount: 1 }], '{T}: Add {U}.'),
    ],
  ],
  [
    'Fell the Profane // Fell Mire',
    () => [
      spellEff('t5_fell_the_profane', [sh('destroy_bonus:creature_or_pw:none')], 'Destroy target creature or planeswalker.'),
      manaEff('t5_fell_mire', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
    ],
  ],
  [
    'Malakir Rebirth // Malakir Mire',
    () => [
      spellEff('t5_malakir_rebirth', [{ type: 'lose_life', amount: 2, target: 'self' }, sh('grant_eot:target_creature:Indestructible:+0/+0')], 'Choose target creature. You lose 2 life. Until end of turn, when that creature dies, return it tapped.'),
      manaEff('t5_malakir_mire', [{ type: 'add_mana', colors: ['B'], amount: 1 }], '{T}: Add {B}.'),
    ],
  ],
  [
    'Witch Enchanter // Witch-Blessed Meadow',
    () => [
      trigEff('t5_witch_enchanter_etb', 'etb', [sh('destroy_bonus:opp_artifact_or_enchantment:none')], 'When Witch Enchanter enters, destroy target artifact or enchantment an opponent controls.'),
      manaEff('t5_witch_blessed_meadow', [{ type: 'add_mana', colors: ['W'], amount: 1 }], '{T}: Add {W}.'),
    ],
  ],
  [
    'Bala Ged Recovery // Bala Ged Sanctuary',
    () => [
      spellEff('t5_bala_ged_recovery', [sh('reanimate_filtered:any:any:untapped:hand')], 'Return target card from your graveyard to your hand.'),
      manaEff('t5_bala_ged_sanctuary', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
    ],
  ],
  [
    'Disciple of Freyalise // Garden of Freyalise',
    () => [
      trigEff('t5_disciple_freyalise_etb', 'etb', [sh('sac_creature_draw:3')], 'When Disciple of Freyalise enters, you may sacrifice another creature. If you do, gain X life and draw X cards.'),
      manaEff('t5_garden_freyalise', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
    ],
  ],
  [
    'Birgi, God of Storytelling // Harnfel, Horn of Bounty',
    () => [
      trigEff('t5_birgi_cast', 'cast_spell', [{ type: 'add_mana', colors: ['R'], amount: 1 }], 'Whenever you cast a spell, add {R}.'),
    ],
  ],
  [
    'Valakut Awakening // Valakut Stoneforge',
    () => [
      spellEff('t5_valakut_awakening', [sh('commander_effect:valakut_awakening')], 'Put any number of cards from your hand on the bottom of your library, then draw that many cards plus one.'),
      manaEff('t5_valakut_stoneforge', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
    ],
  ],
  [
    'Wear // Tear',
    () => [
      spellEff('t5_wear_tear', [sh('destroy_bonus:artifact_or_enchantment:none')], 'Destroy target artifact or target enchantment.'),
    ],
  ],

  // ---- Top-525 Mana Rocks, Artifacts & Equipment ----
  [
    'The One Ring',
    () => [
      trigEff('t5_the_one_ring_etb', 'etb', [sh('the_one_ring_etb')], 'When The One Ring enters, if you cast it, you gain protection from everything until your next turn.'),
      trigEff('t5_the_one_ring_upkeep', 'upkeep', [sh('the_one_ring_upkeep')], 'At the beginning of your upkeep, you lose 1 life for each burden counter on The One Ring.'),
      actEff('t5_the_one_ring_draw', { tap: true }, [sh('the_one_ring_draw')], '{T}: Put a burden counter on The One Ring, then draw a card for each burden counter on it.'),
    ],
  ],
  [
    'Chrome Mox',
    () => [
      trigEff('t5_chrome_mox_etb', 'etb', [sh('v4:chrome_mox_imprint')], 'Imprint — When Chrome Mox enters, you may exile a nonartifact, nonland card from your hand.'),
      manaEff('t5_chrome_mox_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], 'Imprint. {T}: Add one mana of any of the exiled card\'s colors.'),
    ],
  ],
  [
    'Mox Amber',
    () => [
      manaEff('t5_mox_amber_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add one mana of any color among legendary creatures and planeswalkers you control.'),
    ],
  ],
  [
    'Mox Opal',
    () => [
      manaEff('t5_mox_opal_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], 'Metalcraft — {T}: Add one mana of any color. Activate only if you control three or more artifacts.'),
    ],
  ],
  [
    'Mox Diamond',
    () => [
      manaEff('t5_mox_diamond_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    ],
  ],
  [
    "Herald's Horn",
    () => [
      staticEff('t5_heralds_horn_cost', [sh('static_engine:cost_reduction')], 'Creature spells you cast of the chosen type cost {1} less to cast.'),
      trigEff('t5_heralds_horn_upkeep', 'upkeep', [sh('heralds_horn_upkeep')], 'At the beginning of your upkeep, look at the top card of your library. If it\'s a creature card of the chosen type, you may reveal it and put it into your hand.'),
    ],
  ],
  [
    'Patchwork Banner',
    () => [
      staticEff('t5_patchwork_banner_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'own_creatures' }], 'Creatures you control of the chosen type get +1/+1.'),
      manaEff('t5_patchwork_banner_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    ],
  ],
  [
    "Urza's Incubator",
    () => [
      staticEff('t5_urzas_incubator_cost', [sh('static_engine:cost_reduction')], 'Creature spells of the chosen type cost {2} less to cast.'),
    ],
  ],
  [
    "Vanquisher's Banner",
    () => [
      staticEff('t5_vanquishers_banner_anthem', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'own_creatures' }], 'Creatures you control of the chosen type get +1/+1.'),
      trigEff('t5_vanquishers_banner_draw', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever you cast a creature spell of the chosen type, draw a card.'),
    ],
  ],
  [
    'Idol of Oblivion',
    () => [
      actEff('t5_idol_of_oblivion_draw', { tap: true }, [{ type: 'draw', amount: 1, target: 'self' }], '{T}: Draw a card. Activate only if you created a token this turn.'),
      actEff('t5_idol_of_oblivion_eldrazi', { mana: '{8}', tap: true, sacrificeSelf: true }, [{ type: 'create_token', count: 1, name: 'Eldrazi', power: 10, toughness: 10, colors: [], typeLine: 'Token Creature — Eldrazi' }], '{8}, {T}, Sacrifice: Create a 10/10 colorless Eldrazi creature token.'),
    ],
  ],
  [
    "Sensei's Divining Top",
    () => [
      actEff('t5_senseis_top_look', { mana: '{1}' }, [{ type: 'scry', amount: 3 }], '{1}: Look at the top three cards of your library, then put them back in any order.'),
      actEff('t5_senseis_top_draw', { tap: true }, [sh('commander_effect:senseis_top_draw')], '{T}: Draw a card, then put Sensei\'s Divining Top on top of its owner\'s library.'),
    ],
  ],
  [
    "Bolas's Citadel",
    () => [
      manualStaticEff('t5_bolas_citadel_top', 'You may play lands and cast spells from the top of your library by paying life.'),
      actEff('t5_bolas_citadel_drain', { tap: true }, [sh('commander_effect:bolas_citadel_drain')], '{T}, Sacrifice ten nonland permanents: Each opponent loses 10 life.'),
    ],
  ],
  [
    'The Ozolith',
    () => [
      manualStaticEff('t5_the_ozolith_static', 'Whenever a creature you control leaves the battlefield, put its counters on The Ozolith; move them at beginning of combat.'),
    ],
  ],
  [
    'Cursed Mirror',
    () => [
      manaEff('t5_cursed_mirror_r', [{ type: 'add_mana', colors: ['R'], amount: 1 }], '{T}: Add {R}.'),
      manualStaticEff('t5_cursed_mirror_copy', 'As Cursed Mirror enters, you may have it become a copy of any creature until end of turn with haste.'),
    ],
  ],
  [
    'Mystic Forge',
    () => [
      manualStaticEff('t5_mystic_forge_top', 'You may cast artifact and colorless spells from the top of your library.'),
      actEff('t5_mystic_forge_exile', { tap: true, life: 1 }, [sh('commander_effect:necropotence_exile')], '{T}, Pay 1 life: Exile the top card of your library.'),
    ],
  ],
  [
    "Conjurer's Closet",
    () => [
      trigEff('t5_conjurers_closet_end', 'end_step', [sh('flicker_target_creature')], 'At the beginning of your end step, flicker target creature you control.'),
    ],
  ],
  [
    "Bender's Waterskin",
    () => [
      staticEff('t5_benders_waterskin_untap', [sh('static_engine:benders_waterskin_untap')], "Untap this artifact during each other player's untap step."),
      manaEff('t5_benders_waterskin_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], '{T}: Add one mana of any color.'),
    ],
  ],
  [
    'Maskwood Nexus',
    () => [
      staticEff('t5_maskwood_nexus_types', [sh('static_engine:all_creature_types')], 'Creatures you control are every creature type.'),
      actEff('t5_maskwood_nexus_token', { mana: '{3}', tap: true }, [{ type: 'create_token', count: 1, name: 'Shapeshifter', power: 2, toughness: 2, colors: ['U'], typeLine: 'Token Creature — Shapeshifter', keywords: ['Changeling'] }], '{3}, {T}: Create a 2/2 blue Shapeshifter creature token with changeling.'),
    ],
  ],
  [
    'Unwinding Clock',
    () => [
      manualStaticEff('t5_unwinding_clock_static', "Untap all artifacts you control during each other player's untap step."),
    ],
  ],
  [
    'Liquimetal Torque',
    () => [
      manaEff('t5_liquimetal_torque_c', [{ type: 'add_mana', colors: ['C'], amount: 1 }], '{T}: Add {C}.'),
      actEff('t5_liquimetal_torque_art', { tap: true }, [sh('v4:liquimetal_make_artifact')], '{T}: Target nonland permanent becomes an artifact in addition to its other types until end of turn.'),
    ],
  ],
  [
    'Wishclaw Talisman',
    () => [
      actEff('t5_wishclaw_tutor', { mana: '{1}', tap: true }, [{ type: 'search_library', filter: 'any', toZone: 'hand', reveal: false }], '{1}, {T}, Remove a wish counter: Search your library for a card, put it into your hand, then shuffle.'),
    ],
  ],
  [
    'Mithril Coat',
    () => [
      trigEff('t5_mithril_coat_etb', 'etb', [sh('v4:attach_self_to_target:own_legendary_creature')], 'When Mithril Coat enters, attach it to target legendary creature you control.'),
      staticEff('t5_mithril_coat_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Indestructible'], scope: 'equipped_or_enchanted' }], 'Flash. Indestructible. Equipped creature has indestructible.'),
      actEff('t5_mithril_coat_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', keywords: ['Indestructible'] }], 'Equip {3}'),
    ],
  ],
  [
    'Shadowspear',
    () => [
      staticEff('t5_shadowspear_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, keywords: ['Trample', 'Lifelink'], scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/+1 and has trample and lifelink.'),
      actEff('t5_shadowspear_strip', { mana: '{1}' }, [sh('commander_effect:shadowspear_strip')], '{1}: Permanents your opponents control lose hexproof and indestructible until end of turn.'),
      actEff('t5_shadowspear_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 1, toughnessMod: 1, keywords: ['Trample', 'Lifelink'] }], 'Equip {2}'),
    ],
  ],
  [
    'Blackblade Reforged',
    () => [
      staticEff('t5_blackblade_static', [sh('static_engine:blackblade_lands')], 'Equipped creature gets +1/+1 for each land you control.'),
      actEff('t5_blackblade_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}' }], 'Equip legendary creature {3}; Equip {7}'),
    ],
  ],
  [
    'Helm of the Host',
    () => [
      trigEff('t5_helm_of_the_host_combat', 'beginning_of_combat', [sh('v4:token_copy:equipped_creature:nonlegendary:haste')], 'At the beginning of combat on your turn, create a token that\'s a copy of equipped creature, except the token isn\'t legendary. That token gains haste.'),
      actEff('t5_helm_of_the_host_equip', { mana: '{5}' }, [{ type: 'equip', cost: '{5}' }], 'Equip {5}'),
    ],
  ],
  [
    "Commander's Plate",
    () => [
      staticEff('t5_commanders_plate_static', [{ type: 'static_anthem', powerMod: 3, toughnessMod: 3, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +3/+3 and protection from colors outside commander identity.'),
      actEff('t5_commanders_plate_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', powerMod: 3, toughnessMod: 3 }], 'Equip commander {3}; Equip {5}'),
    ],
  ],
  [
    'Sword of the Animist',
    () => [
      staticEff('t5_sword_animist_static', [{ type: 'static_anthem', powerMod: 1, toughnessMod: 1, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +1/+1.'),
      trigEff('t5_sword_animist_attacks', 'attacks', [{ type: 'ramp_basic_land', count: 1, tapped: true, toZone: 'battlefield' }], 'Whenever equipped creature attacks, search your library for a basic land card, put it onto the battlefield tapped, then shuffle.'),
      actEff('t5_sword_animist_equip', { mana: '{2}' }, [{ type: 'equip', cost: '{2}', powerMod: 1, toughnessMod: 1 }], 'Equip {2}'),
    ],
  ],
  [
    'Sunforger',
    () => [
      staticEff('t5_sunforger_static', [{ type: 'static_anthem', powerMod: 4, toughnessMod: 0, scope: 'equipped_or_enchanted' }], 'Equipped creature gets +4/+0.'),
      actEff('t5_sunforger_tutor', { mana: '{R}{W}' }, [sh('typed_search:instant_or_sorcery:hand:untapped:1')], '{R}{W}, Unattach Sunforger: Search your library for a red or white instant card with mana value 4 or less.'),
      actEff('t5_sunforger_equip', { mana: '{3}' }, [{ type: 'equip', cost: '{3}', powerMod: 4, toughnessMod: 0 }], 'Equip {3}'),
    ],
  ],

  // ---- Top-525 Enchantments & Auras ----
  [
    "Garruk's Uprising",
    () => [
      trigEff('t5_garruks_uprising_self_etb', 'etb', [sh('draw_power_or_count:garruks_uprising_etb')], 'When Garruk\'s Uprising enters, if you control a creature with power 4 or greater, draw a card.'),
      staticEff('t5_garruks_uprising_trample', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Trample'], scope: 'own_creatures' }], 'Creatures you control have trample.'),
      trigEff('t5_garruks_uprising_draw', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control with power 4 or greater enters, draw a card.'),
    ],
  ],
  [
    'Black Market Connections',
    () => [
      trigEff('t5_black_market_connections', 'precombat_main', [sh('black_market_connections')], 'At the beginning of your precombat main phase, choose one or more — Treasure (-1 life), Draw (-2 life), 3/2 Shapeshifter (-3 life).'),
    ],
  ],
  [
    'Wild Growth',
    () => [
      staticEff('t5_wild_growth', [sh('static_engine:wild_growth_mana')], 'Enchant land. Whenever enchanted land is tapped for mana, its controller adds an additional {G}.'),
    ],
  ],
  [
    'Utopia Sprawl',
    () => [
      staticEff('t5_utopia_sprawl', [sh('static_engine:utopia_sprawl_mana')], 'Enchant Forest. Whenever enchanted Forest is tapped for mana, its controller adds an additional mana of the chosen color.'),
    ],
  ],
  [
    'Rhythm of the Wild',
    () => [
      staticEff('t5_rhythm_of_the_wild', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Haste'], scope: 'own_creatures' }], 'Creature spells you control can\'t be countered. Nontoken creatures you control have riot.'),
    ],
  ],
  [
    'Authority of the Consuls',
    () => [
      staticEff('t5_authority_consuls_tap', [sh('static_engine:opp_creatures_tapped')], 'Creatures your opponents control enter tapped.'),
      trigEff('t5_authority_consuls_life', 'etb', [{ type: 'gain_life', amount: 1, target: 'self' }], 'Whenever a creature an opponent controls enters, you gain 1 life.'),
    ],
  ],
  [
    'Kindred Discovery',
    () => [
      trigEff('t5_kindred_discovery_choose', 'etb', [sh('v4:choose_majority_tribe')], 'When Kindred Discovery enters, choose a creature type.'),
      trigEff('t5_kindred_discovery_etb', 'etb', [sh('v4:draw_if_chosen_type')], 'Whenever a creature you control of the chosen type enters, draw a card.'),
      trigEff('t5_kindred_discovery_atk', 'attacks', [sh('v4:draw_if_chosen_type')], 'Whenever a creature you control of the chosen type attacks, draw a card.'),
    ],
  ],
  [
    'Land Tax',
    () => [
      trigEff('t5_land_tax_upkeep', 'upkeep', [sh('conditional_ramp:opp_more:3:untapped:hand')], 'At the beginning of your upkeep, if an opponent controls more lands than you, search your library for up to three basic land cards into your hand.'),
    ],
  ],
  [
    'Branching Evolution',
    () => [
      staticEff('t5_branching_evolution', [sh('static_engine:branching_evolution')], 'If one or more +1/+1 counters would be put on a creature you control, twice that many are put on it instead.'),
    ],
  ],
  [
    'Underworld Breach',
    () => [
      manualStaticEff('t5_underworld_breach', 'Each nonland card in your graveyard has escape.'),
    ],
  ],
  [
    'Unnatural Growth',
    () => [
      trigEff('t5_unnatural_growth_combat', 'beginning_of_combat', [sh('unnatural_growth_combat')], 'At the beginning of each combat, double the power and toughness of each creature you control until end of turn.'),
    ],
  ],
  [
    'Bident of Thassa',
    () => [
      trigEff('t5_bident_thassa_draw', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control deals combat damage to a player, you may draw a card.'),
      manualStaticEff('t5_bident_thassa_force', '{1}{U}, {T}: Creatures your opponents control attack this turn if able.'),
    ],
  ],
  [
    'Blind Obedience',
    () => [
      staticEff('t5_blind_obedience_tap', [sh('static_engine:blind_obedience')], 'Extort. Artifacts and creatures your opponents control enter tapped.'),
      trigEff('t5_blind_obedience_extort', 'cast_spell', [sh('extort')], 'Extort — Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.'),
    ],
  ],
  [
    'Necropotence',
    () => [
      manualStaticEff('t5_necropotence_skip', 'Skip your draw step.'),
      actEff('t5_necropotence_exile', { life: 1 }, [sh('commander_effect:necropotence_exile')], 'Pay 1 life: Exile the top card of your library face down; put it into your hand at end step.'),
    ],
  ],
  [
    'Ripples of Undeath',
    () => [
      trigEff('t5_ripples_undeath_main', 'precombat_main', [{ type: 'mill', amount: 3, target: 'self' }], 'At the beginning of your first main phase, mill three cards.'),
    ],
  ],
  [
    'Retreat to Coralhelm',
    () => [
      trigEff('t5_retreat_coralhelm', 'landfall', [sh('modal_default:retreat_to_coralhelm')], 'Landfall — Tap or untap target creature, or scry 1.'),
    ],
  ],
  [
    'Bastion of Remembrance',
    () => [
      trigEff('t5_bastion_etb', 'etb', [{ type: 'create_token', count: 1, name: 'Human Soldier', power: 1, toughness: 1, colors: ['W'], typeLine: 'Token Creature — Human Soldier' }], 'When Bastion of Remembrance enters, create a 1/1 white Human Soldier creature token.'),
      trigEff('t5_bastion_dies', 'dies', [{ type: 'lose_life', amount: 1, target: 'each_opponent' }, { type: 'gain_life', amount: 1, target: 'self' }], 'Whenever a creature you control dies, each opponent loses 1 life and you gain 1 life.'),
    ],
  ],
  [
    'Curiosity',
    () => [
      trigEff('t5_curiosity_draw', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever enchanted creature deals damage to an opponent, you may draw a card.'),
    ],
  ],
  [
    'Ophidian Eye',
    () => [
      trigEff('t5_ophidian_eye_draw', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Flash. Whenever enchanted creature deals damage to an opponent, you may draw a card.'),
    ],
  ],
  [
    'Thousand-Year Storm',
    () => [
      trigEff('t5_thousand_year_storm', 'cast_spell', [sh('v4:thousand_year_storm')], 'Whenever you cast an instant or sorcery spell, copy it for each other instant and sorcery spell you cast before it this turn.'),
    ],
  ],
  [
    'Arcane Bombardment',
    () => [
      trigEff('t5_arcane_bombardment', 'cast_spell', [sh('copy_target_spell')], 'Whenever you cast your first instant or sorcery spell each turn, exile one from your graveyard and copy all exiled cards. This ability triggers only once each turn.'),
    ],
  ],

  // ---- Top-525 Instants & Sorceries ----
  [
    "Jeska's Will",
    () => [spellEff('t5_jeskas_will', [sh('scaling:jeskas_will:max_opponent_hand')], "Choose one (or both with commander): Add {R} for each card in target opponent's hand; exile top 3 cards to play this turn.")],
  ],
  [
    'Return of the Wildspeaker',
    () => [spellEff('t5_return_wildspeaker', [sh('draw_power_or_count:highest_power')], 'Choose one — Draw cards equal to greatest power among non-Human creatures you control; or non-Human creatures you control get +3/+3 until EOT.')],
  ],
  [
    "Akroma's Will",
    () => [spellEff('t5_akromas_will', [sh('modal_default:akromas_will')], 'Choose one (or both with commander): Creatures you control gain flying, vigilance, double strike, lifelink, indestructible, and protection from all colors until EOT.')],
  ],
  [
    "Rishkar's Expertise",
    () => [spellEff('t5_rishkars_expertise', [sh('draw_power_or_count:highest_power')], 'Draw cards equal to the greatest power among creatures you control. You may cast a spell with mana value 5 or less from your hand without paying its mana cost.')],
  ],
  [
    'Growth Spiral',
    () => [spellEff('t5_growth_spiral', [{ type: 'draw', amount: 1, target: 'self' }, sh('put_land_from_hand')], 'Draw a card. You may put a land card from your hand onto the battlefield.')],
  ],
  [
    'Untimely Malfunction',
    () => [spellEff('t5_untimely_malfunction', [sh('modal_default:untimely_malfunction')], 'Choose one — Destroy target artifact; or redirect target spell/ability; or up to two creatures cannot block this turn.')],
  ],
  [
    'Inspiring Call',
    () => [spellEff('t5_inspiring_call', [sh('draw_power_or_count:inspiring_call')], 'Draw a card for each creature you control with a +1/+1 counter on it. Those creatures gain indestructible until end of turn.')],
  ],
  [
    'Finale of Devastation',
    () => [spellEff('t5_finale_devastation', [sh('typed_search:creature_mv_x:battlefield:untapped:1')], 'Search your library and/or graveyard for a creature card with mana value X or less and put it onto the battlefield.')],
  ],
  [
    'Rakdos Charm',
    () => [spellEff('t5_rakdos_charm', [sh('modal_default:rakdos_charm')], 'Choose one — Exile target player\'s graveyard; or destroy target artifact; or each creature deals 1 damage to its controller.')],
  ],
  [
    "Sevinne's Reclamation",
    () => [spellEff('t5_sevinnes_reclamation', [sh('reanimate_filtered:permanent:3:untapped:battlefield')], 'Return target permanent card with mana value 3 or less from your graveyard to the battlefield. Flashback {4}{W}.')],
  ],
  [
    'Damn',
    () => [spellEff('t5_damn', [{ type: 'destroy', target: 'target_creature' }], 'Destroy target creature. Overload {2}{W}{W}.')],
  ],
  [
    "Dawn's Truce",
    () => [spellEff('t5_dawns_truce', [sh('grant_eot:own_permanents:Hexproof+Indestructible:+0/+0')], 'Gift a card. Permanents you control gain hexproof (and indestructible if gift promised) until end of turn.')],
  ],
  [
    'Pact of Negation',
    () => [spellEff('t5_pact_of_negation', [{ type: 'counter_spell', target: 'target_spell' }], 'Counter target spell. At the beginning of your next upkeep, pay {3}{U}{U}.')],
  ],
  [
    'Shamanic Revelation',
    () => [spellEff('t5_shamanic_revelation', [sh('draw_power_or_count:shamanic_revelation')], 'Draw a card for each creature you control. Ferocious — Gain 4 life for each creature with power 4+.')],
  ],
  [
    'Silence',
    () => [spellEff('t5_silence', [sh('generic_utility_resolve')], 'Your opponents can\'t cast spells this turn.')],
  ],
  [
    'Dispatch',
    () => [spellEff('t5_dispatch', [sh('dispatch_tap_exile')], 'Tap target creature. Metalcraft — If you control three or more artifacts, exile it.')],
  ],
  [
    'Ephemerate',
    () => [spellEff('t5_ephemerate', [sh('flicker_target_creature')], 'Exile target creature you control, then return it to the battlefield. Rebound.')],
  ],
  [
    'Snakeskin Veil',
    () => [spellEff('t5_snakeskin_veil', [sh('snakeskin_veil')], 'Put a +1/+1 counter on target creature you control. It gains hexproof until end of turn.')],
  ],
  [
    'Cabal Ritual',
    () => [spellEff('t5_cabal_ritual', [sh('commander_effect:cabal_ritual')], 'Add {B}{B}{B}. Threshold — Add {B}{B}{B}{B}{B} instead.')],
  ],
  [
    'Redirect Lightning',
    () => [spellEff('t5_redirect_lightning', [sh('deflecting_swat')], 'Change the target of target spell or ability with a single target.')],
  ],
  [
    "Chandra's Ignition",
    () => [spellEff('t5_chandras_ignition', [sh('chandras_ignition')], 'Target creature you control deals damage equal to its power to each other creature and each opponent.')],
  ],
  [
    'Entish Restoration',
    () => [spellEff('t5_entish_restoration', [sh('commander_effect:entish_restoration')], 'Sacrifice a land. Search for up to two (or three with power 4+) basic lands onto the battlefield tapped.')],
  ],
  [
    'Rise of the Dark Realms',
    () => [spellEff('t5_rise_dark_realms', [sh('reanimate_filtered:all_creatures_all_gy:any:untapped:battlefield')], 'Put all creature cards from all graveyards onto the battlefield under your control.')],
  ],
  [
    'Pyroblast',
    () => [spellEff('t5_pyroblast', [sh('v4:pyroblast_resolve')], 'Choose one — Counter target spell if it\'s blue; or destroy target permanent if it\'s blue.')],
  ],
  [
    'Bolt Bend',
    () => [spellEff('t5_bolt_bend', [sh('deflecting_swat')], 'Costs {3} less if you control power 4+. Change the target of target spell or ability.')],
  ],
  [
    'Bedevil',
    () => [spellEff('t5_bedevil', [sh('destroy_bonus:creature_or_pw:none')], 'Destroy target artifact, creature, or planeswalker.')],
  ],
  [
    'Overwhelming Stampede',
    () => [spellEff('t5_overwhelming_stampede', [sh('overwhelming_stampede')], 'Until end of turn, creatures you control gain trample and get +X/+X, where X is greatest power among creatures you control.')],
  ],
  [
    'Veil of Summer',
    () => [spellEff('t5_veil_of_summer', [sh('commander_effect:veil_of_summer')], 'Draw a card if an opponent cast a blue or black spell. Spells you control can\'t be countered and you/permanents gain hexproof from blue and black.')],
  ],
  [
    "Green Sun's Zenith",
    () => [spellEff('t5_green_suns_zenith', [sh('typed_search:creature_mv_x:battlefield:untapped:1')], 'Search your library for a green creature card with mana value X or less, put it onto the battlefield, then shuffle.')],
  ],
  [
    'Deflecting Palm',
    () => [spellEff('t5_deflecting_palm', [sh('deflecting_palm')], 'The next time a source of your choice would deal damage to you this turn, prevent that damage. If damage is prevented this way, Deflecting Palm deals that much damage to that source\'s controller.')],
  ],
  [
    'Secret Rendezvous',
    () => [spellEff('t5_secret_rendezvous', [sh('secret_rendezvous')], 'You and target opponent each draw three cards.')],
  ],
  [
    'Relentless Assault',
    () => [spellEff('t5_relentless_assault', [sh('extra_combat:true')], 'Untap all creatures that attacked this turn. After this main phase, there is an additional combat phase.')],
  ],
  [
    'Whelming Wave',
    () => [spellEff('t5_whelming_wave', [sh('scaling:whelming_wave:all')], "Return all creatures except Krakens, Leviathans, Octopuses, and Serpents to their owners' hands.")],
  ],
  [
    'Abrupt Decay',
    () => [spellEff('t5_abrupt_decay', [sh('destroy_bonus:nonland_mv3:none')], "This spell can't be countered. Destroy target nonland permanent with mana value 3 or less.")],
  ],
  [
    'Village Rites',
    () => [spellEff('t5_village_rites', [sh('sac_creature_draw:2')], 'As an additional cost, sacrifice a creature. Draw two cards.')],
  ],
  [
    'Deadly Dispute',
    () => [
      spellEff('t5_deadly_dispute', [sh('sac_artifact_or_creature_draw_treasure:2')], 'As an additional cost, sacrifice an artifact or creature. Draw two cards and create a Treasure token.'),
    ],
  ],
  [
    'Wheel of Misfortune',
    () => [spellEff('t5_wheel_misfortune', [sh('wheel:7')], 'Each player secretly chooses a number; players who did not pick lowest discard and draw seven cards.')],
  ],
  [
    'Dig Through Time',
    () => [spellEff('t5_dig_through_time', [sh('look_top:7:2:bottom:any')], 'Delve. Look at the top seven cards of your library, put two into your hand and the rest on the bottom.')],
  ],
  [
    "Blue Sun's Zenith",
    () => [spellEff('t5_blue_suns_zenith', [sh('scaling:blue_sun_zenith:x')], "Target player draws X cards. Shuffle Blue Sun's Zenith into its owner's library.")],
  ],
  [
    'Prismari Command',
    () => [spellEff('t5_prismari_command', [sh('modal_default:prismari_command')], 'Choose two — Deal 2 damage; draw 2 discard 2; create a Treasure; destroy target artifact.')],
  ],
  [
    'Izzet Charm',
    () => [spellEff('t5_izzet_charm', [sh('modal_default:izzet_charm')], 'Choose one — Counter noncreature unless {2}; deal 2 damage to creature; draw 2 discard 2.')],
  ],
  [
    'Dispel',
    () => [spellEff('t5_dispel', [sh('counter_bonus:instant:none')], 'Counter target instant spell.')],
  ],
  [
    'Mizzium Mortars',
    () => [spellEff('t5_mizzium_mortars', [sh('scaling:mizzium_mortars:overload')], 'Deal 4 damage to target creature you don\'t control. Overload {3}{R}{R}{R}.')],
  ],

  // ---- Top-525 & Bundled-Deck Creatures & Commanders ----
  [
    'Roaming Throne',
    () => [staticEff('t5_roaming_throne', [sh('static_engine:roaming_throne')], 'Ward {2}. Triggered abilities of other creatures you control of the chosen type trigger an additional time.')],
  ],
  [
    'Tireless Provisioner',
    () => [trigEff('t5_tireless_provisioner', 'landfall', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Landfall — Whenever a land you control enters, create a Food or Treasure token.')],
  ],
  [
    'Storm-Kiln Artist',
    () => [
      staticEff('t5_storm_kiln_pt', [sh('static_engine:artifact_power_bonus')], 'Gets +1/+0 for each artifact you control.'),
      trigEff('t5_storm_kiln_treasure', 'cast_spell', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Magecraft — Whenever you cast or copy an instant or sorcery spell, create a Treasure token.'),
    ],
  ],
  [
    'Mirkwood Bats',
    () => [manualStaticEff('t5_mirkwood_bats', 'Flying. Whenever you create or sacrifice a token, each opponent loses 1 life.')],
  ],
  [
    'Gray Merchant of Asphodel',
    () => [trigEff('t5_gary_etb', 'etb', [sh('scaling:gray_merchant:devotion_b')], 'When Gray Merchant of Asphodel enters, each opponent loses X life equal to your devotion to black and you gain that much life.')],
  ],
  [
    'Morbid Opportunist',
    () => [trigEff('t5_morbid_opportunist', 'dies', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever one or more other creatures die, draw a card. This ability triggers only once each turn.')],
  ],
  [
    'Scute Swarm',
    () => [trigEff('t5_scute_swarm', 'landfall', [sh('scute_swarm_trigger')], 'Landfall — Create a 1/1 green Insect (or copy of Scute Swarm if 6+ lands).')],
  ],
  [
    'Archmage Emeritus',
    () => [trigEff('t5_archmage_emeritus', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Magecraft — Whenever you cast or copy an instant or sorcery spell, draw a card.')],
  ],
  [
    'Grand Abolisher',
    () => [staticEff('t5_grand_abolisher', [sh('static_engine:grand_abolisher')], "During your turn, your opponents can't cast spells or activate abilities of artifacts, creatures, or enchantments.")],
  ],
  [
    'Academy Manufactor',
    () => [staticEff('t5_academy_manufactor', [sh('static_engine:academy_manufactor')], 'If you would create a Clue, Food, or Treasure token, instead create one of each.')],
  ],
  [
    'Orcish Bowmasters',
    () => [
      trigEff('t5_orcish_bowmasters_etb', 'etb', [sh('orcish_bowmasters_trigger')], 'When Orcish Bowmasters enters, deal 1 damage and amass Orcs 1.'),
      trigEff('t5_orcish_bowmasters_draw', 'draw_card', [sh('orcish_bowmasters_trigger')], 'Whenever an opponent draws an extra card, deal 1 damage and amass Orcs 1.'),
    ],
  ],
  [
    'Hullbreaker Horror',
    () => [trigEff('t5_hullbreaker_horror', 'cast_spell', [sh('bounce_filtered:spell_or_nonland')], 'Whenever you cast a spell, bounce target spell or nonland permanent.')],
  ],
  [
    'Faerie Mastermind',
    () => [
      trigEff('t5_faerie_mastermind_draw', 'draw_card', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent draws their second card each turn, you draw a card. This ability triggers only once each turn.'),
      actEff('t5_faerie_mastermind_act', { mana: '{3}{U}' }, [{ type: 'draw', amount: 1, target: 'each_player' }], '{3}{U}: Each player draws a card.'),
    ],
  ],
  [
    'Ragavan, Nimble Pilferer',
    () => [trigEff('t5_ragavan_combat', 'deals_combat_damage_to_player', [sh('commander_effect:ragavan_combat')], 'Whenever Ragavan deals combat damage to a player, create a Treasure token and exile the top card of their library.')],
  ],
  [
    'Etali, Primal Storm',
    () => [trigEff('t5_etali_attacks', 'attacks', [sh('commander_effect:etali_attack')], 'Whenever Etali attacks, exile the top card of each player\'s library and cast spells from among them without paying their mana costs.')],
  ],
  [
    'Seedborn Muse',
    () => [manualStaticEff('t5_seedborn_muse', "Untap all permanents you control during each other player's untap step.")],
  ],
  [
    'Braids, Arisen Nightmare',
    () => [trigEff('t5_braids_end', 'end_step', [sh('sac_creature_draw:1')], 'At the beginning of your end step, sacrifice a permanent; opponents sacrifice matching type or lose 2 life and you draw.')],
  ],
  [
    'Phyrexian Metamorph',
    () => [staticEff('t5_phyrexian_metamorph', [sh('static_engine:clone_on_etb')], 'You may have Phyrexian Metamorph enter as a copy of any artifact or creature on the battlefield, except it is an artifact in addition to its other types.')],
  ],
  [
    'Lotus Cobra',
    () => [trigEff('t5_lotus_cobra', 'landfall', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], 'Landfall — Whenever a land you control enters, add one mana of any color.')],
  ],
  [
    'Loran of the Third Path',
    () => [
      trigEff('t5_loran_etb', 'etb', [sh('destroy_bonus:artifact_or_enchantment:none')], 'When Loran of the Third Path enters, destroy up to one target artifact or enchantment.'),
      actEff('t5_loran_draw', { tap: true }, [sh('loran_draw')], '{T}: You and target opponent each draw a card.'),
    ],
  ],
  [
    'Anger',
    () => [staticEff('t5_anger_gy_haste', [sh('static_engine:anger_haste')], 'Haste. As long as Anger is in your graveyard and you control a Mountain, creatures you control have haste.')],
  ],
  [
    'Spark Double',
    () => [staticEff('t5_spark_double', [sh('static_engine:clone_on_etb')], 'Enter as a nonlegendary copy of a creature or planeswalker you control with an extra +1/+1 or loyalty counter.')],
  ],
  [
    'Goldspan Dragon',
    () => [trigEff('t5_goldspan_dragon', 'attacks', [{ type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever Goldspan Dragon attacks, create a Treasure token. Treasures add two mana.')],
  ],
  [
    'Rampaging Baloths',
    () => [trigEff('t5_rampaging_baloths', 'landfall', [{ type: 'create_token', count: 1, name: 'Beast', power: 4, toughness: 4, colors: ['G'], typeLine: 'Token Creature — Beast' }], 'Landfall — Whenever a land you control enters, create a 4/4 green Beast creature token.')],
  ],
  [
    'Forgotten Ancient',
    () => [trigEff('t5_forgotten_ancient', 'cast_spell', [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }], 'Whenever a player casts a spell, put a +1/+1 counter on Forgotten Ancient.')],
  ],
  [
    'Selvala, Heart of the Wilds',
    () => [
      trigEff('t5_selvala_etb', 'etb', [sh('v4:selvala_etb')], 'Whenever another creature with greatest power enters, its controller draws a card.'),
      manaEff('t5_selvala_mana', [sh('dynamic_mana:selvala')], '{G}, {T}: Add X mana in any combination of colors, where X is greatest power.', { mana: '{G}', tap: true }),
    ],
  ],
  [
    'Toski, Bearer of Secrets',
    () => [trigEff('t5_toski_draw', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control deals combat damage to a player, draw a card.')],
  ],
  [
    'Dauthi Voidwalker',
    () => [
      staticEff('t5_dauthi_voidwalker_rep', [sh('static_engine:dauthi_exile')], "Shadow. If a card would be put into an opponent's graveyard from anywhere, exile it with a void counter instead."),
      actEff('t5_dauthi_voidwalker_sac', { tap: true, sacrificeSelf: true }, [sh('generic_utility_resolve')], '{T}, Sacrifice: Play an exiled card with a void counter without paying its mana cost.'),
    ],
  ],
  [
    'Kutzil, Malamet Exemplar',
    () => [
      staticEff('t5_kutzil_stax', [sh('static_engine:kutzil_stax')], "Your opponents can't cast spells during your turn."),
      trigEff('t5_kutzil_draw', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever one or more creatures you control each with power greater than its base power deals combat damage to a player, draw a card.'),
    ],
  ],
  [
    'Evolution Sage',
    () => [trigEff('t5_evolution_sage', 'landfall', [sh('proliferate_all')], 'Landfall — Whenever a land you control enters, proliferate.')],
  ],
  [
    'Lotho, Corrupt Shirriff',
    () => [trigEff('t5_lotho_trigger', 'cast_spell', [{ type: 'lose_life', amount: 1, target: 'self' }, { type: 'create_token', count: 1, name: 'Treasure', power: 0, toughness: 0, colors: [], typeLine: 'Token Artifact — Treasure' }], 'Whenever a player casts their second spell each turn, lose 1 life and create a Treasure. This ability triggers only once each turn.')],
  ],
  [
    'Fanatic of Rhonas',
    () => [
      manaEff('t5_fanatic_rhonas_g', [{ type: 'add_mana', colors: ['G'], amount: 1 }], '{T}: Add {G}.'),
      manaEff('t5_fanatic_rhonas_4g', [sh('commander_effect:fanatic_of_rhonas')], 'Ferocious — {T}: Add {G}{G}{G}{G}.'),
    ],
  ],
  [
    'Kami of Whispered Hopes',
    () => [
      manualStaticEff('t5_kami_scales', 'If +1/+1 counters would be put on a permanent you control, put that many plus one instead.'),
      manaEff('t5_kami_mana', [{ type: 'add_mana', colors: ['W', 'U', 'B', 'R', 'G'], amount: 1, anyColor: true }], "{T}: Add X mana of any one color equal to Kami's power."),
    ],
  ],
  [
    'Psychosis Crawler',
    () => [
      staticEff('t5_psychosis_pt', [sh('static_engine:hand_size_pt')], 'Power and toughness equal to cards in your hand.'),
      trigEff('t5_psychosis_drain', 'draw_card', [{ type: 'lose_life', amount: 1, target: 'each_opponent' }], 'Whenever you draw a card, each opponent loses 1 life.'),
    ],
  ],
  [
    'Welcoming Vampire',
    () => [trigEff('t5_welcoming_vampire', 'etb', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control with power 2 or less enters, draw a card. This ability triggers only once each turn.')],
  ],
  [
    'Simian Spirit Guide',
    () => [staticEff('t5_simian_spirit_guide', [{ type: 'add_mana', colors: ['R'], amount: 1 }], 'Exile Simian Spirit Guide from your hand: Add {R}.')],
  ],
  [
    'Enduring Vitality',
    () => [
      staticEff('t5_enduring_vitality_mana', [sh('static_engine:enduring_vitality_mana')], 'Vigilance. Creatures you control have "{T}: Add one mana of any color."'),
      trigEff('t5_enduring_vitality_dies', 'dies', [sh('v4:enduring_return_enchantment')], "When Enduring Vitality dies, if it was a creature, return it to the battlefield under its owner's control. It's an enchantment."),
    ],
  ],
  [
    'Mondrak, Glory Dominus',
    () => [
      staticEff('t5_mondrak_tokens', [sh('static_engine:parallel_lives')], 'If tokens would be created under your control, twice that many are created instead.'),
      actEff('t5_mondrak_indestructible', { mana: '{1}{W}{W}' }, [{ type: 'add_counters', counterType: 'indestructible', amount: 1, target: 'self' }], '{1}{W/P}{W/P}, Sacrifice two other artifacts and/or creatures: Put an indestructible counter on Mondrak.'),
    ],
  ],
  [
    'Sram, Senior Edificer',
    () => [trigEff('t5_sram_draw', 'cast_spell', [sh('v4:sram_draw')], 'Whenever you cast an Aura, Equipment, or Vehicle spell, draw a card.')],
  ],
  [
    'Ohran Frostfang',
    () => [
      staticEff('t5_ohran_deathtouch', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Deathtouch'], scope: 'own_creatures' }], 'Attacking creatures you control have deathtouch.'),
      trigEff('t5_ohran_draw', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever a creature you control deals combat damage to a player, draw a card.'),
    ],
  ],
  [
    'Ghalta, Primal Hunger',
    () => [staticEff('t5_ghalta_cost', [sh('static_engine:cost_reduction')], 'Costs {X} less to cast where X is total power of creatures you control. Trample.')],
  ],
  [
    "Thassa's Oracle",
    () => [trigEff('t5_thassas_oracle', 'etb', [sh('commander_effect:thassas_oracle')], 'When Thassa\'s Oracle enters, look at top X cards equal to blue devotion; win if devotion >= library size.')],
  ],
  [
    'Voice of Victory',
    () => [
      staticEff('t5_voice_victory_stax', [sh('static_engine:voice_victory_stax')], "Your opponents can't cast spells during your turn."),
      trigEff('t5_voice_victory_mob', 'attacks', [sh('v4:mobilize:2')], 'Mobilize 2 — Whenever Voice of Victory attacks, create two tapped and attacking 1/1 red Warrior creature tokens. Sacrifice them at the beginning of the next end step.'),
    ],
  ],
  [
    'Accursed Marauder',
    () => [trigEff('t5_accursed_marauder', 'etb', [sh('commander_effect:accursed_marauder')], 'When Accursed Marauder enters, each player sacrifices a nontoken creature.')],
  ],
  [
    'Hexing Squelcher',
    () => [manualStaticEff('t5_hexing_squelcher', "Spells you control can't be countered.")],
  ],
  [
    'Tatyova, Benthic Druid',
    () => [trigEff('t5_tatyova_landfall', 'landfall', [{ type: 'gain_life', amount: 1, target: 'self' }, { type: 'draw', amount: 1, target: 'self' }], 'Landfall — Whenever a land you control enters, you gain 1 life and draw a card.')],
  ],
  [
    'Adeline, Resplendent Cathar',
    () => [
      staticEff('t5_adeline_power', [sh('static_engine:creature_count_power')], 'Vigilance. Adeline\'s power is equal to the number of creatures you control.'),
      trigEff('t5_adeline_attack', 'attacks', [sh('commander_effect:adeline_tokens')], 'Whenever you attack, for each opponent, create a 1/1 white Human creature token tapped and attacking.'),
    ],
  ],
  [
    'Mother of Runes',
    () => [actEff('t5_mother_of_runes', { tap: true }, [sh('mother_of_runes')], '{T}: Target creature you control gains protection from the color of your choice until end of turn.')],
  ],
  [
    'Crypt Ghast',
    () => [
      trigEff('t5_crypt_ghast_extort', 'cast_spell', [sh('extort')], 'Extort — Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.'),
      manualStaticEff('t5_crypt_ghast_swamp', 'Whenever you tap a Swamp for mana, add an additional {B}.'),
    ],
  ],
  [
    'Terror of the Peaks',
    () => [trigEff('t5_terror_of_the_peaks', 'etb', [sh('v4:damage:target_any:target_power')], 'Whenever another creature you control enters, Terror of the Peaks deals damage equal to its power to any target.')],
  ],

  // ---- Unique Bundled Commander Deck Creatures & Commanders ----
  [
    'Knight of the White Orchid',
    () => [trigEff('t5_knight_white_orchid', 'etb', [sh('conditional_ramp:plains:1:untapped:battlefield')], 'When Knight of the White Orchid enters, if an opponent controls more lands, fetch a Plains onto the battlefield.')],
  ],
  [
    'Loyal Warhound',
    () => [trigEff('t5_loyal_warhound', 'etb', [sh('conditional_ramp:plains:1:tapped:battlefield')], 'When Loyal Warhound enters, if an opponent controls more lands, fetch a basic Plains tapped.')],
  ],
  [
    'Serra Ascendant',
    () => [staticEff('t5_serra_ascendant', [sh('static_engine:life_30_buff')], 'Lifelink. As long as you have 30 or more life, gets +5/+5 and flying.')],
  ],
  [
    'Gisela, Blade of Goldnight',
    () => [staticEff('t5_gisela_damage', [sh('static_engine:gisela_damage')], 'Flying, first strike. Double damage dealt to opponents and halve damage dealt to you.')],
  ],
  [
    "Sephara, Sky's Blade",
    () => [staticEff('t5_sephara_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Indestructible'], scope: 'other_own_creatures' }], 'Flying, lifelink. Other creatures you control with flying have indestructible.')],
  ],
  [
    'Avacyn, Angel of Hope',
    () => [staticEff('t5_avacyn_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Indestructible'], scope: 'other_own_creatures' }], 'Flying, vigilance, indestructible. Other permanents you control have indestructible.')],
  ],
  [
    'Archangel of Tithes',
    () => [manualStaticEff('t5_archangel_tithes', 'Flying. Creatures cannot attack you unless their controller pays {1} per attacking creature.')],
  ],
  [
    'Angelic Skirmisher',
    () => [trigEff('t5_angelic_skirmisher', 'beginning_of_combat', [sh('commander_effect:angelic_skirmisher')], 'At the beginning of each combat, creatures you control gain first strike, vigilance, or lifelink until EOT.')],
  ],
  [
    'Iroas, God of Victory',
    () => [staticEff('t5_iroas_static', [{ type: 'static_anthem', powerMod: 0, toughnessMod: 0, keywords: ['Menace'], scope: 'own_creatures' }], 'Indestructible. Creatures you control have menace and prevent combat damage to attacking creatures.')],
  ],
  [
    'Winota, Joiner of Forces',
    () => [trigEff('t5_winota_attacks', 'attacks', [sh('commander_effect:winota_attack')], 'Whenever a non-Human creature you control attacks, look at top six cards and put a Human onto the battlefield attacking.')],
  ],
  [
    'Combat Celebrant',
    () => [trigEff('t5_combat_celebrant', 'attacks', [sh('extra_combat:true')], 'Whenever Combat Celebrant attacks, exert it to untap all other creatures and take an additional combat phase.')],
  ],
  [
    'Port Razer',
    () => [trigEff('t5_port_razer', 'deals_combat_damage_to_player', [sh('extra_combat:true')], 'Whenever Port Razer deals combat damage to a player, untap each creature you control and take an additional combat phase.')],
  ],
  [
    'Hellkite Charger',
    () => [trigEff('t5_hellkite_charger', 'attacks', [sh('optional_do:pay_{5}{R}{R}->extra_combat:true')], 'Whenever Hellkite Charger attacks, you may pay {5}{R}{R}. If you do, untap all attacking creatures and after this phase there is an additional combat phase.')],
  ],
  [
    'Akroma, Vision of Ixidor',
    () => [trigEff('t5_akroma_combat', 'beginning_of_combat', [sh('commander_effect:akroma_buff')], 'At the beginning of each combat, creatures you control get +1/+1 per keyword until EOT.')],
  ],
  [
    'Odric, Lunarch Marshal',
    () => [trigEff('t5_odric_combat', 'beginning_of_combat', [sh('commander_effect:odric_share')], 'At the beginning of each combat, creatures you control share combat keywords until EOT.')],
  ],
  [
    'Mangara, the Diplomat',
    () => [
      trigEff('t5_mangara_attacked', 'attacks', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, draw a card.'),
      trigEff('t5_mangara_draw', 'cast_spell', [{ type: 'draw', amount: 1, target: 'self' }], 'Whenever an opponent casts their second spell each turn, draw a card.'),
    ],
  ],
  [
    'Coiling Oracle',
    () => [trigEff('t5_coiling_oracle', 'etb', [sh('coiling_oracle_etb')], 'When Coiling Oracle enters, reveal top card: land to battlefield, otherwise to hand.')],
  ],
  [
    'Dryad of the Ilysian Grove',
    () => [
      staticEff('t5_dryad_extra_land', [{ type: 'extra_land_drop', amount: 1 }], 'You may play an additional land on each of your turns.'),
      staticEff('t5_dryad_types', [sh('static_engine:dryad_land_types')], 'Lands you control are every basic land type in addition to their other types.'),
    ],
  ],
  [
    'Acidic Slime',
    () => [trigEff('t5_acidic_slime', 'etb', [sh('destroy_bonus:art_ench_land:none')], 'When Acidic Slime enters, destroy target artifact, enchantment, or land.')],
  ],
  [
    'Scourge of Fleets',
    () => [trigEff('t5_scourge_fleets', 'etb', [sh('scaling:scourge_of_fleets:islands_you_control')], 'When Scourge of Fleets enters, bounce opponents\' creatures with toughness <= your Islands.')],
  ],
  [
    'Terastodon',
    () => [trigEff('t5_terastodon', 'etb', [sh('commander_effect:terastodon_etb')], 'When Terastodon enters, destroy up to three noncreature permanents; their controllers create 3/3 green Elephant tokens.')],
  ],
  [
    'Slinn Voda, the Rising Deep',
    () => [trigEff('t5_slinn_voda', 'etb', [sh('bounce_filtered:non_sea_monsters')], 'When Slinn Voda enters, if kicked, bounce all non-Sea-Monster creatures.')],
  ],
  [
    'Spore Frog',
    () => [actEff('t5_spore_frog', { sacrificeSelf: true }, [sh('v4:prevent_damage:combat')], 'Sacrifice Spore Frog: Prevent all combat damage that would be dealt this turn.')],
  ],
  [
    'Satyr Wayfinder',
    () => [trigEff('t5_satyr_wayfinder', 'etb', [sh('satyr_wayfinder_etb')], 'When Satyr Wayfinder enters, reveal top four cards, put a land into hand and rest into graveyard.')],
  ],
  [
    'Massacre Wurm',
    () => [
      trigEff('t5_massacre_wurm_etb', 'etb', [sh('scaling:massacre_wurm:etb')], 'When Massacre Wurm enters, creatures opponents control get -2/-2 until EOT.'),
      trigEff('t5_massacre_wurm_dies', 'dies', [sh('v4:life:that_player:-2')], 'Whenever a creature an opponent controls dies, that player loses 2 life.'),
    ],
  ],
  [
    'Sheoldred, Whispering One',
    () => [
      trigEff('t5_sheoldred_upkeep', 'upkeep', [sh('reanimate_filtered:creature:any:untapped:battlefield')], 'At the beginning of your upkeep, return target creature card from your graveyard to the battlefield.'),
      trigEff('t5_sheoldred_opp_upkeep', 'upkeep', [sh('v4:sac:active_player:creature:1')], "At the beginning of each opponent's upkeep, that player sacrifices a creature."),
    ],
  ],
  [
    'Avenger of the Fallen',
    () => [trigEff('t5_avenger_fallen', 'attacks', [{ type: 'create_token', count: 1, name: 'Warrior', power: 1, toughness: 1, colors: ['B'], typeLine: 'Token Creature — Warrior' }], 'Whenever Avenger of the Fallen attacks, create a 1/1 black Warrior token.')],
  ],
  [
    'Vindictive Lich',
    () => [trigEff('t5_vindictive_lich', 'dies', [sh('modal_default:vindictive_lich')], 'When Vindictive Lich dies, target opponent sacrifices a creature, discards two cards, or loses 5 life.')],
  ],
  [
    'Baral, Chief of Compliance',
    () => [
      staticEff('t5_baral_cost', [sh('static_engine:cost_reduction')], 'Instant and sorcery spells you cast cost {1} less to cast.'),
      trigEff('t5_baral_loot', 'cast_spell', [sh('commander_effect:baral_loot')], 'Whenever a spell you control counters a spell, draw then discard a card. This ability triggers only once each turn.'),
    ],
  ],
  [
    'Tandem Lookout',
    () => [trigEff('t5_tandem_lookout', 'deals_combat_damage_to_player', [{ type: 'draw', amount: 1, target: 'self' }], 'Soulbond — Whenever paired creature deals damage to an opponent, draw a card.')],
  ],
  [
    'Veyran, Voice of Duality',
    () => [
      trigEff('t5_veyran_magecraft', 'cast_spell', [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }], 'Magecraft — Whenever you cast or copy an instant or sorcery, Veyran gets +1/+1 until EOT.'),
      staticEff('t5_veyran_doubler', [sh('static_engine:spell_trigger_doubler')], 'Instant or sorcery spell-cast triggers trigger an additional time.'),
    ],
  ],
  [
    'Harmonic Prodigy',
    () => [
      trigEff('t5_harmonic_prodigy_prowess', 'cast_spell', [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }], 'Prowess — Whenever you cast a noncreature spell, Harmonic Prodigy gets +1/+1 until end of turn.'),
      staticEff('t5_harmonic_prodigy_doubler', [sh('static_engine:wizard_shaman_doubler')], 'Triggered abilities of other Shamans and Wizards you control trigger an additional time.'),
    ],
  ],
  [
    'Snapcaster Mage',
    () => [trigEff('t5_snapcaster_etb', 'etb', [sh('reanimate_filtered:instant_or_sorcery:any:untapped:hand')], 'When Snapcaster Mage enters, target instant or sorcery card in your graveyard gains flashback until end of turn.')],
  ],
];

function normalizeKey(name: string): string {
  const s = name.trim().replace(/[’‘]/g, "'").toLowerCase();
  if (s.includes(' // ')) {
    const parts = s.split(' // ');
    if (parts.length === 2 && parts[0].trim() === parts[1].trim()) {
      return parts[0].trim();
    }
  }
  return s;
}

const TOP500_MAP: Readonly<Record<string, EffectFactory>> = Object.freeze(
  TOP500_ENTRIES.reduce<Record<string, EffectFactory>>((acc, [name, build]) => {
    acc[normalizeKey(name)] = build;
    return acc;
  }, {})
);

export const TOP500_STAPLE_NAMES: readonly string[] = Object.freeze(
  TOP500_ENTRIES.map(([name]) => name)
);

/** Look up a Top-500 EDHREC / bundled-deck staple definition for `card`. */
export function getTop500StapleEffects(card: CardData): CompiledCardEffect[] | null {
  const key = normalizeKey(card.name);
  const factory = TOP500_MAP[key];
  return factory ? factory() : null;
}
