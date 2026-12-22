import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ReportPaper } from "./ReportPaper";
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
