import test from 'node:test';
import assert from 'node:assert/strict';
import {createAIProfiles,AI_PRESETS} from '../src/server/ai-profiles.mjs';
function fixture(env={}){let bytes;const store={readEncrypted:async()=>{if(!bytes)throw Object.assign(Error(),{code:'ENOENT'});return bytes;},writeEncrypted:async(_kind,_id,value)=>{bytes=Buffer.from(value);}};return {profiles:createAIProfiles(store,env),store};}
test('profile metadata never returns credentials and blank saves retain the right key',async()=>{
 const {profiles}=fixture({DEEPSEEK_API_KEY:'deep-key'});const initial=await profiles.list();assert.equal(initial.activeId,'openai');assert(!JSON.stringify(initial).includes('deep-key'));
 await profiles.upsert({...AI_PRESETS.openai,id:'openai',key:'open-key'});
 await profiles.upsert({...AI_PRESETS.openai,id:'openai',name:'数学',key:''});
 assert.equal((await profiles.resolve({profileId:'openai'})).key,'open-key');assert.equal((await profiles.resolve({profileId:'deepseek'})).key,'deep-key');
 await profiles.activate('deepseek');assert.equal((await profiles.resolve({profileId:'openai'})).model,'gpt-6.2-sol');
});
test('credentials cannot follow an edited profile to a different service',async()=>{
 const {profiles}=fixture();await profiles.upsert({...AI_PRESETS.openai,id:'openai',key:'secret'});
 await assert.rejects(profiles.resolve({profileId:'openai',endpoint:'https://other.example/v1/responses'}));
 await profiles.upsert({...AI_PRESETS.openai,id:'openai',endpoint:'https://other.example/v1/responses',key:''});
 assert.equal((await profiles.resolve({profileId:'openai'})).key,'');
});
test('selected profile and its encrypted credential survive a restart',async()=>{
 const {profiles,store}=fixture();await profiles.upsert({...AI_PRESETS.qwen,id:'qwen',key:'qwen-key'});
 const restarted=createAIProfiles(store,{});const metadata=await restarted.list();assert.equal(metadata.activeId,'qwen');assert(!JSON.stringify(metadata).includes('qwen-key'));assert.equal((await restarted.resolve({profileId:'qwen'})).key,'qwen-key');
});
test('legacy page can migrate an OpenAI key without returning it to the page',async()=>{
 const {profiles}=fixture({DEEPSEEK_API_KEY:'deep-key'});
 await profiles.adoptLegacy({endpoint:'https://api.openai.com/v1/chat/completions',model:'gpt-6.2-sol',key:'open-key'});
 assert.equal((await profiles.resolve({profileId:'openai'})).key,'open-key');assert.equal((await profiles.resolve({profileId:'deepseek'})).key,'deep-key');
 assert(!JSON.stringify(await profiles.list()).includes('open-key'));
});
test('testing an unsaved new profile does not change the active profile',async()=>{
 const {profiles}=fixture();await profiles.activate('deepseek');
 await profiles.adoptLegacy({...AI_PRESETS.openai,key:'unsaved-key'});
 assert.equal((await profiles.list()).activeId,'deepseek');
});
