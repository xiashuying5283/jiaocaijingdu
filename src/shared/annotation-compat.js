// Legacy knowledge-point notes did not quote the prose. Keep them as standalone
// annotations, with stable IDs so a repeated migration cannot duplicate or
// resurrect an annotation the user has already edited or deleted.
function fingerprint(value){
 let first=2166136261,second=2716044179;
 for(let index=0;index<value.length;index++){
  const code=value.charCodeAt(index);
  first=Math.imul(first^code,16777619);second=Math.imul(second^code,2246822519);
 }
 return (first>>>0).toString(16).padStart(8,'0')+(second>>>0).toString(16).padStart(8,'0');
}

function legacyEntry(note){
 if(typeof note==='string')return {body:note};
 if(!note||typeof note!=='object'||Array.isArray(note))return null;
 if(typeof note.body==='string')return note;
 if(typeof note.text==='string')return {...note,body:note.text};
 return null;
}

export function migrateLegacyNotes(book){
 if(!book||!Array.isArray(book.chapters))return false;
 let changed=false;
 for(const chapter of book.chapters){
  if(!chapter||!Array.isArray(chapter.lessons))continue;
  for(const lesson of chapter.lessons){
   if(!lesson||!Object.hasOwn(lesson,'notes')||!Array.isArray(lesson.notes))continue;
   if(lesson.annotations!=null&&!Array.isArray(lesson.annotations))continue;
   const annotations=lesson.annotations||[],remaining=[],occurrences=new Map();
   for(const original of lesson.notes){
    const note=legacyEntry(original);if(!note){remaining.push(original);continue;}
    const language=typeof note.language==='string'&&note.language?note.language:book.explanationLanguage||'zh';
    const sourceId=typeof note.id==='string'&&note.id?note.id:typeof note.id==='number'&&Number.isFinite(note.id)?String(note.id):null;
    let id;
    if(sourceId)id=sourceId.startsWith('legacy-note:')?sourceId:'legacy-note:'+sourceId;
    else{
     const signature=fingerprint(JSON.stringify([note.body,note.createdAt??null,note.updatedAt??null,language]));
     const occurrence=occurrences.get(signature)||0;occurrences.set(signature,occurrence+1);
     id='legacy-note:anonymous-'+signature+'-'+occurrence;
    }
    const existing=annotations.find(annotation=>annotation&&(annotation.id===id||sourceId&&(
     annotation.legacyNoteId===sourceId||(String(annotation.id)===sourceId&&annotation.text===note.body)
    )));
    if(!existing){
     const annotation={...note,id,kind:'note',anchor:{quote:''},text:note.body,language,
      color:['yellow','green','blue'].includes(note.color)?note.color:'yellow',
      createdAt:note.createdAt??note.updatedAt??0,updatedAt:note.updatedAt??note.createdAt??0};
     delete annotation.body;if(sourceId)annotation.legacyNoteId=sourceId;
     annotations.push(annotation);lesson.annotations=annotations;
    }
    changed=true;
   }
   if(!remaining.length){delete lesson.notes;changed=true;}
   else if(remaining.length!==lesson.notes.length)lesson.notes=remaining;
  }
 }
 return changed;
}
