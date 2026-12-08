import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {mkdtemp,writeFile,readFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createDecipheriv,createCipheriv} from 'node:crypto';
import {encryptStream,decryptFile} from '../src/server/encrypted-stream.mjs';

async function workspace(t){const directory=await mkdtemp(join(tmpdir(),'encrypted-stream-test-'));t.after(()=>rm(directory,{recursive:true,force:true}));return directory;}
const absent=filename=>assert.rejects(stat(filename),{code:'ENOENT'});

test('streaming source encryption retains the established TBR1 format and exact bytes',async t=>{
 const directory=await workspace(t),key=randomBytes(32),aad='source:fixture',input=randomBytes(800000),filename=join(directory,'source.tbr'),plain=join(directory,'source.pdf');
 assert.equal(await encryptStream(Readable.from([input.subarray(0,500),input.subarray(500)]),filename,{key,aad}),input.length);
 const bytes=await readFile(filename);assert.equal(bytes.subarray(0,4).toString(),'TBR1');assert.equal(bytes.length,input.length+32);
 const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(4,16));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(16,32));assert.deepEqual(Buffer.concat([decipher.update(bytes.subarray(32)),decipher.final()]),input);
 await decryptFile(filename,plain,{key,aad});assert.deepEqual(await readFile(plain),input);
});

test('legacy encrypted source files remain readable and wrong tenant AAD leaves no plaintext',async t=>{
 const directory=await workspace(t),key=randomBytes(32),iv=randomBytes(12),aad='source:alice',input=Buffer.from('private source'),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(aad));
 const encrypted=Buffer.concat([cipher.update(input),cipher.final()]),filename=join(directory,'legacy.tbr');await writeFile(filename,Buffer.concat([Buffer.from('TBR1'),iv,cipher.getAuthTag(),encrypted]));
 await decryptFile(filename,join(directory,'ok.pdf'),{key,aad});assert.deepEqual(await readFile(join(directory,'ok.pdf')),input);
 await assert.rejects(decryptFile(filename,join(directory,'wrong.pdf'),{key,aad:'source:bob'}));await absent(join(directory,'wrong.pdf'));
 const tampered=await readFile(filename);tampered[tampered.length-1]^=1;await writeFile(filename,tampered);
 await assert.rejects(decryptFile(filename,join(directory,'tampered.pdf'),{key,aad}));await absent(join(directory,'tampered.pdf'));
});

test('upload limits and cancellation remove incomplete files',async t=>{
 const directory=await workspace(t),options={key:randomBytes(32),aad:'source:test'};
 await assert.rejects(encryptStream(Readable.from([Buffer.alloc(11)]),join(directory,'large.tbr'),{...options,maxBytes:10}),{status:413});await absent(join(directory,'large.tbr'));
 const controller=new AbortController();controller.abort();await assert.rejects(encryptStream(Readable.from([Buffer.alloc(11)]),join(directory,'cancelled.tbr'),{...options,signal:controller.signal}));await absent(join(directory,'cancelled.tbr'));
});

test('exclusive decrypt output never removes a file that existed before this operation',async t=>{
 const directory=await workspace(t),options={key:randomBytes(32),aad:'source:test'},source=join(directory,'source.tbr'),destination=join(directory,'existing.pdf');
 await encryptStream(Readable.from([Buffer.from('new source')]),source,options);await writeFile(destination,'original user file');
 await assert.rejects(decryptFile(source,destination,options),{code:'EEXIST'});assert.equal(await readFile(destination,'utf8'),'original user file');
});
