import * as fs from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';

const marker='.textbook-migration.json';
const exists=async filename=>{try{return await fs.lstat(filename);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const inside=(parent,child)=>{const relative=path.relative(parent,child);return !relative||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);};
const fail=message=>Object.assign(Error(message),{status:400});
export async function fileDigest(filename,onChunk=()=>{}){const hash=createHash('sha256');for await(const chunk of createReadStream(filename)){hash.update(chunk);onChunk(chunk.length);}return hash.digest('hex');}
async function atomicJson(filename,value){
 await fs.mkdir(path.dirname(filename),{recursive:true});const temporary=filename+'.'+randomUUID()+'.tmp';
 try{const handle=await fs.open(temporary,'wx');try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}await fs.rename(temporary,filename);}finally{await fs.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}
export async function loadStorageLocation(env=process.env){
 const configDirectory=path.resolve(env.TEXTBOOK_CONFIG_DIR||path.join(env.LOCALAPPDATA||env.HOME,'TextbookReader')),configFile=path.join(configDirectory,'storage-location.json');
 if(env.TEXTBOOK_DATA_DIR)return {directory:path.resolve(env.TEXTBOOK_DATA_DIR),defaultDirectory:path.join(configDirectory,'library'),configFile,canChange:false,config:{version:1}};
 let config={version:1};try{config=JSON.parse(await fs.readFile(configFile,'utf8'));if(config.version!==1||typeof config.directory!=='string'||!path.isAbsolute(config.directory)||typeof config.keyDigest!=='string')throw Error('Invalid location');}catch(error){if(error.code!=='ENOENT')throw fail('书库位置设置无法读取，未创建或覆盖书库。请检查 '+configFile);}
 const directory=config.directory||path.join(configDirectory,'library');
 if(config.directory){
  try{if(await fileDigest(path.join(directory,'master-key.dpapi'))!==config.keyDigest||!await exists(path.join(directory,'library.sqlite')))throw Error('Missing library');}
  catch{throw fail('无法访问已选择的书库：'+directory+'。请连接对应磁盘并检查权限，原书库位置未重置。');}
 }
 return {directory,defaultDirectory:path.join(configDirectory,'library'),configFile,canChange:true,config};
}
async function writeConfig(location,config){await atomicJson(location.configFile,config);location.config=config;}
async function canonicalDirectory(filename){
 if(typeof filename!=='string'||!path.isAbsolute(filename)||filename.includes('\0'))throw fail('请输入完整的文件夹路径，例如 D:\\教材精读书库。');
 const absolute=path.resolve(filename),info=await exists(absolute);
 if(info){if(info.isSymbolicLink()||!info.isDirectory())throw fail('请选择普通文件夹，不能选择文件或目录链接。');return fs.realpath(absolute);}
 if(same(absolute,path.parse(absolute).root))throw fail('目标磁盘不可用，请先连接磁盘。');
 return path.join(await canonicalDirectory(path.dirname(absolute)),path.basename(absolute));
}
async function inventory(root){
 const result=[];
 async function visit(folder){for(const item of await fs.readdir(folder,{withFileTypes:true})){
  if(folder===root&&item.name===marker)continue;
  const filename=path.join(folder,item.name),info=await fs.lstat(filename),relative=path.relative(root,filename);
  if(info.isSymbolicLink()||!info.isDirectory()&&!info.isFile())throw fail('书库目录含有链接或特殊文件，请先将其移出后再迁移。');
  result.push({path:relative,directory:info.isDirectory(),size:info.size,mtime:info.mtimeMs});if(info.isDirectory())await visit(filename);
 }}await visit(root);return result.sort((a,b)=>a.path.localeCompare(b.path));
}
function child(root,relative){const filename=path.resolve(root,relative);if(!relative||!inside(root,filename)||same(root,filename))throw fail('迁移文件路径无效。');return filename;}
async function removeKnownDirectory(root,entries,{id,verify=false,onProgress=()=>{}}={}){
 const absolute=path.resolve(root);if(same(absolute,path.parse(absolute).root))throw fail('不能清理磁盘根目录。');
 const info=await exists(absolute);if(!info)return;
 if(info.isSymbolicLink()||!same(await fs.realpath(absolute),absolute))throw fail('目录位置已变化，未清理任何文件。');
 if(id){const record=JSON.parse(await fs.readFile(path.join(absolute,marker),'utf8'));if(record.id!==id)throw fail('迁移目录标记不匹配，未清理文件。');}
 const current=await inventory(absolute),allowed=new Map(entries.map(entry=>[entry.path,entry]));
 const total=current.filter(entry=>!entry.directory).reduce((sum,item)=>sum+item.size,0);let completed=0,last=0;
 for(const entry of current){const original=allowed.get(entry.path);if(!original||entry.directory!==original.directory)throw fail('目录中出现了新的文件，已保留该目录，请先检查。');if(verify&&!entry.directory&&(!original.digest||await fileDigest(child(absolute,entry.path),bytes=>{completed+=bytes;if(Date.now()-last>120||completed===total){last=Date.now();onProgress({phase:'cleanup',completed,total});}})!==original.digest))throw fail('旧目录内容已变化，未执行清理，请先检查。');}
 for(const entry of current.filter(entry=>!entry.directory))await fs.unlink(child(absolute,entry.path));
 if(await exists(path.join(absolute,marker)))await fs.unlink(path.join(absolute,marker));
 for(const entry of current.filter(entry=>entry.directory).sort((a,b)=>b.path.length-a.path.length))await fs.rmdir(child(absolute,entry.path));
 await fs.rmdir(absolute);
}
export async function discardInterruptedMove(location){
 const pending=location.config.pending;if(!pending)return;
 if(!path.isAbsolute(pending.staging)||!same(path.dirname(pending.staging),path.dirname(pending.destination))||!path.basename(pending.staging).endsWith('.textbook-transfer-'+pending.id))throw fail('上次迁移记录有误，原书库保持不变。');
 const root=await exists(pending.staging)?pending.staging:pending.promoting&&await exists(pending.destination)?pending.destination:null;
 if(root)await removeKnownDirectory(root,pending.entries,{id:pending.id});
 const config={...location.config};delete config.pending;await writeConfig(location,config);
}
export async function prepareLibraryMove(location,directory){
 if(!location.canChange)throw fail('当前书库位置由 TEXTBOOK_DATA_DIR 启动参数指定，请先移除该参数再使用此设置。');
 if(location.config.previous)throw fail('请先清理上一次迁移保留的旧目录，再更改书库位置。');
 await discardInterruptedMove(location);
 const source=await fs.realpath(location.directory),destination=await canonicalDirectory(directory);
 if(same(source,destination))throw fail('这已经是当前书库位置。');
 if(same(destination,path.parse(destination).root)||inside(source,destination)||inside(destination,source))throw fail('请选择独立的书库文件夹，不能选择磁盘根目录、当前书库内部或其上级目录。');
 const target=await exists(destination);if(target&&(await fs.readdir(destination)).length)throw fail('目标文件夹不是空的。请选择或新建一个空文件夹，避免混入其他书库。');
 await fs.mkdir(path.dirname(destination),{recursive:true});
 const id=randomUUID(),staging=destination+'.textbook-transfer-'+id;
 await fs.mkdir(staging);await atomicJson(path.join(staging,marker),{id,destination});
 return {id,source,destination,staging};
}
export async function copyLibrary(location,plan,onProgress=()=>{}){
 const entries=await inventory(plan.source),files=entries.filter(entry=>!entry.directory),total=files.reduce((sum,item)=>sum+item.size,0);
 const pending={...plan,entries};await writeConfig(location,{version:1,directory:plan.source,keyDigest:await fileDigest(path.join(plan.source,'master-key.dpapi')),pending});
 let completed=0,last=0,lastPhase='';
 const report=(phase,bytes=completed)=>{if(phase!==lastPhase||Date.now()-last>120||bytes===total){last=Date.now();lastPhase=phase;onProgress({phase,completed:bytes,total,files:files.length});}};
 report('copying');
 for(const entry of entries.filter(entry=>entry.directory))await fs.mkdir(child(plan.staging,entry.path),{recursive:true});
 for(const entry of files){
  const original=child(plan.source,entry.path),destination=child(plan.staging,entry.path),hash=createHash('sha256');
  await pipeline(createReadStream(original,{highWaterMark:1024*1024}),new Transform({transform(chunk,encoding,callback){try{hash.update(chunk);completed+=chunk.length;report('copying');callback(null,chunk);}catch(error){callback(error);}}}),createWriteStream(destination,{flags:'wx'}));
  const handle=await fs.open(destination,'r+');try{await handle.sync();}finally{await handle.close();}
  entry.digest=hash.digest('hex');const info=await fs.stat(original);if(info.size!==entry.size||info.mtimeMs!==entry.mtime)throw fail('迁移期间原文件发生变化，已保留原书库，请关闭其他窗口后重试。');
 }
 completed=0;report('verifying');
 for(const entry of files){if(await fileDigest(child(plan.staging,entry.path),bytes=>{completed+=bytes;report('verifying');})!==entry.digest)throw fail('复制校验失败，未切换书库位置。');}
 const after=await inventory(plan.source);if(JSON.stringify(after)!==JSON.stringify(entries.map(({digest,...entry})=>entry)))throw fail('迁移期间原目录发生变化，未切换书库位置。');
 pending.promoting=true;pending.entries=entries;await writeConfig(location,{...location.config,pending});
 // Both paths are canonical siblings. Only an empty, explicitly selected
 // destination is removed; renaming the completed staging folder is atomic.
 if(await exists(plan.destination)){if((await fs.readdir(plan.destination)).length)throw fail('目标文件夹出现新文件，未覆盖目标目录。');await fs.rmdir(plan.destination);}
 if(!same(path.dirname(plan.staging),path.dirname(plan.destination)))throw fail('迁移目录不在同一父目录。');
 await fs.rename(plan.staging,plan.destination);return entries;
}
export async function commitLibraryMove(location,plan,entries){
 const config={version:1,directory:plan.destination,keyDigest:await fileDigest(path.join(plan.destination,'master-key.dpapi')),previous:{directory:plan.source,entries}};
 await writeConfig(location,config);location.directory=plan.destination;
 await fs.unlink(path.join(plan.destination,marker)).catch(()=>{});
}
export async function discardEmptyStaging(plan){if(await exists(plan.staging))await removeKnownDirectory(plan.staging,[],{id:plan.id});}
export async function cleanupPreviousLibrary(location,onProgress){
 if(!location.canChange)throw fail('当前书库位置由启动参数指定。');
 const previous=location.config.previous;if(!previous)return;
 const current=await fs.realpath(location.directory),old=path.resolve(previous.directory);
 if(inside(old,current)||inside(current,old))throw fail('旧目录与当前目录重叠，未执行清理。');
 await removeKnownDirectory(old,previous.entries,{verify:true,onProgress});const config={...location.config};delete config.previous;await writeConfig(location,config);
}
