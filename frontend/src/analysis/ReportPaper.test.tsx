import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DirectAnswer, ReportPaper, summary } from "./ReportPaper";
import { Chart, Metrics } from "./Charts";
import type { Report, Source } from "./types";

const totals = { income: "1500.123", expenses: "600.10", net: "900.023" };
const source: Source = {
  spec: { group: "month", account: "", month: "", merchant: "" },
  query: "",
  truncated: false,
  totals,
  rows: [
    { label: "2026-08", income: "500.123", expenses: "200", net: "300.123" },
    { label: "2026-09", income: "1000", expenses: "400.10", net: "599.90" },
  ],
  details: [
    {
      label: "2026-09-01",
      account: "Expenses:Food",
      merchant: "街角食堂",
      narration: "午饭",
      income: "0",
      expenses: "20",
      net: "-20",
    },
  ],
  more_details: false,
};
const report: Report = {
  revision: "snapshot_A",
  stale: true,
  today: "2026-12-01",
  scope: {
    start: "2026-08-01",
    end: "2026-09-30",
    currency: "CNY",
    mode: "deep",
    protect: true,
    hide_merchant: false,
    hide_note: false,
    share_amounts: false,
  },
  turns: [
    {
      question: "分析餐饮开销",
      steps: [],
      warnings: [],
      empty: false,
      sources: {
        a: source,
        b: { ...source, spec: { ...source.spec, group: "account" } },
      },
      blocks: [
        { kind: "metric", dataset: "a" },
        { kind: "line", field: "both", dataset: "a" },
        { kind: "pie", field: "expenses", dataset: "b" },
      ],
    },
  ],
};
it("多图同屏展示，键盘聚焦和表格保留完整精度，来源使用快照", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  render(<ReportPaper report={report} revision="snapshot_B" />);
  expect(screen.getByText(/账本已更新/)).toBeVisible();
  expect(screen.getByText(/上次有效快照/)).toBeVisible();
  expect(screen.getByText(/1,500.123/)).toBeVisible();
  expect(screen.getByText("33.3%")).toBeVisible();
  const chart = screen.getByRole("region", { name: "月度收支趋势" });
  const first = within(chart).getByRole("button", { name: /2026-08.*500.123/ });
  fireEvent.focus(first);
  expect(within(chart).getByRole("status")).toHaveTextContent("500.123");
  fireEvent.click(within(chart).getByLabelText("切换表格"));
  expect(within(chart).getByRole("table")).toHaveTextContent("599.90");
  fireEvent.click(within(chart).getByLabelText("数据来源"));
  expect(screen.getByRole("dialog")).toHaveTextContent("街角食堂");
  fireEvent.click(screen.getByLabelText("关闭"));
  expect(fetcher).not.toHaveBeenCalled();
});

it("对话和报告在同一行标明最高商家、单店金额和占比，兼容旧版占比", () => {
  const fact = {
    operation: "share",
    field: "expenses" as const,
    unit: "%",
    value: "94.36",
    labels: ["商家_abc"],
    observation: "最高项占比",
    rows: [],
    month: "",
    merchant: "",
    account: "Expenses:Food",
    top_amount: "8826.90",
    top_currency: "CNY",
  };
  const turn = { ...report.turns[0], answer: "见本地计算。", facts: [fact] };
  render(<DirectAnswer turn={turn} />);
  expect(screen.getByText(/商家_abc/)).toHaveTextContent(/8,826.90.*94.36%/);
  const section = {
    kind: "section" as const,
    dataset: "a",
    finding: fact,
    advice: "",
  };
  expect(summary({ ...turn, blocks: [section] })).toMatch(
    /商家_abc.*8,826.90.*94.36%/,
  );
  expect(
    summary({
      ...turn,
      blocks: [{ ...section, finding: { ...fact, top_amount: null } }],
    }),
  ).toContain("94.36%");
});
it("构成图可选分组和返回合计", () => {
  render(<ReportPaper report={report} revision={report.revision} />);
  const pie = within(screen.getByRole("region", { name: "支出构成" }));
  fireEvent.click(pie.getByRole("button", { name: /33.3%/ }));
  expect(pie.getByRole("status")).toHaveTextContent("2026-08");
  fireEvent.click(pie.getByRole("button", { name: "查看合计" }));
  expect(pie.getByRole("status")).toHaveTextContent("600.10");
});
it("负数绘制条形图，增量表标出无法计算的增幅和计算口径", () => {
  const turn = report.turns[0];
  render(
    <ReportPaper
      report={{
        ...report,
        turns: [
          {
            ...turn,
            sources: {
              b: {
                ...turn.sources.b,
                query: "SELECT date",
                rows: [{ ...source.rows[0], net: "-123.45" }],
                more_details: true,
              },
            },
            blocks: [
              { kind: "bar", field: "net", dataset: "b" },
              {
                kind: "section",
                dataset: "b",
                advice: "建议核对大额支出。",
                finding: {
                  operation: "contribution",
                  field: "expenses",
                  value: null,
                  unit: "CNY",
                  observation: "增长来源",
                  labels: ["餐饮"],
                  rows: [
                    {
                      label: "餐饮",
                      first: "0",
                      last: "42",
                      difference: "42",
                      growth: null,
                      contribution: "50.00",
                    },
                  ],
                },
              },
            ],
          },
          {
            ...turn,
            question: "补充",
            warnings: ["范围内无数据"],
            empty: true,
          },
        ],
      }}
      revision={report.revision}
    />,
  );
  expect(screen.getByText(/123.45/)).toBeVisible();
  expect(screen.getByText("建议核对大额支出。")).toBeVisible();
  expect(screen.getByText("50.00%")).toBeVisible();
  expect(screen.getByText("—")).toBeVisible();
  expect(screen.getByText(/追问 1/)).toBeVisible();
  expect(screen.getByText("范围内无数据")).toBeVisible();
  const section = within(screen.getByRole("region", { name: "支出增长来源" }));
  fireEvent.click(section.getByLabelText("数据来源"));
  expect(screen.getByRole("dialog")).toHaveTextContent("末月减去首月");
  expect(screen.getByRole("dialog")).toHaveTextContent("SELECT date");
  expect(screen.getByRole("dialog")).toHaveTextContent("仅前 100 条");
});

it("跨年外币趋势能查看零值和大金额，单一类别的图例可用键盘", () => {
  const rows = [
    { label: "2025-12", income: "100000", net: "100000", expenses: "0" },
    { label: "2026-01", income: "120000", net: "120000", expenses: "0" },
  ];
  const data = {
    ...source,
    rows,
    totals: { income: "220000", net: "220000", expenses: "0" },
  };
  const only = { ...data, rows: [{ ...rows[0], label: "" }], totals: rows[0] };
  render(
    <>
      <Metrics data={data} currency="JPY" />
      <Metrics data={{ ...data, totals: null }} currency="JPY" />
      <Metrics data={only} currency="JPY" />
      <Chart
        data={data}
        block={{ kind: "line", field: "income", dataset: "a" }}
        unit="JPY"
      />
      <Chart
        data={data}
        block={{ kind: "line", field: "expenses", dataset: "a" }}
        unit="JPY"
      />
      <Chart
        data={only}
        block={{ kind: "pie", field: "income", dataset: "b" }}
        unit="JPY"
      />
      <Chart
        data={only}
        block={{ kind: "bar", field: "expenses", dataset: "b" }}
        unit="JPY"
      />
    </>,
  );
  expect(screen.getAllByText("220,000.00 JPY").length).toBeGreaterThan(0);
  const point = screen.getByRole("button", { name: /2026-01.*120,000/ });
  fireEvent.pointerOver(point, { pointerType: "mouse" });
  fireEvent.click(point);
  expect(point).toHaveAttribute("aria-pressed", "true");
  const slice = screen.getByRole("button", { name: /未填写.*100.0%/ });
  fireEvent.pointerOver(slice, { pointerType: "mouse" });
  fireEvent.focus(slice);
  expect(slice).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByText("2025-12")).toHaveLength(2);
});
it("查询表标记截断，隐藏的摘要列不显示，百分比和负贡献可追溯", () => {
  const finding = {
    operation: "growth",
    field: "expenses" as const,
    unit: "%",
    value: "-20.00",
    observation: "下降",
    labels: [""],
    rows: [
      {
        label: "",
        first: "10",
        last: "8",
        difference: "-2",
        growth: "-20",
        contribution: null,
      },
    ],
  };
  const turn: Report["turns"][number] = {
    ...report.turns[0],
    sources: {
      t: {
        ...source,
        rows: [
          {
            label: "2026-09-02",
            merchant: "",
            account: "Expenses:Food",
            net: "-1",
            income: "0",
            expenses: "1",
          },
        ],
        spec: { ...source.spec, group: "transactions" },
        truncated: true,
        totals: null,
        details: [],
      },
      e: { ...source, rows: [], totals: null },
      a: { ...source, spec: { ...source.spec, account: "Expenses" } },
    },
    blocks: [
      { kind: "table", dataset: "t" },
      { kind: "table", dataset: "e" },
      { kind: "line", dataset: "a", field: "expenses" },
      { kind: "section", dataset: "a", finding, advice: "" },
    ],
  };
  expect(summary(turn)).toContain("-20.00%");
  expect(summary({ ...turn, blocks: [] })).toContain("核对");
  render(<ReportPaper report={{ ...report, turns: [turn] }} revision="" />);
  expect(screen.getByText(/仅前 1000 行/)).toBeVisible();
  expect(screen.queryByText("摘要")).toBeNull();
  expect(screen.getByText("所选范围没有匹配的收支。")).toBeVisible();
  const section = within(screen.getByRole("region", { name: "支出首末增幅" }));
  fireEvent.click(section.getByLabelText("数据来源"));
  expect(screen.getByRole("dialog")).toHaveTextContent("按原币种计算");
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { bubbles: false }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("关键发现只用本地证据，把首末月差额、贡献和异常讲清楚", () => {
  const base = report.turns[0];
  const turn: Report["turns"][number] = {
    ...base,
    blocks: [
      ...base.blocks,
      {
        kind: "section",
        dataset: "b",
        advice: "建议核对餐饮明细。",
        finding: {
          operation: "contribution",
          field: "expenses",
          unit: "CNY",
          value: "200.10",
          labels: ["Expenses:Food"],
          fastest_growth: ["Expenses:Food"],
          observation: "按首末月增量从高到低",
          rows: [
            {
              label: "Expenses:Food",
              first: "200",
              last: "400.10",
              difference: "200.10",
              growth: "100.05",
              contribution: "100.00",
            },
          ],
        },
      },
      {
        kind: "section",
        dataset: "a",
        advice: "",
        finding: {
          operation: "anomaly",
          field: "expenses",
          unit: "CNY",
          value: null,
          labels: ["2026-09"],
          observation: "偏离中位数，建议核对",
          rows: [],
        },
      },
    ],
  };
  render(<ReportPaper report={{ ...report, turns: [turn] }} revision="" />);
  const lead = screen.getByRole("note", { name: "关键发现" });
  expect(lead).toHaveTextContent("9 月支出比 8 月增加 ¥200.10");
  expect(lead).toHaveTextContent("Food");
  expect(lead).toHaveTextContent("100.00%");
  expect(lead).toHaveTextContent("9 月支出 ¥400.10");
  expect(screen.getByText(/Food 增幅最高，增长 100.05%/)).toBeVisible();
  expect(summary(turn)).toContain("Food");
});

it("对话预算与排除模拟分开标示金额、基准、假设和异常", () => {
  const base = {
    field: "expenses" as const,
    unit: "CNY",
    labels: [],
    rows: [],
    account: "Expenses:Food",
    merchant: "",
    month: "",
  };
  const turn = {
    ...report.turns[0],
    blocks: [],
    answer: "按你选择的条件模拟。",
    facts: [
      {
        ...base,
        operation: "simulate_budget",
        observation: "模拟下调所选科目",
        value: "14.77",
        local: {
          start: "2026-06-16",
          end: "2026-07-31",
          expense: "147.65",
          reduction: 10,
          baseline_net: "-47.65",
          simulated_net: "-32.88",
        },
      },
      {
        ...base,
        operation: "exclude_expense",
        observation: "假设排除整类",
        value: "550.00",
        labels: ["2026-03"],
        local: {
          selection: "category" as const,
          date: "",
          user_mentioned_once: false,
          baseline_net: "350.00",
          simulated_net: "900.00",
          baseline_rank: 4,
          simulated_rank: 1,
          baseline_anomaly: true,
          simulated_anomaly: false,
        },
      },
    ],
  };
  render(<DirectAnswer turn={turn} />);
  const budget = screen.getByRole("region", { name: "预算模拟" });
  expect(budget).toHaveTextContent(/10%.*14.77/);
  expect(budget).toHaveTextContent(/原结余.*47.65.*模拟结余.*32.88/);
  const exclude = screen.getByRole("region", { name: "排除支出模拟" });
  expect(exclude).toHaveTextContent(/整类.*550.00/);
  expect(exclude).toHaveTextContent(/第 4.*第 1/);
  expect(exclude).toHaveTextContent(/异常.*未见异常/);
  expect(exclude).toHaveTextContent("未修改账本");
});

it("文字未通过核验时只展示本地结果和提示，避免给提示标上 AI 解读", () => {
  const turn = {
    ...report.turns[0],
    local_only: true,
    answer: "本轮 AI 解读未通过核验，仅显示本地计算。",
    facts: [
      {
        field: "expenses" as const,
        operation: "sum",
        value: "14.77",
        unit: "CNY",
        labels: [],
        rows: [],
        account: "Expenses:Food",
        merchant: "",
        month: "",
        observation: "",
      },
    ],
  };
  render(<DirectAnswer turn={turn} />);
  expect(screen.getByText(/未通过核验/)).toBeVisible();
  expect(screen.getByText(/Expenses:Food.*14.77/)).toBeVisible();
  expect(screen.queryByText(/AI 解读 · 仅供参考/)).toBeNull();
});

it("同日同金额排除单笔时显示来源行、科目和已隐藏的商家代号", () => {
  const facts = ["Food", "Online"].map((name, i) => ({
    field: "net" as const,
    unit: "CNY",
    labels: ["2026-07"],
    rows: [],
    account: "",
    merchant: "",
    month: "",
    operation: "exclude_expense",
    observation: "假设排除这笔交易",
    value: "20.00",
    local: {
      selection: "receipt" as const,
      date: "2026-07-02",
      user_mentioned_once: true,
      receipt: {
        row: i + 1,
        merchant: ["商家_abcd", "商家_efgh"][i],
        accounts: ["Expenses:" + name],
      },
      baseline_net: "-40.00",
      simulated_net: "-20.00",
      baseline_rank: 1,
      simulated_rank: 1,
      baseline_anomaly: null,
      simulated_anomaly: null,
    },
  }));
  const turn = { ...report.turns[0], answer: "按交易分别模拟。", facts };
  render(<DirectAnswer turn={turn} />);
  const cards = screen.getAllByRole("region", { name: "排除支出模拟" });
  expect(cards[0]).toHaveTextContent(/第 1 行.*商家_abcd.*Expenses:Food/);
  expect(cards[1]).toHaveTextContent(/第 2 行.*商家_efgh.*Expenses:Online/);
});

it("报告里用实际日期范围核对笔数、折算频率、笔均和中位数", () => {
  const finding = {
    operation: "purchase_size",
    field: "expenses" as const,
    unit: "CNY",
    labels: [],
    rows: [],
    observation: "笔均支出增加",
    value: null,
    local: {
      periods: [
        {
          start: "2026-08-20",
          end: "2026-08-31",
          count: 0,
          per_30_days: "0.00",
          mean: null,
          median: null,
        },
        {
          start: "2026-09-01",
          end: "2026-09-30",
          count: 3,
          per_30_days: "3.00",
          mean: "3340.00",
          median: "10.00",
        },
      ],
    },
  };
  render(
    <ReportPaper
      report={{
        ...report,
        turns: [
          {
            ...report.turns[0],
            blocks: [{ kind: "section", dataset: "a", finding, advice: "" }],
          },
        ],
      }}
      revision={report.revision}
    />,
  );
  const panel = screen.getByRole("region", { name: "单次消费" });
  expect(panel).toHaveTextContent(/2026-08-20.*2026-08-31/);
  expect(panel).toHaveTextContent(/笔均.*3,340.00/);
  expect(panel).toHaveTextContent(/中位数.*10.00/);
  expect(panel).toHaveTextContent("偶数笔取中间两笔的平均值");
  expect(panel).toHaveTextContent("—");
  expect(panel).not.toHaveTextContent("undefined");
  expect(panel.textContent?.match(/单次消费/g)).toHaveLength(1);
});
