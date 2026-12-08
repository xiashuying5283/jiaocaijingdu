import {createResearchProject,changeResearchSources,createResearchMessage} from '../shared/research.js';
const validId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(id);
const limited=(value,max)=>typeof value==='string'?value.trim().slice(0,max):'';
const starts=new Map();
async function startOnce(id,action){const previous=starts.get(id)||Promise.resolve(),operation=previous.catch(()=>{}).then(action);starts.set(id,operation);try{return await operation;}finally{if(starts.get(id)===operation)starts.delete(id);}}
export async function handleResearchRequest(request,response,{library,tasks,json,bodyJson,taskSettings}){
 const url=new URL(request.url,'http://localhost'),parts=url.pathname.split('/').filter(Boolean);if(parts[0]!=='api'||parts[1]!=='research')return false;
 if(parts.length===2){
  if(request.method==='GET'){json(response,{projects:await library.listResearchProjects()});return true;}
  if(request.method==='POST'){json(response,await library.createResearchProject(createResearchProject(await bodyJson(request,10000))),201);return true;}
 }
 const id=parts[2];if(!validId(id))throw Error('研究主题编号无效。');
 if(parts.length===3){
  if(request.method==='GET'){json(response,await library.getResearchProject(id));return true;}
  if(request.method==='PATCH'){
   const input=await bodyJson(request,10000),project=await library.updateResearchProject(id,project=>{if(input.title!==undefined){const title=limited(input.title,120);if(!title)throw Error('请输入研究主题名称。');project.title=title;}if(input.question!==undefined)project.question=limited(input.question,4000);});json(response,project);return true;
  }
  if(request.method==='DELETE'){await tasks.forgetBook('research:'+id);await library.deleteResearchProject(id);json(response,{deleted:true});return true;}
 }
 if(parts.length===4&&parts[3]==='sources'&&request.method==='POST'){
  const input=await bodyJson(request,64000),project=await library.updateResearchProject(id,project=>changeResearchSources(project,input,library));json(response,project);return true;
 }
 if(parts.length===5&&parts[3]==='source'&&request.method==='GET'){
  const project=await library.getResearchProject(id),source=project.sources.find(source=>source.id===parts[4]);if(!source)throw Error('研究资料不存在。');json(response,await library.researchMaterial(source.bookId,source.chapterIndex));return true;
 }
 if(parts.length===4&&parts[3]==='notes'&&request.method==='POST'){
  const input=await bodyJson(request,100000);if(!validId(input.id))throw Error('笔记编号无效。');
  const project=await library.updateResearchProject(id,project=>{
   if(input.op==='remove'){project.notes=project.notes.filter(note=>note.id!==input.id);return;}
   const text=limited(input.text,50000);if(!text)throw Error('笔记不能为空。');const existing=project.notes.find(note=>note.id===input.id);if(existing)Object.assign(existing,{text,updatedAt:Date.now()});else project.notes.push({id:input.id,text,createdAt:Date.now(),updatedAt:Date.now()});
  });json(response,project);return true;
 }
 if(parts.length===4&&parts[3]==='ask'&&request.method==='POST'){
  const input=await bodyJson(request,64000);await startOnce(id,async()=>{
  const active=(await tasks.list()).find(job=>job.kind==='research'&&job.projectId===id&&['queued','running'].includes(job.status));if(active){json(response,{job:active,project:await library.getResearchProject(id)},202);return;}
  let message;const project=await library.updateResearchProject(id,async project=>{
   message=createResearchMessage(project,input);
   if(input.focus){const source=message.sources.find(source=>source.id===input.focus.sourceId);if(!source)throw Error('请先勾选要精读的资料。');const book=await library.getBookSummary(source.bookId),index=input.focus.chapterIndex,chapter=Number.isInteger(index)&&book.chapters[index];if(!chapter||book.deletedAt)throw Error('精读章节已变化，请重新选择。');source.chapterIndex=index;source.chapterTitle=chapter.title;}
   project.messages.push(message);
  });
  try{const job=await tasks.enqueue('research',{bookId:'research:'+id,projectId:id,messageId:message.id,settings:taskSettings(input),requiresSessionKey:!!input.key},{key:typeof input.key==='string'?input.key:''});json(response,{job,project},202);}
  catch(error){await library.updateResearchProject(id,project=>{const saved=project.messages.find(item=>item.id===message.id);if(saved){saved.status='error';saved.error=error.message;}}).catch(()=>{});throw error;}
  });return true;
 }
 json(response,{error:'研究接口不存在。'},404);return true;
}
