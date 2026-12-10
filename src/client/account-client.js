const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(className)el.className=className;return el;};
async function api(url,data,method='POST'){
 const response=await fetch(url,data===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const value=await response.json();if(!response.ok)throw Error(value.error||'操作失败。');return value;
}
function input(label,type='text',autocomplete='off'){
 const wrapper=node('label',label),field=node('input');field.type=type;field.autocomplete=autocomplete;field.required=true;field.maxLength=type==='password'?128:40;wrapper.append(field);return {wrapper,field};
}
export async function initialize(){
 const response=await fetch('/auth/status');if(response.status===404)return;
 if(!response.ok)throw Error('无法读取登录状态，请刷新。');
 const state=await response.json();if(!state.web)return;if(!state.user){location.replace('/login');throw Error('请先登录。');}
 window.TEXTBOOK_HOSTED=true;window.TEXTBOOK_USER_ID=state.user.id;document.body.dataset.hosted='true';
 const old=localStorage.getItem('hosted-user-id');
 if(old!==state.user.id){
  const preserve=new Set(['workspace-preferences','rail-collapsed','reader-directory-width','reader-side-collapsed','reader-side-tab']);
  for(const key of Object.keys(localStorage))if(!preserve.has(key))localStorage.removeItem(key);
  localStorage.setItem('hosted-user-id',state.user.id);
  await new Promise(resolve=>{const deleting=indexedDB.deleteDatabase('textbook-reader');deleting.onsuccess=deleting.onerror=deleting.onblocked=resolve;});
 }
 const stylesheet=node('link');stylesheet.rel='stylesheet';stylesheet.href='/account.css';document.head.append(stylesheet);
 for(const [value,label]of [['sans','黑体 · 清晰'],['serif','宋体 · 书卷']]){const option=document.querySelector('#reading-font option[value="'+value+'"]');if(option)option.textContent=label;}
 const ai=document.querySelector('[data-settings="ai"] .settings-description');if(ai)ai.textContent='AI 由网站统一提供，无需填写密钥。';
 const storage=document.querySelector('[data-settings="storage"]');if(storage){storage.querySelector('h2').textContent='云端书库';storage.querySelector('.settings-description').textContent='资料与学习记录保存在你的独立云端书库。';for(const item of storage.querySelectorAll('.settings-data-note'))if(item.querySelector('h3')?.textContent==='数据如何保存')item.replaceChildren(node('h3','数据如何保存'),node('p','原文件、讲解和批注保存在服务器，与你的账号关联。生成内容时会把相关原文发送给网站配置的 AI 服务。'));}
 const about=document.querySelector('.settings-about small');if(about)about.textContent='版本 1.6.5 · 网页版';
 const panel=node('section',undefined,'workspace-card account-panel'),title=node('h2','账号与安全');panel.id='settings-account';panel.dataset.settings='account';panel.hidden=true;title.id='account-heading';panel.setAttribute('aria-labelledby',title.id);panel.append(title,node('p',state.user.username+' · '+(state.user.role==='admin'?'管理员':'成员'),'settings-description'));
 const status=node('p','', 'account-status');status.setAttribute('role','status');
 let busy=false;
 const guarded=handler=>async event=>{event?.preventDefault();if(busy)return;busy=true;status.textContent='';const buttons=[...panel.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);try{await handler();}catch(e){status.textContent=e.message;}finally{busy=false;buttons.forEach(b=>b.disabled=false);}};
 panel.append(node('h3','修改密码'));const form=node('form'),current=input('当前密码','password','current-password'),password=input('新密码（至少 10 位）','password','new-password'),submit=node('button','保存新密码','account-primary');password.field.minLength=10;submit.type='submit';form.append(current.wrapper,password.wrapper,submit);form.onsubmit=guarded(async()=>{await api('/auth/password',{currentPassword:current.field.value,password:password.field.value});location.replace('/login');});panel.append(form);
 if(state.usage?.limit>0)panel.append(node('p','今日 AI 使用 '+state.usage.calls+' / '+state.usage.limit+' 次','account-inline-note'));
 if(state.user.role==='admin'){
  panel.append(node('h3','成员账号'),node('p','仅管理员可以创建账号。停用后，该账号将无法登录，资料会保留。','account-inline-note'));
  const list=node('div'),create=node('form'),username=input('新账号'),initial=input('初始密码（至少 10 位）','password','new-password'),add=node('button','创建账号','account-primary');initial.field.minLength=10;add.type='submit';create.append(username.wrapper,initial.wrapper,add);
  let refreshId=0;
  const refresh=async()=>{const request=++refreshId,{users}=await api('/auth/users');if(request!==refreshId)return;list.replaceChildren();for(const user of users){const row=node('div',undefined,'account-row'),label=node('div');label.append(node('strong',user.username),node('small',(user.role==='admin'?'管理员':'成员')+(user.disabled?' · 已停用':'')));row.append(label);
   if(user.id!==state.user.id){const actions=node('div',undefined,'account-row-actions'),toggle=node('button',user.disabled?'启用':'停用'),reset=node('button','重置密码');toggle.type=reset.type='button';toggle.onclick=guarded(async()=>{await api('/auth/users',{id:user.id,disabled:!user.disabled},'PATCH');await refresh();status.textContent='账号状态已更新。';});reset.onclick=()=>{if(row.querySelector('form'))return;const resetForm=node('form'),next=input('为 '+user.username+' 设置新密码','password','new-password'),save=node('button','确认重置','account-primary'),cancel=node('button','取消');next.field.minLength=10;save.type='submit';cancel.type='button';cancel.onclick=()=>resetForm.remove();resetForm.append(next.wrapper,save,cancel);resetForm.onsubmit=guarded(async()=>{await api('/auth/users',{id:user.id,password:next.field.value},'PATCH');resetForm.remove();status.textContent='密码已重置，旧登录已失效。';});row.append(resetForm);next.field.focus();};actions.append(toggle,reset);row.append(actions);}list.append(row);}};
  create.onsubmit=guarded(async()=>{await api('/auth/users',{username:username.field.value,password:initial.field.value});create.reset();await refresh();status.textContent='账号已创建。';});panel.append(list,create);
  let loading=false;
  panel.addEventListener('settings:show',async()=>{if(loading||busy)return;loading=true;list.setAttribute('aria-busy','true');try{await refresh();}catch(e){status.textContent=e.message;}finally{loading=false;list.removeAttribute('aria-busy');}});
 }
 panel.addEventListener('settings:hide',()=>{for(const field of panel.querySelectorAll('input[type="password"]'))field.value='';status.textContent='';});
 const logout=node('button','退出登录','account-logout');logout.type='button';logout.onclick=guarded(async()=>{await api('/auth/logout',{});location.replace('/login');});panel.append(status,logout);document.querySelector('#preferences .settings-content').append(panel);
 const nativeFetch=window.fetch.bind(window);window.fetch=async(...args)=>{const result=await nativeFetch(...args);const raw=args[0] instanceof Request?args[0].url:String(args[0]);if(result.status===401&&!raw.includes('/auth/'))location.replace('/login');return result;};
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void api('/auth/status').then(value=>{if(value.user?.id!==state.user.id)location.reload();}).catch(()=>{});});
}
