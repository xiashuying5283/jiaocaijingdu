import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,unzipSync} from 'fflate';
import {createLocalSecurity} from '../src/server/local-security.mjs';
import {snapshot,changes,readStoredJson} from '../src/shared/state-patch.js';
import {unpackEpubArchive} from '../src/shared/math-content.js';
import {assessmentCatalog,trainingRecords,masteryIndex,nodeMastery} from '../src/shared/assessment.js';
import {TaskQueue} from '../src/server/task-queue.mjs';

test('local service requires a valid host, same origin and startup session',()=>{
 const security=createLocalSecurity(),request=(path,headers={})=>({url:path,socket:{localPort:4173},headers:{host:'127.0.0.1:4173',...headers}});
 assert.equal(security.check(request('/')),null);assert.equal(security.check(request('/api/health')),null);
 assert.equal(security.check(request('/api/library')).status,401);
 const cookie=security.cookie(4173).split(';')[0];assert.match(security.cookie(4173),/HttpOnly; SameSite=Strict/);
 assert.equal(security.check(request('/api/library',{cookie})),null);
 assert.equal(security.check(request('/api/library',{cookie,host:'evil.invalid:4173',origin:'http://evil.invalid:4173'})).status,403);
 assert.equal(security.check(request('/api/library',{cookie,origin:'http://evil.invalid'})).status,403);
 assert.equal(security.check(request('/api/library',{cookie:security.cookie(5000).split(';')[0]})).status,401);
 assert.equal(security.check(request('/api/library',{cookie:'textbook_session_4173=wrong'})).status,401);
});
test('corrupt or wrongly shaped preferences recover individually',()=>{
 const data=new Map([['bad','{broken'],['array','"not an array"'],['good','{"size":18}']]),storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
 assert.deepEqual(readStoredJson(storage,'bad',{}),{});assert.equal(data.get('bad'),'{}');assert.deepEqual(readStoredJson(storage,'array',[]),[]);
 assert.deepEqual(readStoredJson(storage,'good',{}),{size:18});assert.equal(data.get('good'),'{"size":18}');
});
test('fast snapshots preserve book JSON semantics without prototype setters or shared objects',()=>{
 const original=JSON.parse('{"__proto__":{"polluted":true},"chapters":[{"title":"A","units":["教材原文"],"lessons":[]}]}');
 original.optional=undefined;original.values=[undefined,NaN,-0,new Date('2026-11-29T00:00:00Z')];
 const next=snapshot(original);assert.deepEqual(next,JSON.parse(JSON.stringify(original)));assert.notEqual(next.chapters,original.chapters);assert.equal(Object.getPrototypeOf(next),Object.prototype);assert.equal({}.polluted,undefined);
 assert.deepEqual(changes(next,snapshot(original)),[]);next.chapters[0].title='B';assert.equal(original.chapters[0].title,'A');assert.equal(changes(snapshot(original),next).length,1);
 const cycle={};cycle.self=cycle;assert.throws(()=>snapshot(cycle),/Circular/);
});
test('EPUB bounds reject oversized documents before inflation while normal archives work',()=>{
 const bytes=zipSync({'chapter.xhtml':new TextEncoder().encode('<p>教材正文</p>')});assert.equal(new TextDecoder().decode(unpackEpubArchive(bytes,unzipSync)['chapter.xhtml']),'<p>教材正文</p>');
 const large=zipSync({'chapter.xhtml':new Uint8Array(9*1024*1024)});assert(large.length<20000);assert.throws(()=>unpackEpubArchive(large,unzipSync),/内容过大/);
});
test('legacy short answers and graph tests share statistics, mistakes and mastery evidence',()=>{
 const q={type:'short',prompt:'解释概念',answer:'参考答案',response:'作答',review:{response:'作答',score:4,needsReview:false,at:10}};
 const book={id:'training-test',chapters:[{title:'第一章',units:['原文材料与定义'],lessons:[{title:'概念',start:1,end:1,exercises:{zh:{createdAt:1,questions:[q,{...q,prompt:'第二题',review:{...q.review,score:10,at:20}},{...q,prompt:'第三题',review:{...q.review,score:10,at:21}}]}}}]}]};
 const catalog=assessmentCatalog(book),id=catalog.nodes[0].id;
 book.assessments={one:{id:'one',title:'综合测试',submittedAt:30,settings:{language:'zh'},nodes:catalog.nodes,responses:{q1:'正确答案',q2:'待确认答案'},questions:{q1:{id:'q1',type:'short',prompt:'第四题',primaryNodeId:id,rubric:[{id:'r1',nodeId:id,points:10}]},q2:{id:'q2',type:'short',prompt:'第五题',primaryNodeId:id,rubric:[{id:'r1',nodeId:id,points:10}]}},grades:{q1:{at:30,score:10,criteria:{r1:10},needsReview:false},q2:{at:31,score:0,criteria:{r1:0},needsReview:true}}}};
 const records=trainingRecords(book);assert.equal(records.length,5);assert.equal(records.filter(record=>record.wrong).length,1);
 assert.equal(nodeMastery(book,id,masteryIndex(book,catalog)).state,'stable');q.response='修改后的答案';assert.equal(trainingRecords(book).filter(record=>record.wrong).length,0);
});
test('interactive work runs beside a PDF task without interrupting it or exceeding bounded lanes',async()=>{
 let release,started;const gate=new Promise(resolve=>release=resolve),entered=new Promise(resolve=>started=resolve),order=[];let running=0,peak=0;
 const queue=new TaskQueue({load:async()=>[],save:async()=>{},execute:async job=>{order.push(job.kind);peak=Math.max(peak,++running);if(job.bookId==='active'){started();await gate;}running--;}});
 await queue.enqueue('import',{bookId:'active'});await entered;
 await queue.enqueue('figures',{bookId:'later'});await queue.enqueue('knowledge',{bookId:'later'});await queue.enqueue('exercise-grade',{bookId:'later',questionIndex:0,exerciseSignature:'one'});release();
 for(let i=0;i<100&&(await queue.list()).filter(job=>job.status==='complete').length<4;i++)await new Promise(resolve=>setTimeout(resolve,5));
 assert.equal(order[0],'import');assert(order.indexOf('exercise-grade')<order.indexOf('figures'));assert(peak>=2&&peak<=3);
});
