import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import AnalysisPage from "./AnalysisPage";

const options = {
  today: "2026-12-01",
  currency: "CNY",
  currencies: ["CNY", "JPY"],
  revision: "rev",
  stale: false,
  model: {
    configured: true,
    version: "model-1",
    model: "test",
    provider: "DeepSeek",
    base_url: "https://example.org",
  },
};
const request = {
  model: "test",
  messages: [
    { role: "system", content: "工具规则" },
    { role: "user", content: JSON.stringify({ question: "查餐饮〔数字〕元" }) },
  ],
  tools: [],
};
const preview = {
  ticket: "private",
  phase: "preview",
  request,
  sequence: 0,
  limit: 20,
  revision: "rev",
  stale: false,
};
function ok(value: unknown) {
  return { ok: true, json: async () => value };
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const field = () => screen.getByRole("textbox", { name: "分析问题" });
async function ask() {
  fireEvent.change(field(), { target: { value: "查餐饮 9999 元" } });
  click("发送问题");
  return within(await screen.findByRole("dialog", { name: "发送预览" }));
}
function mount(fn: (path: string, data: any) => unknown) {
  const calls = vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split("/").at(-1)!;
    if (path === "options") return ok(options);
    return fn(path, JSON.parse(String(init?.body || "{}")));
  });
  vi.stubGlobal("fetch", calls);
  render(<AnalysisPage revision="rev" onModel={() => {}} />);
  return calls;
}
it("预览仅显示模型可见的问题，确认前不发送，停止后忽略迟到响应", async () => {
  const delayed = Promise.withResolvers<unknown>();
  const calls = mount((path) =>
    path === "step" ? delayed.promise : ok(preview),
  );
  await screen.findByText("金额保护已开启");
  const dialog = await ask();
  expect(dialog.getByText("查餐饮〔数字〕元")).toBeVisible();
  expect(dialog.queryByText(/9999/)).toBeNull();
  const data = JSON.parse(String(calls.mock.calls.at(-1)?.[1]?.body));
  expect(data.scope).toMatchObject({
    protect: true,
    mode: "summary",
    start: "2026-06-01",
    end: "2026-11-30",
  });
  expect(calls.mock.calls.some(([url]) => url.endsWith("/step"))).toBe(false);
  click("确认发送");
  await screen.findByText("停止分析");
  click("停止分析");
  delayed.resolve(ok({ ...preview, phase: "clarification", note: "迟到结果" }));
  await waitFor(() => expect(calls.mock.calls.at(-1)?.[0]).toMatch(/cancel$/));
  expect(screen.queryByText("迟到结果")).toBeNull();
  expect(field()).toHaveValue("查餐饮 9999 元");
});

it("深度分析可隐藏商家与摘要，选择明文金额须单独确认，关闭预览释放会话", async () => {
  const calls = mount(() => ok(preview));
  await screen.findByText("金额保护已开启");
  click("分析设置");
  click("深度分析");
  const sw = (name: string) =>
    fireEvent.click(screen.getByRole("switch", { name }));
  sw("隐藏商家");
  sw("隐藏摘要");
  sw("金额保护");
  const apply = screen.getByRole("button", { name: "应用设置" });
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(screen.getByLabelText("开始日期"), {
    target: { value: "2027-01-01" },
  });
  expect(apply).toBeDisabled();
  click("最近六个完整自然月");
  fireEvent.change(screen.getByLabelText("币种"), { target: { value: "JPY" } });
  fireEvent.click(apply);
  const dialog = await ask();
  expect(dialog.getByText(/商家代号/)).toBeVisible();
  expect(
    JSON.parse(String(calls.mock.calls.at(-1)?.[1]?.body)).scope,
  ).toMatchObject({
    mode: "deep",
    protect: false,
    share_amounts: true,
    hide_note: true,
    hide_merchant: true,
    currency: "JPY",
  });
  click("关闭");
  expect(calls.mock.calls.at(-1)?.[0]).toMatch(/cancel$/);
  click("新分析");
  expect(screen.getByText("金额保护已开启")).toBeVisible();
});

it("配置版本失效不重发，预览失败仍保留问题", async () => {
  const calls = mount(() => ({
    ok: false,
    status: 409,
    json: async () => ({ detail: "模型配置已改变" }),
  }));
  await screen.findByText("金额保护已开启");
  fireEvent.change(field(), { target: { value: "餐饮支出" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(await screen.findByText("模型配置已改变")).toBeVisible();
  expect(field()).toHaveValue("餐饮支出");
  expect(calls.mock.calls.filter(([url]) => url.includes("step"))).toHaveLength(
    0,
  );
});

const savedReport = {
  ...options,
  scope: {
    start: "2026-06-01",
    end: "2026-11-30",
    currency: "CNY",
    mode: "summary",
    protect: true,
    share_amounts: false,
    hide_note: false,
    hide_merchant: false,
  },
  turns: [
    {
      question: "查餐饮 9999 元",
      steps: [{ label: "汇总账本收支", ok: true }],
      warnings: [],
      sources: {},
      blocks: [],
      empty: true,
    },
  ],
};
it("每次追问都预览，权限不足或失败保留原报告，成功后追加章节", async () => {
  const previews: any[] = [];
  mount((path, data) => {
    if (path === "preview") {
      previews.push(data);
      return ok({ ...preview, ticket: "ticket" + previews.length });
    }
    if (path === "cancel") return ok({});
    const result = {
      ...preview,
      ...data,
      sequence: 1,
      steps: savedReport.turns[0].steps,
      phase: "ready",
      report: savedReport,
    };
    if (previews.length === 2)
      return ok({
        ...result,
        phase: "clarification",
        note: "请授权商家权限",
        report: null,
      });
    if (previews.length === 3)
      return ok({
        ...result,
        phase: "error",
        note: "模型连接失败",
        report: null,
      });
    if (previews.length === 4)
      return ok({
        ...result,
        report: {
          ...savedReport,
          turns: [
            ...savedReport.turns,
            { ...savedReport.turns[0], question: "按月对比" },
          ],
        },
      });
    return ok(result);
  });
  await screen.findByText("金额保护已开启");
  await ask();
  click("确认发送");
  await screen.findByText("收支分析报告");
  expect(field()).toHaveAttribute("placeholder", "继续追问这份报告…");
  for (const [q, label] of [
    ["看商家排行", "请授权商家权限"],
    ["比较变化", "模型连接失败"],
    ["按月对比", "追问 1 · 按月对比"],
  ]) {
    fireEvent.change(field(), { target: { value: q } });
    click("发送问题");
    await screen.findByText("确认发送");
    click("确认发送");
    await screen.findByText(label);
    expect(screen.getByText("收支分析报告")).toBeVisible();
  }
  expect(previews.map((d) => d.parent)).toEqual([
    undefined,
    "ticket1",
    "ticket2",
    "ticket2",
  ]);
  expect(JSON.stringify(previews[1])).not.toContain("9999");
  expect(screen.getByRole("log")).toHaveTextContent("查餐饮 9999 元");
  click("模型可见记录");
  expect(screen.getByRole("dialog")).toHaveTextContent("第 4 轮");
});
