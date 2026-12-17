import {assertSameOrigin} from './auth.mjs';

export const CALENDAR_SCHEMA = 'CREATE TABLE IF NOT EXISTS calendar_days (day TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0), plan TEXT NOT NULL)';
export const WEEKLY_SCHEMA = 'CREATE TABLE IF NOT EXISTS calendar_weekly (effective TEXT PRIMARY KEY, week TEXT NOT NULL)';
const MAX_BODY = 128 * 1024;
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});
const fail = (code, error, status) => json({code, error}, status);
const shape = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const validMonth = month => typeof month === 'string' && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month) && month >= '1901-01';
function validDate(date) {
  if (typeof date !== 'string' || !validMonth(date.slice(0, 7)) || !/^.{7}-(?:0[1-9]|[12]\d|3[01])$/.test(date)) return false;
  return new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
}

function line(value, limit) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)
      || [...value.trim()].length > limit) throw new Error('Invalid line');
  return value.trim();
}
function normalizePlan(input) {
  if (!Array.isArray(input.tasks) || input.tasks.length > 50) throw new Error('Invalid list');
  const ids = new Set();
  const tasks = input.tasks.map(item => {
    if (!shape(item, ['id', 'text', 'done']) || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id)
        || ids.has(item.id) || typeof item.done !== 'boolean') throw new Error('Invalid task');
    ids.add(item.id);
    const text = line(item.text, 200);
    if (!text) throw new Error('Empty task');
    return {id: item.id, text, done: item.done};
  });
  return {tasks, special: line(input.special, 40)};
}
async function withCalendar(env, run) {
  const db = env.DB.withSession?.('first-primary') ?? env.DB;
  try {
    return await run(db);
  } catch (error) {
    // Older deployments have no calendar table. Bootstrap them once
    // without performing DDL on every subsequent month read.
    if (!/no such table: calendar_(?:days|weekly)\b/i.test(error?.message)) throw error;
    await db.prepare(CALENDAR_SCHEMA).run();
    await db.prepare(WEEKLY_SCHEMA).run();
    return run(db);
  }
}
function parseDay({day, revision, plan}) {
  if (!validDate(day) || !Number.isSafeInteger(revision) || revision <= 0) throw new Error('Invalid calendar record');
  return {revision, ...normalizePlan(JSON.parse(plan))};
}
// Store only the weekly rule and explicit day overrides. A saved day (even an
// empty one) is final for that date. No job or repeated calendar writes needed.
async function weeklyDefaults(db, first, last) {
  const {results} = await db.prepare(`SELECT effective, week FROM calendar_weekly
    WHERE effective BETWEEN ? AND ? OR effective=(SELECT MAX(effective) FROM calendar_weekly WHERE effective<?)
    ORDER BY effective`).bind(first, last, first).all();
  const days = {};
  if (!results.length) return days;
  const rules = results.map(({effective, week}) => {
    const schedule = JSON.parse(week);
    if (!validDate(effective) || !Array.isArray(schedule) || schedule.length !== 7 ||
        schedule.some(items => !Array.isArray(items))) throw new Error('Invalid weekly plan');
    return {effective, schedule};
  });
  let rule = 0;
  const cursor = new Date(first + 'T00:00:00Z');
  for (let date = first; date <= last; date = cursor.toISOString().slice(0,10)) {
    const weekday = (cursor.getUTCDay() + 6) % 7;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    while (rule + 1 < rules.length && rules[rule + 1].effective <= date) rule++;
    if (date < rules[rule].effective) continue;
    const tasks = rules[rule].schedule[weekday].map((text, i) => ({id:'weekly_' + date + '_' + i, text, done:false}));
    if (tasks.length) days[date] = {revision:0, ...normalizePlan({tasks, special:''})};
  }
  return days;
}

export async function readCalendarDay(env, date) {
  if (!validDate(date)) throw new Error('Invalid date');
  return withCalendar(env, async db => {
    const row = await db.prepare('SELECT day, revision, plan FROM calendar_days WHERE day=?').bind(date).first();
    return row ? parseDay(row) : (await weeklyDefaults(db, date, date))[date] || null;
  });
}
async function readMonth(db, month) {
  const {results} = await db.prepare('SELECT day, revision, plan FROM calendar_days WHERE day BETWEEN ? AND ? ORDER BY day')
    .bind(month + '-01', month + '-31').all();
  const days = await weeklyDefaults(db, month + '-01', month + '-31');
  for (const row of results) days[row.day] = parseDay(row);
  return json({month, days});
}

// Retain the revision on an emptied day. An older client must never recreate
// tasks that were deleted by a different browser.
async function saveDay(db, {date, revision, plan}) {
  const raw = JSON.stringify(plan);
  const statement = revision === 0
    ? db.prepare('INSERT OR IGNORE INTO calendar_days(day, revision, plan) VALUES(?, 1, ?)').bind(date, raw)
    : db.prepare('UPDATE calendar_days SET revision=revision+1, plan=? WHERE day=? AND revision=?').bind(raw, date, revision);
  const result = await statement.run();
  if (result.meta?.changes === 0) return fail('REVISION_CONFLICT', '这一天的计划已在其他页面更新，请刷新后重试。', 409);
  if (result.meta?.changes !== 1) throw new Error('Calendar write failed');
  return json({date, revision: revision + 1, ...plan});
}

export async function handleCalendar(request, env) {
  const url = new URL(request.url);
  let month, changes;
  if (request.method === 'GET') {
    month = url.searchParams.get('month');
    if ([...url.searchParams].length !== 1 || !validMonth(month)) return fail('INVALID_INPUT', '请选择有效月份。', 400);
  } else if (request.method === 'PUT') {
    if (!assertSameOrigin(request) || request.headers.get('X-Terminal-Request') !== '1') {
      return fail('FORBIDDEN', '请在个人终端内保存计划。', 403);
    }
    try {
      if (url.search || request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new Error();
      const body = await request.arrayBuffer();
      if (body.byteLength > MAX_BODY) return fail('BODY_TOO_LARGE', '计划内容过长。', 413);
      const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body));
      if (!shape(data, ['date', 'revision', 'tasks', 'special']) || !validDate(data.date)
          || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Number.isSafeInteger(data.revision + 1)) throw new Error();
      changes = {date: data.date, revision: data.revision, plan: normalizePlan(data)};
    } catch {
      return fail('INVALID_INPUT', '请检查日期、计划内容和特殊日名称。', 400);
    }
  } else {
    return fail('METHOD_NOT_ALLOWED', '日历仅支持读取和保存。', 405);
  }

  try {
    return await withCalendar(env, db => changes ? saveDay(db, changes) : readMonth(db, month));
  } catch {
    return fail('STORE_UNAVAILABLE', '日历暂时不可用，请稍后重试。', 503);
  }
}
