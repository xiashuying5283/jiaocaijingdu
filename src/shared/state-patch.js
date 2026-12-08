// JSON field updates allow background generation and page edits to coexist.
// Books are JSON records. Copy their structure without repeatedly scanning the
// immutable OCR/source strings; preserve JSON's handling of missing values.
export function snapshot(value){
 const ancestors=new Set();
 const copy=item=>{
  if(item===null||typeof item==='string'||typeof item==='boolean')return item;
  if(typeof item==='number')return Number.isFinite(item)?item===0?0:item:null;
  if(typeof item==='bigint')throw new TypeError('Cannot serialize BigInt');
  if(typeof item!=='object')return undefined;
  if(![Object.prototype,null].includes(Object.getPrototypeOf(item))&&!Array.isArray(item)||typeof item.toJSON==='function')return JSON.parse(JSON.stringify(item));
  if(ancestors.has(item))throw new TypeError('Circular JSON data');ancestors.add(item);
  try{
   if(Array.isArray(item))return Array.from({length:item.length},(_,i)=>copy(item[i])??null);
   const result={};for(const key of Object.keys(item)){const next=copy(item[key]);if(next!==undefined){if(key==='__proto__')Object.defineProperty(result,key,{value:next,writable:true,enumerable:true,configurable:true});else result[key]=next;}}return result;
  }finally{ancestors.delete(item);}
 };
 const result=copy(value);if(result===undefined)throw new TypeError('Invalid JSON root');return result;
}

// Restore only a damaged preference, never a book or a saved source document.
export function readStoredJson(storage,key,fallback,validate=value=>Array.isArray(fallback)?Array.isArray(value):value!==null&&typeof value===typeof fallback&&!Array.isArray(value)){
 try{const raw=storage.getItem(key);if(raw===null)return structuredClone(fallback);const value=JSON.parse(raw);if(validate(value))return value;}catch{}
 try{storage.setItem(key,JSON.stringify(fallback));}catch{}
 return structuredClone(fallback);
}

// Only rollback records are bounded. Study activity, conversations, annotations,
// current checkpoints and the steps of an active review are not backup history.
const backupFields=new Set(['outlineHistory','outlineDraftHistory','previousChapters','chaptersBeforeNormalization',
  'directoryParentHistory','chapterBoundaryHistory','readingUnitHistory','knowledgeDraftHistory',
  'knowledgeBackup','knowledgeHistory','history','draftHistory','explanationHistory','explanationDraftHistory']);
function stripNestedBackups(value){
  if(!value||typeof value!=='object')return 0;
  let removed=0;
  for(const key of Object.keys(value)){
    if(backupFields.has(key)){removed+=Array.isArray(value[key])?value[key].length:1;delete value[key];}
    else removed+=stripNestedBackups(value[key]);
  }
  return removed;
}
export function rememberBackup(owner,field,value){
  const backup=structuredClone(value);stripNestedBackups(backup);owner[field]=[backup];
}
export function rememberOutline(target,value){
  rememberBackup(target,'outlineHistory',value);
  delete target.previousChapters;delete target.chaptersBeforeNormalization;
}
export function retainLatestBackups(book){
  let removed=0;
  const trim=(owner,field)=>{
    const entries=owner?.[field];if(!Array.isArray(entries))return;
    removed+=Math.max(0,entries.length-1);entries.splice(0,Math.max(0,entries.length-1));
    for(const entry of entries)removed+=stripNestedBackups(entry);
  };
  const lesson=item=>{
    for(const field of ['explanationHistory','explanationDraftHistory'])for(const language of Object.keys(item[field]||{}))trim(item[field],language);
  };
  const state=item=>{
    if(!item||typeof item!=='object')return;
    for(const field of ['history','draftHistory','readingUnitHistory','knowledgeDraftHistory'])trim(item,field);
    if(!item.knowledgeBackup&&item.knowledgeHistory?.length)item.knowledgeBackup=item.knowledgeHistory.pop();
    if(item.knowledgeHistory){removed+=item.knowledgeHistory.length;delete item.knowledgeHistory;}
    if(item.knowledgeBackup)removed+=stripNestedBackups(item.knowledgeBackup);
    for(const child of item.lessons||[])lesson(child);
    if(item.workingChapter)state(item.workingChapter);
  };
  if(!book.outlineHistory?.length&&(book.chaptersBeforeNormalization||book.previousChapters)){
    book.outlineHistory=[{reason:'旧目录备份',chapters:book.chaptersBeforeNormalization||book.previousChapters}];
  }
  for(const field of ['previousChapters','chaptersBeforeNormalization'])if(book[field]){delete book[field];removed++;}
  for(const field of ['outlineHistory','outlineDraftHistory','directoryParentHistory','chapterBoundaryHistory'])trim(book,field);
  for(const chapter of book.chapters||[]){state(chapter);for(const unit of Object.values(chapter.unitStudyStates||{}))state(unit);}
  return removed;
}

// Quote anchors keep reader annotations attached across layout and text revisions.
export function textFingerprint(text){let hash=2166136261;for(let i=0;i<text.length;i++)hash=Math.imul(hash^text.charCodeAt(i),16777619);return (hash>>>0).toString(16)+':'+text.length;}
export function createTextAnchor(text,start,end){
 if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>text.length)throw Error('所选文字范围无效。');
 return {quote:text.slice(start,end),prefix:text.slice(Math.max(0,start-48),start),suffix:text.slice(end,end+48),start,end,signature:textFingerprint(text)};
}
export function resolveTextAnchor(text,anchor){
 if(!anchor?.quote||typeof anchor.quote!=='string')return null;
 if(anchor.signature===textFingerprint(text)&&text.slice(anchor.start,anchor.end)===anchor.quote)return {start:anchor.start,end:anchor.end};
 const matches=[];
 for(let index=text.indexOf(anchor.quote);index>=0;index=text.indexOf(anchor.quote,index+1)){
  let score=0;const before=text.slice(Math.max(0,index-(anchor.prefix?.length||0)),index),after=text.slice(index+anchor.quote.length,index+anchor.quote.length+(anchor.suffix?.length||0));
  for(let i=1;i<=Math.min(before.length,anchor.prefix?.length||0)&&before.at(-i)===anchor.prefix.at(-i);i++)score++;
  for(let i=0;i<Math.min(after.length,anchor.suffix?.length||0)&&after[i]===anchor.suffix[i];i++)score++;
  matches.push({start:index,end:index+anchor.quote.length,score});
 }
 if(matches.length===1)return {start:matches[0].start,end:matches[0].end};
 matches.sort((a,b)=>b.score-a.score);
 return matches[0]?.score>0&&matches[0].score>(matches[1]?.score||0)?{start:matches[0].start,end:matches[0].end}:null;
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const object=value=>value!==null&&typeof value==='object';
const owns=(value,key)=>Object.prototype.hasOwnProperty.call(value,key);
const identity=value=>object(value)?value.id??(value.title?JSON.stringify([value.title,value.sourceRanges||value.start||null]):null):null;
export function changes(before,after,path=[]){
  if(Object.is(before,after))return [];
  if(object(before)&&object(after)&&Array.isArray(before)===Array.isArray(after)){
    if(!Array.isArray(before)||before.length===after.length&&before.every((item,i)=>identity(item)===identity(after[i]))){
      return [...new Set([...Object.keys(before),...Object.keys(after)])].flatMap(key=>{
        if(!owns(after,key))return [{path:[...path,key],before:before[key],remove:true}];
        if(!owns(before,key))return [{path:[...path,key],missing:true,value:after[key]}];
        return changes(before[key],after[key],[...path,key]);
      });
    }
  }
  return [{path,before,value:after}];
}
export function applyChanges(target,patches,{conflicts='throw'}={}){
  const validated=[];
  for(const patch of patches){
    if(!Array.isArray(patch.path)||!patch.path.length||patch.path.length>80||patch.path.some(key=>typeof key!=='string'||['__proto__','constructor','prototype'].includes(key)))throw Error('数据更新路径无效。');
    let parent=target;
    for(const key of patch.path.slice(0,-1)){if(!object(parent)||!owns(parent,key)){parent=null;break;}parent=parent[key];}
    const key=patch.path.at(-1),exists=object(parent)&&owns(parent,key),current=exists?parent[key]:undefined;
    const same=patch.remove?!exists:exists&&equal(current,patch.value);
    if(same)continue;
    const valid=object(parent)&&(patch.missing?!exists:exists&&equal(current,patch.before));
    if(!valid){if(conflicts==='skip')continue;throw Object.assign(Error('该内容已被另一项任务更新，请刷新后重试。'),{code:'BOOK_UPDATE_CONFLICT',path:patch.path});}
    validated.push({parent,key,patch});
  }
  for(const {parent,key,patch}of validated){if(patch.remove)delete parent[key];else parent[key]=snapshot(patch.value);}
  return target;
}

// Retain matching lesson objects so active views and streaming jobs keep references.
export function reconcile(target,remote){
  if(!object(target)||!object(remote)||Array.isArray(target)!==Array.isArray(remote))return snapshot(remote);
  if(Array.isArray(remote)){
    const keyed=new Map(target.map(item=>[identity(item),item]).filter(([key])=>key!==null));
    const values=remote.map((value,i)=>{
      const key=identity(value),previous=key===null?target[i]:keyed.get(key);
      return object(previous)&&object(value)?reconcile(previous,value):snapshot(value);
    });target.splice(0,target.length,...values);return target;
  }
  for(const key of Object.keys(target))if(!owns(remote,key))delete target[key];
  for(const [key,value]of Object.entries(remote))target[key]=object(target[key])&&object(value)?reconcile(target[key],value):snapshot(value);
  return target;
}
