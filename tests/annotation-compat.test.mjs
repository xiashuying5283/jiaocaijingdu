import test from 'node:test';
import assert from 'node:assert/strict';
import {migrateLegacyNotes} from '../src/shared/annotation-compat.js';

test('legacy prose notes become unquoted annotations while preserving content, metadata and existing annotations',()=>{
 const highlight={id:'highlight',kind:'highlight',anchor:{quote:'原文'},text:'已存在的批注'},note={id:'old-note',body:'原有笔记\n$X^2$ 与空格  ',language:'en',createdAt:10,updatedAt:20,color:'green',custom:{kept:true}};
 const book={explanationLanguage:'zh',chapters:[{lessons:[{title:'知识点',notes:[note],annotations:[highlight],texts:{zh:'讲解'}}]}]};
 assert.equal(migrateLegacyNotes(book),true);
 const lesson=book.chapters[0].lessons[0],converted=lesson.annotations[1];
 assert.equal(lesson.annotations[0],highlight);assert.equal(converted.id,'legacy-note:old-note');assert.equal(converted.legacyNoteId,'old-note');
 assert.equal(converted.kind,'note');assert.deepEqual(converted.anchor,{quote:''});assert.equal(converted.text,note.body);assert.equal(converted.language,'en');
 assert.equal(converted.createdAt,10);assert.equal(converted.updatedAt,20);assert.equal(converted.color,'green');assert.deepEqual(converted.custom,note.custom);
 assert(!('body'in converted));assert(!('notes'in lesson));assert.equal(lesson.texts.zh,'讲解');assert.equal(note.body,'原有笔记\n$X^2$ 与空格  ');
 const snapshot=structuredClone(book);assert.equal(migrateLegacyNotes(book),false);assert.deepEqual(book,snapshot);
});

test('a replay preserves the migrated annotation including edits and deletion tombstones',()=>{
 const edited={id:'legacy-note:one',legacyNoteId:'one',kind:'note',text:'用户修改后的内容',anchor:{quote:''},createdAt:1,updatedAt:30,deletedAt:40};
 const alreadyShared={id:'two',kind:'note',text:'原来就使用同一 id',anchor:{quote:''},updatedAt:5};
 const lesson={annotations:[edited,alreadyShared],notes:[{id:'one',body:'旧内容',updatedAt:2},{id:'two',body:'原来就使用同一 id',updatedAt:5}]},book={chapters:[{lessons:[lesson]}]};
 assert.equal(migrateLegacyNotes(book),true);assert.deepEqual(lesson.annotations,[edited,alreadyShared]);assert.equal(edited.text,'用户修改后的内容');assert.equal(edited.deletedAt,40);assert(!('notes'in lesson));
});

test('idless notes use deterministic IDs and retain intentional identical notes without multiplying on replay',()=>{
 const notes=[{body:'没有 id',updatedAt:50},{body:'没有 id',updatedAt:50},'只有文本'],book={explanationLanguage:'en',chapters:[{lessons:[{notes:structuredClone(notes)}]}]};
 assert.equal(migrateLegacyNotes(book),true);const lesson=book.chapters[0].lessons[0],ids=lesson.annotations.map(annotation=>annotation.id);assert.equal(new Set(ids).size,3);assert(lesson.annotations.every(annotation=>annotation.language==='en'));
 assert.equal(lesson.annotations[0].createdAt,50);assert.equal(lesson.annotations[0].updatedAt,50);assert.equal(lesson.annotations[2].updatedAt,0);
 lesson.notes=structuredClone(notes);assert.equal(migrateLegacyNotes(book),true);assert.deepEqual(lesson.annotations.map(annotation=>annotation.id),ids);assert(!('notes'in lesson));
 const independent={explanationLanguage:'en',chapters:[{lessons:[{notes:structuredClone(notes)}]}]};migrateLegacyNotes(independent);assert.deepEqual(independent.chapters[0].lessons[0].annotations.map(annotation=>annotation.id),ids);
});

test('an unrelated annotation sharing a legacy ID cannot swallow the note content',()=>{
 const unrelated={id:'same-id',text:'另一条批注',anchor:{quote:'原文'}},book={chapters:[{lessons:[{annotations:[unrelated],notes:[{id:'same-id',body:'旧笔记内容'}]}]}]};
 assert.equal(migrateLegacyNotes(book),true);assert.equal(book.chapters[0].lessons[0].annotations.length,2);assert.equal(book.chapters[0].lessons[0].annotations[0],unrelated);assert.equal(book.chapters[0].lessons[0].annotations[1].text,'旧笔记内容');
});

test('empty containers are retired while unknown malformed data is preserved without throwing or repeated writes',()=>{
 const unknown={unrecognized:'保留原数据'},brokenAnnotations={unknown:'不是数组'},book={chapters:[null,{}, {lessons:[null,{notes:[]},{notes:[unknown,{id:'good',text:'兼容 text 字段',createdAt:8}]},{notes:'旧的非数组数据'},{notes:[{body:'不覆盖损坏的批注容器'}],annotations:brokenAnnotations}]}]};
 assert.equal(migrateLegacyNotes(book),true);const lessons=book.chapters[2].lessons;assert(!('notes'in lessons[1]));assert.deepEqual(lessons[2].notes,[unknown]);assert.equal(lessons[2].annotations[0].text,'兼容 text 字段');assert.equal(lessons[2].annotations[0].updatedAt,8);assert.equal(lessons[3].notes,'旧的非数组数据');assert.equal(lessons[4].annotations,brokenAnnotations);assert.equal(lessons[4].notes.length,1);
 const snapshot=structuredClone(book);assert.equal(migrateLegacyNotes(book),false);assert.deepEqual(book,snapshot);for(const value of [null,undefined,{},[],{chapters:{}}])assert.equal(migrateLegacyNotes(value),false);
});
