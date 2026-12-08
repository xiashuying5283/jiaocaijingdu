import test from 'node:test';
import assert from 'node:assert/strict';
import { validateLessonAudit, validateLessonPlan, parseLessonPlan, applyLessonPatches, lessonBlocks, parseLessonStart } from '../src/shared/rules/explanation-rules.js';
const draft='## 换元\n\n展开后核对系数，验证二次项消失。';
const plan={subject:'mathematics',containsCalculations:true,needsDeepReasoning:true,goal:'说明换元',route:[{heading:'换元',purpose:'消去二次项',bridge:'展开系数'}],symbols:[],sourceChecks:[],unresolved:[],additionalSourceUnits:[]};
const error={type:'math_error',location:'第2段',detail:'常数项有误',fix:'重新展开'};
const prepare=value=>'[[PREPARE_LESSON]]\n'+JSON.stringify(value);
const fixture=()=>{const lesson={title:'换元',start:1,end:1,text:'原有讲解'};const chapter={title:'第一章',units:['〔PDF 第 29 页〕原文'],lessons:[lesson]};const target={id:'test',name:'教材',chapters:[chapter]};return {target,chapter,lesson,language:'zh',settings:{model:'primary',reviewModel:'reviewer'}};};


test('patch IDs reject invalid or overlapping ranges, handle duplicate paragraphs and preserve whitespace',()=>{
 assert.throws(()=>applyLessonPatches({edits:[{block:9,text:'X'}]},draft),/有效的段落编号/);
 assert.throws(()=>applyLessonPatches({edits:[{block:2,text:''}]},draft),/不能为空/);
 assert.throws(()=>applyLessonPatches({edits:[{block:1,endBlock:2,text:'X'},{block:2,text:'Y'}]},draft),/重叠/);
 assert.equal(applyLessonPatches({edits:[{block:2,text:'新的。'}]},'重复。\n\n重复。').text,'重复。\n\n新的。');
 const spaced='  ## 标题\n\n\n甲。\n\n乙。  ';assert.equal(applyLessonPatches({edits:[{block:2,endBlock:3,text:'丙。'}]},spaced).text,'  ## 标题\n\n\n丙。  ');assert.deepEqual(lessonBlocks(spaced).map(b=>b.id),[1,2,3]);
 assert.equal(applyLessonPatches({edits:[{block:2,text:'丙。'}]},'## 标题\r\n\r\n甲。\r\n\r\n乙。').text,'## 标题\r\n\r\n丙。\r\n\r\n乙。');
});

test('unambiguous patch envelopes normalize locally but empty or ambiguous results cannot pass',()=>{
 const edit={block:2,text:'修正后的正文。'};
 for(const value of [{edits:[edit]},{patches:[edit]},{replacements:[edit]},[edit],edit]){
  assert.equal(applyLessonPatches(value,draft).text,'## 换元\n\n修正后的正文。');
 }
 assert.throws(()=>applyLessonPatches({edits:[],patches:[edit]},draft),{code:'AI_PATCH_FORMAT'});
 assert.throws(()=>applyLessonPatches({edits:[]},draft),{code:'AI_PATCH_EMPTY'});
 assert.throws(()=>applyLessonPatches({text:'整篇讲解'},draft),{code:'AI_PATCH_FORMAT'});
 assert.throws(()=>applyLessonPatches({edits:[edit,edit,edit]},draft),{code:'AI_PATCH_COUNT'});
 assert.throws(()=>applyLessonPatches({edits:[{block:2,text:'展开后核对系数，验证二次项消失。'}]},draft),{code:'AI_PATCH_EMPTY'});
 const value=applyLessonPatches({edits:[{block:1,text:'## 换元'},edit]},draft);
 assert.equal(value.changes.length,1);assert.equal(value.text,'## 换元\n\n修正后的正文。');
});

test('typed content errors remain blocking',()=>{assert.throws(()=>validateLessonAudit({verdict:'pass',issues:[error]}),/不能判pass/);});
test('explicit suggestions cannot cause a deep uncertainty review',()=>{
 assert.equal(validateLessonAudit({verdict:'needs_review',issues:[{type:'suggestion',location:'说明',detail:'可润色',fix:'可选'}]}).verdict,'pass');
});

test('source preparation needs only evidence requests, never a complete teaching plan',()=>{
 const data=fixture();
 for(const metadata of [{},{subject:'math',route:[],symbols:null,needsDeepReasoning:'true'},
  {route:['为什么换元',{heading:'展开系数'}],containsCalculations:null}]){
  const result=parseLessonStart(prepare({...metadata,sourceChecks:[{page:'29',reason:'核对字形'}],unresolved:null}),data.chapter,data.lesson);
  assert.deepEqual(result.plan.sourceChecks,[{page:29,reason:'核对字形'}]);
  assert.equal(result.plan.goal,'换元');assert.equal(result.plan.needsDeepReasoning,true);
 }
 assert.equal(parseLessonPlan({unresolved:['变量字形仍不能确定']},[29],[],{goal:'换元'}).unresolved[0].detail,'变量字形仍不能确定');
 assert.equal(parseLessonStart('```markdown\n'+draft+'\n```',data.chapter,data.lesson).draft,draft);
});

test('source requests normalize duplicate known IDs but reject unknown pages and missing concerns with exact fields',()=>{
 const result=validateLessonPlan({additionalSourceUnits:[{index:'2',reason:'定义续文'},{index:2,reason:'适用条件'},{index:1,reason:'已提供正文'}]},
  [29,30],[2],{providedUnitIds:[1]});
 assert.deepEqual(result.additionalSourceUnits,[{index:2,reason:'定义续文；适用条件'}]);
 const invalid=[
  [{sourceChecks:[{page:2,reason:'片段号不能当页码'}]},'sourceChecks[0].page'],
  [{additionalSourceUnits:[{index:30,reason:'页码不能当片段号'}]},'additionalSourceUnits[0].index'],
  [{sourceChecks:[{page:29}]},'sourceChecks[0].reason'],
  [{unresolved:[{location:'原页'}]},'unresolved[0].detail'],
  [{sourceChecks:{}},'sourceChecks'],
  [{sourceRestatements:[{location:'原页'}],sourceChecks:[]},'sourceRestatements[0].restated'],
 ];
 for(const [value,field] of invalid){assert.throws(()=>validateLessonPlan(value,[29,30],[2]),error=>{
  assert.equal(error.code,'AI_SOURCE_PLAN_FORMAT');assert.equal(error.field,field);assert(error.message.includes(field));return true;
 });}
 assert.throws(()=>validateLessonPlan({additionalSourceUnits:Array.from({length:9},(_,i)=>({index:i+1,reason:'原文'}))},[],Array.from({length:9},(_,i)=>i+1)),/最多请求8项/);
 assert.throws(()=>parseLessonPlan('{"unresolved":["\\sqrt2"]}',[],[]),{code:'AI_SOURCE_PLAN_FORMAT',field:'JSON'});
});
