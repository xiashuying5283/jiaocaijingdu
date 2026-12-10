import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {LibraryStore} from '../src/server/library-store.mjs';
import {changes,snapshot} from '../src/shared/state-patch.js';

function storage(){
 const key=randomBytes(32),seal=(aad,bytes)=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));return Buffer.concat([iv,cipher.update(bytes),cipher.final(),cipher.getAuthTag()]);},open=(aad,bytes)=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(-16));return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]);};
 return new LibraryStore(':memory:',{key,seal,open});
}
const fixture=(id='reader-book')=>({id,name:'Reader fixture',pdfTextOrigins:{1:{mode:'native',characters:1234}},pdfTextCache:{version:1,signature:'fixture',outline:[{title:'Chapter 1',page:1}],custom:{keep:true},pages:{1:{data:randomBytes(4000).toString('base64')}}},sourceUnits:['Original retained source '.repeat(100)],outlineHistory:[{chapters:[{units:['Old retained original']}]}],unknown:{pdfTextOrigins:{must:'remain'},pdfTextCache:{pages:{must:'remain'}}},chapters:[{title:'Chapter 1',units:['Current retained source '.repeat(100)],knowledgeBackup:{lessons:[{title:'Previous point',text:'Old lecture'}]},unitStudyStates:{unit:{history:[{lessons:[]}],workingChapter:{units:['Checkpoint material'],lessons:[]}}},lessons:[{id:'point',title:'Point',text:'Lecture',annotations:[],explanationDrafts:{zh:{state:'paused',draft:'Retained draft',pdfTextEvidence:{runs:['Retained checkpoint']}}},explanationHistory:{zh:[{text:'Previous lecture'}]}}]}]});

test('reader projection omits only the two root OCR fields before their encrypted payloads are read',()=>{
 const store=storage();try{
  const book=fixture();store.save(book);const {tree}=store.row(book.id);
  const omitted=new Set([...store.references(store.locate(tree,['pdfTextCache','pages']).node),...store.references(store.locate(tree,['pdfTextOrigins']).node)]);
  const read=store.read;store.read=function(id,node,...rest){if(node?.t==='r'&&omitted.has(node.id))assert.fail('reader must not decrypt omitted OCR payloads');return read.call(this,id,node,...rest);};
  const result=store.clientRead(book.id,{view:'reader'}),expected=snapshot(book);delete expected.pdfTextOrigins;delete expected.pdfTextCache.pages;
  assert.deepEqual(result.book,expected);assert.equal(result.notModified,false);assert.match(result.etag,/^W\/"book-reader-v1-/);
  store.read=read;assert.deepEqual(store.get(book.id),book,'background/full readers must retain every field');
 }finally{store.close();}
});

test('matching conditional book reads use only metadata, including wildcard and weak comparisons',()=>{
 const store=storage();try{
  const book=fixture();store.save(book);
  for(const view of ['reader','full']){
   const first=store.clientRead(book.id,{view});
   for(const ifNoneMatch of [first.etag,first.etag.replace(/^W\//,''),'"unrelated", '+first.etag,'*']){
    const before={...store.metrics},cached=store.clientRead(book.id,{view,ifNoneMatch});
    assert.deepEqual(cached,{etag:first.etag,notModified:true});assert.equal(store.metrics.readBytes,before.readBytes);assert.equal(store.metrics.recordsRead,before.recordsRead);
   }
  }
 }finally{store.close();}
});

test('ETags are isolated by user key, book, view and persisted revision',()=>{
 const first=storage(),second=storage();try{
  first.save(fixture('one'));first.save(fixture('two'));second.save(fixture('one'));
  const one=first.clientRead('one',{view:'reader'}),full=first.clientRead('one'),other=first.clientRead('two',{view:'reader'}),user=second.clientRead('one',{view:'reader'});
  assert.equal(new Set([one.etag,full.etag,other.etag,user.etag]).size,4);
  assert.equal(first.clientRead('one',{view:'reader',ifNoneMatch:full.etag}).notModified,false);
  first.patch('one',[{path:['favorite'],missing:true,value:true}]);
  const updated=first.clientRead('one',{view:'reader',ifNoneMatch:one.etag});assert.equal(updated.notModified,false);assert.notEqual(updated.etag,one.etag);assert.equal(updated.book.favorite,true);
  assert.equal(first.clientRead('one',{ifNoneMatch:full.etag}).notModified,false);
 }finally{first.close();second.close();}
});

test('ordinary projected annotation patches preserve hidden OCR, checkpoints and backups byte-for-byte',()=>{
 const store=storage();try{
  const original=fixture();store.save(original);const before=store.clientRead(original.id,{view:'reader'}).book,after=snapshot(before);
  after.chapters[0].lessons[0].annotations.push({id:'annotation',kind:'note',anchor:{quote:''},text:'Saved note'});
  store.patch(original.id,changes(before,after));
  const expected=snapshot(original);expected.chapters[0].lessons[0].annotations=snapshot(after.chapters[0].lessons[0].annotations);
  assert.deepEqual(store.get(original.id),expected);
 }finally{store.close();}
});
