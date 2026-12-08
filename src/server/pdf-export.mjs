import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright-core';

export function pdfFilename(title){
 let name=String(title||'知识点讲解').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().replace(/\.pdf$/i,'').replace(/[. ]+$/g,'');
 name=Array.from(name).slice(0,120).join('')||'知识点讲解';
 if(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))name='_'+name;
 return name+'.pdf';
}

export function pdfAssetAllowed(rawUrl,origin){
 let url;try{url=new URL(rawUrl);}catch{return false;}
 const base=new URL(origin);
 if(!['http:','https:'].includes(url.protocol)||url.port!==base.port||!['127.0.0.1','localhost'].includes(url.hostname))return false;
 return ['/style.css','/katex.css'].includes(url.pathname)||
  /^\/type\/(?:noto-sans-sc|noto-sans-jp|noto-serif-sc)\/(?:index\.css|files\/[a-z0-9-]+\.woff2)$/.test(url.pathname)||
  /^\/fonts\/[\w.-]+\.(?:woff2?|ttf)$/.test(url.pathname);
}

export function findPdfBrowser(env=process.env){
 const candidates=[env.TEXTBOOK_PDF_BROWSER,'/usr/bin/chromium','/usr/bin/chromium-browser','/usr/bin/google-chrome',
  join(env['PROGRAMFILES(X86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'),
  join(env.PROGRAMFILES||'C:/Program Files','Microsoft/Edge/Application/msedge.exe'),
  env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Microsoft/Edge/Application/msedge.exe'),
  join(env.PROGRAMFILES||'C:/Program Files','Google/Chrome/Application/chrome.exe'),
  env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'Google/Chrome/Application/chrome.exe'),
 ].filter(Boolean);
 const executable=candidates.find(existsSync);
 if(!executable)throw Error('未找到 PDF 导出组件，请安装 Microsoft Edge 或 Chrome 后重试。');
 return executable;
}

export function createPdfExporter({launch=options=>chromium.launch(options),browserPath=findPdfBrowser}={}){
 let working=false;
 return async function exportPdf({html,origin,signal}){
  if(typeof html!=='string'||!html.trim()||Buffer.byteLength(html)>40*1024*1024)throw Error('导出内容过多或无效，请减少所选知识点后重试。');
  const url=new URL(origin);if(url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname))throw Error('导出地址无效。');
  if(working)throw Object.assign(Error('另一份 PDF 正在生成，请稍后重试。'),{status:409});
  signal?.throwIfAborted();working=true;
  let browser,timedOut=false;
  const close=()=>{void browser?.close().catch(()=>{});};
  const timer=setTimeout(()=>{timedOut=true;close();},60000);timer.unref();
  signal?.addEventListener('abort',close,{once:true});
  try{
   browser=await launch({executablePath:browserPath(),headless:true,chromiumSandbox:process.env.TEXTBOOK_WEB_USER!=='1',timeout:15000});
   signal?.throwIfAborted();if(timedOut)throw Error('timeout');
   const context=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false,viewport:{width:1100,height:900},...(process.env.TEXTBOOK_WEB_USER==='1'&&{extraHTTPHeaders:{'x-textbook-internal':process.env.TEXTBOOK_INTERNAL_TOKEN}})});
   const page=await context.newPage(),previewUrl=origin+'/__pdf_export_render__';
   const failedAssets=[];
   page.on('response',response=>{if(response.status()>=400&&pdfAssetAllowed(response.url(),origin))failedAssets.push(response.url());});
   page.on('requestfailed',request=>{if(pdfAssetAllowed(request.url(),origin))failedAssets.push(request.url());});
   await context.route('**/*',route=>{
    const request=route.request();
    if(request.url()===previewUrl&&request.isNavigationRequest()&&request.frame()===page.mainFrame())return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    if(request.method()==='GET'&&pdfAssetAllowed(request.url(),origin))return route.continue();
    return route.abort();
   });
   await page.emulateMedia({media:'print'});
   await page.goto(previewUrl,{waitUntil:'networkidle',timeout:30000});
   await page.evaluate(async()=>{
    document.querySelectorAll('.pdf-preview-toolbar,script,iframe,object,embed,form').forEach(element=>element.remove());
    await document.fonts.ready;
    await Promise.all([...document.images].map(image=>image.decode()));
    for(const display of document.querySelectorAll('.katex-display')){
     const formula=display.querySelector('.katex');if(!formula)continue;
     const width=formula.getBoundingClientRect().width,available=display.getBoundingClientRect().width;
     if(width>available&&available>0)display.style.fontSize=(parseFloat(getComputedStyle(display).fontSize)*available/width*.97)+'px';
    }
   });
   if(failedAssets.length)throw Error('导出字体或样式加载失败，请重试。');
   const bytes=await page.pdf({format:'A4',preferCSSPageSize:true,printBackground:true,tagged:true,outline:true,timeout:30000});
   if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('PDF 文件生成失败，请重试。');
   return bytes;
  }catch(error){
   if(signal?.aborted)throw Error('PDF 导出已取消。');
   if(timedOut||error.name==='TimeoutError')throw Error('PDF 生成超时，请减少所选知识点后重试。');
   if(/^(?:未找到 PDF|导出字体|PDF 文件)/.test(error.message))throw error;
   throw Error('PDF 生成失败，请重试。');
  }finally{
   clearTimeout(timer);signal?.removeEventListener('abort',close);
   await browser?.close().catch(()=>{});working=false;
  }
 };
}
