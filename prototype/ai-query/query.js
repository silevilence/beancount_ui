"use strict";
// All amounts are fictional, in cents. One monthly posting per account.
const sample = [
  [
    "餐饮",
    "Expenses:Food",
    [
      124000, 163500, 110620, 151000, 138040, 126800, 158650, 132040, 191200,
      153080, 178420, 96050,
    ],
  ],
  [
    "购物",
    "Expenses:Shopping",
    [
      65000, 37000, 125000, 92500, 73000, 32100, 65000, 43500, 65000, 87000,
      134000, 87640,
    ],
  ],
  [
    "交通",
    "Expenses:Transport",
    [
      23000, 34000, 46000, 32500, 45000, 37500, 53000, 42000, 26400, 42000,
      38500, 26000,
    ],
  ],
  ["居住", "Expenses:Home", Array(12).fill(260000)],
  [
    "娱乐",
    "Expenses:Leisure",
    [
      66000, 43500, 36000, 24500, 35500, 60500, 32000, 29000, 61200, 79000,
      55300, 26300,
    ],
  ],
  [
    "收入",
    "Income:Salary",
    [
      1580000, 1660000, 1580000, 1580000, 1730000, 1580000, 1620000, 1580000,
      1740000, 1600000, 1720000, 1590000,
    ],
  ],
];
const pad = (n) => String(n).padStart(2, "0");
const start = (m) => (m === 13 ? "2027-01-01" : "2026-" + pad(m) + "-01");
const money = (n) =>
  (n / 100).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const template = (account, from, to, group) =>
  "SELECT " +
  (group ? "account" : "year, month") +
  ", currency,\n       " +
  (account === "Income:Salary" ? "-" : "") +
  "sum(number) AS total\nWHERE account ~ '^" +
  account +
  "'\n  AND date >= " +
  from +
  "\n  AND date < " +
  to +
  "\nGROUP BY " +
  (group ? "account" : "year, month") +
  ", currency\nORDER BY " +
  (group ? "total DESC" : "year, month");
const examples = [
  "上个月各类支出分别是多少？",
  "近半年的收入趋势如何？",
  "本月购物花了多少钱？",
];
const original = $("question").value;
const recent = [];
let current,
  table = false,
  busy = false,
  editing = false;
$("waves").innerHTML =
  '<svg width="100%" height="100%" viewBox="0 0 500 160" preserveAspectRatio="none">' +
  Array.from(
    { length: 23 },
    (_, i) =>
      '<path d="M0 ' +
      (155 - i * 3) +
      " C120 " +
      (122 + i * 3) +
      " 157 " +
      (-20 + i * 7) +
      " 300 " +
      (59 + i * 1.8) +
      " S429 " +
      (100 - i * 6) +
      " 520 " +
      (22 + i * 2) +
      '" />',
  ).join("") +
  "</svg>";
function interpret(input) {
  const q = input.trim().replace(/[，？?。、\s]/g, "");
  if (!q) throw Error("请先写下你想查询的问题。");
  if (/删除|写入|改账|转账|修改|新增/.test(q))
    throw Error("仅支持只读查询。请试试“上月支出分类”。");
  if (
    /下半年|去年|202[0-57-9]|上周|今天|明细|商家|余额|美元|日元|每天|房贷|工资以外|对比|相比|同比|环比/.test(
      q,
    )
  )
    throw Error(
      "演示账本仅支持 2026 年按月或按类别汇总的人民币收支，请试试下方示例。",
    );
  const items = sample.filter(
    ([name]) =>
      q.includes(name) ||
      (name === "餐饮" && /吃饭|外卖/.test(q)) ||
      (name === "收入" && q.includes("工资")) ||
      (name === "居住" && q.includes("房租")),
  );
  const byAccount = /各类|分类|类别|按科目/.test(q);
  if (items.length > 1 || (byAccount && items.length))
    throw Error("请一次查询一个科目，或试试“上月支出分类”。");
  if (!items.length && !byAccount && !/开销|花费|支出|消费/.test(q))
    throw Error(
      "想查哪一项？演示支持餐饮、交通、购物、居住、娱乐、总支出和收入。",
    );
  let first, last;
  const range = q.match(/(\d{1,2})月?[到至-](\d{1,2})月/);
  const count = q.match(
    /(?:过去|最近|近)(\d+|[一二三四五六七八九十两])个?(?:完整)?月/,
  );
  const one = q.match(/(\d{1,2})月/);
  if (range) {
    first = +range[1];
    last = +range[2];
  } else if (/半年/.test(q)) {
    first = /上半年/.test(q) ? 1 : 6;
    last = first + 5;
  } else if (count) {
    const n =
      Number(count[1]) ||
      (count[1] === "两" ? 2 : "零一二三四五六七八九十".indexOf(count[1]));
    first = 12 - n;
    last = 11;
  } else if (one) {
    first = last = +one[1];
  } else if (/本月|这个月|当月/.test(q)) {
    first = last = 12;
  } else if (/上月|上个月/.test(q)) {
    first = last = 11;
  } else if (/今年|2026/.test(q)) {
    first = 1;
    last = 12;
  } else throw Error("想看哪个时间段？请补充“本月”“上月”“近半年”或具体月份。");
  if (first < 1 || last > 12 || first > last)
    throw Error("请指定 2026 年内有效的月份区间。");
  return template(
    items[0]?.[1] || "Expenses:",
    start(first),
    start(last + 1),
    byAccount,
  );
}
// Accept only the demo's generated BQL patterns, never evaluate user code.
function evaluate(src) {
  const match = src.match(/account\s*~\s*'\^([^']+)'/i),
    dates = src.match(/\d{4}-\d{2}-\d{2}/g) || [],
    group = /GROUP BY\s+account/i.test(src);
  const account = match?.[1],
    category = sample.find((x) => x[1] === account);
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  if (!/^SELECT\s/i.test(src.trim()))
    throw Error("演示仅允许运行只读 SELECT 查询。");
  if (
    (!category && account !== "Expenses:") ||
    dates.length !== 2 ||
    norm(src) !== norm(template(account, ...dates, group))
  )
    throw Error("本原型仅模拟示例 BQL，可修改日期或同类科目。请检查语句格式。");
  if (
    dates.some(
      (d) =>
        isNaN(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d,
    ) ||
    dates[0] >= dates[1]
  )
    throw Error("请使用有效日期，并确保开始日期早于结束日期。");
  const months = Array.from({ length: 12 }, (_, i) => i + 1).filter(
    (i) => dates[0] <= start(i) && start(i) < dates[1],
  );
  const accounts = category ? [category] : sample.slice(0, 5);
  const sum = (values) => values.reduce((a, b) => a + b, 0);
  const rows =
    group && months.length
      ? accounts
          .map(([name, , values]) => [
            name,
            sum(months.map((m) => values[m - 1])),
          ])
          .sort((a, b) => b[1] - a[1])
      : months.map((m) => [m + "月", sum(accounts.map((x) => x[2][m - 1]))]);
  const title = group
    ? "支出分类"
    : (category?.[0] || "全部") +
      (account.startsWith("Income") ? "" : "支出") +
      (months.length > 1 ? "趋势" : "");
  return {
    title,
    rows,
    group,
    months,
    dates,
    total: sum(rows.map((r) => r[1])),
    src,
    account,
  };
}
function report() {
  const { title, rows, group, months, dates, total, account } = current;
  $("reportTitle").textContent = title;
  const through = new Date(Date.parse(dates[1]) - 86400000)
    .toISOString()
    .slice(0, 10);
  $("range").textContent = dates[0] + " 至 " + through + "  ·  人民币 CNY";
  $("chartBtn").setAttribute("aria-pressed", !table);
  $("tableBtn").setAttribute("aria-pressed", table);
  $("explain").querySelector("p").textContent =
    "筛选 " +
    account +
    " 开头的科目，按" +
    (group ? "科目" : "月份") +
    "和币种汇总。" +
    (account.startsWith("Income")
      ? "收入取分录金额的相反数。"
      : "退款冲减支出，转账和还款不计入。") +
    "演示数据截至 12 月 21 日，每月金额合并记在 1 日。";
  if (!rows.length) {
    $("plot").innerHTML =
      '<p class="empty">这段时间没有记录，请修改查询日期。</p>';
    return;
  }
  const peak = rows.reduce((a, b) => (a[1] > b[1] ? a : b));
  let content =
    '<div class="summary"><div><small>合计支出</small><strong>¥' +
    money(total) +
    "</strong></div>".replace(
      "合计支出",
      account.startsWith("Income") ? "总收入" : "总支出",
    );
  if (rows.length > 1)
    content +=
      "<div><small>" +
      (group ? "最高占比 · " + peak[0] : "月均支出") +
      "</small><b>" +
      (group
        ? ((100 * peak[1]) / total).toFixed(1) + "%"
        : "¥" + money(total / rows.length)) +
      "</b></div>";
  content += "</div>";
  if (table)
    content +=
      '<div class="scroll"><table><thead><tr><th>' +
      (group ? "类别" : "月份") +
      "</th><th>金额（CNY）</th></tr></thead><tbody>" +
      rows
        .map(([k, v]) => "<tr><td>" + k + "</td><td>" + money(v) + "</td></tr>")
        .join("") +
      "</tbody></table></div>";
  else if (group || rows.length < 3)
    content +=
      '<div class="bars">' +
      rows
        .map(
          ([k, v]) =>
            "<div><span>" +
            k +
            '</span><i style="--width:' +
            (v / peak[1]) * 100 +
            '%"></i><b>¥' +
            money(v) +
            "</b></div>",
        )
        .join("") +
      "</div>";
  else content += '<div class="graph"></div>';
  $("plot").innerHTML = content.replace(
    "月均支出",
    account.startsWith("Income") ? "月均收入" : "月均支出",
  );
  draw();
}
function draw() {
  const graph = document.querySelector(".graph");
  if (!graph || !graph.clientWidth) return;
  const { rows } = current,
    w = graph.clientWidth,
    h = graph.clientHeight;
  const max = Math.max(...rows.map((r) => r[1])),
    min = Math.min(...rows.map((r) => r[1]));
  const step = Math.ceil(Math.max((max - min) / 3, max / 14) / 10000) * 10000;
  const bottom = Math.max(
    0,
    Math.floor(min / step) * step - step * (min % step < step * 0.25),
  );
  const top = Math.ceil(max / step + 0.4) * step;
  const y = (v) => Math.round(14 + ((top - v) / (top - bottom)) * (h - 50));
  const x = (i) => 51 + ((w - 76) * i) / (rows.length - 1);
  const coords = rows.map(([, v], i) => x(i) + "," + y(v)).join(" ");
  let axes = "";
  for (let v = bottom; v <= top; v += step)
    axes +=
      '<text x="0" y="' +
      (y(v) + 4) +
      '">' +
      (v / 100).toLocaleString("en-US") +
      '</text><path class="gridline" d="M47 ' +
      y(v) +
      "H" +
      (w - 15) +
      '"/>';
  graph.innerHTML =
    '<svg width="100%" height="100%" aria-hidden="true"><defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffb454" stop-opacity=".32"/><stop offset="1" stop-color="#ffb454" stop-opacity=".01"/></linearGradient></defs>' +
    axes +
    '<polygon fill="url(#shade)" points="51,' +
    y(bottom) +
    " " +
    coords +
    " " +
    x(rows.length - 1) +
    "," +
    y(bottom) +
    '"/><polyline points="' +
    coords +
    '"/>' +
    rows
      .map(([k], i) =>
        rows.length > 7 && w < 480 && i % 2 === 0
          ? ""
          : '<text text-anchor="middle" x="' +
            x(i) +
            '" y="' +
            (h - 6) +
            '">' +
            k +
            "</text>",
      )
      .join("") +
    "</svg>" +
    rows
      .map(
        ([k, v], i) =>
          '<button class="point ' +
          (v === max ? "peak" : "") +
          '" style="left:' +
          x(i) +
          "px;top:" +
          y(v) +
          'px" aria-label="' +
          k +
          " " +
          money(v) +
          ' 元"><span style="left:' +
          (16 + Math.min(w - 64, Math.max(64, x(i))) - x(i)) +
          'px">' +
          k +
          " · ¥" +
          money(v) +
          "</span></button>",
      )
      .join("");
  graph
    .querySelectorAll("button")
    .forEach((btn) => (btn.onclick = () => btn.focus()));
}
new ResizeObserver(draw).observe($("plot"));
function loadResult(q, src, manual = false) {
  const result = evaluate(src);
  current = { ...result, q, manual };
  $("question").value = q;
  $("syntax").innerHTML = highlight(src);
  $("editor").value = src;
  $("runInfo").innerHTML =
    '<span class="badge">' +
    icon("shield") +
    "只读查询</span><span>" +
    result.rows.length +
    " 行 · 模拟执行 " +
    (12 + result.rows.length * 2) +
    " ms</span>";
  $("feedback").textContent = "";
  setEditing(false);
  report();
  recent.unshift(current);
  recent.splice(20);
}
function setEditing(on) {
  editing = on;
  $("editor").hidden = $("editActions").hidden = !on;
  $("syntax").hidden = $("edit").hidden = on;
  $("run").disabled = on || busy;
  $("editor").value = current.src;
  $("editNote").textContent = "";
  $("runInfo").hidden = on;
  message(
    $("question").value !== current.q
      ? "当前 BQL 和结果来自上次查询，尚未运行新问题。"
      : "",
  );
  $("question").disabled = on || busy;
  document
    .querySelectorAll(".suggestions button")
    .forEach((b) => (b.disabled = busy || on));
  if (on) $("editor").focus();
}
function message(text, error = false) {
  $("feedback").className = error ? "problem" : "";
  $("feedback").textContent = text;
}
async function run(manual = false) {
  if (busy) return;
  const q = manual ? current.q : $("question").value.trim();
  try {
    const src = manual ? $("editor").value : interpret(q);
    evaluate(src);
    busy = true;
    $("results").setAttribute("aria-busy", "true");
    ["question", "editor", "run", "edit", "history", "rerun", "cancel"].forEach(
      (id) => ($(id).disabled = true),
    );
    document
      .querySelectorAll(".suggestions button")
      .forEach((b) => (b.disabled = true));
    if (manual) $("editNote").textContent = "正在重新运行…";
    if (
      !manual &&
      (active.url.includes(".invalid") || active.key === "invalid")
    )
      throw Error("模拟模型连接失败，请到模型设置检查接口地址和密钥。");
    if (!manual) {
      message("正在用 " + active.name + " 生成 BQL…");
      await new Promise((r) => setTimeout(r, 500));
    }
    message("正在对演示账本执行只读查询…");
    await new Promise((r) => setTimeout(r, 380));
    table = false;
    loadResult(q, src, manual);
    toast("查询完成 · " + current.rows.length + " 行");
    if (
      innerWidth < 760 &&
      location.hash !== "#model" &&
      location.hash !== "#mcp"
    )
      $("results").scrollIntoView({ block: "start" });
  } catch (e) {
    message(e.message + " 下方保留上次结果。", true);
    if (manual) $("editNote").textContent = e.message;
  } finally {
    busy = false;
    $("results").removeAttribute("aria-busy");
    ["editor", "edit", "history", "rerun", "cancel"].forEach(
      (id) => ($(id).disabled = false),
    );
    $("question").disabled = $("run").disabled = editing;
    document
      .querySelectorAll(".suggestions button")
      .forEach((b) => (b.disabled = editing));
  }
}
$("question").oninput = () =>
  message(
    $("question").value !== current.q
      ? "问题已修改，下方仍是上次查询结果。"
      : "",
  );
$("editor").oninput = () => {
  const changed = $("editor").value !== current.src;
  message(changed ? "BQL 已修改，重新运行后更新结果。" : "");
  $("editNote").textContent = changed ? "语句已修改，结果尚未更新。" : "";
};
$("run").onclick = () => run();
$("question").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    run();
  }
};
$("editor").onkeydown = (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") run(true);
};
document.querySelectorAll(".suggestions button").forEach(
  (b, i) =>
    (b.onclick = () => {
      $("question").value = examples[i];
      run();
    }),
);
$("chartBtn").onclick = () => {
  table = false;
  report();
};
$("tableBtn").onclick = () => {
  table = true;
  report();
};
$("edit").onclick = () => setEditing(true);
$("cancel").onclick = () => setEditing(false);
$("rerun").onclick = () => run(true);
$("copyBql").onclick = () =>
  copyText($("copyBql"), editing ? $("editor").value : current.src, "BQL");
$("history").onclick = () => {
  modal(
    "本次查询历史",
    recent
      .map(
        (r, i) =>
          '<button class="record" data-index="' +
          i +
          '"><span>' +
          esc(r.manual ? r.title + " · 手动编辑" : r.q) +
          "<small>" +
          r.dates[0] +
          " · " +
          r.rows.length +
          " 行 · ¥" +
          money(r.total) +
          "</small></span>" +
          icon("next") +
          "</button>",
      )
      .join(""),
  );
  document.querySelectorAll(".record").forEach(
    (b) =>
      (b.onclick = () => {
        const r = recent.splice(+b.dataset.index, 1)[0];
        loadResult(r.q, r.src, r.manual);
        $("dialog").close();
      }),
  );
};
loadResult(original, interpret(original));
