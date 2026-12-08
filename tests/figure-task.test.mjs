import test from 'node:test';
import assert from 'node:assert/strict';
import {createTaskService} from '../src/server/task-service.mjs';
import {snapshot} from '../src/shared/state-patch.js';

for(const fail of [false,true])test(fail?'a failed figure task cannot reopen or fail completed lecture review':'lecture completion is independent of held figure recognition and progress is separated',async()=>{
 let stored={id:'separate-figure-test',name:'教材',chapters:[{title:'第一章',units:['〔PDF 第 1 页〕本节说明几何图形。'],lessons:[{title:'图形概念',start:1,end:1}]}]},jobs=[],release,entered=false,writes=Promise.resolve();
 const gate=new Promise(resolve=>release=resolve),clear={additionalSourceUnits:[],sourceChecks:[],unresolved:[],sourceRestatements:[],sourceAnchors:[]};
 const library={getBook:async()=>snapshot(stored),updateBook:(_id,update)=>{const operation=writes.then(async()=>{const next=snapshot(stored);await update(next);stored=next;});writes=operation.catch(()=>{});return operation;},readEncrypted:async kind=>{if(kind==='source')return Buffer.from('fixture-pdf');return Buffer.from(JSON.stringify(jobs));},writeEncrypted:async(_kind,_id,bytes)=>{jobs=JSON.parse(bytes);}};
 const page={getViewport:()=>({width:20,height:20}),getTextContent:async()=>({items:[],styles:{}}),render:()=>({promise:Promise.resolve()}),cleanup:()=>{}};
 const runtime={pdfjs:{GlobalWorkerOptions:{},getDocument:()=>({promise:Promise.resolve({numPages:1,getPage:async()=>page}),destroy:async()=>{}})},makeCanvas:()=>({width:20,height:20,getContext:()=>({getImageData:()=>({width:20,height:20,data:new Uint8Array(1600).fill(255)})}),toDataURL:()=> 'data:image/png;base64,AAAA'})};
 const calls=[],queue=createTaskService(library,{pdfRuntimeFactory:async()=>runtime,askFactory:()=>async(prompt,json,options={})=>{
  if(options.contract==='figure-regions'){entered=true;calls.push(options);await gate;if(fail)throw Error('识图请求超时');return {figures:[]};}
  if(prompt.startsWith('先核对教材证据'))return clear;
  if(prompt.startsWith('你是独立教材审校者'))return {verdict:'pass',issues:[]};
  const text='## 概念\n\n说明图形的含义。\n\n[[REQUEST_FIGURE:1]]';options.onChunk?.(text);return text;
 }});
 const until=async check=>{for(let n=0;n<200;n++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,5));}throw Error('Timed out '+JSON.stringify(queue.jobs.map(({kind,status,detail})=>({kind,status,detail}))));};
 try{
  const main=await queue.enqueue('explanation',{bookId:stored.id,chapterIndex:0,lessonIndex:0,language:'zh',settings:{}});
  await until(()=>entered);await until(() => queue.jobs.find(job=>job.id===main.id).status==='complete');
  await until(()=>queue.jobs.some(job=>job.kind==='review'&&job.status==='complete'));
  let lesson=stored.chapters[0].lessons[0];assert.equal(lesson.explanationReviews.zh.status,'complete');assert.equal(lesson.explanationProgresses.zh.status,'complete');const figureTask=queue.jobs.find(job=>job.kind==='figures');assert.equal(figureTask.progress.status,'running');assert.match(figureTask.progress.detail,/正在识别插图位置/);
  assert.deepEqual(calls.map(({contract,reasoning,maxTokens,timeoutMs})=>({contract,reasoning,maxTokens,timeoutMs})),[{contract:'figure-regions',reasoning:false,maxTokens:2500,timeoutMs:45000}]);release();
  await until(()=>queue.running.size===0&&queue.jobs.every(job=>!['queued','running'].includes(job.status)));
  assert.equal(queue.jobs.find(job=>job.kind==='explanation').status,'complete');assert.equal(queue.jobs.find(job=>job.kind==='figures').status,fail?'error':'complete');lesson=stored.chapters[0].lessons[0];assert.equal(lesson.explanationProgresses.zh.status,'complete');assert.equal(lesson.explanationReviews.zh.status,'complete');assert.match(lesson.texts.zh,/说明图形的含义/);if(fail)assert.match(lesson.figureError,/超时/);else assert.equal(lesson.figureProgresses.zh.status,'complete');
 }finally{release();await until(()=>queue.running.size===0);}
});
