import test from 'node:test';
import assert from 'node:assert/strict';
import {marked} from 'marked';
import {formatExerciseMarkdown,exerciseQuestionMarkdown,validateExerciseQuestions,protectMathSource} from '../src/shared/math-content.js';
import {exerciseReviewKey} from '../src/shared/rules/textbook-rules.js';

test('saved labelled pipe rows become a real table using only explicitly supplied column names',()=>{
 const input='填表：四项依次为现在将来肯定、现在将来否定、过去肯定、过去否定。\n动词：書きます｜書きません｜書きました｜書きませんでした\n形容词：高いです｜高くないです｜高かったです｜高くなかったです';
 const formatted=formatExerciseMarkdown(input),html=marked.parse(formatted);
 assert(html.includes('<table>'));assert(html.includes('<th>现在将来肯定</th>'));assert(html.includes('<td>書きませんでした</td>'));
 assert.equal((html.match(/<tbody>/g)||[]).length,1);assert.equal((html.match(/<td>/g)||[]).length,10);
 assert.equal(formatExerciseMarkdown(formatted),formatted);assert(input.includes('｜'));
});

test('ambiguous rows stay readable and a table without named columns gets neutral labels',()=>{
 assert(!marked.parse(formatExerciseMarkdown('A：one | two\nB：three | four | five')).includes('<table>'));
 const html=marked.parse(formatExerciseMarkdown('Compare:\nA: one | two\nB: three | four'));
 assert(html.includes('<th>第1项</th>'));assert(html.includes('<th>第2项</th>'));
});

test('sequential subquestions get independent paragraphs without rewriting formulas, code or references',()=>{
 const old='转换下列句子：\n（1）昨日は雨でした。\n（2）明日は木曜日です。';
 const html=marked.parse(formatExerciseMarkdown(old));assert.equal((html.match(/<p>/g)||[]).length,3);
 const inline='说明理由。（1）第一问。 （2）第二问。';assert.equal((marked.parse(formatExerciseMarkdown(inline)).match(/<p>/g)||[]).length,3);
 for(const literal of ['用公式 (1) 和 (2) 计算。','$(1) x + (2) y$','`（1）a （2）b`','```txt\n（1）a\n（2）b\n```'])assert.equal(formatExerciseMarkdown(literal),literal);
});

test('structured tables and parts keep math pipes, original labels and column data',()=>{
 const question={prompt:'计算并解释。',tables:[{headers:['变量','表达式'],rows:[['x','$|x|$'],['y','$\\sqrt{y}$']]}],parts:[{label:'（1）',prompt:'计算 $x^2$。'},{label:'（2）',prompt:'解释理由。'}]};
 const markdown=exerciseQuestionMarkdown(question),math=protectMathSource(markdown),html=marked.parse(math.source);
 assert(html.includes('<table>'));assert.equal((html.match(/<td>/g)||[]).length,4);assert(markdown.includes('$|x|$'));assert(!markdown.includes('$\\|x\\|$'));
 assert(markdown.includes('（1） 计算'));assert(markdown.includes('（2） 解释'));
});

test('new uniform answers normalize to existing scoring while old questions and responses remain supported',()=>{
 const choice={type:'choice',prompt:'选择。',options:['甲','乙','丙','丁'],answer:'乙',answerIndex:1,explanation:'解析',tables:[],parts:[]};
 const short={type:'short',prompt:'回答。',answer:'参考',answerIndex:-1,options:[],explanation:'解析',tables:[{headers:['A','B'],rows:[['x','y']]}],parts:[{label:'1',prompt:'第一问'}]};
 const normalized=validateExerciseQuestions({questions:[choice,short]},{total:2,choiceCount:1});assert.equal(normalized[0].answer,1);assert.equal(normalized[1].answer,'参考');assert.equal(choice.answer,'乙');
 assert.equal(normalized[1].tables,undefined);assert.equal(normalized[1].parts,undefined);assert(marked.parse(normalized[1].prompt).includes('<table>'));assert(normalized[1].prompt.includes('第一问'));
 const legacy={...choice,answer:1,response:'1'};delete legacy.answerIndex;assert.equal(validateExerciseQuestions({questions:[legacy]},{total:1,choiceCount:1})[0].response,'1');
 assert.throws(()=>validateExerciseQuestions({questions:[{...short,tables:[{headers:['A','B'],rows:[['x']]}]}]},{total:1,choiceCount:0}),/列数/);
});

test('editing a structured table or subquestion invalidates an old review signature',()=>{
 const q={prompt:'作答。',answer:'参考',response:'答案',tables:[{headers:['A','B'],rows:[['1','2']]}],parts:[]},before=exerciseReviewKey(q);
 q.tables[0].rows[0][1]='3';assert.notEqual(exerciseReviewKey(q),before);
 const second=exerciseReviewKey(q);q.parts.push({label:'（1）',prompt:'新小问'});assert.notEqual(exerciseReviewKey(q),second);
});
