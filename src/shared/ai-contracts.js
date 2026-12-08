const text={type:'string'},integer={type:'integer'};
const array=items=>({type:'array',items});
const record=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const range=record({start:integer,end:integer});
const anchor=record({start:integer,end:integer,startQuote:text,endQuote:text});
export const AI_INPUT_CHARACTER_LIMIT=250_000;
export function assertAIInputBudget(prompt){
 if(typeof prompt!=='string'||prompt.length>AI_INPUT_CHARACTER_LIMIT)throw Object.assign(Error('请求过长，请缩小生成范围。'),{code:'AI_INPUT_TOO_LARGE'});
 return prompt;
}
export const AI_CONTRACTS={
 'exercise-questions':record({questions:array(record({type:{type:'string',enum:['choice','short']},prompt:text,options:array(text),answer:text,answerIndex:integer,explanation:text,tables:array(record({headers:array(text),rows:array(array(text))})),parts:array(record({label:text,prompt:text}))}))}),
 'document-structure':record({documentKind:{type:'string',enum:['textbook','paper','report','other']},chapters:array(record({title:text,unitTitle:{...text,description:'真正的原文上级标题；不存在时为空字符串，不能与title相同。'},startUnit:{...integer,description:'本批真实片段起点；第一项为1，其后严格递增。程序计算末尾。'},skip:{type:'boolean'}}))}),
 'document-outline':record({documentKind:{type:'string',enum:['textbook','paper','report','other']},chapters:array(record({title:text,unitTitle:{...text,description:'原书有章与节时为所属章名，不以更高的部分替代章；没有上级时为空。'},startUnit:{...integer,description:'真实正文片段起点。首项必须为1，封面版权等也须单列skip范围，其后严格递增，不得用印刷页码。'},skip:{type:'boolean'}}))}),
 'chapter-assignments':record({documentKind:{type:'string',enum:['textbook','paper','report','other']},assignments:array(record({id:integer,title:text,unitTitle:{...text,description:'真正的上级标题；没有时为空字符串，不以论文题名补齐层级。'}}))}),
 'figure-regions':record({figures:array(record({page:integer,box:{type:'array',items:{type:'number'},minItems:4,maxItems:4},caption:text,description:text}))}),
 'figure-placement':record({placements:array(record({id:text,after:integer}))}),
 'assessment-questions':record({questions:array(record({number:integer,status:{type:'string',enum:['ready','unavailable']},reason:text,type:{type:'string',enum:['choice','short']},nodeIds:array(text),prompt:text,options:array(text),answer:text,answerIndex:integer,explanation:text,rubric:array(record({text,nodeId:text,points:integer})),sourceUnit:integer,sourceQuote:text}))}),
 'assessment-grades':record({grades:array(record({questionId:text,needsReview:{type:'boolean'},feedback:text,criteria:array(record({criterionId:text,score:integer}))}))}),
 'graph-relationships':record({edges:array(record({from:text,to:text,kind:{type:'string',enum:['prerequisite','related']},evidence:text}))}),
 'knowledge-directory':record({lessons:array(record({title:{...text,description:'最终标题应简短准确，通常6至12个显示单位且最多20个。人名和定理名沿用教材写法，数学式用有效LaTeX及$包裹，日语普通文字不用数学分隔符。'},group:text,learningGoal:text,subtopics:array(text),teachingScope:record({focus:array(text),mentionOnly:array(text)}),sourceRanges:array(range),sourceAnchors:array(anchor)})),excluded:array(record({start:integer,end:integer,reason:text}))}),
 'knowledge-coverage':record({attachments:array(record({lessonId:integer,sourceRanges:array(range),sourceAnchors:array(anchor),subtopics:array(text)})),lessons:array(record({title:text,group:text,learningGoal:text,subtopics:array(text),teachingScope:record({focus:array(text),mentionOnly:array(text)}),sourceRanges:array(range),sourceAnchors:array(anchor)})),excluded:array(record({start:integer,end:integer,reason:text}))}),
 'knowledge-extraction':record({lessons:array(record({title:text,group:text,learningGoal:text,subtopics:array(text),teachingScope:record({focus:array(text),mentionOnly:array(text)}),start:integer,end:integer,sourceAnchors:array(anchor)}))}),
 'source-plan':record({additionalSourceUnits:array(record({index:integer,reason:text})),sourceChecks:{...array(record({page:integer,reason:text,critical:{type:'boolean',description:'是否只有看原页才能可靠完成核心目标；可跳过的局部为false。'}})),description:'仅critical:true请求原页；非关键且无法确定的细节可跳过，false转为sourceRestatements。'},unresolved:{...array(record({location:text,detail:text,critical:{type:'boolean',description:'只有缺少该信息就不能可靠讲清当前目标时为true。可省略的例子、字词、脚注或不影响主线的排版细节为false。'}})),description:'明确区分核心与非核心疑点。程序只将critical:true视为阻断；false转为局部跳过记录。'},sourceRestatements:{...array(record({location:text,restated:text})),description:'记录材料质量判断：可唯一确定时记录原提取、局部修正与依据；无法确认的非关键局部记录跳过位置和原因。不要照抄或合理化明显矛盾的材料。'},sourceAnchors:array(anchor)}),
 'source-patch':record({sourceRestatements:array(record({location:text,restated:text})),edits:array(record({block:integer,endBlock:integer,text}))}),
 'knowledge-integration':record({topics:{...array(record({title:text,group:text,goal:text,teachingScope:record({focus:array(text),mentionOnly:array(text)}),members:{...array(integer),description:'本主题负责的全部候选编号。应把同一主线的概述、定义、性质、规则与表格合并到members中，不能只逐项改标题。'}})),description:'最终值得独立开讲的完整学习主题。候选只是素材；概述、用途、历史、符号表、比较对象等支撑细节通常应归并，不逐条保留。'},needsReview:{type:'boolean'},reviewReason:text}),
};
export function structuredTool(contract){const parameters=AI_CONTRACTS[contract];return parameters?{type:'function',function:{name:contract.replaceAll('-','_'),strict:true,description:'提交本阶段结果；真实原文范围与未解决疑点必须完整保留。',parameters}}:null;}
