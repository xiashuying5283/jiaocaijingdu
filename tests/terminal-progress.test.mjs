import test from 'node:test';import assert from 'node:assert/strict';import {settleTerminalLectureProgress} from '../src/client/background-client.js';
test('finished legacy image-tail progress clears without hiding a newer generation or changed material',()=>{
 const point=()=>({explanationProgresses:{zh:{status:'running',key:'material',phaseStartedAt:100}},explanationReviews:{zh:{status:'complete'}}});
 const job={bookId:'book',kind:'explanation',chapterIndex:0,lessonIndex:0,language:'zh',status:'complete',createdAt:10,finishedAt:200,progress:{key:'material'}};
 for(const mode of ['legacy','paused','new-active','new-phase','changed']){
  const lesson=point(),book={id:'book',chapters:[{lessons:[lesson]}]},jobs=[job];if(mode==='paused')lesson.explanationProgresses.zh.status='paused';if(mode==='new-active')jobs.push({...job,status:'running',createdAt:300});if(mode==='new-phase')lesson.explanationProgresses.zh.phaseStartedAt=300;if(mode==='changed')lesson.explanationProgresses.zh.key='new-material';
  settleTerminalLectureProgress(book,jobs);assert.equal(lesson.explanationProgresses.zh.status,['legacy','paused'].includes(mode)?'complete':'running');
 }
});
