import {
  act,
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
  question: "查餐饮〔数字〕元",
  time_limit: 180,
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
const toggle = (name: string) =>
  fireEvent.click(screen.getByRole("switch", { name }));
const inDialog = () => within(screen.getByRole("dialog"));
async function ask(value = "查餐饮 9999 元") {
  fireEvent.change(field(), { target: { value } });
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
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  const dialog = await ask();
  expect(dialog.getByText("查餐饮〔数字〕元")).toBeVisible();
  expect(dialog.getByText(/本地显示示例/)).toBeVisible();
  expect(dialog.getByText(/{{m_abcdefgh}}/)).toBeVisible();
  expect(dialog.getByText(/请勿透露或确认金额/)).toBeVisible();
  expect(dialog.getByText(/预算档位/)).toBeVisible();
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
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  click("分析设置");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "深度分析",
    }),
  );
  const sw = (name: string) =>
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("switch", { name }),
    );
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
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(apply);
  const dialog = await ask();
  expect(dialog.getByText(/商家代号/)).toBeVisible();
  expect(dialog.getByText(/确认后允许发送真实金额/)).toBeVisible();
  expect(dialog.queryByText(/{{m_abcdefgh}}/)).toBeNull();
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
  expect(screen.getByRole("switch", { name: "金额保护" })).toBeChecked();
});

it("配置版本失效不重发，预览失败仍保留问题", async () => {
  const calls = mount(() => ({
    ok: false,
    status: 409,
    json: async () => ({ detail: "模型配置已改变" }),
  }));
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  fireEvent.change(field(), { target: { value: "餐饮支出" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(await screen.findByText("模型配置已改变")).toBeVisible();
  expect(field()).toHaveValue("餐饮支出");
  expect(calls.mock.calls.filter(([url]) => url.includes("step"))).toHaveLength(
    0,
  );
});

it("输入框直接切换明细权限和隐藏项，明文金额仍需确认且切换模式后重新确认", async () => {
  const calls = mount(() => ok(preview));
  await screen.findByRole("switch", { name: "金额保护" });
  fireEvent.change(field(), { target: { value: "八月支出分布" } });
  expect(screen.queryByRole("switch", { name: "隐藏商家" })).toBeNull();
  click("深度分析");
  toggle("隐藏商家");
  toggle("隐藏摘要");
  toggle("金额保护");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "发送问题" })).toBeDisabled();
  expect(screen.getByText(/包括单笔收支/)).toBeVisible();
  click("取消");
  expect(screen.getByRole("switch", { name: "金额保护" })).toBeChecked();
  toggle("金额保护");
  click("允许发送真实金额");
  click("汇总分析");
  expect(screen.getByRole("button", { name: "发送问题" })).toBeDisabled();
  toggle("金额保护");
  click("深度分析");
  expect(field()).toHaveValue("八月支出分布");
  click("发送问题");
  await screen.findByRole("dialog");
  expect(
    JSON.parse(String(calls.mock.calls.at(-1)?.[1]?.body)).scope,
  ).toMatchObject({
    mode: "deep",
    hide_merchant: true,
    hide_note: true,
    protect: true,
    share_amounts: false,
  });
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

it("关掉自动预览后回车和追问只发送一次，仍能手动预览，切换权限不误删对话", async () => {
  const previews: any[] = [];
  const steps = [
    { label: "直接回答", ok: false, reason: "数值或名称代号无效" },
    { label: "直接回答", ok: true },
  ];
  const calls = mount((path, data) => {
    if (path === "preview") {
      previews.push(data);
      return ok({ ...preview, ticket: "t" + previews.length });
    }
    if (path === "step")
      return ok({
        ...preview,
        ...data,
        sequence: 1,
        phase: "ready",
        steps,
        report: {
          ...savedReport,
          turns: [{ ...savedReport.turns[0], answer: "已核对", steps }],
        },
      });
    return ok({});
  });
  await screen.findByRole("switch", { name: "金额保护" });
  toggle("发送前预览");
  fireEvent.change(field(), { target: { value: "八月支出分布" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  fireEvent.keyDown(field(), { key: "Enter" });
  await screen.findByText("已核对");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByText("2 个步骤"));
  expect(screen.getByText(/数值或名称代号无效，已请模型修正/)).toBeVisible();
  expect(screen.queryByText(/已拒绝/)).toBeNull();
  fireEvent.change(field(), { target: { value: "再看看餐饮" } });
  click("发送问题");
  await waitFor(() => expect(field()).toHaveValue(""));
  expect(previews.map((p) => p.parent)).toEqual([undefined, "t1"]);
  fireEvent.change(field(), { target: { value: "明细" } });
  click("深度分析");
  expect(screen.getByText(/未保存的对话会移除/)).toBeVisible();
  click("取消");
  expect(screen.getByText("已核对")).toBeVisible();
  click("深度分析");
  click("切换并新建");
  expect(screen.queryByText("已核对")).toBeNull();
  expect(field()).toHaveValue("明细");
  click("发送预览");
  await screen.findByRole("dialog");
  expect(previews[2].parent).toBeUndefined();
  expect(previews[2].scope.mode).toBe("deep");
  expect(
    calls.mock.calls.filter(([url]) => url.endsWith("/step")),
  ).toHaveLength(2);
  fireEvent.click(inDialog().getByRole("switch", { name: "发送前预览" }));
  click("关闭");
  expect(screen.getByRole("switch", { name: "发送前预览" })).toBeChecked();
});

it("预览偏好只在本浏览器同一模型配置下沿用，手动预览仍需要确认", async () => {
  mount(() => ok(preview));
  await screen.findByRole("switch", { name: "金额保护" });
  const dialog = await ask();
  fireEvent.click(dialog.getByRole("switch", { name: "发送前预览" }));
  click("关闭");
  const first = render(<AnalysisPage revision="rev" />);
  expect(
    await within(first.container).findByRole("switch", { name: "发送前预览" }),
  ).not.toBeChecked();
  first.unmount();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      ok({ ...options, model: { ...options.model, version: "changed" } }),
    ),
  );
  const changed = render(<AnalysisPage revision="rev" />);
  expect(
    await within(changed.container).findByRole("switch", {
      name: "发送前预览",
    }),
  ).toBeChecked();
});
it("直接回答、生成报告、追问建议交替进行，保存后能重看对话和本地计算", async () => {
  const first = {
    ...savedReport.turns[0],
    question: "九月支出多少？",
    answer: "建议先核对餐饮。\n再查订阅。",
    steps: [],
    empty: false,
    facts: [
      {
        month: "2026-09",
        operation: "sum",
        field: "expenses",
        value: "25.50",
        unit: "CNY",
        labels: [],
      },
    ],
  };
  const last = {
    ...first,
    question: "怎么做？",
    facts: [],
    answer: "先关掉闲置订阅的自动续费。",
  };
  const turns = [first, savedReport.turns[0], last];
  const info = {
    id: "r1",
    title: "我的建议",
    saved_at: "2026-12-23T03:30:00Z",
  };
  let round = 0;
  mount((path, data) => {
    if (path === "preview")
      return ok({ ...preview, ticket: "session" + ++round });
    if (path === "step")
      return ok({
        ...preview,
        ...data,
        sequence: 1,
        phase: "ready",
        steps: [],
        report: { ...savedReport, turns: turns.slice(0, round) },
      });
    if (path === "history") return ok([info]);
    if (path === "r1")
      return ok({ ...info, report: { ...savedReport, turns } });
    return ok({});
  });
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  await ask(first.question);
  click("确认发送");
  await screen.findByText("保存对话");
  expect(screen.getByRole("log")).toHaveTextContent("25.50");
  expect(screen.queryByText("查看报告")).toBeNull();
  expect(screen.queryByText(/所选范围没有/)).toBeNull();
  await ask("画图");
  click("确认发送");
  const title = await screen.findByText("近半年收支分析");
  const workspace = title.closest(".ar-workspace");
  expect(workspace).toHaveAttribute("data-view", "report");
  await ask(last.question);
  click("确认发送");
  await screen.findByText(last.answer);
  expect(workspace).toHaveAttribute("data-view", "chat");
  expect(title).toBeInTheDocument();
  expect(screen.getByRole("log")).toHaveTextContent(last.answer);
  expect(screen.queryByText(/追问 .*怎么做/)).toBeNull();
  click("历史报告");
  fireEvent.click(await screen.findByText(info.title));
  const archive = await screen.findByLabelText("已保存的分析报告");
  expect(archive).toHaveTextContent(last.answer);
  expect(archive).toHaveTextContent("25.50");
});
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
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  await ask();
  click("确认发送");
  await screen.findByText("近半年收支分析");
  expect(field()).toHaveAttribute("placeholder", "继续追问这份报告…");
  for (const [q, label] of [
    ["看商家排行", "请授权商家权限"],
    ["比较变化", "模型连接失败"],
    ["按月对比", "追问 1 · 按月对比"],
  ]) {
    await ask(q);
    click("确认发送");
    await screen.findByText(label);
    expect(screen.getByText("近半年收支分析")).toBeVisible();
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

it("仅按会话保存报告，重看和删除不调用模型，重新分析必须重新预览", async () => {
  const info = {
    title: "我的报告",
    id: "r1",
    saved_at: "2026-12-23T03:30:00Z",
  };
  let saved = false;
  const calls = mount((path, data) => {
    if (path === "save") {
      expect(data).toEqual({ ticket: preview.ticket, title: info.title });
      saved = true;
      return ok(info);
    }
    if (path === "history") return ok(saved ? [info] : []);
    if (path === "r1")
      return ok({ ...info, report: { ...savedReport, revision: "older" } });
    if (path === "step")
      return ok({
        ...preview,
        sequence: 1,
        phase: "ready",
        report: savedReport,
        steps: [],
      });
    return ok(preview);
  });
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  click("历史报告");
  await screen.findByText("还没有保存的报告");
  click("关闭");
  await ask();
  click("确认发送");
  await screen.findByText("近半年收支分析");
  click("保存报告");
  expect(screen.getByRole("dialog")).toHaveTextContent("真实金额");
  const name = screen.getByLabelText("报告名称");
  fireEvent.change(name, { target: { value: " " } });
  expect(screen.getByText("保存到历史")).toBeDisabled();
  fireEvent.change(name, { target: { value: info.title } });
  click("保存到历史");
  await screen.findByText("已保存");
  click("历史报告");
  await screen.findByText(info.title);
  fireEvent.click(screen.getByText(info.title));
  expect(await screen.findByText(/账本已更新/)).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "分析问题" })).toBeNull();
  expect(screen.queryByText("模型可见记录")).toBeNull();
  click("重新分析");
  await screen.findByRole("dialog", { name: "发送预览" });
  const body = JSON.parse(String(calls.mock.calls.at(-1)?.[1]?.body));
  expect(body).toMatchObject({
    scope: { mode: "summary", protect: true },
    question: savedReport.turns[0].question,
  });
  expect(body.parent).toBeUndefined();
  expect(JSON.stringify(body)).not.toContain("older");
  click("关闭");
  click("历史报告");
  await screen.findByText(info.title);
  click("删除我的报告");
  click("取消");
  click("删除我的报告");
  click("确认删除");
  await screen.findByText("还没有保存的报告");
  expect(calls.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  expect(
    calls.mock.calls.filter(([url]) => url.endsWith("/step")),
  ).toHaveLength(1);
});

it("未配置模型仍能查看保存版，打开失败可重试，删除当前报告回到分析页", async () => {
  const info = {
    id: "one",
    title: "支出变化",
    saved_at: "2026-12-23T04:00:00Z",
  };
  let failed = false;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("options"))
      return ok({ ...options, model: { ...options.model, configured: false } });
    if (url.endsWith("history")) return ok([info]);
    if (url.endsWith("/one")) {
      if (!failed) {
        failed = true;
        throw new Error("暂时无法读取");
      }
      return init?.method === "DELETE"
        ? ok({ ok: true })
        : ok({
            ...info,
            report: { ...savedReport, generated_at: info.saved_at },
          });
    }
    throw new Error("unexpected " + url);
  });
  vi.stubGlobal("fetch", fetcher);
  render(<AnalysisPage revision="rev" />);
  await screen.findByText(/请先配置/);
  click("历史报告");
  fireEvent.click(await screen.findByText("支出变化"));
  await screen.findByText("暂时无法读取");
  fireEvent.click(screen.getByText("支出变化"));
  await screen.findByText(/只读历史/);
  click("返回分析");
  click("历史报告");
  fireEvent.click(await screen.findByText("支出变化"));
  await screen.findByText("重新分析");
  click("历史报告");
  await screen.findByRole("button", { name: "删除支出变化" });
  click("删除支出变化");
  click("确认删除");
  await screen.findByText("还没有保存的报告");
  click("关闭");
  expect(screen.getByText(/请先配置/)).toBeVisible();
  expect(
    fetcher.mock.calls.some(
      ([url]) => url.includes("preview") || url.includes("step"),
    ),
  ).toBe(false);
});

it("多步分析失败后展示部分结果，重试成功才可保存，保存失败可重试", async () => {
  let rounds = 0;
  const calls = mount((path, data) => {
    if (path === "save") throw new Error("状态目录只读");
    if (path === "preview") return ok({ ...preview, stale: true });
    if (path === "cancel") return ok({});
    rounds++;
    const steps = [{ label: "绘制图表", ok: false }];
    return ok({
      ...preview,
      ...data,
      sequence: data.sequence + 1,
      steps,
      phase: rounds === 1 ? "running" : rounds === 2 ? "error" : "ready",
      report: { ...savedReport, scope: { ...savedReport.scope, mode: "deep" } },
    });
  });
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  click("试试支出分析");
  expect(field()).toHaveValue("哪些支出增长最快？有没有异常消费？");
  click("发送问题");
  const dialog = await screen.findByRole("dialog", { name: "发送预览" });
  expect(within(dialog).getByText(/账本校验失败/)).toBeVisible();
  click("调整设置");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "深度分析",
    }),
  );
  click("应用设置");
  await ask();
  expect(screen.getByRole("dialog")).toHaveTextContent("街角食堂");
  click("确认发送");
  await screen.findByText(/分析未完成/);
  expect(screen.getByText(/绘制图表 · 未通过校验/)).toBeVisible();
  expect(screen.queryByText("保存报告")).toBeNull();
  click("重试");
  await screen.findByRole("dialog", { name: "发送预览" });
  click("确认发送");
  await screen.findByText("保存报告");
  click("查看报告");
  click("保存报告");
  const name = screen.getByLabelText("报告名称");
  fireEvent.keyDown(name, { key: "Enter" });
  await screen.findByText("状态目录只读");
  expect(screen.getByRole("dialog")).toHaveTextContent("来源流水");
  click("关闭");
  click("餐饮增长主要来自哪些商家？");
  expect(field()).toHaveValue("餐饮增长主要来自哪些商家？");
  click("分析设置");
  click("应用设置");
  click("分析设置");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "汇总分析",
    }),
  );
  fireEvent.change(screen.getByLabelText("结束日期"), {
    target: { value: "2026-12-01" },
  });
  expect(screen.getByText(/结束当前会话/)).toBeVisible();
  click("开始新分析");
  expect(screen.queryByText("收支分析报告")).toBeNull();
  expect(calls.mock.calls.at(-1)?.[0]).toMatch(/cancel$/);
});
it("加载失败可重试，旧快照和缺少模型给出操作入口", async () => {
  let n = 0;
  const configure = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (n++ === 0) throw new Error("账本不可用");
      return ok({
        ...options,
        model: { ...options.model, configured: false },
        stale: true,
      });
    }),
  );
  render(<AnalysisPage revision="" onModel={configure} />);
  await screen.findByText("账本不可用");
  click("重试");
  await screen.findByText(/使用上次有效快照/);
  click("配置查询模型");
  expect(configure).toHaveBeenCalledOnce();
  expect(field()).toBeDisabled();
});
it("拒绝错序响应，超时后停止，超时步骤不会覆盖当前记录", async () => {
  const pending = Promise.withResolvers<unknown>();
  let n = 0;
  const calls = mount((path) => {
    if (path !== "step") return ok(preview);
    if (n++ === 0)
      return ok({
        ...preview,
        sequence: 7,
        phase: "ready",
        report: savedReport,
      });
    return pending.promise;
  });
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  await ask();
  click("确认发送");
  await screen.findByText("分析步骤不匹配，请重试");
  await ask();
  vi.useFakeTimers();
  try {
    click("确认发送");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180001);
    });
    expect(screen.getByText(/已超过 3 分钟/)).toBeVisible();
    expect(calls.mock.calls.at(-1)?.[0]).toMatch(/cancel$/);
    pending.resolve(
      ok({ ...preview, sequence: 1, phase: "ready", report: savedReport }),
    );
  } finally {
    vi.useRealTimers();
  }
  expect(screen.queryByText("收支分析报告")).toBeNull();
});

it("汇总明文授权不能沿用到明细，切换权限保留已设置的隐藏项", async () => {
  mount(() => ok(preview));
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  click("分析设置");
  const sw = (name: string) =>
    within(screen.getByRole("dialog")).getByRole("switch", { name });
  fireEvent.click(sw("金额保护"));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "深度分析",
    }),
  );
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(screen.getByText("应用设置")).toBeDisabled();
  fireEvent.click(sw("隐藏商家"));
  fireEvent.click(sw("隐藏摘要"));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "汇总分析",
    }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "深度分析",
    }),
  );
  expect(sw("隐藏商家")).toBeChecked();
  expect(sw("隐藏摘要")).toBeChecked();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
});

it("发出前拦截的步骤不计入模型可见记录", async () => {
  mount((path) =>
    path === "step"
      ? ok({
          ...preview,
          sequence: 1,
          phase: "error",
          steps: [],
          report: null,
          note: "分析内容过长，本次未发送",
          request: null,
        })
      : ok(preview),
  );
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  await ask();
  click("确认发送");
  await screen.findByText(/本次未发送/);
  expect(screen.queryByText("模型可见记录")).toBeNull();
});

it("预览直接使用处理后的问题，分析进度和停止时间依据本轮额度", async () => {
  const pending = Promise.withResolvers<unknown>();
  mount((path) =>
    path === "step"
      ? pending.promise
      : ok({
          ...preview,
          request: { ...request, messages: [] },
          question: "处理后的问题",
          limit: 3,
          time_limit: 85,
        }),
  );
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  await ask();
  expect(screen.getByText("处理后的问题")).toBeVisible();
  vi.useFakeTimers();
  try {
    click("确认发送");
    expect(screen.getByText(/0 \/ 3 · 最长 85 秒/)).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(85001);
    });
    expect(screen.getByText(/已超过 85 秒/)).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("过程按用时、工具组和单次调用展开，追问保留各轮说明且不重复发送", async () => {
  const steps = [
    { label: "查找收支科目", ok: true, duration_ms: 0 },
    { label: "汇总账本收支", ok: true, duration_ms: 35 },
    { label: "计算统计量与变化", ok: true, duration_ms: 1200 },
    { label: "直接回答", ok: true, duration_ms: 2 },
  ];
  const first = {
    ...savedReport.turns[0],
    answer: "餐饮支出占比最高。",
    steps,
    elapsed_ms: 82050,
  };
  const last = {
    ...first,
    steps: [],
    question: "怎么做？",
    answer: "先核对餐饮明细。",
    elapsed_ms: 800,
  };
  const text = "先核对科目和交易月份。";
  const more = "再比较每项占比。";
  let turn = 0;
  const fetcher = mount((path, data) => {
    if (path === "preview") return ok({ ...preview, ticket: "p" + ++turn });
    if (path !== "step") return ok({});
    const base = { ...preview, ...data, sequence: data.sequence + 1 };
    if (turn === 1 && data.sequence === 0)
      return ok({
        ...base,
        phase: "running",
        steps: steps.slice(0, 2),
        activity: {
          0: {
            message: text,
            name: "list_accounts",
            arguments: {},
            result: { accounts: ["Expenses:Food"] },
          },
          1: {
            name: "get_statistics",
            arguments: {
              group: "account",
              account: "Expenses",
              month: "2026-08",
            },
            result: { rows: [{ expenses: "{{m_abcdefgh}}" }] },
          },
        },
      });
    if (turn === 1 && data.sequence === 1)
      return ok({
        ...base,
        phase: "running",
        steps: steps.slice(0, 3),
        activity: {
          2: {
            message: more,
            name: "calculate",
            arguments: { operation: "share" },
            result: { observation: "餐饮支出排在首位" },
          },
        },
      });
    return ok({
      ...base,
      phase: "ready",
      activity: {},
      steps: turn === 1 ? steps : [],
      report: { ...savedReport, turns: turn === 1 ? [first] : [first, last] },
    });
  });
  await screen.findByRole("switch", { name: "金额保护" });
  await ask();
  click("确认发送");
  expect(await screen.findByText(first.answer)).toBeVisible();
  const total = screen.getByText("用时 1 分钟 22 秒");
  expect(screen.getByText(text)).not.toBeVisible();
  const count = fetcher.mock.calls.length;
  fireEvent.click(total);
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.getByText(more)).toBeVisible();
  const group = screen.getByText("已调用 2 次工具");
  const item = screen.getByText("2026-08 · 科目支出");
  expect(item).not.toBeVisible();
  fireEvent.click(group);
  expect(item).toBeVisible();
  expect(screen.getByText("35 ms")).toBeVisible();
  expect(screen.queryByLabelText("工具参数和返回结果")).toBeNull();
  fireEvent.click(item);
  const output = await screen.findByLabelText("工具参数和返回结果");
  expect(output).toHaveTextContent('"group": "account"');
  expect(output).toHaveTextContent("{{m_abcdefgh}}");
  expect(screen.getByText("get_statistics")).toBeVisible();
  expect(screen.getByText("1 行")).toBeVisible();
  fireEvent.click(group);
  expect(output).not.toBeVisible();
  fireEvent.click(screen.getByText("计算支出占比"));
  expect(await screen.findByText(/餐饮支出排在首位/)).toBeVisible();
  fireEvent.click(total);
  expect(screen.getByText(first.answer)).toBeVisible();
  expect(fetcher.mock.calls.length).toBe(count);
  await ask(last.question);
  click("确认发送");
  await screen.findByText(last.answer);
  fireEvent.click(screen.getByText("用时不到 1 秒"));
  expect(screen.getByText(/未调用工具/)).toBeVisible();
  expect(screen.getByText(text)).not.toBeVisible();
  fireEvent.click(total);
  expect(screen.getByText(more)).toBeVisible();
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain(text);
  click("新分析");
  expect(screen.queryByText(more)).toBeNull();
});

it("正在查看的工具不会因下一批结果到达而收起，停止后仍能查看已完成的调用", async () => {
  const pending = Promise.withResolvers<unknown>();
  const last = Promise.withResolvers<unknown>();
  const steps = [
    { label: "汇总账本收支", ok: true, duration_ms: 4 },
    { label: "绘制图表", ok: true, duration_ms: 1 },
  ];
  const base = { ...preview, phase: "running", steps };
  mount((path, data) => {
    if (path !== "step") return ok(preview);
    if (data.sequence === 0)
      return ok({
        ...base,
        sequence: 1,
        steps: steps.slice(0, 1),
        activity: {
          0: {
            name: "get_statistics",
            arguments: { group: "month" },
            result: { rows: [{ label: "2026-08" }], sample_only: true },
          },
        },
      });
    return data.sequence === 1 ? pending.promise : last.promise;
  });
  await screen.findByRole("switch", { name: "金额保护" });
  await ask();
  click("确认发送");
  fireEvent.click(await screen.findByText("月度收支"));
  const output = await screen.findByLabelText("工具参数和返回结果");
  expect(screen.getByText("部分结果 · 1 行")).toBeVisible();
  pending.resolve(
    ok({
      ...base,
      sequence: 2,
      activity: {
        1: {
          name: "add_chart",
          arguments: { chart: "line" },
          result: { added: "line" },
        },
      },
    }),
  );
  await screen.findByText("2 个步骤");
  expect(output).toBeVisible();
  expect(screen.getByText("绘制折线图")).toBeVisible();
  click("停止分析");
  expect(output).toBeVisible();
  last.resolve(
    ok({ ...base, phase: "error", sequence: 3, note: "已过期的调用" }),
  );
  await screen.findByText(/已停止分析/);
  expect(screen.queryByText("已过期的调用")).toBeNull();
});

it("长流程先显示本轮结果摘要，按需展开每个实际步骤", async () => {
  const steps = Array.from({ length: 8 }, (_, i) => ({
    label: "核对第 " + (i + 1) + " 项",
    ok: true,
  }));
  const result = {
    ...savedReport,
    turns: [
      {
        ...savedReport.turns[0],
        empty: false,
        steps,
        blocks: [
          { kind: "bar", field: "expenses", dataset: "a" },
          {
            kind: "section",
            finding: {
              operation: "sum",
              field: "expenses",
              unit: "CNY",
              value: "12.80",
              observation: "",
              labels: [],
              rows: [],
            },
            dataset: "a",
            advice: "",
          },
        ],
        sources: {
          a: {
            spec: {
              group: "account",
              account: "Expenses",
              month: "",
              merchant: "",
            },
            rows: [
              {
                label: "Expenses:Food",
                income: "0",
                expenses: "12.80",
                net: "-12.80",
              },
            ],
            totals: null,
            truncated: false,
            details: [],
          },
        },
      },
    ],
  };
  mount((path) =>
    path === "step"
      ? ok({ ...preview, sequence: 1, phase: "ready", steps, report: result })
      : ok(preview),
  );
  await screen.findByRole("switch", { name: "金额保护", checked: true });
  await ask();
  click("确认发送");
  const heading = await screen.findByText("8 个步骤");
  expect(screen.getByText("整理科目数据")).toBeVisible();
  expect(screen.getByText("生成 1 张图表")).toBeVisible();
  expect(screen.getByText("核对 1 项计算结果")).toBeVisible();
  expect(screen.getByText("核对第 1 项")).not.toBeVisible();
  fireEvent.click(heading);
  expect(screen.getByText("核对第 1 项")).toBeVisible();
});

it("仅本地匹配即使关闭预览也要先确认完整条件", async () => {
  const calls = mount((path, data) => {
    if (path === "preview") {
      expect(data.scope.compare_period).toBe(true);
      expect(data.scope.conditions).toEqual([
        [{ field: "posting_memo", op: "contains", word: "牛奶" }],
      ]);
      return ok({
        ...preview,
        confirmation: true,
        condition_label: "（分录备注包含「牛奶」）",
      });
    }
    return ok({
      ...preview,
      sequence: 1,
      steps: [],
      phase: "clarification",
      note: "请补充月份",
    });
  });
  await screen.findByRole("switch", { name: "金额保护" });
  const pref = screen.getByRole("switch", { name: "发送前预览" });
  if ((pref as HTMLInputElement).checked) fireEvent.click(pref);
  click("深度分析");
  click("文字筛选与备注");
  fireEvent.change(inDialog().getByLabelText("备注权限"), {
    target: { value: "local" },
  });
  const baseline =
    inDialog().getByLabelText("允许用同期全部收支计算占比和模拟结余");
  expect(baseline).not.toBeChecked();
  fireEvent.click(baseline);
  const match = inDialog().getByLabelText("匹配方式 1.1");
  fireEvent.change(match, { target: { value: "is_empty" } });
  expect(inDialog().getByLabelText("关键词 1.1")).toBeDisabled();
  fireEvent.change(match, { target: { value: "contains" } });
  expect(inDialog().getByRole("button", { name: "应用设置" })).toBeDisabled();
  fireEvent.change(inDialog().getByLabelText("关键词 1.1"), {
    target: { value: "牛奶" },
  });
  click("应用设置");
  const dialog = await ask("按月汇总");
  expect(dialog.getByText("（分录备注包含「牛奶」）")).toBeVisible();
  expect(calls.mock.calls.some(([url]) => url.endsWith("/step"))).toBe(false);
  click("确认发送");
  await screen.findByText("请补充月份");
  expect(
    JSON.parse(
      String(
        calls.mock.calls.find(([url]) => url.endsWith("/step"))?.[1]?.body,
      ),
    ).confirm,
  ).toBe(true);
});

it("撤销本地条件不把原草稿带到汇总模式", async () => {
  mount(() => ok({ ...preview, confirmation: true }));
  await screen.findByRole("switch", { name: "金额保护" });
  click("深度分析");
  click("文字筛选与备注");
  fireEvent.change(inDialog().getByLabelText("备注权限"), {
    target: { value: "local" },
  });
  fireEvent.change(inDialog().getByLabelText("关键词 1.1"), {
    target: { value: "牛奶" },
  });
  click("应用设置");
  const dialog = await ask("牛奶支出");
  fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
  click("汇总分析");
  expect(field()).toHaveValue("");
});
