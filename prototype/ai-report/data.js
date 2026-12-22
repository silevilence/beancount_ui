"use strict";
const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const paths = {
  right: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  up: "M12 20V4M5 11l7-7 7 7",
  plus: "M12 4v16M4 12h16",
  spark:
    "M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3Z M19 1V8 M15.5 4.5H22.5",
  shield: "M12 2 3 6v5q1 8 9 11 8-3 9-11V6Z M8 12l3 3 5-6",
  db: "M3 6a9 4 0 1 0 18 0 9 4 0 0 0-18 0v12a9 4 0 0 0 18 0V6 M3 12a9 4 0 0 0 18 0",
  history: "M3 5v5h5 M3 10a9 9 0 1 1 1 7 M12 7v6l3 2",
  eye: "M2 12Q12-4 22 12Q12 28 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  table: "M3 4h18v16H3z M3 10h18 M3 15h18 M10 10v10",
  chart: "M3 3v18h18 M8 16v-5 M13 16V5 M18 16V9",
  calendar: "M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16",
  check: "m4 12 5 5L20 6",
  close: "m5 5 14 14M5 19 19 5",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
  sliders:
    "M3 7h4m5 0h9M3 17h10m5 0h3M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  save: "M5 21V4q0-1 1-1h12q1 0 1 1v17l-7-5Z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  file: "M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4",
  stop: "M5 5h14v14H5Z",
  dots: "M4 12h1m6 0h1m6 0h1",
  rise: "m3 17 6-6 4 4 8-9m-7 0h7v7",
  warn: "M12 3 2 21h20z M12 10v4m0 3v.1",
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" class="ico" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
document
  .querySelectorAll("[data-icon]")
  .forEach((el) => (el.outerHTML = icon(el.dataset.icon)));
const btn = (action, text, glyph = "", cls = "quiet", attr = "") =>
  `<button type="button" data-action="${action}" class="${cls}" ${attr}>${glyph ? icon(glyph) : ""}${text}</button>`;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const num = (n) => n.toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const cash = (n) => "¥" + num(n);
const pct = (n) => (n * 100).toFixed(1) + "%";
const months = ["6月", "7月", "8月", "9月", "10月", "11月"];
const income = [12000, 13600, 11800, 14200, 12500, 15300];
const expense = [5600, 6720, 5850, 7320, 8900, 7620];
const net = income.map((v, i) => v - expense[i]);
const categories = [
  ["居住", "#ffb556", [2300, 2300, 2300, 2300, 2300, 2300]],
  ["餐饮", "#69cdc5", [1200, 1520, 1360, 1750, 2050, 2320]],
  ["购物", "#899dff", [850, 1380, 890, 1680, 2850, 1320]],
  ["休闲", "#d393ee", [650, 800, 680, 820, 950, 880]],
  ["交通", "#ff8678", [600, 720, 620, 770, 750, 800]],
];
const food = categories[1][2],
  shopping = categories[2][2];
const shops = [
  ["街角食堂", 320, 920],
  ["禾木厨房", 380, 690],
  ["青禾咖啡", 200, 310],
  ["其他商家", 300, 400],
];
const starter = "过去六个完整自然月，哪些支出增长最快？有没有异常消费？";
const prompts = {
  overview: starter,
  food: "餐饮支出为什么增长这么快？",
  peak: "10 月的消费为什么特别高？",
  shops: "餐饮增长主要来自哪些商家？",
  savings: "哪几个月的结余偏低？",
};
const titles = {
  overview: "近半年收支分析",
  food: "餐饮支出分析",
  peak: "10 月支出分析",
  shops: "餐饮商家分析",
  savings: "月度结余分析",
};
const takeaways = {
  overview: `11 月支出比 6 月增加 <b>¥2,020</b>，其中 <b>55.4%</b> 来自餐饮。10 月购物支出升至 <b>¥2,850</b>，是半年内的最高值。`,
  food: `餐饮支出从 6 月的 <b>¥1,200</b> 增至 11 月的 <b>¥2,320</b>，增幅 <b>93.3%</b>。8 月后连续三个月上升。`,
  shops: `街角食堂和禾木厨房合计增加 <b>¥910</b>，占餐饮增量的 <b>81.3%</b>。`,
  peak: `10 月支出 <b>¥8,900</b>，比 9 月多 <b>¥1,580</b>。其中购物增加 <b>¥1,170</b>，贡献了 <b>74.1%</b> 的增量。`,
  savings: `月均结余约 <b>¥6,232</b>，8 月和 10 月低于平均。10 月结余仅 <b>¥3,600</b>，当月支出最高。`,
};
const defaults = () => ({
  deep: false,
  protect: true,
  hideShop: false,
  hideNote: false,
});
const turn = (question, kind, config) => ({
  question,
  kind,
  config: { ...config },
});
const sample = () => [turn(starter, "overview", defaults())];
let turns = sample(),
  settings = defaults(),
  saved = [],
  archive = null,
  busy = null,
  stopped = null;
const layout = () => matchMedia("(max-width: 820px)").matches;
const scope = (c) => (c.deep ? "深度分析" : "汇总分析");
const protection = (c) => (c.protect ? "金额保护已开启" : "金额保护已关闭");
const current = () => turns.at(-1);
const steps = (kind) => [
  "读取账本科目与日期范围",
  "按月汇总收入和支出",
  {
    food: "对比餐饮支出与占比",
    shops: "按商家拆分餐饮增量",
    savings: "比较各月结余与储蓄率",
    peak: "核对 9 月与 10 月购物支出",
    overview: "对比 5 类支出的变化",
  }[kind],
  "生成图表与分析结论",
];
