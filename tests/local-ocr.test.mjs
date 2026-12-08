import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalOcr,resolveOcrLanguage,ocrPageScale,OCR_WORKER_PAGE_LIMIT} from '../src/shared/math-content.js';

test('OCR language survives saved PDF Blobs and legacy books without filename or language metadata',()=>{
 assert.equal(resolveOcrLanguage({filename:undefined,title:'新版标准日本语 上册'}),'jpn+chi_sim+eng');
 assert.equal(resolveOcrLanguage({filename:'教材.pdf',title:'日语会话',language:'chi_sim+eng'}),'jpn+chi_sim+eng');
 assert.equal(resolveOcrLanguage({filename:'Japanese grammar.pdf',language:'eng'}),'jpn+chi_sim+eng');
 assert.equal(resolveOcrLanguage({filename:'book.pdf',language:'jpn+eng'}),'jpn+eng');
 assert.equal(resolveOcrLanguage({filename:'Calculus.pdf',language:'eng'}),'eng');
 assert.equal(resolveOcrLanguage({title:'國語',language:'chi_tra+eng'}),'chi_tra+eng');
 assert.equal(resolveOcrLanguage(), 'chi_sim+eng');
});

test('scan canvas fits both the long side and pixel budget, including wide or oversized pages',()=>{
 for(const viewport of [{width:595,height:842},{width:10000,height:10000},{width:30000,height:100},{width:100,height:30000},{width:20,height:30}]){
  const scale=ocrPageScale(viewport);
  assert(scale>0&&scale<=2.5);assert(Math.max(viewport.width,viewport.height)*scale<=2400.00001);
  assert(viewport.width*viewport.height*scale*scale<=4_000_001);
  assert(Math.ceil(viewport.width*scale)*Math.ceil(viewport.height*scale)<=4_000_000);
 }
 for(const viewport of [{width:0,height:1},{width:1,height:Infinity},{width:NaN,height:2}])assert.throws(()=>ocrPageScale(viewport));
});

test('one ordinary OCR worker is reused then terminated after a bounded number of pages',async()=>{
 let created=0,live=0,peak=0,terminated=0;const progress=[];
 const ocr=createLocalOcr({language:'eng',onProgress:value=>progress.push(value),createWorker:async(language,engine,options)=>{
  assert.equal(language,'eng');assert.equal(engine,1);created++;peak=Math.max(peak,++live);
  return {recognize:async(image,recognition,output)=>{assert.deepEqual(output,{text:true});options.logger({status:'recognizing text',progress:.5});return {data:{text:' text '+image+' '}};},terminate:async()=>{terminated++;live--;}};
 }});
 for(let page=0;page<OCR_WORKER_PAGE_LIMIT+1;page++)assert.equal(await ocr.recognize(page),'text '+page);
 assert.equal(created,2);assert.equal(terminated,1);assert.equal(peak,1);
 await ocr.close();await ocr.close();assert.equal(live,0);assert.equal(terminated,2);assert.equal(progress.length,OCR_WORKER_PAGE_LIMIT+1);
 await assert.rejects(ocr.recognize(0),/已结束/);
});

test('OCR failure releases the worker and concurrent page recognition cannot start another worker',async()=>{
 let release;const held=new Promise(resolve=>{release=resolve;});let created=0,terminated=0;
 const ocr=createLocalOcr({language:'eng',createWorker:async()=>{created++;return {recognize:async()=>{await held;throw new Error('bad page');},terminate:async()=>{terminated++;}};}});
 const first=ocr.recognize(1);await assert.rejects(ocr.recognize(2),/另一页/);release();
 await assert.rejects(first,/bad page/);assert.equal(created,1);assert.equal(terminated,1);await ocr.close();assert.equal(terminated,1);
});
