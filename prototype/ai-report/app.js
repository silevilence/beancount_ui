"use strict";
const dialog = $("dialog");
let timer, notice, restoreFocus;
function openModal(title, body, actions = "") {
  dialog.innerHTML = `<div class="row modal-head"><h2 id="modal-title">${title}</h2>${btn("close", "", "close", "square", 'aria-label="关闭"')}</div><div class="body">${body}</div>${actions ? `<div class="modal-actions row">${actions}</div>` : ""}`;
  if (!dialog.open) {
    restoreFocus = document.activeElement;
    dialog.showModal();
  }
  dialog.querySelector(".modal-head button").focus();
}
function close() {
  if (dialog.open) dialog.close();
}
dialog.addEventListener("close", () => {
  if (restoreFocus?.isConnected) restoreFocus.focus();
});
function toast(message) {
  clearTimeout(notice);
  $("toast").innerText = message;
  notice = setTimeout(() => ($("toast").innerText = ""), 3000);
}
function view(name) {
  $("workspace").dataset.view = name;
  document
    .querySelectorAll("nav button")
    .forEach((e) =>
      e.setAttribute("aria-pressed", String(e.dataset.action === name)),
    );
}
const getKind = (q) =>
  /商家|商户|店铺|哪家|外卖/.test(q)
    ? "shops"
    : /餐饮|吃饭|伙食/.test(q)
      ? "food"
      : /结余|储蓄|存钱/.test(q)
        ? "savings"
        : /购物|10 *月|十月/.test(q)
          ? "peak"
          : "overview";
const allowed = (t) => t.kind !== "shops" || t.config.deep;
const protectedQuestion = (q) =>
  Object.values(prompts).includes(q)
    ? q
    : "[自定义问题已隐藏，演示仅使用所选主题]";
function previewText(t, round) {
  const c = t.config;
  const money = (id, value) => (c.protect ? `{{${id}}}` : value);
  const shop = c.hideShop ? "商家 A" : "街角食堂";
  return [
    `问题  ${c.protect ? protectedQuestion(t.question) : t.question}\n主题  ${titles[t.kind]}\n范围  2026 年 6–11 月 · CNY\n权限  ${scope(c)} · ${protection(c)}`,
    `科目  收入、居住、餐饮、购物、休闲、交通\n月份  6–11 月 · CNY`,
    `6 月   收入 ${money("M_A7F", "12000")}   支出 ${money("M_K3P", "5600")}\n11 月  收入 ${money("M_V6E", "15300")}   支出 ${money("M_H9X", "7620")}`,
    t.kind === "shops"
      ? `${shop} · 6 月 ${money("M_C8D", "320")} → 11 月 ${money("M_N8B", "920")}\n11-20 · ${shop} · ${c.hideNote ? "[摘要隐藏]" : "工作日午餐"} · ${money("M_F2P", "38")}`
      : t.kind === "savings"
        ? `10 月 · 结余最低 · ${money("M_K2A", "3600")}`
        : t.kind === "peak"
          ? `10 月 · 购物支出最高 · ${money("M_G2B", "2850")}`
          : `餐饮增长最快 · 增幅 ${money("P_C4Y", "93.3%")}\n购物支出在 10 月达到峰值`,
    `收入合计 ${money("M_A4B", "79400")}\n支出合计 ${money("M_S5N", "42010")}\n净结余 ${money("M_N2K", "37390")}\n已创建趋势图、支出构成和${sectionTitle[t.kind]}。`,
  ][round];
}
function preview(t, log = false) {
  if (!allowed(t)) {
    openModal(
      "发送预览",
      "<h3>这个问题暂时不会发送</h3><p>分析商家需要深度分析权限。你可以先在设置中隐藏商家名称或摘要，再预览模型可见的内容。</p>",
      btn("close", "返回", "", "outline") +
        btn("deep", "查看深度分析设置", "sliders", "primary"),
    );
    return;
  }
  const c = t.config,
    merchant = c.hideShop ? "商家 A" : "街角食堂",
    note = c.hideNote ? "[摘要隐藏]" : "工作日午餐";
  const snippet = `${previewText(t, 2)}\n${previewText(t, 3)}`;
  openModal(
    log ? "模型可见记录" : "发送预览",
    `<p class="muted">DeepSeek · 模拟服务 · 不会实际联网</p>
 <h3 class="${c.protect ? "green" : "red"}">${icon(c.protect ? "shield" : "warn")}${scope(c)} · ${protection(c)}</h3>
 <p>${c.protect ? "金额和精确比例仅在本地还原。模型仍能从日期、分类和排名推断消费习惯。" : "模型可见真实金额、精确比例和问题原文。"}</p>
 <h3>${log ? "本轮问题" : "首轮内容"}</h3><pre>${esc(previewText(t, 0))}</pre>
 ${
   log
     ? steps(t.kind)
         .map(
           (label, i) =>
             `<details ${i === 2 ? "open" : ""}><summary>${i + 1}. ${label}</summary><pre>${esc(previewText(t, i + 1))}</pre></details>`,
         )
         .join("")
     : `<h3>后续工具返回示例</h3>
 <div class="compare"><small>本地账本</small><pre>${esc(previewText({ ...t, config: { ...c, protect: false } }, 2))}</pre><small>模型可见</small><pre>${esc(snippet)}</pre></div>
 ${c.deep && t.kind !== "shops" ? `<p>允许查询单笔流水，例如</p><pre>11-20 · ${merchant} · ${note} · ${c.protect ? "{{M_F2P}}" : "38"}</pre>` : c.deep ? "" : "<p>仅允许分类和时段汇总，商家、摘要和单笔交易不可见。</p>"}`
 }
 <p class="muted">以上为演示片段。自定义问题按关键词匹配示例，原型不具备真实脱敏能力。</p>`,
    log
      ? btn("close", "完成", "", "primary")
      : btn("settings", "调整权限", "sliders", "outline") +
          btn("close", "返回", "", "primary"),
  );
}
let draft;
function preferences(deep = false) {
  draft = { ...settings };
  if (deep) draft.deep = true;
  openModal(
    "分析设置",
    `<p class="muted">仅应用于本次演示。更改权限后需要开始新分析，旧对话不会带入。</p>
 <h3>模型可用数据</h3>
 <div class="options"><label><input type="radio" name="access" value="summary" ${draft.deep ? "" : "checked"}><span>汇总分析<small>按月份、科目查看收支汇总</small></span></label>
 <label><input type="radio" name="access" value="deep" ${draft.deep ? "checked" : ""}><span>深度分析<small>还可以分析商家、摘要与单笔流水</small></span></label></div>
 ${[
   ["protect", "金额保护", "用占位符替代金额和精确比例，在本地计算。"],
   ["hideShop", "隐藏商家", "使用商家 A、商家 B 等代称。"],
   ["hideNote", "隐藏摘要", "不向模型展示交易摘要。"],
 ]
   .map(
     ([key, label, help]) =>
       `<label class="switch" ${key !== "protect" ? "data-deep" : ""}><span>${label}<small>${help}</small></span><input type="checkbox" role="switch" data-pref="${key}" ${draft[key] ? "checked" : ""}></label>`,
   )
   .join("")}
 <div id="scope-note"></div>
 <details><summary>模型与模拟场景</summary><p>DeepSeek · deepseek-flash<br>https://api.deepseek.com（演示）</p><label><input type="checkbox" id="fail" ${failNext ? "checked" : ""}> 模拟下一次分析超时</label></details>`,
    btn("close", "取消", "", "outline") +
      btn("apply", "应用设置", "", "primary"),
  );
  updatePrefs();
}
let failNext = false;
function updatePrefs() {
  dialog
    .querySelectorAll("[data-deep]")
    .forEach((el) => (el.hidden = !draft.deep));
  $("scope-note").innerHTML = draft.protect
    ? `<p class="green">真实金额只在本地报告中显示。</p>`
    : `<p class="red">关闭后模型将看到真实金额与精确比例。</p><label><input type="checkbox" id="consent"> 我了解并允许发送真实金额</label>`;
  dialog.querySelector("[data-action=apply]").disabled = !draft.protect;
}
dialog.onchange = (e) => {
  const el = e.target;
  if (el.name === "access") {
    draft.deep = el.value === "deep";
    updatePrefs();
  }
  if (el.dataset.pref) {
    draft[el.dataset.pref] = el.checked;
    if (el.dataset.pref === "protect") updatePrefs();
  }
  if (el.id === "consent")
    dialog.querySelector("[data-action=apply]").disabled = !el.checked;
};
function apply() {
  const changed = JSON.stringify(settings) !== JSON.stringify(draft);
  const q = $("question").value;
  failNext = $("fail").checked;
  settings = { ...draft };
  close();
  if (changed && (turns.length || stopped)) {
    reset(q);
    toast("权限已更新，已开启新分析");
  } else {
    controls();
    toast("已应用分析设置");
  }
}
function transcript(t, index, progress = 4, error = "") {
  const finished = progress === 4;
  const content = steps(t.kind)
    .map((s, i) =>
      i > progress
        ? ""
        : `<li class="${i === progress ? "active" : ""}">${icon(i < progress ? "check" : error ? "stop" : "dots")}${s}</li>`,
    )
    .join("");
  const answer = {
    overview: "餐饮是支出增长的主要来源，10 月的购物支出也明显偏高。",
    food: "8 月之后，餐饮支出连续三个月上升。",
    peak: "10 月的支出峰值主要来自购物，11 月已回落。",
    shops: "增量主要集中在两家常去的商户。",
    savings: "8 月和 10 月的结余低于半年平均水平。",
  }[t.kind];
  return `<div class="turn">
 <div class="bubble">${esc(t.question)}</div>
 <details class="steps" open><summary>${icon("spark")}${finished ? "分析完成" : error || "正在分析"}<span>${finished ? "4 个步骤" : `${progress}/4`}</span>${icon("down")}</summary><ol>${content}</ol></details>
 ${finished ? `<p>${answer}${index ? "已将结果追加到报告。" : ""}</p><div class="result-links">${btn(`log:${index}`, "模型可见记录", "eye")}${btn(`locate:${index}`, "查看报告", "file", "quiet jump")}</div>` : error ? `<p>${error}，未写入新的报告内容。</p>${btn("retry", "重试", "history", "outline")}` : `<progress value="${progress + 1}" max="5"></progress><p>工具调用 ${progress + 1} / 20 · 最长 3 分钟</p>${btn("stop", "停止分析", "stop", "outline")}`}
 </div>`;
}
function controls() {
  const lock = !!busy || !!archive;
  $("question").disabled = lock;
  $("question").placeholder = turns.length
    ? "继续追问这份报告…"
    : "想了解哪方面的收支？";
  $("mode").innerHTML = scope(settings) + icon("down");
  $("guard").className = "quiet " + (settings.protect ? "green" : "red");
  $("guard").innerHTML =
    icon(settings.protect ? "shield" : "warn") + protection(settings);
  document
    .querySelectorAll(
      "aside [data-action=settings],aside [data-action=preview]",
    )
    .forEach((el) => (el.disabled = lock));
  $("bottom").hidden = !!archive;
  $("send").disabled = lock || !$("question").value.trim();
  $("hints").innerHTML = lock
    ? ""
    : (turns.length
        ? ["food", "shops", "peak", "savings", "overview"]
        : ["overview", "peak", "savings"]
      )
        .filter((k) => !turns.some((t) => t.kind === k))
        .slice(0, turns.length ? 2 : 3)
        .map((k) =>
          btn(
            `hint:${k}`,
            `<span>${esc(prompts[k])}</span><span class="short-hint">${{ overview: "半年", food: "餐饮", shops: "商家", peak: "购物", savings: "结余" }[k]}</span>` +
              icon("arrow"),
            "",
            "suggest",
            `aria-label="${esc(prompts[k])}"`,
          ),
        )
        .join("");
}
function render(showLatest = false) {
  $("thread").innerHTML =
    turns.map((t, i) => transcript(t, i)).join("") +
    (busy
      ? transcript(busy.item, -1, busy.index)
      : stopped
        ? transcript(stopped.item, -1, stopped.index, stopped.reason)
        : !turns.length
          ? `<div class="intro">${icon("spark")}<h2>想了解什么？</h2><p>选择下方示例，或输入关于餐饮、购物、结余的问题。演示涵盖 2026 年 6 月至 11 月。</p>${btn("preview", "预览模型可见的数据", "eye", "outline")}</div>`
          : "");
  if (showLatest) $("thread").scrollTop = $("thread").scrollHeight;
  else $("thread").scrollTop = 0;
  controls();
  report();
}
function reset(q = "") {
  clearTimeout(timer);
  busy = stopped = archive = null;
  turns = [];
  $("question").value = q;
  view("chat");
  render();
  $("question").focus();
}
function locate(i) {
  view("paper");
  const el = i ? document.querySelectorAll(".follow")[i - 1] : $("report");
  $("page").scrollTop = i && el ? el.offsetTop - $("page").offsetTop - 12 : 0;
}
function start(item) {
  if (busy || archive) return;
  if (!allowed(item)) {
    openModal(
      "需要商家访问权限",
      `<p>汇总分析看不到商家明细。切换到深度分析将启用新的对话，金额保护设置保持不变。</p><p>原问题会保留在输入框中，确认后再发送。</p>`,
      btn("close", "取消", "", "outline") +
        btn("deep", "查看深度分析设置", "", "primary"),
    );
    return;
  }
  stopped = null;
  busy = { item, index: 0 };
  $("question").value = "";
  view("chat");
  render(true);
  function tick() {
    if (!busy) return;
    if (failNext && busy.index === 1) {
      failNext = false;
      stop("模型响应超时");
      return;
    }
    busy.index++;
    if (busy.index < 4) {
      render(true);
      timer = setTimeout(tick, 850);
      return;
    }
    turns.push(item);
    busy = null;
    render(true);
    locate(turns.length - 1);
    toast(turns.length === 1 ? "分析完成，已生成报告" : "已追加到报告");
  }
  timer = setTimeout(tick, 850);
}
function stop(reason = "分析已停止") {
  if (!busy) return;
  clearTimeout(timer);
  stopped = { ...busy, reason };
  busy = null;
  render(true);
}
$("question").oninput = () =>
  ($("send").disabled = !$("question").value.trim());
$("question").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("ask").requestSubmit();
  }
};
$("ask").onsubmit = (e) => {
  e.preventDefault();
  const q = $("question").value.trim();
  if (!q || busy || archive) return;
  const kind = getKind(q);
  if (kind === "overview" && q !== starter) {
    openModal(
      "选择演示主题",
      `<p>原型只支持以下示例。选择一个主题继续，输入的问题将保留在对话中。</p>${Object.keys(
        prompts,
      )
        .map((k) => btn("choose:" + k, titles[k] + icon("right"), "", "entry"))
        .join("")}`,
    );
    return;
  }
  start(turn(q, kind, settings));
};
function historyList() {
  openModal(
    "历史报告",
    `<p class="muted">本次演示已保存 ${saved.length} 份 · 刷新或关闭页面后清空</p>` +
      (saved
        .map(
          (s, i) =>
            `<div class="row archive-row">${btn("open:" + i, `<span>${esc(s.name)}<small>${scope(s.items[0].config)} · ${s.items.length - 1} 次追问</small></span>`, "file", "entry")}${btn("delete:" + i, "", "trash", "square", `aria-label="删除第 ${i + 1} 份报告"`)}</div>`,
        )
        .join("") ||
        `<div class="blank">${icon("file")}<h3>还没有保存的报告</h3><p>生成报告后，点击「保存报告」即可在这里重看。</p></div>`),
  );
}
function doAction(action, button) {
  const [a, key] = action.split(":");
  if (
    busy &&
    ["new", "history", "open", "settings", "save", "example"].includes(a)
  ) {
    toast("请先停止当前分析");
    return;
  }
  switch (a) {
    case "demo":
      openModal(
        "演示账本",
        `<p>固定示例 · 2026 年 6 月至 11 月 · CNY</p><p>所有操作均在此页面模拟，不连接账本或模型。历史报告只保留到本次页面关闭或刷新。</p>`,
        btn("close", "知道了", "", "primary"),
      );
      break;
    case "new":
      settings = defaults();
      reset();
      break;
    case "example":
      stopped = null;
      settings = defaults();
      turns = sample();
      render();
      locate(0);
      break;
    case "close":
      close();
      break;
    case "chat":
    case "paper":
      view(a);
      break;
    case "hint":
      $("question").value = prompts[key];
      $("question").focus();
      controls();
      break;
    case "choose":
      close();
      start(turn($("question").value.trim(), key, settings));
      break;
    case "settings":
      preferences();
      break;
    case "deep":
      preferences(true);
      break;
    case "apply":
      apply();
      break;
    case "preview": {
      let q = $("question").value.trim() || starter;
      let kind = getKind(q);
      preview(turn(q, kind, settings));
      break;
    }
    case "log":
      preview(turns[key], true);
      break;
    case "locate":
      locate(+key);
      break;
    case "stop":
      stop();
      break;
    case "retry":
      if (stopped) start(stopped.item);
      break;
    case "source":
      source(button.closest("section").dataset.kind);
      break;
    case "toggle": {
      const p = button.closest("section"),
        on = button.getAttribute("aria-pressed") !== "true";
      button.setAttribute("aria-pressed", String(on));
      button.innerHTML = icon(on ? "chart" : "table");
      button.title = on ? "切换图表" : "切换表格";
      button.setAttribute(
        "aria-label",
        sectionTitle[p.dataset.kind] + button.title,
      );
      p.querySelector(".graph").hidden = on;
      p.querySelector(".numbers").hidden = !on;
      break;
    }
    case "point":
      document
        .querySelectorAll(".hit")
        .forEach((el) =>
          el.setAttribute(
            "aria-expanded",
            String(
              el === button && el.getAttribute("aria-expanded") !== "true",
            ),
          ),
        );
      break;
    case "save":
      openModal(
        "保存报告",
        `<label>报告名称<input id="name" required type="text" maxlength="40" value="${titles[turns[0].kind]} · 2026.06–11"></label><p>含真实数值的模拟报告将保留在本页，刷新后清空。不会同步到账本或发送给模型。</p>`,
        btn("close", "取消", "", "outline") +
          btn("confirm", "保存到历史", "", "primary"),
      );
      $("name").select();
      break;
    case "confirm": {
      const name = $("name").value.trim();
      if (!name) {
        $("name").value = "";
        $("name").reportValidity();
        return;
      }
      saved.unshift({ name, items: structuredClone(turns) });
      close();
      toast("已保存，可在历史报告中查看");
      break;
    }
    case "history":
      historyList();
      break;
    case "open":
      close();
      archive = saved[key];
      turns = structuredClone(archive.items);
      settings = { ...turns[0].config };
      stopped = null;
      render();
      locate(0);
      break;
    case "delete":
      openModal(
        "删除这份报告？",
        `<p>${esc(saved[key].name)}</p><p>删除后无法恢复，不影响其他报告。</p>`,
        btn("history", "取消", "", "outline") +
          btn("remove:" + key, "确认删除", "", "danger"),
      );
      break;
    case "remove":
      if (saved[key] === archive) {
        archive = null;
        settings = defaults();
        reset();
      }
      saved.splice(+key, 1);
      historyList();
      break;
    case "rerun": {
      const q = turns[0].question;
      settings = defaults();
      reset(q);
      preview(turn(q, getKind(q), settings));
      break;
    }
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-action]");
  if (!e.target.closest(".hit"))
    document
      .querySelectorAll(".hit")
      .forEach((el) => el.setAttribute("aria-expanded", "false"));
  if (b && !b.disabled) doAction(b.dataset.action, b);
});
render();
view("paper");
