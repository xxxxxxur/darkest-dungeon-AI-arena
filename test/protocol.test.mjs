import {test} from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
test('stdio MCP handshake, discovery, ping and tool errors',async t=>{
 const estate=await fs.mkdtemp(path.join(os.tmpdir(),'arena-town-rpc-'));
 t.after(()=>fs.rm(estate,{recursive:true,force:true}));
 const config=path.join(estate,'config.json');
 await fs.writeFile(config,JSON.stringify({game_root:estate,save_dir:estate}));
 for(const [name,base_root] of Object.entries({game:{inraid:false},roster:{heroes:{}},estate:{wallet:{0:{type:'gold',amount:1200}}}})){
   await fs.writeFile(path.join(estate,'persist.'+name+'.json'),JSON.stringify({base_root}));
 }
 const child=spawn(process.execPath,['src/server.mjs'],{cwd:new URL('..',import.meta.url),env:{...process.env,DD_MCP_NO_MONITOR:'1',DD_MCP_CONFIG:config},stdio:['pipe','pipe','pipe'],windowsHide:true});
 const pending=new Map();let id=0;const errors=[];child.stderr.on('data',x=>errors.push(String(x)));
 createInterface({input:child.stdout}).on('line',line=>{const r=JSON.parse(line);pending.get(r.id)?.(r);pending.delete(r.id);});
 const request=(method,params)=>new Promise((resolve,reject)=>{const key=++id;const timer=setTimeout(()=>reject(Error('MCP timeout: '+errors.join(''))),10000);pending.set(key,r=>{clearTimeout(timer);resolve(r);});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:key,method,params})+'\n');});
 try{
  let r=await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}});assert.equal(r.result.protocolVersion,'2025-06-18');
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  r=await request('tools/list');for(const name of ['dd_begin_encounter','dd_act','dd_bridge_attach','dd_bridge_status','dd_bridge_detach'])assert(r.result.tools.some(t=>t.name===name));
  const call=(name,args)=>request('tools/call',{name,arguments:args});
  assert(r.result.tools.some(tool=>tool.name==='dd_town_observe'));
  assert(r.result.tools.some(tool=>tool.name==='dd_town_run'));
  const state=(await call('dd_town_observe',{source:'save'})).result.structuredContent;
  assert.equal(state.location,'town');
  assert.equal(state.wallet.gold,1200);
  const steps=[{action:'buy',item:'food',quantity:2,unit_price:75}];
  const preview=(await call('dd_town_run',{steps,execute:false})).result.structuredContent;
  assert.equal(preview.status,'preview');
  assert.deepEqual(preview.plan.map(step=>step.target),['buy:provision','buy:provision']);
  assert.equal((await call('dd_town_run',{steps,execute:true})).result.isError,true);
  assert.equal((await call('dd_town_observe',{source:'screen'})).result.isError,true);
  assert.deepEqual((await request('ping')).result,{});
  r=await request('tools/call',{name:'dd_scan_value',arguments:{type:'f32',value:'wrong'}});assert.equal(r.result.isError,true);
  r=await request('does/not/exist');assert.equal(r.error.code,-32601);
 }finally{child.stdin.end();child.kill();}
});
