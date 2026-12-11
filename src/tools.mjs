import {townTools,compileTownSteps} from './town-plan.mjs';
import {readTownState} from './town-state.mjs';
import {compactState,agentState} from './rules.mjs';
const str={type:'string'}, integer={type:'integer'};
const detail={enum:['agent','full']};
const project=(s,args)=>args.include_raw?compactState(s,true):args.detail==='full'?compactState(s):agentState(s);
const schema=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
export const tools=[
 ...townTools,
 {name:'dd_status',description:'检查游戏进程、MCP配置与校准状态。',inputSchema:schema()},
 {name:'dd_bridge_status',description:'只读探测已注入桥接及游戏主线程响应；不会自动注入，也不会发送技能、鼠标或按键事件。semantic_skill_selection表示按技能ID选择能力，校准状态另见input_calibrated与semantic_selection_calibrated。',inputSchema:schema()},
 {name:'dd_bridge_attach',description:'加载受支持版本的本地桥接DLL并验证游戏主线程响应，恢复本会话曾显式停用的桥接。仅安装与探测，不操作英雄，不更改后端配置。',inputSchema:schema()},
 {name:'dd_bridge_detach',description:'恢复SDL事件入口并停用本会话的桥接输入；同一MCP会话后续操作会拒绝，直到dd_bridge_attach恢复。DLL保留至游戏退出。进行中的操作不可同时停用。',inputSchema:schema()},
 {name:'dd_begin_encounter',description:'在第1回合第一名英雄执行任何技能/补给/移动前初始化本会话的技能次数账本。应从战斗开始持续连接。中途加入不可重建次数；重复调用不会重置已记录次数。返回当前状态。',inputSchema:schema()},
 {name:'dd_choose_sacrifice',description:'不可逆英雄牺牲：只用于Heart of Darkness的kill_pill（到造物主身边来）玩家选人阶段。单击指定英雄执行致死效果。必须使用interaction.choice_token及候选hero_id；派发后禁止重试。',inputSchema:schema({choice_token:str,hero_id:str},['choice_token','hero_id'])},
 {name:'dd_get_log',description:'返回服务启动后观测到的最近最多6步战斗日志。未知技能/命中/暴击保持null；effects是状态差分，不证明因果。',inputSchema:schema({limit:{type:'integer',minimum:1,maximum:6}})},
 {name:'dd_get_state',description:'读取战斗、双方和背包。默认agent决策视图，增益见status_effects.modifiers.entries；detail:full保留原始定义/重复状态，include_raw:true包含存档树。save不证明实时可操作。',inputSchema:schema({source:{enum:['auto','save','memory']},detail,include_raw:{type:'boolean'}})},
 {name:'dd_wait_player_turn',description:'等待新的可操作玩家行动，返回完整实时状态和turn_token。特殊牺牲选择返回kind:hero_sacrifice和requires_attention，必须另行处理。超时后可再次调用。存档变更不能代替实时回合判断。',inputSchema:schema({after_token:str,timeout_ms:{type:'integer',minimum:1,maximum:55000}})},
 {name:'dd_act',description:'为当前角色施放技能；全队友方AOE（targeting_mode:whole_party）选技能后点击当前行动英雄的实时站位，target_id可省略并自动设为actor_id；其他技能必须指定合法目标。可先用一个补给。必须使用最新turn_token；自行行动/移动会使旧token失效。continues_turn:true用新token继续。已派发而未确认时禁止重试。',inputSchema:schema({turn_token:str,actor_id:str,skill_id:str,target_id:str,supply:schema({slot:{type:'integer',minimum:0},target_id:str},['slot','target_id'])},['turn_token','actor_id','skill_id'])},
 {name:'dd_move',description:'战斗中移动当前行动英雄，to_rank为目标站位（1最前，4最后）。检查职业前后移动距离；消耗该次行动。rejected表示未派发；dispatched结果禁止重试。',inputSchema:schema({turn_token:str,actor_id:str,to_rank:{type:'integer',minimum:1,maximum:4}},['turn_token','actor_id','to_rank'])},
 {name:'dd_get_skills',description:'读取角色技能的原始定义与结构化参数，包括精准/伤害/暴击修正、施放与目标位置、效果ID。不是计算后的中文提示文本。Mod/DLC需按加载顺序配置content_roots。',inputSchema:schema({class_id:str},['class_id'])},
 {name:'dd_scan_value',description:'只读扫描Darkest.exe内存中的i32/f32精确数值，用于校准HP/压力等。返回地址候选；改变数值后传入candidates缩小结果。不会修改内存。',inputSchema:schema({type:{enum:['i32','f32']},value:{type:'number'},limit:{type:'integer',minimum:1,maximum:10000},candidates:{type:'array',items:str,maxItems:10000}},['type','value'])}
];
export function validate(value,s,path='arguments') {
 if(s.enum&&!s.enum.includes(value))throw Error(path+': invalid enum');
 if(s.type==='object') {
   if(!value||typeof value!=='object'||Array.isArray(value))throw Error(path+': object required');
   for(const k of s.required??[])if(!(k in value))throw Error(path+'.'+k+': required');
   for(const[k,v]of Object.entries(value)){if(!s.properties[k])throw Error(path+'.'+k+': unknown');validate(v,s.properties[k],path+'.'+k);}
 } else if(s.type==='array') {
   if(!Array.isArray(value)||value.length>(s.maxItems??Infinity))throw Error(path+': invalid array');
   for(const x of value)validate(x,s.items,path+'[]');
 } else if(s.type==='integer'||s.type==='number') {
   if(typeof value!=='number'||!Number.isFinite(value)||s.type==='integer'&&!Number.isInteger(value)||value<(s.minimum??-Infinity)||value>(s.maximum??Infinity))throw Error(path+': invalid number');
 } else if(s.type&&typeof value!==s.type)throw Error(path+': '+s.type+' required');
}
export async function callTool(engine,name,args,signal) {
 const tool=tools.find(t=>t.name===name);if(!tool)throw Error('Unknown tool '+name);
 validate(args,tool.inputSchema);
 switch(name) {
   case 'dd_town_observe':return readTownState(engine.config);
   case 'dd_town_run':return {status:'preview',plan:compileTownSteps(args.steps)};
   case 'dd_status':return engine.doctor();
   case 'dd_bridge_status':return engine.bridge('bridge_probe');
   case 'dd_bridge_attach':return engine.bridge('bridge_attach');
   case 'dd_bridge_detach':return engine.bridge('bridge_detach');
   case 'dd_begin_encounter':{
     const s=await engine.snapshot('memory');
     if(engine.usage&&engine.usage.anchor===engine.usage.key(s))return {status:'already_initialized',state:compactState(s)};
     engine.beginEncounterTracking(s);return {status:'initialized',source:'observed session actions, not direct memory usage counters',state:compactState(await engine.snapshot('memory'))};
   }
   case 'dd_choose_sacrifice':{const r=await engine.chooseSacrifice(args,signal);if(r.state)r.state=project(r.state,args);return r;}
   case 'dd_get_log':await engine.snapshot('auto');return engine.journal.view(args.limit??6);
   case 'dd_get_state':return project(await engine.observeSnapshot(args.source??'auto'),args);
   case 'dd_wait_player_turn':{const r=await engine.waitTurn(args.after_token,args.timeout_ms??30000,signal);if(r.state)r.state=project(r.state,args);return r;}
   case 'dd_act':{const r=await engine.act(args,signal);if(r.state)r.state=project(r.state,args);return r;}
   case 'dd_move':{const r=await engine.move(args,signal);if(r.state)r.state=project(r.state,args);return r;}
   case 'dd_get_skills':if(!/^[a-zA-Z0-9_-]+$/.test(args.class_id))throw Error('Invalid class_id');await engine.snapshot('save');return {class_id:args.class_id,skills:engine.catalog.skills(args.class_id)};
   case 'dd_scan_value':return engine.native.call('scan',{...engine.args(),...args,limit:args.limit??2000});
 }
}
export const isActionFailure=data=>['rejected','interrupted','unconfirmed'].includes(data?.status);
