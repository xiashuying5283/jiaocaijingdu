import {spawn} from 'node:child_process';
import {randomBytes,createHmac} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {projectRoot,projectPath} from './project-paths.mjs';

export class UserBackends{
 constructor({directory,key,resourceUrl,register,unregister,max=4,idleMs=10*60000,env=process.env}){
  Object.assign(this,{directory,key,resourceUrl,register,unregister,max,idleMs,env});this.entries=new Map();this.closed=false;this.allocations=Promise.resolve();
  this.timer=setInterval(()=>void this.sweep().catch(()=>{}),60000);this.timer.unref();
 }
 async get(user){
  const result=this.allocations.then(()=>this.allocate(user));this.allocations=result.catch(()=>{});return result;
 }
 async allocate(user){
  if(this.closed)throw Object.assign(Error('网站正在重启，请稍后刷新。'),{status:503});
  const existing=this.entries.get(user.id);if(existing?.stopping)throw Object.assign(Error('资料服务正在重新加载，请稍后刷新。'),{status:503});if(existing)return existing.ready;
  if(this.entries.size>=this.max){
   const idle=[...this.entries.values()].filter(x=>!x.requests&&x.started).sort((a,b)=>a.lastUsed-b.lastUsed);
   for(const entry of idle)if(!await this.busy(entry)){await this.stop(entry);break;}
   if(this.entries.size>=this.max)throw Object.assign(Error('服务器正在处理其他任务，请稍后刷新。'),{status:503});
  }
  const entry={id:user.id,token:randomBytes(32).toString('hex'),requests:0,lastUsed:Date.now(),started:false};
  this.entries.set(user.id,entry);entry.ready=this.start(entry);return entry.ready;
 }
 async start(entry){
  try{
   const directory=path.join(this.directory,'users',entry.id);await mkdir(directory,{recursive:true,mode:0o700});
   this.register(entry.token,entry.id);
   const env={...this.env,PORT:'0',TEXTBOOK_WEB_USER:'1',TEXTBOOK_DATA_DIR:path.join(directory,'library'),TEXTBOOK_CONFIG_DIR:path.join(directory,'config'),TEXTBOOK_INTERNAL_TOKEN:entry.token,TEXTBOOK_DESKTOP_TOKEN:entry.token,TEXTBOOK_LIBRARY_KEY:createHmac('sha256',this.key).update('library:'+entry.id).digest('hex'),TEXTBOOK_RESOURCE_URL:this.resourceUrl,TEXTBOOK_RESOURCE_TOKEN:entry.token};
   delete env.NODE_OPTIONS;delete env.TEXTBOOK_ADMIN_PASSWORD;
   const child=spawn(process.execPath,['--max-old-space-size=256',projectPath('src','server','server.mjs')],{cwd:projectRoot,env,windowsHide:true,stdio:['ignore','pipe','pipe']});entry.child=child;
   let log='',settled=false;
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(Error('用户资料服务启动超时。')),20000);
    const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);if(error)reject(error);else resolve();};
    child.stdout.on('data',chunk=>{log=(log+chunk).slice(-4096);const match=log.match(/http:\/\/127\.0\.0\.1:(\d+)/);if(match){entry.port=Number(match[1]);finish();}});
    child.stderr.on('data',chunk=>{entry.errorLog=(String(entry.errorLog||'')+chunk).slice(-2000);});
    child.once('error',finish);child.once('exit',()=>{finish(Error('用户资料服务启动失败，请管理员检查运行日志。'));this.remove(entry);});
   });
   entry.started=true;return entry;
  }catch(error){entry.child?.kill();this.remove(entry);throw Object.assign(error,{status:503});}
 }
 remove(entry){if(this.entries.get(entry.id)===entry)this.entries.delete(entry.id);this.unregister(entry.token,entry.id);}
 async busy(entry){
  if(!entry.started||entry.requests)return true;
  try{const r=await fetch('http://127.0.0.1:'+entry.port+'/api/desktop/status',{headers:{'x-textbook-internal':entry.token,'x-textbook-desktop':entry.token},signal:AbortSignal.timeout(3000)});return !r.ok||(await r.json()).busy;}catch{return true;}
 }
 async stop(entry){
  if(!entry)return;entry.stopping=true;
  if(entry.started)try{await fetch('http://127.0.0.1:'+entry.port+'/api/desktop/stop',{method:'POST',headers:{'x-textbook-internal':entry.token,'x-textbook-desktop':entry.token},signal:AbortSignal.timeout(15000)});}catch{}
  const exited=async timeout=>{if(!entry.child||entry.child.exitCode!==null)return true;return new Promise(resolve=>{const done=()=>{clearTimeout(timer);resolve(true);},timer=setTimeout(()=>{entry.child.off('exit',done);resolve(false);},timeout);entry.child.once('exit',done);});};
  if(!await exited(2000)){entry.child.kill('SIGTERM');if(!await exited(3000)){entry.child.kill('SIGKILL');if(!await exited(3000))throw Error('用户服务未退出，暂不释放资源。');}}
  this.remove(entry);
 }
 async sweep(){for(const entry of this.entries.values())if(entry.started&&!entry.requests&&Date.now()-entry.lastUsed>this.idleMs&&!await this.busy(entry))await this.stop(entry);}
 async close(){this.closed=true;clearInterval(this.timer);await Promise.allSettled([...this.entries.values()].map(entry=>this.stop(entry)));}
}
