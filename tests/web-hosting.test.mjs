import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startWebServer} from '../src/server/web-server.mjs';
import {createResourcePool} from '../src/server/resource-gate.mjs';
import {createServer} from 'node:http';
import {once} from 'node:events';

test('global resource pool bounds all user backends and removes cancelled/expired owners',async()=>{
 const pool=createResourcePool({ai:2,pdf:1});await pool.acquire('ai','1','first');await pool.acquire('ai','2','second');
 let third=false;const waiting=pool.acquire('ai','3','third').then(()=>third=true);await new Promise(resolve=>setImmediate(resolve));assert.equal(third,false);
 await pool.acquire('pdf','p1','first');let nextPdf=false;const pending=pool.acquire('pdf','p2','second').then(()=>nextPdf=true);pool.releaseOwner('first');await waiting;await pending;assert(third&&nextPdf);assert.equal(pool.stats().active.filter(x=>x.kind==='ai').length,2);assert.equal(pool.stats().active.filter(x=>x.kind==='pdf').length,1);
});

test('two hosted users share the global AI limit and cannot override the server credential or destination',async()=>{
 let active=0,maximum=0;const models=[],keys=[];
 const fake=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;const input=JSON.parse(body);models.push(input.model);keys.push(req.headers.authorization);active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,60));active--;res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({choices:[{message:{content:'offline test response'},finish_reason:'stop'}]}));});
 fake.listen(0,'127.0.0.1');await once(fake,'listening');
 const directory=await mkdtemp(path.join(tmpdir(),'textbook-hosting-ai-'));
 const running=await startWebServer({...process.env,PORT:'0',HOST:'127.0.0.1',TEXTBOOK_ALLOW_HTTP:'1',TEXTBOOK_PUBLIC_URL:'',TEXTBOOK_WEB_DATA:directory,TEXTBOOK_ADMIN_USERNAME:'testadmin',TEXTBOOK_ADMIN_PASSWORD:'correct password 123',TEXTBOOK_AI_PROVIDER:'custom',TEXTBOOK_AI_ENDPOINT:'http://127.0.0.1:'+fake.address().port+'/chat/completions',TEXTBOOK_AI_MODEL:'fixed-server-model',TEXTBOOK_AI_KEY:'fake-server-credential',TEXTBOOK_AI_CONCURRENCY:'2'});
 const base='http://127.0.0.1:'+running.server.address().port;
 const post=(url,data,cookie='')=>fetch(base+url,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(data)});
 const login=async username=>(await post('/auth/login',{username,password:'correct password 123'})).headers.get('set-cookie').split(';')[0];
 try{
  const first=await login('testadmin');assert.equal((await post('/auth/users',{username:'secondreader',password:'correct password 123'},first)).status,201);const second=await login('secondreader');
  const responses=await Promise.all(Array.from({length:6},(_,index)=>post('/api/ai',{prompt:'offline test',model:'client-model',reviewModel:'client-review',endpoint:'http://169.254.169.254/',key:'client-key',maxTokens:1024},index%2?first:second)));
  for(const response of responses){assert.equal(response.status,200);assert.equal((await response.json()).content,'offline test response');}
  assert(maximum<=2);assert.equal(models.length,6);assert(models.every(model=>model==='fixed-server-model'));assert(keys.every(value=>value==='Bearer fake-server-credential'));
  assert.equal(running.pool.stats().active.length,0);
 }finally{await running.close();fake.closeAllConnections();await new Promise(resolve=>fake.close(resolve));await rm(directory,{recursive:true,force:true});}
});

test('hosted login, private libraries, source streaming and managed AI survive isolated backend restart',async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'textbook-hosting-'));
 const running=await startWebServer({...process.env,PORT:'0',HOST:'127.0.0.1',TEXTBOOK_ALLOW_HTTP:'1',TEXTBOOK_PUBLIC_URL:'',TEXTBOOK_WEB_DATA:directory,TEXTBOOK_ADMIN_USERNAME:'testadmin',TEXTBOOK_ADMIN_PASSWORD:'correct password 123',TEXTBOOK_AI_KEY:'not-a-real-paid-key',TEXTBOOK_MAX_USER_WORKERS:'2'});
 const base='http://127.0.0.1:'+running.server.address().port;
 const request=(url,{cookie='',data,method=data===undefined?'GET':'POST',origin=base,...other}={})=>fetch(base+url,{method,headers:{...(cookie&&{Cookie:cookie}),Origin:origin,...(data!==undefined&&{'Content-Type':'application/json'})},...(data!==undefined&&{body:JSON.stringify(data)}),...other});
 const login=async(username,password)=>{const r=await request('/auth/login',{data:{username,password}});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];};
 try{
  assert.equal((await request('/api/library?view=summary')).status,401);
  assert.equal((await request('/auth/register',{data:{username:'bad',password:'anything'}})).status,401);
  const admin=await login('testadmin','correct password 123');
  const document=await request('/',{cookie:admin}),html=await document.text();assert.equal(document.status,200);
  assert(!/href="\/type\/noto-/.test(html),'hosted shell must not fetch large CJK font bundles before a book');
  assert(html.includes('href="/katex.css"'));assert(html.includes('href="/style.css"'));
  assert.equal(running.backends.entries.size,0,'the website shell should not start a private book backend');
  assert.equal((await request('/auth/users',{cookie:admin,origin:'https://attacker.invalid',data:{username:'bad',password:'not acceptable'}})).status,403);
  for(const username of ['readerone','readertwo'])assert.equal((await request('/auth/users',{cookie:admin,data:{username,password:'reader password 123'}})).status,201);
  const first=await login('readerone','reader password 123'),second=await login('readertwo','reader password 123');
  assert.equal((await request('/auth/users',{cookie:first})).status,403);
  const book={id:'only-first-user',name:'Private study material',chapters:[]};
  assert.equal((await request('/api/library',{cookie:first,method:'PUT',data:book})).status,200);
  const privateBook=await request('/api/library/'+book.id,{cookie:second});assert(privateBook.status>=400);assert(!(await privateBook.text()).includes(book.name));
  const profiles=await request('/api/ai/profiles',{cookie:first}).then(r=>r.json());assert.equal(profiles.managed,true);assert(!JSON.stringify(profiles).includes('not-a-real-paid-key'));
  assert.equal((await request('/api/ai/profiles',{cookie:first,method:'PUT',data:{endpoint:'http://127.0.0.1'}})).status,403);
  assert.equal((await request('/api/storage/move',{cookie:first,data:{directory:'/etc'}})).status,403);
  const source=Buffer.from('%PDF-test-original\n'.repeat(2000));
  assert.equal((await fetch(base+'/api/source/'+book.id,{method:'PUT',headers:{Cookie:first,Origin:base,'Content-Type':'application/pdf'},body:source})).status,200);
  const downloaded=await request('/api/source/'+book.id,{cookie:first});assert.equal(downloaded.status,200);assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),source);
  const user=(await request('/auth/status',{cookie:first}).then(r=>r.json())).user;
  await running.backends.stop(running.backends.entries.get(user.id));
  const saved=await request('/api/library/'+book.id,{cookie:first}).then(r=>r.json());assert.equal(saved.name,book.name);
  assert.equal((await request('/ai-contracts.js',{cookie:first})).status,200);
  assert.equal((await request('/web-entry.js',{cookie:first})).status,200);
  const page=await request('/',{cookie:first});assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/sha256-/);
  const entry=running.backends.entries.get(user.id);assert.equal((await fetch('http://127.0.0.1:'+entry.port+'/api/health')).status,403);
  await request('/auth/logout',{cookie:first,data:{}});assert.equal((await request('/api/library?view=summary',{cookie:first})).status,401);
  assert.equal(running.pool.stats().active.length,0);
 }finally{await running.close();await rm(directory,{recursive:true,force:true});}
});
