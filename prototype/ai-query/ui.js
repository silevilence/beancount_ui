"use strict";
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const paths = {
  spark:
    "M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3Z M19 1V8 M15.5 4.5H22.5",
  cube: "m12 2 9 5v10l-9 5-9-5V7Z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
  plug: "m14 3-3 4m10 3-4 3M9 5l10 10M10 6l-5 5q-3 3 1 7t7 1l5-5M6 18l-4 4",
  db: "M3 6a9 4 0 1 0 18 0 9 4 0 1 0-18 0v12a9 4 0 0 0 18 0V6 M3 12a9 4 0 0 0 18 0",
  reset: "M3 4v6h6 M3 10a9 9 0 1 1 1 7",
  clock: "M3 5v5h5 M3 10a9 9 0 1 1 1 7 M12 7v6l3 2",
  send: "M21 3 2 10l8 4 4 8Z M10 14 21 3",
  pie: "M10 3a9 9 0 1 0 11 11H10z M14 2v8h8a9 9 0 0 0-8-8Z",
  trend: "m2 18 7-7 4 4 9-10 M15 5h7v7",
  cart: "M2 3h3l3 13h11l3-9H6 M10 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0 M19 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  chart: "M3 3v18h18 M8 16v-5 M13 16V5 M18 16V9",
  table: "M3 4h18v16H3z M3 10h18 M3 15h18 M10 10v10",
  code: "m7 7-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16",
  copy: "M9 9h12v12H9z M15 5V3H3v12h2",
  edit: "m4 16 13-13q1-1 2 0l2 2q1 1 0 2L8 20l-5 1Z M15 5l4 4",
  play: "M6 4v16l13-8Z",
  eye: "M2 12Q12-4 22 12Q12 28 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  hide: "M3 3l18 18M10 4q8 0 12 8l-2 3M5 7l-3 5q5 10 15 6",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  check: "m4 12 5 5L20 6",
  shield: "M12 2 3 6v5q1 8 9 11 8-3 9-11V6Z M8 12l3 3 5-6",
  close: "M5 5l14 14M19 5 5 19",
  next: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  lock: "M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3",
};
const icon = (name) =>
  '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path d="' +
  paths[name] +
  '"/></svg>';
document.querySelectorAll("[data-icon]").forEach((el) => {
  const glyph = el.dataset.icon;
  el.insertAdjacentHTML(
    "afterbegin",
    glyph === "copy"
      ? '<span class="swap">' + icon(glyph) + icon("check") + "</span>"
      : icon(glyph),
  );
});
function route() {
  $("toast").textContent = "";
  const page = ["model", "mcp"].includes(location.hash.slice(1))
    ? location.hash.slice(1)
    : "query";
  document
    .querySelectorAll("main>section")
    .forEach((s) => (s.hidden = s.id !== page));
  document
    .querySelectorAll("nav a")
    .forEach((a) =>
      a.hash === "#" + page
        ? a.setAttribute("aria-current", "page")
        : a.removeAttribute("aria-current"),
    );
  document.title = $(page).querySelector("h1").textContent + " · 日用账本演示";
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
route();
function toast(text) {
  $("toast").textContent = text;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("toast").textContent = ""), 2400);
}
function modal(title, html) {
  $("dialogTitle").textContent = title;
  $("content").innerHTML = html;
  $("dialog").showModal();
}
$("close").onclick = () => $("dialog").close();
function confirmAction(title, text, action, fn) {
  modal(
    title,
    "<p>" +
      text +
      '</p><div class="inline end"><button class="ghost" id="no">取消</button><button class="primary" id="yes">' +
      action +
      "</button></div>",
  );
  $("no").onclick = () => $("dialog").close();
  $("yes").onclick = () => {
    $("dialog").close();
    fn();
  };
}
$("reset").onclick = () =>
  confirmAction(
    "恢复演示数据？",
    "清空本次查询历史和配置，恢复预设的演示模型并关闭 MCP。",
    "恢复默认",
    () => location.reload(),
  );
async function copyText(button, value, label) {
  try {
    await navigator.clipboard.writeText(value);
    button.classList.add("copied");
    setTimeout(() => button.classList.remove("copied"), 1600);
    toast(label + "已复制");
  } catch {
    modal(
      "手动复制" + label,
      '<p>浏览器未允许直接复制。请复制下方已选中的内容。</p><textarea aria-label="复制内容" readonly>' +
        esc(value) +
        "</textarea>",
    );
    $("content").lastElementChild.select();
  }
}
function highlight(src) {
  return esc(src).replace(
    /&quot;.*?&quot;|'[^']*'|\b(?:SELECT|WHERE|AND|AS|GROUP BY|ORDER BY|DESC|sum|year|month|currency)\b|\d{4}-\d{2}-\d{2}/g,
    (t) => {
      const cls = /^['&]/.test(t)
        ? "string"
        : /^[a-z]/.test(t)
          ? "field"
          : /^\d/.test(t)
            ? "date"
            : "keyword";
      return '<span class="' + cls + '">' + t + "</span>";
    },
  );
}
