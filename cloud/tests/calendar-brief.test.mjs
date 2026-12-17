import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {handleCalendarBrief} from '../calendar-brief.mjs';
import {CALENDAR_SCHEMA, WEEKLY_SCHEMA} from '../calendar.mjs';
import worker from '../worker.mjs';
import {testDatabase} from './auth-mail-fixture.mjs';

const origin = 'https://terminal.example';
const path = '/api/calendar/brief';
const access = 'test-only-owner-key-for-private-calendar';
const sign = (key,text) => createHmac('sha256', key).update(text).digest('base64url');
const derived = sign(access, 'xhy/calendar/today/read-only/v1');
const signed = (date, route = path, method = 'GET') => new Request(origin + route, {
  method, headers: {Authorization:'Bearer ' + sign(derived, date), Origin:origin},
});
function setup(t) {
  const env = {...testDatabase(CALENDAR_SCHEMA), OWNER_ACCESS_KEY:access, AUTH_SECRET:'test-auth-secret-'.repeat(3)};
  t.after(() => env.sqlite.close());
  return env;
}

test('login reminder can read only the current Beijing date, expiring precisely at midnight', async t => {
  const env = setup(t);
  const date = '2026-12-19', midnight = Date.parse('2026-12-19T16:00:00Z');
  const plan = {tasks:[{id:'t1',text:'整理日程',done:true}],special:'纪念日'};
  env.sqlite.prepare('INSERT INTO calendar_days VALUES(?,1,?)').run(date, JSON.stringify(plan));
  const ok = await handleCalendarBrief(signed(date),env,midnight-1);
  assert.equal(ok.status,200);
  assert.deepEqual(await ok.json(),{date,...plan});
  assert.equal((await handleCalendarBrief(signed(date),env,midnight)).status,401);
  assert.equal((await handleCalendarBrief(signed('2026-12-20'),env,midnight-1)).status,401);
  assert.deepEqual(await (await handleCalendarBrief(signed('2026-12-20'),env,midnight)).json(),
    {date:'2026-12-20',tasks:[],special:''});
});

test('daily proof cannot be used for writes, other days, owner login, or any other API', async t => {
  const env = setup(t);
  const date = new Date(Date.now()+28800000).toISOString().slice(0,10);
  const response = await worker.fetch(signed(date),env,{});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.equal(response.headers.get('Set-Cookie'),null);
  for (const [request,code] of [
    [new Request(origin + path),401],
    [new Request(origin + path,{headers:{Authorization:'Bearer '+derived}}),401],
    [signed(date,path + '?date=' + date),400],
    [signed(date,path,'PUT'),405],
    [signed(date,'/api/calendar?month=' + date.slice(0,7)),401],
    [signed(date,'/api/overview'),401],
    [signed(date,'/api/calendar','PUT'),401],
  ]) assert.equal((await worker.fetch(request,env,{})).status,code);
  env.OWNER_ACCESS_KEY += '-rotated';
  assert.equal((await worker.fetch(signed(date),env,{})).status,401);
  delete env.OWNER_ACCESS_KEY;
  assert.equal((await worker.fetch(signed(date),env,{})).status,401);
});

test('the desktop sees the weekly occurrence for today only, honoring day exceptions', async t => {
  const env = setup(t), date = '2026-12-19', now = Date.parse(date+'T08:00:00Z');
  env.sqlite.exec(WEEKLY_SCHEMA);
  env.sqlite.prepare('INSERT INTO calendar_weekly VALUES (?,?)')
    .run(date,JSON.stringify([[],[],[],[],[],['散步'],[]]));
  const read = async () => (await handleCalendarBrief(signed(date),env,now)).json();
  const brief = await read();
  assert.ok(brief.weekly);
  assert.deepEqual(brief.tasks,[{id:'weekly_2026-12-19_0',text:'散步',done:false}]);
  env.sqlite.prepare('INSERT INTO calendar_days VALUES(?,1,?)').run(date,JSON.stringify({tasks:[],special:''}));
  assert.deepEqual(await read(),{date,tasks:[],special:''});
});
