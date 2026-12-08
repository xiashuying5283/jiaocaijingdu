import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chaptersFromNativeOutline,chapterReadingUnits,upgradeNativeOutline} from '../src/shared/knowledge.js';
const outline=[['第一章 语言',1,['第一章 语言']],['第一节 概说',1,['第一章 语言','第一节 概说']],['一、特点',1,['第一章 语言','第一节 概说','一、特点']],['二、用途',1,['第一章 语言','第一节 概说','二、用途']],['第二节 规范',2,['第一章 语言','第二节 规范']],['本章附录一 资料',3,['第一章 语言','本章附录一 资料']],['本章附录二 词语',3,['第一章 语言','本章附录二 词语']]].map(([title,page,path])=>({title,page,path}));
const source=['〔PDF 第 1 页〕\n第一章 语言\n第一节 概说\n一、特点\n特点正文。\n二、用途\n用途正文。','〔PDF 第 2 页〕\n上节练习。\n第二节 规范\n规范正文。','〔PDF 第 3 页〕\n本章附录一 资料\n资料正文。\n本章附录二 词语\n词语正文。'];
const plain=units=>units.join('').replace(/〔PDF 第 \d+ 页〕/g,'').replace(/\s/g,'');
test('complete native outline preserves same-page siblings and splits known section boundaries',()=>{
 const chapters=chaptersFromNativeOutline(source,outline);
 assert.equal(chapters.length,2);assert.deepEqual(chapters.map(c=>c.title),['第一节 概说','第二节 规范']);
 assert.equal(chapters[0].unitTitle,'第一章 语言');assert.equal(chapterReadingUnits(chapters[0]).length,1);
 assert(chapters[0].units.join('').includes('上节练习'));assert(!chapters[1].units.join('').includes('上节练习'));
 assert.deepEqual(chapters[0].sections.map(s=>s.title),['一、特点','二、用途']);
 assert.deepEqual(chapters[1].sections.map(s=>s.title),['本章附录一 资料','本章附录二 词语']);
 assert.equal(plain(chapters.flatMap(c=>c.units)),plain(source));
});
test('same-page sections remain independent when their headings can be located',()=>{
 const entries=[{title:'第一章',page:1,path:['第一章']},...['第一节 A','第二节 B'].map(title=>({title,page:1,path:['第一章',title]}))];
 const chapters=chaptersFromNativeOutline(['〔PDF 第 1 页〕\n第一章\n第一节 A\n甲\n第二节 B\n乙'],entries);
 assert.equal(chapters.length,2);assert(!chapters[0].units.join('').includes('第二节'));assert(chapters[1].units.join('').includes('乙'));
 assert.equal(chaptersFromNativeOutline(['〔PDF 第 1 页〕\n标题全部遗漏'],entries),null);
});
test('a Japanese lesson retains text and grammar headings inside the recognized lesson',()=>{
 const root='第25课 资料',entries=[{title:root,page:1,path:['第7单元',root]},...['第一节 课文','第二节 语法'].map((title,i)=>({title,page:i+1,path:['第7单元',root,title]}))];
 const chapters=chaptersFromNativeOutline(['〔PDF 第 1 页〕\n第25课 资料\n课文','〔PDF 第 2 页〕\n语法'],entries);
 assert.equal(chapters.length,1);assert.equal(chapters[0].title,root);assert.equal(chapters[0].unitTitle,'第7单元');
});
test('native upgrade backs up original hierarchy and refuses books with learning data',()=>{
 const target={nativeStructure:true,chapters:[{title:'第一章 语言',units:source,lessons:[]}],sourceUnits:source,pdfTextCache:{outline}};
 assert(upgradeNativeOutline(target));assert.equal(target.outlineHistory.length,1);assert.equal(plain(target.sourceUnits),plain(source));assert(!upgradeNativeOutline(target));
 const existing={nativeStructure:true,chapters:[{title:'第一章 语言',units:source,lessons:[{title:'已学内容',text:'保留'}]}],sourceUnits:source,pdfTextCache:{outline}};
 assert(!upgradeNativeOutline(existing));assert.equal(existing.chapters[0].lessons[0].text,'保留');
});
