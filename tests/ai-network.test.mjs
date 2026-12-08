import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {parseWindowsProxy,windowsProxyFor,bypassProxy,createAITransport} from '../src/server/ai-network.mjs';

test('Windows enabled, protocol-specific proxies and bypass rules are understood',()=>{
 const settings=parseWindowsProxy('HKEY_CURRENT_USER\\Software\\...\r\n    ProxyEnable    REG_DWORD    0x1\r\n    ProxyServer    REG_SZ    http=127.0.0.1:7897;https=127.0.0.1:7898\r\n    ProxyOverride    REG_SZ    <local>;*.example.test\r\n');
 assert.equal(windowsProxyFor(new URL('https://api.openai.com/v1/responses'),settings),'http://127.0.0.1:7898/');
 assert.equal(windowsProxyFor(new URL('http://api.openai.com'),settings),'http://127.0.0.1:7897/');
 assert.equal(windowsProxyFor(new URL('https://app.example.test'),settings),'');
 assert.equal(windowsProxyFor(new URL('https://api.openai.com'),{...settings,enabled:false}),'');
 assert.equal(windowsProxyFor(new URL('https://api.openai.com'),{enabled:true,server:'127.0.0.1:7897'}),'http://127.0.0.1:7897/');
});

test('bypass entries respect host boundaries, subdomains and optional ports',()=>{
 assert.equal(bypassProxy('https://api.example.test','.example.test'),true);
 assert.equal(bypassProxy('https://otherexample.test','.example.test'),false);
 assert.equal(bypassProxy('https://api.example.test:8443','api.example.test:8443'),true);
 assert.equal(bypassProxy('https://api.example.test','api.example.test:8443'),false);
 assert.equal(bypassProxy('https://api.openai.com','*'),true);
 assert.equal(bypassProxy('http://printer','<local>',{windows:true}),true);
 assert.equal(bypassProxy('https://api.openai.com','*.local',{windows:true}),false);
});

test('system proxy is cached and used for OpenAI without changing domestic or local routes',async()=>{
 const calls=[],agents=[];let reads=0;
 const transport=createAITransport({env:{},platform:'win32',windowsSettings:async()=>{reads++;return {enabled:true,server:'127.0.0.1:7897'};},makeAgent:uri=>{const agent={uri,close:async()=>{}};agents.push(agent);return agent;},fetchRequest:async(url,options)=>{calls.push({url,options});return Response.json({ok:true});}});
 for(const url of ['https://api.openai.com/v1/responses','https://api.openai.com/v1/models','https://api.deepseek.com/chat/completions','http://127.0.0.1:4173/api/library','http://localhost:4173'])await transport.fetch(url,{headers:{Authorization:'Bearer fixture'}});
 assert.equal(reads,1);assert.equal(agents.length,1);assert.equal(calls[0].options.dispatcher,agents[0]);assert.equal(calls[1].options.dispatcher,agents[0]);
 for(const call of calls.slice(2))assert.equal(call.options.dispatcher,undefined);
 assert.equal(calls[0].options.headers.Authorization,'Bearer fixture');await transport.close();
});

test('environment proxy takes precedence and NO_PROXY still bypasses system settings',async()=>{
 const calls=[];
 const transport=createAITransport({env:{https_proxy:'http://proxy.test:8888',HTTPS_PROXY:'http://wrong.test:9999',NO_PROXY:'private.test'},platform:'win32',windowsSettings:async()=>{throw Error('Must not read Windows settings');},makeAgent:uri=>({uri,close:async()=>{}}),fetchRequest:async(url,options)=>{calls.push(options);return Response.json({});}});
 await transport.fetch('https://api.openai.com');await transport.fetch('https://app.private.test');await transport.fetch('http://127.0.0.1:1234');
 assert.equal(calls[0].dispatcher.uri,'http://proxy.test:8888/');assert.equal(calls[1].dispatcher,undefined);assert.equal(calls[2].dispatcher,undefined);await transport.close();
 const bypass=createAITransport({env:{NO_PROXY:'*'},platform:'win32',windowsSettings:async()=>{throw Error('Must bypass');},fetchRequest:async(url,options)=>{assert.equal(options.dispatcher,undefined);return Response.json({});}});
 await bypass.fetch('https://api.openai.com');
});

test('disabled or unavailable Windows proxy keeps direct access; other platforms do not read registry',async()=>{
 for(const configuration of [{platform:'win32',windowsSettings:async()=>({enabled:false,server:'127.0.0.1:7897'})},{platform:'linux',windowsSettings:async()=>{throw Error('No registry');}}]){
  const transport=createAITransport({...configuration,env:{},fetchRequest:async(url,options)=>{assert.equal(options.dispatcher,undefined);return Response.json({});}});
  await transport.fetch('https://api.openai.com');
 }
});

test('connection failures identify timeouts, proxy failures and TLS failures without exposing credentials',async()=>{
 for(const [env,networkCode,expected]of [[{},'UND_ERR_CONNECT_TIMEOUT','AI_NETWORK_TIMEOUT'],[{HTTPS_PROXY:'http://user:secret@proxy.test:8888'},'ECONNREFUSED','AI_PROXY_CONNECTION'],[{},'CERT_HAS_EXPIRED','AI_TLS_ERROR']]){
  let calls=0;const transport=createAITransport({env,platform:'linux',makeAgent:()=>({close:async()=>{}}),fetchRequest:async()=>{calls++;throw Object.assign(Error('sk-sensitive: secret'),{cause:{code:networkCode}});}});
  await assert.rejects(transport.fetch('https://api.openai.com'),error=>error.code===expected&&!/secret|sk-sensitive/.test(error.message));assert.equal(calls,1);await transport.close();
 }
});

test('a real proxy transports a response with native fetch using one upstream request',async t=>{
 const seen=[],upstream=createServer((req,res)=>{seen.push(req.headers.authorization);res.writeHead(200,{'content-type':'text/plain'});res.write('first ');res.end('second');});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 let proxied=0;
 const proxy=createServer((req,res)=>{
  proxied++;const destination=new URL(req.url),out=request({host:'127.0.0.1',port:upstream.address().port,path:destination.pathname,method:req.method,headers:req.headers},incoming=>{res.writeHead(incoming.statusCode,incoming.headers);incoming.pipe(res);});req.pipe(out);
 });
 proxy.on('connect',(req,socket,head)=>{proxied++;const remote=connect(upstream.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);remote.pipe(socket);socket.pipe(remote);});remote.on('error',()=>socket.destroy());socket.on('error',()=>remote.destroy());});
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
 const transport=createAITransport({env:{HTTP_PROXY:'http://127.0.0.1:'+proxy.address().port},platform:'linux'});
 t.after(async()=>{await transport.close();proxy.closeAllConnections();upstream.closeAllConnections();proxy.close();upstream.close();});
 const response=await transport.fetch('http://textbook-proxy.invalid/probe',{headers:{Authorization:'Bearer test-fixture'},signal:AbortSignal.timeout(3000)});
 assert.equal(await response.text(),'first second');assert.equal(proxied,1);assert.deepEqual(seen,['Bearer test-fixture']);
});
