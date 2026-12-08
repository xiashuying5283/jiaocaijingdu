import test from 'node:test';
import assert from 'node:assert/strict';
import {chapterReadingUnits,readingUnitLessons,prepareDirectoryRepairs,generateChapterKnowledge,restoreChapterKnowledge,READING_UNIT_VERSION} from '../src/shared/knowledge.js';
import {validateCurriculumPoints,isLanguageCurriculum,KNOWLEDGE_DESIGN_VERSION,RULESET_VERSION} from '../src/shared/rules/textbook-rules.js';

const chapter=()=>({title:'第28课 馬さんはわたしに地図をくれました',units:[
  '〔PDF 第51页〕\n第 28 課 馬 さ ん は わた し に 地図 を くれ まし た\n1. くれます',
  '〔PDF 第52页〕\n第7单元\n3. てもらいます\n第 8 课 学 习 了 “もらいます”，这里进一步学习其用法。',
  '〔PDF 第53页〕\n第28课\n课文和练习。'],lessons:[
    {title:'くれる与授受视角',start:1,end:1,readingUnitId:'reading-1-1',text:'已保存讲解'},
    {title:'てあげる・てもらう・てくれる',start:2,end:3,readingUnitId:'reading-2-3',exercises:{zh:[{question:'保留题目'}]}}],
  readingUnits:[{title:'第28课 馬さんはわたしに地図をくれました',start:1,end:1},{title:'第8课 学习了もらいます',start:2,end:3}],readingUnitVersion:'1.0.0'});
const directory=count=>({lessons:[{title:'授受表达与视角',group:'语法',learningGoal:'根据授受双方选择表达',subtopics:['含义与接续','礼貌限制','课文语境与练习'],sourceRanges:[{start:1,end:count}]}],excluded:[]});

test('an already identified course cannot be split by prior-lesson references or OCR running heads',()=>{
  const c=chapter(),original=structuredClone(c);const units=chapterReadingUnits(c);
  assert.deepEqual(units,[{id:'reading-1-3',title:c.title,start:1,end:3}]);
  assert.deepEqual(readingUnitLessons(c,units[0]).map(x=>x.index),[0,1]);assert.deepEqual(c,original);
  for(const [number,reference] of [[32,'第17课学习了表示愿望'],[35,'第14课学习了表示程度的副词'],[33,'第39課 電車が急に止まりました']]){
    const other={...c,title:'第'+number+'课 当前课标题',units:['本课正文',reference,'续文']};
    assert.equal(chapterReadingUnits(other).length,1);assert.equal(chapterReadingUnits(other)[0].title,other.title);
  }
});

test('knowledge extraction uses only recognized boundaries and never interprets headings in raw prose',()=>{
  const c={title:'第7单元 森赴北京',units:['第25课 真正的课文','第8课学习了某个表达。','第26课 另一课文','第27课 继续课文'],lessons:[]};
  assert.deepEqual(chapterReadingUnits(c).map(x=>x.title),[c.title]);
  c.sections=[{title:'第25课 真正的课文',start:1,end:2},{title:'第26课 另一课文',start:3,end:3},{title:'第27课 继续课文',start:4,end:4}];
  assert.deepEqual(chapterReadingUnits(c).map(x=>[x.start,x.end]),[[1,2],[3,3],[4,4]]);
});

test('automatic repair preserves source and learning data, retaining the old boundaries for rollback',()=>{
  const c=chapter(),book={name:'新版中日交流标准日本语',chapters:[c]},before=structuredClone(c.units),lessons=c.lessons;
  assert.equal(prepareDirectoryRepairs(book).length,1);
  assert.equal(c.readingUnits.length,1);assert.equal(c.readingUnitHistory[0].units.length,2);assert.equal(c.needsKnowledgeRefresh,true);
  assert.deepEqual(c.units,before);assert.equal(c.lessons,lessons);assert.equal(c.lessons[0].text,'已保存讲解');assert.equal(c.lessons[1].exercises.zh[0].question,'保留题目');
  c.knowledgeDraft={version:READING_UNIT_VERSION,parts:[{saved:true}]};
  assert.equal(prepareDirectoryRepairs(book).length,0);assert.equal(c.knowledgeDraft.parts[0].saved,true);
});

test('a running lecture prevents automatic restructuring of its directory',()=>{
  const c=chapter();c.lessons[0].explanationDrafts={zh:{state:'drafting'}};
  assert.deepEqual(prepareDirectoryRepairs({name:'标准日本语',chapters:[c]}),[]);assert.equal(c.readingUnits.length,2);
});

test('language exercise and raw-source headings are rejected as independent learning goals',()=>{
  const c={bookTitle:'标准日本语',units:[]};assert(isLanguageCurriculum(c));
  for(const title of ['练习：小句修饰名词','名词化主宾表达练习','应用课文「公園で」','单词表与本课新词','综合练习题'])assert.throws(()=>validateCurriculumPoints([{title}],c),/配套素材/);
  assert.doesNotThrow(()=>validateCurriculumPoints([{title:'名词化与主宾表达'},{title:'拜访场景中的寒暄与表达'}],c));
  assert.doesNotThrow(()=>validateCurriculumPoints([{title:'习题的构造原理'}],{bookTitle:'数学解题方法',units:[]}));
});

test('old broken course checkpoints restart only directory planning, then preserve old lectures in the backup',async()=>{
  const c=chapter(),book={name:'标准日本语',chapters:[c]};
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['1.8.1',c.title,c.units])));
  c.knowledgeDraft={version:'1.0.0',mode:'reading-units',fingerprint:Buffer.from(hash).toString('hex'),units:c.readingUnits,parts:[]};
  let calls=0;await generateChapterKnowledge({target:book,chapter:c,save:async()=>{},ask:async(_prompt,_json,options)=>{calls++;assert.equal(options.reasoning,false);return directory(3);}});
  assert.equal(calls,1);assert.equal(c.readingUnits.length,1);assert.equal(c.knowledgeRulesVersion,RULESET_VERSION);assert.equal(c.knowledgeDesignVersion,KNOWLEDGE_DESIGN_VERSION);
  assert.equal(c.knowledgeBackup.lessons[0].text,'已保存讲解');assert.equal(c.knowledgeDraftHistory.length,1);
  restoreChapterKnowledge(c);assert.equal(c.lessons[0].text,'已保存讲解');assert.deepEqual(prepareDirectoryRepairs(book),[]);
});

test('supporting-material repair reuses the saved directory and never rediscovers the course structure',async()=>{
  const c={title:'第26课 自転車に2人で乗るのは危ないです',units:['定义。','练习。'],lessons:[]},book={name:'标准日本语',chapters:[c]};let calls=0;
  await generateChapterKnowledge({target:book,chapter:c,save:async()=>{},ask:async prompt=>{
    calls++;
    if(calls===1){assert(prompt.startsWith('一次生成当前阅读单元'));return {lessons:[{...directory(2).lessons[0],title:'名词化练习'}],excluded:[]};}
    assert(prompt.startsWith('一次完成全章学习主题整合'));assert.match(prompt,/原书章节与阅读范围已确认，不可更改/);
    return {topics:[{title:'名词化与主宾表达',group:'语法',goal:'使用名词化形式表达主语与宾语',members:[1]}]};
  }});
  assert.equal(calls,2);assert.equal(c.lessons.length,1);assert.deepEqual(c.lessons[0].sourceRanges,[{start:1,end:2}]);
});
