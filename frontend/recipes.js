"use strict";
(() => {
  const $ = id => document.getElementById("recipe-" + id);
  const view = document.getElementById("recipes-view");
  const demo = new URLSearchParams(location.search).has("demo");
  const categories = [
    ["breakfast", "早餐", "M3 17h18M5 21h14M6 17a6 6 0 0 1 12 0M12 3v4M3.5 8.5l2 2m15-2-2 2"],
    ["main", "午餐或晚餐", "M2 11h20a10 9 0 0 1-20 0ZM8 21h8M7 8c-2-2 2-3 0-5m5 5c-2-2 2-3 0-5m5 5c-2-2 2-3 0-5"]
  ];
  const storage = {synced:"本机和云端已同步",cloud:"已保存到云端",local:"已保存到本机",offline:"云端暂不可用，当前为本机只读副本",demo:"预览 · 不保存"};
  let saved = null, items = [], editing = null, saving = false, loading = false, changes = 0;
  const canChange = () => saved && saved.storage !== "offline" && !loading;
  const node = (tag, className, label) => {
    const el = document.createElement(tag);
    el.className = className;
    if (label !== undefined) el.textContent = label;
    return el;
  };
  function icon(path) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const art = document.createElementNS(svg.namespaceURI,"path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    art.setAttribute("d",path);
    svg.append(art);
    return svg;
  }
  function status(message, warning = false) {
    $("status").textContent = message;
    $("status").classList.toggle("recipe-warning", warning);
  }
  function controls() {
    $("reload").disabled = saving || loading;
    $("reload").setAttribute("aria-busy", String(loading));
    $("add").disabled = !canChange() || saving || items.length >= 250;
    for (const button of $("board").querySelectorAll("button")) {
      button.disabled = !canChange() || (saving && button.classList.contains("recipe-edit"));
    }
    for (const input of $("board").querySelectorAll("input")) input.disabled = !canChange();
  }
  function counts() {
    $("count").textContent = items.length + " 项 · 已选 " + items.filter(item => item.checked).length;
    for (const [meal] of categories) {
      const group = items.filter(item => item.meal === meal);
      const n = group.filter(item => item.checked).length;
      const all = group.length && n === group.length;
      $(meal + "-count").textContent = n + " / " + group.length;
      const button = $(meal + "-toggle");
      button.hidden = !group.length;
      button.textContent = all ? "取消全选" : "全选";
    }
  }
  function render() {
    $("board").replaceChildren();
    for (const [meal,title,path] of categories) {
      const section = node("article", "recipe-group");
      const head = node("header","recipe-group-head");
      const amount = node("span","recipe-amount");
      amount.id = "recipe-" + meal + "-count";
      const all = node("button", "recipe-minor");
      all.type = "button";
      all.id = "recipe-" + meal + "-toggle";
      all.onclick = () => {
        const check = items.some(item => item.meal === meal && !item.checked);
        for (const item of items) if (item.meal === meal) item.checked = check;
        for (const input of section.querySelectorAll("input")) input.checked = check;
        commit();
      };
      head.append(icon(path), node("h3","",title), amount, all);
      section.append(head);
      const group = items.filter(item => item.meal === meal);
      if (!group.length) section.append(node("p","recipe-empty","暂无菜品"));
      for (const item of group) {
        const row = node("div","recipe-row");
        const label = node("label","");
        const box = node("input","");
        box.type = "checkbox";
        box.checked = item.checked;
        box.onchange = () => { item.checked = box.checked; commit(); };
        label.append(box, node("span","recipe-name",item.name));
        if (item.ingredients) {
          const details = node("small","recipe-ingredients",item.ingredients);
          details.id = "recipe-detail-" + item.id;
          box.setAttribute("aria-label",item.name);
          box.setAttribute("aria-describedby",details.id);
          label.append(details);
        }
        const edit = node("button","recipe-edit icon-button");
        edit.type = "button";
        edit.setAttribute("aria-label","编辑" + item.name);
        edit.title = "编辑菜品";
        edit.append(icon("M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1ZM14 6l4 4"));
        edit.onclick = () => showEditor(item);
        row.append(label, edit);
        section.append(row);
      }
      $("board").append(section);
    }
    counts();
    controls();
  }

  async function request(payload) {
    if (demo) {
      if (!payload) return saved || {revision:0,items:[],storage:"demo"};
      return {revision:payload.revision+1,items:structuredClone(payload.items),storage:"demo"};
    }
    const options = {cache:"no-store", signal:AbortSignal.timeout(15000)};
    if (payload) Object.assign(options, {method:"PUT",headers:{"Content-Type":"application/json","X-Terminal-Request":"1"},body:JSON.stringify(payload)});
    const response = await fetch("/api/recipes",options);
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error),{status:response.status});
    if (!Number.isSafeInteger(data.revision) || !Array.isArray(data.items) || !Object.hasOwn(storage,data.storage)) throw new Error();
    return data;
  }

  async function open(note = "") {
    if (loading || saving || $("dialog").open) return;
    loading = true;
    controls();
    status("正在读取食谱…");
    try {
      saved = await request();
      items = structuredClone(saved.items);
      render();
      status(note || storage[saved.storage], Boolean(note) || saved.storage === "offline");
    } catch (error) {
      if (saved) saved.storage = "offline";
      status(error.status === 401 ? "请重新登录后刷新食谱。" : "食谱读取失败，请刷新重试。" + (saved ? " 当前仅供查看。" : ""),true);
    } finally {
      loading = false;
      controls();
    }
  }

  // Keep fast checkbox changes responsive. Only one revision can be in flight.
  async function commit(redraw = false) {
    changes++;
    if (redraw) render(); else counts();
    if (saving) return;
    saving = true;
    controls();
    status("正在保存…");
    try {
      let sent;
      do {
        sent = changes;
        saved = await request({revision:saved.revision,items});
      } while (changes !== sent);
      status(storage[saved.storage]);
    } catch (error) {
      items = structuredClone(saved.items);
      render();
      saving = false;
      const warning = error.status === 409 ? "其他设备已更新食谱。已重新读取，请核对后再操作。" :
        error.status === 400 ? "未保存，请检查菜品名称、成分和分类。" : "未能确认本次保存，请核对最新食谱。";
      await open(warning);
    } finally {
      saving = false;
      controls();
    }
  }
  function showEditor(item) {
    if (saving || !canChange()) return;
    editing = item;
    $("heading").textContent = item ? "编辑菜品" : "登记菜品";
    $("name").value = item?.name || "";
    $("meal").value = item?.meal || "breakfast";
    $("ingredients").value = item?.ingredients || "";
    $("remove").hidden = !item;
    $("remove").textContent = "删除";
    $("error").hidden = true;
    $("dialog").showModal();
    $("name").focus();
  }
  $("add").onclick = () => showEditor(null);
  $("reload").onclick = () => open();
  $("close").onclick = $("cancel").onclick = () => $("dialog").close();
  $("remove").onclick = () => {
    if (!editing) return;
    if ($("remove").textContent === "删除") {
      $("remove").textContent = "确认删除";
      $("error").textContent = "确定从食谱中删除「" + editing.name + "」？";
      $("error").hidden = false;
      return;
    }
    items = items.filter(item => item !== editing);
    $("dialog").close();
    commit(true);
  };
  $("form").oninput = () => { $("remove").textContent = "删除"; $("error").hidden = true; };
  $("form").onsubmit = event => {
    event.preventDefault();
    const name = $("name").value.trim(), meal = $("meal").value;
    if (!name || items.some(x => x !== editing && x.meal === meal && x.name.toLowerCase() === name.toLowerCase())) {
      $("error").textContent = name ? "这个餐别已经登记过该菜品。" : "请输入菜品名称。";
      $("error").hidden = false;
      $("name").focus();
      return;
    }
    const ingredients = $("ingredients").value.trim().replace(/\s*[\r\n]+\s*/g,"、").replace(/\t/g," ");
    const item = editing || {id:crypto.randomUUID(),checked:false};
    Object.assign(item,{meal,name});
    if (ingredients) item.ingredients = ingredients;
    else delete item.ingredients;
    if (!editing) items.push(item);
    $("dialog").close();
    commit(true);
  };
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !view.hidden) open();
  });
  window.addEventListener("beforeunload", event => {
    if (saving) { event.preventDefault(); event.returnValue = true; }
  });
  window.XhyRecipes = {open};
})();
