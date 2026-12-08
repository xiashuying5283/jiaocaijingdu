import {DatabaseSync} from 'node:sqlite';
import {randomBytes,randomUUID,scrypt,timingSafeEqual,createHash} from 'node:crypto';
import {promisify} from 'node:util';

const derive=promisify(scrypt),digest=value=>createHash('sha256').update(value).digest('hex');
const invalid=message=>Object.assign(Error(message),{status:400});
export class WebAuth{
 constructor(filename,{now=()=>Date.now(),dailyCalls=0}={}){
  this.now=now;this.dailyCalls=dailyCalls;this.hashing=0;this.db=new DatabaseSync(filename);
  this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL,disabled INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL,expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id); CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY,count INTEGER NOT NULL,expires INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS usage(user_id TEXT NOT NULL,day TEXT NOT NULL,calls INTEGER NOT NULL,PRIMARY KEY(user_id,day));');
  this.db.prepare('DELETE FROM sessions WHERE expires<?').run(now());this.db.prepare('DELETE FROM attempts WHERE expires<?').run(now());
 }
 count(){return this.db.prepare('SELECT count(*) AS n FROM users').get().n;}
 list(){return this.db.prepare('SELECT id,username,role,disabled,created FROM users ORDER BY created').all();}
 async hash(password,salt=randomBytes(16).toString('hex')){
  if(typeof password!=='string'||password.length<10||password.length>128)throw invalid('密码需为 10～128 个字符。');
  if(this.hashing>=2)throw Object.assign(Error('登录请求较多，请稍后再试。'),{status:429});
  this.hashing++;try{return 'scrypt:'+salt+':'+(await derive(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024})).toString('hex');}finally{this.hashing--;}
 }
 async verify(password,stored){
  if(typeof password!=='string'||password.length>128)return false;
  const [,salt,expected]=stored.split(':');
  // The same work is performed for an unknown username.
  const actual=(await this.hash(password.length<10?password.padEnd(10,'\0'):password,salt)).split(':')[2];
  return actual.length===expected.length&&timingSafeEqual(Buffer.from(actual),Buffer.from(expected));
 }
 async create({username,password,role='user'}){
  username=String(username||'').trim().toLowerCase();
  if(!/^[a-z0-9_.-]{3,40}$/.test(username))throw invalid('账号需为 3～40 位字母、数字、点、下划线或短横线。');
  if(!['user','admin'].includes(role))throw invalid('账号类型无效。');
  const hash=await this.hash(password),user={id:randomUUID(),username,role,disabled:0,created:this.now()};
  try{this.db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?)').run(user.id,username,hash,role,0,user.created);}catch(error){if(error.code?.includes('CONSTRAINT')||/UNIQUE/.test(error.message))throw invalid('账号已经存在。');throw error;}
  return user;
 }
 limit(key,max=10){
  key=digest(key);const now=this.now(),entry=this.db.prepare('SELECT count,expires FROM attempts WHERE key=?').get(key);
  if(entry&&entry.expires>now&&entry.count>=max)throw Object.assign(Error('尝试次数过多，请 15 分钟后再试。'),{status:429});
  this.db.prepare('INSERT INTO attempts VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET count=excluded.count,expires=excluded.expires').run(key,entry&&entry.expires>now?entry.count+1:1,entry&&entry.expires>now?entry.expires:now+15*60000);
 }
 async login(username,password,ip){
  username=String(username||'').trim().toLowerCase();this.limit('ip:'+ip,20);this.limit('name:'+username,10);
  const user=this.db.prepare('SELECT * FROM users WHERE username=?').get(username);
  const valid=await this.verify(password,user?.password||'scrypt:00000000000000000000000000000000:'+ '0'.repeat(64));
  if(!user||!valid||user.disabled)throw Object.assign(Error('账号或密码不正确。'),{status:401});
  this.db.prepare('DELETE FROM attempts WHERE key=?').run(digest('name:'+username));
  const token=randomBytes(32).toString('base64url');this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token),user.id,this.now()+7*86400000);
  const sessions=this.db.prepare('SELECT token FROM sessions WHERE user_id=? ORDER BY expires DESC LIMIT -1 OFFSET 5').all(user.id);
  for(const row of sessions)this.db.prepare('DELETE FROM sessions WHERE token=?').run(row.token);
  return {token,user:{id:user.id,username:user.username,role:user.role}};
 }
 user(token){
  if(typeof token!=='string'||token.length!==43)return null;
  return this.db.prepare('SELECT u.id,u.username,u.role FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.token=? AND s.expires>? AND u.disabled=0').get(digest(token),this.now())||null;
 }
 logout(token){if(typeof token==='string')this.db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token));}
 async change(id,{disabled,password,currentPassword}={},self=false){
  const user=this.db.prepare('SELECT * FROM users WHERE id=?').get(id);if(!user)throw invalid('账号不存在。');
  if(self&&(!currentPassword||!await this.verify(currentPassword,user.password)))throw invalid('当前密码不正确。');
  if(disabled!==undefined){if(self)throw invalid('不能停用自己的账号。');if(![true,false].includes(disabled))throw invalid('账号状态无效。');this.db.prepare('UPDATE users SET disabled=? WHERE id=?').run(Number(disabled),id);}
  if(password!==undefined)this.db.prepare('UPDATE users SET password=? WHERE id=?').run(await this.hash(password),id);
  this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
 }
 consume(id){const day=new Date(this.now()).toISOString().slice(0,10);this.db.exec('BEGIN IMMEDIATE');try{const calls=this.db.prepare('SELECT calls FROM usage WHERE user_id=? AND day=?').get(id,day)?.calls||0;if(this.dailyCalls>0&&calls>=this.dailyCalls)throw Object.assign(Error('今日 AI 使用次数已达到上限，请明天再试。'),{status:429});this.db.prepare('INSERT INTO usage VALUES (?,?,1) ON CONFLICT(user_id,day) DO UPDATE SET calls=calls+1').run(id,day);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}}
 usage(id){return {calls:this.db.prepare('SELECT calls FROM usage WHERE user_id=? AND day=?').get(id,new Date(this.now()).toISOString().slice(0,10))?.calls||0,limit:this.dailyCalls};}
 close(){this.db.close();}
}
