import {AI_CONTRACTS} from '../shared/ai-contracts.js';

export function openAIRequest(input) {
 const model=input.model||'gpt-6.2-sol';
 const body={model,store:false,input:[{role:'user',content:[{type:'input_text',text:input.prompt},...(input.images||[]).map(image_url=>({type:'input_image',image_url,detail:'high'}))]}],
  max_output_tokens:input.maxTokens||(input.reasoning?32000:input.json?12000:8000),stream:input.stream===true&&!input.json};
 if(input.system)body.instructions=input.system;
 if(/^(gpt-[56]|o[134])/.test(model))body.reasoning={effort:input.reasoning?(input.reasoningEffort||'high'):'low'};
 if(input.json){
  const schema=AI_CONTRACTS[input.contract];
  body.text={format:schema?{type:'json_schema',name:input.contract.replaceAll('-','_'),strict:true,schema}:{type:'json_object'}};
  body.instructions=(body.instructions||'')+'\n返回完整合法的 JSON 对象，正确转义字符串中的 LaTeX 反斜杠。';
 }
 return body;
}
function failure(message,code='AI_CONNECTION_INTERRUPTED') {return Object.assign(Error(message),{code,retryable:false});}
function completed(payload) {
 if(payload.status==='incomplete')throw failure('模型输出未完成，已收到的内容会保留。','AI_OUTPUT_TRUNCATED');
 if(payload.status!=='completed')throw failure('OpenAI 未完成本次生成。');
 const contents=(payload.output||[]).flatMap(item=>item.type==='message'?item.content||[]:[]);
 if(contents.some(item=>item.type==='refusal'))throw failure('模型未提供本次内容，请调整请求。','AI_REFUSED');
 const text=contents.filter(item=>item.type==='output_text').map(item=>item.text||'').join('');
 if(!text.trim())throw failure('模型未返回正文。','AI_EMPTY_RESPONSE');
 return text;
}
export async function* readOpenAIEvents(body) {
 const decoder=new TextDecoder();let buffer='';
 for await(const chunk of body){
  buffer+=typeof chunk==='string'?chunk:decoder.decode(chunk,{stream:true});
  let position;
  while((position=buffer.indexOf('\n'))>=0){
   const line=buffer.slice(0,position).trim();buffer=buffer.slice(position+1);
   if(!line.startsWith('data:'))continue;
   const data=line.slice(5).trim();if(!data||data==='[DONE]')continue;
   yield JSON.parse(data);
  }
 }
 if(buffer.trim().startsWith('data:')){const data=buffer.trim().slice(5).trim();if(data&&data!=='[DONE]')yield JSON.parse(data);}
}
export async function readOpenAIResponse(response,onText) {
 if(!response.headers.get('content-type')?.includes('text/event-stream')){
  const text=completed(await response.json());onText?.(text);return text;
 }
 let text='',done=false;
 for await(const event of readOpenAIEvents(response.body)){
  if(event.type==='response.output_text.delta'){text+=event.delta||'';onText?.(event.delta||'');}
  else if(event.type==='response.refusal.delta')throw failure('模型未提供本次内容，请调整请求。','AI_REFUSED');
  else if(event.type==='response.completed'){
   const final=completed(event.response);if(!text){text=final;onText?.(final);}else if(text!==final)throw failure('OpenAI 流式正文与最终结果不一致。');done=true;
  }else if(event.type==='response.incomplete')throw failure('模型输出达到上限，已收到的内容会保留。','AI_OUTPUT_TRUNCATED');
  else if(event.type==='response.failed'||event.type==='error')throw failure('OpenAI 本次请求失败，已收到的内容会保留。');
 }
 if(!done)throw failure('OpenAI 连接中断，已收到的正文会保留。');
 return text;
}
