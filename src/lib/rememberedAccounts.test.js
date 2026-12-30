import test from 'node:test';
import assert from 'node:assert/strict';
import { readRememberedAccounts, rememberAccount, forgetRememberedAccount, findRememberedAccount } from './rememberedAccounts.js';
function storage(){let v='';return{getItem:()=>v,setItem:(k,x)=>{v=x;}};}
test('nhớ tài khoản không lưu mật khẩu, mới nhất lên đầu và xóa được',()=>{
 const s=storage();
 rememberAccount({email:'A@Example.com',user_metadata:{full_name:'A',avatar_url:'https://x/a.png'}},s);
 rememberAccount({email:'b@example.com',user_metadata:{full_name:'B'}},s);
 assert.deepEqual(readRememberedAccounts(s).map(x=>x.email),['b@example.com','a@example.com']);
 assert.equal(findRememberedAccount('a@example.com',s).name,'A');
 assert.equal(JSON.stringify(readRememberedAccounts(s)).includes('password'),false);
 forgetRememberedAccount('b@example.com',s);
 assert.deepEqual(readRememberedAccounts(s).map(x=>x.email),['a@example.com']);
});
