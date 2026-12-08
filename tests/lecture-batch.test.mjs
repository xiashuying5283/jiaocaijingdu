import test from 'node:test';
import assert from 'node:assert/strict';
import {unitLecturePlan} from '../src/shared/knowledge.js';
import {TaskQueue,serialResource} from '../src/server/task-queue.mjs';
import {createTaskService} from '../src/server/task-service.mjs';
import {snapshot} from '../src/shared/state-patch.js';

const gate=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
const until=async check=>{for(let i=0;i<250;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,5));}throw Error('Timed out');};
const book=()=>({id:'batch-book',name:'日语教材',chapters:[{title:'第一单元',units:['第25课材料','第26课材料'],directorySections:[{title:'第25课',start:1,end:1},{title:'第26课',start:2,end:2}],lessons:[{title:'已完成',start:1,end:1,texts:{zh:'已有中文讲解'}},{title:'待生成',start:1,end:1},{title:'可继续',start:1,end:1,explanationDrafts:{zh:{partialDraft:'草稿'}}},{title:'下一课',start:2,end:2}]}]});
const input=i=>({bookId:'batch-book',chapterIndex:0,lessonIndex:i,language:'zh',batchId:'batch',unitId:'reading-1-1'});

test('batch planning uses the selected original course, skips saved prose and resumes drafts in the chosen language',()=>{
 const value=book(),zh=unitLecturePlan(value,{chapterIndex:0,unitId:'reading-1-1',language:'zh'});
 assert.equal(zh.total,3);assert.equal(zh.skipped,1);assert.deepEqual(zh.inputs.map(item=>item.lessonIndex),[1,2]);assert(zh.inputs.every(item=>!item.restart&&item.skipExisting));
 assert.deepEqual(unitLecturePlan(value,{chapterIndex:0,unitId:'reading-2-2',language:'zh'}).inputs.map(item=>item.lessonIndex),[3]);
 assert.equal(unitLecturePlan(value,{chapterIndex:0,unitId:'reading-1-1',language:'en'}).inputs.length,3);
 assert.throws(()=>unitLecturePlan(value,{chapterIndex:0,unitId:'stale'}),/范围已变化/);assert.throws(()=>unitLecturePlan(value,{chapterIndex:8,unitId:'reading-1-1'}),/章节不存在/);
});
test('a batch is saved before starting, deduplicates a manual lecture, and uses at most two lecture slots',async()=>{
 const hold=gate();let persisted=[],running=0,peak=0;const started=[];
 const queue=new TaskQueue({load:async()=>[],save:async jobs=>{persisted=snapshot(jobs);},execute:async job=>{running++;peak=Math.max(peak,running);started.push(job.lessonIndex);assert(persisted.some(item=>item.id===job.id));await hold.promise;running--;}});
 const first=await queue.enqueue('explanation',{...input(0),unitId:undefined});
 const jobs=await queue.enqueueMany('explanation',[input(0),input(1),input(2)],{key:'runtime-only-key'});
 assert.equal(jobs[0].id,first.id);await until(()=>started.length===2);assert.equal((await queue.list()).length,3);assert.equal(peak,2);assert(!JSON.stringify(persisted).includes('runtime-only-key'));hold.resolve();
 await until(async()=>(await queue.list()).every(job=>job.status==='complete'));assert.equal(started.length,3);assert.equal(peak,2);
});
test('one PDF job coexists with two lecture jobs while a second PDF job waits',async()=>{
 const importHold=gate(),lectureHold=gate(),started=[];let pdfs=0,peak=0;
 const queue=new TaskQueue({load:async()=>[],save:async()=>{},execute:async job=>{started.push(job.kind);if(job.kind==='explanation'){await lectureHold.promise;return;}peak=Math.max(peak,++pdfs);try{if(job.kind==='import')await importHold.promise;}finally{pdfs--;}}});
 await queue.enqueue('import',{bookId:'import'});await until(()=>started.length===1);await queue.enqueueMany('explanation',[input(0),input(1)]);await until(()=>started.length===3);await queue.enqueue('figures',{bookId:'figures'});await new Promise(resolve=>setTimeout(resolve,5));assert.equal(started.filter(kind=>kind==='figures').length,0);importHold.resolve();await until(()=>started.includes('figures'));lectureHold.resolve();await until(async()=>(await queue.list()).every(job=>job.status==='complete'));assert.equal(peak,1);
});
test('a failing lecture does not block siblings and two languages of the same point never overlap',async()=>{
 let active=new Set(),peak=0;const queue=new TaskQueue({load:async()=>[],save:async()=>{},execute:async job=>{assert(!active.has(job.lessonIndex));active.add(job.lessonIndex);peak=Math.max(peak,active.size);try{await new Promise(resolve=>setTimeout(resolve,10));if(job.lessonIndex===1)throw Error('one failed');}finally{active.delete(job.lessonIndex);}}});
 await queue.enqueueMany('explanation',[input(0),{...input(0),language:'en'},input(1),input(2)]);
 await until(async()=>(await queue.list()).every(job=>['complete','error'].includes(job.status)));assert.equal((await queue.list()).filter(job=>job.status==='complete').length,3);assert.equal((await queue.list()).filter(job=>job.status==='error').length,1);assert.equal(peak,2);
});
test('an enqueue storage failure leaves no executable or persisted partial batch',async()=>{
 let records=[],fail=false,calls=0;const queue=new TaskQueue({load:async()=>[],save:async jobs=>{if(fail)throw Error('disk full');records=snapshot(jobs);},execute:async()=>calls++});await queue.ready;fail=true;
 await assert.rejects(queue.enqueueMany('explanation',[input(0),input(1)]),/disk full/);fail=false;await queue.persist();await queue.pump();assert.equal(calls,0);assert.deepEqual(records,[]);assert.deepEqual(await queue.list(),[]);
});
test('cancelling one concurrent lecture waits for its cleanup without cancelling its sibling',async()=>{
 const hold=gate(),cleanup=gate(),entered=[];const queue=new TaskQueue({load:async()=>[],save:async()=>{},execute:async(job,{signal})=>{
  entered.push(job.lessonIndex);if(job.lessonIndex===0){await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));await cleanup.promise;}else await hold.promise;
 }});
 const jobs=await queue.enqueueMany('explanation',[input(0),input(1),input(2)]);await until(()=>entered.length===2);const cancelled=queue.cancel(jobs[0].id);
 await assert.rejects(queue.retry(jobs[0].id),/保存停止前/);assert.equal((await queue.list()).find(job=>job.id===jobs[1].id).status,'running');cleanup.resolve();await cancelled;await until(()=>entered.includes(2));hold.resolve();
 await until(async()=>(await queue.list()).every(job=>['cancelled','complete'].includes(job.status)));assert.equal((await queue.list()).filter(job=>job.status==='cancelled').length,1);
});
test('PDF work stays serialized and cancelled waiters do not decode a document',async()=>{
 const work=serialResource(),hold=gate(),controller=new AbortController();let peak=0,running=0,cancelledRan=false;
 const first=work(async()=>{peak=Math.max(peak,++running);await hold.promise;running--;});
 const second=work(()=>{cancelledRan=true;},controller.signal);controller.abort();hold.resolve();await first;await assert.rejects(second,{code:'TASK_CANCELLED'});await work(async()=>{peak=Math.max(peak,++running);running--;});assert.equal(cancelledRan,false);assert.equal(peak,1);
});
test('concurrent real lecture pipelines preserve each other and a simultaneous annotation',async()=>{
 let current={id:'parallel',name:'教材',chapters:[{title:'第一章',units:['概念定义与方法。'],lessons:[{title:'概念甲',start:1,end:1},{title:'概念乙',start:1,end:1}]}]},writes=Promise.resolve(),stored=[];const hold=gate();let bodies=0;
 const library={getBook:async()=>snapshot(current),readEncrypted:async()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});},writeEncrypted:async(kind,id,bytes)=>{stored=JSON.parse(bytes.toString());},updateBook:(id,update)=>{const operation=writes.then(async()=>{const next=snapshot(current);await update(next);current=next;});writes=operation.catch(()=>{});return operation;}};
 const queue=createTaskService(library,{askFactory:()=>async(prompt,json,options)=>{
  if(options.contract==='source-plan')return {sourceChecks:[],additionalSourceUnits:[],unresolved:[]};
  if(prompt.startsWith('你是独立教材审校者'))return {verdict:'pass',issues:[]};
  const number=++bodies;await hold.promise;const prose='## 讲解'+number+'\n\n定义与方法，公式 $x=1$。';await options.onChunk(prose);return prose;
 }});
 await queue.enqueueMany('explanation',[0,1].map(lessonIndex=>({bookId:'parallel',chapterIndex:0,lessonIndex,language:'zh'})));await until(()=>bodies===2);
 await library.updateBook('parallel',book=>{book.chapters[0].lessons[0].annotations=[{id:'saved-note',text:'同时保存的批注'}];});hold.resolve();await until(async()=>(await queue.list()).every(job=>job.status==='complete'));
 assert(current.chapters[0].lessons.every(lesson=>lesson.texts.zh.includes('$x=1$')));assert.equal(current.chapters[0].lessons[0].annotations[0].id,'saved-note');assert.equal(stored.filter(job=>job.kind==='explanation'&&job.status==='complete').length,2);assert.equal(stored.filter(job=>job.kind==='review'&&job.status==='complete').length,2);
});
