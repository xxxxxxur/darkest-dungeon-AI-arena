import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Engine,loadConfig} from './engine.mjs';
import {tools,callTool,isActionFailure} from './tools.mjs';
import {BUILD} from './build.mjs';
const dir=path.dirname(fileURLToPath(import.meta.url));
export const maxMessageBytes=2*1024*1024;
export const rpcError=(id,code,message)=>({jsonrpc:'2.0',id,error:{code,message}});
export function createEngine(){
 const config=process.env.DD_MCP_CONFIG??path.resolve(dir,'../config.json');
 return new Engine(loadConfig(config));
}
export function createRpcSession(engine,{versions=['2024-11-05','2025-03-26','2025-06-18']}={}){
 const active=new Map();
 let initialized=false,negotiated='2025-06-18';
 const error=rpcError;
 async function handle(q){
  if(!q||Array.isArray(q)||q.jsonrpc!=='2.0'||typeof q.method!=='string'||('id'in q&&typeof q.id!=='string'&&typeof q.id!=='number'))return error(null,-32600,'Invalid request');
  if(!('id'in q)) {
    if(q.method==='notifications/cancelled')active.get(q.params?.requestId)?.abort();
    return;
  }
  if(active.has(q.id))return error(q.id,-32600,'Duplicate active request id');
  const controller=new AbortController();active.set(q.id,controller);
  try {
    let result;
    if(q.method==='initialize') {
      negotiated=versions.includes(q.params?.protocolVersion)?q.params.protocolVersion:'2025-06-18';initialized=true;
      if(process.env.DD_MCP_NO_MONITOR!=='1')engine.startMonitoring();
      result={protocolVersion:negotiated,capabilities:{tools:{}},serverInfo:{name:'darkest-dungeon-agent',version:BUILD.version},instructions:'Use dd_town_observe to read the current save and dd_town_run to preview town plans. For combat turns, use dd_wait_player_turn, then dd_act with its turn_token. If continues_turn is true, continue the same hero with the NEW returned token. Hero sacrifice is a separate irreversible interaction requiring dd_choose_sacrifice and its choice_token. A save snapshot never grants permission to act. Rejected/interrupted/unconfirmed actions are tool errors; inspect the structured reason. Do not retry dispatched or persistently blocked actions.'};
    } else if(q.method==='ping')result={};
    else if(!initialized)return error(q.id,-32002,'Initialize first');
    else if(q.method==='tools/list')result={tools};
    else if(q.method==='tools/call') {
      try{const data=await callTool(engine,q.params?.name,q.params?.arguments??{},controller.signal);result={content:[{type:'text',text:JSON.stringify(data)}],...(negotiated==='2025-06-18'?{structuredContent:data}:{}),isError:isActionFailure(data)};}
      catch(e){result={content:[{type:'text',text:JSON.stringify({error:e.message})}],isError:true};}
    } else return error(q.id,-32601,'Method not found');
    return {jsonrpc:'2.0',id:q.id,result};
  }catch(e){return error(q.id,-32603,e.message);}finally{active.delete(q.id);}
 }
 return {
  handle,
  get protocolVersion(){return negotiated;},
  get busy(){return active.size>0;},
  cancel(){for(const controller of active.values())controller.abort();}
 };
}
