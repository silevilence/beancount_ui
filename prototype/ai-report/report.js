"use strict";
const table = (headers, rows) =>
  `<div class="scroll"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
const dot = (color) => `<i class="dot" style="background:${color}"></i>`;
const lineTable = () =>
  table(
    ["月份", "收入", "支出", "结余"],
    months.map((m, i) => [m, ...[income, expense, net].map((a) => cash(a[i]))]),
  );
const pieTable = () =>
  table(
    ["分类", "累计支出", "占比"],
    categories.map(([n, c, v]) => [
      dot(c) + n,
      cash(sum(v)),
      pct(sum(v) / sum(expense)),
    ]),
  );
const groupName = {
  food: "餐饮",
  peak: "购物",
  savings: "结余",
  shops: "商家",
  overview: "分类",
};
const delta = (v) => v.at(-1) - v[0];
const change = (n) => (n > 0 ? "+" : "") + num(n);
const colorOf = (kind) =>
  ({ food: "#69cdc5", peak: "#899dff", savings: "#ffb454" })[kind];
const dataOf = (kind) => ({ food, peak: shopping, savings: net })[kind];
function rowsFor(kind) {
  if (kind === "shops")
    return shops.map(([name, a, b], i) => [
      settingsFor(kind).hideShop ? "商家 " + String.fromCharCode(65 + i) : name,
      "#69cdc5",
      [a, b],
    ]);
  if (kind === "overview")
    return [...categories].sort((a, b) => delta(b[2]) - delta(a[2]));
  return months.map((m, i) => [
    m,
    colorOf(kind),
    [dataOf(kind)[i], expense[i], income[i]],
  ]);
}
const settingsFor = (kind) =>
  turns.find((t) => t.kind === kind)?.config || settings;
function breakdown(kind, bars = true) {
  const compare = ["shops", "overview"].includes(kind),
    saving = kind === "savings",
    rows = rowsFor(kind);
  const labels = compare
    ? [
        kind === "shops" ? "商家" : "分类",
        "6 月",
        "11 月",
        "增量（元）",
        "增幅",
      ]
    : ["月份", groupName[kind], "占" + (saving ? "收入" : "支出") + "比例"];
  const max = Math.max(...rows.map((r) => (compare ? delta(r[2]) : r[2][0])));
  return table(
    labels,
    rows.map(([name, c, v]) => {
      const meter = bars
        ? `<span class="meter"><i style="background:${c};width:${(100 * (compare ? delta(v) : v[0])) / max}%"></i></span>`
        : "";
      return compare
        ? [
            dot(c) + name,
            cash(v[0]),
            cash(v.at(-1)),
            meter + change(delta(v)),
            (delta(v) > 0 ? "+" : "") + pct(delta(v) / v[0]),
          ]
        : [name, meter + cash(v[0]), pct(v[0] / v[saving ? 2 : 1])];
    }),
  );
}
function pathFor(list, x, y) {
  return list
    .map((v, i) =>
      i
        ? `C${x(i - 0.62)},${y(list[i - 1])} ${x(i - 0.38)},${y(v)} ${x(i)},${y(v)}`
        : `M${x(0)},${y(v)}`,
    )
    .join(" ");
}
function metrics() {
  return `<div class="metrics">${[
    ["总收入", income, "var(--green)"],
    ["总支出", expense, "var(--red)"],
    ["净结余", net, "var(--gold)"],
  ]
    .map(([label, list, color], i) => {
      const max = Math.max(...list),
        min = Math.min(...list),
        d = pathFor(
          list,
          (j) => j * 18,
          (v) => 31 - (26 * (v - min)) / (max - min),
        );
      return `<div class="metric" style="--series:${color}"><span>${dot(color)}${label}</span><strong><small>¥</small>${num(sum(list))}</strong><svg viewBox="0 0 90 40" aria-hidden="true"><defs><linearGradient id="metric${i}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".26"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path d="${d}V40H0Z" fill="url(#metric${i})"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="2"/></svg></div>`;
    })
    .join("")}</div>`;
}
function trend() {
  const x = (i) => i * 100,
    y = (v) => 200 - v / 80;
  return `<div class="trend">
 <div class="legend"><span>${dot("var(--green)")}收入</span><span class="exp">${dot("var(--red)")}支出</span></div>
 <div class="plot">
 ${["16,000", "12,000", "8,000", "4,000", "0"].map((s, i) => `<div class="gridline" style="top:${i * 25}%"><span>${s}</span></div>`).join("")}
 <svg viewBox="0 0 500 200" preserveAspectRatio="none" aria-hidden="true">
 ${[income, expense]
   .map((a, k) => {
     let d = pathFor(a, x, y);
     return `<g style="color:var(--${k ? "red" : "green"})"><defs><linearGradient id="area${k}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".19"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs><path d="${d}V200H0Z" fill="url(#area${k})"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.5" vector-effect="non-scaling-stroke"/></g>`;
   })
   .join("")}</svg>
 ${months.map((m, i) => `<button type="button" class="hit" data-action="point" style="left:${20 * i}%" aria-expanded="false" aria-label="${m}，收入 ${income[i]} 元，支出 ${expense[i]} 元"><i style="top:${y(income[i]) / 2}%"></i><i style="top:${y(expense[i]) / 2}%"></i><span>${m}</span><span class="tip">${m} · CNY<br>收入 ${num(income[i])}<br>支出 ${num(expense[i])}</span></button>`).join("")}
 </div></div>`;
}
function donut() {
  let offset = 0;
  const segments = categories.map(([name, c, v]) => {
    let f = (sum(v) / sum(expense)) * 100;
    const tag = `<circle cx="70" cy="70" r="58" fill="none" stroke="${c}" stroke-width="19" pathLength="100" stroke-dasharray="${f - 0.7} ${100 - f + 0.7}" stroke-dashoffset="${-offset}" />`;
    offset += f;
    return tag;
  });
  return `<div class="pie"><div class="ring"><svg viewBox="0 0 140 140" aria-hidden="true">${segments.join("")}</svg><div><small>总支出</small><b>${cash(sum(expense))}</b></div></div>
 <div class="parts">${categories.map(([n, c, v]) => `<div>${dot(c)}${n}<strong>${pct(sum(v) / sum(expense))}</strong></div>`).join("")}</div></div>`;
}
const sectionTitle = {
  trend: "月度收支趋势",
  pie: "支出构成",
  overview: "支出增长排行",
  food: "餐饮支出走势",
  shops: "餐饮商家排行",
  peak: "购物支出变化",
  savings: "月度结余",
};
function panel(kind) {
  const graphic = kind === "trend" || kind === "pie";
  const tableButton = graphic
    ? btn(
        "toggle",
        "",
        "table",
        "square",
        `aria-label="${sectionTitle[kind]}切换表格" title="切换表格" aria-pressed="false"`,
      )
    : "";
  const content = graphic
    ? `<div class="graph">${kind === "trend" ? trend() : donut()}</div><div hidden class="numbers">${kind === "trend" ? lineTable() : pieTable()}</div>`
    : breakdown(kind);
  return `<section class="panel" data-kind="${kind}"><div class="row panel-head"><h2>${sectionTitle[kind]}</h2><div class="spacer"></div>${!graphic ? `<span class="muted">${["overview", "shops"].includes(kind) ? "11 月对比 6 月" : "2026 年 6–11 月"}</span>` : ""}${tableButton}${btn("source", "", "db", "square", `aria-label="${sectionTitle[kind]}数据来源" title="数据来源"`)}</div>${content}</section>`;
}
function conclusion(t) {
  return t.kind === "shops" && t.config.hideShop
    ? takeaways.shops.replace("街角食堂和禾木厨房", "商家 A 和商家 B")
    : takeaways[t.kind];
}
function report() {
  if (!turns.length) {
    $("report").innerHTML =
      `<div class="empty"><div class="art">${icon("chart")}</div><h1>${busy ? "正在分析示例账本" : stopped ? "分析已停止" : "从一个问题开始"}</h1><p>${busy ? steps(busy.item.kind)[busy.index] : stopped ? "已停止后续查询，可以重试。" : "在分析助手中选择问题，查看收支变化与支出构成。"}</p>${busy ? btn("stop", "停止分析", "stop", "outline") : stopped ? btn("retry", "重试", "history", "outline") : btn("example", "查看示例报告", "file", "outline")}</div>`;
    return;
  }
  const first = turns[0],
    main = first.kind;
  $("report").innerHTML = `<div class="row title"><div><h1>${titles[main]}</h1>
 <div class="dates">${icon("calendar")}2026.06.01 – 2026.11.30 <i></i> CNY</div></div>
 ${archive ? btn("rerun", "重新分析", "history", "outline") : btn("save", "保存报告", "save", "outline", busy ? "disabled" : "")}</div>
 ${archive ? `<div class="archive">已保存的报告 · ${esc(archive.name)} · 只读快照</div>` : ""}
 ${metrics()}
 <div class="finding">${icon("spark")}<div><strong>关键发现</strong> ${conclusion(first)}</div></div>
 <div class="charts">${panel("trend")}${panel("pie")}</div>
 ${panel(main)}
 <p class="advice">${icon("rise")}${{ overview: "建议先核对 10 月的购物记录，区分一次性消费和固定开销，再评估餐饮预算。", peak: "购物支出在 11 月回落，建议先核对 10 月的大额采购。", savings: "建议先从结余最低的 10 月入手，核对当月购物明细。", food: "建议对比常去商家的消费变化，看看增量集中在哪里。", shops: "建议先核对前两家商户的消费频次和单笔支出。" }[main]}</p>
 ${turns
   .slice(1)
   .map(
     (t, i) =>
       `<div class="follow"><div class="muted">追问 ${i + 1}</div><h2>${esc(t.question)}</h2><p>${conclusion(t)}</p>${panel(t.kind)}</div>`,
   )
   .join("")}
 <footer>示例账本 · 2026.12.01 快照 · 仅供交互演示</footer>`;
}
function source(kind) {
  const isIncome = kind === "trend" || kind === "savings";
  const note =
    kind === "shops"
      ? "按商家汇总餐饮，比较 6 月和 11 月。"
      : kind === "overview"
        ? "按 11 月与 6 月的净支出差额从高到低排列。增幅以 6 月为基数。"
        : kind === "pie"
          ? "每类支出除以半年总支出，展示比例四舍五入。"
          : isIncome
            ? "收入取收入科目金额的相反数，结余等于收入减支出。"
            : "按月汇总该类支出，比例以当月总支出为基数。";
  openModal(
    "数据来源",
    `<h3>${sectionTitle[kind]}</h3><p>2026.06.01 – 11.30 · CNY · 已入账的示例数据</p><p>${note}</p>${isIncome ? lineTable() : kind === "pie" ? pieTable() : breakdown(kind, false)}
 <details><summary>查看本地统计条件</summary><pre>币种    CNY
日期    2026-06-01 ≤ date &lt; 2026-12-01
科目    ${kind === "shops" || kind === "food" ? "Expenses:Food" : kind === "peak" ? "Expenses:Shopping" : isIncome ? "Income:* / Expenses:*" : "Expenses:*"}
分组    ${kind === "shops" ? "商家、月" : kind === "pie" ? "科目" : kind === "overview" ? "科目、月" : "月"}
口径    退款冲减支出，转账和还款不计入</pre></details>
 ${
   settingsFor(kind).deep && kind !== "peak"
     ? `<details><summary>查看餐饮流水示例</summary>${table(
         ["日期", "商家", "摘要", "金额"],
         [
           ["11-20", "街角食堂", "工作日午餐", "¥38"],
           ["11-24", "禾木厨房", "晚餐", "¥86"],
         ].map(([d, s, n, a]) => [
           d,
           settingsFor(kind).hideShop
             ? n === "晚餐"
               ? "商家 B"
               : "商家 A"
             : s,
           settingsFor(kind).hideNote ? "已隐藏" : n,
           a,
         ]),
       )}</details>`
     : ""
 }
 <p class="muted">此处仅在本地核对，不调用模型。</p>`,
  );
}
