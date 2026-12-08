export const TRASH_RETENTION_MS=30*24*60*60*1000;
export function createTrashService({library,tasks,now=Date.now,blocked=()=>false}){
 let tail=Promise.resolve();
 const serialize=action=>{const operation=tail.then(action);tail=operation.catch(()=>{});return operation;};
 async function finish(id){await tasks.forgetBook(id);await library.completePurgeCleanup(id);}
 async function remove(id,{deletedAt,cutoff}={}){
  const current=await library.getBookSummary(id);
  if(!Number.isFinite(current.deletedAt)||current.deletedAt<=0||current.deletedAt>(cutoff??Infinity)||deletedAt!==undefined&&current.deletedAt!==deletedAt)throw Object.assign(Error('书籍已恢复或回收站状态已变化，未永久删除。'),{code:'TRASH_CHANGED',status:409});
  for(const job of await tasks.list())if(job.bookId===id&&['queued','running','waiting'].includes(job.status))await tasks.cancel(job.id);
  const result=await library.purgeTrashedBook(id,{deletedAt,cutoff,at:now()});
  try{await finish(id);return {...result,pendingCleanup:false};}catch{return {...result,pendingCleanup:true};}
 }
 async function clean(entries,cutoff){
  const deleted=[],failed=[];
  for(const item of entries)try{await remove(item.id,{deletedAt:item.deletedAt,cutoff});deleted.push(item.id);}catch(error){if(!['BOOK_PURGED','ENOENT'].includes(error.code))failed.push({id:item.id,error:error.message});}
  return {deleted,failed};
 }
 return {
  remove:(id,deletedAt)=>serialize(()=>remove(id,{deletedAt})),
  empty:()=>serialize(async()=>clean((await library.listBookSummaries()).map(({book})=>book).filter(book=>book.deletedAt))),
  sweep:()=>serialize(async()=>{
   if(blocked())return {deleted:[],failed:[]};
   const cutoff=now()-TRASH_RETENTION_MS,entries=(await library.listBookSummaries()).map(({book})=>book).filter(book=>Number.isFinite(book.deletedAt)&&book.deletedAt>0&&book.deletedAt<=cutoff);
   for(const {id} of await library.pendingBookPurges())try{await finish(id);}catch{/* Durable cleanup is retried at the next sweep. */}
   return clean(entries,cutoff);
  }),
 };
}
