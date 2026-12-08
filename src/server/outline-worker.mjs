import {rememberOutline} from '../shared/state-patch.js';
import {RULESET_VERSION,buildChapterStructurePrompt,validateChapterStructure,buildChapterAssignmentPrompt,chapterAssignmentProposals,completeChapterAssignments} from '../shared/rules/textbook-rules.js';
import {upgradeNativeOutline,pageBookmarkDirectory,rebuildOriginalOutline,repairChapterContinuations} from '../shared/knowledge.js';
async function organizeChapters(target,ctx) {
  const {ask,save,report,stopped}=ctx;
  if(!target.nativeStructure){
    await rebuildOriginalOutline({target,ask,save,onProgress:detail=>report(detail),shouldStop:()=>stopped()});return;
  }
  if(target.nativeStructure){
    const resolved=[];
    for(const chapter of target.chapters){
      if(!chapter.needsStructure){resolved.push(chapter);continue;}
      if(target.deletedAt||stopped())throw new Error('章节识别已停止。');
      if(!chapter.structureResolved){
        report('正在核对原目录疑点 · '+chapter.title);
        chapter.nativeStructureParts||=[];
        for(let offset=0;offset<chapter.units.length;offset+=60){
          if(chapter.nativeStructureParts[offset/60])continue;
          if(target.deletedAt||stopped())throw new Error('章节识别已停止。');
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
    if(target.deletedAt||stopped())return;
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

async function normalizeChapters(target,ctx) {
  const {ask,save,report,stopped}=ctx;
  if(target.chapterRulesVersion!==RULESET_VERSION&&target.sourceUnits?.length&&!target.nativeStructure){delete target.structureVersion;await organizeChapters(target,ctx);if(target.structureVersion!==1)return;}
  report('AI 正在整理文献目录层级与命名…');
  const original = target.chapters;
  const context = original.map((chapter, index) => ({
    id: index + 1, title: chapter.title,unitTitle:chapter.unitTitle, skipped: !!chapter.skipped,
    excerpt: chapter.units?.[0]?.slice(0, 200) || '',
  }));
  const assigned = new Map();
  {
    const missing = context;
    report('AI 正在统一章节 · 已确认 ' + assigned.size + ' / ' + original.length);
    for (let offset = 0; offset < missing.length; offset += 50) {
      if (target.deletedAt) return;
      const batch = missing.slice(offset, offset + 50);
      const requested = new Set(batch.map(item => item.id));
      if(stopped())throw Object.assign(Error('章节整理已停止，进度已保存。'),{code:'TASK_CANCELLED'});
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
}


export async function organizeBook(target,ctx){
 const {save,report,stopped}=ctx;
 if(ctx.rebuild){
  const done=await rebuildOriginalOutline({target,ask:ctx.ask,save,onProgress:report,shouldStop:stopped,restart:ctx.restart,refreshBeforeApply:ctx.refreshBeforeApply,reason:'用户重新整理本书全部章节'});
  if(!done)throw Object.assign(Error('章节整理已暂停，进度已保存。'),{code:'TASK_CANCELLED'});
  return;
 }
 upgradeNativeOutline(target);const repair=pageBookmarkDirectory(target.chapters);
 if(target.structureVersion===2&&!repair)return;
 if(repair)await rebuildOriginalOutline({target,ask:ctx.ask,save,onProgress:report,shouldStop:stopped});
 else if(!target.structureVersion)await organizeChapters(target,ctx);
 if(stopped())throw Object.assign(Error('任务已停止。'),{code:'TASK_CANCELLED'});
 if(target.structureVersion===1)await normalizeChapters(target,ctx);repairChapterContinuations(target);await save(target);
}
