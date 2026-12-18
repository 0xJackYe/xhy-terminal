import {assertSameOrigin} from './auth.mjs';

export const PLANS_SCHEMA = 'CREATE TABLE IF NOT EXISTS immigration_plans (code TEXT PRIMARY KEY, revision INTEGER NOT NULL, card TEXT NOT NULL)';
const reply = (body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const text = (s,n)=>typeof s==='string' && s.trim() && s.length<=n;
function valid(card) {
  return card && /^[A-Z]{2}$/.test(card.code) && typeof card.code==='string' &&
    ['country','city','route','cost','time','date'].every(k=>text(card[k],80)) &&
    text(card.summary,350) && Array.isArray(card.sections) && card.sections.length<=12 &&
    card.sections.every(s=>text(s?.title,50) && text(s?.text,900)) &&
    Array.isArray(card.links) && card.links.length<=10 &&
    card.links.every(l=>text(l?.label,50) && text(l.url,600) && URL.canParse(l.url) && new URL(l.url).protocol==='https:');
}

// One private document per country. Updates must name the revision they replace.
export async function handlePlans(request,env) {
  const write=request.method==='PUT';
  if (!write && request.method!=='GET') return reply({error:'不支持此操作。'},405);
  let input;
  if (write) {
    if (!assertSameOrigin(request) || request.headers.get('X-Terminal-Request')!=='1') return reply({error:'无效来源。'},403);
    const body=await request.text();
    if (body.length>24000) return reply({error:'内容过长。'},413);
    try {input=JSON.parse(body);} catch {}
    if (!Number.isSafeInteger(input?.revision) || input.revision<0 || !valid(input.card)) return reply({error:'请核对规划卡内容。'},400);
  }
  const db=env.DB.withSession?.('first-primary') ?? env.DB;
  const run=async()=>{
    if (!write) {
      const {results}=await db.prepare('SELECT revision,card FROM immigration_plans ORDER BY code').all();
      return reply({plans:results.map(row=>({revision:row.revision,card:JSON.parse(row.card)}))});
    }
    const {revision,card}=input, data=JSON.stringify(card);
    const result=revision===0
      ? await db.prepare('INSERT OR IGNORE INTO immigration_plans VALUES (?,1,?)').bind(card.code,data).run()
      : await db.prepare('UPDATE immigration_plans SET revision=revision+1, card=? WHERE code=? AND revision=?').bind(data,card.code,revision).run();
    if (!result.meta.changes) return reply({error:'该国家的规划已更新。'},409);
    return reply({revision:revision+1,card});
  };
  try {return await run();}
  catch (error) {
    if (!/no such table: immigration_plans\b/.test(error.message)) throw error;
    await db.prepare(PLANS_SCHEMA).run();
    return run();
  }
}
