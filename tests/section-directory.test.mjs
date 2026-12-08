import test from 'node:test';import assert from 'node:assert/strict';
import {learningDirectory,chapterReadingUnits,applyNativeSectionDirectory,readingUnitLessons,generateReadingUnitKnowledge,readingUnitState} from '../src/shared/knowledge.js';
import {buildOriginalOutlinePrompt,buildChapterStructurePrompt,buildChapterAssignmentPrompt} from '../src/shared/rules/textbook-rules.js';
const fixture=()=>({id:'sections',name:'数学教材',chapters:[{title:'第一章 基础',units:['〔PDF 第 1 页〕\nA节定义材料','〔PDF 第 2 页〕\nA节例题材料','〔PDF 第 3 页〕\nB节定义材料','〔PDF 第 4 页〕\nB节例题材料'],lessons:[{title:'A的概念',start:1,end:2,sourceRanges:[{start:1,end:2}],text:'保留A讲解',notes:[{body:'保留笔记'}]},{title:'B的旧概念',start:3,end:4,text:'保留B旧讲解',exercises:{zh:{questions:[]}}}],directorySections:[{title:'1.1 A节',start:1,end:2},{title:'1.2 B节',start:3,end:4}]}]});
const result={lessons:[{title:'B的概念与应用',group:'基础',learningGoal:'理解并应用B',sourceRanges:[{start:1,end:2}]}],excluded:[]};
test('chapter and section form two directory levels with no knowledge points in the tree',()=>{
 const b=fixture(),tree=learningDirectory(b);assert.equal(tree.length,1);assert.equal(tree[0].title,'第一章 基础');assert.deepEqual(tree[0].children.map(c=>c.title),['1.1 A节','1.2 B节']);assert(!JSON.stringify(tree).includes('A的概念'));
 const chapters=[25,26].map(n=>({title:'第'+n+'课 原文课题',unitTitle:'第7单元 森赴北京',units:['语法','课文'],lessons:[]}));
 const japanese=learningDirectory({chapters});assert.equal(japanese[0].children[0].title,'第25课 原文课题');assert.equal(japanese[0].children.length,2);
});
test('small chapters use recognized section boundaries without the old character threshold',()=>{
 const c={title:'第一章',units:['甲','乙','丙'],lessons:[],sections:[{title:'第一节 甲',start:1,end:1},{title:'第一节 甲 / 一、说明',start:1,end:1},{title:'第二节 乙',start:2,end:3}]};
 assert.deepEqual(chapterReadingUnits(c).map(u=>[u.title,u.start,u.end]),[['第一节 甲',1,1],['第二节 乙',2,3]]);
});
test('legacy PDF section metadata leaves all saved ranges, lectures, exercises and objects intact',()=>{
 const b=fixture(),c=b.chapters[0];delete c.directorySections;const source=c.units,points=c.lessons,snapshot=structuredClone(points);
 const outline=[{title:'1.1 A节',page:1,path:['第一章 基础','1.1 A节']},{title:'1.2 B节',page:3,path:['第一章 基础','1.2 B节']}];
 assert(applyNativeSectionDirectory(b,outline));assert.equal(c.units,source);assert.equal(c.lessons,points);assert.deepEqual(c.lessons,snapshot);assert.equal(readingUnitLessons(c,chapterReadingUnits(c)[1])[0].lesson,points[1]);assert(!applyNativeSectionDirectory(b,outline));
});
test('generating one section sends only its source and preserves all other sections and old records',async()=>{
 const b=fixture(),c=b.chapters[0],other=c.lessons[0],old=structuredClone(c.lessons[1]),source=c.units,unit=chapterReadingUnits(c)[1];let calls=0;
 assert(await generateReadingUnitKnowledge({target:b,chapter:c,unit,save:async()=>{},ask:async prompt=>{calls++;assert(prompt.includes('B节定义材料'));assert(!prompt.includes('A节定义材料'));return structuredClone(result);}}));
 assert.equal(calls,1);assert.equal(c.units,source);assert.equal(c.lessons[0],other);assert.equal(c.lessons[0].text,'保留A讲解');assert.deepEqual(c.lessons[1].sourceRanges,[{start:3,end:4}]);assert.equal(c.lessons[1].readingUnitId,unit.id);assert.deepEqual(readingUnitState(c,unit).history[0].lessons[0],old);assert(!readingUnitState(c,chapterReadingUnits(c)[0]));
});
test('a failed section request keeps the old directory and resumes its own checkpoint',async()=>{
 const b=fixture(),c=b.chapters[0],before=structuredClone(c.lessons),unit=chapterReadingUnits(c)[1];
 await assert.rejects(generateReadingUnitKnowledge({target:b,chapter:c,unit,save:async()=>{},ask:async()=>{throw Error('connection interrupted');}}));assert.deepEqual(c.lessons,before);assert(readingUnitState(c,unit).workingChapter.knowledgeDraft);
 await generateReadingUnitKnowledge({target:b,chapter:c,unit,save:async()=>{},ask:async()=>structuredClone(result)});assert.equal(c.lessons.length,2);assert(!readingUnitState(c,unit).workingChapter);
});
test('all model directory prompts consistently preserve chapter-section and unit-lesson relations',()=>{
 const prompts=[buildOriginalOutlinePrompt('书',{pages:[{page:1}],unitCount:2}),buildChapterStructurePrompt(['原文']),buildChapterAssignmentPrompt([],new Map(),[])];
 for(const prompt of prompts){assert(prompt.includes('unitTitle'));assert(!prompt.includes('同一章的节、续篇、习题、英文和中文标题都归入该章'));assert(!prompt.includes('原节、小节、习题都归所属章'));}
});


test('front-matter-only PDF bookmarks cannot hide the real textbook body',async()=>{
 const {nativePdfBookmarks,chaptersFromNativeOutline}=await import('../src/shared/knowledge.js');
 const entries=[['版权页',3],['新版序言',4],['目录',15]].map(([title,page])=>({title,page,path:[title]}));
 assert.equal(nativePdfBookmarks(entries,240).size,0);
 assert.equal(chaptersFromNativeOutline(['〔PDF 第 1 页〕\n封面','〔PDF 第 15 页〕\n目录','〔PDF 第 20 页〕\n第1课 正文'],entries),null);
});

test('unit-parent correction changes only original group metadata and rejects missing or invented courses',async()=>{
 const {applyCourseParents}=await import('../src/shared/knowledge.js');const {validateCourseParents}=await import('../src/shared/rules/textbook-rules.js');
 const b={chapters:[1,2,3,4].map(n=>({title:'第'+n+'课 原题',unitTitle:'旧单元',units:['保存的课文'],lessons:[{title:'原知识点',text:'保存的讲解',exercises:{saved:true}}]}))};const before=b.chapters.map(c=>({units:c.units,points:c.lessons}));
 const courses=[1,2,3,4].map(number=>({number})),result={units:[{number:1,title:'初识',lessons:[1,2]},{number:2,title:'进阶',lessons:[3,4]}]};
 const checked=validateCourseParents(result,courses);assert(applyCourseParents(b,checked));assert.equal(b.chapters[2].unitTitle,'第2单元 进阶');for(const [i,c]of b.chapters.entries()){assert.equal(c.units,before[i].units);assert.equal(c.lessons,before[i].points);}assert.equal(b.directoryParentHistory.length,1);
 assert.throws(()=>validateCourseParents({units:[{number:1,title:'错误',lessons:[1,3,4]}]},courses));assert.throws(()=>validateCourseParents({units:[{number:1,title:'错误',lessons:[1,2,3,99]}]},courses));
});
