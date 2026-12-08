import test from 'node:test';import assert from 'node:assert/strict';
import {changes,applyChanges,reconcile,snapshot} from '../src/shared/state-patch.js';
test('background prose and concurrent notes merge without overwriting either',()=>{
 const base={id:'book',chapters:[{title:'章',lessons:[{title:'点',texts:{zh:'旧讲解'},notes:[]}]}]};
 const writer=snapshot(base),reader=snapshot(base),latest=snapshot(base);
 writer.chapters[0].lessons[0].texts.zh='新讲解';reader.chapters[0].lessons[0].notes.push({body:'用户笔记'});
 applyChanges(latest,changes(base,writer));applyChanges(latest,changes(base,reader));
 assert.equal(latest.chapters[0].lessons[0].texts.zh,'新讲解');assert.equal(latest.chapters[0].lessons[0].notes[0].body,'用户笔记');
});
test('conflicting replacement is atomic and cannot overwrite a changed directory',()=>{
 const before={name:'书',chapters:[]},incoming={name:'新书名',chapters:[{title:'旧目录'}]},latest={name:'书',chapters:[{title:'新目录'}]};
 assert.throws(()=>applyChanges(latest,changes(before,incoming)),{code:'BOOK_UPDATE_CONFLICT'});assert.equal(latest.name,'书');assert.equal(latest.chapters[0].title,'新目录');
});
test('remote reconciliation keeps selected lesson references and pending local edits',()=>{
 const base={name:'书',chapters:[{title:'章',lessons:[{title:'点',text:'旧'}]}]},local=snapshot(base),remote=snapshot(base),lesson=local.chapters[0].lessons[0];
 local.name='我编辑的书名';remote.chapters[0].lessons[0].text='新';
 const merged=snapshot(remote);applyChanges(merged,changes(base,local),{conflicts:'skip'});reconcile(local,merged);
 assert.equal(local.name,'我编辑的书名');assert.equal(local.chapters[0].lessons[0],lesson);assert.equal(lesson.text,'新');
});
test('patches reject prototype paths and accept idempotent updates',()=>{
 const target={value:2};applyChanges(target,[{path:['value'],before:1,value:2}]);
 assert.throws(()=>applyChanges(target,[{path:['__proto__','polluted'],missing:true,value:true}]));assert.equal({}.polluted,undefined);
});
