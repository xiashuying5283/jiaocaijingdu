import {createServer,request as proxyRequest} from 'node:http';
import {readFile,mkdir,writeFile,stat,readdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes,createHash} from 'node:crypto';
import {gzipSync,constants} from 'node:zlib';
import {acceptsGzip} from './http-json.mjs';
import {WebAuth} from './web-auth.mjs';
import {UserBackends} from './web-backends.mjs';
import {createResourcePool} from './resource-gate.mjs';
import {projectPath,clientPath} from './project-paths.mjs';

const error=(message,status=400)=>Object.assign(Error(message),{status});
const json=(res,data,status=200)=>{if(!res.destroyed&&!res.writableEnded)res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(JSON.stringify(data));};
async function body(req,limit=4096){let size=0;const parts=[];for await(const chunk of req){size+=chunk.length;if(size>limit)throw error('请求内容过长。',413);parts.push(chunk);}try{return JSON.parse(Buffer.concat(parts).toString());}catch{throw error('请求格式无效。');}}
const cookie=req=>String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('textbook_web='))?.slice(13)||'';
async function diskSize(directory){let bytes=0;try{for(const item of await readdir(directory,{withFileTypes:true})){const name=path.join(directory,item.name);if(item.isDirectory())bytes+=await diskSize(name);else if(item.isFile())bytes+=(await stat(name)).size;}}catch(e){if(e.code!=='ENOENT')throw e;}return bytes;}

export async function startWebServer(env=process.env){
 const index=await readFile(clientPath('index.html'),'utf8');
 const inlineHashes=[...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match=>"'sha256-"+createHash('sha256').update(match[1].replace(/\r\n?/g,'\n')).digest('base64')+"'").join(' ');
 // The website uses device fonts. Keep the desktop document and PDF font
 // bundles intact, without competing with private book downloads on startup.
 const hostedPage=Buffer.from(index.replace(/<link rel="stylesheet" href="\/type\/(?:noto-sans-sc|noto-sans-jp|noto-serif-sc)\/index\.css">\s*/g,''));
 const hostedPageGzip=gzipSync(hostedPage,{level:constants.Z_BEST_SPEED});
 const directory=path.resolve(env.TEXTBOOK_WEB_DATA||projectPath('web-data'));await mkdir(directory,{recursive:true,mode:0o700});
 const publicUrl=env.TEXTBOOK_PUBLIC_URL?new URL(env.TEXTBOOK_PUBLIC_URL):null;
 if(publicUrl&&(!['https:','http:'].includes(publicUrl.protocol)||publicUrl.pathname!=='/'||publicUrl.username||publicUrl.password))throw Error('TEXTBOOK_PUBLIC_URL 必须是网站根地址。');
 const insecure=env.TEXTBOOK_ALLOW_HTTP==='1';
 if(!insecure&&publicUrl?.protocol!=='https:')throw Error('请配置 HTTPS 的 TEXTBOOK_PUBLIC_URL；仅本机测试可使用 TEXTBOOK_ALLOW_HTTP=1。');
 const master=path.join(directory,'server-key.bin');let key;
 try{key=await readFile(master);}catch(e){if(e.code!=='ENOENT')throw e;key=randomBytes(32);await writeFile(master,key,{flag:'wx',mode:0o600});}
 if(key.length!==32)throw Error('服务器书库密钥文件损坏，请恢复备份，不能重新生成。');
 const auth=new WebAuth(path.join(directory,'accounts.sqlite'),{dailyCalls:Number(env.TEXTBOOK_DAILY_AI_CALLS)||0});
 if(!auth.count()){
  if(!env.TEXTBOOK_ADMIN_USERNAME||!env.TEXTBOOK_ADMIN_PASSWORD||/change|replace|请修改/i.test(env.TEXTBOOK_ADMIN_PASSWORD))throw Error('首次启动请设置 TEXTBOOK_ADMIN_USERNAME 和至少 10 位的 TEXTBOOK_ADMIN_PASSWORD。');
  await auth.create({username:env.TEXTBOOK_ADMIN_USERNAME,password:env.TEXTBOOK_ADMIN_PASSWORD,role:'admin'});
 }
 const pool=createResourcePool({ai:Math.max(1,Math.min(32,Number(env.TEXTBOOK_AI_CONCURRENCY)||2)),pdf:Math.max(1,Math.min(8,Number(env.TEXTBOOK_PDF_CONCURRENCY)||1))}),tokens=new Map();
 const resources=createServer(async(req,res)=>{
  try{
   const token=String(req.headers['x-textbook-resource']||''),owner=tokens.get(token);
   if(!owner){json(res,{error:'内部资源认证失败。'},403);return;}
   const data=await body(req);if(typeof data.id!=='string'||data.id.length>100)throw error('资源编号无效。');
   const id=token+':'+data.id;
   if(req.url==='/release'&&req.method==='POST'){pool.release(id);json(res,{ok:true});return;}
   if(req.url!=='/acquire'||req.method!=='POST'||!['ai','pdf'].includes(data.kind))throw error('内部接口不存在。',404);
   const close=()=>pool.release(id);res.once('close',close);
   const result=await pool.acquire(data.kind,id,token,data.background===true);
   if(result===false||res.destroyed)return;
   if(data.kind==='ai')try{auth.consume(owner);}catch(e){pool.release(id);throw e;}
   res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});res.write('{"ok":true}\n');
   const heartbeat=setInterval(()=>{if(!res.destroyed)res.write('\n');},15000);heartbeat.unref();res.once('close',()=>clearInterval(heartbeat));
  }catch(e){json(res,{error:e.message},e.status||400);}
 });
 await new Promise(resolve=>resources.listen(0,'127.0.0.1',resolve));
 const backends=new UserBackends({directory,key,resourceUrl:'http://127.0.0.1:'+resources.address().port,register:(token,id)=>tokens.set(token,id),unregister:(token)=>{tokens.delete(token);pool.releaseOwner(token);},max:Math.max(1,Math.min(64,Number(env.TEXTBOOK_MAX_USER_WORKERS)||4)),env:{...env,TEXTBOOK_MAX_UPLOAD_MB:env.TEXTBOOK_MAX_UPLOAD_MB||'512'}});
 const quotaCache=new Map(),streams=new Map();
 const closeStreams=id=>{for(const stream of streams.get(id)||[])stream.destroy();streams.delete(id);};
 async function checkQuota(user){
  if(!(Number(env.TEXTBOOK_USER_STORAGE_MB)>0)&&!(Number(env.TEXTBOOK_TOTAL_STORAGE_MB)>0))return;
  let cached=quotaCache.get(user.id);if(!cached||Date.now()-cached.at>2000){cached={at:Date.now(),user:await diskSize(path.join(directory,'users',user.id)),total:await diskSize(directory)};quotaCache.set(user.id,cached);}
  if(Number(env.TEXTBOOK_USER_STORAGE_MB)>0&&cached.user>Number(env.TEXTBOOK_USER_STORAGE_MB)*1024*1024||Number(env.TEXTBOOK_TOTAL_STORAGE_MB)>0&&cached.total>Number(env.TEXTBOOK_TOTAL_STORAGE_MB)*1024*1024)throw error('存储空间已达到上限，请先清理回收站或联系管理员。',507);
 }
 const server=createServer(async(req,res)=>{
  const secure=!insecure;
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval' "+inlineHashes+"; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  try{
   const expected=publicUrl?.origin||'http://'+req.headers.host;
   if(publicUrl&&String(req.headers.host).toLowerCase()!==publicUrl.host.toLowerCase())throw error('网站地址无效。',403);
   if(!['GET','HEAD'].includes(req.method)&&req.headers.origin!==expected)throw error('请求来源无效，请从网站页面操作。',403);
   if(req.headers['sec-fetch-site']==='cross-site')throw error('不允许跨站访问。',403);
   const token=cookie(req),user=auth.user(token);
   if(req.url==='/auth/status'&&req.method==='GET'){json(res,{web:true,user,usage:user?auth.usage(user.id):null});return;}
   if(req.url==='/auth/login'&&req.method==='POST'){
    const data=await body(req),ip=env.TEXTBOOK_TRUST_PROXY==='1'?String(req.headers['x-real-ip']||req.socket.remoteAddress):req.socket.remoteAddress;
    const result=await auth.login(data.username,data.password,ip);res.setHeader('Set-Cookie','textbook_web='+result.token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800'+(secure?'; Secure':''));json(res,{ok:true});return;
   }
   if(['/login','/login.html','/login.js','/account.css'].includes(req.url)&&req.method==='GET'){
    if(user&&req.url.startsWith('/login')&&req.url!=='/login.js'){res.writeHead(302,{Location:'/'}).end();return;}
    const file=req.url==='/login'||req.url==='/login.html'?'login.html':req.url.slice(1);res.writeHead(200,{'Content-Type':file.endsWith('.css')?'text/css; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(await readFile(clientPath(file)));return;
   }
   if(!user){if(req.url==='/'&&req.method==='GET'){res.writeHead(302,{Location:'/login'}).end();return;}throw error('请先登录。',401);}
   if(req.url==='/'&&req.method==='GET'){
    const gzip=acceptsGzip(req.headers['accept-encoding']),page=gzip?hostedPageGzip:hostedPage;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Vary':'Accept-Encoding','Content-Length':page.length,...(gzip&&{'Content-Encoding':'gzip'})}).end(page);return;
   }
   if(req.url==='/auth/logout'&&req.method==='POST'){auth.logout(token);closeStreams(user.id);res.setHeader('Set-Cookie','textbook_web=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(secure?'; Secure':''));json(res,{ok:true});return;}
   if(req.url==='/auth/password'&&req.method==='POST'){await auth.change(user.id,await body(req),true);closeStreams(user.id);json(res,{ok:true});return;}
   if(req.url==='/auth/users'){
    if(user.role!=='admin')throw error('需要管理员权限。',403);
    if(req.method==='GET'){json(res,{users:auth.list()});return;}
    const data=await body(req);
    if(req.method==='POST'){json(res,{user:await auth.create(data)},201);return;}
    if(req.method==='PATCH'){if(data.id===user.id)throw error('请在修改密码中管理自己的账号。');await auth.change(data.id,{password:data.password,disabled:data.disabled});closeStreams(data.id);await backends.stop(backends.entries.get(data.id));json(res,{ok:true});return;}
    throw error('不支持此操作。',405);
   }
   if(req.url.startsWith('/auth/'))throw error('账号接口不存在。',404);
   if(req.url.startsWith('/api/desktop/')||req.url.startsWith('/api/storage/')||req.url.startsWith('/api/ai/profiles')&&!['GET','HEAD'].includes(req.method))throw error('此功能由网站管理员管理。',403);
   if(req.method==='PUT'&&req.url.startsWith('/api/source/')){
    const max=(Number(env.TEXTBOOK_MAX_UPLOAD_MB)||512)*1024*1024;if(Number(req.headers['content-length'])>max)throw error('原文件超过网站上传大小限制。',413);
   }
   if(!['GET','HEAD'].includes(req.method)&&!req.url.startsWith('/api/trash/'))await checkQuota(user);
   if(req.method==='POST'&&req.url.startsWith('/api/export/'))await checkQuota(user);
   const entry=await backends.get(user),events=req.url==='/api/tasks/events';
   if(events){if(!streams.has(user.id))streams.set(user.id,new Set());streams.get(user.id).add(res);}
   if(!events){entry.requests++;entry.lastUsed=Date.now();}
   let finished=false;
   const done=()=>{if(finished)return;finished=true;if(events){streams.get(user.id)?.delete(res);}else{entry.requests--;entry.lastUsed=Date.now();}};
   const headers={...req.headers,host:'127.0.0.1:'+entry.port,'x-textbook-internal':entry.token};delete headers.cookie;delete headers['x-textbook-desktop'];delete headers['x-textbook-resource'];delete headers['x-forwarded-for'];delete headers['x-forwarded-proto'];if(headers.origin)headers.origin='http://127.0.0.1:'+entry.port;
   const upstream=proxyRequest({hostname:'127.0.0.1',port:entry.port,path:req.url,method:req.method,headers},reply=>{
    const copied={...reply.headers};delete copied['set-cookie'];delete copied['content-security-policy'];res.writeHead(reply.statusCode,copied);reply.pipe(res);reply.once('error',()=>res.destroy());
   });
   upstream.once('error',()=>{done();if(!res.headersSent)json(res,{error:'资料服务暂时不可用，请稍后刷新。'},503);else res.destroy();});
   res.once('close',()=>{done();upstream.destroy();});res.once('finish',done);req.once('aborted',()=>upstream.destroy());req.pipe(upstream);
  }catch(e){if(!res.headersSent)json(res,{error:e.message},e.status||400);else res.destroy();}
 });
 server.requestTimeout=Math.max(15,Number(env.TEXTBOOK_UPLOAD_TIMEOUT_MINUTES)||60)*60000;server.headersTimeout=15000;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(env.PORT===undefined?3000:Number(env.PORT),env.HOST||'127.0.0.1',resolve);});
 return {server,auth,backends,pool,directory,async close(){await backends.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await new Promise(resolve=>resources.close(resolve));auth.close();}};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 try{
  const running=await startWebServer();console.log('教材精读网站 · http://'+running.server.address().address+':'+running.server.address().port);
  let stopping=false;const stop=async()=>{if(stopping)return;stopping=true;await running.close();process.exit(0);};process.once('SIGTERM',()=>void stop());process.once('SIGINT',()=>void stop());
 }catch(e){console.error(e.message);process.exitCode=1;}
}
