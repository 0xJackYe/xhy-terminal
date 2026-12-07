(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.CombinedWallet = api;
    const start = () => { if (!root.__combinedWalletController) root.__combinedWalletController = api.mount({root,document:root.document}); };
    if (root.document && root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded',start,{once:true});
    else start();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const REFRESH_MS = 30000, REQUEST_TIMEOUT_MS = 12000, MAX_CHART_POINTS = 360;
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function decimal(value) {
    if (typeof value !== 'string' || value.length > 180) return null;
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
    if (!match) return null;
    const whole = match[2].replace(/^0+(?=\d)/,''), fraction = match[3] || '';
    return {negative:match[1] === '-' && /[1-9]/.test(whole+fraction),whole,fraction};
  }
  function exact(value, digits = 16, fixed = false) {
    const parts = decimal(value);
    if (!parts || !Number.isInteger(digits) || digits < 0 || digits > 16) return '—';
    let scaled = BigInt(parts.whole + parts.fraction.slice(0,digits).padEnd(digits,'0'));
    if (parts.fraction.length > digits && parts.fraction[digits] >= '5') scaled += 1n;
    const padded = scaled.toString().padStart(digits+1,'0');
    const whole = (digits ? padded.slice(0,-digits) : padded).replace(/\B(?=(\d{3})+(?!\d))/g,',');
    let fraction = digits ? padded.slice(-digits) : '';
    if (!fixed) fraction = fraction.replace(/0+$/,'');
    return (parts.negative && scaled !== 0n ? '-' : '') + whole + (fraction ? '.' + fraction : '');
  }
  // BTC amounts display at satoshi precision; the full value stays in tooltips.
  const btc = value => exact(value, 8);
  function chartNumber(value) { return decimal(value) && finite(Number(value)) ? Number(value) : null; }
  function money(value, mode = 'cny', signed = false) {
    const text = exact(value,2,true);
    if (text === '—') return text;
    const negative = text[0] === '-', magnitude = negative ? text.slice(1) : text;
    const sign = negative ? '−' : signed && /[1-9]/.test(magnitude) ? '+' : '';
    return sign + (mode === 'usd' ? '$' : '¥') + magnitude;
  }
  // Display conversion only: retain the USDT ledger and its existing
  // approximate USD parity; apply the snapshot's USD/CNY rate exactly.
  function profitCny(value, rate) {
    const amount=decimal(value),fx=decimal(rate);
    if(!amount||!fx||fx.negative||!/[1-9]/.test(fx.whole+fx.fraction))return null;
    const scale=amount.fraction.length+fx.fraction.length;
    const product=(BigInt(amount.whole+amount.fraction)*BigInt(fx.whole+fx.fraction)).toString().padStart(scale+1,'0');
    const fraction=scale?product.slice(-scale).replace(/0+$/,''):'';
    const result=(amount.negative&&/[1-9]/.test(product)?'-':'')+(scale?product.slice(0,-scale):product)+(fraction?'.'+fraction:'');
    return decimal(result)?result:null;
  }
  function timestamp(value) {
    const time = typeof value === 'string' ? Date.parse(value) : finite(value) ? value : NaN;
    return finite(time) && time > 0 && time <= 8640000000000000 ? time : null;
  }
  function beijing(value, includeTime = true) {
    const time = timestamp(value);
    if (time === null) return '—';
    const d = new Date(time + 8*3600000), pad = n => String(n).padStart(2,'0');
    return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())+(includeTime ? ' '+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes()) : '');
  }
  function formatValue(value, mode) { return mode === 'btc' ? btc(value)+' BTC' : money(value,mode); }
  function points(history, mode = 'cny', range = 'all', now = Date.now()) {
    const map = new Map(), cutoff = range==='today'?Math.floor((now+28800000)/86400000)*86400000-28800000:range === '30' || range === '90' ? now-Number(range)*86400000 : -Infinity;
    for (const point of Array.isArray(history) ? history : []) {
      if (!point || typeof point !== 'object' || Array.isArray(point)) continue;
      const time = timestamp(point.timestamp);
      if (time === null || time > now || time < cutoff) continue;
      const previous = map.get(time), value = chartNumber(point[mode]), exact = point[mode];
      const boundary = point.scope_boundary === true || previous?.boundary === true;
      if (value !== null || boundary) map.set(time,{time,value:value??previous?.value??null,exact:value===null?previous?.exact:exact,boundary});
    }
    const byTime = (a,b)=>a.time-b.time, result = [];
    let segment = 0;
    for (const {time,value,exact,boundary} of [...map.values()].sort(byTime)) {
      if (boundary) segment++;
      if (value !== null) result.push({time,value,exact,segment});
    }
    if (result.length <= MAX_CHART_POINTS) return result;
    const sample = (rows,count)=>Array.from({length:count},(_,i)=>rows[Math.round(i*(rows.length-1)/(count-1))]);
    const anchors = new Set();
    for (let i=1;i<result.length;i++) {
      if (result[i-1].segment !== result[i].segment) { anchors.add(result[i-1]); anchors.add(result[i]); }
    }
    if (!anchors.size) return sample(result,MAX_CHART_POINTS);
    anchors.add(result[0]); anchors.add(result.at(-1));
    if (anchors.size >= MAX_CHART_POINTS) return sample([...anchors].sort(byTime),MAX_CHART_POINTS);
    // The base sample already contains both endpoints. Keep both sides of every scope change.
    return [...new Set([...anchors,...sample(result,MAX_CHART_POINTS-anchors.size+2)])].sort(byTime);
  }
  function geometry(history, mode, range, now) {
    const samples = points(history,mode,range,now);
    if (samples.length < 2) return null;
    const first = samples[0], last = samples[samples.length-1];
    let min = Math.min(...samples.map(p=>p.value)), max = Math.max(...samples.map(p=>p.value));
    const pad = Math.max((max-min)*.12,Math.abs(max)*.000001,mode === 'btc' ? 1e-12 : .01);
    min -= pad; max += pad;
    if (!finite(min) || !finite(max) || max <= min || !finite(last.time-first.time)) return null;
    const data = samples.map(p=>({...p,x:14+(p.time-first.time)/(last.time-first.time)*892,y:190-(p.value-min)/(max-min)*172}));
    if (data.some(p=>!finite(p.x)||!finite(p.y))) return null;
    const path = data.map((point,index)=>{
      const coordinate = point.x.toFixed(2)+','+point.y.toFixed(2);
      if (data[index-1]?.segment === point.segment) return 'L'+coordinate;
      // A lone observation gets a round point from the line's round cap.
      return 'M'+coordinate+(data[index+1]?.segment === point.segment ? '' : ' L'+coordinate);
    }).join(' ');
    return {samples:data,first,last,min,max,path};
  }
  function renderChart(history, mode, range, now) {
    const chart = geometry(history,mode,range,now);
    if (!chart) return '<p class="combined-empty">该范围内暂无两个可核实的合计快照；不会用当前余额回填历史。</p>';
    // The drawing stretches to whatever box it is given (the strokes keep their
    // width); the two dates sit below it as text, so they never stretch.
    return '<svg viewBox="0 0 920 196" preserveAspectRatio="none" role="img" aria-label="'+(mode === 'btc'?'BTC 数量':'余额市值')+'合计走势"><path class="combined-axis" d="M14,190H906"/><path class="combined-chart-line" d="'+chart.path+'"/></svg>'+
      '<div class="combined-chart-dates" aria-hidden="true"><span>'+escape(beijing(chart.first.time,false))+'</span><span>'+escape(beijing(chart.last.time,false))+'</span></div>';
  }
  function goal(value) {
    const parts = decimal(value);
    if (!parts) return null;
    const held = BigInt(parts.whole+parts.fraction.slice(0,16).padEnd(16,'0'))*(parts.negative?-1n:1n), unit = 10000000000000000n;
    const nonnegative = held < 0n ? 0n : held, remaining = unit > held ? unit-held : 0n;
    const toBTC = number => (number/unit).toString()+'.'+(number%unit).toString().padStart(16,'0');
    const stages = [{value:'0.1',units:1000000000000000n},{value:'0.25',units:2500000000000000n},{value:'0.5',units:5000000000000000n},{value:'1',units:unit}];
    const next = stages.find(stage=>stage.units>held);
    return {percent:Number(nonnegative>unit?unit:nonnegative)/1e14,remaining:exact(toBTC(remaining)),next:next?{value:next.value,remaining:exact(toBTC(next.units-held))}:null,
      stages:stages.map(stage=>({value:stage.value,state:held>=stage.units?'achieved':stage===next?'next':'future'}))};
  }
  function renderGoal(value) {
    const data = goal(value);
    if (!data) return '<p class="combined-empty">合计余额完整后显示目标进度。</p>';
    return '<div class="combined-goal-head"><h3>攒到 1 BTC</h3><span>'+data.percent.toFixed(2)+'%</span></div><div class="combined-goal-track" role="progressbar" aria-label="攒到 1 BTC" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+data.percent.toFixed(2)+'"><i style="width:'+data.percent+'%"></i></div><ol class="combined-milestones" aria-label="当前合计 BTC 的里程碑">'+data.stages.map(stage=>'<li data-state="'+stage.state+'"><strong>'+stage.value+' BTC</strong><span>'+(stage.state==='achieved'?'已达成':stage.state==='next'?'下一阶段':'未达成')+'</span></li>').join('')+'</ol><p class="combined-goal-note">'+(data.next?'下一阶段 '+data.next.value+' BTC · 还差 '+btc(data.next.remaining)+' BTC':'1 BTC 目标已达成')+'</p>';
  }
  const SOURCE_LABELS = {okx:'欧易 BTC 净持有', binance:'币安 BTC', offline:'离线钱包 BTC',transit:'自有冷钱包转账在途 BTC'};
  const SOURCE_NAMES = {okx:'欧易', binance:'币安', offline:'离线钱包',transit:'转账在途'};
  function renderSources(sources) {
    const rows = Array.isArray(sources) ? sources.filter(source=>source && Object.prototype.hasOwnProperty.call(SOURCE_LABELS,source.id)).slice(0,4) : [];
    return rows.map(source=>{
      const status=['fresh','stale','unavailable'].includes(source.status)?source.status:'unavailable',state=status==='fresh'?'已更新':status==='stale'?'缓存快照':'暂不可用',time=beijing(source.updated_at)+' · 北京时间',full=exact(source.btc);
      return '<div class="combined-source" data-source="'+source.id+'" title="'+escape(SOURCE_LABELS[source.id]+' '+(full==='—'?'—':full+' BTC')+' · '+state+' '+time)+'"><div><span>'+SOURCE_NAMES[source.id]+'</span><strong>'+btc(source.btc)+' <small>BTC</small></strong></div><div class="combined-source-state '+status+'">'+state+'<time>'+escape(time)+'</time></div></div>';
    }).join('');
  }
  // The BTC total names the places it adds up, in a fixed order.
  function sourceScope(sources) {
    const ids = Array.isArray(sources) ? sources.map(source=>source && source.id) : [];
    const names = ['okx','binance','offline','transit'].filter(id=>ids.includes(id)).map(id=>SOURCE_NAMES[id]);
    return names.length ? names.join(' + ') : '欧易 + 离线钱包';
  }
  // Total profit across the portfolio: market value plus everything taken out,
  // minus everything put in (realized and unrealized together), from the
  // same verified external cash flows as the portfolio XIRR.
  function totalProfit(data) {
    if (!data || typeof data !== 'object') return null;
    const field = key => typeof data[key] === 'string' && decimal(data[key]) ? data[key] : null;
    const profit = field('profit_usdt'), contributed = field('contributed_usdt');
    if (!profit) return null;
    const ratio = contributed && chartNumber(contributed) > 0 ? chartNumber(profit) / chartNumber(contributed) * 100 : null;
    return {profit, percent:ratio===null||!Number.isFinite(ratio)?null:ratio.toFixed(2), contributed, withdrawn:field('withdrawn_usdt'), value:field('market_value_usdt')};
  }
  function health(state, now = Date.now(), failed = false) {
    if (!state) return {kind:failed?'stale':'waiting',text:failed?'暂时无法连接':'正在汇总'};
    const updated = timestamp(state.updated_at);
    const stale = failed || state.stale === true || updated === null || now-updated>90000 || !state.totals || decimal(state.totals.btc)===null;
    return {kind:stale?'stale':'fresh',text:stale?'数据待更新':'已同步 · 只读'};
  }
  function lifetimeAmount(value) {
    const text = exact(value,2,true);
    if (text === '—') return text;
    const negative = text[0] === '-', magnitude = negative ? text.slice(1) : text;
    return (/[1-9]/.test(magnitude) ? negative ? '−' : '+' : '') + magnitude;
  }
  function lifetimePercent(value) {
    const text = lifetimeAmount(value);
    return text === '—' ? text : text + '%';
  }
  function validLifetime(data) {
    return !!(data && typeof data === 'object' && !Array.isArray(data) && ['fresh','stale','loading','unavailable'].includes(data.status) &&
      data.currency === 'USDT' && data.method === 'moving_weighted_average' &&
      (data.metrics && typeof data.metrics === 'object' && !Array.isArray(data.metrics) || ['loading','unavailable'].includes(data.status)));
  }
  function hasLifetimeMetrics(data) {
    return !!(data && data.metrics && ['average_cost','price_usdt','unrealized_net','unrealized_return_pct'].some(key=>decimal(data.metrics[key])));
  }
  function connectionId(data) {
    return data && typeof data.connection_id === 'string' && data.connection_id.length > 0 && data.connection_id.length < 200 ? data.connection_id : null;
  }
  function validAnnualized(data) {
    return !!(data && typeof data === 'object' && !Array.isArray(data) && connectionId(data) &&
      data.btc && typeof data.btc === 'object' && !Array.isArray(data.btc) &&
      ['estimated','unavailable','stale'].includes(data.btc.status) &&
      data.portfolio && typeof data.portfolio === 'object' && !Array.isArray(data.portfolio) &&
      ['needs_cashflows','unavailable','estimated','stale','ambiguous'].includes(data.portfolio.status));
  }
  function annualValue(data) {
    return data && ['estimated','stale'].includes(data.status) && decimal(data.annualized_return_pct) ? data.annualized_return_pct : null;
  }
  function annualYears(data) {
    const rows = data && Array.isArray(data.years) ? data.years.filter(row=>row && typeof row==='object' && Number.isSafeInteger(row.year) && row.year>=1900 && row.year<=9999).slice(0,100) : [];
    if (!rows.length) return '<p class="combined-annual-empty">'+escape(data && typeof data.reason==='string' ? data.reason.slice(0,600) : '逐年数据尚未完成核算。')+'</p>';
    return '<table class="combined-annual-table"><thead><tr><th scope="col">年份 / 期间</th><th scope="col">期间收益</th><th scope="col">年化收益</th></tr></thead><tbody>'+rows.map(row=>{
      const known=['estimated','stale'].includes(row.status),period=known?lifetimePercent(row.period_return_pct):'—',annual=known?lifetimePercent(row.annualized_return_pct):'—';
      const dates=timestamp(row.start_at)!==null&&timestamp(row.end_at)!==null?beijing(row.start_at,false)+' — '+beijing(row.end_at,false):'';
      const reason=typeof row.reason==='string'?row.reason.slice(0,600):'';
      return '<tr><th scope="row">'+row.year+(row.partial_year===true?'<small>未满年</small>':'')+(dates?'<small>'+escape(dates)+'</small>':'')+'</th><td>'+escape(period)+'</td><td>'+escape(annual)+'</td></tr>'+(reason?'<tr class="combined-annual-reason"><td colspan="3">'+escape(reason)+'</td></tr>':'');
    }).join('')+'</tbody></table>';
  }
  function annualDetails(data, cached) {
    const btc=data&&data.btc,portfolio=data&&data.portfolio;
    const assumptions=btc&&Array.isArray(btc.assumptions)?btc.assumptions.filter(value=>typeof value==='string').slice(0,8):[];
    const portfolioNote=portfolio&&(typeof portfolio.method_note==='string'&&portfolio.method_note.trim()?portfolio.method_note:typeof portfolio.reason==='string'?portfolio.reason:'');
    return '<p class="combined-annual-method">BTC 按每笔定投的投入日期核算当前剩余持仓 XIRR，不计已实现回款。年化为历史估算。</p>'+
      (cached?'<p class="combined-annual-empty">当前为缓存结果，正在等待新一轮核算。</p>':'')+
      '<h4>BTC · 现持仓 XIRR</h4>'+annualYears(btc)+'<h4>总加密资产'+(portfolio&&portfolio.method==='inception_cost_cagr_estimate'?' · 起点估算':'')+'</h4>'+
      (portfolioNote?'<p class="combined-annual-method">'+escape(portfolioNote.slice(0,600))+'</p>':'')+
      (portfolio&&decimal(portfolio.net_invested_usdt)?'<p class="combined-annual-method">已核对净投入 '+escape(exact(portfolio.net_invested_usdt,2,true))+' USDT'+(timestamp(portfolio.first_investment_at)!==null?' · 首次投入 '+escape(beijing(portfolio.first_investment_at,false)):'')+'</p>':'')+
      (portfolio&&typeof portfolio.cost_basis_note==='string'?'<p class="combined-annual-method">'+escape(portfolio.cost_basis_note.slice(0,600))+'</p>':'')+
      annualYears(portfolioNote?{...portfolio,reason:'逐年数据尚未完成核算。'}:portfolio)+
      (assumptions.length?'<ul class="combined-lifetime-assumptions">'+assumptions.map(value=>'<li>'+escape(value.slice(0,600))+'</li>').join('')+'</ul>':'');
  }
  const TOTAL_PROFIT='<div id="combinedTotalProfitCell" class="combined-total-profit"><dt>累计盈亏</dt><dd><span id="combinedTotalProfit">—</span><span id="combinedTotalProfitCny" class="combined-fiat-secondary">—</span></dd><small id="combinedTotalProfitNote">正在核算</small></div>';
  const ANNUAL_METRICS='<div class="combined-annual-metric"><dt>BTC 平均年化</dt><dd id="combinedBtcAnnualized">—</dd><small id="combinedBtcAnnualizedNote">正在核算</small></div><div class="combined-annual-metric"><dt>总加密资产平均年化</dt><dd id="combinedPortfolioAnnualized">—</dd><small id="combinedPortfolioAnnualizedNote">正在核算</small></div>';
  const ANNUAL_DETAILS='<details class="combined-lifetime-details combined-annual-details"><summary><span>逐年回测</span><span id="combinedAnnualizedAt">按投入日期加权</span></summary><div id="combinedAnnualizedDetails"></div></details>';
  function lifetimeDetails(data) {
    const metrics = data && data.metrics || {}, assumptions = data && Array.isArray(data.assumptions) ? data.assumptions.filter(value=>typeof value === 'string'&&!/已实现|累计净盈亏|回本价/.test(value)).slice(0,8).map(value=>value.slice(0,600)) : [];
    if (!assumptions.some(value=>/移动加权平均/.test(value))) assumptions.push('按移动加权平均计算持仓买入均价；新增定投买入后自动更新。');
    if (!assumptions.some(value=>/净到账/.test(value))) assumptions.push('买入按扣除 BTC 手续费后的净到账数量计入成本。');
    if (!assumptions.some(value=>/卖出/.test(value))) assumptions.push('历史卖出仅按当时均价扣减剩余持仓成本。');
    if (!assumptions.some(value=>/Received|收款|零.*成本/.test(value))) assumptions.push('忽略两笔小额 Received 的原始成本，不追加买入成本。');
    if (!assumptions.some(value=>/ETH/.test(value)&&/USDC/.test(value)&&/分钟/.test(value))) assumptions.push('ETH / USDC 成交按成交分钟行情折算为 USDT，结果为估算。');
    const field = (label,value) => '<div><dt>'+label+'</dt><dd>'+escape(exact(value,2,true))+'</dd></div>';
    const date = (label,value) => timestamp(value) === null ? '' : '<span>'+label+' '+escape(beijing(value))+' · 北京时间</span>';
    const known = metrics.known_net_bought_btc || metrics.spot_inventory_btc;
    return '<dl class="combined-lifetime-costs">'+field('持仓成本 · USDT',metrics.remaining_cost)+'</dl>'+ 
      '<dl class="combined-lifetime-buy-prices">'+field('首笔净买入价 · USDT/BTC',metrics.first_net_buy_price)+field('最近净买入价 · USDT/BTC',metrics.last_net_buy_price)+'</dl>'+
      '<p class="combined-lifetime-formula">持仓浮盈 = 实际 BTC 总持有 × 当前价格 − 剩余持仓成本；持仓摊薄成本价 = 剩余持仓成本 ÷ 实际 BTC 总持有；收益率 = 持仓浮盈 ÷ 持仓成本 × 100%。</p>'+
      (decimal(known)?'<p class="combined-lifetime-quantity">成本账本净买入 '+escape(exact(known))+' BTC。</p>':'')+
      '<ul class="combined-lifetime-assumptions">'+assumptions.map(value=>'<li>'+escape(value)+'</li>').join('')+'</ul>'+ 
      '<p class="combined-lifetime-dates">'+date('首笔净买入',data&&(data.first_buy_at||data.first_trade_at))+date('最近净买入',data&&(data.last_buy_at||data.last_trade_at))+date('估值行情',data&&(data.quote_at||data.as_of))+'</p>';
  }
  function reconciliationDetails(data) {
    const m=data&&data.metrics||{};
    const quantity=(label,value)=>'<div><dt>'+label+'</dt><dd title="'+escape(decimal(value)?value:'')+'">'+escape(exact(value))+'</dd></div>';
    const price=(label,value,formula)=>'<tr><th scope="row">'+label+'<small>'+formula+'</small></th><td>'+escape(exact(value,2,true))+'</td></tr>';
    return '<p class="combined-reconcile-status">'+escape(data&&data.status==='fresh'?'已同步':'含缓存或待核对数据')+(timestamp(data&&data.ledger_as_of)!==null?' · 账本截至 '+escape(beijing(data.ledger_as_of))+' 北京时间':'')+'</p>'+
      '<dl class="combined-reconcile-quantities">'+quantity('累计买入 · BTC',m.bought_net_btc)+quantity('累计卖出 · BTC',m.sold_btc)+quantity('现货净买入 · BTC',m.known_net_bought_btc||m.spot_inventory_btc)+quantity('非买卖净变动 · BTC',m.nonspot_btc_adjustment)+quantity('实际总持有 · BTC',m.holdings_btc)+'</dl>'+
      '<p class="combined-reconcile-note">累计买入 − 累计卖出 = 现货净买入；现货净买入 + 非买卖净变动 = 实际总持有。</p>'+
      '<table class="combined-reconcile-prices"><caption>三种均价 · USDT/BTC</caption><tbody>'+price('历史买入均价',m.historical_average_buy_price,'累计买入实付 ÷ 累计买入净到账量')+price('现货剩余持仓均价',m.spot_average_cost,'剩余移动加权成本 ÷ 现货净买入')+price('持仓摊薄成本价',m.average_cost,'剩余移动加权成本 ÷ 实际总持有')+'</tbody></table>'+
      '<p class="combined-reconcile-note">日记统计所选期间的买入，手续费已计入；历史卖出按卖出时的移动均价扣减剩余成本。非买卖净变动是余额与成交账本的差额，可能包含转入转出、收益或链上费用，不能全部视作买入。</p>'+
      (data&&data.reconciliation&&data.reconciliation.matched===false?'<p class="combined-reconcile-warning">非买卖净变动较上次核验有变化，来源尚待核对。</p>':'');
  }
  const RECONCILE_MARKUP='<dialog id="combinedReconcileDialog" class="combined-reconcile-dialog" aria-labelledby="combinedReconcileTitle"><div class="combined-reconcile-head"><h3 id="combinedReconcileTitle">数量与均价核对</h3><button id="combinedReconcileClose" type="button" aria-label="关闭数量与均价核对">×</button></div><div id="combinedReconcileDetails"></div></dialog>';
  const MARKUP = '<div class="combined-heading"><div><h2 id="combinedTitle">比特币总持有</h2><button id="combinedReconcileOpen" class="combined-reconcile-open" type="button" aria-haspopup="dialog">核对</button><span id="combinedState" class="combined-state" role="status">正在汇总</span></div><button id="combinedRefresh" type="button" class="text-button">刷新</button></div>'+
    '<p id="combinedMessage" class="combined-message" role="status" hidden></p><div class="combined-overview"><div class="combined-total"><span id="combinedScope">欧易 + 离线钱包</span><strong id="combinedBTC">—</strong><small>BTC</small><p><span id="combinedCNY">—</span><span id="combinedUSD">—</span></p></div><div id="combinedSources" class="combined-sources"></div><div class="combined-pnl"><label for="combinedPnlPeriod">价格变动盈亏</label><select id="combinedPnlPeriod" aria-label="合计盈亏时间范围"><option value="today">今日</option><option value="week">近一周</option><option value="month">近一个月</option><option value="days90">近三个月</option></select><strong id="combinedPnl">—</strong><span id="combinedPnlCny" class="combined-fiat-secondary">—</span><small id="combinedPnlNote">剔除转账 · 含汇率变动</small><small id="combinedPnlDates"></small></div></div>'+
    '<section id="combinedLifetime" class="combined-lifetime" aria-labelledby="combinedLifetimeTitle"><div class="combined-lifetime-heading"><h3 id="combinedLifetimeTitle">长期持仓浮盈</h3><span class="combined-lifetime-method">USDT · 移动加权平均估算</span><span id="combinedLifetimeState" class="combined-lifetime-state" role="status">正在核算</span></div><dl class="combined-lifetime-metrics">'+TOTAL_PROFIT+'<div class="combined-lifetime-profit"><dt>持仓浮盈</dt><dd><span id="combinedUnrealizedNet">—</span><span id="combinedUnrealizedCny" class="combined-fiat-secondary">—</span></dd></div><div><dt>收益率</dt><dd id="combinedUnrealizedReturn">—</dd></div><div><dt>持仓摊薄成本价</dt><dd id="combinedAverageCost">—</dd></div><div><dt>当前价格</dt><dd id="combinedSpotPrice">—</dd></div>'+ANNUAL_METRICS+'</dl>'+ANNUAL_DETAILS+'<details class="combined-lifetime-details"><summary><span>计算说明</span><span id="combinedLifetimeCoverage"></span></summary><div id="combinedLifetimeDetails"></div></details></section>'+
    '<div id="combinedGoal" class="combined-goal"></div><div class="combined-chart-head"><div><h3>合计余额走势</h3><div class="combined-day-pnl"><span>今日当前盈亏</span><strong id="combinedDayPnl">—</strong><span id="combinedDayPnlCny" class="combined-fiat-secondary">—</span><small id="combinedDayPnlAt"></small></div></div><div class="combined-controls"><div role="group" aria-label="合计曲线计价"><button id="combinedModeCny" type="button" aria-pressed="true">人民币 CNY</button><button id="combinedModeUsd" type="button" aria-pressed="false">美元 USD</button><button id="combinedModeBtc" type="button" aria-pressed="false">比特币 BTC</button></div><div role="group" aria-label="合计曲线时间范围"><button id="combinedRangeToday" type="button" aria-pressed="false">今日</button><button id="combinedRange30" type="button" aria-pressed="false">30D</button><button id="combinedRange90" type="button" aria-pressed="false">90D</button><button id="combinedRangeAll" type="button" aria-pressed="true">全部</button></div></div></div>'+
    '<div id="combinedChart" class="combined-chart" tabindex="0" aria-label="合计走势，可用左右方向键查看快照"></div><p id="combinedChartReadout" class="combined-readout" aria-live="polite"></p><div class="combined-footer"><span id="combinedCoverage">等待可核实历史</span><span id="combinedUpdated">北京时间</span></div>';
  function mount(options = {}) {
    const root = options.root || globalThis, document = options.document || root.document, panel = document && document.getElementById('combinedWalletPanel');
    if (!panel) return null;
    if (panel.__combinedController) return panel.__combinedController;
    const fetcher = options.fetch || root.fetch.bind(root), setTimer = options.setTimeout || root.setTimeout.bind(root), clearTimer = options.clearTimeout || root.clearTimeout.bind(root), now = options.now || Date.now;
    const node = id=>document.getElementById(id);
    panel.classList.add('combined-wallet','card');panel.setAttribute('aria-labelledby','combinedTitle');panel.innerHTML=MARKUP+RECONCILE_MARKUP;
    // Keep the modal outside the portal's card grid and its child sizing rules.
    const reconciliationDialog=node('combinedReconcileDialog');
    if(document.body&&typeof document.body.append==='function')document.body.append(reconciliationDialog);
    let state=null,lifetime=null,lifetimeFailed=false,annualized=null,annualizedFailed=false,annualizedLoading=true,timer=null,read=null,disposed=false,pageActive=true,failed=false,mode='cny',range='all',selected=-1,sequence=0;
    const lifetimeListeners=new Set();let publishedLifetime=null,publishedSource=null,publishedKind=null;
    function notifyLifetime(listener,snapshot){try{listener(snapshot===null?null:structuredClone(snapshot));}catch{/* A chart subscriber cannot interrupt wallet updates. */}}
    function publishLifetime(kind){
      if(lifetime===publishedSource&&kind===publishedKind)return;
      publishedSource=lifetime;publishedKind=kind;publishedLifetime=lifetime?{...lifetime,status:kind}:null;
      for(const listener of lifetimeListeners)notifyLifetime(listener,publishedLifetime);
    }
    function subscribeLifetime(listener){
      if(disposed||typeof listener!=='function')return()=>{};
      lifetimeListeners.add(listener);notifyLifetime(listener,publishedLifetime);return()=>lifetimeListeners.delete(listener);
    }
    function active(){const page=node('walletPage');return !disposed&&pageActive&&!document.hidden&&(!page||!page.hidden);}
    function cancelTimer(){if(timer!==null)clearTimer(timer);timer=null;}
    function schedule(){cancelTimer();if(active())timer=setTimer(()=>{timer=null;load();},REFRESH_MS);}
    function drawReadout(){
      const data=points(state&&state.history,mode,range,now());
      if(!data.length){node('combinedChartReadout').textContent='';return;}
      selected=selected<0?data.length-1:Math.min(selected,data.length-1);
      const point=data[selected];node('combinedChartReadout').textContent=beijing(point.time)+' · '+formatValue(point.exact,mode)+' · 北京时间';
    }
    function renderProfitPair(primary,secondary,usd,cny){
      for(const [id,value,unit]of[[primary,usd,'usd'],[secondary,cny,'cny']]){
        const number=chartNumber(value),element=node(id);
        element.textContent=money(value,unit,true);
        element.className=[id===secondary?'combined-fiat-secondary':'',number===null||exact(value,2,true)==='0.00'?'':number<0?'negative':'positive'].filter(Boolean).join(' ');
      }
    }
    function renderPnl(){
      const today=state&&state.pnl&&state.pnl.today;
      renderProfitPair('combinedDayPnl','combinedDayPnlCny',today&&today.usd,today&&today.cny);
      node('combinedDayPnlAt').textContent=today&&today.reason?today.reason:today&&timestamp(today.end_at)!==null?'截至 '+beijing(today.end_at)+' · 北京时间':'';
      const period=node('combinedPnlPeriod').value||'today',pnl=state&&state.pnl&&state.pnl[period];
      renderProfitPair('combinedPnl','combinedPnlCny',pnl&&pnl.usd,pnl&&pnl.cny);
      node('combinedPnlNote').textContent=pnl&&pnl.reason||'剔除转账 · 人民币含汇率变动';
      node('combinedPnlDates').textContent=pnl&&timestamp(pnl.start_at)!==null&&timestamp(pnl.end_at)!==null?beijing(pnl.start_at)+' — '+beijing(pnl.end_at)+' · 北京时间':'';
      // The portal hides the note and dates; the value carries them as a tooltip.
      node('combinedPnl').title=[node('combinedPnlNote').textContent,node('combinedPnlDates').textContent].filter(Boolean).join(' · ');
    }
    function renderLifetime(){
      const metrics=lifetime&&lifetime.metrics||{},kind=failed||lifetimeFailed?(hasLifetimeMetrics(lifetime)?'stale':'unavailable'):lifetime?lifetime.status:'loading';
      node('combinedLifetimeState').textContent={fresh:'已核对 · 估算',stale:'缓存结果 · 待更新',loading:'正在核算',unavailable:'暂不可用'}[kind];
      node('combinedLifetimeState').className='combined-lifetime-state '+kind;
      for(const[id,key,format]of[['combinedAverageCost','average_cost','price'],['combinedSpotPrice','price_usdt','price'],['combinedUnrealizedReturn','unrealized_return_pct','percent']]){
        const value=node(id),number=chartNumber(metrics[key]);value.textContent=format==='price'?exact(metrics[key],2,true):format==='percent'?lifetimePercent(metrics[key]):lifetimeAmount(metrics[key]);
        value.className=format==='price'||number===null||number===0?'':number<0?'negative':'positive';
      }
      renderProfitPair('combinedUnrealizedNet','combinedUnrealizedCny',metrics.unrealized_net,profitCny(metrics.unrealized_net,state&&state.quotes&&state.quotes.usd_cny));
      node('combinedUnrealizedNet').title='按 1 USDT ≈ 1 USD 展示；人民币按快照美元兑人民币汇率折算，不改动成本账本。';
      const count=lifetime&&lifetime.buy_count,first=lifetime&&(lifetime.first_buy_at||lifetime.first_trade_at),last=lifetime&&(lifetime.last_buy_at||lifetime.last_trade_at);
      node('combinedLifetimeCoverage').textContent=Number.isSafeInteger(count)&&count>=0?count.toLocaleString('zh-CN')+' 笔净买入'+(timestamp(first)!==null?' · '+beijing(first,false)+(timestamp(last)!==null?' 至 '+beijing(last,false):' 起'):''):kind==='loading'?'读取净买入账本中':kind==='unavailable'?'历史核算暂不可用，稍后自动重试':'';
      node('combinedLifetimeDetails').innerHTML=lifetimeDetails(lifetime);
      node('combinedAverageCost').title='持仓摊薄成本价 = 剩余持仓成本 ÷ 实际 BTC 总持有；可点击标题旁的“核对”查看与历史买入均价的差别。';
      node('combinedReconcileDetails').innerHTML=reconciliationDetails(lifetime);
      renderAnnualized();
      publishLifetime(kind);
    }
    function renderAnnualized(){
      const same=annualized&&connectionId(annualized)===connectionId(lifetime),data=same?annualized:null,cached=annualizedFailed||failed;
      for(const[id,note,key]of[['combinedBtcAnnualized','combinedBtcAnnualizedNote','btc'],['combinedPortfolioAnnualized','combinedPortfolioAnnualizedNote','portfolio']]){
        const entry=data&&data[key],raw=annualValue(entry),number=chartNumber(raw),value=node(id),caption=node(note);
        value.textContent=lifetimePercent(raw);value.className=number===null||number===0?'':number<0?'negative':'positive';
        const basis=key==='btc'?'现持仓 XIRR':entry&&entry.method==='inception_cost_cagr_estimate'?'起点估算':entry&&entry.method==='cashflow_xirr'?'资金加权 XIRR':'年化估算';
        caption.textContent=raw!==null?basis+(cached||entry.status==='stale'?' · 缓存待更新':''):entry&&typeof entry.reason==='string'?entry.reason.slice(0,160):annualizedLoading?'正在核算':key==='portfolio'?'缺少完整历史出入金':'年化暂不可用，稍后重试';
        caption.title=caption.textContent;
      }
      const total=totalProfit(data&&data.portfolio),profit=node('combinedTotalProfit'),profitNote=node('combinedTotalProfitNote');
      renderProfitPair('combinedTotalProfit','combinedTotalProfitCny',total&&total.profit,profitCny(total&&total.profit,state&&state.quotes&&state.quotes.usd_cny));
      profit.title='按 1 USDT ≈ 1 USD 展示；人民币按快照美元兑人民币汇率折算，不改动出入金账本。';
      const pending=cached||(data&&data.portfolio&&data.portfolio.status==='stale')?' · 缓存待更新':'';
      profitNote.textContent=total?(total.percent!==null?'收益率 '+lifetimePercent(total.percent):'已核对投入')+pending:data&&data.portfolio&&typeof data.portfolio.reason==='string'?data.portfolio.reason.slice(0,160):annualizedLoading?'正在核算':'缺少完整历史出入金';
      const parts=total?[total.value?'当前市值 '+exact(total.value,2,true):null,total.withdrawn?'已提出 '+exact(total.withdrawn,2,true):null,total.contributed?'累计投入 '+exact(total.contributed,2,true):null].filter(Boolean):[];
      profitNote.title=parts.length===3?'累计盈亏 = '+parts[0]+' + '+parts[1]+' − '+parts[2]+' USDT':parts.length?parts.join(' · ')+' USDT':profitNote.textContent;
      node('combinedTotalProfitCell').title=profitNote.title;
      const at=data&&(data.as_of||data.btc.as_of);
      node('combinedAnnualizedAt').textContent=timestamp(at)!==null?'截至 '+beijing(at)+' · 北京时间':'按投入日期加权';
      node('combinedAnnualizedDetails').innerHTML=annualDetails(data,cached);
    }
    function render(){
      const status=health(state,now(),failed);node('combinedState').textContent=status.text;node('combinedState').className='combined-state '+status.kind;
      const total=state&&state.totals||{};
      node('combinedBTC').textContent=btc(total.btc);node('combinedBTC').title=decimal(total.btc)?exact(total.btc)+' BTC':'';node('combinedCNY').textContent=money(total.cny,'cny');node('combinedUSD').textContent=money(total.usd,'usd');
      node('combinedSources').innerHTML=renderSources(state&&state.sources);node('combinedScope').textContent=sourceScope(state&&state.sources);
      const transfer=state&&state.transfer_status,inTransit=transfer&&decimal(transfer.in_transit_btc)&&Number(transfer.in_transit_btc)>0;
      const backup=state&&state.backup;
      panel.setAttribute('data-read-only-backup',String(!!(backup&&backup.read_only===true)));
      const message=failed?(state?'刷新失败，保留上次合计快照。':'暂时无法连接本机后端，稍后自动重试。'):backup&&backup.read_only===true&&typeof backup.note==='string'?backup.note:state&&decimal(total.btc)===null?'来源尚未完整读取，暂不展示合计。':status.kind==='stale'&&transfer&&transfer.status==='pending'?'内部转账正在核对，保留最近一次完整合计。':status.kind==='stale'?'含缓存或未更新的来源，请留意各来源时间。':inTransit?'含 '+btc(transfer.in_transit_btc)+' BTC 自有转账在途，到账后自动合并，手续费按实际扣除。':'';
      node('combinedMessage').textContent=message;node('combinedMessage').hidden=!message;
      node('combinedGoal').innerHTML=renderGoal(total.btc);
      for(const [name,value]of[['Cny','cny'],['Usd','usd'],['Btc','btc']])node('combinedMode'+name).setAttribute('aria-pressed',String(mode===value));
      for(const [name,value]of[['Today','today'],['30','30'],['90','90'],['All','all']])node('combinedRange'+name).setAttribute('aria-pressed',String(range===value));
      node('combinedChart').innerHTML=renderChart(state&&state.history,mode,range,now());drawReadout();renderPnl();renderLifetime();
      const coverage=state&&state.coverage;
      node('combinedCoverage').textContent=coverage&&typeof coverage.note==='string'?coverage.note:'仅展示可核实的合计历史；余额变化不等于收益。';
      node('combinedUpdated').textContent=state&&timestamp(state.updated_at)!==null?'合计快照 '+beijing(state.updated_at)+' · 北京时间':'等待首个完整快照';
      node('combinedRefresh').disabled=!!read;
    }
    function valid(data){return data&&typeof data==='object'&&!Array.isArray(data)&&data.ok===true&&data.totals&&typeof data.totals==='object'&&Array.isArray(data.sources)&&Array.isArray(data.history)&&data.pnl&&typeof data.pnl==='object';}
    function acceptLifetime(data){
      const sameConnection=typeof data.connection_id==='string'&&data.connection_id.length>0&&lifetime&&lifetime.connection_id===data.connection_id;
      lifetime=sameConnection&&hasLifetimeMetrics(lifetime)&&!hasLifetimeMetrics(data)&&data.status!=='fresh'?{...lifetime,status:'stale'}:data;
      lifetimeFailed=false;
      if(!connectionId(data)||annualized&&connectionId(annualized)!==connectionId(data))annualized=null;
    }
    async function loadAnnualized(token){
      const expected=connectionId(lifetime);annualizedLoading=true;annualizedFailed=false;
      if(!expected){annualized=null;annualizedLoading=false;renderAnnualized();return;}
      renderAnnualized();
      try{
        const response=await fetcher('/api/wallet/annualized',{method:'GET',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:token.controller.signal});
        const data=await response.json();
        if(disposed||token.sequence!==sequence)return;
        if(!response.ok)throw new Error('invalid-annualized-status');
        if(!validAnnualized(data)){if(!connectionId(data)||connectionId(data)!==expected)annualized=null;throw new Error('invalid-annualized-status');}
        if(connectionId(data)!==expected||connectionId(lifetime)!==expected){annualized=null;annualizedFailed=true;return;}
        annualized=data;
      }catch(_){if(!disposed&&token.sequence===sequence){annualizedFailed=true;if(!annualized||connectionId(annualized)!==expected||connectionId(lifetime)!==expected)annualized=null;}}
      finally{if(!disposed&&token.sequence===sequence){annualizedLoading=false;renderAnnualized();}}
    }
    async function load(){
      if(!active()||read)return;
      cancelTimer();const token={controller:new root.AbortController(),sequence:++sequence};read=token;node('combinedRefresh').disabled=true;
      const timeout=setTimer(()=>token.controller.abort(),REQUEST_TIMEOUT_MS);
      try{
        const response=await fetcher('/api/wallet/combined',{method:'GET',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:token.controller.signal});
        const data=await response.json();if(!response.ok||!valid(data))throw new Error('invalid-status');
        if(!disposed&&token.sequence===sequence){
          state=data;failed=false;selected=-1;
          if(validLifetime(data.lifetime_pnl))acceptLifetime(data.lifetime_pnl);
          else annualized=null;
          render();
          if(!validLifetime(data.lifetime_pnl)){
            try{
              const pnlResponse=await fetcher('/api/wallet/btc-pnl',{method:'GET',credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:token.controller.signal});
              const pnlData=await pnlResponse.json();if(!pnlResponse.ok||!validLifetime(pnlData))throw new Error('invalid-pnl-status');
              if(!disposed&&token.sequence===sequence){acceptLifetime(pnlData);renderLifetime();}
            }catch(_){if(!disposed&&token.sequence===sequence){lifetimeFailed=true;renderLifetime();}}
          }
          if(!disposed&&token.sequence===sequence)await loadAnnualized(token);
        }
      }catch(_){if(!disposed&&token.sequence===sequence){failed=true;render();}}
      finally{clearTimer(timeout);if(read===token)read=null;if(!disposed)node('combinedRefresh').disabled=false;schedule();}
    }
    function visibility(){if(active())load();else cancelTimer();}
    function pageHide(){pageActive=false;cancelTimer();}
    function pageShow(){pageActive=true;visibility();}
    function pickMode(value){mode=value;selected=-1;render();}
    function pickRange(value){range=value;selected=-1;render();}
    function keyboard(event){
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      const samples=points(state&&state.history,mode,range,now());if(!samples.length)return;
      event.preventDefault();selected=selected<0?samples.length-1:selected;
      selected=event.key==='Home'?0:event.key==='End'?samples.length-1:Math.max(0,Math.min(samples.length-1,selected+(event.key==='ArrowLeft'?-1:1)));drawReadout();
    }
    function pointer(event){
      const samples=points(state&&state.history,mode,range,now()),chart=node('combinedChart');
      if(!samples.length||!finite(event.clientX)||typeof chart.getBoundingClientRect!=='function')return;
      const rect=chart.getBoundingClientRect();if(!finite(rect.width)||rect.width<=0)return;
      const fraction=Math.max(0,Math.min(1,((event.clientX-rect.left)/rect.width*920-14)/892));
      const target=samples[0].time+(samples[samples.length-1].time-samples[0].time)*fraction;
      let closest=0;for(let i=1;i<samples.length;i++)if(Math.abs(samples[i].time-target)<Math.abs(samples[closest].time-target))closest=i;
      selected=closest;drawReadout();
    }
    function pointerLeave(){selected=-1;drawReadout();}
    function openReconciliation(){const dialog=node('combinedReconcileDialog');if(!dialog.open){if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');}}
    function closeReconciliation(){const dialog=node('combinedReconcileDialog');if(!dialog.open)return;if(typeof dialog.close==='function')dialog.close();else dialog.removeAttribute('open');node('combinedReconcileOpen').focus?.();}
    const events=[[node('combinedReconcileOpen'),'click',openReconciliation],[node('combinedReconcileClose'),'click',closeReconciliation],[node('combinedReconcileDialog'),'click',event=>{if(event.target===node('combinedReconcileDialog'))closeReconciliation();}],
      [node('combinedRefresh'),'click',load],[node('combinedPnlPeriod'),'change',renderPnl],[node('combinedChart'),'keydown',keyboard],[node('combinedChart'),'pointermove',pointer],[node('combinedChart'),'pointerleave',pointerLeave],
      [document,'visibilitychange',visibility],[root,'hashchange',visibility],[root,'pagehide',pageHide],[root,'pageshow',pageShow]];
    for(const [name,value]of[['Cny','cny'],['Usd','usd'],['Btc','btc']])events.push([node('combinedMode'+name),'click',()=>pickMode(value)]);
    for(const [name,value]of[['Today','today'],['30','30'],['90','90'],['All','all']])events.push([node('combinedRange'+name),'click',()=>pickRange(value)]);
    for(const[target,event,handler]of events)target.addEventListener(event,handler);
    function destroy(){disposed=true;sequence++;cancelTimer();if(read)read.controller.abort();closeReconciliation();for(const[target,event,handler]of events)target.removeEventListener(event,handler);for(const listener of lifetimeListeners)notifyLifetime(listener,null);lifetimeListeners.clear();publishedLifetime=null;reconciliationDialog.remove?.();panel.__combinedController=null;}
    const controller={refresh:load,destroy,subscribeLifetime};panel.__combinedController=controller;render();if(active())load();return controller;
  }
  return {REFRESH_MS,REQUEST_TIMEOUT_MS,MAX_CHART_POINTS,decimal,exact,chartNumber,money,profitCny,timestamp,beijing,points,geometry,renderChart,goal,renderGoal,renderSources,sourceScope,totalProfit,health,lifetimeAmount,lifetimePercent,validLifetime,lifetimeDetails,reconciliationDetails,validAnnualized,annualValue,annualYears,annualDetails,mount};
});
