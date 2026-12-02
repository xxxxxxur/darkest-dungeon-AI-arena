import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {decodeDson} from './dson.mjs';
import {battleIdentity} from './identity.mjs';
async function localModsByTitle(root,name) {
  const base=path.join(root,'mods');
  const folders=await fs.readdir(base,{withFileTypes:true}).catch(error=>{
    if(error.code==='ENOENT')return [];
    throw error;
  });
  const matches=[];
  for(const folder of folders.filter(entry=>entry.isDirectory())){
    const dir=path.join(base,folder.name);
    const xml=await fs.readFile(path.join(dir,'project.xml'),'utf8').catch(error=>{
      if(error.code==='ENOENT')return '';
      throw error;
    });
    const title=xml.match(/<Title>\s*([^<]+?)\s*<\/Title>/i)?.[1];
    if(title?.replaceAll('&amp;','&')===name)matches.push(dir);
  }
  return matches;
}

export async function readSaveDocuments(dir,names) {
  // Read all requested files twice to avoid mixing saves from different writes.
  const read=async()=>Promise.all(names.map(async name=>{
    try {const file=path.join(dir,name);return {name,bytes:await fs.readFile(file),stat:await fs.stat(file)};}
    catch(e){if(e.code==='ENOENT')return {name,bytes:null};throw e;}
  }));
  let files;
  for(let attempt=0;attempt<5;attempt++) {
    try{
      const a=await read();await sleep(75);const b=await read();
      if(a.every((x,i)=>x.bytes===null?b[i].bytes===null:b[i].bytes?.equals(x.bytes))) {files=b;break;}
    }catch(error){if(!['EBUSY','EACCES','EPERM'].includes(error.code))throw error;await sleep(100);}
  }
  if(!files)throw Error('SAVE_BUSY: saves are still changing');
  const docs=Object.fromEntries(files.filter(f=>f.bytes).map(f=>[f.name,decodeDson(f.bytes).base_root]));
  return {files,docs};
}

export async function loadSaveContentRoots(game,catalog) {
  if(!catalog.autoRootsLoaded) {
    const dlc=Object.values(game?.dlc??{}).map(d=>d.name);
    const dlcRoot=path.join(catalog.root,'dlc');
    try{for(const d of await fs.readdir(dlcRoot)){
      const pack=path.join(dlcRoot,d);if(dlc.some(x=>d.endsWith('_'+x)))catalog.roots.push(pack);
      // New DLC bundles individual playable classes under features/, as do CC classes.
      for(const name of dlc){const feature=path.join(pack,'features',name);try{if((await fs.stat(feature)).isDirectory())catalog.roots.push(feature);}catch{}}
    }}catch{}
    catalog.missingMods=[];
    catalog.ambiguousMods=[];
    const workshop=path.resolve(catalog.root,'../../workshop/content/262060');
    for(const mod of Object.values(game?.applied_ugcs_1_0??{}).reverse()) {
      const dir=mod.source==='Steam'?path.join(workshop,mod.name):path.join(catalog.root,'mods',mod.name);
      try {
        if((await fs.stat(dir)).isDirectory()){catalog.roots.push(dir);continue;}
      }catch{}
      if(mod.source!=='Steam'){
        const matches=await localModsByTitle(catalog.root,mod.name);
        if(matches.length===1){catalog.roots.push(matches[0]);continue;}
        if(matches.length>1){catalog.ambiguousMods.push({name:mod.name,directories:matches.sort()});continue;}
      }
      catalog.missingMods.push(mod.name);
    }
    catalog.cache.clear();catalog.effectIndex=null;catalog.autoRootsLoaded=true;
  }
}

export async function saveSnapshot(dir,catalog) {
  const names=['persist.game.json','persist.roster.json','persist.raid.json','persist.upgrades.json'];
  const {files,docs}=await readSaveDocuments(dir,names);
  if(!docs['persist.roster.json'])throw Error('SAVE_NOT_FOUND: choose a profile directory');
  await loadSaveContentRoots(docs['persist.game.json'],catalog);
  const raid=docs['persist.raid.json'], roster=docs['persist.roster.json'].heroes??{};
  const party=raid?.party?.heroes;
  const ids=Array.isArray(party)?party:Object.keys(roster);
  const allies=ids.map((id,index)=>{
    const h=roster[id]?.hero_file_data?.raw_data?.base_root;
    if(!h)return {id:String(id),missing:true};
    return {id:String(id),party_index:index,name:h.actor?.name,class_id:h.heroClass,hp:h.actor?.current_hp,stress:h.m_Stress,
      actions_remaining:null,effective_stats:null,status:h.actor,quirks:h.quirks,trinkets:h.trinkets,affliction:h.affliction_type_id,virtue:h.virtue_type_id,
      skills:catalog.selectedSkills(h.heroClass,h.skills?.selected_combat_skills,id,Object.values(docs['persist.upgrades.json']?.purchases??{})),base_stats:catalog.baseStats(h.heroClass,h.weapon_rank,h.armour_rank),raw:h};
  });
  const enemies=Object.values(raid?.battle?.enemies??{}).map(e=>{
    const d=e.data??{};
    return {id:String(d.battle_guid),name:d.actor?.name,class_id:d.monster_class,hp:d.actor?.current_hp,status:d.actor,
      actions_remaining:null,effective_stats:null,base_stats:catalog.baseStats(d.monster_class,0,0,'monster'),raw:e};
  });
  return {source:'save',live:false,can_act:false,player_input:null,actor_id:null,turn_sequence:null,
    observed_at:new Date().toISOString(),revision:crypto.createHash('sha256').update(Buffer.concat(files.filter(f=>f.bytes).map(f=>f.bytes))).digest('hex'),
    files:files.filter(f=>f.bytes).map(f=>({name:f.name,modified_at:f.stat.mtime.toISOString()})),
    inbattle:raid?.inbattle??false,battle_id:battleIdentity({raw:docs}),round:raid?.battle?.round??null,raw_currentturn:raid?.battle?.currentturn??null,
    allies,enemies,inventory:Object.entries(raid?.party?.inventory?.items??{}).map(([slot,item])=>({slot:Number(slot),...item})),
    warnings:['存档是磁盘快照，不证明当前可操作。有效属性和剩余行动次数需要校准内存布局。','base_stats 是游戏文件基础参数；未合并饰品、怪癖、增益、光照与技能修正。'],raw:docs};
}
