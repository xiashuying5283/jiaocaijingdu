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

test('website reader loads revalidate cached content and preserve omitted PDF evidence when saving',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 const remote=full();remote.pdfTextOrigins={1:{runs:['后台原文证据']}};remote.pdfTextCache={outline:[{title:'第一章',page:1}],pages:{1:'compressed-pdf-evidence'}};
 const reader=()=>{const value=snapshot(remote);delete value.pdfTextOrigins;delete value.pdfTextCache.pages;return value;};
 const book=summary(remote),sync=new BookSync({reader:true}),reads=[];sync.register(book,null,{view:'summary'});
 globalThis.fetch=async(url,options)=>{
  if(options.method){assert.equal(options.method,'PATCH');const patches=JSON.parse(options.body).patches;assert(!patches.some(p=>['pdfTextOrigins','pdfTextCache'].includes(p.path[0])));applyChanges(remote,patches);return json({ok:true});}
  reads.push(url);assert.equal(options.cache,'no-cache');return json(url.endsWith('?view=reader')?reader():remote);
 };
 await Promise.all([sync.load(book),sync.load(book)]);assert.deepEqual(reads,['/api/library/b?view=reader']);assert(sync.isReadable(book));assert(!sync.isFull(book));
 assert.equal(book.pdfTextOrigins,undefined);assert.equal(book.pdfTextCache.pages,undefined);assert.deepEqual(book.pdfTextCache.outline,remote.pdfTextCache.outline);
 book.chapters[0].lessons[0].notes[0].body='新批注';await sync.save(book);
 assert.equal(remote.chapters[0].lessons[0].notes[0].body,'新批注');assert.equal(remote.pdfTextCache.pages[1],'compressed-pdf-evidence');assert(remote.pdfTextOrigins[1]);
 remote.chapters[0].lessons[0].text='后台已更新的讲解';await sync.refresh(book);assert.equal(book.chapters[0].lessons[0].text,'后台已更新的讲解');assert.equal(sync.projections.get(book.id),'reader');assert.equal(reads.at(-1),'/api/library/b?view=reader');
 await sync.load(book,{full:true});assert(sync.isFull(book));assert.equal(book.pdfTextCache.pages[1],'compressed-pdf-evidence');assert.equal(reads.at(-1),'/api/library/b');
});

test('reader projection cannot replace a parent of omitted evidence before full hydration',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);let requests=0;
 globalThis.fetch=async()=>{requests++;return json({ok:true});};
 for(const field of ['pdfTextCache','pdfTextOrigins']){
  const book=full(),sync=new BookSync({reader:true});book.pdfTextCache={outline:[]};sync.register(book,null,{view:'reader'});
  if(field==='pdfTextCache')delete book.pdfTextCache;else book.pdfTextOrigins={1:{runs:[]}};
  await assert.rejects(sync.save(book),/完整教材/);
 }
 assert.equal(requests,0,'partial client state must not overwrite backend-only evidence');
});

test('an old reader without a PDF cache can save a new outline without loading hidden evidence',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const remote=full(),book=snapshot(remote),sync=new BookSync({reader:true});sync.register(book,null,{view:'reader'});
 globalThis.fetch=async(url,options)=>{assert.equal(options.method,'PATCH');applyChanges(remote,JSON.parse(options.body).patches);return json({ok:true});};
 book.pdfTextCache={outline:[{title:'第一章',page:1}]};await sync.save(book);assert.deepEqual(remote.pdfTextCache,book.pdfTextCache);
 const unsafe=full(),partial=new BookSync({reader:true});partial.register(unsafe,null,{view:'reader'});unsafe.pdfTextCache={pages:{1:'unloaded-evidence'}};await assert.rejects(partial.save(unsafe),/完整教材/);
});

test('late summary and learning refreshes cannot downgrade newly opened reading material',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 for(const view of ['summary','learning']){
  const remote=full(),book=summary(remote),sync=new BookSync({reader:true});sync.register(book,null,{view});let release,start;const started=new Promise(resolve=>start=resolve);
  globalThis.fetch=async url=>{if(url==='/api/library?view=summary'){start();await new Promise(resolve=>release=resolve);return json({books:[summary(remote)]});}return json(remote);};
  const refreshing=sync.refresh(book);await started;await sync.load(book);release();await refreshing;
  assert(sync.isReadable(book));assert.equal(sync.projections.get(book.id),'reader');assert.equal(book.chapters[0].lessons[0].text,'讲解');
 }
});

test('a late reader response cannot downgrade an explicitly loaded full book',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const remote=full();remote.pdfTextCache={outline:[],pages:{1:'evidence'}};
 const book=summary(remote),sync=new BookSync({reader:true});sync.register(book,null,{view:'summary'});let release,start;const started=new Promise(resolve=>start=resolve);
 globalThis.fetch=async url=>{if(url.includes('view=reader')){start();await new Promise(resolve=>release=resolve);return json(full());}return json(remote);};
 const reader=sync.load(book);await started;await sync.load(book,{full:true});release();await reader;
 assert(sync.isFull(book));assert.equal(book.pdfTextCache.pages[1],'evidence');
});

test('an in-flight reader refresh cannot discard a later full hydration',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const remote=full();remote.pdfTextCache={outline:[],pages:{1:'evidence'}};
 const book=full(),sync=new BookSync({reader:true});sync.register(book,null,{view:'reader'});let release,start;const started=new Promise(resolve=>start=resolve);
 globalThis.fetch=async url=>{if(url.includes('view=reader')){start();await new Promise(resolve=>release=resolve);return json(full());}return json(remote);};
 const refreshing=sync.refresh(book);await started;await sync.load(book,{full:true});release();await refreshing;
 assert(sync.isFull(book));assert.equal(book.pdfTextCache.pages[1],'evidence');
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
