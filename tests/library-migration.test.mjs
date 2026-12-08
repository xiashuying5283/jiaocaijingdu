import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises';
import {randomBytes,createCipheriv,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

test('legacy encrypted books migrate once, preserve original files and survive reopening', {skip:process.platform!=='win32'},async()=>{
 const root=path.resolve('tmp');await mkdir(root,{recursive:true});const folder=await mkdtemp(path.join(root,'library-migration-'));
 const key=randomBytes(32),script="$ProgressPreference='SilentlyContinue'; Add-Type -AssemblyName System.Security; $data=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
 const wrapped=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{input:key.toString('base64'),encoding:'utf8',windowsHide:true});
 await writeFile(path.join(folder,'master-key.dpapi'),Buffer.from(wrapped,'base64'));
 const name=(kind,id)=>path.join(folder,createHash('sha256').update(id).digest('hex')+'.'+kind+'.tbr');
 const put=async(kind,id,value)=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(kind+':'+id));const payload=Buffer.concat([cipher.update(value),cipher.final()]),data=Buffer.concat([Buffer.from('TBR1'),iv,cipher.getAuthTag(),payload]);await writeFile(name(kind,id),data);return data;};
 const book={id:'migration',name:'迁移教材',sourceUnits:['原文'],chapters:[{title:'第一章',units:['原文'],lessons:[{title:'知识点',text:'讲解',annotations:[{id:'a',quote:'原文'}]}]}]};
 await put('index','books',Buffer.from(JSON.stringify([book.id])));const original=await put('book',book.id,Buffer.from(JSON.stringify(book))),pdf=await put('source',book.id,Buffer.from('%PDF-original'));
 const code="import assert from 'node:assert/strict';import * as l from './src/server/library.mjs';try{const b=await l.getBook('migration');assert.equal(b.chapters[0].lessons[0].text,'讲解');assert.equal(b.chapters[0].lessons[0].annotations[0].id,'a');assert.equal((await l.readEncrypted('source','migration')).toString(),'%PDF-original');if(process.env.FIRST_RUN){await l.patchBook('migration',[{path:['favorite'],missing:true,value:true}]);}else assert.equal(b.favorite,true);assert.equal((await l.listBookSummaries()).length,1);}finally{l.closeLibrary();}";
 const run=first=>execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:path.resolve('.'),env:{...process.env,TEXTBOOK_DATA_DIR:folder,FIRST_RUN:first?'1':''},windowsHide:true,stdio:'pipe'});
 try{run(true);run(false);assert.deepEqual(await readFile(name('book',book.id)),original);assert.deepEqual(await readFile(name('source',book.id)),pdf);}finally{
  if(path.dirname(path.resolve(folder))!==root)throw Error('Unsafe test cleanup');await rm(folder,{recursive:true,force:true});
 }
});
