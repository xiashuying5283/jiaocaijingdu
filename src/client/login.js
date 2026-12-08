const form=document.getElementById('login-form'),message=document.getElementById('login-error');
form.addEventListener('submit',async event=>{
 event.preventDefault();const button=form.querySelector('button');button.disabled=true;message.textContent='';
 try{const r=await fetch('/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:form.username.value.trim(),password:form.password.value})});const data=await r.json();if(!r.ok)throw Error(data.error||'登录失败。');location.replace('/');}
 catch(e){message.textContent=e.message;}finally{button.disabled=false;}
});
