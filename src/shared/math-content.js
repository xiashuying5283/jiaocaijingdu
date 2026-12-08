export const MATH_DELIMITERS = [
  { left: '$$', right: '$$', display: true },
  { left: '\\[', right: '\\]', display: true },
  { left: '\\(', right: '\\)', display: false },
  { left: '$', right: '$', display: false },
];

export const BOOK_THUMBNAIL_VERSION='1.2.0';
export const BOOK_FRONT_PAGE_LIMIT=8;
const thumbnailText=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
// Conservative front-matter selection: chapter pages, copyright and contents
// must not become covers just because they are the first non-empty page.
export function bookFrontPage({page,text='',titles=[],items=[],labels=[],visual,width,height:pageHeight}) {
  if(page<1||page>BOOK_FRONT_PAGE_LIMIT||visual?.ink<.003)return null;
  const nativeItems=items.filter(item=>item.str?.trim());
  // Art is stronger evidence than noisy cached OCR on a scanned first page.
  if(page===1&&!nativeItems.length&&visual?.ink>.015&&visual.color>.15)return {kind:'cover',score:96};
  const compact=thumbnailText(text),head=text.trim().slice(0,240);
  if(!compact&&page!==1&&!labels.some(label=>/^(?:封面|封一|front\s*cover|cover(?:\s*page)?|扉页|书名页|title[ -]?page)[\s:：-]*$/i.test(label.trim())))return null;
  const height=item=>Math.abs(item.height||item.transform?.[3]||0);
  const maxFont=Math.max(0,...nativeItems.map(height));
  const prominent=items.filter(item=>height(item)>=Math.max(16,maxFont*.8)).map(item=>item.str).join(' ');
  const chapter=/^(?:第\s*[零〇一二三四五六七八九十百千\d]+\s*[章课課节節]|chapter\s+(?:[ivxlcdm]+|\d+)\b|lesson\s+\d+\b|\d+(?:\.\d+)+\s|exercises?\b|习题)/i;
  const numbered=/^\d{1,2}[.、]?\s+\p{L}/u;
  if(chapter.test(head)||chapter.test(prominent.trim())||numbered.test(head)||numbered.test(prominent.trim())||/(?:第\s*[零〇一二三四五六七八九十百千\d]+\s*[章课課节節]|\bchapter\s+(?:[ivxlcdm]+|\d+)\b)/i.test(prominent))return null;
  if(/^(?:目录|目次|版权|版權|前言|序言|致谢|出版说明|contents\b|table of contents\b|copyright\b|preface\b|foreword\b|acknowledg)/i.test(head))return null;
  const notices=(text.match(/all rights reserved|版权所有|版權所有|图书在版编目|在版编目|\bISBN\b|\bCIP\b|未经许可|不得复制/gi)||[]).length;
  if(notices>=2||compact.length>2600)return null;
  const explicit=labels.find(label=>/^(?:封面|封一|front\s*cover|cover(?:\s*page)?)[\s:：-]*$/i.test(label.trim()));
  if(explicit)return {kind:'cover',score:100-page/100};
  if(labels.some(label=>/^(?:扉页|书名页|title[ -]?page)[\s:：-]*$/i.test(label.trim())))return {kind:'title-page',score:85-page/100};
  const matched=titles.some(title=>{
    const normalized=thumbnailText(title);if(normalized.length>=4&&compact.includes(normalized))return true;
    const words=String(title||'').toLowerCase().match(/[a-z]{3,}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/gu)||[];
    const tokens=[...new Set(words.flatMap(word=>/^[a-z]+$/.test(word)||word.length<=3?[word]:Array.from({length:Math.min(word.length-2,30)},(_,i)=>word.slice(i,i+3))))];
    const count=tokens.filter(token=>compact.includes(token)).length;
    return count>=Math.min(2,tokens.length)&&tokens.length>0&&count/tokens.length>=.4;
  });
  const sparse=compact.length<700;
  const titleLike=matched&&sparse&&(maxFont>=17||!items.length||compact.length<180);
  // Scanned cover art often has no native text and imperfect OCR. The first
  // physical page still deserves a bounded visual check without a title match.
  if(page===1&&(!compact||!items.length&&sparse||visual?.color>.15&&sparse)&&(!visual||visual.ink>.015))return {kind:'cover',score:96};
  if(titleLike&&page<=3&&visual?.color>.09)return {kind:'cover',score:95-page/100};
  if(titleLike)return {kind:'title-page',score:75-page/100};
  if(nativeItems.length&&nativeItems.length<60&&compact.length<350&&maxFont>=16&&width>0&&pageHeight>0){
    const fonts=nativeItems.map(height).sort((a,b)=>a-b),median=fonts[Math.floor(fonts.length/2)];
    const titleItems=nativeItems.filter(item=>height(item)>=maxFont*.85&&Number.isFinite(item.transform?.[4])&&Number.isFinite(item.transform?.[5]));
    if(titleItems.length){
      const left=Math.min(...titleItems.map(item=>item.transform[4])),right=Math.max(...titleItems.map(item=>item.transform[4]+Math.abs(item.width||0)));
      const y=Math.max(...titleItems.map(item=>item.transform[5]));
      if(maxFont>=median*1.25&&Math.abs((left+right)/2-width/2)<width*.15&&y>pageHeight*.5)return {kind:'title-page',score:70-page/100};
    }
  }
  if(maxFont>=24&&compact.length<350&&items.length<60&&prominent.trim().length>=4)return {kind:'title-page',score:55-page/100};
  return null;
}

// EPUB artwork is flattened and downscaled once, never retained at full size.
export async function bookImageThumbnail(bytes,type) {
  if(!bytes?.length||bytes.length>8*1024*1024||!/^image\/(?:png|jpe?g|webp|gif|svg\+xml)$/i.test(type))return null;
  if(type==='image/png'&&bytes.length>=24){const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);if(view.getUint32(16)*view.getUint32(20)>24_000_000)return null;}
  const url=URL.createObjectURL(new Blob([bytes],{type}));let image,canvas;
  try{
    image=new Image();image.src=url;await image.decode();
    if(!image.naturalWidth||!image.naturalHeight)return null;
    const scale=Math.min(1,420/image.naturalWidth,560/image.naturalHeight);
    canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
    return {version:BOOK_THUMBNAIL_VERSION,dataUrl:canvas.toDataURL('image/jpeg',.84),width:canvas.width,height:canvas.height};
  }catch{return null;}finally{if(canvas)canvas.width=canvas.height=0;if(image)image.src='';URL.revokeObjectURL(url);}
}

// Keep scan recognition bounded: one local WASM worker, text output only,
// periodic worker recycling, and no retained page bitmaps or layout models.
const securedPurifiers=new WeakSet();
export function unpackEpubArchive(bytes,unzip){
 const maxTotal=128*1024*1024,maxFile=32*1024*1024,maxDocument=8*1024*1024;
 if(bytes.byteLength>128*1024*1024)throw Error('EPUB 文件超过 128 MB，请使用较小的文件。');
 let total=0,count=0;
 const files=unzip(bytes,{filter:entry=>{
  if(++count>5000)throw Error('EPUB 文件数量过多，已停止解压。');
  const limit=/\.(?:x?html?|xml|opf|ncx)$/i.test(entry.name)?maxDocument:maxFile;
  if(entry.originalSize>limit||(total+=entry.originalSize)>maxTotal)throw Error('EPUB 解压内容过大，已停止解压。');
  return true;
 }});
 if(Object.values(files).reduce((sum,file)=>sum+file.byteLength,0)>maxTotal)throw Error('EPUB 解压内容过大，已停止解压。');
 return files;
}

export function installContentSafety(purifier,origin=globalThis.location?.origin){
 if(securedPurifiers.has(purifier))return;securedPurifiers.add(purifier);
 const allowed=value=>{
  if(/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);/i.test(value))return true;
  try{const url=new URL(value,origin);return url.origin===origin&&['http:','https:','blob:'].includes(url.protocol);}catch{return false;}
 };
 purifier.addHook('uponSanitizeAttribute',(node,data)=>{
  const name=data.attrName.toLowerCase(),tag=node.nodeName.toLowerCase();
  if(name==='style'||name==='srcset'||name==='poster')data.keepAttr=false;
  if(name==='src'&&['img','source','audio','video'].includes(tag)&&!allowed(data.attrValue))data.keepAttr=false;
  if(['href','xlink:href'].includes(name)&&tag==='image'&&!allowed(data.attrValue))data.keepAttr=false;
 });
 purifier.addHook('uponSanitizeElement',(_node,data)=>{if(['style','link','iframe','object','embed'].includes(data.tagName))data.allowedTags[data.tagName]=false;});
}

export const OCR_WORKER_PAGE_LIMIT = 12;
export function resolveOcrLanguage({filename='',title='',language='chi_sim+eng'}={}){
  const selected=language||'chi_sim+eng';
  // Saved PDFs are Blobs and may have no filename. The book title and stored
  // OCR setting must remain available when recognizing their pages again.
  const label=(filename+' '+title).normalize('NFKC');
  return /日[本语語]|japanese|にほんご/iu.test(label)&&!selected.split('+').includes('jpn')?'jpn+chi_sim+eng':selected;
}
export function ocrPageScale({width,height}) {
  if(!(width>0&&height>0&&Number.isFinite(width)&&Number.isFinite(height)))throw new Error('扫描页尺寸无效。');
  let scale=Math.min(2.5,2400/Math.max(width,height),Math.sqrt(4_000_000/(width*height)));
  // Canvas dimensions round upward; include that rounding in the pixel budget.
  while(Math.ceil(width*scale)*Math.ceil(height*scale)>4_000_000)scale*=.999;
  return scale;
}

async function loadOcrWorker(...args) {
  const {default:{createWorker}}=await import('/ocr.mjs');
  return createWorker(...args);
}

export function createLocalOcr({language,onProgress=()=>{},createWorker=loadOcrWorker}) {
  let worker,pages=0,busy=false,closed=false;
  const release=async()=>{
    const previous=worker;worker=undefined;pages=0;
    if(previous)await previous.terminate();
  };
  return {
    async recognize(canvas) {
      if(closed)throw new Error('扫描识别已结束。');
      if(busy)throw new Error('正在识别另一页，请等待当前页完成。');
      busy=true;
      try{
        worker||=await createWorker(language,1,{
          workerPath:'/ocr-worker.js',corePath:'/ocr-core',
          logger:progress=>{if(progress.status==='recognizing text')onProgress(Math.round(progress.progress*100));},
        });
        if(closed){await release();throw new Error('扫描识别已结束。');}
        const {data}=await worker.recognize(canvas,{}, {text:true});
        const text=data.text.trim();
        if(++pages>=OCR_WORKER_PAGE_LIMIT)await release();
        return text;
      }catch(error){
        await release().catch(()=>{});throw error;
      }finally{busy=false;}
    },
    async close(){closed=true;await release();},
  };
}

// Keep an incomplete streamed formula out of Markdown/KaTeX until it closes.
export function stableStreamingText(text) {
  const tokens=/(`{3,}|`)|(?<!\\)(\$\$|\$|\\\[|\\\]|\\\(|\\\))/g;
  let code='',math='',opening=-1,match;
  while((match=tokens.exec(text))){
    if(match[1]){if(!math){if(!code)code=match[1];else if(code===match[1])code='';}continue;}
    if(code)continue;
    const token=match[2];
    if(!math&&['$','$$','\\[','\\('].includes(token)){math=token;opening=match.index;}
    else if(token===({'\\[':'\\]','\\(':'\\)'}[math]||math)){math='';opening=-1;}
  }
  return (opening<0?text:text.slice(0,opening)).replace(/\\$/,'').replace(/\[\[REQUEST_FIGURE:[^\]]*(?:\]\])?$/,'');
}

// Protect math before Markdown can consume its backslashes or parse underscores.
export function protectMathSource(text) {
  const formulas = [];
  let prefix = 'TEXTBOOKMATH';
  while (text.includes(prefix)) prefix += 'X';
  const pattern = /(`+)[\s\S]*?\1(?!`)|^[\t ]*(~{3,})[^\n]*\n[\s\S]*?^[\t ]*\2[\t ]*$|(?<![\\$])\$\$[\s\S]+?(?<!\\)\$\$|(?<!\\)\\\[[\s\S]+?\\\]|(?<!\\)\\\([\s\S]+?\\\)|(?<![\\$])\$(?!\$)[^$\n]+?(?<!\\)\$(?!\$)/gm;
  const source = text.replace(pattern, (match, ticks, tildes, offset) => {
    if (ticks || tildes) return match;
    const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
    const quoted = /^[\t ]*>/.test(text.slice(lineStart, offset));
    formulas.push(quoted ? match.replace(/\n[\t ]*(?:>[\t ]*)+/g, '\n') : match);
    return prefix + (formulas.length - 1) + 'TOKEN';
  });
  return { source, formulas, prefix };
}

export function restoreMathSource(element, { formulas, prefix }) {
  const pattern = new RegExp(prefix + '(\\d+)TOKEN', 'g');
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    node.data = node.data.replace(pattern, (match, index) => formulas[index] ?? match);
  }
}

// Exercise text needs visible line boundaries. Recover only clear legacy row
// groups; never split pipes inside formulas/code or rewrite the saved question.
export function formatExerciseMarkdown(value){
  const original=String(value??'');
  const math=protectMathSource(original),blocks=[];let prefix='EXERCISECODE';
  while(math.source.includes(prefix))prefix+='X';
  const protectedText=math.source.replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?\1|(`+)[^\n]*?\2/g,block=>prefix+(blocks.push(block)-1)+'TOKEN');
  const lines=protectedText.replace(/\r\n?/g,'\n').split('\n'),out=[];
  const row=line=>{
    if(/^\s*[>|#`~]/.test(line))return null;
    const match=line.match(/^\s*([^:：|｜\n]{1,60})[:：]\s*(.+)$/);
    if(!match)return null;
    const cells=match[2].split(/(?<!\\)[|｜]/).map(cell=>cell.trim());
    return cells.length>=2&&cells.every(Boolean)?[match[1].trim(),...cells]:null;
  };
  const escapeCell=cell=>cell.replace(/(?<!\\)\|/g,'\\|').replace(/\n/g,'<br>');
  for(let i=0;i<lines.length;){
    const first=row(lines[i]),group=[];
    if(first){let at=i;while(at<lines.length){const cells=row(lines[at]);if(!cells||cells.length!==first.length)break;group.push(cells);at++;}
      if(group.length>=2){
        const context=lines.slice(0,i).join('\n'),label=context.match(/(?:依次(?:为|是|表示)|各列(?:为|是))\s*[：:]?\s*([^。！？\n]+)/u)?.[1];
        const named=label?.split(/[、，,]/).map(text=>text.trim()).filter(Boolean);
        const headers=['项目',...(named?.length===first.length-1?named:Array.from({length:first.length-1},(_,j)=>'第'+(j+1)+'项'))];
        out.push('', '| '+headers.map(escapeCell).join(' | ')+' |','| '+headers.map(()=>'---').join(' | ')+' |',...group.map(cells=>'| '+cells.map(escapeCell).join(' | ')+' |'),'');i=at;continue;
      }
    }
    out.push(lines[i]);i++;
  }
  let result=out.join('\n');
  // Parenthesized sequential subquestions are not Markdown lists. Explicit
  // paragraph breaks keep both existing line-separated and inline items clear.
  const itemPattern=/(^|[\s。！？.!?；;:：])([（(]\s*(\d{1,2})\s*[）)])[\t ]*(?=\S)/gm;
  const items=[...result.matchAll(itemPattern)];
  if(items.length>=2&&items.every((item,index)=>Number(item[3])===index+1)&&items.some(item=>item.index===0||/[\n。！？.!?；;:：]/.test(item[1])))result=result.replace(itemPattern,(_all,before,label)=>before.trimEnd()+'\n\n'+label+' ');
  result=result.replace(/\n{3,}/g,'\n\n');
  result=result.replace(new RegExp(prefix+'(\\d+)TOKEN','g'),(_all,index)=>blocks[index]);
  return result.replace(new RegExp(math.prefix+'(\\d+)TOKEN','g'),(_all,index)=>math.formulas[index]);
}

export function exerciseQuestionMarkdown(question){
  const pieces=[String(question?.prompt??'')];
  for(const table of question?.tables||[]){
    if(!Array.isArray(table.headers)||!Array.isArray(table.rows)||!table.headers.length)continue;
    const cell=value=>{const math=protectMathSource(String(value??'')),text=math.source.replace(/\r?\n/g,'<br>').replace(/(?<!\\)\|/g,'\\|');return text.replace(new RegExp(math.prefix+'(\\d+)TOKEN','g'),(_all,index)=>math.formulas[index]);};
    pieces.push('| '+table.headers.map(cell).join(' | ')+' |\n| '+table.headers.map(()=>'---').join(' | ')+' |\n'+table.rows.map(row=>'| '+row.map(cell).join(' | ')+' |').join('\n'));
  }
  if(question?.parts?.length)pieces.push(question.parts.map((part,index)=>{
    const label=String(part.label||'（'+(index+1)+'）').trim();
    return label+' '+String(part.prompt??'');
  }).join('\n\n'));
  return formatExerciseMarkdown(pieces.filter(Boolean).join('\n\n'));
}

export function validateExerciseQuestions(result,{total,choiceCount}){
  const questions=result?.questions;
  if(!Array.isArray(questions)||questions.length!==total||questions.filter(q=>q?.type==='choice').length!==choiceCount)throw Error('AI 返回的练习数量或题型有误，请重新生成。');
  return questions.map(item=>{
    if(!item||typeof item.prompt!=='string'||!item.prompt.trim()||typeof item.explanation!=='string')throw Error('练习题干或解析不完整。');
    let answer=item.answer;
    if(item.type==='choice'){
      if(!Array.isArray(item.options)||item.options.length!==4||item.options.some(option=>typeof option!=='string'||!option.trim()))throw Error('选择题选项不完整。');
      if(Number.isInteger(item.answerIndex))answer=item.answerIndex;
      if(!Number.isInteger(answer)||answer<0||answer>3)throw Error('选择题答案序号无效。');
    }else if(item.type!=='short'||typeof answer!=='string'||!answer.trim())throw Error('简答题参考答案不完整。');
    if(item.tables!==undefined&&(!Array.isArray(item.tables)||item.tables.length>8||item.tables.some(table=>!Array.isArray(table.headers)||table.headers.length<2||table.headers.length>16||table.headers.some(cell=>typeof cell!=='string'||!cell.trim())||!Array.isArray(table.rows)||!table.rows.length||table.rows.length>100||table.rows.some(row=>!Array.isArray(row)||row.length!==table.headers.length||row.some(cell=>typeof cell!=='string')))))throw Error('练习表格的表头和数据列数不一致。');
    if(item.parts!==undefined&&(!Array.isArray(item.parts)||item.parts.length>30||item.parts.some(part=>!part||typeof part.label!=='string'||typeof part.prompt!=='string'||!part.prompt.trim())))throw Error('练习小问的内容不完整。');
    // Compile the structured result once into the existing stored prompt. This
    // keeps old grading backends/signatures complete and avoids rendering or
    // submitting a second copy of the same table and subquestions.
    const {tables,parts,...question}=item;
    return {...question,prompt:exerciseQuestionMarkdown(item),answer};
  });
}

export const PDF_TEXT_EVIDENCE_VERSION = '1.0.0';

// Keep the PDF's characters, font identity and geometry separate. A font ID is
// evidence of a different glyph run, never a guessed LaTeX alphabet or meaning.
export function nativePdfTextEvidence(content, page, importMode = 'unknown') {
  const fonts = {}, aliases = new Map();
  const runs = [];
  for (const item of content.items || []) {
    if (typeof item.str !== 'string' || !item.str.trim()) continue;
    const key = item.fontName || 'unknown';
    if (!aliases.has(key)) {
      const id = 'F' + (aliases.size + 1); aliases.set(key, id);
      const style = content.styles?.[key] || {};
      fonts[id] = { pdfFont: key, family: style.fontFamily || 'unknown' };
    }
    const coordinate = value => Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
    runs.push([item.str, aliases.get(key), coordinate(item.transform?.[4]), coordinate(item.transform?.[5]), coordinate(item.width), coordinate(item.height)]);
  }
  const variants = new Map();
  for (const [index, run] of runs.entries()) {
    if (run[0].length > 12) continue;
    for (const symbol of new Set(run[0].match(/[A-Za-z\u0370-\u03ff\u{1d400}-\u{1d7ff}]/gu) || [])) {
      if (!variants.has(symbol)) variants.set(symbol, new Map());
      const occurrences = variants.get(symbol);
      if (!occurrences.has(run[1])) occurrences.set(run[1], index + 1);
    }
  }
  return { version: PDF_TEXT_EVIDENCE_VERSION, page, mode: runs.length ? 'native' : 'no-native-text', importMode,
    columns: ['text', 'font', 'x', 'y', 'width', 'height'], fonts, runs,
    fontVariants: [...variants].filter(([, fonts]) => fonts.size > 1).map(([symbol, fonts]) => ({symbol, examples:[...fonts].map(([font, run]) => ({font,run}))})),
  };
}

export function pdfPageNeedsOcr(text, operators, OPS) {
  if (text.replace(/\s/g, '').length >= 40) return 'native';
  if (!operators || !OPS) return text.trim() ? 'native' : 'ocr';
  const images = ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintImageMaskXObjectGroup', 'paintImageXObjectRepeat', 'paintInlineImageXObjectGroup'];
  const paints = [...images, 'constructPath', 'stroke', 'fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'shadingFill', 'showText', 'showSpacedText'];
  const has = names => names.some(name => OPS[name] !== undefined && operators.fnArray.includes(OPS[name]));
  if (text.trim() && !has(images)) return 'native';
  return has(paints) ? 'ocr' : 'blank';
}

export function packPdfTextEvidence(evidence, deflateSync) {
  const compressed = deflateSync(new TextEncoder().encode(JSON.stringify(evidence)));
  let binary = '';
  for (let offset=0;offset<compressed.length;offset+=32768) binary+=String.fromCharCode(...compressed.subarray(offset,offset+32768));
  return {version:PDF_TEXT_EVIDENCE_VERSION,page:evidence.page,mode:evidence.mode,codec:'deflate-base64',data:btoa(binary)};
}

export function unpackPdfTextEvidence(record, inflateSync) {
  if (record?.codec!=='deflate-base64'||record.version!==PDF_TEXT_EVIDENCE_VERSION||typeof record.data!=='string') throw new Error('PDF排版缓存格式有误。');
  const binary=atob(record.data), bytes=Uint8Array.from(binary,character=>character.charCodeAt(0));
  const evidence=JSON.parse(new TextDecoder().decode(inflateSync(bytes)));
  if(evidence.page!==record.page||!Array.isArray(evidence.runs))throw new Error('PDF排版缓存页码或内容有误。');
  return evidence;
}

export async function readPdfTextEvidence(target, pages, readSource, { pdfjs, cached, codec, signal } = {}) {
  signal?.throwIfAborted();
  if (!Array.isArray(pages) || pages.length > 8 || pages.some(page => !Number.isInteger(page) || page < 1)) throw new Error('PDF文字核对页码有误。');
  codec ||= await import('/fflate.js');
  signal?.throwIfAborted();
  const stored=target.pdfTextCache;
  if(stored?.version===PDF_TEXT_EVIDENCE_VERSION&&stored.signature&&pages.every(page=>stored.pages?.[page])){
    return {version:PDF_TEXT_EVIDENCE_VERSION,signature:stored.signature,pages:pages.map(number=>{
      const evidence=unpackPdfTextEvidence(stored.pages[number],codec.inflateSync);
      evidence.importMode=target.pdfTextOrigins?.[number]?.mode||evidence.importMode;return evidence;
    })};
  }
  const file = await readSource(target.id);
  signal?.throwIfAborted();
  if (!file) return { version: PDF_TEXT_EVIDENCE_VERSION, signature: null, pages: [] };
  const data = await file.arrayBuffer();
  signal?.throwIfAborted();
  const hash = await crypto.subtle.digest('SHA-256', data);
  signal?.throwIfAborted();
  const signature = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  const retained = cached?.version === PDF_TEXT_EVIDENCE_VERSION && cached.signature === signature ? [...cached.pages || []] : [];
  if(stored?.version===PDF_TEXT_EVIDENCE_VERSION&&stored.signature===signature){
    for(const number of pages)if(stored.pages?.[number]&&!retained.some(record=>record.page===number))retained.push(unpackPdfTextEvidence(stored.pages[number],codec.inflateSync));
  }
  const missing = pages.filter(page => !retained.some(record => record.page === page));
  if (!missing.length) return {version:PDF_TEXT_EVIDENCE_VERSION,signature,pages:pages.map(page=>retained.find(record=>record.page===page))};
  pdfjs ||= await import('/pdf.mjs');
  signal?.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const loading = pdfjs.getDocument({data,cMapUrl:'/cmaps/',cMapPacked:true,standardFontDataUrl:'/standard_fonts/'});
  let destroying;const destroy=()=>destroying||=Promise.resolve().then(()=>loading.destroy());
  const abort=()=>{void destroy().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
  try {
    signal?.throwIfAborted();
    const pdf = await loading.promise;
    signal?.throwIfAborted();
    const pageCache=stored?.version===PDF_TEXT_EVIDENCE_VERSION&&stored.signature===signature?stored.pages:{};
    target.pdfTextCache={version:PDF_TEXT_EVIDENCE_VERSION,signature,pageCount:pdf.numPages,pages:{...pageCache}};
    const records = [...retained];
    for (const number of missing) {
      signal?.throwIfAborted();
      if (number > pdf.numPages) throw new Error('PDF文字核对页码超出原文件范围。');
      const page = await pdf.getPage(number);
      try {
        signal?.throwIfAborted();const content=await page.getTextContent();signal?.throwIfAborted();
        const evidence=nativePdfTextEvidence(content, number, target.pdfTextOrigins?.[number]?.mode || 'unknown');
        records.push(evidence);target.pdfTextCache.pages[number]=packPdfTextEvidence(evidence,codec.deflateSync);
      }
      finally { page.cleanup(); }
    }
    return {version:PDF_TEXT_EVIDENCE_VERSION,signature,pages:pages.map(page=>records.find(record=>record.page===page))};
  } finally { signal?.removeEventListener('abort',abort);await destroy(); }
}

export function pdfTextEvidencePrompt(evidence) {
  if (!evidence?.pages?.length) return '';
  let budget = 42000;
  const pages = evidence.pages.map(page => {
    const rows = [];
    for (const [index, run] of (page.runs || []).entries()) {
      const row = [index + 1, ...run], size = JSON.stringify(row).length;
      if (size > budget) break;
      rows.push(row); budget -= size;
    }
    return {page:page.page,mode:page.mode,importMode:page.importMode,fonts:page.fonts,fontVariants:page.fontVariants,
      columns:['run',...(page.columns||[])],runs:rows,omittedRuns:(page.runs?.length||0)-rows.length};
  });
  return '\n原PDF文字层与排版证据（程序直接读取，不是OCR）：\n' +
    '同一个Unicode字符可能对应不同字体字形。不同font不自动意味着不同变量，也不能把它们直接视为同一字形；字体编号不代表LaTeX字体名称。' +
    'x、y是PDF坐标，y向上；位置、字号及相邻字形用于核对上下标、分数与数学字母，不能只按字符串拼接。' +
    '原书字形无法确认时只说明提取文本有歧义，或用sourceChecks请求对应原页，不得据此声称原书同名、原书写错或经过OCR。importMode为unknown表示旧导入方式未记录。' +
    'omittedRuns非零表示证据有截断，不能据缺失部分推断原页没有内容。\n' + JSON.stringify(pages);
}
