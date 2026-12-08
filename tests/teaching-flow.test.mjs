import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveSourceAnchors,knowledgeSourceUnits,createLessonMemory,buildLessonLearningContext,buildExplanationPrompt,recordLessonReading,buildDirectKnowledgePrompt,parseStructuredResponse,withoutLessonSelfTests} from '../src/shared/rules/textbook-rules.js';
import {validateLessonPlan} from '../src/shared/rules/explanation-rules.js';
import {generateExplanation} from '../src/shared/explanations.js';
import {generateChapterKnowledge,consolidateChapterKnowledge} from '../src/shared/knowledge.js';

const fixture=()=>{
 const intro={title:'数系扩充',learningGoal:'理解扩充数系的动机',start:1,end:1,text:'## 数系与方程\n\n从整数到有理数。\n\n## 复数域\n\n**复数可以使多项式方程有根。**'};
 const theorem={title:'代数基本定理',learningGoal:'准确陈述并解释定理条件与重数',start:2,end:2};
 const algorithm={title:'三次方程公式',learningGoal:'推导求根方法',start:2,end:3};
 const chapter={title:'第一章',units:['〔PDF 第 28 页〕\n先谈历史。数系概念开始，方程无解提出新问题，岂不',
  '〔PDF 第 29 页〕\n干脆？完整讨论到此为止。定理陈述从这里开始，计入重数，精确到重排唯一。三次公式从这里开始。','三次公式推导。'],lessons:[intro,theorem,algorithm]};
 return {intro,theorem,algorithm,chapter,book:{name:'教材',chapters:[chapter]}};
};

test('lecture removes self tests and answer sections while preserving worked examples and the next teaching section',()=>{
 assert.equal(withoutLessonSelfTests(undefined),'');
 const text='## 例题\n\n问题与完整解答。\n\n## 自测\n\n这道题请读者作答。\n\n### 提示\n\n提示。\n\n## 自测参考答案\n\n测试答案。\n\n## 方法小结\n\n适用条件。';
 const result=withoutLessonSelfTests(text);
 assert.match(result,/问题与完整解答/);assert.match(result,/适用条件/);
 assert.doesNotMatch(result,/自测|提示|测试答案|请读者作答/);
 assert.equal(withoutLessonSelfTests('## Example\n\nWorked solution.\n\n## Self-test\n\nQuestion.\n\n## Reference answers\n\nAnswer.'),'## Example\n\nWorked solution.');
 const code='## Markdown示例\n\n```md\n## 自测\n```\n\n## 正文\n\n继续讲解。';
 assert.equal(withoutLessonSelfTests(code),code);
 const {book,chapter,theorem}=fixture(),prompt=buildExplanationPrompt(book,chapter,theorem,'zh');
 assert.match(prompt,/详解不生成自测/);assert.doesNotMatch(prompt,/自测参考答案放在|并提供参考答案/);
});

test('a missing source-anchor object closer is repaired locally without altering quotes or source IDs',()=>{
 const text='{"lessons":[{"sourceAnchors":[{"start":2,"end":3,"startQuote":"定义","endQuote":"唯一"]},{"title":"下一主题"}]}';
 assert.deepEqual(parseStructuredResponse(text),{lessons:[{sourceAnchors:[{start:2,end:3,startQuote:'定义',endQuote:'唯一'}]},{title:'下一主题'}]});
 const formula={sourceAnchors:[{start:1,end:1,startQuote:'a_{n-1} [x]',endQuote:'\\sqrt{2}'}]};
 assert.deepEqual(parseStructuredResponse(JSON.stringify(formula)),formula);
 for(const invalid of ['{"lessons":[{"title":"未完成','{"lessons":[]','{"index":2 "reason":"缺逗号"}','{"unresolved":["\\sqrt2"]}'])assert.throws(()=>parseStructuredResponse(invalid));
});

test('source anchors join a split sentence and exclude neighboring topics on the same page',()=>{
 const {chapter,intro,theorem}=fixture();
 intro.sourceAnchors=[{start:1,end:2,startQuote:'数系概念开始',endQuote:'完整讨论到此为止。'}];
 theorem.sourceAnchors=[{start:2,end:2,startQuote:'定理陈述从这里开始',endQuote:'精确到重排唯一。'}];
 const motivation=knowledgeSourceUnits(chapter,intro).join('\n'),statement=knowledgeSourceUnits(chapter,theorem).join('\n');
 assert(motivation.includes('岂不'));assert(motivation.includes('干脆'));assert(!motivation.includes('先谈历史'));assert(!motivation.includes('定理陈述'));
 assert(statement.includes('计入重数'));assert(!statement.includes('完整讨论'));assert(!statement.includes('三次公式'));assert.match(statement,/PDF 第 29 页/);
});

test('anchors tolerate extraction whitespace but reject ambiguous, altered or stale quotations',()=>{
 assert.equal(resolveSourceAnchors(['甲 定义\n开始。结束 在这里。'],[{start:1,end:1,startQuote:'定义开始',endQuote:'结束在这里。'}]).spans.length,1);
 for(const quotes of [{startQuote:'定义开始',endQuote:'不在原文'}, {startQuote:'重复',endQuote:'结束'}]){
  const result=resolveSourceAnchors(['重复，定义开始。重复。结束。'],[{start:1,end:1,...quotes}]);assert.equal(result.spans.length,0);assert.deepEqual(result.invalid,[0]);
 }
 const {chapter,intro}=fixture();intro.sourceAnchors=[{start:1,end:1,startQuote:'不存在的起点',endQuote:'岂不'}];
 assert.deepEqual(knowledgeSourceUnits(chapter,intro),[chapter.units[0]],'Unverified anchors must preserve the original source rather than drop it');
});

test('overlapping source anchors do not duplicate source paragraphs after topic consolidation',()=>{
 const chapter={units:['头部。定义与性质。结束。']};
 const text=knowledgeSourceUnits(chapter,{start:1,end:1,sourceAnchors:[
  {start:1,end:1,startQuote:'头部',endQuote:'定义与性质'}, {start:1,end:1,startQuote:'定义与性质',endQuote:'结束'},
 ]}).join('');assert.equal(text.match(/定义与性质/g).length,1);
});

test('material check accepts only anchors within supplied evidence and does not add a format failure gate',()=>{
 const {chapter}=fixture(),options={providedUnitIds:[1,2],goal:'数系',units:chapter.units};
 const sourceAnchors=[{start:1,end:2,startQuote:'数系概念开始',endQuote:'完整讨论到此为止。'}];
 const result=validateLessonPlan({unresolved:[],sourceAnchors},[28,29],[3],options);assert.equal(result.sourceBoundaryStatus,'anchored');
 for(const bad of [[{...sourceAnchors[0],endQuote:'改写的句子'}]]){
  const checked=validateLessonPlan({unresolved:[],sourceAnchors:bad},[28,29],[3],options);assert.equal(checked.sourceBoundaryStatus,'fragment');assert.deepEqual(checked.sourceAnchors,[]);
 }
});

test('an anchor ending inside a statement includes the rest of that sentence without entering the next topic',()=>{
 const chapter={units:['定理：这些根精确到重排，它们是唯一的。下一主题另讲。']};
 const lesson={start:1,end:1,sourceAnchors:[{start:1,end:1,startQuote:'定理：这些根',endQuote:'精确到重排'}]};
 const source=knowledgeSourceUnits(chapter,lesson).join('');assert(source.includes('它们是唯一的。'));assert(!source.includes('下一主题'));
});

test('anchor numbering mistakes are recovered locally only when both quotations locate uniquely in provided text',()=>{
 const {chapter}=fixture();
 const result=validateLessonPlan({unresolved:[],sourceAnchors:[{start:1,end:1,startQuote:'定理陈述从这里开始',endQuote:'精确到重排唯一。'}]},[28,29],[],{providedUnitIds:[1,2],units:chapter.units});
 assert.equal(result.sourceBoundaryStatus,'anchored');assert.equal(result.sourceAnchors[0].start,2);assert.equal(result.sourceAnchors[0].end,2);
 const unknown=validateLessonPlan({unresolved:[],sourceAnchors:[{start:3,end:3,startQuote:'三次公式推导',endQuote:'三次公式推导'}]},[28,29],[3],{providedUnitIds:[1,2],units:chapter.units});
 assert.equal(unknown.sourceBoundaryStatus,'fragment');
});

test('generated content is not treated as read; neighboring goals and previous coverage stay separate',()=>{
 const {book,chapter,intro,theorem}=fixture();
 const context=buildLessonLearningContext(book,chapter,theorem,'zh');
 assert.equal(context.previousExplanations[0].generated,true);assert.equal(context.previousExplanations[0].reading.opened,false);
 assert.equal(context.previousExplanations[0].memory.headings[1],'复数域');
 assert(context.adjacentTopics.some(topic=>topic.title==='三次方程公式'&&topic.position==='after'));
 assert.equal(context.current.goal,theorem.learningGoal);
 const prompt=buildExplanationPrompt(book,chapter,theorem,'zh');
 for(const rule of ['不能声称用户学过','仍须完成本节真正负责的目标','不能强迫按目录顺序学习','教学范围与衔接约定'])assert(prompt.includes(rule));
 recordLessonReading(intro,'zh',30,1000);const read=buildLessonLearningContext(book,chapter,theorem,'zh').previousExplanations[0].reading;
 assert.equal(read.opened,true);assert.equal(read.seconds,30);assert.equal(recordLessonReading(theorem,'zh',30,1000),false);
});

test('learning summaries are bounded, reused only for the matching text, and do not require AI',()=>{
 const lesson={};const first=createLessonMemory(lesson,'## 定义\n\n**核心结论。**','zh');lesson.explanationMemories={zh:first};
 assert.strictEqual(createLessonMemory(lesson,'## 定义\n\n**核心结论。**','zh'),first);
 assert.notEqual(createLessonMemory(lesson,'## 新定义\n\n新的结论。','zh').signature,first.signature);
 const huge=createLessonMemory({},Array.from({length:100},(_,i)=>'## 标题'+i+'\n\n**'+('结论'.repeat(100))+'**').join('\n'),'zh');
 assert.equal(huge.headings.length,10);assert.equal(huge.takeaways.length,5);assert(huge.opening.length<=320);
});

test('one existing material check pins the source and one body call receives prior coverage and precise content',async()=>{
 const {book,chapter,intro,theorem}=fixture();let calls=0;
 const anchors=[{start:2,end:2,startQuote:'定理陈述从这里开始',endQuote:'精确到重排唯一。'}];
 const result=await generateExplanation({target:book,chapter,lesson:theorem,language:'zh',save:async()=>{},ask:async(prompt,json,options)=>{
  calls++;
  if(prompt.startsWith('先核对教材证据'))return {unresolved:[],sourceAnchors:anchors};
  if(prompt.startsWith('你是独立教材审校者'))return {verdict:'pass',issues:[]};
  assert.equal(options.reasoning,true);assert.match(prompt,/数系与方程/);assert.match(prompt,/复数可以使多项式方程有根/);
  const source=prompt.split('教材提取正文：\n')[1].split('\n\n原文核对结果：')[0];
  assert(source.includes('定理陈述'));assert(!source.includes('三次公式'));assert(!source.includes('先谈历史'));
  return '## 定理的准确表述\n\n计入重数，精确到重排唯一。';
 }});
 assert.equal(result.status,'complete');assert.equal(calls,3);assert.equal(theorem.explanationReviews.zh.sourceBoundaryStatus,'anchored');
 assert.deepEqual(theorem.explanationReviews.zh.sourceAnchors,anchors);assert(theorem.explanationMemories.zh);assert.equal(intro.text.includes('数系与方程'),true);
});

test('new directory generation preserves teaching ownership and verified source anchors in the existing one-call path',async()=>{
 const {chapter,book}=fixture();chapter.lessons=[];let calls=0;
 const anchors=[{start:1,end:3,startQuote:'数系概念开始',endQuote:'三次公式推导。'}];
 await generateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async prompt=>{calls++;assert.match(prompt,/缓存切块处截成两个主题/);return {lessons:[{title:'完整主题',group:'小节',learningGoal:'理解完整主题',teachingScope:{focus:['完整概念'],mentionOnly:['后续方法']},sourceRanges:[{start:1,end:3}],sourceAnchors:anchors}],excluded:[]};}});
 assert.equal(calls,1);assert.equal(chapter.lessons[0].sourceBoundaryStatus,'anchored');assert.deepEqual(chapter.lessons[0].sourceAnchors,anchors);
 assert.deepEqual(chapter.lessons[0].teachingScope.focus,['完整概念']);
});

test('merging a partly anchored set retains all source instead of silently losing an unanchored member',async()=>{
 const {book,chapter,intro,theorem}=fixture();chapter.lessons=[intro,theorem];
 intro.sourceAnchors=[{start:1,end:1,startQuote:'数系概念开始',endQuote:'岂不'}];
 await consolidateChapterKnowledge({target:book,chapter,save:async()=>{},ask:async()=>({topics:[{title:'合并主题',group:'小节',goal:'完整理解',members:[1,2],teachingScope:{focus:['完整理解'],mentionOnly:[]}}]})});
 assert.equal(chapter.lessons[0].sourceBoundaryStatus,'fragment');assert.deepEqual(knowledgeSourceUnits(chapter,chapter.lessons[0]),chapter.units.slice(0,2));
});
