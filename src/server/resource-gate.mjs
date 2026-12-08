import {randomUUID} from 'node:crypto';

// The hosted coordinator is shared by all isolated user backends. Desktop
// operation keeps its existing local limits and needs no coordinator.
export async function withResource(kind,operation,signal,{background=false}={}){
 const url=process.env.TEXTBOOK_RESOURCE_URL,token=process.env.TEXTBOOK_RESOURCE_TOKEN;
 if(!url)return operation(signal);
 if(!['ai','pdf'].includes(kind)||!token)throw Error('服务器资源配置有误。');
 const id=randomUUID(),headers={'x-textbook-resource':token,'content-type':'application/json'};
 let reader,consume,finishing=false;
 const lease=new AbortController(),work=new AbortController();const abort=()=>{lease.abort(signal.reason);work.abort(signal.reason);};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 const release=()=>fetch(url+'/release',{method:'POST',headers,body:JSON.stringify({id}),signal:AbortSignal.timeout(5000)}).catch(()=>{});
 try{
  const response=await fetch(url+'/acquire',{method:'POST',headers,body:JSON.stringify({kind,id,background}),signal:lease.signal});
  if(!response.ok){const value=await response.json().catch(()=>({}));throw Object.assign(Error(value.error||'服务器任务队列已满，请稍后再试。'),{status:response.status});}
  if(response.headers?.get('content-type')?.includes('application/x-ndjson')){
   reader=response.body.getReader();consume=(async()=>{try{while(!(await reader.read()).done){}if(!finishing)work.abort(Error('服务器资源连接中断，任务进度已保留。'));}catch(error){if(!finishing)work.abort(error);}})();
  }
  work.signal.throwIfAborted();return await operation(work.signal);
 }finally{finishing=true;signal?.removeEventListener('abort',abort);lease.abort();await reader?.cancel().catch(()=>{});await consume?.catch(()=>{});await release();}
}

export function createResourcePool(limits={ai:2,pdf:1}){
 const active=new Map(),waiting=[];
 const pump=()=>{
  for(let i=0;i<waiting.length;){const item=waiting[i];
   if([...active.values()].filter(x=>x.kind===item.kind).length>=(limits[item.kind]||1)||item.kind==='ai'&&item.background&&[...active.values()].some(x=>x.kind==='ai'&&x.background)){i++;continue;}
   waiting.splice(i,1);active.set(item.id,item);item.resolve();
  }
 };
 return {
  acquire(kind,id,owner,background=false){
   if(!['ai','pdf'].includes(kind)||typeof id!=='string'||id.length>200||active.has(id)||waiting.some(x=>x.id===id)||waiting.length>=100)return Promise.reject(Error('资源队列参数无效或已满。'));
   return new Promise(resolve=>{waiting.push({kind,id,owner,background,resolve});waiting.sort((a,b)=>Number(a.background)-Number(b.background));pump();});
  },
  release(id){const index=waiting.findIndex(x=>x.id===id);if(index>=0){waiting.splice(index,1)[0].resolve(false);}active.delete(id);pump();},
  releaseOwner(owner){for(let i=waiting.length-1;i>=0;i--)if(waiting[i].owner===owner)waiting.splice(i,1)[0].resolve(false);for(const item of active.values())if(item.owner===owner)active.delete(item.id);pump();},
  stats(){return {active:[...active.values()].map(({kind,owner})=>({kind,owner})),waiting:waiting.length};},
 };
}
