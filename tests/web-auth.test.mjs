import test from 'node:test';
import assert from 'node:assert/strict';
import {WebAuth} from '../src/server/web-auth.mjs';

test('hosted sessions bind to one user, expire, and never expose password hashes',async t=>{
 let now=1_800_000_000_000;const auth=new WebAuth(':memory:',{now:()=>now});t.after(()=>auth.close());
 const alice=await auth.create({username:'Alice',password:'alice-password-123'}),bob=await auth.create({username:'bob',password:'bob-password-123'});
 const first=await auth.login(' ALICE ','alice-password-123','127.0.0.1'),second=await auth.login('bob','bob-password-123','127.0.0.2');
 assert.equal(auth.user(first.token).id,alice.id);assert.equal(auth.user(second.token).id,bob.id);assert.equal(auth.user('x'.repeat(43)),null);
 assert(!Object.hasOwn(first.user,'password'));assert(auth.list().every(user=>!Object.hasOwn(user,'password')));
 const stored=auth.db.prepare('SELECT token FROM sessions').all();assert(stored.every(row=>row.token!==first.token&&row.token!==second.token));
 now+=7*86400000+1;assert.equal(auth.user(first.token),null);assert.equal(auth.user(second.token),null);
});

test('password changes revoke existing sessions and disabling an account rejects login',async t=>{
 const auth=new WebAuth(':memory:');t.after(()=>auth.close());const user=await auth.create({username:'reader',password:'initial-password-123'});
 const session=await auth.login('reader','initial-password-123','one');
 await assert.rejects(auth.change(user.id,{currentPassword:'wrong-password',password:'replacement-password-123'},true),/当前密码/);
 assert(auth.user(session.token));
 await auth.change(user.id,{currentPassword:'initial-password-123',password:'replacement-password-123'},true);assert.equal(auth.user(session.token),null);
 await assert.rejects(auth.login('reader','initial-password-123','two'),{status:401});
 const renewed=await auth.login('reader','replacement-password-123','three');assert(auth.user(renewed.token));
 await auth.change(user.id,{disabled:true});assert.equal(auth.user(renewed.token),null);await assert.rejects(auth.login('reader','replacement-password-123','four'),{status:401});
});

test('login rate windows are bounded and default usage tracking imposes no daily quota',async t=>{
 let now=100000;const auth=new WebAuth(':memory:',{now:()=>now});t.after(()=>auth.close());
 for(let i=0;i<10;i++)auth.limit('account');assert.throws(()=>auth.limit('account'),{status:429});now+=15*60000+1;assert.doesNotThrow(()=>auth.limit('account'));
 for(let i=0;i<100;i++)auth.consume('user');assert.deepEqual(auth.usage('user'),{calls:100,limit:0});
});
