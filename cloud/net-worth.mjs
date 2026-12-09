import {D, dec, txt} from './cost-book.mjs';
import {assertSameOrigin} from './auth.mjs';
import {handleFinance} from './finance.mjs';
import {readNetWorthQuotes} from './net-worth-quotes.mjs';

const PATH='/api/wallet/total-portfolio';
const KEY='net_worth_holdings_v1', MAX_STOCKS=12;
const SYMBOL=/^[A-Z][A-Z0-9.-]{0,9}$/;
const NAMES={GOOGL:'Alphabet A',GOOG:'Alphabet C',NVDA:'NVIDIA',CRCL:'Circle'};
const CURRENCIES=['USD','HKD'];
const HEADERS={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:HEADERS});
const fail=(code,error,status)=>json({code,error},status);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const shape=(value,fields)=>object(value)&&Object.keys(value).length===fields.length&&fields.every(key=>Object.hasOwn(value,key));

function amount(input, pattern){
  return typeof input==='string'&&pattern.test(input)?txt(dec(input)):null;
}
export function normalizeHoldings(raw){
  if(!shape(raw,['stocks','cash'])||!Array.isArray(raw.stocks)||raw.stocks.length>MAX_STOCKS||!shape(raw.cash,CURRENCIES))return null;
  const stocks=[],cash={},seen=new Set();
  for(const input of raw.stocks){
    if(!shape(input,['symbol','shares'])||typeof input.symbol!=='string')return null;
    const symbol=input.symbol.trim().toUpperCase();
    const shares=amount(input.shares,/^\d{1,8}(?:\.\d{1,8})?$/);
    if(!SYMBOL.test(symbol)||shares===null||seen.has(symbol))return null;
    seen.add(symbol);
    if(shares!=='0')stocks.push({symbol,shares});
  }
  for(const currency of CURRENCIES){
    const value=amount(raw.cash[currency],/^\d{1,12}(?:\.\d{1,2})?$/);
    if(value===null)return null;
    cash[currency]=value;
  }
  return {stocks,cash};
}

async function readHoldings(env){
  const row=await env.DB.prepare('SELECT value,updated_ms FROM finance_kv WHERE key=?').bind(KEY).first();
  if(!row)return {revision:0,holdings:{stocks:[],cash:{USD:'0',HKD:'0'}}};
  const holdings=normalizeHoldings(JSON.parse(row.value));
  if(!holdings||!Number.isSafeInteger(row.updated_ms)||row.updated_ms<=0)throw new Error('invalid holdings record');
  return {revision:row.updated_ms,holdings};
}
async function saveHoldings(env,holdings,expected,now){
  const revision=Math.max(expected+1,now);
  const raw=JSON.stringify(holdings);
  const statement=expected===0
    ?env.DB.prepare('INSERT OR IGNORE INTO finance_kv(key,value,updated_ms) VALUES(?,?,?)').bind(KEY,raw,revision)
    :env.DB.prepare('UPDATE finance_kv SET value=?,updated_ms=? WHERE key=? AND updated_ms=?').bind(raw,revision,KEY,expected);
  return (await statement.run()).meta?.changes===1?{holdings,revision}:null;
}
const decimal=value=>{
  if(typeof value!=='string'||value.length>180||! /^-?\d+(?:\.\d+)?$/.test(value))return null;
  try{return dec(value);}catch{return null;}
};
const positive=value=>{
  const result=decimal(value);
  return result?.gt(0)?result:null;
};

function currencyRates(quoted,crypto){
  const cny=positive(quoted?.usd_cny),hkd=positive(quoted?.usd_hkd);
  if(cny&&hkd)return {usd_cny:txt(cny),usd_hkd:txt(hkd),status:quoted.status==='stale'?'stale':'fresh',as_of:quoted.as_of,source:quoted.source};
  const fallback=positive(crypto?.conversion_quotes?.usd_cny);
  if(fallback)return {usd_cny:txt(fallback),usd_hkd:null,as_of:crypto.conversion_quotes.fx_date??null,status:'stale',source:'欧洲央行参考汇率 · 加密资产缓存'};
  return {usd_cny:null,usd_hkd:null,status:'unavailable',as_of:null,source:''};
}
function cryptoUSD(crypto){
  const total=decimal(crypto?.total_usd);
  if(total===null)return null;
  // Restore individually hidden small valuations. Some liabilities are
  // already netted in existing coin values, so do not subtract them twice.
  return total.add(decimal(crypto.excluded_usd)??0);
}
export function buildNetWorth({holdings,revision},crypto,quotes={},now=Date.now()){
  const fx=currencyRates(quotes.fx,crypto);
  const positions=[];
  function add({usd,...position}){
    positions.push({...position,usd:txt(usd),cny:usd!==null&&fx.usd_cny!==null?txt(usd.mul(fx.usd_cny)):null});
  }
  const cryptoValue=cryptoUSD(crypto);
  add({id:'crypto',symbol:'CRYPTO',label:'加密资产',category:'crypto',quantity:null,unit:'',
    price_usd:null,usd:cryptoValue,as_of:crypto?.updated_at??null,
    status:cryptoValue===null?'unavailable':crypto?.stale||crypto?.complete!==true?'stale':'fresh',
    source:'终端加密资产估值'});
  for(const {symbol,shares} of holdings.stocks){
    const quote=Object.hasOwn(quotes.stocks??{},symbol)?quotes.stocks[symbol]:null;
    const price=positive(quote?.price_usd);
    add({id:'stock:'+symbol,symbol,label:Object.hasOwn(NAMES,symbol)?NAMES[symbol]:symbol,category:'stock',quantity:shares,unit:'股',
      price_usd:txt(price),usd:price===null?null:price.mul(shares),as_of:quote?.as_of??null,
      status:price===null?'unavailable':quote.status==='stale'?'stale':'fresh',source:quote?.source??''});
  }
  for(const symbol of CURRENCIES){
    const qty=dec(holdings.cash[symbol]);
    if(qty.isZero())continue;
    const usd=symbol==='USD'?qty:fx.usd_hkd===null?null:qty.div(fx.usd_hkd);
    add({id:'cash:'+symbol,symbol,label:symbol==='USD'?'美元现金':'港币现金',category:'cash',quantity:txt(qty),unit:symbol,
      price_usd:symbol==='USD'?'1':fx.usd_hkd===null?null:txt(new D(1).div(fx.usd_hkd)),
      usd,as_of:symbol==='USD'?null:fx.as_of,status:symbol==='USD'?'fresh':usd===null?'unavailable':fx.status,
      source:symbol==='USD'?'手动余额':fx.source});
  }
  const valued=positions.filter(row=>row.usd!==null);
  const usd=valued.length?valued.reduce((sum,row)=>sum.add(row.usd),new D(0)):null;
  const complete=valued.length===positions.length&&crypto?.complete===true&&fx.usd_cny!==null;
  return {revision,holdings,as_of:new Date(now).toISOString(),positions,fx,
    totals:{usd:txt(usd),cny:usd!==null&&fx.usd_cny!==null?txt(usd.mul(fx.usd_cny)):null,complete}};
}

async function readCrypto(request,env){
  // The existing scheduled wallet job already updates this authenticated
  // snapshot. Keep a portfolio refresh within the separate quote budget.
  const response=await handleFinance(new Request(new URL('/api/wallet/portfolio',request.url)),env);
  return response?.ok?response.json():null;
}
export async function handleNetWorth(request,env,ctx={},{
  now=Date.now, getCrypto=readCrypto, getQuotes=readNetWorthQuotes,
}={}){
  const url=new URL(request.url);
  if(url.pathname!==PATH)return null;
  if(url.search)return fail('INVALID_INPUT','资产接口不接受查询参数。',400);
  if(!['GET','PUT'].includes(request.method))return fail('METHOD_NOT_ALLOWED','此路径只支持读取和保存持仓。',405);
  let changes;
  if(request.method==='PUT'){
    if(!assertSameOrigin(request)||request.headers.get('X-Terminal-Request')!=='1')return fail('FORBIDDEN','请在资产看板内保存持仓。',403);
    try{
      if(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json')throw new Error('content type');
      const raw=await request.text();
      if(raw.length>4096)throw new Error('input too large');
      const data=JSON.parse(raw),holdings=normalizeHoldings(data?.holdings);
      if(!shape(data,['revision','holdings'])||!Number.isSafeInteger(data.revision)||data.revision<0||!holdings)throw new Error('input');
      changes={revision:data.revision,holdings};
    }catch{return fail('INVALID_INPUT','请检查股票代码、股数和现金金额。',400);}
  }
  try{
    const current=await readHoldings(env);
    let saved=current;
    if(changes){
      if(current.revision!==changes.revision)return fail('REVISION_CONFLICT','持仓已在另一页面更新。请重新读取后再保存。',409);
      saved=await saveHoldings(env,changes.holdings,current.revision,now());
      if(!saved)return fail('REVISION_CONFLICT','持仓已在另一页面更新。请重新读取后再保存。',409);
    }
    const [crypto,quotes]=await Promise.allSettled([
      getCrypto(request,env,ctx),
      getQuotes(env,saved.holdings.stocks.map(row=>row.symbol),{now}),
    ]);
    return json(buildNetWorth(saved,crypto.status==='fulfilled'?crypto.value:null,quotes.status==='fulfilled'?quotes.value??{}:{},now()));
  }catch{return fail('STORE_UNAVAILABLE','暂时无法读取或保存资产。请稍后重试。',503);}
}
