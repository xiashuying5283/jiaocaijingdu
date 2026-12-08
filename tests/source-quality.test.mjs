import test from 'node:test';
import assert from 'node:assert/strict';
import {generateExplanation} from '../src/shared/explanations.js';
import {validateLessonPlan,lessonSourceChecks} from '../src/shared/rules/explanation-rules.js';

test('omitting an uncertain noncore detail keeps the lesson moving without a page request or extra model stage',async()=>{
 const lesson={title:'比较方法',start:1,end:1},chapter={title:'方法概说',units:['可靠定义。示例：OCR字符不明。'],lessons:[lesson]},target={name:'教材',chapters:[chapter]};
 const note={location:'片段1的辅助例子',restated:'跳过无法确定的辅助例子，依据可靠定义讲解，不猜测原字符。'};let reads=0,calls=0;
 const original=structuredClone(chapter.units);
 const result=await generateExplanation({target,chapter,lesson,language:'zh',save:async()=>{},readPages:async()=>{reads++;return [];},ask:async(prompt,json,options)=>{
  calls++;
  if(options.contract==='source-plan')return {additionalSourceUnits:[],sourceChecks:[],unresolved:[{location:'辅助脚注',detail:'无法确定的个别字，不影响主线',critical:false}],sourceRestatements:[note]};
  assert(prompt.includes(note.restated));
  if(prompt.startsWith('你是独立教材审校者'))return {verdict:'pass',issues:[]};
  return '## 比较方法\n\n依据可靠定义说明方法。';
 }});
 assert.equal(result.status,'complete');assert.equal(reads,0);assert.equal(calls,3);
 assert.deepEqual(chapter.units,original);assert(lesson.explanationReviews.zh.sourceRestatements.some(item=>item.restated===note.restated));
 assert(lesson.explanationReviews.zh.sourceRestatements.some(item=>item.location==='辅助脚注'&&item.restated.includes('跳过')));
});

test('core page ranges request only real pages and noncore notes never trigger image work',()=>{
 const chapter={units:['〔PDF 第 6 页〕原文','〔PDF 第 7 页〕续文','〔PDF 第 8 页〕续文','〔PDF 第 20 页〕其他原文']};
 const issue={location:'PDF 第 6—8 页',detail:'OCR提取的核心条件缺字，需要核对原页'};
 assert.deepEqual(lessonSourceChecks(chapter,{unresolved:[issue]}).map(item=>item.page),[6,7,8]);
 assert.deepEqual(lessonSourceChecks(chapter,{unresolved:[{...issue,critical:false}]}),[]);
 const parsed=validateLessonPlan({sourceChecks:[{page:6,reason:'非关键的附带例子',critical:false}],unresolved:[],additionalSourceUnits:[]},[6,7,8],[],{});
 assert.deepEqual(parsed.sourceChecks,[]);assert(parsed.sourceRestatements.some(item=>item.location==='PDF 第 6 页'));
 const irrelevant=validateLessonPlan({sourceChecks:[{page:999,reason:'不影响主线的辅助信息',critical:false}],unresolved:[],additionalSourceUnits:[]},[6,7,8],[],{});
 assert.deepEqual(irrelevant.sourceChecks,[]);assert.equal(irrelevant.sourceRestatements.length,1);
});

test('a narrow introduction anchor cannot discard confirmed material from the rest of a combined theme',()=>{
 const units=['前文。','主体开始。主体结束。','另一必要内容。'],anchor={start:2,end:2,startQuote:'主体开始。',endQuote:'主体结束。'};
 const response={sourceAnchors:[anchor],sourceChecks:[],additionalSourceUnits:[],unresolved:[]};
 const incomplete=validateLessonPlan(response,[],[],{providedUnitIds:[2,3],requiredUnitIds:[2,3],units});
 assert.deepEqual(incomplete.sourceAnchors,[]);assert.equal(incomplete.sourceBoundaryStatus,'fragment');
 const complete=validateLessonPlan(response,[],[],{providedUnitIds:[2,3],requiredUnitIds:[2],units});assert.equal(complete.sourceAnchors.length,1);
});
