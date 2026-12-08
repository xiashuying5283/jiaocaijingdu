import test from 'node:test';
import assert from 'node:assert/strict';
import {createResourcePool,withResource} from '../src/server/resource-gate.mjs';
import {createAIProfiles} from '../src/server/ai-profiles.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('background AI uses at most one global slot while interactive work can use the other',async()=>{
 const pool=createResourcePool({ai:2,pdf:1});
 await pool.acquire('ai','audit-one','reader-one',true);
 let secondAudit=false;
 const pendingAudit=pool.acquire('ai','audit-two','reader-two',true).then(()=>{secondAudit=true;});
 await pool.acquire('ai','lecture','reader-three');
 await tick();assert.equal(secondAudit,false);
 assert.equal(pool.stats().active.filter(item=>item.kind==='ai').length,2);
 pool.release('lecture');await tick();assert.equal(secondAudit,false);
 await pool.acquire('ai','question','reader-three');
 pool.release('audit-one');await pendingAudit;assert.equal(secondAudit,true);
 pool.releaseOwner('reader-two');pool.releaseOwner('reader-three');
 assert.deepEqual(pool.stats(),{active:[],waiting:0});
});

test('interactive AI moves ahead of pending background work without blocking independent PDF work',async()=>{
 const pool=createResourcePool({ai:1,pdf:1});await pool.acquire('ai','busy','one');
 const order=[];
 const review=pool.acquire('ai','review','two',true).then(()=>order.push('review'));
 const lecture=pool.acquire('ai','lecture','three').then(()=>order.push('lecture'));
 await pool.acquire('pdf','pdf','four');
 pool.release('busy');await lecture;assert.deepEqual(order,['lecture']);
 pool.release('lecture');await review;assert.deepEqual(order,['lecture','review']);
 pool.release('review');pool.release('pdf');
});

test('releasing a dead backend removes its waiting claims and frees its active claims',async()=>{
 const pool=createResourcePool({ai:1,pdf:1});await pool.acquire('ai','active','dead');
 const discarded=pool.acquire('pdf','discarded','dead');
 await discarded;
 const cancelled=pool.acquire('ai','cancelled','dead');
 let liveStarted=false;
 const live=pool.acquire('ai','live','alive').then(()=>{liveStarted=true;});
 pool.releaseOwner('dead');assert.equal(await cancelled,false);await live;
 assert.equal(liveStarted,true);assert.deepEqual(pool.stats(),{active:[{kind:'ai',owner:'alive'}],waiting:0});
 pool.releaseOwner('alive');
});

test('resource client cancels a queued claim and never starts its action after cancellation',async()=>{
 const beforeFetch=globalThis.fetch,beforeUrl=process.env.TEXTBOOK_RESOURCE_URL,beforeToken=process.env.TEXTBOOK_RESOURCE_TOKEN;
 const controller=new AbortController(),calls=[];let actionStarted=false;
 process.env.TEXTBOOK_RESOURCE_URL='http://coordinator.invalid';process.env.TEXTBOOK_RESOURCE_TOKEN='internal-test-token';
 globalThis.fetch=async(url,options)=>{
  const input=JSON.parse(options.body);calls.push({url:String(url),...input});
  assert.equal(options.headers['x-textbook-resource'],'internal-test-token');
  if(String(url).endsWith('/acquire'))return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
  return {ok:true};
 };
 try{
  const pending=withResource('ai',()=>{actionStarted=true;},controller.signal,{background:true});
  controller.abort(Error('test cancellation'));await assert.rejects(pending,/test cancellation/);
  assert.equal(actionStarted,false);assert.equal(calls.length,2);assert.equal(calls[0].background,true);
  assert.match(calls[1].url,/\/release$/);assert.equal(calls[0].id,calls[1].id);
 }finally{globalThis.fetch=beforeFetch;if(beforeUrl===undefined)delete process.env.TEXTBOOK_RESOURCE_URL;else process.env.TEXTBOOK_RESOURCE_URL=beforeUrl;if(beforeToken===undefined)delete process.env.TEXTBOOK_RESOURCE_TOKEN;else process.env.TEXTBOOK_RESOURCE_TOKEN=beforeToken;}
});

test('managed hosting fixes AI endpoint, protocol, model and credential and never persists or exposes its key',async()=>{
 const storage={readEncrypted:()=>assert.fail('hosted AI must not load user profiles'),writeEncrypted:()=>assert.fail('hosted AI must not persist the server key')};
 const profiles=createAIProfiles(storage,{TEXTBOOK_WEB_USER:'1',TEXTBOOK_AI_KEY:'server-test-secret',TEXTBOOK_AI_ENDPOINT:'https://ai.example/chat/completions',TEXTBOOK_AI_MODEL:'server-model'});
 const resolved=await profiles.resolve({provider:'custom',protocol:'responses',model:'expensive-client-model',reviewModel:'expensive-review-model',key:'client-key',endpoint:'http://169.254.169.254/latest/meta-data/',prompt:'question'});
 assert.equal(resolved.endpoint,'https://ai.example/chat/completions');assert.equal(resolved.key,'server-test-secret');assert.equal(resolved.model,'server-model');assert.equal(resolved.protocol,'chat');assert.equal(resolved.prompt,'question');
 assert.equal(resolved.reviewModel,'');
 assert(!JSON.stringify(await profiles.list()).includes('server-test-secret'));
 await assert.rejects(async()=>profiles.upsert({key:'replacement'}),error=>error.status===403);
 await assert.rejects(async()=>profiles.activate('other'),error=>error.status===403);
});

test('a broken coordinator lease cancels its in-flight operation and releases the claim without an unhandled rejection',async()=>{
 const beforeFetch=globalThis.fetch,beforeUrl=process.env.TEXTBOOK_RESOURCE_URL,beforeToken=process.env.TEXTBOOK_RESOURCE_TOKEN;
 let breakLease,releases=0,stopped=false;
 process.env.TEXTBOOK_RESOURCE_URL='http://coordinator.invalid';process.env.TEXTBOOK_RESOURCE_TOKEN='internal-test-token';
 const body=new ReadableStream({start(controller){breakLease=()=>controller.error(Error('lease connection lost'));}});
 globalThis.fetch=async url=>String(url).endsWith('/acquire')?{ok:true,headers:new Headers({'content-type':'application/x-ndjson'}),body}:(releases++,{ok:true});
 try{
  await assert.rejects(withResource('pdf',async signal=>{
   queueMicrotask(breakLease);
   await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
   stopped=true;signal.throwIfAborted();
  }),/lease connection lost/);
  assert.equal(stopped,true);assert.equal(releases,1);await tick();
 }finally{globalThis.fetch=beforeFetch;if(beforeUrl===undefined)delete process.env.TEXTBOOK_RESOURCE_URL;else process.env.TEXTBOOK_RESOURCE_URL=beforeUrl;if(beforeToken===undefined)delete process.env.TEXTBOOK_RESOURCE_TOKEN;else process.env.TEXTBOOK_RESOURCE_TOKEN=beforeToken;}
});
