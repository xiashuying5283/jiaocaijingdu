import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePrintedSectionCandidates} from '../src/shared/knowledge.js';

const plain=units=>units.join('').replace(/〔PDF\s*第\s*[0-9０-９]+\s*页〕/gu,'').replace(/\s/gu,'');
function preserve(chapter,result){assert.equal(result.plainPreserved,true);assert.equal(plain(result.units),plain(chapter.units));assert.equal(new Set(result.candidates.map(candidate=>candidate.startUnit)).size,result.candidates.length);for(const candidate of result.candidates)assert(result.units[candidate.startUnit-1].includes(candidate.sourceQuote));}

test('splits two real sections inside a single page chunk, preserving preface and final prose',()=>{
 const chapter={title:'第1章 投资环境',units:['〔PDF 第 21 页〕\n章前引言不可遗漏。\n1.1 投资与金融资产\n第一节正文，不可丢失。\n1.2 金融市场\n第二节正文以及最后的总结。']},original=structuredClone(chapter),result=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(result.candidates.map(({id,number,title,startUnit,page})=>({id,number,title,startUnit,page})),[{id:'s1',number:'1.1',title:'1.1 投资与金融资产',startUnit:2,page:21},{id:'s2',number:'1.2',title:'1.2 金融市场',startUnit:3,page:21}]);assert.equal(result.units.length,3);assert(result.units[0].includes('章前引言不可遗漏。'));assert(result.units.at(-1).endsWith('最后的总结。'));assert(result.units.every(unit=>unit.startsWith('〔PDF 第 21 页〕\n')));preserve(chapter,result);assert.deepEqual(chapter,original);
});

test('OCR spaces and fullwidth numbers are recognized while the original quote is untouched',()=>{
 const chapter={title:'第 二 十 一 章 证券',units:['〔PDF 第 ７ 页〕\n ２１ ． ２  股 票 的 收 益 与 风 险\n正文甲\n21.3  Risk   and Return\n正文乙']},result=preparePrintedSectionCandidates(chapter);
 assert.equal(result.candidates[0].number,'21.2');assert.equal(result.candidates[0].title,'２１ ． ２ 股票的收益与风险');assert.equal(result.candidates[0].sourceQuote,' ２１ ． ２  股 票 的 收 益 与 风 险');assert.equal(result.candidates[1].title,'21.3 Risk and Return');assert.deepEqual(result.candidates.map(c=>c.page),[7,7]);assert.deepEqual(result.candidates.map(c=>c.startUnit),[1,2]);preserve(chapter,result);
});

test('third-level headings, unrelated chapters, decimal values and symbol-only lines are excluded',()=>{
 const chapter={title:'第2章 基础',units:['〔PDF 第 3 页〕\n2.5 |\n2.5\n2.5% 的增长率\n2.5万元\n2.5 = 资本成本\n普通正文中的2.5 市场变动\n2.5.1 三级标题\n2 . 5 . 2 OCR三级标题\n3.1 其他章标题\n2.6 a\n2.7 正\n2.8 金融制度\n正文继续。']},result=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(result.candidates.map(c=>c.number),['2.8']);assert(result.units[0].includes('2.5 |'));assert(result.units[0].includes('三级标题'));preserve(chapter,result);
});

test('repeated numbers remain separate AI candidates with distinct unit starts and stable IDs',()=>{
 const chapter={title:'第十二章 股利',units:['〔PDF 第 80 页〕\n12.1 现金股利\n解释第一段。\n12.1 现金股利\n同号重复标题后的正文。','〔PDF 第 81 页〕\n12.2 股票股利\n末页尾段。']},first=preparePrintedSectionCandidates(chapter),second=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(first.candidates.map(c=>c.number),['12.1','12.1','12.2']);assert.deepEqual(first.candidates.map(c=>c.startUnit),[1,2,3]);assert.deepEqual(first.candidates,second.candidates);assert.deepEqual(first.units,second.units);preserve(chapter,first);
});

test('every original chunk boundary stays intact and headings after 1200 characters are still found',()=>{
 const chapter={title:'第1章 基础',units:['〔PDF 第 1 页〕\n'+'引言内容'.repeat(320)+'\n1.1 投资环境\n第一节结尾。','〔PDF 第 1 页〕\n前片段连续正文，仍属第一节。\n1.2 投资决策\n第二节全部正文。','〔PDF 第 2 页〕\n末尾正文，没有新标题。']},result=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(result.candidates.map(c=>c.startUnit),[2,4]);assert.equal(result.units.length,5);assert.equal(result.units.at(-1),chapter.units.at(-1));preserve(chapter,result);
});

test('page markers inside a source chunk track actual page metadata without dropping their surrounding text',()=>{
 const chapter={title:'第1章',units:['〔PDF 第 4 页〕\n引言。\n1.1 资本市场\n第一部分\n〔PDF 第 5 页〕\n过页连接文字。\n1.2 投资管理\n第二部分']},result=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(result.candidates.map(c=>c.page),[4,5]);assert(result.units[result.candidates[1].startUnit-1].startsWith('〔PDF 第 5 页〕\n'));preserve(chapter,result);
});

test('missing chapter numbers or missing real headings leave source units unchanged',()=>{
 for(const title of ['投资环境','Chapter 1 Foundations','第零章 前言','第十一百章 错误编号']){const chapter={title,units:['〔PDF 第 1 页〕\n1.1 投资环境\n正文。']},result=preparePrintedSectionCandidates(chapter);assert.deepEqual(result.units,chapter.units);assert.deepEqual(result.candidates,[]);assert.equal(result.plainPreserved,true);}
 const chapter={title:'第一章',units:['〔PDF 第 1 页〕\n普通正文，没有标题。','']},result=preparePrintedSectionCandidates(chapter);assert.deepEqual(result.units,chapter.units);assert.deepEqual(result.candidates,[]);preserve(chapter,result);assert.deepEqual(preparePrintedSectionCandidates(null),{units:[],candidates:[],plainPreserved:true});
});

test('headings without PDF markers, with CRLF, and at adjacent source boundaries preserve all body text',()=>{
 const chapter={title:'第壹章 投资',units:['\r\n1.1：资 产 分 类\r\n段落甲\r\n','1.2: Investment  Choices\r\n尾段\r\n']},result=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(result.candidates.map(c=>[c.number,c.page,c.startUnit]),[['1.1',null,1],['1.2',null,2]]);assert.equal(result.candidates[0].title,'1.1：资产分类');assert.equal(result.candidates[1].title,'1.2: Investment Choices');preserve(chapter,result);
});

test('overlong lines and obvious sentences do not become headings, and wording is never corrected',()=>{
 const chapter={title:'第一章',units:['〔PDF 第 9 页〕\n1.1 '+'过长正文'.repeat(30)+'\n1.2 这是一个普通的完整句子。\n1.3 投咨环璄\n最后正文']},result=preparePrintedSectionCandidates(chapter);
 assert.deepEqual(result.candidates.map(c=>c.title),['1.3 投咨环璄']);preserve(chapter,result);
});
