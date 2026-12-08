import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtemp,writeFile,rm,stat,mkdir,readFile,symlink,lstat,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,basename,resolve} from 'node:path';
import {importPdfInProcess,cleanupPdfImportWorkspaces} from '../src/server/pdf-import-process.mjs';

async function fixture(t,name,options={}){
 const directory=await mkdtemp(join(tmpdir(),'pdf-process-test-')),sourcePath=join(directory,'source.pdf');
 await writeFile(sourcePath,'test fixture, never parsed');t.after(()=>rm(directory,{recursive:true,force:true}));
 const canonicalDirectory=await realpath(directory),target={id:'test',name,sourceFilename:'source.pdf',privateSetting:'must not be serialized'},details=[],progress=[];let childDirectory,saves=0;
 const execute=()=>importPdfInProcess(target,{sourcePath,dataDirectory:directory,childModule:new URL('./fixtures/pdf-import-child-fixture.mjs',import.meta.url),
  save:async()=>{saves++;},report:detail=>details.push(detail),onPageProgress:item=>progress.push(item),
  forkProcess:(module,args,settings)=>{childDirectory=args[0];assert.equal(dirname(childDirectory),canonicalDirectory);assert.match(basename(childDirectory),/^\.pdf-work-/);assert(settings.windowsHide);assert.deepEqual(settings.execArgv,['--max-old-space-size=768']);assert(Object.keys(settings.env).every(name=>!/(?:key|token|secret|password)/i.test(name)));return fork(module,args,settings);},...options});
 return {target,details,progress,execute,get saves(){return saves;},async cleaned(){await assert.rejects(stat(childDirectory),{code:'ENOENT'});}};
}

test('isolated PDF worker publishes acknowledged checkpoints and cleans its own workspace',async t=>{
 const run=await fixture(t,'success');await run.execute();assert.equal(run.saves,1);assert.equal(run.target.importDraft.pages[1],'Saved fixture page');
 assert(run.details.includes('fixture safe state: true'));assert.deepEqual(run.progress,[{completed:1,total:2}]);assert.equal(run.target.privateSetting,'must not be serialized');await run.cleaned();
});
test('a failed page preserves the last saved checkpoint without replaying the source',async t=>{
 const run=await fixture(t,'failure');await assert.rejects(run.execute(),{code:'PDF_IMPORT_FAILED'});assert.equal(run.saves,1);assert.equal(run.target.importDraft.pages[1],'Saved fixture page');await run.cleaned();
});
test('abnormal exit and memory limit return bounded errors and remove temporary files',async t=>{
 for(const [name,code]of [['exit','PDF_IMPORT_PROCESS_EXIT'],['memory','PDF_IMPORT_MEMORY_LIMIT']]){
  const run=await fixture(t,name);await assert.rejects(run.execute(),{code});await run.cleaned();
 }
});
test('heartbeat alone cannot extend a stuck page indefinitely',async t=>{
 const run=await fixture(t,'idle',{idleTimeoutMs:1000});await assert.rejects(run.execute(),{code:'PDF_IMPORT_PAGE_TIMEOUT'});await run.cleaned();
});
test('cancellation terminates only this worker and keeps its checkpoint',async t=>{
 const controller=new AbortController(),run=await fixture(t,'idle',{signal:controller.signal});const operation=run.execute();setTimeout(()=>controller.abort(),150);
 await assert.rejects(operation,{code:'TASK_CANCELLED'});await run.cleaned();
});
test('checkpoint storage failure stops the worker instead of acknowledging unsaved data',async t=>{
 const run=await fixture(t,'success',{save:async()=>{throw Error('storage failed');}});await assert.rejects(run.execute(),/storage failed/);await run.cleaned();
});

test('a real text PDF is parsed in the child without OCR or an AI connection',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'pdf-real-import-test-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const text='A native text fixture with enough characters to avoid scan recognition entirely.';
 const content='BT /F1 12 Tf 60 700 Td ('+text+') Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+Buffer.byteLength(content)+' >>\nstream\n'+content+'\nendstream'];
 let pdf='%PDF-1.4\n',offsets=[0];for(const [i,object]of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
 const xref=Buffer.byteLength(pdf);pdf+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
 const sourcePath=join(directory,'source.pdf');await writeFile(sourcePath,pdf);
 const target={id:'actual-test',name:'Fixture',sourceFilename:'fixture.pdf',ocrLanguage:'eng'};let saves=0;
 await importPdfInProcess(target,{sourcePath,dataDirectory:directory,save:async()=>{saves++;},timeoutMs:30000});
 assert(saves>0);assert.equal(target.importDraft,undefined);assert.equal(target.pdfTextOrigins[1].mode,'native');assert(target.chapters.flatMap(chapter=>chapter.units).join('').includes(text));
});

test('startup recovery removes only marked dead-owner directories and retains live or uncertain owners',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pdf-recovery-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const make=async(name,owner)=>{const directory=join(root,name);await mkdir(directory);await writeFile(join(directory,'input.json'),'private recognized text');if(owner)await writeFile(join(directory,'owner.json'),JSON.stringify(owner));return directory;};
 const marker=pid=>({version:1,kind:'pdf-import',pid,createdAt:5000});
 const dead=await make('.pdf-work-dead01',marker(1001)),alive=await make('.pdf-work-alive1',marker(process.pid)),uncertain=await make('.pdf-work-unknow',marker(1002));
 const oldPid=await make('.pdf-work-oldpid',{...marker(process.pid),createdAt:1000}),childAlive=await make('.pdf-work-child1',{...marker(1001),childPid:process.pid});
 const unmarked=await make('.pdf-work-noMark'),unrelated=await make('ordinary-book',marker(1001)),wrongKind=await make('.pdf-work-other1',{...marker(1001),kind:'unrelated'});
 const removed=await cleanupPdfImportWorkspaces(root,{pid:process.pid,startedAt:2000,isProcessAlive:pid=>pid===process.pid?true:pid===1001?false:null});
 assert.equal(removed,2);await assert.rejects(stat(dead),{code:'ENOENT'});await assert.rejects(stat(oldPid),{code:'ENOENT'});
 for(const directory of [alive,uncertain,childAlive,unmarked,unrelated,wrongKind])assert((await stat(directory)).isDirectory());
});

test('recovery rejects ambiguous roots and never follows a matching directory symlink',async t=>{
 const root=await mkdtemp(join(tmpdir(),'pdf-recovery-root-')),external=await mkdtemp(join(tmpdir(),'pdf-recovery-external-'));
 t.after(()=>rm(root,{recursive:true,force:true}));t.after(()=>rm(external,{recursive:true,force:true}));
 await writeFile(join(external,'owner.json'),JSON.stringify({version:1,kind:'pdf-import',pid:1001,createdAt:1000}));await writeFile(join(external,'private.json'),'external data');
 await assert.rejects(cleanupPdfImportWorkspaces('../relative-library'),/路径无效/);
 const link=join(root,'.pdf-work-linked');
 try{await symlink(external,link,process.platform==='win32'?'junction':'dir');}catch(error){if(error.code!=='EPERM')throw error;t.diagnostic('当前 Windows 沙箱不允许创建目录链接；Linux 会运行链接防护断言。');return;}
 assert.equal(await cleanupPdfImportWorkspaces(root,{isProcessAlive:()=>false}),0);assert((await lstat(link)).isSymbolicLink());assert.equal(await readFile(join(external,'private.json'),'utf8'),'external data');
});
