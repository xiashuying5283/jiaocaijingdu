import { readChatStream } from '../shared/explanations.js';
import {structuredTool,assertAIInputBudget} from '../shared/ai-contracts.js';
import {openAIRequest,readOpenAIResponse} from './ai-openai.mjs';
import {fetchAI} from './ai-network.mjs';
import {withResource} from './resource-gate.mjs';

export async function generate(request, client) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024 * 1024) throw new Error('请求过长，请缩小生成范围。');
    chunks.push(chunk);
  }
  const input=JSON.parse(Buffer.concat(chunks).toString());
  const { key, system='', prompt, json, endpoint, model, reasoning, maxTokens, stream = false, images = [],contract } = input;
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens < 1024 || maxTokens > 64000)) {
    throw new Error('生成长度预算有误。');
  }
  assertAIInputBudget(prompt);
  if (!Array.isArray(images) || images.length > 4 || images.some(image =>
    typeof image !== 'string' || !/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(image))) {
    throw new Error('教材页面图片格式或数量有误。');
  }
  const destination = new URL(endpoint || process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com/chat/completions');
  const responses=input.protocol==='responses'||destination.hostname==='api.openai.com'||/\/responses\/?$/.test(destination.pathname);
  if(responses)destination.pathname=destination.pathname.replace(/\/(?:chat\/completions|responses)\/?$/,'').replace(/\/$/,'')+(destination.pathname==='/'?'v1/responses':'/responses');
  const tool=json&&!reasoning?structuredTool(contract):null;
  if(tool&&destination.hostname==='api.deepseek.com')destination.pathname='/beta/chat/completions';
  if (!['https:', 'http:'].includes(destination.protocol)) throw new Error('API 地址必须使用 HTTP 或 HTTPS。');
  const defaultDestination = new URL(process.env.DEEPSEEK_API_URL || 'https://api.deepseek.com/chat/completions');
  const token = key?.trim() || (destination.origin==='https://api.openai.com'?process.env.OPENAI_API_KEY:destination.origin === defaultDestination.origin ? process.env.DEEPSEEK_API_KEY : '');
  if (!token) throw new Error('请在当前 AI 配置中填写 API 密钥。');
  const streaming=stream===true&&!json;
  const controller=new AbortController();
  const timeoutMs=Number.isInteger(input.timeoutMs)?Math.max(1000,Math.min(420000,input.timeoutMs)):reasoning===true?420000:120000;
  let timer;
  const disconnect=()=>{if(!client.writableEnded)controller.abort();};
  client?.once('close',disconnect);
  const send=value=>{if(client&&!client.destroyed)client.write(JSON.stringify(value)+'\n');};
  if(streaming){
    client.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'});
    client.flushHeaders();send({type:'start'});
  }
  try {
  return await withResource('ai',async resourceSignal=>{
  timer=setTimeout(()=>controller.abort(),timeoutMs);
  const response = await fetchAI(destination, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(responses?openAIRequest({...input,system,images}):{
      model: model || process.env.DEEPSEEK_MODEL || 'deepseek-flash',
      ...(destination.hostname === 'api.deepseek.com' && { thinking: { type: reasoning === true ? 'enabled' : 'disabled' } }),
      messages: [{ role: 'system', content: system + (json ? '\n请严格返回完整、合法的 JSON 对象，不要使用 Markdown 围栏。字符串内的 LaTeX 反斜杠必须双写转义，双引号与换行必须正确转义。' : '') }, {
        role: 'user',
        content: images.length ? [{ type: 'text', text: prompt }, ...images.map(url =>
          ({ type: 'image_url', image_url: { url, detail: 'high' } }))] : prompt,
      }],
      ...(tool?{tools:[tool],tool_choice:{type:'function',function:{name:tool.function.name}}}:json?{response_format:{type:'json_object'}}:{}),
      ...(streaming && {stream:true}),
      max_tokens: maxTokens || (reasoning === true ? 14000 : json ? 6000 : 4200),
    }),
    signal: resourceSignal,
  });
  if (!response.ok){
    let detail='';try{const error=(await response.json()).error;detail=String(error?.message||'').replaceAll(token,'[已隐藏]').replace(/sk-[A-Za-z0-9_-]+/g,'[已隐藏]').slice(0,450);}catch{}
    throw Object.assign(new Error('AI 请求失败（HTTP '+response.status+'）'+(detail?'：'+detail:'。请检查密钥、余额或模型配置。')),{retryable:response.status===408||response.status===429||response.status>=500});
  }
  if(responses){const content=await readOpenAIResponse(response,streaming?content=>send({type:'delta',content}):undefined);if(streaming){send({type:'done'});client.end();return null;}return {content};}
  if(streaming){
    let content='',finish;
    // Some compatible gateways return a JSON answer even when stream is requested.
    if(response.headers.get('content-type')?.includes('application/json')){
      const payload=await response.json(),choice=payload.choices?.[0];
      content=choice?.message?.content||'';finish=choice?.finish_reason;
      if(content)send({type:'delta',content});
    }else{
      for await(const choice of readChatStream(response.body)){
        if(choice.finish_reason)finish=choice.finish_reason;
        const delta=choice.delta?.content;
        if(typeof delta==='string'&&delta){content+=delta;send({type:'delta',content:delta});}
      }
    }
    if(finish==='length')throw Object.assign(new Error('正文达到长度上限，已收到的内容已保存，可继续。'),{retryable:true,code:'AI_OUTPUT_TRUNCATED'});
    if(finish!=='stop'||!content.trim())throw Object.assign(new Error('AI 正文未完整接收，当前内容已保存。'),{retryable:true,code:'AI_CONNECTION_INTERRUPTED'});
    send({type:'done'});client.end();return null;
  }
  let payload;
  try { payload = await response.json(); }
  catch (error) {
    throw Object.assign(new Error('AI 响应未完整接收，请重试。'), {
      retryable: true, code: error instanceof SyntaxError ? 'AI_INVALID_RESPONSE' : 'AI_CONNECTION_INTERRUPTED',
    });
  }
  const result = payload.choices?.[0];
  if(tool){
    const call=result?.message?.tool_calls?.find(call=>call.function?.name===tool.function.name);
    if(!call||result.finish_reason!=='tool_calls')throw Object.assign(new Error('模型未按约定提交结构化结果，请检查模型是否支持严格工具输出。'),{code:'AI_CONTRACT_UNSUPPORTED',retryable:false});
    return {content:call.function.arguments};
  }
  if (!result?.message?.content || result.finish_reason === 'length') throw Object.assign(new Error('模型未返回完整内容，请重试。'), {
    retryable: true, code: result?.finish_reason === 'length' ? 'AI_OUTPUT_TRUNCATED' : 'AI_EMPTY_RESPONSE',
  });
  return { content: result.message.content };
  },controller.signal,{background:input.background===true});
  } catch(error){
    if(streaming){send({type:'error',error:error.message,retryable:error.retryable!==false,code:error.code||'AI_CONNECTION_INTERRUPTED'});client.end();return null;}
    throw error;
  } finally {
    clearTimeout(timer);client?.off('close',disconnect);
  }

}
