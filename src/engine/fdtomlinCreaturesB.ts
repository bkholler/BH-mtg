import type {
  CardData,
  CompiledCardEffect,
  CompiledEffectAction,
  ManaColor,
  TriggerCondition,
} from '@/types';

/**
 * Hand-scripted registry for ALL 70 Creatures (M–Z) from fdtomlin's Commander decks (Wave F3).
 *
 * Every card compiles with `automationTier: 'scripted'`, zero `manual_fallback` entries,
 * and zero dead `v4:static:ability:*` stubs — executing genuine CR-accurate MTG rules behavior.
 *
 * Pure TypeScript: ZERO React/DOM/Firebase/fetch/IndexedDB/Math.random/Date.now.
 */

type EffectFactory = () => CompiledCardEffect[];

const ALL_COLORS: ManaColor[] = ['W', 'U', 'B', 'R', 'G'];

const sh = (scriptId: string): CompiledEffectAction => ({
  type: 'scripted_handler',
  scriptId,
});

function trigEff(
  id: string,
  trigger: TriggerCondition | undefined,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'triggered',
    ...(trigger ? { trigger } : {}),
    actions,
    description,
    tier: 'scripted',
  };
}

function actEff(
  id: string,
  activationCost: CompiledCardEffect['activationCost'],
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'activated',
    activationCost,
    actions,
    description,
    tier: 'scripted',
  };
}

function manaEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string,
  activationCost: CompiledCardEffect['activationCost'] = { tap: true }
): CompiledCardEffect {
  return {
    id,
    timing: 'mana_ability',
    activationCost,
    actions,
    description,
    tier: 'scripted',
  };
}

function staticEff(
  id: string,
  actions: CompiledEffectAction[],
  description: string
): CompiledCardEffect {
  return {
    id,
    timing: 'static',
    actions,
    description,
    tier: 'scripted',
  };
}

const FDTOMLIN_CREATURES_B_ENTRIES: Array<[string, EffectFactory]> = [
  // 1. Master of Ceremonies
  [
    'Master of Ceremonies',
    () => [
      trigEff(
        'f3_master_of_ceremonies',
        'upkeep',
        [sh('v4:f3_master_of_ceremonies')],
        'At the beginning of your upkeep, each opponent chooses money, friends, or secrets. For each player who chose money, you and that player each create a Treasure token. For each player who chose friends, you and that player each create a 1/1 green and white Citizen creature token. For each player who chose secrets, you and that player each draw a card.'
      ),
    ],
  ],

  // 2. Meletis Astronomer
  [
    'Meletis Astronomer',
    () => [
      trigEff(
        'f3_meletis_astronomer',
        'becomes_target',
        [sh('v4:f3_meletis_astronomer')],
        'Heroic — Whenever you cast a spell that targets Meletis Astronomer, look at the top three cards of your library. You may reveal an enchantment card from among them and put it into your hand. Put the rest on the bottom of your library in any order.'
      ),
    ],
  ],

  // 3. Metropolis Reformer
  [
    'Metropolis Reformer',
    () => [
      staticEff(
        'f3_metropolis_reformer_hexproof',
        [sh('static_engine:metropolis_reformer_hexproof')],
        'You have hexproof.'
      ),
      staticEff(
        'f3_metropolis_reformer_dmg',
        [sh('static_engine:metropolis_reformer_damage_lifegain')],
        'Whenever Metropolis Reformer is dealt damage, you gain that much life.'
      ),
    ],
  ],

  // 4. Mirror Image
  [
    'Mirror Image',
    () => [
      staticEff(
        'f3_mirror_image_clone',
        [sh('static_engine:clone_own_creature')],
        'You may have Mirror Image enter as a copy of a creature you control.'
      ),
    ],
  ],

  // 5. Misery's Shadow
  [
    "Misery's Shadow",
    () => [
      staticEff(
        'f3_miserys_shadow_exile',
        [sh('static_engine:miserys_shadow_exile')],
        'If a creature an opponent controls would die, exile it instead.'
      ),
      actEff(
        'f3_miserys_shadow_pump',
        { mana: '{1}' },
        [{ type: 'pump_until_eot', power: 1, toughness: 1, target: 'self' }],
        "{1}: Misery's Shadow gets +1/+1 until end of turn."
      ),
    ],
  ],

  // 6. Mogis's Marauder
  [
    "Mogis's Marauder",
    () => [
      trigEff(
        'f3_mogiss_marauder',
        'etb',
        [sh('v4:f3_mogiss_marauder')],
        "When Mogis's Marauder enters, up to X target creatures each gain intimidate and haste until end of turn, where X is your devotion to black."
      ),
    ],
  ],

  // 7. Naiad of Hidden Coves
  [
    'Naiad of Hidden Coves',
    () => [
      staticEff(
        'f3_naiad_hidden_coves',
        [sh('static_engine:naiad_cost_reduction')],
        'During turns other than yours, spells you cast cost {1} less to cast.'
      ),
    ],
  ],

  // 8. Nashi, Moon Sage's Scion
  [
    "Nashi, Moon Sage's Scion",
    () => [
      staticEff(
        'f3_nashi_ninjutsu',
        [sh('static_engine:ninjutsu:{3}{B}')],
        'Ninjutsu {3}{B}'
      ),
      trigEff(
        'f3_nashi_combat_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f3_nashi_exile')],
        "Whenever Nashi, Moon Sage's Scion deals combat damage to a player, exile the top card of each player's library. Until end of turn, you may play one of those cards. If you cast a spell this way, pay life equal to its mana value rather than paying its mana cost."
      ),
    ],
  ],

  // 9. Nefashu
  [
    'Nefashu',
    () => [
      trigEff(
        'f3_nefashu',
        'attacks',
        [sh('v4:f3_nefashu')],
        'Whenever Nefashu attacks, up to five target creatures each get -1/-1 until end of turn.'
      ),
    ],
  ],

  // 10. Nested Shambler
  [
    'Nested Shambler',
    () => [
      trigEff(
        'f3_nested_shambler',
        'dies',
        [sh('v4:f3_nested_shambler')],
        "When Nested Shambler dies, create X tapped 1/1 green Squirrel creature tokens, where X is Nested Shambler's power."
      ),
    ],
  ],

  // 11. Niblis of Frost
  [
    'Niblis of Frost',
    () => [
      trigEff(
        'f3_niblis_prowess',
        'cast_spell',
        [sh('v4:f3_prowess_self')],
        'Prowess (Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.)'
      ),
      trigEff(
        'f3_niblis_freeze',
        'cast_spell',
        [sh('v4:f3_niblis_freeze')],
        "Whenever you cast an instant or sorcery spell, tap target creature an opponent controls. That creature doesn't untap during its controller's next untap step."
      ),
    ],
  ],

  // 12. Nils, Discipline Enforcer
  [
    'Nils, Discipline Enforcer',
    () => [
      trigEff(
        'f3_nils_end_step',
        'end_step',
        [sh('v4:f3_nils_end_step')],
        'At the beginning of your end step, for each player, put a +1/+1 counter on up to one target creature that player controls.'
      ),
      staticEff(
        'f3_nils_tax',
        [sh('static_engine:nils_counter_attack_tax')],
        "Each creature with one or more counters on it can't attack you or planeswalkers you control unless its controller pays {X}, where X is the number of counters on that creature."
      ),
    ],
  ],

  // 13. Oviya, Automech Artisan
  [
    'Oviya, Automech Artisan',
    () => [
      staticEff(
        'f3_oviya_trample',
        [sh('static_engine:oviya_attacking_opp_trample')],
        "Each creature that's attacking one of your opponents has trample."
      ),
      actEff(
        'f3_oviya_cheat',
        { mana: '{G}', tap: true },
        [sh('v4:f3_oviya_cheat')],
        '{G}, {T}: You may put a creature or Vehicle card from your hand onto the battlefield. If you put an artifact onto the battlefield this way, put two +1/+1 counters on it.'
      ),
    ],
  ],

  // 14. Palace Jailer
  [
    'Palace Jailer',
    () => [
      trigEff(
        'f3_palace_jailer_monarch',
        'etb',
        [sh('v4:f3_palace_jailer_monarch')],
        'When Palace Jailer enters, you become the monarch.'
      ),
      trigEff(
        'f3_palace_jailer_exile',
        'etb',
        [sh('v4:f3_palace_jailer_exile')],
        'When Palace Jailer enters, exile target creature an opponent controls until an opponent becomes the monarch.'
      ),
    ],
  ],

  // 15. Primaris Eliminator
  [
    'Primaris Eliminator',
    () => [
      trigEff(
        'f3_primaris_eliminator',
        'etb',
        [sh('v4:f3_primaris_eliminator')],
        'When Primaris Eliminator enters, choose one — • Executioner Round — Destroy target creature. • Hyperfrag Round — Creatures target player controls get -2/-2 until end of turn.'
      ),
    ],
  ],

  // 16. Primordial Hydra
  [
    'Primordial Hydra',
    () => [
      staticEff(
        'f3_primordial_hydra_etb_x',
        [sh('static_engine:enters_with_x_plus1_counters')],
        'Primordial Hydra enters with X +1/+1 counters on it.'
      ),
      trigEff(
        'f3_primordial_hydra_upkeep',
        'upkeep',
        [sh('v4:f3_primordial_hydra_upkeep')],
        'At the beginning of your upkeep, double the number of +1/+1 counters on Primordial Hydra.'
      ),
      staticEff(
        'f3_primordial_hydra_trample',
        [sh('static_engine:primordial_hydra_trample')],
        'Primordial Hydra has trample as long as it has ten or more +1/+1 counters on it.'
      ),
    ],
  ],

  // 17. Prosper, Tome-Bound
  [
    'Prosper, Tome-Bound',
    () => [
      trigEff(
        'f3_prosper_mystic_arcanum',
        'end_step',
        [sh('v4:f3_prosper_mystic_arcanum')],
        'Mystic Arcanum — At the beginning of your end step, exile the top card of your library. Until the end of your next turn, you may play that card.'
      ),
      staticEff(
        'f3_prosper_pact_boon',
        [sh('static_engine:prosper_pact_boon')],
        'Pact Boon — Whenever you play a card from exile, create a Treasure token.'
      ),
    ],
  ],

  // 18. PuPu UFO
  [
    'PuPu UFO',
    () => [
      actEff(
        'f3_pupu_ufo_land',
        { tap: true },
        [sh('v4:f3_pupu_ufo_land')],
        '{T}: You may put a land card from your hand onto the battlefield.'
      ),
      actEff(
        'f3_pupu_ufo_towns',
        { mana: '{3}' },
        [sh('v4:f3_pupu_ufo_towns')],
        "{3}: Until end of turn, PuPu UFO's base power becomes equal to the number of Towns you control."
      ),
    ],
  ],

  // 19. Quickling
  [
    'Quickling',
    () => [
      trigEff(
        'f3_quickling_etb',
        'etb',
        [sh('v4:f3_quickling_etb')],
        "When Quickling enters, sacrifice it unless you return another creature you control to its owner's hand."
      ),
    ],
  ],

  // 20. Quilled Sliver
  [
    'Quilled Sliver',
    () => [
      staticEff(
        'f3_quilled_sliver_grant',
        [sh('static_engine:quilled_sliver_grant')],
        'All Slivers have "{T}: This permanent deals 1 damage to target attacking or blocking creature."'
      ),
    ],
  ],

  // 21. Rakdos, Lord of Riots
  [
    'Rakdos, Lord of Riots',
    () => [
      staticEff(
        'f3_rakdos_cast_cond',
        [sh('static_engine:rakdos_cast_restriction')],
        "You can't cast Rakdos, Lord of Riots unless an opponent lost life this turn."
      ),
      staticEff(
        'f3_rakdos_cost_red',
        [sh('static_engine:rakdos_cost_reduction')],
        'Creature spells you cast cost {1} less to cast for each 1 life your opponents have lost this turn.'
      ),
    ],
  ],

  // 22. Resolute Archangel
  [
    'Resolute Archangel',
    () => [
      trigEff(
        'f3_resolute_archangel',
        'etb',
        [sh('v4:f3_resolute_archangel')],
        'When Resolute Archangel enters, if your life total is less than your starting life total, it becomes equal to your starting life total.'
      ),
    ],
  ],

  // 23. Rose Room Treasurer
  [
    'Rose Room Treasurer',
    () => [
      trigEff(
        'f3_rose_room_treasurer',
        'etb',
        [sh('v4:f3_rose_room_treasurer')],
        'Alliance — Whenever another creature you control enters, create a Treasure token if this is the first or second time this ability has resolved this turn. Otherwise, you may pay {X}. When you do, Rose Room Treasurer deals X damage to any target.'
      ),
    ],
  ],

  // 24. Ruthless Winnower
  [
    'Ruthless Winnower',
    () => [
      trigEff(
        'f3_ruthless_winnower',
        'upkeep',
        [sh('v4:f3_ruthless_winnower')],
        "At the beginning of each player's upkeep, that player sacrifices a non-Elf creature of their choice."
      ),
    ],
  ],

  // 25. Sage of Hours
  [
    'Sage of Hours',
    () => [
      trigEff(
        'f3_sage_of_hours_heroic',
        'becomes_target',
        [sh('v4:f3_heroic_plus1:1')],
        'Heroic — Whenever you cast a spell that targets Sage of Hours, put a +1/+1 counter on it.'
      ),
      actEff(
        'f3_sage_of_hours_act',
        {},
        [sh('v4:f3_sage_of_hours_act')],
        'Remove all +1/+1 counters from Sage of Hours: For each five counters removed this way, take an extra turn after this one.'
      ),
    ],
  ],

  // 26. Sakashima's Protege
  [
    "Sakashima's Protege",
    () => [
      staticEff(
        'f3_sakashimas_protege_cascade',
        [sh('static_engine:cascade')],
        'Cascade'
      ),
      staticEff(
        'f3_sakashimas_protege_clone',
        [sh('static_engine:clone_entered_this_turn')],
        "You may have Sakashima's Protege enter as a copy of any permanent that entered this turn."
      ),
    ],
  ],

  // 27. Sarinth Steelseeker
  [
    'Sarinth Steelseeker',
    () => [
      trigEff(
        'f3_sarinth_steelseeker',
        'etb',
        [sh('v4:f3_sarinth_steelseeker')],
        "Whenever an artifact you control enters, look at the top card of your library. If it's a land card, you may reveal it and put it into your hand. If you don't put the card into your hand, you may put it into your graveyard."
      ),
    ],
  ],

  // 28. Scuttlemutt
  [
    'Scuttlemutt',
    () => [
      manaEff(
        'f3_scuttlemutt_mana',
        [{ type: 'add_mana', colors: ALL_COLORS, amount: 1, anyColor: true }],
        '{T}: Add one mana of any color.'
      ),
      actEff(
        'f3_scuttlemutt_color',
        { tap: true },
        [sh('v4:f3_scuttlemutt_color')],
        '{T}: Target creature becomes the color or colors of your choice until end of turn.'
      ),
    ],
  ],

  // 29. Seasoned Dungeoneer
  [
    'Seasoned Dungeoneer',
    () => [
      trigEff(
        'f3_seasoned_dungeoneer_etb',
        'etb',
        [sh('v4:f3_take_initiative')],
        'When Seasoned Dungeoneer enters, you take the initiative.'
      ),
      trigEff(
        'f3_seasoned_dungeoneer_atk',
        'attacks',
        [sh('v4:f3_seasoned_dungeoneer_atk')],
        'Whenever you attack, target attacking Cleric, Rogue, Warrior, or Wizard gains protection from creatures until end of turn. It explores.'
      ),
    ],
  ],

  // 30. Seasoned Warrenguard
  [
    'Seasoned Warrenguard',
    () => [
      trigEff(
        'f3_seasoned_warrenguard',
        'attacks',
        [sh('v4:f3_seasoned_warrenguard')],
        'Whenever Seasoned Warrenguard attacks while you control a token, it gets +2/+0 until end of turn.'
      ),
    ],
  ],

  // 31. Selfless Safewright
  [
    'Selfless Safewright',
    () => [
      staticEff(
        'f3_selfless_safewright_convoke',
        [sh('static_engine:convoke')],
        'Convoke'
      ),
      trigEff(
        'f3_selfless_safewright_etb',
        'etb',
        [sh('v4:f3_selfless_safewright_etb')],
        'When Selfless Safewright enters, choose a creature type. Other permanents you control of that type gain hexproof and indestructible until end of turn.'
      ),
    ],
  ],

  // 32. Selfless Samurai
  [
    'Selfless Samurai',
    () => [
      trigEff(
        'f3_selfless_samurai_exalted',
        'attacks',
        [sh('v4:f3_selfless_samurai_lifelink')],
        'Whenever a Samurai or Warrior you control attacks alone, it gains lifelink until end of turn.'
      ),
      actEff(
        'f3_selfless_samurai_sac',
        { sacrificeSelf: true },
        [sh('v4:f3_selfless_samurai_indestructible')],
        'Sacrifice Selfless Samurai: Another target creature you control gains indestructible until end of turn.'
      ),
    ],
  ],

  // 33. Selfless Squire
  [
    'Selfless Squire',
    () => [
      trigEff(
        'f3_selfless_squire_etb',
        'etb',
        [sh('v4:f3_selfless_squire_etb')],
        'When Selfless Squire enters, prevent all damage that would be dealt to you this turn.'
      ),
      staticEff(
        'f3_selfless_squire_prevent',
        [sh('static_engine:selfless_squire_prevent_trigger')],
        'Whenever damage that would be dealt to you is prevented, put that many +1/+1 counters on Selfless Squire.'
      ),
    ],
  ],

  // 34. Senu, Keen-Eyed Protector
  [
    'Senu, Keen-Eyed Protector',
    () => [
      actEff(
        'f3_senu_exile',
        { tap: true },
        [sh('v4:senu_exile_activate')],
        '{T}, Exile Senu, Keen-Eyed Protector: You gain 2 life and scry 2.'
      ),
      staticEff(
        'f3_senu_return',
        [sh('static_engine:senu_unblocked_return')],
        "When a legendary creature you control attacks and isn't blocked, if Senu, Keen-Eyed Protector is exiled, put it onto the battlefield attacking."
      ),
    ],
  ],

  // 35. Setessan Oathsworn
  [
    'Setessan Oathsworn',
    () => [
      trigEff(
        'f3_setessan_oathsworn',
        'becomes_target',
        [sh('v4:f3_heroic_plus1:2')],
        'Heroic — Whenever you cast a spell that targets Setessan Oathsworn, put two +1/+1 counters on Setessan Oathsworn.'
      ),
    ],
  ],

  // 36. Setzer, Wandering Gambler
  [
    'Setzer, Wandering Gambler',
    () => [
      trigEff(
        'f3_setzer_etb',
        'etb',
        [sh('v4:f3_setzer_etb')],
        'When Setzer, Wandering Gambler enters, create The Blackjack, a legendary 3/3 colorless Vehicle artifact token with flying and crew 2.'
      ),
      trigEff(
        'f3_setzer_vehicle_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f3_setzer_flip')],
        'Whenever a Vehicle you control deals combat damage to a player, flip a coin.'
      ),
      staticEff(
        'f3_setzer_coin_win',
        [sh('static_engine:setzer_coin_win')],
        'Whenever you win a coin flip, create two tapped Treasure tokens.'
      ),
    ],
  ],

  // 37. Shadow Puppeteers
  [
    'Shadow Puppeteers',
    () => [
      trigEff(
        'f3_shadow_puppeteers_etb',
        'etb',
        [
          {
            type: 'create_token',
            count: 2,
            name: 'Faerie Rogue',
            power: 1,
            toughness: 1,
            colors: ['B'],
            typeLine: 'Token Creature — Faerie Rogue',
            keywords: ['Flying'],
          },
        ],
        'When Shadow Puppeteers enters, create two 1/1 black Faerie Rogue creature tokens with flying.'
      ),
      trigEff(
        'f3_shadow_puppeteers_atk',
        'attacks',
        [sh('v4:f3_shadow_puppeteers_dragon')],
        'Whenever a creature you control with flying attacks, you may have it become a red Dragon with base power and toughness 4/4 in addition to its other colors and types until end of turn.'
      ),
    ],
  ],

  // 38. Shoreline Looter
  [
    'Shoreline Looter',
    () => [
      staticEff(
        'f3_shoreline_looter_unblockable',
        [sh('static_engine:unblockable_self')],
        "Shoreline Looter can't be blocked."
      ),
      trigEff(
        'f3_shoreline_looter_dmg',
        'deals_combat_damage_to_player',
        [sh('v4:f3_shoreline_looter')],
        'Threshold — Whenever Shoreline Looter deals combat damage to a player, draw a card. Then discard a card unless there are seven or more cards in your graveyard.'
      ),
    ],
  ],

  // 39. Shrieking Drake
  [
    'Shrieking Drake',
    () => [
      trigEff(
        'f3_shrieking_drake_etb',
        'etb',
        [sh('v4:f3_shrieking_drake')],
        "When Shrieking Drake enters, return a creature you control to its owner's hand."
      ),
    ],
  ],

  // 40. Skyhunter Strike Force
  [
    'Skyhunter Strike Force',
    () => [
      trigEff(
        'f3_skyhunter_melee',
        'attacks',
        [sh('v4:f3_melee_trigger')],
        'Melee (Whenever this creature attacks, it gets +1/+1 until end of turn for each opponent you attacked this combat.)'
      ),
      staticEff(
        'f3_skyhunter_lieutenant',
        [sh('static_engine:skyhunter_lieutenant_melee')],
        'Lieutenant — As long as you control your commander, other creatures you control have melee.'
      ),
    ],
  ],

  // 41. Songcrafter Mage
  [
    'Songcrafter Mage',
    () => [
      trigEff(
        'f3_songcrafter_mage_etb',
        'etb',
        [sh('v4:f3_songcrafter_mage')],
        'When Songcrafter Mage enters, target instant or sorcery card in your graveyard gains harmonize until end of turn. Its harmonize cost is equal to its mana cost.'
      ),
    ],
  ],

  // 42. Sorceress Queen
  [
    'Sorceress Queen',
    () => [
      actEff(
        'f3_sorceress_queen',
        { tap: true },
        [sh('v4:f3_sorceress_queen')],
        '{T}: Target creature other than Sorceress Queen has base power and toughness 0/2 until end of turn.'
      ),
    ],
  ],

  // 43. Soulcatcher
  [
    'Soulcatcher',
    () => [
      trigEff(
        'f3_soulcatcher',
        'dies',
        [sh('v4:f3_soulcatcher')],
        'Whenever a creature with flying dies, put a +1/+1 counter on Soulcatcher.'
      ),
    ],
  ],

  // 44. Sower of Discord
  [
    'Sower of Discord',
    () => [
      staticEff(
        'f3_sower_of_discord',
        [sh('static_engine:sower_of_discord')],
        'As Sower of Discord enters, choose two players. Whenever damage is dealt to one of the chosen players, the other chosen player also loses that much life.'
      ),
    ],
  ],

  // 45. Spectrum Sentinel
  [
    'Spectrum Sentinel',
    () => [
      staticEff(
        'f3_spectrum_sentinel_prot',
        [sh('static_engine:protection_multicolored')],
        'Protection from multicolored'
      ),
      trigEff(
        'f3_spectrum_sentinel_land',
        'etb',
        [sh('v4:f3_gain_life:1')],
        'Whenever a nonbasic land an opponent controls enters, you gain 1 life.'
      ),
    ],
  ],

  // 46. Spellwild Ouphe
  [
    'Spellwild Ouphe',
    () => [
      staticEff(
        'f3_spellwild_ouphe',
        [sh('static_engine:spellwild_ouphe')],
        'Spells that target Spellwild Ouphe cost {2} less to cast.'
      ),
    ],
  ],

  // 47. Steel Golem
  [
    'Steel Golem',
    () => [
      staticEff(
        'f3_steel_golem',
        [sh('static_engine:steel_golem')],
        "You can't cast creature spells."
      ),
    ],
  ],

  // 48. Steel-Plume Marshal
  [
    'Steel-Plume Marshal',
    () => [
      trigEff(
        'f3_steel_plume_marshal',
        'attacks',
        [sh('v4:f3_steel_plume_marshal')],
        'Whenever Steel-Plume Marshal attacks, other attacking creatures you control with flying get +2/+2 until end of turn.'
      ),
    ],
  ],

  // 49. Stridehangar Automaton
  [
    'Stridehangar Automaton',
    () => [
      staticEff(
        'f3_stridehangar_lord',
        [sh('v4:static:tribal_pt:thopter:own:+1/+1')],
        'Thopters you control get +1/+1.'
      ),
      staticEff(
        'f3_stridehangar_rep',
        [sh('static_engine:stridehangar_thopter_replacement')],
        'If one or more artifact tokens would be created under your control, those tokens plus an additional 1/1 colorless Thopter artifact creature token with flying are created instead.'
      ),
    ],
  ],

  // 50. Stunt Double
  [
    'Stunt Double',
    () => [
      staticEff(
        'f3_stunt_double_clone',
        [sh('static_engine:clone_any_creature')],
        'You may have Stunt Double enter as a copy of any creature on the battlefield.'
      ),
    ],
  ],

  // 51. Summon: Esper Valigarmanda
  [
    'Summon: Esper Valigarmanda',
    () => [
      trigEff(
        'f3_valigarmanda_ch1_exile',
        undefined,
        [sh('v4:f3_valigarmanda_ch1')],
        'I — Exile an instant or sorcery card from each graveyard.'
      ),
      trigEff(
        'f3_valigarmanda_ch2_cast',
        undefined,
        [sh('v4:f3_valigarmanda_ch234')],
        'II — Add {R} for each lore counter on this Saga. You may cast an instant or sorcery card exiled with this Saga, and mana of any type can be spent to cast that spell.'
      ),
      trigEff(
        'f3_valigarmanda_ch3_cast',
        undefined,
        [sh('v4:f3_valigarmanda_ch234')],
        'III — Add {R} for each lore counter on this Saga. You may cast an instant or sorcery card exiled with this Saga, and mana of any type can be spent to cast that spell.'
      ),
      trigEff(
        'f3_valigarmanda_ch4_cast',
        undefined,
        [sh('v4:f3_valigarmanda_ch234')],
        'IV — Add {R} for each lore counter on this Saga. You may cast an instant or sorcery card exiled with this Saga, and mana of any type can be spent to cast that spell.'
      ),
    ],
  ],

  // 52. Teething Wurmlet
  [
    'Teething Wurmlet',
    () => [
      staticEff(
        'f3_teething_wurmlet_dt',
        [sh('static_engine:teething_wurmlet_deathtouch')],
        'Teething Wurmlet has deathtouch as long as you control three or more artifacts.'
      ),
      trigEff(
        'f3_teething_wurmlet_etb',
        'etb',
        [sh('v4:f3_teething_wurmlet')],
        'Whenever an artifact you control enters, you gain 1 life. If this is the first time this ability has resolved this turn, put a +1/+1 counter on Teething Wurmlet.'
      ),
    ],
  ],

  // 53. Temur Battlecrier
  [
    'Temur Battlecrier',
    () => [
      staticEff(
        'f3_temur_battlecrier',
        [sh('static_engine:temur_battlecrier_cost')],
        'During your turn, spells you cast cost {1} less to cast for each creature you control with power 4 or greater.'
      ),
    ],
  ],

  // 54. Thief of Sanity
  [
    'Thief of Sanity',
    () => [
      trigEff(
        'f3_thief_of_sanity',
        'deals_combat_damage_to_player',
        [sh('v4:f3_thief_of_sanity')],
        "Whenever Thief of Sanity deals combat damage to a player, look at the top three cards of that player's library, exile one of them face down, then put the rest into their graveyard. You may cast that card for as long as it remains exiled, and mana of any type can be spent to cast that spell."
      ),
    ],
  ],

  // 55. Tidal Barracuda
  [
    'Tidal Barracuda',
    () => [
      staticEff(
        'f3_tidal_barracuda_flash',
        [sh('static_engine:tidal_barracuda_flash')],
        'Any player may cast spells as though they had flash.'
      ),
      staticEff(
        'f3_tidal_barracuda_silence',
        [sh('static_engine:tidal_barracuda_silence')],
        "Your opponents can't cast spells during your turn."
      ),
    ],
  ],

  // 56. Timber Paladin
  [
    'Timber Paladin',
    () => [
      staticEff(
        'f3_timber_paladin',
        [sh('static_engine:timber_paladin')],
        'As long as Timber Paladin is enchanted by 1 Aura it is base 3/3; by 2 Auras base 5/5 with vigilance; by 3+ Auras base 10/10 with vigilance and trample.'
      ),
    ],
  ],

  // 57. Topplegeist
  [
    'Topplegeist',
    () => [
      trigEff(
        'f3_topplegeist_etb',
        'etb',
        [sh('v4:f3_tap_opp_creature')],
        'When Topplegeist enters, tap target creature an opponent controls.'
      ),
      trigEff(
        'f3_topplegeist_delirium',
        'upkeep',
        [sh('v4:f3_topplegeist_delirium')],
        "Delirium — At the beginning of each opponent's upkeep, if there are four or more card types among cards in your graveyard, tap target creature that player controls."
      ),
    ],
  ],

  // 58. Tough Cookie
  [
    'Tough Cookie',
    () => [
      trigEff(
        'f3_tough_cookie_etb',
        'etb',
        [
          {
            type: 'create_token',
            count: 1,
            name: 'Food',
            power: 0,
            toughness: 0,
            colors: [],
            typeLine: 'Token Artifact — Food',
          },
        ],
        'When Tough Cookie enters, create a Food token.'
      ),
      actEff(
        'f3_tough_cookie_anim',
        { mana: '{2}{G}' },
        [sh('v4:f3_tough_cookie_anim')],
        '{2}{G}: Until end of turn, target noncreature artifact you control becomes a 4/4 artifact creature.'
      ),
      actEff(
        'f3_tough_cookie_food',
        { mana: '{2}', tap: true, sacrificeSelf: true },
        [{ type: 'gain_life', amount: 3, target: 'self' }],
        '{2}, {T}, Sacrifice Tough Cookie: You gain 3 life.'
      ),
    ],
  ],

  // 59. Triton Fortune Hunter
  [
    'Triton Fortune Hunter',
    () => [
      trigEff(
        'f3_triton_fortune_hunter',
        'becomes_target',
        [sh('v4:f3_heroic_draw:1')],
        'Heroic — Whenever you cast a spell that targets Triton Fortune Hunter, draw a card.'
      ),
    ],
  ],

  // 60. Tuktuk Scrapper
  [
    'Tuktuk Scrapper',
    () => [
      trigEff(
        'f3_tuktuk_scrapper',
        'etb',
        [sh('v4:f3_tuktuk_scrapper')],
        "Whenever Tuktuk Scrapper or another Ally you control enters, you may destroy target artifact. If that artifact is put into a graveyard this way, Tuktuk Scrapper deals damage to that artifact's controller equal to the number of Allies you control."
      ),
    ],
  ],

  // 61. Umbra Mystic
  [
    'Umbra Mystic',
    () => [
      staticEff(
        'f3_umbra_mystic',
        [sh('static_engine:umbra_mystic')],
        'Auras attached to permanents you control have umbra armor.'
      ),
    ],
  ],

  // 62. Valley Mightcaller
  [
    'Valley Mightcaller',
    () => [
      trigEff(
        'f3_valley_mightcaller',
        'etb',
        [sh('v4:f3_add_self_plus1:1')],
        'Whenever another Frog, Rabbit, Raccoon, or Squirrel you control enters, put a +1/+1 counter on Valley Mightcaller.'
      ),
    ],
  ],

  // 63. Valley Questcaller
  [
    'Valley Questcaller',
    () => [
      trigEff(
        'f3_valley_questcaller_etb',
        'etb',
        [{ type: 'scry', amount: 1 }],
        'Whenever one or more other Rabbits, Bats, Birds, and/or Mice you control enter, scry 1.'
      ),
      staticEff(
        'f3_valley_questcaller_lord',
        [sh('static_engine:valley_questcaller_lord')],
        'Other Rabbits, Bats, Birds, and Mice you control get +1/+1.'
      ),
    ],
  ],

  // 64. Vedalken Plotter
  [
    'Vedalken Plotter',
    () => [
      trigEff(
        'f3_vedalken_plotter',
        'etb',
        [sh('v4:f3_vedalken_plotter')],
        'When Vedalken Plotter enters, exchange control of target land you control and target land an opponent controls.'
      ),
    ],
  ],

  // 65. Voice of the Blessed
  [
    'Voice of the Blessed',
    () => [
      trigEff(
        'f3_voice_of_blessed_lifegain',
        'gain_life',
        [{ type: 'add_counters', counterType: '+1/+1', amount: 1, target: 'self' }],
        'Whenever you gain life, put a +1/+1 counter on Voice of the Blessed.'
      ),
      staticEff(
        'f3_voice_of_blessed_thresholds',
        [sh('static_engine:voice_of_the_blessed')],
        'As long as Voice of the Blessed has four or more +1/+1 counters on it, it has flying and vigilance. As long as it has ten or more +1/+1 counters on it, it has indestructible.'
      ),
    ],
  ],

  // 66. Voracious Tome-Skimmer
  [
    'Voracious Tome-Skimmer',
    () => [
      trigEff(
        'f3_voracious_tome_skimmer',
        'cast_spell',
        [sh('v4:f3_voracious_tome_skimmer')],
        "Whenever you cast a spell during an opponent's turn, you may pay 1 life. If you do, draw a card."
      ),
    ],
  ],

  // 67. War-Wing Siren
  [
    'War-Wing Siren',
    () => [
      trigEff(
        'f3_war_wing_siren',
        'becomes_target',
        [sh('v4:f3_heroic_plus1:1')],
        'Heroic — Whenever you cast a spell that targets War-Wing Siren, put a +1/+1 counter on War-Wing Siren.'
      ),
    ],
  ],

  // 68. Weeping Angel
  [
    'Weeping Angel',
    () => [
      trigEff(
        'f3_weeping_angel_freeze',
        'cast_spell',
        [sh('v4:f3_weeping_angel_freeze')],
        "Whenever an opponent casts a creature spell, Weeping Angel isn't a creature until end of turn."
      ),
      staticEff(
        'f3_weeping_angel_combat_rep',
        [sh('static_engine:weeping_angel_combat_shuffle')],
        "If Weeping Angel would deal combat damage to a creature, prevent that damage and that creature's owner shuffles it into their library."
      ),
    ],
  ],

  // 69. Windshaper Planetar
  [
    'Windshaper Planetar',
    () => [
      trigEff(
        'f3_windshaper_planetar',
        'etb',
        [sh('v4:f3_windshaper_planetar')],
        'When Windshaper Planetar enters during the declare attackers step, for each attacking creature, you may reselect which player or permanent that creature is attacking.'
      ),
    ],
  ],

  // 70. Yuriko, the Tiger's Shadow
  [
    "Yuriko, the Tiger's Shadow",
    () => [
      staticEff(
        'f3_yuriko_commander_ninjutsu',
        [sh('static_engine:commander_ninjutsu:{U}{B}')],
        'Commander ninjutsu {U}{B}'
      ),
      trigEff(
        'f3_yuriko_ninja_dmg',
        'deals_combat_damage_to_player',
        [sh('commander_effect:yuriko_flip')],
        "Whenever a Ninja you control deals combat damage to a player, reveal the top card of your library and put that card into your hand. Each opponent loses life equal to that card's mana value."
      ),
    ],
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

/** Map of lowercase canonical card names -> effect factories for all 70 Wave F3 Creatures (M–Z). */
export const FDTOMLIN_CREATURES_B: Readonly<Record<string, EffectFactory>> = Object.freeze(
  Object.fromEntries(
    FDTOMLIN_CREATURES_B_ENTRIES.flatMap(([name, factory]) => {
      const entries: Array<[string, EffectFactory]> = [[normalizeKey(name), factory]];
      if (name.includes(' // ')) {
        const front = normalizeKey(name.split(' // ')[0]);
        entries.push([front, factory]);
      }
      return entries;
    })
  )
);

/** All 70 canonical card names in the fdtomlin Wave F3 Creatures (M–Z) scripted registry. */
export const FDTOMLIN_CREATURES_B_NAMES: readonly string[] = Object.freeze(
  FDTOMLIN_CREATURES_B_ENTRIES.map(([name]) => name)
);

/**
 * Look up a hand-scripted Wave F3 creature card definition for `card`.
 * Returns `CompiledCardEffect[]` if registered, or `null` to fall through.
 */
export function getFdtomlinCreaturesBEffects(card: CardData): CompiledCardEffect[] | null {
  const key = normalizeKey(card.name);
  const factory = FDTOMLIN_CREATURES_B[key];
  return factory ? factory() : null;
}
