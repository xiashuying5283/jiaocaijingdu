import {readFile,writeFile,rename} from 'node:fs/promises';
import {join,resolve,isAbsolute} from 'node:path';
import {importPdf} from './pdf-worker.mjs';

// This process never loads the library or AI settings. Its parent owns both
// the decrypted source lifetime and publishing checkpoints to the book store.
const controller=new AbortController();
const pending=new Map();let sequence=0,heartbeat,finishing=false;
const send=message=>new Promise((resolve,reject)=>{
 if(!process.connected)return reject(Error('PDF 导入进程已断开。'));
 process.send(message,error=>error?reject(error):resolve());
});
process.on('message',message=>{
 if(message?.type==='ack'){const waiting=pending.get(message.sequence);pending.delete(message.sequence);waiting?.();}
 if(message?.type==='cancel')controller.abort();
});
process.on('disconnect',()=>{if(!finishing){controller.abort();process.exit(1);}});

async function main(){
 const directory=process.argv[2];
 if(!directory||!isAbsolute(directory))throw Error('PDF 导入工作目录无效。');
 const config=JSON.parse(await readFile(join(directory,'input.json'),'utf8'));
 if(!isAbsolute(config.sourcePath)||!isAbsolute(config.dataDirectory))throw Error('PDF 导入路径无效。');
 const target=config.target;
 const checkpoint=async()=>{
  controller.signal.throwIfAborted();
  const next=++sequence;
  await writeFile(join(directory,'checkpoint.pending'),JSON.stringify(target),{mode:0o600});
  await rename(join(directory,'checkpoint.pending'),join(directory,'checkpoint.json'));
  const acknowledged=new Promise(resolve=>pending.set(next,resolve));
  await send({type:'checkpoint',sequence:next});
  await acknowledged;controller.signal.throwIfAborted();
 };
 heartbeat=setInterval(()=>{void send({type:'heartbeat',rss:process.memoryUsage().rss}).catch(()=>controller.abort());},1000);heartbeat.unref();
 const bytes=await readFile(resolve(config.sourcePath));
 await importPdf(target,bytes,{dataDirectory:config.dataDirectory,signal:controller.signal,save:checkpoint,
  report:detail=>{void send({type:'report',detail}).catch(()=>controller.abort());},
  onPageProgress:progress=>{void send({type:'progress',progress}).catch(()=>controller.abort());}});
 await send({type:'complete'});
}
main().then(()=>{finishing=true;clearInterval(heartbeat);process.disconnect();},async error=>{
 finishing=true;
 clearInterval(heartbeat);
 await send({type:'error',message:controller.signal.aborted?'PDF 导入已停止，已保存的页面保留。':error.message,code:controller.signal.aborted?'TASK_CANCELLED':error.code||'PDF_IMPORT_FAILED'}).catch(()=>{});
 process.exitCode=1;if(process.connected)process.disconnect();
});
