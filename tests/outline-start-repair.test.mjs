import test from 'node:test';
import assert from 'node:assert/strict';
import {originalOutlineEvidence,resolveOriginalOutline,rebuildOriginalOutline} from '../src/shared/knowledge.js';
import {validateChapterStructure,chapterRangesFromStarts} from '../src/shared/rules/textbook-rules.js';

test('mixed contents headings and adjacent multi-page contents supply complete text and source ids',()=>{
 const units=[
  '〔PDF 第 1 页〕\nCover\nCopyright Publisher',
  '〔PDF 第 2 页〕\nBrief Contents 简明 目录\n第 1 章 基础 1\n第 2 章 方法 20',
  '〔PDF 第 3 页〕\n第 3 章 实验 40\n第 4 章 结论 60\n第 5 章 应用 80',
  '〔PDF 第 4 页〕\nContents 三 |\n1.1 定义 3\n1.2 性质 8',
  '〔PDF 第 5 页〕\n2.1 方法 20\n2.2 算法 25\n2.3 证明 30',
  '〔PDF 第 6 页〕\n3.1 实验 40\n3.2 结果 45\n3.3 分析 50',
  '〔PDF 第 7 页〕\n第1章 基础\n这里开始真正的教材正文，有连续论述。',
  '〔PDF 第 8 页〕\n第2章 方法 20\n第3章 实验 40\n第4章 结论 60',
 ];
 const evidence=originalOutlineEvidence({chapters:[{title:'书名',units}]});
 assert.deepEqual(evidence.contents.map(page=>page.page),[2,3,4,5,6]);
 assert.equal(evidence.contents[3].start,5);assert.equal(evidence.contents[3].end,5);
 assert.match(evidence.contents[3].text,/2\.3 证明 30/);
});

test('contents detection stops for decimal measurements and does not search ordinary prose',()=>{
 const units=['〔PDF 第 1 页〕\n目 录 / Table of Contents xiii\n1.1 定义 3',
  '〔PDF 第 2 页〕\n1.1 测量 0.35\n1.2 测量 0.82\n1.3 测量 0.90',
  '〔PDF 第 3 页〕\nThe contents of this chapter are discussed here.\n参见目录可查到章节。'];
 const evidence=originalOutlineEvidence({chapters:[{title:'书名',units}]});
 assert.deepEqual(evidence.contents.map(page=>page.page),[1]);
});

test('confirmed skipped publishing material can cover an omitted leading range without changing later starts',()=>{
 const units=['〔PDF 第 1 页〕\n封面\n出版社','〔PDF 第 2 页〕\n扉页','〔PDF 第 3 页〕\nCopyright\nISBN 123',
  '〔PDF 第 3 页〕\n版权所有','〔PDF 第 4 页〕\n译者序\n序文','〔PDF 第 5 页〕\n第1章 基础\n定义'];
 const evidence=originalOutlineEvidence({chapters:[{title:'书名',units}]});
 const response={chapters:[{title:'译者序',startUnit:5,skip:true},{title:'第1章 基础',startUnit:6,skip:false}]};
 const plan=validateChapterStructure(resolveOriginalOutline(response,evidence),units.length);
 assert.deepEqual(plan.map(item=>[item.start,item.end,item.skip]),[[1,4,true],[5,5,true],[6,6,false]]);
 assert.equal(response.chapters[0].startUnit,5);
});

test('unassigned teaching material, unknown prefixes, references and invalid later starts are never silently skipped',()=>{
 const make=first=>originalOutlineEvidence({chapters:[{title:'Paper',units:[first,'〔PDF 第 2 页〕\n作者简介','〔PDF 第 3 页〕\n第1章 正文']}]});
 const candidate={chapters:[{title:'作者简介',startUnit:2,skip:true},{title:'第1章 正文',startUnit:3,skip:false}]};
 assert.throws(()=>resolveOriginalOutline(candidate,make('〔PDF 第 1 页〕\nCopyright\nAbstract\nResearch result.')),/前 1 个/);
 assert.throws(()=>resolveOriginalOutline(candidate,make('〔PDF 第 1 页〕\nCopyright\nIntroduction to Investing\nResearch result.')),/前 1 个/);
 assert.throws(()=>resolveOriginalOutline(candidate,make('〔PDF 第 1 页〕\nUnknown source.')),/前 1 个/);
 assert.throws(()=>resolveOriginalOutline({chapters:[{title:'References',startUnit:2,skip:true}]},make('〔PDF 第 1 页〕\nCopyright')),/前 1 个/);
 const evidence=make('〔PDF 第 1 页〕\nCopyright');
 assert.throws(()=>resolveOriginalOutline({chapters:[...candidate.chapters,{title:'错误',startUnit:3}]},evidence),/未晚于/);
 assert.throws(()=>chapterRangesFromStarts([{title:'越界',startUnit:4}],3),/超出 1–3/);
});

test('a rejected model outline is saved as a single diagnostic response before validation',async()=>{
 const target={name:'Paper',chapters:[{title:'Old',units:['Original','More source'],lessons:[]}]};
 let saved;
 await assert.rejects(rebuildOriginalOutline({target,ask:async()=>({chapters:[{title:'Omitted source',startUnit:2}]}),save:async book=>{saved=structuredClone(book);}}),/前 1 个/);
 assert.equal(saved.originalOutlineDraft.lastResponse.chapters[0].startUnit,2);
 assert.equal(saved.chapters[0].title,'Old');
});
