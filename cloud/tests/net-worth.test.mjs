import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {buildNetWorth,handleNetWorth,normalizeHoldings} from '../net-worth.mjs';

const AT=Date.parse('2026-11-04T14:00:00Z');
const URL='https://example.test/api/wallet/total-portfolio';
const holdings={stocks:[{symbol:'XYZ',shares:'1.25'}],cash:{USD:'50.11',HKD:'78.50'}};
const crypto={total_usd:'1000.01',excluded_usd:'0.49',complete:true,stale:false,updated_at:new Date(AT).toISOString()};
const quotes={
  stocks:{XYZ:{price_usd:'200.10',status:'fresh',as_of:new Date(AT).toISOString(),source:'Stock fixture'}},
  fx:{usd_cny:'6.67',usd_hkd:'7.85',status:'fresh',as_of:'2026-11-04',source:'FX fixture'},
};
const setup=t=>{
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE finance_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_ms INTEGER NOT NULL)');
  t.after(()=>sqlite.close());
  const env={DB:{prepare(sql){
    const stmt=sqlite.prepare(sql);
    return {bind(...args){
      return {
        async first(){return stmt.get(...args)??null;},
        async run(){return {meta:{changes:stmt.run(...args).changes}};},
      };
    }};
  }}};
  const opts={now:()=>AT,getCrypto:async()=>crypto,getQuotes:async()=>quotes};
  const call=request=>handleNetWorth(request,env,{},opts);
  return {call,sqlite};
};
function put(data,extra={}){
  return new Request(URL,{method:'PUT',headers:{'Content-Type':'application/json',Origin:'https://example.test','X-Terminal-Request':'1',...extra},
    body:JSON.stringify(data)});
}

test('holding input accepts fractional shares and canonical tickers, rejects invalid or duplicate entries',()=>{
  assert.deepEqual(normalizeHoldings({...holdings,stocks:[{symbol:' xyz ',shares:'001.25000000'},{symbol:'ABC',shares:'0'}]}),
    {stocks:[{symbol:'XYZ',shares:'1.25'}],cash:{USD:'50.11',HKD:'78.5'}});
  for(const raw of [
    {...holdings,stocks:[{symbol:'XYZ',shares:'1'},{symbol:'xyz',shares:'2'}]},
    {...holdings,stocks:[{symbol:'../secret',shares:'2'}]},
    {...holdings,stocks:[{symbol:'XYZ',shares:'-1'}]},
    {...holdings,stocks:[{symbol:'XYZ',shares:'1e3'}]},
    {...holdings,stocks:[{symbol:'XYZ',shares:1}]},
    {...holdings,cash:{USD:'10.123',HKD:'0'}},
    {...holdings,cash:{USD:'2',HKD:'-1'}},
    {...holdings,cash:{USD:'2',HKD:'1',token:'fixture'}},
  ])assert.equal(normalizeHoldings(raw),null);
});

test('USD and CNY use one conversion basis and retain fractional stock and HKD value',()=>{
  const result=buildNetWorth({holdings,revision:4},crypto,quotes,AT);
  assert.deepEqual(result.totals,{usd:'1310.735',cny:'8742.60245',complete:true});
  assert.deepEqual(result.positions.map(row=>[row.id,row.usd]),[
    ['crypto','1000.5'],['stock:XYZ','250.125'],['cash:USD','50.11'],['cash:HKD','10'],
  ]);
  assert.equal(result.positions.find(row=>row.symbol==='XYZ').as_of,new Date(AT).toISOString());
});
test('missing quotes and partial crypto coverage are reported without turning assets into zero',()=>{
  const result=buildNetWorth({holdings,revision:9},{total_usd:'100',complete:false,conversion_quotes:{usd_cny:'7.1'}},{},AT);
  assert.deepEqual(result.totals,{usd:'150.11',cny:'1065.781',complete:false});
  assert.equal(result.positions[0].status,'stale');
  assert.equal(result.positions[1].usd,null);
  assert.equal(result.positions[3].usd,null);
  assert.equal(result.fx.status,'stale');
  const empty=buildNetWorth({holdings:{stocks:[],cash:{USD:'0',HKD:'0'}},revision:0},null,{},AT);
  assert.deepEqual(empty.totals,{usd:null,cny:null,complete:false});
});
test('saving a stock sale and cash edits updates the returned portfolio immediately and persists the revision',async t=>{
  const {call}=setup(t);
  const empty=await (await call(new Request(URL))).json();
  assert.equal(empty.revision,0);
  assert.deepEqual(empty.holdings.stocks,[]);
  const created=await call(put({revision:0,holdings}));
  assert.equal(created.status,200);
  assert.equal(created.headers.get('Cache-Control'),'no-store');
  const old=await created.json();
  assert.equal(old.totals.usd,'1310.735');
  const saved=await (await call(put({revision:old.revision,holdings:{
    stocks:[{symbol:'XYZ',shares:'0.25'}],cash:{USD:'50.11',HKD:'78.50'},
  }}))).json();
  assert.equal(saved.totals.usd,'1110.635');
  assert.ok(saved.revision>old.revision);
  const later=await (await call(new Request(URL))).json();
  assert.deepEqual(later,saved);
});
test('concurrent edits conflict instead of overwriting newer holdings',async t=>{
  const {call}=setup(t);
  const [a,b]=await Promise.all([
    call(put({revision:0,holdings})),
    call(put({revision:0,holdings:{...holdings,cash:{USD:'7',HKD:'0'}}})),
  ]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  const conflict=await (a.status===409?a:b).json();
  assert.equal(conflict.code,'REVISION_CONFLICT');
  const recorded=await (await call(new Request(URL))).json();
  assert.ok(['50.11','7'].includes(recorded.holdings.cash.USD));
});
test('a malformed, foreign-origin or unsupported request cannot create a holdings record',async t=>{
  const {call,sqlite}=setup(t);
  assert.equal((await call(put({revision:0,holdings},{Origin:'https://foreign.test'}))).status,403);
  assert.equal((await call(put({revision:0,holdings},{'X-Terminal-Request':'0'}))).status,403);
  assert.equal((await call(put({revision:0,holdings:{stocks:[],cash:{USD:'-1',HKD:'0'}}}))).status,400);
  assert.equal((await call(new Request(URL,{method:'POST'}))).status,405);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM finance_kv').get().n,0);
});
