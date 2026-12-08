import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {LibraryStore} from '../src/server/library-store.mjs';
import {changes,snapshot} from '../src/shared/state-patch.js';

function storage(){
 const key=randomBytes(32),seal=(aad,bytes)=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));return Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);},open=(aad,bytes)=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(-16));return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]);};
 return new LibraryStore(':memory:',{key,seal,open});
}
const fixture=()=>({id:'library-test',name:'秘密教材',unknown:{nested:{kept:true}},cover:{dataUrl:'data:image/png;base64,'+'a'.repeat(1000)},sourceUnits:Array.from({length:140},(_,i)=>'第 '+i+' 段 '+'原文'.repeat(1000)),pdfTextCache:{pages:{1:{items:['font',1,2]}}},chapters:[{title:'第一章',units:Array.from({length:140},(_,i)=>'第 '+i+' 段 '+'原文'.repeat(1000)),lessons:[{title:'知识点',start:1,end:50,text:'讲解'.repeat(3000),texts:{zh:'讲解'.repeat(3000),en:''},notes:[],annotations:[],exercises:{zh:{questions:[{prompt:'question',response:'answer',review:{score:4}}]}}}]}],assessments:{test:{questions:{},responses:{},status:'answering'}},outlineHistory:[{chapters:[{units:['old']}] }]});
test('partitioned encrypted records round trip every field and contain no plaintext book content',()=>{
 const s=storage();try{const book=fixture();s.save(book);assert.deepEqual(s.get(book.id),book);assert.deepEqual(s.list()[0].stats,{complete:1,total:1,notes:0});
 for(const row of s.db.prepare('SELECT manifest,summary FROM books').all())for(const bytes of Object.values(row))assert(!Buffer.from(bytes).includes(Buffer.from('秘密教材')));
 for(const row of s.db.prepare('SELECT payload FROM records').all())assert(!Buffer.from(row.payload).includes(Buffer.from('原文')));
 const learning=s.learning(book.id);assert.equal(learning.chapters[0].lessons[0].exercises.zh.questions[0].response,'answer');assert(!('text'in learning.chapters[0].lessons[0]));assert(!('units'in learning.chapters[0]));
 }finally{s.close();}
});
test('a note patch reads and writes small scopes and leaves material and lectures untouched',()=>{
 const s=storage();try{const book=fixture();s.save(book);const original=s.db.prepare('SELECT id,payload FROM records').all(),before={...s.metrics};
 s.patch(book.id,[{path:['chapters','0','lessons','0','notes'],before:[],value:[{id:'n',body:'note',updatedAt:1}]}]);
 assert(s.metrics.readBytes-before.readBytes<60000);assert(s.metrics.writtenBytes-before.writtenBytes<60000);assert(s.metrics.recordsWritten-before.recordsWritten<=1);
 const after=new Map(s.db.prepare('SELECT id,payload FROM records').all().map(row=>[row.id,Buffer.from(row.payload)]));assert.equal(original.filter(row=>!after.get(row.id)?.equals(Buffer.from(row.payload))).length,1);
 assert.equal(s.get(book.id).chapters[0].lessons[0].notes[0].body,'note');assert.equal(s.list()[0].stats.notes,1);
 }finally{s.close();}
});
test('patch validation is atomic across records, including stale and invalid updates',()=>{
 const s=storage();try{const book=fixture();s.save(book);
 assert.throws(()=>s.patch(book.id,[{path:['favorite'],missing:true,value:true},{path:['chapters','0','lessons','0','text'],before:'stale',value:'bad'}]),{code:'BOOK_UPDATE_CONFLICT'});assert.deepEqual(s.get(book.id),book);
 assert.throws(()=>s.patch(book.id,[{path:['__proto__','polluted'],missing:true,value:true}]));
 assert.throws(()=>s.patch(book.id,[{path:['chapters'],before:book.chapters,value:null}]));assert.deepEqual(s.get(book.id),book);
 s.patch(book.id,[{path:['favorite'],missing:true,value:true},{path:['unknown','nested','kept'],before:true,value:false}]);assert.equal(s.get(book.id).favorite,true);
 s.patch(book.id,[{path:['favorite'],before:true,remove:true}]);assert(!('favorite'in s.get(book.id)));
 }finally{s.close();}
});
test('structural replacements, source chunk edits, unknown fields and row cleanup preserve JSON semantics',()=>{
 const s=storage();try{let book=fixture();s.save(book);const next=snapshot(book);next.chapters[0].units[34]='changed source';next.chapters[0].lessons.push({title:'第二点',text:'new'.repeat(500)});delete next.pdfTextCache;next.custom={array:[null,'unknown']};
 s.patch(book.id,changes(book,next));assert.deepEqual(s.get(book.id),next);
 book=next;next.chapters=[];next.sourceUnits=[];s.save(next);assert.deepEqual(s.get(book.id),next);
 const refs=s.references(s.row(book.id).tree);assert.equal(s.db.prepare('SELECT count(*) AS n FROM records').get().n,refs.size);
 const count=s.metrics.recordsWritten;s.save(next);assert.equal(s.metrics.recordsWritten,count);
 }finally{s.close();}
});
test('a failure during commit rolls back modified ciphertext and manifest together',()=>{
 const s=storage();try{const book=fixture();s.save(book);const commit=s.commit;s.commit=function(...args){commit.apply(this,args);throw Error('simulated interrupted save');};
 assert.throws(()=>s.patch(book.id,[{path:['chapters','0','lessons','0','notes'],before:[],value:[{body:'lost'}]}]),/interrupted/);s.commit=commit;assert.deepEqual(s.get(book.id),book);
 }finally{s.close();}
});
