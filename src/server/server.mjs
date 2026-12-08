import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { existsSync } from 'node:fs';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';
import {withResource} from './resource-gate.mjs';
import {stat} from 'node:fs/promises';
import { generate } from './ai-provider.mjs';
import {createTaskService} from './task-service.mjs';
import {createAIProfiles} from './ai-profiles.mjs';
import {Readable} from 'node:stream';
import {createPdfExporter,pdfFilename} from './pdf-export.mjs';
import {createAssessment,assessmentCatalog} from '../shared/assessment.js';
import {createLocalSecurity,LOCAL_CONTENT_POLICY} from './local-security.mjs';
import {exerciseReviewKey} from '../shared/rules/textbook-rules.js';
import {unitLecturePlan} from '../shared/knowledge.js';
import {chooseLibraryFolder} from './folder-picker.mjs';
import {libraryIdentity,desktopAuthorized} from './desktop-control.mjs';
import {createTrashService} from './trash-service.mjs';
import {handleResearchRequest} from './research-api.mjs';
import {projectPath} from './project-paths.mjs';

const envPath = projectPath('.env');
if (process.env.TEXTBOOK_WEB_USER!=='1'&&existsSync(envPath)) process.loadEnvFile(envPath);
const library = await import('./library.mjs');
await library.pruneBookBackups();
const aiProfiles=createAIProfiles(library);
const tasks=createTaskService(library,{resolveAI:input=>aiProfiles.resolve(input)});
const exportPdf=createPdfExporter();
let activeAIRequests=0;
let activeDataRequests=0,storageBarrier=null,storageLastError='',folderPickerRunning=false;
let desktopClosing=false;
const trash=createTrashService({library,tasks,blocked:()=>!!storageBarrier||activeDataRequests>0||desktopClosing});
await trash.sweep();
const trashTimer=setInterval(()=>{void trash.sweep().catch(error=>console.error('回收站清理失败：',error.message));},60*60*1000);trashTimer.unref();
const security=createLocalSecurity();
const applicationVersion=JSON.parse(await readFile(projectPath('package.json'),'utf8')).version;
async function bodyJson(request,limit=100*1024*1024){const chunks=[];let size=0;for await(const chunk of request){size+=chunk.length;if(size>limit)throw Error('数据过大。');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString());}
const json=(response,data,status=200)=>response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(data));
function taskSettings(input){const settings={};for(const field of ['profileId','provider','protocol','endpoint','model','reviewModel','reasoningEffort'])if(typeof input.settings?.[field]==='string')settings[field]=input.settings[field].slice(0,2000);return settings;}
const storageStatus=()=>{const info=library.storageInfo();return {...info,...(storageBarrier&&info.progress?.status!=='running'&&{progress:{status:'running',phase:storageBarrier.kind==='cleanup'?'cleanup':'preparing'}}),busy:!!storageBarrier,error:storageLastError};};
async function beginStorageChange(action,kind='move'){
 if(storageBarrier)throw Object.assign(Error('书库正在迁移或清理，请稍候。'),{status:409});
 let finish;storageBarrier={kind,done:new Promise(resolve=>finish=resolve)};storageLastError='';
 try{
  await tasks.ready;
  if(activeDataRequests||activeAIRequests||tasks.running.size||(await tasks.list()).some(job=>['queued','running'].includes(job.status)))throw Object.assign(Error('当前有正在进行的读写或生成任务，请完成后再更改书库位置。'),{status:409});
  await tasks.enqueues;await tasks.writes;
  void Promise.resolve().then(action).catch(error=>{storageLastError=error.message;}).finally(()=>{storageBarrier=null;finish();});
 }catch(error){storageBarrier=null;finish();throw error;}
}

const assets = new Map([
  ...['web-entry.js','account-client.js','account.css','background-client.js','exercises.js','graph-assessments.js','research-workspace.js','research.css','epub.js','app.js','style.css'].map(name=>['/'+name,'src/client/'+name]),
  ...['ai-contracts.js','state-patch.js','assessment.js','research.js','annotation-compat.js','knowledge.js','figures.js','math-content.js','explanations.js','rules/explanation-rules.js','rules/textbook-rules.js'].flatMap(name=>[['/'+name,'src/shared/'+name],['/shared/'+name,'src/shared/'+name]]),
  ['/assets/ink-landscape.png', 'assets/ink-landscape.png'],
  ['/ocr.mjs', 'node_modules/tesseract.js/dist/tesseract.esm.min.js'],
  ['/ocr-worker.js', 'node_modules/tesseract.js/dist/worker.min.js'],
  ['/fflate.js', 'node_modules/fflate/esm/browser.js'],
  ['/', 'src/client/index.html'],
  ['/pdf.mjs', 'node_modules/pdfjs-dist/build/pdf.mjs'],
  ['/pdf.worker.mjs', 'node_modules/pdfjs-dist/build/pdf.worker.mjs'],
  ['/marked.js', 'node_modules/marked/lib/marked.esm.js'],
  ['/purify.js', 'node_modules/dompurify/dist/purify.es.mjs'],
  ['/katex.mjs', 'node_modules/katex/dist/katex.mjs'],
  ['/math.js', 'node_modules/katex/dist/contrib/auto-render.mjs'],
  ['/katex.css', 'node_modules/katex/dist/katex.min.css'],
]);
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };


const server=createServer(async (request, response) => {
  let dataRequest=false;
  try {
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Content-Security-Policy',LOCAL_CONTENT_POLICY);
    response.setHeader('Referrer-Policy','same-origin');
    const rejection=security.check(request);if(rejection){json(response,{error:rejection.error},rejection.status);return;}
    if(desktopClosing)throw Object.assign(Error('教材精读正在退出，请重新打开软件。'),{status:503});
    const control=request.url.startsWith('/api/storage')||request.url.startsWith('/api/desktop/')||['/api/health','/api/tasks','/api/tasks/events'].includes(request.url)&&request.method==='GET';
    if(request.url.startsWith('/api/')&&!control){
      if(storageBarrier){if(request.method!=='GET')throw Object.assign(Error('书库正在迁移或清理，请完成后再操作。'),{status:409});await storageBarrier.done;}
      activeDataRequests++;dataRequest=true;
    }
    if(request.url==='/'&&request.method==='GET')response.setHeader('Set-Cookie',security.cookie(request.socket.localPort));
    if(request.url==='/api/health'&&request.method==='GET'){json(response,{app:'textbook-reader',version:2,appVersion:applicationVersion,libraryId:libraryIdentity(library.dataDirectory),ready:true,capabilities:{sessions:true,assessments:true,libraryStorage:2,trash:true}});return;}
    if(request.url.startsWith('/api/desktop/')){
      if(!desktopAuthorized(request,process.env.TEXTBOOK_DESKTOP_TOKEN)){json(response,{error:'桌面控制不可用。'},403);return;}
      if(process.env.TEXTBOOK_WEB_USER==='1'&&request.url==='/api/desktop/stop'&&request.method==='POST'){
        desktopClosing=true;
        for(const job of await tasks.list())if(['queued','running'].includes(job.status))await tasks.cancel(job.id);
        await tasks.enqueues;await tasks.writes;
        await Promise.allSettled([...tasks.running.values()].map(item=>item.finished));
        json(response,{stopped:true});setImmediate(()=>{server.close();server.closeAllConnections();library.closeLibrary();process.exit(0);});return;
      }
      const busy=!!storageBarrier||activeAIRequests>0||activeDataRequests>0||(await tasks.list()).some(job=>['queued','running'].includes(job.status));
      if(request.url==='/api/desktop/status'&&request.method==='GET'){json(response,{busy});return;}
      if(request.url==='/api/desktop/shutdown'&&request.method==='POST'){
        if(busy){json(response,{error:'后台任务或保存仍在进行。'},409);return;}
        desktopClosing=true;await tasks.enqueues;await tasks.writes;json(response,{stopped:true});
        setImmediate(()=>{server.close();server.closeAllConnections();library.closeLibrary();process.exit(0);});return;
      }
      json(response,{error:'桌面控制接口不存在。'},404);return;
    }
    if(request.url==='/api/storage'&&request.method==='GET'){json(response,storageStatus());return;}
    if(request.url==='/api/storage/select-folder'&&request.method==='POST'){
      const input=await bodyJson(request,10000);if(folderPickerRunning)throw Error('文件夹选择器已打开。');
      folderPickerRunning=true;try{json(response,{directory:await chooseLibraryFolder(typeof input.directory==='string'?input.directory.slice(0,4096):library.dataDirectory)});}finally{folderPickerRunning=false;}return;
    }
    if(request.url==='/api/storage/move'&&request.method==='POST'){
      const input=await bodyJson(request,10000);if(typeof input.directory!=='string'||input.directory.length>4096)throw Error('书库位置无效。');
      await beginStorageChange(()=>library.relocateLibrary(input.directory));json(response,storageStatus(),202);return;
    }
    if(request.url==='/api/storage/cleanup'&&request.method==='POST'){
      await bodyJson(request,1000);await beginStorageChange(()=>library.cleanupOldLibrary(),'cleanup');json(response,storageStatus(),202);return;
    }
    if(request.url.startsWith('/api/ai/profiles')&&request.method!=='GET'&&(activeAIRequests||(await tasks.list()).some(job=>['queued','running'].includes(job.status)))){json(response,{error:'生成任务进行中，请完成后再切换或修改 AI 配置。'},409);return;}
    if(request.url==='/api/ai/profiles'&&request.method==='GET'){json(response,await aiProfiles.list());return;}
    if(request.url==='/api/ai/profiles'&&request.method==='PUT'){json(response,await aiProfiles.upsert(await bodyJson(request,20000)));return;}
    if(request.url==='/api/ai/profiles/active'&&request.method==='POST'){json(response,await aiProfiles.activate((await bodyJson(request,1000)).id));return;}
    if(request.url==='/api/export/pdf'&&request.method==='POST'){
      const input=await bodyJson(request,40*1024*1024),controller=new AbortController();
      const disconnect=()=>{if(!response.writableEnded)controller.abort();};response.once('close',disconnect);
      try{
        const bytes=await withResource('pdf',resourceSignal=>exportPdf({html:input.html,origin:'http://127.0.0.1:'+request.socket.localPort,signal:resourceSignal}),controller.signal);
        if(response.destroyed)return;
        response.writeHead(200,{'Content-Type':'application/pdf','Content-Disposition':"attachment; filename=\"textbook.pdf\"; filename*=UTF-8''"+encodeURIComponent(pdfFilename(input.title)).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase()),
          'Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(bytes);
      }finally{response.off('close',disconnect);}
      return;
    }
    if(request.url==='/api/tasks/events'&&request.method==='GET'){
      response.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','Connection':'keep-alive'});response.write(': connected\n\n');
      const unsubscribe=tasks.subscribe(job=>{if(!response.destroyed)response.write('data: '+JSON.stringify(job)+'\n\n');});
      const timer=setInterval(()=>{if(!response.destroyed)response.write(': heartbeat\n\n');},20000);request.on('close',()=>{clearInterval(timer);unsubscribe();});return;
    }
    if(request.url==='/api/tasks'&&request.method==='GET'){json(response,{version:1,capabilities:{outlineRestart:true,assessments:true,exerciseReviews:true,libraryStorage:2,lectureBatches:true,lectureConcurrency:2,libraryLocation:true,trash:true,research:true},tasks:await tasks.list()});return;}
    if(await handleResearchRequest(request,response,{library,tasks,json,bodyJson,taskSettings}))return;
    if(request.url==='/api/tasks/explanations'&&request.method==='POST'){
      const input=await bodyJson(request,64000);if(typeof input.bookId!=='string')throw Error('教材编号无效。');
      const book=await library.getBook(input.bookId);if(book.deletedAt)throw Error('教材已移入回收站。');
      const active=(await tasks.list()).filter(job=>job.bookId===book.id&&['queued','running'].includes(job.status));
      if(active.some(job=>['import','outline'].includes(job.kind)||job.kind==='knowledge'&&job.chapterIndex===input.chapterIndex))throw Object.assign(Error('本章正在整理内容，完成后再批量生成讲解。'),{status:409});
      const plan=unitLecturePlan(book,{chapterIndex:input.chapterIndex,unitId:input.unitId,language:input.language||'zh'}),settings=taskSettings(input),runtime={key:typeof input.key==='string'?input.key:''};
      if(plan.inputs.length)await aiProfiles.resolve({...settings,key:runtime.key});
      const batchId=crypto.randomUUID(),jobs=await tasks.enqueueMany('explanation',plan.inputs.map(params=>({...params,settings,batchId,requiresSessionKey:!!runtime.key})),runtime);
      json(response,{tasks:jobs,total:plan.total,skipped:plan.skipped,unitTitle:plan.unitTitle},202);return;
    }
    if(request.url==='/api/tasks'&&request.method==='POST'){
      const input=await bodyJson(request,64000);
      if(!['import','outline','knowledge','explanation','review','figures','assessment','assessment-grade','exercise-grade','graph'].includes(input.kind)||typeof input.bookId!=='string')throw Error('任务参数无效。');
      const book=await library.getBook(input.bookId);if(book.deletedAt)throw Error('教材已移入回收站。');
      const activeBookTasks=(await tasks.list()).filter(job=>job.bookId===input.bookId&&['queued','running'].includes(job.status));
      if(input.kind==='outline'&&input.restart===true&&activeBookTasks.length){
        const existing=activeBookTasks.find(job=>job.kind==='outline');if(existing){json(response,existing,202);return;}
        throw Object.assign(Error('本书有正在进行的任务，请完成后再重新整理章节。'),{status:409});
      }
      if(['knowledge','explanation','review','figures','exercise-grade'].includes(input.kind)&&activeBookTasks.some(job=>['import','outline'].includes(job.kind)))throw Object.assign(Error('本书正在整理章节，请完成后再生成知识点或讲解。'),{status:409});
      if(input.kind==='knowledge'&&activeBookTasks.some(job=>['explanation','review','figures'].includes(job.kind)&&job.chapterIndex===input.chapterIndex))throw Object.assign(Error('本章仍有讲解或核查任务，完成或暂停后再重新整理知识点。'),{status:409});
      const settings=taskSettings(input);
      const params={bookId:input.bookId,settings,restart:input.restart===true,analyze:input.analyze!==false,requiresSessionKey:!!input.key};
      if(['assessment','assessment-grade','graph'].includes(input.kind)){
        if(activeBookTasks.some(job=>['import','outline','knowledge'].includes(job.kind)))throw Object.assign(Error('本书正在整理内容，请完成后再生成测试或分析关系。'),{status:409});
        if(input.kind==='assessment'){
          const test=createAssessment(book,{id:input.assessmentId,scope:input.scope,total:input.total,mode:input.mode,difficulty:input.difficulty,type:input.type,title:input.title,language:input.language});
          params.assessmentId=test.id;params.language=test.settings.language;
          await library.updateBook(book.id,latest=>{latest.assessments||={};if(!latest.assessments[test.id])latest.assessments[test.id]=test;});
        }else if(input.kind==='assessment-grade'){
          const test=book.assessments?.[input.assessmentId];if(!test?.submittedAt)throw Error('请先交卷，再评阅测试。');params.assessmentId=test.id;params.language=test.settings.language;
        }else{
          const catalog=assessmentCatalog(book),allowed=new Set(catalog.nodes.map(node=>node.id));
          if(!Array.isArray(input.nodeIds)||!input.nodeIds.length||input.nodeIds.length>2000||input.nodeIds.some(id=>typeof id!=='string'||!allowed.has(id)))throw Error('请选择有效的图谱范围。');
          params.nodeIds=[...new Set(input.nodeIds)];
        }
      }
      if(['knowledge','explanation','review','figures','exercise-grade'].includes(input.kind)){
        if(!Number.isInteger(input.chapterIndex)||!book.chapters[input.chapterIndex])throw Error('章节不存在。');
        params.chapterIndex=input.chapterIndex;params.chapterTitle=book.chapters[input.chapterIndex].title;params.unitId=input.unitId;
        if(input.kind!=='knowledge'){if(!Number.isInteger(input.lessonIndex)||!book.chapters[input.chapterIndex].lessons[input.lessonIndex])throw Error('知识点不存在。');params.lessonIndex=input.lessonIndex;params.lessonTitle=book.chapters[input.chapterIndex].lessons[input.lessonIndex].title;params.language=input.language==='en'?'en':'zh';}
        if(input.kind==='exercise-grade'){
          const question=book.chapters[params.chapterIndex].lessons[params.lessonIndex].exercises?.[params.language]?.questions?.[input.questionIndex];
          if(!Number.isInteger(input.questionIndex)||!question||question.type!=='short'||typeof question.response!=='string'||!question.response.trim()||exerciseReviewKey(question)!==input.exerciseSignature)throw Error('题目或作答已更新，请重新提交评阅。');
          params.questionIndex=input.questionIndex;params.exerciseSignature=input.exerciseSignature;
        }
        if(input.kind==='review'){
          const lesson=book.chapters[params.chapterIndex].lessons[params.lessonIndex],draft=lesson.explanationDrafts?.[params.language],review=lesson.explanationReviews?.[params.language];
          if(!draft?.publishedAt||!draft.draft||!draft.publicationId||review?.publicationId!==draft.publicationId||input.publicationId&&input.publicationId!==draft.publicationId)throw Error('当前讲解没有可继续的核查，请刷新后再试。');
          params.publicationId=draft.publicationId;params.restart=false;
        }
      }
      json(response,await tasks.enqueue(input.kind,params,{key:typeof input.key==='string'?input.key:''}),202);return;
    }
    const taskAction=request.url.match(/^\/api\/tasks\/([a-f\d-]+)\/(cancel|retry)$/);
    if(taskAction&&request.method==='POST'){
      const input=await bodyJson(request,64000);
      if(taskAction[2]==='retry'){const job=(await tasks.list()).find(job=>job.id===taskAction[1]);if(!job)throw Error('任务不存在。');if(job.kind==='research')await library.getResearchProject(job.projectId);else if((await library.getBook(job.bookId)).deletedAt)throw Object.assign(Error('请先从回收站恢复教材，再继续任务。'),{status:409});}
      const result=taskAction[2]==='cancel'?await tasks.cancel(taskAction[1]):await tasks.retry(taskAction[1],{key:input.key||''});
      if(result.kind==='research'&&result.status==='cancelled')await library.updateResearchProject(result.projectId,project=>{const message=project.messages.find(message=>message.id===result.messageId);if(message&&message.status!=='complete')message.status='paused';});
      json(response,result);return;
    }
    if(request.url==='/api/trash/empty'&&request.method==='POST'){await bodyJson(request,1000);json(response,await trash.empty());return;}
    const bookPath=request.url.match(/^\/api\/library\/([^/?]+)$/);
    if(bookPath&&request.method==='DELETE'){
      const input=await bodyJson(request,1000);if(!Number.isFinite(input.deletedAt)||input.deletedAt<=0)throw Error('回收站状态无效，请刷新后重试。');
      json(response,await trash.remove(decodeURIComponent(bookPath[1]),input.deletedAt));return;
    }
    if(bookPath&&request.method==='GET'){json(response,await library.getBook(decodeURIComponent(bookPath[1])));return;}
    if(request.url==='/api/library?view=summary'&&request.method==='GET'){
      const summaries=await library.listBookSummaries();json(response,{view:'summary',books:summaries.map(item=>item.book),stats:Object.fromEntries(summaries.map(item=>[item.book.id,item.stats])),directory:library.dataDirectory});return;
    }
    const learningPath=request.url.match(/^\/api\/library\/([^/?]+)\?view=learning$/);
    if(learningPath&&request.method==='GET'){json(response,await library.getLearning(decodeURIComponent(learningPath[1])));return;}
    if(request.url==='/api/library'&&request.method==='PATCH'){
      const input=await bodyJson(request);if(typeof input.id!=='string'||!Array.isArray(input.patches)||input.patches.length>10000)throw Error('教材更新参数无效。');
      await library.patchBook(input.id,input.patches);
      if(input.patches.some(patch=>patch.path.length===1&&patch.path[0]==='deletedAt'&&patch.value))for(const task of await tasks.list())if(task.bookId===input.id&&['queued','running'].includes(task.status))await tasks.cancel(task.id);
      json(response,{ok:true});return;
    }
    if (request.url === '/api/library' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ books: await library.listBooks(), directory: library.dataDirectory }));
      return;
    }
    if (request.url === '/api/library' && request.method === 'PUT') {
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 100 * 1024 * 1024) throw new Error('教材数据过大。');
        chunks.push(chunk);
      }
      await library.saveBook(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (request.url.startsWith('/api/source/') && ['GET', 'PUT'].includes(request.method)) {
      const id = decodeURIComponent(request.url.slice('/api/source/'.length));
      if (request.method === 'PUT') {
        await library.writeEncryptedStream('source',id,request,{maxBytes:(Number(process.env.TEXTBOOK_MAX_UPLOAD_MB)||512)*1024*1024});
        response.writeHead(200).end('{"ok":true}');
      } else {
        try {
          await library.withSourceFile(id,async filename=>{
            response.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' });
            await pipeline(createReadStream(filename),response);
          });
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          response.writeHead(404).end();
        }
      }
      return;
    }
    if (request.method === 'POST' && request.url === '/api/ai') {
      const input=await bodyJson(request,16*1024*1024);
      await aiProfiles.adoptLegacy(input);
      const resolved=await aiProfiles.resolve(input);
      let result;activeAIRequests++;
      try{result=await generate(Readable.from([Buffer.from(JSON.stringify(resolved))]),response);}finally{activeAIRequests--;}
      if(response.writableEnded||response.destroyed)return;
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(result));
      return;
    }
    const path = assets.get(request.url) ||
      (/^\/type\/(?:noto-sans-sc|noto-sans-jp|noto-serif-sc)\/(?:index\.css|files\/[a-z0-9-]+\.woff2)$/.test(request.url) &&
        'node_modules/@fontsource-variable/' + request.url.slice('/type/'.length)) ||
      (/^\/ocr-core\/tesseract-core[\w.-]*\.(js|wasm)$/.test(request.url) && 'node_modules/tesseract.js-core/' + request.url.split('/').pop()) ||
      (/^\/fonts\/[\w.-]+\.(woff2?|ttf)$/.test(request.url) && 'node_modules/katex/dist' + request.url) ||
      (/^\/(cmaps|standard_fonts)\/[\w.-]+\.(bcmap|pfb|ttf)$/.test(request.url) && 'node_modules/pdfjs-dist' + request.url);
    if (request.method !== 'GET' || !path) {
      response.writeHead(404).end();
      return;
    }
    const source=projectPath(path),info=await stat(source),etag='"'+applicationVersion+'-'+info.size+'-'+Math.floor(info.mtimeMs)+'"';
    if(request.headers['if-none-match']===etag&&request.url!=='/'){response.writeHead(304,{'ETag':etag,'Cache-Control':'private, no-cache'}).end();return;}
    const type = types[extname(path)] || 'application/octet-stream';
    const gzip=info.size>1024&&/^(?:text\/|application\/javascript)/.test(type)&&/\bgzip\b/.test(request.headers['accept-encoding']||'');
    response.writeHead(200, { 'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type,'ETag':etag,'Cache-Control':request.url==='/'?'no-store':'private, no-cache',...(gzip?{'Content-Encoding':'gzip','Vary':'Accept-Encoding'}:{'Content-Length':info.size}) });
    if(gzip)await pipeline(createReadStream(source),createGzip(),response);else await pipeline(createReadStream(source),response);
  } catch (error) {
    if(response.destroyed||response.writableEnded)return;
    if(response.headersSent){response.destroy();return;}
    response.writeHead(error.status||400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({
      error: error.message, retryable: error.retryable === true, ...(error.code && { code: error.code }),
    }));
  }finally{if(dataRequest)activeDataRequests--;}
}).listen(Number(process.env.PORT || 4173), '127.0.0.1', function () {
  console.log('教材精读 · http://127.0.0.1:' + this.address().port);
});
if(process.env.TEXTBOOK_WEB_USER==='1'){server.requestTimeout=Math.max(15,Number(process.env.TEXTBOOK_UPLOAD_TIMEOUT_MINUTES)||60)*60000;server.headersTimeout=15000;}

