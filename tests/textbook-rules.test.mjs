import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RULESET_VERSION, buildKnowledgePointPrompt, buildExplanationPrompt,
  buildChapterAssignmentPrompt, validateChapterStructure, validateKnowledgePoints,
  excludedChapter, validateKnowledgeBlueprint, buildLessonStylePrompt, LESSON_STYLE_VERSION,validateDirectKnowledge,
} from '../src/shared/rules/textbook-rules.js';

test('rule version is semantic and builders carry source data', () => {
  assert.match(RULESET_VERSION, /^\d+\.\d+\.\d+$/);
  const prompt = buildKnowledgePointPrompt({title:'第一章',units:['原文']},'【片段 1】原文');
  assert.match(prompt, /编者导读/);
  assert.match(prompt, /LaTeX/);
  assert.match(prompt, /【片段 1】原文/);
});

test('blueprint feedback identifies excessive topic counts and invalid fields', () => {
  const topic={title:'主题',group:'小节',goal:'理解并应用概念'};
  assert.throws(()=>validateKnowledgeBlueprint({topics:[topic,topic]},1),/主题数2超过候选数1/);
  assert.throws(()=>validateKnowledgeBlueprint({topics:[{...topic,goal:''}]},1),/主题1的goal/);
});
test('explanation language follows selected language and preserves original quotation policy', () => {
  const args = [{name:'教材'},{title:'章',units:['原文']},{title:'概念',start:1,end:1}];
  assert.match(buildExplanationPrompt(...args,'en'), /英文（English）/);
  assert.match(buildExplanationPrompt(...args,'zh'), /简体中文/);
  assert.match(buildExplanationPrompt(...args,'en'), /引用默认使用原文文字/);
});

test('the reusable teaching style prioritizes connected reasoning and a worked method over mandatory headings',()=>{
 assert.match(LESSON_STYLE_VERSION,/^\d+\.\d+\.\d+$/);
 const style=buildLessonStylePrompt();
 for(const rule of ['关键桥梁','充分条件','沿本节正在教授的方法完整算到底','不强制出现','语言主题','历史材料只用已提供来源'])assert(style.includes(rule));
 const prompt=buildExplanationPrompt({name:'教材'},{title:'章',units:['原文']},{title:'概念',start:1,end:1},'zh');
 assert(prompt.includes(style));assert(!prompt.includes('用“正式定义”“核心规则”等明确标题'));assert(!prompt.includes('包含核心概念、逐步讲解、带过程的例子、常见误区'));
});
test('chapter grouping builder includes previous assignments and requested ids', () => {
  const prompt = buildChapterAssignmentPrompt([{id:1,title:'A'}],new Map([[1,'第1章']]),[{id:2,title:'A续'}]);
  assert.match(prompt, /第1章/);
  assert.match(prompt, /"id":2/);
});
test('chapter ranges cannot omit or overlap source', () => {
  assert.equal(validateChapterStructure({chapters:[{title:'章',start:1,end:3}]},3).length,1);
  assert.throws(()=>validateChapterStructure({chapters:[{title:'章',start:2,end:3}]},3));
  assert.throws(()=>validateChapterStructure({chapters:[{title:'章',start:1,end:2}]},3));
  assert.throws(()=>validateChapterStructure({chapters:[{title:'章',start:1,end:2},{title:'章2',start:2,end:3}]},3));
});
test('empty introduction is valid and shared source ranges remain supported', () => {
  assert.deepEqual(validateKnowledgePoints({lessons:[]},4),[]);
  assert.equal(validateKnowledgePoints({lessons:[{title:'A',start:1,end:1},{title:'B',start:1,end:1}]},2).length,2);
  assert.throws(()=>validateKnowledgePoints({lessons:[{title:'A',start:1,end:3}]},2));
});
test('unnamed inferred body is retained while explicit front matter is excluded', () => {
  assert.equal(excludedChapter({title:'开篇',infer:true}),false);
  assert.equal(excludedChapter({title:'前言'}),true);
  assert.equal(excludedChapter({title:'第一章 集合'}),false);
});

test('the first directory result retains source names and normalizes Japanese titles without another model call',()=>{
 const lessons=['Cardano 公式','Fubini 定理','$まま$'].map((title,index)=>({title,group:'',learningGoal:'理解并应用本主题',sourceRanges:[{start:index+1,end:index+1}]}));
 const result=validateDirectKnowledge({lessons,excluded:[]},3);
 assert.deepEqual(result.map(lesson=>lesson.title),['Cardano 公式','Fubini 定理','まま']);
 assert.equal(lessons[2].title,'$まま$');
});

test('directory titles are validated before publication and duplicate checks use normalized titles',()=>{
 const point=title=>({title,group:'语法',learningGoal:'理解并应用规则',sourceRanges:[{start:1,end:1}]});
 for(const title of ['这是一个非常非常非常非常非常非常非常冗长的知识点标题','R^m上的内积'])assert.throws(()=>validateDirectKnowledge({lessons:[point(title)],excluded:[]},1),/标题/);
 assert.throws(()=>validateDirectKnowledge({lessons:[point('$まま$'),point('まま')],excluded:[]},1),/重复/);
});
