import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {readTownState} from '../src/town-state.mjs';

async function profile(t, extra) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arena-town-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const saves = {
    game: {inraid: true},
    roster: {
      heroes: {17: {hero_file_data: {raw_data: {base_root: {
        heroClass: 'plague_doctor', actor: {name: 'Rain', current_hp: 20},
        m_Stress: 33, 'roster.status': 1, 'roster.building_name': ''
      }}}}},
      last_party: {last_party_guids: [2, 17]}
    },
    estate: {wallet: {0: {type: 'gold', amount: 4300}}},
    raid: {inbattle: true, party: {heroes: [17, 2], inventory: {items: {
      0: {type: 'gold', id: '', amount: 700}, 1: {type: 'supply', id: 'torch', amount: 8},
      2: {type: 'supply', id: 'torch', amount: 2}, 3: {type: 'provision', id: '', amount: 4},
      4: {type: 'gem', id: 'jade', amount: 1}
    }}}, raid_instance: {id: 'explore_1'}},
    quest: {quests: {0: {id: 'explore_1', dungeon: 'crypts', difficulty: 1, length: 1}}},
    ...extra
  };
  await Promise.all(Object.entries(saves).map(([name, base_root]) =>
    fs.writeFile(path.join(dir, `persist.${name}.json`), JSON.stringify({base_root}))));
  return {game_root: dir, save_dir: dir};
}

test('wallet, carried gold, supply stacks and party order remain distinct', async t => {
  const state = await readTownState(await profile(t));
  assert.equal(state.location, 'battle');
  assert.equal(state.wallet.gold, 4300);
  assert.equal(state.raid_loot.gold, 700);
  assert.deepEqual(state.supplies.counts, {torch: 10, food: 4});
  assert.deepEqual(state.party.hero_guids, ['17', '2']);
  assert.deepEqual(state.last_party_guids, ['2', '17']);
  assert.equal(state.active_quest.id, 'explore_1');
  assert.equal(state.quests[0].dungeon, 'crypts');
});

test('town ignores a retained raid file and joins rest assignments to roster GUIDs', async t => {
  const config = await profile(t, {
    game: {inraid: false},
    town: {buildings: {abbey: {activities: {prayer: {
      0: {hero: 0, resident_occupied: -1, visitsRemaining: 0},
      1: {hero: 17, resident_occupied: -1, visitsRemaining: 1}
    }}}}},
    progression: {total_quests_finished: 5}
  });
  const buildingDir = path.join(config.game_root, 'campaign', 'town', 'buildings', 'abbey');
  await fs.mkdir(buildingDir, {recursive: true});
  await fs.writeFile(path.join(buildingDir, 'abbey.building.json'), JSON.stringify({
    requirements: {number_of_quests_finished: 2, highest_dungeon_level: 0},
    data: {activities: [{id: 'prayer', data: {
      slot_upgrades: [{number_of_slots: 1}], cost_upgrades: [{cost_currency: {type: 'gold', amount: 1250}}]
    }}]}
  }));
  const state = await readTownState(config);
  assert.equal(state.location, 'town');
  assert.equal(state.in_battle, false);
  assert.equal(state.party.hero_guids, null);
  assert.equal(state.raid_loot.gold, null);
  assert.equal(state.supplies.counts, null);
  assert.equal(state.active_quest, null);
  const [hero] = state.roster;
  assert.equal(hero.guid, '17');
  assert.equal(hero.stress, 33);
  assert.deepEqual(hero.activity, {building_id: 'abbey', activity_id: 'prayer', slot: 1, visits_remaining: 1});
  const [abbey] = state.buildings;
  assert.equal(abbey.progression_requirements_met, true);
  assert.equal(abbey.activities[0].base_cost.amount, 1250);
  assert.equal(abbey.activities[0].base_slot_count, 1);
  assert.equal(abbey.activities[0].slots[0].hero_guid, null);
});

test('unwritten raid and wallet data stay unknown', async t => {
  const config = await profile(t, {estate: {}});
  await fs.unlink(path.join(config.save_dir, 'persist.raid.json'));
  const state = await readTownState(config);
  assert.equal(state.location, 'unknown');
  assert.equal(state.wallet.gold, null);
  assert.equal(state.in_battle, null);
});

test('saved quirks preserve polarity, lock state, translated labels and activity exclusions', async t => {
  const config = await profile(t, {
    game: {inraid: false},
    roster: {heroes: {1: {hero_file_data: {raw_data: {base_root: {
      quirks: {god_fearing: {is_locked: true}, unknown_mod_quirk: {is_locked: false}}
    }}}}}},
    town: {buildings: {tavern: {activities: {gambling: {0: {hero: 0}}}}}}
  });
  for (const dir of ['shared/quirk', 'localization', 'campaign/town/buildings/tavern']) {
    await fs.mkdir(path.join(config.game_root, dir), {recursive: true});
  }
  await fs.writeFile(path.join(config.game_root, 'shared/quirk/quirk_library.json'), JSON.stringify({
    quirks: [{id: 'god_fearing', is_positive: false, is_disease: false, buffs: []}]
  }));
  await fs.writeFile(path.join(config.game_root, 'localization/misc.string_table.xml'),
    '<root><language id="schinese"><entry id="str_quirk_name_god_fearing"><![CDATA[敬神]]></entry></language></root>');
  await fs.writeFile(path.join(config.game_root, 'campaign/town/buildings/tavern/tavern.building.json'), JSON.stringify({
    data: {activities: [{id: 'gambling', data: {requirements: [{type: 'not_have_quirks', data: {quirk_library_names: ['god_fearing']}}]}}]}
  }));
  const {roster} = await readTownState(config);
  const [known, unknown] = roster[0].quirks;
  assert.equal(known.name, '敬神');
  assert.equal(known.is_positive, false);
  assert.equal(known.is_locked, true);
  assert.deepEqual(known.blocked_activities, [{building: 'tavern', activity: 'gambling'}]);
  assert.equal(unknown.id, 'unknown_mod_quirk');
  assert.equal(unknown.is_locked, false);
  assert.equal(unknown.is_positive, null);
});

test('local mods resolve by the saved title and distinguish missing from ambiguous titles', async t => {
  const config = await profile(t, {
    game: {inraid:false, applied_ugcs_1_0:{
      0:{source:'dir',name:'Example & Friends'},
      1:{source:'dir',name:'Missing Pack'},
      2:{source:'dir',name:'Shared Title'}
    }},
    roster: {heroes:{7:{hero_file_data:{raw_data:{base_root:{quirks:{demo_quirk:{is_locked:false}}}}}}}}
  });
  const modDir = folder => path.join(config.game_root,'mods',folder);
  for(const [folder,title] of [['folder-a','Example &amp; Friends'],['folder-b','Shared Title'],['folder-c','Shared Title']]){
    await fs.mkdir(modDir(folder), {recursive:true});
    await fs.writeFile(path.join(modDir(folder),'project.xml'), '<project><Title>'+title+'</Title></project>');
  }
  const quirkDir = path.join(modDir('folder-a'),'shared','quirk');
  await fs.mkdir(quirkDir,{recursive:true});
  const definition = path.join(quirkDir,'quirk_library.json');
  await fs.writeFile(definition,JSON.stringify({quirks:[{id:'demo_quirk',is_positive:true}]}));
  const state = await readTownState(config);
  assert.equal(state.roster[0].quirks[0].definition_file,definition);
  assert.deepEqual(state.missing_mods,['Missing Pack']);
  assert.deepEqual(state.ambiguous_mods,[{name:'Shared Title',directories:[modDir('folder-b'),modDir('folder-c')]}]);
});
