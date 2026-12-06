import test from 'node:test';
import assert from 'node:assert/strict';
import {AdminAuth,passwordProblem,type AdminFile} from '../server/adminAuth';

// 管理界面的密码和远程登录（server/adminAuth.ts）。
function setup(initial:AdminFile|null=null){
 let saved:AdminFile|null=initial,now=1_000_000;
 const auth=new AdminAuth(()=>saved,file=>{saved=structuredClone(file);},()=>now);
 return {auth,saved:()=>saved,tick:(ms:number)=>{now+=ms;},reload:()=>new AdminAuth(()=>saved,file=>{saved=structuredClone(file);},()=>now)};
}

test('密码太短、太好猜的不收；能用的才收',()=>{
 for(const bad of ['', '1234567', '11111111', '12345678', 'Password', 'x'.repeat(129), undefined, 12345678])assert.notEqual(passwordProblem(bad),'',String(bad));
 for(const good of ['houdao-2026!', '猴岛行动开服密码', 'correct horse battery'])assert.equal(passwordProblem(good),'',good);
});

test('硬盘上只存盐和算出来的结果，不存原文；重新读回来照样认这个密码',()=>{
 const t=setup();
 assert.equal(t.auth.hasPassword,false);assert.equal(t.auth.remote,false);assert.equal(t.auth.asked,false);
 assert.equal(t.auth.setPassword('houdao-2026!'),'');
 const file=t.saved()!;
 assert.ok(!JSON.stringify(file).includes('houdao-2026!'),'文件里不能有密码原文');
 assert.match(file.salt!,/^[0-9a-f]{32}$/);assert.match(file.hash!,/^[0-9a-f]{64}$/);
 assert.equal(t.auth.check('houdao-2026!'),true);assert.equal(t.auth.check('houdao-2026'),false);assert.equal(t.auth.check(''),false);assert.equal(t.auth.check(undefined),false);
 const again=t.reload();assert.equal(again.hasPassword,true);assert.equal(again.check('houdao-2026!'),true);assert.equal(again.asked,true);
 // 同一个密码设两次，盐不一样，结果也不一样
 const other=setup();other.auth.setPassword('houdao-2026!');assert.notEqual(other.saved()!.hash,file.hash);
});

test('没有密码开不了远程管理；没开远程管理谁也登录不了',()=>{
 const t=setup();
 assert.match(t.auth.setRemote(true),/先设一个管理密码/);assert.equal(t.auth.remote,false);
 t.auth.setPassword('houdao-2026!');
 assert.deepEqual(t.auth.login('1.2.3.4','houdao-2026!'),{ok:false,error:'这台服务器没有打开远程管理',wait:0});
 assert.equal(t.auth.setRemote(true),'');assert.equal(t.auth.remote,true);assert.equal(t.reload().remote,true);
 // 文件被人手改成「开着远程管理但没有密码」：仍然算关着
 const broken=setup({remote:true});assert.equal(broken.auth.remote,false);assert.equal(broken.auth.login('1.2.3.4','x').ok,false);
});

test('登录：对了发会话号，会话 12 小时不用就失效；改密码、关远程管理、退出以后会话作废',()=>{
 const t=setup();t.auth.setPassword('houdao-2026!');t.auth.setRemote(true);
 const first=t.auth.login('1.2.3.4','houdao-2026!');assert.equal(first.ok,true);
 const token=(first as {token:string}).token;assert.match(token,/^[0-9a-f]{64}$/);
 assert.equal(t.auth.valid(token),true);assert.equal(t.auth.valid('0'.repeat(64)),false);assert.equal(t.auth.valid(undefined),false);
 t.tick(11*3600*1000);assert.equal(t.auth.valid(token),true,'用着就一直续');
 t.tick(11*3600*1000);assert.equal(t.auth.valid(token),true);
 t.tick(12*3600*1000+1);assert.equal(t.auth.valid(token),false,'12 小时没用，失效');
 const second=(t.auth.login('1.2.3.4','houdao-2026!') as {token:string}).token;
 t.auth.logout(second);assert.equal(t.auth.valid(second),false);
 const third=(t.auth.login('1.2.3.4','houdao-2026!') as {token:string}).token;
 t.auth.setPassword('another-pass-9');assert.equal(t.auth.valid(third),false,'改了密码，旧会话作废');
 assert.equal(t.auth.login('1.2.3.4','houdao-2026!').ok,false);
 const fourth=(t.auth.login('1.2.3.4','another-pass-9') as {token:string}).token;
 t.auth.setRemote(false);assert.equal(t.auth.valid(fourth),false,'关了远程管理，会话作废');
});

test('输错限次：同一个地址连错 5 次锁 5 分钟，再错翻倍；别的地址不受影响；对了以后清零',()=>{
 const t=setup();t.auth.setPassword('houdao-2026!');t.auth.setRemote(true);
 for(let i=1;i<=4;i++){const r=t.auth.login('6.6.6.6','wrong-'+i);assert.equal(r.ok,false);assert.equal((r as {wait:number}).wait,0);}
 const fifth=t.auth.login('6.6.6.6','wrong-5') as {ok:false;wait:number;error:string};
 assert.equal(fifth.wait,300);assert.match(fifth.error,/太多/);
 assert.equal(t.auth.login('6.6.6.6','houdao-2026!').ok,false,'锁着的时候密码对了也不行');
 assert.equal(t.auth.login('7.7.7.7','houdao-2026!').ok,true,'别的地址照常');
 t.tick(300_001);
 const sixth=t.auth.login('6.6.6.6','wrong-6') as {ok:false;wait:number};assert.equal(sixth.wait,600,'再错，锁的时间翻倍');
 t.tick(600_001);
 assert.equal(t.auth.login('6.6.6.6','houdao-2026!').ok,true);
 const after=t.auth.login('6.6.6.6','wrong-again') as {ok:false;wait:number};assert.equal(after.wait,0,'登录成功以后错的次数清零');
});

test('换着地址来猜：10 分钟内一共错 30 次，所有地址都锁 5 分钟',()=>{
 const t=setup();t.auth.setPassword('houdao-2026!');t.auth.setRemote(true);
 for(let i=0;i<30;i++){t.auth.login('10.0.'+Math.floor(i/200)+'.'+i,'guess-'+i);t.tick(1000);}
 const blocked=t.auth.login('99.99.99.99','houdao-2026!') as {ok:false;wait:number};
 assert.equal(blocked.ok,false);assert.ok(blocked.wait>200&&blocked.wait<=300);
 t.tick(300_001);assert.equal(t.auth.login('99.99.99.99','houdao-2026!').ok,true);
});

test('去掉密码：远程管理跟着关掉，会话作废',()=>{
 const t=setup();t.auth.setPassword('houdao-2026!');t.auth.setRemote(true);
 const token=(t.auth.login('1.2.3.4','houdao-2026!') as {token:string}).token;
 t.auth.clearPassword();
 assert.equal(t.auth.hasPassword,false);assert.equal(t.auth.remote,false);assert.equal(t.auth.valid(token),false);assert.equal(t.auth.asked,true);
});

test('关了「本机免密码」（--no-local-admin）：本机不用打开远程管理也能用密码登录；别的电脑还是不行；没设密码谁都登不了',()=>{
 const t=setup();
 assert.equal(t.auth.login('127.0.0.1','houdao-2026!',true).ok,false,'还没设密码');
 t.auth.setPassword('houdao-2026!');
 assert.equal(t.auth.login('1.2.3.4','houdao-2026!').ok,false,'远程管理没开，别的电脑登不了');
 assert.equal(t.auth.login('127.0.0.1','wrong-password',true).ok,false);
 const token=(t.auth.login('127.0.0.1','houdao-2026!',true) as {token:string}).token;
 assert.ok(token);assert.equal(t.auth.valid(token,true),true);assert.equal(t.auth.valid(token),false,'这个会话拿到别的电脑上不算数');
});
