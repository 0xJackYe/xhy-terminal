(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./crypto-portfolio.js'));
  } else {
    const api = factory(root.CryptoPortfolio);
    api.mount(root, root.document);
  }
})(typeof window !== 'undefined' ? window : globalThis, function (format) {
  'use strict';
  const ENDPOINT = '/api/wallet/total-portfolio';
  const REFRESH_MS = 60000, TIMEOUT_MS = 15000, MAX_STOCKS = 12;
  const GROUPS = {
    crypto: { label: '加密资产', color: 'var(--nw-crypto)' },
    stock: { label: '股票', color: 'var(--nw-stock)' },
    cash: { label: '现金', color: 'var(--nw-cash)' },
  };
  const STATUS_LABELS = { fresh: '已估值', stale: '缓存行情', unavailable: '待估值' };
  const SYMBOL = /^[A-Z][A-Z0-9.-]{0,9}$/;
  const SHARE = /^\d{1,8}(?:\.\d{1,8})?$/;
  const CASH = /^\d{1,12}(?:\.\d{1,2})?$/;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const present = value => !!format.decimal(value);
  const asNumber = value => {
    if (!present(value)) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const shareLabel = value => value > 0 && value < .1 ? '<0.1%' : value.toFixed(1) + '%';

  function draftHoldings(rows, cash) {
    const stocks = [], symbols = new Set();
    if (rows.length > MAX_STOCKS) throw new Error('最多可保存 12 种股票。');
    for (const row of rows) {
      const symbol = row.symbol.trim().toUpperCase(), shares = row.shares.trim();
      if (!symbol && !shares) continue;
      if (!SYMBOL.test(symbol)) throw new Error('请输入有效的美股代码，例如 NVDA。');
      if (!SHARE.test(shares)) throw new Error(symbol + ' 股数须为大于或等于 0 的数字，最多 8 位小数。');
      if (Number(shares) === 0) continue;
      if (symbols.has(symbol)) throw new Error('请合并重复的股票代码 ' + symbol + '。');
      symbols.add(symbol);
      stocks.push({ symbol, shares });
    }
    const cleanCash = { USD: cash.USD.trim(), HKD: cash.HKD.trim() };
    if (Object.values(cleanCash).some(amount => !CASH.test(amount))) throw new Error('现金余额须为大于或等于 0 的数字，最多两位小数。');
    return { stocks, cash: cleanCash };
  }

  function valid(payload) {
    return payload && Number.isSafeInteger(payload.revision) && payload.revision >= 0 &&
      payload.holdings && Array.isArray(payload.holdings.stocks) && payload.holdings.cash &&
      payload.totals && typeof payload.totals.complete === 'boolean' &&
      Array.isArray(payload.positions) && payload.fx;
  }

  function composition(positions) {
    const values = { crypto: 0, stock: 0, cash: 0 };
    for (const line of positions) {
      if (!line || !Object.hasOwn(values, line.category)) continue;
      const amount = asNumber(line.usd);
      if (amount > 0) values[line.category] += amount;
    }
    const total = Object.values(values).reduce((sum, value) => sum + value, 0);
    const groups = Object.entries(GROUPS).map(([key, group]) => ({
      ...group, key, share: total > 0 ? values[key] / total * 100 : null,
    }));
    return { groups, total };
  }

  function statusFor(data) {
    if (!data.totals.complete) return { key: 'partial', label: '估值未齐' };
    if (data.fx.status !== 'fresh' || data.positions.some(line => line?.status !== 'fresh')) return { key: 'stale', label: '含缓存行情' };
    return { key: 'fresh', label: '估值已更新' };
  }

  function chartLabel(status) {
    return Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : STATUS_LABELS.unavailable;
  }

  function dateLabel(value) {
    if (!value) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const time = format.beijing(value);
    return time === '—' ? '' : time + ' 北京时间';
  }

  function rowHTML(item, eligibleTotal) {
    const usd = asNumber(item.usd);
    const quantity = present(item.quantity) ? format.quantity(item.quantity) + (item.unit ? ' ' + item.unit : '') : '—';
    const priceDetails = [chartLabel(item.status), item.source, dateLabel(item.as_of)].filter(Boolean).join(' · ');
    const label = item.label || item.symbol || GROUPS[item.category].label;
    const symbol = item.symbol && item.symbol !== label ? ' · ' + item.symbol : '';
    const share = usd !== null && usd >= 0 && eligibleTotal > 0 ? shareLabel(usd / eligibleTotal * 100) : '—';
    const number = format.money(item.price_usd);
    const mark = item.status === 'fresh' ? '' : '<span class="nw-row-status">' + escape(chartLabel(item.status)) + '</span>';
    return '<tr>' +
      '<th scope="row" title="' + escape(priceDetails) + '"><strong>' + escape(label) + '</strong><small>' + escape(GROUPS[item.category].label + symbol) + '</small></th>' +
      '<td>' + escape(quantity) + '</td>' +
      '<td class="nw-unit-col" title="' + escape(priceDetails) + '">' + escape(number) + '</td>' +
      '<td title="' + escape(priceDetails) + '"><strong>' + escape(format.money(item.usd)) + '</strong><small>' + escape(format.money(item.cny, 'cny')) + ' ' + mark + '</small></td>' +
      '<td class="nw-weight-col">' + escape(share) + '</td></tr>';
  }

  function mount(root, document) {
    const get = id => document.getElementById(id);
    const panel = get('portfolioPage');
    if (!panel || panel.__netWorthController) return panel?.__netWorthController || null;
    const editor = get('nw-editor'), editorRows = get('nw-stock-inputs');
    const refreshButton = get('nw-refresh'), editButton = get('nw-edit'), saveButton = get('nw-save');
    const closeButton = get('nw-close'), reloadButton = get('nw-reload-holdings'), addButton = get('nw-add-stock');
    const amountInputs = { USD: get('nw-cash-usd'), HKD: get('nw-cash-hkd') };
    const local = /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(root.location.hostname);
    let snapshot = null, read = null, timer = null, writing = false, disposed = false, revision = null, conflict = false;

    const active = () => !disposed && !panel.hidden && !document.hidden;
    const text = (id, value) => { get(id).textContent = value; };
    function notice(id, message, error = false) {
      const target = get(id);
      target.textContent = message;
      target.dataset.error = String(error);
    }
    function clearTimer() {
      if (timer !== null) root.clearTimeout(timer);
      timer = null;
    }
    function schedule() {
      clearTimer();
      if (active() && !writing) timer = root.setTimeout(load, REFRESH_MS);
    }
    function render(data) {
      snapshot = data;
      const positions = data.positions.filter(line => line && Object.hasOwn(GROUPS, line.category));
      const { groups, total } = composition(positions);
      const health = statusFor(data), healthNode = get('nw-health');
      healthNode.textContent = health.label;
      healthNode.dataset.state = health.key;
      text('nw-valuation-title', data.totals.complete ? '组合总值' : '已估值资产');
      text('nw-usd', format.money(data.totals.usd));
      text('nw-cny', format.money(data.totals.cny, 'cny'));
      text('nw-as-of', dateLabel(data.as_of) ? '汇总于 ' + dateLabel(data.as_of) : '');
      const rate = data.fx.usd_cny;
      text('nw-fx', present(rate) ? '1 USD ≈ ' + format.exact(rate,4) + ' CNY' : '美元兑人民币汇率待更新');
      get('nw-fx').title = [
        data.fx.source,
        dateLabel(data.fx.as_of),
        present(data.fx.usd_hkd) && '1 USD ≈ ' + format.exact(data.fx.usd_hkd,4) + ' HKD',
      ].filter(Boolean).join(' · ');
      let boundary = 0;
      const slices = [];
      for (const group of groups) if (group.share > 0) {
        const start = boundary;
        boundary += group.share;
        slices.push(group.color + ' ' + start + '% ' + Math.min(100,boundary) + '%');
      }
      const donut = get('nw-donut');
      donut.style.setProperty('--nw-slices', slices.length ? 'conic-gradient(' + slices.join(',') + ')' : 'var(--nw-track)');
      donut.setAttribute('aria-label', total > 0 ? groups.map(group => group.label + ' ' + shareLabel(group.share)).join('，') : '暂无可估值资产');
      get('nw-legend').innerHTML = groups.map(group =>
        '<li><i style="--nw-swatch:' + group.color + '"></i><span>' + group.label + '</span><strong>' + escape(group.share === null ? '—' : shareLabel(group.share)) + '</strong></li>').join('');
      text('nw-count', positions.length ? positions.length + ' 项' : '');
      get('nw-positions').innerHTML = positions.length ? positions.map(item => rowHTML(item,total)).join('') :
        '<tr><td colspan="5" class="nw-empty">暂无持仓，点击「编辑持仓」添加。</td></tr>';
      editButton.disabled = false;
    }

    async function getSnapshot(signal) {
      const response = await root.fetch(ENDPOINT, { cache: 'no-store', signal });
      if (!response.ok) throw Object.assign(new Error('无法读取总资产。'), { status: response.status });
      const payload = await response.json();
      if (!valid(payload)) throw new Error('无法读取总资产。');
      return payload;
    }

    async function load() {
      if (!active() || writing || read) return;
      clearTimer();
      const request = new root.AbortController();
      read = request;
      refreshButton.disabled = true;
      const timeout = root.setTimeout(() => request.abort(), TIMEOUT_MS);
      try {
        const payload = await getSnapshot(request.signal);
        if (read !== request || disposed) return;
        render(payload);
        notice('nw-status','');
        get('nw-cloud-link').hidden = true;
        return payload;
      } catch (error) {
        if (read !== request || disposed) return;
        const health = get('nw-health');
        health.textContent = snapshot ? '同步延迟' : '无法连接';
        health.dataset.state = 'stale';
        if (local && [404,405].includes(error.status)) {
          notice('nw-status','总资产持仓保存在云端。');
          get('nw-cloud-link').hidden = false;
        } else {
          notice('nw-status',snapshot ? '估值同步失败，当前显示上次读取结果。' : '暂时无法读取资产，请刷新重试。',true);
        }
      } finally {
        root.clearTimeout(timeout);
        if (read === request) {
          read = null;
          refreshButton.disabled = false;
          schedule();
        }
      }
    }

    function addRow(row = {}, focus = false) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td><input data-stock-field="symbol" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="10" aria-label="美股代码" placeholder="例如 NVDA"></td>' +
        '<td><input data-stock-field="shares" type="text" inputmode="decimal" maxlength="17" aria-label="持仓股数" placeholder="0"></td>' +
        '<td><button type="button" data-stock-remove aria-label="移除此股票">移除</button></td>';
      const symbol = tr.querySelector('[data-stock-field="symbol"]');
      symbol.value = row.symbol ?? '';
      tr.querySelector('[data-stock-field="shares"]').value = row.shares ?? '';
      editorRows.appendChild(tr);
      addButton.disabled = editorRows.rows.length >= MAX_STOCKS;
      if (focus) symbol.focus();
    }

    function fillEditor(data) {
      revision = data.revision;
      conflict = false;
      editorRows.replaceChildren();
      for (const row of data.holdings.stocks) addRow(row);
      if (!editorRows.rows.length) addRow();
      for (const [currency,input] of Object.entries(amountInputs)) input.value = data.holdings.cash[currency] ?? '0';
      notice('nw-form-status','');
      reloadButton.hidden = true;
      saveButton.disabled = false;
    }

    function edit() {
      if (!snapshot || editor.open || writing) return;
      fillEditor(snapshot);
      editor.showModal();
    }

    async function save(event) {
      event.preventDefault();
      if (!editor.open || writing || conflict) return;
      const rows = Array.from(editorRows.rows, row => ({
        symbol: row.querySelector('[data-stock-field="symbol"]').value,
        shares: row.querySelector('[data-stock-field="shares"]').value,
      }));
      let holdings;
      try { holdings = draftHoldings(rows, { USD: amountInputs.USD.value, HKD: amountInputs.HKD.value }); }
      catch (error) { notice('nw-form-status',error.message,true); return; }
      writing = true;
      clearTimer();
      read?.abort();
      read = null;
      refreshButton.disabled = closeButton.disabled = saveButton.disabled = true;
      const draftFields = Array.from(editor.querySelectorAll('input, [data-stock-remove]'));
      for (const field of draftFields) field.disabled = true;
      addButton.disabled = true;
      notice('nw-form-status','正在保存…');
      try {
        const response = await root.fetch(ENDPOINT, {
          method: 'PUT', cache: 'no-store', signal: root.AbortSignal.timeout(TIMEOUT_MS),
          headers: { 'Content-Type': 'application/json', 'X-Terminal-Request': '1' },
          body: JSON.stringify({ revision, holdings }),
        });
        if (response.status === 409) {
          conflict = true;
          reloadButton.hidden = false;
          notice('nw-form-status','持仓已在其他窗口更新。草稿已保留，载入最新持仓后可重新编辑。',true);
          return;
        }
        if (!response.ok) throw new Error('save');
        const payload = await response.json();
        if (!valid(payload)) throw new Error('save');
        render(payload);
        if (editor.open) editor.close();
        notice('nw-status','持仓已保存。');
      } catch {
        notice('nw-form-status','保存暂未确认。可以重试，或刷新后查看已保存的数据。',true);
      } finally {
        writing = false;
        closeButton.disabled = refreshButton.disabled = false;
        for (const field of draftFields) field.disabled = false;
        addButton.disabled = editorRows.rows.length >= MAX_STOCKS;
        saveButton.disabled = conflict;
        schedule();
      }
    }

    async function reloadHoldings() {
      reloadButton.disabled = true;
      const previous = revision;
      const latest = await load();
      if (latest && latest.revision !== previous && editor.open) fillEditor(latest);
      else if (editor.open) notice('nw-form-status','仍无法读取较新的版本，草稿已保留。',true);
      reloadButton.disabled = false;
    }

    const events = [
      [root,'hashchange',visibility], [document,'visibilitychange',visibility],
      [refreshButton,'click',load], [editButton,'click',edit], [get('nw-form'),'submit',save],
      [reloadButton,'click',reloadHoldings],
      [closeButton,'click',() => { if (!writing) editor.close(); }],
      [addButton,'click',() => addRow({},true)],
      [editorRows,'click',event => {
        const button = event.target.closest('[data-stock-remove]');
        if (!button || writing) return;
        button.closest('tr').remove();
        addButton.disabled = false;
        addButton.focus();
      }],
      [editor,'cancel',event => { if (writing) event.preventDefault(); }],
    ];
    function visibility() {
      if (active()) load();
      else {
        clearTimer();
        if (panel.hidden && editor.open && !writing) editor.close();
      }
    }
    for (const [target,type,handler] of events) target.addEventListener(type,handler);
    const controller = { refresh: load, destroy() {
      disposed = true;
      clearTimer();
      read?.abort();
      read = null;
      for (const [target,type,handler] of events) target.removeEventListener(type,handler);
      panel.__netWorthController = null;
    } };
    panel.__netWorthController = controller;
    visibility();
    return controller;
  }

  return { draftHoldings, composition, statusFor, dateLabel, valid, mount };
});
