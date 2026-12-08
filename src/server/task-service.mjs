import {TaskQueue,serialResource,boundedResource} from './task-queue.mjs';
import {snapshot,changes,applyChanges,retainLatestBackups,rememberBackup} from '../shared/state-patch.js';
import {serverAsk} from './server-ai.mjs';
import {organizeBook} from './outline-worker.mjs';
import {pdfRuntime} from './pdf-worker.mjs';
import {importPdfInProcess} from './pdf-import-process.mjs';
import {withResource} from './resource-gate.mjs';
import {chapterReadingUnits,readingUnitState,readingUnitLessons,generateReadingUnitKnowledge} from '../shared/knowledge.js';
import {generateExplanation} from '../shared/explanations.js';
import {readPdfTextEvidence,PDF_TEXT_EVIDENCE_VERSION} from '../shared/math-content.js';
import {readPdfPageImages,sourcePages,prepareTextbookFigures,buildFigurePlacementPrompt,insertFigureReferences,cachedFigurePlacement} from '../shared/figures.js';
import {knowledgeSourceUnits,TEACHING_FLOW_VERSION,buildExerciseReviewPrompt,validateExerciseReview,exerciseReviewKey} from '../shared/rules/textbook-rules.js';
import {marked} from 'marked';
import * as codec from 'fflate';
import {generateAssessment,gradeAssessment,analyzeGraph} from '../shared/assessment.js';
import {executeResearchJob} from './research-service.mjs';
import {createHash} from 'node:crypto';

const flow=(stage=0)=>({version:TEACHING_FLOW_VERSION,stage,status:'running',startedAt:Date.now(),phaseStartedAt:Date.now(),detail:''});
export function createTaskService(library,{askFactory=serverAsk,resolveAI,pdfRuntimeFactory=pdfRuntime,pdfResource,importPdfFactory=importPdfInProcess}={}){
 const serialPdf=serialResource(),pdfWork=pdfResource||((operation,signal)=>serialPdf(()=>withResource('pdf',operation,signal),signal)),aiWork=boundedResource(2);
 const readSource=async id=>{try{return new Blob([await library.readEncrypted('source',id)]);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
 const queue=new TaskQueue({
  load:async()=>{try{return JSON.parse((await library.readEncrypted('jobs','queue')).toString());}catch(error){if(error.code==='ENOENT')return [];throw error;}},
  save:data=>library.writeEncrypted('jobs','queue',Buffer.from(JSON.stringify(data))),
  onError:error=>console.error('后台任务存储失败：',error.message),
  execute:async(job,ctx)=>{
   if(job.kind==='research')return executeResearchJob({job,ctx,library,resolveAI,askFactory});
   const target=await library.getBook(job.bookId);if(target.deletedAt)throw Object.assign(Error('教材已移入回收站。'),{code:'TASK_CANCELLED'});
   let base=snapshot(target),saving=Promise.resolve(),bookRevision=0;
   const save=()=>{
    const operation=saving.then(async()=>{
     const draft=lesson?.explanationDrafts?.[job.language];if(draft&&job.kind==='explanation'){draft.backgroundTaskId=job.id;job.input.restart=false;}if(draft&&job.kind==='review')draft.reviewTaskId=job.id;
     retainLatestBackups(target);const next=snapshot(target),patches=changes(base,next);
     if(patches.length){
      if(library.patchBook){
       const assertions=[{path:['deletedAt'],value:base.deletedAt,message:'教材已移入回收站。'}];
       if(job.kind==='review')assertions.push({path:['chapters',String(job.chapterIndex),'lessons',String(job.lessonIndex),'explanationDrafts',job.language,'publicationId'],value:job.publicationId,message:'后台核查已由新版讲解替代。'});
       if(job.kind==='figures'&&figureText!==undefined&&patches.some(patch=>patch.path[0]==='chapters'))assertions.push({path:['chapters',String(job.chapterIndex),'lessons',String(job.lessonIndex),'texts',job.language],value:figureText,message:'插图任务已由新版讲解替代。'});
       if(job.kind==='exercise-grade'){
        const path=['chapters',String(job.chapterIndex),'lessons',String(job.lessonIndex),'exercises',job.language,'questions',String(job.questionIndex)];
        let original=base;for(const part of path)original=original?.[part];
        if(!original||exerciseReviewKey(original)!==job.exerciseSignature)throw Error('题目或作答已更新，旧评阅结果未采用。');
        assertions.push({path,value:original,message:'题目或作答已更新，旧评阅结果未采用。'});
       }
       try{await library.patchBook(target.id,patches,{assertions});}catch(error){if(/已由新版讲解替代/.test(error.message))error.code='AI_JOB_SUPERSEDED';throw error;}
      }else await library.updateBook(target.id,latest=>{
       if(latest.deletedAt)throw Object.assign(Error('教材已移入回收站。'),{code:'TASK_CANCELLED'});
       const latestLesson=latest.chapters[job.chapterIndex]?.lessons[job.lessonIndex];
       if(job.kind==='review'&&(latestLesson?.explanationReviews?.[job.language]?.publicationId!==job.publicationId||latestLesson?.explanationDrafts?.[job.language]?.publicationId!==job.publicationId))throw Object.assign(Error('后台核查已由新版讲解替代。'),{code:'AI_JOB_SUPERSEDED'});
       if(job.kind==='figures'&&figureText!==undefined&&patches.some(patch=>patch.path[0]==='chapters')&&latestLesson?.texts?.[job.language]!==figureText)throw Object.assign(Error('插图任务已由新版讲解替代。'),{code:'AI_JOB_SUPERSEDED'});
       if(job.kind==='exercise-grade'){const current=latest.chapters[job.chapterIndex]?.lessons[job.lessonIndex]?.exercises?.[job.language]?.questions?.[job.questionIndex];if(!current||exerciseReviewKey(current)!==job.exerciseSignature)throw Error('题目或作答已更新，旧评阅结果未采用。');}
       applyChanges(latest,patches);
      });
     }
     base=next;await ctx.update({bookRevision:++bookRevision});
    });saving=operation.catch(()=>{});return operation;
   };
   const resolved=resolveAI?await resolveAI({...job.input.settings,key:ctx.runtime.key}):null;
   const baseAsk=askFactory(resolved||job.input.settings||{},resolved?.key||ctx.runtime.key,ctx.signal),ask=(prompt,json,options={})=>aiWork(()=>baseAsk(prompt,json,{...options,...(job.kind==='review'&&{background:true})}),ctx.signal),stopped=()=>ctx.signal.aborted||!!target.deletedAt;
   let currentFlow=flow(),stageName='preparing',lastProgress=0,progressWrite=Promise.resolve();
   const report=(detail,stage=currentFlow.stage,status='running',extra={})=>{
    const figurePhaseChanged=job.kind==='figures'&&currentFlow.detail!==detail;
    if(currentFlow.stage!==stage){currentFlow.phaseStartedAt=Date.now();currentFlow.fraction=null;}
    Object.assign(currentFlow,{detail,stage,status,...extra});
    if(figurePhaseChanged||Date.now()-lastProgress>150||status!=='running'){lastProgress=Date.now();progressWrite=ctx.update({stage:stageName,detail,progress:snapshot(currentFlow)});progressWrite.catch(()=>{});}
   };
   let chapter,unit,state,lesson,figureText;
   async function syncSharedMaterial(fields){
    await saving;const latest=await library.getBook(target.id);if(latest.deletedAt)throw Object.assign(Error('教材已移入回收站。'),{code:'TASK_CANCELLED'});
    for(const field of fields){if(Object.hasOwn(latest,field)){target[field]=snapshot(latest[field]);base[field]=snapshot(latest[field]);}else{delete target[field];delete base[field];}}
   }
   try{
    if(job.kind==='exercise-grade'){
     chapter=target.chapters[job.chapterIndex];lesson=chapter?.lessons[job.lessonIndex];
     const question=lesson?.exercises?.[job.language]?.questions?.[job.questionIndex];
     if(!question||exerciseReviewKey(question)!==job.exerciseSignature)throw Error('题目或作答已更新，请重新提交评阅。');
     report('正在评阅简答题');
     if(question.review?.response!==question.response){
      const result=await ask(buildExerciseReviewPrompt({book:target,chapter,lesson,question,response:question.response,language:job.language}),true,{reasoning:false,contract:'assessment-grades',maxTokens:1400});
      if(stopped())throw Object.assign(Error('评阅已停止，作答已保存。'),{code:'TASK_CANCELLED'});
      question.review={...validateExerciseReview(result),response:question.response,at:Date.now()};
     }
     delete question.reviewError;await save();return {detail:'简答题评阅已完成'};
    }
    if(['assessment','assessment-grade','graph'].includes(job.kind)){
     const test=job.assessmentId&&target.assessments?.[job.assessmentId];
     const options={book:target,test,ask,save,stopped,report:(detail,fraction)=>report(detail,0,'running',{fraction})};
     if(job.kind==='graph')await analyzeGraph({...options,nodeIds:job.input.nodeIds});
     else{if(!test)throw Error('测试记录不存在。');if(job.kind==='assessment')await generateAssessment(options);else await gradeAssessment(options);}
     report(job.kind==='graph'?'知识关系已更新':job.kind==='assessment'?'测试已就绪':'测试报告已就绪',0,'complete',{fraction:1});
     return {detail:currentFlow.detail};
    }
    if(job.kind==='import'||job.kind==='outline'){
     const restartingOutline=job.kind==='outline'&&job.input.restart===true;
     if(restartingOutline){job.input.rebuildOutline=true;}
     currentFlow=target.importProgress||=flow();
     if(job.kind==='import'&&!target.importContentReady){
      report('正在读取原PDF',0);await pdfWork(resourceSignal=>{const signal=resourceSignal||ctx.signal;return library.withSourceFile(target.id,sourcePath=>importPdfFactory(target,{sourcePath,save,signal,dataDirectory:library.dataDirectory,report:detail=>report(detail,0),onPageProgress:({completed,total})=>report('内容识别 · '+completed+' / '+total+' 页',0,'running',{fraction:total?completed/total:0})}),{signal});},ctx.signal);
      target.importContentReady=true;await save();
     }
     report('按原书目录确认章节和范围',1);await save();
     if(job.input.analyze!==false||target.structureVersion===2){
      await organizeBook(target,{ask,save:async item=>{if(job.input.rebuildOutline)job.input.restart=false;await save(item);},report:detail=>report(detail,1),stopped,rebuild:job.input.rebuildOutline===true,restart:restartingOutline,
       refreshBeforeApply:async()=>{const latest=await library.getBook(target.id);if(latest.deletedAt)throw Error('教材已移入回收站。');target.chapters=latest.chapters;target.readingPosition=latest.readingPosition;}});
      report('章节目录已就绪，选择章节生成知识点',2,'complete');
     }
     else{report('内容已识别，点击继续确认章节目录',1,'paused');await save();return {waiting:true,detail:currentFlow.detail};}
     await save();return {detail:'导入与章节整理已完成'};
    }
    chapter=target.chapters[job.chapterIndex];
    if(!chapter||job.input.chapterTitle&&chapter.title!==job.input.chapterTitle)throw Error('章节目录已变化，请重新选择章节。');
    unit=chapterReadingUnits(chapter).find(unit=>unit.id===job.unitId)||chapterReadingUnits(chapter)[0];
    if(job.kind==='knowledge'){
     if(!unit||unit.id!==job.unitId)throw Error('本节范围已变化，请重新选择。');
     state=readingUnitState(chapter,unit,{create:true});currentFlow=state.knowledgeProgress||=flow();state.processing=true;chapter.processing=true;
     if(job.input.restart){if(state===chapter){delete chapter.knowledgeDraft;delete chapter.knowledgeIntegrationDraft;chapter.needsKnowledgeRefresh=true;}else{if(state.workingChapter)rememberBackup(state,'draftHistory',state.workingChapter);delete state.workingChapter;state.needsKnowledgeRefresh=true;}job.input.restart=false;await save();}
     report('正在整理本节知识点',0);await save();
     const done=await generateReadingUnitKnowledge({target,chapter,unit,ask,save,shouldStop:stopped,onProgress:detail=>report(detail,0)});
     if(!done){if(stopped())throw Object.assign(Error('任务已停止。'),{code:'TASK_CANCELLED'});throw Error(state.error||chapter.error||'当前步骤未完成，已保留进度。');}
     delete state.error;report('知识点已就绪，选择后可生成详解',0,'complete');await save();return {detail:'本节知识点已生成'};
    }
    lesson=chapter.lessons[job.lessonIndex];
    if(!lesson||job.input.lessonTitle&&lesson.title!==job.input.lessonTitle)throw Error('知识点已变化，请重新选择。');
    if(job.kind==='explanation'&&job.input.skipExisting&&(lesson.texts?.[job.language]||(job.language==='zh'?lesson.text:''))?.trim())return {detail:'已有讲解，已跳过'};
    const language=job.language;
    const figureInput=()=>({...job.input,publicationId:lesson.explanationReviews?.[language]?.publicationId,textSignature:createHash('sha256').update(lesson.texts?.[language]||(language==='zh'?lesson.text:'')||'').digest('hex'),restart:false});
    if(job.kind==='review'&&(lesson.explanationReviews?.[language]?.publicationId!==job.publicationId||lesson.explanationDrafts?.[language]?.publicationId!==job.publicationId))return {detail:'当前讲解已变化，旧核查任务已跳过'};
    if(job.kind==='figures'){
     lesson.figureProgresses||={};currentFlow=lesson.figureProgresses[language]=flow();stageName='figures';
     try{await supplement();report('教材插图已补充',2,'complete');await save();return {detail:'教材插图已补充'};}
     catch(error){lesson.figureError=error.message;await save();throw error;}
    }
    if(job.kind==='review'){currentFlow=flow(2);stageName='auditing';}else{lesson.explanationProgresses||={};currentFlow=lesson.explanationProgresses[language]||=flow();}currentFlow.key=JSON.stringify([lesson.title,lesson.sourceRanges,lesson.start,lesson.end,language]);
    const result=await generateExplanation({target,chapter,lesson,language,settings:job.input.settings||{},restart:job.kind==='explanation'&&!!job.input.restart,ask,save,shouldStop:stopped,deferReview:job.kind==='review'?false:'durable',reviewOnly:job.kind==='review',reviewTaskId:job.kind==='review'?job.id:undefined,
     figures:sourcePages(knowledgeSourceUnits(chapter,lesson)).flatMap(page=>target.figureCatalog?.[page]?.ids||[]).map(id=>target.figureAssets?.[id]).filter(Boolean),
     readPages:pages=>pdfWork(async resourceSignal=>readPdfPageImages(target,pages,readSource,{...await pdfRuntimeFactory(),signal:resourceSignal||ctx.signal}),ctx.signal),
     readTextPages:async(pages,cached)=>{await syncSharedMaterial(['pdfTextCache','pdfTextOrigins']);const stored=target.pdfTextCache,ready=stored?.version===PDF_TEXT_EVIDENCE_VERSION&&stored.signature&&pages.every(page=>stored.pages?.[page]);const evidence=ready?await readPdfTextEvidence(target,pages,readSource,{codec,cached,signal:ctx.signal}):await pdfWork(async resourceSignal=>readPdfTextEvidence(target,pages,readSource,{pdfjs:(await pdfRuntimeFactory()).pdfjs,codec,cached,signal:resourceSignal||ctx.signal}),ctx.signal);await save();return evidence;},
     onStage:stage=>{stageName=stage;const index=stage==='drafting'?1:/audit|review|patch/.test(stage)?2:0;report(currentFlow.detail,index,['error','needs_review'].includes(stage)?'error':'running');},
     onProgress:detail=>report(detail.replace(/ · 本步已用 \d+ 秒$/,'')),
     onStream:text=>{job.preview=text;report('讲解持续输出 · 已收到 '+text.length+' 字符',1);},
     onUpdate:async event=>{await ctx.update({published:true,bookRevision:++bookRevision});report(event.status==='complete'?'本知识点讲解与后台核查已完成':'正文已可阅读，正在后台核查',2,event.status==='complete'?'complete':'running');},
    });
    job.input.restart=false;
    if(result.status==='superseded')return {detail:'当前讲解已变化，旧核查任务已跳过'};
    if(stopped()||result.status==='stopped')throw Object.assign(Error('任务已停止，进度已保存。'),{code:'TASK_CANCELLED'});
    const draft=lesson.explanationDrafts?.[language];
    if(result.status==='needs_review'||draft?.state==='needs_review'){report(currentFlow.detail,currentFlow.stage,'error');await save();return {waiting:true,detail:currentFlow.detail};}
    if(result.reviewPending){
     const review=await queue.enqueue('review',{...job.input,publicationId:result.publicationId,dependsOn:job.id,restart:false,skipExisting:false},ctx.runtime);
     if(lesson.explanationReviews?.[language])lesson.explanationReviews[language].reviewTaskId=review.id;if(draft)draft.reviewTaskId=review.id;
     report('讲解已生成，后台核查已安排',1,'complete');await save();
     if(lesson.figureRequests?.[language]?.length)await queue.enqueue('figures',{...figureInput(),dependsOn:job.id},ctx.runtime).catch(async error=>{lesson.figureError='未能安排插图补充：'+error.message;await save();});
     return {detail:'讲解已生成，后台核查已安排'};
    }
    report('本知识点讲解与后台核查已完成',2,'complete');await save();
    if(lesson.figureRequests?.[language]?.length)await queue.enqueue('figures',figureInput(),ctx.runtime).catch(async error=>{lesson.figureError='未能安排插图补充：'+error.message;await save();});
    return {detail:'讲解已生成'};
    async function supplement(){
     await syncSharedMaterial(['figureCatalog','figureAssets']);
     const original=lesson.texts?.[language]||(language==='zh'?lesson.text:'')||'';
     figureText=lesson.texts?.[language];
     const pages=lesson.figureRequests?.[language]||sourcePages(knowledgeSourceUnits(chapter,lesson));
     const figures=await prepareTextbookFigures({target,pages,readSource,ask,save,onProgress:detail=>report(detail),runtime:await pdfRuntimeFactory(),signal:ctx.signal,runPdf:pdfWork});
     const blocks=[];let offset=0;for(const token of marked.lexer(original)){offset+=token.raw.length;if(token.type!=='space')blocks.push({text:token.raw,end:offset});}
     let placements=cachedFigurePlacement(lesson.figureLayouts?.[language],original,figures,lesson.figureIds)||null;if(placements){try{insertFigureReferences(original,blocks,{placements},figures);}catch{placements=null;}}
     if(!placements){placements=[];if(figures.length){report('正在选择与讲解相关的教材插图');const result=await ask(buildFigurePlacementPrompt(blocks,figures),true,{contract:'figure-placement',reasoning:false,maxTokens:2000,timeoutMs:30000});insertFigureReferences(original,blocks,result,figures);placements=result.placements;}}
     lesson.figureLayouts||={};lesson.figureLayouts[language]={text:original,placements,figureIds:figures.map(figure=>figure.id)};lesson.figureIds=[...new Set([...(lesson.figureIds||[]),...figures.map(figure=>figure.id)])];delete lesson.figureError;if(lesson.figureRequests)delete lesson.figureRequests[language];await save();
    }
   }catch(error){if(error.code==='AI_JOB_SUPERSEDED')return {detail:'当前讲解已变化，旧任务已跳过'};report(error.message,currentFlow.stage,ctx.signal.aborted?'paused':'error');if(state)state.error=error.message;await save();throw error;}
   finally{if(state){delete state.processing;delete chapter.processing;await save();}await saving;await progressWrite;}
  },
 });
 return queue;
}
