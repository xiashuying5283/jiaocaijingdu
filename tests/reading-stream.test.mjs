import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {generate} from '../src/server/ai-provider.mjs';
import {generateExplanation,readChatStream,readLectureStream} from '../src/shared/explanations.js';
import {stableStreamingText,protectMathSource} from '../src/shared/math-content.js';
import {chapterReadingUnits,readingUnitLessons,generateChapterKnowledge,restoreChapterKnowledge} from '../src/shared/knowledge.js';
import {validateDirectKnowledge,applyDirectoryCoverage} from '../src/shared/rules/textbook-rules.js';

const gate=()=>{let resolve;return {promise:new Promise(done=>{resolve=done;}),resolve:value=>resolve(value)};};
const direct=count=>({lessons:[{title:'完整方法',group:'原小节',learningGoal:'独立完成问题',subtopics:['条件','步骤','例题'],sourceRanges:[{start:1,end:count}]}],excluded:[]});
const listen=async(handler,t)=>{
  const server=createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});return 'http://127.0.0.1:'+server.address().port;
};
const api=async t=>listen(async(req,res)=>{try{const result=await generate(req,res);if(!res.writableEnded)res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(result));}catch(error){res.writeHead(400).end(JSON.stringify({error:error.message}));}},t);
const bytes=async function*(text){const data=new TextEncoder().encode(text);for(let i=0;i<data.length;i++)yield data.slice(i,i+1);};

test('reading units adapt to original scale and every old lesson appears exactly once',()=>{
  const small={title:'第一章',units:Array(40).fill('短片段'),lessons:[{start:1,title:'概念'},{start:39,title:'方法'}]};
  assert.equal(chapterReadingUnits(small).length,1);
  const large={title:'第二章',units:Array(20).fill('文'.repeat(4000)),sections:[{title:'2.1 概念',start:1,end:10},{title:'2.2 方法',start:11,end:20}],lessons:[{start:1},{start:11},{start:20}]};
  const units=chapterReadingUnits(large);assert.deepEqual(units.map(x=>x.title),['2.1 概念','2.2 方法']);
  assert.deepEqual(units.flatMap(unit=>readingUnitLessons(large,unit).map(x=>x.index)),[0,1,2]);
  const japanese={title:'第7单元',sections:[{title:'第25课 资料',start:1,end:2},{title:'第26课 自行车',start:3,end:4},{title:'第27课 地震',start:5,end:5}],units:['导读','第25课 资料\n正文','第26课 自行车\n语法','续文','第27课 地震\n正文'],lessons:[{start:2},{start:3},{start:5}]};
  const lessons=chapterReadingUnits(japanese);assert.deepEqual(lessons.map(x=>[x.start,x.end]),[[1,2],[3,4],[5,5]]);
  assert.match(lessons[1].title,/26/);assert.match(lessons[2].title,/27/);
});

test('native sections each get a final directory, offset sources stay valid, and completion resumes per unit',async()=>{
  let chapter={title:'大章',units:Array(20).fill('文'.repeat(4000)),sections:[{title:'第一节',start:1,end:10},{title:'第二节',start:11,end:20}],lessons:[]};
  let target={chapters:[chapter]},disk,calls=0;
  await assert.rejects(generateChapterKnowledge({target,chapter,save:async value=>{disk=structuredClone(value);},ask:async prompt=>{if(++calls===2)throw Error('offline');assert.match(prompt,/平铺/);return direct(10);}}),/offline/);
  assert.equal(disk.chapters[0].lessons.length,1);assert.equal(disk.chapters[0].knowledgeDraft.parts.length,1);
  target=disk;chapter=target.chapters[0];calls=0;
  await generateChapterKnowledge({target,chapter,save:async()=>{},ask:async prompt=>{calls++;assert.match(prompt,/第二节/);assert.match(prompt,/前面阅读单元已负责/);return {...direct(10),lessons:[{...direct(10).lessons[0],sourceAnchors:[{start:1,end:2,startQuote:'原样',endQuote:'原样'}]}]};}});
  assert.equal(calls,1);assert.deepEqual(chapter.lessons[1].sourceRanges,[{start:11,end:20}]);assert.equal(chapter.lessons[1].sourceAnchors[0].start,11);
  assert.equal(chapter.knowledgeDraft,undefined);assert.equal(chapter.readingUnits.length,2);
});

test('large source without recognized sections is batched internally without inventing another directory',async()=>{
  const old={title:'旧课程',text:'仍可阅读',start:1,end:1};
  const chapter={title:'大章',units:Array(20).fill('文'.repeat(4000)),lessons:[old]},target={chapters:[chapter]};let calls=0;
  await generateChapterKnowledge({target,chapter,save:async()=>{},ask:async prompt=>{
    calls++;assert.equal(chapter.lessons[0],old);
    if(prompt.startsWith('一次完成全章'))return {topics:[{title:'完整方法',group:'原小节',goal:'独立完成问题',members:[1,2,3,4]}]};
    const count=Math.max(...[...prompt.matchAll(/【片段 (\d+)】/g)].map(m=>Number(m[1])));
    return {lessons:[{title:'完整方法',group:'原小节',start:1,end:count}]};
  }});
  assert.equal(calls,5);assert.equal(chapter.lessons.length,1);assert.equal(chapterReadingUnits(chapter).length,1);assert.equal(chapterReadingUnits(chapter)[0].title,'大章');
  restoreChapterKnowledge(chapter);assert.equal(chapter.lessons[0].text,'仍可阅读');
});

test('coverage repair handles only omitted material and survives reload without replaying the directory',async()=>{
  let chapter={title:'章',units:['概念','例题','建模应用'],lessons:[]},target={chapters:[chapter]},disk,calls=0;
  await assert.rejects(generateChapterKnowledge({target,chapter,save:async value=>{disk=structuredClone(value);},ask:async prompt=>{
    calls++;if(calls===1)return direct(1);assert.match(prompt,/只补齐目录遗漏/);throw Error('offline');
  }}),/offline/);
  assert.equal(calls,2);assert.deepEqual(disk.chapters[0].knowledgeDraft.directories['reading-1-3'].missing,[2,3]);
  target=disk;chapter=target.chapters[0];calls=0;
  await generateChapterKnowledge({target,chapter,save:async()=>{},ask:async prompt=>{calls++;assert.match(prompt,/只补齐目录遗漏/);assert.match(prompt,/nearby仅供核对/);return {attachments:[{lessonId:1,sourceRanges:[{start:2,end:3}],subtopics:['例题与建模应用']}],lessons:[],excluded:[]};}});
  assert.equal(calls,1);assert.equal(chapter.lessons.length,1);assert.deepEqual(chapter.lessons[0].sourceRanges,[{start:1,end:3}]);
  const directory=validateDirectKnowledge(direct(1),3,{allowMissing:true});
  assert.throws(()=>applyDirectoryCoverage({attachments:[{lessonId:1,sourceRanges:[{start:1,end:3}]}],lessons:[],excluded:[]},directory,3),/只允许分配遗漏/);
});

test('publishing later units keeps the first lesson object and its ongoing lecture job intact',async()=>{
  const chapter={title:'大章',units:Array(20).fill('文'.repeat(4000)),sections:[{title:'第一节',start:1,end:10},{title:'第二节',start:11,end:20}],lessons:[]},target={chapters:[chapter]};
  let selected,updates=0,calls=0;
  await generateChapterKnowledge({target,chapter,save:async()=>{},onUpdate:()=>{updates++;if(!selected){selected=chapter.lessons[0];selected.texts={zh:'已开始学习'};selected.explanationDrafts={zh:{state:'drafting'}};}},ask:async()=>{calls++;return direct(10);}});
  assert.equal(calls,2);assert.equal(updates,2);assert.equal(chapter.lessons[0],selected);assert.equal(chapter.lessons[0].texts.zh,'已开始学习');assert.equal(chapter.knowledgeBackup,undefined);
});

test('SSE split at every UTF-8 byte preserves Japanese, formulas and ignores reasoning',async()=>{
  const source=': keepalive\r\n\r\ndata: '+JSON.stringify({choices:[{delta:{reasoning_content:'hidden'}}]})+'\r\n\r\ndata: '+JSON.stringify({choices:[{delta:{content:'日本語 $x^2$'}}]})+'\r\n\r\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n';
  const choices=[];for await(const choice of readChatStream(bytes(source)))choices.push(choice);
  assert.equal(choices.map(x=>x.delta?.content||'').join(''),'日本語 $x^2$');assert.equal(choices.at(-1).finish_reason,'stop');
  assert.equal(stableStreamingText('开始 $x^'), '开始 ');
  assert.equal(stableStreamingText('开始 \\[x+1'), '开始 ');
  assert.equal(stableStreamingText('开始 $x^2$ 结论'), '开始 $x^2$ 结论');
  assert.equal(stableStreamingText('`$` 是代码'), '`$` 是代码');
  assert(protectMathSource(stableStreamingText('公式 \\(\\sqrt{2}\\)')).formulas.length===1);
});

test('HTTP proxy delivers real deltas before completion, with body stream enabled upstream',async t=>{
  const release=gate(),first=gate();let finished=false;
  const upstream=await listen(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const input=JSON.parse(Buffer.concat(chunks));assert.equal(input.stream,true);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{delta:{reasoning_content:'private'}}]})+'\n\n');
    res.write('data: '+JSON.stringify({choices:[{delta:{content:'第一段 $x'}}]})+'\n\n');
    await release.promise;finished=true;
    res.end('data: '+JSON.stringify({choices:[{delta:{content:'^2$。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  },t);
  const root=await api(t),response=await fetch(root,{method:'POST',body:JSON.stringify({key:'test',endpoint:upstream,system:'test',prompt:'正文',stream:true,reasoning:true})});
  const result=readLectureStream(response.body,chunk=>first.resolve(chunk));
  assert.equal(await first.promise,'第一段 $x');assert.equal(finished,false);release.resolve();assert.equal(await result,'第一段 $x^2$。');
});

test('HTTP stream truncation and midstream errors retain partial content and never signal completion',async t=>{
  for(const ending of ['length','disconnect']){
    const upstream=await listen((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta:{content:'已保存正文'},...(ending==='length'&&{finish_reason:'length'})}]})+'\n\n');},t);
    const root=await api(t),response=await fetch(root,{method:'POST',body:JSON.stringify({key:'test',endpoint:upstream,system:'test',prompt:'正文',stream:true})});
    await assert.rejects(readLectureStream(response.body),error=>error.partial==='已保存正文'&&error.retryable&&error.code===(ending==='length'?'AI_OUTPUT_TRUNCATED':'AI_CONNECTION_INTERRUPTED'));
  }
});

test('canceling a browser stream disconnects the upstream generation',async t=>{
  const closed=gate();
  const upstream=await listen((_req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{delta:{content:'正在生成'}}]})+'\n\n');
    res.on('close',()=>closed.resolve(true));
  },t);
  const root=await api(t),controller=new AbortController();
  const response=await fetch(root,{method:'POST',signal:controller.signal,body:JSON.stringify({key:'test',endpoint:upstream,system:'test',prompt:'正文',stream:true})});
  const reader=response.body.getReader();await reader.read();controller.abort();
  let timer;
  try{assert.equal(await Promise.race([closed.promise,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),2000);})]),true);}finally{clearTimeout(timer);}
});

test('lecture publishes only completed prose, resumes partial body, then reviews once in background',async()=>{
  const lesson={title:'方法',start:1,end:1,text:'原讲解'},chapter={title:'章',units:['定义和方法。'],lessons:[lesson]},target={chapters:[chapter]};
  let attempts=0,preparations=0,reviews=0,savedPartial=false;const chunks=[];
  const input={target,chapter,lesson,language:'zh',deferReview:true,
    save:async()=>{if(lesson.explanationDrafts?.zh?.partialDraft)savedPartial=true;},onStream:text=>chunks.push(text),ask:async(prompt,json,options)=>{
      if(prompt.startsWith('先核对教材证据')){preparations++;return {sourceChecks:[],additionalSourceUnits:[],unresolved:[]};}
      if(prompt.startsWith('你是独立教材审校者')){reviews++;return {verdict:'pass',issues:[]};}
      assert.equal(options.reasoning,true);assert.equal(lesson.text,'原讲解');
      if(++attempts===1){await options.onChunk('## 方法\n\n公式 $x');assert.equal(lesson.texts,undefined);throw Object.assign(Error('disconnect'),{retryable:true});}
      assert.match(prompt,/<saved-lecture>/);assert.match(prompt,/公式 \$x/);await options.onChunk('^2$。');return '^2$。';
    }};
  await assert.rejects(generateExplanation(input),/disconnect/);assert.equal(attempts,1);assert(savedPartial);
  const result=await generateExplanation(input);
  assert.equal(result.status,'published');assert.equal(lesson.texts.zh,'## 方法\n\n公式 $x^2$。');assert(savedPartial);assert(chunks.length===2);
  await result.background;assert.equal(preparations,1);assert.equal(reviews,1);assert.equal(lesson.explanationHistory.zh.length,1);
});
