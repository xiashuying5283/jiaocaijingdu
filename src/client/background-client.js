import {snapshot,changes,applyChanges,reconcile,retainLatestBackups} from '../shared/state-patch.js';
const active=job=>['queued','running'].includes(job.status);
// Live task state can be newer than a saved book checkpoint, including while
// reconnecting. A stale checkpoint must not finish or hide an active workflow.
export function taskWorkflowProgress(job,fallback){
 if(!job)return fallback;
 const startedAt=job.startedAt||job.createdAt;
 const progress={stage:0,...(startedAt&&{startedAt,phaseStartedAt:startedAt}),...job.progress};
 progress.status=active(job)?'running':job.status==='cancelled'?'paused':['error','waiting'].includes(job.status)?'error':'complete';
 if(job.status==='queued'||!active(job)||!progress.detail)progress.detail=job.detail||progress.detail||'';
 return progress;
}
// Match both material and generation times before clearing old image-tail state.
export function settleTerminalLectureProgress(book,jobs){
 const latest=new Map();for(const job of jobs)if(job.bookId===book.id&&job.kind==='explanation'){
  const key=JSON.stringify([job.chapterIndex,job.lessonIndex,job.language]),previous=latest.get(key);
  if(!previous||(job.createdAt||job.startedAt||0)>(previous.createdAt||previous.startedAt||0))latest.set(key,job);
 }
 for(const job of latest.values()){
  if(job.status!=='complete')continue;const lesson=book.chapters[job.chapterIndex]?.lessons[job.lessonIndex],flow=lesson?.explanationProgresses?.[job.language];
  if(!flow||!['running','paused'].includes(flow.status)||lesson.explanationReviews?.[job.language]?.status!=='complete'||!flow.key||flow.key!==job.progress?.key||(flow.phaseStartedAt||flow.startedAt||0)>(job.finishedAt||job.updatedAt||0))continue;
  flow.status='complete';flow.stage=2;flow.detail='本知识点讲解与后台核查已完成';
 }
}
function mergeLearning(book,remote){
 for(const key of ['assessments','knowledgeGraph']){if(Object.hasOwn(remote,key))book[key]=remote[key];else delete book[key];}
 for(const [ci,chapter]of remote.chapters.entries())for(const [li,lesson]of chapter.lessons.entries())if(book.chapters[ci]?.lessons[li])Object.assign(book.chapters[ci].lessons[li],lesson);
 return book;
}

// Parse the library and prepare sync baselines away from the UI thread. Send
// books separately so receiving a large library is not another single long task.
function libraryReaderWorker(){
 self.onmessage=async({data})=>{
  try{
   const response=await fetch(data.url,{cache:'no-store'});
   if(!response.ok)throw Error('无法读取本地加密书库。');
   const library=await response.json();
   if(!Array.isArray(library.books))throw Error('书库数据格式有误。');
   for(const book of library.books)self.postMessage({kind:'book',book,baseline:structuredClone(book),projection:{view:library.view||'full',stats:library.stats?.[book.id]}});
   self.postMessage({kind:'complete',directory:library.directory||'',view:library.view||'full'});
  }catch(error){self.postMessage({kind:'error',message:error.message});}
 };
}
export async function loadBookLibrary({url=new URL('/api/library',location.href).href,register=()=>{}}={}){
 const fallback=async()=>{
  const response=await fetch(url,{cache:'no-store'});
  if(!response.ok)throw Error('无法读取本地加密书库。');
  const library=await response.json();
  if(!Array.isArray(library.books))throw Error('书库数据格式有误。');
  for(const book of library.books){register(book,null,{view:library.view||'full',stats:library.stats?.[book.id]});await new Promise(resolve=>setTimeout(resolve,0));}
  return library;
 };
 if(typeof Worker==='undefined')return fallback();
 let worker,script;
 try{
  script=URL.createObjectURL(new Blob(['('+libraryReaderWorker.toString()+')()'],{type:'text/javascript'}));
  worker=new Worker(script);
 }catch{if(script)URL.revokeObjectURL(script);return fallback();}
 try{
  return await new Promise((resolve,reject)=>{
   const books=[];
   worker.onmessage=({data})=>{
    try{
     if(data.kind==='book'){register(data.book,data.baseline,data.projection);books.push(data.book);}
     else if(data.kind==='complete')resolve({books,directory:data.directory,view:data.view});
     else if(data.kind==='error')reject(Error(data.message));
    }catch(error){reject(error);}
   };
   worker.onerror=event=>{event.preventDefault();reject(Error('书库读取线程暂时不可用，请刷新重试。'));};
   worker.postMessage({url});
  });
 }finally{worker.terminate();URL.revokeObjectURL(script);}
}
export class BookSync{
 constructor({reader=false}={}){this.readView=reader?'reader':'full';this.base=new Map();this.revisions=new Map();this.projections=new Map();this.stats=new Map();this.loading=new Map();this.removed=new Set();this.writes=Promise.resolve();}
 forget(id){this.removed.add(id);for(const map of [this.base,this.revisions,this.projections,this.stats])map.delete(id);}
 revision(id){return this.revisions.get(id)||0;}
 register(book,baseline,projection={view:'full'}){this.base.set(book.id,baseline&&typeof baseline==='object'?baseline:typeof baseline==='string'?JSON.parse(baseline):snapshot(book));this.projections.set(book.id,projection.view);if(projection.stats)this.stats.set(book.id,projection.stats);this.revisions.set(book.id,this.revision(book.id)+1);}
 isFull(book){return (this.projections.get(book.id)||'full')==='full';}
 isReadable(book){return this.isFull(book)||this.projections.get(book.id)==='reader';}
 async load(book,{learning=false,full=false}={}){
  if(this.isFull(book)||!full&&this.isReadable(book)||learning&&this.projections.get(book.id)==='learning')return book;
  const view=learning?'learning':full?'full':this.readView;
  const identity=book.id+':'+view;if(this.loading.has(identity))return this.loading.get(identity);
  const operation=(async()=>{await this.writes;const requestedBase=snapshot(this.base.get(book.id));
   const response=await fetch('/api/library/'+encodeURIComponent(book.id)+(view==='full'?'':'?view='+view),{cache:learning?'no-store':'no-cache'});if(!response.ok)throw Error('无法读取教材内容，请重试。');
   const remote=await response.json();await this.writes;
   if(learning&&this.isReadable(book)||view==='reader'&&this.isFull(book))return book;
   const before=this.base.get(book.id),edits=before?changes(before,snapshot(book)):[],merged=learning?mergeLearning(snapshot(before),remote):snapshot(remote);
   if(!learning)applyChanges(merged,changes(requestedBase,before),{conflicts:'skip'});
   const baseline=snapshot(merged);applyChanges(merged,edits,{conflicts:'skip'});reconcile(book,merged);this.register(book,baseline,{view});return book;
  })();this.loading.set(identity,operation);try{return await operation;}finally{this.loading.delete(identity);}
 }
 save(book){
  const operation=this.writes.then(async()=>{
   if(this.removed.has(book.id))throw Object.assign(Error('教材已永久删除。'),{code:'BOOK_PURGED'});
   retainLatestBackups(book);const next=snapshot(book),before=this.base.get(book.id),patches=before?changes(before,next):null;
   if(patches&&!patches.length)return;
   if(!this.isReadable(book)&&(!patches||patches.some(p=>p.path[0]==='chapters'&&p.path.length<5)))throw Error('请先打开教材再修改目录，书架摘要不能覆盖正文。');
   // The reader includes every editable chapter/backup, but not PDF evidence.
   // Replacing an ancestor of omitted data requires an explicit full load.
   if(this.projections.get(book.id)==='reader'&&patches?.some(p=>p.path[0]==='pdfTextOrigins'||p.path[0]==='pdfTextCache'&&(p.path[1]==='pages'||p.path.length===1&&(!p.missing||Object.hasOwn(p.value||{},'pages')))))throw Error('请先加载完整教材，再修改 PDF 原文缓存。');
   const response=await fetch('/api/library',{method:patches?'PATCH':'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(patches?{id:book.id,patches}:next)});
   if(!response.ok){const result=await response.json();throw Object.assign(Error(result.error||'教材保存失败。'),{code:result.code});}this.base.set(book.id,next);this.revisions.set(book.id,this.revision(book.id)+1);
  });this.writes=operation.catch(()=>{});return operation;
 }
 async refresh(book){
  if(!this.isReadable(book)){
   await this.writes;const requestedBase=snapshot(this.base.get(book.id)),wasLearning=this.projections.get(book.id)==='learning';
   const response=await fetch('/api/library?view=summary',{cache:'no-store'});if(!response.ok)throw Error('无法同步书架。');
   const library=await response.json(),remote=library.books.find(item=>item.id===book.id);if(!remote)return book;
   if(wasLearning){const response=await fetch('/api/library/'+encodeURIComponent(book.id)+'?view=learning',{cache:'no-store'});if(!response.ok)throw Error('无法同步学习记录。');mergeLearning(remote,await response.json());}
   await this.writes;if(this.isReadable(book)||!wasLearning&&this.projections.get(book.id)==='learning')return book;const before=this.base.get(book.id),merged=snapshot(remote);applyChanges(merged,changes(requestedBase,before),{conflicts:'skip'});const baseline=snapshot(merged);applyChanges(merged,changes(before,snapshot(book)),{conflicts:'skip'});
   reconcile(book,merged);this.register(book,baseline,{view:wasLearning?'learning':'summary',stats:library.stats?.[book.id]});return book;
  }
  await this.writes;const requestedBase=snapshot(this.base.get(book.id)),view=this.projections.get(book.id)||'full',response=await fetch('/api/library/'+encodeURIComponent(book.id)+(view==='reader'?'?view=reader':''),{cache:'no-cache'});if(!response.ok)throw Error('无法同步后台结果。');
  const remote=await response.json();await this.writes;if(view==='reader'&&this.isFull(book))return book;const before=this.base.get(book.id),merged=snapshot(remote);
  applyChanges(merged,changes(requestedBase,before),{conflicts:'skip'});const baseline=snapshot(merged);applyChanges(merged,changes(before,snapshot(book)),{conflicts:'skip'});
  reconcile(book,merged);this.register(book,baseline,{view});return book;
 }
 ephemeral(book,update){update(book);const base=this.base.get(book.id);if(base)update(base);}
}
export class TaskClient{
 constructor({initial=[],onTask,onResult,onError=()=>{}}){Object.assign(this,{onTask,onResult,onError});this.jobs=new Map(initial.map(job=>[job.id,job]));this.watched=new Set(initial.filter(active).map(job=>job.id));this.waiters=new Map();this.loading=new Map();}
 matching(kind,input){return [...this.jobs.values()].find(job=>active(job)&&job.kind===kind&&job.bookId===input.bookId&&job.chapterIndex===input.chapterIndex&&(!input.assessmentId||job.assessmentId===input.assessmentId)&&(kind==='knowledge'?job.unitId===input.unitId:['explanation','figures','exercise-grade'].includes(kind)?job.lessonIndex===input.lessonIndex&&job.language===(input.language||'zh')&&(kind!=='exercise-grade'||job.questionIndex===input.questionIndex&&job.exerciseSignature===input.exerciseSignature):true));}
 async request(path,body){const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw Error(result.error||'无法创建后台任务。');return result;}
 async submit(kind,input){const existing=this.matching(kind,input);if(existing)return existing;const job=await this.request('/api/tasks',{kind,...input});this.watched.add(job.id);await this.receive(job);return job;}
 async submitExplanations(input){const result=await this.request('/api/tasks/explanations',input);for(const job of result.tasks)this.watched.add(job.id);for(const job of result.tasks)await this.receive(this.jobs.get(job.id)||job);return result;}
 async retry(id,key){this.watched.add(id);const job=await this.request('/api/tasks/'+id+'/retry',{key});await this.receive(job);return job;}
 async cancel(id){const job=await this.request('/api/tasks/'+id+'/cancel',{});await this.receive(job);return job;}
 wait(id){const job=this.jobs.get(id);if(job&&!active(job))return Promise.resolve(job);return new Promise(resolve=>{const list=this.waiters.get(id)||[];list.push(resolve);this.waiters.set(id,list);});}
 result(job){
  const key=job.kind==='research'?'research:'+job.projectId:'book:'+job.bookId;let state=this.loading.get(key);
  if(!state){state={pending:new Map(),waiters:[],running:false};this.loading.set(key,state);}
  state.pending.set(job.id,job);const promise=new Promise(resolve=>state.waiters.push(resolve));
  if(!state.running){state.running=true;queueMicrotask(()=>void this.flushResults(key,state));}return promise;
 }
 async flushResults(key,state){
  try{while(state.pending.size){const jobs=[...state.pending.values()],waiters=state.waiters.splice(0);state.pending.clear();
   try{await this.onResult(jobs.at(-1),{jobs});}catch(error){this.onError(error);}finally{for(const resolve of waiters)resolve();}
  }}finally{state.running=false;if(this.loading.get(key)===state)this.loading.delete(key);}
 }
 async receive(job){
  const previous=this.jobs.get(job.id);if(previous&&job.revision<previous.revision)return;this.jobs.set(job.id,job);
  if(!this.watched.has(job.id)&&!active(job))return;
  if(active(job))this.watched.add(job.id);
  this.onTask(job);
  const needsResult=!active(job)||job.published&&job.bookRevision!==previous?.bookRevision||['knowledge','assessment','assessment-grade','exercise-grade','graph','review'].includes(job.kind)&&job.bookRevision!==previous?.bookRevision;
  if(needsResult){
   await this.result(job);
  }
  if(!active(job)){for(const resolve of this.waiters.get(job.id)||[])resolve(job);this.waiters.delete(job.id);this.watched.delete(job.id);}
 }
 async reload(){const response=await fetch('/api/tasks',{cache:'no-store'});if(!response.ok)return;for(const job of (await response.json()).tasks)await this.receive(job);}
 start(){
  if(this.events)return;
  this.events=new EventSource('/api/tasks/events');this.events.onmessage=event=>{try{void this.receive(JSON.parse(event.data)).catch(this.onError);}catch(error){this.onError(error);}};
  this.events.onopen=()=>{void this.reload().catch(this.onError);};
 }
 close(){this.events?.close();this.events=null;}
}

// One parsed PDF is shared while moving between source previews in the same
// book. Switching documents aborts the old fetch/parse, including pending loads.
export class PdfDocumentCache{
 constructor(){this.entry=null;}
 get(key,open){
  if(this.entry?.key===key)return this.entry.promise;
  this.clear();const entry={key,controller:new AbortController(),cleanup:null,promise:null};this.entry=entry;
  entry.promise=Promise.resolve().then(()=>{entry.controller.signal.throwIfAborted();return open({signal:entry.controller.signal,onCleanup:cleanup=>{entry.cleanup=cleanup;if(entry.controller.signal.aborted)this.dispose(entry);}});}).catch(error=>{if(this.entry===entry)this.entry=null;this.dispose(entry);throw error;});return entry.promise;
 }
 dispose(entry){entry.controller.abort();if(entry.cleanup&&!entry.cleaned){entry.cleaned=true;void Promise.resolve().then(entry.cleanup).catch(()=>{});}}
 clear(){const entry=this.entry;if(!entry)return;this.entry=null;this.dispose(entry);}
}

// Markdown is lexed again as its last block grows, but unchanged completed
// blocks keep their DOM and formulas. Replacing a tail removes children before
// their containing section, so retained heading sections remain valid parents.
export function updateStreamBlocks(records,parts,{create,remove}){
 let keep=0;while(keep<records.length&&keep<parts.length&&records[keep].key===parts[keep].key)keep++;
 for(let index=records.length-1;index>=keep;index--)remove(records[index]);
 const next=records.slice(0,keep);for(let index=keep;index<parts.length;index++)next.push({...create(parts[index],next),key:parts[index].key});return next;
}
