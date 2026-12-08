import {randomUUID} from 'node:crypto';
const priority=kind=>({'exercise-grade':0,'assessment-grade':0,explanation:1,research:1,knowledge:2,assessment:2,graph:3,outline:4,import:4,review:5,figures:6})[kind]??4;
const lane=job=>job.kind==='review'?'review':['import','figures'].includes(job.kind)?'pdf':'interactive';

// One bounded, durable queue. Closing a browser does not cancel the executor.
export class TaskQueue {
  constructor({load,save,execute,onError=()=>{},lectureConcurrency=2,progressIntervalMs=2000}){Object.assign(this,{load,save,execute,onError});this.lectureConcurrency=Math.max(1,Math.min(2,lectureConcurrency));this.progressIntervalMs=Math.max(10,progressIntervalMs);this.jobs=[];this.runtime=new Map();this.running=new Map();this.pendingEnqueue=new Set();this.listeners=new Set();this.writes=Promise.resolve();this.enqueues=Promise.resolve();this.progressTimer=null;this.ready=this.restore();}
  async restore(){
    this.jobs=await this.load();
    for(const job of this.jobs)if(['running','queued'].includes(job.status)){job.status=job.input.requiresSessionKey?'waiting':'queued';job.detail=job.input.requiresSessionKey?'填写本次会话密钥后可继续':'正在从已保存进度恢复';}
    await this.persist();queueMicrotask(()=>this.pump().catch(this.onError));
  }
  prune(){const history=this.jobs.filter(job=>['complete','cancelled','error'].includes(job.status));const remove=new Set(history.slice(0,-200).map(job=>job.id));this.jobs=this.jobs.filter(job=>!remove.has(job.id));}
  persist(commitIds=[]){
    if(this.progressTimer){clearTimeout(this.progressTimer);this.progressTimer=null;}
    const committing=new Set(commitIds),operation=this.writes.then(async()=>{
      const data=structuredClone(this.jobs.filter(job=>!this.pendingEnqueue.has(job.id)||committing.has(job.id)));
      try{await this.save(data);}catch(error){if(committing.size){this.jobs=this.jobs.filter(job=>!committing.has(job.id));for(const id of committing)this.runtime.delete(id);}throw error;}
      finally{for(const id of committing)this.pendingEnqueue.delete(id);}
    });this.writes=operation.catch(()=>{});return operation;
  }
  scheduleProgressSave(){
    if(!this.progressTimer){this.progressTimer=setTimeout(()=>{this.progressTimer=null;void this.persist().catch(this.onError);},this.progressIntervalMs);this.progressTimer.unref?.();}
    return Promise.resolve();
  }
  flush(){return this.persist();}
  view(job){const {input,...visible}=job;return structuredClone(visible);}
  subscribe(listener){this.listeners.add(listener);return ()=>this.listeners.delete(listener);}
  emit(job){for(const listener of this.listeners)listener(this.view(job));}
  async list(){await this.ready;return this.jobs.map(job=>this.view(job));}
  async enqueue(kind,input,runtime={}){
    return (await this.enqueueMany(kind,[input],runtime))[0];
  }
  enqueueMany(kind,inputs,runtime={}){
    const operation=this.enqueues.then(()=>this.addMany(kind,inputs,runtime));this.enqueues=operation.catch(()=>{});return operation;
  }
  async addMany(kind,inputs,runtime={}){
    await this.ready;
    const created=[],result=[];
    for(const input of inputs){
    const key=JSON.stringify([kind,input.bookId,input.chapterIndex,kind==='explanation'?null:input.unitId,input.lessonIndex,input.language,...(input.assessmentId?[input.assessmentId]:[]),...(kind==='exercise-grade'?[input.questionIndex,input.exerciseSignature]:[]),...(['review','figures'].includes(kind)&&input.publicationId?[input.publicationId]:[]),...(kind==='figures'&&input.textSignature?[input.textSignature]:[])]);
    const existing=this.jobs.find(job=>job.key===key&&['queued','running'].includes(job.status));if(existing){result.push(existing);continue;}
    const job={id:randomUUID(),kind,key,input,bookId:input.bookId,...(input.assessmentId&&{assessmentId:input.assessmentId}),...(input.batchId&&{batchId:input.batchId}),chapterIndex:input.chapterIndex,unitId:input.unitId,lessonIndex:input.lessonIndex,language:input.language||'zh',status:'queued',stage:'queued',detail:'已加入任务队列',createdAt:Date.now(),updatedAt:Date.now(),attempts:0,revision:0};
    if(kind==='exercise-grade'){job.questionIndex=input.questionIndex;job.exerciseSignature=input.exerciseSignature;}
    if(kind==='research'){job.projectId=input.projectId;job.messageId=input.messageId;}
    if(input.publicationId)job.publicationId=input.publicationId;
    if(input.dependsOn)job.dependsOn=input.dependsOn;
    this.jobs.push(job);this.pendingEnqueue.add(job.id);this.runtime.set(job.id,runtime);created.push(job);result.push(job);
    }
    try{if(created.length){this.prune();await this.persist(created.map(job=>job.id));}}
    catch(error){const ids=new Set(created.map(job=>job.id));this.jobs=this.jobs.filter(job=>!ids.has(job.id));for(const id of ids)this.runtime.delete(id);throw error;}
    finally{for(const job of created)this.pendingEnqueue.delete(job.id);}
    for(const job of created)this.emit(job);queueMicrotask(()=>this.pump().catch(this.onError));return result.map(job=>this.view(job));
  }
  async cancel(id){
    await this.ready;const job=this.jobs.find(job=>job.id===id);if(!job)throw Error('任务不存在。');
    if(!['queued','running','waiting'].includes(job.status))return this.view(job);
    job.status='cancelled';job.detail='任务已停止，已保存的进度保留';job.updatedAt=Date.now();const running=this.running.get(id);
    if(running){running.controller.abort();await running.finished;}this.runtime.delete(id);delete job.preview;for(const dependent of this.jobs.filter(item=>item.input.dependsOn===id&&['queued','running','waiting'].includes(item.status)))await this.cancel(dependent.id);await this.persist();this.emit(job);return this.view(job);
  }
  async retry(id,runtime={}){
    await this.ready;const job=this.jobs.find(job=>job.id===id);if(!job)throw Error('任务不存在。');
    if(this.running.has(id)&&job.status==='cancelled')throw Error('正在保存停止前的进度，请稍后继续。');
    if(['queued','running'].includes(job.status))return this.view(job);
    if(job.input.requiresSessionKey&&!runtime.key)throw Error('请填写本次会话使用的模型密钥后继续。');
    job.status='queued';job.detail='正在从已保存进度继续';job.updatedAt=Date.now();delete job.error;if(job.input.dependsOn&&this.jobs.find(item=>item.id===job.input.dependsOn)?.status==='cancelled'){delete job.input.dependsOn;delete job.dependsOn;}this.runtime.set(id,runtime);await this.persist();this.emit(job);queueMicrotask(()=>this.pump().catch(this.onError));return this.view(job);
  }
  async forgetBook(bookId){
    await this.ready;await this.enqueues;
    for(const job of [...this.jobs])if(job.bookId===bookId&&['queued','running','waiting'].includes(job.status))await this.cancel(job.id);
    const removed=this.jobs.filter(job=>job.bookId===bookId);this.jobs=this.jobs.filter(job=>job.bookId!==bookId);
    for(const job of removed){this.runtime.delete(job.id);this.pendingEnqueue.delete(job.id);}
    await this.persist();return removed.length;
  }
  async pump(){
    await this.ready;
    while(true){
      const queued=this.jobs.filter(job=>job.status==='queued'&&!this.pendingEnqueue.has(job.id)).sort((a,b)=>priority(a.kind)-priority(b.kind)||a.createdAt-b.createdAt);
      const active=[...this.running.values()].map(entry=>entry.job);
      const limits={interactive:this.lectureConcurrency,review:1,pdf:1};
      const job=queued.find(candidate=>!this.jobs.some(parent=>parent.id===candidate.input.dependsOn&&['queued','running','cancelled'].includes(parent.status))&&active.filter(other=>lane(other)===lane(candidate)).length<limits[lane(candidate)]&&!active.some(other=>{
        if(other.bookId!==candidate.bookId)return false;
        if(['import','outline'].includes(candidate.kind)||['import','outline'].includes(other.kind))return true;
        if(candidate.chapterIndex!==other.chapterIndex)return false;
        if(candidate.kind==='knowledge'||other.kind==='knowledge')return true;
        return candidate.lessonIndex===other.lessonIndex&&candidate.kind==='explanation'&&other.kind==='explanation';
      }));
      if(!job)return;
      void this.run(job).catch(this.onError);
    }
  }
  async run(job){
    const controller=new AbortController();let finished;this.running.set(job.id,{job,controller,finished:new Promise(resolve=>finished=resolve)});job.status='running';job.startedAt=Date.now();job.updatedAt=Date.now();job.attempts++;
    const update=async fields=>{if(job.status==='cancelled')return;const changed=Object.keys(fields).some(key=>!['preview','detail','progress','bookRevision'].includes(key)&&job[key]!==fields[key]);Object.assign(job,fields,{updatedAt:Date.now(),revision:job.revision+1});this.emit(job);if(changed)await this.persist();else await this.scheduleProgressSave();};
    try{
      await this.persist();
      controller.signal.throwIfAborted();
      const result=await this.execute(job,{signal:controller.signal,runtime:this.runtime.get(job.id)||{},update});
      if(job.status!=='cancelled'){delete job.preview;await update({status:result?.waiting?'waiting':'complete',stage:'complete',detail:result?.detail||'任务已完成',finishedAt:Date.now()});}
    }catch(error){delete job.preview;if(job.status!=='cancelled')await update({status:'error',error:error.message,code:error.code,detail:error.message,finishedAt:Date.now()});}
    finally{this.runtime.delete(job.id);try{await this.persist();}finally{this.running.delete(job.id);finished();queueMicrotask(()=>this.pump().catch(this.onError));}}
  }
}

// PDF decoding/rasterization stays serialized even when lecture network work
// uses two slots. A cancelled waiter never starts a costly document operation.
export function serialResource(){
 const resource=boundedResource(1);
 return async(action,signal)=>{
  try{return await resource(action,signal);}
  catch(error){if(signal?.aborted)throw Object.assign(Error('任务已停止。'),{code:'TASK_CANCELLED',cause:error});throw error;}
 };
}

export function boundedResource(limit=2){
  let active=0;const waiting=[];
  const pump=()=>{while(active<limit&&waiting.length){const entry=waiting.shift();entry.signal?.removeEventListener('abort',entry.abort);active++;entry.resolve();}};
  return async(operation,signal)=>{
    signal?.throwIfAborted();await new Promise((resolve,reject)=>{const entry={resolve,reject,signal,abort:()=>{const index=waiting.indexOf(entry);if(index>=0)waiting.splice(index,1);reject(signal.reason||Object.assign(Error('任务已停止。'),{code:'TASK_CANCELLED'}));}};signal?.addEventListener('abort',entry.abort,{once:true});waiting.push(entry);pump();});
    try{signal?.throwIfAborted();return await operation();}finally{active--;pump();}
  };
}
