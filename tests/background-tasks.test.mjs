import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskQueue} from '../src/server/task-queue.mjs';
import {createTaskService} from '../src/server/task-service.mjs';
import {chapterReadingUnits} from '../src/shared/knowledge.js';
import {snapshot} from '../src/shared/state-patch.js';
const gate=()=>{let resolve;return {promise:new Promise(done=>resolve=done),resolve:()=>resolve()};};
const until=async check=>{for(let n=0;n<200;n++){if(await check())return;await new Promise(done=>setTimeout(done,10));}throw Error('Timed out');};
test('durable queue deduplicates clicks, serializes work, and never retries failures automatically',async()=>{
 let persisted=[],calls=0,running=0,peak=0;const hold=gate();
 const queue=new TaskQueue({load:async()=>[],save:async jobs=>{persisted=jobs;},execute:async(job,{runtime})=>{
  calls++;peak=Math.max(peak,++running);assert.equal(runtime.key,'private-test-key');
  try{await hold.promise;if(job.bookId==='fail')throw Object.assign(Error('rate limit'),{retryable:true});}finally{running--;}
 }});
 const first=await queue.enqueue('knowledge',{bookId:'book'},{key:'private-test-key'});
 assert.equal((await queue.enqueue('knowledge',{bookId:'book'})).id,first.id);
 await queue.enqueue('knowledge',{bookId:'fail'},{key:'private-test-key'});hold.resolve();
 await until(async()=>(await queue.list()).some(job=>job.status==='error'));
 assert.equal(calls,2);assert.equal(peak,1);assert(!JSON.stringify(persisted).includes('private-test-key'));
 assert.equal((await queue.list()).filter(job=>job.status==='complete').length,1);
});
test('restart resumes checkpoints once but waits for ephemeral credentials',async()=>{
 const records=[{id:'one',status:'running',input:{checkpoint:'saved'},attempts:1,revision:1},{id:'two',status:'queued',input:{requiresSessionKey:true},attempts:0,revision:0}];
 let calls=0;const queue=new TaskQueue({load:async()=>records,save:async()=>{},execute:async job=>{calls++;assert.equal(job.input.checkpoint,'saved');}});
 await until(async()=>(await queue.list())[0].status==='complete');assert.equal(calls,1);
 assert.equal((await queue.list())[1].status,'waiting');await assert.rejects(queue.retry('two'),/密钥/);
});
test('cancellation waits for saved cleanup and cannot race with an explicit resume',async()=>{
 const entered=gate(),cleanup=gate();let saved=false;
 const queue=new TaskQueue({load:async()=>[],save:async()=>{},execute:async(job,{signal})=>{
  entered.resolve();await new Promise(done=>signal.addEventListener('abort',done,{once:true}));await cleanup.promise;saved=true;
 }});
 const job=await queue.enqueue('knowledge',{bookId:'test'});await entered.promise;const cancelled=queue.cancel(job.id);
 await until(async()=>(await queue.list())[0].status==='cancelled');assert.equal(saved,false);
 await assert.rejects(queue.retry(job.id),/保存停止前/);cleanup.resolve();assert.equal((await cancelled).status,'cancelled');assert.equal(saved,true);
});
function memoryLibrary(book){
 const storage=new Map();let current=snapshot(book),writes=Promise.resolve();
 return {dataDirectory:'tmp/background-tasks/test',readEncrypted:async(kind,id)=>{if(!storage.has(kind+id))throw Object.assign(Error('missing'),{code:'ENOENT'});return Buffer.from(storage.get(kind+id));},writeEncrypted:async(kind,id,data)=>storage.set(kind+id,Buffer.from(data)),
  getBook:async()=>snapshot(current),updateBook:(id,update)=>{const op=writes.then(async()=>{const next=snapshot(current);await update(next);current=next;});writes=op.catch(()=>{});return op;}};
}
test('knowledge task preserves concurrent notes and never starts a lecture',async()=>{
 const chapter={title:'第一章',units:['定义和方法。'],lessons:[]},book={id:'test',name:'教材',chapters:[chapter]},lib=memoryLibrary(book),hold=gate(),entered=gate();let calls=0;
 const queue=createTaskService(lib,{askFactory:()=>async(prompt,json,options)=>{
  calls++;assert.equal(json,true);assert.equal(options.contract,'knowledge-directory');entered.resolve();await hold.promise;
  return {lessons:[{title:'基本概念',group:'',learningGoal:'理解基本概念',subtopics:['定义'],teachingScope:{focus:['定义'],mentionOnly:[]},sourceRanges:[{start:1,end:1}],sourceAnchors:[]}],excluded:[]};
 }});
 const job=await queue.enqueue('knowledge',{bookId:book.id,chapterIndex:0,unitId:chapterReadingUnits(chapter)[0].id});await entered.promise;
 await lib.updateBook(book.id,item=>{item.notes='用户同时保存的笔记';});hold.resolve();
 await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='complete');
 const result=await lib.getBook(book.id);assert.equal(result.notes,'用户同时保存的笔记');assert.equal(result.chapters[0].lessons.length,1);assert.equal(calls,1);assert.equal(result.chapters[0].lessons[0].texts,undefined);
});
test('lecture task streams before publication, publishes before audit, and keeps concurrent edits',async()=>{
 const lesson={title:'基本概念',start:1,end:1},chapter={title:'第一章',units:['定义和方法。'],lessons:[lesson]},book={id:'test',name:'教材',chapters:[chapter]},lib=memoryLibrary(book),review=gate(),entered=gate();const events=[];
 const queue=createTaskService(lib,{askFactory:()=>async(prompt,json,options)=>{
  if(options.contract==='source-plan')return {sourceChecks:[],additionalSourceUnits:[],unresolved:[]};
  if(prompt.startsWith('你是独立教材审校者')){entered.resolve();await review.promise;return {verdict:'pass',issues:[]};}
  assert.equal(options.reasoning,true);await options.onChunk('## 基本概念\n\n公式 $x^2$。');return '## 基本概念\n\n公式 $x^2$。';
 }});queue.subscribe(job=>events.push(job));
 const job=await queue.enqueue('explanation',{bookId:book.id,chapterIndex:0,lessonIndex:0,language:'zh'});await entered.promise;
 assert(events.some(event=>event.preview?.includes('$x^2$')));assert(events.some(event=>event.published));
 assert.match((await lib.getBook(book.id)).chapters[0].lessons[0].texts.zh,/x\^2/);
 await lib.updateBook(book.id,item=>{item.chapters[0].lessons[0].notes='阅读时记下的内容';});review.resolve();
 await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='complete');
 assert.equal((await lib.getBook(book.id)).chapters[0].lessons[0].notes,'阅读时记下的内容');
});

test('knowledge generation publishes its final titles without a second title stage or request',async()=>{
 const chapter={title:'第一章',units:['Cardano 公式用于求解三次方程。'],lessons:[]},book={id:'source-name',name:'教材',chapters:[chapter]},lib=memoryLibrary(book),events=[];let calls=0;
 const queue=createTaskService(lib,{askFactory:()=>async(prompt,json,options)=>{
  calls++;assert.equal(json,true);assert.equal(options.contract,'knowledge-directory');assert(prompt.includes('专名严格沿用教材写法'));
  return {lessons:[{title:'Cardano 公式',group:'',learningGoal:'理解并应用三次方程的求解方法',subtopics:[],teachingScope:{focus:['三次方程'],mentionOnly:[]},sourceRanges:[{start:1,end:1}],sourceAnchors:[]}],excluded:[]};
 }});queue.subscribe(job=>events.push(job));
 const job=await queue.enqueue('knowledge',{bookId:book.id,chapterIndex:0,unitId:chapterReadingUnits(chapter)[0].id});
 await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='complete');
 const result=await lib.getBook(book.id);assert.equal(calls,1);assert.equal(result.chapters[0].lessons[0].title,'Cardano 公式');assert.equal(result.chapters[0].lessons[0].originalTitle,undefined);
 assert.deepEqual(result.chapters[0].units,chapter.units);assert.equal(result.chapters[0].knowledgeProgress.stage,0);assert(!events.some(event=>/整理.*标题/.test(event.detail||'')));
});

test('whole-book outline restart uses the new outline, archives old data and resumes its confirmed plan',async()=>{
 const units=['目录\n第一章 基础\n第二章 方法','第一章 基础\n定义。','第二章 方法\n例子。'],lesson={title:'基本概念',start:2,end:2,text:'已有讲解',annotations:[{id:'note',text:'原批注'}]},book={id:'rebuild',name:'教材',structureVersion:2,importContentReady:true,sourceUnits:units,chapters:[{title:'旧章名',units,lessons:[lesson]}],readingPosition:{chapter:0,lesson:0}},lib=memoryLibrary(book),hold=gate(),entered=gate();let calls=0,sourceReads=0;
 const read=lib.readEncrypted;lib.readEncrypted=async(kind,id)=>{if(kind==='source')sourceReads++;return read(kind,id);};
 const queue=createTaskService(lib,{askFactory:()=>async(prompt,json,options)=>{
  calls++;assert(prompt.startsWith('先按全书原书目录'));assert.equal(json,true);assert.equal(options.reasoning,false);entered.resolve();await hold.promise;
  return {chapters:[{title:'第一章 基础',start:1,end:2},{title:'第二章 方法',start:3,end:3}]};
 }});
 const job=await queue.enqueue('outline',{bookId:book.id,restart:true});await entered.promise;
 await lib.updateBook(book.id,item=>{item.chapters[0].lessons[0].annotations[0].text='整理期间新保存的批注';});
 const stopping=queue.cancel(job.id);hold.resolve();await stopping;
 const paused=await lib.getBook(book.id);assert(paused.originalOutlineDraft.plan);assert.equal(paused.chapters[0].title,'旧章名');
 await queue.retry(job.id);await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='complete');
 const result=await lib.getBook(book.id);assert.equal(calls,1);assert.equal(sourceReads,0);assert.deepEqual(result.chapters.map(chapter=>chapter.title),['第一章 基础','第二章 方法']);assert(result.chapters.every(chapter=>chapter.lessons.length===0));assert.equal(result.outlineHistory.at(-1).chapters[0].lessons[0].text,'已有讲解');assert.equal(result.outlineHistory.at(-1).chapters[0].lessons[0].annotations[0].text,'整理期间新保存的批注');
});
