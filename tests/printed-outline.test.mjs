import test from 'node:test';
import assert from 'node:assert/strict';
import {refinePrintedChapterOutline,learningDirectory} from '../src/shared/knowledge.js';
const plain=chapters=>chapters.flatMap(c=>c.units).join('').replace(/〔PDF 第\s*\d+\s*页〕/g,'').replace(/\s/g,'');

test('coarse chapter refinement uses actual candidate ids and preserves same-page section text',async()=>{
 const chapters=[{title:'封面',units:['〔PDF 第 1 页〕\nISBN Copyright'],lessons:[],skipped:true},
  {title:'第1章 基础',unitTitle:'第一部分 绪论',units:['〔PDF 第 2 页〕\n章导读。\n1.1 资产分类\n甲正文。\n1.2 投资方法\n乙正文。'],lessons:[],skipped:true}];
 let calls=0;
 const result=await refinePrintedChapterOutline({chapters,evidence:{contents:[{text:'1.1 资产分类 1\n1.2 投资方法 2'}]},ask:async(prompt,json,options)=>{
  calls++;assert.equal(options.contract,'chapter-assignments');assert(json);assert(prompt.includes('章导读')===false); // contexts start at exact headings
  return {assignments:[{id:1,title:'1.1 资产分类',unitTitle:'第1章 基础'},{id:2,title:'1.2 投资方法',unitTitle:'第1章 基础'}]};
 }});
 assert.equal(calls,1);assert(result.refined);assert.equal(result.chapters.length,3);
 assert(result.chapters[1].units.join('').includes('章导读'));assert(result.chapters[2].units.join('').includes('乙正文'));
 assert.equal(result.chapters[1].skipped,false);assert.equal(plain(result.chapters),plain(chapters));
 assert.deepEqual(learningDirectory({chapters:result.chapters})[0].children.map(item=>item.title),['1.1 资产分类','1.2 投资方法']);
});

test('a document without confirmed section references does not make an extra AI call',async()=>{
 const chapters=[{title:'第1章 基础',units:['1.1 资产分类\n原文。\n1.2 投资方法\n原文。'],lessons:[]}];
 const result=await refinePrintedChapterOutline({chapters,evidence:{contents:[{text:'第1章 基础 1'}]},ask:()=>{throw Error('must not call');}});
 assert.equal(result.refined,false);assert.equal(result.chapters,chapters);
});

test('invented candidate ids and changed original section numbers cannot replace the directory',async()=>{
 const chapters=[{title:'第1章 基础',units:['1.1 资产分类\n甲\n1.2 投资方法\n乙'],lessons:[]}],evidence={contents:[{text:'1.1 资产分类 1\n1.2 投资方法 2'}]};
 await assert.rejects(refinePrintedChapterOutline({chapters,evidence,ask:async()=>({assignments:[{id:99,title:'1.1 编造',unitTitle:'章'}]})}),/归属无效/);
 await assert.rejects(refinePrintedChapterOutline({chapters,evidence,ask:async()=>({assignments:[{id:1,title:'2.1 改号',unitTitle:'章'}]})}),/编号发生变化/);
});

test('a clearly corroborated first section cannot disappear when the model selects only later sections',async()=>{
 const chapters=[{title:'第1章 基础',units:['1.1 资产分类\n甲\n1.2 投资方法\n乙\n1.3 资本市场\n丙'],lessons:[]}];
 const result=await refinePrintedChapterOutline({chapters,evidence:{contents:[{text:'1.1 资产分类 1\n1.2 投资方法 2\n1.3 资本市场 3'}]},ask:async()=>({assignments:[{id:2,title:'1.2 投资方法',unitTitle:'第1章 基础'},{id:3,title:'1.3 资本市场',unitTitle:'第1章 基础'}]})});
 assert.deepEqual(result.chapters.map(c=>c.title),['1.1 资产分类','1.2 投资方法','1.3 资本市场']);
 assert(!result.chapters[1].units.join('').includes('资产分类'));
});

test('a local conflict check retains a source-proven section with nested headings',async()=>{
 const chapters=[{title:'第2章 市场',units:['2.1 货币市场\n甲\n2.2 债券市场\n乙\n2.3 机构债券\n丙\n2.3 权益证券\n2.3.1 普通股\n丁\n2.4 交易市场\n戊'],lessons:[]}];
 let calls=0;
 const result=await refinePrintedChapterOutline({chapters,evidence:{contents:[{text:'2.1 货币市场 1\n2.2 债券市场 2\n2.4 交易市场 5'}]},ask:async()=>{
  calls++;return {assignments:(calls===1?[1,2,3,4,5]:[1,2,5]).map(id=>({id,title:({1:'2.1 货币市场',2:'2.2 债券市场',3:'2.3 机构债券',4:'2.3 权益证券',5:'2.4 交易市场'})[id],unitTitle:'第2章 市场'}))};
 }});
 assert.equal(calls,2);assert.deepEqual(result.chapters.map(c=>c.title),['2.1 货币市场','2.2 债券市场','2.3 权益证券','2.4 交易市场']);
 assert.equal(plain(result.chapters),plain(chapters));
});
