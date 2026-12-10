import {Readable,pipeline} from 'node:stream';
import {createGzip,constants} from 'node:zlib';

const minimumGzipBytes=8*1024;

export function acceptsGzip(value){
 let gzip,wildcard;
 for(const entry of String(value||'').split(',')){
  const [name,...parameters]=entry.trim().toLowerCase().split(';');
  if(!['gzip','*'].includes(name.trim()))continue;
  const parameter=parameters.map(part=>part.trim()).find(part=>/^q\s*=/.test(part));
  const quality=parameter===undefined?1:Number(parameter.replace(/^q\s*=\s*/,''));
  const accepted=Number.isFinite(quality)&&quality>=0&&quality<=1?quality:0;
  if(name.trim()==='gzip')gzip=accepted;else wildcard=accepted;
 }
 return (gzip??wildcard??0)>0;
}

function varyEncoding(response){
 const values=String(response.getHeader('Vary')||'').split(',').map(value=>value.trim()).filter(Boolean);
 if(!values.some(value=>value==='*'||value.toLowerCase()==='accept-encoding'))values.push('Accept-Encoding');
 response.setHeader('Vary',values.join(', '));
}

// Keep only the serialized JSON and bounded encoder/zlib buffers. Splitting at
// Unicode scalar boundaries avoids a second full-size UTF-8 Buffer for a book.
function* chunks(text){
 for(let start=0;start<text.length;){
  let end=Math.min(start+64*1024,text.length);
  const last=text.charCodeAt(end-1);if(end<text.length&&last>=0xd800&&last<=0xdbff)end--;
  yield text.slice(start,end);start=end;
 }
}

// This is a JSON writer, not response middleware: SSE, AI deltas, PDF files and
// already encoded upstream responses keep their existing streaming paths.
export function sendJson(request,response,value,status=200){
 if(response.destroyed||response.writableEnded)return response;
 response.setHeader('Content-Type','application/json; charset=utf-8');
 if(!response.getHeader('Cache-Control'))response.setHeader('Cache-Control','no-store');
 varyEncoding(response);
 if(status===204||status===304){response.removeHeader('Content-Length');response.writeHead(status);return response.end();}
 const body=JSON.stringify(value)??'null',length=Buffer.byteLength(body);
 const gzip=request?.method!=='HEAD'&&length>=minimumGzipBytes&&acceptsGzip(request?.headers?.['accept-encoding']);
 if(!gzip){response.setHeader('Content-Length',length);response.writeHead(status);return response.end(request?.method==='HEAD'?undefined:body);}
 response.removeHeader('Content-Length');response.setHeader('Content-Encoding','gzip');response.writeHead(status);
 pipeline(Readable.from(chunks(body),{objectMode:false}),createGzip({level:constants.Z_BEST_SPEED}),response,error=>{if(error&&!response.destroyed)response.destroy(error);});
 return response;
}

export async function sendBookJson(request,response,readBook,{conditional=false}={}){
 const started=performance.now(),book=await readBook();
 if(response.destroyed||response.writableEnded)return response;
 response.setHeader('Server-Timing','book-read;dur='+Math.max(0,performance.now()-started).toFixed(1));
 if(conditional){
  response.setHeader('ETag',book.etag);response.setHeader('Cache-Control','private, no-cache');
  const values=String(response.getHeader('Vary')||'').split(',').map(value=>value.trim()).filter(Boolean);
  if(!values.some(value=>value==='*'||value.toLowerCase()==='cookie'))values.push('Cookie');response.setHeader('Vary',values.join(', '));
  return sendJson(request,response,book.notModified?null:book.book,book.notModified?304:200);
 }
 return sendJson(request,response,book);
}
