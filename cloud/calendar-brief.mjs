import {hmacSha256, constantTimeEqual} from './crypto.mjs';
import {readCalendarDay} from './calendar.mjs';

// A login reminder must not need an owner session, see other days or change data.
// The DPAPI file contains only the first derivation. The wire proof changes daily.
export async function handleCalendarBrief(request, env, now = Date.now()) {
  const reply = (body, status) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}});
  if (request.method !== 'GET') return reply({error:'只支持读取。'}, 405);
  if (new URL(request.url).search) return reply({error:'只支持当天。'}, 400);
  const proof = request.headers.get('Authorization') || '';
  const denied = () => reply({error:'提醒授权无效。'}, 401);
  if (typeof env.OWNER_ACCESS_KEY !== 'string' || env.OWNER_ACCESS_KEY.length < 24 ||
      typeof env.AUTH_SECRET !== 'string' || env.AUTH_SECRET.length < 32 ||
      !/^Bearer [A-Za-z0-9_-]{43}$/.test(proof)) return denied();
  const today = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const reminder = await hmacSha256('xhy/calendar/today/read-only/v1', env.OWNER_ACCESS_KEY);
  const expected = await hmacSha256(today, reminder);
  if (!constantTimeEqual(proof, 'Bearer ' + expected)) return denied();
  const day = await readCalendarDay(env, today);
  return reply({date:today, tasks:day?.tasks || [], special:day?.special || '', ...(day?.revision === 0 ? {weekly:true} : {})}, 200);
}
