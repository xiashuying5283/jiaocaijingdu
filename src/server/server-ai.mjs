import {Readable,PassThrough} from 'node:stream';
import {generate} from './ai-provider.mjs';
import {readLectureStream} from '../shared/explanations.js';
import {SYSTEM_PROMPT,parseStructuredResponse} from '../shared/rules/textbook-rules.js';
export function serverAsk(settings,key,signal){
 return async(prompt,json=false,options={})=>{
  signal?.throwIfAborted();
  const input={...settings,key,system:SYSTEM_PROMPT,prompt,json,...options,model:options.review&&settings.reviewModel?settings.reviewModel:settings.model,stream:!json&&!!options.onChunk};
  const client=new PassThrough();client.writeHead=()=>{};client.flushHeaders=()=>{};
  const abort=()=>client.destroy();signal?.addEventListener('abort',abort,{once:true});
  try{
   const request=Readable.from([Buffer.from(JSON.stringify(input))]);
   let result;
   if(input.stream){const consume=readLectureStream(client,options.onChunk);const produce=generate(request,client);const values=await Promise.all([consume,produce]);result={content:values[0]};}
   else result=await generate(request,client);
   return json&&!options.rawJson?parseStructuredResponse(result.content):result.content;
  }finally{signal?.removeEventListener('abort',abort);client.destroy();}
 };
}
