import test from 'node:test';
import assert from 'node:assert/strict';
import {buildExercisePrompt,buildExerciseReviewPrompt} from '../src/shared/rules/textbook-rules.js';

const material={book:{name:'测试教材'},chapter:{units:['无关的前文。','定义、条件与数据。','无关的后文。']},lesson:{title:'比较与应用',start:2,end:2,text:'已有讲解。',learningGoal:'依据条件比较结果。',subtopics:['必要条件','数据解释']},language:'zh'};
const reviewData=prompt=>JSON.parse(prompt.slice(prompt.indexOf('{"book":')));

test('exercise prompt uses one schema with string answers and explicit choice indices',()=>{
 const prompt=buildExercisePrompt({...material,total:5,choiceCount:2});
 assert.match(prompt,/共5题，其中单项选择题2题，简答题3题/);
 const sample=JSON.parse(prompt.match(/返回 JSON (\{"questions":.*?\})。/)[1]);
 for(const question of sample.questions){assert.equal(typeof question.answer,'string');assert(question.answer.trim());assert(Array.isArray(question.options));assert(Array.isArray(question.tables));assert(Array.isArray(question.parts));}
 const choice=sample.questions.find(question=>question.type==='choice'),short=sample.questions.find(question=>question.type==='short');
 assert.equal(choice.options.length,4);assert.equal(choice.answer,choice.options[choice.answerIndex]);assert.equal(short.answerIndex,-1);assert.deepEqual(short.options,[]);
 assert.match(prompt,/二者必须对应/);assert.match(prompt,/严格满足数量与题型/);
});

test('exercise prompt separates tables and subquestions from instructions without subject-specific rules',()=>{
 const prompt=buildExercisePrompt({...material,total:3,choiceCount:0});
 assert.match(prompt,/题干prompt只写题意、必要背景和统一作答要求/);
 assert.match(prompt,/tables数组/);assert.match(prompt,/"headers":\["列名"\],"rows":\[\["单元格"\]\]/);assert.match(prompt,/列数必须与headers一致/);
 assert.match(prompt,/parts数组/);assert.match(prompt,/"label":"\(1\)","prompt":"这一小问的完整要求"/);
 assert.match(prompt,/不要把同样的表格或小问重复塞回prompt/);assert.match(prompt,/普通文本题不必强加表格或小问/);
 assert.match(prompt,/answer和explanation使用有效Markdown/);assert.match(prompt,/完整表头、表头分隔线，每行独占一行/);assert.match(prompt,/表格前后留空行/);assert.match(prompt,/每项独立成行并以空行分隔/);assert.match(prompt,/JSON字符串中的换行使用\\n编码/);
 assert.match(prompt,/有效LaTeX并用\$\.\.\.\$或\$\$\.\.\.\$\$包裹/);
 assert(!/动词|形容词|日语/.test(prompt));assert.match(prompt,/定义、条件与数据/);assert(!prompt.includes('无关的前文'));assert(!prompt.includes('无关的后文'));
});

test('short-answer review receives complete structured tables and parts without altering math or line breaks',()=>{
 const question={prompt:'依据数据回答以下小问。',tables:[{headers:['条件','结果'],rows:[['$x>0$','增大'],['$x<0$','减小']]}],parts:[{label:'(1)',prompt:'比较两种条件。'},{label:'(2)',prompt:'说明 $x=0$ 时的结果。'}],answer:'1. 两种条件不同。\n\n2. 当 $x=0$ 时需另作判断。',explanation:'应分别考察条件。'};
 const response='(1) 条件不同。\n\n(2) 需要额外信息。',prompt=buildExerciseReviewPrompt({...material,question,response}),data=reviewData(prompt);
 assert.equal(data.question,question.prompt);assert.deepEqual(data.tables,question.tables);assert.deepEqual(data.parts,question.parts);assert.equal(data.referenceAnswer,question.answer);assert.equal(data.referenceExplanation,question.explanation);assert.equal(data.response,response);assert.equal(data.source,'定义、条件与数据。');
 assert.match(prompt,/不能只评阅question文字/);assert.match(prompt,/按parts中的label分段或列成列表/);assert.match(prompt,/完整表头、表头分隔线，每行独占一行/);assert.match(prompt,/表格前后留空行/);assert.match(prompt,/有效LaTeX/);
});

test('legacy text-only review remains valid and preserves direct non-thinking grading instructions',()=>{
 const question={prompt:'说明必要条件。',answer:'必要条件需要满足。',explanation:'接受正确的等价解释。'},prompt=buildExerciseReviewPrompt({...material,question,response:'学生表述'}),data=reviewData(prompt);
 assert.deepEqual(data.tables,[]);assert.deepEqual(data.parts,[]);assert.equal(data.question,question.prompt);assert.equal(data.referenceAnswer,question.answer);assert.equal(data.response,'学生表述');
 assert.match(prompt,/不输出思考过程，不安排额外审校/);assert.match(prompt,/接受等价表述和正确的不同解法/);assert.match(prompt,/needsReview=true/);assert.match(prompt,/只返回1项/);assert.match(prompt,/score为0到10的整数/);
});

test('English exercise and review output keep the requested language and universal formatting rules',()=>{
 const prompt=buildExercisePrompt({...material,language:'en',total:2,choiceCount:1}),review=buildExerciseReviewPrompt({...material,language:'en',question:{prompt:'Compare the conditions.',answer:'The assumptions differ.',explanation:'Check both cases.'},response:'They have different assumptions.'});
 assert.match(prompt,/使用English/);assert.match(review,/反馈使用English和有效Markdown/);assert.match(prompt,/tables和parts都必须是数组/);assert.match(review,/公式使用有效LaTeX/);
});
