import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
import {createWorker} from 'tesseract.js';
import {createLocalOcr as localOcr,resolveOcrLanguage,pdfPageNeedsOcr,nativePdfTextEvidence,packPdfTextEvidence,PDF_TEXT_EVIDENCE_VERSION,ocrPageScale,bookFrontPage,BOOK_THUMBNAIL_VERSION,BOOK_FRONT_PAGE_LIMIT} from '../shared/math-content.js';
import {nativePdfBookmarks,chaptersFromNativeGroups,NATIVE_OUTLINE_VERSION} from '../shared/knowledge.js';
import {RULESET_VERSION} from '../shared/rules/textbook-rules.js';
import {projectPath} from './project-paths.mjs';
let loaded;
const pdfAssetPath=relative=>projectPath(relative).replaceAll('\\','/').replace(/\/$/,'')+'/';
export function pdfRuntime(){return loaded||=Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'),import('@napi-rs/canvas')]).then(([pdfjs,canvas])=>({makeCanvas:()=>canvas.createCanvas(1,1),pdfjs:{OPS:pdfjs.OPS,GlobalWorkerOptions:{},getDocument:options=>pdfjs.getDocument({...options,cMapUrl:pdfAssetPath('node_modules/pdfjs-dist/cmaps'),cMapPacked:true,standardFontDataUrl:pdfAssetPath('node_modules/pdfjs-dist/standard_fonts')})}}));}

export async function importPdf(target,bytes,{save,report,onPageProgress,signal,dataDirectory}){
 const runtime=await pdfRuntime(),savedPages=(target.importDraft||={pages:{}}).pages;let lastSave=Date.now();
 const cachePath=join(dataDirectory,'ocr-cache');await mkdir(cachePath,{recursive:true});
 const createLocalOcr=options=>localOcr({...options,createWorker:async(language,oem,config)=>{const worker=await createWorker(language,oem,{cachePath,logger:config.logger});return {recognize:(canvas,...args)=>worker.recognize(canvas.toBuffer('image/png'),...args),terminate:()=>worker.terminate()};}});
 // PDF.js accepts a Uint8Array view. Copying the complete source with slice()
 // briefly doubled the memory needed for a large scanned book.
 const file={name:target.sourceFilename||target.name||'教材.pdf',arrayBuffer:async()=>new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength)};target.pdfTextOrigins||={};target.pdfTextCache||={};const thumbnail=target.importDraft.thumbnail||={};
function splitText(text) {
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 1600, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf('\n', end);
      if (boundary > start + 800) end = boundary + 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

function textGroups(text) {
  const out = [];
  let title = '开篇';
  let lines = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^\s{0,3}#{1,2}\s+(.+?)\s*#*$/)?.[1] ||
      line.match(/^\s*(第\s*[一二三四五六七八九十百零〇\d０-９]+\s*[章节篇部课課][^\n]{0,85}|(?:Chapter|Lesson)\s+\d+[^\n]{0,85})\s*$/i)?.[1];
    if (heading) {
      if (lines.join('').trim()) out.push({ title, units: splitText(lines.join('\n')) });
      title = heading;
      lines = [];
    }
    lines.push(line);
  }
  if (lines.join('').trim()) out.push({ title, units: splitText(lines.join('\n')), infer: !out.length && title === '开篇' });
  return out;
}

async function considerPdfThumbnail(page,pageNumber,text,content,coverTitles,outlineEntries,thumbnail) {
  if(!thumbnail||pageNumber>BOOK_FRONT_PAGE_LIMIT)return;
  const viewport=page.getViewport({scale:1});
  const details={page:pageNumber,text,items:content.items,titles:coverTitles,labels:outlineEntries.filter(entry=>entry.page===pageNumber).map(entry=>entry.title),width:viewport.width,height:viewport.height};
  // Always inspect the physical first page before trusting its cached OCR.
  if(pageNumber!==1&&!bookFrontPage(details))return;
  const scale=Math.min(1,420/viewport.width,560/viewport.height),rendered=page.getViewport({scale});
  const canvas=runtime.makeCanvas();canvas.width=Math.max(1,Math.ceil(rendered.width));canvas.height=Math.max(1,Math.ceil(rendered.height));
  try{
    const context=canvas.getContext('2d',{willReadFrequently:true});await page.render({canvasContext:context,viewport:rendered}).promise;
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;let ink=0,color=0,total=0;
    for(let i=0;i<pixels.length;i+=16){const red=pixels[i],green=pixels[i+1],blue=pixels[i+2],low=Math.min(red,green,blue),high=Math.max(red,green,blue);total++;if(low<235)ink++;if(high-low>35&&low<220)color++;}
    const result=bookFrontPage({...details,visual:{ink:ink/total,color:color/total}});
    if(result&&(!thumbnail.result||result.kind==='cover'&&thumbnail.result.kind!=='cover'||result.kind===thumbnail.result.kind&&result.score>thumbnail.score)){
      thumbnail.score=result.score;thumbnail.result={version:BOOK_THUMBNAIL_VERSION,kind:result.kind,page:pageNumber,dataUrl:canvas.toDataURL('image/jpeg',.84),width:canvas.width,height:canvas.height};
    }
  }catch{/* A missing thumbnail must never fail an otherwise readable book. */}finally{canvas.width=canvas.height=0;}
}
const thumbnailJobs=new WeakSet();
let shelfThumbnailTimer,shelfThumbnailJob;
const failedShelfThumbnails=new Set();
async function pdfGroups(file, { onTextPage = () => {}, onPageProgress = () => {}, onStatus = report, textCache,thumbnail } = {}) {
  const language=resolveOcrLanguage({filename:file.name,title:target.name,language:target.ocrLanguage});
  target.ocrLanguage=language;
  const japaneseBook = language.includes('jpn');
  let recognizedPages = 0;
  let recognizedKana = 0;
  const pdfjs = runtime.pdfjs;
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const data=await file.arrayBuffer();let deflateSync;
  if(textCache){
    const hash=await crypto.subtle.digest('SHA-256',data);
    Object.assign(textCache,{version:PDF_TEXT_EVIDENCE_VERSION,signature:Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join(''),pages:textCache.pages||{}});
    ({deflateSync}=await import('fflate'));
  }
  const rememberPage=(number,mode,text,content)=>{
    onTextPage({page:number,mode,characters:text.replace(/\s/g,'').length,...(mode==='ocr'&&{language})});
    if(textCache)textCache.pages[number]=packPdfTextEvidence(nativePdfTextEvidence(content,number,mode),deflateSync);
  };
  const loading = pdfjs.getDocument({
    data, useWasm: false,
    cMapUrl: '/cmaps/', cMapPacked: true, standardFontDataUrl: '/standard_fonts/',
  });
  let ocrWorker,ocrProgressLabel='';
  const abort=()=>{void ocrWorker?.close().catch(()=>{});void loading.destroy().catch(()=>{});};
  signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  try {
    const pdf = await loading.promise;
    const metadata=thumbnail&&pdf.getMetadata?await pdf.getMetadata().catch(()=>null):null;
    const coverTitles=thumbnail?[file.name.replace(/\.[^.]+$/,''),metadata?.info?.Title].filter(Boolean):[];
    const keepThumbnail=(page,number,text,content)=>considerPdfThumbnail(page,number,text,content,coverTitles,outlineEntries,thumbnail);
    if(textCache)textCache.pageCount=pdf.numPages;
    onPageProgress({completed:Object.keys(savedPages).length,total:pdf.numPages});
    const outlineEntries=[];let unreliableOutline=false;
    async function walkOutline(items,path=[]){
      for(const entry of items){
        const title=entry.title?.trim();const next=title?[...path,title]:path;
        if(entry.dest){
          try{
            const destination=typeof entry.dest==='string'?await pdf.getDestination(entry.dest):entry.dest;
            if(!destination?.[0]&&destination?.[0]!==0)throw Error('Missing destination');
            const page=(Number.isInteger(destination[0])?destination[0]:await pdf.getPageIndex(destination[0]))+1;
            if(title)outlineEntries.push({title,page,path:next});
          }catch{unreliableOutline=true;}
        }else if(title&&/^(?:第\s*.+?[章课課]|(?:chapter|lesson)\s)/i.test(title))unreliableOutline=true;
        await walkOutline(entry.items||[],next);
      }
    }
    await walkOutline(await pdf.getOutline()||[]);
    if(textCache)textCache.outline=outlineEntries;
    const bookmarks=unreliableOutline?new Map():nativePdfBookmarks(outlineEntries,pdf.numPages);
    const groups = [];
    let units = [];
    let title = '开篇';
    let native;
    const flush=()=>{if(units.length)groups.push({title,units,infer:!bookmarks.size,
      ...(native&&{nativePath:native.path,nativeUncertain:!!native.uncertain})});units=[];};
    const pages = Array.from({ length: pdf.numPages }, (_, index) => index + 1);
    for (const [index, pageNumber] of pages.entries()) {
      if (bookmarks.has(pageNumber)) {
        flush();native=bookmarks.get(pageNumber);title=native.title;
      }
      if(signal.aborted)throw Object.assign(Error('任务已停止。'),{code:'TASK_CANCELLED'});
      if(savedPages[pageNumber]!==undefined){const text=savedPages[pageNumber];if(text)units.push(...splitText(text).map(text=>'〔PDF 第 '+pageNumber+' 页〕\n'+text));onPageProgress({completed:index+1,total:pages.length,page:pageNumber});continue;}
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
      let operators;
      if (text.replace(/\s/g,'').length < 40 && page.getOperatorList && pdfjs.OPS) operators = await page.getOperatorList();
      let mode = pdfPageNeedsOcr(text, operators, pdfjs.OPS);
      if (mode === 'blank') { rememberPage(pageNumber,mode,text,content);savedPages[pageNumber]='';onPageProgress({completed:index+1,total:pages.length,page:pageNumber});page.cleanup();continue; }
      if (mode === 'ocr') {
        ocrProgressLabel='正在识别第 '+pageNumber+' / '+pdf.numPages+' 页';
        onStatus(ocrProgressLabel);
        ocrWorker||=createLocalOcr({language,onProgress:progress=>onStatus(ocrProgressLabel+' · 本页 '+progress+'%')});
        const viewport = page.getViewport({ scale: 1 });
        const scale = ocrPageScale(viewport);
        const canvas = runtime.makeCanvas();
        const rendered = page.getViewport({ scale });
        canvas.width = Math.ceil(rendered.width);
        canvas.height = Math.ceil(rendered.height);
        try {
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: rendered }).promise;
          const recognized = await ocrWorker.recognize(canvas);
          text = recognized || text;
          mode = recognized ? 'ocr' : text ? 'native' : 'empty';
          recognizedPages++;
          recognizedKana += (text.match(/[ぁ-ゖァ-ヺ]/g) || []).length;
          if (japaneseBook && recognizedPages >= 15 && recognizedKana < 20) {
            throw new Error('日语 OCR 质量不足：连续多页未识别出足够假名，已停止生成。请检查扫描清晰度，避免从乱码生成知识点。');
          }
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
      await keepThumbnail(page,pageNumber,text,content);
      rememberPage(pageNumber,mode,text,content);
      savedPages[pageNumber]=text;
      if(Date.now()-lastSave>1500||index===pages.length-1){await save(target);lastSave=Date.now();}
      onPageProgress({completed:index+1,total:pages.length,page:pageNumber});
      if (text) units.push(...splitText(text).map(text => '〔PDF 第 ' + pageNumber + ' 页〕\n' + text));
      page.cleanup();
      if (pageNumber % 10 === 0) onStatus('正在读取 PDF · ' + pageNumber + ' / ' + pdf.numPages + ' 页');
    }
    flush();
    if (!groups.length) throw new Error('文字提取与 OCR 均未识别出正文，请检查扫描清晰度和 OCR 语言设置。');
    return groups;
  } finally {
    signal.removeEventListener('abort',abort);
    if (ocrWorker) await ocrWorker.close();
    await loading.destroy();
  }
}


 const groups=await pdfGroups(file,{textCache:target.pdfTextCache,thumbnail,onTextPage:record=>{target.pdfTextOrigins[record.page]=record;},onPageProgress,onStatus:report});
 signal.throwIfAborted();
 const native=chaptersFromNativeGroups(groups,target.pdfTextCache.outline);target.chapters=native||groups.flatMap(group=>{const result=[];for(let offset=0;offset<group.units.length;offset+=12)result.push({title:group.title+(group.units.length>12&&!group.infer?'（'+(result.length+1)+'）':''),units:group.units.slice(offset,offset+12),infer:!!group.infer,lessons:[]});return result;});
 if(thumbnail.result)target.cover=thumbnail.result;target.coverCheckedVersion=BOOK_THUMBNAIL_VERSION;
 if(native){target.nativeStructure=true;target.sourceUnits=native.flatMap(chapter=>chapter.units);if(native.every(chapter=>chapter.nativeOutlineVersion===NATIVE_OUTLINE_VERSION))target.nativeOutlineVersion=NATIVE_OUTLINE_VERSION;if(!native.some(chapter=>chapter.needsStructure)){target.structureVersion=2;target.chapterRulesVersion=RULESET_VERSION;}}
 delete target.importDraft;await save(target);
}
