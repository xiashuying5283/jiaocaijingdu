import test from 'node:test';
import assert from 'node:assert/strict';
import {createTaskService} from '../src/server/task-service.mjs';
import {snapshot} from '../src/shared/state-patch.js';
import {exerciseReviewKey} from '../src/shared/rules/textbook-rules.js';

for(const stale of [false,true])test(stale?'background review cannot publish a grade for an edited answer':'background review preserves concurrent notes and uses one non-thinking model request',async()=>{
 let stored={id:'review-test',name:'教材',chapters:[{title:'第一章',units:['概念由定义和条件组成。'],lessons:[{title:'概念',start:1,end:1,exercises:{zh:{questions:[{type:'short',prompt:'解释概念。',answer:'定义与条件',explanation:'条件不可漏',response:'学生作答'}]}}}]}]},persisted=[],release,entered,calls=0;
 const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
 const library={getBook:async()=>snapshot(stored),updateBook:async(_id,update)=>{const next=snapshot(stored);await update(next);stored=next;},readEncrypted:async()=>{throw Object.assign(Error('missing'),{code:'ENOENT'});},writeEncrypted:async(_kind,_id,bytes)=>persisted=JSON.parse(bytes)};
 const queue=createTaskService(library,{askFactory:()=>async(_prompt,json,options)=>{calls++;assert.equal(json,true);assert.equal(options.reasoning,false);assert.equal(options.contract,'assessment-grades');entered();await gate;return {grades:[{questionId:'current',needsReview:false,feedback:'主要内容正确。',criteria:[{criterionId:'answer',score:8}]}]};}});
 const signature=exerciseReviewKey(stored.chapters[0].lessons[0].exercises.zh.questions[0]);
 await queue.enqueue('exercise-grade',{bookId:stored.id,chapterIndex:0,lessonIndex:0,language:'zh',questionIndex:0,exerciseSignature:signature,settings:{}});await started;
 stored.chapters[0].lessons[0].notes=[{body:'评阅期间添加的笔记'}];if(stale)stored.chapters[0].lessons[0].exercises.zh.questions[0].response='新作答';release();
 for(let i=0;i<100&&!persisted.some(job=>['complete','error'].includes(job.status));i++)await new Promise(resolve=>setTimeout(resolve,5));
 const result=stored.chapters[0].lessons[0];assert.equal(result.notes[0].body,'评阅期间添加的笔记');assert.equal(calls,1);
 if(stale){assert.equal(result.exercises.zh.questions[0].review,undefined);assert(persisted.some(job=>job.status==='error'));}
 else{assert.equal(result.exercises.zh.questions[0].review.score,8);assert(persisted.some(job=>job.status==='complete'));}
});
