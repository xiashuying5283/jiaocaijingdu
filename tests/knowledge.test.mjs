import test from 'node:test';
import assert from 'node:assert/strict';
import { generateChapterKnowledge, consolidateChapterKnowledge, restoreChapterKnowledge, repairChapterContinuations, nextKnowledgeBatch, nativePdfBookmarks, chaptersFromNativeGroups } from '../src/shared/knowledge.js';
import { validateKnowledgeIntegration, knowledgeSourceUnits, buildExplanationPrompt, validateDirectKnowledge } from '../src/shared/rules/textbook-rules.js';

function unchangedTopics(prompt) {
  if (prompt.includes('审校资料：\n')) {
    return { topics: JSON.parse(prompt.split('审校资料：\n')[1].split('\n上次校验失败：')[0]).topics };
  }
  if (prompt.includes('归属资料：\n')) {
    const input = JSON.parse(prompt.split('归属资料：\n')[1].split('\n上次校验失败：')[0]);
    return { assignments: input.candidates.map(candidate => ({ id: candidate.id, topicId: candidate.id })) };
  }
  if (!prompt.includes('候选知识点目录：\n')) return undefined;
  const candidates = JSON.parse(prompt.split('候选知识点目录：\n')[1].split('\n上次校验失败：')[0]);
  return { topics: candidates.map(candidate => ({
    title: candidate.title, group: candidate.group, goal: '理解' + candidate.title, members: [candidate.id],
  })) };
}

const point = { title: '集合', group: '集合与映射', start: 1, end: 1 };
const createBook = count => ({
  chapters: [{ title: 'Chapter I Foundations', units: Array.from({ length: count }, (_, i) => '正文' + i), lessons: [] }],
});

test('a leading continuation before the actual next chapter heading is restored without dropping source', () => {
  const previous = {title:'第50章 不动点定理与函数空间',units:['〔PDF 第 595 页〕\n50 不动点定理与函数空间'],lessons:[],error:'Old failure'};
  const current = {title:'第51课 向量场与连续线性映射',units:[
    '〔PDF 第 596 页〕\n证明继续，接着介绍函数空间。',
    '〔PDF 第 597 页〕\n51 向量场与连续线性映射',
    '〔PDF 第 598 页〕\n本章续文。',
  ],lessons:[{title:'旧候选',start:1,end:1}]};
  const book={chapters:[previous,current]};
  const original=structuredClone(book.chapters);
  const all=book.chapters.flatMap(chapter=>chapter.units);
  assert.deepEqual(repairChapterContinuations(book),[{previous:0,current:1,moved:1}]);
  assert.deepEqual(book.chapters.flatMap(chapter=>chapter.units),all);
  assert.equal(previous.units.length,2);
  assert.equal(current.units.length,2);
  assert.deepEqual(book.chapterBoundaryHistory[0].chapters.map(item=>item.chapter),original);
  assert.equal(previous.error,undefined);
  assert(current.needsKnowledgeRefresh);
  assert.deepEqual(repairChapterContinuations(book),[]);
});

test('boundary repair leaves existing learning content and ambiguous numbered paragraphs untouched', () => {
  const make=()=>({chapters:[
    {title:'第50章 不动点定理与函数空间',units:['50 不动点定理与函数空间'],lessons:[]},
    {title:'第51章 向量场与连续线性映射',units:['上一章续文','51 向量场与连续线性映射'],lessons:[{title:'已学知识',texts:{zh:'已保存讲解'}}]},
  ]});
  const book=make();const before=structuredClone(book);
  assert.deepEqual(repairChapterContinuations(book),[]);
  assert.deepEqual(book,before);
  book.chapters[1].lessons=[];
  book.chapters[1].units[1]='51 这是一个编号习题，标题与章节不符';
  assert.deepEqual(repairChapterContinuations(book),[]);
});

function direct(count,title='集合'){
 return {lessons:[{title,group:'基础',learningGoal:'理解并应用概念',sourceRanges:[{start:1,end:count}]}],excluded:[]};
}
function candidates(prompt){return JSON.parse(prompt.split('候选归属资料：\n')[1].split('\n上次校验失败：')[0]).candidates;}
function merged(prompt){const list=candidates(prompt);return {topics:[{title:'完整概念',group:'基础',goal:'理解并应用',members:list.map(x=>x.id)}]};}
const sourceCount=prompt=>Math.max(...[...prompt.matchAll(/【片段 (\d+)】/g)].map(match=>Number(match[1])));

test('short chapters create a complete final directory in one fast call',async()=>{
 const book=createBook(5),chapter=book.chapters[0];let calls=0;
 const result=await generateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async(prompt,json,options)=>{calls++;assert.match(prompt,/一次生成当前阅读单元的最终知识点目录/);assert.match(prompt,/正文4/);assert.equal(options.reasoning,false);return direct(5);}});
 assert(result);assert.equal(calls,1);assert.equal(chapter.lessons.length,1);assert.deepEqual(chapter.lessons[0].sourceRanges,[{start:1,end:5}]);assert.equal(chapter.knowledgeDraft,undefined);assert(chapter.knowledgeTimings[0].durationMs>=0);
});
test('short directories reject missing source and duplicates, while safely retaining overlapping teaching ranges',()=>{
 assert.throws(()=>validateDirectKnowledge(direct(1),2),/遗漏正文片段 2/);
 assert.equal(validateDirectKnowledge({...direct(2),excluded:[{start:1,end:1,reason:'序言'}]},2).length,1);
 const repeated=direct(2);repeated.lessons.push({...repeated.lessons[0]});assert.throws(()=>validateDirectKnowledge(repeated,2),/重复/);
 assert.deepEqual(validateDirectKnowledge({lessons:[],excluded:[{start:1,end:2,reason:'版权与前言'}]},2),[]);
 const overlap=direct(3);overlap.lessons[0].sourceRanges=[{start:1,end:2},{start:2,end:3}];
 assert.deepEqual(validateDirectKnowledge(overlap,3)[0].sourceRanges,[{start:1,end:3}]);
});
test('invalid short output corrects only this call and leaves saved learning untouched until success',async()=>{
 const book=createBook(2),chapter=book.chapters[0];chapter.lessons=[{...point,text:'旧讲解',followups:{zh:[{answer:'保存'}]}}];const before=structuredClone(chapter.lessons);let calls=0;
 await generateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async prompt=>{calls++;assert.deepEqual(chapter.lessons,before);if(calls===1)return direct(1);assert.match(prompt,/只补齐目录遗漏/);return {attachments:[{lessonId:1,sourceRanges:[{start:2,end:2}]}],lessons:[],excluded:[]};}});
 assert.equal(calls,2);assert.deepEqual(chapter.knowledgeBackup.lessons,before);assert.equal(chapter.lessons[0].text,undefined);restoreChapterKnowledge(chapter);assert.deepEqual(chapter.lessons,before);
});
test('many short storage fragments still produce one final directory without extraction and merge',async()=>{
 const book=createBook(29),chapter=book.chapters[0];let calls=0;
 await generateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async(prompt,json,options)=>{
  calls++;assert.equal(options.reasoning,false);assert.match(prompt,/正文28/);return direct(29);
 }});
 assert.equal(calls,1);assert.deepEqual(chapter.lessons[0].sourceRanges,[{start:1,end:29}]);
});

test('batch boundaries prefer complete native sections and honor a character limit',()=>{
 const chapter={units:Array.from({length:30},()=> 'x'.repeat(1000)),sections:[{end:8},{end:18},{end:30}]};
 assert.equal(nextKnowledgeBatch(chapter,0),18);assert.equal(nextKnowledgeBatch(chapter,18),12);
});
test('completed batches survive request failure and resume without replaying source',async()=>{
 let book=createBook(25),disk,calls=0;
 const chapter=book.chapters[0];
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['1.8.0',chapter.title,chapter.units])));
 chapter.knowledgeDraft={fingerprint:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join(''),mode:'batches',parts:[]};
 await assert.rejects(generateChapterKnowledge({target:book,chapter:book.chapters[0],save:async b=>{disk=structuredClone(b);},ask:async prompt=>{if(++calls===2)throw Error('Authorization failed');return {lessons:[{...point,end:sourceCount(prompt)}]};}}),/Authorization/);
 assert.equal(disk.chapters[0].knowledgeDraft.parts[0].end,24);book=disk;let extraction=0;
 await generateChapterKnowledge({target:book,chapter:book.chapters[0],save:async()=>{},ask:async prompt=>{if(prompt.startsWith('一次完成全章'))return merged(prompt);extraction++;assert.match(prompt,/正文24/);return {lessons:[point]};}});
 assert.equal(extraction,1);assert.equal(book.chapters[0].knowledgeDraft,undefined);
});
test('completed old extraction checkpoints remain reusable after the rule upgrade',async()=>{
 for(const rules of ['1.5.2','1.6.0']){
 const book=createBook(1),chapter=book.chapters[0];const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([rules,chapter.title,chapter.units])));
 chapter.knowledgeDraft={fingerprint:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join(''),parts:[{start:0,end:1,lessons:[point]}]};
 await generateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async()=>{throw Error('Extraction must not repeat');}});assert.equal(chapter.lessons.length,1);
 }
});

test('completed legacy integration and review checkpoints publish without repeating AI work',async()=>{
 for(const [rules,version]of [['1.5.2','1.1.0'],['1.6.0','2.0.0']])for(const stage of ['assignment','review','complete']){
  const book=createBook(2),chapter=book.chapters[0];chapter.lessons=[point,{...point,title:'性质',start:2,end:2}];
  const identity=chapter.lessons.map(lesson=>({title:lesson.title,group:lesson.group,start:lesson.start,end:lesson.end,sourceRanges:lesson.sourceRanges,subtopics:lesson.subtopics}));
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([version,rules,chapter.title,chapter.units,identity])));
  const topic={title:'完整概念',group:'基础',goal:'理解并应用',members:[1,2]};
  chapter.knowledgeIntegrationDraft={fingerprint:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join(''),stage,
    blueprint:[{title:topic.title,group:topic.group,goal:topic.goal}],...(stage!=='assignment'&&{topics:[topic]}),...(stage==='complete'&&{reviewed:[topic]})};
  let calls=0;
  await consolidateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async(prompt,json,options)=>{
    calls++;assert.equal(options.reasoning,false);
    if(stage==='assignment'){assert(prompt.startsWith('一次完成全章'));assert.match(prompt,/已有主题蓝图可复用/);}
    else{assert.equal(stage,'review');assert(prompt.startsWith('你是教材主编'));}
    return {topics:[topic]};
  }});
  assert.equal(calls,stage==='complete'?0:1);assert.equal(chapter.lessons[0].title,'完整概念');
 }
});
test('combined integration checks every candidate and waits for explicit continuation',async()=>{
 const book=createBook(2),chapter=book.chapters[0];chapter.lessons=[point,{...point,title:'性质',start:2,end:2}];let calls=0;
 const input={target:book,chapter,save:async()=>{},ask:async prompt=>{if(++calls===1)return {topics:[{title:'完整概念',group:'基础',goal:'理解',members:[1]}]};assert.match(prompt,/遗漏/);return merged(prompt);}};
 await assert.rejects(consolidateChapterKnowledge(input),/遗漏/);assert.equal(calls,1);
 await consolidateChapterKnowledge(input);
 assert.equal(calls,2);assert.equal(chapter.lessons.length,1);assert.equal(chapter.knowledgeIntegrationDraft,undefined);
});
test('explicit semantic ambiguity gets one light review and resumes only that review after failure',async()=>{
 let book=createBook(2),chapter=book.chapters[0],disk;chapter.lessons=[point,{...point,title:'性质',start:2,end:2}];
 await assert.rejects(consolidateChapterKnowledge({target:book,chapter,save:async b=>{disk=structuredClone(b);},ask:async prompt=>{if(prompt.startsWith('你是教材主编'))throw Error('Review unavailable');return {...merged(prompt),needsReview:true,reviewReason:'语义歧义'};}}),/Review unavailable/);
 assert(disk.chapters[0].knowledgeIntegrationDraft.topics);book=disk;chapter=book.chapters[0];let calls=0;
 await consolidateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async(prompt,json,options)=>{calls++;assert(prompt.startsWith('你是教材主编'));assert.equal(options.reasoning,false);return {topics:JSON.parse(prompt.split('审校资料：\n')[1].split('\n上次校验失败：')[0]).topics};}});
 assert.equal(calls,1);
});
test('merges preserve noncontiguous source, back up old lectures and keep unchanged learning data',async()=>{
 const book=createBook(6),chapter=book.chapters[0];chapter.lessons=[{title:'Cardano公式',start:1,end:2,text:'旧讲解'},{title:'另一个主题',start:3,end:3,exercises:{saved:true}},{title:'三次方程判别式',start:5,end:6}];const before=structuredClone(chapter.lessons);
 await consolidateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async()=>({topics:[{title:'三次方程求解',group:'方程',goal:'求根并判断类型',members:[1,3]},{title:'另一个主题',group:'方程',goal:'完成任务',members:[2]}]})});
 assert.deepEqual(chapter.lessons[0].sourceRanges,[{start:1,end:2},{start:5,end:6}]);assert.deepEqual(knowledgeSourceUnits(chapter,chapter.lessons[0]),['正文0','正文1','正文4','正文5']);assert.deepEqual(chapter.lessons[1].exercises,{saved:true});restoreChapterKnowledge(chapter);assert.deepEqual(chapter.lessons,before);
});
test('truncation expands only the combined stage budget',async()=>{
 const book=createBook(2),chapter=book.chapters[0];chapter.lessons=[point,{...point,title:'性质',start:2,end:2}];const budgets=[];
 const input={target:book,chapter,save:async()=>{},ask:async(prompt,json,options)=>{budgets.push(options.maxTokens);if(budgets.length===1)throw Object.assign(Error('Truncated'),{retryable:true,code:'AI_OUTPUT_TRUNCATED'});return merged(prompt);}};
 await assert.rejects(consolidateChapterKnowledge(input),/Truncated/);assert.deepEqual(budgets,[12000]);
 await consolidateChapterKnowledge(input);assert.deepEqual(budgets,[12000,24000]);
});
test('native unit, lesson and subsection paths reuse boundaries without losing lessons 26 and 27',()=>{
 const groups=[{title:'第7单元 森赴北京',nativePath:['第7单元 森赴北京'],units:['单元导读']},...['第25课 资料','第26课 自行车','第27课 地震'].flatMap(title=>[{title,nativePath:['第7单元 森赴北京',title],units:[title]},{title:'语法',nativePath:['第7单元 森赴北京',title,'语法'],units:['语法内容']}])];
 const chapters=chaptersFromNativeGroups(groups);assert.equal(chapters.length,3);assert.equal(chapters[1].title,'第26课 自行车');assert.equal(chapters[2].title,'第27课 地震');assert(chapters.every(c=>c.unitTitle==='第7单元 森赴北京'&&!c.needsStructure));assert.deepEqual(chapters.flatMap(c=>c.units),groups.flatMap(g=>g.units));assert.equal(chapters[0].sections[0].title,'语法');
 const partial=chaptersFromNativeGroups([{title:'第7单元 森赴北京',nativePath:['第7单元 森赴北京'],units:['第25课、26课、27课正文']}]);assert(partial[0].needsStructure);assert.equal(partial[0].unitTitle,'第7单元 森赴北京');
});
test('native PDF destinations reject invalid ordering and flag same-page chapter conflicts',()=>{
 assert.equal(nativePdfBookmarks([{title:'章',page:99,path:['章']}],5).size,0);
 assert.equal(nativePdfBookmarks([{title:'A',page:3,path:['A']},{title:'B',page:2,path:['B']}],5).size,0);
 const map=nativePdfBookmarks([{title:'第1章 A',page:1,path:['第1章 A']},{title:'第一节',page:1,path:['第1章 A','第一节']},{title:'第2章 B',page:1,path:['第2章 B']}],5);assert(map.get(1).uncertain);
 assert.equal(chaptersFromNativeGroups([{title:'未知',units:['正文']}]),null);
});

