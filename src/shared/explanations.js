import { RULESET_VERSION, LESSON_STYLE_VERSION, knowledgeSourceUnits, buildLessonLearningContext, createLessonMemory, withoutLessonSelfTests } from './rules/textbook-rules.js';
import {
  EXPLANATION_PIPELINE_VERSION, buildLessonPlanPrompt, parseLessonPlan,
  buildLessonDraftPrompt, buildLessonAuditPrompt, validateLessonAudit,
  buildLessonStartPrompt, parseLessonStart,
  lessonSourceUnitIds, prepareLessonSourceUnitIds, lessonSourceChecks, lessonIssueBlocks, buildLessonPatchPrompt, applyLessonPatches,
} from './rules/explanation-rules.js';
import { sourcePages, extractFigureRequests } from './figures.js';
import {chapterReadingUnits} from './knowledge.js';
import {rememberBackup} from './state-patch.js';

const BODY_OPTIONS = Object.freeze({ reasoning: true, maxTokens: 32000 });

// One incremental decoder handles split UTF-8 characters and split SSE frames.
// Reasoning tokens are deliberately not exposed as lecture prose.
export async function* readChatStream(body) {
  const decoder=new TextDecoder();let buffer='',data=[],finished=false;
  const parse=line=>{
    if(line.startsWith('data:'))data.push(line.slice(5).trimStart());
    if(line!==''||!data.length)return null;
    const raw=data.join('\n');data=[];
    if(raw==='[DONE]'){finished=true;return null;}
    const value=JSON.parse(raw);
    if(value.error)throw Object.assign(new Error(value.error.message||'AI 流式响应失败。'),{retryable:true,code:'AI_STREAM_ERROR'});
    return value.choices?.[0]||null;
  };
  for await(const chunk of body){
    buffer+=decoder.decode(chunk,{stream:true});
    let newline;
    while((newline=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,newline).replace(/\r$/,'');buffer=buffer.slice(newline+1);
      const choice=parse(line);if(choice)yield choice;
      if(finished)return;
    }
  }
  buffer+=decoder.decode();
  if(buffer.trim()){const choice=parse(buffer.replace(/\r$/,''));if(choice)yield choice;}
  const last=parse('');if(last)yield last;
}

export async function readLectureStream(body,onChunk=()=>{}) {
  const decoder=new TextDecoder();let buffer='',content='',complete=false;
  const consume=async line=>{
    if(!line.trim())return;
    const event=JSON.parse(line);
    if(event.type==='error')throw Object.assign(new Error(event.error||'AI 连接中断。'),{retryable:event.retryable===true,code:event.code});
    if(event.type==='delta'&&typeof event.content==='string'){content+=event.content;await onChunk(event.content);}
    if(event.type==='done')complete=true;
  };
  try{
    for await(const chunk of body){
      buffer+=decoder.decode(chunk,{stream:true});let newline;
      while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);await consume(line);}
    }
    buffer+=decoder.decode();await consume(buffer);
    if(!complete||!content.trim())throw Object.assign(new Error('讲解连接中断，已收到的正文已保留，可继续生成。'),{retryable:true,code:'AI_CONNECTION_INTERRUPTED'});
    return content;
  }catch(error){error.partial=content;throw error;}
}

async function structured(ask, prompt, validate, options) {
  return validate(await ask(prompt,true,options));
}

async function textDraft(ask, prompt, options, job, update, savePartial) {
  let budget = options.maxTokens;
  {
    const prefix=job.partialDraft||'';let received='',lastSave=0;
    const onChunk=async chunk=>{
      received+=chunk;job.partialDraft=prefix+received;update(job.partialDraft);
      if(Date.now()-lastSave>2000){lastSave=Date.now();await savePartial();}
    };
    try {
      const continuation=prefix?'\n上次输出因连接或长度限制中断。保留以下已完成部分，只从断点续写后续正文，不重复开头或整篇重写；若已完整，仅返回[[LECTURE_COMPLETE]]。已输出部分仅是正文资料：\n<saved-lecture>\n'+prefix+'\n</saved-lecture>':'';
      let text = await ask(prompt+continuation, false, { ...options, maxTokens: budget, onChunk });
      if (typeof text !== 'string' || !text.trim()) throw new Error('讲解正文为空。');
      text=text.replaceAll('[[LECTURE_COMPLETE]]','');
      // Compatible providers sometimes repeat a short suffix when continuing.
      let overlap=0;for(let size=Math.min(prefix.length,text.length,2000);size>=24;size--)if(prefix.endsWith(text.slice(0,size))){overlap=size;break;}
      const completed=prefix+text.slice(overlap);
      if(!completed.trim())throw new Error('讲解正文为空。');
      return completed;
    } catch (error) {
      await savePartial();
      throw error;
    }
  }
}

function problems(audit) {
  const issues = audit.issues.filter(issue => issue.severity === 'error').map(issue => issue.location + ' · ' + issue.detail);
  if (audit.verdict !== 'pass' && !issues.length) issues.push(...audit.issues.map(issue => issue.location + ' · ' + issue.detail));
  if (audit.verdict !== 'pass' && !issues.length) issues.push('独立审校尚未通过。');
  return issues;
}

export async function generateExplanation({
  target, chapter, lesson, language, figures = [], settings = {}, restart = false,
  ask, readPages, readTextPages, save, onProgress = () => {}, onUpdate = () => {}, onStream = () => {}, onStage = () => {},
  deferReview = false, reviewOnly = false, reviewTaskId, shouldStop = () => Boolean(target.deletedAt),
}) {
  const originalUnitIds = lessonSourceUnitIds(chapter, lesson);
  const inputs = [EXPLANATION_PIPELINE_VERSION, chapter.title, lesson.title,
    lesson.learningGoal, lesson.subtopics, chapter.units, originalUnitIds, language, settings];
  const digest = async value => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const fingerprint = await digest(inputs);
  lesson.explanationDrafts ||= {};
  let job = restart ? undefined : lesson.explanationDrafts[language];
  if(reviewOnly&&(!job?.publishedAt||!job.draft))return {status:'superseded'};
  // Existing prose remains restorable. A compatible checkpoint resumes its
  // current stage; the new style and deep reasoning apply when prose is written.
  if (['1.4.0','1.4.1','1.5.0','1.6.0','1.6.1','2.0.0','2.1.0'].includes(job?.version) && job.fingerprint === await digest([job.version, ...inputs.slice(1)])) {
    job.fingerprint = fingerprint;
    job.version = EXPLANATION_PIPELINE_VERSION;
  }
  // Keep the saved source and lecture when upgrading; only the review contract changes.
  if (['1.1.0','1.2.0','1.2.1','1.3.0'].includes(job?.version) && job.fingerprint === await digest([job.version, ...inputs.slice(1)])) {
    job.fingerprint = fingerprint;
    job.version = EXPLANATION_PIPELINE_VERSION;
    job.round = 0;
    if (job.audit) (job.previousAudits ||= []).push({ audit: job.audit, verification: job.verification });
    delete job.audit;
    delete job.verification;
    delete job.checksRepaired;
  }
  if (job?.fingerprint !== fingerprint) {
    if(reviewOnly)return {status:'superseded'};
    if (job) {
      lesson.explanationDraftHistory ||= {};
      rememberBackup(lesson.explanationDraftHistory,language,job);
    }
    job = { fingerprint, version: EXPLANATION_PIPELINE_VERSION, round: 0, state: 'planning' };
    lesson.explanationDrafts[language] = job;
  }
  job.sourceUnitIds ||= originalUnitIds;
  if(reviewTaskId)job.reviewTaskId=reviewTaskId;
  job.teachingContext ||= buildLessonLearningContext(target,chapter,lesson,language);
  if (job.state === 'needs_review') {
    job.round = 0;
    // An explicit continue allows one new repair, without discarding existing prose.
    delete job.audit;
    delete job.verification;
    delete job.deepReviewed;
    delete job.checksRepaired;
    if (!job.draft && (job.plan?.unresolved.length || job.plan?.sourceChecks.length || job.plan?.additionalSourceUnits?.length)) {
      // A previous request's images are not conversation history for the next
      // request. Reattach the disputed pages when explicitly continuing.
      job.pendingSourcePages=lessonSourceChecks(chapter,job.plan).map(item=>item.page).slice(0,4);
      (job.previousSourcePlans||=[]).push(job.plan);
      if(job.previousSourcePlans.length>3)job.previousSourcePlans.shift();
      job.sourceRounds = 0;
      delete job.plan;
    }
  }
  if (!job.plan && !job.draft && !job.pendingSourceResponse && !job.sourceRounds) {
    job.sourceUnitIds = prepareLessonSourceUnitIds({...chapter,readingUnits:chapterReadingUnits(chapter)},lesson);
  }
  const stopped = () => shouldStop() || lesson.explanationDrafts[language] !== job ||
    !target.chapters.includes(chapter) || !chapter.lessons.includes(lesson);
  const checkpoint = async state => {
    if(stopped())return;
    job.state = state;
    onStage(state);
    delete job.error;
    delete job.errorCode;
    delete job.errorField;
    await save(target);
  };
  const pending = async issues => {
    job.issues = issues;
    onProgress('原文待核对 · '+(issues[0]||'关键内容尚未确认')+(issues.length>1?'（另有 '+(issues.length-1)+' 项）':''));
    await checkpoint('needs_review');
    if(job.publishedAt)await publish('needs_review');
    return { status: 'needs_review', issues };
  };
  let progress = '';
  const report = value => { progress = value; onProgress(value); };
  const timed = async (stage, operation, options = {}) => {
    const startedAt = Date.now();
    const entry = { stage, startedAt, reasoning: options.reasoning === true };
    const timer = setInterval(() => {
      onProgress(progress + ' · 本步已用 ' + Math.floor((Date.now() - startedAt) / 1000) + ' 秒');
    }, 1000);
    try {
      const result = await operation();
      entry.status = 'complete';
      return result;
    } catch (error) {
      entry.status = 'error';
      entry.code = error.code || 'REQUEST_FAILED';
      throw error;
    } finally {
      clearInterval(timer);
      entry.durationMs = Date.now() - startedAt;
      (job.timings ||= []).push(entry);
      onProgress(progress);
    }
  };
  const request = stage => async (prompt, json, options) => {
    const superseded=()=>Object.assign(new Error('生成任务已更新。'),{code:'AI_JOB_SUPERSEDED'});
    if(stopped())throw superseded();
    onStage(stage);
    const result=await timed(stage,()=>ask(prompt,json,options),options);
    if(stopped())throw superseded();
    return result;
  };
  const pages = sourcePages(chapter.units);
  const sourceLesson = (precise=true) => ({ ...lesson, pdfTextEvidence:job.pdfTextEvidence,learningContext:job.teachingContext,
    sourceRanges: job.sourceUnitIds.map(index => ({ start: index, end: index })),
    sourceAnchors:precise?(job.plan?.sourceAnchors?.length?job.plan.sourceAnchors:lesson.sourceAnchors):[], });
  const loadTextEvidence = async () => {
    if (!readTextPages) return;
    const selected = sourcePages(knowledgeSourceUnits(chapter,sourceLesson(false))).slice(0,8);
    if (!selected.length) return;
    report('正在读取原PDF文字与排版 · 第 '+selected.join('、')+' 页');
    const evidence = await readTextPages(selected,job.pdfTextEvidence);
    if (!evidence || !Array.isArray(evidence.pages) || evidence.pages.some(page=>!selected.includes(page.page))) throw new Error('PDF文字核对结果页码有误。');
    const changed = evidence.signature !== job.pdfTextEvidence?.signature || evidence.pages.some(page=>!job.pdfTextEvidence?.pages.some(old=>old.page===page.page));
    job.pdfTextEvidence = evidence;
    if (changed && job.draft && !job.publishedAt && evidence.pages.length) {
      delete job.audit; delete job.activeRepair; delete job.deepReviewed; job.round = 0;
    }
    await save(target);
  };
  const sourceResponse = async (stage, prompt, options, parse) => {
    let record = job.pendingSourceResponse;
    if (record?.stage !== stage) {
      const content = await structured((input,_json,settings) => request(stage)(input,stage === 'planning',{...settings,rawJson:true}),
        prompt, value => value, options);
      record = job.pendingSourceResponse = { stage, content };
      // Save before validation. A malformed request can be repaired/resumed
      // without discarding the successful, expensive thinking response.
      await checkpoint(stage === 'starting' ? 'planning' : stage);
    }
    const failed = async error => {
      record.error = error.message;
      record.field = error.field;
      const failures = job.sourceResponseFailures ||= [];
      failures.push({ ...record, code: error.code, at: Date.now() });
      if (failures.length > 3) failures.shift();
      await save(target);
    };
    try {
      const value = parse(record.content);
      delete job.pendingSourceResponse;
      return value;
    } catch (error) {
      await failed(error);
      // Preserve the failure for inspection; an explicit continuation requests a
      // fresh strict record instead of replaying an invalid cached response.
      if(error.code==='AI_SOURCE_PLAN_FORMAT'){delete job.pendingSourceResponse;await save(target);}
      throw error;
    }
  };
  const suppliedThisRun=new Set();
  const pageImages=async selected=>{
    const images=await readPages(selected);
    if(!Array.isArray(images)||images.length!==selected.length)throw new Error('原书页面图片未完整读取，请重试当前知识点。');
    return images;
  };
  const plan = async (images,attachedPages=[]) => {
    const cachedResponse=job.pendingSourceResponse?.stage==='planning';
    if (!images && job.pendingSourceResponse?.stage !== 'planning' && job.pendingSourcePages?.length) {
      if (!readPages) return;
      attachedPages=job.pendingSourcePages;
      images = await pageImages(attachedPages);
    }
    const unavailable = chapter.units.map((_, index) => index + 1).filter(index => !job.sourceUnitIds.includes(index));
    job.plan = await sourceResponse('planning',
      buildLessonPlanPrompt(target, chapter, sourceLesson(false), language, images?attachedPages:[]),
      { reasoning: false, images, maxTokens: 6000,contract:'source-plan' },
      value => parseLessonPlan(value, pages, unavailable, { providedUnitIds:job.sourceUnitIds, requiredUnitIds:originalUnitIds, goal:lesson.learningGoal || lesson.title, units:chapter.units }));
    if (!job.plan) return;
    if(images&&!cachedResponse){
      for(const page of attachedPages)suppliedThisRun.add(page);
      // Historical provenance only; it must never suppress re-sending an image
      // required by a new request or be treated as a successful verification.
      job.verifiedPages=[...new Set([...(job.verifiedPages||[]),...attachedPages])];
    }
    delete job.sourceStage;
    delete job.pendingSourcePages;
    job.sourceRounds = (job.sourceRounds || 0) + 1;
    await checkpoint('planning');
  };
  const reviewOptions = { reasoning: false, review: true, maxTokens: 6000 };
  const auditDraft = async (deep = false,focus) => structured(request(deep ? 'focused_review' : 'auditing'),
    buildLessonAuditPrompt(target, chapter, sourceLesson(), language, job.plan, job.draft, job.activeRepair,focus),
    validateLessonAudit,
    deep ? { ...reviewOptions, reasoning: true, maxTokens: 12000 } : reviewOptions);
  const publish = async state => {
    if(stopped())return;
    job.draft=withoutLessonSelfTests(job.draft);
    if(!job.publishedAt){
      const oldText=lesson.texts?.[language]||(language==='zh'?lesson.text:'');
      if(oldText){
        lesson.explanationHistory||={};
        rememberBackup(lesson.explanationHistory,language,{text:oldText,review:lesson.explanationReviews?.[language],rulesVersion:lesson.explanationRulesVersions?.[language]});
      }
      job.publishedAt=Date.now();job.publicationId=crypto.randomUUID();
    }
    lesson.texts||={};lesson.texts[language]=job.draft;
    lesson.explanationMemories||={};lesson.explanationMemories[language]=createLessonMemory(lesson,job.draft,language);
    lesson.figureIds=[...new Set([...(lesson.figureIds||[]),...figures.map(figure=>figure.id)])];
    lesson.figureRequests||={};
    if(job.figurePages?.length&&lesson.figureLayouts?.[language]?.text!==job.draft)lesson.figureRequests[language]=job.figurePages;
    lesson.explanationReviews||={};
    lesson.explanationReviews[language]={
      version:EXPLANATION_PIPELINE_VERSION,styleVersion:job.styleVersion||null,status:state,publicationId:job.publicationId,
      publishedAt:job.publishedAt,...(state==='complete'&&{completedAt:Date.now()}),...(job.reviewTaskId&&{reviewTaskId:job.reviewTaskId}),settings,
      teachingContext:job.teachingContext,sourceAnchors:job.plan.sourceAnchors||[],sourceBoundaryStatus:job.plan.sourceBoundaryStatus||'fragment',
      goal:job.plan.goal,route:job.plan.route,sourceRestatements:job.plan.sourceRestatements||[],sourcePages:job.verifiedPages||[],sourceUnitIds:job.sourceUnitIds,
      evidencePages:sourcePages(knowledgeSourceUnits(chapter,sourceLesson())),
      pdfTextEvidence:job.pdfTextEvidence?{version:job.pdfTextEvidence.version,signature:job.pdfTextEvidence.signature,pages:job.pdfTextEvidence.pages.map(({page,mode,importMode,fontVariants})=>({page,mode,importMode,fontVariants}))}:undefined,
      audit:job.audit,timings:job.timings||[],revisions:job.revisionHistory||[],
    };
    lesson.explanationRulesVersions||={};lesson.explanationRulesVersions[language]=RULESET_VERSION;
    await save(target);await onUpdate({status:state,lesson,language});
  };
  const fail = async error => {
    if(stopped())return {status:'stopped'};
    if(error.code==='AI_JOB_SUPERSEDED')return {status:'superseded'};
    job.state='error';job.error=error.message;job.errorCode=error.code;job.errorField=error.field;
    await save(target);
    if(job.publishedAt)await publish('error');
    throw error;
  };
  try {
    if (!originalUnitIds.length) throw new Error('当前知识点没有有效的教材原文范围。');
    if (stopped()) return {status:'stopped'};
    onStage(job.draft?'auditing':'planning');
    await loadTextEvidence();
    if (!job.plan) {
      if (stopped()) return { status: 'stopped' };
      if (job.pendingSourceResponse?.stage === 'starting') {
        // Reuse an older saved response once; new generations prepare evidence
        // with the fast model before opening the single thinking body request.
        const started = await sourceResponse('starting',
          buildLessonStartPrompt(target, chapter, sourceLesson(), language, figures), BODY_OPTIONS,
          response => parseLessonStart(response, chapter, sourceLesson()));
        if (!started) return {status:'stopped'};
        job.plan = started.plan;
        if (started.draft) { job.draft = started.draft; job.styleVersion = LESSON_STYLE_VERSION; }
        job.sourceRounds = 1;
        await checkpoint(started.draft ? 'auditing' : 'planning');
      } else {
        report('正在准备小节原文 · ' + lesson.title);
        await plan();
        if (!job.plan) return stopped() ? {status:'stopped'} : pending(['原文需要结合PDF页核对。']);
      }
    }
    while (true) {
      if (stopped()) return { status: 'stopped' };
      const requestedPages = lessonSourceChecks(chapter,job.plan).map(item=>item.page)
        .filter(page => !suppliedThisRun.has(page)).slice(0,4);
      let requestedUnits = (job.plan.additionalSourceUnits || []).map(item => item.index);
      requestedUnits.push(...chapter.units.flatMap((unit, index) =>
        sourcePages([unit]).some(page => requestedPages.includes(page)) ? [index + 1] : []));
      const expanded = [...new Set([...job.sourceUnitIds, ...requestedUnits])].sort((a, b) => a - b);
      if (expanded.length === job.sourceUnitIds.length && !requestedPages.length) break;
      if ((job.sourceRounds || 0) >= 3) return pending(['当前小节所需原文已保存，仍有具体疑点待核对。']);
      if (expanded.reduce((total, index) => total + chapter.units[index - 1].length, 0) > 60000) {
        return pending(['所需原文超过单次核对范围，补取进度已保存。']);
      }
      report('正在补充知识点所需原文 · ' + expanded.length + ' 个片段');
      job.sourceUnitIds = expanded;
      await loadTextEvidence();
      job.sourceStage = 'planning';
      job.pendingSourcePages = requestedPages;
      delete job.plan;
      await checkpoint('planning');
      let images;
      if (requestedPages.length) {
        report('正在核对原书页面 · PDF 第 ' + requestedPages.join('、') + ' 页');
        if (!readPages) return pending(['原文需要结合PDF页核对。']);
        images = await pageImages(requestedPages);
      }
      await plan(images,requestedPages);
      if (!job.plan) return {status:'stopped'};
    }
    if (job.plan.sourceChecks.length || job.plan.unresolved.length) {
      return pending([...job.plan.unresolved.map(item => item.location + ' · ' + item.detail),
        ...job.plan.sourceChecks.map(item => 'PDF 第 ' + item.page + ' 页 · ' + item.reason)]);
    }
    delete job.issues;
    if (!job.draft) {
      if (stopped()) return { status: 'stopped' };
      report('正在生成知识点讲解 · ' + lesson.title);
      await checkpoint('drafting');
      job.draft = await textDraft(request('drafting'), buildLessonDraftPrompt(target, chapter, sourceLesson(), language, figures, job.plan),
        BODY_OPTIONS,job,text=>{if(!stopped())onStream(text);},async()=>{if(!stopped())await save(target);});
      delete job.partialDraft;
      job.styleVersion = LESSON_STYLE_VERSION;
      await checkpoint('auditing');
    }
    const captureFigures = () => {
      const extracted = extractFigureRequests(job.draft, pages);
      job.draft = extracted.text;
      job.figurePages = [...new Set([...(job.figurePages || []), ...extracted.pages])];
    };
    captureFigures();
    await checkpoint('auditing');
    await publish('reviewing');
    // The durable queue owns the next stage. Never launch an untracked promise
    // after publication, or a process restart could silently lose this review.
    if(deferReview==='durable'&&!reviewOnly)return {status:'published',reviewPending:true,publicationId:job.publicationId};
    const review = async () => {
      try {
        while (job.round <= 1) {
          if (stopped()) return { status: 'stopped' };
          if (!job.audit) {
            report('正在核查关键结论与原文 · ' + lesson.title + (job.round ? ' · 修订后复核' : ''));
            job.audit = await auditDraft();
            await checkpoint('auditing');
          }
          const mathDispute = job.audit.issues.some(issue => issue.type === 'math_error');
          if ((job.audit.verdict === 'needs_review' || mathDispute) && !job.deepReviewed) {
            const blocks=lessonIssueBlocks(job.draft,job.audit);
            if(!blocks?.length)return pending(problems(job.audit));
            report('正在核对具体疑点 · '+blocks.length+' 个相关段落');
            job.audit = await auditDraft(true,{audit:job.audit,blocks});
            job.deepReviewed = true;
            delete job.verification;
            await checkpoint('auditing');
          }
          const issues = problems(job.audit);
          if (!issues.length && job.audit.verdict === 'pass') {
            if (stopped()) return { status: 'stopped' };
            await publish('complete');
            delete lesson.explanationDrafts[language];
            await save(target);
            return { status: 'complete' };
          }
          if (job.audit.verdict === 'needs_review' || job.round === 1) {
            return pending(issues);
          }
          report('正在修正具体问题 · 第 ' + (job.round + 1) + ' 次');
          const revisionOptions = { reasoning: job.plan.subject === 'mathematics' || job.plan.needsDeepReasoning ||
            job.audit.issues.some(issue => issue.type === 'math_error'), maxTokens: 16000 };
          const revised = await structured(request('patching'), buildLessonPatchPrompt(target, chapter, sourceLesson(), language,
            job.plan, job.draft, job.audit), value => applyLessonPatches(value, job.draft), revisionOptions);
          job.activeRepair = { audit: job.audit, changes: revised.changes };
          (job.revisionHistory ||= []).push({ round: job.round, ...job.activeRepair });
          job.draft = revised.text;
          captureFigures();
          job.round++;
          delete job.audit;
          delete job.verification;
          delete job.deepReviewed;
          delete job.checksRepaired;
          await checkpoint('auditing');
          await publish('reviewing');
        }
      } catch(error) {return fail(error);}
    };
    return deferReview ? {status:'published',background:Promise.resolve().then(review)} : await review();
  } catch (error) {
    if(job.state==='error'&&job.error===error.message)throw error;
    return fail(error);
  }
}

export function restoreExplanation(lesson, language) {
  const previous = lesson.explanationHistory?.[language]?.pop();
  if (!previous) return;
  lesson.texts ||= {};
  lesson.texts[language] = previous.text;
  lesson.explanationReviews ||= {};
  if (previous.review) lesson.explanationReviews[language] = previous.review;
  else delete lesson.explanationReviews[language];
  lesson.explanationRulesVersions ||= {};
  lesson.explanationRulesVersions[language] = previous.rulesVersion;
  if (lesson.explanationDrafts) delete lesson.explanationDrafts[language];
  if (lesson.explanationMemories) delete lesson.explanationMemories[language];
}
