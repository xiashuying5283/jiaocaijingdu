import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {loadStorageLocation,prepareLibraryMove,copyLibrary,commitLibraryMove,cleanupPreviousLibrary,discardInterruptedMove,fileDigest,discardEmptyStaging} from '../src/server/storage-location.mjs';

const scratch=path.resolve('tmp');
async function sandbox(run){
 await fs.mkdir(scratch,{recursive:true});const root=await fs.mkdtemp(path.join(scratch,'storage-location-'));
 try{return await run(root);}finally{if(path.dirname(root)!==scratch)throw Error('Unsafe cleanup');await fs.rm(root,{recursive:true,force:true});}
}
async function fixture(root){
 const config=path.join(root,'config'),source=path.join(config,'library');await fs.mkdir(path.join(source,'ocr-cache'),{recursive:true});
 await fs.writeFile(path.join(source,'master-key.dpapi'),'wrapped fixture key');await fs.writeFile(path.join(source,'library.sqlite'),'fixture database');await fs.writeFile(path.join(source,'original.source.tbr'),Buffer.alloc(3*1024*1024,37));await fs.writeFile(path.join(source,'ocr-cache','jpn.traineddata'),'cached OCR data');
 const location=await loadStorageLocation({TEXTBOOK_CONFIG_DIR:config});return {source,location,env:{TEXTBOOK_CONFIG_DIR:config},target:path.join(root,'数据盘','教材书库')};
}
test('verified copies switch the persistent location while retaining exactly one old directory',async()=>sandbox(async root=>{
 const {source,location,target,env}=await fixture(root),plan=await prepareLibraryMove(location,target),progress=[];
 const entries=await copyLibrary(location,plan,value=>progress.push(value));await commitLibraryMove(location,plan,entries);
 assert.equal(location.directory,target);assert.equal((await loadStorageLocation(env)).directory,target);assert.equal(location.config.previous.directory,source);assert(progress.some(value=>value.phase==='copying'));assert(progress.some(value=>value.phase==='verifying'));assert.equal(progress.at(-1).completed,progress.at(-1).total);
 assert.equal(await fileDigest(path.join(source,'original.source.tbr')),await fileDigest(path.join(target,'original.source.tbr')));
 await assert.rejects(prepareLibraryMove(location,path.join(root,'another')),/先清理/);
 await cleanupPreviousLibrary(location);await assert.rejects(fs.stat(source),{code:'ENOENT'});assert.equal((await loadStorageLocation(env)).directory,target);assert.equal(location.config.previous,undefined);assert.equal(await fs.readFile(path.join(target,'ocr-cache','jpn.traineddata'),'utf8'),'cached OCR data');
}));
test('relative, root, overlapping and nonempty destinations are rejected without changing source data',async()=>sandbox(async root=>{
 const {source,location}=await fixture(root);for(const destination of ['relative',path.parse(root).root,source,path.join(source,'nested'),path.dirname(source)])await assert.rejects(prepareLibraryMove(location,destination));
 const nonempty=path.join(root,'occupied');await fs.mkdir(nonempty);await fs.writeFile(path.join(nonempty,'user.txt'),'keep me');await assert.rejects(prepareLibraryMove(location,nonempty),/不是空的/);assert.equal(await fs.readFile(path.join(nonempty,'user.txt'),'utf8'),'keep me');assert.equal(await fs.readFile(path.join(source,'library.sqlite'),'utf8'),'fixture database');
}));
test('an interrupted copy keeps the old library active and removes only its own staging files on retry',async()=>sandbox(async root=>{
 const {source,location,target,env}=await fixture(root),plan=await prepareLibraryMove(location,target);
 await assert.rejects(copyLibrary(location,plan,value=>{if(value.phase==='verifying')throw Error('simulated interruption');}),/interruption/);
 const recovered=await loadStorageLocation(env);assert.equal(recovered.directory,source);assert(recovered.config.pending);assert.equal(await fs.readFile(path.join(source,'library.sqlite'),'utf8'),'fixture database');
 await discardInterruptedMove(recovered);await assert.rejects(fs.stat(plan.staging),{code:'ENOENT'});assert.equal(recovered.config.pending,undefined);
}));
test('a crash between folder promotion and config commit still opens the original library',async()=>sandbox(async root=>{
 const {source,location,target,env}=await fixture(root),plan=await prepareLibraryMove(location,target);await copyLibrary(location,plan);
 const recovered=await loadStorageLocation(env);assert.equal(recovered.directory,source);assert(await fs.stat(target));await discardInterruptedMove(recovered);await assert.rejects(fs.stat(target),{code:'ENOENT'});assert(await fs.stat(source));
}));
test('source mutations and newly created destination files prevent switching or overwriting',async()=>sandbox(async root=>{
 const {source,location,target}=await fixture(root),plan=await prepareLibraryMove(location,target);let changed=false;
 await assert.rejects(copyLibrary(location,plan,progress=>{if(progress.phase==='verifying'&&!changed){changed=true;writeFileSync(path.join(source,'original.source.tbr'),'new source content');}}),/发生变化/);
 assert.equal(location.directory,source);assert.equal(await fs.readFile(path.join(source,'original.source.tbr'),'utf8'),'new source content');await discardInterruptedMove(location);
 const next=await prepareLibraryMove(location,target);await fs.mkdir(target);let inserted=false;
 await assert.rejects(copyLibrary(location,next,progress=>{if(progress.phase==='verifying'&&!inserted){inserted=true;writeFileSync(path.join(target,'user.txt'),'user-owned data');}}),/出现新文件/);assert.equal(await fs.readFile(path.join(target,'user.txt'),'utf8'),'user-owned data');await discardInterruptedMove(location);assert.equal(await fs.readFile(path.join(target,'user.txt'),'utf8'),'user-owned data');
}));
test('cleanup refuses a changed old copy before deleting any old file',async()=>sandbox(async root=>{
 const {source,location,target}=await fixture(root),plan=await prepareLibraryMove(location,target),entries=await copyLibrary(location,plan);await commitLibraryMove(location,plan,entries);
 await fs.writeFile(path.join(source,'library.sqlite'),'changed by another instance');await assert.rejects(cleanupPreviousLibrary(location),/内容已变化/);assert(await fs.stat(path.join(source,'master-key.dpapi')));assert(await fs.stat(path.join(source,'original.source.tbr')));assert(await fs.stat(path.join(target,'library.sqlite')));
}));
test('missing configured media never silently creates a fresh database or falls back to an old copy',async()=>sandbox(async root=>{
 const {location,target,env}=await fixture(root),plan=await prepareLibraryMove(location,target),entries=await copyLibrary(location,plan);await commitLibraryMove(location,plan,entries);await fs.rename(target,target+'-disconnected');
 await assert.rejects(loadStorageLocation(env),/无法访问已选择的书库/);await assert.rejects(fs.stat(target),{code:'ENOENT'});
 const override=await loadStorageLocation({...env,TEXTBOOK_DATA_DIR:path.join(root,'override')});assert.equal(override.canChange,false);await assert.rejects(prepareLibraryMove(override,path.join(root,'new')),/启动参数/);
}));
test('directory links are rejected and empty preflight staging can be removed safely',async()=>sandbox(async root=>{
 const {source,location,target}=await fixture(root),linked=path.join(root,'linked');await fs.symlink(source,linked,process.platform==='win32'?'junction':'dir');await assert.rejects(prepareLibraryMove(location,linked),/目录链接/);
 const plan=await prepareLibraryMove(location,target);await discardEmptyStaging(plan);await assert.rejects(fs.stat(plan.staging),{code:'ENOENT'});assert(await fs.stat(source));
}));
test('real encrypted SQLite, PDF, AI settings and queue survive relocation, hot saves and a process restart',{skip:process.platform!=='win32'},async()=>sandbox(async root=>{
 const config=path.join(root,'config'),target=path.join(root,'新书库'),env={...process.env,TEXTBOOK_CONFIG_DIR:config,TEXTBOOK_DATA_DIR:'',DESTINATION:target};
 const initial="import assert from 'node:assert/strict';import * as l from './src/server/library.mjs';try{await l.saveBook({id:'move-test',name:'迁移测试',chapters:[{title:'第一章',units:['原文'],lessons:[{title:'概念',text:'讲解',annotations:[{id:'note'}]}]}]});for(const kind of ['source','settings','jobs'])await l.writeEncrypted(kind,'fixture',Buffer.from(kind+'-payload'));const old=l.dataDirectory;await l.relocateLibrary(process.env.DESTINATION);assert.equal(l.dataDirectory,process.env.DESTINATION);assert.equal(l.storageInfo().previousDirectory,old);for(const kind of ['source','settings','jobs'])assert.equal((await l.readEncrypted(kind,'fixture')).toString(),kind+'-payload');await l.patchBook('move-test',[{path:['favorite'],missing:true,value:true}]);assert.equal((await l.getBook('move-test')).favorite,true);}finally{l.closeLibrary();}";
 const reopened="import assert from 'node:assert/strict';import * as l from './src/server/library.mjs';try{assert.equal(l.dataDirectory,process.env.DESTINATION);const book=await l.getBook('move-test');assert.equal(book.favorite,true);assert.equal(book.chapters[0].lessons[0].annotations[0].id,'note');await l.cleanupOldLibrary();assert.equal(l.storageInfo().previousDirectory,'');assert.equal((await l.readEncrypted('source','fixture')).toString(),'source-payload');}finally{l.closeLibrary();}";
 for(const code of [initial,reopened])execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:path.resolve('.'),env,windowsHide:true,stdio:'pipe'});
 await assert.rejects(fs.stat(path.join(config,'library')),{code:'ENOENT'});assert(await fs.stat(path.join(target,'library.sqlite')));
}));
