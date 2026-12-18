import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.mjs';
import {schemaSQL} from '../schema.mjs';
import {testDatabase,post} from './auth-mail-fixture.mjs';

test('private plans support multiple countries without stale overwrites or unsafe links', async t=>{
  const env={...testDatabase(schemaSQL),OWNER_ACCESS_KEY:'test-owner-'.repeat(4),AUTH_SECRET:'test-secret-'.repeat(4)};
  t.after(()=>env.sqlite.close());
  const login=await worker.fetch(post('/auth/login',{accessKey:env.OWNER_ACCESS_KEY}),env,{});
  const Cookie=login.headers.get('Set-Cookie').split(';')[0];
  const Origin='https://terminal.example';
  const call=(body,headers={Cookie,Origin,'X-Terminal-Request':'1'})=>worker.fetch(new Request(Origin+'/api/immigration',{
    method:body?'PUT':'GET',headers,body:body?JSON.stringify(body):undefined
  }),env,{});
  const card={code:'AA',country:'示例',city:'城市',route:'申请',time:'待查',date:'2026-01-01',summary:'摘要',cost:'预算',sections:[{title:'材料',text:'待查'}],links:[]};
  env.sqlite.exec('DROP TABLE immigration_plans');
  const input={revision:0,card};
  assert.equal((await call(null,{})).status,401);
  assert.equal((await call(input,{})).status,401);
  assert.equal((await call(input,{Cookie})).status,403);
  assert.deepEqual(await (await call()).json(),{plans:[]});
  assert.equal((await call({...input,card:{...card,links:[{label:'Bad',url:'javascript:alert(1)'}]}})).status,400);
  assert.equal((await call(input)).status,200);
  assert.equal((await call(input)).status,409);
  assert.equal((await call({...input,card:{...card,code:'BB'}})).status,200);
  assert.equal((await call({revision:1,card})).status,200);
  assert.deepEqual((await (await call()).json()).plans.map(p=>[p.card.code,p.revision]),[['AA',2],['BB',1]]);
});
