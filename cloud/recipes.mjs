import {assertSameOrigin} from './auth.mjs';
import {hmacSha256, constantTimeEqual} from './crypto.mjs';

export const RECIPE_SCHEMA = 'CREATE TABLE IF NOT EXISTS recipe_book (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, items TEXT NOT NULL)';
const reply = (data, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
const bad = () => reply({error:'请检查菜品名称、成分、分类及重复项。'},400);
const validText = (value, limit) => typeof value === 'string' && value.length > 0 && value.trim() === value &&
  !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value) && [...value].length <= limit;

function valid(book) {
  if (!book || !Number.isSafeInteger(book.revision) || book.revision < 0 ||
      book.revision >= Number.MAX_SAFE_INTEGER || !Array.isArray(book.items) || book.items.length > 250 ||
      Object.keys(book).length !== 2) return false;
  const names = new Set(), ids = new Set();
  for (const item of book.items) {
    if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ||
        !['breakfast','main'].includes(item.meal) || typeof item.checked !== 'boolean' ||
        !validText(item.name, 48) || Object.keys(item).length !== (Object.hasOwn(item, 'ingredients') ? 5 : 4) ||
        (Object.hasOwn(item, 'ingredients') && !validText(item.ingredients, 80))) return false;
    const key = item.meal + ':' + item.name.toLowerCase();
    if (ids.has(item.id) || names.has(key)) return false;
    ids.add(item.id);
    names.add(key);
  }
  return true;
}

// The device has a recipe-only DPAPI key. Bind each short-lived proof to the
// exact payload. Replaying a PUT cannot reapply it after the revision advances.
async function deviceAllowed(request, env, body) {
  const proof = request.headers.get('X-Recipe-Proof');
  const time = request.headers.get('X-Recipe-Time');
  if (!/^\d{10}$/.test(time || '') || Math.abs(Date.now()/1000 - Number(time)) > 120 ||
      !/^[A-Za-z0-9_-]{43}$/.test(proof || '') ||
      typeof env.OWNER_ACCESS_KEY !== 'string' || env.OWNER_ACCESS_KEY.length < 24 ||
      typeof env.AUTH_SECRET !== 'string' || env.AUTH_SECRET.length < 32) return false;
  const key = await hmacSha256('xhy/recipes/sync/v1', env.OWNER_ACCESS_KEY);
  const message = [time, request.method, '/api/recipes', body].join('\n');
  return constantTimeEqual(proof, await hmacSha256(message, key));
}

export async function handleRecipes(request, env, device = false) {
  const write = request.method === 'PUT';
  if (!write && request.method !== 'GET') return reply({error:'不支持此操作。'},405);
  if (new URL(request.url).search) return bad();
  if (Number(request.headers.get('Content-Length')) > 131072) return reply({error:'食谱过大。'},413);
  const body = write ? await request.text() : '';
  if (body.length > 131072 || new TextEncoder().encode(body).length > 131072) return reply({error:'食谱过大。'},413);
  if (device && !await deviceAllowed(request, env, body)) return reply({error:'请重新连接食谱。'},401);
  if (write && !device && (!assertSameOrigin(request) || request.headers.get('X-Terminal-Request') !== '1'))
    return reply({error:'请在终端内保存食谱。'},403);
  let book;
  if (write) {
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return bad();
    try { book = JSON.parse(body); } catch { return bad(); }
    if (!valid(book)) return bad();
  }

  const db = env.DB.withSession?.('first-primary') ?? env.DB;
  const run = async () => {
    if (!write) {
      const row = await db.prepare('SELECT revision,items FROM recipe_book WHERE id=1').first();
      const result = row ? {revision:row.revision, items:JSON.parse(row.items)} : {revision:0,items:[]};
      if (!valid(result)) throw new Error('Invalid stored recipe book');
      return reply({...result,storage:'cloud'});
    }
    const {items,revision} = book;
    const data = JSON.stringify(items);
    const result = revision === 0
      ? await db.prepare('INSERT OR IGNORE INTO recipe_book(id,revision,items) VALUES (1,1,?)').bind(data).run()
      : await db.prepare('UPDATE recipe_book SET revision=revision+1,items=? WHERE id=1 AND revision=?').bind(data,revision).run();
    if (!result.meta.changes) return reply({error:'食谱已在其他设备更新，请刷新后重试。'},409);
    return reply({revision:revision+1,items,storage:'cloud'});
  };
  try { return await run(); }
  catch (error) {
    if (!/no such table: recipe_book\b/.test(error.message)) throw error;
    await db.prepare(RECIPE_SCHEMA).run();
    return run();
  }
}
