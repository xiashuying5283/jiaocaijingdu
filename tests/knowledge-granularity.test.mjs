import test from 'node:test';
import assert from 'node:assert/strict';
import {generateReadingUnitKnowledge,chapterReadingUnits,knowledgeCurriculumContext,consolidateChapterKnowledge,restoreChapterKnowledge,normalizeOverviewKnowledge} from '../src/shared/knowledge.js';
import {knowledgeSourceUnits} from '../src/shared/rules/textbook-rules.js';

test('academic extraction receives later section titles without consuming or generating their material',async()=>{
 const chapter={title:'第一节 概说',unitTitle:'第一章 基础',units:['工具的定义。','工具的使用规则和表格。'],lessons:[]};
 const later={title:'第二节 专项应用',unitTitle:'第一章 基础',units:['后续原文不应提前取入'],lessons:[]};
 const unrelated={title:'第二章 另一主题',units:['另章原文'],lessons:[]};const target={name:'学科教材',chapters:[chapter,later,unrelated]};let calls=0;
 const unit=chapterReadingUnits(chapter)[0];
 await generateReadingUnitKnowledge({target,chapter,unit,save:async()=>{},ask:async(prompt,json,options)=>{
  calls++;assert.equal(options.contract,'knowledge-directory');assert.match(prompt,/第二节 专项应用/);assert(!prompt.includes('后续原文不应提前取入'));
  return {lessons:[{title:'工具的原理与使用',group:'',learningGoal:'理解并使用工具',subtopics:['定义','规则','表格'],sourceRanges:[{start:1,end:2}]}],excluded:[]};
 }});
 assert.equal(calls,1);assert.equal(chapter.lessons.length,1);assert.equal(later.lessons.length,0);assert.equal(unrelated.lessons.length,0);
 assert.deepEqual(chapter.units,['工具的定义。','工具的使用规则和表格。']);assert.deepEqual(knowledgeCurriculumContext(target,chapter).map(item=>item.title),['第一节 概说','第二节 专项应用']);
});

test('verified overview headings collect related dimensions and their attached appendix without another model request',()=>{
 const chapter={title:'第一节 概说',units:['属性甲','属性乙','工具原理','工具表'],sections:[
  {title:'一、对象的性质',start:1,end:2,nativePath:['章','概说','一、对象的性质']},
  {title:'二、工具的使用',start:3,end:3,nativePath:['章','概说','二、工具的使用']},
  {title:'附录 工具对照表',start:4,end:4,nativePath:['章','概说','二、工具的使用','附录 工具对照表']},
 ]};
 const candidates=['属性甲','属性乙','工具原理','工具表'].map((title,index)=>({title,learningGoal:'理解'+title,subtopics:[title+'细节'],start:index+1,end:index+1}));
 const result=normalizeOverviewKnowledge(candidates,chapter);assert.deepEqual(result.map(point=>point.title),['对象的性质','工具的使用']);
 assert.deepEqual(knowledgeSourceUnits(chapter,result[0]),['属性甲','属性乙']);assert.deepEqual(knowledgeSourceUnits(chapter,result[1]),['工具原理','工具表']);
 assert(result[1].subtopics.includes('工具表细节'));assert.equal(candidates.length,4);
 const spanning={title:'跨主题的比较',start:2,end:3};assert(normalizeOverviewKnowledge([...candidates,spanning],chapter).includes(spanning));
 assert.equal(normalizeOverviewKnowledge(candidates,{...chapter,sections:[]}),candidates);
 assert.equal(normalizeOverviewKnowledge(candidates,{...chapter,bookTitle:'标准日本语'}),candidates);
 assert.equal(normalizeOverviewKnowledge(candidates,{...chapter,title:'第一节 专项方法'}),candidates);
});

test('one ordinary extraction publishes complete overview themes and preserves the old directory snapshot',async()=>{
 const chapter={title:'第一节 概说',units:['属性甲','属性乙','工具说明'],sections:[
  {title:'一、性质',start:1,end:2,nativePath:['章','节','一、性质']},{title:'二、工具',start:3,end:3,nativePath:['章','节','二、工具']}
 ],lessons:[{title:'旧知识点',text:'已保存讲解',start:1,end:3}]},target={name:'学科教材',chapters:[chapter]};let calls=0;
 await generateReadingUnitKnowledge({target,chapter,unit:chapterReadingUnits(chapter)[0],save:async()=>{},ask:async()=>{
  calls++;return {lessons:chapter.units.map((text,index)=>({title:text,group:'',learningGoal:'理解'+text,subtopics:[text+'细节'],sourceRanges:[{start:index+1,end:index+1}]})),excluded:[]};
 }});
 assert.equal(calls,1);assert.deepEqual(chapter.lessons.map(point=>point.title),['性质','工具说明']);assert.equal(chapter.knowledgeBackup.lessons[0].text,'已保存讲解');
});

test('strict consolidation combines overview and tables while preserving every member, source and rollback',async()=>{
 const points=[{title:'工具概述',subtopics:['由来','用途'],start:1,end:1},{title:'工具的内容',subtopics:['规则'],start:2,end:2},{title:'工具对照表',subtopics:['对照'],start:4,end:4}];
 const chapter={title:'第一节 概说',units:['原理','规则','其他材料','对照表'],lessons:structuredClone(points)},target={name:'学科教材',chapters:[chapter]};let calls=0;
 await consolidateChapterKnowledge({target,chapter,save:async()=>{},ask:async(prompt,json,options)=>{
  calls++;assert.equal(options.contract,'knowledge-integration');assert.equal(options.reasoning,false);
  return {topics:[{title:'工具的原理与使用',group:'',goal:'理解并使用工具',teachingScope:{focus:['原理','规则','对照'],mentionOnly:[]},members:[1,2,3]}],needsReview:false,reviewReason:''};
 }});
 assert.equal(calls,1);assert.equal(chapter.lessons.length,1);assert.deepEqual(knowledgeSourceUnits(chapter,chapter.lessons[0]),['原理','规则','对照表']);
 for(const detail of ['由来','用途','规则','对照'])assert(chapter.lessons[0].subtopics.includes(detail));
 restoreChapterKnowledge(chapter);assert.deepEqual(chapter.lessons,points);
});
