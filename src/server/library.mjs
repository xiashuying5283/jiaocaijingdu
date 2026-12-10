import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, unlink, mkdtemp, rm, readdir, lstat } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import {retainLatestBackups} from '../shared/state-patch.js';
import {LibraryStore} from './library-store.mjs';
import {isDeepStrictEqual} from 'node:util';
import {loadStorageLocation,prepareLibraryMove,copyLibrary,commitLibraryMove,cleanupPreviousLibrary,discardEmptyStaging} from './storage-location.mjs';
import {encryptStream,decryptFile} from './encrypted-stream.mjs';

const location=await loadStorageLocation();
export let dataDirectory = location.directory;
await mkdir(dataDirectory, { recursive: true });

function protect(data, decrypt = false) {
  if (process.platform !== 'win32') throw new Error('当前加密存储需要 Windows 用户密钥保护。');
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$result = [Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') + '($data, $null, $scope)',
    '[Console]::Write([Convert]::ToBase64String($result))',
  ].join('\n');
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    input: data.toString('base64'), windowsHide: true, encoding: 'utf8',
  });
  return Buffer.from(output.trim(), 'base64');
}

async function desktopKey(){
const keyPath = join(dataDirectory, 'master-key.dpapi');
let wrapped;
try { wrapped = await readFile(keyPath); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const fresh = protect(randomBytes(32));
  try { await writeFile(keyPath, fresh, { flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  wrapped = await readFile(keyPath);
}
return protect(wrapped, true);
}
const hosted=process.env.TEXTBOOK_WEB_USER==='1';
if(hosted&&!/^[a-f0-9]{64}$/i.test(process.env.TEXTBOOK_LIBRARY_KEY||''))throw Error('服务器书库密钥未配置。');
const key=hosted?Buffer.from(process.env.TEXTBOOK_LIBRARY_KEY,'hex'):await desktopKey();
// Recover only this application's abandoned temporary directories. A second
// running desktop process must never lose an active PDF source.
for(const entry of await readdir(dataDirectory,{withFileTypes:true})){
 if(!entry.isDirectory()||!/^\.source-work-[a-zA-Z0-9]{6}$/.test(entry.name))continue;
 const directory=resolve(dataDirectory,entry.name);if(dirname(directory)!==resolve(dataDirectory)||(await lstat(directory)).isSymbolicLink())continue;
 try{
  const owner=JSON.parse(await readFile(join(directory,'owner.json'),'utf8'));
  if(owner.app!=='textbook-reader'||owner.kind!=='source-work'||!Number.isInteger(owner.pid)||owner.pid<=0)continue;
  let alive=false;if(owner.pid!==process.pid)try{process.kill(owner.pid,0);alive=true;}catch(error){if(error.code!=='ESRCH')alive=true;}
  if(!alive)await rm(directory,{recursive:true,force:true});
 }catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
}
const header = Buffer.from('TBR1');
function seal(aad,bytes){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from(aad));
  const encrypted=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return Buffer.concat([header,nonce,cipher.getAuthTag(),encrypted]);
}
function open(aad,bytes){
  if(!bytes.subarray(0,4).equals(header))throw Error('加密文件格式不支持。');
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(4,16));decipher.setAAD(Buffer.from(aad));decipher.setAuthTag(bytes.subarray(16,32));
  return Buffer.concat([decipher.update(bytes.subarray(32)),decipher.final()]);
}
// Windows cannot replace a file while another handle is reading it. Serialize
// reads and atomic replacements of the same encrypted record, without retries.
const fileOperations=new Map();
function accessFile(kind,id,operation){
  const name=filename(kind,id),previous=fileOperations.get(name)||Promise.resolve();
  const next=previous.catch(()=>{}).then(operation),settled=next.catch(()=>{});fileOperations.set(name,settled);
  void settled.then(()=>{if(fileOperations.get(name)===settled)fileOperations.delete(name);});return next;
}
function filename(kind, id) {
  if (typeof id !== 'string' || !id.length || id.length > 200) throw new Error('教材编号有误。');
  return join(dataDirectory, createHash('sha256').update(id).digest('hex') + '.' + kind + '.tbr');
}
export function writeEncrypted(kind, id, bytes) {return accessFile(kind,id,async()=>{
  if(kind==='source'||kind==='book')store.assertNotPurged(id);
  const target = filename(kind, id);
  const temporary = target + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    await writeFile(temporary, seal(kind+':'+id,bytes), { flag: 'wx' });
    await rename(temporary, target);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
});}
export function readEncrypted(kind, id) {return accessFile(kind,id,async()=>{
  if(kind==='source'||kind==='book')store.assertNotPurged(id);
  const bytes = await readFile(filename(kind, id));
  return open(kind+':'+id,bytes);
});}
export function writeEncryptedStream(kind,id,input,{signal,maxBytes}={}){return accessFile(kind,id,async()=>{
 if(kind!=='source')throw Error('不支持此流式资料类型。');
 store.row(id);store.assertNotPurged(id);
 const target=filename(kind,id),temporary=target+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{await encryptStream(input,temporary,{key,aad:kind+':'+id,signal,maxBytes});await rename(temporary,target);}
 finally{await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
});}
export async function withSourceFile(id,action,{signal}={}){
 const folder=await mkdtemp(join(dataDirectory,'.source-work-')),destination=join(folder,'source.pdf');
 try{
  await writeFile(join(folder,'owner.json'),JSON.stringify({app:'textbook-reader',kind:'source-work',pid:process.pid}),{flag:'wx',mode:0o600});
  await accessFile('source',id,async()=>{store.assertNotPurged(id);await decryptFile(filename('source',id),destination,{key,aad:'source:'+id,signal});});
  signal?.throwIfAborted();return await action(destination);
 }finally{await rm(folder,{recursive:true,force:true});}
}
let store=new LibraryStore(join(dataDirectory,'library.sqlite'),{seal,open,key}),moving=false,moveProgress=null;
// Keep the original encrypted index/books untouched as one migration rollback
// set. A crashed migration resumes before serving requests; completion is only
// recorded after every migrated book has been reconstructed and checked.
if(!store.db.prepare("SELECT value FROM metadata WHERE name='legacy-imported'").get()){
  let ids=[];
  try{ids=JSON.parse((await readEncrypted('index','books')).toString());}catch(error){if(error.code!=='ENOENT')throw error;}
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('旧书库索引损坏，未切换存储格式。');
  for(const id of ids){
    const book=JSON.parse((await readEncrypted('book',id)).toString());validateBook(book);
    store.save(book);
    if(!isDeepStrictEqual(book,store.get(id)))throw Error('书库迁移校验失败，旧版数据已保留。');
  }
  store.db.prepare('INSERT INTO metadata VALUES (?,?)').run('legacy-imported',JSON.stringify({at:Date.now(),count:ids.length}));
}
let writing = Promise.resolve();
function validateBook(book){if(!book||typeof book.id!=='string'||!Array.isArray(book.chapters))throw Error('教材数据无效。');}
function available(){if(moving)throw Object.assign(Error('书库正在迁移，请稍候。'),{status:503,code:'LIBRARY_MOVING'});}
export async function listBookSummaries(){available();return store.list();}
export async function getBookSummary(id){available();return store.getSummary(id);}
export async function listBooks(){available();return store.list().map(({book})=>store.get(book.id));}
export async function getBook(id){available();return store.get(id);}
export async function getClientBook(id,options){available();return store.clientRead(id,options);}
export async function getLearning(id){available();return store.learning(id);}
export async function researchMaterial(id,chapterIndex=null){available();return store.researchMaterial(id,chapterIndex);}
export async function listResearchProjects(){available();return store.researchList();}
export async function getResearchProject(id){available();return store.researchGet(id);}
export function createResearchProject(project){return serialize(()=>{available();return store.researchSave(project,{create:true});});}
export function updateResearchProject(id,update){return serialize(async()=>{available();const project=store.researchGet(id);await update(project);project.updatedAt=Date.now();return store.researchSave(project);});}
export function deleteResearchProject(id){return serialize(()=>{available();return store.researchDelete(id);});}
async function finishPurge(id){
 for(const kind of ['source','book'])await accessFile(kind,id,async()=>{await unlink(filename(kind,id)).catch(error=>{if(error.code!=='ENOENT')throw error;});});
 store.completePurge(id);
}
export function purgeTrashedBook(id,options){return serialize(()=>{available();return store.purgeTrashed(id,options);});}
export async function pendingBookPurges(){available();return store.pendingPurges();}
export function completePurgeCleanup(id){return serialize(async()=>{available();if(!store.isPurged(id))throw Error('书籍尚未永久删除。');await finishPurge(id);});}
export function storageMetrics(){return {...store.metrics};}
export function closeLibrary(){store.close();}
function serialize(action){const operation=writing.then(action);writing=operation.catch(()=>{});return operation;}
export function storageInfo(){return {directory:dataDirectory,defaultDirectory:location.defaultDirectory,canChange:location.canChange,previousDirectory:location.config.previous?.directory||'',progress:moveProgress||(location.config.pending?{status:'interrupted',destination:location.config.pending.destination,detail:'上次迁移未完成，原书库继续使用。再次迁移时会清理未完成的副本。'}:null)};}
export function relocateLibrary(directory){
 return serialize(async()=>{
  moving=true;const original=dataDirectory;let plan,candidate,closed=false;
  moveProgress={status:'running',phase:'preparing',completed:0,total:0,destination:directory,startedAt:Date.now()};
  try{
   plan=await prepareLibraryMove(location,directory);
   await Promise.all([...fileOperations.values()]);
   const before=store.list().map(item=>item.book.id).sort(),researchBefore=store.researchList().map(item=>item.id).sort(),checkpoint=store.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
   if(checkpoint.busy)throw Error('书库正被其他程序使用，请关闭其他教材软件窗口后重试。');
   store.close();closed=true;
   const entries=await copyLibrary(location,plan,progress=>Object.assign(moveProgress,progress));
   moveProgress.phase='switching';candidate=new LibraryStore(join(plan.destination,'library.sqlite'),{seal,open,key});
   if(candidate.db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||!isDeepStrictEqual(before,candidate.list().map(item=>item.book.id).sort())||!isDeepStrictEqual(researchBefore,candidate.researchList().map(item=>item.id).sort()))throw Error('新书库校验失败，原书库保持不变。');
   await commitLibraryMove(location,plan,entries);
   store=candidate;candidate=null;dataDirectory=plan.destination;closed=false;
   Object.assign(moveProgress,{status:'complete',phase:'complete',finishedAt:Date.now(),detail:'书库已迁移，旧目录暂保留，确认新位置正常后可清理。'});return storageInfo();
  }catch(error){
   candidate?.close();if(closed)store=new LibraryStore(join(original,'library.sqlite'),{seal,open,key});
   if(plan&&!location.config.pending)await discardEmptyStaging(plan).catch(()=>{});
   Object.assign(moveProgress,{status:'error',detail:error.message,finishedAt:Date.now()});throw error;
  }finally{moving=false;}
 });
}
export function cleanupOldLibrary(){return serialize(async()=>{
 moveProgress={status:'running',phase:'cleanup'};
 try{await cleanupPreviousLibrary(location,progress=>Object.assign(moveProgress,progress));moveProgress={status:'complete',phase:'complete',detail:'旧目录已清理，当前书库保留在 '+dataDirectory};return storageInfo();}
 catch(error){moveProgress={status:'error',phase:'cleanup',detail:error.message};throw error;}
});}
export function patchBook(id,patches,{assertions=[]}={}){
  // Backup pruning is rare and structural; the normal patch path decrypts only
  // touched records. Assertions are checked in the same SQLite transaction.
  if(patches.some(patch=>patch.path.some(key=>/History$|^previousChapters$|^chaptersBeforeNormalization$/.test(key))))return updateBook(id,book=>{checkAssertions(book,assertions);applyBookChanges(book,patches);});
  return serialize(()=>store.patch(id,patches,{before:tree=>{
    for(const assertion of assertions){const found=store.locate(tree,assertion.path),value=store.read(id,found.node);let current=value;for(const part of found.rest)current=current?.[part];if(!isDeepStrictEqual(current,assertion.value))throw Object.assign(Error(assertion.message||'教材已更新，请重试。'),{code:'BOOK_UPDATE_CONFLICT'});}
  }}));
}
import {applyChanges as applyBookChanges} from '../shared/state-patch.js';
function checkAssertions(book,assertions){for(const assertion of assertions){let value=book;for(const key of assertion.path)value=value?.[key];if(!isDeepStrictEqual(value,assertion.value))throw Error(assertion.message||'教材已更新，请重试。');}}
export function updateBook(id,update){
  return serialize(async()=>{
    const book=await getBook(id);await update(book);
    validateBook(book);if(book.id!==id)throw Error('教材数据无效。');
    retainLatestBackups(book);
    store.save(book);return book;
  });
}
export function saveBook(book) {
  validateBook(book);
  return serialize(() => {
    retainLatestBackups(book);
    store.save(book);
  });
}
// One-time startup cleanup, before the task queue can begin saving checkpoints.
export function pruneBookBackups(){
  return serialize(async()=>{
    if(store.db.prepare("SELECT value FROM metadata WHERE name='backups-pruned-v1'").get())return {changed:0,removed:0};
    let changed=0,removed=0;
    for(const book of await listBooks()){
      const before=JSON.stringify(book);removed+=retainLatestBackups(book);
      const after=JSON.stringify(book);
      if(after!==before){store.save(book);changed++;}
    }
    store.db.prepare('INSERT INTO metadata VALUES (?,?)').run('backups-pruned-v1','1');return {changed,removed};
  });
}
