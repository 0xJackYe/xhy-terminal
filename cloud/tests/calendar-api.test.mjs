import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.mjs';
import {schemaSQL} from '../schema.mjs';
import {readCalendarDay} from '../calendar.mjs';
import {testDatabase, post} from './auth-mail-fixture.mjs';

const ORIGIN = 'https://terminal.example';
const ENDPOINT = ORIGIN + '/api/calendar';
const TASK = {id: 'task-1', text: '归还图书 📚', done: false};
const PLAN = {date: '2028-02-29', revision: 0, tasks: [TASK], special: '纪念日'};
async function setup(t) {
  const env = {...testDatabase(schemaSQL), OWNER_ACCESS_KEY: 'test-access-key-'.repeat(3), AUTH_SECRET: 'test-auth-secret-'.repeat(3)};
  t.after(() => env.sqlite.close());
  const login = await worker.fetch(post('/auth/login', {accessKey: env.OWNER_ACCESS_KEY}), env, {});
  const Cookie = login.headers.get('Set-Cookie').split(';')[0];
  const get = (query = '?month=2028-02', options = {}) =>
    worker.fetch(new Request(ENDPOINT + query, {headers: {Cookie}, ...options}), env, {});
  const put = (plan, headers = {}, query = '') => worker.fetch(new Request(ENDPOINT + query, {
    method: 'PUT', body: JSON.stringify(plan),
    headers: {Cookie, Origin: ORIGIN, 'X-Terminal-Request': '1', 'Content-Type': 'application/json', ...headers},
  }), env, {});
  return {env, get, put};
}

test('calendar plans require a signed owner session and same-origin writes', async t => {
  const {env, get, put} = await setup(t);
  assert.equal((await get('?month=2028-02', {headers: {'oai-authenticated-user-id': 'terminal-owner'}})).status, 401);
  assert.equal((await put(PLAN, {Cookie: ''})).status, 401);
  assert.equal((await put(PLAN, {Origin: 'https://foreign.example'})).status, 403);
  assert.equal((await put(PLAN, {'X-Terminal-Request': '0'})).status, 403);
  assert.equal((await put(PLAN, {'Content-Type': 'text/plain'})).status, 400);
  assert.equal((await get('', {method: 'POST', headers: {Origin: ORIGIN, Cookie: 'invalid'}})).status, 401);
  assert.equal((await get('', {method: 'HEAD'})).status, 405);
  assert.equal(await readCalendarDay(env, PLAN.date), null);
});

test('existing databases bootstrap on a month read, single-day read or direct save', async t => {
  const {env, get, put} = await setup(t);
  for (const run of [
    async () => assert.deepEqual(await (await get()).json(), {month: '2028-02', days: {}}),
    async () => assert.equal(await readCalendarDay(env, PLAN.date), null),
    async () => assert.equal((await put(PLAN)).status, 200),
  ]) {
    env.sqlite.exec('DROP TABLE calendar_days');
    await run();
  }
  await assert.rejects(readCalendarDay(env, '2028-02-30'));
});

test('plans are scoped to the requested month and preserve completion, ordering and special dates', async t => {
  const {env, get, put} = await setup(t);
  const tasks = [{...TASK, done: true}, {id: 'next_2', text: '订票', done: false}];
  const first = await put({...PLAN, tasks, special: ' 纪念日 '});
  assert.equal(first.headers.get('Cache-Control'), 'no-store');
  const record = {revision: 1, tasks, special: '纪念日'};
  assert.deepEqual(await first.json(), {date: PLAN.date, ...record});
  assert.equal((await put({...PLAN, date: '2028-03-01'})).status, 200);
  const response = await get();
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), {month: '2028-02', days: {[PLAN.date]: record}});
  assert.deepEqual(await readCalendarDay(env, PLAN.date), record);
  assert.equal(await readCalendarDay(env, '2028-02-28'), null);
  for (const date of ['1901-01-01', '2099-12-31']) {
    assert.equal((await put({...PLAN, date})).status, 200);
    assert.deepEqual(Object.keys((await (await get('?month=' + date.slice(0, 7))).json()).days), [date]);
  }
});

test('racing writers, stale day edits and stale creates after clearing all conflict', async t => {
  const {get, put} = await setup(t);
  for (const revision of [0, 1]) {
    const results = await Promise.all([put({...PLAN, revision}), put({...PLAN, revision, special: '其他'})]);
    assert.deepEqual(results.map(item => item.status).sort(), [200, 409]);
    assert.equal((await results.find(item => item.status === 409).json()).code, 'REVISION_CONFLICT');
  }
  assert.equal((await put({...PLAN, revision: 2, tasks: [], special: ''})).status, 200);
  assert.equal((await put(PLAN)).status, 409);
  assert.equal((await put({...PLAN, revision: 1})).status, 409);
  assert.deepEqual((await (await get()).json()).days[PLAN.date], {revision: 3, tasks: [], special: ''});
});

test('month, date, revision, special label and task limits are validated before storage', async t => {
  const {get, put} = await setup(t);
  for (const query of ['', '?month=2028-02&month=2028-03', '?month=2028-02&x=1', '?month=1900-12',
    '?month=2100-01', '?month=2026-13', '?month=2026-2', '?month=2026-00']) {
    assert.equal((await get(query)).status, 400, query);
  }
  for (const patch of [
    {date: '2026-02-29'}, {date: '2100-01-01'}, {date: '2028-2-1'}, {date: '2028-04-31'},
    {revision: true}, {revision: -1}, {revision: 0.5}, {revision: '1'}, {owner: 'other'},
    {special: null}, {special: '节'.repeat(41)}, {special: '\ud800'},
    {tasks: null}, {tasks: [TASK, TASK]}, {tasks: [{...TASK, done: 0}]}, {tasks: [{...TASK, id: 'a b'}]},
    {tasks: [{...TASK, text: '   '}]}, {tasks: [{...TASK, text: '🗓'.repeat(201)}]},
    {tasks: Array.from({length: 51}, (_, i) => ({...TASK, id: String(i)}))},
  ]) assert.equal((await put({...PLAN, ...patch})).status, 400, JSON.stringify(patch));
  assert.equal((await put(PLAN, {}, '?foo=1')).status, 400);
  assert.equal((await put({...PLAN, special: 'x'.repeat(131072)})).status, 413);
  assert.deepEqual((await (await get()).json()).days, {});
  assert.equal((await put({...PLAN, special: '节'.repeat(40),
    tasks: Array.from({length: 50}, (_, i) => ({...TASK, id: String(i), text: '🗓'.repeat(200)}))})).status, 200);
});

test('unavailable and corrupt calendar storage never looks like an empty calendar', async t => {
  const {env, get, put} = await setup(t);
  await put(PLAN);
  env.sqlite.exec("UPDATE calendar_days SET plan='private-invalid-json'");
  const failure = await get();
  assert.equal(failure.status, 503);
  assert.doesNotMatch(await failure.text(), /private-invalid-json/);
  env.DB = null;
  assert.equal((await get()).status, 503);
  assert.equal((await put(PLAN)).status, 503);
});

test('weekly defaults cross years and leap days, but edited or cleared dates stay independent', async t => {
  const {env, get, put} = await setup(t);
  const add = env.sqlite.prepare('INSERT INTO calendar_weekly VALUES (?,?)');
  const week = [['A'],['B','C'],['D'],['E'],['F'],['G'],[]];
  add.run('2027-12-31', JSON.stringify(week));
  const days = async month => (await (await get('?month=' + month)).json()).days;
  const dec = await days('2027-12');
  assert.deepEqual(Object.keys(dec), ['2027-12-31']);
  assert.equal(dec['2027-12-31'].tasks[0].text, 'F');
  const jan = await days('2028-01');
  assert.equal(jan['2028-01-01'].tasks[0].text, 'G');
  assert.equal(jan['2028-01-02'], undefined);
  assert.equal(jan['2028-01-03'].tasks[0].text, 'A');
  assert.equal(await readCalendarDay(env,'2028-01-02'), null);
  const date = '2028-02-29', day = (await days('2028-02'))[date];
  assert.equal(day.revision, 0);
  assert.deepEqual(day.tasks.map(t => t.text), ['B','C']);
  assert.deepEqual(await readCalendarDay(env,date), day);
  assert.equal(env.sqlite.prepare('SELECT COUNT(*) AS n FROM calendar_days').get().n, 0);
  day.tasks[0].done = true;
  assert.equal((await put({date,...day})).status, 200);
  assert.equal((await put({date,...day})).status, 409);
  assert.deepEqual((await readCalendarDay(env,date)).tasks.map(t=>t.done),[true,false]);
  assert.equal((await put({date,revision:1,tasks:[],special:''})).status,200);
  assert.deepEqual((await days('2028-02'))[date].tasks,[]);
  const march = await days('2028-03');
  assert.deepEqual(march['2028-03-07'].tasks.map(t=>t.done),[false,false]);
  add.run('2028-03-08', JSON.stringify(week.map(()=>[])));
  assert.deepEqual((await days('2028-03'))['2028-03-07'], march['2028-03-07']);
  assert.equal((await days('2028-03'))['2028-03-14'],undefined);
});
