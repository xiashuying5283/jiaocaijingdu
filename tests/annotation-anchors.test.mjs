import test from 'node:test';
import assert from 'node:assert/strict';
import {createTextAnchor,resolveTextAnchor} from '../src/shared/state-patch.js';

test('quote anchors preserve the original range and recover after preceding text changes',()=>{
 const text='先看划分角度。音素是从音色角度划分出来的最小语音单位。再看音节。',start=text.indexOf('音素'),end=text.indexOf('再看'),anchor=createTextAnchor(text,start,end);
 assert.deepEqual(resolveTextAnchor(text,anchor),{start,end});
 const revised='补充说明。'+text;assert.deepEqual(resolveTextAnchor(revised,anchor),{start:start+5,end:end+5});
});

test('repeated quotes are resolved by surrounding context rather than the first occurrence',()=>{
 const text='定义一：同一句话。说明一。\n定义二：同一句话。说明二。',start=text.lastIndexOf('同一句话'),anchor=createTextAnchor(text,start,start+4),revised='新引言。'+text;
 assert.equal(resolveTextAnchor(revised,anchor).start,start+4);
});

test('missing or ambiguous quotes remain unmatched so the saved annotation can retain its original quote',()=>{
 const anchor=createTextAnchor('原来的定义。',0,6);assert.equal(resolveTextAnchor('现在换成另一种讲法。',anchor),null);assert.equal(anchor.quote,'原来的定义。');
 assert.equal(resolveTextAnchor('重复，重复',{quote:'重复',prefix:'',suffix:''}),null);
 assert.deepEqual(resolveTextAnchor('只剩唯一的重复',{quote:'重复',prefix:'',suffix:''}),{start:5,end:7});
});

test('invalid selections cannot create malformed anchors',()=>{
 assert.throws(()=>createTextAnchor('text',-1,2));assert.throws(()=>createTextAnchor('text',2,2));assert.throws(()=>createTextAnchor('text',0,5));
});
