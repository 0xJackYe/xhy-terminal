import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readNetWorthQuotes} from '../net-worth-quotes.mjs';

const NOW=Date.parse('2026-12-09T19:30:00Z');
const FX_ROWS=[
  {date:'2026-12-09',base:'USD',quote:'CNY',rate:6.6744},
  {date:'2026-12-09',base:'USD',quote:'HKD',rate:7.8276},
];
function fakeDb(t){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE finance_kv(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_ms INTEGER NOT NULL)');
  t.after(()=>sqlite.close());
  return {prepare(sql){
    const statement=sqlite.prepare(sql);
    return {bind(...args){return {first:async()=>statement.get(...args),run:async()=>statement.run(...args)};}};
  }};
}
function stock(symbol,quote,secondaryData=null){
  return {status:{rCode:200},data:{symbol,assetClass:'STOCKS',primaryData:quote,secondaryData}};
}
const market=(stamp,price,isRealTime=false)=>({lastSalePrice:price,lastTradeTimestamp:stamp,isRealTime});
function provider({fx=FX_ROWS,stocks={},closes={},reject=false,calls=[]}={}){
  return async(url,options)=>{
    const parsed=new URL(url);
    calls.push(parsed);
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'manual');
    if(reject)throw new Error('offline');
    if(parsed.hostname==='api.frankfurter.dev'){
      assert.equal(parsed.searchParams.get('providers'),'ecb');
      assert.equal(parsed.searchParams.get('quotes'),'CNY,HKD');
      return Response.json(fx);
    }
    assert.equal(parsed.hostname,'api.nasdaq.com');
    assert.equal(parsed.searchParams.get('assetclass'),'stocks');
    const [,api,quote,symbol,route]=parsed.pathname.split('/');
    assert.equal(api,'api');
    assert.equal(quote,'quote');
    if(route==='info')return Response.json(stocks[symbol]??null);
    assert.equal(route,'historical');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(parsed.searchParams.get('fromdate')));
    return Response.json({status:{rCode:200},data:{symbol,tradesTable:{rows:closes[symbol]??[]}}});
  };
}

test('receives exact USD stock prices and single-date official FX while ignoring duplicate and invalid symbols',async t=>{
  const calls=[],env={DB:fakeDb(t)};
  const fetch=provider({calls,stocks:{
    GOOGL:stock('GOOGL',market('Dec 9, 2026 2:26 PM ET','$279.8809',true)),
    NVDA:stock('NVDA',market('Dec 9, 2026 2:25 PM ET','$130.84')),
    CRCL:stock('CRCL',market('Dec 9, 2026 2:24 PM ET','$48.585')),
  }});
  const result=await readNetWorthQuotes(env,['GOOGL','GOOGL','https://another.test/','NVDA','CRCL'],{now:NOW,fetch});
  assert.deepEqual(Object.keys(result.stocks),['GOOGL','NVDA','CRCL']);
  assert.deepEqual(result.stocks.GOOGL,{price_usd:'279.8809',as_of:'2026-12-09T19:26:00.000Z',source:'Nasdaq.com',delayed:false,status:'fresh'});
  assert.equal(result.stocks.CRCL.price_usd,'48.585');
  assert.deepEqual(result.fx,{usd_cny:'6.6744',usd_hkd:'7.8276',as_of:'2026-12-09',source:'ECB / Frankfurter',status:'fresh'});
  assert.equal(calls.length,4);
  assert.deepEqual(await readNetWorthQuotes(env,['GOOGL','NVDA','CRCL'],{now:NOW+60_000,fetch}),result);
  assert.equal(calls.length,4,'short-term refresh must not hit external providers');
});

test('interprets New York summer time and never treats a premarket or evening quote as regular-market value',async()=>{
  const now=Date.parse('2026-07-10T23:30:00Z');
  const result=await readNetWorthQuotes({},['GOOG','NVDA'],{now,fetch:provider({fx:[],stocks:{
    GOOG:stock('GOOG',market('Jul 10, 2026 5:30 PM ET','$350.15'),market('Jul 10, 2026 4:00 PM ET','$341.23')),
    NVDA:stock('NVDA',market('Jul 10, 2026 7:05 AM ET','$129.40')),
  },closes:{NVDA:[{date:'07/10/2026',close:'$130.50'},{date:'07/09/2026',close:'$127.40'}]}})});
  assert.equal(result.stocks.GOOG.price_usd,'341.23');
  assert.equal(result.stocks.GOOG.as_of,'2026-07-10T20:00:00.000Z');
  assert.equal(result.stocks.NVDA.price_usd,'130.5');
  assert.equal(result.stocks.NVDA.as_of,'2026-07-10','historical close only supplies a market date');
  assert.equal(result.stocks.NVDA.source,'Nasdaq.com · 收盘价');
  assert.equal(result.fx,null);
});

test('protects saved observations from transport failures and time-regressed prices',async t=>{
  const env={DB:fakeDb(t)};
  const observed=await readNetWorthQuotes(env,['NVDA'],{now:NOW,fetch:provider({stocks:{NVDA:stock('NVDA',market('Dec 9, 2026 2:25 PM ET','$130.84'))}})});
  assert.equal(observed.stocks.NVDA.status,'fresh');
  const calls=[];
  const fetch=provider({calls,stocks:{NVDA:stock('NVDA',market('Dec 8, 2026 4:00 PM ET','$126.71'))}});
  const result=await readNetWorthQuotes(env,['NVDA'],{now:NOW+6*60_000,fetch});
  assert.deepEqual(result.stocks.NVDA,{...observed.stocks.NVDA,status:'stale'});
  assert.deepEqual(result.fx,observed.fx);
  assert.equal(calls.length,1,'daily FX remains cached while stock price refreshes');
  const later=await readNetWorthQuotes(env,['NVDA'],{now:NOW+7*3600_000,fetch:provider({reject:true})});
  assert.deepEqual(later.stocks.NVDA,{...observed.stocks.NVDA,status:'stale'});
  assert.deepEqual(later.fx,{...observed.fx,status:'stale'});
});

test('omits unavailable prices and rejects future data, wrong symbol and mismatched ECB observations',async()=>{
  const calls=[];
  const result=await readNetWorthQuotes({},['GOOGL','NVDA','CRCL'],{now:NOW,fetch:provider({
    calls,
    fx:[FX_ROWS[0],{...FX_ROWS[1],date:'2026-12-08'}],
    stocks:{
      GOOGL:stock('GOOG',market('Dec 9, 2026 2:25 PM ET','$280')),
      NVDA:stock('NVDA',market('Dec 9, 2026 3:59 PM ET','$130')),
      CRCL:stock('CRCL',market('Dec 9, 2026 2:28 PM ET','48.50')),
    },
  })});
  assert.deepEqual(result,{stocks:{},fx:null});
  assert.equal(calls.length,7,'one carefully bounded fallback per missing equity');
});
