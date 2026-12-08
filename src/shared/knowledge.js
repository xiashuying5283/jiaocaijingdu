import {
  RULESET_VERSION, KNOWLEDGE_GROUPING_VERSION,
  buildKnowledgePointPrompt, validateKnowledgePoints,
  buildDirectKnowledgePrompt, validateDirectKnowledge, buildKnowledgeConsolidationPrompt,
  buildDirectoryCoveragePrompt,applyDirectoryCoverage,
  isLanguageCurriculum,validateCurriculumPoints,KNOWLEDGE_DESIGN_VERSION,
  buildKnowledgeReviewPrompt, validateKnowledgeIntegration,
  resolveSourceAnchors,
  buildOriginalOutlinePrompt,validateChapterStructure,excludedChapter,documentHeadingEvidence,chapterRangesFromStarts,
} from './rules/textbook-rules.js';
import {rememberBackup,rememberOutline} from './state-patch.js';
import {assertAIInputBudget,AI_INPUT_CHARACTER_LIMIT} from './ai-contracts.js';

const INTEGRATION_PIPELINE_VERSION = '2.0.0';
export const READING_UNIT_VERSION = '1.2.0';
export const NATIVE_OUTLINE_VERSION = '1.0.0';
export const SECTION_DIRECTORY_VERSION = '1.0.0';

// A lecture batch uses exactly the selected original section/course and leaves
// saved prose intact. This shared plan is checked again by the local server.
export function unitLecturePlan(book,{chapterIndex,unitId,language='zh'}){
 const chapter=Number.isInteger(chapterIndex)&&book.chapters[chapterIndex];
 if(!chapter||chapter.skipped)throw Error('章节不存在，请重新选择。');
 const unit=chapterReadingUnits(chapter).find(item=>item.id===unitId);
 if(!unit)throw Error('本节或课的范围已变化，请重新选择。');
 if(!['zh','en'].includes(language))throw Error('讲解语言无效。');
 const points=readingUnitLessons(chapter,unit),inputs=[];
 for(const {lesson,index}of points){
  const text=lesson.texts?.[language]||(language==='zh'?lesson.text:'');if(typeof text==='string'&&text.trim())continue;
  inputs.push({bookId:book.id,chapterIndex,chapterTitle:chapter.title,unitId:unit.id,lessonIndex:index,lessonTitle:lesson.title,language,restart:false,skipExisting:true});
 }
 return {total:points.length,skipped:points.length-inputs.length,unitId:unit.id,unitTitle:unit.title,inputs};
}

function courseHeading(text) {
  const match=text.normalize('NFKC').trim().match(/^第\s*(\d+)\s*[课課]/u);
  return match?{number:Number(match[1]),title:text.trim()}:null;
}

function checkedReadingUnits(units, chapter) {
  let next=1;
  if(!Array.isArray(units)||!units.length)throw new Error('阅读单元为空。');
  return units.map((unit,index)=>{
    if(typeof unit.title!=='string'||!unit.title.trim()||!Number.isInteger(unit.start)||!Number.isInteger(unit.end)||
      unit.start!==next||unit.end<unit.start||unit.end>chapter.units.length)throw new Error('阅读单元须按原文顺序完整覆盖，不可遗漏或重叠。');
    next=unit.end+1;
    if(index===units.length-1&&next!==chapter.units.length+1)throw new Error('阅读单元遗漏末尾正文。');
    return {id:'reading-'+unit.start+'-'+unit.end,title:unit.title.trim(),start:unit.start,end:unit.end};
  });
}

// Chapters stay intact in storage. Reading units are a view over original ranges.
export function chapterReadingUnits(chapter) {
  const count=chapter.units?.length||0;if(!count)return [];
  if(chapter.directorySections?.length)return checkedReadingUnits(chapter.directorySections,chapter);
  if(chapter.nativeOutlineVersion===NATIVE_OUTLINE_VERSION)return checkedReadingUnits([{title:chapter.title,start:1,end:count}],chapter);
  // Once the whole-book outline has identified a lesson, prose within it cannot
  // create a different lesson. Cross references and noisy running heads are common.
  if(courseHeading(chapter.title))return checkedReadingUnits([{title:chapter.title,start:1,end:count}],chapter);
  // Only the already recognized directory supplies display boundaries. Never
  // scan source prose or ask the knowledge model to discover chapters again.
  let boundaries=[];
  const courseSections=containerLabel.test(chapter.title)&&(chapter.sections||[]).some(section=>courseHeading(section.title||''));
  if(!courseSections&&!(chapter.sections||[]).some(section=>nativeSectionLabel.test(section.title?.split(' / ')[0]||'')))return checkedReadingUnits([{title:chapter.title,start:1,end:count}],chapter);
  {
    for(const section of chapter.sections||[]){
      const title=section.title?.split(' / ')[0];
      if(courseSections&&!courseHeading(title||''))continue;
      if(!courseSections&&!nativeSectionLabel.test(title||''))continue;
      if(!title||!Number.isInteger(section.start)||section.start<1||section.start>count)continue;
      if(boundaries.at(-1)?.title!==title&&(!boundaries.length||section.start>boundaries.at(-1).start))boundaries.push({title,start:section.start});
    }
  }
  if(!boundaries.length)return checkedReadingUnits([{title:chapter.title,start:1,end:count}],chapter);
  boundaries[0]={...boundaries[0],start:1};
  return checkedReadingUnits(boundaries.map((item,index)=>({...item,end:(boundaries[index+1]?.start||count+1)-1})),chapter);
}

// Run inside the application's own analysis queue, never against an external
// snapshot while another tab is publishing results. Originals and learning data stay intact.
export function prepareDirectoryRepairs(target) {
  const changes=[];
  for(const chapter of target.chapters||[]){
    if(chapter.directoryRepairDismissed===KNOWLEDGE_DESIGN_VERSION||
      chapter.needsKnowledgeRefresh&&chapter.knowledgeDraft?.version===READING_UNIT_VERSION||
      chapter.lessons?.some(lesson=>Object.values(lesson.explanationDrafts||{}).some(draft=>!['error','needs_review'].includes(draft.state))))continue;
    const units=chapterReadingUnits(chapter),course=courseHeading(chapter.title);
    const staleCourse=course&&chapter.readingUnitVersion!==READING_UNIT_VERSION&&chapter.readingUnits?.length&&JSON.stringify(chapter.readingUnits.map(({title,start,end})=>({title,start,end})))!==JSON.stringify(units.map(({title,start,end})=>({title,start,end})));
    const language=isLanguageCurriculum({...chapter,bookTitle:target.name});
    let pedagogy=false;
    if(language&&chapter.knowledgeDesignVersion!==KNOWLEDGE_DESIGN_VERSION&&chapter.lessons?.length){
      try{validateCurriculumPoints(chapter.lessons,{...chapter,bookTitle:target.name});}catch{pedagogy=true;}
    }
    if(!staleCourse&&!pedagogy)continue;
    if(staleCourse){
      rememberBackup(chapter,'readingUnitHistory',{at:Date.now(),version:chapter.readingUnitVersion,units:chapter.readingUnits});
      chapter.readingUnits=units;chapter.readingUnitVersion=READING_UNIT_VERSION;
    }
    if(chapter.knowledgeDraft){
      rememberBackup(chapter,'knowledgeDraftHistory',chapter.knowledgeDraft);
      delete chapter.knowledgeDraft;
    }
    chapter.needsKnowledgeRefresh=true;
    chapter.directoryRepairReason=staleCourse?'正文回顾或重复页眉误分为新课':'配套词语、课文或练习被拆成独立知识点';
    changes.push({chapter:chapter.title,reason:chapter.directoryRepairReason});
  }
  return changes;
}

export function readingUnitLessons(chapter,unit) {
  return chapter.lessons.map((lesson,index)=>({lesson,index})).filter(({lesson})=>
    (chapterReadingUnits(chapter).some(item=>item.id===lesson.readingUnitId)?lesson.readingUnitId===unit.id:
      (lesson.sourceRanges?.[0]?.start||lesson.start||1)>=unit.start&&(lesson.sourceRanges?.[0]?.start||lesson.start||1)<=unit.end));
}

const chapterLabel = /^(?:第\s*[\d０-９一二三四五六七八九十百零〇]+\s*[章课課]|(?:chapter|lesson)\s+[\divxlcdm]+\b)/i;
const containerLabel = /^(?:[上中下]册$|第\s*[\d０-９一二三四五六七八九十百零〇]+\s*[单單単]元|第\s*.+?[篇部卷]|(?:unit|part|volume|book)\s+[\divxlcdm]+\b)/i;
function nativeAnchor(path) {
  let index=path.findIndex(title=>chapterLabel.test(title));
  if(index<0)index=path.findIndex(title=>!containerLabel.test(title)&&! /^[上中下]册$/.test(title)&&!pageOnlyBookmark(title));
  if(index<0)return null;
  return {title:path[index],path:path.slice(0,index+1),unitTitle:path.slice(0,index).filter(title=>containerLabel.test(title)).join(' / ')};
}

const pageOnlyBookmark=title=>/^(?:(?:page|p\.)\s*)?\d+$|^第?\s*\d+\s*页$|^[ivxlcdm]+$/i.test(title.trim());
export function pageBookmarkDirectory(chapters) {
  return chapters.length>=8&&chapters.filter(chapter=>pageOnlyBookmark(chapter.title)).length>=chapters.length*.7;
}

// Printed contents often span several pages, and OCR retains English headings
// while losing the Chinese heading. Only nearby pages with dense TOC references
// extend a detected contents page; ordinary body text is not a contents source.
export function printedContentsPages(pages){
  const result=[];let continuation=false;
  for(const page of pages){
    const lines=page.text.split(/\r?\n/).filter(line=>line.trim()).slice(0,4);
    const heading=lines.some(line=>{
      const compact=line.replace(/\s/g,'');
      return /^(?:(?:brief|detailed)?contents|tableofcontents)(?:$|[^a-z]|[ivxlcdm]+$)/i.test(compact)||
        /^(?:(?:简明|詳細|详细)?目[录錄次])(?:$|[|｜/:：·.\divxlcdm一二三四五六七八九十])/i.test(compact);
    });
    const references=page.text.split(/\r?\n/).filter(line=>{
      const compact=line.replace(/[ \t]/g,'');
      return /^[|｜“”"']*(?:第[一二三四五六七八九十百\d]+[章课課節节]|\d+[.．]\d+(?![.．]\d))[“”"'·:：,，—-]*\p{L}/u.test(compact)&&/(?<![\d.．])\d{1,4}$/.test(compact);
    }).length;
    const continued=continuation&&references>=3;
    if(heading||continued)result.push(page);
    continuation=heading||continued;
  }
  return result;
}

export function originalOutlineEvidence(target) {
  const source=target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[]),pages=[];
  for(const [index,text] of source.entries()){
    const page=Number(text.match(/^〔PDF 第 (\d+) 页〕/)?.[1])||null;
    const headings=documentHeadingEvidence(text).map(item=>({unit:index+1,text:item.text}));
    if(page&&pages.at(-1)?.page===page){pages.at(-1).end=index+1;pages.at(-1).text+='\n'+text.replace(/^〔PDF 第 \d+ 页〕\s*/, '');pages.at(-1).headings.push(...headings);}
    else pages.push({page,start:index+1,end:index+1,text:text.replace(/^〔PDF 第 \d+ 页〕\s*/, ''),headings});
  }
  const front=pages.slice(0,Math.min(50,Math.max(12,Math.ceil(pages.length*.15))));
  const contents=printedContentsPages(front);
  const excerptLength=Math.max(80,Math.min(300,Math.floor(48000/Math.max(1,pages.length))));
  const labels=target.pdfTextCache?.outline||target.chapters.map(chapter=>({title:chapter.title,page:Number(chapter.units?.[0]?.match(/^〔PDF 第 (\d+) 页〕/)?.[1])||null}));
  const normalized=new Map(),bookmarks=labels.filter(item=>!pageOnlyBookmark(item.title)).map(({title,page})=>{
    const needle=headingCharacters(title).text,record=pages.find(item=>item.page===page);let unit;
    if(record&&needle.length>=3)for(let index=record.start-1;index<record.end;index++){
      if(!normalized.has(index))normalized.set(index,headingCharacters(source[index]).text);
      if(normalized.get(index).includes(needle)){unit=index+1;break;}
    }
    return {title,page,...(unit&&{unit})};
  });
  const perPageHeadingBudget=Math.max(40,Math.floor(64000/Math.max(1,pages.length)));
  return {unitCount:source.length,contents:contents.map(({page,start,end,text})=>({page,start,end,text})),
    frontMatter:front.filter(item=>!contents.includes(item)).slice(0,6).map(({page,text})=>({page,text:text.slice(0,1800)})),
    bookmarks,
    pageLabels:labels.filter(item=>pageOnlyBookmark(item.title)).map(({title,page})=>({label:title,page})),
    pages:pages.map(({page,start,end,text,headings})=>{
      let remaining=perPageHeadingBudget;const clues=[];
      // Source ids and heading lines locate a section. Spending the small
      // per-page budget on the paragraph after a running header hides it.
      const section=heading=>/^\d+\s*[.．]\s*\d+/.test(heading.text.trim());
      const ordered=[...headings.filter(section),...headings.filter(heading=>!section(heading))];
      for(const heading of ordered.slice(0,12)){
        if(remaining<12)break;
        const snippet=heading.text.split(/\r?\n/)[0].slice(0,Math.min(200,remaining));
        clues.push({...heading,text:snippet});remaining-=snippet.length;
      }
      return {page,start,end,opening:text.slice(0,excerptLength),headings:clues};
    })};
}

export function normalizeDocumentHierarchy(records){
  const nodes=[],flat=[];
  for(const item of records){
    const parent=item.unitTitle&&nodes.findLast(node=>node.item.title===item.unitTitle||node.path===item.unitTitle);
    const node={item,depth:parent?parent.depth+1:item.unitTitle?2:1,path:[item.unitTitle,item.title].filter(Boolean).join(' / ')};
    node.owner=node.depth>2?parent.owner:node;nodes.push(node);
    if(node.depth>2&&!item.skip&&!node.owner.item.skip&&flat.at(-1)?.owner===node.owner){flat.at(-1).item.end=item.end;continue;}
    flat.push({owner:node.owner,item:node.depth>2?{...item,unitTitle:node.owner.item.unitTitle}:{...item}});
  }
  const plan=[];
  for(const {item} of flat){
    const previous=plan.at(-1),parent=previous&&[previous.unitTitle,previous.title.trim()].filter(Boolean).join(' / ');
    if(previous&&!previous.skip&&!item.skip&&item.unitTitle===parent){plan.pop();plan.push({...item,start:previous.start,...(Object.hasOwn(item,'startUnit')&&{startUnit:previous.start})});}
    else plan.push(item);
  }
  return plan;
}

// Keep every saved source range and the complete printed contents. When a long
// book exhausts the request budget, remove paragraph previews before headings;
// the chapter-local refinement can still inspect the saved full text afterwards.
export function budgetOriginalOutlineEvidence(evidence,budget=AI_INPUT_CHARACTER_LIMIT-12000){
 if(JSON.stringify(evidence).length<=budget)return evidence;
 const result={...evidence,pages:evidence.pages.map(page=>({...page,opening:page.opening?.slice(0,40)})),
  frontMatter:evidence.frontMatter.map(page=>({...page,text:page.text.slice(0,1000)}))};
 if(JSON.stringify(result).length>budget){result.pages=result.pages.map(({opening,...page})=>page);result.pageLabels=[];}
 if(JSON.stringify(result).length>budget){
  result.pages=result.pages.map(page=>({...page,headings:page.headings.filter(heading=>/^(?:第\s*.+?[章课課]|chapter\b|lesson\b|abstract\b|introduction\b|conclusion\b|摘要|引言|绪论|结论)/i.test(heading.text.trim()))}));
  result.previewScope='chapter';
 }
 if(JSON.stringify(result).length>budget)throw Object.assign(Error('原目录证据超过单次处理预算，请按卷册导入。已保存识别结果。'),{code:'AI_INPUT_TOO_LARGE'});
 return result;
}

export async function rebuildOriginalOutline({target,ask,save,onProgress=()=>{},shouldStop=()=>false,restart=false,reason='原目录与页码书签核对',refreshBeforeApply=async()=>{}}) {
  const source=target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[]);
  if(!source.length)throw new Error('没有已保存的教材原文，无法重新整理章节。');
  const fingerprint=await digest(['original-outline-1.1.0',RULESET_VERSION,source]);
  let job=target.originalOutlineDraft;
  if(restart&&job){rememberBackup(target,'outlineDraftHistory',{at:Date.now(),draft:job});job=null;}
  if(job?.fingerprint!==fingerprint){job={version:'1.1.0',fingerprint};target.originalOutlineDraft=job;await save(target);}
  if(!job.plan){
    onProgress('正在核对原书目录与章节起止');
    const evidence=originalOutlineEvidence(target);
    const sectionReferences=evidence.contents.reduce((sum,page)=>sum+[...page.text.matchAll(/\b\d+\s*[.．]\s*\d+(?!\s*[.．]\s*\d)/g)].length,0);
    const result=await ask(assertAIInputBudget(buildOriginalOutlinePrompt(target.name,budgetOriginalOutlineEvidence(evidence))),true,{reasoning:false,maxTokens:Math.max(12000,Math.min(32000,2000+sectionReferences*100)),contract:'document-outline'});
    // Keep one diagnostic response before semantic validation. Retrying never
    // needs to repeat OCR, and a rejected boundary is no longer lost.
    job.lastResponse=result;await save(target);
    if(['textbook','paper','report','other'].includes(result.documentKind))job.documentKind=result.documentKind;
    const recognized=validateChapterStructure(resolveOriginalOutline(result,evidence),source.length),plan=validateChapterStructure({chapters:normalizeDocumentHierarchy(recognized)},source.length);
    if(plan.some(item=>pageOnlyBookmark(item.title)))throw new Error('目录中仍含纯页码，不能作为章节发布。');
    const names=plan.filter(item=>!item.skip&&!excludedChapter(item)).map(item=>JSON.stringify([item.unitTitle||'',item.title.trim()]));
    if(new Set(names).size!==names.length)throw new Error('原书目录包含重复章节，当前结果已保留，尚未替换。');
    job.plan=plan;await save(target);
  }
  if(shouldStop()||target.deletedAt)return false;
  await refreshBeforeApply();
  if(shouldStop()||target.deletedAt)return false;
  const old=target.chapters,position=target.readingPosition;
  const coarse=job.plan.map(item=>({title:item.title.trim(),...(item.unitTitle?.trim()&&{unitTitle:item.unitTitle.trim()}),units:source.slice(item.start-1,item.end),lessons:[],skipped:item.skip===true||excludedChapter(item)}));
  if(!job.refinedChapters){
    job.refinement||={};
    const refined=await refinePrintedChapterOutline({chapters:coarse,evidence:originalOutlineEvidence(target),ask,onProgress,
      checkpoint:job.refinement,saveCheckpoint:()=>save(target),shouldStop});
    if(refined.refined){job.refinedChapters=refined.chapters;await save(target);}
  }
  const chapters=job.refinedChapters||coarse;
  if(shouldStop()||target.deletedAt)return false;
  await refreshBeforeApply();
  if(shouldStop()||target.deletedAt)return false;
  // The new outline is authoritative. Old chapters and knowledge points are
  // rollback data only; their omissions or ranges cannot block replacement.
  rememberOutline(target,{at:Date.now(),reason,chapters:old,readingPosition:position});
  target.readingPosition={chapter:Math.max(0,chapters.findIndex(chapter=>!chapter.skipped)),lesson:-1};
  delete target.outlineMigration;
  target.sourceUnits=job.refinedChapters?chapters.flatMap(chapter=>chapter.units):source;target.chapters=chapters;target.structureVersion=2;target.chapterRulesVersion=RULESET_VERSION;
  if(job.documentKind)target.documentKind=job.documentKind;
  target.originalOutlineVersion='1.1.0';
  let publishedStart=1;
  target.originalOutlinePlan=job.refinedChapters?chapters.map(chapter=>{
    const item={title:chapter.title,unitTitle:chapter.unitTitle||'',skip:!!chapter.skipped,startUnit:publishedStart,start:publishedStart,end:publishedStart+chapter.units.length-1};publishedStart=item.end+1;return item;
  }):job.plan;
  delete target.nativeStructure;delete target.originalOutlineDraft;delete target.structureParts;delete target.structureDraftRulesVersion;delete target.preservedOutlineBlocks;await save(target);return true;
}

export function resolveOriginalOutline(result,evidence) {
  if(Array.isArray(result?.chapters)&&result.chapters.some(item=>Object.hasOwn(item,'startUnit'))){
    let items=result.chapters;
    const first=items[0],start=first?.startUnit;
    if(Number.isInteger(start)&&start>1&&start<=evidence.unitCount&&first.skip===true){
      const frontTitle=String(first.title||'').replace(/\s/g,'');
      const frontPages=new Set((evidence.frontMatter||[]).map(page=>page.page).filter(page=>page!==null));
      const prefix=(evidence.pages||[]).filter(page=>page.start<start),firstPage=(evidence.pages||[]).find(page=>page.start<=start&&page.end>=start);
      const prefixText=(evidence.frontMatter||[]).filter(page=>prefix.some(item=>item.page===page.page)).map(page=>page.text).join('\n');
      const frontText=prefixText.replace(/\s/g,''),teachingHeading=prefixText.split(/\r?\n/).some(line=>
        /^(?:(?:\d+(?:\.\d+)*\s+)?(?:abstract\b|introduction\b|conclusion\b)|chapter\s+\d+\b)/i.test(line.trim())||
        /^(?:摘要|引言|绪论|结论|第[一二三四五六七八九十百\d]+[章课課節节]|\d+[.．]\d+[“”"'·:：,，—-]*\p{L})/u.test(line.replace(/[ \t]/g,'')));
      if(/^(?:译者序|作者简介|译者简介|前言|序言|封面|扉页|书名|版权|出版|(?:brief)?contents|preface|foreword|aboutthe)/i.test(frontTitle)&&
        firstPage&&frontPages.has(firstPage.page)&&prefix.length&&prefix.every(page=>frontPages.has(page.page))&&
        !teachingHeading&&/copyright|ISBN|出版社|版权所有/i.test(frontText)){
        items=[{title:'封面与出版信息',startUnit:1,skip:true},...items];
      }
    }
    return {...result,chapters:chapterRangesFromStarts(items,evidence.unitCount)};
  }
  if(!Array.isArray(result?.chapters)||!result.chapters.some(item=>Object.hasOwn(item,'startPage')))return result;
  const firstPages=evidence.pages.filter(item=>item.page!==null);
  let previous=0;
  const chapters=result.chapters.map((item,index)=>{
    if(!Number.isInteger(item.startPage)||item.startPage<1||item.startPage<=previous)throw new Error('原书章节起始PDF页码无效。');
    previous=item.startPage;
    const page=firstPages.find(page=>page.page>=item.startPage);
    if(!page||index===0&&page.start!==1)throw new Error('章节起点没有对应的已保存正文。');
    return {...item,start:page.start};
  });
  return {...result,chapters:chapters.map((item,index)=>({...item,end:(chapters[index+1]?.start||evidence.unitCount+1)-1}))};
}

// Native boundaries are reused only when destinations and their hierarchy agree.
export function nativePdfBookmarks(entries, pageCount) {
  const numbered=title=>title.match(/^(\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\s+\p{L}/iu)?.[1];
  for(const entry of entries){
    const levels=(entry.path||[]).map(numbered).filter(Boolean);
    if(levels.some((value,index)=>index>0&&!value.startsWith(levels[index-1]+'.')))return new Map();
    const anchor=nativeAnchor(entry.path||[]);
    if(numbered(entry.title)&&anchor&&!chapterLabel.test(anchor.title)&&!nativeSectionLabel.test(anchor.title)&&anchor.path.length<(entry.path||[]).length)return new Map();
  }
  const topLevel=entries.filter(entry=>!entry.path?.some(title=>chapterLabel.test(title)));
  if(pageBookmarkDirectory(topLevel))return new Map();
  // A PDF with only cover/preface/contents bookmarks still needs its teaching
  // directory recognized from the printed contents. Never label all body pages
  // as the final "contents" bookmark and publish an empty teaching directory.
  if(entries.length&&entries.every(entry=>excludedChapter({title:nativeAnchor(entry.path||[])?.title||entry.title})||pageOnlyBookmark(entry.title)))return new Map();
  const map=new Map();
  let previous=0;
  for(const entry of entries){
    if(!Number.isInteger(entry.page)||entry.page<1||entry.page>pageCount||entry.page<previous)return new Map();
    previous=entry.page;
    const current=map.get(entry.page);
    if(!current)map.set(entry.page,{...entry});
    else {
      const a=nativeAnchor(current.path),b=nativeAnchor(entry.path);
      const conflict=a&&b&&JSON.stringify(a.path)!==JSON.stringify(b.path);
      if(entry.path.length>current.path.length)map.set(entry.page,{...entry,uncertain:current.uncertain||conflict});
      else current.uncertain||=conflict;
    }
  }
  return map;
}

export function chaptersFromNativeGroups(groups, outline) {
  if(outline?.length){
    const resolved=chaptersFromNativeOutline(groups.flatMap(group=>group.units||[]),outline);
    if(resolved)return resolved;
  }
  if(!groups.some(group=>group.nativePath?.length))return null;
  const chapters=[];
  for(let position=0;position<groups.length;position++){
    const group=groups[position];if(!group.units?.length)continue;
    const path=group.nativePath||[];
    let anchor=nativeAnchor(path);
    if(!anchor&&path.length){
      const following=groups.slice(position+1).find(item=>item.nativePath?.length>path.length&&path.every((title,index)=>item.nativePath[index]===title));
      if(following)anchor=nativeAnchor(following.nativePath);
    }
    const uncertain=group.nativeUncertain||!anchor;
    const key=anchor?JSON.stringify(anchor.path):'unresolved:'+position;
    let chapter=chapters.at(-1);
    if(!chapter||chapter.nativeKey!==key||chapter.needsStructure||uncertain){
      chapter={title:anchor?.title||group.title,unitTitle:anchor?.unitTitle||path.filter(title=>containerLabel.test(title)).join(' / ')||undefined,units:[],lessons:[],sections:[],nativeKey:key,
        needsStructure:!!uncertain};chapters.push(chapter);
    }
    const start=chapter.units.length+1;chapter.units.push(...group.units);
    const section=path.slice(anchor?.path.length||0).join(' / ');
    if(section){
      const previous=chapter.sections.at(-1);
      if(previous?.title===section&&previous.end===start-1)previous.end=chapter.units.length;
      else chapter.sections.push({title:section,start,end:chapter.units.length});
    }
  }
  return chapters;
}

// The complete outline is the directory. The page map used by extraction is
// deliberately lossy and must never be used to reconstruct that hierarchy.
const nativeSectionLabel=/^(?:第\s*[\d０-９一二三四五六七八九十百零〇]+\s*[节節]|§?\s*\d+\.\d+(?:\s|[.、．]|$)|section\s+\d+)/i;
const samePath=(a,b)=>a.length===b.length&&a.every((value,index)=>value===b[index]);
function headingCharacters(value){
  let text='',offsets=[];
  for(let offset=0;offset<value.length;){
    const character=String.fromCodePoint(value.codePointAt(offset));
    for(const normalized of character.normalize('NFKC').toLowerCase()){
      if(/[\p{L}\p{N}]/u.test(normalized)){text+=normalized;for(let i=0;i<normalized.length;i++)offsets.push(offset);}
    }
    offset+=character.length;
  }
  return {text,offsets};
}

export function chaptersFromNativeOutline(source, outline) {
  if(!source?.length||!outline?.length)return null;
  let previous=0;
  for(const entry of outline){
    if(!Number.isInteger(entry.page)||entry.page<previous||!entry.path?.length||entry.path.at(-1)!==entry.title)return null;
    previous=entry.page;
  }
  if(!nativePdfBookmarks(outline,previous).size)return null;
  const roots=[];
  for(const entry of outline){
    const anchor=nativeAnchor(entry.path);if(!anchor)continue;
    if(!roots.some(root=>samePath(root.path,anchor.path)))roots.push({...anchor,page:entry.page});
  }
  const targets=roots.flatMap(root=>{
    // A recognized lesson is always one learning unit. Its grammar and text
    // headings are evidence inside the lesson, never additional lessons.
    const sections=courseHeading(root.title)?[]:outline.filter(entry=>entry.path.length===root.path.length+1&&
      root.path.every((title,index)=>entry.path[index]===title)&&nativeSectionLabel.test(entry.title));
    return sections.length?sections.map((section,index)=>({...section,unitTitle:[root.unitTitle,root.title].filter(Boolean).join(' / '),root,index})):
      [{...root,root,index:0}];
  });
  if(!targets.length)return null;
  const firstPage=Number(source[0].match(/^〔PDF 第\s*(\d+)\s*页〕/)?.[1]);
  if(firstPage&&targets[0].page>firstPage){
    const front={title:'前置材料',page:firstPage,path:['前置材料']};
    targets.unshift({...front,root:front,index:0});
  }
  const records=source.map((raw,index)=>{
    const marker=raw.match(/^〔PDF 第 (\d+) 页〕\s*/);
    const body=marker?raw.slice(marker[0].length):raw;
    return {raw,index,page:Number(marker?.[1]),prefix:marker?.[0]||'',body,normalized:headingCharacters(body)};
  });
  if(records.some(record=>!record.page))return null;
  const locate=entry=>{
    const candidates=records.filter(record=>record.page===entry.page),needle=headingCharacters(entry.title).text;
    if(!candidates.length)return null;
    if(needle.length>=3)for(const record of candidates){
      const at=record.normalized.text.indexOf(needle);
      if(at>=0)return {index:record.index,offset:record.prefix.length+record.normalized.offsets[at],exact:true};
    }
    return {index:candidates[0].index,offset:0,exact:false};
  };
  const located=outline.map(entry=>({entry,location:locate(entry)}));
  const starts=targets.map(target=>{
    const entry=target.index===0?target.root:target;
    return locate(entry);
  });
  if(starts.some(value=>!value))return null;
  const order=(a,b)=>a.index-b.index||a.offset-b.offset;
  for(let i=1;i<starts.length;i++)if(order(starts[i],starts[i-1])<=0)return null;
  starts[0]={index:0,offset:0,exact:starts[0].exact};
  // Split only at headings already supplied by the original outline. Repeated
  // page markers are metadata; every character of the saved body is retained.
  const cuts=new Map(records.map(record=>[record.index,new Set([0])]));
  for(const {location} of located)if(location?.exact&&location.offset>0)cuts.get(location.index).add(location.offset);
  for(const location of starts)if(location.offset>0)cuts.get(location.index).add(location.offset);
  const units=[],positions=[];
  for(const record of records){
    const offsets=[...cuts.get(record.index)].sort((a,b)=>a-b);
    for(const [i,offset] of offsets.entries()){
      const end=offsets[i+1]??record.raw.length,part=record.raw.slice(offset,end);
      if(offset===0&&end<=record.prefix.length)continue;
      positions.push({index:record.index,offset,start:units.length+1});
      units.push((offset?`〔PDF 第 ${record.page} 页〕\n`:'')+part);
    }
  }
  const unitAt=location=>{
    let found=1;for(const position of positions){if(order(position,location)>0)break;found=position.start;}return found;
  };
  const chapters=targets.map((target,index)=>{
    const start=unitAt(starts[index]),end=index+1<starts.length?unitAt(starts[index+1])-1:units.length;
    const sections=located.filter(({entry,location})=>location&&target.root.path.every((title,i)=>entry.path[i]===title)&&
      entry.path.length>target.root.path.length&&!samePath(entry.path,target.path)&&unitAt(location)>=start&&unitAt(location)<=end)
      .map(({entry,location})=>({title:entry.title,nativePath:entry.path,page:entry.page,start:Math.max(1,Math.min(end-start+1,unitAt(location)-start+1)),exact:location.exact}));
    for(const [i,section]of sections.entries())section.end=Math.max(section.start,(sections[i+1]?.start||end-start+2)-1);
    return {title:target.title,...(target.unitTitle&&{unitTitle:target.unitTitle}),units:units.slice(start-1,end),lessons:[],sections,
      nativeKey:JSON.stringify(target.path),nativePath:target.path,nativeOutlineVersion:NATIVE_OUTLINE_VERSION,
      sourcePageStart:target.page,sourcePageEnd:records.find(record=>record.index===positions[end-1]?.index)?.page||target.page,
      skipped:excludedChapter(target),needsStructure:false};
  });
  return chapters;
}

export function upgradeNativeOutline(target) {
  if(!target.nativeStructure||target.nativeOutlineVersion===NATIVE_OUTLINE_VERSION||
    target.chapters?.some(chapter=>chapter.lessons?.length||chapter.processing||chapter.knowledgeDraft))return false;
  const source=target.sourceUnits||target.chapters.flatMap(chapter=>chapter.units||[]);
  const chapters=chaptersFromNativeOutline(source,target.pdfTextCache?.outline);
  if(!chapters)return false;
  rememberOutline(target,{at:Date.now(),reason:'完整原书书签与节次范围核对',chapters:target.chapters,sourceUnits:source});
  const oldPage=Number(target.chapters[target.readingPosition?.chapter||0]?.units?.[0]?.match(/^〔PDF 第 (\d+) 页〕/)?.[1]);
  target.chapters=chapters;target.sourceUnits=chapters.flatMap(chapter=>chapter.units);target.nativeOutlineVersion=NATIVE_OUTLINE_VERSION;
  if(target.readingPosition){const index=chapters.findLastIndex(chapter=>chapter.sourcePageStart<=oldPage);target.readingPosition={chapter:Math.max(0,index),lesson:-1};}
  return true;
}

// Add navigation metadata only. Source fragments and saved learning records keep
// their original indexes and object identities, including points spanning sections.
export function applyNativeSectionDirectory(target,outline=target.pdfTextCache?.outline) {
  if(!outline?.length)return false;
  let changed=false;
  for(const chapter of target.chapters||[]){
    if(chapter.skipped||excludedChapter(chapter)||courseHeading(chapter.title)||nativeSectionLabel.test(chapter.title)||chapter.directorySections?.length)continue;
    const pages=chapter.units.map(text=>Number(text.match(/^〔PDF 第\s*(\d+)\s*页〕/)?.[1])||0);
    const first=pages.find(Boolean),last=pages.findLast(Boolean);if(!first||!last)continue;
    const candidates=outline.filter(entry=>nativeSectionLabel.test(entry.title)&&entry.path?.length>=2&&entry.page>=first&&entry.page<=last);
    if(!candidates.length)continue;
    const parents=[...new Set(candidates.map(entry=>JSON.stringify(entry.path.slice(0,-1))))];
    if(parents.length!==1)continue;
    const sections=candidates.map(entry=>({title:entry.title,start:pages.findIndex(page=>page>=entry.page)+1,page:entry.page,nativePath:entry.path}));
    if(sections.some((section,index)=>section.start<1||index>0&&section.start<=sections[index-1].start))continue;
    sections[0].start=1;
    chapter.directorySections=sections.map((section,index)=>({...section,end:(sections[index+1]?.start||chapter.units.length+1)-1}));
    changed=true;
  }
  return changed;
}

export function readingUnitForLesson(chapter,lesson){
  const units=chapterReadingUnits(chapter);
  return units.find(unit=>unit.id===lesson?.readingUnitId)||units.find(unit=>
    (lesson?.sourceRanges?.[0]?.start||lesson?.start||1)>=unit.start&&(lesson?.sourceRanges?.[0]?.start||lesson?.start||1)<=unit.end)||units[0];
}

export function readingUnitState(chapter,unit,{create=false}={}){
  if(!chapter||!unit)return undefined;
  if(unit.start===1&&unit.end===chapter.units.length&&chapterReadingUnits(chapter).length===1)return chapter;
  if(create){chapter.unitStudyStates||={};return chapter.unitStudyStates[unit.id]||=( {} );}
  return chapter.unitStudyStates?.[unit.id];
}

export function restoreReadingUnitKnowledge(chapter,unit){
  const state=readingUnitState(chapter,unit);
  if(state===chapter){restoreChapterKnowledge(chapter);return;}
  const backup=state?.history?.pop();if(!backup)return;
  const current=new Set(readingUnitLessons(chapter,unit).map(({lesson})=>lesson));
  chapter.lessons=[...chapter.lessons.filter(lesson=>!current.has(lesson)),...backup.lessons].sort((a,b)=>(a.sourceRanges?.[0]?.start||a.start||1)-(b.sourceRanges?.[0]?.start||b.start||1));
  delete state.workingChapter;delete state.error;delete state.needsKnowledgeRefresh;
}

export function learningDirectory(target){
  const result=[];
  for(const [chapterIndex,chapter]of target.chapters.entries()){
    if(chapter.skipped||excludedChapter(chapter))continue;
    const units=chapterReadingUnits(chapter);
    const parent=units.length>1?[chapter.unitTitle,chapter.title].filter(Boolean).join(' / '):chapter.unitTitle||'';
    const leaves=units.map(unit=>({chapterIndex,unit,title:unit.title}));
    if(parent){
      let group=result.at(-1);
      if(group?.title!==parent||!group.children){group={id:'group:'+parent,title:parent,children:[]};result.push(group);}
      group.children.push(...leaves);
    }else result.push(...leaves);
  }
  return result;
}

export function applyCourseParents(target,units){
  const courses=target.chapters.map((chapter,index)=>({chapter,index,number:courseHeading(chapter.title)?.number})).filter(record=>record.number);
  const proposed=units.flatMap(unit=>unit.lessons.map(number=>({number,parent:'第'+unit.number+'单元 '+unit.title})));
  if(JSON.stringify(proposed.map(record=>record.number))!==JSON.stringify(courses.map(record=>record.number)))throw new Error('课次归属与已保存目录不一致。');
  const changes=courses.filter((record,index)=>record.chapter.unitTitle!==proposed[index].parent);
  if(!changes.length)return false;
  rememberBackup(target,'directoryParentHistory',{at:Date.now(),parents:courses.map(({chapter,index})=>({index,unitTitle:chapter.unitTitle}))});
  for(const [index,record]of courses.entries())record.chapter.unitTitle=proposed[index].parent;
  return true;
}

export async function generateReadingUnitKnowledge({target,chapter,unit,...options}){
  if(!unit||!chapterReadingUnits(chapter).some(candidate=>candidate.id===unit.id&&candidate.start===unit.start&&candidate.end===unit.end))throw new Error('当前目录范围已变化，请重新选择节或课。');
  const state=readingUnitState(chapter,unit,{create:true});
  if(state===chapter)return generateChapterKnowledge({target,chapter,...options});
  const offset=unit.start-1;
  state.workingChapter||={title:unit.title,unitTitle:[chapter.unitTitle,chapter.title].filter(Boolean).join(' / '),
    units:chapter.units.slice(offset,unit.end),lessons:[],
    sections:(chapter.sections||[]).filter(section=>section.start>=unit.start&&section.end<=unit.end).map(section=>({...section,start:section.start-offset,end:section.end-offset}))};
  const working=state.workingChapter;
  const done=await generateChapterKnowledge({target,chapter:working,...options,onUpdate:()=>{}});
  if(!done)return false;
  const previous=readingUnitLessons(chapter,unit).map(({lesson})=>lesson),previousSet=new Set(previous);
  const key=lesson=>lesson.title+'\0'+JSON.stringify(sourceRanges([lesson]));
  const cache=new Map(previous.map(lesson=>[key(lesson),lesson]));
  const points=working.lessons.map(lesson=>{
    const mapped={...lesson,readingUnitId:unit.id,readingUnitTitle:unit.title,start:lesson.start+offset,end:lesson.end+offset,
      sourceRanges:sourceRanges([lesson]).map(range=>({start:range.start+offset,end:range.end+offset})),
      ...(lesson.sourceAnchors&&{sourceAnchors:lesson.sourceAnchors.map(anchor=>({...anchor,start:anchor.start+offset,end:anchor.end+offset}))})};
    return cache.get(key(mapped))||mapped;
  });
  if(previous.length)rememberBackup(state,'history',{at:Date.now(),lessons:previous});
  chapter.lessons=[...chapter.lessons.filter(lesson=>!previousSet.has(lesson)),...points].sort((a,b)=>(a.sourceRanges?.[0]?.start||a.start||1)-(b.sourceRanges?.[0]?.start||b.start||1));
  state.knowledgeRulesVersion=RULESET_VERSION;delete state.workingChapter;delete state.error;
  await options.save(target);await options.onUpdate?.();return true;
}

// Nearby original titles tell the model what is introductory and what is taught
// later. They are context only; they never supply or replace source material.
export function knowledgeCurriculumContext(target,chapter){
  let index=target.chapters.findIndex(item=>item===chapter||item.title===chapter.title);
  if(index<0)index=target.chapters.findIndex(item=>chapter.unitTitle?.endsWith(item.title));
  const root=target.chapters[index]||chapter;
  return target.chapters.flatMap((item,position)=>!item.skipped&&!excludedChapter(item)&&
    (item===root||Math.abs(position-index)<=1||root.unitTitle&&item.unitTitle===root.unitTitle)?
    [{parent:item.unitTitle||'',title:item.title}]:[]);
}


function chapterHeading(title) {
  const match = title.normalize('NFKC').trim().match(/^(?:第\s*)?(\d+)(?:\s*[章课講讲]\s*|\s+)(.+)/);
  return match && { number: Number(match[1]), text: match[2].replace(/[^\p{L}\p{N}]/gu, '').toLowerCase() };
}

function startsChapter(chapter, unit) {
  const expected = chapterHeading(chapter.title);
  const lines = unit.normalize('NFKC').split('\n').filter(line => line.trim() && !/PDF\s*第/.test(line));
  const heading = chapterHeading(lines.slice(0, 4).join(' '));
  return expected && heading && expected.number === heading.number && expected.text.length >= 8 &&
    heading.text.startsWith(expected.text.slice(0, 12));
}

// Repair only unambiguous leading continuations before an actual numbered heading.
// Never relocate a chapter that already has generated learning content.
export function repairChapterContinuations(target) {
  const changes = [];
  const hasLearning = chapter => chapter.lessons.some(lesson => lesson.text ||
    Object.values(lesson.texts || {}).some(Boolean) || lesson.exercises || lesson.followups ||
    Object.keys(lesson.explanationDrafts || {}).length);
  for (let index = 1; index < target.chapters.length; index++) {
    const previous = target.chapters[index - 1];
    const current = target.chapters[index];
    const before = chapterHeading(previous.title);
    const after = chapterHeading(current.title);
    if (!before || !after || after.number !== before.number + 1 || previous.skipped || current.skipped ||
        previous.unitTitle !== current.unitTitle || !previous.units?.length || !current.units?.length ||
        !startsChapter(previous, previous.units[0]) || startsChapter(current, current.units[0]) ||
        hasLearning(previous) || hasLearning(current)) continue;
    const boundary = current.units.findIndex(unit => startsChapter(current, unit));
    if (boundary <= 0) continue;
    rememberBackup(target,'chapterBoundaryHistory',{
      at: Date.now(), chapters: [index - 1, index].map(position => ({ index: position, chapter: structuredClone(target.chapters[position]) })),
    });
    previous.units = [...previous.units, ...current.units.slice(0, boundary)];
    current.units = current.units.slice(boundary);
    for (const chapter of [previous, current]) {
      chapter.lessons = [];
      chapter.needsKnowledgeRefresh = true;
      delete chapter.knowledgeDraft;
      delete chapter.knowledgeIntegrationDraft;
      delete chapter.error;
    }
    changes.push({ previous: index - 1, current: index, moved: boundary });
  }
  return changes;
}

function sourceRanges(members) {
  const ranges = members.flatMap(lesson => lesson.sourceRanges || [{ start: lesson.start, end: lesson.end }])
    .map(range => ({ ...range })).sort((a, b) => a.start - b.start);
  const combined = [];
  for (const range of ranges) {
    const previous = combined.at(-1);
    if (previous && range.start <= previous.end + 1) previous.end = Math.max(previous.end, range.end);
    else combined.push(range);
  }
  return combined;
}

async function digest(value) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}

async function requestStage({target,chapter,job,key,label,prompt,validate,ask,save,onProgress,shouldStop,reasoning=false,onRetry}) {
  let budget=job.budgets?.[key] || 12000;
  let failure=job.stage===key?job.error:undefined;job.stage=key;
  {
    if(shouldStop()||target.deletedAt)return null;
    onProgress(label+' · '+chapter.title);
    const startedAt=Date.now();const timing={stage:key,startedAt,reasoning};
    try{
      const source=typeof prompt==='function'?prompt():prompt;
      const contract=/^(?:directory:|direct$)/.test(key)?'knowledge-directory':/^coverage:/.test(key)?'knowledge-coverage':/^extract:/.test(key)?'knowledge-extraction':/^(?:merge$|review$|curriculum:)/.test(key)?'knowledge-integration':undefined;
      const result=await ask(assertAIInputBudget(source+(failure?'\n上次校验失败：'+failure.message+'。只纠正本阶段，保留真实原文编号与完整性。':'')),true,{reasoning,maxTokens:budget,...(contract&&{contract})});
      if(shouldStop()||target.deletedAt){timing.status='stopped';return null;}
      let checked;try{checked=validate(result);}catch(error){error.retryable=true;throw error;}
      timing.status='complete';delete job.error;return checked;
    }catch(error){
      timing.status='error';timing.code=error.code||'INVALID_OR_FAILED';timing.error=error.message;
      failure={message:error.message,code:error.code,retryable:error.retryable===true};job.error=failure;
      if(error.code==='AI_OUTPUT_TRUNCATED')budget=Math.min(64000,budget*2);
      job.budgets||={};job.budgets[key]=budget;
      throw Object.assign(new Error(label+'未完成，当前进度已保留。'+error.message),{code:error.code,retryable:failure.retryable});
    }finally{
      timing.durationMs=Date.now()-startedAt;(chapter.knowledgeTimings||=[]).push(timing);await save(target);
    }
  }
}

function publishKnowledge(target,chapter,lessons,{incremental=false}={}){
  const cached=new Map(chapter.lessons.map(lesson=>[lesson.title+'\0'+JSON.stringify(sourceRanges([lesson])),lesson]));
  const published=lessons.map(item=>{
    const previous=cached.get(item.title+'\0'+JSON.stringify(sourceRanges([item])));
    const same=previous&&JSON.stringify(sourceRanges([previous]))===JSON.stringify(sourceRanges([item]));
    const result=incremental&&same?previous:{...(same?previous:{}),...item};
    const anchored=resolveSourceAnchors(chapter.units,result.sourceAnchors);
    result.sourceBoundaryStatus=anchored.spans.length&&!anchored.invalid.length?'anchored':'fragment';
    return result;
  });
  if(chapter.lessons.length&&!incremental){
    delete chapter.knowledgeHistory;
    chapter.knowledgeBackup={lessons:structuredClone(chapter.lessons),readingUnits:structuredClone(chapter.readingUnits),readingUnitVersion:chapter.readingUnitVersion,designVersion:chapter.knowledgeDesignVersion,rulesVersion:chapter.knowledgeRulesVersion,groupingVersion:chapter.knowledgeGroupingVersion};
  }
  chapter.lessons=published;chapter.knowledgeGroupingVersion=KNOWLEDGE_GROUPING_VERSION;chapter.knowledgeRulesVersion=RULESET_VERSION;
}

export function nextKnowledgeBatch(chapter,offset){
  let count=0,chars=0;
  while(offset+count<chapter.units.length&&count<24){
    const size=chapter.units[offset+count].length;
    if(count&&chars+size>22000)break;
    chars+=size;count++;
  }
  const boundaries=(chapter.sections||[]).map(section=>section.end).filter(end=>Number.isInteger(end)&&end>offset&&end<=offset+count);
  const boundary=Math.max(offset,...boundaries);
  if(boundary-offset>=count/2)count=boundary-offset;
  return Math.max(1,count);
}

export async function consolidateChapterKnowledge({target,chapter,ask,save,candidates=chapter.lessons,onProgress=()=>{},shouldStop=()=>false}){
  let topics=[];
  if(candidates.length===1)topics=[{title:candidates[0].title,group:candidates[0].group||'',goal:candidates[0].learningGoal||'理解并应用'+candidates[0].title,members:[1]}];
  else if(candidates.length){
    const identity=candidates.map(lesson=>({title:lesson.title,group:lesson.group,start:lesson.start,end:lesson.end,sourceRanges:lesson.sourceRanges,subtopics:lesson.subtopics}));
    const seed=[INTEGRATION_PIPELINE_VERSION,RULESET_VERSION,chapter.title,chapter.units,identity];const fingerprint=await digest(seed);
    let job=chapter.knowledgeIntegrationDraft;
    if(job&&job.fingerprint!==fingerprint){
      for(const rules of ['1.5.1','1.5.2','1.6.0','1.6.1','1.6.2','1.7.0','1.8.0','1.8.1'])for(const version of ['1.0.0','1.1.0','2.0.0']){
        if(job.fingerprint===await digest([version,rules,...seed.slice(2)])){job.fingerprint=fingerprint;job.legacyReview=job.stage==='review';job.version=INTEGRATION_PIPELINE_VERSION;}
      }
    }
    if(job?.fingerprint!==fingerprint){job={fingerprint,version:INTEGRATION_PIPELINE_VERSION,stage:'merge'};chapter.knowledgeIntegrationDraft=job;await save(target);}
    const stage=(key,label,prompt,validate)=>requestStage({target,chapter,job,key,label,prompt,validate,ask,save,onProgress,shouldStop});
    if(!job.topics&&!job.reviewed){
      const result=await stage('merge','正在整合知识点与原文归属',buildKnowledgeConsolidationPrompt({...chapter,bookTitle:target.name,curriculumContext:knowledgeCurriculumContext(target,chapter)},candidates,job.blueprint),value=>{
        const topics=validateKnowledgeIntegration(value,candidates.length);
        if(job.blueprint&&topics.length>job.blueprint.length)throw new Error('不能增加已确认蓝图的主题数量。');
        if(value.needsReview!==undefined&&typeof value.needsReview!=='boolean')throw new Error('needsReview须为布尔值。');
        return {topics,needsReview:value.needsReview===true,reviewReason:value.reviewReason||''};
      });
      if(!result)return false;job.topics=result.topics;job.needsReview=result.needsReview;job.reviewReason=result.reviewReason;await save(target);
    }
    if(!job.reviewed&&(job.needsReview||job.legacyReview||candidates.length>80)){
      const result=await stage('review','正在核对复杂目录的归属与粒度',buildKnowledgeReviewPrompt(chapter,candidates,job.topics),value=>{
        const reviewed=validateKnowledgeIntegration(value,candidates.length);
        if(reviewed.length>job.topics.length)throw new Error('复核不能新增细碎主题。');return reviewed;
      });
      if(!result)return false;job.reviewed=result;await save(target);
    }
    topics=job.reviewed||job.topics;
  }
  if(shouldStop()||target.deletedAt)return false;
  const lessons=normalizeOverviewKnowledge(integratedLessons(topics,candidates),{...chapter,bookTitle:target.name});
  publishKnowledge(target,chapter,lessons);chapter.knowledgeDesignVersion=KNOWLEDGE_DESIGN_VERSION;delete chapter.needsKnowledgeRefresh;delete chapter.knowledgeIntegrationDraft;delete chapter.error;await save(target);return true;
}

function integratedLessons(topics,candidates){
  return topics.map(topic=>{
    const members=topic.members.toSorted((a,b)=>a-b).map(id=>candidates[id-1]);const ranges=sourceRanges(members);
    return {...(members.length===1?members[0]:{}),title:topic.title.trim(),group:topic.group.trim()===topic.title.trim()?'':topic.group.trim(),
      learningGoal:topic.goal?.trim()||members[0].learningGoal||'',subtopics:[...new Set(members.flatMap(member=>[member.title,...(member.subtopics||[])]))],
      teachingScope:topic.teachingScope|| (members.length===1?members[0].teachingScope:undefined),
      sourceAnchors:members.every(member=>member.sourceAnchors?.length)?members.flatMap(member=>member.sourceAnchors):[],
      start:ranges[0].start,end:ranges.at(-1).end,sourceRanges:ranges};
  });
}

// An introductory overview with verified original subheadings has an existing
// teaching framework. Keep its dimensions and comparison terms inside those
// themes instead of asking the model for a second granularity pass.
export function normalizeOverviewKnowledge(lessons,chapter){
  if(!/(?:概说|概述|概论|导论|绪论|总论)/u.test(chapter.title)||isLanguageCurriculum(chapter))return lessons;
  const headings=(chapter.sections||[]).filter(section=>Array.isArray(section.nativePath)&&section.nativePath.length&&
    Number.isInteger(section.start)&&Number.isInteger(section.end)&&!/附录|思考|练习|习题|索引|目录/u.test(section.title));
  if(!headings.length)return lessons;
  const depth=Math.min(...headings.map(section=>section.nativePath.length)),frames=headings.filter(section=>section.nativePath.length===depth);
  if(frames.length<2)return lessons;
  const containers=frames.map(frame=>({frame,ranges:[{start:frame.start,end:frame.end},...(chapter.sections||[]).filter(section=>
    section.nativePath?.length>depth&&section.nativePath.includes(frame.title)&&/附录/u.test(section.title)&&
    Number.isInteger(section.start)&&Number.isInteger(section.end)).map(section=>({start:section.start,end:section.end}))]}));
  const groups=new Map(),unassigned=[];
  lessons.forEach((lesson,index)=>{
    const candidates=containers.filter(container=>sourceRanges([lesson]).every(range=>
      Array.from({length:range.end-range.start+1},(_,offset)=>range.start+offset).every(id=>container.ranges.some(span=>id>=span.start&&id<=span.end))));
    if(candidates.length!==1){unassigned.push({lesson,index});return;}
    const container=candidates[0];if(!groups.has(container))groups.set(container,[]);groups.get(container).push({lesson,index});
  });
  const result=[...unassigned];
  for(const [container,members]of groups){
    if(members.length===1){result.push(members[0]);continue;}
    const candidates=members.map(member=>member.lesson),title=container.frame.title.replace(/^\s*(?:[一二三四五六七八九十百\d]+[、.．]|[（(][一二三四五六七八九十\d]+[）)])\s*/u,'');
    const focus=[...new Set(candidates.flatMap(lesson=>lesson.teachingScope?.focus||lesson.subtopics||[lesson.title]))];
    const mentionOnly=[...new Set(candidates.flatMap(lesson=>lesson.teachingScope?.mentionOnly||[]))].filter(text=>!candidates.some(lesson=>text.includes(lesson.title))&&!focus.includes(text));
    const [lesson]=integratedLessons([{title,group:container.frame.title,goal:[...new Set(candidates.map(lesson=>lesson.learningGoal||lesson.title))].join('；'),
      teachingScope:{focus,mentionOnly},members:candidates.map((_,index)=>index+1)}],candidates);
    result.push({lesson,index:members[0].index});
  }
  return result.sort((a,b)=>a.index-b.index).map(item=>item.lesson);
}

export function restoreChapterKnowledge(chapter) {
  if (!chapter.knowledgeBackup) return;
  chapter.lessons = chapter.knowledgeBackup.lessons;
  chapter.readingUnits=chapter.knowledgeBackup.readingUnits;
  chapter.readingUnitVersion=chapter.knowledgeBackup.readingUnitVersion;
  chapter.knowledgeDesignVersion=chapter.knowledgeBackup.designVersion;
  chapter.directoryRepairDismissed=KNOWLEDGE_DESIGN_VERSION;
  delete chapter.needsKnowledgeRefresh;delete chapter.knowledgeDraft;
  chapter.knowledgeRulesVersion = chapter.knowledgeBackup.rulesVersion;
  chapter.knowledgeGroupingVersion = chapter.knowledgeBackup.groupingVersion;
  chapter.skipped = false;
  delete chapter.knowledgeIntegrationDraft;
  delete chapter.knowledgeBackup;delete chapter.knowledgeHistory;
}

// Checkpoint source ranges independently; old extraction work remains reusable.
export async function generateChapterKnowledge({target,chapter,ask,save,onProgress=()=>{},onUpdate=()=>{},shouldStop=()=>false}){
  const seed=[RULESET_VERSION,chapter.title,chapter.units];const fingerprint=await digest(seed);
  let job=chapter.knowledgeDraft;
  if(job?.mode==='reading-units'&&job.version!==READING_UNIT_VERSION&&(courseHeading(chapter.title)||isLanguageCurriculum({...chapter,bookTitle:target.name}))){
    rememberBackup(chapter,'knowledgeDraftHistory',job);delete chapter.knowledgeDraft;job=undefined;
  }
  if(job&&job.fingerprint!==fingerprint)for(const version of ['1.5.1','1.5.2','1.6.0','1.6.1','1.6.2','1.7.0','1.8.0','1.8.1'])if(job.fingerprint===await digest([version,...seed.slice(1)])){job.fingerprint=fingerprint;job.extractionRulesVersion=version;}
  if(job?.fingerprint!==fingerprint||!Array.isArray(job.parts)){
    const oversized=chapterReadingUnits(chapter).some(unit=>chapter.units.slice(unit.start-1,unit.end).join('').length>60000);
    // Oversized source is processed internally in batches. That fallback never
    // changes the original chapter/section tree or creates new reading titles.
    job={fingerprint,parts:[],mode:oversized?'batches':'reading-units',version:READING_UNIT_VERSION};chapter.knowledgeDraft=job;
  }
  const stage=(key,label,prompt,validate,onRetry)=>requestStage({target,chapter,job,key,label,prompt,validate,onRetry,ask,save,onProgress,shouldStop});
  if(job.mode==='reading-units'){
    chapter.needsKnowledgeRefresh=true;
    if(!job.units){
      job.units=chapterReadingUnits(chapter);await save(target);
    }
    for(const unit of job.units){
      if(job.parts.some(part=>part.readingUnitId===unit.id))continue;
      const offset=unit.start-1;
      const part={...chapter,title:unit.title,bookTitle:target.name,curriculumContext:knowledgeCurriculumContext(target,chapter),units:chapter.units.slice(offset,unit.end),
        sections:(chapter.sections||[]).filter(section=>section.start>=unit.start&&section.end<=unit.end)
          .map(section=>({...section,start:section.start-offset,end:section.end-offset})),
        previousTopics:job.parts.flatMap(part=>part.lessons.map(lesson=>({title:lesson.title,goal:lesson.learningGoal}))).slice(-16)};
      job.directories||={};
      let directory=job.directories[unit.id];
      if(!directory){
        directory=await stage('directory:'+unit.id,'正在整理知识点 · '+unit.title,buildDirectKnowledgePrompt(part),value=>{
          return validateDirectKnowledge(value,part.units.length,{allowMissing:true});
        });
        if(!directory)return false;job.directories[unit.id]=directory;await save(target);
      }
      let result=directory.lessons;
      if(directory.missing.length){
        job.coveredDirectories||={};
        result=job.coveredDirectories[unit.id]||await stage('coverage:'+unit.id,'正在补齐 '+directory.missing.length+' 个遗漏片段的归属',buildDirectoryCoveragePrompt(part,directory),value=>applyDirectoryCoverage(value,directory,part.units.length));
        if(!result)return false;
        job.coveredDirectories[unit.id]=result;await save(target);
      }
      let needsCurriculumRepair=false;
      try{validateCurriculumPoints(result,part);}catch{needsCurriculumRepair=true;}
      if(needsCurriculumRepair){
        const candidates=result;
        result=await stage('curriculum:'+unit.id,'正在把配套素材归回教学目标',buildKnowledgeConsolidationPrompt(part,candidates),value=>
          validateCurriculumPoints(integratedLessons(validateKnowledgeIntegration(value,candidates.length),candidates),part));
        if(!result)return false;
      }
      result=normalizeOverviewKnowledge(result,part);
      job.parts.push({readingUnitId:unit.id,start:offset,end:unit.end,lessons:result.toSorted((a,b)=>a.start-b.start).map(item=>({...item,
        readingUnitId:unit.id,readingUnitTitle:unit.title,start:item.start+offset,end:item.end+offset,
        sourceRanges:item.sourceRanges.map(range=>({start:range.start+offset,end:range.end+offset})),
        ...(Array.isArray(item.sourceAnchors)&&{sourceAnchors:item.sourceAnchors.map(anchor=>({...anchor,start:anchor.start+offset,end:anchor.end+offset}))})}))});
      await save(target);
      // New books become usable unit by unit; old directories stay until the replacement is complete.
      if(!chapter.lessons.length||job.incremental){
        const cached=new Map(chapter.lessons.map(lesson=>[lesson.title+'\0'+JSON.stringify(sourceRanges([lesson])),lesson]));
        job.incremental=true;chapter.lessons=job.parts.flatMap(part=>part.lessons).map(item=>cached.get(item.title+'\0'+JSON.stringify(sourceRanges([item])))||item);chapter.readingUnits=job.units;
        await save(target);await onUpdate();
      }
    }
    if(shouldStop()||target.deletedAt)return false;
    publishKnowledge(target,chapter,job.parts.flatMap(part=>part.lessons),{incremental:job.incremental});chapter.readingUnits=job.units;
    chapter.readingUnitVersion=READING_UNIT_VERSION;
    chapter.knowledgeDesignVersion=KNOWLEDGE_DESIGN_VERSION;
  }else if(job.mode==='direct'){
    if(!job.finalLessons){
      const result=await stage('direct','正在生成本章知识点目录',buildDirectKnowledgePrompt({...chapter,bookTitle:target.name,curriculumContext:knowledgeCurriculumContext(target,chapter)}),value=>validateDirectKnowledge(value,chapter.units.length));
      if(!result)return false;job.finalLessons=normalizeOverviewKnowledge(result,{...chapter,bookTitle:target.name});await save(target);
    }
    if(shouldStop()||target.deletedAt)return false;publishKnowledge(target,chapter,job.finalLessons);
  }else{
    let offset=job.parts.at(-1)?.end||0;
    while(offset<chapter.units.length){
      if(shouldStop()||target.deletedAt)return false;
      let count=nextKnowledgeBatch(chapter,offset);
      const result=await stage('extract:'+offset,'正在提取章内主题',()=>{
        const part={...chapter,units:chapter.units.slice(offset,offset+count),previousTopics:job.parts.at(-1)?.lessons.map(lesson=>lesson.title),nextExcerpt:chapter.units[offset+count]?.slice(0,240)};
        return buildKnowledgePointPrompt(part,part.units.map((unit,index)=>'【片段 '+(index+1)+'】\n'+unit).join('\n\n'));
      },value=>validateKnowledgePoints(value,count),()=>{count=Math.max(1,Math.floor(count/2));});
      if(!result)return false;
      job.parts.push({start:offset,end:offset+count,lessons:result.map(item=>({...item,title:item.title.trim(),start:item.start+offset,end:item.end+offset,
        ...(Array.isArray(item.sourceAnchors)&&{sourceAnchors:item.sourceAnchors.map(anchor=>({...anchor,start:anchor.start+offset,end:anchor.end+offset}))})}))});
      await save(target);offset+=count;
    }
    if(shouldStop()||target.deletedAt)return false;
    if(!await consolidateChapterKnowledge({target,chapter,ask,save,onProgress,shouldStop,candidates:job.parts.flatMap(part=>part.lessons)}))return false;
  }
  delete chapter.needsKnowledgeRefresh;delete chapter.directoryRepairReason;delete chapter.directoryRepairDismissed;delete chapter.knowledgeDraft;delete chapter.error;chapter.skipped=!chapter.lessons.length;chapter.knowledgeRulesVersion=RULESET_VERSION;
  await save(target);return true;
}


const printedOutlinePlain=units=>units.join('').replace(/〔PDF 第\s*\d+\s*页〕/g,'').replace(/\s/g,'');

// A coarse AI result can retain all pages yet lose every section in a printed
// contents. Locate headings in the saved text first; the model only selects IDs
// and cleans titles. All range arithmetic and same-fragment cuts remain local.
export async function refinePrintedChapterOutline({chapters,evidence,ask,onProgress=()=>{},checkpoint={},saveCheckpoint=async()=>{},shouldStop=()=>false}){
  if(!evidence.contents?.length)return {chapters,refined:false};
  const toc=evidence.contents.map(page=>page.text).join('\n');
  const numbers=new Set([...toc.matchAll(/\b(\d+)\s*[.．]\s*(\d+)(?!\s*[.．]\s*\d)/g)].map(match=>Number(match[1])+'.'+Number(match[2])));
  if(numbers.size<2)return {chapters,refined:false};
  const tocTitles=new Map();
  for(const line of toc.split(/\r?\n/)){
    const matches=[...line.matchAll(/\b(\d+)\s*[.．]\s*(\d+)(?!\s*[.．]\s*\d)/g)];
    for(const [i,match]of matches.entries()){
      const tail=line.slice(match.index+match[0].length,matches[i+1]?.index??line.length);
      if(!/(?<![\d.．])\d{1,4}\s*$/.test(tail)||/第\s*\d+\s*章/.test(tail))continue;
      const title=tail.replace(/\s*\d{1,4}\s*$/,'').replace(/^[“”"'·:：,，—-]+|[“”"'·:：,，—-]+$/g,'').trim()
        .replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,'');
      if((title.match(/\p{L}/gu)||[]).length<2||title.length>70||/[。;；!?！？=<>]/u.test(title))continue;
      const number=Number(match[1])+'.'+Number(match[2]);
      if(!tocTitles.has(number))tocTitles.set(number,title);
      else if(tocTitles.get(number)!==title)tocTitles.set(number,null);
    }
  }
  const groups=[],candidates=[];
  for(const [index,chapter]of chapters.entries()){
    const prepared=preparePrintedSectionCandidates(chapter);
    if(prepared.candidates.length<2||!prepared.candidates.some(item=>numbers.has(item.number)))continue;
    if(!prepared.plainPreserved)throw Error('原文章节切分校验失败，未替换目录。');
    const rootNumber=chapterNumber(chapter.title),firstNumber=rootNumber+'.1',firstTitle=tocTitles.get(firstNumber),earliest=prepared.candidates[0];
    if(firstTitle&&earliest&&earliest.number!==firstNumber&&earliest.startUnit>1&&
      headingCharacters(prepared.units.slice(0,earliest.startUnit-1).join('\n')).text.includes(headingCharacters(firstTitle).text)){
      prepared.candidates.unshift({number:firstNumber,title:firstNumber+' '+firstTitle,startUnit:1,page:Number(prepared.units[0].match(/^〔PDF 第 (\d+) 页〕/)?.[1])||null,sourceQuote:firstTitle});
    }
    const group={index,chapter,prepared,candidates:[]};
    for(const candidate of prepared.candidates){
      const item={...candidate,id:candidates.length+1,chapter:chapter.title,
        context:prepared.units[candidate.startUnit-1].slice(0,360)};
      candidates.push(item);group.candidates.push(item);
    }
    groups.push(group);
  }
  if(!candidates.length)return {chapters,refined:false};
  const replacements=new Map();
  for(const group of groups){
  if(shouldStop())throw Object.assign(Error('章节整理已停止，已保存进度。'),{code:'TASK_CANCELLED'});
  const rootNumber=chapterNumber(group.chapter.title);
  const chapterContents=toc.split(/\r?\n/).filter(line=>[...line.matchAll(/\b(\d+)\s*[.．]\s*\d+/g)].some(match=>Number(match[1])===rootNumber)).join('\n');
  const fingerprint=await digest(['printed-sections-1.1',group.chapter.title,group.chapter.units,chapterContents,group.candidates]);
  const saved=checkpoint[group.index];
  const alreadySaved=saved?.fingerprint===fingerprint;
  onProgress('正在按原书节标题定位目录 · '+group.chapter.title);
  const result=alreadySaved?saved.response:await ask(assertAIInputBudget('目录已确认到章，但原书有节，必须保留“章→节”。以下候选来自正文的真实标题及其位置，不是让你重新拆正文。'+
    '结合原书目录和标题后的上下文，选择真正的顶层节标题，排除表格小数、算式、正文引用、重复页眉和错误候选。'+
    '同一章同一节号若有多个候选，只选择真实标题的位置。标题沿用原书节号及名称，可根据目录和上下文修复明显OCR空格、断行、错字；专有名词保持原文写法，不翻译人名。'+
    '每个选中候选返回assignment，id必须来自提供的候选，title为完整节标题，unitTitle为该候选所属章名。不要返回章、部分、知识点，不另造id，不修改范围，不因一处OCR不清就排除整章。双栏OCR可能把旁栏正文接在标题后面，保留真实的节并截出准确标题，不因夹带正文就漏掉整个节。'+
    '返回 {"documentKind":"textbook","assignments":[{"id":1,"title":"1.1 原节名","unitTitle":"原章名"}]}。\n'+
    JSON.stringify({chapter:group.chapter.title,contents:chapterContents,candidates:group.candidates})),true,{reasoning:false,contract:'chapter-assignments',maxTokens:Math.max(6000,Math.min(24000,group.candidates.length*90))});
  if(shouldStop())throw Object.assign(Error('章节整理已停止，已保存进度。'),{code:'TASK_CANCELLED'});
  if(!Array.isArray(result?.assignments))throw Error('原书节目录未返回标题归属。');
  const selected=new Map();
  for(const item of result.assignments){
    if(!Number.isInteger(item.id)||!group.candidates.some(candidate=>candidate.id===item.id)||selected.has(item.id)||typeof item.title!=='string'||!item.title.trim()||item.title.length>160)throw Error('原书节标题的候选归属无效。');
    // A title may be repaired, but its original section number cannot change.
    const match=item.title.normalize('NFKC').match(/^\s*(\d+)\s*[.．]\s*(\d+)(?!\s*[.．]\s*\d)/);
    if(!match||Number(match[1])+'.'+Number(match[2])!==candidates[item.id-1].number)throw Error('原书节编号发生变化，未采用目录。');
    selected.set(item.id,item.title.trim());
  }
  // A unique heading corroborated by the printed contents is not optional AI
  // coverage. Keep it even if the model omits it, and prefer that clear TOC title.
  const coverKnown=group=>{
    for(const item of group.candidates){
      const title=tocTitles.get(item.number);
      if(!title||group.candidates.filter(candidate=>candidate.number===item.number).length!==1)continue;
      if(!selected.has(item.id)&&headingCharacters(item.title).text.includes(headingCharacters(title).text))selected.set(item.id,item.number+' '+title);
    }
    // An immediate N.M.K heading is direct source evidence that N.M is the
    // parent section, even when another OCR line lost a component of its number.
    for(const number of new Set(group.candidates.map(item=>item.number))){
      const [a,b]=number.split('.');
      const child=new RegExp('(?:^|\\n)\\s*'+a+'\\s*[.．]\\s*'+b+'\\s*[.．]\\s*\\d+','u');
      const parents=group.candidates.filter(item=>item.number===number&&child.test(item.context));
      if(parents.length===1&&!group.candidates.some(item=>item.number===number&&selected.has(item.id))){
        const item=parents[0],submitted=result.assignments.find(value=>value.id===item.id);
        selected.set(item.id,submitted?.title||item.title);
      }
    }
  };
    coverKnown(group);
    let chosen=group.candidates.filter(item=>selected.has(item.id));
    if(chosen.some((item,index)=>index>0&&(item.startUnit<=chosen[index-1].startUnit||Number(item.number.split('.')[1])<=Number(chosen[index-1].number.split('.')[1])))){
      onProgress('正在核对原书节层级 · '+group.chapter.title);
      const repair=await ask(assertAIInputBudget('只修正这一章的节标题选择，不重新整理全书。当前选择有重复或倒序编号。'+
        'OCR可能把三段编号漏识别为两段编号，不能把所属节下面的条目提升成同级节。结合上下文、目录和前后位置，只选择真实顶层节；同一节号只选一个，按正文位置排列，节号必须严格递增。'+
        '仅通过给定候选id返回chapter-assignments，不发明id，不把小标题重编号来凑顺序。标题保留原节号，修复清楚的OCR文字。\n'+
        JSON.stringify({chapter:group.chapter.title,contents:chapterContents,selected:chosen.map(item=>item.id),candidates:group.candidates})),true,
        {reasoning:false,contract:'chapter-assignments',maxTokens:6000});
      if(shouldStop())throw Object.assign(Error('章节整理已停止，已保存进度。'),{code:'TASK_CANCELLED'});
      if(!Array.isArray(repair?.assignments))throw Error('本章节层级核对未返回标题归属。');
      const updated=new Map();
      for(const item of repair.assignments){
        const candidate=group.candidates.find(candidate=>candidate.id===item.id),match=typeof item.title==='string'&&item.title.normalize('NFKC').match(/^\s*(\d+)\s*[.．]\s*(\d+)(?!\s*[.．]\s*\d)/);
        if(!candidate||updated.has(item.id)||!match||Number(match[1])+'.'+Number(match[2])!==candidate.number||item.title.length>160)throw Error('本章节层级核对的候选或编号无效。');
        updated.set(item.id,item.title.trim());
      }
      for(const item of group.candidates)selected.delete(item.id);
      for(const [id,title]of updated)selected.set(id,title);
      coverKnown(group);chosen=group.candidates.filter(item=>selected.has(item.id));
    }
    const missing=group.candidates.filter(item=>numbers.has(item.number)&&!group.candidates.some(other=>other.number===item.number&&selected.has(other.id)));
    if(missing.length)throw Error('原书节目录遗漏已定位标题：'+[...new Set(missing.map(item=>item.number))].join('、')+'。已保留识别结果。');
    if(chosen.length<2){if(!alreadySaved){checkpoint[group.index]={fingerprint,response:{assignments:[...selected].map(([id,title])=>({id,title,unitTitle:group.chapter.title}))}};await saveCheckpoint();}continue;}
    const seen=new Set();let previous=0,previousNumber=0;
    for(const item of chosen){
      const number=Number(item.number.split('.')[1]);
      if(item.startUnit<=previous||seen.has(item.number)||number<=previousNumber)throw Error('原书节标题重复或顺序无效：'+group.chapter.title+' 的 '+item.number+'（片段 '+item.startUnit+'，前项 '+previousNumber+'／'+previous+'）。未采用目录。');
      previous=item.startUnit;previousNumber=number;seen.add(item.number);
    }
    const units=group.prepared.units;
    const parts=chosen.map((item,index)=>{
      const start=index===0?1:item.startUnit,end=(chosen[index+1]?.startUnit||units.length+1)-1;
      return {title:selected.get(item.id),unitTitle:group.chapter.title,units:units.slice(start-1,end),lessons:[],skipped:false};
    });
    if(printedOutlinePlain(parts.flatMap(chapter=>chapter.units))!==printedOutlinePlain(group.chapter.units))throw Error('原章节内容未完整保留，未采用目录。');
    replacements.set(group.index,parts);
    // Save only the verified choices, never another copy of the chapter text.
    // A later chapter failure therefore cannot repeat earlier paid AI calls.
    if(!alreadySaved){checkpoint[group.index]={fingerprint,response:{assignments:chosen.map(item=>({id:item.id,title:selected.get(item.id),unitTitle:group.chapter.title}))}};await saveCheckpoint();}
  }
  return {chapters:chapters.flatMap((chapter,index)=>replacements.get(index)||[chapter]),refined:replacements.size>0};
}

const PAGE_MARKER=/〔PDF\s*第\s*([0-9０-９]+)\s*页〕/gu;
const PAGE_PREFIX=/^(\s*〔PDF[^\S\r\n]*第[^\S\r\n]*([0-9０-９]+)[^\S\r\n]*页〕(?:\r?\n)?)/u;
const NUMBERED_LINE=/^[^\S\r\n]*[:：|｜“”"']*([0-9０-９]+)[^\S\r\n]*[.．][^\S\r\n]*([0-9０-９]+)(.*)$/u;
const numeric=value=>Number(String(value).normalize('NFKC'));
const plain=units=>units.join('').replace(PAGE_MARKER,'').replace(/\s/gu,'');

function chapterNumber(title){
 const number=String(title||'').normalize('NFKC').match(/^\s*第\s*([0-9零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾佰仟\s]+)章/u)?.[1]?.replace(/\s/gu,'');
 if(!number)return null;
 if(/^\d+$/.test(number)){const value=Number(number);return value>0&&value<10000?value:null;}
 const digits={零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,壹:1,贰:2,叁:3,肆:4,伍:5,陆:6,柒:7,捌:8,玖:9},scales={十:10,百:100,千:1000,拾:10,佰:100,仟:1000};
 if([...number].every(char=>Object.hasOwn(digits,char))){const value=Number([...number].map(char=>digits[char]).join(''));return value>0&&value<10000?value:null;}
 let value=0,pending=0,previousScale=Infinity;
 for(const char of number){if(Object.hasOwn(digits,char)){pending=digits[char];continue;}const scale=scales[char];if(!scale||scale>=previousScale)return null;value+=(pending||1)*scale;pending=0;previousScale=scale;}
 value+=pending;return value>0&&value<10000?value:null;
}

function heading(raw,chapter){
 const match=raw.match(NUMBERED_LINE);if(!match)return null;
 const first=numeric(match[1]),second=numeric(match[2]),remainder=match[3];
 if(first!==chapter||!Number.isInteger(second)||second<1||second>999)return null;
 // A section number has exactly two components. OCR spacing around the dots
 // does not turn a deeper heading such as 1 . 2 . 3 into a top-level section.
 if(/^[^\S\r\n]*[.．][^\S\r\n]*[0-9０-９]/u.test(remainder))return null;
 const content=remainder.trim().replace(/^[:：、][^\S\r\n]*/u,'');
 if(!content||[...content.replace(/\s/g,'')].length>110||(content.match(/[\p{Script=Han}a-z]/giu)||[]).length<2)return null;
 // Exclude obvious numeric quantities and equations; their decimal values are
 // not heading numbers. Ambiguous, title-like lines remain candidates for AI.
 if(/^(?:[%％‰=<>≤≥+−×÷/^|｜]|(?:万亿|亿|万|千)?(?:美元|欧元|日元|人民币|元)(?:\b|[，。；\s]|$))/u.test(content)||/[=<>≤≥]/u.test(content)||/[。！？；!?;]$/u.test(content))return null;
 const title=raw.trim().replace(/[^\S\r\n]+/gu,' ').replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu,'');
 return {number:first+'.'+second,title};
}

/**
 * Locate printed, two-component section headings without guessing a directory.
 * Existing PDF text chunks (normally <= 1600 characters) keep their boundaries;
 * only a real heading's original line offset introduces an additional cut.
 * PDF page markers may be repeated as metadata. Every non-whitespace body
 * character remains in order, including a chapter preface and the final tail.
 */
export function preparePrintedSectionCandidates(chapter){
 const original=Array.isArray(chapter?.units)?chapter.units.map(value=>String(value??'')):[],number=chapterNumber(chapter?.title),units=[],candidates=[];
 if(number===null)return {units:original,candidates,plainPreserved:true};
 for(const originalUnit of original){
  const prefix=originalUnit.match(PAGE_PREFIX),body=prefix?originalUnit.slice(prefix[0].length):originalUnit,initialPage=prefix?numeric(prefix[2]):null,hits=[];let page=initialPage;
  for(const line of body.matchAll(/^[^\r\n]+/gmu)){
   const marker=line[0].match(/^\s*〔PDF\s*第\s*([0-9０-９]+)\s*页〕\s*$/u);if(marker){page=numeric(marker[1]);continue;}
   let raw=line[0],offset=line.index;
   let candidate=heading(raw,number);
   if(!candidate){
     const embedded=[...raw.matchAll(/(?:^|\s)([0-9０-９]+\s*[.．]\s*[0-9０-９]+)(?!\s*[.．]\s*[0-9０-９])/gu)];
     for(const found of embedded){
       const at=found.index+found[0].indexOf(found[1]),text=raw.slice(at),value=heading(text,number);
       if(value){candidate=value;raw=text;offset+=at;break;}
     }
   }
   if(candidate)hits.push({...candidate,offset,sourceQuote:raw,page});
  }
  if(!hits.length){units.push(originalUnit);continue;}
  // Keep leading whitespace with the first heading rather than introduce an
  // otherwise empty fragment. A meaningful preface always keeps its own unit.
  const cuts=[0,...hits.map(hit=>hit.offset).filter(offset=>offset>0&&body.slice(0,offset).trim())],uniqueCuts=[...new Set(cuts)];
  const unitBase=units.length;
  for(const [index,start]of uniqueCuts.entries()){
   const end=uniqueCuts[index+1]??body.length,raw=body.slice(start,end),hit=hits.find(hit=>hit.offset===start),slicePage=hit?.page??initialPage;
   const metadata=start===0?prefix?.[0]||'':slicePage===null?'':'〔PDF 第 '+slicePage+' 页〕\n';units.push(metadata+raw);
  }
  for(const hit of hits){let index=uniqueCuts.indexOf(hit.offset);if(index<0)index=0;const {offset,...candidate}=hit;candidates.push({id:'s'+(candidates.length+1),...candidate,startUnit:unitBase+index+1});}
 }
 return {units,candidates,plainPreserved:plain(original)===plain(units)};
}
