import {assessmentCatalog,selectAssessmentNodes,nodeMastery,masteryIndex,gradeObjective,assessmentReport,selfGrade} from '../shared/assessment.js';
import {marked} from '/marked.js';
import purifier from '/purify.js';
import renderMath from '/math.js';
import {MATH_DELIMITERS,protectMathSource,restoreMathSource,formatExerciseMarkdown,exerciseQuestionMarkdown} from '../shared/math-content.js';
import {readStoredJson} from '../shared/state-patch.js';

const all=value=>Object.values(value||{}),active=job=>['queued','running'].includes(job.status);
function el(tag,attrs={},...children){const node=document.createElement(tag);for(const [key,value]of Object.entries(attrs)){if(value===undefined||value===null)continue;if(key==='text')node.textContent=value;else if(key==='class')node.className=value;else if(key.startsWith('on'))node.addEventListener(key.slice(2),value);else if(key==='value')node.value=value;else if(key==='disabled'||key==='checked')node[key]=Boolean(value);else node.setAttribute(key,String(value));}node.append(...children.filter(child=>child!==null&&child!==undefined).map(child=>typeof child==='string'?document.createTextNode(child):child));return node;}
const button=(text,handler,attrs={})=>el('button',{type:'button',text,onclick:handler,...attrs});
function rich(text,className=''){const node=el('div',{class:className}),math=protectMathSource(formatExerciseMarkdown(text));node.innerHTML=purifier.sanitize(marked.parse(math.source,{breaks:true}));restoreMathSource(node,math);renderMath(node,{delimiters:MATH_DELIMITERS,throwOnError:false});for(const table of node.querySelectorAll('table')){const scroll=el('div',{class:'exercise-table-scroll',tabindex:'0',role:'region','aria-label':'题目表格，可横向滚动'});table.before(scroll);scroll.append(table);}return node;}
function select(label,items,value,change){const input=el('select',{'aria-label':label,onchange:event=>change(event.target.value)});for(const [key,title]of items)input.append(el('option',{value:key,text:title}));input.value=value;return input;}
const icon=(name)=>{const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',({graph:'M5 5h5v5H5ZM15 15h5v5h-5ZM4 17h5v5H4ZM10 8h8v7M7 10v7',fit:'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5',panel:'M3 4h18v16H3Zm12 0v16',paper:'M6 3h9l4 4v14H6ZM14 3v5h5M9 12h7m-7 4h7',check:'m5 12 4 4 10-10'})[name]||'M5 12h14');svg.append(path);return svg;};

export class GraphAssessments{
 constructor(context){
  this.ctx=context;this.drafts={};this.timers=new Map();this.saving=Promise.resolve();this.submitting=false;this.error='';
  let saved=readStoredJson(localStorage,'graph-assessment-workspace',{},value=>value!==null&&typeof value==='object'&&!Array.isArray(value));
  if('form' in saved&&(!saved.form||typeof saved.form!=='object'||Array.isArray(saved.form)))delete saved.form;
  if(saved.form)saved.form={total:10,mode:'balanced',difficulty:'mixed',type:'auto',language:'zh',...saved.form};
  if(saved.form){if(!Number.isInteger(saved.form.total)||saved.form.total<1||saved.form.total>40)saved.form.total=10;for(const [key,allowed]of Object.entries({mode:['balanced','weak'],difficulty:['basic','mixed','advanced'],type:['auto','choice','short'],language:['zh','en']}))if(!allowed.includes(saved.form[key]))saved.form[key]=allowed[0];}
  for(const key of ['brush','collapsed'])if(key in saved&&typeof saved[key]!=='boolean')delete saved[key];
  if(!Number.isFinite(saved.zoom)||saved.zoom<.4||saved.zoom>2)delete saved.zoom;
  if(!['graph','test','report'].includes(saved.screen))delete saved.screen;
  if(!['detail','test','history'].includes(saved.side))delete saved.side;
  if(saved.scope&&(!['book','group','section','nodes'].includes(saved.scope.kind)||saved.scope.kind==='nodes'&&!Array.isArray(saved.scope.ids)))delete saved.scope;
  this.state={bookId:context.selectedBookId?.(),scope:null,viewGroup:null,focusNode:null,side:'test',screen:'graph',testId:null,zoom:1,brush:false,collapsed:false,form:{total:10,mode:'balanced',difficulty:'mixed',type:'auto',language:'zh'},...saved};
 }
 mount(container){this.container=container;container.dataset.feature='knowledge-graph';this.render();}
 openTestPanel(){this.state.screen='graph';this.state.side='test';this.state.collapsed=false;this.remember();}
 openReport(bookId,testId){this.state.bookId=bookId;this.state.testId=testId;this.state.screen='report';this.state.collapsed=false;this.remember();}
 remember(){localStorage.setItem('graph-assessment-workspace',JSON.stringify(this.state));}
 book(){const books=this.ctx.books().filter(book=>book.id!=='demo'&&!book.deletedAt),current=this.ctx.readerBook?.();return current&&books.find(book=>book.id===current.id)||books.find(book=>book.id===this.state.bookId)||books[0];}
 selectedTest(){const tests=this.book()?.assessments||{};return Object.hasOwn(tests,this.state.testId)?tests[this.state.testId]:null;}
 visible(){return this.container?.isConnected&&this.container.dataset.feature==='knowledge-graph'&&!this.container.closest('[hidden],dialog:not([open])');}
 guard(action){return async()=>{this.error='';try{await action();}catch(error){this.error=error.message;this.ctx.onError?.(error);}finally{if(this.visible())this.render();}};}
 refresh(){if(!this.visible())return;const focused=document.activeElement;if(this.container.contains(focused)&&focused.matches('textarea,input')){this.updateProgress();return;}this.render();}
 changeScope(scope){this.state.scope=scope;if(scope.kind==='group')this.state.viewGroup=scope.id;if(scope.kind==='section')this.state.viewGroup=this.catalog.sections.find(section=>section.id===scope.id)?.groupId;this.state.side='test';this.state.screen='graph';this.state.brush=scope.kind==='nodes';this.remember();this.render();}
 setBook(id){this.state.bookId=id;this.state.scope=null;this.state.viewGroup=null;this.state.testId=null;this.state.screen='graph';this.state.side='test';this.remember();this.render();}
 job(kind,id){return this.ctx.tasks().filter(job=>job.bookId===this.book()?.id&&job.kind===kind&&(!id||job.assessmentId===id)).at(-1);}
 async submit(kind,input){this.submitting=true;this.render();try{const job=await this.ctx.submit(kind,this.book(),input);await this.ctx.refreshBook(this.book());return job;}finally{this.submitting=false;}}
 async startGeneration(){
  if(!this.selected.length)throw Error('请先选择出题范围。');if(!this.ctx.available())throw Error('请重启后台并刷新页面，加载测试功能。');
  const id=crypto.randomUUID();this.state.testId=id;this.state.side='test';this.remember();
  await this.submit('assessment',{assessmentId:id,scope:this.state.scope,...this.state.form,total:Number(this.state.form.total),title:this.scopeTitle()+'测试'});
 }
 async begin(test){if(!test.startedAt){test.startedAt=Date.now();test.status='answering';await this.ctx.save(this.book());}this.state.testId=test.id;this.state.screen='test';this.remember();this.render();}
 async saveAnswers(test){
  const draft=this.drafts[test.id];if(!draft||test.submittedAt)return;test.responses={...test.responses,...draft};
  const book=this.book(),operation=this.saving.then(()=>this.ctx.save(book));this.saving=operation.catch(()=>{});await operation;
 }
 async flushDrafts(){
  for(const timer of this.timers.values())clearTimeout(timer);this.timers.clear();await this.saving;
  for(const book of this.ctx.books()){
   let changed=false;for(const [id,draft]of Object.entries(this.drafts)){const test=book.assessments?.[id];if(test&&!test.submittedAt){test.responses={...test.responses,...draft};changed=true;}}
   if(changed)await this.ctx.save(book);
  }
 }
 scheduleSave(test){clearTimeout(this.timers.get(test.id));this.timers.set(test.id,setTimeout(()=>{this.timers.delete(test.id);this.saveAnswers(test).then(()=>this.showSaveState('作答已保存')).catch(error=>{this.error='作答仍在页面中，保存失败：'+error.message;this.showSaveState(this.error);});},600));}
 showSaveState(text){const label=this.container?.querySelector('.assessment-save-state');if(label)label.textContent=text;}
 async handIn(test,confirmed=false){
  await this.saveAnswers(test);const missing=all(test.questions).filter(question=>!String(test.responses[question.id]??'').trim()).length;
  if(missing&&!confirmed){this.confirmSubmit=missing;this.render();return;}
  this.confirmSubmit=null;const previous={submittedAt:test.submittedAt,grades:structuredClone(test.grades),status:test.status};
  test.submittedAt=Date.now();gradeObjective(test);test.status=assessmentReport(test).pending?'grading':'complete';
  try{await this.ctx.save(this.book());}catch(error){Object.assign(test,previous);if(previous.submittedAt===undefined)delete test.submittedAt;throw error;}
  this.state.screen='report';this.remember();this.render();
  if(assessmentReport(test).pending)await this.submit('assessment-grade',{assessmentId:test.id});
 }
 scopeTitle(){const scope=this.state.scope;if(scope?.kind==='book')return '全书';if(scope?.kind==='group')return this.catalog.groups.find(group=>group.id===scope.id)?.title||'范围已变化';if(scope?.kind==='section')return this.catalog.sections.find(section=>section.id===scope.id)?.title||'范围已变化';return '所选知识点';}
 render(){
  if(!this.visible())return;const book=this.book();this.container.replaceChildren();
  if(!book){this.container.append(el('h2',{text:'知识图谱'}),el('p',{class:'empty-message',text:'导入教材后，在这里选择学习范围并生成测试。'}));return;}
  if(this.ctx.isBookLoaded&&!this.ctx.isBookLoaded(book)){
   this.container.append(el('p',{class:'empty-message',text:this.loadError||'正在读取本书知识图谱…'}));
   if(this.loadError){this.container.append(button('重新读取',()=>{this.loadError='';this.render();}));return;}
   if(this.loadingBook!==book){this.loadingBook=book;void this.ctx.loadBook(book).then(()=>{this.loadingBook=null;if(this.visible())this.render();}).catch(error=>{this.loadingBook=null;this.loadError=error.message;if(this.visible())this.render();});}return;
  }
  const revision=this.ctx.revision?.(book.id);
  if(this.catalogBook!==book||revision===undefined||this.catalogRevision!==revision){this.catalog=assessmentCatalog(book);this.masteries=masteryIndex(book,this.catalog);this.catalogBook=book;this.catalogRevision=revision;}
  this.state.bookId=book.id;
  if(!this.state.scope){const section=this.catalog.sections.find(section=>section.nodes.some(id=>this.catalog.nodes.find(node=>node.id===id)?.kind==='knowledge'))||this.catalog.sections[0];this.state.scope=section?{kind:'section',id:section.id}:{kind:'book'};this.state.viewGroup=section?.groupId;}
  if(!this.catalog.groups.some(group=>group.id===this.state.viewGroup))this.state.viewGroup=this.catalog.groups[0]?.id;
  this.selected=selectAssessmentNodes(this.catalog,this.state.scope);
  const root=el('div',{class:'graph-assessment-workspace',id:'graph-assessment-workspace'}),header=el('div',{class:'graph-workspace-header'});
  const picker=select('选择图谱教材',(this.ctx.readerBook?[book]:this.ctx.books().filter(item=>item.id!=='demo'&&!item.deletedAt)).map(item=>[item.id,item.name]),book.id,id=>this.setBook(id));picker.disabled=!!this.ctx.readerBook;header.append(el('h2',{text:'知识图谱'}),picker);
  const history=button('测试记录',()=>{this.state.side='history';this.state.screen='graph';this.state.collapsed=false;this.render();},{class:'graph-history-button'});history.prepend(icon('paper'));header.append(history);
  const toggle=button('',()=>{this.state.collapsed=!this.state.collapsed;this.remember();this.render();},{class:'graph-panel-toggle','aria-label':this.state.collapsed?'展开测试面板':'收起测试面板','aria-expanded':!this.state.collapsed});toggle.append(icon('panel'));header.append(toggle);root.append(header);
  if(this.error)root.append(el('p',{class:'graph-error',role:'alert',text:this.error}));
  const test=this.selectedTest();
  if(['test','report'].includes(this.state.screen)&&test){this.renderPaper(root,test);}
  else{
   this.state.screen='graph';const body=el('div',{class:'graph-workspace-body'+(this.state.collapsed?' graph-panel-collapsed':'')});
   body.append(this.renderCanvas());if(!this.state.collapsed)body.append(this.renderSide());root.append(body);
  }
  this.container.append(root);this.remember();
 }
 renderCanvas(){
  const area=el('section',{class:'graph-area','aria-label':'教材知识图谱'}),toolbar=el('div',{class:'graph-toolbar'}),modes=el('div',{class:'graph-scope-modes',role:'group','aria-label':'测试范围'});
  for(const [kind,title]of [['book','全书'],['group','按章'],['section','按节／课'],['nodes','框选知识点']])modes.append(button(title,()=>{
   if(kind==='book')this.changeScope({kind});else if(kind==='group')this.changeScope({kind,id:this.state.viewGroup});else if(kind==='section')this.changeScope({kind,id:this.catalog.sections.find(section=>section.groupId===this.state.viewGroup)?.id});else this.changeScope({kind,ids:[]});
  },{'aria-pressed':this.state.scope.kind===kind,'data-graph-scope':kind}));toolbar.append(modes);
  if(this.state.scope.kind!=='book'){
   toolbar.append(select('图谱章节',this.catalog.groups.map(group=>[group.id,group.title]),this.state.viewGroup,id=>{if(this.state.scope.kind==='nodes'){this.state.viewGroup=id;this.render();}else this.changeScope({kind:this.state.scope.kind,id:this.state.scope.kind==='group'?id:this.catalog.sections.find(section=>section.groupId===id)?.id});}));
   if(this.state.scope.kind==='section')toolbar.append(select('图谱小节',this.catalog.sections.filter(section=>section.groupId===this.state.viewGroup).map(section=>[section.id,section.title]),this.state.scope.id,id=>this.changeScope({kind:'section',id})));
  }
  area.append(toolbar);
  const tools=el('div',{class:'graph-canvas-caption'},el('span',{text:this.state.scope.kind==='book'?'点击章节可展开查看；当前出题范围仍可选择全书':this.state.brush?'在空白处拖动框选；点击节点上的勾可增减范围':'点击节点查看详情，勾选角标自选出题范围'}));
  tools.append(button('分析关系',this.guard(()=>this.submit('graph',{nodeIds:this.selected.map(node=>node.id)})),{class:'graph-analyze',disabled:!this.ctx.available()||!this.selected.length||this.submitting||this.ctx.tasks().some(job=>job.bookId===this.book().id&&active(job)),title:'根据教材分析先修与联系，不自动出题'}));area.append(tools);
  const viewport=el('div',{class:'graph-viewport',tabindex:0,'aria-label':'可滚动与框选的知识图谱'});area.append(viewport);this.viewport=viewport;
  if(this.state.scope.kind==='book')this.renderBookMap(viewport);else this.renderNodeMap(viewport);
  const legend=el('div',{class:'graph-legend'});for(const [state,label]of [['untested','未测试'],['developing','继续验证'],['weak','待巩固'],['stable','较稳定']])legend.append(el('span',{},el('i',{class:'mastery-dot', 'data-mastery':state}),label));
  legend.append(el('span',{class:'graph-relation-legend',text:'→ 先修关系　┄ 联系'}));
  const zoom=el('div',{class:'graph-zoom'});zoom.append(button('−',()=>this.setZoom(this.state.zoom-.15),{'aria-label':'缩小图谱'}),el('span',{text:Math.round(this.state.zoom*100)+'%'}),button('＋',()=>this.setZoom(this.state.zoom+.15),{'aria-label':'放大图谱'}),button('适应画布',()=>this.setZoom(Math.min(1,(viewport.clientWidth-24)/820))));legend.append(zoom);area.append(legend);
  return area;
 }
 setZoom(value){const scroll=this.viewport?{left:this.viewport.scrollLeft,top:this.viewport.scrollTop}:null;this.state.zoom=Math.max(.4,Math.min(1.6,value));this.render();if(scroll&&this.viewport){this.viewport.scrollLeft=scroll.left;this.viewport.scrollTop=scroll.top;}}
 renderBookMap(viewport){
  const map=el('div',{class:'graph-book-map'});map.append(el('div',{class:'graph-book-root'},icon('graph'),el('strong',{text:this.book().name}),el('small',{text:this.catalog.groups.length+' 章 · '+this.catalog.nodes.length+' 个学习范围'})));
  const groups=el('div',{class:'graph-chapter-cards'});
  for(const group of this.catalog.groups){const nodes=this.catalog.nodes.filter(node=>node.groupId===group.id),weak=nodes.filter(node=>nodeMastery(this.book(),node.id,this.masteries).state==='weak').length;groups.append(button('',()=>this.changeScope({kind:'group',id:group.id}),{class:'graph-chapter-card','aria-label':'查看图谱：'+group.title}));groups.lastChild.append(el('strong',{text:group.title}),el('small',{text:group.sections.length+' 节／课 · '+nodes.length+' 个学习范围'}),el('span',{text:weak?'待巩固 '+weak+' 项':'尚未发现薄弱点，继续测试验证'}));}
  map.append(groups);viewport.append(map);
 }
 renderNodeMap(viewport){
  const selected=new Set(this.selected.map(node=>node.id)),sections=this.catalog.sections.filter(section=>section.groupId===this.state.viewGroup).sort((a,b)=>Number(b.nodes.some(id=>selected.has(id)))-Number(a.nodes.some(id=>selected.has(id)))),allNodes=sections.flatMap(section=>this.catalog.nodes.filter(node=>section.nodes.includes(node.id))),visible=[...allNodes].sort((a,b)=>Number(selected.has(b.id))-Number(selected.has(a.id))).slice(0,120),positions=new Map();
  const world=el('div',{class:'graph-world'}),space=el('div',{class:'graph-world-space'});let y=18;const width=820;
  const frames=[];
  for(const section of sections){
   const nodes=visible.filter(node=>node.sectionId===section.id);if(!nodes.length)continue;
   const edges=(this.book().knowledgeGraph?.edges||[]).filter(edge=>edge.kind==='prerequisite'&&nodes.some(node=>node.id===edge.from)&&nodes.some(node=>node.id===edge.to));
   const levels=new Map(nodes.map(node=>[node.id,0]));for(let pass=0;pass<nodes.length;pass++){let changed=false;for(const edge of edges)if(levels.get(edge.to)<Math.min(2,levels.get(edge.from)+1)){levels.set(edge.to,Math.min(2,levels.get(edge.from)+1));changed=true;}if(!changed)break;}
   const counts=[0,0,0];nodes.forEach((node,index)=>{const col=edges.length?levels.get(node.id):index%3,row=counts[col]++;positions.set(node.id,{x:30+col*258,y:y+54+row*108});});
   const height=70+Math.max(...counts)*108,frame=el('section',{class:'graph-section-frame'+(nodes.every(node=>selected.has(node.id))?' graph-section-selected':''),style:'left:12px;top:'+y+'px;width:792px;height:'+height+'px;'});
   frame.append(button(section.title,()=>this.changeScope({kind:'section',id:section.id}),{class:'graph-section-title','aria-label':'选择小节：'+section.title}));frames.push(frame);y+=height+20;
  }
  world.style.width=width+'px';world.style.height=y+'px';world.style.transform='scale('+this.state.zoom+')';space.style.width=width*this.state.zoom+'px';space.style.height=y*this.state.zoom+'px';world.append(...frames);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.classList.add('graph-connections');svg.setAttribute('width',width);svg.setAttribute('height',y);
  const defs=document.createElementNS(svg.namespaceURI,'defs'),marker=document.createElementNS(svg.namespaceURI,'marker');for(const [key,value]of Object.entries({id:'graph-arrow',viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:6,markerHeight:6,orient:'auto-start-reverse'}))marker.setAttribute(key,value);const arrow=document.createElementNS(svg.namespaceURI,'path');arrow.setAttribute('d','M0 0 10 5 0 10Z');marker.append(arrow);defs.append(marker);svg.append(defs);
  for(const edge of this.book().knowledgeGraph?.edges||[]){const from=positions.get(edge.from),to=positions.get(edge.to);if(!from||!to)continue;const path=document.createElementNS(svg.namespaceURI,'path'),right=to.x>from.x,sx=from.x+(right?220:110),sy=from.y+(right?38:76),tx=to.x+(right?0:110),ty=to.y+(right?38:0),bend=right?Math.max(20,(tx-sx)/2):40;path.setAttribute('d',right?`M${sx} ${sy}C${sx+bend} ${sy},${tx-bend} ${ty},${tx} ${ty}`:`M${sx} ${sy}C${sx} ${sy+bend},${tx} ${ty-bend},${tx} ${ty}`);path.dataset.kind=edge.kind;if(edge.kind==='prerequisite')path.setAttribute('marker-end','url(#graph-arrow)');const title=document.createElementNS(svg.namespaceURI,'title');title.textContent=edge.evidence;path.append(title);svg.append(path);}
  world.append(svg);
  for(const node of visible){const position=positions.get(node.id),mastery=nodeMastery(this.book(),node.id,this.masteries),card=button('',event=>{if(event.target.closest('.graph-node-check')||event.ctrlKey||event.metaKey||event.shiftKey)this.toggleNode(node.id);else{this.state.focusNode=node.id;this.state.side='detail';this.state.collapsed=false;this.render();}},{class:'graph-node'+(selected.has(node.id)?' graph-node-selected':''),'data-node-id':node.id,style:'left:'+position.x+'px;top:'+position.y+'px;','aria-label':'知识点：'+node.title,'aria-pressed':selected.has(node.id)});
   card.addEventListener('keydown',event=>{if(event.key===' '){event.preventDefault();this.toggleNode(node.id);}});card.title='回车查看详情，空格勾选范围';
   card.append(el('strong',{text:node.title}),el('span',{class:'graph-node-status'},el('i',{class:'mastery-dot','data-mastery':mastery.state}),el('span',{text:mastery.label})),el('span',{class:'graph-node-check','aria-hidden':'true',text:selected.has(node.id)?'✓':'＋'}));if(node.kind==='source')card.append(el('small',{class:'graph-source-tag',text:'按原文出题'}));world.append(card);
  }
  if(allNodes.length>visible.length)world.append(el('p',{class:'graph-limit-note',text:'此视图显示前 120 个节点；请按节／课缩小查看范围。出题仍使用完整所选范围。',style:'top:'+(y-10)+'px;'}));
  space.append(world);viewport.append(space);this.bindBrush(viewport,world);
 }
 toggleNode(id){const ids=new Set(this.state.scope.kind==='nodes'?this.state.scope.ids:this.selected.map(node=>node.id));ids.has(id)?ids.delete(id):ids.add(id);this.changeScope({kind:'nodes',ids:[...ids]});}
 bindBrush(viewport,world){
  let drag;viewport.onpointerdown=event=>{if(!this.state.brush||event.button!==0||event.target.closest('button'))return;event.preventDefault();const rect=viewport.getBoundingClientRect(),box=el('div',{class:'graph-selection-box'});world.append(box);drag={x:event.clientX,y:event.clientY,rect,box,add:event.shiftKey};viewport.setPointerCapture(event.pointerId);};
  viewport.onpointermove=event=>{if(!drag)return;const x=Math.min(drag.x,event.clientX),y=Math.min(drag.y,event.clientY);Object.assign(drag.box.style,{left:(x-drag.rect.left+viewport.scrollLeft)/this.state.zoom+'px',top:(y-drag.rect.top+viewport.scrollTop)/this.state.zoom+'px',width:Math.abs(event.clientX-drag.x)/this.state.zoom+'px',height:Math.abs(event.clientY-drag.y)/this.state.zoom+'px'});};
  viewport.onpointerup=event=>{if(!drag)return;const start=drag;drag=null;start.box.remove();const loX=Math.min(start.x,event.clientX),hiX=Math.max(start.x,event.clientX),loY=Math.min(start.y,event.clientY),hiY=Math.max(start.y,event.clientY),ids=new Set(start.add?this.state.scope.ids||[]:[]);for(const node of world.querySelectorAll('[data-node-id]')){const rect=node.getBoundingClientRect();if(rect.right>=loX&&rect.left<=hiX&&rect.bottom>=loY&&rect.top<=hiY)ids.add(node.dataset.nodeId);}this.changeScope({kind:'nodes',ids:[...ids]});};
  viewport.onpointercancel=()=>{drag?.box.remove();drag=null;};
 }
 renderSide(){
  const panel=el('aside',{class:'graph-test-side','aria-label':'图谱详情与测试'}),tabs=el('div',{class:'graph-side-tabs',role:'group','aria-label':'图谱面板'});
  for(const [key,title]of [['detail','知识详情'],['test','测试'],['history','记录']])tabs.append(button(title,()=>{this.state.side=key;this.render();},{'aria-pressed':this.state.side===key}));panel.append(tabs);
  const body=el('div',{class:'graph-side-body'});panel.append(body);
  if(this.state.side==='history'){this.renderHistory(body);return panel;}
  if(this.state.side==='detail'){this.renderDetail(body);return panel;}
  body.append(el('h3',{text:'根据所选范围出题'}),el('p',{class:'graph-muted',text:'在图谱中选范围，在这里组卷'}));
  const test=this.selectedTest();if(test)this.renderTestStatus(body,test);
  const graphJob=this.job('graph');if(graphJob&&active(graphJob))body.append(this.progress(graphJob));else if(graphJob&&['error','cancelled'].includes(graphJob.status))body.append(this.taskRecovery(graphJob));
  const summary=el('div',{class:'graph-scope-summary'},el('strong',{text:this.scopeTitle()}),el('small',{text:'已选 '+this.selected.length+' 个学习范围'+(this.selected.some(node=>node.kind==='source')?' · 含尚未梳理的原文':'' )}));
  const names=el('ul');for(const node of this.selected.slice(0,8))names.append(el('li',{text:node.title}));if(this.selected.length>8)names.append(el('li',{class:'graph-muted',text:'另 '+(this.selected.length-8)+' 项'}));summary.append(names);body.append(summary);
  const field=(title,content)=>el('label',{class:'graph-test-field'},el('span',{text:title}),content);
  body.append(field('出题方式',select('出题方式',[['balanced','均衡检测'],['weak','薄弱巩固']],this.state.form.mode,value=>{this.state.form.mode=value;this.remember();})),field('题量',el('input',{type:'number',min:1,max:40,step:1,value:this.state.form.total,'aria-label':'测试题量',oninput:event=>{this.state.form.total=event.target.value;this.remember();}})),field('难度',select('测试难度',[['basic','基础'],['mixed','混合'],['advanced','进阶']],this.state.form.difficulty,value=>{this.state.form.difficulty=value;this.remember();})),field('题型',select('测试题型',[['auto','自动搭配'],['choice','单项选择'],['short','简答／计算／论证']],this.state.form.type,value=>{this.state.form.type=value;this.remember();})),field('解析语言',select('测试语言',[['zh','中文'],['en','English']],this.state.form.language,value=>{this.state.form.language=value;this.remember();})));
  const blockers=this.ctx.tasks().some(job=>job.bookId===this.book().id&&active(job));
  body.append(button(this.submitting?'正在创建…':'生成这份测试',this.guard(()=>this.startGeneration()),{class:'primary graph-generate',disabled:this.submitting||!this.selected.length||blockers||!this.ctx.available()}));
  body.append(el('p',{class:'graph-muted',text:!this.ctx.available()?'请重启后台并刷新页面以启用测试。':blockers?'本书正在处理任务，完成后即可再次出题。':'生成完成后，再开始作答。全书范围不等于每次覆盖所有知识点。'}));
  body.append(el('p',{class:'graph-result-hint',text:'测试结果会回到图谱，帮助定位薄弱点。未测试或证据不足的节点不会标为掌握。'}));return panel;
 }
 renderDetail(body){
  const node=this.catalog.nodes.find(node=>node.id===this.state.focusNode)||this.selected[0];if(!node){body.append(el('p',{class:'empty-message',text:'点击图谱中的节点查看详情。'}));return;}
  const mastery=nodeMastery(this.book(),node.id,this.masteries);body.append(el('h3',{text:node.title}),el('p',{class:'graph-muted',text:node.groupTitle+' / '+node.sectionTitle}),el('p',{},el('i',{class:'mastery-dot','data-mastery':mastery.state}),' '+mastery.label+' · 最近 '+mastery.count+' 项作答证据'));
  if(node.goal)body.append(el('p',{text:node.goal}));if(node.subtopics.length){const list=el('ul');for(const title of node.subtopics)list.append(el('li',{text:title}));body.append(list);}
  if(node.kind==='source')body.append(el('p',{class:'graph-muted',text:'这里尚未梳理知识点，可以直接依据本节原文出题。'}));
  else body.append(button('打开对应讲解',()=>this.ctx.openLesson(this.book(),node.chapterIndex,node.lessonIndex),{class:'graph-open-lesson'}));
  body.append(button('仅测试这个范围',()=>this.changeScope({kind:'nodes',ids:[node.id]}),{class:'primary'}));
  const edges=(this.book().knowledgeGraph?.edges||[]).filter(edge=>edge.from===node.id||edge.to===node.id);if(edges.length){body.append(el('h4',{text:'知识关系'}));for(const edge of edges){const other=this.catalog.nodes.find(item=>item.id===(edge.from===node.id?edge.to:edge.from));body.append(el('p',{text:(edge.kind==='prerequisite'?(edge.to===node.id?'先修：':'后续：'):'联系：')+(other?.title||'原有范围')}),el('p',{class:'graph-muted',text:edge.evidence}));}}
 }
 renderHistory(body){
  body.append(el('h3',{text:'测试记录'}));const tests=all(this.book().assessments).sort((a,b)=>b.createdAt-a.createdAt);
  if(!tests.length)body.append(el('p',{class:'empty-message',text:'从图谱选择范围，生成第一份测试。'}));
  for(const test of tests){const report=assessmentReport(test),card=el('section',{class:'graph-history-item'},el('strong',{text:test.title}),el('small',{text:new Date(test.createdAt).toLocaleString('zh-CN')+' · '+report.total+' 题'}));if(test.submittedAt)card.append(el('p',{text:report.pending?'已评 '+report.confirmed+' / '+report.total+' 题':'得分 '+report.score+' / '+report.max}),button('查看报告',()=>{this.state.testId=test.id;this.state.screen='report';this.render();}));else if(['ready','answering'].includes(test.status))card.append(button(test.startedAt?'继续作答':'开始测试',this.guard(()=>this.begin(test))));else this.renderTestStatus(card,test);body.append(card);}
 }
 progress(job){const box=el('div',{class:'graph-task-progress','data-task-id':job.id,role:'status'},el('strong',{text:job.detail||'任务已加入队列'})),bar=el('progress',{max:1,'aria-label':'测试任务进度'});if(Number.isFinite(job.progress?.fraction))bar.value=job.progress.fraction;box.append(bar,button('停止',this.guard(()=>this.ctx.cancel(job.id))));return box;}
 updateProgress(){for(const job of this.ctx.tasks()){const box=this.container?.querySelector('[data-task-id="'+job.id+'"]');if(!box)continue;if(!active(job)){this.refreshAfterBlur=true;continue;}box.querySelector('strong').textContent=job.detail||'处理中';const bar=box.querySelector('progress');if(Number.isFinite(job.progress?.fraction))bar.value=job.progress.fraction;}}
 taskRecovery(job){return el('div',{class:'graph-task-recovery'},el('p',{text:job.error||job.detail}),button('继续已保存的任务',this.guard(()=>this.ctx.retry(job.id))));}
 renderTestStatus(body,test){
  const job=this.job('assessment',test.id);if(job&&active(job)){body.append(this.progress(job));return;}
  const count=Object.keys(test.questions).length;
  if(['ready','answering'].includes(test.status)){body.append(el('p',{text:'测试已就绪 · '+count+' 题'+(Object.keys(test.unavailable).length?'；另有 '+Object.keys(test.unavailable).length+' 题因材料不足未纳入':'' )}),button(test.startedAt?'继续作答':'开始测试',this.guard(()=>this.begin(test)),{class:'primary'}));}
  else if(test.submittedAt)body.append(button('查看测试报告',()=>{this.state.screen='report';this.render();}));
  else if(test.status==='unavailable')body.append(el('p',{class:'graph-muted',text:'这次没有形成可核实的试题，请调整范围或补充原文后新建测试。'}));
  else if(job)body.append(this.taskRecovery(job));
 }
 renderPaper(root,test){
  const report=this.state.screen==='report'||Boolean(test.submittedAt),body=el('div',{class:'assessment-workspace'+(this.state.collapsed?' graph-panel-collapsed':'')}),paper=el('main',{class:'assessment-paper'}),side=el('aside',{class:'assessment-answer-card'});
  paper.append(button('‹ 返回知识图谱',()=>{this.state.screen='graph';this.render();},{class:'graph-back'}),el('h3',{text:test.title}),el('p',{class:'graph-muted',text:report?'答案、评分与对应教材依据':'作答自动保存，交卷后统一查看答案与解析'}));
  const summary=assessmentReport(test),questions=all(test.questions).sort((a,b)=>a.number-b.number);
  if(report)paper.append(el('div',{class:'assessment-score'},el('strong',{text:summary.max?summary.score+' / '+summary.max:'待评阅'}),el('span',{text:'已确认得分 · 已评 '+summary.confirmed+' / '+summary.total+' 题'}),el('small',{text:'实际涉及 '+summary.covered.length+' / '+summary.selected+' 个所选范围'+(summary.pending?' · '+summary.pending+' 题待评阅或确认':'' )})));
  for(const [position,question]of questions.entries()){
   const card=el('section',{class:'assessment-question',id:'assessment-question-'+question.id});card.append(el('div',{class:'assessment-question-heading'},el('h4',{text:(position+1)+' · '+(question.type==='choice'?'选择题':'简答题')}),el('span',{text:'10 分'})),rich(exerciseQuestionMarkdown(question),'exercise-rich'));
   if(report)this.renderFeedback(card,test,question);
   else{
    const value=this.drafts[test.id]?.[question.id]??test.responses[question.id]??'';
    const change=value=>{(this.drafts[test.id]||={})[question.id]=value;this.scheduleSave(test);this.updateAnswerCount(test);};
    if(question.type==='choice')for(const [index,option]of question.options.entries()){const input=el('input',{type:'radio',name:'assessment-'+test.id+'-'+question.id,value:index,checked:String(value)===String(index),onchange:()=>change(String(index))});card.append(el('label',{class:'assessment-option'},input,rich(option)));}
    else card.append(el('textarea',{class:'assessment-response','aria-label':'第'+(position+1)+'题作答',placeholder:'写下答案或推理过程…',value,oninput:event=>change(event.target.value),onblur:()=>{if(this.refreshAfterBlur){this.refreshAfterBlur=false;this.refresh();}}}));
   }
   paper.append(card);
  }
  side.append(el('h3',{text:report?'测试报告':'答题卡'}));
  const nav=el('div',{class:'assessment-question-nav'});for(const [index,question]of questions.entries()){const done=String(this.drafts[test.id]?.[question.id]??test.responses[question.id]??'').trim(),grade=test.grades[question.id];nav.append(button(String(index+1),()=>this.container.querySelector('#assessment-question-'+question.id)?.scrollIntoView({block:'start',behavior:'smooth'}),{'data-question-link':question.id,'data-answered':Boolean(done),'data-grade':report?grade?.needsReview||!grade?'pending':grade.score>=6?'pass':'weak':'','aria-label':'跳到第'+(index+1)+'题'}));}side.append(nav);
  if(!report){side.append(el('p',{class:'assessment-answer-count'}),el('p',{class:'assessment-save-state',role:'status',text:'作答自动保存'}));
   if(this.confirmSubmit){side.append(el('p',{class:'graph-error',text:'还有 '+this.confirmSubmit+' 题未作答，确认交卷？'}),button('继续作答',()=>{this.confirmSubmit=null;this.render();}),button('确认交卷',this.guard(()=>this.handIn(test,true)),{class:'primary'}));}
   else side.append(button('交卷并评阅',this.guard(()=>this.handIn(test)),{class:'primary'}));
  }else{
   const job=this.job('assessment-grade',test.id);if(job&&active(job))side.append(this.progress(job));else if(summary.pending){side.append(el('p',{class:'graph-muted',text:'待确认的题目不会按错题计入图谱。'}));if(job&&['error','cancelled'].includes(job.status))side.append(this.taskRecovery(job));else if(questions.some(question=>question.type==='short'&&!test.grades[question.id]))side.append(button('继续评阅',this.guard(()=>this.submit('assessment-grade',{assessmentId:test.id})),{class:'primary'}));}
   side.append(el('h4',{text:'本次涉及的知识'}));for(const node of test.nodes.filter(node=>summary.covered.includes(node.id))){const current=this.catalog.nodes.find(item=>item.id===node.id),mastery=current?nodeMastery(this.book(),node.id,this.masteries):null;side.append(button('',()=>{if(!current){this.error='原教材范围已变化，此报告保留历史结果。';this.render();return;}this.state.focusNode=node.id;this.state.screen='graph';this.state.side='detail';this.state.viewGroup=current.groupId;this.state.scope={kind:'nodes',ids:[node.id]};this.render();},{class:'assessment-topic-link'}));side.lastChild.append(el('i',{class:'mastery-dot','data-mastery':mastery?.state||'untested'}),el('span',{text:node.title}),el('small',{text:mastery?.label||'历史范围'}));}
   const weak=test.nodes.filter(node=>this.catalog.nodes.some(item=>item.id===node.id)&&nodeMastery(this.book(),node.id,this.masteries).state==='weak');if(weak.length)side.append(button('针对薄弱点再测',()=>{this.state.form.mode='weak';this.changeScope({kind:'nodes',ids:weak.map(node=>node.id)});},{class:'primary'}));
  }
  body.append(paper);if(!this.state.collapsed)body.append(side);root.append(body);if(!report)queueMicrotask(()=>this.updateAnswerCount(test));
 }
 updateAnswerCount(test){const label=this.container?.querySelector('.assessment-answer-count');if(label)label.textContent='已作答 '+all(test.questions).filter(question=>String(this.drafts[test.id]?.[question.id]??test.responses[question.id]??'').trim()).length+' / '+Object.keys(test.questions).length+' 题';for(const link of this.container?.querySelectorAll('[data-question-link]')||[])link.dataset.answered=String(Boolean(String(this.drafts[test.id]?.[link.dataset.questionLink]??test.responses[link.dataset.questionLink]??'').trim()));}
 renderFeedback(card,test,question){
  const grade=test.grades[question.id],response=test.responses[question.id],answer=question.type==='choice'&&response!==undefined&&response!==''?question.options[Number(response)]:response;
  card.append(el('div',{class:'assessment-feedback-heading'},el('strong',{text:!grade?'待评阅':grade.needsReview?'待确认':grade.score+' / 10 分'}),el('small',{text:grade?.method==='self'?'自评':grade?.method==='ai'?'按评分要点评阅':'客观判分'})),el('h5',{text:'你的作答'}),rich(answer||'未作答'),el('h5',{text:'参考答案与解析'}),rich(question.answer+'\n\n'+question.explanation));
  if(grade?.feedback)card.append(rich(grade.feedback,'assessment-feedback'));
  const criteria=el('ul',{class:'assessment-rubric'});for(const item of question.rubric)criteria.append(el('li',{},rich(item.text),el('span',{text:(grade&&!grade.needsReview?(grade.criteria[item.id]||0)+' / ':'')+item.points+' 分'})));card.append(criteria);
  const source=el('details',{class:'assessment-source'},el('summary',{text:'本题教材依据'}),el('p',{text:question.source.chapterTitle+' · 原文片段 '+question.source.unit}),rich(question.source.quote));card.append(source);
  if(grade?.needsReview){const input=select('本题自评分数',Array.from({length:11},(_,score)=>[String(score),score+' / 10 分']),'0',()=>{});card.append(el('p',{class:'graph-muted',text:'这题尚不能可靠判分。可结合评分要点确认后自评。'}),el('div',{class:'assessment-self-grade'},input,button('记录自评',this.guard(async()=>{const previous={grade:structuredClone(test.grades[question.id]),status:test.status};selfGrade(test,question.id,Number(input.value));try{await this.ctx.save(this.book());}catch(error){test.grades[question.id]=previous.grade;test.status=previous.status;throw error;}}))));}
 }
}
