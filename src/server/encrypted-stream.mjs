import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {createReadStream,createWriteStream} from 'node:fs';
import {open,unlink} from 'node:fs/promises';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';

export async function encryptStream(input,filename,{key,aad,maxBytes=512*1024*1024,signal}={}){
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from(aad));
 let bytes=0;const counter=new Transform({transform(chunk,encoding,next){bytes+=chunk.length;if(bytes>maxBytes)next(Object.assign(Error('原文件超过允许的上传大小。'),{status:413}));else next(null,chunk);}});
 const file=await open(filename,'wx',0o600);
 let success=false;try{
  await file.write(Buffer.concat([Buffer.from('TBR1'),nonce,Buffer.alloc(16)]),0,32,0);
  await pipeline(input,counter,cipher,createWriteStream(filename,{fd:file.fd,start:32,autoClose:false}),{signal});
  await file.write(cipher.getAuthTag(),0,16,16);await file.sync();success=true;return bytes;
 }finally{try{await file.close();}catch(error){if(error.code!=='EBADF')throw error;}finally{if(!success)await unlink(filename).catch(()=>{});}}
}

export async function decryptFile(filename,destination,{key,aad,signal}={}){
 const file=await open(filename,'r');const header=Buffer.alloc(32);
 try{const {bytesRead}=await file.read(header,0,32,0);if(bytesRead!==32||header.subarray(0,4).toString()!=='TBR1')throw Error('加密文件格式不支持。');}finally{await file.close();}
 const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(4,16));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(header.subarray(16));
 const output=await open(destination,'wx',0o600);let success=false;
 try{await pipeline(createReadStream(filename,{start:32,highWaterMark:256*1024}),decipher,createWriteStream(destination,{fd:output.fd,autoClose:false}),{signal});success=true;}
 finally{try{await output.close();}catch(error){if(error.code!=='EBADF')throw error;}finally{if(!success)await unlink(destination).catch(()=>{});}}
}
