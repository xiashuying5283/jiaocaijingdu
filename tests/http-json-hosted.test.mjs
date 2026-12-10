import test from 'node:test';
import assert from 'node:assert/strict';
import {get} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {startWebServer} from '../src/server/web-server.mjs';

function rawGet(url,headers){return new Promise((resolve,reject)=>{
 const request=get(url,{headers},response=>{const parts=[];response.on('data',part=>parts.push(part));response.once('error',reject);response.once('end',()=>resolve({status:response.statusCode,headers:response.headers,bytes:Buffer.concat(parts)}));});request.once('error',reject);
});}

test('hosted single-book and library JSON are compressed once, while task SSE remains immediately readable',async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'textbook-json-gzip-'));
 const running=await startWebServer({...process.env,PORT:'0',HOST:'127.0.0.1',TEXTBOOK_ALLOW_HTTP:'1',TEXTBOOK_PUBLIC_URL:'',TEXTBOOK_WEB_DATA:directory,TEXTBOOK_ADMIN_USERNAME:'testadmin',TEXTBOOK_ADMIN_PASSWORD:'offline test password 123',TEXTBOOK_AI_KEY:'unused-offline-key'});
 const base='http://127.0.0.1:'+running.server.address().port,controller=new AbortController();
 try{
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({username:'testadmin',password:'offline test password 123'})});
  assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
  const book={id:'isolated-gzip-book',name:'Compression fixture',pdfTextOrigins:{1:{mode:'native'}},pdfTextCache:{outline:[{title:'Chapter 1',page:1}],pages:{1:{data:'retained-hidden-cache'}}},chapters:[{title:'Chapter 1',units:Array(100).fill('教材原文と数式 $x^2=1$。'.repeat(250)),lessons:[{title:'Point',text:'讲解内容。'.repeat(300)}]}]};
  const saved=await fetch(base+'/api/library',{method:'PUT',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(book)});assert.equal(saved.status,200);
  for(const route of ['/api/library/'+book.id,'/api/library']){
   const compressed=await rawGet(base+route,{Cookie:cookie,'Accept-Encoding':'gzip'});
   assert.equal(compressed.status,200);assert.equal(compressed.headers['content-encoding'],'gzip');assert.match(compressed.headers.vary,/Accept-Encoding/i);assert.equal(compressed.headers['cache-control'],route.endsWith(book.id)?'private, no-cache':'no-store');
   const value=JSON.parse(gunzipSync(compressed.bytes).toString()),received=route.endsWith(book.id)?value:value.books[0];assert.equal(received.id,book.id);assert.deepEqual(received.chapters[0].units,book.chapters[0].units);
   if(route.endsWith(book.id))assert.match(compressed.headers['server-timing'],/^book-read;dur=\d+\.\d$/);
  }
  const readerRoute=base+'/api/library/'+book.id+'?view=reader',readerResponse=await rawGet(readerRoute,{Cookie:cookie,'Accept-Encoding':'gzip'});
  const projected=JSON.parse(gunzipSync(readerResponse.bytes));assert.equal(projected.pdfTextOrigins,undefined);assert.equal(projected.pdfTextCache.pages,undefined);assert.deepEqual(projected.pdfTextCache.outline,book.pdfTextCache.outline);
  assert.match(readerResponse.headers.vary,/Cookie/i);const etag=readerResponse.headers.etag;
  const cached=await rawGet(readerRoute,{Cookie:cookie,'If-None-Match':etag,'Accept-Encoding':'gzip'});assert.equal(cached.status,304);assert.equal(cached.bytes.length,0);assert.equal(cached.headers.etag,etag);
  const denied=await rawGet(readerRoute,{'If-None-Match':etag});assert.equal(denied.status,401);assert.equal(denied.headers.etag,undefined,'authentication must run before conditional cache handling');
  const patch=await fetch(base+'/api/library',{method:'PATCH',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({id:book.id,patches:[{path:['favorite'],missing:true,value:true}]})});assert.equal(patch.status,200);
  const changed=await rawGet(readerRoute,{Cookie:cookie,'If-None-Match':etag,'Accept-Encoding':'gzip'});assert.equal(changed.status,200);assert.notEqual(changed.headers.etag,etag);assert.equal(JSON.parse(gunzipSync(changed.bytes)).favorite,true);
  const identity=await rawGet(base+'/api/library/'+book.id,{Cookie:cookie,'Accept-Encoding':'gzip;q=0'});assert.equal(identity.headers['content-encoding'],undefined);assert.equal(JSON.parse(identity.bytes).id,book.id);
  const stream=await fetch(base+'/api/tasks/events',{headers:{Cookie:cookie,'Accept-Encoding':'gzip'},signal:controller.signal});assert.equal(stream.status,200);assert.match(stream.headers.get('content-type'),/^text\/event-stream/);assert.equal(stream.headers.get('content-encoding'),null);
  const reader=stream.body.getReader(),first=await reader.read();assert.match(new TextDecoder().decode(first.value),/: connected/);controller.abort();await reader.cancel().catch(()=>{});
 }finally{controller.abort();await running.close();await rm(directory,{recursive:true,force:true});}
});
