import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ProxyAgent} from 'undici';

const runFile=promisify(execFile);
const internetSettings='HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const loopback=host=>host==='localhost'||host.endsWith('.localhost')||host==='[::1]'||/^127\./.test(host);

export function parseWindowsProxy(text){
 const value=name=>new RegExp('^\\s*'+name+'\\s+REG_\\w+\\s+(.+)$','mi').exec(text)?.[1].trim()||'';
 return {enabled:/^(?:0x)?0*1$/i.test(value('ProxyEnable')),server:value('ProxyServer'),bypass:value('ProxyOverride')};
}

async function readWindowsProxy(){
 try{
  const {stdout}=await runFile('reg.exe',['query',internetSettings],{windowsHide:true,timeout:2000,maxBuffer:64*1024,encoding:'utf8'});
  return parseWindowsProxy(stdout);
 }catch{return {enabled:false,server:'',bypass:''};}
}

export function bypassProxy(destination,list,{windows=false}={}){
 const url=destination instanceof URL?destination:new URL(destination),host=url.hostname.toLowerCase();
 const port=url.port||(url.protocol==='https:'?'443':'80');
 return String(list||'').toLowerCase().split(windows?/[;\s]+/:/[,\s]+/).filter(Boolean).some(entry=>{
  if(entry==='*')return true;
  if(entry==='<local>')return !host.includes('.')||loopback(host);
  if(entry.includes('://')){try{entry=new URL(entry).host;}catch{return false;}}
  const match=/^(.*):(\d+)$/.exec(entry);
  if(match){if(match[2]!==port)return false;entry=match[1];}
  if(entry===host)return true;
  if(windows){const pattern=entry.replace(/[.+?^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*');return new RegExp('^'+pattern+'$').test(host);}
  entry=entry.replace(/^\*?\./,'');
  return host===entry||host.endsWith('.'+entry);
 });
}

function normalizeProxy(value){
 const url=new URL(value.includes('://')?value:'http://'+value);
 if(!['http:','https:','socks:','socks5:'].includes(url.protocol))throw Error('代理地址协议不受支持，请检查网络代理配置。');
 return url.href;
}

export function windowsProxyFor(destination,settings){
 if(!settings?.enabled||!settings.server||bypassProxy(destination,settings.bypass,{windows:true}))return '';
 const scheme=destination.protocol.slice(0,-1),parts=settings.server.split(';').map(part=>part.trim()).filter(Boolean);
 if(!parts.some(part=>part.includes('=')))return normalizeProxy(parts[0]);
 const proxies=Object.fromEntries(parts.filter(part=>part.includes('=')).map(part=>{const index=part.indexOf('=');return [part.slice(0,index).toLowerCase(),part.slice(index+1)];}));
 const value=proxies[scheme]||proxies.http||proxies.socks&&'socks5://'+proxies.socks;
 return value?normalizeProxy(value):'';
}

function connectionError(error,proxy,signal){
 const code=error.cause?.code||error.code||error.cause?.errors?.[0]?.code||'';
 const certificate=/CERT|TLS/.test(code);
 const timedOut=signal?.aborted||/TIMEOUT|TIMEDOUT/.test(code);
 const message=certificate?'AI 服务证书校验失败，请检查系统时间或代理证书。':
  signal?.aborted?'AI 请求已取消或超时。':
  proxy?'无法通过已配置的代理连接 AI 服务，请检查代理程序和连接状态。':
  timedOut?'AI 服务连接超时，请检查网络连接或系统代理。':
  /ENOTFOUND|EAI_AGAIN/.test(code)?'无法解析 AI 服务地址，请检查服务地址或网络。':'无法连接 AI 服务，请检查网络连接。';
 return Object.assign(Error(message),{code:certificate?'AI_TLS_ERROR':proxy?'AI_PROXY_CONNECTION':timedOut?'AI_NETWORK_TIMEOUT':'AI_NETWORK_ERROR',retryable:!certificate&&!signal?.aborted});
}

export function createAITransport({env=process.env,platform=process.platform,windowsSettings=readWindowsProxy,fetchRequest=(...args)=>globalThis.fetch(...args),makeAgent=uri=>new ProxyAgent(uri),now=Date.now}={}){
 const agents=new Map();let cached,pending,expires=0;
 async function systemSettings(){
  if(cached&&now()<expires)return cached;
  if(!pending)pending=Promise.resolve().then(windowsSettings).then(value=>{cached=value;expires=now()+15000;return value;}).finally(()=>{pending=undefined;});
  return pending;
 }
 async function proxyFor(destination){
  if(loopback(destination.hostname)||bypassProxy(destination,env.no_proxy??env.NO_PROXY))return '';
  const http=env.http_proxy??env.HTTP_PROXY,https=env.https_proxy??env.HTTPS_PROXY,all=env.all_proxy??env.ALL_PROXY;
  if(http||https||all){
   const selected=(destination.protocol==='https:'?https||http:http)||all;
   return selected?normalizeProxy(selected):'';
  }
  // Keep existing domestic provider routes. OpenAI follows the user's Windows proxy.
  if(platform==='win32'&&destination.hostname==='api.openai.com')return windowsProxyFor(destination,await systemSettings());
  return '';
 }
 return {
  async fetch(destination,options={}){
   const url=destination instanceof URL?destination:new URL(destination),proxy=await proxyFor(url);
   let dispatcher;
   if(proxy){if(!agents.has(proxy))agents.set(proxy,makeAgent(proxy));dispatcher=agents.get(proxy);}
   try{return await fetchRequest(url,{...options,...dispatcher&&{dispatcher}});}
   catch(error){throw connectionError(error,proxy,options.signal);}
  },
  async close(){await Promise.all([...agents.values()].map(agent=>agent.close()));agents.clear();},
 };
}

const transport=createAITransport();
export const fetchAI=(destination,options)=>transport.fetch(destination,options);
