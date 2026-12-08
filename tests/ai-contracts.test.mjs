import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable,PassThrough} from 'node:stream';
import {generate} from '../src/server/ai-provider.mjs';
import {AI_CONTRACTS} from '../src/shared/ai-contracts.js';
import {serverAsk} from '../src/server/server-ai.mjs';
const request=input=>Readable.from([Buffer.from(JSON.stringify({key:'test',system:'test',prompt:'test',...input}))]);
test('all strict records forbid extra properties and require their fields',()=>{
 const visit=schema=>{if(schema.type==='object'){assert.equal(schema.additionalProperties,false);assert.deepEqual(schema.required,Object.keys(schema.properties));Object.values(schema.properties).forEach(visit);}if(schema.items)visit(schema.items);};
 Object.values(AI_CONTRACTS).forEach(visit);
});
test('extraction uses one forced strict tool on the DeepSeek beta endpoint',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);let calls=0;
 globalThis.fetch=async(url,options)=>{calls++;assert.equal(url.pathname,'/beta/chat/completions');const body=JSON.parse(options.body);assert.equal(body.tools[0].function.strict,true);assert.equal(body.tool_choice.function.name,'knowledge_directory');assert.equal(body.response_format,undefined);assert.equal(body.thinking.type,'disabled');return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{function:{name:'knowledge_directory',arguments:'{"lessons":[],"excluded":[]}'}}]}}]});};
 assert.equal((await generate(request({json:true,contract:'knowledge-directory'}))).content,'{"lessons":[],"excluded":[]}');assert.equal(calls,1);
});
test('unsupported strict output fails once without a JSON fallback request',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:'{}'}}]});};
 await assert.rejects(generate(request({json:true,contract:'source-plan'})),{code:'AI_CONTRACT_UNSUPPORTED',retryable:false});assert.equal(calls,1);
});
test('server lecture stays streamed Markdown without tool constraints',async t=>{
 const original=globalThis.fetch;t.after(()=>globalThis.fetch=original);const received=[];
 globalThis.fetch=async(url,options)=>{const body=JSON.parse(options.body);assert.equal(body.stream,true);assert.equal(body.tools,undefined);assert.equal(body.thinking.type,'enabled');return new Response('data: {"choices":[{"delta":{"content":"公式 $x^2$"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});};
 const ask=serverAsk({},'test',new AbortController().signal);assert.equal(await ask('lecture',false,{reasoning:true,onChunk:chunk=>received.push(chunk)}),'公式 $x^2$');assert.deepEqual(received,['公式 $x^2$']);
});
