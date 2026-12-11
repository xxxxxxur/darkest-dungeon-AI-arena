const word = {type:'string'};
const amount = {type:'integer',minimum:1,maximum:100};
const object = (properties,required=[]) => ({type:'object',properties,required,additionalProperties:false});
const scenes = ['intro_notice','main_menu','slot_list','hamlet','abbey','tavern','sanitarium','stagecoach','embark','provision','provision_warning','raid_loading','raid','quest_retreat','quest_results','quest_heroes','town_report','town_tutorial','activity_log','camp_meal','camp_skills'];
const fieldSets = {
  open:['building'], close:['scene'], quest:['quest'], party:['hero','slot'],
  rest:['building','hero','activity','slot'], buy:['item','quantity','unit_price'], depart:['accept_provision_warning'],
  return_hamlet:['retreat'],start_camp:[], meal:['food'], camp_skill:['hero','skill','recipient'], end_camp:[],
  click:['scene','target','expect_scene','expect_visible','expect_absent'],
  drag:['scene','target','to','expect_scene','expect_visible','expect_absent']
};
const stepSchema = object({
  action:{enum:Object.keys(fieldSets)}, scene:{enum:scenes}, building:word, hero:word,
  activity:word, slot:{type:'integer',minimum:1,maximum:4}, item:word, quantity:amount, unit_price:{type:'integer',minimum:1},
  quest:word, skill:word, recipient:word, food:{type:'integer',minimum:0,maximum:8},accept_provision_warning:{type:'boolean'},retreat:{type:'boolean'},
  target:word, to:word, expect_scene:{enum:scenes}, expect_visible:word, expect_absent:word
},['action']);
export const townTools = [
  {name:'dd_town_observe',description:'Read the configured estate, roster, quests, activities and supplies from disk.',
    inputSchema:object({source:{enum:['save']}})},
  {name:'dd_town_run',description:'Preview a town or camping plan without sending input or spending gold.',
    inputSchema:object({steps:{type:'array',items:stepSchema,maxItems:100},execute:{enum:[false]}},['steps'])}
];

function label(value,field) {
  if(typeof value!=='string'||!value.trim()||value.length>120)throw Error('Invalid '+field);
  return value;
}
function targetStep(scene,target,expect,extra={}) {return {scene,target,expect,op:'click',...extra};}
function openBuilding(building) {
  const origin=building==='provision'?'embark':'hamlet';
  return targetStep(origin,'open:'+building,{scene:building},{ensure:true});
}
export function compileTownSteps(steps) {
  if(!Array.isArray(steps)||!steps.length||steps.length>100)throw Error('Supply 1..100 town steps');
  const out=[];
  for(const step of steps){
    const {action,scene,building,hero,activity,item,quantity,quest,skill,recipient,slot,food}=step;
    const allowed=fieldSets[action];
    if(!allowed||Object.keys(step).some(k=>k!=='action'&&!allowed.includes(k)))throw Error('Unexpected fields for '+action);
    for(const k of allowed.filter(k=>!k.startsWith('expect_')&&!['recipient','unit_price','accept_provision_warning','retreat'].includes(k))){
      if(step[k]==null)throw Error(action+' requires '+k);
      if(!['slot','food','quantity'].includes(k))label(step[k],k);
    }
    if(slot!=null&&(!Number.isInteger(slot)||slot<1||slot>(action==='rest'?3:4)))throw Error('Invalid slot');
    switch(action){
      case 'open':
        if(!['abbey','tavern','sanitarium','stagecoach','embark','provision'].includes(building))throw Error('Unknown town destination');
        out.push(openBuilding(building));break;
      case 'close':
        if(!['abbey','tavern','sanitarium','stagecoach','embark','provision'].includes(scene))throw Error('Unknown close destination');
        out.push(targetStep(scene,'close',{scene:scene==='provision'?'embark':'hamlet'}));break;
      case 'quest':
        out.push(openBuilding('embark'),targetStep('embark','quest:'+quest,{visible:'selected_quest:'+quest},{ensure:true}));break;
      case 'party':
        out.push(targetStep('embark','hero:'+hero,{visible:'party:'+slot+':'+hero},{op:'drag',to:'party:'+slot,hero,ensure:true}));break;
      case 'rest': {
        const activities={abbey:['meditation','prayer','flagellation'],tavern:['bar','gambling','brothel']};
        if(!activities[building]?.includes(activity))throw Error('Choose an activity in the abbey or tavern');
        const assigned='assigned:'+hero+':'+activity;
        out.push(openBuilding(building),targetStep(building,'hero:'+hero,{visible:'confirm:rest',orVisible:assigned,activity,hero,building},
          {op:'drag',to:'rest:'+activity+':'+slot,already:assigned}),
          targetStep(building,'confirm:rest',{visible:assigned,activity,hero,building},{ensure:true}),
          targetStep(building,'close',{scene:'hamlet'}));
        break;
      }
      case 'buy': {
        if(!Number.isInteger(quantity)||quantity<1||quantity>100)throw Error('Invalid purchase quantity');
        if(step.unit_price!=null&&(!Number.isSafeInteger(step.unit_price)||step.unit_price<1))throw Error('Invalid unit_price');
        const product=item==='provision'?'food':item;
        const target='buy:'+(product==='food'?'provision':product);
        for(let i=0;i<quantity;i++)out.push(targetStep('provision',target,
          step.unit_price==null?{purchased:product}:{purchased:product,price:step.unit_price}));
        break;
      }
      case 'depart':
        out.push(targetStep('provision','start:expedition',{scenes:['raid','raid_loading','provision_warning']},{timeout_ms:60000}),
          targetStep('provision_warning','confirm:depart',{scenes:['raid','raid_loading']},
            {skip_in:['raid','raid_loading'],require_warning_consent:step.accept_provision_warning!==true,timeout_ms:60000}),
          targetStep('raid_loading','continue:raid',{scene:'raid'},{ensure:true,timeout_ms:60000}));break;
      case 'return_hamlet': {
        const town=['town_tutorial','town_report','activity_log','hamlet'];
        if(step.retreat===true)out.push(
          targetStep('raid','leave:expedition',{scene:'quest_retreat'},{skip_in:['quest_retreat','quest_results','quest_heroes',...town]}),
          targetStep('quest_retreat','confirm:retreat',{scene:'quest_results'},{skip_in:['quest_results','quest_heroes',...town]}));
        out.push(targetStep('quest_results','next:heroes',{scene:'quest_heroes'},{skip_in:['quest_heroes',...town]}),
          targetStep('quest_heroes','return:hamlet',{visible:'traits:revealed',scenes:town},{ensure:true,skip_in:town,timeout_ms:60000}),
          targetStep('quest_heroes','return:hamlet',{scenes:town},{skip_in:town,timeout_ms:60000}),
          targetStep('town_tutorial','close:tutorial',{scenes:town.slice(1)},{skip_in:town.slice(1)}),
          targetStep('town_report','close:report',{scenes:town.slice(2)},{skip_in:town.slice(2)}),
          targetStep('activity_log','close:log',{scene:'hamlet'},{ensure:true}));
        break;
      }
      case 'start_camp': out.push(targetStep('raid','start:camp',{scene:'camp_meal'},{op:'right_click'}));break;
      case 'meal':
        if(!Number.isInteger(food)||food<0||food>8)throw Error('Invalid camp meal');
        out.push(targetStep('camp_meal','meal:'+food,{scene:'camp_skills'}));break;
      case 'camp_skill':
        out.push(targetStep('camp_skills','hero:'+hero,{visible:'active:'+hero},{ensure:true}));
        if(recipient!=null){
          label(recipient,'recipient');
          out.push(targetStep('camp_skills','camp_skill:'+skill,{visible:'camp_target:'+recipient}),
            targetStep('camp_skills','camp_target:'+recipient,{less:'respite'}));
        }else out.push(targetStep('camp_skills','camp_skill:'+skill,{less:'respite'}));
        break;
      case 'end_camp': out.push(targetStep('camp_skills','end:camp',{scene:'raid'}));break;
      case 'click': case 'drag': {
        if(!scenes.includes(scene))throw Error('Unknown source scene');
        const conditions=['expect_scene','expect_visible','expect_absent'].filter(k=>step[k]!=null);
        if(conditions.length!==1)throw Error('A named screen action requires one observable result');
        const k=conditions[0];label(step[k],k);
        out.push(targetStep(scene,step.target,{[k.slice(7)]:step[k]},action==='drag'?{op:'drag',to:step.to}:{}));break;
      }
    }
  }
  return out;
}
