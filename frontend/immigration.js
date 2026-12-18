"use strict";
(() => {
  const list = document.getElementById("plan-list");
  const el = (tag, value, cls) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value) node.textContent = value;
    return node;
  };
  function render(card) {
    const article = el("article", "", "plan");
    const header = el("header");
    const country = el("h2", card.country);
    country.append(el("span", card.city));
    header.append(el("b", card.code),country,el("time",card.date + " 归档"));
    const stats = el("dl");
    for (const [name,value] of [["居留路径",card.route],["审理参考",card.time],["启动预算",card.cost]]) {
      const pair=el("div");
      pair.append(el("dt",name),el("dd",value));
      stats.append(pair);
    }
    article.append(header, stats, el("p",card.summary,"plan-summary"));
    for (const {title,text} of card.sections) {
      const section = el("details");
      section.append(el("summary",title),el("p",text));
      article.append(section);
    }
    const footer=el("footer");
    for (const {label,url} of card.links) {
      if (!URL.canParse(url) || new URL(url).protocol!=="https:") continue;
      const link=el("a",label+" ↗");
      Object.assign(link,{href:url,target:"_blank",rel:"noopener noreferrer"});
      footer.append(link);
    }
    article.append(footer);
    return article;
  }
  let loading = false;
  async function open() {
    if (loading) return;
    if (new URLSearchParams(location.search).has("demo")) {
      list.textContent="预览模式不显示私人规划。";
      return;
    }
    loading = true;
    list.textContent="正在读取移民规划…";
    try {
      const response=await fetch("/api/immigration",{cache:"no-store",signal:AbortSignal.timeout(12000)});
      if (!response.ok) throw new Error();
      const {plans}=await response.json();
      list.replaceChildren(...plans.map(({card})=>render(card)));
      if (!plans.length) list.textContent="暂未收藏国家规划。";
    } catch {
      const retry=el("button","重试","button");
      retry.onclick=open;
      list.replaceChildren("规划暂时无法读取。",retry);
    } finally {loading=false;}
  }
  window.XhyPlans={open};
})();
