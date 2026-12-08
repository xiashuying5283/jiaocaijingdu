import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetOriginalOutlineEvidence,refinePrintedChapterOutline,generateChapterKnowledge} from '../src/shared/knowledge.js';
import {AI_INPUT_CHARACTER_LIMIT,assertAIInputBudget,AI_CONTRACTS} from '../src/shared/ai-contracts.js';

test('long-book evidence preserves every page range and full contents within the shared input budget',()=>{
 const evidence={unitCount:3500,contents:[{page:2,text:'1.1 资产分类 1\n'.repeat(1600)}],frontMatter:[{page:1,text:'ISBN Copyright'}],bookmarks:[],pageLabels:[],
  pages:Array.from({length:3500},(_,i)=>({page:i+1,start:i+1,end:i+1,opening:'正文摘要'.repeat(20),headings:[{unit:i+1,text:'1.1 节标题'+('内容'.repeat(20))}]}))};
 const before=JSON.stringify(evidence),bounded=budgetOriginalOutlineEvidence(evidence);
 assert(JSON.stringify(bounded).length<AI_INPUT_CHARACTER_LIMIT-12000);assert.deepEqual(bounded.contents,evidence.contents);
 assert.deepEqual(bounded.pages.map(({page,start,end})=>({page,start,end})),evidence.pages.map(({page,start,end})=>({page,start,end})));
 assert.equal(JSON.stringify(evidence),before);assert.throws(()=>assertAIInputBudget('x'.repeat(AI_INPUT_CHARACTER_LIMIT+1)),{code:'AI_INPUT_TOO_LARGE'});
});

const fixture=()=>({chapters:[1,2].map(n=>({title:'第'+n+'章 基础',units:[n+'.1 资产分类\n甲\n'+n+'.2 投资方法\n乙'],lessons:[]})),
 evidence:{contents:[{text:'1.1 资产分类 1\n1.2 投资方法 2\n2.1 资产分类 3\n2.2 投资方法 4'}]}});
const choose=prompt=>({assignments:JSON.parse(prompt.split('\n').at(-1)).candidates.map(item=>({id:item.id,title:item.title,unitTitle:item.chapter}))});

test('later chapter failure resumes from verified chapter choices instead of another whole-book request',async()=>{
 const input=fixture(),checkpoint={};let calls=0,saves=0;
 const first=async(prompt,_json,options)=>{calls++;assert.equal(options.contract,'chapter-assignments');assert(prompt.length<AI_INPUT_CHARACTER_LIMIT);if(calls===2)throw Error('second chapter offline');return choose(prompt);};
 await assert.rejects(refinePrintedChapterOutline({...input,checkpoint,saveCheckpoint:async()=>{saves++;},ask:first}),/offline/);
 assert.equal(saves,1);assert(checkpoint[0]);assert.equal(checkpoint[1],undefined);
 const result=await refinePrintedChapterOutline({...input,checkpoint,saveCheckpoint:async()=>{saves++;},ask:async prompt=>{calls++;assert(prompt.includes('第2章 基础'));return choose(prompt);}});
 assert.equal(calls,3);assert.equal(saves,2);assert.equal(result.chapters.length,4);assert(result.refined);
});

test('stopping between chapter checkpoints preserves completed choices and prevents another model call',async()=>{
 const input=fixture(),checkpoint={};let stopped=false,calls=0;
 await assert.rejects(refinePrintedChapterOutline({...input,checkpoint,shouldStop:()=>stopped,saveCheckpoint:async()=>{stopped=true;},ask:async prompt=>{calls++;return choose(prompt);}}),{code:'TASK_CANCELLED'});
 assert.equal(calls,1);assert(checkpoint[0]);assert.equal(checkpoint[1],undefined);
});

test('missing source coverage uses a forced structured contract',async()=>{
 const chapter={title:'第一章 基础',units:['集合定义。','集合的配套例子。'],lessons:[]},target={name:'教材',chapters:[chapter]};let calls=0;
 await generateChapterKnowledge({target,chapter,save:async()=>{},ask:async(_prompt,_json,options)=>{
  calls++;
  if(calls===1){assert.equal(options.contract,'knowledge-directory');return {lessons:[{title:'集合',group:'集合',learningGoal:'理解集合及其表示',subtopics:[],sourceRanges:[{start:1,end:1}],sourceAnchors:[]}],excluded:[]};}
  assert.equal(options.contract,'knowledge-coverage');return {attachments:[{lessonId:1,sourceRanges:[{start:2,end:2}],sourceAnchors:[],subtopics:[]}],lessons:[],excluded:[]};
 }});
 assert.equal(calls,2);assert(AI_CONTRACTS['knowledge-extraction']);assert(AI_CONTRACTS['knowledge-coverage']);
});
