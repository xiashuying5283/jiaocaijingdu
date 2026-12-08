import {fork} from 'node:child_process';
import {mkdtemp,writeFile,readFile,rm,stat,readdir,lstat,realpath,chmod,rename} from 'node:fs/promises';
import {join,resolve,isAbsolute,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';

const importedFields=['ocrLanguage','importDraft','pdfTextOrigins','pdfTextCache','cover','coverCheckedVersion','chapters','sourceUnits','nativeStructure','nativeOutlineVersion','structureVersion','chapterRulesVersion'];
const bounded=(value,fallback,min,max)=>Number.isFinite(Number(value))?Math.max(min,Math.min(max,Number(value))):fallback;
const failure=(message,code)=>Object.assign(Error(message),{code});
const processStartedAt=Math.floor(Date.now()-process.uptime()*1000);
const workspaceName=/^\.pdf-work-[A-Za-z0-9]{6}$/;
const recoveredRoots=new Map();
const processAlive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='ESRCH'?false:null;}};

async function checkedWorkspace(root,directory){
 const absolute=resolve(directory);
 if(dirname(absolute)!==root||!workspaceName.test(basename(absolute)))throw Error('PDF 临时工作目录超出书库范围。');
 const info=await lstat(absolute);
 if(!info.isDirectory()||info.isSymbolicLink()||await realpath(absolute)!==absolute)throw Error('PDF 临时工作目录不是受控的普通目录。');
 return absolute;
}
async function writeOwner(directory,owner){
 await writeFile(join(directory,'owner.pending'),JSON.stringify(owner),{mode:0o600});
 await rename(join(directory,'owner.pending'),join(directory,'owner.json'));
}

// Only our named, marked directories belonging to a confirmed dead process
// may be recovered. A live PID, an unknown PID status, or a symlink is retained.
// A reused current PID can be identified by a marker predating this process.
export async function cleanupPdfImportWorkspaces(dataDirectory,{isProcessAlive=processAlive,pid=process.pid,startedAt=processStartedAt}={}){
 if(!isAbsolute(dataDirectory||''))throw Error('PDF 导入路径无效。');
 const root=await realpath(dataDirectory);let removed=0;
 for(const entry of await readdir(root,{withFileTypes:true})){
  if(!workspaceName.test(entry.name)||!entry.isDirectory()||entry.isSymbolicLink())continue;
  const directory=join(root,entry.name);let owner;
  try{
   await checkedWorkspace(root,directory);
   const marker=join(directory,'owner.json'),info=await lstat(marker);
   if(!info.isFile()||info.isSymbolicLink()||info.size>1024)continue;
   owner=JSON.parse(await readFile(marker,'utf8'));
  }catch{continue;}
  if(owner?.version!==1||owner.kind!=='pdf-import'||!Number.isSafeInteger(owner.pid)||owner.pid<1||!Number.isFinite(owner.createdAt)||owner.createdAt<1)continue;
  if(owner.childPid!==undefined&&(!Number.isSafeInteger(owner.childPid)||owner.childPid<1))continue;
  const previousCurrentPid=owner.pid===pid&&owner.createdAt<startedAt;
  if(!previousCurrentPid&&isProcessAlive(owner.pid)!==false)continue;
  if(Number.isSafeInteger(owner.childPid)&&owner.childPid>0&&isProcessAlive(owner.childPid)!==false)continue;
  await rm(await checkedWorkspace(root,directory),{recursive:true,force:true});removed++;
 }
 return removed;
}

// The caller holds the application's global PDF/OCR gate. Only JSON state is
// exchanged here; the large PDF remains on disk and is opened by this child.
export async function importPdfInProcess(target,{sourcePath,dataDirectory,save,report=()=>{},onPageProgress=()=>{},signal,
 heapMb=768,maxRssMb=1536,timeoutMs=7_200_000,idleTimeoutMs=180_000,forkProcess=fork,childModule=new URL('./pdf-import-child.mjs',import.meta.url)}={}){
 signal?.throwIfAborted();
 if(!isAbsolute(sourcePath||'')||!isAbsolute(dataDirectory||''))throw Error('PDF 导入路径无效。');
 if(!(await stat(sourcePath)).isFile())throw Error('PDF 原文件不存在。');
 heapMb=Math.floor(bounded(heapMb,768,128,2048));maxRssMb=bounded(maxRssMb,1536,128,3072);
 timeoutMs=bounded(timeoutMs,7_200_000,1000,43_200_000);idleTimeoutMs=bounded(idleTimeoutMs,180_000,1000,600_000);
 const root=await realpath(dataDirectory);
 if(!recoveredRoots.has(root))recoveredRoots.set(root,cleanupPdfImportWorkspaces(root).catch(error=>{recoveredRoots.delete(root);throw error;}));
 await recoveredRoots.get(root);
 const directory=await mkdtemp(join(root,'.pdf-work-'));await chmod(directory,0o700);
 const owner={version:1,kind:'pdf-import',pid:process.pid,createdAt:Date.now(),processStartedAt};
 let child,watchdog,killTimer,stoppedError,completed=false,exited=false,lastActivity=Date.now(),writes=Promise.resolve(),ownerWrite=Promise.resolve();
 const startedAt=Date.now();
 const stop=error=>{
  if(stoppedError)return;stoppedError=error;
  if(child&&!child.killed){try{child.send({type:'cancel'},()=>{});}catch{}killTimer=setTimeout(()=>child.kill('SIGKILL'),2000);killTimer.unref();}
 };
 const abort=()=>stop(failure('PDF 导入已停止，已保存的页面保留。','TASK_CANCELLED'));
 try{
  await writeOwner(directory,owner);
  const state=Object.fromEntries(['id','name','sourceFilename',...importedFields].filter(field=>Object.hasOwn(target,field)).map(field=>[field,target[field]]));
  await writeFile(join(directory,'input.json'),JSON.stringify({sourcePath:resolve(sourcePath),dataDirectory:resolve(dataDirectory),target:state}),{mode:0o600});
  const environment=Object.fromEntries(Object.entries(process.env).filter(([name])=>name!=='NODE_OPTIONS'&&!/(?:key|token|secret|password)/i.test(name)));
  child=forkProcess(fileURLToPath(childModule),[directory],{execArgv:['--max-old-space-size='+heapMb],windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],env:environment});
  if(Number.isSafeInteger(child.pid)){owner.childPid=child.pid;ownerWrite=writeOwner(directory,owner).catch(error=>stop(error));}
  // Avoid unbounded native-library diagnostics buffering. Content is never
  // returned in an API error, particularly after an out-of-memory termination.
  child.stderr?.resume();
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  await new Promise((resolveJob,rejectJob)=>{
   child.on('message',message=>{
    try{
    if(message?.type==='heartbeat'){
     if(message.rss>maxRssMb*1024*1024)stop(failure('PDF 导入达到内存上限，已保存进度，可稍后继续。','PDF_IMPORT_MEMORY_LIMIT'));
     return;
    }
    lastActivity=Date.now();
    if(message?.type==='report'&&typeof message.detail==='string')report(message.detail);
    if(message?.type==='progress')onPageProgress(message.progress);
    if(message?.type==='checkpoint'){
     writes=writes.then(async()=>{
      const checkpoint=JSON.parse(await readFile(join(directory,'checkpoint.json'),'utf8'));
      if(checkpoint.id!==target.id)throw Error('PDF 导入检查点不属于当前教材。');
      for(const field of importedFields){if(Object.hasOwn(checkpoint,field))target[field]=checkpoint[field];else delete target[field];}
      await save(target);
      if(child.connected)child.send({type:'ack',sequence:message.sequence},()=>{});
     }).catch(error=>stop(error));
    }
    if(message?.type==='complete')completed=true;
    if(message?.type==='error')stop(failure(message.message||'PDF 导入失败，已保存的页面保留。',message.code||'PDF_IMPORT_FAILED'));
    }catch(error){stop(error);}
   });
   child.once('error',error=>{stoppedError||=error;});
   child.once('close',()=>{exited=true;void writes.then(()=>stoppedError?rejectJob(stoppedError):completed?resolveJob():rejectJob(failure('PDF 导入进程已退出，已保存的页面保留。','PDF_IMPORT_PROCESS_EXIT')));});
   watchdog=setInterval(()=>{
    if(Date.now()-startedAt>timeoutMs)stop(failure('PDF 导入超过本次时限，已保存进度，可继续导入。','PDF_IMPORT_TIMEOUT'));
    else if(Date.now()-lastActivity>idleTimeoutMs)stop(failure('当前 PDF 页面处理超时，已保存的页面保留。','PDF_IMPORT_PAGE_TIMEOUT'));
   },1000);watchdog.unref();
  });
 }finally{
  signal?.removeEventListener('abort',abort);clearInterval(watchdog);clearTimeout(killTimer);
  if(child&&!exited){child.kill('SIGKILL');await new Promise(resolveExit=>child.once('close',resolveExit));}
  await writes;await ownerWrite;await rm(await checkedWorkspace(root,directory),{recursive:true,force:true});
 }
}
