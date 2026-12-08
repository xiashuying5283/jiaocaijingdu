import test from 'node:test';
import assert from 'node:assert/strict';
import {bookFrontPage,BOOK_FRONT_PAGE_LIMIT} from '../src/shared/math-content.js';
const sample={page:1,text:'Complex Analysis\nElias Stein\nPrinceton University Press',titles:['Complex Analysis'],items:[{str:'Complex Analysis',height:28},{str:'Elias Stein',height:16}]};
test('a title-bearing illustrated front page is preferred as the real cover',()=>{
 assert.equal(bookFrontPage({...sample,visual:{ink:.85,color:.6}}).kind,'cover');
});
test('a sparse title page is accepted when the book has no illustrated cover',()=>{
 assert.equal(bookFrontPage({...sample,page:3,visual:{ink:.08,color:.001}}).kind,'title-page');
});
test('blank, copyright, contents and chapter pages do not replace generated covers',()=>{
 assert.equal(bookFrontPage({...sample,visual:{ink:0,color:0}}),null);
 for(const text of ['Copyright 2024. All rights reserved. ISBN 978-123','目录 第一章 复数 1 第二章 全纯函数 20','Chapter I Complex Numbers. Complex Analysis starts with complex numbers.','第1章 复数与复平面'])assert.equal(bookFrontPage({...sample,text}),null,text);
 assert.equal(bookFrontPage({...sample,text:'Complex Analysis\n'+'正文内容'.repeat(900)}),null);
 assert.equal(bookFrontPage({...sample,text:'1 Complex Numbers\nNormal chapter material.'}),null);
 assert.equal(bookFrontPage({...sample,items:[{str:'Complex Analysis',height:28},{str:'Chapter I',height:28}]}),null);
});
test('native cover and title-page labels work for image-only pages but not blank pages',()=>{
 assert.equal(bookFrontPage({page:1,text:'',labels:['Cover'],visual:{ink:.8,color:0}}).kind,'cover');
 assert.equal(bookFrontPage({page:2,text:'',labels:['扉页'],visual:{ink:.08,color:0}}).kind,'title-page');
 assert.equal(bookFrontPage({page:1,text:'',labels:['Cover'],visual:{ink:0,color:0}}),null);
 assert.equal(bookFrontPage({page:1,text:'',labels:[],visual:{ink:.8,color:.6}}).kind,'cover');
 assert.equal(bookFrontPage({page:1,text:'',labels:[],visual:{ink:.004,color:0}}),null);
 assert.equal(bookFrontPage({page:2,text:'',labels:[],visual:{ink:.8,color:.6}}),null);
});
test('the existing OCR text can identify a scan without starting another recognizer',()=>{
 assert.equal(bookFrontPage({...sample,items:[],visual:{ink:.8,color:.5}}).kind,'cover');
 assert.equal(bookFrontPage({page:2,text:'数学分析讲义\n于品\n清华大学',titles:['Analysis123清华大学于品数学分析讲义'],items:[],visual:{ink:.05,color:0}}).kind,'title-page');
});
test('large source titles can identify an unlabelled title page with an opaque filename',()=>{
 assert.equal(bookFrontPage({...sample,titles:['ebook-37628']} ).kind,'title-page');
 assert.equal(bookFrontPage({...sample,page:BOOK_FRONT_PAGE_LIMIT+1}),null);
 assert.equal(bookFrontPage({page:1,text:'A normal introductory paragraph.',items:[{str:'A normal introductory paragraph.',height:12}],titles:['ebook-37628']}),null);
});
test('colorful first-page artwork survives long, incorrect saved OCR',()=>{
 assert.equal(bookFrontPage({page:1,text:'Misrecognized cover text. '.repeat(200),items:[],visual:{ink:.95,color:.8}}).kind,'cover');
});
test('a modest centered title can identify a sparse native title page without a filename match',()=>{
 const item=(str,height,x,y,width)=>({str,height,width,transform:[height,0,0,height,x,y]});
 const items=[item('数学分析',17.2,226,657,69),item('课程讲义',17.2,316,657,69),item('试用',10,240,628,100),item('清华大学数学系',14.3,181,172,100),item('2020年12月27日',12,250,109,110),item('1',11,303,43,6),item('纪年',12,228,571,150)];
 assert.equal(bookFrontPage({page:1,text:items.map(i=>i.str).join(' '),titles:['Analysis123于品'],items,width:612,height:792}).kind,'title-page');
 const body=items.map(i=>({...i,transform:[...i.transform.slice(0,4),40,i.transform[5]]}));
 assert.equal(bookFrontPage({page:1,text:body.map(i=>i.str).join(' '),titles:['Analysis123于品'],items:body,width:612,height:792}),null);
});
