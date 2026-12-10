import test from 'node:test';
import assert from 'node:assert/strict';
import {BookSync,TaskClient,taskWorkflowProgress} from '../src/client/background-client.js';
import {snapshot,applyChanges} from '../src/shared/state-patch.js';

const full=()=>({id:'b',name:'教材',chapters:[{title:'第一章',units:['原文'],lessons:[{title:'知识点',text:'讲解',notes:[{id:'n',body:'原笔记'}],annotations:[]}]}]});
const summary=book=>({id:book.id,name:book.name,chapters:book.chapters.map(chapter=>({title:chapter.title,lessons:chapter.lessons.map(lesson=>({title:lesson.title}))}))});
const json=value=>({ok:true,json:async()=>snapshot(value)});
test('summary saves cannot delete unloaded material, lectures or directory structure',async()=>{
 const original=globalThis.fetch,remote=full(),book=summary(remote),sync=new BookSync(),calls=[];sync.register(book,null,{view:'summary',stats:{total:1,complete:1}});
 globalThis.fetch=async(url,options)=>{calls.push(url);assert.equal(options.method,'PATCH');applyChanges(remote,JSON.parse(options.body).patches);return json({ok:true});};
 try{book.favorite=true;await sync.save(book);assert.equal(remote.favorite,true);assert.equal(remote.chapters[0].lessons[0].text,'讲解');assert.deepEqual(remote.chapters[0].units,['原文']);book.chapters=[];await assert.rejects(sync.save(book),/摘要不能覆盖正文/);assert.equal(calls.length,1);}finally{globalThis.fetch=original;}
});
test('loading a book retains metadata saved while its response was in flight',async()=>{
 const original=globalThis.fetch,remote=full(),book=summary(remote),sync=new BookSync();sync.register(book,null,{view:'summary'});let release,start;const started=new Promise(resolve=>start=resolve);
 globalThis.fetch=async(url,options)=>{if(options?.method){applyChanges(remote,JSON.parse(options.body).patches);return json({ok:true});}const stale=snapshot(remote);start();await new Promise(resolve=>release=resolve);return json(stale);};
 try{const load=sync.load(book);await started;book.favorite=true;await sync.save(book);release();await load;assert.equal(book.favorite,true);assert.equal(sync.base.get(book.id).favorite,true);assert.equal(book.chapters[0].lessons[0].text,'讲解');assert(sync.isFull(book));}finally{globalThis.fetch=original;}
});
test('learning projections load only study records and saving a note preserves unloaded text',async()=>{
 const original=globalThis.fetch,remote=full(),book=summary(remote),sync=new BookSync();sync.register(book,null,{view:'summary'});let reads=0;
 globalThis.fetch=async(url,options)=>{if(options?.method){applyChanges(remote,JSON.parse(options.body).patches);return json({ok:true});}reads++;assert.match(url,/view=learning/);return json({id:remote.id,chapters:remote.chapters.map(chapter=>({title:chapter.title,lessons:chapter.lessons.map(({title,notes,annotations})=>({title,notes,annotations}))}))});};
 try{await Promise.all([sync.load(book,{learning:true}),sync.load(book,{learning:true})]);assert.equal(reads,1);assert(!sync.isFull(book));assert.equal(book.chapters[0].lessons[0].text,undefined);book.chapters[0].lessons[0].notes[0].body='新笔记';await sync.save(book);assert.equal(remote.chapters[0].lessons[0].notes[0].body,'新笔记');assert.equal(remote.chapters[0].lessons[0].text,'讲解');}finally{globalThis.fetch=original;}
});
test('background refresh retains unsaved notes and learns new lectures without changing source',async()=>{
 const original=globalThis.fetch,remote=full(),book=snapshot(remote),sync=new BookSync();sync.register(book);book.chapters[0].lessons[0].notes.push({id:'draft',body:'未保存'});remote.chapters[0].lessons[0].text='新讲解';
 globalThis.fetch=async()=>json(remote);
 try{await sync.refresh(book);assert.equal(book.chapters[0].lessons[0].notes.length,2);assert.equal(book.chapters[0].lessons[0].text,'新讲解');assert.equal(sync.base.get(book.id).chapters[0].lessons[0].notes.length,1);}finally{globalThis.fetch=original;}
});

test('older book checkpoints cannot hide live import or knowledge progress between task events',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 for(const kind of ['import','knowledge'])for(const checkpoint of [undefined,{status:'complete',stage:2}]){
  const remote=full(),book=snapshot(remote),sync=new BookSync();sync.register(book);
  if(checkpoint)remote.importProgress=remote.chapters[0].knowledgeProgress=snapshot(checkpoint);
  const job={id:kind,bookId:book.id,kind,status:'running',chapterIndex:0,unitId:'section',revision:3,bookRevision:1,startedAt:100,progress:{status:'running',stage:0,fraction:.4,detail:'正在处理教材'}};
  const client=new TaskClient({initial:[job],onTask:()=>{},onResult:async()=>{}});
  sync.ephemeral(book,item=>{if(kind==='import')item.importProgress=taskWorkflowProgress(job);else item.chapters[0].knowledgeProgress=taskWorkflowProgress(job);});
  globalThis.fetch=async()=>json(remote);await sync.refresh(book);
  const saved=kind==='import'?book.importProgress:book.chapters[0].knowledgeProgress;
  assert.notEqual(saved?.status,'running','fixture must reproduce the stale checkpoint overwriting live progress');
  const visible=taskWorkflowProgress(client.matching(kind,job),saved);
  assert.equal(visible.status,'running');assert.equal(visible.fraction,.4);assert.equal(visible.detail,'正在处理教材');
  assert.equal(taskWorkflowProgress({...job,status:'complete'},saved).status,'complete');
  assert.equal(taskWorkflowProgress({...job,status:'error',detail:'具体问题'},saved).status,'error');
  assert.equal(taskWorkflowProgress({...job,status:'cancelled'},saved).status,'paused');
 }
});

test('a queued workflow and a summary-to-full load keep task visibility without another event',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 const remote=full(),book=summary(remote),sync=new BookSync();sync.register(book,null,{view:'summary'});
 const job={id:'queued-import',kind:'import',bookId:book.id,status:'queued',createdAt:100,detail:'已加入任务队列'};
 sync.ephemeral(book,item=>item.importProgress=taskWorkflowProgress(job));
 globalThis.fetch=async()=>json(remote);await sync.load(book);
 assert.equal(book.importProgress,undefined);
 const visible=taskWorkflowProgress(job,book.importProgress);assert.equal(visible.status,'running');assert.equal(visible.stage,0);assert.equal(visible.detail,job.detail);assert.equal(visible.phaseStartedAt,100);
 assert.equal(taskWorkflowProgress(null,{status:'complete'}).status,'complete');
});
