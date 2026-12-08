import test from 'node:test';
import assert from 'node:assert/strict';
import {buildExerciseReviewPrompt,validateExerciseReview} from '../src/shared/rules/textbook-rules.js';

test('short-answer review uses the question source and accepts equivalent answers without another audit',()=>{
 const prompt=buildExerciseReviewPrompt({book:{name:'测试教材'},chapter:{units:['本题无关的前文。','定义与必要条件。','本题无关的后文。']},lesson:{title:'概念',start:2,end:2},question:{prompt:'解释定义。',answer:'参考表述。',explanation:'必要条件说明。'},response:'另一种正确表述。',language:'zh'});
 assert.match(prompt,/等价表述和正确的不同解法/);assert.match(prompt,/不安排额外审校/);assert.match(prompt,/有效LaTeX/);
 const data=JSON.parse(prompt.slice(prompt.indexOf('{"book":')));assert.equal(data.response,'另一种正确表述。');assert.match(data.source,/定义与必要条件/);assert(!data.source.includes('无关'));
});
test('a review is tied to one question and uncertainty never becomes a confirmed zero',()=>{
 const result={grades:[{questionId:'current',needsReview:false,feedback:'主要思路正确，遗漏条件。',criteria:[{criterionId:'answer',score:7}]}]};
 assert.deepEqual(validateExerciseReview(result),{score:7,needsReview:false,feedback:'主要思路正确，遗漏条件。'});
 result.grades[0].needsReview=true;result.grades[0].criteria[0].score=0;assert.equal(validateExerciseReview(result).score,null);
 for(const invalid of [null,{grades:[]},{grades:[null]},{grades:[{...result.grades[0],criteria:[null]}]},{grades:[{...result.grades[0],questionId:'other'}]},{grades:[{...result.grades[0],criteria:[{criterionId:'answer',score:11}]}]},{grades:[{...result.grades[0],feedback:''}]}])assert.throws(()=>validateExerciseReview(invalid),/作答已保留/);
});
