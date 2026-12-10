import {DatabaseSync} from 'node:sqlite';
import {randomUUID,createHmac} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {snapshot,applyChanges} from '../shared/state-patch.js';

const own=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const missing=()=>Object.assign(Error('教材不存在。'),{code:'ENOENT'});
const purged=()=>Object.assign(Error('教材已永久删除，无法恢复。'),{code:'BOOK_PURGED',status:410});
const keyOf=path=>JSON.stringify(path);
const objectFields=new Set(['chapters','lessons']);
const chunkFields=new Set(['units','sourceUnits']);
const matchesETag=(header,etag)=>typeof header==='string'&&header.split(',').some(value=>value.trim()==='*'||value.trim().replace(/^W\//,'')===etag.replace(/^W\//,''));
const shelfFields=['id','name','author','publisher','category','tags','favorite','deletedAt','lastRead','readingPosition','cover','coverCheckedVersion','sourceFilename','sourceType','importUploadPending','importContentReady','importProgress','researchImport','structureVersion','explanationLanguage','sectionDirectoryVersion'];

// The database only contains opaque IDs and authenticated ciphertext. Small
// values live in an encrypted manifest; long text, material chunks and learning
// records have independent ciphertext, so a note does not rewrite OCR or prose.
export class LibraryStore{
 constructor(filename,{seal,open,key}){
  this.seal=seal;this.open=open;this.key=key;this.metrics={readBytes:0,writtenBytes:0,recordsRead:0,recordsWritten:0};
  this.db=new DatabaseSync(filename);
  this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  this.db.exec('CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY,manifest BLOB NOT NULL,summary BLOB NOT NULL,revision INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS records (book TEXT NOT NULL,id TEXT NOT NULL,payload BLOB NOT NULL,PRIMARY KEY(book,id),FOREIGN KEY(book) REFERENCES books(id) DEFERRABLE INITIALLY DEFERRED);');
  this.db.exec('CREATE TABLE IF NOT EXISTS research_projects (id TEXT PRIMARY KEY,payload BLOB NOT NULL,summary BLOB NOT NULL,revision INTEGER NOT NULL);');
  const version=this.db.prepare("SELECT value FROM metadata WHERE name='schema'").get()?.value;
  if(version&&version!=='1')throw Error('书库格式较新，请使用更新版本的教材精读。');
  if(!version)this.db.prepare('INSERT INTO metadata VALUES (?,?)').run('schema','1');
 }
 token(id){if(typeof id!=='string'||!id.length||id.length>200)throw Error('教材编号有误。');return createHmac('sha256',this.key).update(id).digest('hex');}
 encode(id,scope,value){const bytes=Buffer.from(JSON.stringify(value)),packed=bytes.length<512?bytes:Buffer.concat([Buffer.from('LBS1'),deflateRawSync(bytes,{level:3})]),encrypted=this.seal('library:'+id+':'+scope,packed);this.metrics.writtenBytes+=encrypted.length;return encrypted;}
 decode(id,scope,payload){this.metrics.readBytes+=payload.length;const packed=this.open('library:'+id+':'+scope,Buffer.from(payload)),bytes=packed.subarray(0,4).toString()==='LBS1'?inflateRawSync(packed.subarray(4),{maxOutputLength:512*1024*1024}):packed;return JSON.parse(bytes.toString());}
 row(id){const row=this.db.prepare('SELECT manifest,revision FROM books WHERE id=?').get(this.token(id));if(!row)throw this.isPurged(id)?purged():missing();return {...row,tree:this.decode(id,'manifest',row.manifest)};}
 read(id,node,cache=new Map()){
  if(!node)return undefined;
  if(node.t==='v')return snapshot(node.v);
  if(node.t==='r'){
   if(!cache.has(node.id)){
    const row=this.db.prepare('SELECT payload FROM records WHERE book=? AND id=?').get(this.token(id),node.id);if(!row)throw Error('教材分块缺失，未覆盖现有数据。');
    cache.set(node.id,this.decode(id,node.id,row.payload));this.metrics.recordsRead++;
   }return snapshot(cache.get(node.id));
  }
  if(node.t==='c')return node.items.flatMap(child=>this.read(id,child,cache));
  if(node.t==='a')return node.items.map(child=>this.read(id,child,cache));
  return Object.fromEntries(node.entries.map(([key,child])=>[key,this.read(id,child,cache)]));
 }
 split(id,value,path=[],old,pending=new Map()){
  if(value===null||typeof value!=='object'){
   if(typeof value!=='string'||value.length<256)return {t:'v',v:value};
  }else if(Array.isArray(value)){
   if(chunkFields.has(path.at(-1))){
    const items=[];for(let i=0;i<value.length;i+=32)items.push(this.record(id,value.slice(i,i+32),old?.t==='c'?old.items[i/32]:null,pending));
    return {t:'c',length:value.length,items};
   }
   if(objectFields.has(path.at(-1)))return {t:'a',items:value.map((item,i)=>this.split(id,item,[...path,String(i)],old?.t==='a'?old.items[i]:null,pending))};
  }else if(path.length<7){
   const previous=new Map(old?.t==='o'?old.entries:[]);
   return {t:'o',entries:Object.entries(value).map(([key,item])=>[key,this.split(id,item,[...path,key],previous.get(key),pending)])};
  }
  return this.record(id,value,old,pending);
 }
 record(id,value,old,pending){
  const text=JSON.stringify(value),digest=createHmac('sha256',this.key).update(text).digest('hex');
  if(old?.t==='r'&&old.digest===digest)return old;
  const record={t:'r',id:old?.t==='r'?old.id:randomUUID(),digest,size:Buffer.byteLength(text),truth:!!value};
  pending.set(record.id,this.encode(id,record.id,value));return record;
 }
 // Find the record containing a JSON path. Only that record must be decrypted
 // for ordinary edits. Structural replacements load the replaced subtree.
 locate(node,path,prefix=[]){
  if(!path.length||['r','v','c'].includes(node?.t))return {node,path:prefix,rest:path};
  const key=path[0],child=node?.t==='a'?node.items[Number(key)]:node?.entries?.find(entry=>entry[0]===key)?.[1];
  if(!child)return {node:undefined,path:[...prefix,key],rest:path.slice(1)};
  return this.locate(child,path.slice(1),[...prefix,key]);
 }
 replace(tree,path,node,remove=false){
  if(!path.length)return node;
  const parent=this.locate(tree,path.slice(0,-1)).node,key=path.at(-1);
  if(parent.t==='a'){parent.items[Number(key)]=remove?{t:'v',v:null}:node;return tree;}
  const i=parent.entries.findIndex(entry=>entry[0]===key);if(remove){if(i>=0)parent.entries.splice(i,1);}else if(i<0)parent.entries.push([key,node]);else parent.entries[i][1]=node;return tree;
 }
 summary(id,tree,cache=new Map()){
  const root=new Map(tree.entries),result={};
  for(const key of shelfFields)if(root.has(key))result[key]=this.read(id,root.get(key),cache);
  let complete=0,total=0,notes=0;
  result.chapters=(root.get('chapters')?.items||[]).map(chapter=>{
   const fields=new Map(chapter.entries),value={};
   for(const key of ['title','skipped','parentTitle','unitTitle'])if(fields.has(key))value[key]=this.read(id,fields.get(key),cache);
   value.lessons=(fields.get('lessons')?.items||[]).map(lesson=>{
    const parts=new Map(lesson.entries),point={};
    for(const key of ['title','id'])if(parts.has(key))point[key]=this.read(id,parts.get(key),cache);
    const text=parts.get('text'),texts=parts.get('texts'),has=node=>node?.t==='r'?node.truth:node?.t==='v'?!!node.v:false;
    if(has(text)||texts?.entries?.some(([,node])=>has(node)))complete++;total++;
    const savedNotes=parts.get('notes');notes+=savedNotes?.t==='r'?this.read(id,savedNotes,cache).length:0;
    return point;
   });return value;
  });
  return {book:result,stats:{complete,total,notes}};
 }
 references(node,result=new Set()){
  if(node?.t==='r')result.add(node.id);
  else for(const child of node?.items||node?.entries?.map(entry=>entry[1])||[])this.references(child,result);
  return result;
 }
 commit(id,tree,pending,revision){
  const token=this.token(id),old=this.db.prepare('SELECT manifest FROM books WHERE id=?').get(token),keep=this.references(tree);
  for(const [name,payload]of pending){this.db.prepare('INSERT INTO records VALUES (?,?,?) ON CONFLICT(book,id) DO UPDATE SET payload=excluded.payload').run(token,name,payload);this.metrics.recordsWritten++;}
  const summary=this.summary(id,tree);
  this.db.prepare('INSERT INTO books VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET manifest=excluded.manifest,summary=excluded.summary,revision=excluded.revision').run(token,this.encode(id,'manifest',tree),this.encode(token,'listing',summary),revision);
  if(old)for(const name of this.references(this.decode(id,'manifest',old.manifest)))if(!keep.has(name))this.db.prepare('DELETE FROM records WHERE book=? AND id=?').run(token,name);
  return summary;
 }
 transaction(action){this.db.exec('BEGIN IMMEDIATE');try{const result=action();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;}}
 has(id){return !!this.db.prepare('SELECT 1 FROM books WHERE id=?').get(this.token(id));}
 getSummary(id){const token=this.token(id),row=this.db.prepare('SELECT summary FROM books WHERE id=?').get(token);if(!row)throw this.isPurged(id)?purged():missing();return this.decode(token,'listing',row.summary).book;}
 isPurged(id){return !!this.db.prepare('SELECT 1 FROM metadata WHERE name=?').get('purged:'+this.token(id));}
 assertNotPurged(id){if(this.isPurged(id))throw purged();}
 purgeTrashed(id,{deletedAt,cutoff=Infinity,at=Date.now()}={}){
  return this.transaction(()=>{
   const token=this.token(id),row=this.db.prepare('SELECT summary FROM books WHERE id=?').get(token);
   if(!row)throw this.isPurged(id)?purged():missing();
   const book=this.decode(token,'listing',row.summary).book;
   if(!Number.isFinite(book.deletedAt)||book.deletedAt<=0||book.deletedAt>cutoff||deletedAt!==undefined&&book.deletedAt!==deletedAt)throw Object.assign(Error('书籍已恢复或回收站状态已变化，未永久删除。'),{code:'TRASH_CHANGED',status:409});
   this.db.prepare('INSERT INTO metadata VALUES (?,?)').run('purged:'+token,this.encode(token,'purge-cleanup',{id,at}).toString('base64'));
   this.db.prepare('DELETE FROM records WHERE book=?').run(token);this.db.prepare('DELETE FROM books WHERE id=?').run(token);
   return {id};
  });
 }
 pendingPurges(){return this.db.prepare("SELECT name,value FROM metadata WHERE name LIKE 'purged:%' AND value<>'done'").all().map(({name,value})=>this.decode(name.slice(7),'purge-cleanup',Buffer.from(value,'base64')));}
 completePurge(id){this.db.prepare('UPDATE metadata SET value=? WHERE name=?').run('done','purged:'+this.token(id));}
 get(id){return this.read(id,this.row(id).tree);}
 clientRead(id,{view='full',ifNoneMatch}={}){
  if(!['full','reader'].includes(view))throw Error('教材读取视图无效。');
  // A read transaction gives the manifest and its records one SQLite snapshot.
  // A cache hit only reads the revision, without decrypting the manifest or OCR.
  this.db.exec('BEGIN');
  try{
   const token=this.token(id),row=this.db.prepare('SELECT revision FROM books WHERE id=?').get(token);
   if(!row)throw this.isPurged(id)?purged():missing();
   const signature=createHmac('sha256',this.key).update(JSON.stringify(['book-http-v1',view,token,row.revision])).digest('base64url');
   const etag='W/"book-'+view+'-v1-'+signature+'"';
   let result={etag,notModified:true};
   if(!matchesETag(ifNoneMatch,etag)){
    const {tree}=this.row(id),cache=new Map();
    const book=view==='full'?this.read(id,tree,cache):Object.fromEntries(tree.entries.filter(([name])=>name!=='pdfTextOrigins').map(([name,node])=>{
     if(name!=='pdfTextCache')return [name,this.read(id,node,cache)];
     if(node.t==='o')return [name,Object.fromEntries(node.entries.filter(([key])=>key!=='pages').map(([key,value])=>[key,this.read(id,value,cache)]))];
     // Older/nonstandard records may store this object as one encrypted value.
     const value=this.read(id,node,cache);if(value&&typeof value==='object'&&!Array.isArray(value))delete value.pages;return [name,value];
    }));
    result={etag,notModified:false,book};
   }
   this.db.exec('COMMIT');return result;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 list(){return this.db.prepare('SELECT id,summary FROM books ORDER BY rowid').all().map(row=>{
  // The summary AAD uses the opaque database ID so listing needs no plaintext
  // index of user book IDs. The decoded summary carries the real ID.
  return this.decode(row.id,'listing',row.summary);
 });}
 save(book){
  book=snapshot(book);
  return this.transaction(()=>{const id=book.id;this.assertNotPurged(id);const old=this.has(id)?this.row(id):null,pending=new Map(),tree=this.split(id,book,[],old?.tree,pending);
   return this.commit(id,tree,pending,(old?.revision||0)+1);
  });
 }
 patch(id,patches,{before=()=>{}}={}){
  return this.transaction(()=>{
   const {tree,revision}=this.row(id),cache=new Map(),groups=new Map();before(tree);
   // Use applyChanges itself to validate paths and retain its conflict rules.
   for(const patch of patches){
    if(!Array.isArray(patch.path)||!patch.path.length||patch.path.length>80||patch.path.some(key=>typeof key!=='string'||['__proto__','constructor','prototype'].includes(key)))throw Error('数据更新路径无效。');
    const found=this.locate(tree,patch.path),name=keyOf(found.path);groups.set(name,found);
   }
   // A parent patch supersedes descendant scopes for materialization, but both
   // patches still validate against the same original snapshot before mutation.
   const scopes=[...groups.values()].filter(scope=>![...groups.values()].some(other=>other.path.length<scope.path.length&&other.path.every((part,i)=>part===scope.path[i])));
   const updates=[];
   for(const scope of scopes){
    const selected=patches.filter(p=>scope.path.every((part,i)=>part===p.path[i])),wrapper=scope.node?{value:this.read(id,scope.node,cache)}:{};
    applyChanges(wrapper,selected.map(p=>({...p,path:['value',...p.path.slice(scope.path.length)]})));
    updates.push({scope,value:wrapper.value,remove:!own(wrapper,'value')});
   }
   let next=tree;const pending=new Map();
   for(const {scope,value,remove}of updates)next=this.replace(next,scope.path,remove?null:this.split(id,value,scope.path,scope.node,pending),remove);
   const rootId=this.read(id,next.entries.find(([name])=>name==='id')?.[1]);
   if(rootId!==id||next.entries.find(([name])=>name==='chapters')?.[1]?.t!=='a')throw Error('教材数据无效。');
   return this.commit(id,next,pending,revision+1);
  });
 }
 learning(id){
  const {tree}=this.row(id),fields=new Map(tree.entries),cache=new Map(),result={id,chapters:[]};
  for(const key of ['assessments','knowledgeGraph'])if(fields.has(key))result[key]=this.read(id,fields.get(key),cache);
  result.chapters=(fields.get('chapters')?.items||[]).map(chapter=>{
   const parts=new Map(chapter.entries);return {title:this.read(id,parts.get('title'),cache),lessons:(parts.get('lessons')?.items||[]).map(lesson=>{
    const data={};for(const [name,node]of lesson.entries)if(['title','notes','annotations','exercises'].includes(name))data[name]=this.read(id,node,cache);return data;
   })};
  });return result;
 }
 researchMaterial(id,chapterIndex=null){
  const {tree}=this.row(id),fields=new Map(tree.entries),deletedAt=this.read(id,fields.get('deletedAt'));
  if(deletedAt)throw Object.assign(Error('资料已移入回收站。'),{code:'RESEARCH_SOURCE_UNAVAILABLE'});
  const chapters=fields.get('chapters')?.items||[],chosen=chapterIndex===null?chapters.map((_,index)=>index):[chapterIndex];
  if(chosen.some(index=>!Number.isInteger(index)||!chapters[index]))throw Object.assign(Error('原章节已变化。'),{code:'RESEARCH_SOURCE_UNAVAILABLE'});
  return {id,name:this.read(id,fields.get('name')),chapters:chosen.map(index=>{const parts=new Map(chapters[index].entries);return {index,title:this.read(id,parts.get('title')),skipped:this.read(id,parts.get('skipped')),units:this.read(id,parts.get('units'))||[]};})};
 }
 researchGet(id){const token=this.token('research:'+id),row=this.db.prepare('SELECT payload FROM research_projects WHERE id=?').get(token);if(!row)throw Object.assign(Error('研究主题不存在或已删除。'),{code:'RESEARCH_MISSING',status:404});return this.decode(token,'research-project',row.payload);}
 researchList(){return this.db.prepare('SELECT id,summary FROM research_projects ORDER BY rowid DESC').all().map(row=>this.decode(row.id,'research-summary',row.summary));}
 researchSave(project,{create=false}={}){
  return this.transaction(()=>{
   const token=this.token('research:'+project.id),row=this.db.prepare('SELECT revision FROM research_projects WHERE id=?').get(token);
   if(create&&row)throw Object.assign(Error('研究主题已存在。'),{status:409});if(!create&&!row)throw Object.assign(Error('研究主题不存在或已删除。'),{code:'RESEARCH_MISSING',status:404});
   const revision=(row?.revision||0)+1,value={...project,revision},summary={id:value.id,title:value.title,question:value.question,sources:value.sources,createdAt:value.createdAt,updatedAt:value.updatedAt,revision,noteCount:value.notes.length,messageCount:value.messages.length,lastRecord:value.notes.at(-1)?.text.slice(0,100)||value.messages.at(-1)?.question.slice(0,100)||''};
   this.db.prepare('INSERT INTO research_projects VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,summary=excluded.summary,revision=excluded.revision').run(token,this.encode(token,'research-project',value),this.encode(token,'research-summary',summary),revision);return value;
  });
 }
 researchDelete(id){return this.db.prepare('DELETE FROM research_projects WHERE id=?').run(this.token('research:'+id)).changes>0;}
 close(){this.db.close();}
}
