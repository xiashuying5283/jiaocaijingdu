import test from 'node:test';
import assert from 'node:assert/strict';
import {nativePdfBookmarks,chaptersFromNativeGroups,pageBookmarkDirectory,originalOutlineEvidence,rebuildOriginalOutline,resolveOriginalOutline} from '../src/shared/knowledge.js';
import {organizeBook} from '../src/server/outline-worker.mjs';

const fixture=()=>{
 const units=Array.from({length:13},(_,index)=>'〔PDF 第 '+(index+1)+' 页〕\n'+(index===1?'目录\n第1章 基础 1\n第2章 收敛 6':index===2?'第1章 基础':index===7?'第2章 收敛':'定义、说明和例子。'));
 const chapters=units.map((text,index)=>({title:String(index+1),units:[text],lessons:[]}));
 chapters[3].lessons=[{title:'基本概念',start:1,end:1,sourceRanges:[{start:1,end:1}],sourceAnchors:[{start:1,end:1,startQuote:'定义',endQuote:'例子'}],text:'已经生成的讲解。'}];
 return {id:'outline-test',name:'测试教材',nativeStructure:true,structureVersion:2,sourceUnits:units,chapters,readingPosition:{chapter:3,lesson:0}};
};
const plan={chapters:[{title:'前置材料',start:1,end:2,skip:true},{title:'第1章 基础',start:3,end:7},{title:'第2章 收敛',start:8,end:13}]};

test('per-page bookmarks cannot become a native chapter directory, including a named cover',()=>{
 const entries=[{title:'封面',page:1,path:['封面']},...Array.from({length:20},(_,index)=>({title:String(index+1),page:index+2,path:[String(index+1)]}))];
 assert.equal(nativePdfBookmarks(entries,21).size,0);assert(pageBookmarkDirectory(fixture().chapters));
 const groups=chaptersFromNativeGroups([{title:'1',nativePath:['1'],units:['正文']}]);assert(groups[0].needsStructure);
 const real=[{title:'第1章 基础',page:1,path:['第1章 基础']},...entries.slice(1).map(item=>({...item,page:item.page-1,path:['第1章 基础',item.title]}))];
 assert(nativePdfBookmarks(real,21).size>0);
});

test('printed contents and page-label evidence remain separate from the source-index ranges',()=>{
 const target=fixture(),evidence=originalOutlineEvidence(target);
 assert.equal(evidence.unitCount,13);assert.equal(evidence.contents[0].page,2);assert.equal(evidence.contents[0].start,2);
 assert.equal(evidence.pageLabels[0].label,'1');assert.equal(evidence.pages[2].start,3);assert.match(evidence.pages[2].opening,/第1章/);
});

test('whole-book rebuilding adopts the new outline and archives old learning data without migration',async()=>{
 const target=fixture(),original=structuredClone(target.chapters),source=target.sourceUnits;let calls=0;
 await rebuildOriginalOutline({target,save:async()=>{},ask:async(prompt,json,options)=>{calls++;assert(prompt.startsWith('先按全书原书目录'));assert.equal(json,true);assert.equal(options.reasoning,false);return structuredClone(plan);}});
 assert.equal(calls,1);assert.equal(target.chapters.length,3);assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),source);
 assert(target.chapters.every(chapter=>chapter.lessons.length===0));assert.equal(target.outlineHistory[0].chapters[3].lessons[0].text,'已经生成的讲解。');
 assert.deepEqual(target.outlineHistory[0].chapters,original);assert.deepEqual(target.readingPosition,{chapter:1,lesson:-1});assert.equal(target.originalOutlineVersion,'1.1.0');
});

test('a pure page title is rejected without replacing source or old learning data',async()=>{
 const target=fixture(),original=structuredClone(target.chapters);
 await assert.rejects(rebuildOriginalOutline({target,save:async()=>{},ask:async()=>({chapters:[{title:'1',start:1,end:13}]})}),/纯页码/);
 assert.deepEqual(target.chapters,original);assert.equal(target.originalOutlineVersion,undefined);
});

test('a confirmed outline checkpoint resumes without another model request',async()=>{
 const target=fixture();let calls=0;
 const options={target,save:async()=>{},ask:async()=>{calls++;return structuredClone(plan);}};
 assert.equal(await rebuildOriginalOutline({...options,shouldStop:()=>true}),false);assert.equal(target.chapters.length,13);
 await rebuildOriginalOutline(options);assert.equal(calls,1);assert.equal(target.chapters.length,3);
});

test('a saved complete outline replaces filtered old chapters without another model request',async()=>{
 const target=fixture(),source=structuredClone(target.sourceUnits);
 await rebuildOriginalOutline({target,save:async()=>{},shouldStop:()=>true,ask:async()=>structuredClone(plan)});
 target.chapters=target.chapters.slice(3,6);target.previousChapters=[{title:'stale',units:[],lessons:[]}];
 target.outlineHistory=[{chapters:[{title:'older',lessons:[]}]}];let calls=0;
 await rebuildOriginalOutline({target,save:async()=>{},ask:async()=>{calls++;throw Error('must reuse saved plan');}});
 assert.equal(calls,0);assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),source);assert.equal(target.chapters.length,3);
 assert(target.chapters.every(chapter=>chapter.lessons.length===0));assert.equal(target.outlineHistory.length,1);
 assert.equal(target.outlineHistory[0].chapters.length,3);assert.equal(target.previousChapters,undefined);
});

test('PDF chapter starts map to the first source fragment on that page without model index arithmetic',()=>{
 const evidence={unitCount:8,pages:[{page:1,start:1,end:2},{page:2,start:3,end:5},{page:3,start:6,end:6},{page:4,start:7,end:8}]};
 const result=resolveOriginalOutline({chapters:[{title:'前置材料',startPage:1},{title:'第1章 基础',startPage:2},{title:'第2章 收敛',startPage:4}]},evidence);
 assert.deepEqual(result.chapters.map(({start,end})=>({start,end})),[{start:1,end:2},{start:3,end:6},{start:7,end:8}]);
 assert.throws(()=>resolveOriginalOutline({chapters:[{title:'A',startPage:2}]},evidence));
 assert.throws(()=>resolveOriginalOutline({chapters:[{title:'A',startPage:1},{title:'B',startPage:1}]},evidence));
});

test('explicit whole-book rebuild runs even when a named original directory is already complete',async()=>{
 const target=fixture(),units=target.sourceUnits;target.chapters=[{title:'原有完整目录',units,lessons:[{title:'基本概念',start:4,end:4,text:'保留讲解',annotations:[{id:'note',text:'保留批注'}]}]}];
 let calls=0;await organizeBook(target,{rebuild:true,restart:true,save:async()=>{},report:()=>{},stopped:()=>false,ask:async()=>{calls++;return structuredClone(plan);}});
 assert.equal(calls,1);assert.equal(target.chapters.length,3);assert(target.chapters.every(chapter=>chapter.lessons.length===0));assert.equal(target.outlineHistory.at(-1).chapters[0].lessons[0].text,'保留讲解');assert.equal(target.outlineHistory.at(-1).chapters[0].lessons[0].annotations[0].text,'保留批注');assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),units);
 assert.equal(target.outlineHistory.at(-1).reason,'用户重新整理本书全部章节');
});

test('an explicit restart archives an old plan instead of silently reusing its checkpoint',async()=>{
 const target=fixture();await rebuildOriginalOutline({target,save:async()=>{},shouldStop:()=>true,ask:async()=>structuredClone(plan)});
 const previous=structuredClone(target.originalOutlineDraft);let calls=0;
 await rebuildOriginalOutline({target,restart:true,save:async()=>{},ask:async()=>{calls++;return structuredClone(plan);}});
 assert.equal(calls,1);assert.deepEqual(target.outlineDraftHistory[0].draft,previous);assert.equal(target.chapters.length,3);
});
