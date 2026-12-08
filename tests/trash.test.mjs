import test from 'node:test';import assert from 'node:assert/strict';import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {LibraryStore} from '../src/server/library-store.mjs';import {createTrashService,TRASH_RETENTION_MS} from '../src/server/trash-service.mjs';import {TaskQueue} from '../src/server/task-queue.mjs';import {BookSync} from '../src/client/background-client.js';
function storage(){const key=randomBytes(32);return new LibraryStore(':memory:',{key,seal:(aad,bytes)=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));return Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);},open:(aad,bytes)=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(-16));return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]);}});}
const book=(id,deletedAt)=>({id,name:id,...(deletedAt!==undefined&&{deletedAt}),sourceUnits:['Original content '.repeat(100)],chapters:[{title:'Section',units:['Original content '.repeat(100)],lessons:[{title:'Concept',text:'Lecture '.repeat(100),annotations:[{id:'note',text:'Keep'}]}]}]});
test('permanent deletion is atomic, limited to trash, and cannot be undone by a stale save',()=>{
 const store=storage();try{const original=book('deleted',1000),unrelated=book('active');store.save(original);store.save(unrelated);
  assert.throws(()=>store.purgeTrashed('active'),{code:'TRASH_CHANGED'});assert.throws(()=>store.purgeTrashed('deleted',{deletedAt:999}),{code:'TRASH_CHANGED'});assert.throws(()=>store.purgeTrashed('deleted',{cutoff:999}),{code:'TRASH_CHANGED'});
  assert.deepEqual(store.get('deleted'),original);store.purgeTrashed('deleted',{deletedAt:1000,cutoff:1000,at:2000});assert.equal(store.has('deleted'),false);assert.equal(store.db.prepare('SELECT count(*) AS n FROM records WHERE book=?').get(store.token('deleted')).n,0);assert.deepEqual(store.get('active'),unrelated);
  assert.throws(()=>store.get('deleted'),{code:'BOOK_PURGED'});assert.throws(()=>store.save(original),{code:'BOOK_PURGED'});assert.throws(()=>store.patch('deleted',[{path:['name'],before:'deleted',value:'resurrect'}]),{code:'BOOK_PURGED'});
  assert.deepEqual(store.pendingPurges(),[{id:'deleted',at:2000}]);const ledger=store.db.prepare("SELECT name,value FROM metadata WHERE name LIKE 'purged:%'").get();assert(!ledger.name.includes('deleted'));assert(!ledger.value.includes('deleted'));store.completePurge('deleted');assert.deepEqual(store.pendingPurges(),[]);assert(store.isPurged('deleted'));
 }finally{store.close();}
});
test('30-day collection uses deletion time, preserves recent/restored books and does not load source',async()=>{
 const store=storage(),now=TRASH_RETENTION_MS*3,events=[];try{
  for(const item of [book('expired',now-TRASH_RETENTION_MS-1),book('boundary',now-TRASH_RETENTION_MS),book('recent',now-TRASH_RETENTION_MS+1),book('restored'),book('invalid','yesterday')])store.save(item);
  const library={getBookSummary:async id=>store.getSummary(id),listBookSummaries:async()=>store.list(),purgeTrashedBook:async(id,options)=>{events.push('purge:'+id);return store.purgeTrashed(id,options);},pendingBookPurges:async()=>store.pendingPurges(),completePurgeCleanup:async id=>{events.push('files:'+id);store.completePurge(id);}};
  const tasks={list:async()=>[{id:'job',bookId:'expired',status:'running'}],cancel:async()=>events.push('cancel'),forgetBook:async id=>events.push('forget:'+id)};
  const result=await createTrashService({library,tasks,now:()=>now}).sweep();assert.deepEqual(result.deleted,['expired','boundary']);assert.deepEqual(result.failed,[]);assert.deepEqual(store.list().map(item=>item.book.id),['recent','restored','invalid']);assert(events.indexOf('cancel')<events.indexOf('purge:expired'));assert(events.indexOf('forget:expired')<events.indexOf('files:expired'));
 }finally{store.close();}
});
test('an interrupted cleanup resumes after logical deletion, without restoring the book',async()=>{
 const store=storage();try{store.save(book('trash',1000));let locked=true,files=0;
  const library={getBookSummary:async id=>store.getSummary(id),listBookSummaries:async()=>store.list(),purgeTrashedBook:async(id,options)=>store.purgeTrashed(id,options),pendingBookPurges:async()=>store.pendingPurges(),completePurgeCleanup:async id=>{files++;if(locked)throw Error('file in use');store.completePurge(id);}};
  const tasks={list:async()=>[],cancel:async()=>{},forgetBook:async()=>{}};
  const trash=createTrashService({library,tasks,now:()=>2000});assert.equal((await trash.remove('trash',1000)).pendingCleanup,true);assert.equal(store.pendingPurges().length,1);assert.throws(()=>store.save(book('trash')),{code:'BOOK_PURGED'});
  locked=false;await createTrashService({library,tasks,now:()=>2000}).sweep();assert.equal(files,2);assert.deepEqual(store.pendingPurges(),[]);assert.equal(store.list().length,0);
 }finally{store.close();}
});
test('a concurrent restore prevents removal and empty trash leaves active books alone',async()=>{
 const store=storage();try{store.save(book('restore',1000));store.save(book('trash',1000));store.save(book('active'));let restoring=true;
  const library={getBookSummary:async id=>store.getSummary(id),listBookSummaries:async()=>store.list(),purgeTrashedBook:async(id,options)=>{if(id==='restore'&&restoring){const item=store.get(id);delete item.deletedAt;store.save(item);restoring=false;}return store.purgeTrashed(id,options);},pendingBookPurges:async()=>store.pendingPurges(),completePurgeCleanup:async id=>store.completePurge(id)};
  let cancellations=0;const tasks={list:async()=>[{id:'active-task',bookId:'active',status:'running'}],cancel:async()=>cancellations++,forgetBook:async()=>{}};const service=createTrashService({library,tasks});await assert.rejects(service.remove('active',1000),{code:'TRASH_CHANGED'});assert.equal(cancellations,0);const result=await service.empty();assert.deepEqual(result.deleted,['trash']);assert.equal(result.failed.length,1);assert.equal(store.list().length,2);assert.equal(store.get('restore').deletedAt,undefined);assert.equal(store.get('active').id,'active');
 }finally{store.close();}
});
test('forgetting a book waits for cancellation and removes only that book task history',async()=>{
 let finish,entered;const running=new Promise(resolve=>entered=resolve),persisted=[];
 const queue=new TaskQueue({load:async()=>[],save:async value=>persisted.push(structuredClone(value)),execute:async(job,{signal})=>{entered();if(signal.aborted)return;await new Promise(resolve=>{finish=resolve;signal.addEventListener('abort',resolve,{once:true});});}});
 await queue.enqueue('explanation',{bookId:'purged',lessonIndex:0});await running;await queue.enqueue('knowledge',{bookId:'purged'});await queue.enqueue('knowledge',{bookId:'kept'});await queue.forgetBook('purged');assert((await queue.list()).every(job=>job.bookId==='kept'));assert(persisted.at(-1).every(job=>job.bookId==='kept'));
 for(const job of await queue.list())await queue.cancel(job.id);finish?.();
});
test('a forgotten client book cannot issue a delayed save',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({ok:true});};const sync=new BookSync(),item=book('deleted',1000);sync.register(item);sync.forget(item.id);await assert.rejects(sync.save(item),{code:'BOOK_PURGED'});assert.equal(calls,0);
});

test('a failed database deletion rolls back content, summary, and deletion marker together',()=>{
 const store=storage();try{const original=book('rollback',1000);store.save(original);store.db.exec("CREATE TRIGGER reject_book_delete BEFORE DELETE ON books BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END;");assert.throws(()=>store.purgeTrashed('rollback',{deletedAt:1000}),/simulated interruption/);assert.deepEqual(store.get('rollback'),original);assert.equal(store.isPurged('rollback'),false);assert.deepEqual(store.pendingPurges(),[]);assert(store.db.prepare('SELECT count(*) AS n FROM records').get().n>0);}finally{store.close();}
});
