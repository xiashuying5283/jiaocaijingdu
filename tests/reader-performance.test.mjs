import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskClient,PdfDocumentCache,updateStreamBlocks} from '../src/client/background-client.js';
const gate=()=>{let resolve;return {promise:new Promise(done=>resolve=done),resolve:()=>resolve()};};
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('per-book result refresh keeps the newest revisions and coalesces a burst after an in-flight load',async()=>{
 const first=gate(),entered=gate(),batches=[],errors=[];const client=new TaskClient({onTask:()=>{},onError:error=>errors.push(error),onResult:async(job,{jobs})=>{batches.push(jobs.map(job=>[job.id,job.revision,job.status]));if(batches.length===1){entered.resolve();await first.promise;}}});
 const a=client.receive({id:'a',bookId:'book',kind:'knowledge',status:'running',revision:1,bookRevision:1});await entered.promise;
 const pending=[];for(let revision=2;revision<20;revision++)pending.push(client.receive({id:'a',bookId:'book',kind:'knowledge',status:'running',revision,bookRevision:revision}));
 pending.push(client.receive({id:'a',bookId:'book',kind:'knowledge',status:'complete',revision:20,bookRevision:20}));pending.push(client.receive({id:'b',bookId:'book',kind:'review',status:'error',error:'specific error',revision:1,bookRevision:2}));client.watched.add('b');
 // Error job must have been watched before it became terminal.
 pending.push(client.receive({id:'b',bookId:'book',kind:'review',status:'error',error:'specific error',revision:2,bookRevision:3}));
 first.resolve();await Promise.all([a,...pending]);assert.equal(batches.length,2);assert.deepEqual(batches[1],[['a',20,'complete'],['b',2,'error']]);assert.equal(client.loading.size,0);assert.deepEqual(errors,[]);
});
test('different books refresh independently and a failed result refresh does not wedge later results',async()=>{
 const held=gate(),started=gate(),seen=[],errors=[],client=new TaskClient({onTask:()=>{},onError:error=>errors.push(error.message),onResult:async job=>{seen.push(job.id);if(job.id==='held'){started.resolve();await held.promise;}if(job.id==='failure')throw Error('fixture failure');}});
 const first=client.receive({id:'held',bookId:'one',kind:'knowledge',status:'running',revision:1,bookRevision:1});await started.promise;
 await client.receive({id:'other',bookId:'two',kind:'knowledge',status:'running',revision:1,bookRevision:1});assert(seen.includes('other'));held.resolve();await first;
 await client.receive({id:'failure',bookId:'one',kind:'knowledge',status:'running',revision:1,bookRevision:1});await client.receive({id:'later',bookId:'one',kind:'knowledge',status:'running',revision:1,bookRevision:1});assert(seen.includes('later'));assert.deepEqual(errors,['fixture failure']);
});

test('research projects without a bookId retain independent result refresh queues',async()=>{
 const held=gate(),started=gate(),seen=[],client=new TaskClient({onTask:()=>{},onResult:async job=>{seen.push(job.projectId);if(job.projectId==='one'){started.resolve();await held.promise;}}});
 const first=client.receive({id:'research-one',kind:'research',projectId:'one',status:'running',published:true,revision:1,bookRevision:1});await started.promise;
 const second=client.receive({id:'research-two',kind:'research',projectId:'two',status:'running',published:true,revision:1,bookRevision:1});await tick();assert.deepEqual(seen,['one','two']);held.resolve();await Promise.all([first,second]);assert.equal(client.loading.size,0);
});
test('task stream starts one connection and reloads once on open, not twice at startup',async t=>{
 const originalFetch=globalThis.fetch,originalEvents=globalThis.EventSource;let requests=0,events;globalThis.fetch=async()=>{requests++;return Response.json({tasks:[]});};globalThis.EventSource=class{constructor(){events=this;}close(){this.closed=true;}};t.after(()=>{globalThis.fetch=originalFetch;globalThis.EventSource=originalEvents;});
 const client=new TaskClient({onTask:()=>{},onResult:async()=>{}});client.start();client.start();assert.equal(requests,0);events.onopen();await tick();assert.equal(requests,1);events.onopen();await tick();assert.equal(requests,2,'reconnects still fetch latest checkpoints');client.close();assert.equal(events.closed,true);
});
test('PDF cache reuses a pending parse and aborts/destroys the old document once when the book changes',async()=>{
 const cache=new PdfDocumentCache(),parsed=gate();let opens=0,destroys=0,oldSignal;const open=async({signal,onCleanup})=>{opens++;oldSignal=signal;onCleanup(()=>{destroys++;});await parsed.promise;signal.throwIfAborted();return {id:'old'};};
 const old=cache.get('book-a',open),again=cache.get('book-a',open);assert.equal(old,again);await tick();assert.equal(opens,1);
 const replacement=cache.get('book-b',async()=>({id:'new'}));assert.equal(oldSignal.aborted,true);parsed.resolve();await assert.rejects(old,error=>error.name==='AbortError');assert.equal((await replacement).id,'new');await tick();assert.equal(destroys,1);cache.clear();
});
test('a failed PDF parse can be retried, and delayed cleanup registration after cancellation is honored',async()=>{
 const cache=new PdfDocumentCache(),ready=gate();let cleaned=0;const failed=cache.get('a',async({signal,onCleanup})=>{await ready.promise;onCleanup(()=>{cleaned++;});signal.throwIfAborted();});await tick();cache.clear();ready.resolve();await assert.rejects(failed,error=>error.name==='AbortError');await tick();assert.equal(cleaned,1);assert.equal(await cache.get('a',async()=>42),42);
 const broken=cache.get('b',async()=>{throw Error('bad PDF');});await assert.rejects(broken,/bad PDF/);assert.equal(await cache.get('b',async()=>43),43);cache.clear();
});
test('streamed Markdown retains completed block nodes and replaces only a changing tail, including a revised formula',()=>{
 let created=0;const removed=[],options={create:part=>({node:{id:++created,text:part.key}}),remove:record=>removed.push(record.node.id)};
 let state=updateStreamBlocks([],['heading','paragraph with $x$','tail'].map(key=>({key})),options);const heading=state[0].node,paragraph=state[1].node;
 state=updateStreamBlocks(state,['heading','paragraph with $x$','tail grows'].map(key=>({key})),options);assert.equal(state[0].node,heading);assert.equal(state[1].node,paragraph);assert.deepEqual(removed,[3]);assert.equal(created,4);
 state=updateStreamBlocks(state,['heading','paragraph with $y$','tail grows'].map(key=>({key})),options);assert.equal(state[0].node,heading);assert.deepEqual(removed,[3,4,2]);assert.equal(created,6);state=updateStreamBlocks(state,[],options);assert.equal(state.length,0);assert.deepEqual(removed.slice(-3),[6,5,1]);
});
