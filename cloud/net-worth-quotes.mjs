import {dec,txt} from './cost-book.mjs';

const KEY='net_worth_quotes_v1';
const MINUTE=60000, DAY=86400000, STOCK_TTL=5*MINUTE, FX_TTL=6*60*MINUTE, FAILURE_TTL=MINUTE;
const OLDEST_ACCEPTED=30*DAY, STALE_AGE=5*DAY;
const SYMBOL=/^[A-Z][A-Z0-9.-]{0,9}$/;
const NASDAQ='https://api.nasdaq.com/api/quote/';
const FX='https://api.frankfurter.dev/v2/rates?base=USD&quotes=CNY,HKD&providers=ecb';
const MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const NEW_YORK=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23'});
const decimal=value=>{
  if(!((typeof value==='string'&&/^\d{1,12}(?:\.\d{1,12})?$/.test(value))||typeof value==='number'&&Number.isFinite(value)))return null;
  try{const quantity=dec(value);return quantity.gt(0)&&quantity.lte(1e9)?txt(quantity):null;}catch{return null;}
};
const dateOnly=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
  const at=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(at)&&new Date(at).toISOString().slice(0,10)===value?value:null;
};
const parseISO=value=>{
  if(typeof value!=='string')return NaN;
  const ms=Date.parse(value);
  return Number.isFinite(ms)&&new Date(ms).toISOString()===value?ms:NaN;
};
const dayOf=ms=>new Date(ms).toISOString().slice(0,10);
const latest=value=>Date.parse(value.length===10?value+'T23:59:59Z':value);
const dollar=value=>typeof value==='string'&&/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,12})?$/.test(value.trim())?decimal(value.trim().slice(1).replaceAll(',','')):null;

function regularMarketTimestamp(value){
  if(typeof value!=='string')return null;
  const match=/^([A-Za-z]{3}) (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2}) ([AP]M) E(?:[DS])?T$/.exec(value.trim());
  if(!match)return null;
  const [,abbr,day,year,hour,minute,meridian]=match,month=MONTHS.indexOf(abbr)+1;
  if(!month||Number(hour)<1||Number(hour)>12||Number(minute)>59)return null;
  const h=Number(hour)%12+(meridian==='PM'?12:0),m=Number(minute);
  if(h*60+m<570||h*60+m>960)return null;
  const wall=Date.UTC(Number(year),month-1,Number(day),h,m);
  for(const offset of [4,5]){
    const stamp=new Date(wall+offset*60*MINUTE);
    const p=Object.fromEntries(NEW_YORK.formatToParts(stamp).map(part=>[part.type,Number(part.value)]));
    if(p.year===Number(year)&&p.month===month&&p.day===Number(day)&&p.hour===h&&p.minute===m)return stamp.toISOString();
  }
  return null;
}

async function providerJson(url,fetcher,cacheTtl,maxBytes){
  const response=await fetcher(url,{method:'GET',headers:{Accept:'application/json','User-Agent':'XHY-Terminal/1.0'},
    redirect:'manual',signal:AbortSignal.timeout(4500),cf:{cacheTtl}});
  if(!response.ok)throw new Error('unavailable');
  const raw=await response.text();
  if(raw.length>maxBytes)throw new Error('invalid_response');
  return JSON.parse(raw);
}

function nasdaqSummary(payload,symbol,now){
  const data=payload?.status?.rCode===200?payload.data:null;
  if(data?.symbol!==symbol||data.assetClass!=='STOCKS')return null;
  return [data.primaryData,data.secondaryData].flatMap(quote=>{
    const as_of=regularMarketTimestamp(quote?.lastTradeTimestamp),price_usd=dollar(quote?.lastSalePrice);
    const at=as_of===null?NaN:parseISO(as_of);
    return (!price_usd||!Number.isFinite(at)||at>now+MINUTE||now-at>OLDEST_ACCEPTED)
      ?[]:[{as_of,price_usd,source:'Nasdaq.com',delayed:quote.isRealTime!==true}];
  }).sort((a,b)=>b.as_of.localeCompare(a.as_of))[0]??null;
}

function nasdaqClose(payload,symbol,now){
  const data=payload?.status?.rCode===200?payload.data:null;
  if(data?.symbol!==symbol||!Array.isArray(data.tradesTable?.rows)||data.tradesTable.rows.length>10)return null;
  return data.tradesTable.rows.flatMap(row=>{
    const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(row?.date||'');
    const as_of=m?dateOnly([m[3],m[1],m[2]].join('-')):null,price_usd=dollar(row?.close);
    return as_of&&price_usd&&as_of<=dayOf(now)&&now-latest(as_of)<=OLDEST_ACCEPTED
      ?[{as_of,price_usd,source:'Nasdaq.com · 收盘价',delayed:true}]:[];
  }).sort((a,b)=>b.as_of.localeCompare(a.as_of))[0]??null;
}

async function stockQuote(symbol,now,fetcher){
  const root=NASDAQ+encodeURIComponent(symbol),query='assetclass=stocks';
  try{
    const price=nasdaqSummary(await providerJson(root+'/info?'+query,fetcher,60,16384),symbol,now);
    if(price)return price;
  }catch{/* A dated regular-session close can still be available. */}
  const dateQuery=new URLSearchParams({assetclass:'stocks',limit:'5',fromdate:dayOf(now-14*DAY),todate:dayOf(now)});
  return nasdaqClose(await providerJson(root+'/historical?'+dateQuery,fetcher,300,32768),symbol,now);
}

async function fxQuote(now,fetcher){
  const payload=await providerJson(FX,fetcher,3600,8192);
  if(!Array.isArray(payload)||payload.length!==2)return null;
  const wanted=new Map();
  for(const row of payload){
    if(row?.base!=='USD'||!['HKD','CNY'].includes(row.quote)||wanted.has(row.quote))return null;
    const asOf=dateOnly(row.date),rate=decimal(row.rate);
    if(!asOf||!rate||asOf>dayOf(now)||now-latest(asOf)>OLDEST_ACCEPTED)return null;
    wanted.set(row.quote,{asOf,rate});
  }
  const cny=wanted.get('CNY'),hkd=wanted.get('HKD');
  return cny.asOf===hkd.asOf?{usd_hkd:hkd.rate,usd_cny:cny.rate,as_of:cny.asOf,source:'ECB / Frankfurter'}:null;
}

async function readCache(db){
  if(!db)return {};
  try{
    const row=await db.prepare('SELECT value FROM finance_kv WHERE key=?').bind(KEY).first();
    const cache=typeof row?.value==='string'&&row.value.length<=65536?JSON.parse(row.value):null;
    return cache&&typeof cache==='object'&&!Array.isArray(cache)?cache:{};
  }catch{return {};}
}
async function persistCache(db,cache,now){
  if(!db)return;
  try{
    await db.prepare('INSERT INTO finance_kv(key,value,updated_ms) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_ms=excluded.updated_ms WHERE finance_kv.updated_ms<=excluded.updated_ms')
      .bind(KEY,JSON.stringify(cache),now).run();
  }catch{/* Network readings remain useful if durable cache is unavailable. */}
}

function priorValue(entry,kind,now){
  const v=entry?.value;
  if(!v||typeof v.as_of!=='string'||typeof v.source!=='string')return null;
  const at=dateOnly(v.as_of)?latest(v.as_of):parseISO(v.as_of);
  if(!Number.isFinite(at)||at>now+DAY||now-at>OLDEST_ACCEPTED)return null;
  if(kind==='stock')return decimal(v.price_usd)?v:null;
  return dateOnly(v.as_of)&&decimal(v.usd_cny)&&decimal(v.usd_hkd)?v:null;
}

async function revalidate(old,kind,now,fetchValue){
  const ttl=old?.failed?FAILURE_TTL:kind==='stock'?STOCK_TTL:FX_TTL;
  const cached=priorValue(old,kind,now);
  if(Number.isSafeInteger(old?.checked_ms)&&now>=old.checked_ms&&now-old.checked_ms<ttl&&(cached||old.failed)){
    return {entry:old,changed:false};
  }
  let value=null;
  try{value=await fetchValue();}catch{/* Retain a verified older observation on transient outage. */}
  if(value&&cached&&latest(value.as_of)<latest(cached.as_of))value=null;
  return {entry:{checked_ms:now,failed:!value,value:value??cached},changed:true};
}
function current(entry,kind,now){
  const value=priorValue(entry,kind,now);
  if(!value)return null;
  return {...value,status:entry.failed||now-latest(value.as_of)>STALE_AGE?'stale':'fresh'};
}

export async function readNetWorthQuotes(env,symbols,{fetch:fetcher=globalThis.fetch,now=Date.now()}={}){
  const at=typeof now==='function'?now():now;
  const listed=[...new Set((Array.isArray(symbols)?symbols:[]).filter(s=>typeof s==='string'&&SYMBOL.test(s)))].slice(0,12);
  const db=env?.DB,cache=await readCache(db);
  const [fx,...stocks]=await Promise.all([
    revalidate(cache.fx,'fx',at,()=>fxQuote(at,fetcher)),
    ...listed.map(symbol=>revalidate(cache.stocks?.[symbol],'stock',at,()=>stockQuote(symbol,at,fetcher))),
  ]);
  if(fx.changed||stocks.some(row=>row.changed)){
    const entries=Object.fromEntries(listed.map((symbol,index)=>[symbol,stocks[index].entry]));
    await persistCache(db,{fx:fx.entry,stocks:entries},at);
  }
  return {stocks:Object.fromEntries(listed.flatMap((symbol,index)=>{
    const quote=current(stocks[index].entry,'stock',at);return quote?[[symbol,quote]]:[];
  })),fx:current(fx.entry,'fx',at)};
}
