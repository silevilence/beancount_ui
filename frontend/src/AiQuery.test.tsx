import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import AdvancedQuery from "./AdvancedQuery";

it("AI 生成后运行只读查询、按币种绘图并可核对表格", async () => {
  const query =
    "SELECT year, month, currency, sum(number) AS total GROUP BY year, month, currency";
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () =>
      url.endsWith("config")
        ? { configured: true, model: "demo", version: "v1" }
        : url.endsWith("generate")
          ? { query }
          : {
              revision: "r",
              columns: ["year", "month", "currency", "total"],
              rows: [
                ["2026", "8", "JPY", "100"],
                ["2026", "8", "CNY", "5.12"],
                ["2026", "9", "CNY", "25.50"],
              ],
            },
  }));
  vi.stubGlobal("fetch", fetcher);
  render(<AdvancedQuery revision="r" onModel={() => {}} />);
  await screen.findByText("demo");
  fireEvent.change(screen.getByLabelText("查账问题"), {
    target: { value: "每个月的支出" },
  });
  fireEvent.click(screen.getByText("生成并查询"));
  await screen.findByText("30.62 CNY");
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toHaveProperty(
    "version",
    "v1",
  );
  fireEvent.click(screen.getByText("近半年收入"));
  expect(screen.getByText(/问题已修改/)).toBeVisible();
  expect(screen.getByText(/有记录月份月均/)).toHaveTextContent("15.31 CNY");
  expect(
    screen.getByLabelText("JPY 汇总").querySelector("strong"),
  ).toHaveTextContent("100.00 JPY");
  fireEvent.focus(screen.getByRole("button", { name: "2026-8 5.12 CNY" }));
  expect(screen.getByText("2026-8 · 5.12 CNY")).toBeVisible();
  expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
    query,
  });
  expect(screen.getByRole("textbox", { name: "BQL 查询" })).toHaveTextContent(
    query,
  );
  fireEvent.click(screen.getByText("表格"));
  expect(screen.getByRole("cell", { name: "25.50" })).toBeVisible();
  fireEvent.click(screen.getByText("图表"));
  fireEvent.click(screen.getByText("查询历史 · 1"));
  fireEvent.click(screen.getByText(/载入 BQL/));
  expect(screen.getByLabelText("查账问题")).toHaveValue("每个月的支出");
});

it("补充条件时不执行，未配置时仍保留编辑器", async () => {
  const config = vi.fn();
  const fetcher = vi.fn(async (url: string) => ({
    ok: true,
    json: async () =>
      url.endsWith("config")
        ? { configured: true, model: "demo" }
        : { clarification: "请明确月份" },
  }));
  vi.stubGlobal("fetch", fetcher);
  render(<AdvancedQuery revision="" onModel={config} />);
  fireEvent.click(await screen.findByText("demo"));
  expect(config).toHaveBeenCalled();
  fireEvent.click(screen.getByText("半年餐饮趋势"));
  const box = screen.getByLabelText("查账问题");
  expect(box).toHaveValue("过去六个完整自然月每月餐饮支出是多少？");
  fireEvent.keyDown(box, { key: "Enter" });
  await screen.findByText("请明确月份");
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.getByText("运行查询")).toBeEnabled();
});
