import test from 'node:test';import assert from 'node:assert/strict';
import {RULESET_VERSION,chapterAssignmentProposals,completeChapterAssignments,validateChapterStructure,documentOutlineExcerpt,excludedChapter,buildExplanationPrompt} from '../src/shared/rules/textbook-rules.js';
import {organizeBook} from '../src/server/outline-worker.mjs';import {originalOutlineEvidence,rebuildOriginalOutline,resolveOriginalOutline,nativePdfBookmarks} from '../src/shared/knowledge.js';

test('empty and self-repeating parents describe a flat document rather than a failed assignment',()=>{
 const context=[{id:1,title:'Paper title'},{id:2,title:'1 Introduction'},{id:3,title:'2 Method'}],requested=new Set([1,2,3]);
 const assigned=chapterAssignmentProposals(context,{assignments:[{id:1,title:'Paper title',unitTitle:'Paper title'},{id:2,title:'1 Introduction',unitTitle:''},{id:99,title:'Invented chapter',unitTitle:''}]},requested);
 assert.deepEqual(assigned.get(1),{title:'Paper title'});assert.deepEqual(assigned.get(2),{title:'1 Introduction'});assert.deepEqual(completeChapterAssignments(context,assigned),[3]);assert.deepEqual(assigned.get(3),{title:'2 Method'});assert.equal(assigned.size,3);
 const normalized=validateChapterStructure({chapters:[{title:'Article',unitTitle:'Article',start:1,end:2}]},2);assert.equal(normalized[0].unitTitle,undefined);assert.throws(()=>validateChapterStructure({chapters:[{title:'Article',unitTitle:'',start:2,end:2}]},2),/范围/);
});

test('real subsection clues beyond a preview are supplied with their exact saved source ids',()=>{
 const units=['〔PDF 第 1 页〕\nArticle\nAbstract\nResearch problem.','〔PDF 第 2 页〕\n1 Introduction\nContext.','〔PDF 第 2 页〕\n'+('Ordinary source paragraph. '.repeat(80))+'\n2 Method\nA complete method.'];
 assert.match(documentOutlineExcerpt(units[2]),/2 Method/);const evidence=originalOutlineEvidence({chapters:[{title:'Article',units}]});assert(evidence.pages.find(page=>page.page===2).headings.some(item=>item.unit===3&&item.text.includes('2 Method')));
 const result=resolveOriginalOutline({documentKind:'paper',chapters:[{title:'Abstract',startUnit:1},{title:'1 Introduction',startUnit:2},{title:'2 Method',startUnit:3}]},evidence);assert.deepEqual(result.chapters.map(({start,end})=>[start,end]),[[1,1],[2,2],[3,3]]);assert.equal(result.documentKind,'paper');
 assert.throws(()=>resolveOriginalOutline({chapters:[{title:'A',startUnit:1},{title:'B',startUnit:1}]},evidence),/起始片段/);
});

for(const resume of [false,true])test(resume?'an unfinished old paper outline is rebuilt from saved text before completion':'papers use one common outline pipeline with no extra document-classification request',async()=>{
 const units=['Article\nAbstract\nResearch problem.','1 Introduction\nMotivation.','1.1 Notation\nDefinitions.','2 Method\nConstruction.','2.1 Analysis\nProof.','Appendix A Mathematical Results\nAdditional proof.','References\nCited works.'];
 const target={id:'paper',name:'Article',sourceUnits:units,chapters:[{title:'Article',units,lessons:[]}],...(resume?{structureVersion:1,chapterRulesVersion:'1.9.3',structureParts:[[{title:'Article',start:0,end:7,skipped:false}]]}:{})};let calls=0;
 const structure={documentKind:'paper',chapters:[{title:'Abstract',unitTitle:'',startUnit:1,skip:false},{title:'1.1 Notation',unitTitle:'1 Introduction',startUnit:2,skip:false},{title:'2.1 Analysis',unitTitle:'2 Method',startUnit:4,skip:false},{title:'Appendix A Mathematical Results',unitTitle:'',startUnit:6,skip:false},{title:'References',unitTitle:'',startUnit:7,skip:true}]};
 const ctx={stopped:()=>false,report:()=>{},save:async()=>{},ask:async(_prompt,json,options)=>{calls++;assert(json);assert.equal(options.reasoning,false);assert.equal(options.contract,'document-outline');return structuredClone(structure);}};
 await organizeBook(target,ctx);assert.equal(calls,1);assert.equal(target.documentKind,'paper');assert.equal(target.structureVersion,2);assert.equal(target.chapterRulesVersion,RULESET_VERSION);assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),units);assert.equal(target.chapters.length,5);assert.equal(target.structureParts,undefined);assert.equal(excludedChapter(target.chapters[3]),false);assert.equal(excludedChapter(target.chapters[4]),true);assert(target.chapters.every(chapter=>chapter.lessons.length===0));await organizeBook(target,ctx);assert.equal(calls,1);
});

test('a single untitled hierarchy completes in one assignment call and keeps existing study records',async()=>{
 const source=['source A','source B'],lesson={title:'Concept',start:1,end:1,sourceRanges:[{start:1,end:1}],sourceAnchors:[{start:1,end:1,startQuote:'source',endQuote:'source'}],text:'existing lecture',notes:[{body:'note'}]},target={id:'short',name:'Short article',structureVersion:1,chapterRulesVersion:RULESET_VERSION,sourceUnits:source,chapters:[{title:'Short article',units:source,lessons:[lesson]}]};let calls=0;
 await organizeBook(target,{stopped:()=>false,report:()=>{},save:async()=>{},ask:async(_prompt,_json,options)=>{calls++;assert.equal(options.contract,'chapter-assignments');return {documentKind:'paper',assignments:[{id:1,title:'Short article',unitTitle:'Short article'}]};}});assert.equal(calls,1);assert.equal(target.chapters[0].unitTitle,undefined);assert.deepEqual(target.chapters[0].lessons[0],lesson);assert.deepEqual(target.chapters[0].units,source);
});

test('whole-document reorganization keeps same-page sections and technical appendices',async()=>{
 const units=['〔PDF 第 1 页〕\nAbstract\nProblem.','〔PDF 第 2 页〕\n1 Introduction\nContext.','〔PDF 第 2 页〕\n2 Method\nConstruction.','〔PDF 第 3 页〕\nAppendix A Proof\nProof.','〔PDF 第 4 页〕\nReferences\nSources.'],target={id:'rebuild-paper',name:'Paper',sourceUnits:units,chapters:[{title:'Old paper title',units,lessons:[]} ]};let calls=0;
 await rebuildOriginalOutline({target,save:async()=>{},ask:async(prompt,json,options)=>{calls++;assert.equal(options.contract,'document-outline');assert.match(prompt,/section\/subsection/);assert(json);return {documentKind:'paper',chapters:['Abstract','1 Introduction','2 Method','Appendix A Proof','References'].map((title,index)=>({title,unitTitle:'',startUnit:index+1,skip:index===4}))};}});
 assert.equal(calls,1);assert.equal(target.documentKind,'paper');assert.equal(target.chapters.length,5);assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),units);assert.equal(target.chapters[3].skipped,false);assert.equal(target.chapters[4].skipped,true);const prompt=buildExplanationPrompt(target,target.chapters[1],{title:'Problem',start:1,end:1},'zh');assert.match(prompt,/当前文献类型：paper/);assert.match(prompt,/实验观察/);
});

test('chapter introductions and same-fragment parent headings never duplicate section rows',async()=>{
 const units=Array.from({length:8},(_,index)=>'Source '+index),target={id:'hierarchy',name:'Paper',sourceUnits:units,chapters:[{title:'Old',units,lessons:[]}]};
 await rebuildOriginalOutline({target,save:async()=>{},ask:async()=>({documentKind:'paper',chapters:[
  {title:'Abstract',startUnit:1},{title:'1 Introduction',startUnit:2},{title:'1.1 Notation',unitTitle:'1 Introduction',startUnit:4},
  {title:'2 Method',startUnit:5},{title:'2.1 Construction',unitTitle:'2 Method',startUnit:5},{title:'2.2 Analysis',unitTitle:'2 Method',startUnit:7},
 ]})});
 assert.deepEqual(target.chapters.map(chapter=>chapter.title),['Abstract','1.1 Notation','2.1 Construction','2.2 Analysis']);
 assert.deepEqual(target.chapters.map(chapter=>chapter.units.length),[1,3,2,2]);assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),units);
 assert.throws(()=>validateChapterStructure({chapters:[{title:'Different A',startUnit:1},{title:'Different B',startUnit:1}]},8),/起始片段/);
});

test('original bookmark titles survive damaged nesting and late appendix headings stay locatable',()=>{
 const source=['〔PDF 第 1 页〕\nAbstract\nProblem.','〔PDF 第 2 页〕\n'+('Body text. '.repeat(200))+'\nA.1 Stability of the Method\nProof.','〔PDF 第 3 页〕\nA.2 Convergence\nProof.'];
 const evidence=originalOutlineEvidence({sourceUnits:source,chapters:[{title:'Old',units:source}],pdfTextCache:{outline:[{title:'A.1 Stability of the Method',page:2,path:['Paper','1 Introduction','2 Method','Appendix A','A.1 Stability of the Method']},{title:'A.2 Convergence',page:3,path:['Paper','1 Introduction','2 Method','Appendix A','A.2 Convergence']}]}});
 assert.equal(nativePdfBookmarks([{title:'1 Introduction',page:1,path:['Paper','1 Introduction']},{title:'2 Method',page:2,path:['Paper','1 Introduction','2 Method']}],3).size,0);
 assert.equal(nativePdfBookmarks([{title:'Paper',page:1,path:['Paper']},{title:'1 Introduction',page:1,path:['Paper','1 Introduction']},{title:'2 Method',page:2,path:['Paper','2 Method']}],3).size,0);
 assert.deepEqual(evidence.bookmarks,[{title:'A.1 Stability of the Method',page:2,unit:2},{title:'A.2 Convergence',page:3,unit:3}]);assert(evidence.pages[1].headings.some(item=>item.unit===2&&item.text.includes('A.1 Stability')));
 assert.match(documentOutlineExcerpt(source[1]),/A.1 Stability/);
 const normalized=validateChapterStructure({chapters:[{title:'Abstract',startUnit:1},{title:'A.1 Stability',startUnit:2},{title:'A.2 Convergence',startUnit:3}]},3);assert.deepEqual(normalized.map(({start,end})=>[start,end]),[[1,1],[2,2],[3,3]]);
});

test('one global directory request sees both ends of a document across old batch boundaries',async()=>{
 const source=Array.from({length:130},(_,index)=>'〔PDF 第 '+(index+1)+' 页〕\n'+(index===0?'Abstract\nProblem.':index===61?'2 Method\nDefinition.':index===125?'Appendix A Proof\nTheorem.':'Body continuation.'));
 const target={name:'Long paper',sourceUnits:source,chapters:[{title:'Old',units:source,lessons:[]}]};let calls=0;
 await organizeBook(target,{save:async()=>{},report:()=>{},stopped:()=>false,ask:async(prompt,json,options)=>{calls++;assert.equal(options.contract,'document-outline');assert.match(prompt,/2 Method/);assert.match(prompt,/Appendix A Proof/);return {documentKind:'paper',chapters:[{title:'Abstract',startUnit:1},{title:'2 Method',startUnit:62},{title:'Appendix A Proof',startUnit:126}]};}});
 assert.equal(calls,1);assert.deepEqual(target.chapters.map(chapter=>chapter.units.length),[61,64,5]);assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),source);
});

test('deeper subsection material stays inside its original second-level section',async()=>{
 const units=Array.from({length:12},(_,index)=>'Source '+index),target={id:'deep',name:'Paper',sourceUnits:units,chapters:[{title:'Old',units,lessons:[]}]};
 await rebuildOriginalOutline({target,save:async()=>{},ask:async()=>({documentKind:'paper',chapters:[
  {title:'Abstract',startUnit:1},{title:'4 Method',startUnit:2},{title:'4.1 Construction',unitTitle:'4 Method',startUnit:3},
  {title:'4.1.1 Notation',unitTitle:'4.1 Construction',startUnit:4},{title:'4.1.2 Analysis',unitTitle:'4.1 Construction',startUnit:6},
  {title:'4.2 Experiments',unitTitle:'4 Method',startUnit:8},{title:'4.2.1 Case A',unitTitle:'4.2 Experiments',startUnit:8},{title:'4.2.2 Case B',unitTitle:'4.2 Experiments',startUnit:10},
 ]})});
 assert.deepEqual(target.chapters.map(chapter=>chapter.title),['Abstract','4.1 Construction','4.2 Experiments']);assert.deepEqual(target.chapters.map(chapter=>chapter.units.length),[1,6,5]);assert(target.chapters.slice(1).every(chapter=>chapter.unitTitle==='4 Method'));assert.deepEqual(target.chapters.flatMap(chapter=>chapter.units),units);
});
