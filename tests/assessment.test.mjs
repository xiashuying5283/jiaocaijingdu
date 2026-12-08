import test from 'node:test';
import assert from 'node:assert/strict';
import {assessmentCatalog,selectAssessmentNodes,createAssessment,generateAssessment,validateAssessmentQuestions,gradeObjective,gradeAssessment,assessmentReport,nodeMastery,selfGrade,analyzeGraph} from '../src/shared/assessment.js';

export const fixture=()=>({id:'assessment-book',name:'数学教材',chapters:[{title:'第一章 实数',units:['域公理描述加法和乘法必须遵循的运算规则。','乘法逆元与加法逆元分别满足不同的运算条件。','消去律可以由逆元的性质推出，注意非零条件。','序公理规定大小关系与加法乘法之间的关系。','不等式在乘以正数时保持原来的大小方向。','乘以负数时不等号应当反向，这是序公理的推论。'],directorySections:[{title:'1.1 域',start:1,end:3},{title:'1.2 序',start:4,end:6}],lessons:[{title:'域公理',start:1,end:1},{title:'逆元与消去律',start:2,end:3},{title:'序公理与不等式',start:4,end:6}]},{title:'第二章 极限',units:['数列极限描述数列的项最终接近某个数的精确含义。','收敛的数列一定有界，可以根据定义证明这一性质。'],lessons:[]}]});
export function questionReply(prompt){
 const payload=JSON.parse(prompt.slice(prompt.indexOf('{"slots":')));
 return {questions:payload.slots.map(slot=>{const material=payload.materials.find(item=>item.nodeId===slot.nodeId),row=material.rows[0];return {number:slot.number,status:'ready',reason:'',type:slot.type,nodeIds:[slot.nodeId],prompt:'根据原文分析第'+slot.number+'种情形，说明 $a+b=b+a$ 的条件。',options:slot.type==='choice'?['正确条件','错误一','错误二','错误三']:[],answer:'正确条件和必要说明。',answerIndex:slot.type==='choice'?0:-1,explanation:'依据教材的定义和适用条件判断。',rubric:[{nodeId:slot.nodeId,text:'正确理解规则',points:7},{nodeId:slot.nodeId,text:'说明适用条件',points:3}],sourceUnit:row.unit,sourceQuote:row.text.slice(0,18)};})};
}

test('graph catalogs retain chapter/section structure, original lessons and unorganized source coverage',()=>{
 const book=fixture(),before=structuredClone(book),catalog=assessmentCatalog(book);
 assert.equal(catalog.groups.length,2);assert.equal(catalog.sections.length,3);assert.equal(catalog.nodes.length,4);assert.equal(catalog.nodes.filter(node=>node.kind==='source').length,1);assert.deepEqual(book,before);
 const whole=selectAssessmentNodes(catalog,{kind:'book'});assert.equal(whole.length,4);
 assert.equal(selectAssessmentNodes(catalog,{kind:'group',id:catalog.groups[0].id}).length,3);
 assert.equal(selectAssessmentNodes(catalog,{kind:'section',id:catalog.sections[0].id}).length,2);
 const id=catalog.nodes[0].id;book.chapters.reverse();assert(assessmentCatalog(book).nodes.some(node=>node.id===id),'reordering chapters keeps original-material identity');
 book.chapters[1].units[0]+='更改原文';assert(!assessmentCatalog(book).nodes.some(node=>node.id===id),'different material cannot inherit a previous node ID');
});

test('blueprints spread a whole-book test across chapters and reject stale selections or excessive counts',()=>{
 const book=fixture(),paper=createAssessment(book,{id:'assessment-test-1',scope:{kind:'book'},total:5});
 assert.equal(paper.blueprint.length,5);assert.equal(paper.nodes.find(node=>node.id===paper.blueprint[0].nodeId).groupTitle,'第一章 实数');assert.equal(paper.nodes.find(node=>node.id===paper.blueprint[1].nodeId).groupTitle,'第二章 极限');
 assert.throws(()=>createAssessment(book,{id:'assessment-test-1',scope:{kind:'nodes',ids:['stale']},total:5}),/范围已变化/);
 for(const total of [0,41,1.5])assert.throws(()=>createAssessment(book,{id:'assessment-test-1',scope:{kind:'book'},total}));
 assert.throws(()=>createAssessment(book,{id:'__proto__',scope:{kind:'book'},total:1}));
});

test('question generation is forced-structured, bounded and resumes only missing batches',async()=>{
 const book=fixture(),paper=createAssessment(book,{id:'assessment-test-2',scope:{kind:'book'},total:7});let calls=0,saves=0,stop=false;
 const ask=async(prompt,json,options)=>{calls++;assert.equal(json,true);assert.equal(options.contract,'assessment-questions');assert.equal(options.reasoning,false);return questionReply(prompt);};
 await assert.rejects(generateAssessment({book,test:paper,ask,save:async()=>{saves++;stop=true;},stopped:()=>stop}),{code:'TASK_CANCELLED'});
 assert.equal(calls,1);assert.equal(Object.keys(paper.questions).length,3);
 stop=false;await generateAssessment({book,test:paper,ask,save:async()=>{saves++;}});
 assert.equal(calls,3);assert.equal(Object.keys(paper.questions).length,7);assert.equal(paper.status,'ready');assert(saves>=4);
 await generateAssessment({book,test:paper,ask,save:async()=>{}});assert.equal(calls,3);
 for(const question of Object.values(paper.questions))assert.equal(question.rubric.reduce((sum,item)=>sum+item.points,0),10);
});

test('unverified source quotes never become questions, and unavailable slots remain explicit',()=>{
 const nodeId='node-test',slots=[{number:1,nodeId,type:'short'}],materials=[{nodeId,rows:[{unit:1,text:'可以确认的教材材料，包含定义和适用条件。'}]}];
 const result=validateAssessmentQuestions({questions:[{number:1,status:'ready',sourceUnit:1,sourceQuote:'这段话并不存在于材料中。'}]},slots,materials);
 assert.equal(result.questions.length,0);assert.equal(result.unavailable.length,1);assert.match(result.unavailable[0].reason,/未能核实/);
 assert.throws(()=>validateAssessmentQuestions({questions:[]},slots,materials),/未完整提交/);
});

test('objective grading, rubric grading and uncertain feedback do not overstate mastery',async()=>{
 const book=fixture(),catalog=assessmentCatalog(book),nodeId=catalog.nodes[0].id;
 const paper=createAssessment(book,{id:'assessment-test-3',scope:{kind:'nodes',ids:[nodeId]},total:4});
 await generateAssessment({book,test:paper,ask:async prompt=>questionReply(prompt),save:async()=>{}});
 paper.responses={q1:'0',q2:'1',q3:'我的正确论证',q4:'不能确定'};paper.submittedAt=Date.now();book.assessments={[paper.id]:paper};
 gradeObjective(paper);assert.equal(paper.grades.q1.score,10);assert.equal(paper.grades.q2.score,0);
 let calls=0;await gradeAssessment({test:paper,save:async()=>{},ask:async(prompt,json,options)=>{calls++;assert.equal(options.contract,'assessment-grades');assert.equal(options.reasoning,false);const questions=JSON.parse(prompt.slice(prompt.indexOf('{"questions":'))).questions;return {grades:questions.map(question=>({questionId:question.id,needsReview:question.id==='q4',feedback:'按要点确认。',criteria:question.rubric.map(item=>({criterionId:item.id,score:item.points}))}))};}});
 assert.equal(calls,1);assert.equal(paper.status,'review');assert.equal(assessmentReport(paper).pending,1);assert.equal(assessmentReport(paper).max,30);
 assert.equal(nodeMastery(book,nodeId).count,3);assert.notEqual(nodeMastery(book,nodeId).state,'stable');
 selfGrade(paper,'q4',8);assert.equal(assessmentReport(paper).pending,0);assert.equal(paper.grades.q4.method,'self');assert.equal(paper.status,'complete');
});

test('a correct answer on one test stays developing; distinct evidence is required for stable mastery',async()=>{
 const book=fixture(),nodeId=assessmentCatalog(book).nodes[0].id;book.assessments={};
 for(let index=0;index<2;index++){
  const paper=createAssessment(book,{id:'assessment-mastery-'+index,scope:{kind:'nodes',ids:[nodeId]},total:2,type:'choice'});
  await generateAssessment({book,test:paper,ask:async prompt=>questionReply(prompt),save:async()=>{}});paper.submittedAt=Date.now();paper.responses={q1:'0',q2:'0'};gradeObjective(paper);book.assessments[paper.id]=paper;
  assert.equal(nodeMastery(book,nodeId).state,index?'stable':'developing');
 }
});

test('graph analysis saves supported relationships, skips cycles and reuses completed batches',async()=>{
 const book=fixture(),nodes=assessmentCatalog(book).nodes.filter(node=>node.groupTitle==='第一章 实数');let calls=0;
 const ask=async(prompt,json,options)=>{calls++;assert.equal(options.contract,'graph-relationships');return {edges:[{from:nodes[0].id,to:nodes[1].id,kind:'prerequisite',evidence:'理解逆元需要先知道域的运算。'},{from:nodes[1].id,to:nodes[0].id,kind:'prerequisite',evidence:'这条会形成循环。'},{from:'outside',to:nodes[0].id,kind:'related',evidence:'不在输入中。'}]};};
 const options={book,nodeIds:nodes.map(node=>node.id),ask,save:async()=>{}};await analyzeGraph(options);assert.equal(book.knowledgeGraph.edges.length,1);await analyzeGraph(options);assert.equal(calls,1);
});
