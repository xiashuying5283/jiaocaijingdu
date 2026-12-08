import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskQueue,boundedResource,serialResource} from '../src/server/task-queue.mjs';
import {createTaskService} from '../src/server/task-service.mjs';
import {snapshot} from '../src/shared/state-patch.js';
import {prepareTextbookFigures,cachedFigurePlacement,FIGURE_VERSION,cropPdfRegion} from '../src/shared/figures.js';
import {packPdfTextEvidence,PDF_TEXT_EVIDENCE_VERSION,readPdfTextEvidence} from '../src/shared/math-content.js';
import {deflateSync} from 'fflate';

const gate=()=>{let resolve;return {promise:new Promise(done=>resolve=done),resolve:()=>resolve()};};
const until=async check=>{for(let n=0;n<250;n++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,4));}throw Error('Timed out');};
function memoryLibrary(book){let current=snapshot(book),tail=Promise.resolve(),records=[];return {
 dataDirectory:'D:/isolated-test',getBook:async()=>snapshot(current),
 updateBook:(_id,change)=>{const op=tail.then(async()=>{const next=snapshot(current);await change(next);current=next;});tail=op.catch(()=>{});return op;},
 readEncrypted:async kind=>{if(kind==='jobs')return Buffer.from(JSON.stringify(records));throw Object.assign(Error('missing'),{code:'ENOENT'});},writeEncrypted:async(kind,_id,bytes)=>{if(kind==='jobs')records=JSON.parse(bytes);},records:()=>snapshot(records),restore:value=>{records=snapshot(value);}
};}
const fixture=()=>({id:'performance-book',name:'隔离测试',chapters:[{title:'第一章',units:['本节定义与方法'],lessons:[{title:'基本概念',start:1,end:1}]}]});
const clear={additionalSourceUnits:[],sourceChecks:[],unresolved:[]};
const pass={verdict:'pass',issues:[]};

test('live progress emits every event while durable snapshots coalesce and cancellation flushes immediately',async()=>{
 let writes=0,persisted=[],events=0;const entered=gate();const queue=new TaskQueue({progressIntervalMs:10000,load:async()=>[],save:async value=>{writes++;persisted=snapshot(value);},execute:async(_job,ctx)=>{
  await ctx.update({stage:'drafting'});for(let i=0;i<200;i++)await ctx.update({preview:'x'.repeat(i),detail:'stream '+i});entered.resolve();await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
 }});queue.subscribe(()=>events++);const job=await queue.enqueue('research',{bookId:'research:one'});await entered.promise;assert(events>=200);assert(writes<10,'cosmetic progress must not rewrite the full durable queue per event');await queue.flush();assert.equal(persisted[0].preview.length,199);await queue.cancel(job.id);assert.equal(persisted[0].status,'cancelled');assert(!('preview'in persisted[0]));
});

test('PDF work and interactive work can coexist, while each lane remains bounded',async()=>{
 const started=[],gates=new Map();const queue=new TaskQueue({load:async()=>[],save:async()=>{},execute:async job=>{started.push(job.bookId);await new Promise(resolve=>gates.set(job.bookId,resolve));}});
 const figure=await queue.enqueue('figures',{bookId:'pdf-one'});await until(()=>started.includes('pdf-one'));const grade=await queue.enqueue('exercise-grade',{bookId:'grade',questionIndex:0,exerciseSignature:'one'}),lecture=await queue.enqueue('explanation',{bookId:'lecture'}),secondPdf=await queue.enqueue('import',{bookId:'pdf-two'});await until(()=>started.includes('grade')&&started.includes('lecture'));assert(!started.includes('pdf-two'));assert.equal(queue.running.size,3);gates.get('pdf-one')();await until(()=>started.includes('pdf-two'));for(const key of ['grade','lecture','pdf-two'])gates.get(key)();await until(async()=>(await queue.list()).every(job=>job.status==='complete'));assert.equal((await queue.list()).length,4);assert(figure&&grade&&lecture&&secondPdf);
});

test('the local AI resource bounds all lanes at two and aborts a queued waiter without starting it',async()=>{
 const resource=boundedResource(2),hold=gate(),controller=new AbortController();let active=0,peak=0,started=0;
 const operation=()=>resource(async()=>{started++;peak=Math.max(peak,++active);await hold.promise;active--;});const first=operation(),second=operation();await until(()=>started===2);
 let unwanted=false;const third=resource(async()=>{unwanted=true;},controller.signal);controller.abort();await assert.rejects(third);assert.equal(unwanted,false);hold.resolve();await Promise.all([first,second]);assert.equal(peak,2);
});

test('cancelling a queued PDF claim completes before the active document and preserves FIFO for other waiters',async()=>{
 const resource=serialResource(),hold=gate(),entered=gate(),controller=new AbortController(),order=[];
 const first=resource(async()=>{order.push('first');entered.resolve();await hold.promise;});await entered.promise;
 const cancelled=resource(()=>assert.fail('cancelled PDF operation must never start'),controller.signal);
 const second=resource(()=>{order.push('second');}),third=resource(()=>{order.push('third');});
 controller.abort(Error('cancel PDF waiter'));await assert.rejects(cancelled,{code:'TASK_CANCELLED'});
 assert.deepEqual(order,['first']);hold.resolve();await Promise.all([first,second,third]);
 assert.deepEqual(order,['first','second','third']);
});

test('publication completes the body job before durable review, and a restarted service resumes only review',async()=>{
 const book=fixture(),library=memoryLibrary(book),entered=gate();let bodies=0,reviews=0;let queue;
 queue=createTaskService(library,{askFactory:(_settings,_key,signal)=>async(prompt,_json,options)=>{
  if(options.contract==='source-plan')return clear;
  if(prompt.startsWith('你是独立教材审校者')){reviews++;assert.equal(options.background,true);assert.equal((await queue.list()).find(job=>job.kind==='explanation').status,'complete');entered.resolve();await new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}
  bodies++;await options.onChunk('## 概念\n\n正文 $x^2$。');return '## 概念\n\n正文 $x^2$。';
 }});
 await queue.enqueue('explanation',{bookId:book.id,chapterIndex:0,lessonIndex:0,language:'zh'});await entered.promise;const review=(await queue.list()).find(job=>job.kind==='review'),records=library.records();assert(review.publicationId);assert.equal((await library.getBook()).chapters[0].lessons[0].explanationReviews.zh.reviewTaskId,review.id);await queue.cancel(review.id);library.restore(records);
 const resumed=createTaskService(library,{askFactory:()=>async(prompt,_json,options)=>{assert(prompt.startsWith('你是独立教材审校者'));assert.equal(options.background,true);reviews++;return pass;}});await until(async()=>(await resumed.list()).find(job=>job.kind==='review').status==='complete');assert.equal(bodies,1);assert.equal(reviews,2);const saved=(await library.getBook()).chapters[0].lessons[0];assert.equal(saved.explanationReviews.zh.status,'complete');assert.equal(saved.texts.zh,'## 概念\n\n正文 $x^2$。');assert(!saved.explanationDrafts.zh);
});

test('a stale durable review never overwrites replacement prose or its new checkpoint',async()=>{
 const book=fixture(),library=memoryLibrary(book),entered=gate(),hold=gate();const queue=createTaskService(library,{askFactory:()=>async(prompt,_json,options)=>{if(options.contract==='source-plan')return clear;if(prompt.startsWith('你是独立教材审校者')){entered.resolve();await hold.promise;return pass;}await options.onChunk('旧正文');return '旧正文';}});
 await queue.enqueue('explanation',{bookId:book.id,chapterIndex:0,lessonIndex:0,language:'zh'});await entered.promise;await library.updateBook(book.id,current=>{const lesson=current.chapters[0].lessons[0];lesson.texts.zh='新版讲解';lesson.explanationReviews.zh={publicationId:'new',status:'reviewing'};lesson.explanationDrafts.zh={publicationId:'new',draft:'新版讲解'};});hold.resolve();await until(async()=>(await queue.list()).find(job=>job.kind==='review').status==='complete');const saved=(await library.getBook()).chapters[0].lessons[0];assert.equal(saved.texts.zh,'新版讲解');assert.equal(saved.explanationDrafts.zh.publicationId,'new');assert.equal(saved.explanationReviews.zh.status,'reviewing');
});

test('same-page figures share one pixel render and release the PDF resource while waiting for AI',async()=>{
 let refinements=0,reads=0,destroyed=false,pdfActive=false;const renders=[];
 const page={getViewport:({scale})=>({width:1000*scale,height:1500*scale}),render:options=>{renders.push(Math.round(options.viewport.height));return {promise:Promise.resolve()};},cleanup:()=>{}};
 const makeCanvas=()=>{const canvas={width:0,height:0,toDataURL:()=> 'data:image/png;base64,AA==',getContext:()=>({getImageData:()=>{refinements++;return {width:canvas.width,height:canvas.height,data:new Uint8ClampedArray(canvas.width*canvas.height*4).fill(255)};}})};return canvas;};
 const figures=await prepareTextbookFigures({target:{id:'figures'},pages:[1],readSource:async()=>{reads++;return new Blob(['fixture']);},save:async()=>{assert.equal(pdfActive,false);},runPdf:async operation=>{assert.equal(pdfActive,false);pdfActive=true;try{return await operation();}finally{pdfActive=false;}},runtime:{makeCanvas,pdfjs:{GlobalWorkerOptions:{},getDocument:()=>({promise:Promise.resolve({numPages:1,getPage:async()=>page}),destroy:async()=>{destroyed=true;}})}},ask:async()=>{assert.equal(pdfActive,false);return {figures:[{page:1,box:[100,100,400,300],caption:'A',description:'A'},{page:1,box:[500,500,800,700],caption:'B',description:'B'}]};}});
 assert.equal(figures.length,2);assert.equal(refinements,1);assert.equal(renders.filter(height=>height===1400).length,1);assert.equal(reads,1);assert.equal(destroyed,true);
});

test('an unchanged figure layout is reused without any AI or source-file read',async()=>{
 const figure={id:'p1-f1',page:1,dataUrl:'data:image/png;base64,AA=='},book=fixture(),lesson=book.chapters[0].lessons[0];book.chapters[0].units=['〔PDF 第 1 页〕原文'];Object.assign(lesson,{texts:{zh:'## 概念\n\n正文。'},figureIds:[figure.id],figureLayouts:{zh:{text:'## 概念\n\n正文。',placements:[{id:figure.id,after:2}]}}});book.figureAssets={[figure.id]:figure};book.figureCatalog={1:{version:FIGURE_VERSION,ids:[figure.id]}};
 const library=memoryLibrary(book);let calls=0;const read=library.readEncrypted;library.readEncrypted=async(kind,...args)=>{assert.notEqual(kind,'source');return read(kind,...args);};const queue=createTaskService(library,{pdfRuntimeFactory:async()=>({}),askFactory:()=>async()=>{calls++;throw Error('unexpected AI');}});const job=await queue.enqueue('figures',{bookId:book.id,chapterIndex:0,lessonIndex:0,language:'zh'});await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='complete');assert.equal(calls,0);assert.equal((await library.getBook()).chapters[0].lessons[0].texts.zh,lesson.texts.zh);assert.equal(cachedFigurePlacement(lesson.figureLayouts.zh,'changed',[figure],lesson.figureIds),null);
});

test('import passes a temporary source path to the isolated importer without reading a full PDF buffer',async()=>{
 const book={id:'import-path',name:'PDF',chapters:[]},library=memoryLibrary(book);let entered=false;
 library.withSourceFile=async(id,operation,{signal})=>{assert.equal(id,book.id);assert(signal);return operation('D:/isolated-test/source.pdf');};
 const queue=createTaskService(library,{askFactory:()=>async()=>{throw Error('unexpected AI');},importPdfFactory:async(target,options)=>{entered=true;assert.equal(options.sourcePath,'D:/isolated-test/source.pdf');assert(!('bytes'in options));target.chapters=[{title:'章节',units:['原文'],lessons:[]}];target.structureVersion=2;await options.save();}});const job=await queue.enqueue('import',{bookId:book.id,analyze:true});await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='complete');assert.equal(entered,true);assert.equal((await library.getBook()).importContentReady,true);
});

test('an interrupted resource lease reaches source decryption and the isolated import child',async()=>{
 const book={id:'import-resource-signal',chapters:[]},library=memoryLibrary(book),controller=new AbortController(),entered=gate();let stopped=false;
 library.withSourceFile=async(_id,operation,{signal})=>{assert.equal(signal,controller.signal);return operation('D:/isolated-test/source.pdf');};
 const queue=createTaskService(library,{pdfResource:operation=>operation(controller.signal),askFactory:()=>async()=>assert.fail('unexpected AI'),importPdfFactory:async(_book,{signal})=>{assert.equal(signal,controller.signal);entered.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));stopped=true;signal.throwIfAborted();}});
 const job=await queue.enqueue('import',{bookId:book.id});await entered.promise;controller.abort(Error('resource lease disconnected'));
 await until(async()=>(await queue.list()).find(item=>item.id===job.id).status==='error');assert.equal(stopped,true);assert(!(await library.getBook()).importContentReady);
});

test('losing a PDF resource lease destroys a pending figure loader before any AI request',async()=>{
 const controller=new AbortController();let rejectLoad,destroyed=0,loading=false;
 const operation=prepareTextbookFigures({target:{id:'figure-abort'},pages:[1],readSource:async()=>new Blob(['fixture']),save:async()=>{},runPdf:operation=>operation(controller.signal),runtime:{pdfjs:{GlobalWorkerOptions:{},getDocument:()=>{loading=true;return {promise:new Promise((_resolve,reject)=>rejectLoad=reject),destroy:async()=>{destroyed++;rejectLoad(Error('figure loader cancelled'));}};}}},ask:()=>assert.fail('AI must not run after the PDF lease is lost')});
 await until(()=>loading);controller.abort(Error('resource lease disconnected'));await assert.rejects(operation,/cancelled|disconnected/);assert.equal(destroyed,1);
});

test('native text evidence cancels a pending PDF loader when its resource lease is lost',async()=>{
 const controller=new AbortController();let rejectLoad,destroyed=0,loading=false;
 const operation=readPdfTextEvidence({id:'text-abort'},[1],async()=>new Blob(['fixture']),{signal:controller.signal,codec:{deflateSync},pdfjs:{GlobalWorkerOptions:{},getDocument:()=>{loading=true;return {promise:new Promise((_resolve,reject)=>rejectLoad=reject),destroy:async()=>{destroyed++;rejectLoad(Error('native loader cancelled'));}};}}});
 await until(()=>loading);controller.abort(Error('resource lease disconnected'));await assert.rejects(operation,/cancelled|disconnected/);assert.equal(destroyed,1);
});

test('cached native PDF evidence does not wait behind an unrelated long-running PDF import',async()=>{
 const book=fixture();book.chapters[0].units=['〔PDF 第 1 页〕本节原文'];book.pdfTextCache={version:PDF_TEXT_EVIDENCE_VERSION,signature:'cached-pdf',pages:{1:packPdfTextEvidence({version:PDF_TEXT_EVIDENCE_VERSION,page:1,mode:'native',runs:[],fonts:{},fontVariants:[]},deflateSync)}};const library=memoryLibrary(book);let calls=0;
 const queue=createTaskService(library,{pdfResource:async()=>{throw Error('cached evidence must not acquire the PDF resource');},pdfRuntimeFactory:async()=>{throw Error('cached evidence needs no PDF parser');},askFactory:()=>async(prompt,_json,options)=>{calls++;if(options.contract==='source-plan')return clear;if(prompt.startsWith('你是独立教材审校者'))return pass;await options.onChunk('正文。');return '正文。';}});await queue.enqueue('explanation',{bookId:book.id,chapterIndex:0,lessonIndex:0,language:'zh'});await until(async()=>(await queue.list()).some(job=>job.kind==='review'&&job.status==='complete'));assert.equal(calls,3);
});

test('cancelling an active page render invokes the PDF renderer cancellation and frees its canvas',async()=>{
 const controller=new AbortController();let reject,cancelled=false;const canvas={width:0,height:0,getContext:()=>({}),toDataURL:()=>{throw Error('aborted crop must not be exported');}},page={getViewport:({scale})=>({width:1000*scale,height:1500*scale}),render:()=>({promise:new Promise((_resolve,fail)=>reject=fail),cancel:()=>{cancelled=true;reject(Error('render cancelled'));}})};
 const operation=cropPdfRegion(page,[100,100,400,300],()=>canvas,{signal:controller.signal});controller.abort();await assert.rejects(operation,/cancelled/);assert.equal(cancelled,true);assert.equal(canvas.width,0);assert.equal(canvas.height,0);
});

test('a revised publication receives a fresh layout after an older figure job finishes',async()=>{
 const figure={id:'p1-f1',page:1,dataUrl:'data:image/png;base64,AA=='},book=fixture(),lesson=book.chapters[0].lessons[0];book.chapters[0].units=['〔PDF 第 1 页〕原文'];Object.assign(lesson,{texts:{zh:'## 概念\n\n旧正文。'},figureIds:[figure.id],explanationReviews:{zh:{publicationId:'same-publication',status:'reviewing'}}});book.figureAssets={[figure.id]:figure};book.figureCatalog={1:{version:FIGURE_VERSION,ids:[figure.id]}};
 const library=memoryLibrary(book),hold=gate(),entered=gate();let placements=0;const queue=createTaskService(library,{pdfRuntimeFactory:async()=>({}),askFactory:()=>async(_prompt,_json,options)=>{assert.equal(options.contract,'figure-placement');placements++;if(placements===1){entered.resolve();await hold.promise;}return {placements:[{id:figure.id,after:2}]};}});
 const input={bookId:book.id,chapterIndex:0,lessonIndex:0,language:'zh',publicationId:'same-publication'};await queue.enqueue('figures',{...input,textSignature:'old-text'});await entered.promise;await library.updateBook(book.id,value=>{value.chapters[0].lessons[0].texts.zh='## 概念\n\n修订后的正文。';});await queue.enqueue('figures',{...input,textSignature:'revised-text'});hold.resolve();await until(async()=>(await queue.list()).every(job=>job.status==='complete'));const saved=(await library.getBook()).chapters[0].lessons[0];assert.equal(saved.figureLayouts.zh.text,'## 概念\n\n修订后的正文。');assert.equal(placements,2);assert.equal((await queue.list()).length,2);
});
