import {marked} from '/marked.js';
import purifier from '/purify.js';
import renderMath from '/math.js';
import {MATH_DELIMITERS,protectMathSource,restoreMathSource,formatExerciseMarkdown,exerciseQuestionMarkdown,validateExerciseQuestions} from '/shared/math-content.js';
import {buildExercisePrompt,buildExerciseReviewPrompt,validateExerciseReview,exerciseReviewKey,RULESET_VERSION} from '/shared/rules/textbook-rules.js';

const reviewJobs=new Map(),answerDrafts=new WeakMap();
export function exerciseReviewsPending(book){return [...reviewJobs.values()].some(job=>!book||job.book===book);}

function content(element,text) {
  element.classList.add('exercise-rich');
  const math=protectMathSource(formatExerciseMarkdown(text));
  element.innerHTML=purifier.sanitize(marked.parse(math.source,{breaks:true}));
  restoreMathSource(element,math);
  renderMath(element,{delimiters:MATH_DELIMITERS,throwOnError:false});
  for(const table of element.querySelectorAll('table')){const scroll=document.createElement('div');scroll.className='exercise-table-scroll';scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label','题目表格，可横向滚动');table.before(scroll);scroll.append(table);}
}

export function renderExercises({container,book,chapter,lesson,run,ask,save,busy,recordStudy,onUpdate=()=>{},reviewInBackground,pendingReview=()=>null}) {
  container.replaceChildren();
  if(!lesson) {container.textContent='从左侧选择知识点后即可生成练习。';return;}
  const title=document.createElement('h2');
  title.textContent='知识点练习';
  const description=document.createElement('p');
  description.textContent='根据教材原文出题，作答后查看参考答案与解析。';
  const form=document.createElement('form');
  form.className='exercise-settings';
  form.innerHTML='<label>出题语言<select name="language"><option value="zh">中文</option><option value="en">English</option></select></label><label>总题数<select name="total"><option>1</option><option>2</option><option selected>3</option><option>4</option><option>5</option></select></label><label>选择题数量<select name="choices"></select></label><span class="short-count"></span><button class="primary" type="submit">生成练习</button>';
  const language=form.elements.language;
  language.value=book.exerciseLanguage||'zh';
  const total=form.elements.total;
  const choices=form.elements.choices;
  function updateCounts() {
    const previous=choices.value?Number(choices.value):Math.min(2,Number(total.value));
    choices.replaceChildren(...Array.from({length:Number(total.value)+1},(_,i)=>new Option(i,i)));
    choices.value=Math.min(previous,Number(total.value));
    form.querySelector('.short-count').textContent='简答题 '+(Number(total.value)-Number(choices.value))+' 题';
  }
  total.onchange=updateCounts;
  choices.onchange=()=>{form.querySelector('.short-count').textContent='简答题 '+(Number(total.value)-Number(choices.value))+' 题'};
  updateCounts();
  container.append(title,description,form);
  const list=document.createElement('div');
  container.append(list);
  function showQuestions() {
    list.replaceChildren();
    const set=lesson.exercises?.[language.value];
    if(!set) return;
    const heading=document.createElement('p');
    heading.textContent=set.questions.length+' 道练习 · '+(language.value==='en'?'English':'中文');
    list.append(heading);
    for(const [index,question] of set.questions.entries()) {
      const card=document.createElement('section');
      card.className='exercise-card';
      const label=document.createElement('h3');
      label.textContent=(index+1)+' · '+(question.type==='choice'?'选择题':'简答题');
      const prompt=document.createElement('div');
      content(prompt,exerciseQuestionMarkdown(question));
      card.append(label,prompt);
      const answerForm=document.createElement('form');
      if(question.type==='choice') {
        for(const [position,option] of question.options.entries()) {
          const row=document.createElement('label');
          row.className='exercise-option';
          const radio=document.createElement('input');
          radio.type='radio';radio.name='answer';radio.value=position;radio.required=true;
          radio.checked=(answerDrafts.get(question)??question.response)===String(position);
          radio.onchange=()=>answerDrafts.set(question,radio.value);
          const text=document.createElement('span');
          content(text,option);
          row.append(radio,text);answerForm.append(row);
        }
      } else {
        const input=document.createElement('textarea');
        input.name='answer';input.required=true;input.placeholder='写下你的思路…';input.value=answerDrafts.get(question)??question.response??'';
        input.oninput=()=>answerDrafts.set(question,input.value);
        input.setAttribute('aria-label','第'+(index+1)+'题答案');
        answerForm.append(input);
      }
      const submit=document.createElement('button');
      const background=pendingReview(index,language.value,exerciseReviewKey(question)),reviewing=reviewJobs.has(question)||['queued','running'].includes(background?.status),review=question.review?.response===question.response?question.review:null;
      submit.textContent=reviewing?'AI 评阅中…':question.type==='short'&&!review?'提交评阅':question.response!==undefined?'更新作答':'提交作答';
      submit.disabled=busy||reviewing;
      const feedback=document.createElement('div');
      function showFeedback() {
        feedback.replaceChildren();
        if(question.response===undefined)return;
        const result=document.createElement('p');
        result.textContent=question.type==='choice'?(Number(question.response)===question.answer?'回答正确':'再想一想，参考下面解析。')
          :reviewing?'AI 正在评阅你的作答…':review?review.needsReview?'本题评分待确认':('得分 '+review.score+' / 10'):'作答已保存，提交后由 AI 评阅。';
        feedback.append(result);
        if(question.type==='short'&&review){const comments=document.createElement('div');comments.className='exercise-review';content(comments,review.feedback);feedback.append(comments);}
        if(question.reviewError||background?.status==='error'){const error=document.createElement('p');error.className='exercise-review-error';error.setAttribute('role','status');error.textContent=question.reviewError||('评阅未完成：'+background.error);feedback.append(error);}
        const solution=document.createElement('details');
        const summary=document.createElement('summary');
        summary.textContent='查看参考答案与解析';
        const body=document.createElement('div');
        const answer=question.type==='choice'?question.options[question.answer]:question.answer;
        content(body,answer+'\n\n'+question.explanation);
        solution.append(summary,body);feedback.append(solution);
      }
      showFeedback();
      answerForm.append(submit);
      for(const input of answerForm.querySelectorAll('input,textarea'))input.disabled=busy||reviewing;
      answerForm.onsubmit=event=>{
        event.preventDefault();
        const response=new FormData(answerForm).get('answer');
        if(response===null||!String(response).trim())return;
        if(question.type==='short'){
          if(reviewJobs.has(question))return;
          const selectedLanguage=language.value,submitted=String(response),job={book,response:submitted};
          const firstAnswer=question.response===undefined;
          question.response=submitted;question.answeredAt=Date.now();delete question.reviewError;
          if(question.review?.response!==submitted)delete question.review;
          const current=()=>!book.deletedAt&&lesson.exercises?.[selectedLanguage]===set&&set.questions.includes(question)&&question.response===submitted;
          reviewJobs.set(question,job);onUpdate();
          void(async()=>{
            let saved=false;
            try{
              await save(book);saved=true;
              if(firstAnswer)recordStudy('answers',1);
              if(!current())return;
              if(!question.review){
                if(reviewInBackground)await reviewInBackground({questionIndex:index,language:selectedLanguage,exerciseSignature:exerciseReviewKey(question)});
                else{
                  const result=await ask(buildExerciseReviewPrompt({book,chapter,lesson,question,response:submitted,language:selectedLanguage}),true,{reasoning:false,contract:'assessment-grades',maxTokens:1400});
                  if(!current())return;
                  question.review={...validateExerciseReview(result),response:submitted,at:Date.now()};
                }
              }
              if(!current())return;
              await save(book);
            }catch(error){
              if(current()){
                question.reviewError=question.review?'评阅已完成，但保存失败，请再次提交以保存结果。':!saved?'作答保存失败，尚未开始评阅，请再次提交。':'评阅未完成：'+error.message;
                if(saved&&!question.review)await save(book).catch(()=>{});
              }
            }finally{if(reviewJobs.get(question)===job)reviewJobs.delete(question);onUpdate();}
          })();
          return;
        }
        run(async()=>{
          const firstAnswer = question.response === undefined;
          question.response=String(response);question.answeredAt=Date.now();
          await save(book);
          if(firstAnswer) recordStudy('answers', 1);
        });
      };
      card.append(answerForm,feedback);list.append(card);
    }
  }
  language.onchange=()=>{book.exerciseLanguage=language.value;showQuestions()};
  for(const control of form.elements)control.disabled=busy;
  form.onsubmit=event=>{
    event.preventDefault();
    const selected=language.value,count=Number(total.value),choiceCount=Number(choices.value);
    const existing=lesson.exercises?.[selected];
    if(existing&&!confirm('重新生成会替换当前语言的练习和作答，继续吗？'))return;
    run(async()=>{
      const result=await ask(buildExercisePrompt({book,chapter,lesson,language:selected,total:count,choiceCount}),true,{contract:'exercise-questions',reasoning:false,maxTokens:8000});
      const questions=validateExerciseQuestions(result,{total:count,choiceCount});
      lesson.exercises||={};
      lesson.exercises[selected]={questions,rulesVersion:RULESET_VERSION,createdAt:Date.now()};
      book.exerciseLanguage=selected;
      await save(book);
    });
  };
  showQuestions();
  if(lesson.exercises?.[language.value]?.questions.some((question,index)=>reviewJobs.has(question)||['queued','running'].includes(pendingReview(index,language.value,exerciseReviewKey(question))?.status)))for(const control of form.elements)control.disabled=true;
}
