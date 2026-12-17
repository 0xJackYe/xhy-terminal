"use strict";

(() => {
  const $ = id => document.getElementById("cal-" + id);
  const {today, info} = window.XhyCalendarDays;
  const demo = new URLSearchParams(location.search).has("demo");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  const quiet = "无社交媒体日";
  const weeks = "日一二三四五六";
  const empty = {revision: 0, tasks: [], special: ""};
  const months = new Map(), drafts = new Map();
  const monthOf = date => date.slice(0, 7);
  const current = date => months.get(monthOf(date))?.[date] || empty;
  const dayName = date => Number(date.slice(5, 7)) + " 月 " + Number(date.slice(8)) + " 日";
  const dayNumber = date => Number(date.slice(8));
  const valid = date => date >= "1901-01-01" && date <= "2099-12-31";
  const shift = (date, days) => new Date(Date.parse(date + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
  const label = (date, data) => dayName(date) + " 周" + weeks[data.weekday];
  const events = (data, plan) => [
    ...(plan.special ? [plan.special] : []), ...data.festivals,
    ...(data.saturday ? [quiet] : []),
  ];
  const node = (tag, name = "", content = "") => {
    const el = document.createElement(tag);
    el.className = name;
    el.textContent = content;
    return el;
  };
  const button = (name, text, fn) => {
    const el = node("button", name, text);
    el.type = "button";
    el.addEventListener("click", fn);
    return el;
  };
  let now = today(), selected = now, loading = false, saving = false, loadError = "";
  let loadID = 0, editor = null, unconfirmed = "";
  const dialog = $("dialog"), sheet = $("sheet");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let flight = null, closing = false;
  const activeCell = () => $("grid").querySelector('[aria-pressed="true"]');
  const enabled = () => !loading && !saving && !loadError;
  const setText = (id, text) => { $(id).textContent = text; };

  async function request(path, options = {}) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 12000);
    try {
      const response = await fetch(path, {cache: "no-store", signal: abort.signal, ...options});
      const body = await response.json();
      if (!response.ok) throw Object.assign(new Error(body.error), {status: response.status});
      return body;
    } finally { clearTimeout(timer); }
  }

  async function loadMonth(month) {
    if (demo) return months.get(month) || {};
    const value = await request("/api/calendar?month=" + month);
    if (value?.month !== month || !value.days || typeof value.days !== "object") throw new Error();
    return value.days;
  }

  function syncControls() {
    const disabled = !enabled();
    const full = current(selected).tasks.length >= 50;
    $("sheet-close").disabled = saving;
    $("special").disabled = disabled;
    $("input").disabled = disabled || full;
    $("input").placeholder = full ? "当天已有 50 项活动" : "添加一项活动…";
    $("add").querySelector("button").disabled = disabled || full;
    for (const control of $("tasks").querySelectorAll("button, input")) control.disabled = disabled;
    for (const control of $("edit").elements) control.disabled = saving;
    if (editor?.conflict) $("submit").disabled = $("remove").disabled = true;
    $("close").disabled = saving || Boolean(editor?.waiting);
    $("sync").textContent = saving ? "正在保存…" : loading ? "正在读取…" : loadError ? "未同步" :
      unconfirmed === selected ? "未确认保存" : demo ? "预览 · 不保存" : local ? "本机保存" : "云端已同步";
    $("sync").dataset.error = String(Boolean(loadError) || unconfirmed === selected);
    $("sheet-sync").dataset.error = $("sync").dataset.error;
    setText("sheet-sync", $("sync").textContent);
  }

  function renderGrid() {
    const month = monthOf(selected);
    const first = month + "-01", start = shift(first, -(info(first).weekday + 6) % 7);
    const length = new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)), 0)).getUTCDate();
    const rows = Math.ceil(((info(first).weekday + 6) % 7 + length) / 7);
    const grid = $("grid");
    const focused = grid.contains(document.activeElement);
    $("prev").disabled = month === "1901-01";
    $("next").disabled = month === "2099-12";
    setText("heading", first.slice(0, 4) + " 年 " + Number(first.slice(5, 7)) + " 月");
    grid.style.setProperty("--cal-rows", rows);
    grid.classList.toggle("six-weeks", rows === 6);
    const cells = [];
    let total = 0, done = 0;
    for (let i = 0; i < rows * 7; i++) {
      const date = shift(start, i), outside = monthOf(date) !== month;
      if (!valid(date)) { cells.push(node("span", "cal-cell")); continue; }
      const data = info(date), plan = current(date);
      const pending = plan.tasks.filter(t => !t.done);
      const cell = button("cal-cell", "", () => openSheet(date, cell));
      cell.setAttribute("aria-haspopup", "dialog");
      cell.setAttribute("aria-controls", "cal-sheet");
      cell.dataset.date = date;
      cell.classList.toggle("outside", outside);
      cell.classList.toggle("weekend", data.weekday === 0 || data.saturday);
      cell.setAttribute("aria-pressed", String(date === selected));
      cell.tabIndex = date === selected ? 0 : -1;
      if (date === now) cell.setAttribute("aria-current", "date");
      const names = events(data, plan);
      const description = [label(date, data), "农历" + data.lunarFull, data.rest, ...names, ...plan.tasks.map(t => t.text)].filter(Boolean);
      cell.setAttribute("aria-label", description.join("，"));
      cell.title = description.join(" · ");
      const top = node("span", "cal-cell-top");
      top.append(node("span", "cal-num", dayNumber(date)));
      if (data.rest) top.append(node("span", "cal-rest " + (data.rest === "休" ? "rest" : "work"), data.rest));
      const lunar = node("span", "cal-lunar" + (data.festivals.length ? " festival" : ""), data.festivals[0] || data.lunar);
      cell.append(top, lunar);
      if (data.saturday) cell.append(node("span", "cal-saturday", quiet));
      if (!outside) {
        if (plan.special) cell.append(node("span", "cal-personal", plan.special));

        if (plan.tasks.length) {
          total += plan.tasks.length;
          done += plan.tasks.length - pending.length;
          const preview = node("span", "cal-preview" + (!pending.length ? " finished" : ""));
          preview.append(node("span", "", pending[0]?.text || "已完成"));
          cell.append(preview);
          top.append(node("span", "cal-badge" + (!pending.length ? " finished" : ""), pending.length || "✓"));
        }
      }
      cells.push(cell);
    }
    grid.replaceChildren(...cells);
    setText("month-total", loadError || loading ? "" : "本月完成 " + done + " / " + total);
    if (focused) grid.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  }

  function renderEvents(container, data, plan) {
    container.replaceChildren();
    if (plan.special) container.append(node("span", "cal-personal", plan.special));
    for (const title of data.festivals) container.append(node("span", "cal-festival", title));
    if (data.saturday) container.append(node("span", "cal-saturday", quiet));
    if (data.rest) container.append(node("span", "cal-workday", data.rest === "休" ? "放假" : "调休上班"));
  }

  function renderUpcoming() {
    const list = $("upcoming").querySelector("div");
    list.replaceChildren();
    for (let i = 1; i <= 31 && list.children.length < 3; i++) {
      const date = shift(selected, i);
      if (!valid(date)) break;
      const data = info(date), plan = current(date);
      const names = events(data, plan);
      const next = plan.tasks.find(t => !t.done);
      if (next) names.push(next.text);
      if (!names.length) continue;
      const row = button("", "", () => selectDay(date));
      row.append(node("time", "", date.slice(5).replace("-", "/") + "  周" + weeks[data.weekday]),
        node("span", names[0] === quiet ? "cal-saturday" : "", names.join(" · ")));
      row.title = names.join(" · ");
      list.append(row);
    }
    $("upcoming").hidden = !list.children.length;
  }

  function renderAgenda() {
    const data = info(selected), plan = current(selected);
    $("day").replaceChildren(node("span", "", dayName(selected)), node("small", "", "周" + weeks[data.weekday]));
    setText("lunar", "农历" + data.lunarFull + (selected === now ? " · 今天" : ""));
    setText("special", plan.special ? "编辑特殊日" : "＋ 特殊日");
    renderEvents($("events"), data, plan);
    setText("count", plan.tasks.length ? plan.tasks.filter(t => t.done).length + " / " + plan.tasks.length : "");
    setText("sheet-title", dayName(selected) + " · 周" + weeks[data.weekday]);
    setText("stamp-week", "周" + weeks[data.weekday]);
    setText("stamp-day", dayNumber(selected));
    setText("sheet-lunar", selected.slice(0,4) + " 年 · 农历" + data.lunarFull);
    if (selected === now) $("sheet-lunar").append(node("span", "cal-today-note", " · 今天"));
    setText("sheet-count", $("count").textContent);
    renderEvents($("sheet-events"), data, plan);
    const previews = plan.tasks.map(task => node("li", task.done ? "finished" : "", task.text));
    if (!previews.length) previews.push(node("li", "cal-empty", loadError || (loading ? "正在读取…" : "还没有安排")));
    $("preview-list").replaceChildren(...previews);
    const children = plan.tasks.map(task => {
      const row = node("li", task.done ? "finished" : "");
      const check = node("input");
      check.type = "checkbox";
      check.checked = task.done;
      check.setAttribute("aria-label", (task.done ? "恢复活动 " : "完成活动 ") + task.text);
      check.addEventListener("change", () => save({...plan, tasks:plan.tasks.map(t => t.id === task.id ? {...t, done: !t.done} : t)}));
      const edit = button("cal-task-edit", task.text, () => editItem(task));
      edit.title = "编辑或删除计划";
      const more = button("cal-more", "···", () => editItem(task));
      more.setAttribute("aria-label", "编辑或删除 " + task.text);
      row.append(check, edit, more);
      return row;
    });
    if (!children.length && !loadError && !loading) children.push(node("li", "cal-empty", "还没有安排"));
    $("tasks").replaceChildren(...children);
    if (unconfirmed === selected && !$("feedback").textContent) {
      $("feedback").replaceChildren("未确认保存结果。", button("", "重新读取", reload));
    }
    if (loadError) {
      $("feedback").replaceChildren(loadError, button("", "重新读取", reload));
    }
    renderUpcoming();
    syncControls();
  }

  function render() { renderGrid(); renderAgenda(); }

  async function reload() {
    if (saving) return;
    const month = monthOf(selected), id = ++loadID;
    loading = true;
    loadError = "";
    setText("feedback", "");
    render();
    try {
      const days = await loadMonth(month);
      if (id !== loadID) return;
      months.set(month, days);
      if (monthOf(unconfirmed) === month) unconfirmed = "";
    } catch (error) {
      if (id !== loadID) return;
      loadError = error.status === 401 ? "请重新登录终端。" : "暂时无法同步计划。";
    }
    if (id !== loadID) return;
    loading = false;
    render();
    // Later dates in the next month can appear in the upcoming list.
    const next = monthOf(shift(month + "-28", 7));
    if (!loadError && next <= "2099-12") {
      loadMonth(next).then(days => {
        if (id === loadID) { months.set(next, days); renderUpcoming(); }
      }).catch(() => { /* The current month remains usable. */ });
    }
  }

  function selectDay(date, refresh = false) {
    if (!valid(date) || saving) return;
    const changeMonth = monthOf(date) !== monthOf(selected);
    selected = date;
    $("input").value = drafts.get(date) || "";
    setText("feedback", "");
    if (changeMonth || refresh) reload();
    else render();
  }
  // Measure the actual date cell and the laid-out sheet. A clipped lower edge
  // keeps the paper inside the cell until it lifts out into the foreground.
  function animateSheet(origin, back) {
    if (reduceMotion.matches || !sheet.animate || !origin?.width) return null;
    const box = sheet.getBoundingClientRect();
    const dx = origin.left + origin.width / 2 - box.left - box.width / 2;
    const dy = origin.top + origin.height / 2 - box.top - box.height / 2;
    const scale = Math.min(.38, origin.width * .9 / box.width, origin.height * 1.15 / box.height);
    const turn = dx > 0 ? 4 : -4;
    const lift = Math.min(54, origin.height * .52, origin.top * .45);
    const folded = {transform:"translate3d(" + dx + "px," + dy + "px,0) scale(" + scale + ") rotate(" + turn + "deg)",
      clipPath:"inset(0 0 54% round 24px)", opacity:.16};
    const raised = {transform:"translate3d(" + dx*.91 + "px," + (dy*.91-lift) + "px,0) scale(" + scale*1.34 + ") rotate(" + turn*.65 + "deg)",
      clipPath:"inset(0 0 8% round 24px)", opacity:1};
    const flat = {transform:"translate3d(0,0,0) scale(1) rotate(0deg)", clipPath:"inset(0 0 0 round 24px)", opacity:1};
    const frames = back
      ? [{...flat,easing:"cubic-bezier(.45,0,.74,.38)"},{...raised,offset:.76},folded]
      : [{...folded,easing:"ease-out"},{...raised,offset:.19,easing:"cubic-bezier(.24,.75,.24,1)"},
         {...flat,transform:"translate3d(0,-3px,0) scale(1.009) rotate(0deg)",offset:.82,easing:"ease-out"},flat];
    return sheet.animate(frames, {duration:back ? 300 : 510});
  }

  function openSheet(date, cell) {
    if (sheet.open || closing || saving || dialog.open) return;
    const from = cell.getBoundingClientRect();
    selectDay(date);
    sheet.classList.remove("leaving");
    sheet.showModal();
    sheet.scrollTop = $("tasks").scrollTop = 0;
    flight = animateSheet(from, false);
    if (matchMedia("(pointer:fine)").matches && !$("input").disabled) $("input").focus({preventScroll:true});
  }

  async function closeSheet() {
    if (!sheet.open || saving || closing || dialog.open) return;
    closing = true;
    sheet.classList.add("leaving");
    sheet.inert = true;
    if (flight?.playState === "running" && !reduceMotion.matches) {
      flight.reverse();
    } else {
      flight = animateSheet(activeCell()?.getBoundingClientRect(), true);
    }
    await flight?.finished.catch(() => {});
    sheet.close();
    sheet.inert = false;
    closing = false;
    flight = null;
    activeCell()?.focus({preventScroll:true});
    checkDate();
  }

  $("sheet-close").onclick = closeSheet;
  sheet.oncancel = event => { event.preventDefault(); closeSheet(); };
  sheet.onclick = event => {
    if (event.target !== sheet) return;
    const box = sheet.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) closeSheet();
  };
  window.addEventListener("hashchange", () => {
    if (location.hash === "#calendar") return;
    if (dialog.open) dialog.close();
    if (sheet.open) { flight?.cancel(); sheet.close(); }
  });

  function stepMonth(delta) {
    const date = new Date(monthOf(selected) + "-01T00:00:00Z");
    date.setUTCMonth(date.getUTCMonth() + delta);
    const last = new Date(date);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    date.setUTCDate(Math.min(dayNumber(selected), last.getUTCDate()));
    selectDay(date.toISOString().slice(0, 10));
  }

  async function save(plan, adding = false) {
    if (!enabled()) return;
    const date = selected;
    const payload = {date, revision: plan.revision, special: plan.special, tasks: plan.tasks};
    saving = true;
    syncControls();
    setText("feedback", "");
    setText("modal-error", "");
    try {
      const saved = demo ? {...payload, revision: plan.revision + 1} :
        await request("/api/calendar", {method: "PUT", headers: {"Content-Type": "application/json", "X-Terminal-Request": "1"}, body: JSON.stringify(payload)});
      if (saved.date !== date || saved.revision !== plan.revision + 1) throw new Error();
      months.get(monthOf(date))[date] = saved;
      if (unconfirmed === date) unconfirmed = "";
      if (adding) { drafts.delete(date); $("input").value = ""; }
      if (editor) { editor = null; dialog.close(); }
    } catch (error) {
      if (error.status === 409) {
        if (editor) { editor.conflict = true; editor.waiting = true; }
        saving = false;
        await reload();
        const conflict = "其他页面已修改这一天，请核对最新内容后重试。";
        if (editor) {
          editor.waiting = false;
          setText("modal-error", conflict + "可以复制草稿后关闭。");
        } else if (!loadError) setText("feedback", conflict);
        return;
      }
      const reason = error.status === 401 ? "请重新登录后再试。" :
        error.status === 400 ? "请检查文字内容和长度。" : "未确认保存结果，请检查网络后重新读取。";
      const warning = editor ? $("modal-error") : $("feedback");
      warning.replaceChildren(reason);
      if (!error.status || error.status >= 500) {
        unconfirmed = date;
        if (!editor) warning.append(button("", "重新读取", reload));
      }
    } finally {
      saving = false;
      render();
      if (adding && sheet.open) { $("input").focus(); $("tasks").scrollTop = $("tasks").scrollHeight; }
    }
  }

  function editItem(task = null) {
    if (!enabled()) return;
    const plan = current(selected);
    dialog.classList.remove("brief");
    editor = {task, plan};
    $("summary").hidden = true;
    $("edit").hidden = false;
    setText("modal-title", task ? "编辑活动" : plan.special ? "编辑特殊日" : "添加特殊日");
    setText("label", dayName(selected) + (task ? " · 活动内容" : " · 当天会在提醒中显示"));
    $("value").maxLength = task ? 200 : 40;
    $("value").placeholder = task ? "输入活动" : "例如，生日或纪念日";
    $("value").value = task?.text || plan.special;
    $("remove").hidden = !task && !plan.special;
    setText("modal-error", "");
    syncControls();
    dialog.showModal();
    $("value").focus();
    $("value").select();
  }

  function commitEdit(remove) {
    if (!editor || $("submit").disabled) return;
    const value = $("value").value.trim(), {plan, task} = editor;
    if (!remove && !value) { $("value").focus(); return; }
    if (!task) return save({...plan, special: remove ? "" : value});
    const tasks = remove ? plan.tasks.filter(t => t.id !== task.id) :
      plan.tasks.map(t => t.id === task.id ? {...t, text: value} : t);
    return save({...plan, tasks});
  }

  async function showBrief() {
    if (saving) return;
    const date = today(), data = info(date), block = $("summary");
    editor = null;
    dialog.classList.add("brief");
    $("edit").hidden = true;
    block.hidden = false;
    setText("modal-title", "今日提醒");
    const content = node("div");
    content.append(node("p", "cal-brief-date", label(date, data) + " · 农历" + data.lunarFull));
    const notices = node("div", "cal-notices"), tasks = node("div", "cal-brief-plans", "正在读取计划…");
    renderEvents(notices, data, empty);
    content.append(notices, tasks, button("button button-primary", "查看今天", () => { dialog.close(); selectDay(date, true); }));
    block.replaceChildren(content);
    dialog.showModal();
    try {
      const plan = (await loadMonth(monthOf(date)))[date] || empty;
      renderEvents(notices, data, plan);
      const pending = plan.tasks.filter(t => !t.done);
      tasks.replaceChildren(...pending.map(task => node("p", "", task.text)));
      if (!pending.length) tasks.textContent = plan.tasks.length ? "今天的计划已全部完成" : "今天还没有安排";
    } catch { tasks.textContent = "暂时无法同步今日计划"; }
  }

  $("prev").onclick = () => stepMonth(-1);
  $("next").onclick = () => stepMonth(1);
  $("today").onclick = () => selectDay(today(), true);
  $("grid").onkeydown = event => {
    const delta = {ArrowRight: 1, ArrowLeft: -1, ArrowDown: 7, ArrowUp: -7}[event.key];
    if (!delta || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    selectDay(shift(selected, delta));
  };
  $("input").oninput = () => drafts.set(selected, $("input").value);
  $("add").onsubmit = event => {
    event.preventDefault();
    const text = $("input").value.trim(), plan = current(selected);
    if (text && plan.tasks.length < 50) save({...plan, tasks: [...plan.tasks, {id: crypto.randomUUID(), text, done: false}]}, true);
  };
  $("brief").onclick = showBrief;
  $("special").onclick = () => editItem();
  $("edit").onsubmit = event => { event.preventDefault(); commitEdit(false); };
  $("remove").onclick = () => commitEdit(true);
  $("close").onclick = $("cancel").onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target !== dialog || !dialog.classList.contains("brief")) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  };
  dialog.oncancel = event => { if (saving || editor?.waiting) event.preventDefault(); };
  dialog.onclose = () => { editor = null; };
  function checkDate(refresh = false) {
    if (sheet.open || dialog.open || saving || document.hidden || document.getElementById("calendar-view").hidden) return;
    const date = today();
    const changed = now !== date;
    if (changed && selected === now && !drafts.get(selected)) {
      selected = date;
      $("input").value = drafts.get(date) || "";
    }
    now = date;
    if (changed || refresh) reload();
  }
  setInterval(() => checkDate(), 30000);
  document.addEventListener("visibilitychange", () => checkDate(true));
  window.XhyCalendar = {open: () => checkDate(true)};
})();
