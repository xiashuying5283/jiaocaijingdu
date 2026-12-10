import test from 'node:test';
import assert from 'node:assert/strict';
import {Writable,PassThrough,pipeline} from 'node:stream';
import {finished} from 'node:stream/promises';
import {gunzipSync} from 'node:zlib';
import {acceptsGzip,sendJson,sendBookJson} from '../src/server/http-json.mjs';

class Response extends Writable{
 constructor({slow=false}={}){super();this.headers=new Map();this.parts=[];this.slow=slow;this.headersSent=false;}
 setHeader(name,value){this.headers.set(name.toLowerCase(),value);}
 getHeader(name){return this.headers.get(name.toLowerCase());}
 removeHeader(name){this.headers.delete(name.toLowerCase());}
 writeHead(status){this.statusCode=status;this.headersSent=true;return this;}
 _write(chunk,_encoding,done){this.parts.push(Buffer.from(chunk));if(this.slow)setImmediate(done);else done();}
 bytes(){return Buffer.concat(this.parts);}
}
const request=(encoding='gzip',method='GET')=>({method,headers:{'accept-encoding':encoding}});
const responseJson=response=>JSON.parse((response.getHeader('content-encoding')==='gzip'?gunzipSync(response.bytes()):response.bytes()).toString());

test('gzip negotiation respects explicit refusals, wildcard fallback and quality weights',()=>{
 for(const header of [undefined,'','br','gzip;q=0','gzip ; q=0, *;q=1','gzip;q=invalid','gzip;q=1.1'])assert.equal(acceptsGzip(header),false,String(header));
 for(const header of ['gzip','br, gzip, deflate','GZip ; Q=0.5','*;q=0.6','gzip;q=0.1,*;q=0'])assert.equal(acceptsGzip(header),true,header);
});

test('large book JSON is serialized once, gzip encoded and unchanged after decompression',async()=>{
 let serializations=0;
 const book={id:'isolated-compression-fixture',chapters:Array.from({length:80},(_,index)=>({title:'Chapter '+index,units:['教材文字、公式 $x^2+y^2=1$。'.repeat(500)],lessons:[]}))};
 const value={toJSON(){serializations++;return book;}},response=new Response();
 sendJson(request(),response,value);await finished(response);
 assert.equal(serializations,1);assert.equal(response.statusCode,200);assert.equal(response.getHeader('content-encoding'),'gzip');
 assert.equal(response.getHeader('content-length'),undefined);assert.equal(response.getHeader('cache-control'),'no-store');assert.equal(response.getHeader('vary'),'Accept-Encoding');
 assert.deepEqual(responseJson(response),book);
 assert(response.bytes().length<Buffer.byteLength(JSON.stringify(book))*.2,'representative repeated textbook text should transfer substantially fewer bytes');
});

test('small responses and clients refusing gzip receive valid identity JSON with the correct UTF-8 byte length',async()=>{
 for(const [encoding,value]of [['gzip',{ok:true}],['gzip;q=0, *;q=1',{text:'汉语かな🙂'.repeat(3000)}],['',{text:'原文'.repeat(5000)}]]){
  const response=new Response();response.setHeader('Vary','Origin');sendJson(request(encoding),response,value,202);await finished(response);
  assert.equal(response.statusCode,202);assert.equal(response.getHeader('content-encoding'),undefined);assert.equal(response.getHeader('content-length'),response.bytes().length);assert.deepEqual(responseJson(response),value);assert.equal(response.getHeader('vary'),'Origin, Accept-Encoding');
 }
});

test('bounded gzip input chunks preserve supplementary Unicode characters across their boundaries',async()=>{
 for(let offset=65524;offset<=65538;offset++){
  const value={text:'a'.repeat(offset)+'🙂𠮷漢字かな'.repeat(30)},response=new Response();
  sendJson(request(),response,value);await finished(response);assert.deepEqual(responseJson(response),value);
 }
});

test('book read timing is available before transfer and survives gzip forwarding without exposing an identifier',async()=>{
 let release;const loaded=new Promise(resolve=>release=resolve),response=new Response(),value={text:'read fixture '.repeat(5000)};
 const sending=sendBookJson(request(),response,()=>loaded);
 assert.equal(response.headersSent,false);release(value);await sending;await finished(response);
 assert.match(response.getHeader('server-timing'),/^book-read;dur=\d+\.\d$/);assert.deepEqual(responseJson(response),value);
 // The hosted gateway forwards encoded bytes with node:http rather than fetch,
 // so no second serializer, compressor or transparent decoder is involved.
 const forwarded=new Response();for(const [name,header]of response.headers)forwarded.setHeader(name,header);forwarded.writeHead(200);
 const source=new PassThrough();pipeline(source,forwarded,()=>{});source.end(response.bytes());await finished(forwarded);
 assert.deepEqual(forwarded.bytes(),response.bytes());assert.deepEqual(responseJson(forwarded),value);assert.equal(forwarded.getHeader('server-timing'),response.getHeader('server-timing'));
});

test('HEAD and bodyless statuses end without a compressed body',async()=>{
 for(const [method,status]of [['HEAD',200],['GET',204],['GET',304]]){
  const response=new Response();sendJson(request('gzip',method),response,{text:'fixture'.repeat(2000)},status);await finished(response);
  assert.equal(response.bytes().length,0);assert.equal(response.getHeader('content-encoding'),undefined);
 }
});

test('conditional single-book replies preserve private cache headers and return a bodyless timed 304',async()=>{
 const response=new Response();
 await sendBookJson(request(),response,async()=>({etag:'W/"private-book-reader-v1"',notModified:true}),{conditional:true});await finished(response);
 assert.equal(response.statusCode,304);assert.equal(response.bytes().length,0);assert.equal(response.getHeader('cache-control'),'private, no-cache');assert.equal(response.getHeader('etag'),'W/"private-book-reader-v1"');
 assert.match(response.getHeader('server-timing'),/^book-read;dur=\d+\.\d$/);assert.match(response.getHeader('vary'),/Cookie/);assert.match(response.getHeader('vary'),/Accept-Encoding/);assert.equal(response.getHeader('content-encoding'),undefined);
});

test('a client disconnect tears down the gzip pipeline without an unhandled rejection',async()=>{
 const response=new Response({slow:true});
 const done=finished(response).catch(error=>error);
 sendJson(request(),response,{text:'cancel compression '.repeat(200000)});response.destroy();
 assert(await done instanceof Error);await new Promise(resolve=>setImmediate(resolve));
});
