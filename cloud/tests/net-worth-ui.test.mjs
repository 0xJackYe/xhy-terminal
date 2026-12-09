import test from 'node:test';
import assert from 'node:assert/strict';
import dashboard from '../../apps/bitcoin/terminal/dist/total-portfolio.js';
import terminal from '../../apps/bitcoin/terminal/dist/terminal.js';

test('the BTC router opens the new portfolio page without changing the wallet or alerts routes', () => {
  assert.equal(terminal.pageFromHash('#portfolio'), 'portfolio');
  assert.equal(terminal.pageFromHash('#wallet-panel'), 'wallet');
  assert.equal(terminal.pageFromHash('#alerts'), 'alerts');
  const router = terminal.createPageRouter();
  assert.equal(router.change('#wallet').page, 'wallet');
  assert.deepEqual(router.change('#portfolio'), {
    page: 'portfolio', previous: 'wallet', changed: true, loadOptions: false,
    requestOptionsState: false, stopPreview: false,
  });
});

test('the holdings editor sends decimal strings and drops zero-share and unused rows', () => {
  const result = dashboard.draftHoldings(
    [{symbol:' abc ',shares:' 1.50000001 '},{symbol:'def',shares:'0.0'},{symbol:'',shares:''}],
    { USD:' 123.45 ', HKD:'0' },
  );
  assert.deepEqual(result, {
    stocks: [{symbol:'ABC',shares:'1.50000001'}], cash: {USD:'123.45', HKD:'0'},
  });
});

test('stock and cash drafts reject duplicate, negative, over-limit and malformed data', () => {
  const cash = { USD:'14', HKD:'1.22' };
  for (const rows of [
    [{symbol:'abc',shares:'2'},{symbol:'ABC',shares:'1'}],
    [{symbol:'abc',shares:'-2'}],
    [{symbol:'abc',shares:'1e2'}],
    [{symbol:'abc',shares:'123456789'}],
    [{symbol:'abc',shares:'0.000000001'}],
    [{symbol:'a/b',shares:'1'}],
    Array.from({length:13}, (_,index)=>({symbol:'A'+index,shares:'1'})),
  ]) assert.throws(() => dashboard.draftHoldings(rows,cash));
  assert.throws(() => dashboard.draftHoldings([],{...cash,USD:'1.222'}));
});

test('configuration shares use only valued positive positions and group according to asset class', () => {
  const values = [
    {category:'crypto',usd:'150.5'}, {category:'stock',usd:'40.25'},
    {category:'stock',usd:'9.25'}, {category:'cash',usd:null},
    {category:'stock',usd:'Infinity'}, {category:'unknown',usd:'100'},
  ];
  const { total, groups } = dashboard.composition(values);
  assert.equal(total,200);
  assert.deepEqual(groups.map(({key,share}) => [key,share]), [
    ['crypto',75.25], ['stock',24.75], ['cash',0],
  ]);
  assert.ok(dashboard.composition([{category:'cash',usd:null}]).groups.every(row=>row.share===null));
});

test('counts as partial before using any available subtotal and reports stale pricing separately', () => {
  const data = { revision: 0, holdings: { stocks: [], cash: {} }, fx: { status:'fresh' },
    totals: { complete:true }, positions: [{status:'fresh'}] };
  assert.ok(dashboard.valid(data));
  assert.equal(dashboard.valid({...data,revision:-1}),false);
  assert.equal(dashboard.statusFor(data).key,'fresh');
  assert.equal(dashboard.statusFor({...data,positions:[{status:'stale'}]}).key,'stale');
  assert.equal(dashboard.statusFor({...data,fx:{status:'stale'}}).key,'stale');
  assert.equal(dashboard.statusFor({...data,totals:{complete:false}}).key,'partial');
});


test('close dates remain dates and only full observations show Beijing time', () => {
  assert.equal(dashboard.dateLabel('2026-12-09'), '2026-12-09');
  assert.equal(dashboard.dateLabel('2026-12-09T20:00:00.000Z'), '2026-12-10 04:00 北京时间');
  assert.equal(dashboard.dateLabel(null), '');
  assert.equal(dashboard.dateLabel('invalid'), '');
});
