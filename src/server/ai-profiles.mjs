import {randomUUID} from 'node:crypto';
export const AI_PRESETS={
 openai:{name:'OpenAI',provider:'openai',protocol:'responses',endpoint:'https://api.openai.com/v1/responses',model:'gpt-6.2-sol'},
 deepseek:{name:'DeepSeek',provider:'deepseek',protocol:'chat',endpoint:'https://api.deepseek.com/chat/completions',model:'deepseek-flash'},
 qwen:{name:'千问',provider:'qwen',protocol:'chat',endpoint:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',model:'qwen4-max'},
 custom:{name:'自定义 AI',provider:'custom',protocol:'chat',endpoint:'',model:''},
};
export function createAIProfiles(storage,env=process.env){
 if(env.TEXTBOOK_WEB_USER==='1'){
  const provider=env.TEXTBOOK_AI_PROVIDER||'deepseek',preset=AI_PRESETS[provider]||AI_PRESETS.deepseek;
  const profile={...preset,id:'server',name:'网站提供的 AI',endpoint:env.TEXTBOOK_AI_ENDPOINT||(provider==='deepseek'?env.DEEPSEEK_API_URL:'')||preset.endpoint,model:env.TEXTBOOK_AI_MODEL||(provider==='deepseek'?env.DEEPSEEK_MODEL:'')||preset.model,reviewModel:env.TEXTBOOK_AI_REVIEW_MODEL||'',reasoningEffort:'high'};
  const key=env.TEXTBOOK_AI_KEY||(provider==='openai'?env.OPENAI_API_KEY:env.DEEPSEEK_API_KEY)||'';
  const denied=()=>{throw Object.assign(Error('网站 AI 由管理员统一配置。'),{status:403});};
  return {async list(){return {managed:true,activeId:'server',profiles:[{...profile,hasKey:!!key}],presets:{}};},upsert:denied,activate:denied,async adoptLegacy(){},async resolve(input={}){if(!key)throw Error('管理员尚未配置网站 AI。');return {...input,...profile,key};}};
 }
 let state,loading,writes=Promise.resolve();
 const clean=input=>{
  const provider=Object.hasOwn(AI_PRESETS,input.provider)?input.provider:'custom',preset=AI_PRESETS[provider];
  const endpoint=new URL(input.endpoint||preset.endpoint);
  if(!['https:','http:'].includes(endpoint.protocol)||endpoint.username||endpoint.password)throw Error('请输入有效的模型 API 地址。');
  const model=String(input.model||preset.model||'').trim();if(!model||model.length>160)throw Error('请输入模型名称。');
  return {id:input.id||randomUUID(),name:String(input.name||preset.name).trim().slice(0,80)||preset.name,provider,protocol:input.protocol==='responses'?'responses':input.protocol==='chat'?'chat':preset.protocol,endpoint:endpoint.href,model,reviewModel:String(input.reviewModel||'').trim().slice(0,160),reasoningEffort:['low','medium','high','xhigh','max'].includes(input.reasoningEffort)?input.reasoningEffort:'high'};
 };
 const persist=()=>storage.writeEncrypted('settings','ai-profiles',Buffer.from(JSON.stringify(state)));
 async function load(){if(state)return;loading||=(async()=>{
  try{state=JSON.parse((await storage.readEncrypted('settings','ai-profiles')).toString());}
  catch(error){if(error.code!=='ENOENT')throw error;state={version:1,activeId:'openai',profiles:[{...clean({...AI_PRESETS.openai,id:'openai'}),key:env.OPENAI_API_KEY||''},{...clean({...AI_PRESETS.deepseek,id:'deepseek',endpoint:env.DEEPSEEK_API_URL||AI_PRESETS.deepseek.endpoint,model:env.DEEPSEEK_MODEL||AI_PRESETS.deepseek.model}),key:env.DEEPSEEK_API_KEY||''}]};await persist();}
 })();await loading;}
 const publicState=()=>({activeId:state.activeId,profiles:state.profiles.map(({key,...profile})=>({...profile,hasKey:!!key})),presets:AI_PRESETS});
 const change=operation=>{const next=writes.then(async()=>{await load();await operation();await persist();return publicState();});writes=next.catch(()=>{});return next;};
 return {
  async list(){await writes;await load();return publicState();},
  upsert(input){return change(()=>{
   const previous=state.profiles.find(profile=>profile.id===input.id),profile=clean(input);
   const sameOrigin=previous&&new URL(previous.endpoint).origin===new URL(profile.endpoint).origin&&previous.provider===profile.provider;
   profile.key=typeof input.key==='string'&&input.key.trim()?input.key.trim():sameOrigin?previous.key:'';
   if(profile.key.length>8000)throw Error('API 密钥长度有误。');
   state.profiles=state.profiles.filter(item=>item.id!==profile.id);state.profiles.push(profile);
   if(input.activate!==false)state.activeId=profile.id;
  });},
  activate(id){return change(()=>{if(!state.profiles.some(profile=>profile.id===id))throw Error('AI 配置不存在。');state.activeId=id;});},
  async resolve(input={}){
   await writes;await load();
   if(!input.profileId)return input;
   const profile=state.profiles.find(profile=>profile.id===input.profileId);if(!profile)throw Error('AI 配置不存在，请重新选择。');
   if(input.endpoint&&new URL(input.endpoint).origin!==new URL(profile.endpoint).origin)throw Error('此任务使用的 AI 地址已变化，请重新开始任务。');
   const {key,...settings}=profile;
   return {...settings,...input,endpoint:input.endpoint||profile.endpoint,key:input.key?.trim()||key,profileId:profile.id};
  },
  async adoptLegacy(input){
   if(input.profileId||input.provider||!input.key?.trim()||!input.endpoint)return;
   if(new URL(input.endpoint).origin!=='https://api.openai.com')return;
   await this.upsert({...AI_PRESETS.openai,id:'openai',model:input.model||AI_PRESETS.openai.model,key:input.key,activate:true});
  },
 };
}
