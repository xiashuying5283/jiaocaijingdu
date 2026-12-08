import test from 'node:test';
import assert from 'node:assert/strict';
import {generateExplanation,restoreExplanation} from '../src/shared/explanations.js';
import {prepareLessonSourceUnitIds,lessonSourceChecks,validateLessonAudit} from '../src/shared/rules/explanation-rules.js';
import {nativePdfTextEvidence} from '../src/shared/math-content.js';

const draft='## 换元\n\n展开后核对系数。\n\n## 例子\n\n计算 $2+2=5$。\n\n## 方法小结\n\n保持总结。';
const clear={additionalSourceUnits:[],sourceChecks:[],unresolved:[]};
const pass={verdict:'pass',issues:[]};
const concern={type:'math_error',blocks:[4],location:'第4段',detail:'计算错误',fix:'计算2+2'};
const gate=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const fixture=()=>{
 const lesson={title:'换元',start:2,end:2,text:'旧讲解'},chapter={title:'第一章',units:['前一节。','〔PDF 第 29 页〕本节定义。','〔PDF 第 30 页〕完整条件。','其他小节。'],sections:[{title:'本节',start:2,end:3}],lessons:[lesson]};
 return {target:{id:'test',name:'教材',chapters:[chapter]},chapter,lesson,language:'zh',settings:{model:'primary',reviewModel:'reviewer'},save:async()=>{}};
};
const answer=prompt=>prompt.startsWith('先核对教材证据')?structuredClone(clear):prompt.startsWith('你是独立教材审校者')?structuredClone(pass):draft;

test('lecture publication removes self tests before the background audit and preserves worked examples',async()=>{
 const data=fixture();
 const result=await generateExplanation({...data,ask:async prompt=>{
  if(prompt.startsWith('先核对教材证据'))return clear;
  if(prompt.startsWith('你是独立教材审校者')){
   assert.equal(data.lesson.texts.zh,draft);assert.doesNotMatch(data.lesson.explanationDrafts.zh.draft,/## 自测|## 参考答案/);return pass;
  }
  return draft+'\n\n## 自测\n\n自测题。\n\n## 参考答案\n\n自测答案。';
 }});
 assert.equal(result.status,'complete');assert.equal(data.lesson.texts.zh,draft);
});

test('complete native subsection is prepared first, then one thinking body and one fast review',async()=>{
 const data=fixture(),calls=[];
 const result=await generateExplanation({...data,ask:async(prompt,json,options)=>{
  calls.push({prompt,json,...options});
  if(calls.length===1){assert.match(prompt,/本节定义/);assert.match(prompt,/完整条件/);assert(!prompt.includes('"source":["前一节。"'));}
  if(prompt.startsWith('你是独立教材审校者'))assert.equal(data.lesson.texts.zh,draft);
  return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.deepEqual(calls.map(call=>call.reasoning),[false,true,false]);
 assert.deepEqual(calls.map(call=>call.json),[true,false,true]);assert.equal(calls[1].maxTokens,32000);
 assert.deepEqual(data.lesson.explanationReviews.zh.sourceUnitIds,[2,3]);assert.equal(data.lesson.explanationReviews.zh.status,'complete');
 assert.equal(data.lesson.explanationHistory.zh.length,1);restoreExplanation(data.lesson,'zh');assert.equal(data.lesson.texts.zh,'旧讲解');
});

test('section preparation is bounded, preserves original ranges and never fills an unrelated chapter',()=>{
 const data=fixture();assert.deepEqual(prepareLessonSourceUnitIds(data.chapter,data.lesson),[2,3]);
 data.chapter.sections=[];data.chapter.units=Array.from({length:30},()=> '正文。');
 assert.deepEqual(prepareLessonSourceUnitIds(data.chapter,data.lesson),[1,2,3]);
 data.chapter.sections=[{start:1,end:30}];assert.deepEqual(prepareLessonSourceUnitIds(data.chapter,data.lesson),[2]);
 data.lesson.sourceRanges=[{start:2,end:2},{start:27,end:28}];
 assert.deepEqual(prepareLessonSourceUnitIds(data.chapter,data.lesson),[2,27,28]);
});

test('an unresolved source question cannot trigger a whole-chapter fallback or a thinking request',async()=>{
 const data=fixture(),calls=[];
 const result=await generateExplanation({...data,ask:async(prompt,json,options)=>{
  calls.push(options);return {...clear,unresolved:[{location:'定义',detail:'条件未明确'}]};
 }});
 assert.equal(result.status,'needs_review');assert.equal(calls.length,1);assert.equal(calls[0].reasoning,false);
 assert.deepEqual(data.lesson.explanationDrafts.zh.sourceUnitIds,[2,3]);assert.equal(data.lesson.texts?.zh,undefined);
});

test('explicit missing evidence is fetched before the single thinking body request',async()=>{
 const data=fixture();let preparations=0;const calls=[];
 const result=await generateExplanation({...data,ask:async(prompt,json,options)=>{
  calls.push(options);
  if(prompt.startsWith('先核对教材证据'))return ++preparations===1?{...clear,additionalSourceUnits:[{index:4,reason:'该定义的特例'}]}:clear;
  return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.equal(preparations,2);assert.equal(calls.filter(call=>call.reasoning).length,1);
 assert.deepEqual(data.lesson.explanationReviews.zh.sourceUnitIds,[2,3,4]);
});

test('ambiguous source uses an actual page image before writing and never invents a page',async()=>{
 const data=fixture();let preparations=0,reads=0;
 const result=await generateExplanation({...data,readPages:async pages=>{reads++;assert.deepEqual(pages,[29]);return ['image'];},ask:async(prompt,json,options)=>{
  if(prompt.startsWith('先核对教材证据')){
   if(++preparations===1)return {...clear,sourceChecks:[{page:29,reason:'核对字形'}]};
   assert.deepEqual(options.images,['image']);return clear;
  }return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.equal(reads,1);assert.deepEqual(data.lesson.explanationReviews.zh.sourcePages,[29]);
});

test('unresolved OCR locations recover real PDF pages, not fragment indices or guessed pages',()=>{
 const chapter={units:['〔PDF 第 37 页〕前文','〔PDF 第 38 页〕术语','〔PDF 第 39 页〕图形']};
 const checks=lessonSourceChecks(chapter,{sourceChecks:[{page:37,reason:'原页检查'}],unresolved:[
  {location:'片段2-3 调音器官',detail:'OCR 术语和图内标签需原页核对'},
  {location:'片段99（PDF第99页）',detail:'OCR 残缺'},
  {location:'概念关系',detail:'需要进一步推导'},
 ]});
 assert.deepEqual(checks.map(item=>item.page),[37,38,39]);
 assert.match(checks[1].reason,/术语和图内标签/);
});

test('an OCR issue in unresolved automatically fetches its page before the thinking body',async()=>{
 const data=fixture();let preparations=0,reads=0;
 const result=await generateExplanation({...data,readPages:async pages=>{reads++;assert.deepEqual(pages,[29]);return ['original-page'];},ask:async(prompt,json,options)=>{
  if(prompt.startsWith('先核对教材证据')){
   if(++preparations===1)return {...clear,unresolved:[{location:'片段2 关键术语',detail:'OCR 文字残缺，需要原页核对'}]};
   assert.deepEqual(options.images,['original-page']);
   return {...clear,sourceRestatements:[{location:'PDF第29页',restated:'原图确认术语'}]};
  }
  return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.equal(reads,1);assert.equal(preparations,2);
 assert.deepEqual(data.lesson.explanationReviews.zh.sourcePages,[29]);
});

test('continuing an unresolved-only OCR checkpoint reattaches its page in the first request',async()=>{
 const data=fixture(),issue={location:'片段2（PDF第29页）',detail:'OCR 字形需核对原页'};
 const pending=await generateExplanation({...data,ask:async()=>({...clear,unresolved:[issue]})});
 assert.equal(pending.status,'needs_review');let preparations=0;
 const result=await generateExplanation({...data,readPages:async pages=>{assert.deepEqual(pages,[29]);return ['original-page'];},ask:async(prompt,json,options)=>{
  if(prompt.startsWith('先核对教材证据')){preparations++;assert.deepEqual(options.images,['original-page']);return clear;}
  return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.equal(preparations,1);
});

test('unresolved critical evidence remains blocked after an unsuccessful page check',async()=>{
 const data=fixture();let reads=0,preparations=0;
 const result=await generateExplanation({...data,readPages:async()=>{reads++;return ['unreadable-page'];},ask:async(prompt,json,options)=>{
  preparations++;assert.equal(options.reasoning,false);
  return {...clear,unresolved:[{location:'片段2',detail:'OCR 残缺，原页关键字形仍无法辨认'}]};
 }});
 assert.equal(result.status,'needs_review');assert.equal(reads,1);assert.equal(preparations,2);
 assert.equal(data.lesson.texts?.zh,undefined);assert.match(data.lesson.explanationDrafts.zh.issues[0],/仍无法辨认/);
});

test('body is published and the foreground returns while background review is still blocked',async()=>{
 const data=fixture(),review=gate(),entered=gate();
 const result=await generateExplanation({...data,deferReview:true,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者')){entered.resolve();await review.promise;return pass;}return answer(prompt);
 }});
 await entered.promise;assert.equal(result.status,'published');assert.equal(data.lesson.texts.zh,draft);
 assert.equal(data.lesson.explanationReviews.zh.status,'reviewing');assert(data.lesson.explanationDrafts.zh);
 review.resolve();assert.equal((await result.background).status,'complete');assert.equal(data.lesson.explanationDrafts.zh,undefined);
 assert.equal(data.lesson.explanationHistory.zh.length,1);
});

test('background network failure keeps the published body, then resumes review without rewriting',async()=>{
 const data=fixture();
 const result=await generateExplanation({...data,deferReview:true,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者'))throw Error('Connection unavailable');return answer(prompt);
 }});
 await assert.rejects(result.background,/Connection unavailable/);assert.equal(data.lesson.texts.zh,draft);
 assert.equal(data.lesson.explanationReviews.zh.status,'error');let calls=0;
 await generateExplanation({...data,ask:async prompt=>{calls++;assert(prompt.startsWith('你是独立教材审校者'));return pass;}});
 assert.equal(calls,1);assert.equal(data.lesson.explanationHistory.zh.length,1);
});

test('deep uncertainty review receives only the flagged paragraphs and nearby context',async()=>{
 const data=fixture();let audits=0;
 const result=await generateExplanation({...data,ask:async(prompt,json,options)=>{
  if(prompt.startsWith('你是独立教材审校者')){
   audits++;
   if(!options.reasoning)return {verdict:'revise',issues:[concern]};
   assert.equal(options.maxTokens,12000);assert.match(prompt,/只复核以下具体疑点/);
   assert(!prompt.includes('"text":"保持题目。"'));assert(!prompt.includes('"text":"展开后核对系数。"'));
   assert.match(prompt,/计算 \$2\+2=5\$/);return pass;
  }return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.equal(audits,2);
 assert(data.lesson.explanationReviews.zh.timings.some(entry=>entry.stage==='focused_review'));
});

test('unlocatable critical concerns keep the body readable without falling back to a whole-document deep review',async()=>{
 const data=fixture();let audits=0;
 const result=await generateExplanation({...data,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者')){audits++;return {verdict:'needs_review',issues:[{type:'misquote',location:'未定位位置',detail:'需要核实引用'}]};}return answer(prompt);
 }});
 assert.equal(result.status,'needs_review');assert.equal(audits,1);assert.equal(data.lesson.texts.zh,draft);
 assert.equal(data.lesson.explanationReviews.zh.status,'needs_review');
});

test('confirmed error gets one local patch and a changed-paragraph review; correct prose and history survive',async()=>{
 const data=fixture();let audits=0,patches=0;
 const result=await generateExplanation({...data,ask:async(prompt,json,options)=>{
  if(prompt.startsWith('你是独立教材审校者')){
   audits++;if(audits<=2)return {verdict:'revise',issues:[concern]};
   assert.match(prompt,/只复核以下修改段落/);assert(!prompt.includes('"text":"保持题目。"'));return pass;
  }
  if(prompt.startsWith('只修正讲解')){patches++;return {edits:[{block:4,text:'计算 $2+2=4$。'}]};}return answer(prompt);
 }});
 assert.equal(result.status,'complete');assert.equal(patches,1);assert.equal(audits,3);
 assert.equal(data.lesson.texts.zh,draft.replace('2+2=5','2+2=4'));assert.equal(data.lesson.explanationHistory.zh.length,1);
});

test('suggestions cannot trigger deep review or patching, including missing optional fix',async()=>{
 const data=fixture();let calls=0;
 await generateExplanation({...data,ask:async prompt=>{calls++;return prompt.startsWith('你是独立教材审校者')?{verdict:'revise',issues:[{type:'suggestion',location:'引入',detail:'可增加一个例子'}]}:answer(prompt);}});
 assert.equal(calls,3);assert.equal(data.lesson.explanationReviews.zh.audit.verdict,'pass');
 assert.throws(()=>validateLessonAudit({verdict:'revise',issues:[{type:'math_error',location:'计算'}]}),{code:'AI_AUDIT_FORMAT',field:'issues[0].detail'});
});

test('a replaced background job cannot overwrite a newly generated explanation',async()=>{
 const data=fixture(),oldReview=gate(),entered=gate();
 const old=await generateExplanation({...data,deferReview:true,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者')){entered.resolve();await oldReview.promise;return pass;}return answer(prompt);
 }});await entered.promise;
 const newer='## 新讲解\n\n新的正文。';
 await generateExplanation({...data,restart:true,ask:async prompt=>prompt.startsWith('先核对教材证据')?clear:prompt.startsWith('你是独立教材审校者')?pass:newer});
 oldReview.resolve();assert.equal((await old.background).status,'stopped');assert.equal(data.lesson.texts.zh,newer);
 assert.equal(data.lesson.explanationReviews.zh.status,'complete');
});

test('restoring an earlier version cancels a running review without publishing its draft again',async()=>{
 const data=fixture(),review=gate(),entered=gate();
 const result=await generateExplanation({...data,deferReview:true,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者')){entered.resolve();await review.promise;return pass;}return answer(prompt);
 }});await entered.promise;restoreExplanation(data.lesson,'zh');review.resolve();
 assert.equal((await result.background).status,'stopped');assert.equal(data.lesson.texts.zh,'旧讲解');
});

test('invalid source ranges stop after one strict preparation and retain diagnostics',async()=>{
 const data=fixture();let preparations=0,repairs=0,bodies=0;
 await assert.rejects(generateExplanation({...data,ask:async(prompt,json,options)=>{
  if(prompt.startsWith('先核对教材证据')){preparations++;return JSON.stringify({sourceChecks:[{page:999,reason:'核对'}]});}
  if(prompt.startsWith('只修正原文补取请求')){
   repairs++;assert.equal(options.reasoning,false);assert.equal(data.lesson.explanationDrafts.zh.sourceResponseFailures[0].field,'sourceChecks[0].page');return JSON.stringify(clear);
  }
  if(!prompt.startsWith('你是独立教材审校者'))bodies++;return answer(prompt);
 }}),{code:'AI_SOURCE_PLAN_FORMAT'});
 assert.equal(preparations,1);assert.equal(repairs,0);assert.equal(bodies,0);
 assert.equal(data.lesson.explanationDrafts.zh.sourceResponseFailures[0].field,'sourceChecks[0].page');
});

test('explicit continuation replaces the invalid strict response without hidden retries',async()=>{
 const data=fixture(),malformed=JSON.stringify({sourceChecks:[{page:999,reason:'核对'}]});
 await assert.rejects(generateExplanation({...data,ask:async()=>malformed}),{code:'AI_SOURCE_PLAN_FORMAT',field:'sourceChecks[0].page'});
 assert.equal(data.lesson.explanationDrafts.zh.sourceResponseFailures.length,1);
 let calls=0;
 const result=await generateExplanation({...data,ask:async prompt=>{calls++;assert(!prompt.startsWith('只修正原文补取请求'));return answer(prompt);}});
 assert.equal(result.status,'complete');assert.equal(calls,3);
});

test('native font evidence reaches preparation, body and review without additional OCR',async()=>{
 const data=fixture();let reads=0,calls=0;
 const pages=[29,30].map(page=>nativePdfTextEvidence({items:[{str:'X',fontName:'a',transform:[12,0,0,12,10,40],width:8,height:12}]},page));
 await generateExplanation({...data,readTextPages:async requested=>{reads++;assert.deepEqual(requested,[29,30]);return {version:'1.0.0',signature:'pdf-hash',pages};},ask:async prompt=>{calls++;assert.match(prompt,/原PDF文字层与排版证据/);return answer(prompt);}});
 assert.equal(reads,1);assert.equal(calls,3);assert.equal(data.lesson.explanationReviews.zh.pdfTextEvidence.pages[0].runs,undefined);
});

test('transport truncation preserves preparation and waits for explicit continuation',async()=>{
 const data=fixture(),budgets=[];
 const ask=async(prompt,json,options)=>{
  if(prompt.startsWith('请用')){budgets.push(options.maxTokens);if(budgets.length===1)throw Object.assign(Error('truncated'),{code:'AI_OUTPUT_TRUNCATED',retryable:true});}
  return answer(prompt);
 };
 await assert.rejects(generateExplanation({...data,ask}),{code:'AI_OUTPUT_TRUNCATED'});
 assert.deepEqual(budgets,[32000]);
 await generateExplanation({...data,ask});assert.deepEqual(budgets,[32000,32000]);
});

test('a 1.6.1 checkpoint resumes its saved draft without another material or body request',async()=>{
 const data=fixture();await assert.rejects(generateExplanation({...data,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者'))throw Error('Interrupted');return answer(prompt);
 }}),/Interrupted/);
 const job=data.lesson.explanationDrafts.zh;job.version='1.6.1';delete job.publishedAt;delete job.publicationId;delete data.lesson.texts;delete data.lesson.explanationHistory;
 const inputs=[job.version,data.chapter.title,data.lesson.title,data.lesson.learningGoal,data.lesson.subtopics,data.chapter.units,[2],data.language,data.settings];
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(inputs)));job.fingerprint=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
 let calls=0;await generateExplanation({...data,ask:async prompt=>{calls++;assert(prompt.startsWith('你是独立教材审校者'));return pass;}});
 assert.equal(calls,1);assert.equal(data.lesson.texts.zh,draft);assert.equal(data.lesson.explanationDraftHistory,undefined);
});

test('figure requests are private, published before review completes, and do not block the body',async()=>{
 const data=fixture(),review=gate();
 const result=await generateExplanation({...data,deferReview:true,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者')){await review.promise;return pass;}
  return prompt.startsWith('先核对教材证据')?clear:draft+'\n\n[[REQUEST_FIGURE:29]]';
 }});
 assert.equal(result.status,'published');assert.deepEqual(data.lesson.figureRequests.zh,[29]);assert(!data.lesson.texts.zh.includes('REQUEST_FIGURE'));
 review.resolve();await result.background;
});

test('persistent substantive concerns stop after one patch while keeping the corrected body readable',async()=>{
 const data=fixture();let patches=0;
 const result=await generateExplanation({...data,ask:async prompt=>{
  if(prompt.startsWith('你是独立教材审校者'))return {verdict:'revise',issues:[concern]};
  if(prompt.startsWith('只修正讲解')){patches++;return {edits:[{block:4,text:'计算 $2+2=4$。'}]};}
  return answer(prompt);
 }});
 assert.equal(result.status,'needs_review');assert.equal(patches,1);assert(data.lesson.texts.zh.includes('2+2=4'));
 assert.equal(data.lesson.explanationReviews.zh.status,'needs_review');assert.equal(data.lesson.explanationHistory.zh.length,1);
});

test('deleting a textbook prevents a pending review from publishing or starting more AI work',async()=>{
 const data=fixture(),review=gate();let calls=0;
 const result=await generateExplanation({...data,deferReview:true,ask:async prompt=>{
  calls++;if(prompt.startsWith('你是独立教材审校者')){await review.promise;return {verdict:'revise',issues:[concern]};}return answer(prompt);
 }});
 data.target.deletedAt=Date.now();review.resolve();assert.equal((await result.background).status,'stopped');assert.equal(calls,3);
 assert.equal(data.lesson.texts.zh,draft);
});

test('English generation keeps Chinese history and cannot disable body thinking through plan metadata',async()=>{
 const data=fixture();data.language='en';data.lesson.texts={zh:'中文讲解',en:'Previous English'};
 await generateExplanation({...data,ask:async(prompt,json,options)=>{
  if(prompt.startsWith('先核对教材证据'))return {...clear,needsDeepReasoning:false};
  if(prompt.startsWith('你是独立教材审校者'))return pass;
  assert.match(prompt,/English/);assert.equal(options.reasoning,true);return '## An example\n\nBoth sides remain equal.';
 }});
 assert.equal(data.lesson.texts.zh,'中文讲解');assert.equal(data.lesson.explanationHistory.en[0].text,'Previous English');
});

test('continuing unresolved OCR evidence reattaches old page images instead of trusting historical sent pages',async()=>{
 const data=fixture();let preparations=0,reads=0;
 const issue={...clear,sourceChecks:[{page:29,reason:'确认拼音字母附加符号'}],unresolved:[{location:'声母表',detail:'带附加符号的字母仍不清楚'}]};
 const first=await generateExplanation({...data,readPages:async pages=>{reads++;assert.deepEqual(pages,[29]);return ['page29'];},ask:async(prompt,json,options)=>{
  preparations++;if(preparations===1)assert.equal(options.images,undefined);else assert.deepEqual(options.images,['page29']);return issue;
 }});
 assert.equal(first.status,'needs_review');assert.equal(preparations,2);assert.equal(reads,1);assert.equal(data.lesson.texts?.zh,undefined);
 assert.deepEqual(data.lesson.explanationDrafts.zh.verifiedPages,[29]);let calls=0;
 const resumed=await generateExplanation({...data,readPages:async pages=>{reads++;assert.deepEqual(pages,[29]);return ['page29'];},ask:async(prompt,json,options)=>{
  calls++;if(prompt.startsWith('先核对教材证据')){assert.deepEqual(options.images,['page29']);assert.match(prompt,/本次实际附带原页：\[29\]/);return clear;}return answer(prompt);
 }});
 assert.equal(resumed.status,'complete');assert.equal(reads,2);assert.equal(calls,3);assert.equal(data.lesson.texts.zh,draft);
});

test('persistent OCR uncertainty is shown as a concrete source issue and still blocks unsupported claims',async()=>{
 const data=fixture(),messages=[];let reads=0,bodies=0;
 const issue={...clear,sourceChecks:[{page:29,reason:'字母名称音表无法辨认'}],unresolved:[{location:'字母表',detail:'原图仍无法辨认名称音'}]};
 const result=await generateExplanation({...data,onProgress:value=>messages.push(value),readPages:async()=>{reads++;return ['page'];},ask:async prompt=>{if(!prompt.startsWith('先核对教材证据'))bodies++;return issue;}});
 assert.equal(result.status,'needs_review');assert.equal(reads,1);assert.equal(bodies,0);assert(messages.some(message=>message.includes('原文待核对')&&message.includes('字母表')));
});
