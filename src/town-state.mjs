import fs from 'node:fs/promises';
import path from 'node:path';
import {Catalog} from './catalog.mjs';
import {loadSaveContentRoots, readSaveDocuments} from './saves.mjs';

const saveNames = ['game', 'estate', 'roster', 'town', 'quest', 'progression', 'raid'];
const names = saveNames.map(name => `persist.${name}.json`);

function savedSlots(activity) {
  return Object.entries(activity ?? {})
    .filter(([, value]) => value && typeof value === 'object' && 'hero' in value)
    .map(([slot, value]) => ({
      slot: Number(slot),
      hero_guid: value.hero ? String(value.hero) : null,
      visits_remaining: value.visitsRemaining ?? null,
      resident_occupied: value.resident_occupied ?? null
    }));
}

async function buildingDefinition(id, roots) {
  let requirements = null;
  const definitions = new Map();
  const sources = [];
  const unreadable = [];
  for (const root of roots) {
    const dir = path.join(root, 'campaign', 'town', 'buildings', id);
    const files = await fs.readdir(dir).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const file of files.filter(name => name.endsWith('.building.json')).sort()) {
      const filename = path.join(dir, file);
      const text = (await fs.readFile(filename, 'utf8')).trimStart();
      if (!text.startsWith('{')) {
        unreadable.push(filename);
        continue;
      }
      const definition = JSON.parse(text);
      sources.push(filename);
      if (definition.requirements) requirements = definition.requirements;
      for (const {id, data} of definition.data?.activities ?? []) {
        const previous = definitions.get(id) ?? {};
        definitions.set(id, {...previous, ...data});
      }
    }
  }
  return {requirements, definitions, sources, unreadable};
}

function progressionMet(requirements, completed) {
  if (!requirements) return null;
  if (completed != null && completed < requirements.number_of_quests_finished) return false;
  if (Object.keys(requirements).some(key => !['number_of_quests_finished', 'highest_dungeon_level'].includes(key))) return null;
  if (requirements.highest_dungeon_level > 0 || (requirements.number_of_quests_finished > 0 && completed == null)) return null;
  return true;
}

async function readBuilding([id, saved], roots, completed) {
  const content = await buildingDefinition(id, roots);
  const activities = Object.entries(saved.activities ?? {}).flatMap(([activityId, record]) => {
    const definition = content.definitions.get(activityId);
    const slots = savedSlots(record);
    // The sanitarium also serializes parallel quirk choice records under activities.
    if (!slots.length && !definition) return [];
    const basePrice = definition?.cost_upgrades?.find(row => !row.upgrade_requirement_code);
    const baseSlots = definition?.slot_upgrades?.find(row => !row.upgrade_requirement_code);
    return [{
      id: activityId, slots, base_cost: basePrice?.cost_currency ?? null,
      base_slot_count: baseSlots?.number_of_slots ?? null, requirements: definition?.requirements ?? null
    }];
  });
  return {
    id, requirements: content.requirements,
    progression_requirements_met: content.unreadable.length ? null : progressionMet(content.requirements, completed),
    activities, stores: Object.keys(saved.store ?? {}), definition_files: content.sources,
    unreadable_definition_files: content.unreadable
  };
}

function quest(record) {
  return {
    id: record.id, type: record.type, dungeon: record.dungeon, map_name: record.map_name,
    difficulty: record.difficulty, length: record.length, is_plot_quest: record.is_plot_quest,
    rewards: Object.values(record.completion_reward?.items_definition?.items ?? {})
      .map(({type, id, amount}) => ({type, id, amount}))
  };
}

function raidInventory(items) {
  if (!items) return {supplies: {counts: null}, raid_loot: {gold: null, items: null}};
  const counts = {};
  const loot = [];
  for (const [slot, item] of Object.entries(items)) {
    if (item.type === 'supply' || item.type === 'provision') {
      const id = item.id || (item.type === 'provision' ? 'food' : item.type);
      counts[id] = (counts[id] ?? 0) + item.amount;
    } else {
      loot.push({slot: Number(slot), type: item.type, id: item.id, amount: item.amount});
    }
  }
  const gold = loot.filter(item => item.type === 'gold').reduce((sum, item) => sum + item.amount, 0);
  return {supplies: {counts}, raid_loot: {gold, items: loot}};
}

async function contentFiles(root, relative, suffix) {
  const dir = path.join(root, relative);
  const names = await fs.readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return names.filter(name => name.endsWith(suffix)).sort().map(name => path.join(dir, name));
}

async function quirkContent(roots, ids) {
  const entries = new Map([...ids].map(id => [id, {}]));
  if (!entries.size) return entries;
  for (const root of roots) {
    for (const file of await contentFiles(root, 'shared/quirk', 'quirk_library.json')) {
      const text = (await fs.readFile(file, 'utf8')).trimStart();
      if (!text.startsWith('{')) continue;
      for (const record of JSON.parse(text).quirks ?? []) {
        if (entries.has(record.id)) Object.assign(entries.get(record.id), {record, definition_file: file});
      }
    }
    for (const file of await contentFiles(root, 'localization', '.string_table.xml')) {
      const xml = await fs.readFile(file, 'utf8');
      if (!xml.includes('str_quirk_')) continue;
      const zh = xml.match(/<language\s+id=["']schinese["'][^>]*>([\s\S]*?)<\/language>/)?.[1];
      if (!zh) continue;
      for (const [,kind,id,value] of zh.matchAll(/<entry\s+id=["']str_quirk_(name|description)_([^"']+)["']\s*>\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*<\/entry>/g)) {
        if (value.trim() && entries.has(id)) entries.get(id)[kind] = value.trim();
      }
    }
  }
  return entries;
}

export async function readTownState(config) {
  const {docs, files} = await readSaveDocuments(config.save_dir, names);
  const [game, estate, roster, town, quests, progression, raid] = names.map(name => docs[name]);
  if (!game || !roster) throw Error('SAVE_NOT_FOUND: choose a profile directory with game and roster saves');
  const catalog = new Catalog(config.game_root, config.content_roots ?? []);
  await loadSaveContentRoots(game, catalog);

  const completed = progression?.total_quests_finished ?? null;
  const buildings = town?.buildings ? await Promise.all(Object.entries(town.buildings)
    .map(entry => readBuilding(entry, catalog.roots, completed))) : null;
  const assigned = new Map();
  for (const building of buildings ?? []) {
    for (const activity of building.activities) {
      for (const slot of activity.slots) {
        if (slot.hero_guid) assigned.set(slot.hero_guid, {
          building_id: building.id, activity_id: activity.id, slot: slot.slot, visits_remaining: slot.visits_remaining
        });
      }
    }
  }
  const heroEntries = Object.entries(roster.heroes ?? {});
  const ids = new Set(heroEntries.flatMap(([, entry]) => Object.keys(entry.hero_file_data?.raw_data?.base_root?.quirks ?? {})));
  const quirkDefinitions = await quirkContent(catalog.roots, ids);
  const heroes = heroEntries.map(([guid, entry]) => {
    const hero = entry.hero_file_data?.raw_data?.base_root ?? {};
    const quirks = hero.quirks == null ? null : Object.entries(hero.quirks).map(([id, saved]) => {
      const content = quirkDefinitions.get(id);
      const def = content.record;
      const blocked = (buildings ?? []).flatMap(building => building.activities
        .filter(activity => activity.requirements?.some(rule =>
          rule.type === 'not_have_quirks' && rule.data?.quirk_library_names?.includes(id)))
        .map(activity => ({building: building.id, activity: activity.id})));
      return {id, name: content.name ?? null, description: content.description ?? null,
        is_locked: saved?.is_locked ?? null, is_positive: def?.is_positive ?? null, is_disease: def?.is_disease ?? null,
        buffs: def?.buffs ?? null, curio: def?.curio_tag ? {tag: def.curio_tag, chance: def.curio_tag_chance, keep_loot: def.keep_loot} : null,
        blocked_activities: buildings == null ? null : blocked, definition_file: content.definition_file ?? null};
    });
    return {
      guid, name: hero.actor?.name ?? null, class_id: hero.heroClass ?? null,
      stress: hero.m_Stress ?? null, hp: hero.actor?.current_hp ?? null, roster_status: hero['roster.status'] ?? null,
      roster_building: hero['roster.building_name'] || null, activity: assigned.get(guid) ?? null, quirks
    };
  });
  const balances = estate?.wallet
    ? Object.fromEntries(Object.values(estate.wallet).map(({type, amount}) => [type, amount])) : null;
  const active = game.inraid === true ? raid : null;
  let location = 'unknown';
  if (game.inraid === false) location = 'town';
  else if (active?.inbattle === false) location = 'expedition';
  else if (active?.inbattle === true) location = 'battle';
  return {
    source: 'save+content', profile: path.basename(config.save_dir), live: false, observed_at: new Date().toISOString(),
    location, in_raid: game.inraid ?? null, in_battle: game.inraid === false ? false : active?.inbattle ?? null,
    wallet: {gold: balances?.gold ?? null, balances}, roster: heroes,
    party: {hero_guids: active?.party?.heroes?.map(String) ?? null},
    last_party_guids: roster.last_party?.last_party_guids?.map(String) ?? null,
    ...raidInventory(active?.party?.inventory?.items),
    active_quest: active?.raid_instance ? quest(active.raid_instance) : null,
    quests: quests?.quests ? Object.entries(quests.quests).map(([slot, record]) => ({slot: Number(slot), ...quest(record)})) : null,
    completed_quests: completed, buildings, missing_mods: catalog.missingMods, ambiguous_mods: catalog.ambiguousMods,
    sources: {
      location: ['persist.game.json:inraid', 'persist.raid.json:inbattle'],
      wallet: 'persist.estate.json:wallet', roster: 'persist.roster.json:heroes',
      activity: 'persist.town.json:buildings.*.activities.*.*.hero',
      party: 'persist.raid.json:party.heroes (rank 1 first)',
      last_party_guids: 'persist.roster.json:last_party.last_party_guids (saved order)',
      supplies: 'persist.raid.json:party.inventory.items (supply, provision)', raid_loot: 'persist.raid.json:party.inventory.items (other types)',
      active_quest: 'persist.raid.json:raid_instance', quests: 'persist.quest.json:quests',
      buildings: 'persist.town.json:buildings and each building.definition_files',
      completed_quests: 'persist.progression.json:total_quests_finished'
    },
    files: files.filter(file => file.bytes).map(file => ({name: file.name, modified_at: file.stat.mtime.toISOString()}))
  };
}
