import {
  RULESET_VERSION,
  TEACHING_FLOW_VERSION,
  knowledgeSourceUnits,
  resolveSourceAnchors,recordLessonReading,parseStructuredResponse,withoutLessonSelfTests,
  numberedOutlineEvidence,
  isLanguageCurriculum,buildNumberedOutlinePrompt,buildCourseParentPrompt,validateCourseParents,
  validateNumberedOutline,
  SYSTEM_PROMPT,
  validateChapterStructure,
  chapterAssignmentProposals,completeChapterAssignments,
  excludedChapter,
  buildChapterTitlePrompt,
  buildChapterStructurePrompt,
  buildChapterAssignmentPrompt,
  buildMathFormattingPrompt,
  buildFollowupPrompt
} from '/shared/rules/textbook-rules.js';
import { marked } from '/marked.js';
import purifier from '/purify.js';
import renderMath from '/math.js';
import { MATH_DELIMITERS, protectMathSource, restoreMathSource, pdfPageNeedsOcr, readPdfTextEvidence,installContentSafety,
  PDF_TEXT_EVIDENCE_VERSION,nativePdfTextEvidence,packPdfTextEvidence,stableStreamingText,createLocalOcr,resolveOcrLanguage,ocrPageScale,
  BOOK_THUMBNAIL_VERSION,BOOK_FRONT_PAGE_LIMIT,bookFrontPage } from '/shared/math-content.js';
import katex from '/katex.mjs';
import {createTextAnchor,resolveTextAnchor,rememberBackup,rememberOutline,readStoredJson} from '/shared/state-patch.js';
import { renderExercises,exerciseReviewsPending } from '/exercises.js';
import { generateChapterKnowledge, restoreChapterKnowledge, repairChapterContinuations, nativePdfBookmarks, chaptersFromNativeGroups, upgradeNativeOutline, NATIVE_OUTLINE_VERSION, SECTION_DIRECTORY_VERSION, applyNativeSectionDirectory, learningDirectory, readingUnitForLesson, readingUnitState, generateReadingUnitKnowledge, restoreReadingUnitKnowledge, applyCourseParents, chapterReadingUnits, readingUnitLessons,prepareDirectoryRepairs,pageBookmarkDirectory,originalOutlineEvidence,rebuildOriginalOutline } from '/shared/knowledge.js';
import { generateExplanation, restoreExplanation,readLectureStream } from '/shared/explanations.js';
import {trainingRecords} from '/shared/assessment.js';
import {migrateLegacyNotes} from '/shared/annotation-compat.js';
import {unitLecturePlan} from '/shared/knowledge.js';
import {
  sourcePages, prepareTextbookFigures, renderTextbookFigures, readPdfPageImages,
  buildFigurePlacementPrompt, insertFigureReferences,
} from '/shared/figures.js';

const byId = id => document.getElementById(id);
const preference=(key,fallback,validate)=>readStoredJson(localStorage,key,fallback,validate);
installContentSafety(purifier);
function notify(message) {
  const container=byId('app-notifications'),notice=document.createElement('div');
  notice.className='app-notice';
  const text=document.createElement('span');text.textContent=message;
  const close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','关闭通知');
  close.onclick=()=>notice.remove();notice.append(text,close);container.append(notice);
  setTimeout(()=>notice.remove(),8000);
}

function showAppDialog({title,description='',fields=[],confirmLabel='保存',danger=false,onSubmit}) {
  if(shelfMenu)shelfMenu.hidden=true;
  const dialog=byId('action-dialog'),form=byId('action-form'),error=byId('action-error'),confirm=byId('action-confirm');
  byId('action-title').textContent=title;byId('action-description').textContent=description;
  error.hidden=true;confirm.textContent=confirmLabel;confirm.classList.toggle('danger',danger);
  byId('action-fields').replaceChildren();
  let picking=false;
  const controls=fields.map(field=>{
    const label=document.createElement('label');label.textContent=field.label;
    const control=document.createElement(field.options?'select':field.multiline?'textarea':'input');control.id='action-field-'+field.name;control.name=field.name;
    if(field.options)for(const value of field.options){const option=document.createElement('option');option.value=value;option.textContent=value;control.append(option);}
    else {if(field.multiline)control.rows=4;else control.type=field.type||'text';control.autocomplete='off';control.placeholder=field.placeholder||'';if(field.maxLength)control.maxLength=field.maxLength;}
    control.required=field.required!==false;control.value=field.value||'';label.htmlFor=control.id;
    if(field.pick){
      const row=document.createElement('div');row.className='dialog-folder-field';const browse=document.createElement('button');browse.type='button';browse.textContent='浏览…';
      browse.onclick=async()=>{if(picking)return;picking=true;browse.disabled=true;confirm.disabled=true;error.hidden=true;try{const value=await field.pick(control.value);if(value&&control.isConnected)control.value=value;}catch(cause){if(control.isConnected){error.textContent=cause.message;error.hidden=false;}}finally{picking=false;if(control.isConnected){browse.disabled=false;confirm.disabled=false;}}};
      row.append(control,browse);label.append(row);
    }else label.append(control);byId('action-fields').append(label);return control;
  });
  return new Promise(resolve=>{
    let saving=false;
    const cancel=()=>{if(!saving)dialog.close('cancel');};
    byId('action-close').onclick=byId('action-cancel').onclick=cancel;
    dialog.oncancel=event=>{if(saving)event.preventDefault();};
    dialog.onclose=()=>{dialog.onclose=null;resolve(dialog.returnValue==='saved'?Object.fromEntries(controls.map(control=>[control.name,control.value])):null);};
    form.onsubmit=async event=>{
      event.preventDefault();if(saving||picking)return;
      saving=true;error.hidden=true;confirm.textContent='正在保存…';
      for(const control of form.querySelectorAll('button,input,select'))control.disabled=true;
      try{await onSubmit?.(Object.fromEntries(controls.map(control=>[control.name,control.value.trim()])));dialog.close('saved');}
      catch(cause){error.textContent=cause.message||'保存失败，请重试。';error.hidden=false;}
      finally{saving=false;confirm.textContent=confirmLabel;for(const control of form.querySelectorAll('button,input,select'))control.disabled=false;}
    };
    for(const control of form.querySelectorAll('button,input,select'))control.disabled=false;
    dialog.returnValue='';dialog.showModal();(controls[0]||byId('action-cancel')).focus();
  });
}
let stopSectionTracking = () => {};

function trackLessonSections(article, navigation) {
  const headings = [...article.querySelectorAll('h2[id]')];
  const links = [...navigation.querySelectorAll('a')];
  if (!headings.length) return () => {};
  let frame = 0, disposed = false, active = null;

  const update = () => {
    frame = 0;
    if (disposed) return;
    if (!article.getClientRects().length) {
      active?.removeAttribute('aria-current'); active = null;
      return;
    }
    // The reader currently scrolls with the window. Also handle a contained
    // reading pane, without making sidebar scrolling move the document.
    let root = article.parentElement;
    while (root && root !== document.body && !/^(auto|scroll)$/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
    if (root === document.body) root = null;
    const bounds = root ? root.getBoundingClientRect() : {top:0,bottom:window.innerHeight};
    const inset = parseFloat(getComputedStyle(headings[0]).scrollMarginTop) || 24;
    const topbar = document.querySelector('.top').getBoundingClientRect();
    const readingLine = Math.max(bounds.top + inset, Math.min(bounds.bottom, topbar.bottom) + 16) + 1;
    let index = 0;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= readingLine) index = i;
      else break;
    }
    const scroller = root || document.scrollingElement;
    if (scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2) index = headings.length - 1;
    const current = links[index];
    if (!current || current === active) return;
    active?.removeAttribute('aria-current');
    current.setAttribute('aria-current', 'location'); active = current;

    const margin = navigation.closest('.reading-margin');
    if (margin && margin.scrollHeight > margin.clientHeight) {
      const panel = margin.getBoundingClientRect(), rect = current.getBoundingClientRect();
      if (rect.top < panel.top + 8) margin.scrollTop -= panel.top + 8 - rect.top;
      else if (rect.bottom > panel.bottom - 8) margin.scrollTop += rect.bottom - panel.bottom + 8;
    }
  };
  const schedule = () => {
    if (!disposed && !frame) frame = requestAnimationFrame(update);
  };
  document.addEventListener('scroll', schedule, {capture:true,passive:true});
  window.addEventListener('resize', schedule, {passive:true});
  const resize = new ResizeObserver(schedule);
  resize.observe(article);
  document.fonts.addEventListener('loadingdone', schedule);
  document.fonts.ready.then(schedule);
  schedule();
  return () => {
    disposed = true; cancelAnimationFrame(frame); resize.disconnect();
    document.removeEventListener('scroll', schedule, true);
    window.removeEventListener('resize', schedule);
    document.fonts.removeEventListener('loadingdone', schedule);
  };
}
const initialBackgroundRequest=fetch('/api/tasks',{cache:'no-store'}).then(response=>response.ok?response.json():null).catch(()=>null);
const initialProfilesRequest=fetch('/api/ai/profiles',{cache:'no-store'}).then(response=>response.ok?response.json():null).catch(()=>null);
const initialStorageRequest=fetch('/api/storage',{cache:'no-store'}).then(response=>response.ok?response.json():null).catch(()=>null);
let storageState=null,storageUiLocked=false,storagePolling=null;
const storageBytes=value=>value>=1024**3?(value/1024**3).toFixed(1)+' GB':(value/1024**2).toFixed(1)+' MB';
function drawStorageState(boot=false){
  const state=storageState,progress=state?.progress,busy=!!state?.busy;
  if(state?.directory)byId('storage-path').textContent=state.directory;
  const blocked=boot||storageUiLocked||!boot&&aiConfigurationLocked();
  byId('change-storage-location').disabled=!state?.canChange||blocked||!!state?.previousDirectory;
  byId('change-storage-location').title=!state?'重启后台并刷新页面后可用':!state.canChange?'当前目录由 TEXTBOOK_DATA_DIR 启动参数指定':state.previousDirectory?'请先清理上次迁移保留的旧目录':blocked?'请等待正在进行的任务完成':'';
  byId('storage-location-help').textContent=state&&!state.canChange?'当前启动方式固定了书库位置；移除 TEXTBOOK_DATA_DIR 启动参数后可更改。':'更改位置会迁移数据库、原 PDF、AI 配置和任务记录；生成任务进行时暂不可用。';
  byId('storage-previous').hidden=!state?.previousDirectory;byId('storage-previous-path').textContent=state?.previousDirectory||'';byId('cleanup-storage-location').disabled=blocked;
  byId('storage-transfer').hidden=!busy;
  const labels={preparing:'正在准备迁移',copying:'正在复制书库',verifying:'正在校验文件',switching:'正在切换书库位置',complete:'迁移完成',cleanup:'正在校验并清理旧目录'};
  byId('storage-transfer-title').textContent=progress?labels[progress.phase]||'正在迁移书库':'正在处理书库目录';
  const bar=byId('storage-transfer-progress');if(progress?.total){bar.value=['switching','complete'].includes(progress.phase)?1:progress.phase==='cleanup'?(progress.completed||0)/progress.total:(progress.phase==='verifying'?1+(progress.completed||0)/progress.total:(progress.completed||0)/progress.total)/2;}else bar.removeAttribute('value');
  byId('storage-transfer-detail').textContent=progress?.total?storageBytes(progress.completed||0)+' / '+storageBytes(progress.total)+(progress.destination?' · '+progress.destination:''):'正在检查文件和目录，请稍候…';
  byId('storage-move-status').textContent=state?.error||(!busy&&progress?.detail)||'';
}
async function pollStorageChange({boot=false}={}){
  while(storageState?.busy){
    if(boot){document.body.dataset.view='preferences';byId('preferences').hidden=false;for(const section of document.querySelectorAll('[data-settings]'))section.hidden=section.dataset.settings!=='storage';}
    drawStorageState(boot);await new Promise(resolve=>setTimeout(resolve,500));
    const response=await fetch('/api/storage',{cache:'no-store'});if(!response.ok)throw Error('无法读取迁移进度，请重新启动软件后检查书库位置。');storageState=await response.json();
  }
  drawStorageState(boot);return storageState;
}
// Hosted libraries belong to the signed-in account. Never open or migrate a
// legacy browser library into an account on a shared computer.
const database = window.TEXTBOOK_HOSTED ? null : await new Promise((resolve, reject) => {
  const request = indexedDB.open('textbook-reader', 2);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains('books')) request.result.createObjectStore('books', { keyPath: 'id' });
    if (!request.result.objectStoreNames.contains('sources')) request.result.createObjectStore('sources');
  };
  request.onblocked = () => notify('请关闭其他教材精读标签页，再刷新，以启用原 PDF 保存。');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

function storage(mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('books', mode);
    const request = operation(transaction.objectStore('books'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

const initialBackground=await initialBackgroundRequest;
const backgroundModule=initialBackground?.version===1?await import('/background-client.js'):null;
const bookSync=backgroundModule?new backgroundModule.BookSync({reader:window.TEXTBOOK_HOSTED===true}):null;
let readerPdfCache=backgroundModule?.PdfDocumentCache?new backgroundModule.PdfDocumentCache():null,previewRenderTask;
const sourcePreviewImages=new Map();
let taskClient;
const initiallyActiveBooks=new Set((initialBackground?.tasks||[]).filter(task=>['queued','running'].includes(task.status)).map(task=>task.bookId));
let diskWrites=Promise.resolve();
let libraryDirectory="";
function saveToDisk(item) {
  const operation=diskWrites.then(async()=>{
    if(bookSync)return bookSync.save(item);
    const response = await fetch('/api/library', {method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)});
    if (!response.ok) {const result=await response.json();throw Object.assign(new Error(result.error || '教材写入磁盘失败。'),{code:result.code});}
  });
  diskWrites=operation.catch(()=>{});
  return operation;
}
async function sourceStorage(id, file) {
  if(file){readerPdfCache?.clear();for(const key of sourcePreviewImages.keys())if(key.startsWith(id+':'))sourcePreviewImages.delete(key);}
  const response = await fetch('/api/source/' + encodeURIComponent(id), file ? {method:'PUT',body:file} : {});
  if (!file && response.status === 404) return null;
  if (!response.ok) throw new Error('原 PDF 读写失败，请检查磁盘空间。');
  return file ? null : response.blob();
}
async function readerPdfDocument(id,file){
  if(!readerPdfCache){const {PdfDocumentCache}=await import('/background-client.js');readerPdfCache=new PdfDocumentCache();}
  return readerPdfCache.get(id||file,async({signal,onCleanup})=>{
    if(!file){const response=await fetch('/api/source/'+encodeURIComponent(id),{signal});if(response.status===404)return null;if(!response.ok)throw Error('原 PDF 读取失败。');file=await response.blob();}
    signal.throwIfAborted();const pdfjs=await import('/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
    const data=await file.arrayBuffer();signal.throwIfAborted();const loading=pdfjs.getDocument({data,cMapUrl:'/cmaps/',cMapPacked:true,standardFontDataUrl:'/standard_fonts/'});onCleanup(()=>loading.destroy());return loading.promise;
  });
}
async function loadDiskLibrary() {
  storageState=await initialStorageRequest;if(storageState?.busy)await pollStorageChange({boot:true});
  const library=backgroundModule?.loadBookLibrary
    ?await backgroundModule.loadBookLibrary({...(initialBackground?.capabilities?.libraryStorage===2&&{url:new URL('/api/library?view=summary',location.href).href}),register:(item,baseline,projection)=>bookSync?.register(item,baseline,projection)})
    :await fetch('/api/library',{cache:'no-store'}).then(response=>{if(!response.ok)throw Error('无法读取本地加密书库。');return response.json();});
  if(!backgroundModule?.loadBookLibrary)for(const item of library.books)bookSync?.register(item);
  libraryDirectory=library.directory||"";
  if(!database)return library.books;
  const legacy = await storage('readonly', store => store.getAll());
  for (const item of legacy) {
    if (!library.books.some(book => book.id === item.id)) {
      try{await saveToDisk(item);}catch(error){
        if(error.code!=='BOOK_PURGED')throw error;
        await storage('readwrite',store=>store.delete(item.id));
        if(database.objectStoreNames.contains('sources'))await new Promise((resolve,reject)=>{const transaction=database.transaction('sources','readwrite');transaction.objectStore('sources').delete(item.id);transaction.oncomplete=resolve;transaction.onabort=()=>reject(transaction.error);});
        continue;
      }
      library.books.push(item);
    }
    if (database.objectStoreNames.contains('sources')) {
      const source = await new Promise((resolve,reject) => {
        const transaction = database.transaction('sources','readonly');
        const request = transaction.objectStore('sources').get(item.id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (source) {
        if (!await sourceStorage(item.id)) await sourceStorage(item.id, source);
        await new Promise((resolve,reject) => {
          const transaction = database.transaction('sources','readwrite');
          transaction.objectStore('sources').delete(item.id);
          transaction.oncomplete = resolve;
          transaction.onabort = () => reject(transaction.error);
        });
      }
    }
    await storage('readwrite', store => store.delete(item.id));
  }
  database.close();
  return library.books;
}
async function showSourcePage(pageNumber) {
  const target = book;
  const pdf = await readerPdfDocument(target.id);
  if (!pdf) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.pdf';
    input.onchange = () => run(async () => {
      const selected = input.files[0];
      if (!selected) return;
      if(bookSync&&!bookSync.isFull(target))await bookSync.load(target,{full:true});
      await sourceStorage(target.id, selected);
      delete target.pdfTextCache;
      await save(target);
      previewIdentity = '';
      await renderSourcePage(selected, pageNumber,{bookId:target.id});
      render();
    });
    input.click();
    return;
  }
  await renderSourcePage(null, pageNumber,{bookId:target.id});
}

async function renderSourcePage(file, pageNumber,{bookId}={}) {
  status('正在读取教材原页 · PDF 第 ' + pageNumber + ' 页');
  previewRenderTask?.cancel();
  let dialog;
  try {
    const pdf = await readerPdfDocument(bookId,file);if(!pdf)throw Error('原文件暂不可用。');
    if (pageNumber < 1 || pageNumber > pdf.numPages) throw new Error('关联的 PDF 不包含这个页码，请检查文件。');
    const first = await pdf.getPage(pageNumber);
    const firstViewport = first.getViewport({scale:1});
    dialog = document.createElement('dialog');
    dialog.className = 'source-dialog continuous-pdf';
    const header = document.createElement('header');
    const label = document.createElement('span');
    label.textContent = '教材原文 · ' + pdf.numPages + ' 页';
    const close = document.createElement('button');
    close.textContent = '关闭原文';
    close.onclick = () => dialog.close();
    header.append(label,close);
    const scroller = document.createElement('div');
    scroller.className = 'source-pages';
    scroller.setAttribute('aria-label','原 PDF，支持上下滚动与拖动');
    const slots = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const slot = document.createElement('figure');
      slot.dataset.page = number;
      slot.style.aspectRatio = firstViewport.width + '/' + firstViewport.height;
      const caption = document.createElement('figcaption');
      caption.textContent = 'PDF 第 ' + number + ' 页';
      slot.append(caption);
      scroller.append(slot);
      slots.push(slot);
    }
    dialog.append(header,scroller);
    document.body.append(dialog);
    let closed = false;
    const nearby=new Set(),rendered=new Set(),tasks=new Map();let wanted=new Set(),frame=0;
    const pump=()=>{
      if(closed)return;
      for(const slot of wanted){if(tasks.size>=2)break;if(tasks.has(slot)||slot.querySelector('img')||slot.dataset.failed)continue;
        const record={cancelled:false,task:null};tasks.set(slot,record);slot.dataset.loading='true';
        void(async()=>{let page,canvas;try{
          page=await pdf.getPage(Number(slot.dataset.page));if(closed||record.cancelled||!wanted.has(slot))return;
          const viewport=page.getViewport({scale:1.5});canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          record.task=page.render({canvasContext:canvas.getContext('2d'),viewport,background:'#ffffff'});await record.task.promise;
          if(closed||record.cancelled||!wanted.has(slot))return;
          slot.style.aspectRatio=viewport.width+'/'+viewport.height;const image=document.createElement('img');image.src=canvas.toDataURL('image/jpeg',.9);image.alt='教材原文 PDF 第 '+slot.dataset.page+' 页';image.draggable=false;slot.prepend(image);rendered.add(slot);
        }catch(error){if(!closed&&!record.cancelled&&error.name!=='RenderingCancelledException'){slot.dataset.failed='true';slot.querySelector('figcaption').textContent='PDF 第 '+slot.dataset.page+' 页 · 加载失败，请重新打开';}}
        finally{if(canvas)canvas.width=canvas.height=0;page?.cleanup();tasks.delete(slot);delete slot.dataset.loading;pump();}})();
      }
    };
    const schedule=()=>{if(closed||frame)return;frame=requestAnimationFrame(()=>{frame=0;const center=(scroller.getBoundingClientRect().top+scroller.getBoundingClientRect().bottom)/2;
      wanted=new Set([...nearby].sort((a,b)=>Math.abs((a.getBoundingClientRect().top+a.getBoundingClientRect().bottom)/2-center)-Math.abs((b.getBoundingClientRect().top+b.getBoundingClientRect().bottom)/2-center)).slice(0,6));
      for(const slot of rendered)if(!wanted.has(slot)){slot.querySelector('img')?.remove();rendered.delete(slot);}
      for(const [slot,record]of tasks)if(!wanted.has(slot)){record.cancelled=true;record.task?.cancel();}
      pump();});};
    const observer=new IntersectionObserver(entries=>{for(const entry of entries){if(entry.isIntersecting)nearby.add(entry.target);else{nearby.delete(entry.target);delete entry.target.dataset.failed;}}schedule();},{root:scroller,rootMargin:'700px 0px'});
    scroller.addEventListener('scroll',schedule,{passive:true});
    dialog.onclose = () => {
      closed = true;
      observer.disconnect();
      cancelAnimationFrame(frame);scroller.removeEventListener('scroll',schedule);for(const record of tasks.values()){record.cancelled=true;record.task?.cancel();}
      dialog.remove();
    };
    let drag;
    scroller.onpointerdown = event => {
      if (event.pointerType !== 'mouse' || event.button !== 0 || event.target === scroller) return;
      drag = {y:event.clientY,scroll:scroller.scrollTop};
      scroller.setPointerCapture(event.pointerId);
      scroller.classList.add('dragging');
      event.preventDefault();
    };
    scroller.onpointermove = event => {
      if (drag) scroller.scrollTop = drag.scroll + drag.y - event.clientY;
    };
    const endDrag = () => { drag = null; scroller.classList.remove('dragging'); };
    scroller.onpointerup = endDrag;
    scroller.onpointercancel = endDrag;
    dialog.showModal();
    scroller.scrollTop = slots[pageNumber-1].offsetTop - scroller.offsetTop;
    for (const slot of slots) observer.observe(slot);
  } catch (error) {
    dialog?.remove();
    throw error;
  }
}

const books = await loadDiskLibrary();
const normalizedBooks=new WeakSet();
function normalizeBookRuntime(item){
  if(normalizedBooks.has(item)||bookSync&&!bookSync.isReadable(item))return;
  normalizedBooks.add(item);
  if(item.importProgress?.status==='running'&&!initiallyActiveBooks.has(item.id))item.importProgress.status='paused';
  for (const chapter of item.chapters) {
    if(!initiallyActiveBooks.has(item.id))delete chapter.processing;
    for(const state of Object.values(chapter.unitStudyStates||{}))if(!initiallyActiveBooks.has(item.id)){delete state.processing;if(state.knowledgeProgress?.status==='running')state.knowledgeProgress.status='paused';}
    const legacy=chapter.learningProgress;
    if(legacy?.key){
      const lesson=chapter.lessons.find(lesson=>studyKey(lesson,legacy.language||'zh')===legacy.key);
      if(lesson){lesson.explanationProgresses||={};lesson.explanationProgresses[legacy.language||'zh']||={...legacy,version:TEACHING_FLOW_VERSION,stage:Math.max(0,legacy.stage-1)};}
    }else if(legacy){
      chapter.knowledgeProgress||={...legacy,version:TEACHING_FLOW_VERSION,stage:0,status:legacy.status==='waiting'?'complete':legacy.status};
    }
    delete chapter.learningProgress;
    if(chapter.knowledgeProgress?.status==='running'&&!initiallyActiveBooks.has(item.id))chapter.knowledgeProgress.status='paused';
    for(const lesson of chapter.lessons)for(const flow of Object.values(lesson.explanationProgresses||{}))if(flow.status==='running'&&!initiallyActiveBooks.has(item.id))flow.status='paused';
    if (/^开篇(?:[（(]\d+[）)])?$/.test(chapter.title)) {
      chapter.infer = true;
      chapter.needsTitle = true;
    }
  }
}
for(const item of books)normalizeBookRuntime(item);
function settleBackgroundProgress(item){if(backgroundModule?.settleTerminalLectureProgress)bookSync.ephemeral(item,draft=>backgroundModule.settleTerminalLectureProgress(draft,taskClient?[...taskClient.jobs.values()]:initialBackground?.tasks||[]));}
async function loadFullBook(item){await bookSync?.load(item);normalizeBookRuntime(item);settleBackgroundProgress(item);if(migrateLegacyNotes(item))await save(item);return item;}
const emptyBook = { id: 'demo', name: '', chapters: [] };
let book = books.find(item => !item.deletedAt && item.id === localStorage.getItem('selected-book')) || emptyBook;
const resumePosition=preference('workspace-preferences',{}).resume!==false?book.readingPosition:null;
let chapterIndex = Math.min(Math.max(0,resumePosition?.chapter||0),Math.max(0,book.chapters.length-1));
let lessonIndex = resumePosition?.lesson??-1;
let selectedReadingUnitId=resumePosition?.readingUnitId||null;
const directoryExpansion=new Map();
const directorySearchExpansion=new Map();
let directoryEntries=[];
let revealDirectorySelection=true;
let busy = false;
const figureJobs = new WeakMap();
const explanationJobs = new WeakMap();
const followupJobs = new WeakMap();
const lectureBatchStarts=new Set();
let key = '';
let aiConfig = preference('ai-config',{endpoint:'https://api.deepseek.com/chat/completions',model:'deepseek-flash'});
let aiProfileState=null;
let activeAIRequests=0;
let aiSettingsPending=false;
try{
  const profiles=await initialProfilesRequest;
  if(profiles){aiProfileState=profiles;const selected=aiProfileState.profiles.find(item=>item.id===aiProfileState.activeId);if(selected)aiConfig=profileConfig(selected);}
}catch{}
function profileConfig(profile){return {profileId:profile.id,provider:profile.provider,protocol:profile.protocol,endpoint:profile.endpoint,model:profile.model,reviewModel:profile.reviewModel||'',reasoningEffort:profile.reasoningEffort||'high'};}
function createStudyAsk(){const connection={...aiConfig,key:aiConfig.profileId?'':key};return (prompt,json,options={})=>ask(prompt,json,{...options,connection});}
let message = '';
let view = 'shelf';
let readerNeedsRender = true;
let outlining = false;
let stopOutline = false;
let showDeleted = false;
let studyMode = 'lesson';
let pendingImport = null;
let structureTask = null;
const outlineRebuildStarts=new Set();
let chapterTask = null;
let selectionSerial = 0;
const IMPORT_STEPS=['识别内容','确认目录与范围','拆分章节'];
const KNOWLEDGE_STEPS=['梳理知识点'];
const EXPLANATION_STEPS=['准备材料','详细讲解','后台核查'];
function currentReviewJob(lesson,language=book.explanationLanguage||'zh'){
  if(!lesson||!taskClient)return null;const review=lesson.explanationReviews?.[language],draft=lesson.explanationDrafts?.[language],publication=review?.publicationId||draft?.publicationId,taskId=review?.reviewTaskId||draft?.reviewTaskId;
  return [...taskClient.jobs.values()].filter(job=>job.kind==='review'&&job.bookId===book.id&&job.chapterIndex===chapterIndex&&job.lessonIndex===lessonIndex&&job.language===language&&(publication?job.publicationId===publication:taskId?job.id===taskId:false)).at(-1)||null;
}

function flowState(stage=0,status='running') {
  return {version:TEACHING_FLOW_VERSION,stage,status,startedAt:Date.now(),phaseStartedAt:Date.now(),detail:''};
}
function advanceFlow(flow,stage,values={}) {
  if(flow.stage!==stage||values.status==='running'&&flow.status!=='running'){flow.stage=stage;flow.phaseStartedAt=Date.now();flow.fraction=null;flow.detail='';}
  Object.assign(flow,values);
  if(flow.status==='complete')flow.completedAt=Date.now();
  else delete flow.completedAt;
  paintWorkflows();
}
function reportStructure(target,detail) {
  if(target.importProgress)advanceFlow(target.importProgress,target.importProgress.stage,{detail});
}
function studyKey(lesson,language) {
  return JSON.stringify([lesson?.title,lesson?.sourceRanges,lesson?.start,lesson?.end,language]);
}
function activateLessonFlow(target,chapter,lesson,language=target.explanationLanguage||'zh') {
  const key=studyKey(lesson,language);
  lesson.explanationProgresses||={};
  if(lesson.explanationProgresses[language]?.key===key)return lesson.explanationProgresses[language];
  const draft=lesson.explanationDrafts?.[language];
  const text=lesson.texts?.[language]||(language==='zh'?lesson.text:'');
  const stage=text||draft?.publishedAt?2:draft?.partialDraft?1:0;
  const flow={...flowState(stage,text&&!draft?'complete':draft?'paused':'waiting'),key,lessonTitle:lesson.title,language};
  if(draft?.state==='error'||draft?.state==='needs_review')flow.status='error';
  lesson.explanationProgresses[language]=flow;
  return flow;
}
function updateLessonFlow(target,chapter,lesson,language,stage,values={}) {
  const flow=lesson.explanationProgresses?.[language];
  if(flow?.key!==studyKey(lesson,language))return;
  advanceFlow(flow,stage,values);
}
function paintProgress(element,title,steps,flow,{retry,stop}={}) {
  element.dataset.state=flow?.status||'';
  const visible=flow&&['running','error','paused'].includes(flow.status);
  element.hidden=!visible;
  if(!visible){element.replaceChildren();delete element.dataset.signature;return;}
  const finished=flow.status==='complete',active=flow.status==='running';
  const fraction=Number.isFinite(flow.fraction)?Math.max(0,Math.min(1,flow.fraction)):0;
  const stage=Math.max(0,Math.min(steps.length-1,Number(flow.stage)||0));
  const done=finished?steps.length:stage;
  const signature=JSON.stringify([title,steps,flow.stage,flow.status,flow.detail,flow.fraction,flow.key,busy,!!stop]);
  if(element.dataset.signature===signature)return;
  element.dataset.signature=signature;element.dataset.state=flow.status;element.replaceChildren();
  const heading=document.createElement('div');heading.className='workflow-heading';
  const label=document.createElement('strong');label.textContent=title;
  const statusText=document.createElement('span');statusText.className='workflow-state';
  statusText.textContent=finished?'已完成':flow.status==='error'?'进度已保存，待继续':flow.status==='paused'?'已暂停':flow.status==='waiting'?'等待选择知识点':steps[stage]+'中';
  heading.append(label,statusText);
  const track=document.createElement('div');track.className='workflow-track';
  const progress=document.createElement('progress');progress.max=steps.length;progress.value=finished?steps.length:done+fraction;
  progress.setAttribute('aria-label',title);progress.setAttribute('aria-valuetext','已完成 '+done+' / '+steps.length+' 步，'+statusText.textContent);
  track.append(progress);
  if(active&&!Number.isFinite(flow.fraction)){
    const pulse=document.createElement('span');pulse.className='workflow-pulse';pulse.style.left=100*done/steps.length+'%';pulse.style.width=100/steps.length+'%';track.append(pulse);
  }
  const stages=document.createElement('ol');stages.className='workflow-steps';
  for(const [index,name]of steps.entries()){
    const item=document.createElement('li');item.dataset.state=finished||index<stage?'done':index===stage?'current':'pending';
    const dot=document.createElement('span');dot.className='workflow-dot';dot.textContent=finished||index<stage?'✓':String(index+1);item.append(dot,document.createTextNode(name));stages.append(item);
  }
  const footer=document.createElement('div');footer.className='workflow-footer';
  const detail=document.createElement('span');detail.className='workflow-detail';detail.textContent=flow.detail|| (finished?'已完成 '+steps.length+' / '+steps.length+' 步':'已完成 '+done+' / '+steps.length+' 步');
  const time=document.createElement('span');time.className='workflow-time';
  if(active)time.dataset.started=flow.phaseStartedAt;
  footer.append(detail,time);
  if(retry&&['error','paused'].includes(flow.status))footer.append(button('继续',retry));
  if(stop&&active)footer.append(button('暂停',stop));
  if(active)element.append(heading,track,stages,footer);
  else element.append(heading,footer);
}
function paintWorkflows() {
  paintAIAvailability();
  const importBox=byId('import-workflow');
  const target=pendingImport?.target;
  if(target){
    const importJob=taskClient?.matching('import',{bookId:target.id})||taskClient?.matching('outline',{bookId:target.id});
    const progress=backgroundModule?.taskWorkflowProgress(importJob,target.importProgress)||target.importProgress;
    paintProgress(importBox,'书籍导入 · '+target.name,IMPORT_STEPS,progress,{retry:()=>void continueImport(target).catch(error=>status(error.message))});
  }else{importBox.hidden=true;importBox.replaceChildren();delete importBox.dataset.signature;}
  const chapter=book.chapters[chapterIndex];
  const lesson=chapter?.lessons[lessonIndex],language=book.explanationLanguage||'zh';
  const lectureJob=lesson&&explanationJobs.get(lesson)?.get(language);
  const reviewJob=currentReviewJob(lesson,language);
  const unit=currentReadingUnit(),unitState=readingUnitState(chapter,unit);
  const knowledgeJob=taskClient?.matching('knowledge',{bookId:book.id,chapterIndex,unitId:unit?.id});
  const knowledgeProgress=backgroundModule?.taskWorkflowProgress(knowledgeJob,unitState?.knowledgeProgress)||unitState?.knowledgeProgress;
  paintProgress(byId('knowledge-workflow'),'生成知识点'+(unit?' · '+unit.title:''),KNOWLEDGE_STEPS,knowledgeProgress,{
    retry:()=>void startChapterStudy(book,chapter,{resume:true}).catch(error=>status(error.message)),
    stop:knowledgeJob?()=>void taskClient.cancel(knowledgeJob.id).catch(error=>status(error.message)):chapterTask&&chapterTask.chapter===chapter&&chapterTask.unitId===unit?.id?()=>{chapterTask.cancelled=true;chapterTask.abort.abort();}:undefined,
  });
  if(!lesson){
    const jobs=[...(taskClient?.jobs.values()||[])].filter(job=>job.kind==='explanation'&&job.bookId===book.id&&job.chapterIndex===chapterIndex&&job.unitId===unit?.id&&job.language===language&&job.batchId);
    const batchId=jobs.toReversed().find(job=>['queued','running'].includes(job.status))?.batchId,batch=jobs.filter(job=>job.batchId===batchId);
    const running=batch.filter(job=>job.status==='running').length,queued=batch.filter(job=>job.status==='queued').length,done=batch.filter(job=>job.status==='complete').length,failed=batch.filter(job=>['error','waiting'].includes(job.status)).length;
    const flow=batchId?{status:'running',stage:0,startedAt:batch[0].createdAt,phaseStartedAt:batch[0].createdAt,fraction:(batch.length-running-queued)/batch.length,detail:'已完成 '+done+' / '+batch.length+' 篇 · 生成中 '+running+' 篇 · 排队 '+queued+' 篇'+(failed?' · '+failed+' 篇未完成，可稍后继续':'')}:null;
    paintProgress(byId('explanation-workflow'),'批量生成讲解'+(unit?' · '+unit.title:''),['批量讲解'],flow,{stop:()=>void Promise.all(batch.filter(job=>['queued','running'].includes(job.status)).map(job=>taskClient.cancel(job.id))).catch(error=>status(error.message))});
  }else if(reviewJob&&lessonText(lesson)&&!lectureJob){
    const active=['queued','running'].includes(reviewJob.status),flow={...(reviewJob.progress||{}),stage:0,status:active?'running':reviewJob.status==='complete'?'complete':reviewJob.status==='cancelled'?'paused':'error',detail:reviewJob.detail||'正文已可阅读，正在后台核查',phaseStartedAt:reviewJob.startedAt||reviewJob.createdAt,startedAt:reviewJob.createdAt};
    paintProgress(byId('explanation-workflow'),'后台核查 · '+lesson.title,['后台核查'],flow,{retry:()=>void taskClient.retry(reviewJob.id,key).catch(error=>status(error.message)),stop:active?()=>void taskClient.cancel(reviewJob.id).catch(error=>status(error.message)):undefined});
  }else paintProgress(byId('explanation-workflow'),'生成详解 · '+lesson.title,EXPLANATION_STEPS,lesson.explanationProgresses?.[language],{
    retry:lesson?()=>void beginLessonExplanation(book,chapter,lesson,language).catch(error=>status(error.message)):undefined,
    stop:lectureJob?()=>{
        if(lectureJob.backgroundTaskId){void taskClient.cancel(lectureJob.backgroundTaskId).catch(error=>status(error.message));return;}
        explanationJobs.get(lesson).delete(language);lectureJob.abort.abort();
        if(lesson.explanationDrafts?.[language])lesson.explanationDrafts[language].state='paused';
        const flow=lesson.explanationProgresses[language];
        advanceFlow(flow,flow.stage,{status:'paused',detail:'当前进度已保存，点击继续可接着生成'});
        void save(book);
    }:undefined,
  });
  paintBatchLectureControl();
}
function finishImport(target) {
  if(taskClient?.matching('import',{bookId:target.id})||taskClient?.matching('outline',{bookId:target.id}))return;
  if(target.importProgress?.status!=='complete'||pendingImport?.target!==target)return;
  const researchProjectId=target.researchImport?.projectId;
  if(researchProjectId){delete target.researchImport;void save(target).catch(error=>notify(error.message));}
  pendingImport=null;
  if(view==='importing'){
    if(researchProjectId){showView('research',{researchProjectId});return;}
    if(book!==target){book=target;chapterIndex=0;lessonIndex=-1;}
    localStorage.setItem('selected-book',target.id);
    byId('outline').replaceChildren();readerNeedsRender=true;showView('reader');
  }else paintWorkflows();
}
setInterval(()=>{
  paintAIAvailability();
  for(const element of document.querySelectorAll('.workflow-time[data-started]'))element.textContent='本步已用 '+Math.floor((Date.now()-Number(element.dataset.started))/1000)+' 秒';
},1000);


const readingFontFamilies=Object.freeze({
  sans:'"Noto Sans SC Variable", "Noto Sans JP Variable", sans-serif',
  serif:'"Noto Serif SC Variable", "Noto Sans JP Variable", serif',
  kaiti:'KaiTi, STKaiti, "Kaiti SC", "Noto Serif SC Variable", "Noto Sans JP Variable", serif',
  fangsong:'FangSong, STFangsong, FangSong_GB2312, "Noto Serif SC Variable", "Noto Sans JP Variable", serif',
  lishu:'LiSu, STLiti, "Libian SC", "隶书", "Noto Serif SC Variable", "Noto Sans JP Variable", serif',
});
const workspacePrefs = { theme:'light', palette:'moss', paper:'theme', startup:'last', size:'18', resume:true, analyze:true,
  goal:7, reminder:false, time:'20:00', font:'sans', spacing:'1.95', ocrLanguage:'chi_sim+eng', ...(()=>{try{const saved=preference('workspace-preferences',{});return saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:{};}catch{return {};}})() };
for(const [field,allowed] of Object.entries({theme:['light','dark','system'],palette:['moss','blue','sand'],paper:['theme','white','cream','sage']}))if(!allowed.includes(workspacePrefs[field]))workspacePrefs[field]=allowed[0];
if(!Object.hasOwn(readingFontFamilies,workspacePrefs.font))workspacePrefs.font='sans';
if(workspacePrefs.startup==='learning'){workspacePrefs.startup='home';localStorage.setItem('workspace-preferences',JSON.stringify(workspacePrefs));}
localStorage.removeItem('learning-section');
const studyLog = preference('workspace-study-log',{});
const dayKey = (date = new Date()) => date.toLocaleDateString('sv-SE');
let graphWorkspace,graphModulePromise,graphTaskStarts=0;
let researchWorkspace,researchModulePromise;
const researchPagePreviews=new Map();let researchPreviewWork=Promise.resolve();
async function researchPagePreview(container,evidence){
 const cacheKey=evidence.bookId+':'+evidence.page;
 const draw=url=>{if(!container.isConnected)return;const image=document.createElement('img');image.src=url;image.alt=evidence.bookTitle+' · PDF 第 '+evidence.page+' 页';container.replaceChildren(image);};
 if(researchPagePreviews.has(cacheKey)){draw(researchPagePreviews.get(cacheKey));return;}
 const work=async()=>{if(!container.isConnected)return;let loading;try{
  if(researchPagePreviews.has(cacheKey)){draw(researchPagePreviews.get(cacheKey));return;}
  const file=await sourceStorage(evidence.bookId);if(!file)return;
  const pdfjs=await import('/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
  loading=pdfjs.getDocument({data:await file.arrayBuffer(),useWasm:false,cMapUrl:'/cmaps/',cMapPacked:true,standardFontDataUrl:'/standard_fonts/'});
  const pdf=await loading.promise;if(!container.isConnected)return;const page=await pdf.getPage(evidence.page),base=page.getViewport({scale:1}),viewport=page.getViewport({scale:Math.min(1,500/base.width)}),canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
  const url=canvas.toDataURL('image/jpeg',.82);researchPagePreviews.set(cacheKey,url);while(researchPagePreviews.size>4)researchPagePreviews.delete(researchPagePreviews.keys().next().value);draw(url);canvas.width=canvas.height=0;
 }catch{if(container.isConnected)container.textContent='原页预览暂不可用，可查看下方原文片段。';}finally{await loading?.destroy().catch(()=>{});}};
 const next=researchPreviewWork.then(work);researchPreviewWork=next.catch(()=>{});return next;
}
async function showResearch(projectId){
 researchModulePromise||=import('/research-workspace.js').catch(error=>{researchModulePromise=null;throw error;});
 try{const {ResearchWorkspace}=await researchModulePromise;
  researchWorkspace||=new ResearchWorkspace({books:()=>books,tasks:()=>taskClient?[...taskClient.jobs.values()]:[],available:()=>initialBackground?.capabilities?.research===true,
   dialog:showAppDialog,notify,profiles:()=>aiProfileState,useAI:useAIProfile,aiLocked:aiConfigurationLocked,icon:uiIcon,lockChanged:paintAIAvailability,
   importBlocked:()=>storageUiLocked?'书库正在迁移，请完成后再上传。':busy||pendingImport?'已有文件正在导入，请完成或处理后再上传。':'',upload:(file,research)=>importBook(file,{research}),
   connection:()=>({settings:{...aiConfig},key:aiConfig.profileId?'':key}),receive:job=>taskClient.receive(job),retry:id=>taskClient.retry(id,key),cancel:id=>taskClient.cancel(id),preview:researchPagePreview,
   openSource:async evidence=>{await renderSourcePage(null,evidence.page,{bookId:evidence.bookId});},
   export:async(title,markdown)=>{const lesson={title,texts:{zh:markdown}},chapter={title:'研究记录'};await preparePdfPreview({name:title,explanationLanguage:'zh'},[{chapter,lesson,chapterNumber:0,lessonNumber:0}],{label:'研究记录'});}
  });await researchWorkspace.mount(byId('research'));if(projectId)await researchWorkspace.open(projectId);
 }catch(error){byId('research').replaceChildren(emptyMessage(error.message));}
}
const lastWeek = () => Array.from({length:7}, (_, index) => {
  const day = new Date();
  day.setDate(day.getDate() - 6 + index);
  return dayKey(day);
});
let shelfCategory = '全部书籍';
const savedCategories=preference('shelf-categories',null,value=>value===null||Array.isArray(value)&&value.every(item=>typeof item==='string'));
const categories = ['全部书籍',...new Set([...(Array.isArray(savedCategories)?savedCategories:['语言学习','技术工程','人文历史','文学艺术','其他',...preference('shelf-custom-categories',[],value=>Array.isArray(value)&&value.every(item=>typeof item==='string'))]),...books.filter(item=>item.id!=='demo').map(item=>item.category).filter(Boolean),'其他'])].filter((value,index)=>index===0||value!=='全部书籍');
let customTags=preference('shelf-custom-tags',[],value=>Array.isArray(value)&&value.every(item=>typeof item==='string'));
let organizeKind='category';
let shelfState = '我的书架';
let shelfTag = '';
const selectedBooks = new Set();
let selectedShelfBook;
let shelfMenu;
let shelfMutationVersion=0;

const shelfTags=()=>[...new Set([...customTags,...books.filter(item=>item.id!=='demo').flatMap(item=>item.tags||[])])];
function persistCategories(){localStorage.setItem('shelf-categories',JSON.stringify(categories.slice(1)));}
async function saveBookField(item,field,value) {
  const previous=item[field];item[field]=value;
  try{await save(item);if(field==='deletedAt')shelfMutationVersion++;}catch(error){if(item[field]===value)item[field]=previous;throw error;}
}
function openOrganizer(kind='category',focusCreate=false){
  if(shelfMenu)shelfMenu.hidden=true;
  organizeKind=kind;renderOrganizer();
  if(!byId('organize-dialog').open)byId('organize-dialog').showModal();
  (focusCreate?byId('organize-name'):byId('organize-close')).focus();
}
function renderOrganizer(){
  const isCategory=organizeKind==='category',noun=isCategory?'分类':'标签';
  for(const tab of document.querySelectorAll('[data-organize]'))tab.setAttribute('aria-pressed',String(tab.dataset.organize===organizeKind));
  byId('organize-name').placeholder='新'+noun+'名称';byId('organize-name').value='';byId('organize-name').setCustomValidity('');
  byId('organize-error').hidden=true;
  byId('organize-description').textContent=isCategory?'一本书属于一个分类。删除分类时，可选择书籍的新去处。':'一本书可以有多个标签。删除标签只移除标记，书籍与学习记录会保留。';
  const list=byId('organize-list');list.replaceChildren();
  for(const name of isCategory?categories.slice(1):shelfTags()){
    const affected=books.filter(item=>item.id!=='demo'&&(isCategory?(item.category||'其他')===name:item.tags?.includes(name)));
    const row=document.createElement('div');row.className='organize-row';
    const copy=document.createElement('div'),heading=document.createElement('strong'),count=document.createElement('small');
    heading.textContent=name;count.textContent=affected.length+' 本书'+(affected.some(item=>item.deletedAt)?'（含回收站）':'');copy.append(heading,count);
    row.append(uiIcon(isCategory?'folder':'tag'),copy);
    if(isCategory&&name==='其他'){const badge=document.createElement('span');badge.className='organize-default';badge.textContent='默认分类';row.append(badge);}
    else {
      const remove=document.createElement('button');remove.type='button';remove.className='organize-delete';remove.setAttribute('aria-label','删除'+noun+'：'+name);remove.title='删除'+noun;remove.append(uiIcon('trash'));
      remove.onclick=async()=>{
        await showAppDialog({title:'删除'+noun+'“'+name+'”？',description:isCategory?(affected.length?'这 '+affected.length+' 本书将移到下方选择的分类，讲解、笔记和阅读进度会保留。':'这是一个空分类，删除后不影响书籍。'):'将从 '+affected.length+' 本书中移除这个标签，书籍与学习记录会保留。',
          confirmLabel:'删除'+noun,danger:true,fields:isCategory&&affected.length?[{name:'destination',label:'将书籍移至',options:categories.slice(1).filter(value=>value!==name),value:'其他'}]:[],
          onSubmit:async values=>{
            // Persist only classification fields. Keep any concurrent lecture or import updates.
            for(const item of books.filter(item=>item.id!=='demo'&&(isCategory?(item.category||'其他')===name:item.tags?.includes(name)))){
              await saveBookField(item,isCategory?'category':'tags',isCategory?values.destination||'其他':item.tags.filter(tag=>tag!==name));
            }
            if(isCategory){categories.splice(categories.indexOf(name),1);persistCategories();if(shelfCategory===name)shelfCategory='全部书籍';}
            else{customTags=customTags.filter(tag=>tag!==name);localStorage.setItem('shelf-custom-tags',JSON.stringify(customTags));if(shelfTag===name)shelfTag='';}
            renderShelf();renderOrganizer();notify(noun+'已删除');
          }});
        if(byId('organize-dialog').open&&!remove.isConnected)byId('organize-done').focus();
      };
      row.append(remove);
    }
    list.append(row);
  }
  if(!list.children.length){const empty=document.createElement('p');empty.className='organize-empty';empty.textContent='还没有标签，先为书籍添加一个吧。';list.append(empty);}
}
function editBookTags(item){
  return showAppDialog({title:'编辑标签',description:item.name,fields:[{name:'tags',label:'书籍标签',value:(item.tags||[]).join('，'),placeholder:'例如：精读，考试，兴趣',required:false,maxLength:400}],
    onSubmit:async({tags})=>{
      const values=[...new Set(tags.split(/[，,]/).map(value=>value.trim()).filter(Boolean))];
      if(values.length>20||values.some(value=>value.length>30))throw Error('最多添加 20 个标签，每个标签不超过 30 个字。');
      await saveBookField(item,'tags',values);renderShelf();
    }});
}
document.addEventListener('pointerdown', event => {
  if (shelfMenu && !shelfMenu.contains(event.target)) shelfMenu.hidden = true;
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !shelfMenu || shelfMenu.hidden) return;
  shelfMenu.hidden = true;
  shelfMenu.parentElement.querySelector('.book-card').focus();
});
const shelfProgress = item => {
  if(bookSync&&!bookSync.isReadable(item)){const stats=bookSync.stats.get(item.id);return stats?.total?stats.complete/stats.total:0;}
  const points = item.chapters.flatMap(chapter => chapter.lessons);
  return points.length ? points.filter(point => point.text || Object.values(point.texts || {}).some(Boolean)).length / points.length : 0;
};

function workspaceTabs(id, labels, select, initial) {
  const tabs = byId(id);
  for (const label of labels) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.textContent = label;
    tab.onclick = () => {
      for (const child of tabs.children) child.setAttribute('aria-pressed', String(child === tab));
      select(label);
    };
    tabs.append(tab);
  }
  ([...tabs.children].find(tab=>tab.textContent===initial)||tabs.firstElementChild).click();
}

function recordStudy(field, amount) {
  const entry = studyLog[dayKey()] ||= {};
  entry[field] = (entry[field] || 0) + amount;
  localStorage.setItem('workspace-study-log', JSON.stringify(studyLog));
}

async function showReaderGraph(){
 if(book===emptyBook){showView('shelf');notify('请先打开一本书，再查看知识图谱。');return;}
 const target=book,dialog=byId('reader-graph-dialog'),panel=byId('reader-graph-content');
 byId('reader-graph-book').textContent=target.name;
 if(!dialog.open)dialog.showModal();panel.replaceChildren(emptyMessage('正在读取本书知识图谱…'));
 try{
  await loadFullBook(target);graphModulePromise||=import('/graph-assessments.js').catch(error=>{graphModulePromise=null;throw error;});
  const {GraphAssessments}=await graphModulePromise;if(!dialog.open||book!==target)return;
  graphWorkspace||=new GraphAssessments({books:()=>books,readerBook:()=>book,selectedBookId:()=>book.id,save,revision:id=>bookSync?.revision?.(id),available:()=>initialBackground?.capabilities?.assessments===true&&!!taskClient,tasks:()=>taskClient?[...taskClient.jobs.values()]:[],
   refreshBook:target=>bookSync?bookSync.refresh(target):Promise.resolve(),
   submit:async(kind,target,input)=>{graphTaskStarts++;paintAIAvailability();try{return await submitBackground(kind,target,input);}finally{graphTaskStarts--;paintAIAvailability();}},
   cancel:id=>taskClient.cancel(id),retry:id=>taskClient.retry(id,key),onError:error=>notify(error.message),loadBook:loadFullBook,isBookLoaded:target=>!bookSync||bookSync.isReadable(target),
   openLesson:async(target,ci,li)=>{await graphWorkspace.flushDrafts();dialog.close();await openShelfBook(target);if(book===target)selectLesson(ci,li);}
  });
  if(graphWorkspace.state.bookId!==target.id)graphWorkspace.setBook(target.id);
  graphWorkspace.mount(panel);
 }catch(error){if(dialog.open)panel.replaceChildren(emptyMessage(error.message));}
}

let navigationLoad=0,studyRecordsLoad;
async function loadStudyRecords(){
 if(!bookSync||studyRecordsLoad||!['home','preferences'].includes(view))return;
 const unloaded=books.filter(item=>item.id!=='demo'&&!item.deletedAt&&!bookSync.isReadable(item)&&bookSync.projections.get(item.id)!=='learning');if(!unloaded.length)return;
 studyRecordsLoad=Promise.all(unloaded.map(item=>bookSync.load(item,{learning:true})));
 try{await studyRecordsLoad;if(view==='home')renderHome();if(view==='preferences')renderSettingsSummary();}
 catch(error){notify(error.message);}finally{studyRecordsLoad=null;}
}
const BOOK_LOADING_STATUS='正在加载已保存的教材…';
function showView(next,{deferReader=false,researchProjectId}={}) {
  if(storageUiLocked&&next!=='preferences')return;
  if(view==='research'&&next!=='research')void researchWorkspace?.flushDrafts().catch(error=>notify(error.message));
  const request=++navigationLoad;
  if(message===BOOK_LOADING_STATUS)status('');
  if(next==='reader'&&book!==emptyBook&&bookSync&&!bookSync.isReadable(book)){
    const target=book;status(BOOK_LOADING_STATUS);
    const clear=()=>{if(request===navigationLoad&&message===BOOK_LOADING_STATUS)status('');};
    return loadFullBook(target).then(()=>{if(request!==navigationLoad||book!==target)return;clear();readerNeedsRender=true;showView(next,{deferReader});if(!deferReader)void ensureSectionDirectory(target);}).catch(error=>{clear();if(request===navigationLoad)notify(error.message);});
  }
  if (next === 'reader' && book === emptyBook) next = 'shelf';
  if (next === 'importing' && !pendingImport) next = 'shelf';
  if(view==='preferences'&&next!=='preferences')for(const section of byId('preferences').querySelectorAll('[data-settings]:not([hidden])'))section.dispatchEvent(new Event('settings:hide'));
  view = next;
  localStorage.setItem('reader-view', next);
  byId('shelf').hidden = view !== 'shelf';
  byId('reader').hidden = view !== 'reader';
  for (const name of ['home', 'research', 'preferences', 'importing']) byId(name).hidden = view !== name;
  for (const [name, id] of [['home','nav-home'], ['research','nav-research'], ['preferences','settings']]) {
    byId(id).classList.toggle('active', view === name);
  }
  byId('recent-title').textContent = book.id === 'demo' ? '导入教材，开始学习。' : book.name;
  byId('continue-reading').textContent = book === emptyBook ? '导入教材' : '继续阅读';
  if (view === 'home') renderHome();
  if(view==='preferences')for(const section of byId('preferences').querySelectorAll('[data-settings]:not([hidden])'))section.dispatchEvent(new Event('settings:show'));
  if(['home','preferences'].includes(view))void loadStudyRecords();
  if (view === 'research')void showResearch(researchProjectId);
  document.body.dataset.view = next;
  applyDirectoryWidth();
  byId('rail-reader').classList.toggle('active', next === 'reader');
  byId('shelf-link').classList.toggle('active', next === 'shelf');
  byId('global-reader-tools').hidden = next !== 'reader';
  byId('import').hidden = next === 'reader'||next === 'shelf'||next==='importing'||next==='research';
  byId('location').hidden = next !== 'reader';
  if(view==='shelf')renderShelf();
  if(view==='reader'&&readerNeedsRender&&!deferReader)render();
  paintWorkflows();
  syncReaderSidePanel();
  delete document.body.dataset.loading;document.querySelector('.app-rail').inert=storageUiLocked;
}

const UI_ICON_PATHS={
 more:'M5 12h.01M12 12h.01M19 12h.01',
 research:'M14 3H4v18h10M7 7h5M7 11h3m8 6 4 4M20 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',panel:'M3 4h18v16H3V4Zm12 0v16m3-12v8',
 home:'M3 11 12 3l9 8M5 10v11h5v-7h4v7h5V10',book:'M12 5v16M12 5C8 2 3 3 2 4v15c4-1 7 0 10 2 3-2 6-3 10-2V4c-4-1-7 0-10 1Z',
 shelf:'M3 4h4v16H3V4Zm6 0h4v16H9V4Zm6 1 4-1 3 15-4 1-3-15ZM4 8h2m4 0h2M2 21h21',
 study:'m2 8 10-5 10 5-10 5L2 8Zm4 3v6c4 3 8 3 12 0v-6m4-3v9',settings:'m9 3-1 3-3 1-2 4 2 3 1 4 4 1 2 2 4-2 3-1 1-4 2-3-2-4-3-1-1-3ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
 file:'M14 2H5v20h14V7l-5-5Zm0 0v6h5M8 13h8m-8 4h6',search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
 folder:'M3 5h7l2 3h9v12H3V5Z',tag:'M3 3h8l10 10-8 8L3 11V3Zm4 4h.01',star:'m12 2 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1 3-6Z',
 clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l4 2',pen:'m4 16 12-12 4 4L8 20H4v-4Zm10-10 4 4',
 check:'M4 12 9 17 20 6',chevron:'m9 5 7 7-7 7',trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
 grid:'M3 3h7v7H3V3Zm11 0h7v7h-7V3ZM3 14h7v7H3v-7Zm11 0h7v7h-7v-7Z',list:'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',plus:'M12 4v16M4 12h16',spark:'m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7Z'
};
function uiIcon(name){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.6');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');svg.setAttribute('aria-hidden','true');svg.classList.add('ui-icon');
 const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',UI_ICON_PATHS[name]||UI_ICON_PATHS.book);svg.append(path);return svg;
}
function iconButtonLabel(control,label,icon){const span=document.createElement('span');span.textContent=label;control.replaceChildren(uiIcon(icon),span);}
function readingContext(item){
 const chapter=item.chapters[item.readingPosition?.chapter||0],lesson=chapter?.lessons[item.readingPosition?.lesson||0];
 return lesson?.title||chapter&&!excludedChapter(chapter)&&learningDirectoryTitle(chapter.title)||'选择章节，开始学习';
}
function thumbnail(item,className='mini-cover'){
 const cover=document.createElement('div');cover.className=className;const title=document.createElement('span');title.textContent=item.name;cover.append(title);displayBookThumbnail(cover,item);return cover;
}
function recentAnnotationRecords(){return books.filter(item=>!item.deletedAt&&item.id!=='demo').flatMap(item=>{const projected={explanationLanguage:item.explanationLanguage,chapters:item.chapters.map(chapter=>({lessons:chapter.lessons.map(lesson=>({title:lesson.title,annotations:Array.isArray(lesson.annotations)?[...lesson.annotations]:[],...(Object.hasOwn(lesson,'notes')&&{notes:lesson.notes})}))}))};migrateLegacyNotes(projected);return projected.chapters.flatMap((chapter,ci)=>chapter.lessons.flatMap((lesson,li)=>(lesson.annotations||[]).filter(annotation=>annotation&&!annotation.deletedAt).map(annotation=>({item,chapter,lesson,ci,li,annotation}))));}).sort((a,b)=>(b.annotation.updatedAt||0)-(a.annotation.updatedAt||0));}
async function openHomeAnnotation(record){await openShelfBook(record.item);if(book!==record.item)return;const lesson=book.chapters[record.ci]?.lessons[record.li],annotation=lesson?.annotations?.find(item=>item.id===record.annotation.id);if(annotation)openReaderAnnotation({...record,lesson,annotation});}
function drawWeekChart(container){
 container.replaceChildren();container.className='week-chart';
 const days=lastWeek(),values=days.map(day=>(studyLog[day]?.seconds||0)/60),max=Math.max(30,Math.ceil(Math.max(...values)/30)*30);
 const axis=document.createElement('div');axis.className='chart-axis';
 for(const value of [max,max*2/3,max/3,0]){const text=document.createElement('span');text.textContent=Math.round(value)+' 分钟';axis.append(text);}
 const plot=document.createElement('div');plot.className='chart-plot';
 for(const [i,day]of days.entries()){
  const column=document.createElement('div');column.className='chart-column';if(day===dayKey())column.dataset.today='true';const bar=document.createElement('div');bar.className='chart-bar';bar.style.height=(values[i]/max*100)+'%';bar.title=day+' · '+Math.floor(values[i])+' 分钟';bar.setAttribute('role','img');bar.setAttribute('aria-label',bar.title);
  const label=document.createElement('span');label.textContent=new Date(day+'T12:00:00').toLocaleDateString('zh-CN',{weekday:'narrow'});column.append(bar,label);plot.append(column);
 }
 container.append(axis,plot);
}
function renderHome(){
 const recent=books.filter(item=>!item.deletedAt&&item.id!=='demo').sort((a,b)=>(b.lastRead||0)-(a.lastRead||0));
 const current=book!==emptyBook&&!book.deletedAt?book:recent[0];
 byId('recent-title').textContent=current?.name||'从一本教材开始';byId('recent-location').replaceChildren(uiIcon('book'),document.createTextNode(current?readingContext(current):'导入书籍，整理知识，逐步深入。'));
 const cover=byId('home-cover');cover.replaceChildren();if(current){cover.append(thumbnail(current));for(const image of cover.querySelectorAll('img'))image.loading='eager';cover.hidden=false;}else cover.hidden=true;
 byId('continue-reading').textContent=current?'继续学习':'导入教材';byId('continue-reading').onclick=()=>current?openShelfBook(current):chooseImport();
 const list=byId('home-recent-books');list.replaceChildren();
 for(const item of recent.slice(0,3)){const link=button('',()=>openShelfBook(item));link.className='recent-book';const title=document.createElement('span');title.textContent=item.name;link.append(thumbnail(item),title);list.append(link);}
 if(!recent.length)list.append(emptyMessage('导入教材后，最近打开的书会显示在这里。'));
 const activity=byId('home-activities');activity.replaceChildren();
 const records=[...recent.filter(item=>item.lastRead).map(item=>({at:item.lastRead,label:'阅读《'+item.name+'》',detail:readingContext(item),icon:'book',click:()=>openShelfBook(item)})),...recentAnnotationRecords().slice(0,4).map(record=>({at:record.annotation.updatedAt,label:'批注：'+record.lesson.title,detail:record.annotation.text,icon:'pen',click:()=>void openHomeAnnotation(record)}))].sort((a,b)=>b.at-a.at).slice(0,4);
 for(const record of records){const row=button('',record.click);row.className='activity-row';const copy=document.createElement('span');copy.textContent=record.label;copy.title=record.detail;const time=document.createElement('time');time.dateTime=new Date(record.at).toISOString();time.textContent=new Date(record.at).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});row.append(uiIcon(record.icon),copy,time);activity.append(row);}
 if(!records.length)activity.append(emptyMessage('阅读和批注会在这里留下记录。'));
 renderHomeStudyStats();
}
function emptyMessage(text){const p=document.createElement('p');p.className='empty-message';p.textContent=text;return p;}
function renderHomeStudyStats(){
 const active=books.filter(item=>item.id!=='demo'&&!item.deletedAt),answered=active.reduce((sum,item)=>sum+trainingRecords(item).filter(record=>String(record.response??'').trim()).length,0),stats=byId('home-study-stats'),minutes=Math.floor(lastWeek().reduce((sum,day)=>sum+(studyLog[day]?.seconds||0),0)/60);stats.replaceChildren();
 for(const [label,value,icon]of [['近七天阅读',Math.floor(minutes/60)+' 小时 '+minutes%60+' 分钟','book'],['累计作答',answered+' 题','pen']]){const row=document.createElement('div');row.className='home-study-stat';const copy=document.createElement('div'),title=document.createElement('span'),count=document.createElement('strong');title.textContent=label;count.textContent=value;copy.append(title,count);row.append(uiIcon(icon),copy);stats.append(row);}
 drawWeekChart(byId('home-chart'));
}

function learningDirectoryTitle(title,order) {
  if(!order||!/^第\s*[\d０-９一二三四五六七八九十百零〇]+\s*[节節]/u.test(title))return title;
  const digits='零一二三四五六七八九';
  const han=n=>n<10?digits[n]:n<20?'十'+(n%10?digits[n%10]:''):n<100?digits[Math.floor(n/10)]+'十'+(n%10?digits[n%10]:''):String(n);
  return title.replace(/^第\s*[\d０-９一二三四五六七八九十百零〇]+\s*[节節]/u,'第'+han(order)+'节');
}

function displayBookThumbnail(container,item) {
  const source=item.cover?.dataUrl;
  const valid=typeof source==='string'&&/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(source);
  const previous=container.querySelector('img.book-thumbnail');
  if(valid&&previous?.getAttribute('src')===source)return;
  previous?.remove();container.classList.toggle('has-book-image',valid);
  if(!valid){delete container.dataset.coverKind;return;}
  container.dataset.coverKind=item.cover.kind;
  const image=document.createElement('img');image.className='book-thumbnail';image.alt='';image.loading='lazy';image.decoding='async';
  image.onerror=()=>{image.remove();container.classList.remove('has-book-image');delete container.dataset.coverKind;};
  image.src=source;container.append(image);
}
function renderShelf() {
  const query = byId('book-search').value.trim().toLowerCase();
  const grid = byId('book-grid');
  byId('shelf-title').textContent = showDeleted ? '回收站' : '书架';
  byId('shelf-trash-help').hidden=!showDeleted;
  byId('shelf-empty-trash').hidden=!showDeleted;
  byId('shelf-empty-trash').disabled=busy||trashRequestPending||!initialBackground?.capabilities?.trash||!books.some(item=>item.id!=='demo'&&item.deletedAt);
  byId('shelf-empty-trash').title=initialBackground?.capabilities?.trash?'永久删除回收站中的全部书籍':'请重新启动新版软件以启用永久删除';
  for(const id of ['shelf-import','shelf-batch','shelf-organize'])byId(id).hidden=showDeleted;
  byId('shelf').querySelector('.home-summary').hidden=showDeleted;
  shelfMenu = undefined;
  grid.replaceChildren();
  const active = books.filter(item => !item.deletedAt && item.id !== 'demo');
  const filters = {
    我的书架: () => true,
    正在阅读: item => Boolean(item.lastRead || item.readingPosition) && shelfProgress(item) < 1,
    已完成: item => shelfProgress(item) === 1,
    收藏: item => Boolean(item.favorite),
  };
  const filterButtons = (id, entries, current, activate) => {
    const buttons = entries.map(([label, count]) => {
      const control = button(label + '　' + count, () => { showDeleted = false; activate(label); renderShelf(); });
      const text=document.createElement('span');text.textContent=label;const number=document.createElement('small');number.textContent=count;control.replaceChildren(uiIcon(id==='shelf-folders'?'folder':id==='shelf-tags'?'tag':label==='收藏'?'star':label==='我的书架'?'book':label==='已完成'?'check':'clock'),text,number);
      control.setAttribute('aria-pressed', String(!showDeleted && current === label));
      return control;
    });
    byId(id).replaceChildren(...buttons);
  };
  const selectCategory = category => { shelfCategory = category; shelfTag = ''; };
  const categoryCounts = categories.map((category, index) => [category, index === 0 ? active.length : active.filter(item => (item.category || '其他') === category).length]);
  filterButtons('shelf-states', Object.entries(filters).map(([label, filter]) => [label, active.filter(filter).length]), shelfState, label => { shelfState = label; selectCategory(categories[0]); });
  filterButtons('shelf-categories', categoryCounts, shelfCategory, selectCategory);
  filterButtons('shelf-folders', categoryCounts.slice(1), shelfCategory, selectCategory);
  const tags = shelfTags();
  filterButtons('shelf-tags', tags.map(tag => [tag, active.filter(item => item.tags?.includes(tag)).length]), shelfTag, tag => { shelfTag = shelfTag === tag ? '' : tag; });
  const recent = [...active].filter(item => item.lastRead || item.readingPosition).sort((a,b) => (b.lastRead || 0) - (a.lastRead || 0))[0];
  byId('shelf-recent').replaceChildren(recent ? button(recent.name + ' · 继续阅读', () => openShelfBook(recent)) : '暂无阅读记录');
  byId('shelf-stats').textContent = Object.entries(filters).map(([label, filter]) => (label === '我的书架' ? '教材总数' : label) + ' ' + active.filter(filter).length).join('　·　');
  const batchMode = byId('shelf-batch').getAttribute('aria-pressed') === 'true' && !showDeleted;
  byId('shelf-batch-remove').hidden = !batchMode;
  byId('shelf-batch-remove').disabled = busy || !selectedBooks.size;
  byId('shelf-count').textContent = books.filter(item => item.id !== 'demo' && Boolean(item.deletedAt)===showDeleted).length + ' 本教材';
  const sorted = [...books];
  const sort = byId('shelf-sort').value;
  sorted.sort((a,b) => sort === 'title' ? a.name.localeCompare(b.name) : sort === 'progress' ? shelfProgress(b) - shelfProgress(a) : (b.lastRead || 0) - (a.lastRead || 0));
  for (const [index, item] of sorted.entries()) {
    if (!!item.deletedAt !== showDeleted) continue;
    if (!showDeleted && shelfCategory !== categories[0] && (item.category || '其他') !== shelfCategory) continue;
    if (!showDeleted && (!filters[shelfState](item) || shelfTag && !item.tags?.includes(shelfTag))) continue;
    if (![item.name,item.author,item.category,...item.tags || []].some(value => value?.toLowerCase().includes(query))) continue;
    const lessons = item.chapters.flatMap(chapter => chapter.lessons);
    const complete = bookSync&&!bookSync.isReadable(item)?bookSync.stats.get(item.id)?.complete||0:lessons.filter(lesson => lesson.text || Object.values(lesson.texts || {}).some(Boolean)).length;
    const card = document.createElement('button');
    card.className = 'book-card';
    card.dataset.bookId=item.id;
    card.disabled = busy;
    card.style.setProperty('--cover', ['#344b63', '#855846', '#4d6656', '#736080'][index % 4]);
    const cover = document.createElement('div');
    cover.className = 'book-cover';
    const tag = document.createElement('span');
    tag.textContent = '教材精读';
    const title = document.createElement('strong');
    title.textContent = item.name;
    cover.append(tag, title);
    displayBookThumbnail(cover,item);
    const name = document.createElement('h3');
    name.textContent = item.name;
    name.title = item.name;
    const progress = document.createElement('p');
    progress.className = 'book-progress';
    const meter = document.createElement('progress');
    meter.max = lessons.length || 1;
    meter.value = complete;
    meter.setAttribute('aria-label', '已生成讲解的知识点比例');
    const percent = document.createElement('span');
    percent.textContent = lessons.length ? (complete === lessons.length ? '已完成 ✓' : Math.round(complete / lessons.length * 100) + '%') : '待分析';
    progress.append(meter, percent);
    const last=document.createElement('small');last.className='book-last-read';last.textContent=item.lastRead?'上次阅读 · '+readingContext(item):'尚未开始';
    card.append(cover, name, progress,last);
    const selectCard = () => {
      selectedShelfBook = item.id;
      for (const other of grid.querySelectorAll('.book-card')) other.setAttribute('aria-pressed', String(other === card));
    };
    card.onclick = event => {
      if(showDeleted){selectCard();return;}
      if (!batchMode) {
        if (event.detail === 0) openShelfBook(item);
        else selectCard();
        return;
      }
      if (item.id === 'demo') return;
      if (selectedBooks.has(item.id)) selectedBooks.delete(item.id);
      else selectedBooks.add(item.id);
      renderShelf();
    };
    card.setAttribute('aria-pressed', String(batchMode ? selectedBooks.has(item.id) : selectedShelfBook === item.id));
    card.ondblclick = () => { if (!batchMode && !showDeleted && !busy) openShelfBook(item); };
    const wrapper = document.createElement('div');
    wrapper.className = 'book-entry';
    const action = document.createElement('button');
    action.className = 'book-delete';
    action.textContent = item.deletedAt ? '恢复到书架' : '移到回收站';
    action.disabled = busy;
    action.onclick = () => run(async () => {
      await saveBookField(item,'deletedAt',item.deletedAt?undefined:Date.now());
      if (item.deletedAt && book.id === item.id) {
        book = books.find(candidate => !candidate.deletedAt) || emptyBook;
        chapterIndex = lessonIndex = 0;
        localStorage.setItem('selected-book', book.id);
        showView('shelf');
      }
    });
    wrapper.append(card);
    if (item.id !== 'demo') {
      if (showDeleted) {
        const expires=Number.isFinite(item.deletedAt)?item.deletedAt+30*24*60*60*1000:null;
        last.textContent=expires?(expires>Date.now()?'剩余 '+Math.ceil((expires-Date.now())/(24*60*60*1000))+' 天 · '+new Date(expires).toLocaleDateString()+' 自动删除':'已到期，将自动清理'):'已在回收站';
        const actions=document.createElement('div');actions.className='trash-book-actions';action.classList.add('trash-restore');
        const remove=button('永久删除',()=>confirmTrashRemoval(item));remove.className='trash-permanent';remove.disabled=busy||trashRequestPending||!initialBackground?.capabilities?.trash;
        actions.append(action,remove);wrapper.append(actions);
      }
      else {
        const panel = document.createElement('div');
        panel.className = 'book-menu-panel';
        panel.hidden = true;
        panel.setAttribute('aria-label', item.name + '的更多操作');
        const category = document.createElement('details');
        category.className = 'book-classification';
        const categoryLabel = document.createElement('summary');
        categoryLabel.textContent = '加入分类';
        const folders = document.createElement('div');
        folders.className = 'book-folder-menu';
        for (const value of categories.slice(1)) {
          const folder = button(value, () => run(async () => { item.category = value; await save(item); }));
          folder.setAttribute('aria-pressed', String((item.category || '其他') === value));
          folders.append(folder);
        }
        category.append(categoryLabel, folders);
        const favorite = button(item.favorite ? '取消收藏' : '收藏', () => run(async () => { item.favorite = !item.favorite; await save(item); }));
        const editTags = button('编辑标签', () => editBookTags(item));
        const read = button('继续阅读', () => openShelfBook(item));
        read.dataset.icon = '▤';
        editTags.dataset.icon = '◇';
        favorite.dataset.icon = '☆';
        action.dataset.icon = '×';
        iconButtonLabel(read,'继续阅读','book');iconButtonLabel(editTags,'编辑标签','pen');iconButtonLabel(favorite,item.favorite?'取消收藏':'收藏','star');iconButtonLabel(action,'移到回收站','trash');
        panel.append(read, category, favorite, editTags, action);
        wrapper.append(panel);
        const openMenu = (x, y) => {
          if (busy || batchMode) return;
          if (shelfMenu) shelfMenu.hidden = true;
          selectCard();
          shelfMenu = panel;
          category.open = false;
          panel.hidden = false;
          panel.classList.toggle('open-left', x + panel.offsetWidth * 2 > innerWidth - 12);
          panel.style.left = Math.max(4, Math.min(x, innerWidth - panel.offsetWidth - 4)) + 'px';
          panel.style.top = Math.max(4, Math.min(y, innerHeight - panel.offsetHeight - 4)) + 'px';
          panel.querySelector('button').focus({preventScroll: true});
        };
        card.oncontextmenu = event => {
          event.preventDefault();
          const bounds = card.getBoundingClientRect();
          openMenu(event.clientX || bounds.left, event.clientY || bounds.bottom);
        };
        card.onkeydown = event => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
          event.preventDefault();
          const bounds = card.getBoundingClientRect();
          openMenu(bounds.left, bounds.bottom);
        };
      }
    }
    grid.append(wrapper);
  }
  if (!grid.children.length) {
    const empty = document.createElement('p');
    empty.textContent = showDeleted&&!books.some(item=>item.deletedAt)?'回收站是空的。':!active.length && !showDeleted ? '书架还没有教材。' : '当前没有匹配的教材。';
    grid.append(empty);
  }
  const add = document.createElement('button');
  add.className = 'add-book';
  add.replaceChildren(uiIcon('plus'),document.createTextNode('导入书籍'));
  add.disabled = busy;
  add.onclick = () => byId('file').click();
  if (!showDeleted) grid.append(add);
  const trash = byId('shelf-trash');
  trash.textContent = showDeleted ? '返回书架' : '回收站（' + books.filter(item => item.deletedAt).length + '）';
  trash.onclick = () => {
    showDeleted = !showDeleted;
    renderShelf();
    if(initialBackground?.capabilities?.trash)void refreshShelfLibrary().catch(error=>notify(error.message));
  };
  scheduleShelfThumbnails();
}

let trashRequestPending=false,shelfRefresh;
function forgetShelfBooks(ids){
  if(ids.length)shelfMutationVersion++;
  const removed=new Set(ids);for(let index=books.length-1;index>=0;index--)if(removed.has(books[index].id))books.splice(index,1);
  for(const id of removed){selectedBooks.delete(id);bookSync?.forget(id);}
  if(removed.has(selectedShelfBook))selectedShelfBook=undefined;
  if(pendingImport&&removed.has(pendingImport.target.id))pendingImport=null;
  for(const [id,job]of taskClient?.jobs||[])if(removed.has(job.bookId)){taskClient.jobs.delete(id);taskClient.watched.delete(id);}
  if(removed.has(book.id)){book=books.find(item=>!item.deletedAt&&item.id!=='demo')||emptyBook;chapterIndex=lessonIndex=0;localStorage.setItem('selected-book',book.id);}
}
function refreshShelfLibrary(){
  if(shelfRefresh)return shelfRefresh;
  shelfRefresh=(async()=>{
    await diskWrites;await bookSync?.writes;
    const requestedVersion=shelfMutationVersion;
    const response=await fetch('/api/library?view=summary',{cache:'no-store'});if(!response.ok)throw Error('无法刷新回收站，请重试。');
    const remote=await response.json();await diskWrites;await bookSync?.writes;if(requestedVersion!==shelfMutationVersion)return;
    const ids=new Set(remote.books.map(item=>item.id));forgetShelfBooks(books.filter(item=>item.id!=='demo'&&!ids.has(item.id)).map(item=>item.id));
    for(const item of remote.books){if(bookSync?.removed.has(item.id))continue;const current=books.find(book=>book.id===item.id);if(current){const update=value=>{if(item.deletedAt===undefined)delete value.deletedAt;else value.deletedAt=item.deletedAt;};if(bookSync)bookSync.ephemeral(current,update);else update(current);}else{books.push(item);bookSync?.register(item,null,{view:'summary',stats:remote.stats?.[item.id]});}}
    if(view==='shelf')renderShelf();
  })().finally(()=>{shelfRefresh=null;});return shelfRefresh;
}
function confirmTrashRemoval(item){
  if(trashRequestPending||!initialBackground?.capabilities?.trash)return;
  const count=books.filter(book=>book.id!=='demo'&&book.deletedAt).length,deletedAt=item?.deletedAt;
  void showAppDialog({title:item?'永久删除这本书？':'清空回收站？',description:(item?'《'+item.name+'》':'回收站中的 '+count+' 本书')+'及其原文件、识别内容、讲解和学习记录将被永久删除，无法恢复。',confirmLabel:item?'永久删除':'清空回收站',danger:true,onSubmit:async()=>{
    trashRequestPending=true;
    try{
      await diskWrites;await bookSync?.writes;
      const response=await fetch(item?'/api/library/'+encodeURIComponent(item.id):'/api/trash/empty',{method:item?'DELETE':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item?{deletedAt}:{})});
      const result=await response.json();if(!response.ok)throw Error(result.error||'删除失败，请重试。');
      forgetShelfBooks(item?[result.id]:result.deleted||[]);await refreshShelfLibrary().catch(error=>notify(error.message));
      if(result.failed?.length)notify(result.failed.length+' 本书状态已变化或未能删除，请刷新后检查。');else notify(item?'已永久删除这本书。':'回收站已清空。');
    }finally{trashRequestPending=false;renderShelf();}
  }});
}

async function openShelfBook(item) {
  if(item.deletedAt)return;
  selectionSerial++;
  const request=++navigationLoad;
  try{await loadFullBook(item);}catch(error){notify(error.message);return;}
  if(request!==navigationLoad)return;
  book = item;
  localStorage.setItem('selected-book', item.id);
  chapterIndex = workspacePrefs.resume ? item.readingPosition?.chapter || 0 : 0;
  lessonIndex = workspacePrefs.resume ? item.readingPosition?.lesson ?? -1 : -1;
  selectedReadingUnitId=workspacePrefs.resume?item.readingPosition?.readingUnitId||null:null;
  revealDirectorySelection=true;
  byId('outline').replaceChildren();
  readerNeedsRender=true;
  status('');
  showView('reader');
  if (item.id !== 'demo') {
    item.lastRead = Date.now();
    void save(item).catch(error => status(error.message));
  }
  if(view==='reader')void ensureSectionDirectory(item);
  if (view === 'reader' && workspacePrefs.analyze && !outlining) void makeOutline();
}

const save = saveToDisk;

function backgroundInput(target,chapter,lesson,language){
  return {bookId:target.id,settings:{...aiConfig},key:aiConfig.profileId?'':key,chapterIndex:chapter?target.chapters.indexOf(chapter):undefined,
    lessonIndex:lesson?chapter.lessons.indexOf(lesson):undefined,language};
}
function backgroundBusy(target){return !!taskClient&&[...taskClient.jobs.values()].some(job=>job.bookId===target.id&&['queued','running'].includes(job.status));}
function bookOutlineBusy(target){return lectureBatchStarts.size>0||outlineRebuildStarts.has(target)||backgroundBusy(target)||exerciseReviewsPending(target)||structureTask?.target===target||chapterTask?.target===target||
  target.chapters.some(chapter=>chapter.processing||Object.values(chapter.unitStudyStates||{}).some(state=>state.processing)||chapter.lessons.some(lesson=>explanationJobs.get(lesson)?.size||followupJobs.get(lesson)?.size||figureJobs.get(lesson)?.size));}
async function submitBackground(kind,target,input={}){
  await save(target);
  return taskClient.submit(kind,{...backgroundInput(target),...input});
}
function chapterLectureBusy(target,chapter){
  const ci=target.chapters.indexOf(chapter);
  return lectureBatchStarts.has(target.id)||[...(taskClient?.jobs.values()||[])].some(job=>job.kind==='explanation'&&job.bookId===target.id&&job.chapterIndex===ci&&['queued','running'].includes(job.status))||chapter?.lessons.some(lesson=>explanationJobs.get(lesson)?.size);
}
function paintBatchLectureControl(){
  const control=byId('generate-unit-explanations'),chapter=book.chapters[chapterIndex],unit=currentReadingUnit();if(!control||!chapter||!unit)return;
  const language=book.explanationLanguage||'zh',plan=unitLecturePlan(book,{chapterIndex,unitId:unit.id,language});
  const pending=plan.inputs.filter(input=>!taskClient?.matching('explanation',input)),starting=lectureBatchStarts.has(book.id),available=initialBackground?.capabilities?.lectureBatches===true;
  control.textContent=starting?'正在加入任务队列…':'批量生成'+readingUnitNoun(unit)+'所有知识点讲解';
  control.disabled=busy||outlining||!!readingUnitState(chapter,unit)?.processing||starting||!pending.length||!available;
  control.title=!available?'重启后台并刷新页面后可用':starting?'正在保存并加入后台队列':!pending.length?(plan.inputs.length?'未完成的讲解已在队列中':'当前语言的讲解均已生成'):'生成 '+pending.length+' 篇讲解，已有讲解自动跳过，最多同时生成 2 篇';
}
async function generateUnitLectures(target,chapter,unit){
  if(lectureBatchStarts.has(target.id))return;
  if(!taskClient||initialBackground?.capabilities?.lectureBatches!==true)throw Error('请重启后台并刷新页面，加载批量讲解功能。');
  const ci=target.chapters.indexOf(chapter),language=target.explanationLanguage||'zh';
  if(readingUnitState(chapter,unit)?.processing)throw Error('本课知识点仍在整理，请完成后再生成讲解。');
  lectureBatchStarts.add(target.id);paintWorkflows();
  try{
    await save(target);
    const result=await taskClient.submitExplanations({...backgroundInput(target,chapter,undefined,language),chapterIndex:ci,unitId:unit.id,language});
    notify(result.tasks.length?'已加入 '+result.tasks.length+' 篇讲解任务，跳过 '+result.skipped+' 篇已有讲解。可切换页面，任务在后台继续。':'当前语言的讲解均已生成。');
  }finally{lectureBatchStarts.delete(target.id);paintWorkflows();}
}
function applyBackgroundTaskProgress(target,job){
  if(!['import','outline','knowledge','explanation','figures'].includes(job.kind))return;
  const active=['queued','running'].includes(job.status);
  bookSync.ephemeral(target,item=>{
    const progress=backgroundModule.taskWorkflowProgress(job);
    if(job.kind==='import'||job.kind==='outline'){item.importProgress=progress;return;}
    const chapter=item.chapters[job.chapterIndex];if(!chapter)return;
    if(job.kind==='knowledge'){
      const unit=chapterReadingUnits(chapter).find(unit=>unit.id===job.unitId);
      const state=unit&&readingUnitState(chapter,unit,{create:true});if(!state)return;
      state.knowledgeProgress=progress;
      if(active){state.processing=true;chapter.processing=true;}else{delete state.processing;delete chapter.processing;}
    }else if(job.kind==='explanation'){
      const lesson=chapter.lessons[job.lessonIndex];if(!lesson)return;
      lesson.explanationProgresses||={};progress.key=studyKey(lesson,job.language);lesson.explanationProgresses[job.language]=progress;
      if(active&&job.preview&&!job.published){lesson.explanationDrafts||={};const draft=lesson.explanationDrafts[job.language]||={};draft.partialDraft=job.preview;}
    }else if(job.kind==='figures'){
      const lesson=chapter.lessons[job.lessonIndex];if(!lesson)return;
      lesson.figureProgresses||={};lesson.figureProgresses[job.language]=progress;
      lesson.figurePending||={};if(active)lesson.figurePending[job.language]=true;else delete lesson.figurePending[job.language];
    }
  });
}
function receiveBackgroundTask(job){
  if(job.kind==='research'){researchWorkspace?.receive(job);paintAIAvailability();return;}
  const target=books.find(item=>item.id===job.bookId);if(!target)return;
  if(job.kind==='review'){paintWorkflows();return;}
  if(job.kind==='exercise-grade'){paintAIAvailability();if(book===target)refreshLesson(target,target.chapters[job.chapterIndex],target.chapters[job.chapterIndex]?.lessons[job.lessonIndex],{duringGeneration:true});return;}
  if(['assessment','assessment-grade','graph'].includes(job.kind)){graphWorkspace?.refresh();paintAIAvailability();return;}
  const active=['queued','running'].includes(job.status);
  applyBackgroundTaskProgress(target,job);
  if(job.kind==='import'||job.kind==='outline'){
    if(active&&!pendingImport)pendingImport={target,taskId:job.id};
    if(pendingImport?.target===target)pendingImport.taskId=job.id;
    paintWorkflows();return;
  }
  const chapter=target.chapters[job.chapterIndex],lesson=chapter?.lessons[job.lessonIndex];
  if(job.kind==='explanation'&&lesson){
    let jobs=explanationJobs.get(lesson);if(!jobs)explanationJobs.set(lesson,jobs=new Map());
    if(active)jobs.set(job.language,{backgroundTaskId:job.id,abort:{abort:()=>void taskClient.cancel(job.id).catch(error=>status(error.message))}});
    else if(jobs.get(job.language)?.backgroundTaskId===job.id)jobs.delete(job.language);
    refreshDirectoryTaskState(job,lesson);
  }
  if(active&&job.kind==='explanation'&&!job.preview){paintWorkflows();return;}
  if(active&&job.kind==='figures'){
    if(book===target&&chapter===book.chapters[chapterIndex]&&lesson===currentAnnotationLesson()&&view==='reader'&&studyMode==='lesson'){
      let notice=byId('lesson').querySelector('[data-figure-state]');if(!notice){notice=document.createElement('p');notice.className='chapter-hint';notice.dataset.figureState='true';byId('lesson').append(notice);}const label=(job.detail||'正在补充教材插图')+'；可以继续阅读讲解。';if(notice.textContent!==label)notice.textContent=label;
    }paintWorkflows();return;
  }
  if(book===target){if(lesson)refreshLesson(target,chapter,lesson,{duringGeneration:true});else render();}
  paintWorkflows();
}
function refreshDirectoryTaskState(job,lesson){
  if(view!=='reader'||job.bookId!==book.id||job.kind!=='explanation')return;
  const point=byId('outline').querySelector('[data-chapter-index="'+job.chapterIndex+'"][data-lesson-index="'+job.lessonIndex+'"]');if(!point)return;
  let state=point.querySelector('.directory-point-state');if(!state){state=document.createElement('small');state.className='directory-point-state';point.append(state);}
  const current=job.chapterIndex===chapterIndex&&job.lessonIndex===lessonIndex,label=current?'当前':['queued','running'].includes(job.status)?'生成中':!lessonText(lesson)?lesson.explanationDrafts?.[job.language]?'待继续':'未生成':lesson.readingRecords?.[job.language]?.openedAt?'已阅读':'';
  if(state.textContent!==label)state.textContent=label;state.classList.toggle('pending',!lessonText(lesson)&&!current&&!['queued','running'].includes(job.status));
}
async function refreshBackgroundResult(job,{jobs=[job]}={}){
  if(job.kind==='research'){if(researchWorkspace)await researchWorkspace.refreshProject(job.projectId);paintAIAvailability();for(const result of jobs)if(result.status==='error')notify(result.error||result.detail);return;}
  const target=books.find(item=>item.id===job.bookId);if(!target)return;
  await bookSync.refresh(target);
  // A book response may predate another task's latest SSE event. Restore all
  // live workflows before rendering, not just jobs that triggered this fetch.
  for(const current of taskClient.jobs.values())if(current.bookId===target.id&&['queued','running'].includes(current.status))applyBackgroundTaskProgress(target,current);
  settleBackgroundProgress(target);
  let showGraph=false,showReader=false;
  for(const result of jobs){
    if(['assessment','assessment-grade','graph'].includes(result.kind)){showGraph=true;if(result.status==='error')notify(result.error||result.detail);continue;}
    const current=taskClient.jobs.get(result.id);if(current&&['queued','running'].includes(current.status)&&result.kind!=='review')receiveBackgroundTask(current);
    if(book===target&&result.kind==='outline'&&result.status==='complete'){chapterIndex=target.readingPosition?.chapter||0;lessonIndex=target.readingPosition?.lesson??-1;selectedReadingUnitId=null;}
    if(['import','outline'].includes(result.kind))finishImport(target);
    if(result.kind==='review'){
      const reviewed=target.chapters[result.chapterIndex]?.lessons[result.lessonIndex],publication=reviewed?.explanationReviews?.[result.language]?.publicationId;
      if(publication&&result.publicationId&&publication!==result.publicationId)continue;
      if(result.chapterIndex!==chapterIndex||result.lessonIndex!==lessonIndex)continue;
      const changed=byId('lesson')._sourceText!==withoutLessonSelfTests(lessonText(reviewed));if(!['queued','running'].includes(result.status)||changed)showReader=true;
    }else if(['explanation','figures','exercise-grade'].includes(result.kind)){
      const lesson=target.chapters[result.chapterIndex]?.lessons[result.lessonIndex];if(lesson)refreshDirectoryTaskState(result,lesson);
      if(result.chapterIndex===chapterIndex&&result.lessonIndex===lessonIndex)showReader=true;
    }else showReader=true;
    if(result.status==='error')status(result.error||result.detail);
  }
  if(showGraph)graphWorkspace?.refresh();paintAIAvailability();
  if(showReader&&book===target){const chapter=target.chapters[chapterIndex],lesson=chapter?.lessons[lessonIndex];if(lesson)refreshLesson(target,chapter,lesson,{duringGeneration:true});else render();}
  if(view==='shelf')renderShelf();paintWorkflows();
}
async function continueImport(target){
  if(!taskClient){return target.chapters?.length?makeOutline(target):importBook(pendingImport?.file);}
  if(target.importUploadPending){byId('file').click();return;}
  const job=[...taskClient.jobs.values()].toReversed().find(job=>job.bookId===target.id&&['import','outline'].includes(job.kind));
  if(job&&['error','waiting','cancelled'].includes(job.status))await taskClient.retry(job.id,key);
  else await submitBackground(target.importContentReady?'outline':'import',target,{analyze:true});
}


function lessonText(lesson) {
  const language = book.explanationLanguage || 'zh';
  return lesson?.texts?.[language] || (language === 'zh' ? lesson?.text : '');
}

function renderTitleMath(element) {
  renderMath(element, {
    delimiters: MATH_DELIMITERS,
    throwOnError: false,
  });
}

// Export saved lecture prose only. Selection and PDF preparation never start AI
// jobs, change reading position, or serialize the book's OCR/source caches.
function pdfExportEntry(target,chapter,lesson,chapterNumber,lessonNumber) {
  const language=target.explanationLanguage||'zh';
  const draft=lesson.explanationDrafts?.[language];
  const sourceText=lesson.texts?.[language]||(language==='zh'?lesson.text:'')||'';
  const text=withoutLessonSelfTests(sourceText);
  const generating=!!draft?.partialDraft&&!draft.publishedAt;
  return {id:chapterNumber+':'+lessonNumber,chapter,lesson,chapterNumber,lessonNumber,text,sourceText,language,
    ready:!!text.trim()&&!generating,reason:generating?'讲解生成中':'尚未生成讲解'};
}
function pdfExportEntries(target) {
  return target.chapters.flatMap((chapter,index)=>chapter.skipped||excludedChapter(chapter)?[]:
    chapter.lessons.map((lesson,position)=>pdfExportEntry(target,chapter,lesson,index,position)));
}
let pdfExportTarget,pdfExportChoices=[],pdfExportSelection=new Set(),pdfExportPreparing=false;
function pdfExportMatches(entry) {
  const query=byId('pdf-export-search').value.trim().toLocaleLowerCase();
  return !query||[entry.chapter.title,entry.chapter.unitTitle,entry.lesson.title].some(text=>text?.toLocaleLowerCase().includes(query));
}
function updatePdfExportSelection() {
  const visible=pdfExportChoices.filter(entry=>entry.ready&&pdfExportMatches(entry));
  const selected=visible.filter(entry=>pdfExportSelection.has(entry.id)).length;
  const all=byId('pdf-export-all');all.disabled=!visible.length||pdfExportPreparing;
  all.checked=!!visible.length&&selected===visible.length;all.indeterminate=selected>0&&selected<visible.length;
  for(const input of byId('pdf-export-list').querySelectorAll('input[data-export-id]'))input.checked=pdfExportSelection.has(input.dataset.exportId);
  for(const input of byId('pdf-export-list').querySelectorAll('input[data-export-chapter]')){
    const members=visible.filter(entry=>entry.chapterNumber===Number(input.dataset.exportChapter));
    const count=members.filter(entry=>pdfExportSelection.has(entry.id)).length;
    input.checked=!!members.length&&count===members.length;input.indeterminate=count>0&&count<members.length;
  }
  byId('pdf-export-count').textContent='已选择 '+pdfExportSelection.size+' 项 · 合并为一份 PDF';
  byId('pdf-export-confirm').disabled=!pdfExportSelection.size||pdfExportPreparing;
  byId('pdf-export-confirm').textContent=pdfExportPreparing?'正在准备…':'导出所选';
}
function renderPdfExportChoices() {
  const list=byId('pdf-export-list');list.replaceChildren();
  const groups=new Map();
  for(const entry of pdfExportChoices.filter(pdfExportMatches)){
    if(!groups.has(entry.chapterNumber))groups.set(entry.chapterNumber,[]);
    groups.get(entry.chapterNumber).push(entry);
  }
  for(const [index,entries] of groups){
    const section=document.createElement('section');section.className='pdf-export-chapter';
    const heading=document.createElement('label');heading.className='pdf-export-chapter-title';
    const select=document.createElement('input');select.type='checkbox';select.dataset.exportChapter=index;
    select.disabled=!entries.some(entry=>entry.ready);
    const title=document.createElement('span');title.textContent=entries[0].chapter.title;renderTitleMath(title);
    select.onchange=()=>{for(const entry of entries.filter(entry=>entry.ready)){if(select.checked)pdfExportSelection.add(entry.id);else pdfExportSelection.delete(entry.id);}updatePdfExportSelection();};
    heading.append(select,title);section.append(heading);
    for(const entry of entries){
      const label=document.createElement('label');label.className='pdf-export-point';
      const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.dataset.exportId=entry.id;checkbox.disabled=!entry.ready;
      checkbox.onchange=()=>{if(checkbox.checked)pdfExportSelection.add(entry.id);else pdfExportSelection.delete(entry.id);updatePdfExportSelection();};
      const name=document.createElement('span');name.textContent=entry.lesson.title;renderTitleMath(name);
      label.append(checkbox,name);
      if(!entry.ready){label.classList.add('unavailable');const reason=document.createElement('small');reason.textContent=entry.reason;label.append(reason);}
      section.append(label);
    }
    list.append(section);
  }
  if(!groups.size){const empty=document.createElement('p');empty.textContent='没有匹配的知识点。';list.append(empty);}
  updatePdfExportSelection();
}
function openPdfExportDialog() {
  byId('export-menu').open=false;pdfExportTarget=book;pdfExportChoices=pdfExportEntries(book);pdfExportSelection=new Set();
  const current=pdfExportChoices.find(entry=>entry.chapterNumber===chapterIndex&&entry.lessonNumber===lessonIndex&&entry.ready);
  if(current)pdfExportSelection.add(current.id);
  byId('pdf-export-book').textContent=book.name+' · '+(book.explanationLanguage==='en'?'English':'中文');
  byId('pdf-export-search').value='';byId('pdf-export-error').hidden=true;
  renderPdfExportChoices();byId('pdf-export-dialog').showModal();
}
function fillPdfLecture(article,entry,target) {
  let text=entry.sourceText;
  const assets=(entry.lesson.figureIds||[]).map(id=>target.figureAssets?.[id]).filter(Boolean);
  const layout=entry.lesson.figureLayouts?.[entry.language];
  if(layout?.text===text){
    let offset=0;const blocks=[];
    for(const token of marked.lexer(text)){offset+=token.raw.length;if(token.type!=='space')blocks.push({text:token.raw,end:offset});}
    try{text=insertFigureReferences(text,blocks,layout,assets);}catch{}
  }
  text=withoutLessonSelfTests(text).replace(/^[\t ]*\[\[REQUEST_FIGURE:[^\]\r\n]+\]\][\t ]*$/gm,'');
  const math=protectMathSource(text);
  article.innerHTML=purifier.sanitize(marked.parse(math.source),{FORBID_TAGS:['img','svg','math','audio','video','source','track','iframe','object','embed','form','input','button','style','link','meta'],FORBID_ATTR:['style']});
  restoreMathSource(article,math);
  const firstHeading=article.querySelector('h1,h2');
  if(firstHeading?.textContent.trim()===entry.lesson.title.trim())firstHeading.remove();
  for(const heading of article.querySelectorAll('h1')){const replacement=article.ownerDocument.createElement('h2');replacement.append(...heading.childNodes);heading.replaceWith(replacement);}
  renderTextbookFigures(article,assets);renderTitleMath(article);
  for(const link of article.querySelectorAll('a[href]')){link.target='_blank';link.rel='noopener noreferrer';}
}
async function preparePdfPreview(target,chosen,{label='知识点'}={}) {
  const entries=chosen.map(entry=>pdfExportEntry(target,entry.chapter,entry.lesson,entry.chapterNumber,entry.lessonNumber));
  if(!entries.length||entries.some(entry=>!entry.ready))throw new Error('所选讲解尚未生成完成，请重新选择。');
  const preview=window.open('','_blank');
  if(!preview)throw new Error('导出窗口被浏览器拦截，请允许本站打开弹窗后重试。');
  preview.opener=null;const doc=preview.document;
  try{
    doc.open();doc.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body></body></html>');doc.close();
    doc.documentElement.lang=entries[0].language==='en'?'en':'zh-CN';doc.documentElement.className='pdf-export-root';doc.body.className='pdf-export-document';
    doc.body.style.setProperty('--reading-font',getComputedStyle(document.body).getPropertyValue('--reading-font'));
    doc.title=(entries.length===1?entries[0].lesson.title:target.name+' - '+entries.length+'个知识点').replace(/[<>:"/\\|?*\u0000-\u001f]/g,' ').replace(/\s+/g,' ').trim().slice(0,100);
    const cssReady=['/type/noto-sans-sc/index.css','/type/noto-sans-jp/index.css','/type/noto-serif-sc/index.css','/style.css','/katex.css'].map(path=>new Promise((resolve,reject)=>{
      const link=doc.createElement('link');link.rel='stylesheet';link.href=new URL(path,location.origin).href;
      link.onload=resolve;link.onerror=()=>reject(new Error('导出字体或样式加载失败，请重试。'));doc.head.append(link);
    }));
    const toolbar=doc.createElement('header');toolbar.className='pdf-preview-toolbar';
    const note=doc.createElement('span');note.textContent='PDF 预览 · '+entries.length+' 个'+label;
    const download=doc.createElement('button');download.type='button';download.className='primary';download.textContent='正在准备…';download.disabled=true;
    const help=doc.createElement('small');help.setAttribute('role','status');
    const exportAbort=new AbortController();preview.addEventListener('pagehide',()=>exportAbort.abort(),{once:true});
    let preparedPdf;
    download.onclick=async()=>{
      if(download.disabled)return;download.disabled=true;download.textContent='正在生成 PDF…';help.textContent='正在生成文件，请稍候…';delete help.dataset.state;
      try{
        if(!preparedPdf){
          const snapshot=doc.documentElement.cloneNode(true);snapshot.querySelectorAll('.pdf-preview-toolbar,script').forEach(element=>element.remove());
          const response=await fetch(new URL('/api/export/pdf',location.origin),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:doc.title,html:'<!doctype html>'+snapshot.outerHTML}),signal:exportAbort.signal});
          if(!response.ok){let message;try{message=(await response.json()).error;}catch{}throw Error(message||(response.status===404?'导出组件已更新，请重启应用后再下载。':'PDF 生成失败，请重试。'));}
          if(!response.headers.get('content-type')?.includes('application/pdf'))throw Error('未收到 PDF 文件，请重试。');
          const encoded=response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
          preparedPdf={blob:await response.blob(),name:encoded?decodeURIComponent(encoded):doc.title+'.pdf'};
        }
        if(preview.closed)return;
        const urls=preview.URL,url=urls.createObjectURL(preparedPdf.blob),link=doc.createElement('a');link.href=url;link.download=preparedPdf.name;doc.body.append(link);link.click();link.remove();
        setTimeout(()=>urls.revokeObjectURL(url),60000);download.textContent='再次下载 PDF';help.textContent='PDF 已下载 · '+preparedPdf.name;
      }catch(error){if(!preview.closed){download.textContent='重试下载 PDF';help.textContent=error.message;help.dataset.state='error';}}
      finally{if(!preview.closed)download.disabled=false;}
    };
    const close=doc.createElement('button');close.type='button';close.textContent='关闭';close.onclick=()=>preview.close();
    toolbar.append(note,download,close);doc.body.append(toolbar);
    const paper=doc.createElement('main');paper.className='pdf-export-paper';doc.body.append(paper);
    if(entries.length>1){
      const cover=doc.createElement('section');cover.className='pdf-export-cover';
      const title=doc.createElement('h1');title.textContent=target.name;
      const subtitle=doc.createElement('p');subtitle.textContent='知识点讲解 · '+(entries[0].language==='en'?'English':'中文')+' · 共 '+entries.length+' 项';
      const list=doc.createElement('ol');list.className='pdf-export-contents';
      entries.forEach((entry,index)=>{const item=doc.createElement('li'),link=doc.createElement('a'),chapter=doc.createElement('small');link.href='#export-lesson-'+index;link.textContent=entry.lesson.title;chapter.textContent=entry.chapter.title;item.append(link,chapter);list.append(item);});
      cover.append(title,subtitle,list);paper.append(cover);renderTitleMath(cover);
    }
    for(const [index,entry] of entries.entries()){
      if(preview.closed)throw new Error('导出预览已关闭。');
      const section=doc.createElement('section');section.className='pdf-export-lesson';section.id='export-lesson-'+index;
      const heading=doc.createElement('header');heading.className='pdf-export-lesson-heading';
      const context=doc.createElement('p');context.className='pdf-export-context';context.textContent=[target.name,entry.chapter.unitTitle,entry.chapter.title].filter(Boolean).join(' / ');
      const title=doc.createElement('h1');title.textContent=entry.lesson.title;heading.append(context,title);
      const article=doc.createElement('article');fillPdfLecture(article,entry,target);section.append(heading,article);paper.append(section);renderTitleMath(heading);
      // Yield between lessons so large selections keep the app responsive.
      await new Promise(resolve=>setTimeout(resolve,0));
    }
    await Promise.all(cssReady);
    void paper.offsetHeight;await doc.fonts.ready;
    await Promise.all([...paper.querySelectorAll('img')].map(image=>image.decode().catch(()=>{})));
    for(const display of paper.querySelectorAll('.katex-display')){
      const formula=display.querySelector('.katex');if(!formula)continue;
      const width=formula.getBoundingClientRect().width,available=display.getBoundingClientRect().width;
      if(width>available&&available>0)display.style.fontSize=(parseFloat(preview.getComputedStyle(display).fontSize)*available/width*.97)+'px';
    }
    download.textContent='确认并下载 PDF';download.disabled=false;
    help.textContent='确认内容后直接下载 PDF 文件。';toolbar.append(help);
    doc.body.dataset.ready='true';return preview;
  }catch(error){preview.close();throw error;}
}
byId('export-current').onclick=async()=>{
  byId('export-menu').open=false;
  const chapter=book.chapters[chapterIndex],lesson=chapter?.lessons[lessonIndex];if(!lesson)return;
  try{await preparePdfPreview(book,[pdfExportEntry(book,chapter,lesson,chapterIndex,lessonIndex)]);}catch(error){status(error.message);}
};
byId('export-batch').onclick=openPdfExportDialog;
byId('pdf-export-close').onclick=()=>byId('pdf-export-dialog').close();
byId('pdf-export-search').oninput=renderPdfExportChoices;
byId('pdf-export-clear').onclick=()=>{pdfExportSelection.clear();updatePdfExportSelection();};
byId('pdf-export-all').onchange=event=>{
  for(const entry of pdfExportChoices.filter(entry=>entry.ready&&pdfExportMatches(entry))){if(event.target.checked)pdfExportSelection.add(entry.id);else pdfExportSelection.delete(entry.id);}
  updatePdfExportSelection();
};
byId('pdf-export-confirm').onclick=async()=>{
  if(pdfExportPreparing)return;pdfExportPreparing=true;updatePdfExportSelection();byId('pdf-export-error').hidden=true;
  try{await preparePdfPreview(pdfExportTarget,pdfExportChoices.filter(entry=>pdfExportSelection.has(entry.id)));byId('pdf-export-dialog').close();}
  catch(error){byId('pdf-export-error').textContent=error.message;byId('pdf-export-error').hidden=false;}
  finally{pdfExportPreparing=false;updatePdfExportSelection();}
};
document.addEventListener('pointerdown',event=>{const menu=byId('export-menu');if(menu.open&&!menu.contains(event.target))menu.open=false;});


function splitText(text) {
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 1600, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf('\n', end);
      if (boundary > start + 800) end = boundary + 1;
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

function textGroups(text) {
  const out = [];
  let title = '开篇';
  let lines = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^\s{0,3}#{1,2}\s+(.+?)\s*#*$/)?.[1] ||
      line.match(/^\s*(第\s*[一二三四五六七八九十百零〇\d０-９]+\s*[章节篇部课課][^\n]{0,85}|(?:Chapter|Lesson)\s+\d+[^\n]{0,85})\s*$/i)?.[1];
    if (heading) {
      if (lines.join('').trim()) out.push({ title, units: splitText(lines.join('\n')) });
      title = heading;
      lines = [];
    }
    lines.push(line);
  }
  if (lines.join('').trim()) out.push({ title, units: splitText(lines.join('\n')), infer: !out.length && title === '开篇' });
  return out;
}

async function considerPdfThumbnail(page,pageNumber,text,content,coverTitles,outlineEntries,thumbnail) {
  if(!thumbnail||pageNumber>BOOK_FRONT_PAGE_LIMIT)return;
  const viewport=page.getViewport({scale:1});
  const details={page:pageNumber,text,items:content.items,titles:coverTitles,labels:outlineEntries.filter(entry=>entry.page===pageNumber).map(entry=>entry.title),width:viewport.width,height:viewport.height};
  // Always inspect the physical first page before trusting its cached OCR.
  if(pageNumber!==1&&!bookFrontPage(details))return;
  const scale=Math.min(1,420/viewport.width,560/viewport.height),rendered=page.getViewport({scale});
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.ceil(rendered.width));canvas.height=Math.max(1,Math.ceil(rendered.height));
  try{
    const context=canvas.getContext('2d',{willReadFrequently:true});await page.render({canvasContext:context,viewport:rendered}).promise;
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;let ink=0,color=0,total=0;
    for(let i=0;i<pixels.length;i+=16){const red=pixels[i],green=pixels[i+1],blue=pixels[i+2],low=Math.min(red,green,blue),high=Math.max(red,green,blue);total++;if(low<235)ink++;if(high-low>35&&low<220)color++;}
    const result=bookFrontPage({...details,visual:{ink:ink/total,color:color/total}});
    if(result&&(!thumbnail.result||result.kind==='cover'&&thumbnail.result.kind!=='cover'||result.kind===thumbnail.result.kind&&result.score>thumbnail.score)){
      thumbnail.score=result.score;thumbnail.result={version:BOOK_THUMBNAIL_VERSION,kind:result.kind,page:pageNumber,dataUrl:canvas.toDataURL('image/jpeg',.84),width:canvas.width,height:canvas.height};
    }
  }catch{/* A missing thumbnail must never fail an otherwise readable book. */}finally{canvas.width=canvas.height=0;}
}
const thumbnailJobs=new WeakSet();
let shelfThumbnailTimer,shelfThumbnailJob;
const failedShelfThumbnails=new Set();
function needsBookThumbnail(target) {
  if(target.deletedAt||target.id==='demo'||target.cover||target.coverCheckedVersion===BOOK_THUMBNAIL_VERSION)return false;
  if(/\.(?:epub|txt|md|markdown)$/i.test(target.sourceFilename||''))return false;
  return /\.pdf/i.test(target.sourceFilename||target.name)||!!target.pdfTextCache||!!target.pdfTextOrigins||
    (target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[])).some(unit=>ocrPageNumber(unit)>0);
}
function shelfThumbnailMayRun() {
  return view==='shelf'&&!busy&&!outlining&&!structureTask&&!chapterTask&&pendingImport?.target.importProgress?.status!=='running'&&
    !books.some(target=>target.chapters.some(chapter=>chapter.lessons.some(lesson=>explanationJobs.get(lesson)?.size||followupJobs.get(lesson)?.size||figureJobs.get(lesson)?.size)));
}
function scheduleShelfThumbnails() {
  if(view!=='shelf'){clearTimeout(shelfThumbnailTimer);shelfThumbnailTimer=undefined;return;}
  if(shelfThumbnailTimer||shelfThumbnailJob)return;
  const visible=new Set([...byId('book-grid').querySelectorAll('.book-card')].map(card=>card.dataset.bookId));
  const target=books.find(item=>visible.has(item.id)&&needsBookThumbnail(item)&&!failedShelfThumbnails.has(item.id));
  if(!target)return;
  shelfThumbnailTimer=setTimeout(()=>{
    shelfThumbnailTimer=undefined;
    if(!shelfThumbnailMayRun()){scheduleShelfThumbnails();return;}
    shelfThumbnailJob=(async()=>{
      let loading;
      try{
        const file=await sourceStorage(target.id);
        if(!shelfThumbnailMayRun())return;
        if(!file){failedShelfThumbnails.add(target.id);return;}
        const pdfjs=await import('/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
        loading=pdfjs.getDocument({data:await file.arrayBuffer(),useWasm:false,cMapUrl:'/cmaps/',cMapPacked:true,standardFontDataUrl:'/standard_fonts/'});
        const complete=await refreshExistingBookThumbnail(await loading.promise,target,{shelf:true});
        if(!complete&&shelfThumbnailMayRun())failedShelfThumbnails.add(target.id);
      }catch{failedShelfThumbnails.add(target.id);}finally{
        try{await loading?.destroy();}catch{}shelfThumbnailJob=undefined;scheduleShelfThumbnails();
      }
    })();
  },shelfThumbnailMayRun()?350:2500);
}
async function refreshExistingBookThumbnail(pdf,target,{shelf=false}={}) {
  if(target.cover||target.coverCheckedVersion===BOOK_THUMBNAIL_VERSION||thumbnailJobs.has(target)||busy||!(view==='reader'||shelf&&shelfThumbnailMayRun()))return false;
  thumbnailJobs.add(target);
  try{
    const metadata=await pdf.getMetadata().catch(()=>null),titles=[target.name,metadata?.info?.Title].filter(Boolean),recognized=new Map(),thumbnail={};
    for(const unit of target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[])){const page=ocrPageNumber(unit);if(page&&page<=BOOK_FRONT_PAGE_LIMIT)recognized.set(page,(recognized.get(page)||'')+'\n'+unit.replace(/^〔PDF 第 \d+ 页〕\s*/,''));}
    for(let number=1;number<=Math.min(BOOK_FRONT_PAGE_LIMIT,pdf.numPages);number++){
      if(shelf&&!shelfThumbnailMayRun())return false;
      const page=await pdf.getPage(number);
      try{const content=await page.getTextContent(),native=content.items.map(item=>item.str||'').join(' ').trim(),text=native||recognized.get(number)||'';await considerPdfThumbnail(page,number,text,content,titles,target.pdfTextCache?.outline||[],thumbnail);}finally{page.cleanup();}
      if(thumbnail.result?.kind==='cover'&&thumbnail.score>=96)break;
    }
    if(target.deletedAt)return;
    if(thumbnail.result)target.cover=thumbnail.result;
    target.coverCheckedVersion=BOOK_THUMBNAIL_VERSION;await save(target);
    for(const card of byId('book-grid').querySelectorAll('.book-card'))if(card.dataset.bookId===target.id)displayBookThumbnail(card.querySelector('.book-cover'),target);
    if(book===target)displayBookThumbnail(document.querySelector('.mini-cover'),target);
    return true;
  }catch{/* Keep the generated cover if the original cannot be read. */}finally{thumbnailJobs.delete(target);}
}
async function pdfGroups(file, { onTextPage = () => {}, onPageProgress = () => {}, onStatus = status, textCache,thumbnail,title,language:preferredLanguage } = {}) {
  const language=resolveOcrLanguage({filename:file.name,title,language:preferredLanguage||byId('ocr-language').value});
  const japaneseBook = language.includes('jpn');
  let recognizedPages = 0;
  let recognizedKana = 0;
  const pdfjs = await import('/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  const data=await file.arrayBuffer();let deflateSync;
  if(textCache){
    const hash=await crypto.subtle.digest('SHA-256',data);
    Object.assign(textCache,{version:PDF_TEXT_EVIDENCE_VERSION,signature:Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join(''),pages:{}});
    ({deflateSync}=await import('/fflate.js'));
  }
  const rememberPage=(number,mode,text,content)=>{
    onTextPage({page:number,mode,characters:text.replace(/\s/g,'').length,...(mode==='ocr'&&{language})});
    if(textCache)textCache.pages[number]=packPdfTextEvidence(nativePdfTextEvidence(content,number,mode),deflateSync);
  };
  const loading = pdfjs.getDocument({
    data, useWasm: false,
    cMapUrl: '/cmaps/', cMapPacked: true, standardFontDataUrl: '/standard_fonts/',
  });
  let ocrWorker,ocrProgressLabel='';
  try {
    const pdf = await loading.promise;
    const metadata=thumbnail&&pdf.getMetadata?await pdf.getMetadata().catch(()=>null):null;
    const coverTitles=thumbnail?[file.name.replace(/\.[^.]+$/,''),metadata?.info?.Title].filter(Boolean):[];
    const keepThumbnail=(page,number,text,content)=>considerPdfThumbnail(page,number,text,content,coverTitles,outlineEntries,thumbnail);
    if(textCache)textCache.pageCount=pdf.numPages;
    onPageProgress({completed:0,total:pdf.numPages});
    const outlineEntries=[];let unreliableOutline=false;
    async function walkOutline(items,path=[]){
      for(const entry of items){
        const title=entry.title?.trim();const next=title?[...path,title]:path;
        if(entry.dest){
          try{
            const destination=typeof entry.dest==='string'?await pdf.getDestination(entry.dest):entry.dest;
            if(!destination?.[0]&&destination?.[0]!==0)throw Error('Missing destination');
            const page=(Number.isInteger(destination[0])?destination[0]:await pdf.getPageIndex(destination[0]))+1;
            if(title)outlineEntries.push({title,page,path:next});
          }catch{unreliableOutline=true;}
        }else if(title&&/^(?:第\s*.+?[章课課]|(?:chapter|lesson)\s)/i.test(title))unreliableOutline=true;
        await walkOutline(entry.items||[],next);
      }
    }
    await walkOutline(await pdf.getOutline()||[]);
    if(textCache)textCache.outline=outlineEntries;
    const bookmarks=unreliableOutline?new Map():nativePdfBookmarks(outlineEntries,pdf.numPages);
    const groups = [];
    let units = [];
    let title = '开篇';
    let native;
    const flush=()=>{if(units.length)groups.push({title,units,infer:!bookmarks.size,
      ...(native&&{nativePath:native.path,nativeUncertain:!!native.uncertain})});units=[];};
    const pages = Array.from({ length: pdf.numPages }, (_, index) => index + 1);
    for (const [index, pageNumber] of pages.entries()) {
      if (bookmarks.has(pageNumber)) {
        flush();native=bookmarks.get(pageNumber);title=native.title;
      }
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
      let operators;
      if (text.replace(/\s/g,'').length < 40 && page.getOperatorList && pdfjs.OPS) operators = await page.getOperatorList();
      let mode = pdfPageNeedsOcr(text, operators, pdfjs.OPS);
      if (mode === 'blank') { rememberPage(pageNumber,mode,text,content); page.cleanup(); continue; }
      if (mode === 'ocr') {
        ocrProgressLabel='正在识别第 '+pageNumber+' / '+pdf.numPages+' 页';
        onStatus(ocrProgressLabel);
        ocrWorker||=createLocalOcr({language,onProgress:progress=>onStatus(ocrProgressLabel+' · 本页 '+progress+'%')});
        const viewport = page.getViewport({ scale: 1 });
        const scale = ocrPageScale(viewport);
        const canvas = document.createElement('canvas');
        const rendered = page.getViewport({ scale });
        canvas.width = Math.ceil(rendered.width);
        canvas.height = Math.ceil(rendered.height);
        try {
          await page.render({ canvasContext: canvas.getContext('2d'), viewport: rendered }).promise;
          const recognized = await ocrWorker.recognize(canvas);
          text = recognized || text;
          mode = recognized ? 'ocr' : text ? 'native' : 'empty';
          recognizedPages++;
          recognizedKana += (text.match(/[ぁ-ゖァ-ヺ]/g) || []).length;
          if (japaneseBook && recognizedPages >= 15 && recognizedKana < 20) {
            throw new Error('日语 OCR 质量不足：连续多页未识别出足够假名，已停止生成。请检查扫描清晰度，避免从乱码生成知识点。');
          }
        } finally {
          canvas.width = canvas.height = 0;
        }
      }
      await keepThumbnail(page,pageNumber,text,content);
      rememberPage(pageNumber,mode,text,content);
      onPageProgress({completed:index+1,total:pages.length,page:pageNumber});
      if (text) units.push(...splitText(text).map(text => '〔PDF 第 ' + pageNumber + ' 页〕\n' + text));
      page.cleanup();
      if (pageNumber % 10 === 0) onStatus('正在读取 PDF · ' + pageNumber + ' / ' + pdf.numPages + ' 页');
    }
    flush();
    if (!groups.length) throw new Error('文字提取与 OCR 均未识别出正文，请检查扫描清晰度和 OCR 语言设置。');
    return groups;
  } finally {
    if (ocrWorker) await ocrWorker.close();
    await loading.destroy();
  }
}

function ocrPageNumber(unit) {
  return Number(unit.match(/^〔PDF 第 (\d+) 页〕/)?.[1]) || 0;
}

async function ask(prompt, json = false, { reasoning = false, images = [], review = false, maxTokens, rawJson = false, onChunk,signal,contract,connection } = {}) {
  activeAIRequests++;paintAIAvailability();
  try{
  let response, result;
  const selected=connection||aiConfig;
  try {
    response = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      key:selected.profileId?'':connection?.key||key, system: SYSTEM_PROMPT, prompt, json, reasoning, images,contract, ...selected,
      model: review && selected.reviewModel ? selected.reviewModel : selected.model,
      ...(!json&&onChunk&&{stream:true}),
      ...(maxTokens && { maxTokens }),
    }),signal,
    });
    if(response.ok&&response.headers.get('content-type')?.includes('application/x-ndjson'))return await readLectureStream(response.body,onChunk);
    result = await response.json();
  } catch(error) {
    if(error.code||signal?.aborted)throw error;
    throw Object.assign(new Error('AI 连接中断，正在保留当前进度。'), { retryable: true, code: 'AI_CONNECTION_INTERRUPTED' });
  }
  if (!response.ok) {
    // Older local services may report a dropped upstream response as HTTP 400
    // with its raw transport message. Keep that recoverable without a restart.
    const interrupted=/^(?:terminated|fetch failed|other side closed|socket hang up)$/i.test(result.error||'');
    throw Object.assign(new Error(interrupted?'AI 响应连接中断，当前进度已保留。':result.error), {
      retryable: result.retryable === true || interrupted, code: result.code || (interrupted?'AI_CONNECTION_INTERRUPTED':undefined),
    });
  }
  if (!json || rawJson) return result.content;
  try {
    return parseStructuredResponse(result.content);
  } catch (error) {
    throw Object.assign(new Error('AI 返回的 JSON 无法解析（' + error.message + '）。'), { retryable: true, code: 'AI_INVALID_JSON' });
  }
  }finally{activeAIRequests--;paintAIAvailability();}
}

function batches(groups) {
  return groups.flatMap(group => {
    const parts = [];
    for (let offset = 0; offset < group.units.length; offset += 12) {
      parts.push({
        title: group.title + (group.units.length > 12 && !group.infer ? '（' + (parts.length + 1) + '）' : ''),
        units: group.units.slice(offset, offset + 12), infer: !!group.infer, lessons: [],
      });
    }
    return parts;
  });
}

async function checkCourseParents(target){
  const courses=target.chapters.flatMap(chapter=>{const number=Number(chapter.title.match(/^第\s*(\d+)\s*[课課]/)?.[1]);return number?[{number,title:chapter.title,unitTitle:chapter.unitTitle}]:[];});
  if(!courses.length)return;
  const source=target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[]);
  const first=target.chapters.find(chapter=>/^第\s*\d+\s*[课課]/.test(chapter.title));
  const at=source.indexOf(first?.units?.[0]);const evidence=source.slice(0,Math.max(20,at>0?at:Math.min(50,source.length))).join('\n').slice(0,90000);
  status('正在按原书目录核对单元与课次…');
  const result=await ask(buildCourseParentPrompt(target.name,evidence,courses),true,{reasoning:false,maxTokens:4000});
  if(target.deletedAt)return;
  const units=validateCourseParents(result,courses);applyCourseParents(target,units);await save(target);render();
}

const sectionDirectoryJobs=new WeakMap();
async function readNativeOutline(pdf){
  const entries=[];
  async function walk(items,path=[]){for(const item of items||[]){
    const title=item.title?.trim(),next=title?[...path,title]:path;
    try{const dest=typeof item.dest==='string'?await pdf.getDestination(item.dest):item.dest;
      if(title&&dest?.[0]!==undefined){const page=(Number.isInteger(dest[0])?dest[0]:await pdf.getPageIndex(dest[0]))+1;entries.push({title,page,path:next});}
    }catch{}
    await walk(item.items,next);
  }}
  await walk(await pdf.getOutline());return entries;
}
async function keepSectionDirectory(target,pdf){
  if(backgroundBusy(target))return false;
  if(target.sectionDirectoryVersion===SECTION_DIRECTORY_VERSION||target.deletedAt||busy||chapterTask||pendingImport||outlining)return false;
  const outline=target.pdfTextCache?.outline||await readNativeOutline(pdf);
  if(outline.length){target.pdfTextCache||={};target.pdfTextCache.outline=outline;}
  const changed=applyNativeSectionDirectory(target,outline);
  target.sectionDirectoryVersion=SECTION_DIRECTORY_VERSION;await save(target);
  if(changed&&book===target)render();return changed;
}
async function ensureSectionDirectory(target){
  if(bookSync&&!bookSync.isReadable(target))return;
  if(backgroundBusy(target))return;
  if(target===emptyBook||target.sectionDirectoryVersion===SECTION_DIRECTORY_VERSION||busy||chapterTask||pendingImport||outlining)return;
  if(target.chapters.filter(chapter=>!chapter.skipped&&!excludedChapter(chapter)).every(chapter=>chapter.unitTitle||/^第\s*\d+\s*[课課]/.test(chapter.title)))return;
  if(target.pdfTextCache?.outline?.length){await keepSectionDirectory(target);return;}
  if(lessonIndex>=0&&book===target&&target.chapters[chapterIndex]?.lessons[lessonIndex])return;
  if(sectionDirectoryJobs.has(target))return sectionDirectoryJobs.get(target);
  const operation=(async()=>{
    let loading;
    try{const file=await sourceStorage(target.id);if(!file||busy||chapterTask||pendingImport||outlining)return;
      const pdfjs=await import('/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/pdf.worker.mjs';
      loading=pdfjs.getDocument({data:await file.arrayBuffer(),useWasm:false,cMapUrl:'/cmaps/',cMapPacked:true,standardFontDataUrl:'/standard_fonts/'});
      await keepSectionDirectory(target,await loading.promise);
    }catch{}finally{await loading?.destroy();sectionDirectoryJobs.delete(target);}
  })();sectionDirectoryJobs.set(target,operation);return operation;
}

async function makeOutline(target = book,{rebuild=false,restart=false}={}) {
  if(bookSync&&!bookSync.isReadable(target))await loadFullBook(target);
  if(rebuild){
    if(target===emptyBook||target.id==='demo'||target.deletedAt)return;
    if(taskClient&&initialBackground?.capabilities?.outlineRestart!==true)throw new Error('后台尚未加载重新整理章节功能，请重启后台并刷新页面。');
    if(busy||outlining||bookOutlineBusy(target))throw new Error('本书有正在进行的任务，请完成后再重新整理章节。');
    if(annotationEditor?.item===target)throw new Error('请先保存或取消正在编辑的批注，再重新整理章节。');
    if(!(target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[])).length)throw new Error('没有已保存的教材原文，无法重新整理章节。');
  }
  if(taskClient&&target!==emptyBook){
    const activeOutline=taskClient.matching('outline',{bookId:target.id})||taskClient.matching('import',{bookId:target.id});
    if(!rebuild&&activeOutline){pendingImport={target,taskId:activeOutline.id};receiveBackgroundTask(activeOutline);return false;}
    if(rebuild){
      outlineRebuildStarts.add(target);pendingImport={target};target.importProgress={...flowState(1),detail:'正在重新整理本书全部章节'};paintAIAvailability();showView('importing');
      try{await submitBackground('outline',target,{restart:true,analyze:true});return false;}
      catch(error){advanceFlow(target.importProgress,1,{status:'error',detail:error.message});await save(target);throw error;}
      finally{outlineRebuildStarts.delete(target);paintAIAvailability();if(book===target)render();}
    }
    if(target.structureVersion===2&&!pageBookmarkDirectory(target.chapters)){
      if(target.importProgress?.status!=='complete'){target.importProgress={...flowState(2,'complete'),detail:'章节目录已就绪，选择章节生成知识点'};await save(target);}finishImport(target);return true;
    }
    await submitBackground('outline',target);return false;
  }
  if(structureTask){
    if(structureTask.target===target)return structureTask.promise;
    throw new Error('另一份教材正在识别章节，请稍后继续。');
  }
  if(!rebuild&&!busy&&upgradeNativeOutline(target)){await save(target);if(book===target){chapterIndex=target.readingPosition?.chapter||0;lessonIndex=-1;render();}}
  const repairPageDirectory=pageBookmarkDirectory(target.chapters);
  if(target.structureVersion===2&&!repairPageDirectory&&!rebuild){
    if(target.importProgress?.status!=='complete'){
      target.importProgress={...flowState(2,'complete'),detail:'章节目录已就绪，选择一章开始学习'};
      await save(target);
    }
    finishImport(target);paintWorkflows();return true;
  }
  const record={target};structureTask=record;outlining=true;stopOutline=false;
  target.importProgress||=flowState(1);
  if(!pendingImport){pendingImport={target};showView('importing');}
  record.promise=(async()=>{
    try{
      advanceFlow(target.importProgress,1,{status:'running',detail:'按原书目录确认章节和范围'});
      await save(target);
      if(rebuild||repairPageDirectory){
        if(target.chapters.some(chapter=>chapter.processing||chapter.lessons.some(lesson=>explanationJobs.get(lesson)?.size)))throw new Error('当前学习任务完成后，再核对章节目录。');
        await rebuildOriginalOutline({target,ask,save,onProgress:detail=>reportStructure(target,detail),shouldStop:()=>stopOutline,restart:rebuild&&restart,...(rebuild&&{reason:'用户重新整理本书全部章节'})});
        if(book===target){chapterIndex=target.readingPosition?.chapter||0;lessonIndex=target.readingPosition?.lesson??-1;selectedReadingUnitId=null;}
      }else if(!target.structureVersion&&target.id!=='demo')await organizeChapters(target);
      advanceFlow(target.importProgress,2,{status:'running',detail:'正在整理章节归属与原文范围'});
      if(target.structureVersion===1&&target.id!=='demo')await normalizeChapters(target);
      if(target.deletedAt||stopOutline){advanceFlow(target.importProgress,target.importProgress.stage,{status:'paused',detail:'章节识别进度已保存'});await save(target);return false;}
      repairChapterContinuations(target);
      advanceFlow(target.importProgress,2,{status:'complete',fraction:1,detail:'章节目录已就绪，选择一章生成知识点'});
      await save(target);if(book===target)render();return true;
    }catch(error){
      advanceFlow(target.importProgress,target.importProgress.stage,{status:stopOutline?'paused':'error',detail:error.message});
      await save(target);return false;
    }finally{
      if(structureTask===record)structureTask=null;
      outlining=false;finishImport(target);paintWorkflows();if(book===target)render();
    }
  })();
  return record.promise;
}

async function organizeChapters(target) {
  if(!target.nativeStructure){
    await rebuildOriginalOutline({target,ask,save,onProgress:detail=>reportStructure(target,detail),shouldStop:()=>stopOutline});return;
  }
  if(target.nativeStructure){
    const resolved=[];
    for(const chapter of target.chapters){
      if(!chapter.needsStructure){resolved.push(chapter);continue;}
      if(target.deletedAt||stopOutline)throw new Error('章节识别已停止。');
      if(!chapter.structureResolved){
        reportStructure(target,'正在核对原目录疑点 · '+chapter.title);
        chapter.nativeStructureParts||=[];
        for(let offset=0;offset<chapter.units.length;offset+=60){
          if(chapter.nativeStructureParts[offset/60])continue;
          if(target.deletedAt||stopOutline)throw new Error('章节识别已停止。');
          const sample=chapter.units.slice(offset,offset+60);
          const previous=chapter.nativeStructureParts[offset/60-1]?.at(-1)?.title;
          const result=await ask(buildChapterStructurePrompt(sample,previous,chapter.nativeStructureParts[offset/60-1]?.at(-1)?.unitTitle),true,{contract:'document-structure',reasoning:false,maxTokens:6000});
          if(!target.documentKind&&['textbook','paper','report','other'].includes(result.documentKind))target.documentKind=result.documentKind;
          chapter.nativeStructureParts[offset/60]=validateChapterStructure(result,sample.length).map(item=>({...item,start:item.start+offset,end:item.end+offset}));await save(target);
        }
        chapter.structureResolved=chapter.nativeStructureParts.flat();await save(target);
      }
      for(const item of chapter.structureResolved)resolved.push({title:item.title,unitTitle:item.unitTitle||chapter.unitTitle,units:chapter.units.slice(item.start-1,item.end),skipped:item.skip===true,lessons:[]});
    }
    if(target.deletedAt||stopOutline)return;
    const joined=[];
    for(const chapter of resolved){const previous=joined.at(-1);
      if(previous&&previous.title===chapter.title&&previous.unitTitle===chapter.unitTitle&&!!previous.skipped===!!chapter.skipped){
        const offset=previous.units.length;previous.units.push(...chapter.units);previous.sections||=[];
        previous.sections.push(...(chapter.sections||[]).map(section=>({...section,start:section.start+offset,end:section.end+offset})));
      }else joined.push(chapter);
    }
    rememberOutline(target,{at:Date.now(),chapters:target.chapters});target.chapters=joined;target.structureVersion=2;target.chapterRulesVersion=RULESET_VERSION;await save(target);return;
  }
}

async function normalizeChapters(target) {
  if(target.chapterRulesVersion!==RULESET_VERSION&&target.sourceUnits?.length&&!target.nativeStructure){delete target.structureVersion;await organizeChapters(target);if(target.structureVersion!==1)return;}
  reportStructure(target,'AI 正在整理文献目录层级与命名…');
  const original = target.chapters;
  const context = original.map((chapter, index) => ({
    id: index + 1, title: chapter.title,unitTitle:chapter.unitTitle, skipped: !!chapter.skipped,
    excerpt: chapter.units?.[0]?.slice(0, 200) || '',
  }));
  const assigned = new Map();
  {
    const missing = context;
    reportStructure(target,'AI 正在统一章节 · 已确认 ' + assigned.size + ' / ' + original.length);
    for (let offset = 0; offset < missing.length; offset += 50) {
      if (target.deletedAt) return;
      const batch = missing.slice(offset, offset + 50);
      const requested = new Set(batch.map(item => item.id));
      if(stopOutline)throw new Error('章节整理已停止，进度已保存。');
      const result=await ask(buildChapterAssignmentPrompt(context, assigned, batch), true,{contract:'chapter-assignments',reasoning:false,maxTokens:6000});
      if(!target.documentKind&&['textbook','paper','report','other'].includes(result.documentKind))target.documentKind=result.documentKind;
      const proposals=chapterAssignmentProposals(context,result,requested);
      for (const [id, title] of proposals) if (title) assigned.set(id, title);
    }
  }
  const preserved=new Set(completeChapterAssignments(context,assigned));
  const groups = [];
  for (const item of context) {
    const {title,unitTitle}=assigned.get(item.id);
    const previous=groups.at(-1);
    if(previous?.title===title&&previous.unitTitle===unitTitle&&!preserved.has(item.id)&&!preserved.has(previous.ids.at(-1)))previous.ids.push(item.id);
    else groups.push({title,unitTitle,ids:[item.id]});
  }
  if (target.deletedAt) return;
  const chapters = groups.map(group => {
    const units = [];
    const lessons = [];
    const members = group.ids.map(id => original[id - 1]);
    for (const chapter of members) {
      const offset = units.length;
      units.push(...chapter.units || []);
      lessons.push(...chapter.lessons.map(lesson => ({
        ...lesson,
        ...(Number.isInteger(lesson.start) && { start: lesson.start + offset, end: lesson.end + offset }),
        ...(lesson.sourceRanges&&{sourceRanges:lesson.sourceRanges.map(range=>({...range,start:range.start+offset,end:range.end+offset}))}),
        ...(lesson.sourceAnchors&&{sourceAnchors:lesson.sourceAnchors.map(anchor=>({...anchor,start:anchor.start+offset,end:anchor.end+offset}))}),
      })));
    }
    return { title: group.title.trim(),unitTitle:group.unitTitle, units, lessons,
      skipped: members.every(chapter => chapter.skipped),
      needsKnowledgeRefresh: members.some(chapter => !chapter.skipped && !chapter.lessons.length),
    };
  });
  rememberOutline(target,{at:Date.now(),chapters:original});
  target.chapters = chapters;
  target.preservedOutlineBlocks=[...preserved].map(id=>({index:id,title:original[id-1].title}));
  target.structureVersion = 2;
  target.chapterRulesVersion = RULESET_VERSION;
  await save(target);
  if (book === target) {
    chapterIndex = lessonIndex = 0;
    render();
  }
}

async function generateChapter(target,chapter,unit) {
  if(taskClient){await submitBackground('knowledge',target,{...backgroundInput(target,chapter),unitId:unit.id});return false;}
  while(chapterTask){
    if(chapterTask.chapter===chapter&&chapterTask.unitId===unit.id)return chapterTask.promise;
    const previous=chapterTask;previous.cancelled=true;previous.abort.abort();await previous.promise.catch(()=>{});
  }
  const state=readingUnitState(chapter,unit,{create:true});
  const request=createStudyAsk();
  const record={target,chapter,unitId:unit.id,abort:new AbortController(),cancelled:false};chapterTask=record;
  state.knowledgeProgress={...flowState(0),chapterTitle:unit.title};state.processing=true;chapter.processing=true;
  record.promise=(async()=>{
    try{
      const done=await generateReadingUnitKnowledge({target,chapter,unit,save,
        ask:(prompt,json,options)=>request(prompt,json,{...options,signal:record.abort.signal}),
        onProgress:value=>{if(!record.cancelled)advanceFlow(state.knowledgeProgress,0,{status:'running',detail:value});},
        onUpdate:()=>{if(book===target)render();},shouldStop:()=>record.cancelled||Boolean(target.deletedAt),
      });
      if(record.cancelled||!done)return false;
      advanceFlow(state.knowledgeProgress,0,{status:'complete',detail:'知识点已就绪，选择后可生成详解'});delete state.error;return true;
    }catch(error){
      if(!record.cancelled){state.error=error.message;advanceFlow(state.knowledgeProgress,state.knowledgeProgress.stage,{status:'error',detail:error.message});}return false;
    }finally{
      if(record.cancelled)advanceFlow(state.knowledgeProgress,state.knowledgeProgress.stage,{status:'paused',detail:'当前分析已暂停，进度已保存'});
      delete state.processing;delete chapter.processing;
      try{await save(target);}finally{if(chapterTask===record)chapterTask=null;if(book===target)render();}
    }
  })();paintWorkflows();if(book===target)render();return record.promise;
}
async function startChapterStudy(target,chapter,{resume=false,restart=false}={}) {
  if(!chapter||target.deletedAt)return;
  if(target.structureVersion!==2){await makeOutline(target);return;}
  const unit=currentReadingUnit();if(!unit||book!==target||book.chapters[chapterIndex]!==chapter)return;
  const state=readingUnitState(chapter,unit,{create:true}),points=readingUnitLessons(chapter,unit);
  if(state.processing)return;
  if(chapterLectureBusy(target,chapter))throw Error('本章讲解仍在生成，完成或暂停后再重新整理知识点。');
  if(state.knowledgeTitleError&&points.length&&!state.error)state.knowledgeProgress={...flowState(0,'complete'),detail:'知识点已就绪，选择后可生成详解'};
  delete state.knowledgeTitleError;
  const serial=++selectionSerial;
  if(restart){
    if(state===chapter){delete chapter.knowledgeDraft;delete chapter.knowledgeIntegrationDraft;chapter.needsKnowledgeRefresh=true;}
    else{if(state.workingChapter)rememberBackup(state,'draftHistory',state.workingChapter);delete state.workingChapter;state.needsKnowledgeRefresh=true;}
  }
  if(!points.length||state.needsKnowledgeRefresh||state.workingChapter||state.knowledgeDraft||state.error){
    if(!await generateChapter(target,chapter,unit))return;delete state.needsKnowledgeRefresh;
  }
  if(serial!==selectionSerial||book!==target||target.chapters[chapterIndex]!==chapter||currentReadingUnit()?.id!==unit.id)return;
  state.knowledgeProgress||={...flowState(0,'complete'),detail:'知识点已就绪，选择后可生成详解'};
  await save(target);render();
}


function readingUnitNoun(unit){const title=unit?.title||'';return /第\s*[\d一二三四五六七八九十]+\s*[课課]|^lesson\b/i.test(title)?'本课':/第.*[节節]|^§?\s*\d+\.\d+|^section\b/i.test(title)?'本节':'本章';}
function currentReadingUnit(){
  const chapter=book.chapters[chapterIndex];if(!chapter)return undefined;
  const units=chapterReadingUnits(chapter),lesson=chapter.lessons[lessonIndex];
  return lesson?readingUnitForLesson(chapter,lesson):units.find(unit=>unit.id===selectedReadingUnitId)||units[0];
}
function selectChapter(index,unitId) {
  if(busy||outlining)return;
  selectionSerial++;
  const chapter=book.chapters[index],unit=chapterReadingUnits(chapter).find(unit=>unit.id===unitId)||chapterReadingUnits(chapter)[0];
  chapterIndex=index;lessonIndex=-1;selectedReadingUnitId=unit?.id||null;studyMode='lesson';
  revealDirectorySelection=true;
  if(workspacePrefs.resume){book.readingPosition={chapter:index,lesson:-1,readingUnitId:selectedReadingUnitId};void save(book).catch(error=>status(error.message));}
  status('');render();window.scrollTo(0,0);
}

async function makeLesson(regenerate = false, { restart = false } = {}) {
  const target = book;
  const language = target.explanationLanguage || 'zh';
  const chapter = target.chapters[chapterIndex];
  const lesson = chapter.lessons[lessonIndex];
  if(!lesson||readingUnitState(chapter,readingUnitForLesson(chapter,lesson))?.processing)return;
  if (lessonText(lesson) && !regenerate && !lesson.explanationDrafts?.[language]) return;
  return beginLessonExplanation(target,chapter,lesson,language,{restart});
}

function refreshLesson(target,chapter,lesson,{duringGeneration=false}={}) {
  if(busy&&!duringGeneration||book!==target||target.chapters[chapterIndex]!==chapter||chapter.lessons[lessonIndex]!==lesson)return;
  const surfaces=[document.scrollingElement,byId('outline'),byId('lesson').closest('.reading')].filter(Boolean);
  const positions=surfaces.map(element=>element.scrollTop);
  if(!duringGeneration||!paintStreamingLesson(target,chapter,lesson))render();surfaces.forEach((element,index)=>{element.scrollTop=positions[index];});
}

let streamRenderState=null;
function resetStreamRendering(){if(streamRenderState)clearTimeout(streamRenderState.timer);streamRenderState=null;}
function paintStreamingLesson(target,chapter,lesson){
  const language=target.explanationLanguage||'zh',draft=lesson?.explanationDrafts?.[language];
  if(view!=='reader'||studyMode!=='lesson'||!backgroundModule?.updateStreamBlocks||!draft?.partialDraft||draft.publishedAt||['paused','error','needs_review'].includes(draft.state))return false;
  const article=byId('lesson'),text=withoutLessonSelfTests(stableStreamingText(draft.partialDraft));
  let state=streamRenderState;
  if(!state||state.lesson!==lesson||state.language!==language||state.book!==target||!state.host.isConnected){
    resetStreamRendering();stopSectionTracking();const followups=[...article.querySelectorAll(':scope>.followup-answer')];for(const node of followups)node.remove();article.replaceChildren();
    const notice=document.createElement('p');notice.className='lecture-stream-status';notice.setAttribute('role','status');notice.textContent='正在写讲解 · 可以先阅读，内容持续更新';
    const host=document.createElement('div');host.className='reader-stream-prose';article.append(notice,host,...followups);article.dataset.streaming='true';article.lang=language==='en'?'en':'zh-CN';
    state=streamRenderState={book:target,chapter,lesson,language,host,records:[],text:null,links:'',nav:'',lastPaint:0,timer:null};
  }
  paintWorkflows();if(state.text===text)return true;
  if(Date.now()-state.lastPaint<200){if(!state.timer)state.timer=setTimeout(()=>{state.timer=null;if(streamRenderState===state&&book===target&&currentAnnotationLesson()===lesson)refreshLesson(target,chapter,lesson,{duringGeneration:true});},200-(Date.now()-state.lastPaint));return true;}
  clearTimeout(state.timer);state.timer=null;state.lastPaint=Date.now();state.text=text;
  const math=protectMathSource(text),tokens=marked.lexer(math.source),links=JSON.stringify(tokens.links||{}),pattern=new RegExp(math.prefix+'(\\d+)TOKEN','g');
  if(state.links!==links){for(const record of [...state.records].reverse())record.node.remove();state.records=[];state.links=links;}
  const parts=tokens.filter(token=>token.type!=='space'&&token.type!=='def').map(token=>({token,key:token.type+'\0'+token.raw.replace(pattern,(_raw,index)=>math.formulas[index]??_raw)}));
  state.records=backgroundModule.updateStreamBlocks(state.records,parts,{remove:record=>record.node.remove(),create:({token},previous)=>{
    const node=document.createElement('div'),single=[token];single.links=tokens.links;node.innerHTML=purifier.sanitize(marked.parser(single));restoreMathSource(node,math);
    for(const heading of node.querySelectorAll('h1')){const replacement=document.createElement('h2');replacement.append(...heading.childNodes);heading.replaceWith(replacement);}
    for(const heading of node.querySelectorAll('h2,h3')){heading.dataset.label=heading.textContent;const label=heading.textContent;if(/误区|易错|注意|pitfalls?|caution/i.test(label))heading.dataset.tone='caution';else if(/例题|示例|例子|examples?/i.test(label))heading.dataset.tone='example';else if(/定义|定理|核心概念|definition|theorem/i.test(label))heading.dataset.tone='key';}
    for(const paragraph of node.querySelectorAll('p')){const lead=paragraph.firstElementChild;if(lead?.tagName==='STRONG'&&paragraph.firstChild===lead&&/^(?:定义|定理|关键结论|核心结论|注意|易错点|例题|Definition|Theorem|Key takeaway|Caution|Example)(?:[：:\s\d（(]|$)/i.test(lead.textContent.trim()))paragraph.classList.add('lesson-callout');}
    renderTitleMath(node);const heading=node.querySelector(':scope>h2');
    if(token.type==='heading'&&heading){const section=document.createElement('section');section.className='lesson-section';section.dataset.tone=heading.dataset.tone||'default';const body=document.createElement('div');body.className='lesson-section-body';section.append(heading,body);state.host.append(section);return {node:section,parent:body};}
    node.className='reader-prose-block';const parent=previous.at(-1)?.parent||state.host;parent.append(node);return {node,parent};
  }});
  const headings=[...state.host.querySelectorAll('h2')],navSignature=JSON.stringify(headings.map(heading=>heading.dataset.label||heading.textContent));
  if(state.nav!==navSignature){state.nav=navSignature;stopSectionTracking();const nav=byId('section-nav');nav.replaceChildren();for(const [index,heading]of headings.entries()){heading.id='lesson-section-'+index;const link=document.createElement('a');link.href='#'+heading.id;link.textContent=heading.dataset.label||heading.textContent;renderTitleMath(link);link.onclick=event=>{event.preventDefault();heading.scrollIntoView({behavior:'smooth',block:'start'});};nav.append(link);}if(!headings.length)nav.append(emptyMessage('讲解标题生成后显示本节导航。'));stopSectionTracking=trackLessonSections(article,nav);}
  if(lesson.annotations?.some(annotation=>!annotation.deletedAt))paintAnnotationHighlights();
  syncFollowupComposer();return true;
}

async function beginLessonExplanation(target,chapter,lesson,language,{restart=false}={}) {
  if(taskClient){
    const reviewJob=!restart&&target===book&&currentReviewJob(lesson,language);if(reviewJob&&lessonText(lesson)){if(['queued','running'].includes(reviewJob.status))return;if(['error','waiting','cancelled'].includes(reviewJob.status)){await taskClient.retry(reviewJob.id,key);return;}}
    const input=backgroundInput(target,chapter,lesson,language);
    if(taskClient.matching('explanation',input))return;
    await submitBackground('explanation',target,{...input,restart});return {status:'queued'};
  }
  let jobs=explanationJobs.get(lesson);
  if(!jobs)explanationJobs.set(lesson,jobs=new Map());
  if(jobs.has(language)&&!restart)return;
  if(restart)jobs.get(language)?.abort?.abort();
  const record={abort:new AbortController()};jobs.set(language,record);let published=false,lastStreamPaint=0;
  const connection={...aiConfig,key:aiConfig.profileId?'':key},request=(prompt,json,options)=>ask(prompt,json,{...options,connection});
  const flow=activateLessonFlow(target,chapter,lesson,language);
  advanceFlow(flow,restart?0:flow.stage,{status:'running',detail:restart?'正在准备重新讲解':'正在准备生成详解'});
  const current=()=>jobs.get(language)===record&&!target.deletedAt;
  const pages = sourcePages(knowledgeSourceUnits(chapter, lesson));
  const figures = pages.flatMap(page => target.figureCatalog?.[page]?.ids || [])
    .map(id => target.figureAssets?.[id]).filter(Boolean);
  refreshLesson(target,chapter,lesson,{duringGeneration:true});
  try {
  const result = await generateExplanation({
    target, chapter, lesson, language, figures, restart, ask:(prompt,json,options)=>request(prompt,json,{...options,signal:record.abort.signal}), save, deferReview:true,
    shouldStop:()=>!current(),
    onStage:stage=>{
      if(!current())return;
      const index=['needs_review','error'].includes(stage)?flow.stage:stage==='drafting'?1:/audit|review|patch/.test(stage)?2:0;
      updateLessonFlow(target,chapter,lesson,language,index,{status:stage==='needs_review'||stage==='error'?'error':'running'});
    },
    onProgress:value=>{if(current())updateLessonFlow(target,chapter,lesson,language,flow.stage,{detail:value.replace(/ · 本步已用 \d+ 秒$/,'')});},
    onStream:text=>{if(current()&&Date.now()-lastStreamPaint>180){lastStreamPaint=Date.now();updateLessonFlow(target,chapter,lesson,language,1,{status:'running',detail:'讲解持续输出 · 已收到 '+text.length+' 字符'});refreshLesson(target,chapter,lesson,{duringGeneration:true});}},
    onUpdate:event=>{
      if(!current())return;
      published=true;
      updateLessonFlow(target,chapter,lesson,language,2,{status:event.status==='complete'?'complete':['error','needs_review'].includes(event.status)?'error':'running',detail:event.status==='complete'?'本知识点讲解与后台核查已完成':event.status==='reviewing'?'讲解已可阅读，正在后台核查关键内容':'讲解已保留，可继续后台核查'});
      if(restart)delete lesson.figureError;
      refreshLesson(target,chapter,lesson);
      startFigureSupplement(target,chapter,lesson,language);
    },
    settings: { profileId:connection.profileId,endpoint:connection.endpoint,model:connection.model,reviewModel:connection.reviewModel||connection.model },
    readPages: pages => readPdfPageImages(target, pages, sourceStorage),
    ...((/\.pdf$/i.test(target.sourceFilename||'') || pages.length) && {
      readTextPages: (requested,cached) => readPdfTextEvidence(target,requested,sourceStorage,{cached}),
    }),
  });
  if(result.background){
    record.background=result.background;
    void result.background.catch(()=>{}).finally(()=>{
      if(!current())return;
      jobs.delete(language);refreshLesson(target,chapter,lesson);
    });
  }else{
    if(current()){jobs.delete(language);refreshLesson(target,chapter,lesson);}
  }
  return result;
  }catch(error){if(current()){jobs.delete(language);updateLessonFlow(target,chapter,lesson,language,flow.stage,{status:'error',detail:error.message});await save(target);refreshLesson(target,chapter,lesson);}throw error;}
}

async function supplementFigures(target, chapter, lesson, { language = target.explanationLanguage || 'zh', pages, expected, expectedPublication } = {}) {
  if(taskClient){await submitBackground('figures',target,backgroundInput(target,chapter,lesson,language));return;}
  const automatic=expected!==undefined;
  const request=createStudyAsk();
  const original = lesson.texts?.[language] || (language === 'zh' ? lesson.text : '') || '';
  expected??=original;expectedPublication??=lesson.explanationReviews?.[language]?.publicationId;
  const stillCurrent = () => !target.deletedAt && target.chapters.includes(chapter) && chapter.lessons.includes(lesson) &&
    ((lesson.texts?.[language]||(language==='zh'?lesson.text:'')) === expected && lesson.explanationReviews?.[language]?.publicationId === expectedPublication);
  if (!stillCurrent()) return;
  const figures = await prepareTextbookFigures({
    target, pages: pages || lesson.figureRequests?.[language] || sourcePages(knowledgeSourceUnits(chapter, lesson)),
    readSource: sourceStorage, ask:request, save, onProgress: automatic ? () => {} : status,
  });
  if (!stillCurrent()) return;
  let placements=[];
  if (figures.length) {
    if (!automatic) status('正在选择与讲解相关的教材插图…');
    let offset = 0;
    const blocks = [];
    for (const token of marked.lexer(original)) {
      offset += token.raw.length;
      if (token.type !== 'space') blocks.push({ text: token.raw, end: offset });
    }
    const result = await request(buildFigurePlacementPrompt(blocks, figures), true,{contract:'figure-placement',reasoning:false,maxTokens:2000,timeoutMs:30000});
    insertFigureReferences(original,blocks,result,figures);
    placements=result.placements;
  }
  if (!stillCurrent()) return;
  // Keep illustrations separate from canonical prose. Review patches retain
  // their paragraph IDs and a stale figure job cannot overwrite corrected text.
  lesson.figureLayouts||={};lesson.figureLayouts[language]={text:original,placements};
  lesson.figureIds = [...new Set([...(lesson.figureIds||[]),...figures.map(figure => figure.id)])];
  delete lesson.figureError;
  if (lesson.figureRequests) delete lesson.figureRequests[language];
  await save(target);
}

function startFigureSupplement(target, chapter, lesson, language) {
  if(taskClient)return;
  const pages = lesson.figureRequests?.[language];
  const expected = lesson.texts?.[language];
  const expectedPublication = lesson.explanationReviews?.[language]?.publicationId;
  if (!pages?.length || !expected || lesson.figureError || target.deletedAt) return;
  if(lesson.figureLayouts?.[language]?.text===expected)return;
  let jobs = figureJobs.get(lesson);
  if (!jobs) figureJobs.set(lesson, jobs = new Set());
  if (jobs.has(language)) return;
  jobs.add(language);
  lesson.figurePending ||= {};
  lesson.figurePending[language] = true;
  const refresh = () => {
    if (busy || book !== target || target.chapters[chapterIndex] !== chapter || chapter.lessons[lessonIndex] !== lesson) return;
    const surfaces = [document.scrollingElement, byId('outline'), byId('lesson').closest('.reading')].filter(Boolean);
    const positions = surfaces.map(element => element.scrollTop);
    render();
    surfaces.forEach((element, index) => { element.scrollTop = positions[index]; });
  };
  void (async () => {
    try {
      await save(target);
      await supplementFigures(target, chapter, lesson, { language, pages, expected, expectedPublication });
    } catch (error) {
      if (lesson.texts?.[language] === expected && !target.deletedAt) lesson.figureError = error.message;
    } finally {
      delete lesson.figurePending[language];
      jobs.delete(language);
      if (!target.deletedAt) await save(target).catch(() => {});
      refresh();
      if(!target.deletedAt&&lesson.texts?.[language]!==expected)startFigureSupplement(target,chapter,lesson,language);
    }
  })();
}

function status(value) {
  message = value;
  byId('status').textContent = value;
  byId('status').hidden = !value;
  byId('shelf-status').textContent = value;
  byId('shelf-status').hidden = !value;
  byId('home-status').textContent = value;
  byId('home-status').hidden = !value;
}

async function run(operation) {
  if (busy) return;
  busy = true;
  status('');
  render();
  try {
    await operation();
    status('');
  } catch (error) {
    status(error.message);
  } finally {
    busy = false;
    render();
  }
}

// Study generators own their task state. Waiting for an AI response must not
// disable navigation or controls belonging to another section or knowledge point.
async function runStudyAction(operation) {
  try { return await operation(); }
  catch (error) { status(error.message); }
}

function button(label, handler, primary = false) {
  const element = document.createElement('button');
  element.textContent = label;
  element.disabled = busy;
  if (primary) element.className = 'primary';
  element.onclick = handler;
  return element;
}

function selectLesson(chapter, lesson,{mode='lesson'}={}) {
  selectionSerial++;
  chapterIndex = chapter;
  lessonIndex = lesson;
  selectedReadingUnitId=readingUnitForLesson(book.chapters[chapter],book.chapters[chapter]?.lessons[lesson])?.id||null;
  revealDirectorySelection=true;
  studyMode=mode==='exercise'?'exercise':'lesson';
  const selected=book.chapters[chapter]?.lessons[lesson];
  if(selected)activateLessonFlow(book,book.chapters[chapter],selected);
  recordStudy('points', 1);
  recordLessonReading(book.chapters[chapter]?.lessons[lesson],book.explanationLanguage||'zh');
  if (workspacePrefs.resume && book.id !== 'demo') {
    book.readingPosition = {chapter, lesson,readingUnitId:selectedReadingUnitId};
    void save(book).catch(error => status(error.message));
  }
  status('');
  render();
  window.scrollTo(0, 0);
}

let previewIdentity = '';
async function updateSourcePreview(chapter, lesson) {
  const target = book;
  const container = byId('source-preview');
  const language=book.explanationLanguage||'zh';
  const anchors=lesson?.explanationReviews?.[language]?.sourceAnchors?.length?lesson.explanationReviews[language].sourceAnchors:lesson?.sourceAnchors;
  const resolved=resolveSourceAnchors(chapter?.units||[],anchors);
  const precise=resolved.spans.length&&!resolved.invalid.length;
  const unit=currentReadingUnit();
  const material=lesson||unit&&{start:unit.start,end:unit.end,sourceRanges:[{start:unit.start,end:unit.end}]};
  const raw=chapter?knowledgeSourceUnits(chapter,precise?{...material,sourceAnchors:anchors}:material).join('\n'):'';
  const page = Number(raw.match(/PDF\s*第\s*(\d+)\s*页/)?.[1]);
  const identity = target.id + ':' + chapterIndex + ':' + lessonIndex+':'+language+':'+JSON.stringify(anchors||[])+':'+(lesson?'point':unit?.id||'');
  if (previewIdentity === identity) return;
  previewIdentity = identity;
  previewRenderTask?.cancel();previewRenderTask=undefined;
  container.replaceChildren();
  const note = document.createElement('p');
  note.textContent = page ? 'PDF 第 ' + page + ' 页' : '本知识点暂未关联 PDF 页码。';
  container.append(note);
  if(lesson){
    const boundary=document.createElement('details');boundary.className='source-boundary';
    const summary=document.createElement('summary');summary.textContent=precise?'原文范围（已定位）':'原文范围（页内起止待确认）';boundary.append(summary);
    if(precise)for(const span of resolved.spans){
      const description=document.createElement('p');description.textContent='从“'+span.startQuote.replace(/\s+/g,' ')+'” 至“'+span.endQuote.replace(/\s+/g,' ')+'”';boundary.append(description);
    }
    else{const description=document.createElement('p');description.textContent='当前保留的是原文片段范围，生成讲解时会核对正文起止。';boundary.append(description);}
    container.append(boundary);
  }
  if (!page) return;
  try {
    const imageKey=target.id+':'+page;
    let dataUrl=sourcePreviewImages.get(imageKey);
    const pdf=dataUrl?null:await readerPdfDocument(target.id);
    if ((!pdf&&!dataUrl) || identity !== previewIdentity) {
      if (!pdf&&!dataUrl) {
        note.textContent += ' · 原 PDF 未关联';
        const link = document.createElement('span');
        link.className = 'missing-source';
        link.textContent = '点击关联原 PDF';
        link.tabIndex = 0;
        link.setAttribute('role','button');
        link.onclick = () => run(() => showSourcePage(page));
        link.onkeydown = event => { if(event.key==='Enter') link.click(); };
        container.prepend(link);
      }
      return;
    }
    if(!dataUrl){let original,canvas,task;try{
      await keepSectionDirectory(target,pdf);
      if (page > pdf.numPages) return;
      original = await pdf.getPage(page);if(identity!==previewIdentity)return;
      const viewport = original.getViewport({scale:.65});
      canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      task=original.render({canvasContext:canvas.getContext('2d'),viewport,background:'#ffffff'});previewRenderTask=task;await task.promise;
      if (identity !== previewIdentity) return;
      dataUrl=canvas.toDataURL('image/jpeg',.9);sourcePreviewImages.set(imageKey,dataUrl);while(sourcePreviewImages.size>6)sourcePreviewImages.delete(sourcePreviewImages.keys().next().value);
      await refreshExistingBookThumbnail(pdf,target);
    }finally{if(previewRenderTask===task)previewRenderTask=undefined;if(canvas)canvas.width=canvas.height=0;original?.cleanup();}}
    if(identity!==previewIdentity)return;
      const image = document.createElement('img');
      image.src = dataUrl;
      image.alt = 'PDF 第 ' + page + ' 页原文预览';
      image.tabIndex = 0;
      image.setAttribute('role','button');
      image.setAttribute('aria-label','打开原文，从 PDF 第 '+page+' 页开始');
      image.onclick = () => run(() => showSourcePage(page));
      image.onkeydown = event => { if(event.key==='Enter' || event.key===' ') {event.preventDefault();image.click();} };
      container.prepend(image);
  } catch(error) {
    if (identity === previewIdentity&&error.name!=='AbortError'&&error.name!=='RenderingCancelledException') note.textContent = '原页预览暂时无法加载，请重新打开知识点重试。';
  }
}

function updateDirectoryToggle(){
  const control=byId('collapse-directory'),query=byId('knowledge-search').value.trim(),expansion=query?directorySearchExpansion:directoryExpansion;
  const visible=query?new Set([...byId('outline').querySelectorAll('[data-expansion-key]')].map(element=>element.dataset.expansionKey)):null;
  const entries=visible?directoryEntries.filter(entry=>visible.has(entry.key)):directoryEntries;
  const allOpen=entries.length>0&&entries.every(entry=>expansion.has(entry.key)?expansion.get(entry.key):query||entry.selected);
  control.textContent=allOpen?'收起全部':'展开全部';control.dataset.action=allOpen?'collapse':'expand';control.disabled=!entries.length;control.setAttribute('aria-expanded',String(allOpen));
}
function renderReadingDirectory(){
  const outline = byId('outline');
  const outlineScroll=outline.scrollTop;
  outline.replaceChildren();
  const flat = [];
  const query = byId('knowledge-search').value.trim().toLowerCase();
  const chosenUnit=currentReadingUnit();
  const directory=learningDirectory(book),expansion=query?directorySearchExpansion:directoryExpansion;
  const reveal=revealDirectorySelection;revealDirectorySelection=false;
  const expansionKey=key=>book.id+'\0'+key;
  const expanded=(key,selected)=>{
    key=expansionKey(key);
    if(reveal&&selected){expansion.set(key,true);if(query)directoryExpansion.set(key,true);}
    return expansion.has(key)?expansion.get(key):!!query||selected;
  };
  directoryEntries=directory.flatMap(entry=>{
    const leaves=entry.children||[entry],selected=leaf=>leaf.chapterIndex===chapterIndex&&leaf.unit.id===chosenUnit?.id;
    return [...(entry.children?[{key:expansionKey('chapter:'+entry.id+':'+entry.children[0].chapterIndex),selected:entry.children.some(selected)}]:[]),...leaves.map(leaf=>({key:expansionKey('section:'+leaf.chapterIndex+':'+leaf.unit.id),selected:selected(leaf)}))];
  });
  for(const [index,chapter]of book.chapters.entries())if(!chapter.skipped&&!excludedChapter(chapter))for(const [position,lesson]of chapter.lessons.entries())flat.push([index,position,lesson.title]);
  const makeLeaf=(entry,parent='')=>{
    const chapter=book.chapters[entry.chapterIndex],points=readingUnitLessons(chapter,entry.unit);
    const scopeMatches=!query||[parent,entry.title].some(title=>title.toLowerCase().includes(query));
    const shown=scopeMatches?points:points.filter(({lesson})=>lesson.title.toLowerCase().includes(query));
    if(!scopeMatches&&!shown.length)return null;
    const key='section:'+entry.chapterIndex+':'+entry.unit.id,selected=entry.chapterIndex===chapterIndex&&entry.unit.id===chosenUnit?.id;
    const unit=document.createElement('div');unit.className='directory-unit';unit.dataset.expansionKey=expansionKey(key);
    unit.dataset.selected=String(selected);
    const row=document.createElement('div');row.className='directory-unit-heading';
    const toggle=button('',()=>setOpen(toggle.getAttribute('aria-expanded')!=='true'));toggle.className='directory-toggle';toggle.append(uiIcon('chevron'));
    const item=button('',()=>selectChapter(entry.chapterIndex,entry.unit.id));item.className='directory-leaf';item.dataset.readingUnitId=entry.unit.id;
    const label=document.createElement('span');label.className='directory-label';label.textContent=entry.title;
    const count=document.createElement('small');count.className='directory-count';count.textContent=points.length;count.setAttribute('aria-hidden','true');item.append(label,count);
    item.setAttribute('aria-label','学习章节：'+entry.title);item.title=[parent,entry.title].filter(Boolean).join(' / ');
    if(selected)item.dataset.selected='true';
    if(/[ぁ-ゖァ-ヺ]/u.test(entry.title))item.lang='ja';renderTitleMath(label);
    const list=document.createElement('div');list.className='directory-points';list.id='directory-points-'+entry.chapterIndex+'-'+entry.unit.start;
    toggle.setAttribute('aria-controls',list.id);
    function setOpen(open){
      unit.dataset.open=String(open);list.hidden=!open;toggle.setAttribute('aria-expanded',String(open));toggle.setAttribute('aria-label',(open?'收起':'展开')+'：'+entry.title);
      if(open&&!list.childNodes.length)populatePoints();
      expansion.set(expansionKey(key),open);updateDirectoryToggle();
    }
    const isOpen=expanded(key,selected);unit.dataset.open=String(isOpen);list.hidden=!isOpen;
    toggle.setAttribute('aria-expanded',String(isOpen));toggle.setAttribute('aria-label',(isOpen?'收起':'展开')+'：'+entry.title);
    function populatePoints(){
      const language=book.explanationLanguage||'zh';
      for(const {lesson:point,index}of shown){
        const control=button('',()=>{selectLesson(entry.chapterIndex,index);byId('outline').querySelector('.directory-point[aria-current]')?.focus({preventScroll:true});});control.className='directory-point';control.dataset.chapterIndex=entry.chapterIndex;control.dataset.lessonIndex=index;
        control.setAttribute('aria-label','学习知识点：'+point.title);control.title=point.title;
        const title=document.createElement('span');title.className='directory-label';title.textContent=point.title;renderTitleMath(title);control.append(title);
        if(/[ぁ-ゖァ-ヺ]/u.test(point.title))control.lang='ja';
        const state=document.createElement('small');state.className='directory-point-state';
        if(entry.chapterIndex===chapterIndex&&index===lessonIndex){control.setAttribute('aria-current','page');state.textContent='当前';}
        else if(explanationJobs.get(point)?.has(language)){state.textContent='生成中';}
        else if(!lessonText(point)){state.textContent=point.explanationDrafts?.[language]?'待继续':'未生成';state.classList.add('pending');}
        else if(point.readingRecords?.[language]?.openedAt){state.append(uiIcon('check'));state.setAttribute('aria-label','曾打开阅读');state.title='曾打开阅读';}
        if(state.childNodes.length)control.append(state);
        list.append(control);
      }
      if(!points.length){const empty=document.createElement('p');empty.className='directory-empty';empty.textContent='尚未生成知识点';list.append(empty);}
    }
    if(isOpen)populatePoints();
    row.append(toggle,item);unit.append(row,list);return unit;
  };
  for(const entry of directory){
    if(!entry.children){const leaf=makeLeaf(entry);if(leaf)outline.append(leaf);continue;}
    let leaves=query?entry.children.map(child=>makeLeaf(child,entry.title)).filter(Boolean):null;
    if(query&&!leaves.length)continue;
    const details=document.createElement('details');details.className='directory-group';details.dataset.index=entry.id;
    const key=expansionKey('chapter:'+entry.id+':'+entry.children[0].chapterIndex);details.dataset.expansionKey=key;
    const selected=entry.children.some(child=>child.chapterIndex===chapterIndex&&child.unit.id===chosenUnit?.id);
    details.open=expanded('chapter:'+entry.id+':'+entry.children[0].chapterIndex,selected);
    const populate=()=>{if(leaves===null){leaves=entry.children.map(child=>makeLeaf(child,entry.title)).filter(Boolean);details.append(...leaves);}};
    details.ontoggle=()=>{if(!details.isConnected)return;if(details.open)populate();expansion.set(key,details.open);updateDirectoryToggle();};
    const summary=document.createElement('summary');summary.append(uiIcon('chevron'));const title=document.createElement('span');title.textContent=entry.title;summary.append(title);summary.title=entry.title;renderTitleMath(title);
    details.append(summary);if(leaves)details.append(...leaves);else if(details.open)populate();outline.append(details);
  }
  updateDirectoryToggle();
  outline.scrollTop=outlineScroll;
  if(reveal)requestAnimationFrame(()=>{
    const current=outline.querySelector('.directory-point[aria-current]')||outline.querySelector('.directory-leaf[data-selected]');
    if(!current||!outline.getClientRects().length)return;
    const bounds=outline.getBoundingClientRect(),rect=current.getBoundingClientRect();
    if(rect.top<bounds.top+8)outline.scrollTop-=bounds.top+8-rect.top;
    else if(rect.bottom>bounds.bottom-8)outline.scrollTop+=rect.bottom-bounds.bottom+8;
  });
  return flat;
}
function render() {
  resetStreamRendering();
  readerNeedsRender=true;
  if(view==='reader'&&bookSync&&!bookSync.isReadable(book)){void showView('reader');return;}
  // A background result must never typeset a hidden reader or rebuild another
  // page. The next visit to the reader renders the latest saved state once.
  if(view!=='reader'){
    if(view==='shelf')renderShelf();
    else if(view==='home')renderHome();
    paintWorkflows();return;
  }
  readerNeedsRender=false;
  if (book.chapters[chapterIndex] && (excludedChapter(book.chapters[chapterIndex]) || book.chapters[chapterIndex].skipped)) {
    const next = book.chapters.findIndex(chapter => !excludedChapter(chapter) && !chapter.skipped);
    chapterIndex = next >= 0 ? next : 0;
    lessonIndex = 0;
  }
  const select = byId('books');
  select.replaceChildren(...books.map(item => new Option(item.name, item.id)));
  select.value = book.id;
  select.disabled = busy;
  byId('import').disabled = busy;
  byId('current-book-name').textContent = book.name;
  byId('cover-title').textContent = book.name;
  displayBookThumbnail(document.querySelector('#reader .mini-cover'),book);
  const flat=renderReadingDirectory(),query=byId('knowledge-search').value.trim().toLowerCase();
  const chapter = book.chapters[chapterIndex];
  const lesson = chapter?.lessons[lessonIndex];
  byId('mode-lesson').onclick = () => { studyMode = 'lesson'; render(); };
  byId('mode-exercise').onclick = () => { studyMode = 'exercise'; render(); };
  byId('mode-lesson').classList.toggle('selected',studyMode==='lesson');
  byId('mode-exercise').classList.toggle('selected',studyMode==='exercise');
  byId('exercise-panel').hidden = studyMode!=='exercise';
  byId('lesson').hidden = studyMode!=='lesson';
  if(studyMode==='exercise'){
    const target=book;
    renderExercises({container:byId('exercise-panel'),book:target,chapter,lesson,run,ask,save,busy,recordStudy,
      reviewInBackground:initialBackground?.capabilities?.exerciseReviews?async input=>{const job=await submitBackground('exercise-grade',target,{...backgroundInput(target,chapter,lesson,input.language),...input});const result=await taskClient.wait(job.id);if(result.status!=='complete')throw Error(result.error||result.detail||'评阅未完成，作答已保留。');}:undefined,
      pendingReview:(index,language,signature)=>taskClient?[...taskClient.jobs.values()].filter(job=>job.kind==='exercise-grade'&&job.bookId===target.id&&job.chapterIndex===target.chapters.indexOf(chapter)&&job.lessonIndex===chapter.lessons.indexOf(lesson)&&job.language===language&&job.questionIndex===index&&job.exerciseSignature===signature).at(-1):null,
      onUpdate:()=>{paintAIAvailability();refreshLesson(target,chapter,lesson,{duringGeneration:true});}});
  }
  const readingUnit=currentReadingUnit();const unitState=readingUnitState(chapter,readingUnit);
  const unitPoints=chapter&&readingUnit?readingUnitLessons(chapter,readingUnit):[];
  byId('location').textContent = [book.name, lesson && (readingUnit?.title||chapter.title)].filter(Boolean).join('　/　');
  byId('title').textContent=lesson?.title||readingUnit?.title||chapter?.title||book.name;
  byId('back-unit').hidden=!lesson;byId('back-unit').textContent='‹ 返回'+readingUnitNoun(readingUnit)+'知识点';byId('back-unit').onclick=()=>selectChapter(chapterIndex,readingUnit?.id);
  byId('study-mode').hidden=!lesson;
  renderTitleMath(byId('title'));
  const breadcrumb = byId('reader-breadcrumb');
  breadcrumb.replaceChildren();
  for (const label of [...new Set([chapter?.unitTitle, chapter?.title, readingUnit?.title].filter(Boolean))]) {
    const part = document.createElement('span');
    part.textContent = label;
    renderTitleMath(part);
    breadcrumb.append(part);
  }
  breadcrumb.hidden = !breadcrumb.children.length;
  byId('title-subtitle').textContent = lesson?.englishTitle || '';
  byId('title-subtitle').hidden = !lesson?.englishTitle;
  const toolbar = byId('tools');
  toolbar.replaceChildren();
  const explanationLanguage = book.explanationLanguage || 'zh';
  if(!lesson&&unitPoints.length&&book.id!=='demo'){
    const target=book,control=button('批量生成'+readingUnitNoun(readingUnit)+'所有知识点讲解',()=>runStudyAction(()=>generateUnitLectures(target,chapter,readingUnit)));
    control.id='generate-unit-explanations';toolbar.append(control);
  }
  const pendingExplanation = lesson?.explanationDrafts?.[explanationLanguage];
  byId('export-menu').hidden=book===emptyBook;
  byId('export-current').disabled=!lesson||!pdfExportEntry(book,chapter,lesson,chapterIndex,lessonIndex).ready;
  byId('export-current').title=byId('export-current').disabled?'讲解生成后可导出':'';
  byId('export-batch').disabled=!book.chapters.some(chapter=>chapter.lessons.length);
  if (lessonText(lesson) || pendingExplanation) {
    const rewrite = button('重新讲解当前知识点', () => runStudyAction(() => makeLesson(true, { restart: true })));
    rewrite.disabled = busy || outlining || !!unitState?.processing || !!explanationJobs.get(lesson)?.has(explanationLanguage);
    toolbar.append(rewrite);
    if (pendingExplanation && !explanationJobs.get(lesson)?.has(explanationLanguage)) {
      const resume = button(pendingExplanation.publishedAt?'继续后台核对':'继续生成讲解', () => runStudyAction(() => makeLesson(true)));
      resume.disabled = busy || outlining || !!unitState?.processing;
      toolbar.append(resume);
    }
  }
  if (lesson?.explanationHistory?.[explanationLanguage]?.length) {
    const restore = button('恢复上版讲解', () => run(async () => {
      explanationJobs.get(lesson)?.delete(explanationLanguage);
      restoreExplanation(lesson, explanationLanguage);
      await save(book);
    }));
    restore.disabled = busy || outlining;
    toolbar.append(restore);
  }
  if (lessonText(lesson) && sourcePages(knowledgeSourceUnits(chapter, lesson)).length) {
    const pictures = button(lesson.figureError ? '重试教材插图' : '补充教材插图',
      () => run(() => supplementFigures(book, chapter, lesson)));
    pictures.disabled = busy || outlining || !!lesson.figurePending?.[explanationLanguage] || !!figureJobs.get(lesson)?.has(explanationLanguage);
    toolbar.append(pictures);
  }
  if (unitPoints.length && book.id !== 'demo') {
    const integrate = button('重新梳理当前节或课的知识点',()=>void startChapterStudy(book,chapter,{restart:true}).catch(error=>status(error.message)));
    integrate.disabled = busy || outlining || !!unitState?.processing||chapterLectureBusy(book,chapter);
    toolbar.append(integrate);
    if (unitState===chapter?chapter.knowledgeBackup:unitState?.history?.length) {
      const restore = button('恢复整理前目录', () => run(async () => {
        restoreReadingUnitKnowledge(chapter,readingUnit);
        lessonIndex = -1;
        await save(book);
      }));
      restore.disabled = busy || outlining || !!unitState?.processing||chapterLectureBusy(book,chapter);
      toolbar.append(restore);
    }
  }
  byId('reader-actions').replaceChildren();

  const languageLabel = document.createElement('label');
  languageLabel.className = 'explanation-language';
  languageLabel.textContent = '讲解语言 ';
  const languageSelect = document.createElement('select');
  languageSelect.setAttribute('aria-label', '讲解语言');
  languageSelect.append(new Option('中文', 'zh'), new Option('English', 'en'));
  languageSelect.value = book.explanationLanguage || 'zh';
  languageSelect.disabled = busy;
  languageSelect.onchange = () => {
    const selectedLanguage = languageSelect.value;
    run(async () => {
      book.explanationLanguage = selectedLanguage;
      if (book.id !== 'demo') await save(book);
    });
  };
  languageLabel.append(languageSelect);
  byId('reader-actions').append(languageLabel);
  if (lessonText(lesson)) toolbar.append(button('修复公式排版', () => run(async () => {
    const target = book;
    const language = target.explanationLanguage || 'zh';
    const original = lessonText(lesson);
    const formatted = await ask(buildMathFormattingPrompt(original));
    if(target.deletedAt||!chapter.lessons.includes(lesson))return;
    if((lesson.texts?.[language]||(language==='zh'?lesson.text:''))!==original)throw new Error('讲解已更新，保留新内容；可重新修复公式排版。');
    explanationJobs.get(lesson)?.delete(language);
    if(lesson.explanationDrafts)delete lesson.explanationDrafts[language];
    lesson.texts ||= {};
    lesson.texts[language] = formatted;
    if (formatted !== original && lesson.explanationReviews) delete lesson.explanationReviews[language];
    await save(target);
  })));
  if (outlining) toolbar.append(button('停止章节识别', () => {
    stopOutline = true;
    if(structureTask)reportStructure(structureTask.target,'正在停止章节识别，等待当前请求保存进度。');
  }));
  if (book.id !== 'demo') {
    if(book!==emptyBook&&(book.sourceUnits||book.chapters.flatMap(chapter=>chapter.units||[])).length){
      const rebuild = button('重新整理本书全部章节',()=>void makeOutline(book,{rebuild:true,restart:true}).catch(error=>status(error.message))),needsBackendReload=!!taskClient&&initialBackground?.capabilities?.outlineRestart!==true;
      rebuild.disabled=busy||outlining||bookOutlineBusy(book)||annotationEditor?.item===book||needsBackendReload;
      rebuild.title=needsBackendReload?'重启后台并刷新页面后可用':annotationEditor?.item===book?'先保存或取消正在编辑的批注':bookOutlineBusy(book)?'本书任务完成后可重新整理章节':'按已保存原文重新核对全书目录，保留整理前的目录和学习内容';toolbar.append(rebuild);
    }
    if(isLanguageCurriculum({bookTitle:book.name})&&book.chapters.some(chapter=>/^第\s*\d+\s*[课課]/.test(chapter.title))){const verify=button('核对单元与课次',()=>run(()=>checkCourseParents(book)));verify.disabled=busy||outlining||!!chapterTask;toolbar.append(verify);}
    if(book.structureVersion!==2){
      toolbar.append(button('继续识别章节目录',()=>void makeOutline(book)));
    }
  }
  if (!byId('outline').children.length) {
    const notice = document.createElement('p');
    notice.className = 'chapter-hint';
    notice.textContent = '当前没有可显示的章节目录。';
    byId('outline').append(notice);
  }
  paintWorkflows();
  const article = byId('lesson');
  stopSectionTracking();
  article.replaceChildren();
  const isStreaming=!!pendingExplanation?.partialDraft&&!pendingExplanation.publishedAt;
  const text = studyMode==='lesson'?withoutLessonSelfTests(isStreaming?stableStreamingText(pendingExplanation.partialDraft):lessonText(lesson)):'';
  article._sourceText=text;
  article.dataset.streaming=String(isStreaming);
  article.lang = book.explanationLanguage === 'en' ? 'en' : 'zh-CN';
  if (text || isStreaming) {
    let displayed=text;
    const layout=!isStreaming&&lesson.figureLayouts?.[explanationLanguage];
    if(layout?.text===text){
      let offset=0;const blocks=[];
      for(const token of marked.lexer(text)){offset+=token.raw.length;if(token.type!=='space')blocks.push({text:token.raw,end:offset});}
      try{displayed=insertFigureReferences(text,blocks,layout,(lesson.figureIds||[]).map(id=>book.figureAssets?.[id]).filter(Boolean));}catch{}
    }
    const math = protectMathSource(displayed);
    article.innerHTML = purifier.sanitize(marked.parse(math.source));
    // Earlier explanations use one H2 for the title and H3s for every section.
    const headings = article.querySelectorAll(':scope > h2');
    const subheadings = article.querySelectorAll(':scope > h3');
    if (headings.length === 1 && subheadings.length &&
        (headings[0].compareDocumentPosition(subheadings[0]) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      const overview = document.createElement('p');
      overview.className = 'lesson-overview';
      overview.append(...headings[0].childNodes);
      if (overview.textContent.trim() === lesson.title.trim()) headings[0].remove();
      else headings[0].replaceWith(overview);
      for (const subheading of subheadings) {
        const heading = document.createElement('h2');
        heading.append(...subheading.childNodes);
        subheading.replaceWith(heading);
      }
    }
    for (const paragraph of article.querySelectorAll('p')) {
      const lead = paragraph.firstElementChild;
      if (lead?.tagName !== 'STRONG' || paragraph.firstChild !== lead) continue;
      const label = lead.textContent.trim();
      if (/^(?:定义|定理|关键结论|核心结论|注意|易错点|例题|Definition|Theorem|Key takeaway|Caution|Example)(?:[：:\s\d（(]|$)/i.test(label)) {
        paragraph.classList.add('lesson-callout');
        if (/^(?:注意|易错点|Caution)/i.test(label)) paragraph.classList.add('lesson-caution');
        if (/^(?:例题|Example)/i.test(label)) paragraph.classList.add('lesson-example');
      }
    }
    for (const heading of article.querySelectorAll('h2, h3')) {
      if (/误区|易错|注意|pitfalls?|caution/i.test(heading.textContent)) heading.dataset.tone = 'caution';
      else if (/自测|练习|思考|quiz|practice|exercises?/i.test(heading.textContent)) heading.dataset.tone = 'practice';
      else if (/例题|示例|例子|examples?/i.test(heading.textContent)) heading.dataset.tone = 'example';
      else if (/定义|定理|核心概念|关键结论|definition|theorem|core concept|key takeaway/i.test(heading.textContent)) heading.dataset.tone = 'key';
      else if (/情境|引入|直觉|问题说起|intuition|motivation/i.test(heading.textContent)) heading.dataset.tone = 'intro';
    }
    // Group the existing Markdown without rewriting saved explanations.
    let sectionBody;
    for (const node of [...article.childNodes]) {
      if (node.nodeName === 'H2') {
        const section = document.createElement('section');
        section.className = 'lesson-section';
        section.dataset.tone = node.dataset.tone || 'default';
        sectionBody = document.createElement('div');
        sectionBody.className = 'lesson-section-body';
        article.insertBefore(section, node);
        section.append(node, sectionBody);
      } else if (sectionBody) {
        sectionBody.append(node);
      }
    }
    restoreMathSource(article, math);
    for (const heading of article.querySelectorAll('h2')) heading.dataset.label = heading.textContent;
    renderTextbookFigures(article, (lesson.figureIds || []).map(id => book.figureAssets?.[id]).filter(Boolean));
    renderTitleMath(article);
    for (const [index,exchange] of (lesson.followups?.[explanationLanguage] || []).entries()) {
      const section=document.createElement('section');section.className='followup-answer';section.dataset.followupIndex=index;
      fillFollowup(section,exchange,book,chapter,lesson,explanationLanguage);article.append(section);
    }
    if (lesson.figurePending?.[explanationLanguage]) {
      const notice = document.createElement('p');
      notice.className = 'chapter-hint';
      notice.dataset.figureState='true';
      notice.textContent = (lesson.figureProgresses?.[explanationLanguage]?.detail||'正在补充教材插图')+'；可以继续阅读讲解。';
      article.append(notice);
    } else if (lesson.figureError) {
      const notice = document.createElement('p');
      notice.className = 'chapter-hint';
      notice.textContent = '教材插图尚未完成 · ' + lesson.figureError + '。可在教材工具中重试。';
      article.append(notice);
    }
    if (!isStreaming && !busy && lesson.figureRequests?.[explanationLanguage]?.length && !lesson.figureError) {
      queueMicrotask(() => startFigureSupplement(book, chapter, lesson, explanationLanguage));
    }
  } else if(studyMode==='lesson') {
    if (lesson) {
      const ready = document.createElement('section');
      ready.className = 'lesson-ready';
      const heading = document.createElement('h2');
      heading.textContent = '准备学习这个知识点';
      const description = document.createElement('p');
      description.textContent = unitState?.processing?'当前范围的知识点仍在整理，完成后可开始讲解。':pendingExplanation
        ? '讲解草稿与审校进度已保存，可从上次位置继续。'
        : '选择讲解语言，点击“生成详解”后开始生成，正文完成后在后台核查。';
      const selected = document.createElement('p');
      selected.className = 'ready-language';
      selected.textContent = '讲解语言 · ' + (book.explanationLanguage === 'en' ? 'English' : '中文');
      const begin=button(pendingExplanation ? '继续生成详解 →' : '生成详解 →', () => runStudyAction(makeLesson), true);begin.disabled ||= !!unitState?.processing || !!explanationJobs.get(lesson)?.has(explanationLanguage);
      ready.append(heading, description, selected, begin);
      article.append(ready);
    } else {
      const ready=document.createElement('section');ready.className='lesson-ready chapter-ready';
      const heading=document.createElement('h2');heading.textContent=unitPoints.length?readingUnitNoun(readingUnit)+'知识点':readingUnit?'从这里开始学习':'从左侧选择节或课';
      const description=document.createElement('p');description.textContent=unitState?.processing?'正在整理当前范围，完成后知识点会显示在这里。':unitPoints.length?'共 '+unitPoints.length+' 个知识点。选中后，点击“生成详解”开始讲解。':'点击“生成知识点”，只整理当前选中的节或课。';
      ready.append(heading,description);
      if(chapter&&readingUnit&&!unitPoints.length&&!unitState?.processing&&book.structureVersion===2)ready.append(button('生成知识点',()=>void startChapterStudy(book,chapter).catch(error=>status(error.message)),true));
      if(unitPoints.length){
        const list=document.createElement('div');list.id='knowledge-list';list.className='knowledge-point-list';
        for(const {lesson:point,index}of unitPoints){
          if(query&&![point.title,readingUnit.title,chapter.title,chapter.unitTitle||''].some(title=>title.toLowerCase().includes(query)))continue;
          const item=button('',()=>selectLesson(chapterIndex,index));item.className='knowledge-point-card';
          const title=document.createElement('strong');title.textContent=point.title;renderTitleMath(title);
          const goal=document.createElement('span');goal.textContent=point.learningGoal||point.goal||'';
          const state=document.createElement('small');state.textContent=lessonText(point)?'查看讲解 ›':'选择知识点 ›';item.append(title,goal,state);list.append(item);
        }
        if(!list.children.length)list.append(emptyMessage('本节没有匹配的知识点。'));
        ready.append(list);
      }
      article.append(ready);
    }
  }
  if (pendingExplanation && ['needs_review','error'].includes(pendingExplanation.state)) {
    const pending = document.createElement('p');
    pending.className = 'explanation-pending';
    pending.textContent = pendingExplanation.publishedAt?'讲解已保存，后台核对尚未完成，可在教材工具中继续核对。':'讲解尚未完成，进度已保存，可继续生成。';
    article.prepend(pending);
  }
  if(isStreaming&&!['error','needs_review'].includes(pendingExplanation.state)){
    const notice=document.createElement('p');notice.className='lecture-stream-status';notice.setAttribute('role','status');
    notice.textContent='正在写讲解 · 可以先阅读，内容持续更新';article.prepend(notice);
  }
  if(text&&pendingExplanation?.publishedAt&&!['error','needs_review','paused'].includes(pendingExplanation.state)){
    const notice=document.createElement('p');notice.className='chapter-hint';notice.textContent=explanationJobs.get(lesson)?.has(explanationLanguage)?'讲解已生成，后台核对中，可以先阅读和练习。':'讲解已生成，后台核对进度已保存，可点击继续后台核对。';article.prepend(notice);
  }
  byId('followup-form').hidden = !lessonText(lesson) || studyMode!=='lesson';
  syncFollowupComposer();
  const sectionNav = byId('section-nav');
  sectionNav.replaceChildren();
  for (const [index, heading] of (text ? [...article.querySelectorAll('h2')].filter(heading=>!heading.closest('.followup-answer')) : []).entries()) {
    heading.id = 'lesson-section-' + index;
    const link = document.createElement('a');
    link.href = '#' + heading.id;
    link.textContent = heading.dataset.label || heading.textContent;
    renderTitleMath(link);
    link.onclick = event => {
      event.preventDefault();
      heading.scrollIntoView({behavior:'smooth',block:'start'});
    };
    sectionNav.append(link);
  }
  if (!sectionNav.children.length) {
    const empty = document.createElement('p');
    empty.className = 'chapter-hint';
    empty.textContent = '讲解生成后显示本节导航。';
    sectionNav.append(empty);
  }
  stopSectionTracking = trackLessonSections(article, sectionNav);
  renderReaderAnnotations();syncReaderSidePanel();
  const navigation = byId('navigation');
  navigation.replaceChildren();
  const current = flat.findIndex(([chapter, lesson]) => chapter === chapterIndex && lesson === lessonIndex);
  if (current >= 0) {
    for (const [offset, label] of [[-1, '← 上一个知识点'], [1, '下一个知识点 →']]) {
      const target = flat[current + offset];
      if (target) {
        const link=button(label + ' · ' + target[2], () => selectLesson(target[0], target[1]));
        link.dataset.direction=offset>0?'next':'previous';navigation.append(link);
      }
    }
  }
  status(message);
}

// Reader side panel and quote-anchored annotations share the existing book store.
let readerSidePreference=localStorage.getItem('reader-side-collapsed');
let readerSideTab=localStorage.getItem('reader-side-tab')||'navigation';
if(!['navigation','annotations'].includes(readerSideTab))readerSideTab='navigation';
let annotationScope='current',annotationEditor=null,annotationSaving=false,readerSelection=null,selectedAnnotationId=null,lastSourcePreviewKey='';
let annotationRanges=new Map();
const sideCollapsed=()=>readerSidePreference===null?innerWidth<=1100:readerSidePreference==='true';
const currentAnnotationLesson=()=>book.chapters[chapterIndex]?.lessons[lessonIndex];
function annotationRecords(){
 const records=[];
 for(const [ci,chapter]of book.chapters.entries())for(const [li,lesson]of chapter.lessons.entries())for(const annotation of lesson.annotations||[]){
  if(annotation.deletedAt)continue;
  if(annotationScope==='current'&&(ci!==chapterIndex||li!==lessonIndex||(annotation.language||'zh')!==(book.explanationLanguage||'zh')))continue;
  records.push({item:book,chapter,lesson,ci,li,annotation});
 }
 return records.sort((a,b)=>b.annotation.updatedAt-a.annotation.updatedAt);
}
function setReaderSidePanel(open,tab=readerSideTab){
 readerSidePreference=String(!open);readerSideTab=tab;localStorage.setItem('reader-side-collapsed',readerSidePreference);localStorage.setItem('reader-side-tab',tab);
 syncReaderSidePanel();if(open&&tab==='annotations')renderReaderAnnotations();syncFollowupComposer();
}
function syncReaderSidePanel(){
 const collapsed=sideCollapsed(),visible=view==='reader';
 document.body.classList.toggle('reader-side-collapsed',collapsed);
 byId('reader-side-panel').hidden=collapsed||!visible;byId('reader-panel-control').hidden=!visible;
 const toggle=byId('reader-side-toggle'),label=collapsed?'展开右侧功能区':'收起右侧功能区';
 toggle.setAttribute('aria-expanded',String(!collapsed));toggle.setAttribute('aria-label',label);toggle.title=label;
 for(const control of document.querySelectorAll('[data-side-tab]')){const selected=control.dataset.sideTab===readerSideTab;control.setAttribute('aria-selected',String(selected));control.tabIndex=selected?0:-1;}
 for(const name of ['navigation','annotations'])byId('side-pane-'+name).hidden=readerSideTab!==name;
 if(!visible)byId('annotation-toolbar').hidden=true;
 if(visible&&!collapsed&&readerSideTab==='navigation'){
  const chapter=book.chapters[chapterIndex],lesson=currentAnnotationLesson();
  const key=JSON.stringify([book.id,chapterIndex,lessonIndex,book.explanationLanguage,lesson?.sourceAnchors,lesson?.explanationReviews?.[book.explanationLanguage||'zh']?.sourceAnchors,chapter?.units?.length]);
  if(key!==lastSourcePreviewKey){lastSourcePreviewKey=key;void updateSourcePreview(chapter,lesson);}
 }
}
function annotationTextModel(){
 const root=byId('lesson'),segments=[];let text='';
 const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode(node){return node.parentElement?.closest('.katex-mathml,.followup-answer,.chapter-hint,.lecture-stream-status,script,style,svg')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT;}});
 for(let node=walker.nextNode();node;node=walker.nextNode()){if(!node.length)continue;segments.push({node,start:text.length,end:text.length+node.length});text+=node.data;}
 return {text,segments};
}
function annotationDomRange(model,position){
 const first=model.segments.find(segment=>segment.end>position.start),last=model.segments.find(segment=>segment.end>=position.end);
 if(!first||!last)return null;
 const range=document.createRange();range.setStart(first.node,position.start-first.start);range.setEnd(last.node,position.end-last.start);return range;
}
function paintAnnotationHighlights(){
 annotationRanges=new Map();const colors={yellow:[],green:[],blue:[],underline:[],selected:[]};
 if(view==='reader'&&studyMode==='lesson'){
  const model=annotationTextModel(),lesson=currentAnnotationLesson(),language=book.explanationLanguage||'zh';
  for(const annotation of lesson?.annotations||[]){
   if(annotation.deletedAt||(annotation.language||'zh')!==language)continue;
   const position=resolveTextAnchor(model.text,annotation.anchor),range=position&&annotationDomRange(model,position);
   if(!range)continue;annotationRanges.set(annotation.id,{range,position,annotation});
   colors[annotation.kind==='underline'?'underline':Object.hasOwn(colors,annotation.color)&&annotation.color!=='selected'?annotation.color:'yellow'].push(range);
   if(annotation.id===selectedAnnotationId)colors.selected.push(range);
  }
  if(annotationEditor&&lesson&&annotationEditor.lesson===lesson&&annotationEditor.language===language){const position=resolveTextAnchor(model.text,annotationEditor.anchor),range=position&&annotationDomRange(model,position);if(range)colors.selected.push(range);}
 }
 if(CSS.highlights&&window.Highlight)for(const [name,ranges]of Object.entries(colors)){if(ranges.length)CSS.highlights.set('reader-'+name,new Highlight(...ranges));else CSS.highlights.delete('reader-'+name);}
}
function renderReaderAnnotations(){
 if((!bookSync||bookSync.isReadable(book))&&migrateLegacyNotes(book))void save(book).catch(error=>notify('旧笔记已保留，批注合并尚未保存：'+error.message));
 paintAnnotationHighlights();
 const lesson=currentAnnotationLesson(),language=book.explanationLanguage||'zh',count=(lesson?.annotations||[]).filter(annotation=>!annotation.deletedAt&&(annotation.language||'zh')===language).length;
 byId('annotation-count').textContent=count?' '+count:'';
 const records=annotationRecords();byId('annotation-total').textContent=records.length+' 条';
 byId('annotation-scope-current').setAttribute('aria-pressed',String(annotationScope==='current'));byId('annotation-scope-book').setAttribute('aria-pressed',String(annotationScope==='book'));
 const form=byId('annotation-editor');form.hidden=!annotationEditor;
 if(annotationEditor){
  byId('annotation-editor-context').textContent=annotationEditor.item.name+' / '+annotationEditor.lesson.title;
  byId('annotation-quote').textContent=annotationEditor.anchor.quote;
  byId('annotation-quote').hidden=!annotationEditor.anchor.quote;
  if(form.dataset.draft!==annotationEditor.draftId){byId('annotation-content').value=annotationEditor.text;form.dataset.draft=annotationEditor.draftId;byId('annotation-error').hidden=true;}
  for(const control of form.querySelectorAll('button,textarea'))control.disabled=annotationSaving;
  byId('annotation-save').textContent=annotationSaving?'正在保存…':'保存批注';
  for(const control of document.querySelectorAll('[data-annotation-color]'))control.setAttribute('aria-pressed',String(control.dataset.annotationColor===annotationEditor.color));
 }
 const list=byId('annotation-list');list.replaceChildren();
 for(const record of records){
  const {annotation}=record,card=document.createElement('article');card.className='annotation-card';card.dataset.annotationId=annotation.id;card.dataset.color=annotation.color||'yellow';
  card.classList.toggle('selected',annotation.id===selectedAnnotationId);
  if(annotation.id===selectedAnnotationId)card.setAttribute('aria-current','true');
  const context=document.createElement('small');context.textContent=record.lesson.title+(annotation.language==='en'?' · English':'');card.append(context);
  if(annotation.anchor?.quote){const quote=button(annotation.anchor.quote,()=>openReaderAnnotation(record));quote.className='annotation-quote-link';quote.title='定位到正文';card.append(quote);}
  if(annotation.text){const note=document.createElement('p');note.textContent=annotation.text;card.append(note);}
  const located=record.lesson===lesson&&(annotation.language||'zh')===language&&annotationRanges.has(annotation.id);
  if(annotation.anchor?.quote&&record.lesson===lesson&&(annotation.language||'zh')===language&&!located){const hint=document.createElement('small');hint.className='annotation-unmatched';hint.textContent='正文已更新，原引用已保留';card.append(hint);}
  const footer=document.createElement('footer'),time=document.createElement('time');time.textContent=new Date(annotation.updatedAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});footer.append(time);
  const edit=button('编辑',()=>editReaderAnnotation(record)),remove=button('删除',()=>void removeReaderAnnotation(record));edit.disabled=remove.disabled=annotationSaving;footer.append(edit,remove);card.append(footer);list.append(card);
 }
 if(!records.length)list.append(emptyMessage(annotationScope==='current'?'选中讲解文字，即可划线或添加批注。':'本书还没有批注。选中文字，记下你的理解。'));
}
function readSelectionAnchor(){
 const selection=getSelection(),root=byId('lesson'),lesson=currentAnnotationLesson();
 if(view!=='reader'||studyMode!=='lesson'||!lesson||root.dataset.streaming==='true'||!selection?.rangeCount||selection.isCollapsed)return null;
 const range=selection.getRangeAt(0);if(!root.contains(range.startContainer)||!root.contains(range.endContainer))return null;
 const model=annotationTextModel();let start=-1,end=-1;
 for(const segment of model.segments){if(!range.intersectsNode(segment.node))continue;const lo=segment.node===range.startContainer?range.startOffset:0,hi=segment.node===range.endContainer?range.endOffset:segment.node.length;if(hi<=lo)continue;if(start<0)start=segment.start+lo;end=segment.start+hi;}
 while(start>=0&&start<end&&/\s/.test(model.text[start]))start++;
 while(end>start&&/\s/.test(model.text[end-1]))end--;
 if(start<0||end<=start)return null;
 return {item:book,chapter:book.chapters[chapterIndex],lesson,language:book.explanationLanguage||'zh',anchor:createTextAnchor(model.text,start,end),rect:range.getBoundingClientRect()};
}
function showAnnotationSelection(){
 const selected=readSelectionAnchor(),toolbar=byId('annotation-toolbar');toolbar.hidden=!selected;if(!selected)return;
 readerSelection=selected;
 toolbar.style.left=Math.max(8,Math.min(selected.rect.left,innerWidth-toolbar.offsetWidth-8))+'px';
 toolbar.style.top=Math.max(66,Math.min(selected.rect.top-toolbar.offsetHeight-10,innerHeight-toolbar.offsetHeight-12))+'px';
}
async function persistReaderAnnotation(record,update){
 if(annotationSaving)throw Error('批注正在保存，请稍候。');
 if(record.item.deletedAt||!record.chapter.lessons.includes(record.lesson))throw Error('该知识点已变化，请重新选择。');
 const previous=record.lesson.annotations===undefined?undefined:structuredClone(record.lesson.annotations);
 annotationSaving=true;
 try{update();renderReaderAnnotations();await save(record.item);}
 catch(error){if(previous===undefined)delete record.lesson.annotations;else record.lesson.annotations=previous;throw error;}
 finally{annotationSaving=false;renderReaderAnnotations();}
}
async function highlightReaderSelection(color='yellow',kind='highlight'){
 const record=readerSelection;if(!record||annotationSaving)return;
 const position=record.anchor,existing=(record.lesson.annotations||[]).find(annotation=>!annotation.deletedAt&&(annotation.language||'zh')===record.language&&annotation.anchor?.quote===position.quote&&annotationRanges.get(annotation.id)?.position.start===position.start);
 const annotation=existing||{id:crypto.randomUUID(),createdAt:Date.now(),language:record.language,anchor:record.anchor,text:''};
 try{
  await persistReaderAnnotation(record,()=>{annotation.color=color;annotation.kind=kind;annotation.updatedAt=Date.now();if(!existing)(record.lesson.annotations||=[]).push(annotation);});
  byId('annotation-toolbar').hidden=true;getSelection()?.removeAllRanges();selectedAnnotationId=annotation.id;renderReaderAnnotations();
 }catch(error){notify(error.message);}
}
function editReaderAnnotation(record){
 annotationEditor={...record,language:record.annotation?.language||record.language||'zh',anchor:record.annotation?.anchor||record.anchor,text:record.annotation?.text||'',color:record.annotation?.color||'yellow',kind:record.annotation?.kind||'highlight',draftId:crypto.randomUUID()};
 selectedAnnotationId=record.annotation?.id||null;byId('annotation-toolbar').hidden=true;
 setReaderSidePanel(true,'annotations');renderReaderAnnotations();byId('annotation-content').focus();
}
function openReaderAnnotation(record,{revealText=true}={}){
 if(!record?.annotation||record.annotation.deletedAt)return;
 selectedAnnotationId=record.annotation.id;byId('annotation-toolbar').hidden=true;
 if(record.ci!==chapterIndex||record.li!==lessonIndex||(book.explanationLanguage||'zh')!==(record.annotation.language||'zh')){
  book.explanationLanguage=record.annotation.language||'zh';selectLesson(record.ci,record.li);
 }
 setReaderSidePanel(true,'annotations');
 const match=annotationRanges.get(record.annotation.id);if(revealText&&match)match.range.startContainer.parentElement?.scrollIntoView({behavior:'smooth',block:'center'});
 requestAnimationFrame(()=>{
  if(view!=='reader'||readerSideTab!=='annotations'||sideCollapsed()||selectedAnnotationId!==record.annotation.id)return;
  const card=[...byId('annotation-list').children].find(item=>item.dataset.annotationId===record.annotation.id),scroller=byId('reader-side-panel').querySelector('.reader-side-content');
  if(!card||!scroller)return;
  const bounds=scroller.getBoundingClientRect(),rect=card.getBoundingClientRect();
  if(rect.top<bounds.top+12||rect.height>bounds.height-24)scroller.scrollTop+=rect.top-bounds.top-12;
  else if(rect.bottom>bounds.bottom-12)scroller.scrollTop+=rect.bottom-bounds.bottom+12;
 });
}

function readerAnnotationAtPoint(x,y){
 if(view!=='reader'||studyMode!=='lesson')return null;
 const lesson=currentAnnotationLesson();if(!lesson)return null;
 const matches=[];
 for(const {range,position,annotation}of annotationRanges.values()){
  if(annotation.deletedAt)continue;
  if(![...range.getClientRects()].some(rect=>rect.width>0&&rect.height>0&&x>=rect.left&&x<=rect.right&&y>=rect.top-1&&y<=rect.bottom+1))continue;
  matches.push({annotation,position});
 }
 // A note takes precedence over a plain highlight. When notes overlap, show
 // the most specific quote; the other notes remain available in the list.
 matches.sort((a,b)=>Number(Boolean(b.annotation.text?.trim()))-Number(Boolean(a.annotation.text?.trim()))||
  (a.position.end-a.position.start)-(b.position.end-b.position.start)||(b.annotation.updatedAt||0)-(a.annotation.updatedAt||0));
 return matches.length?{item:book,chapter:book.chapters[chapterIndex],lesson,ci:chapterIndex,li:lessonIndex,annotation:matches[0].annotation}:null;
}
async function removeReaderAnnotation(record){
 if(annotationSaving)return;
 try{
  await persistReaderAnnotation(record,()=>{record.annotation.deletedAt=Date.now();});
  if(annotationEditor?.annotation?.id===record.annotation.id)annotationEditor=null;
  renderReaderAnnotations();
  const notice=document.createElement('div');notice.className='app-notice';const text=document.createElement('span');text.textContent='批注已删除';const undo=button('撤销',async()=>{
   try{await persistReaderAnnotation(record,()=>{const current=record.lesson.annotations.find(annotation=>annotation.id===record.annotation.id);if(current)delete current.deletedAt;});notice.remove();}catch(error){notify(error.message);}
  });notice.append(text,undo);byId('app-notifications').append(notice);setTimeout(()=>notice.remove(),10000);
 }catch(error){notify(error.message);}
}
byId('reader-side-toggle').onclick=()=>setReaderSidePanel(sideCollapsed());
for(const tab of document.querySelectorAll('[data-side-tab]')){
 tab.onclick=()=>setReaderSidePanel(true,tab.dataset.sideTab);
 tab.onkeydown=event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const tabs=[...document.querySelectorAll('[data-side-tab]')],index=tabs.indexOf(tab),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(index+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length;tabs[next].click();tabs[next].focus();};
}
byId('annotation-scope-current').onclick=()=>{annotationScope='current';renderReaderAnnotations();};
byId('annotation-scope-book').onclick=()=>{annotationScope='book';renderReaderAnnotations();};
byId('annotation-content').oninput=event=>{if(annotationEditor)annotationEditor.text=event.target.value;};
for(const control of document.querySelectorAll('[data-annotation-color]'))control.onclick=()=>{if(annotationEditor){annotationEditor.color=control.dataset.annotationColor;renderReaderAnnotations();}};
byId('annotation-cancel').onclick=()=>{annotationEditor=null;renderReaderAnnotations();};
byId('annotation-editor').onsubmit=async event=>{
 event.preventDefault();const draft=annotationEditor;if(!draft||annotationSaving)return;
 try{
  await persistReaderAnnotation(draft,()=>{
   const annotation=draft.annotation?draft.lesson.annotations.find(annotation=>annotation.id===draft.annotation.id):{id:crypto.randomUUID(),createdAt:Date.now(),language:draft.language,anchor:draft.anchor};
   if(!annotation)throw Error('批注已变化，请重新打开。');
   Object.assign(annotation,{text:draft.text.trim(),color:draft.color,kind:draft.kind,updatedAt:Date.now()});if(!draft.annotation)(draft.lesson.annotations||=[]).push(annotation);selectedAnnotationId=annotation.id;
  });
  if(annotationEditor===draft)annotationEditor=null;getSelection()?.removeAllRanges();renderReaderAnnotations();
 }catch(error){byId('annotation-error').textContent=error.message;byId('annotation-error').hidden=false;}
};
byId('annotation-toolbar').onpointerdown=event=>event.preventDefault();
byId('annotation-underline').onclick=()=>void highlightReaderSelection('green','underline');
byId('annotation-comment').onclick=()=>{if(readerSelection)editReaderAnnotation(readerSelection);};
for(const control of document.querySelectorAll('[data-selection-color]'))control.onclick=()=>void highlightReaderSelection(control.dataset.selectionColor);
byId('annotation-ask').onclick=()=>{
 if(!readerSelection)return;const input=byId('followup');input.value+=(input.value.trim()?'\n\n':'')+'请解释这段话：“'+readerSelection.anchor.quote+'”';byId('annotation-toolbar').hidden=true;input.dispatchEvent(new Event('input'));input.focus();
};
byId('lesson').addEventListener('pointerup',event=>{
 const selected=readSelectionAnchor();if(selected){showAnnotationSelection();return;}byId('annotation-toolbar').hidden=true;
});
// Keep the completed selection for our toolbar, while cancelling Edge's
// mouse-release mini menu and the native context menu over selected prose.
byId('lesson').addEventListener('mouseup',event=>{
 if(event.button===0&&readSelectionAnchor())event.preventDefault();
});
for(const root of [byId('lesson'),byId('annotation-toolbar')])root.addEventListener('contextmenu',event=>{
 if(readSelectionAnchor()){event.preventDefault();showAnnotationSelection();}
});
byId('lesson').addEventListener('click',event=>{
 if(event.button!==0||event.detail>1||event.target.closest('a,button,input,textarea')||readSelectionAnchor())return;
 const record=readerAnnotationAtPoint(event.clientX,event.clientY);if(record)openReaderAnnotation(record,{revealText:false});
});
let annotationHoverFrame=0,annotationHoverPoint=null;
byId('lesson').addEventListener('pointermove',event=>{
 if(event.pointerType==='touch')return;
 annotationHoverPoint={x:event.clientX,y:event.clientY,interactive:Boolean(event.target.closest('a,button,input,textarea'))};
 if(!annotationHoverFrame)annotationHoverFrame=requestAnimationFrame(()=>{annotationHoverFrame=0;const point=annotationHoverPoint;byId('lesson').classList.toggle('annotation-clickable',Boolean(point&&!point.interactive&&readerAnnotationAtPoint(point.x,point.y)));});
});
byId('lesson').addEventListener('pointerleave',()=>{annotationHoverPoint=null;byId('lesson').classList.remove('annotation-clickable');});
document.addEventListener('keyup',event=>{if(event.key==='Escape'){byId('annotation-toolbar').hidden=true;return;}if(event.key==='Shift'||event.key.startsWith('Arrow'))showAnnotationSelection();});
document.addEventListener('pointerdown',event=>{if(!event.target.closest('#lesson,#annotation-toolbar'))byId('annotation-toolbar').hidden=true;});
document.addEventListener('scroll',()=>{byId('annotation-toolbar').hidden=true;},true);
window.addEventListener('resize',()=>{byId('annotation-toolbar').hidden=true;syncReaderSidePanel();});

byId('books').onchange = event => {
  const selected=books.find(item=>item.id===event.target.value);
  if(selected)openShelfBook(selected);
};
byId('settings').onclick = () => showView('preferences');
byId('configure-ai').onclick = () => {
  byId('key').value = key;
  byId('endpoint').value = aiConfig.endpoint;
  byId('model').value = aiConfig.model;
  byId('review-model').value = aiConfig.reviewModel || '';
  byId('config').returnValue = '';
  byId('config').showModal();
};
byId('config').onclose = () => {
  if (byId('config').returnValue === 'save') {
    key = byId('key').value.trim();
    aiConfig = {
      endpoint: byId('endpoint').value.trim() || 'https://api.deepseek.com/chat/completions',
      model: byId('model').value.trim() || 'deepseek-flash',
      reviewModel: byId('review-model').value.trim(),
    };
    localStorage.setItem('ai-config', JSON.stringify(aiConfig));
  }
  byId('key').value = '';
  syncAiSettings();
};
function chooseImport() {
  if(storageUiLocked){notify('书库正在迁移或清理，请完成后再导入。');return;}
  if(pendingImport){showView('importing');return;}
  byId('file').click();
}
byId('import').onclick = chooseImport;
byId('import-back').onclick = () => showView('shelf');
byId('file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  importBook(file);
};
async function linkResearchUpload(target){
 const reference=target.researchImport;if(!reference)return;
 const response=await fetch('/api/research/'+encodeURIComponent(reference.projectId)+'/sources',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'add',sources:[{bookId:target.id,chapterIndex:null,role:reference.role}]})}),value=await response.json();if(!response.ok)throw Error(value.error||'资料未能加入研究主题。');researchWorkspace?.adopt(value);
}
function importBook(file,{research}={}) {
  if (!file) return;
  if(storageUiLocked){notify('书库正在迁移或清理，请完成后再导入。');return;}
  if(taskClient&&/\.pdf$/i.test(file.name))return run(async()=>{
    const imported=pendingImport?.target.importUploadPending&&pendingImport.target.sourceFilename===file.name?pendingImport.target:
      {id:crypto.randomUUID(),name:file.name.replace(/\.[^.]+$/,''),chapters:[],sourceFilename:file.name,importProgress:flowState(0),importUploadPending:true,
       ocrLanguage:resolveOcrLanguage({filename:file.name,language:byId('ocr-language').value})};
    if(research)imported.researchImport={...research};
    if(!books.includes(imported))books.push(imported);
    pendingImport={target:imported};showView('importing');
    try{
      advanceFlow(imported.importProgress,0,{status:'running',detail:'正在保存原 PDF'});await save(imported);
      await linkResearchUpload(imported);
      await sourceStorage(imported.id,file);delete imported.importUploadPending;await save(imported);
      await submitBackground('import',imported,{analyze:imported.researchImport?true:workspacePrefs.analyze});renderShelf();
    }catch(error){advanceFlow(imported.importProgress,0,{status:'error',detail:error.message});await save(imported);throw error;}
  });
  return run(async () => {
    const importedId = crypto.randomUUID();
    const imported={id:importedId,name:file.name.replace(/\.[^.]+$/,''),chapters:[],sourceFilename:file.name,importProgress:flowState(0),...(research&&{researchImport:{...research}})};
    pendingImport={target:imported,file};showView('importing');
    try{
      const pdfTextOrigins = {},pdfTextCache = {},thumbnail={};
      advanceFlow(imported.importProgress,0,{detail:'正在读取 '+file.name});
      const epub = /\.epub$/i.test(file.name)?await (await import('/epub.js')).readEpub(file, splitText, value=>advanceFlow(imported.importProgress,0,{detail:value})):null;
      const groups=epub?epub.groups:/\.pdf$/i.test(file.name)?await pdfGroups(file,{
        textCache:pdfTextCache,thumbnail,onTextPage:record=>{pdfTextOrigins[record.page]=record;},
        onStatus:value=>advanceFlow(imported.importProgress,0,{detail:value}),
        onPageProgress:({completed,total})=>advanceFlow(imported.importProgress,0,{fraction:completed/total,detail:'内容识别 · '+completed+' / '+total+' 页'}),
      }):/\.(txt|md|markdown)$/i.test(file.name)?textGroups(await file.text()):[];
      if(!groups.length)throw new Error('请选择含有正文的 EPUB、PDF、TXT 或 Markdown 文件。');
      if(/\.pdf$/i.test(file.name))await sourceStorage(importedId,file);
      const nativeChapters=chaptersFromNativeGroups(groups,pdfTextCache.outline);
      Object.assign(imported,{
        name:epub?.name||imported.name,chapters:nativeChapters||batches(groups),
        ...((epub?.cover||thumbnail.result)&&{cover:epub?.cover||thumbnail.result}),
        coverCheckedVersion:BOOK_THUMBNAIL_VERSION,
        ...(nativeChapters&&{nativeStructure:true,...(nativeChapters.every(chapter=>chapter.nativeOutlineVersion===NATIVE_OUTLINE_VERSION)&&{nativeOutlineVersion:NATIVE_OUTLINE_VERSION}),sourceUnits:nativeChapters.flatMap(chapter=>chapter.units),...(!nativeChapters.some(chapter=>chapter.needsStructure)&&{structureVersion:2,chapterRulesVersion:RULESET_VERSION})}),
        ...(Object.keys(pdfTextOrigins).length&&{pdfTextOrigins,pdfTextCache}),
        ocrLanguage:resolveOcrLanguage({filename:file.name,language:byId('ocr-language').value}),
      });
      advanceFlow(imported.importProgress,1,{status:'running',detail:'识别结果已保存，正在准备章节目录'});
      await save(imported);books.push(imported);renderShelf();
      await linkResearchUpload(imported);
      if(imported.structureVersion===2||workspacePrefs.analyze||imported.researchImport)await makeOutline(imported);
      else{advanceFlow(imported.importProgress,1,{status:'paused',detail:'内容已识别，点击继续确认章节目录'});await save(imported);}
      finishImport(imported);
    }catch(error){
      advanceFlow(imported.importProgress,imported.importProgress.stage,{status:'error',detail:error.message});throw error;
    }finally{paintWorkflows();}
  });
}

byId('shelf-link').onclick = () => showView('shelf');
byId('nav-home').onclick = () => showView('home');
byId('reader-open-graph').onclick=()=>void showReaderGraph();
byId('reader-graph-close').onclick=async()=>{try{await graphWorkspace?.flushDrafts();byId('reader-graph-dialog').close();}catch(error){notify(error.message);}};
byId('reader-graph-dialog').onclose=()=>{void graphWorkspace?.flushDrafts().catch(error=>notify(error.message));};
byId('nav-research').onclick = () => showView('research');
byId('home-shelf').onclick = () => showView('shelf');
byId('home-import').onclick = chooseImport;
byId('shelf-layout').onclick = () => {
  const listView = byId('book-grid').classList.toggle('list-view');
  const toggle = byId('shelf-layout');
  toggle.textContent = listView ? '▦' : '☷';
  toggle.title = listView ? '切换到封面视图' : '切换到列表视图';
  toggle.setAttribute('aria-label', toggle.title);
};
byId('shelf-import').onclick = chooseImport;
byId('continue-reading').onclick = () => {
  if (book === emptyBook) byId('file').click();
  else byId('rail-reader').click();
};
byId('import-drop').ondragover = event => event.preventDefault();
byId('import-drop').ondrop = event => {
  event.preventDefault();
  if (!busy) importBook(event.dataTransfer.files[0]);
};
byId('ocr-settings').append(document.querySelector('.import-options'));
byId('ocr-settings').querySelector('.import-options').open=true;
localStorage.removeItem('ocr-engine');
byId('back-shelf').onclick = () => showView('shelf');
byId('rail-reader').onclick = () => showView('reader');
document.querySelector('.monogram').onclick = event => { event.preventDefault(); showView('home'); };
byId('knowledge-search').oninput = ()=>{directorySearchExpansion.clear();renderReadingDirectory();};
byId('collapse-directory').onclick=()=>{
  const open=byId('collapse-directory').dataset.action==='expand',query=byId('knowledge-search').value.trim(),expansion=query?directorySearchExpansion:directoryExpansion;
  for(const {key}of directoryEntries)expansion.set(key,open);
  revealDirectorySelection=false;renderReadingDirectory();byId('outline').scrollTop=0;
};

const directoryResizer=byId('directory-resizer');
let preferredDirectoryWidth=Math.max(220,Math.min(480,Number(localStorage.getItem('reader-directory-width'))||300));
let directoryResize;
function directoryWidthLimits(){
  const rail=parseFloat(getComputedStyle(document.body).getPropertyValue('--rail-width'))||84;
  const margin=innerWidth>1100?(innerWidth>=1800?310:280):0;
  return {min:220,max:Math.max(220,Math.min(480,innerWidth-rail-margin-360))};
}
function applyDirectoryWidth(){
  const {min,max}=directoryWidthLimits(),width=Math.max(min,Math.min(max,preferredDirectoryWidth));
  document.body.style.setProperty('--reader-sidebar-width',width+'px');
  directoryResizer.setAttribute('aria-valuemin',min);directoryResizer.setAttribute('aria-valuemax',max);directoryResizer.setAttribute('aria-valuenow',Math.round(width));directoryResizer.setAttribute('aria-valuetext','目录宽度 '+Math.round(width)+' 像素');
  return width;
}
function finishDirectoryResize(persist=true){
  if(!directoryResize)return;
  const {pointerId,previous}=directoryResize;directoryResize=null;
  if(!persist)preferredDirectoryWidth=previous;
  document.body.classList.remove('resizing-directory');applyDirectoryWidth();
  if(persist)localStorage.setItem('reader-directory-width',String(preferredDirectoryWidth));
  if(directoryResizer.hasPointerCapture(pointerId))directoryResizer.releasePointerCapture(pointerId);
}
directoryResizer.onpointerdown=event=>{
  if(event.button!==0||innerWidth<=650)return;
  event.preventDefault();directoryResizer.focus({preventScroll:true});
  directoryResize={pointerId:event.pointerId,x:event.clientX,width:applyDirectoryWidth(),previous:preferredDirectoryWidth};
  directoryResizer.setPointerCapture(event.pointerId);document.body.classList.add('resizing-directory');
};
directoryResizer.onpointermove=event=>{
  if(!directoryResize||directoryResize.pointerId!==event.pointerId)return;
  const {min,max}=directoryWidthLimits();preferredDirectoryWidth=Math.round(Math.max(min,Math.min(max,directoryResize.width+event.clientX-directoryResize.x)));applyDirectoryWidth();
};
directoryResizer.onpointerup=()=>finishDirectoryResize();
directoryResizer.onpointercancel=()=>finishDirectoryResize(false);
directoryResizer.onlostpointercapture=()=>finishDirectoryResize();
directoryResizer.ondblclick=()=>{preferredDirectoryWidth=300;applyDirectoryWidth();localStorage.setItem('reader-directory-width','300');};
directoryResizer.onkeydown=event=>{
  const {min,max}=directoryWidthLimits(),step=event.shiftKey?30:10;
  if(event.key==='ArrowLeft')preferredDirectoryWidth=Math.max(min,applyDirectoryWidth()-step);
  else if(event.key==='ArrowRight')preferredDirectoryWidth=Math.min(max,applyDirectoryWidth()+step);
  else if(event.key==='Home')preferredDirectoryWidth=min;
  else if(event.key==='End')preferredDirectoryWidth=max;
  else return;
  event.preventDefault();applyDirectoryWidth();localStorage.setItem('reader-directory-width',String(preferredDirectoryWidth));
};
window.addEventListener('resize',applyDirectoryWidth);
applyDirectoryWidth();
function positionFollowup() {
  const form = byId('followup-form');
  if(view!=='reader'||form.hidden){byId('reader').style.setProperty('--followup-space','0px');return;}
  const main = form.closest('.reader-main');
  const rect = main.getBoundingClientRect();
  const style = getComputedStyle(main);
  const start = parseFloat(style.paddingLeft);
  const end = parseFloat(style.paddingRight);
  form.style.left = rect.left + parseFloat(style.borderLeftWidth) + 'px';
  form.style.width = main.clientWidth + 'px';
  form.style.paddingInlineStart=start+'px';form.style.paddingInlineEnd=end+'px';
  byId('reader').style.setProperty('--followup-space', form.hidden ? '0px' : form.getBoundingClientRect().height + 28 + 'px');
}
const followupLayout = new ResizeObserver(positionFollowup);
followupLayout.observe(byId('followup-form'));
followupLayout.observe(document.querySelector('.reader-main'));
window.addEventListener('resize', positionFollowup);
function currentFollowupJob() {
  const lesson=book.chapters[chapterIndex]?.lessons[lessonIndex];
  return lesson&&followupJobs.get(lesson)?.get(book.explanationLanguage||'zh');
}
function syncFollowupComposer() {
  const job=currentFollowupJob(),form=byId('followup-form'),input=byId('followup'),send=byId('send-followup');
  form.dataset.answering=String(!!job);input.disabled=busy||!!job;
  input.placeholder=job?'AI 正在回答…':'输入追问，Enter 发送，Shift+Enter 换行';
  send.type=job?'button':'submit';send.disabled=!job&&(busy||!input.value.trim());
  send.setAttribute('aria-label',job?'停止回答':'发送追问');send.title=job?'停止回答，保留已收到的内容':'发送追问';
  byId('followup-state').textContent=job?(job.exchange.answer?'正在回答 · 可以随时停止':'正在思考你的问题…'):'围绕当前知识点继续提问';
}
function fillFollowup(section,exchange,target,chapter,lesson,language) {
  const job=followupJobs.get(lesson)?.get(language),active=job?.exchange===exchange;
  const state=active?'streaming':exchange.status==='streaming'?'paused':exchange.status||'complete';
  section.dataset.state=state;section.setAttribute('aria-busy',String(active));section.replaceChildren();
  const question=document.createElement('div');question.className='followup-question';
  const label=document.createElement('span');label.className='followup-question-label';label.textContent='追问';
  const content=document.createElement('p');content.textContent=exchange.question;renderTitleMath(content);question.append(label,content);
  const answer=document.createElement('div');answer.className='followup-response';
  const math=protectMathSource(stableStreamingText(exchange.answer||''));
  answer.innerHTML=purifier.sanitize(marked.parse(math.source));restoreMathSource(answer,math);renderTitleMath(answer);
  section.append(question,answer);
  if(active||state==='paused'||state==='error'||exchange.saveError){
    const status=document.createElement('div');status.className='followup-answer-status';
    const message=document.createElement('span');message.textContent=active?(exchange.answer?'正在回答…':'正在思考你的问题…'):exchange.saveError||(state==='paused'?'回答已暂停，已收到的内容已保留。':exchange.error||'回答中断，已收到的内容已保留。');
    status.append(message);
    if(!active&&(state==='paused'||state==='error')){const resume=document.createElement('button');resume.type='button';resume.textContent=exchange.answer?'继续回答':'重试回答';resume.disabled=busy||!!job;resume.onclick=()=>void startFollowup(target,chapter,lesson,language,exchange);status.append(resume);}
    if(!active&&exchange.saveError){
      const retry=document.createElement('button');retry.type='button';retry.textContent='重试保存';
      retry.onclick=async()=>{retry.disabled=true;delete exchange.saveError;try{await save(target);}catch{exchange.saveError='回答仍在当前页面，但保存失败，请检查磁盘空间后重试。';}paintFollowup(target,chapter,lesson,language,exchange);};status.append(retry);
    }
    section.append(status);
  }
}
function visibleFollowup(target,lesson,language) {
  return book===target&&view==='reader'&&studyMode==='lesson'&&book.chapters[chapterIndex]?.lessons[lessonIndex]===lesson&&(book.explanationLanguage||'zh')===language;
}
function paintFollowup(target,chapter,lesson,language,exchange,scroll=false) {
  if(!visibleFollowup(target,lesson,language))return;
  const index=lesson.followups[language].indexOf(exchange),article=byId('lesson');
  let section=article.querySelector('[data-followup-index="'+index+'"]');
  const boundary=byId('followup-form').getBoundingClientRect().top;
  const following=scroll||section&&section.getBoundingClientRect().bottom<=boundary+90;
  if(!section){section=document.createElement('section');section.className='followup-answer';section.dataset.followupIndex=index;article.append(section);}
  fillFollowup(section,exchange,target,chapter,lesson,language);syncFollowupComposer();
  if(following){const overflow=section.getBoundingClientRect().bottom+24-boundary;if(overflow>0)window.scrollBy(0,overflow);}
}
async function startFollowup(target,chapter,lesson,language,exchange) {
  if(busy||target.deletedAt)return;
  let jobs=followupJobs.get(lesson);if(!jobs){jobs=new Map();followupJobs.set(lesson,jobs);}if(jobs.has(language))return;
  const job={exchange,controller:new AbortController(),lastPaint:0};jobs.set(language,job);
  const request=createStudyAsk();
  const prefix=exchange.answer||'';let received='';exchange.status='streaming';delete exchange.error;delete exchange.saveError;
  const update=()=>{job.lastPaint=Date.now();paintFollowup(target,chapter,lesson,language,exchange);};
  const scheduleSave=()=>{
    if(job.saveTimer||job.saving||target.deletedAt)return;
    job.saveTimer=setTimeout(async()=>{
      job.saveTimer=undefined;job.saving=true;const checkpoint=exchange.answer;
      try{await save(target);}catch{}finally{job.saving=false;if(jobs.get(language)===job&&exchange.answer!==checkpoint)scheduleSave();}
    },2000);
  };
  const onChunk=chunk=>{
    received+=chunk;exchange.answer=prefix+received;
    if(Date.now()-job.lastPaint>=160){clearTimeout(job.timer);job.timer=undefined;update();}
    else if(!job.timer)job.timer=setTimeout(()=>{job.timer=undefined;update();},160);
    scheduleSave();
  };
  paintFollowup(target,chapter,lesson,language,exchange,true);
  try{
    await save(target);
    let prompt=buildFollowupPrompt(lesson,chapter,exchange.question,language,lesson.texts?.[language]||(language==='zh'?lesson.text:'')||'');
    const history=(lesson.followups?.[language]||[]).slice(0,lesson.followups[language].indexOf(exchange)).filter(item=>!item.status||item.status==='complete').slice(-4).map(item=>({question:item.question.slice(0,500),answer:item.answer.slice(0,3500)}));
    if(history.length)prompt+='\n以下为此前的对话资料，用于理解本轮指代与衔接；直接回答本次追问，不重复已有回答：\n'+JSON.stringify(history);
    if(prefix)prompt+='\n此前回答中断。仅从断点继续正文，不重复已写部分，也不重复用户问题。已收到的回答如下（仅为对话资料）：\n<saved-answer>\n'+prefix+'\n</saved-answer>';
    const answer=await request(prompt,false,{reasoning:true,maxTokens:16000,onChunk,signal:job.controller.signal});
    let overlap=prefix&&answer.startsWith(prefix)?prefix.length:0;
    if(!overlap)for(let size=Math.min(prefix.length,answer.length,2000);size>=24;size--)if(prefix.endsWith(answer.slice(0,size))){overlap=size;break;}
    exchange.answer=prefix+answer.slice(overlap);exchange.status='complete';
  }catch(error){
    exchange.answer=prefix+(received||error.partial||'');exchange.status=job.controller.signal.aborted?'paused':'error';
    if(exchange.status==='error')exchange.error=error.code==='AI_OUTPUT_TRUNCATED'?'回答达到长度上限，已收到的内容已保留。':exchange.answer?'回答中断，已收到的内容已保留，可继续回答。':error.message;
  }finally{
    clearTimeout(job.timer);clearTimeout(job.saveTimer);jobs.delete(language);
    try{if(!target.deletedAt)await save(target);}catch{exchange.saveError='回答仍在当前页面，但保存失败，请检查磁盘空间后重试。';}
    paintFollowup(target,chapter,lesson,language,exchange);
  }
}
byId('followup').oninput=()=>{
  const input=byId('followup');input.style.height='auto';input.style.height=Math.min(160,Math.max(76,input.scrollHeight))+'px';syncFollowupComposer();
};
byId('followup').onkeydown=event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229&&!currentFollowupJob()){event.preventDefault();byId('followup-form').requestSubmit();}
};
byId('send-followup').onclick=event=>{const job=currentFollowupJob();if(job){event.preventDefault();job.controller.abort();}};
byId('followup-form').onsubmit = event => {
  event.preventDefault();
  const question = byId('followup').value.trim();
  if (!question || busy) return;
  const target=book,chapter=target.chapters[chapterIndex],lesson=chapter?.lessons[lessonIndex],language=target.explanationLanguage||'zh';
  if(!lesson||!lessonText(lesson)||currentFollowupJob())return;
  const exchange={question,answer:'',status:'streaming'};lesson.followups||={};lesson.followups[language]||=[];lesson.followups[language].push(exchange);
  byId('followup').value='';byId('followup').style.height='';
  void startFollowup(target,chapter,lesson,language,exchange);
};
document.querySelector('.brand').onclick = event => {
  event.preventDefault();
  showView('shelf');
};
byId('book-search').oninput = renderShelf;
const savedView = localStorage.getItem('reader-view');
const railToggle = byId('toggle-rail');
function setRailCollapsed(collapsed) {
  document.body.classList.toggle('rail-collapsed', collapsed);
  railToggle.setAttribute('aria-expanded', String(!collapsed));
  railToggle.title = collapsed ? '展开菜单' : '收起菜单';
  railToggle.setAttribute('aria-label', railToggle.title);
  railToggle.textContent = collapsed ? '»' : '«';
  applyDirectoryWidth();
}
setRailCollapsed(localStorage.getItem('rail-collapsed') === 'true');
railToggle.onclick = () => {
  const collapsed = !document.body.classList.contains('rail-collapsed');
  setRailCollapsed(collapsed);
  localStorage.setItem('rail-collapsed', String(collapsed));
};
const initialView = workspacePrefs.startup === 'last' ? (savedView === 'course' ? 'reader' : savedView) : workspacePrefs.startup;
byId('shelf-sort').onchange = renderShelf;
byId('shelf-manage-categories').onclick=byId('shelf-organize').onclick=()=>openOrganizer('category');
byId('shelf-manage-tags').onclick=()=>openOrganizer('tag');
byId('organize-close').onclick=byId('organize-done').onclick=()=>byId('organize-dialog').close();
for(const tab of document.querySelectorAll('[data-organize]'))tab.onclick=()=>{organizeKind=tab.dataset.organize;renderOrganizer();};
byId('organize-create').onsubmit=event=>{
  event.preventDefault();const input=byId('organize-name'),name=input.value.trim(),isCategory=organizeKind==='category',error=byId('organize-error');
  error.hidden=true;
  if(!name){error.textContent='请输入名称。';error.hidden=false;input.focus();return;}
  if(!isCategory&&/[，,]/.test(name)){error.textContent='请一次创建一个标签，名称中不要包含逗号。';error.hidden=false;input.focus();return;}
  if((isCategory?categories:shelfTags()).includes(name)){error.textContent='这个'+(isCategory?'分类':'标签')+'已经存在。';error.hidden=false;input.focus();return;}
  if(isCategory){categories.push(name);persistCategories();}
  else{customTags.push(name);localStorage.setItem('shelf-custom-tags',JSON.stringify(customTags));}
  renderShelf();renderOrganizer();input.focus();
};
byId('shelf-batch').onclick = event => {
  const enabled = event.currentTarget.getAttribute('aria-pressed') !== 'true';
  event.currentTarget.setAttribute('aria-pressed', String(enabled));
  selectedBooks.clear();
  renderShelf();
};
byId('shelf-batch-remove').onclick = () => run(async () => {
  for (const item of books.filter(item => selectedBooks.has(item.id))) {
    await saveBookField(item,'deletedAt',Date.now());
    selectedBooks.delete(item.id);
    if (book === item) {
      book = emptyBook;
      chapterIndex = lessonIndex = 0;
      localStorage.removeItem('selected-book');
    }
  }
});
byId('shelf-empty-trash').onclick=()=>confirmTrashRemoval();
function syncAISelectors(){
 for(const id of ['settings-ai-profile','reader-ai-profile']){
  const select=byId(id);if(!select)continue;
  select.replaceChildren(...(aiProfileState?.profiles||[]).map(profile=>new Option(profile.name+' · '+profile.model,profile.id)));
  select.value=aiProfileState?.activeId||'';select.disabled=!aiProfileState;
 }
 paintAIAvailability();
}
function aiConfigurationLocked(){
 return storageUiLocked||aiSettingsPending||researchWorkspace?.submitting||busy||outlining||lectureBatchStarts.size>0||outlineRebuildStarts.size>0||graphTaskStarts>0||exerciseReviewsPending()||!!chapterTask||activeAIRequests>0||!!taskClient&&[...taskClient.jobs.values()].some(job=>['queued','running'].includes(job.status))||books.some(target=>target.chapters.some(chapter=>chapter.processing||Object.values(chapter.unitStudyStates||{}).some(state=>state.processing)||chapter.lessons.some(lesson=>explanationJobs.get(lesson)?.size||followupJobs.get(lesson)?.size||figureJobs.get(lesson)?.size)));
}
function paintAIAvailability(){
 const locked=aiConfigurationLocked();researchWorkspace?.paintAI();
 for(const id of ['settings-ai-profile','reader-ai-profile','add-ai-profile']){const control=byId(id);if(control){control.disabled=locked||!aiProfileState;control.title=locked?'生成任务完成后可切换 AI':id==='reader-ai-profile'?control.selectedOptions[0]?.textContent||'切换 AI 配置':'';}}
 for(const control of byId('inline-ai-form')?.querySelectorAll('input,select,button')||[])control.disabled=locked;
 drawStorageState();
}
function editAIProfile(profile){
 const form=byId('inline-ai-form');form.dataset.profileId=profile.id||'';
 byId('settings-profile-name').value=profile.name||'OpenAI';
 byId('settings-provider').value=profile.provider||'custom';
 byId('settings-endpoint').value=profile.endpoint||'';byId('settings-model').value=profile.model||'';
 byId('settings-review-model').value=profile.reviewModel||'';byId('settings-key').value='';
 byId('ai-key-status').textContent=profile.hasKey?'此配置已有密钥，留空即可保留。密钥加密保存在本机。':'请填写此配置的密钥，加密保存在本机。';
 byId('connection-status').textContent='';delete byId('connection-status').dataset.state;
}
function syncAiSettings(){
 syncAISelectors();
 editAIProfile(aiProfileState?.profiles.find(profile=>profile.id===aiProfileState.activeId)||{...aiConfig,name:'当前配置'});
}
async function aiSettingsRequest(path,method,body){
 const response=await fetch(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const result=await response.json();if(!response.ok)throw Error(result.error||'AI 配置未保存。');return result;
}
async function useAIProfile(id){
 if(aiConfigurationLocked()){notify('请等当前生成任务完成后再切换 AI。');syncAISelectors();return;}
 aiSettingsPending=true;paintAIAvailability();
 try{
  aiProfileState=await aiSettingsRequest('/api/ai/profiles/active','POST',{id});
  const selected=aiProfileState.profiles.find(profile=>profile.id===aiProfileState.activeId);
  aiConfig=profileConfig(selected);key='';localStorage.setItem('ai-config',JSON.stringify(aiConfig));syncAiSettings();
 }catch(error){notify(error.message);syncAISelectors();}finally{aiSettingsPending=false;paintAIAvailability();}
}
function aiFormValues(){
 const provider=byId('settings-provider').value,endpoint=byId('settings-endpoint').value.trim();
 return {id:byId('inline-ai-form').dataset.profileId||undefined,name:byId('settings-profile-name').value.trim(),provider,
  protocol:provider==='openai'||/\/responses\/?$/.test(endpoint)?'responses':'chat',endpoint,model:byId('settings-model').value.trim(),reviewModel:byId('settings-review-model').value.trim(),key:byId('settings-key').value.trim(),activate:true};
}
for(const [id,label,icon]of [['nav-home','首页','home'],['rail-reader','阅读','book'],['shelf-link','书架','shelf'],['nav-research','研究','research'],['settings','设置','settings']]){
 iconButtonLabel(byId(id),label,icon);byId(id).lastElementChild.className='rail-label';byId(id).title=label;byId(id).setAttribute('aria-label',label);
}
for(const container of document.querySelectorAll('[data-ui-icon]'))container.append(uiIcon(container.dataset.uiIcon));
for(const id of ['import','shelf-import','home-import'])byId(id).prepend(uiIcon(id==='home-import'?'folder':'file'));
byId('global-reader-tools').append(document.querySelector('.reader-head-tools'));
const aiSwitch=document.createElement('label');aiSwitch.className='reader-ai-switch';const aiLabel=document.createElement('span');aiLabel.textContent='AI';aiSwitch.append(aiLabel);
const aiSelect=document.createElement('select');aiSelect.id='reader-ai-profile';aiSelect.setAttribute('aria-label','切换 AI 配置');aiSelect.title='用于新任务';aiSelect.onchange=()=>void useAIProfile(aiSelect.value);aiSwitch.append(aiSelect);byId('global-reader-tools').prepend(aiSwitch);
byId('shelf-layout').replaceChildren(uiIcon('list'));byId('shelf-layout').title='切换到列表视图';byId('shelf-layout').setAttribute('aria-label','切换到列表视图');
byId('shelf-layout').onclick=()=>{const list=byId('book-grid').classList.toggle('list-view');byId('shelf-layout').replaceChildren(uiIcon(list?'grid':'list'));byId('shelf-layout').title=list?'切换到封面视图':'切换到列表视图';byId('shelf-layout').setAttribute('aria-label',byId('shelf-layout').title);byId('shelf-layout').setAttribute('aria-pressed',String(list));};
if(libraryDirectory)byId('storage-path').textContent=libraryDirectory;
byId('about-symbol').append(document.querySelector('.brand-symbol').cloneNode(true));
byId('reading-size-value').value=workspacePrefs.size+' px';
for(const [selector,field,selectId] of [['[data-theme-choice]','themeChoice','workspace-theme'],['[data-palette-choice]','paletteChoice','workspace-palette'],['[data-paper-choice]','paperChoice','reading-paper']]){
 const choices=[...document.querySelectorAll(selector)];
 for(const choice of choices){
  choice.onclick=()=>{const input=byId(selectId);input.value=choice.dataset[field];input.dispatchEvent(new Event('change'));};
  choice.onkeydown=event=>{
   if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
   event.preventDefault();const index=choices.indexOf(choice),next=event.key==='Home'?0:event.key==='End'?choices.length-1:(index+(['ArrowRight','ArrowDown'].includes(event.key)?1:choices.length-1))%choices.length;
   choices[next].focus();choices[next].click();
  };
 }
}
syncAiSettings();
byId('settings-ai-profile').onchange=event=>void useAIProfile(event.target.value);
byId('add-ai-profile').onclick=()=>{editAIProfile(aiProfileState?.presets.openai||{name:'OpenAI',provider:'openai',endpoint:'https://api.openai.com/v1/responses',model:'gpt-6.2-sol'});byId('settings-profile-name').focus();};
byId('settings-provider').onchange=event=>{
 const preset=aiProfileState?.presets[event.target.value];if(!preset)return;
 byId('settings-endpoint').value=preset.endpoint;byId('settings-model').value=preset.model;byId('settings-key').value='';
 byId('ai-key-status').textContent='更换服务商后，请使用该服务商的密钥。';
};
byId('inline-ai-form').onsubmit=async event=>{
 event.preventDefault();if(aiConfigurationLocked()){notify('请等当前生成任务完成后再修改 AI 配置。');return;}const control=event.submitter,state=byId('connection-status');aiSettingsPending=true;paintAIAvailability();
 try{
  const values=aiFormValues();
  if(!aiProfileState){aiConfig=values;if(values.key)key=values.key;delete aiConfig.key;localStorage.setItem('ai-config',JSON.stringify(aiConfig));state.textContent='当前会话配置已保存。多配置功能将在本地服务重启后启用。';return;}
  aiProfileState=await aiSettingsRequest('/api/ai/profiles','PUT',values);
  aiConfig=profileConfig(aiProfileState.profiles.find(profile=>profile.id===aiProfileState.activeId));key='';
  localStorage.setItem('ai-config',JSON.stringify(aiConfig));syncAiSettings();state.textContent='已保存并使用';state.dataset.state='success';
 }catch(error){state.textContent=error.message;state.dataset.state='error';}finally{aiSettingsPending=false;paintAIAvailability();}
};
byId('test-ai-connection').onclick=async()=>{
 if(aiConfigurationLocked())return;
 const control=byId('test-ai-connection'),state=byId('connection-status');control.disabled=true;state.textContent='正在连接…';
 try{
  if(!byId('inline-ai-form').reportValidity())return;
  aiSettingsPending=true;paintAIAvailability();
  const values=aiFormValues(),saved=aiProfileState?.profiles.find(profile=>profile.id===values.id);
  const profileId=saved&&saved.provider===values.provider&&new URL(saved.endpoint).origin===new URL(values.endpoint).origin?saved.id:undefined;
  const response=await fetch('/api/ai',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...values,profileId,key:values.key||(aiProfileState?'':key),prompt:'Reply OK.',reasoning:false,maxTokens:1024})});
  const result=await response.json();if(!response.ok||result.error)throw Error(result.error||'连接失败');state.textContent='连接成功';state.dataset.state='success';
 }catch(error){state.textContent=error.message;state.dataset.state='error';}finally{aiSettingsPending=false;paintAIAvailability();}
};
function renderSettingsSummary(){
  drawStorageState();
  const hours=lastWeek().reduce((sum,day)=>sum+(studyLog[day]?.seconds||0),0)/3600,goal=Number(workspacePrefs.goal)||7;
  byId('settings-goal-value').textContent=hours.toFixed(1)+' / '+goal+' 小时';
  byId('settings-goal-description').textContent='近七天已学习 · 每天约 '+Math.round(goal*60/7)+' 分钟';
  byId('settings-goal-progress').max=goal;byId('settings-goal-progress').value=Math.min(hours,goal);
  const active=books.filter(item=>item.id!=='demo'&&!item.deletedAt);
  const completed=active.reduce((sum,item)=>sum+(bookSync&&!bookSync.isReadable(item)?bookSync.stats.get(item.id)?.complete||0:item.chapters.flatMap(chapter=>chapter.lessons).filter(point=>point.text||Object.values(point.texts||{}).some(Boolean)).length),0);
  const figures=[['教材',active.length],['已生成详解',completed],['批注',recentAnnotationRecords().length],['回收站',books.filter(item=>item.id!=='demo'&&item.deletedAt).length]];
  byId('settings-library-stats').replaceChildren(...figures.map(([label,value])=>{const cell=document.createElement('div'),number=document.createElement('strong'),caption=document.createElement('span');number.textContent=value;caption.textContent=label;cell.append(number,caption);return cell;}));
}
byId('copy-storage-path').onclick=async()=>{
  try{await navigator.clipboard.writeText(byId('storage-path').textContent);byId('storage-copy-status').textContent='路径已复制，可粘贴到文件资源管理器地址栏。';}
  catch{const selection=getSelection(),range=document.createRange();range.selectNodeContents(byId('storage-path'));selection.removeAllRanges();selection.addRange(range);byId('storage-copy-status').textContent='路径已选中，请按 Ctrl+C 复制。';}
};
async function storageRequest(route,body){
 const response=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),result=await response.json();if(!response.ok)throw Error(result.error||'书库位置操作失败。');return result;
}
function lockStorageInterface(locked){
 storageUiLocked=locked;document.querySelector('.app-rail').inert=locked;
 byId('import').disabled=locked;
 for(const button of byId('settings-tabs').querySelectorAll('button'))button.disabled=locked;
 paintAIAvailability();
}
async function startStorageChange(route,body){
 if(aiConfigurationLocked())throw Error('当前有正在进行的任务，请完成后再更改书库位置。');
 await graphWorkspace?.flushDrafts();await researchWorkspace?.flushDrafts();await diskWrites;await bookSync?.writes;
 showView('preferences');[...byId('settings-tabs').children].find(button=>button.textContent==='数据与关于')?.click();lockStorageInterface(true);
 try{storageState=await storageRequest(route,body);drawStorageState();}
 catch(error){lockStorageInterface(false);throw error;}
 storagePolling=pollStorageChange().then(state=>{
  libraryDirectory=state.directory;if(state.error)throw Error(state.error);notify(route.endsWith('/cleanup')?'旧目录已清理。':'书库已迁移到 '+state.directory+'。旧目录暂保留，可确认后清理。');
 }).catch(error=>{if(storageState)storageState.error=error.message;byId('storage-move-status').textContent=error.message;notify(error.message);}).finally(()=>{storagePolling=null;lockStorageInterface(false);});
}
window.addEventListener('textbook-desktop-save',async()=>{
 try{await graphWorkspace?.flushDrafts();await researchWorkspace?.flushDrafts();await diskWrites;await bookSync?.writes;window.__textbookDesktopSave='saved';}
 catch{window.__textbookDesktopSave='error';}
});
byId('change-storage-location').onclick=()=>{
 if(!storageState?.canChange||storageUiLocked)return;
 void showAppDialog({title:'更改书库位置',description:'当前书库：'+libraryDirectory+'\n请选择一个空文件夹。迁移会复制并校验数据库、原 PDF、AI 配置和任务记录；切换成功后只保留这一份旧目录，确认正常后可清理。',confirmLabel:'迁移书库',fields:[{name:'directory',label:'新书库目录',value:'',placeholder:'例如 D:\\教材精读书库',maxLength:4096,pick:async directory=>(await storageRequest('/api/storage/select-folder',{directory:directory||libraryDirectory})).directory}],onSubmit:values=>startStorageChange('/api/storage/move',{directory:values.directory})});
};
byId('cleanup-storage-location').onclick=()=>{
 if(!storageState?.previousDirectory||storageUiLocked)return;
 void showAppDialog({title:'清理迁移前的旧目录',description:'即将清理：'+storageState.previousDirectory+'\n当前书库位于：'+libraryDirectory+'\n只清理经过迁移校验的旧副本；如发现新增或修改的文件，会保留旧目录并提示。',confirmLabel:'清理旧目录',danger:true,onSubmit:()=>startStorageChange('/api/storage/cleanup',{})});
};
byId('settings-open-annotations').onclick=async()=>{if(book===emptyBook){showView('shelf');return;}await showView('reader');setReaderSidePanel(true,'annotations');};
byId('copy-diagnostics').onclick=async()=>{
 const label=byId('diagnostics-status');
 try{
  const health=await fetch('/api/health',{cache:'no-store'}).then(response=>response.ok?response.json():null).catch(()=>null);
  const tasks=taskClient?[...taskClient.jobs.values()].slice(-15).map(job=>({id:job.id,kind:job.kind,status:job.status,stage:job.stage,attempts:job.attempts,code:job.code||null,
   elapsedMs:Math.max(0,(job.finishedAt||job.updatedAt)-(job.startedAt||job.createdAt))})):[];
  await navigator.clipboard.writeText(JSON.stringify({app:'textbook-reader',frontendVersion:'1.6.5',backendVersion:health?.appVersion||'需重启后台',capabilities:initialBackground?.capabilities||{},tasks},null,2));
  label.textContent='已复制版本、任务状态和耗时，不含教材正文与密钥。';
 }catch{label.textContent='复制失败，请检查浏览器剪贴板权限。';}
};
const settingsSections = {通用设置:['general','reading'], 'AI 与讲解':['ai','import'], 学习偏好:['study'], ...(window.TEXTBOOK_HOSTED?{'账号与安全':['account']}:{}), 数据与关于:['storage','about']};
workspaceTabs('settings-tabs', Object.keys(settingsSections), label => {
  document.querySelector('.settings-saved').hidden=settingsSections[label].includes('account');
  for (const section of document.querySelectorAll('[data-settings]')) {
    section.hidden = !settingsSections[label].includes(section.dataset.settings);
    section.dispatchEvent(new Event(section.hidden?'settings:hide':'settings:show'));
  }
  renderSettingsSummary();
});
function applyWorkspacePrefs() {
  const theme = workspacePrefs.theme === 'system'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : workspacePrefs.theme;
  for(const root of [document.documentElement,document.body]){
    root.dataset.theme=theme;root.dataset.palette=workspacePrefs.palette;root.dataset.readingPaper=workspacePrefs.paper;
  }
  document.body.style.setProperty('--reading-size', workspacePrefs.size + 'px');
  document.body.style.setProperty('--reading-font',readingFontFamilies[workspacePrefs.font]);
  document.body.style.setProperty('--reading-spacing',workspacePrefs.spacing);
  byId('reading-size-value').value=workspacePrefs.size+' px';
  byId('reminder-time').disabled=!workspacePrefs.reminder;
  renderSettingsSummary();
  for(const [attribute,field,id] of [['theme-choice','theme','workspace-theme'],['palette-choice','palette','workspace-palette'],['paper-choice','paper','reading-paper']]){
    byId(id).value=workspacePrefs[field];
    for(const choice of document.querySelectorAll('[data-'+attribute+']'))choice.setAttribute('aria-pressed',String(workspacePrefs[field]===choice.getAttribute('data-'+attribute)));
  }
  byId('appearance-current-label').textContent=({moss:'松墨',blue:'雾蓝',sand:'暖砂'}[workspacePrefs.palette])+' · '+(theme==='dark'?'夜读':'浅色');
}
for (const [id, field] of Object.entries({'workspace-theme':'theme','workspace-palette':'palette','reading-paper':'paper','startup-view':'startup','reading-size':'size','reading-font':'font','reading-spacing':'spacing','ocr-language':'ocrLanguage','resume-progress':'resume','auto-analyze':'analyze','weekly-goal':'goal','study-reminder':'reminder','reminder-time':'time'})) {
  const input = byId(id);
  if (input.type === 'checkbox') input.checked = workspacePrefs[field];
  else input.value = workspacePrefs[field];
  input.onchange = () => {
    if (!input.checkValidity()) return;
    workspacePrefs[field] = input.type === 'checkbox' ? input.checked : input.value;
    localStorage.setItem('workspace-preferences', JSON.stringify(workspacePrefs));
    applyWorkspacePrefs();
    if(id==='reading-size')byId('reading-size-value').value=input.value+' px';
  };
  if(input.type==='range')input.oninput=input.onchange;
}
applyWorkspacePrefs();
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyWorkspacePrefs);
setInterval(() => {
  if (view === 'reader' && !document.hidden) {
    recordStudy('seconds', 15);
    const lesson=book.chapters[chapterIndex]?.lessons[lessonIndex],language=book.explanationLanguage||'zh';
    if(studyMode==='lesson'&&recordLessonReading(lesson,language,15)&&lesson.readingRecords[language].seconds%60===0)void save(book).catch(()=>{});
  }
  const now = new Date();
  if (workspacePrefs.reminder && !document.hidden && now.toTimeString().slice(0,5) === workspacePrefs.time &&
      !studyLog[dayKey()]?.reminded) {
    recordStudy('reminded', 1);
    notify('到学习时间了。可以从书架继续上次的进度。');
  }
}, 15000);
if(backgroundModule){
  taskClient=new backgroundModule.TaskClient({initial:initialBackground.tasks,onTask:receiveBackgroundTask,onResult:refreshBackgroundResult,onError:error=>status(error.message)});
  const importTask=initialBackground.tasks.toReversed().find(job=>['import','outline'].includes(job.kind)&&['queued','running','error','waiting'].includes(job.status));
  const unfinished=books.find(item=>!item.deletedAt&&(item.importUploadPending||item.importProgress?.status==='paused'&&item.structureVersion!==2||item.researchImport&&item.importProgress?.status==='complete'));
  const importing=books.find(item=>item.id===importTask?.bookId)||unfinished;
  if(importing)pendingImport={target:importing,taskId:importTask?.id};
}
showView(['reader', 'shelf', 'research', 'preferences','importing'].includes(initialView) ? initialView : 'home');
if(pendingImport?.target.researchImport)finishImport(pendingImport.target);
taskClient?.start();
if(view==='reader')void ensureSectionDirectory(book);
if (view === 'reader' && workspacePrefs.analyze) void makeOutline();






