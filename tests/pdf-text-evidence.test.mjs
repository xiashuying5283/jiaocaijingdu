import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync,inflateSync} from 'fflate';
import {nativePdfTextEvidence,pdfPageNeedsOcr,readPdfTextEvidence,pdfTextEvidencePrompt,packPdfTextEvidence,unpackPdfTextEvidence} from '../src/shared/math-content.js';
const codec={deflateSync,inflateSync};

const item=(str,fontName,x,y,height=12)=>({str,fontName,transform:[height,0,0,height,x,y],width:8,height});
const content={items:[item('X','calligraphic',10,40),item('3','math',18,46,7),item('=','math',28,40),item('X','italic',40,40),item('i','math',48,35,7)],
 styles:{calligraphic:{fontFamily:'serif'},italic:{fontFamily:'serif'},math:{fontFamily:'serif'}}};

test('native PDF evidence keeps different glyph fonts and raised/lowered positions without inventing LaTeX',()=>{
 const value=nativePdfTextEvidence(content,29);
 assert.equal(value.mode,'native');assert.equal(value.importMode,'unknown');
 assert.equal(value.runs[0][0],'X');assert.equal(value.runs[3][0],'X');assert.notEqual(value.runs[0][1],value.runs[3][1]);
 assert.equal(value.runs[1][3],46);assert.equal(value.runs[4][3],35);assert.equal(value.runs[1][5],7);
 assert.equal(value.fontVariants.find(v=>v.symbol==='X').examples.length,2);
 const prompt=pdfTextEvidencePrompt({pages:[value]});
 assert.match(prompt,/程序直接读取，不是OCR/);assert.match(prompt,/字体编号不代表LaTeX字体名称/);assert.match(prompt,/不得据此声称原书同名/);
});

test('short native pages and truly blank pages do not need OCR, image-based pages still do',()=>{
 const OPS={paintImageXObject:1,constructPath:2,showText:3};
 assert.equal(pdfPageNeedsOcr('封面书名',{fnArray:[3]},OPS),'native');
 assert.equal(pdfPageNeedsOcr('',{fnArray:[]},OPS),'blank');
 assert.equal(pdfPageNeedsOcr('18',{fnArray:[1,3]},OPS),'ocr');
 assert.equal(pdfPageNeedsOcr('',{fnArray:[2]},OPS),'ocr');
 assert.equal(pdfPageNeedsOcr('正常完整的教材文字。'.repeat(10),{fnArray:[1,3]},OPS),'native');
});

test('saved PDFs are read locally with fingerprinted resumable evidence and no OCR',async()=>{
 let source=new Blob(['original PDF']),opened=0,closed=0,cleaned=0;
 const pdfjs={GlobalWorkerOptions:{},getDocument:()=>{opened++;return {promise:Promise.resolve({numPages:30,getPage:async()=>({getTextContent:async()=>content,cleanup:()=>{cleaned++;}})}),destroy:async()=>{closed++;}};}};
 const target={id:'book',pdfTextOrigins:{29:{mode:'native'}}};const readSource=async id=>{assert.equal(id,'book');return source;};
 const first=await readPdfTextEvidence(target,[29],readSource,{pdfjs,codec});
 assert.equal(first.pages[0].importMode,'native');assert.equal(opened,1);assert.equal(closed,1);assert.equal(cleaned,1);
 const resumed=await readPdfTextEvidence(target,[29],async()=>{throw Error('The saved layout must not reopen the PDF');},{pdfjs,codec,cached:first});assert.deepEqual(resumed,first);assert.equal(opened,1);
 source=new Blob(['replacement PDF']);delete target.pdfTextCache;
 const changed=await readPdfTextEvidence(target,[29],readSource,{pdfjs,codec,cached:first});
 assert.notEqual(changed.signature,first.signature);assert.equal(opened,2);
 await assert.rejects(readPdfTextEvidence(target,[31],readSource,{pdfjs,codec}),/超出/);assert.equal(opened,closed);
 await assert.rejects(readPdfTextEvidence(target,[0],readSource,{pdfjs,codec}),/页码有误/);
 assert.deepEqual((await readPdfTextEvidence({id:'missing'},[29],async()=>null,{pdfjs,codec})).pages,[]);
});

test('new imports keep compressed page evidence that can be used without any PDF read or reparse',async()=>{
 const original=nativePdfTextEvidence(content,29,'native');
 const packed=packPdfTextEvidence(original,deflateSync);assert.deepEqual(unpackPdfTextEvidence(packed,inflateSync),original);
 const target={id:'new-book',pdfTextCache:{version:'1.0.0',signature:'import-hash',pageCount:30,pages:{29:packed}}};
 const result=await readPdfTextEvidence(target,[29],async()=>{throw Error('New imports must not backfill page evidence');},{codec,pdfjs:{getDocument:()=>{throw Error('Unexpected PDF parsing');}}});
 assert.equal(result.signature,'import-hash');assert.deepEqual(result.pages,[original]);
});

test('large page evidence explicitly reports omitted layout runs',()=>{
 const value=nativePdfTextEvidence({items:Array.from({length:5000},(_,i)=>item('变量'+i,'math',i,40))},1);
 const prompt=pdfTextEvidencePrompt({pages:[value]});const pages=JSON.parse(prompt.slice(prompt.indexOf('\n[{')+1));
 assert(pages[0].omittedRuns>0);assert(pages[0].runs.length<5000);
});
