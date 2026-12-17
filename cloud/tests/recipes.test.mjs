import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import worker from '../worker.mjs';
import {schemaSQL} from '../schema.mjs';
import {testDatabase, post} from './auth-mail-fixture.mjs';

const origin = 'https://terminal.example';
const item = {id:'r-1', meal:'main', name:'示例主菜', checked:false};
const book = {revision:0,items:[item]};
async function setup(t) {
  const env = {...testDatabase(schemaSQL), OWNER_ACCESS_KEY:'test-owner-key-'.repeat(3), AUTH_SECRET:'test-auth-secret-'.repeat(3)};
  t.after(() => env.sqlite.close());
  const login = await worker.fetch(post('/auth/login', {accessKey:env.OWNER_ACCESS_KEY}), env, {});
  const Cookie = login.headers.get('Set-Cookie').split(';')[0];
  const call = (body, headers = {Cookie}, route = '/api/recipes') =>
    worker.fetch(new Request(origin + route, {method:body ? 'PUT':'GET', body:body && JSON.stringify(body),
      headers:{'Content-Type':'application/json', ...headers}}),env,{});
  const put = value => call(value, {Cookie,Origin:origin,'X-Terminal-Request':'1'});
  return {env,call,put};
}
test('private recipe list bootstraps once and checks revisions, persisted selections and deletes',async t=>{
  const {env,call,put}=await setup(t);
  env.sqlite.exec('DROP TABLE recipe_book');
  assert.equal((await call(undefined,{})).status,401);
  assert.equal((await call(book,{})).status,401);
  assert.equal((await call(book)).status,403);
  assert.deepEqual(await (await call()).json(),{revision:0,items:[],storage:'cloud'});
  assert.equal((await put(book)).status,200);
  assert.equal((await put(book)).status,409);
  const edit={revision:1,items:[{...item,checked:true}]};
  assert.equal((await put(edit)).status,200);
  assert.equal((await put(edit)).status,409);
  assert.deepEqual(await (await call()).json(),{...edit,revision:2,storage:'cloud'});
  assert.equal((await put({revision:2,items:[]})).status,200);
  assert.deepEqual(await (await call()).json(),{revision:3,items:[],storage:'cloud'});
});
test('duplicate IDs, repeated names in one meal and malformed items cannot change the book',async t=>{
  const {call,put}=await setup(t);
  for(const broken of [{checked:1},{id:'bad id'},{meal:'other'},{name:''},{name:'a'.repeat(49)},{x:true}])
    assert.equal((await put({...book,items:[{...item,...broken}]})).status,400);
  for(const extra of [{...item,name:'其他'},{...item,id:'r-2'}])
    assert.equal((await put({...book,items:[item,extra]})).status,400);
  assert.equal((await call()).status,200);
  assert.equal((await put({...book,items:[item,{...item,id:'r-2',meal:'breakfast'}]})).status,200);
});
test('ingredient notes persist through selection and can be cleared without changing other dishes',async t=>{
  const {call,put}=await setup(t);
  const dish={...item,ingredients:'示例主料、配料甲或配料乙'};
  const other={...item,id:'r-2',name:'第二道菜'};
  for (const ingredients of [null,[],4,'',' ','a\nb','字'.repeat(81)])
    assert.equal((await put({...book,items:[{...item,ingredients}]})).status,400);
  assert.equal((await put({...book,items:[{...dish,extra:true}]})).status,400);
  const versions=[dish,{...dish,checked:true},item];
  for(const [revision,entry] of versions.entries()){
    const items=[entry,other];
    assert.equal((await put({revision,items})).status,200);
    assert.deepEqual((await (await call()).json()).items,items);
  }
});
test('device proof allows only exact recipes requests and expires, with no general session',async t=>{
  const {env,call}=await setup(t);
  const sign=(secret,str)=>createHmac('sha256',secret).update(str).digest('base64url');
  const key=sign(env.OWNER_ACCESS_KEY,'xhy/recipes/sync/v1');
  const proof=(body,time=Math.floor(Date.now()/1000))=>({
    'X-Recipe-Time':String(time),
    'X-Recipe-Proof':sign(key,[time,body?'PUT':'GET','/api/recipes',body?JSON.stringify(body):''].join('\n'))
  });
  assert.equal((await call(book,proof())).status,401);
  assert.equal((await call(book,proof(book,1))).status,401);
  assert.equal((await call(book,proof({...book,items:[]}))).status,401);
  assert.equal((await call(undefined,proof(),'/api/calendar')).status,401);
  assert.equal((await call(book,proof(book))).status,200);
  assert.equal((await call(book,proof(book))).status,409);
  assert.deepEqual((await (await call(undefined,proof())).json()).items,book.items);
});
