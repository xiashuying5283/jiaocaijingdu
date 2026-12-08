import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable,PassThrough} from 'node:stream';
import {openAIRequest,readOpenAIResponse} from '../src/server/ai-openai.mjs';
import {generate} from '../src/server/ai-provider.mjs';
import {serverAsk} from '../src/server/server-ai.mjs';
const completed=text=>({status:'completed',output:[{type:'reasoning',summary:[]},{type:'message',content:[{type:'output_text',text}]}]});
test('OpenAI request uses the declared strict schema and accepts page images',()=>{
 const body=openAIRequest({model:'gpt-6.2-sol',prompt:'教材',system:'教师',json:true,contract:'source-plan',reasoning:false,images:['data:image/png;base64,YQ==']});
 assert.equal(body.reasoning.effort,'low');assert.equal(body.text.format.strict,true);assert.equal(body.text.format.schema.additionalProperties,false);assert.equal(body.input[0].content[1].type,'input_image');assert.equal(body.max_tokens,undefined);assert.equal(body.thinking,undefined);assert.equal(body.store,false);
});
test('OpenAI streamed prose retains math and never emits reasoning as prose',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);let calls=0;
 globalThis.fetch=async(url,options)=>{
  calls++;assert.equal(url.href,'https://api.openai.com/v1/responses');const body=JSON.parse(options.body);
  assert.equal(body.model,'gpt-6.2-sol');assert.equal(body.stream,true);assert.equal(body.reasoning.effort,'high');assert.equal(body.text,undefined);
  const events=[{type:'response.reasoning_text.delta',delta:'private'},{type:'response.output_text.delta',delta:'公式 '},{type:'response.output_text.delta',delta:'$x^2$'},{type:'response.completed',response:completed('公式 $x^2$')}];
  return new Response(events.map(event=>'data: '+JSON.stringify(event)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
 };
 const received=[],ask=serverAsk({provider:'openai',endpoint:'https://api.openai.com/v1/chat/completions',model:'gpt-6.2-sol'},'test',new AbortController().signal);
 assert.equal(await ask('lecture',false,{reasoning:true,onChunk:chunk=>received.push(chunk)}),'公式 $x^2$');assert.equal(received.join(''),'公式 $x^2$');assert.equal(calls,1);
});
test('OpenAI non-streamed structured results preserve the client contract',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);
 globalThis.fetch=async()=>Response.json(completed('{"lessons":[],"excluded":[]}'));
 const ask=serverAsk({endpoint:'https://api.openai.com/v1/responses',model:'gpt-6.2-sol'},'test',new AbortController().signal);
 assert.deepEqual(await ask('json',true,{contract:'knowledge-directory'}),{lessons:[],excluded:[]});
});
test('OpenAI incomplete or refused output is not reported as complete',async()=>{
 await assert.rejects(readOpenAIResponse(Response.json({status:'incomplete',output:[]})),{code:'AI_OUTPUT_TRUNCATED'});
 await assert.rejects(readOpenAIResponse(Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'no'}]}]})),{code:'AI_REFUSED'});
 const partial='data: '+JSON.stringify({type:'response.output_text.delta',delta:'partial'})+'\n\n';const chunks=[];
 await assert.rejects(readOpenAIResponse(new Response(partial,{headers:{'content-type':'text/event-stream'}}),chunk=>chunks.push(chunk)),{code:'AI_CONNECTION_INTERRUPTED'});assert.deepEqual(chunks,['partial']);
});
test('OpenAI errors redact secrets and make no fallback request',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({error:{message:'Incorrect API key provided: sk-test-sensitive'}},{status:401});};
 const request=Readable.from([Buffer.from(JSON.stringify({key:'sk-test-sensitive',endpoint:'https://api.openai.com/v1/responses',prompt:'test'}))]);
 await assert.rejects(generate(request),error=>error.message.includes('401')&&!error.message.includes('sk-test-sensitive'));assert.equal(calls,1);
});
