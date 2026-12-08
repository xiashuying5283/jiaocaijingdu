import {randomBytes,timingSafeEqual} from 'node:crypto';

export function createLocalSecurity(){
 const token=randomBytes(32).toString('base64url');
 const cookieName=port=>'textbook_session_'+port;
 return {
  check(request){
   if(process.env.TEXTBOOK_WEB_USER==='1'){
    const actual=Buffer.from(String(request.headers['x-textbook-internal']||'')),expected=Buffer.from(process.env.TEXTBOOK_INTERNAL_TOKEN||'');
    if(expected.length<32||actual.length!==expected.length||!timingSafeEqual(actual,expected))return {status:403,error:'此服务仅供网站内部访问。'};
   }
   const port=request.socket.localPort,host=String(request.headers.host||'').toLowerCase();
   const allowed=new Set(['127.0.0.1:'+port,'localhost:'+port,...(port===80?['127.0.0.1','localhost']:[])]);
   if(!allowed.has(host))return {status:403,error:'本地服务地址无效。'};
   const origin=request.headers.origin;
   if(origin&&origin!=='http://'+host)return {status:403,error:'请求来源无效。'};
   if(process.env.TEXTBOOK_WEB_USER!=='1'&&request.url.startsWith('/api/')&&request.url!=='/api/health'){
    const prefix=cookieName(port)+'=',cookie=String(request.headers.cookie||'').split(';').map(value=>value.trim()).find(value=>value.startsWith(prefix));
    const value=Buffer.from(cookie?.slice(prefix.length)||''),expected=Buffer.from(token);
    if(value.length!==expected.length||!timingSafeEqual(value,expected))return {status:401,error:'后台会话已更新，请刷新页面继续。'};
   }
   return null;
  },
  cookie(port){return cookieName(port)+'='+token+'; Path=/; HttpOnly; SameSite=Strict';},
 };
}

export const LOCAL_CONTENT_POLICY="img-src 'self' data: blob:; media-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'";
