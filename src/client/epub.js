import { unzipSync, strFromU8 } from '/fflate.js';
import {BOOK_THUMBNAIL_VERSION,BOOK_FRONT_PAGE_LIMIT,bookImageThumbnail,bookFrontPage,unpackEpubArchive} from '/shared/math-content.js';

async function unpack(bytes){
 if(typeof Worker==='undefined')return unpackEpubArchive(bytes,unzipSync);
 const source="import {unzipSync} from "+JSON.stringify(new URL('/fflate.js',location.href).href)+";self.onmessage=({data})=>{try{const files=("+unpackEpubArchive.toString()+")(data,unzipSync);self.postMessage({files},[...new Set(Object.values(files).map(file=>file.buffer))]);}catch(error){self.postMessage({error:error.message});}};";
 const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));let worker;
 try{worker=new Worker(url,{type:'module'});return await new Promise((resolve,reject)=>{worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.files);worker.onerror=()=>reject(Error('EPUB 解压失败，请检查文件是否完整。'));worker.postMessage(bytes,[bytes.buffer]);});}
 finally{worker?.terminate();URL.revokeObjectURL(url);}
}

// Resolve archive-relative references using URL semantics, including encoded filenames.
function reference(base, href) {
  const url = new URL(href, new URL(base, 'https://epub.local/'));
  if (url.origin !== 'https://epub.local') return null;
  return { path: decodeURIComponent(url.pathname.slice(1)), fragment: decodeURIComponent(url.hash.slice(1)) };
}

export async function readEpub(file, splitText, status) {
  let files;
  try {
    files = await unpack(new Uint8Array(await file.arrayBuffer()));
  } catch(error) {
    throw new Error(/^EPUB /.test(error.message)?error.message:'EPUB 无法解压，请确认文件完整且未加密。');
  }
  function xml(path) {
    if (!files[path]) throw new Error('EPUB 缺少文件：' + path);
    const document = new DOMParser().parseFromString(strFromU8(files[path]), 'application/xml');
    if (document.querySelector('parsererror')) throw new Error('EPUB 文档格式有误：' + path);
    return document;
  }
  const elements = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  const container = xml('META-INF/container.xml');
  const packagePath = elements(container, 'rootfile')[0]?.getAttribute('full-path');
  if (!packagePath) throw new Error('EPUB 缺少书籍描述文件。');
  const packageDocument = xml(packagePath);
  const manifest = new Map(elements(packageDocument, 'item').map(item => [item.getAttribute('id'), item]));
  const bookTitle=elements(packageDocument,'title')[0]?.textContent?.trim();
  const cover=await epubCover();
  async function epubCover(){
    const coverId=elements(packageDocument,'meta').find(item=>item.getAttribute('name')?.toLowerCase()==='cover')?.getAttribute('content');
    const candidates=[],seen=new Set();
    const add=(href,kind)=>{const path=href&&reference(packagePath,href)?.path;if(path&&!seen.has(path)){seen.add(path);candidates.push({path,kind});}};
    for(const item of manifest.values())if(item.getAttribute('properties')?.split(/\s+/).includes('cover-image'))add(item.getAttribute('href'),'cover');
    add(manifest.get(coverId)?.getAttribute('href'),'cover');
    const guide=elements(packageDocument,'reference');
    for(const item of guide)if(item.getAttribute('type')?.toLowerCase()==='cover')add(item.getAttribute('href'),'cover');
    for(const item of manifest.values())if(/(?:^|[\/_-])cover(?:[_.-]|$)/i.test(item.getAttribute('href')||'')||/^cover$/i.test(item.getAttribute('id')||''))add(item.getAttribute('href'),'cover');
    for(const item of guide)if(/^title[ -]?page$/i.test(item.getAttribute('type')||''))add(item.getAttribute('href'),'title-page');
    const initialSpine=elements(packageDocument,'itemref').slice(0,BOOK_FRONT_PAGE_LIMIT).map(entry=>manifest.get(entry.getAttribute('idref'))).filter(Boolean);
    for(const item of initialSpine)if(/(?:^|[\/_-])(?:title(?:[ _-]?page)?|halftitle)(?:[_.-]|$)/i.test(item.getAttribute('href')||''))add(item.getAttribute('href'),'title-page');
    const mediaType=path=>[...manifest.values()].find(item=>reference(packagePath,item.getAttribute('href'))?.path===path)?.getAttribute('media-type')||({'jpg':'image/jpeg','jpeg':'image/jpeg','png':'image/png','webp':'image/webp','gif':'image/gif','svg':'image/svg+xml'}[path.split('.').at(-1).toLowerCase()]);
    async function artwork(path,kind){
      const bytes=files[path];if(!bytes)return null;
      const result=await bookImageThumbnail(bytes,mediaType(path));return result&&{...result,kind,path};
    }
    async function titlePage(document,path){
      const body=elements(document,'body')[0];if(!body)return null;
      const blocks=[...body.querySelectorAll('h1,h2,h3,p')].map(node=>({text:node.textContent.replace(/\s+/g,' ').trim(),title:/^h[123]$/.test(node.localName)})).filter(block=>block.text);
      if(!blocks.length)blocks.push({text:body.textContent.replace(/\s+/g,' ').trim(),title:true});
      if(!blocks[0]?.text||blocks.map(block=>block.text).join('').length>700)return null;
      await documentOwnerFonts(blocks.map(block=>block.text).join(''));
      const canvas=globalThis.document.createElement('canvas');canvas.width=420;canvas.height=560;
      try{
        const context=canvas.getContext('2d'),lines=[];context.fillStyle='#fffdf7';context.fillRect(0,0,420,560);
        for(const block of blocks){
          const size=block.title?27:16;context.font=(block.title?'600 ':'')+size+'px "Noto Serif SC Variable", "Noto Sans JP Variable", serif';
          let line='';for(const char of block.text){if(line&&context.measureText(line+char).width>350){lines.push({text:line,size,title:block.title});line='';}line+=char;}if(line)lines.push({text:line,size,title:block.title});lines.push({space:true,size:12});
        }
        const height=lines.reduce((sum,line)=>sum+(line.space?12:line.size*1.6),0),scale=Math.min(1,440/height);context.translate(210,Math.max(48,(560-height*scale)/2));context.scale(scale,scale);context.fillStyle='#293c30';context.textAlign='center';context.textBaseline='top';let top=0;
        for(const line of lines){if(!line.space){context.font=(line.title?'600 ':'')+line.size+'px "Noto Serif SC Variable", "Noto Sans JP Variable", serif';context.fillText(line.text,0,top);}top+=line.space?12:line.size*1.6;}
        return {version:BOOK_THUMBNAIL_VERSION,kind:'title-page',path,dataUrl:canvas.toDataURL('image/jpeg',.84),width:420,height:560};
      }finally{canvas.width=canvas.height=0;}
    }
    async function documentOwnerFonts(text){await globalThis.document.fonts.load('27px "Noto Serif SC Variable"',text).catch(()=>{});}
    async function documentCover(path,kind){
      const document=xml(path),body=elements(document,'body')[0];
      if(kind==='title-page'&&body?.textContent.trim().length>8)return titlePage(document,path);
      const images=[...elements(document,'img'),...elements(document,'image')].map(node=>reference(path,node.getAttribute('src')||node.getAttribute('href')||node.getAttributeNS('http://www.w3.org/1999/xlink','href')||''))
        .filter(item=>item&&files[item.path]).sort((a,b)=>files[b.path].length-files[a.path].length);
      for(const image of images){const result=await artwork(image.path,kind);if(result)return result;}
      if(kind==='title-page'||body?.textContent.trim().length>8&&bookFrontPage({page:1,text:body.textContent,titles:[bookTitle,file.name],labels:['Cover']})){
        const result=await titlePage(document,path);return result&&{...result,kind};
      }
      return null;
    }
    for(const candidate of candidates){try{
      const result=mediaType(candidate.path)?.startsWith('image/')?await artwork(candidate.path,candidate.kind):await documentCover(candidate.path,candidate.kind);
      if(result)return result;
    }catch{/* Broken cover metadata must not prevent reading the book. */}}
    // Some EPUBs have a title page in the spine without a guide entry.
    for(const [index,item]of initialSpine.entries()){
      try{
        const path=reference(packagePath,item.getAttribute('href'))?.path;if(!path||seen.has(path))continue;
        const document=xml(path),body=elements(document,'body')[0];if(!body)continue;
        const text=body.textContent,headings=[...body.querySelectorAll('h1,h2,h3')].map(node=>({str:node.textContent,height:node.localName==='h1'?28:22}));
        if(bookFrontPage({page:index+1,text,titles:[bookTitle,file.name],items:headings})?.kind==='title-page'){const result=await titlePage(document,path);if(result)return result;}
      }catch{}
    }
    return null;
  }
  const titles = new Map();
  const boundaries = new Map();
  const nativePaths = new Map();
  function addTitle(base, href, title, nativePath) {
    if (!href || !title) return;
    const target = reference(base, href);
    if (!target) return;
    const key = target.path + '#' + target.fragment;
    if(nativePath?.length)nativePaths.set(key,nativePath);
    if (!titles.has(key)) titles.set(key, title.trim());
    if (!target.fragment && !titles.has(target.path)) titles.set(target.path, title.trim());
    if (target.fragment) {
      if (!boundaries.has(target.path)) boundaries.set(target.path, new Map());
      boundaries.get(target.path).set(target.fragment, title.trim());
    }
  }
  const nav = [...manifest.values()].find(item => item.getAttribute('properties')?.split(/\s+/).includes('nav'));
  const ncx = [...manifest.values()].find(item => item.getAttribute('media-type') === 'application/x-dtbncx+xml');
  if (nav) {
    const path = reference(packagePath, nav.getAttribute('href'))?.path;
    const document = xml(path);
    const toc = elements(document, 'nav').find(node => (node.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || node.getAttribute('epub:type') || '').split(/\s+/).includes('toc'));
    for(const link of toc?elements(toc,'a'):[]){
      const ancestors=[];
      for(let node=link.parentElement;node&&node!==toc;node=node.parentElement)if(node.localName==='li'){
        const label=[...node.children].find(child=>child.localName==='a'||child.localName==='span');
        if(label?.textContent.trim())ancestors.unshift(label.textContent.trim());
      }
      addTitle(path,link.getAttribute('href'),link.textContent,ancestors.length?ancestors:[link.textContent.trim()]);
    }
  } else if (ncx) {
    const path = reference(packagePath, ncx.getAttribute('href'))?.path;
    for (const point of elements(xml(path), 'navPoint')) {
      const content = [...point.children].find(node => node.localName === 'content');
      const label = [...point.children].find(node => node.localName === 'navLabel');
      const ancestors=[];
      for(let node=point;node;node=node.parentElement)if(node.localName==='navPoint'){
        const parentLabel=[...node.children].find(child=>child.localName==='navLabel');
        if(parentLabel?.textContent.trim())ancestors.unshift(parentLabel.textContent.trim());
      }
      addTitle(path, content?.getAttribute('src'), label?.textContent,ancestors);
    }
  }
  const groups = [];
  const spine = elements(packageDocument, 'itemref');
  for (const [index, entry] of spine.entries()) {
    if(index%4===0)await new Promise(resolve=>setTimeout(resolve,0));
    const item = manifest.get(entry.getAttribute('idref'));
    if (!item) throw new Error('EPUB 阅读顺序引用了不存在的章节。');
    if (item === nav) continue;
    const path = reference(packagePath, item.getAttribute('href'))?.path;
    status('正在读取 EPUB · ' + (index + 1) + ' / ' + spine.length);
    const document = xml(path);
    const body = elements(document, 'body')[0];
    if (!body) continue;
    for (const node of [...body.querySelectorAll('script,style,nav')]) node.remove();
    let title = titles.get(path) || titles.get(path + '#') ||
      body.querySelector('h1,h2,h3')?.textContent?.trim() || '章节 ' + (index + 1);
    let text = '';
    let nativePath=nativePaths.get(path+'#');
    const flush = () => {
      if (text.trim()) groups.push({ title, units: splitText(text.trim()),...(nativePath&&{nativePath}) });
      text = '';
    };
    function walk(node) {
      if (node.nodeType === 3) {
        text += node.textContent;
        return;
      }
      if (node.nodeType !== 1) return;
      const label = boundaries.get(path)?.get(node.getAttribute('id'));
      if (label) {
        flush();
        title = label;
        nativePath=nativePaths.get(path+'#'+node.getAttribute('id'));
      }
      const block = /^(p|div|section|article|h[1-6]|li|tr|blockquote|br)$/.test(node.localName);
      if (block) text += '\n';
      if (node.localName === 'math') {
        text += node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.textContent;
      } else {
        for (const child of node.childNodes) walk(child);
      }
      if (block) text += '\n';
      if (node.localName === 'td') text += '\t';
    }
    walk(body);
    flush();
  }
  if (!groups.length) throw new Error('EPUB 中没有可提取的正文，请确认书籍未加密且包含文字。');
  return { name: bookTitle, groups,...(cover&&{cover}) };
}
