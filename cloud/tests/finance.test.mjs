import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto, createHmac } from 'node:crypto';
import { D, normalizeBills, buildCostBook, appendCostBook, positionView, costView, iso } from '../cost-book.mjs';
import { ExchangeClient, FinanceError, validateOKXPermissions, validateBinancePermissions, encryptConfiguration, decryptConfiguration, connectionIdentity, normalizeBinance, binanceDetailFallbacks } from '../exchange.mjs';
import { syncFinance, handleFinance, aggregatePortfolio } from '../finance.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const NOW=Date.now(),ADDRESS='bc1q'+'a'.repeat(38),KEY='A'.repeat(64),SECRET='B'.repeat(64);
const SECOND='bc1q'+'d'.repeat(38);
const OKX={api_key:'fixture-okx-key',secret_key:'fixture-okx-secret',passphrase:'fixture-pass'};
function trade(side,qty,cash,id,at=NOW-10000,ccy='USDT'){
  return {id:String(id),bill_id:String(id*2),counter_bill_id:String(id*2+1),at_ms:at+id,side,inst_id:'BTC-'+ccy,trade_id:String(id),order_id:String(id+100),price:new D(cash).div(new D(qty).abs()).toFixed(),btc_gross:new D(qty).abs().toFixed(),btc_net:qty,fee_btc:'0',fee_quote:'0',quote_ccy:ccy,quote_gross:cash,quote_amount:cash,original_price:new D(cash).div(new D(qty).abs()).toFixed()};
}
const original=[trade('buy','2','200',1,NOW-86400000),trade('sell','-1','150',2,NOW-43200000)];
function bills(){const common={instType:'SPOT',instId:'BTC-USDT',tradeId:'3',ordId:'103',ts:String(NOW-60000),fillTime:String(NOW-60000),px:'120'};return [{...common,billId:'6',ccy:'BTC',sz:'.5',fee:'0',balChg:'.5',subType:'1'},{...common,billId:'7',ccy:'USDT',sz:'60',fee:'0',balChg:'-60',subType:'2'}];}
const ok=response=>new Response(JSON.stringify({code:'0',data:response}),{status:200});

test('moving average only describes the remaining position, not past realized proceeds',()=>{
  const book=buildCostBook(original),view=positionView(book,'1','120',{complete:true,as_of_ms:NOW,coverage_start_ms:NOW-86400000},{},NOW,'account');
  assert.equal(book.cost,'100');assert.equal(view.metrics.average_cost,'100');assert.equal(view.metrics.unrealized_net,'20');assert.equal(view.metrics.unrealized_return_pct,'20');
  assert.equal(view.metrics.realized_net,undefined);assert.equal(view.metrics.break_even_price,undefined);
  const changed=structuredClone(original);changed[1].quote_amount='9999';changed[1].quote_gross='9999';
  assert.equal(buildCostBook(changed).cost,'100');
});
test('new daily DCA updates average, quantity, cost and last buy time',()=>{
  const first=buildCostBook(original),next=appendCostBook(first,[trade('buy','.5','60',3,NOW-1000)]);
  assert.equal(next.cost,'160');assert.equal(next.inventory,'1.5');assert.equal(next.buy_count,2);assert.notEqual(next.last_buy_at,first.last_buy_at);
  const view=positionView(next,'1.5','120',{complete:true,as_of_ms:NOW,coverage_start_ms:NOW-86400000},{},NOW,'account');
  assert.equal(view.metrics.unrealized_net,'20');assert.equal(view.metrics.unrealized_return_pct,'12.5');
});
test('history, remaining spot and diluted cost bases reconcile separately after sales and inflows',()=>{
  const book=buildCostBook([trade('buy','1','100',1),trade('sell','-0.5','75',2),trade('buy','0.5','150',3)]);
  const m=positionView(book,'1.1','250',{},{},NOW,'account').metrics;
  assert.equal(m.bought_net_btc,'1.5');assert.equal(m.sold_btc,'0.5');assert.equal(m.known_net_bought_btc,'1');assert.equal(m.nonspot_btc_adjustment,'0.1');
  assert.equal(m.historical_buy_spent_usdt,'250');assert.equal(m.remaining_cost,'200');assert.equal(m.spot_average_cost,'200');
  assert.ok(m.historical_average_buy_price.startsWith('166.666666'));assert.ok(m.average_cost.startsWith('181.818181'));assert.equal(m.unrealized_net,'75');
});
test('fees already included in net quantity and cash are not deducted twice',()=>{
  const row=trade('buy','.999','100.1',1);row.btc_gross='1';row.fee_btc='-.001';
  const book=buildCostBook([row]),p=positionView(book,'.999','120',{},{},NOW,'x');assert.equal(p.metrics.unrealized_net,'19.78');
});
test('known nonspot quantity adjusts total holding basis only once',()=>{
  const p=positionView(buildCostBook(original),'1.1','120',{},{},NOW,'x');assert.equal(p.metrics.unrealized_net,'32');assert.equal(p.metrics.nonspot_btc_adjustment,'.1'.replace(/^\./,'0.'));
});
test('cross currency costs require the exact historical minute rate',()=>{
  const row=trade('buy','1','2',1,NOW-10000,'ETH'),key='ETH:'+(Math.floor(row.at_ms/60000)*60000);
  assert.throws(()=>buildCostBook([row]),/historical_rate_missing/);
  assert.equal(buildCostBook([row],{[key]:{close:'2000'}}).cost,'4000');
});
test('duplicates, overselling and out of order incremental records fail closed',()=>{
  assert.throws(()=>buildCostBook([original[0],original[0]]),/duplicate_trade/);
  assert.throws(()=>buildCostBook([trade('sell','-1','100',1)]),/history_invalid/);
  assert.throws(()=>appendCostBook(buildCostBook(original),[trade('buy','1','20',9,NOW-86400001)]),/out_of_order_trade/);
});
test('full liquidation and zero basis do not divide by zero or invent return percentages',()=>{
  const b=buildCostBook([trade('buy','1','100',1),trade('sell','-1','150',2)]),p=positionView(b,'0','120',{},{},NOW,'x');
  assert.equal(p.metrics.average_cost,null);assert.equal(p.metrics.unrealized_return_pct,null);assert.equal(p.metrics.unrealized_net,'0');
});
test('two leg bills reconcile exact net cash and prevent partial or conflicting updates',()=>{
  const rows=bills(),normalized=normalizeBills(rows);assert.equal(normalized[0].btc_net,'0.5');assert.equal(normalized[0].quote_amount,'60');
  assert.throws(()=>normalizeBills(rows.slice(0,1)),/incomplete_trade_legs/);
  assert.throws(()=>normalizeBills([...rows,{...rows[0],fee:'-.1'}]),/conflicting_bill/);
  assert.throws(()=>normalizeBills([{...rows[0],balChg:'4'},rows[1]]),/balance_change_mismatch/);
});
test('runtime fetch is invoked with the global receiver required by Workers',async()=>{
  const c=new ExchangeClient('okx',OKX,{now:()=>NOW,fetch:async function(url,options){
    assert.equal(this,globalThis);assert.equal(options.headers['User-Agent'],'XHY-Terminal/1.0');return ok([{ts:String(NOW)}]);
  }});
  await c.syncTime();
});

test('read only exchange permissions are verified before account access',()=>{
  assert.deepEqual(validateOKXPermissions([{perm:'read_only'}]),{verified:true,read_only:true});
  assert.throws(()=>validateOKXPermissions([{perm:'read_only,trade'}]),/read_only_required/);
  assert.throws(()=>validateOKXPermissions([{}]),/permissions_unverified/);
  assert.throws(()=>validateBinancePermissions({enableReading:true,enableWithdrawals:true}),/read_only_required/);
  assert.throws(()=>validateBinancePermissions({enableReading:true,enableSpotAndMarginTrading:true}),/read_only_required/);
});
test('credential configuration is authenticated encrypted data and wrong master cannot decrypt',async()=>{
  const secret='fixture-config-encryption-key-123456789';const value=await encryptConfiguration(OKX,secret);
  assert.equal(JSON.stringify(value).includes(OKX.api_key),false);assert.deepEqual(await decryptConfiguration(value,secret),OKX);
  await assert.rejects(()=>decryptConfiguration(value,secret+'x'),/configuration_unavailable/);
});
test('OKX signs exactly the fixed GET path and rejects arbitrary exchange routes',async()=>{
  let captured;
  const c=new ExchangeClient('okx',OKX,{now:()=>NOW,fetch:async(url,options)=>{captured={url,options};return ok([{perm:'read_only'}]);}});
  await c.get('/api/v5/account/config');
  const stamp=new Date(NOW).toISOString(),sign=createHmac('sha256',OKX.secret_key).update(stamp+'GET/api/v5/account/config').digest('base64');
  assert.equal(captured.options.headers['OK-ACCESS-SIGN'],sign);assert.equal(captured.options.method,'GET');assert.equal(captured.options.redirect,'manual');
  await assert.rejects(()=>c.get('/api/v5/trade/order'),/route_rejected/);
  await assert.rejects(()=>c.get('/api/v5/account/config',{redirect:'https://evil.invalid'}),/route_rejected/);
});
test('public market requests do not transmit exchange credentials and provider bodies stay private',async()=>{
  const calls=[];const c=new ExchangeClient('okx',OKX,{fetch:async(url,options)=>{calls.push(options);return new Response(JSON.stringify({code:'50110',msg:'sensitive-provider-body'}),{status:403});}});
  await assert.rejects(()=>c.get('/api/v5/market/ticker',{instId:'BTC-USDT'},false),error=>error.code==='ip_restricted'&&!error.message.includes('sensitive'));
  assert.equal(calls[0].headers['OK-ACCESS-KEY'],undefined);
});
const coin=(asset,free,btcValuation,extra={})=>({asset,free,locked:'0',freeze:'0',withdrawing:'0',btcValuation,...extra});
const wallet=(walletName,balance,assetBalances,extra={})=>({walletName,activate:true,balance,...(assetBalances?{assetBalances}:{}),...extra});
const wallets=(spot='0',funding='0',extra=[])=>[wallet('Spot',spot),wallet('Funding',funding),...extra];
test('binance wallet BTC-equivalent is never counted as actual BTC holdings',()=>{
  const result=normalizeBinance({wallets:[wallet('Spot','.1',[coin('USDT','12','.1')])]},'100',NOW);
  assert.equal(result.assets[0].ccy,'USDT');assert.equal(result.assets[0].quantity,'12');assert.equal(result.assets[0].usd_value,'10');assert.equal(result.btc_holdings,'0');
});
test('binance itemizes every wallet from the documented balance detail and counts BTC in Spot, Funding and Earn only',()=>{
  const result=normalizeBinance({wallets:[wallet('Spot','.01',[coin('BTC','.01','.01')]),wallet('Funding','.00625',[coin('USDT','150','.00125'),coin('BTC','.005','.005')]),wallet('Earn','.002',[coin('BTC','.002','.002')]),wallet('Cross Margin','.1',[coin('BTC','.1','.1')])]},'120000',NOW);
  assert.deepEqual(result.assets.map(r=>[r.ccy,r.wallet,r.quantity,r.usd_value]),[['BTC','Spot','0.01','1200'],['USDT','Funding','150','150'],['BTC','Funding','0.005','600'],['BTC','Earn','0.002','240'],['BTC','Cross Margin','0.1','12000']]);
  assert.equal(result.btc_holdings,'0.017');assert.equal(result.btc_scope,null);assert.equal(result.complete,true);assert.deepEqual(result.missing_wallets,[]);
  assert.deepEqual(binanceDetailFallbacks([wallet('Spot','.01',[coin('BTC','.01','.01')]),wallet('Funding','0')]),[]);
});
test('without detail Spot and Funding come from their own balance reads and other wallets count at their total',()=>{
  const list=[wallet('Spot','.01'),wallet('Funding','.00125',[]),wallet('Earn','.0005'),wallet('Cross Margin','0',undefined,{activate:false})];
  assert.deepEqual(binanceDetailFallbacks(list),['Spot','Funding']);
  const result=normalizeBinance({wallets:list,spot:[coin('BTC','.01','.01')],funding:[coin('USDT','150','.00125')]},'120000',NOW);
  assert.deepEqual(result.assets.map(r=>[r.ccy,r.wallet,r.quantity,r.usd_value]),[['BTC','Spot','0.01','1200'],['USDT','Funding','150','150'],['BINANCE-EARN','Earn',null,'60']]);
  assert.equal(result.assets[2].label,'币安理财');assert.equal(result.assets[2].btc_value,'0.0005');
  assert.equal(result.btc_holdings,'0.01');assert.equal(result.btc_scope,'不含未拆分币种的理财钱包');assert.equal(result.complete,true);
});
test('one unexpected Binance entry marks only its wallet incomplete instead of blanking the whole account',()=>{
  const result=normalizeBinance({wallets:[wallet('Spot','.02',[coin('币安人生','1000','.001'),{asset:'<script>',free:'1'},coin('BTC','.01','.01',{freeze:'.002'}),coin('BTC','.5','.5')]),{walletName:'Funding',balance:'.001',assetBalances:[coin('ETH','1',null)]},wallet('Isolated Margin','-3')]},'100',NOW);
  assert.deepEqual(result.assets.map(r=>[r.ccy,r.quantity]),[['币安人生','1000'],['BTC',null],['ETH','1']]);
  assert.equal(result.btc_holdings,null);assert.equal(result.assets[2].usd_value,null);
  assert.equal(result.complete,false);assert.deepEqual(result.missing_wallets.sort(),['Funding','Isolated Margin','Spot']);
  assert.throws(()=>normalizeBinance({wallets:[]},'100',NOW),error=>error.code==='invalid_response');
  assert.throws(()=>normalizeBinance([wallet('Spot','1')],'100',NOW),error=>error.code==='invalid_response');
  assert.throws(()=>normalizeBinance({wallets:[wallet('Spot','1'),wallet('Spot','2')]},'100',NOW),error=>error.code==='invalid_response');
  assert.throws(()=>normalizeBinance({wallets:[wallet('Spot','1')]},'0',NOW),error=>error.code==='market_unavailable');
});
test('a caseless Binance listing name joins the portfolio instead of failing the whole sync',()=>{
  const p=aggregatePortfolio([{ccy:'币安人生',quantity:'1000',usd_value:'12',location:'binance'},{ccy:'BTC',quantity:'.1',usd_value:'10',location:'offline'}],[{id:'binance',status:'connected'},{id:'offline',status:'connected'}],'100',{rate:'7'},NOW);
  assert.deepEqual(p.assets.map(r=>r.ccy),['币安人生','BTC']);
  assert.throws(()=>aggregatePortfolio([{ccy:'btc',quantity:'1',usd_value:'1',location:'offline'}],[],'100',null,NOW),error=>error.code==='invalid_response');
});
test('binance balance reads are one signed detail GET plus fallback POSTs that carry no body',async()=>{
  const calls=[];const c=new ExchangeClient('binance',{api_key:KEY,secret_key:SECRET},{fetch:async(url,options)=>{calls.push({url:new URL(url),options});return new Response('[]');},now:()=>NOW});
  await c.get('/sapi/v1/asset/wallet/balance',{needBalanceDetail:'true',quoteAsset:'BTC',recvWindow:5000});
  await c.post('/sapi/v3/asset/getUserAsset',{needBtcValuation:'true',recvWindow:5000});await c.post('/sapi/v1/asset/get-funding-asset',{needBtcValuation:'true',recvWindow:5000});
  assert.deepEqual(calls.map(r=>[r.options.method,r.url.pathname]),[['GET','/sapi/v1/asset/wallet/balance'],['POST','/sapi/v3/asset/getUserAsset'],['POST','/sapi/v1/asset/get-funding-asset']]);
  for(const {url,options} of calls){
    assert.equal(options.body,undefined);assert.equal(options.headers['X-MBX-APIKEY'],KEY);
    const query=new URLSearchParams(url.search),signature=query.get('signature');query.delete('signature');
    assert.equal(signature,createHmac('sha256',SECRET).update(query.toString()).digest('hex'));
  }
  assert.equal(calls[0].url.searchParams.get('needBalanceDetail'),'true');assert.equal(calls[0].url.searchParams.get('quoteAsset'),'BTC');
  for(const attempt of [()=>c.post('/sapi/v1/asset/wallet/balance',{}),()=>c.post('/sapi/v1/asset/transfer',{}),()=>c.get('/sapi/v3/asset/getUserAsset',{needBtcValuation:'true'}),()=>c.post('/sapi/v3/asset/getUserAsset',{needBtcValuation:'false'}),()=>c.get('/sapi/v1/asset/wallet/balance',{quoteAsset:'USDT'}),()=>c.get('/sapi/v1/asset/wallet/balance',{needBalanceDetail:'false'}),()=>c.request('DELETE','/sapi/v3/asset/getUserAsset',{})])
    await assert.rejects(attempt,error=>error.code==='route_rejected');
  assert.equal(calls.length,3);
  await assert.rejects(()=>new ExchangeClient('okx',OKX,{fetch:async()=>new Response('{}')}).post('/api/v5/account/balance',{}),error=>error.code==='route_rejected');
});
test('portfolio excludes only after coin aggregation and keeps unknown valuation unknown',()=>{
  const p=aggregatePortfolio([{ccy:'BTC',quantity:'.02',usd_value:'2',location:'okx'},{ccy:'BTC',quantity:'.04',usd_value:'4',location:'offline'},{ccy:'MISSING',quantity:'1',usd_value:null,location:'binance'}],[{id:'okx',status:'connected'}],'100',{rate:'7',date:'2026-10-26'},NOW,{});
  assert.equal(p.assets.length,1);assert.equal(p.total_usd,'6');assert.equal(p.total_cny,'42');assert.equal(p.complete,false);assert.deepEqual(p.unpriced_currencies,['MISSING']);
});

class FakeDB {
  constructor(){this.kv=new Map();this.trades=new Map();this.failBatch=false;}
  prepare(sql){const db=this;return {sql,args:[],bind(...args){this.args=args;return this;},async first(){if(sql==='SELECT total,binance FROM finance_trade_counts WHERE singleton=1')return {total:db.trades.size,binance:[...db.trades.keys()].filter(id=>/^binance(?::|-convert:)/i.test(id)).length};const r=db.kv.get(this.args[0]);return r?structuredClone(r):null;},async all(){let rows=[...db.trades.values()];if(sql.includes('WHERE at_ms>='))rows=rows.filter(r=>r.at_ms>=this.args[0]);rows.sort((a,b)=>a.at_ms-b.at_ms||(BigInt(a.bill_id)<BigInt(b.bill_id)?-1:BigInt(a.bill_id)>BigInt(b.bill_id)?1:0));return {results:structuredClone(rows)};},async run(){
    if(sql.includes("VALUES('sync_lock'")){const old=db.kv.get('sync_lock');if(old&&old.updated_ms>=this.args[1])return {meta:{changes:0}};db.kv.set('sync_lock',{value:'true',updated_ms:this.args[0]});return {meta:{changes:1}};}
    if(sql.startsWith('INSERT INTO finance_kv')){db.kv.set(this.args[0],{value:this.args[1],updated_ms:this.args[2]});return {meta:{changes:1}};}
    if(sql.startsWith('INSERT INTO finance_trades')){if(db.trades.has(this.args[0]))throw new Error('duplicate');db.trades.set(this.args[0],{id:this.args[0],bill_id:this.args[1],at_ms:this.args[2],record_json:this.args[3]});return {meta:{changes:1}};}
    throw new Error('unhandled db statement');
  }};}
  async batch(statements){if(this.failBatch)throw new Error('storage failure');const before={kv:structuredClone(this.kv),trades:structuredClone(this.trades)};try{const out=[];for(const s of statements)out.push(await s.run());return out;}catch(error){this.kv=before.kv;this.trades=before.trades;throw error;}}
  set(k,v){this.kv.set(k,{value:JSON.stringify(v),updated_ms:NOW});}
  get(k){const r=this.kv.get(k);return r?JSON.parse(r.value):null;}
}
async function fixture(){
  const DB=new FakeDB(),account=await connectionIdentity(OKX);
  const env={DB,OKX_API_KEY:OKX.api_key,OKX_SECRET_KEY:OKX.secret_key,OKX_PASSPHRASE:OKX.passphrase,BINANCE_API_KEY:KEY,BINANCE_SECRET_KEY:SECRET,WALLET_ADDRESS:ADDRESS,CONFIG_ENCRYPTION_KEY:'fixture-encryption-key-which-is-not-a-real-secret'};
  DB.set('cost_meta',{identity:account,complete:true,coverage_start_ms:NOW-86400000,as_of_ms:NOW-300000});DB.set('cost_book',buildCostBook(original));DB.set('policy',{received_btc:'0',verified_nonspot_adjustment_btc:'0',verified_at:iso(NOW)});
  DB.set('okx',{configured:true,connection_id:account.slice(0,24),status:'connected',last_success_at:iso(NOW),assets:[],summary:{}});
  DB.set('historical_rates',{});
  for(const r of original)DB.trades.set(r.id,{id:r.id,bill_id:r.bill_id,at_ms:r.at_ms,record_json:JSON.stringify(r)});
  const calls=[];let unsafe=false,binance={wallets:wallets()},price='120';
  const facts={now:NOW,okxBTC:'1',chainSats:50000000,withdrawals:{okx:[],binance:[]},transactions:{}};
  async function fetcher(value,options={}){
    const u=new URL(value);calls.push({url:u,options});
    assert.equal(options.method,['/sapi/v3/asset/getUserAsset','/sapi/v1/asset/get-funding-asset'].includes(u.pathname)?'POST':'GET');
    if(u.hostname==='www.okx.com'){
      if(u.pathname==='/api/v5/public/time')return ok([{ts:String(facts.now)}]);
      if(u.pathname==='/api/v5/account/config')return ok([{perm:unsafe?'read_only,trade':'read_only'}]);
      if(u.pathname==='/api/v5/account/balance')return ok([{totalEq:'120',details:[{ccy:'BTC',cashBal:facts.okxBTC,eq:facts.okxBTC,liab:'0',availBal:facts.okxBTC}]}]);
      if(u.pathname==='/api/v5/asset/balances')return ok([]);
      if(u.pathname==='/api/v5/market/tickers')return ok([{instId:'BTC-USDT',last:price,ts:String(facts.now)}]);
      if(u.pathname==='/api/v5/market/index-tickers')return ok([{instId:'BTC-USD',idxPx:price,ts:String(facts.now)}]);
      if(u.pathname==='/api/v5/account/bills-archive')return ok(bills());
      if(u.pathname==='/api/v5/asset/withdrawal-history')return ok(facts.withdrawals.okx);
    }
    if(u.hostname==='api-gcp.binance.com'){
      if(u.pathname==='/api/v3/time')return new Response(JSON.stringify({serverTime:facts.now}));
      if(u.pathname==='/sapi/v1/account/apiRestrictions')return new Response(JSON.stringify({enableReading:true,enableWithdrawals:false,enableSpotAndMarginTrading:false}));
      if(u.pathname==='/sapi/v3/asset/getUserAsset')return new Response(JSON.stringify(binance.spot||[]));
      if(u.pathname==='/sapi/v1/asset/get-funding-asset')return new Response(JSON.stringify(binance.funding||[]));
      if(u.pathname==='/sapi/v1/asset/wallet/balance')return new Response(JSON.stringify(binance.wallets));
      if(u.pathname==='/sapi/v1/capital/withdraw/history')return new Response(JSON.stringify(facts.withdrawals.binance));
    }
    if(u.hostname==='blockstream.info'){
      if(u.pathname.startsWith('/api/tx/')){facts.onProof?.();return new Response(JSON.stringify(facts.transactions[u.pathname.split('/').at(-1)]));}
      const address=u.pathname.split('/').at(-1);
      if(address===SECOND){
        if(facts.failSecond)return new Response('{}',{status:503});
        const sats=facts.secondSats??0;
        return Response.json({address,chain_stats:{funded_txo_sum:sats,spent_txo_sum:0,tx_count:sats>0?1:0}});
      }
      return Response.json({address:ADDRESS,chain_stats:{funded_txo_sum:facts.chainSats,spent_txo_sum:0,tx_count:1}});
    }
    if(u.hostname==='api.frankfurter.dev')return new Response(JSON.stringify([{base:'USD',quote:'CNY',date:'2026-10-26',rate:7.2}]));
    throw new Error('unexpected request '+u.hostname+u.pathname);
  }
  return {env,DB,account,fetcher,calls,facts,setUnsafe:value=>{unsafe=value;},setBinance:value=>{binance=value;},setPrice:value=>{price=value;}};
}
function ownWithdrawal(f,venue,{hash='c'.repeat(64),started=NOW+30000,broadcast=true,complete=false,destination=ADDRESS}={}){
  f.facts.withdrawals[venue]=[venue==='okx'?{ccy:'BTC',chain:'BTC-Bitcoin',to:destination,wdId:'991',ts:String(started),amt:'0.25',fee:'0.0001',feeCcy:'BTC',state:complete?'2':'1',txId:broadcast?hash:''}:
    {coin:'BTC',network:'BTC',address:destination,id:'wd-991',applyTime:new Date(started).toISOString().slice(0,19).replace('T',' '),completeTime:complete?new Date(f.facts.now).toISOString().slice(0,19).replace('T',' '):'',amount:'0.25',transactionFee:'0.0001',status:complete?6:4,transferType:0,txId:broadcast?hash:''}];
  f.facts.transactions[hash]={txid:hash,status:{confirmed:complete,...(complete?{block_time:Math.floor(f.facts.now/1000)}:{})},vin:[{prevout:{scriptpubkey_address:'bc1q'+'b'.repeat(38),value:26000000}}],vout:[{scriptpubkey_address:destination,value:25000000}]};
}
test('a proved OKX internal transfer keeps the curve, position basis and portfolio continuous through confirmation',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  const cost=f.DB.get('btc_pnl').metrics.remaining_cost;
  f.facts.now=NOW+120000;f.facts.okxBTC='0.7499';ownWithdrawal(f,'okx');
  assert.equal((await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true})).ok,true);
  let c=f.DB.get('combined');assert.equal(c.totals.btc,'1.4999');assert.equal(c.sources.find(r=>r.id==='transit').btc,'0.25');assert.equal(c.history.at(-1).btc,'1.4999');
  assert.equal(f.DB.get('btc_pnl').metrics.holdings_btc,'1.4999');assert.equal(f.DB.get('btc_pnl').metrics.remaining_cost,cost);
  assert.equal(f.DB.get('portfolio').assets.find(r=>r.ccy==='BTC').quantity,'1.4999');assert.equal(f.DB.get('portfolio').locations.find(r=>r.id==='transit').usd_value,'30');
  f.facts.now=NOW+240000;f.facts.chainSats=75000000;ownWithdrawal(f,'okx',{complete:true});
  assert.equal((await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true})).ok,true);
  c=f.DB.get('combined');assert.equal(c.totals.btc,'1.4999');assert.equal(c.sources.some(r=>r.id==='transit'),false);assert.equal(c.history.at(-1).internal_transfer_adjustment,undefined);
  assert.equal(f.DB.get('btc_pnl').metrics.holdings_btc,'1.4999');assert.equal(f.DB.get('portfolio').assets.find(r=>r.ccy==='BTC').quantity,'1.4999');
  const body=await(await handleFinance(new Request('https://x.pages.dev/api/wallet/combined'),f.env,{})).json();
  assert.ok(body.history.every(p=>!('internal_transfer_adjustment'in p)));assert.equal('transfer_connection'in body,false);assert.equal(JSON.stringify(body).includes('c'.repeat(64)),false);
});
for(const confirmedAtActivation of [false,true]){
  test('adding a wallet repairs the recorded withdrawal dip '+(confirmedAtActivation?'after confirmation':'while pending'),async()=>{
    const f=await fixture();
    const sync=async()=>assert.equal((await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true})).ok,true);
    await sync();
    const cost=f.DB.get('btc_pnl').metrics.remaining_cost;
    const first=f.DB.get('combined').history[0];
    f.facts.now=NOW+120000;
    f.facts.okxBTC='0.7499';
    ownWithdrawal(f,'okx',{destination:SECOND});
    await sync();
    assert.equal(f.DB.get('combined').totals.btc,'1.2499');

    f.env.WALLET_EXTRA_ADDRESSES=SECOND+','+ADDRESS;
    f.facts.now=NOW+240000;
    if(confirmedAtActivation){
      f.facts.secondSats=25000000;
      ownWithdrawal(f,'okx',{destination:SECOND,complete:true});
    }
    await sync();
    const active=f.DB.get('combined');
    assert.deepEqual(active.history.map(p=>p.btc),['1.5','1.4999','1.4999']);
    assert.deepEqual(active.history[0],first);
    assert.ok(active.history.every(p=>!p.scope_boundary));
    assert.equal(active.sources.find(s=>s.id==='offline').address_count,2);
    assert.equal(active.sources.find(s=>s.id==='transit')?.btc,confirmedAtActivation?undefined:'0.25');
    assert.equal(f.DB.get('btc_pnl').metrics.remaining_cost,cost);
    assert.equal(f.DB.get('btc_pnl').metrics.holdings_btc,'1.4999');
    assert.equal(f.DB.get('btc_pnl').metrics.average_cost,new D(cost).div('1.4999').toFixed());

    f.facts.now=NOW+360000;
    f.facts.secondSats=25000000;
    ownWithdrawal(f,'okx',{destination:SECOND,complete:true});
    await sync();
    const settled=f.DB.get('combined');
    assert.equal(settled.sources.find(s=>s.id==='offline').btc,'0.75');
    assert.equal(settled.sources.find(s=>s.id==='transit'),undefined);
    assert.equal(settled.totals.btc,'1.4999');
    assert.equal(f.DB.get('btc_pnl').metrics.remaining_cost,cost);
    const response=await handleFinance(new Request('https://x.pages.dev/api/wallet/combined'),f.env,{});
    const raw=await response.text();
    assert.ok(!raw.includes(ADDRESS)&&!raw.includes(SECOND)&&!raw.includes('wallet_addresses'));
  });
}
test('an already funded added wallet begins a new chart segment after all balances can be read',async()=>{
  const f=await fixture();
  const sync=async()=>assert.equal((await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true})).ok,true);
  await sync();
  const original=f.DB.get('combined').history;
  f.env.WALLET_EXTRA_ADDRESSES=SECOND;
  f.facts.failSecond=true;
  f.facts.now=NOW+120000;
  await sync();
  assert.deepEqual(f.DB.get('combined').history,original);
  assert.equal(f.DB.get('combined').totals.btc,'1.5');
  assert.equal(f.DB.get('combined').stale,true);
  assert.equal(f.DB.get('portfolio').complete,false);
  f.facts.failSecond=false;
  f.facts.secondSats=25000000;
  f.facts.now=NOW+240000;
  await sync();
  assert.equal(f.DB.get('combined').totals.btc,'1.75');
  assert.deepEqual(f.DB.get('combined').history.slice(0,-1),original);
  assert.equal(f.DB.get('combined').history.at(-1).scope_boundary,true);
  f.facts.now=NOW+260000;
  await sync();
  assert.equal(f.DB.get('combined').history.at(-1).scope_boundary,true);
});
test('Binance withdrawals bypass an empty cache on a new debit and never add the received coin twice',async()=>{
  const f=await fixture();f.setBinance({wallets:[wallet('Spot','.2501',[coin('BTC','.2501','.2501')]),wallet('Funding','0')]});
  await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});assert.equal(f.DB.get('combined').totals.btc,'1.7501');
  f.facts.now=NOW+120000;f.setBinance({wallets:[wallet('Spot','0',[]),wallet('Funding','0')]});ownWithdrawal(f,'binance');
  await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true});assert.equal(f.DB.get('combined').totals.btc,'1.75');assert.equal(f.DB.get('combined').history.at(-1).btc,'1.75');
  f.facts.now=NOW+240000;f.facts.chainSats=75000000;ownWithdrawal(f,'binance',{complete:true});
  await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true});assert.equal(f.DB.get('combined').totals.btc,'1.75');assert.equal(f.DB.get('combined').sources.some(r=>r.id==='transit'),false);
});
test('an unbroadcast matched debit retains the complete dated estimate, while pending approval alone does not stop prices',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});const before=f.DB.get('combined'),portfolio=f.DB.get('portfolio'),pnl=f.DB.get('btc_pnl');
  f.facts.now=NOW+120000;f.facts.okxBTC='0.7499';ownWithdrawal(f,'okx',{broadcast:false});
  await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true});const held=f.DB.get('combined');assert.equal(held.stale,true);assert.equal(held.totals.btc,before.totals.btc);assert.equal(held.updated_at,before.updated_at);assert.deepEqual(held.history,before.history);assert.equal(held.transfer_status.status,'pending');
  assert.deepEqual(f.DB.get('btc_pnl').metrics,pnl.metrics);assert.equal(f.DB.get('portfolio').total_usd,portfolio.total_usd);assert.equal(f.DB.get('portfolio').stale,true);
  f.facts.now=NOW+240000;f.facts.okxBTC='1';f.setPrice('130');
  await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true});assert.equal(f.DB.get('combined').totals.usd,'195');assert.equal(f.DB.get('combined').updated_at,iso(f.facts.now));
});
test('a cold-wallet-first observation removes only the verified duplicate, not a fictional liability',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  f.facts.now=NOW+120000;f.facts.chainSats=75000000;ownWithdrawal(f,'okx');
  await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true});
  assert.equal(f.DB.get('combined').totals.btc,'1.5');assert.equal(f.DB.get('combined').sources.find(r=>r.id==='okx').btc,'0.75');
  assert.equal(f.DB.get('btc_pnl').metrics.holdings_btc,'1.5');assert.equal(f.DB.get('portfolio').assets.find(r=>r.ccy==='BTC').quantity,'1.5');assert.equal(f.DB.get('portfolio').liabilities_usd,'0');
});
test('a changed Binance identity or superseding sync lease cannot publish old transfer evidence',async()=>{
  for(const kind of ['account','lease']){
    const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});const before=f.DB.get('combined');
    f.facts.now=NOW+120000;f.facts.okxBTC='0.7499';ownWithdrawal(f,'okx');
    f.facts.onProof=()=>{if(kind==='account')f.env.BINANCE_API_KEY='C'.repeat(64);else f.DB.kv.set('sync_lock',{value:'true',updated_ms:f.facts.now+1});};
    const result=await syncFinance(f.env,{fetch:f.fetcher,now:()=>f.facts.now,force:true});
    assert.equal(kind==='account'?result.ok===false:result.skipped===true,true);assert.deepEqual(f.DB.get('combined'),before);
    assert.equal(f.DB.get('internal_transfers').transfers.length,0);
  }
});
test('only the two fixed BTC history reads are allowed; withdrawal submission remains impossible',async()=>{
  const calls=[],fetch=async url=>{calls.push(new URL(url));return url.includes('okx.com')?ok([]):new Response('[]');};
  const a=new ExchangeClient('okx',OKX,{fetch,now:()=>NOW}),b=new ExchangeClient('binance',{api_key:KEY,secret_key:SECRET},{fetch,now:()=>NOW});
  await a.get('/api/v5/asset/withdrawal-history',{ccy:'BTC',type:4,limit:100});await b.get('/sapi/v1/capital/withdraw/history',{coin:'BTC',startTime:NOW-60000,endTime:NOW,limit:1000,recvWindow:5000});
  for(const read of [()=>a.get('/api/v5/asset/withdrawal-history',{ccy:'ETH',type:4,limit:100}),()=>b.get('/sapi/v1/capital/withdraw/history',{coin:'ETH',startTime:NOW-60000,endTime:NOW}),()=>b.get('/sapi/v1/capital/withdraw/history',{coin:'BTC',startTime:NOW-8*86400000,endTime:NOW}),()=>a.post('/api/v5/asset/withdrawal',{}),()=>b.post('/sapi/v1/capital/withdraw/apply',{})])await assert.rejects(read,error=>error.code==='route_rejected');
  assert.equal(calls.length,2);
});
test('scheduled finance sync ingests DCA once, persists cost and serves all existing UI routes',async()=>{
  const f=await fixture(),result=await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});assert.equal(result.ok,true);
  const p=f.DB.get('btc_pnl');assert.equal(p.status,'fresh');assert.equal(p.metrics.remaining_cost,'160');assert.equal(p.metrics.unrealized_net,'20');assert.equal(p.metrics.holdings_btc,'1.5');
  assert.equal(f.DB.trades.size,3);assert.equal(f.DB.get('btc_cost').today.buy_count,1);
  for(const path of ['/api/wallet/okx','/api/wallet/portfolio','/api/wallet/combined','/api/wallet/btc-cost','/api/wallet/btc-pnl']){
    const r=await handleFinance(new Request('https://x.pages.dev'+path),f.env,{});assert.equal(r.status,200,path);const body=await r.json();assert.equal(JSON.stringify(body).includes(OKX.secret_key),false);assert.equal(r.headers.get('cache-control'),'no-store');
  }
  f.DB.kv.delete('sync_lock');await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});assert.equal(f.DB.trades.size,3);assert.equal(f.DB.get('cost_book').cost,'160');
});
test('binance BTC joins the BTC total and a Funding deposit joins the portfolio, while the P&L keeps its ledger scope',async()=>{
  for(const [label,binance,posts] of [
    ['documented detail',{wallets:[wallet('Spot','.25',[coin('BTC','.25','.25')]),wallet('Funding','1.25',[coin('USDT','150','1.25')]),wallet('Earn','.1')]},0],
    ['fallback reads',{spot:[coin('BTC','.25','.25')],funding:[coin('USDT','150','1.25')],wallets:wallets('.25','1.25',[wallet('Earn','.1')])},2]]){
    const f=await fixture();f.setBinance(binance);
    const result=await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});assert.equal(result.ok,true,label);assert.equal(result.binance_error,null,label);
    const combined=f.DB.get('combined');assert.equal(combined.totals.btc,'1.75',label);assert.equal(combined.totals.usd,'210',label);
    assert.deepEqual(combined.sources.map(r=>[r.id,r.btc]),[['offline','0.5'],['okx','1'],['binance','0.25']],label);
    assert.equal(f.DB.get('btc_pnl').metrics.holdings_btc,'1.5',label);assert.equal(f.DB.get('btc_pnl').status,'fresh',label);
    const portfolio=f.DB.get('portfolio'),byCoin=Object.fromEntries(portfolio.assets.map(r=>[r.ccy,r]));
    assert.equal(byCoin.USDT.usd_value,'150',label);assert.equal(byCoin.BTC.quantity,'1.75',label);assert.equal(byCoin['BINANCE-EARN'].label,'币安理财',label);assert.equal(byCoin['BINANCE-EARN'].usd_value,'12',label);
    assert.equal(portfolio.locations.find(r=>r.id==='binance').usd_value,'192',label);
    assert.equal(f.calls.filter(r=>r.options.method==='POST').length,posts,label);
  }
});
test('a non-read-only key fails before balance and leaves the verified book intact',async()=>{
  const f=await fixture();f.setUnsafe(true);const result=await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});assert.equal(result.ok,false);assert.equal(result.code,'read_only_required');assert.equal(f.calls.some(r=>r.url.pathname.endsWith('/balance')),false);assert.equal(f.DB.get('cost_book').cost,'100');
});

test('a frozen imported price-change result is never shown as current; periods come from the balance history',async()=>{
  const f=await fixture(),end=NOW-86400000;
  f.DB.set('combined',{history:[],pnl:{week:{btc:null,usd:'12.34567890123456789',cny:'88.88888888888888888',start_at:iso(end-7*86400000),end_at:iso(end),reason:''}}});
  const synced=await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});assert.equal(synced.ok,true);
  const response=await handleFinance(new Request('https://x.pages.dev/api/wallet/combined'),f.env,{}),view=await response.json();
  for(const key of ['week','month','days90']){
    assert.equal(view.pnl[key].usd,null,key);assert.equal(view.pnl[key].cny,null,key);assert.equal(view.pnl[key].status,'unavailable',key);
    assert.match(view.pnl[key].reason,/尚未覆盖完整周期/,key);
  }
});
test('provider/network failure retains cache with explicit stale state',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});f.DB.kv.delete('sync_lock');
  const result=await syncFinance(f.env,{fetch:async()=>{throw new Error('private-provider-internals');},now:()=>NOW,force:true});assert.equal(result.ok,false);
  const r=await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-pnl'),f.env,{}),p=await r.json();assert.equal(p.status,'stale');assert.equal(p.metrics.unrealized_net,'20');assert.equal(JSON.stringify(p).includes('private-provider-internals'),false);
});
test('account replacement cannot reveal the previous account cost or holdings cache',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});f.env.OKX_API_KEY='different-fixture-key';
  const p=await (await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-pnl'),f.env,{})).json();assert.deepEqual(p.metrics,{});
  const c=await (await handleFinance(new Request('https://x.pages.dev/api/wallet/combined'),f.env,{})).json();assert.equal(c.totals.btc,null);assert.deepEqual(c.history,[]);
});
test('mutation/path/query boundaries reject unsupported operations without network calls',async()=>{
  const f=await fixture();
  assert.equal((await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-pnl',{method:'POST'}),f.env,{})).status,405);
  assert.equal((await handleFinance(new Request('https://x.pages.dev/api/wallet/okx?raw=1'),f.env,{})).status,400);
  assert.equal((await handleFinance(new Request('https://x.pages.dev/api/wallet/okx/config',{method:'POST',body:'{}'}),f.env,{})).status,403);
  assert.equal((await handleFinance(new Request('https://x.pages.dev/api/wallet/proxy?resource=address&address=evil'),f.env,{})).status,400);
  assert.equal(await handleFinance(new Request('https://x.pages.dev/api/not-a-wallet'),f.env,{}),null);
});
test('the wallet price-change profit for today follows the price on the BTC held, and the page never receives the internal totals',async()=>{
  const f=await fixture(),start=Math.floor((NOW+28800000)/86400000)*86400000-28800000;
  // A snapshot from just before Beijing midnight, saved before running totals existed.
  f.DB.set('combined',{ok:true,updated_at:iso(start-60000),history:[{timestamp:iso(start-60000),btc:'1.5',usd:'180',cny:'1296'}],pnl:{}});
  assert.equal((await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true})).ok,true);
  let today=f.DB.get('combined').pnl.today;assert.equal(today.status,'estimated');assert.equal(today.usd,'0');assert.equal(today.cny,'0');
  // BTC rises from 120 to 130 on the 1.5 BTC held.
  f.setPrice('130');f.DB.kv.delete('sync_lock');
  assert.equal((await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW+120000,force:true})).ok,true);
  today=f.DB.get('combined').pnl.today;assert.equal(today.usd,'15');assert.equal(today.cny,'108');
  for(const key of ['week','month','days90'])assert.equal(f.DB.get('combined').pnl[key].status,'unavailable');
  const response=await handleFinance(new Request('https://x.pages.dev/api/wallet/combined'),f.env,{}),body=await response.json();
  assert.equal(body.pnl.today.usd,'15');assert.ok(body.history.length>=2);
  assert.ok(body.history.every(point=>!['pnl_usd','pnl_cny','price_usd','fx'].some(field=>field in point)));
  assert.ok(f.DB.get('combined').history.every(point=>'pnl_usd' in point),'the server keeps the running totals');
});
test('the DCA diary lists each Beijing day of buys from the same trades as the cost book and rebuilds only when the book changes',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  const prepare=f.DB.prepare.bind(f.DB);let tradeReads=0;
  f.DB.prepare=sql=>{if(sql.startsWith('SELECT record_json FROM finance_trades ORDER BY'))tradeReads++;return prepare(sql);};
  const read=async()=>{const r=await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary'),f.env,{});assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');return r.json();};
  const day=ms=>new Date(ms+28800000).toISOString().slice(0,10);
  const body=await read(),buy=original[0];
  assert.equal(body.status,'fresh');assert.deepEqual(body.venues,['okx']);assert.equal(body.timezone,'Asia/Shanghai');assert.equal(body.today,day(Date.now()));
  assert.deepEqual(body.fields,['date','btc','usdt','buys']);assert.equal(JSON.stringify(body).includes(OKX.secret_key),false);
  // The two buys (2 BTC a day ago, 0.5 BTC from the new bill) count; the sale does not.
  const expected=new Map([[day(buy.at_ms),[2,200,1]]]);const late=day(NOW-60000),entry=expected.get(late);
  if(entry)expected.set(late,[entry[0]+.5,entry[1]+60,entry[2]+1]);else expected.set(late,[.5,60,1]);
  assert.deepEqual(body.days.map(([d,btc,usdt,buys])=>[d,Number(btc),Number(usdt),buys]),[...expected].sort().map(([d,v])=>[d,...v]));
  assert.equal(body.totals.btc,'2.5');assert.equal(body.totals.buys,2);assert.equal(body.start_date,'2024-12-14');
  assert.equal(body.exact_totals.btc,'2.5');assert.equal(body.exact_totals.usdt,'260');assert.equal(body.exact_totals.average_buy_price,'104');
  assert.equal(body.holding_cost_history.at(-1)[1],f.DB.get('btc_pnl').metrics.spot_average_cost);
  assert.deepEqual((await read()).holding_cost_history,body.holding_cost_history);
  assert.equal(tradeReads,1);
  assert.equal(body.coverage_start_date,day(NOW-86400000));assert.equal('key' in body||'connection' in body,false);
  // A deployment must rebuild an old rounded-only cache even without a new fill.
  const legacy=structuredClone(f.DB.get('dca_diary'));legacy.key=legacy.key.replace(/^exact-summary-v\d+\|/,'');delete legacy.exact_totals;delete legacy.exact_periods;f.DB.set('dca_diary',legacy);
  assert.equal((await read()).exact_totals.average_buy_price,'104');
  // A v3 cache must acquire execution-price bins even if the ledger has not changed.
  const noProfile=structuredClone(f.DB.get('dca_diary'));noProfile.key=noProfile.key.replace(/^exact-summary-v6\|/,'exact-summary-v3|');delete noProfile.buy_price_distribution;f.DB.set('dca_diary',noProfile);
  assert.equal((await read()).buy_price_distribution.priced_btc,'2.5');
  // A v4 cache must rebuild its 5000-USDT bins without waiting for a new trade.
  const oldProfile=structuredClone(f.DB.get('dca_diary'));oldProfile.key=oldProfile.key.replace(/^exact-summary-v6\|/,'exact-summary-v4|');
  oldProfile.buy_price_distribution={bucket_usdt:'5000',priced_btc:'2.5',unpriced_btc:'0',bins:[{from:'0',to:'5000',btc:'2.5'}]};f.DB.set('dca_diary',oldProfile);
  const refreshed=await read();assert.equal(refreshed.buy_price_distribution.bucket_usdt,'2000');
  assert.deepEqual(refreshed.buy_price_distribution.bins,[{from:'0',to:'2000',btc:'2.5'}]);
  assert.deepEqual(refreshed.exact_totals,body.exact_totals);
  const oldHoldingCost=structuredClone(f.DB.get('dca_diary'));oldHoldingCost.key=oldHoldingCost.key.replace(/^exact-summary-v6\|/,'exact-summary-v5|');
  delete oldHoldingCost.holding_cost_history;f.DB.set('dca_diary',oldHoldingCost);
  assert.deepEqual((await read()).holding_cost_history,body.holding_cost_history);
  assert.ok(f.DB.get('dca_diary').key.startsWith('exact-summary-v6|'));
  // Cached against the book: a stray row is ignored until the book changes.
  const cached=f.DB.get('dca_diary');assert.ok(cached.key.includes('|3|'));
  const binanceRow={...original[0],id:'binance-spot:BTCUSDT:9',bill_id:'90',counter_bill_id:'91',at_ms:NOW-30000,btc_net:'0.25',btc_gross:'0.25',quote_amount:'30',quote_gross:'30',venue:'binance'};
  f.DB.trades.set(binanceRow.id,{id:binanceRow.id,bill_id:binanceRow.bill_id,at_ms:binanceRow.at_ms,record_json:JSON.stringify(binanceRow)});
  assert.deepEqual((await read()).holding_cost_history,body.holding_cost_history);
  // Binance fills count only once the cost book includes them.
  const book=f.DB.get('cost_book');f.DB.set('cost_book',{...book,excluded_binance:1});
  const excluded=await read();assert.equal(excluded.totals.btc,'2.5','a Binance fill outside the book stays out of the diary');
  assert.deepEqual(excluded.holding_cost_history,body.holding_cost_history);
  const merged={...appendCostBook(book,[binanceRow]),binance_included:true,excluded_binance:0};
  f.DB.set('cost_book',merged);
  const included=await read();assert.equal(included.totals.btc,'2.75');
  assert.equal(included.holding_cost_history.at(-1)[1],positionView(merged,'17','120',null,null,NOW,'account').metrics.spot_average_cost);
  f.DB.set('cost_book',{...merged,cost:'1'});
  assert.deepEqual((await read()).holding_cost_history,[]);
});
test('the diary excludes unpublished concurrent fills until the matching cost book is published',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  const read=async()=>(await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary'),f.env,{})).json();
  const late=trade('buy','0.1','12',9,NOW-1000);
  f.DB.trades.set(late.id,{id:late.id,bill_id:late.bill_id,at_ms:late.at_ms,record_json:JSON.stringify(late)});
  // First read has no cache: it must still match the earlier published book.
  const before=await read();assert.equal(before.exact_totals.btc,'2.5');
  assert.equal(before.holding_cost_history.at(-1)[1],f.DB.get('btc_pnl').metrics.spot_average_cost);
  f.DB.set('cost_book',appendCostBook(f.DB.get('cost_book'),[late]));
  const after=await read();assert.equal(after.exact_totals.btc,'2.6');
  assert.notEqual(after.holding_cost_history.at(-1)[1],before.holding_cost_history.at(-1)[1]);
});
test('an incomplete diary read retains its dated cache rather than publishing mismatched totals',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  const read=async()=>(await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary'),f.env,{})).json();
  const previous=await read(),book=f.DB.get('cost_book');
  f.DB.set('cost_book',{...book,trade_count:book.trade_count+1});
  const stale=await read();assert.equal(stale.status,'stale');assert.deepEqual(stale.exact_totals,previous.exact_totals);
  assert.deepEqual(stale.holding_cost_history,[]);
  f.DB.kv.delete('dca_diary');const loading=await read();assert.equal(loading.status,'loading');assert.deepEqual(loading.days,[]);
  assert.deepEqual(loading.holding_cost_history,[]);
  const [id,row]=f.DB.trades.entries().next().value;
  f.DB.set('cost_book',book);f.DB.trades.set(id,{...row,record_json:'{'});
  assert.deepEqual((await read()).holding_cost_history,[]);
});
test('the DCA diary is empty, never invented, without a verified ledger or OKX connection',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  const read=async()=>(await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary'),f.env,{})).json();
  const meta=f.DB.get('cost_meta');f.DB.set('cost_meta',{...meta,complete:false});f.DB.kv.delete('dca_diary');
  let body=await read();assert.equal(body.status,'unavailable');assert.deepEqual(body.days,[]);assert.equal(body.totals.btc,'0');assert.ok(body.error);
  // A diary built earlier for the same account is shown as stale rather than dropped.
  f.DB.set('cost_meta',meta);await read();f.DB.set('cost_meta',{...meta,complete:false});
  body=await read();assert.equal(body.status,'stale');assert.equal(body.days.length>0,true);assert.deepEqual(body.holding_cost_history,[]);
  f.DB.kv.delete('okx');body=await read();assert.equal(body.status,'unavailable');assert.deepEqual(body.days,[]);assert.deepEqual(body.holding_cost_history,[]);
  assert.equal((await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary?all=1'),f.env,{})).status,400);
  assert.equal((await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary',{method:'POST'}),f.env,{})).status,405);
});
test('the DCA holding history only uses the ledger and cache belonging to the active OKX account',async()=>{
  const f=await fixture();await syncFinance(f.env,{fetch:f.fetcher,now:()=>NOW,force:true});
  const read=async()=>(await handleFinance(new Request('https://x.pages.dev/api/wallet/btc-dca-diary'),f.env,{})).json();
  const before=await read();assert.ok(before.holding_cost_history.length);
  const changed={...OKX,api_key:'different-okx-fixture'},connection=(await connectionIdentity(changed)).slice(0,24);
  f.env.OKX_API_KEY=changed.api_key;f.DB.set('okx',{...f.DB.get('okx'),connection_id:connection});
  const oldSnapshot=await read();assert.equal(oldSnapshot.connection_id,connection);assert.deepEqual(oldSnapshot.holding_cost_history,[]);
  f.DB.set('btc_cost',{...f.DB.get('btc_cost'),connection_id:connection});
  const oldLedger=await read();assert.equal(oldLedger.connection_id,connection);assert.deepEqual(oldLedger.holding_cost_history,[]);
});
