import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import StockActionEditor from "./StockActionEditor";
import type { InventoryData, Product, StockEntry } from "./Inventory";
import { shanghaiToday, shiftDay } from "./format";

it("手动库存操作先预览再确认，未知结果保留核对入口", async () => {
  const paths: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      paths.push(path);
      return {
        ok: true,
        json: async () => ({
          id: "request",
          status: path.endsWith("preview") ? "draft" : "unknown",
          error: "响应丢失",
          payload: { amount: "1" },
        }),
      };
    }),
  );
  render(
    <StockActionEditor
      product={
        { id: 1, name: "牛奶", location_id: 1, qu_id_stock: 1 } as Product
      }
      data={
        {
          instance_id: "one",
          currency: "CNY",
          units: [{ id: 1, name: "瓶" }],
          locations: [{ id: 1, name: "冰箱" }],
        } as InventoryData
      }
      entries={[
        {
          id: 1,
          stock_id: "batch",
          amount: "1",
          location_id: 1,
          open: 0,
        } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  fireEvent.click(screen.getByText("预览库存动作"));
  fireEvent.click(await screen.findByText("确认库存操作"));
  expect(await screen.findByText("结果待确认")).toBeInTheDocument();
  expect(paths).toEqual([
    "/api/grocy/manual/preview",
    "/api/grocy/manual/commit",
  ]);
});

const product = {
  id: 1,
  name: "水",
  location_id: 1,
  qu_id_stock: 1,
} as Product;
const data = {
  instance_id: "manual-test",
  currency: "CNY",
  units: [{ id: 1, name: "瓶" }],
  locations: [
    { id: 1, name: "厨房" },
    { id: 2, name: "冰箱" },
  ],
} as InventoryData;

it("手动入库自动计算到期日期，购买日期变化时联动且保留手动覆盖", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ id: "expiry", status: "draft" }),
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      product={{ ...product, default_best_before_days: 7 }}
      data={data}
      entries={[]}
      onChanged={async () => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  expect(screen.getByLabelText("保质期日期")).toHaveValue(
    shiftDay(shanghaiToday(), 7),
  );
  fireEvent.change(screen.getByLabelText("购买日期"), {
    target: { value: "2026-12-29" },
  });
  expect(screen.getByLabelText("保质期日期")).toHaveValue("2027-01-05");
  fireEvent.change(screen.getByLabelText("每库存单位价格（CNY）"), {
    target: { value: "0" },
  });
  fireEvent.click(screen.getByLabelText(/本次入库与订单收货无关/));
  fireEvent.click(screen.getByText("预览库存动作"));
  await screen.findByText("确认库存操作");
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    purchased_date: "2026-12-29",
    best_before_date: "2027-01-05",
  });
  fireEvent.click(screen.getByText("取消库存预览"));
  await screen.findByLabelText("库存动作");
  fireEvent.change(screen.getByLabelText("保质期日期"), {
    target: { value: "2027-02-01" },
  });
  fireEvent.change(screen.getByLabelText("购买日期"), {
    target: { value: "2027-01-01" },
  });
  expect(screen.getByLabelText("保质期日期")).toHaveValue("2027-02-01");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "consume" },
  });
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  expect(screen.getByLabelText("保质期日期")).toHaveValue("2027-02-01");
});

it.each([
  [undefined, ""],
  [0, "2026-10-31"],
  [-1, "2999-12-31"],
] as const)("手动入库兼容默认保质期 %s", (days, expected) => {
  render(
    <StockActionEditor
      product={{ ...product, default_best_before_days: days }}
      data={data}
      entries={[]}
      onChanged={async () => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  fireEvent.change(screen.getByLabelText("购买日期"), {
    target: { value: "2026-10-31" },
  });
  expect(screen.getByLabelText("保质期日期")).toHaveValue(expected);
});

it("消耗优先选择已开封库存的位置，预览保留自动选批次", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ id: "consume-opened", status: "draft" }),
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={
        [
          { id: 1, stock_id: "sealed", amount: "3", location_id: 1, open: 0 },
          { id: 2, stock_id: "opened", amount: "1", location_id: 2, open: 1 },
          {
            id: 3,
            stock_id: "sealed-fridge",
            amount: "3",
            location_id: 2,
            open: 0,
          },
        ] as StockEntry[]
      }
      onChanged={async () => {}}
    />,
  );
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
  expect(
    screen.getByRole("option", { name: "自动选择（已开封优先）" }),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("数量（瓶）"), {
    target: { value: "2" },
  });
  fireEvent.click(screen.getByText("预览库存动作"));
  await screen.findByText("确认库存操作");
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    action: "consume",
    location_id: 2,
    stock_id: "",
    amount: "2",
  });
  expect(
    screen.getByText("批次自动选择：所选位置内优先消耗已开封库存"),
  ).toBeInTheDocument();
});

it.each(["consume", "open"])(
  "%s 全部按钮支持默认及手选单批次，只填写且预览固定批次",
  async (action) => {
    const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
      ok: true,
      json: async () => ({ id: "all", status: "draft" }),
    }));
    vi.stubGlobal("fetch", fetch);
    // Entries are returned in Grocy's next-use order, including opened first.
    const entries = [
      { id: 1, stock_id: "opened", amount: "0.125", location_id: 2, open: 1 },
      {
        id: 2,
        stock_id: "default",
        amount: "2.345678",
        location_id: 2,
        open: 0,
      },
      { id: 3, stock_id: "other", amount: "9", location_id: 2, open: 0 },
      { id: 4, stock_id: "kitchen", amount: "20", location_id: 1, open: 0 },
    ] as StockEntry[];
    const props = { product, data, onChanged: async () => {} };
    const { rerender } = render(
      <StockActionEditor {...props} entries={entries} />,
    );
    fireEvent.change(screen.getByLabelText("库存动作"), {
      target: { value: action },
    });
    fireEvent.change(screen.getByLabelText("来源位置"), {
      target: { value: "2" },
    });
    const button = screen.getByRole("button", {
      name: action === "open" ? /^开封这批/ : /^用完这批/,
    });
    fireEvent.click(button);
    expect(screen.getByLabelText("数量（瓶）")).toHaveValue(
      action === "open" ? "2.345678" : "0.125",
    );
    expect(screen.getByLabelText("批次（开封必须选择）")).toHaveValue(
      action === "open" ? "default" : "opened",
    );
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("批次（开封必须选择）"), {
      target: { value: "other" },
    });
    fireEvent.click(button);
    expect(screen.getByLabelText("数量（瓶）")).toHaveValue("9");
    rerender(
      <StockActionEditor
        {...props}
        entries={entries.map((e) =>
          e.stock_id === "other" ? { ...e, amount: "7.5" } : e,
        )}
      />,
    );
    fireEvent.click(button);
    expect(screen.getByLabelText("数量（瓶）")).toHaveValue("7.5");
    fireEvent.change(screen.getByLabelText("来源位置"), {
      target: { value: "1" },
    });
    fireEvent.click(button);
    expect(screen.getByLabelText("数量（瓶）")).toHaveValue("20");
    fireEvent.click(screen.getByText("预览库存动作"));
    await screen.findByText("确认库存操作");
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      action,
      amount: "20",
      stock_id: "kitchen",
      location_id: 1,
    });
  },
);

it("全部数量按钮在无可操作批次时禁用，入库和转移不显示", () => {
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={
        [
          { id: 1, stock_id: "empty", amount: "0", location_id: 1, open: 0 },
          { id: 2, stock_id: "opened", amount: "1", location_id: 1, open: 1 },
        ] as StockEntry[]
      }
      onChanged={async () => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "open" },
  });
  expect(screen.getByRole("button", { name: /^开封这批/ })).toBeDisabled();
  for (const action of ["add", "transfer"]) {
    fireEvent.change(screen.getByLabelText("库存动作"), {
      target: { value: action },
    });
    expect(
      screen.queryByRole("button", { name: /用完这批|开封这批/ }),
    ).not.toBeInTheDocument();
  }
});

it("开封自动转移后切回消耗选择开封位置，刷新后随已开封库存变化", () => {
  const sealed = {
    id: 1,
    stock_id: "sealed",
    amount: "3",
    location_id: 1,
    open: 0,
  } as StockEntry;
  const opened = {
    id: 2,
    stock_id: "opened",
    amount: "1",
    location_id: 2,
    open: 1,
  } as StockEntry;
  const props = { product, data, onChanged: async () => {} };
  const { rerender } = render(
    <StockActionEditor {...props} entries={[sealed]} />,
  );
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "open" },
  });
  rerender(<StockActionEditor {...props} entries={[sealed, opened]} />);
  expect(screen.getByLabelText("来源位置")).toHaveValue("1");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "consume" },
  });
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
  rerender(
    <StockActionEditor {...props} entries={[sealed, { ...opened, open: 0 }]} />,
  );
  expect(screen.getByLabelText("来源位置")).toHaveValue("1");
  rerender(<StockActionEditor {...props} entries={[sealed, opened]} />);
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  expect(screen.getByLabelText("入库位置")).toHaveValue("1");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "consume" },
  });
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
});

it("消耗保留手选位置和批次，所选位置耗尽才恢复自动选择", () => {
  const sealed = {
    id: 1,
    stock_id: "sealed",
    amount: "3",
    location_id: 1,
    open: 0,
  } as StockEntry;
  const opened = {
    id: 2,
    stock_id: "opened",
    amount: "1",
    location_id: 2,
    open: 1,
  } as StockEntry;
  const props = { product, data, onChanged: async () => {} };
  const { rerender } = render(
    <StockActionEditor {...props} entries={[sealed, opened]} />,
  );
  fireEvent.change(screen.getByLabelText("来源位置"), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText("批次（开封必须选择）"), {
    target: { value: "sealed" },
  });
  rerender(
    <StockActionEditor
      {...props}
      entries={[{ ...sealed, amount: "2" }, opened]}
    />,
  );
  expect(screen.getByLabelText("来源位置")).toHaveValue("1");
  expect(screen.getByLabelText("批次（开封必须选择）")).toHaveValue("sealed");
  rerender(
    <StockActionEditor
      {...props}
      entries={[{ ...sealed, amount: "0" }, opened]}
    />,
  );
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
  expect(screen.getByLabelText("批次（开封必须选择）")).toHaveValue("");
});
it("手选批次同时固定其位置，刷新出现其他位置的已开封库存时不覆盖", () => {
  const sealed = {
    id: 1,
    stock_id: "sealed",
    amount: "3",
    location_id: 1,
    open: 0,
  } as StockEntry;
  const opened = {
    id: 2,
    stock_id: "opened",
    amount: "0",
    location_id: 2,
    open: 1,
  } as StockEntry;
  const props = { product, data, onChanged: async () => {} };
  const { rerender } = render(
    <StockActionEditor {...props} entries={[sealed, opened]} />,
  );
  expect(screen.getByLabelText("来源位置")).toHaveValue("1");
  fireEvent.change(screen.getByLabelText("批次（开封必须选择）"), {
    target: { value: "sealed" },
  });
  rerender(
    <StockActionEditor
      {...props}
      entries={[sealed, { ...opened, amount: "1" }]}
    />,
  );
  expect(screen.getByLabelText("来源位置")).toHaveValue("1");
  expect(screen.getByLabelText("批次（开封必须选择）")).toHaveValue("sealed");
});

it.each([true, false])(
  "人工核对保存后更新当前操作结果 applied=%s",
  async (applied) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) => ({
        ok: true,
        json: async () => ({
          id: "request",
          status: path.endsWith("preview")
            ? "draft"
            : path.endsWith("resolve")
              ? applied
                ? "resolved"
                : "cancelled"
              : "unknown",
          error: "",
          payload: { amount: "1" },
        }),
      })),
    );
    render(
      <StockActionEditor
        product={product}
        data={data}
        entries={[
          {
            id: 1,
            stock_id: "batch",
            amount: "2",
            location_id: 1,
            open: 0,
          } as StockEntry,
        ]}
        onChanged={async () => {}}
      />,
    );
    fireEvent.click(screen.getByText("预览库存动作"));
    fireEvent.click(await screen.findByText("确认库存操作"));
    await screen.findByText("结果待确认");
    fireEvent.click(
      screen.getByText(applied ? "记录人工核实成功" : "人工核对后停止"),
    );
    fireEvent.change(screen.getByLabelText("核对依据"), {
      target: { value: "已核对远端完整日志与批次并确认原执行停止" },
    });
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认继续" }));
    expect(
      await screen.findByText(applied ? "已人工核实" : "已停止操作"),
    ).toBeInTheDocument();
    expect(screen.queryByText("结果待确认")).not.toBeInTheDocument();
  },
);
it("来源位置仅显示有库存的位置，并将实际选中的位置提交预览", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({
      id: "filtered",
      status: "draft",
      payload: { amount: "1" },
    }),
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={[
        {
          id: 1,
          stock_id: "batch",
          amount: "2",
          location_id: 2,
          open: 0,
        } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  const location = screen.getByLabelText("来源位置");
  expect(
    within(location).queryByRole("option", { name: "厨房" }),
  ).not.toBeInTheDocument();
  expect(location).toHaveValue("2");
  fireEvent.click(screen.getByText("预览库存动作"));
  await screen.findByText("确认库存操作");
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    location_id: 2,
  });
});

it("开封仅列未开封库存，切换动作清除批次并保留完整入库及目标位置", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({
      id: "opened",
      status: "draft",
      open_target_location_id: 1,
    }),
  }));
  vi.stubGlobal("fetch", fetch);
  const entries = [
    { id: 1, stock_id: "opened", amount: "2", location_id: 1, open: 1 },
    { id: 2, stock_id: "unopened", amount: "3", location_id: 2, open: 0 },
    { id: 3, stock_id: "empty", amount: "0", location_id: 2, open: 0 },
  ] as StockEntry[];
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={entries}
      onChanged={async () => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("批次（开封必须选择）"), {
    target: { value: "opened" },
  });
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "open" },
  });
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
  expect(
    within(screen.getByLabelText("来源位置")).getAllByRole("option"),
  ).toHaveLength(1);
  const batches = screen.getByLabelText("批次（开封必须选择）");
  expect(batches).toHaveValue("unopened");
  expect(within(batches).getAllByRole("option")).toHaveLength(2);
  expect(screen.getByText("预览库存动作")).toBeEnabled();
  fireEvent.change(batches, { target: { value: "unopened" } });
  fireEvent.click(screen.getByText("预览库存动作"));
  expect(await screen.findByText("开封后自动转移至：厨房")).toBeInTheDocument();
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    action: "open",
    location_id: 2,
    stock_id: "unopened",
  });
  fireEvent.click(screen.getByText("取消库存预览"));
  await screen.findByLabelText("库存动作");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "transfer" },
  });
  expect(screen.getByLabelText("批次（开封必须选择）")).toHaveValue("");
  expect(
    within(screen.getByLabelText("目标位置")).getAllByRole("option"),
  ).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  expect(
    within(screen.getByLabelText("入库位置")).getAllByRole("option"),
  ).toHaveLength(2);
});

it("库存刷新后回退到剩余位置，无库存时禁止预览但允许手动入库", () => {
  const entries = [
    { id: 1, stock_id: "first", amount: "1", location_id: 1, open: 0 },
    { id: 2, stock_id: "second", amount: "1", location_id: 2, open: 0 },
  ] as StockEntry[];
  const props = { product, data, onChanged: async () => {} };
  const { rerender } = render(
    <StockActionEditor {...props} entries={entries} />,
  );
  fireEvent.change(screen.getByLabelText("批次（开封必须选择）"), {
    target: { value: "first" },
  });
  rerender(<StockActionEditor {...props} entries={entries.slice(1)} />);
  expect(screen.getByLabelText("来源位置")).toHaveValue("2");
  expect(screen.getByLabelText("批次（开封必须选择）")).toHaveValue("");
  rerender(<StockActionEditor {...props} entries={[]} />);
  expect(screen.getByText("无可操作库存位置")).toBeInTheDocument();
  expect(screen.getByText("预览库存动作")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  expect(screen.getByText("预览库存动作")).toBeDisabled();
  expect(screen.getByText("请填写单位价格，可填 0")).toBeInTheDocument();
});

it("按产品默认数量预填消耗和开封，仍可手改", async () => {
  const configured = {
    ...product,
    quick_consume_amount: "0.5",
    quick_open_amount: "24",
  };
  const { rerender } = render(
    <StockActionEditor
      product={configured}
      data={data}
      entries={[
        {
          id: 1,
          stock_id: "batch",
          amount: "30",
          location_id: 1,
          open: 0,
        } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  expect(screen.getByLabelText("数量（瓶）")).toHaveValue("0.5");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "open" },
  });
  expect(screen.getByLabelText("数量（瓶）")).toHaveValue("24");
  fireEvent.change(screen.getByLabelText("数量（瓶）"), {
    target: { value: "12" },
  });
  expect(screen.getByLabelText("数量（瓶）")).toHaveValue("12");
  rerender(
    <StockActionEditor
      product={{ ...configured, quick_open_amount: "48" }}
      data={data}
      entries={[
        {
          id: 1,
          stock_id: "batch",
          amount: "30",
          location_id: 1,
          open: 0,
        } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  expect(screen.getByLabelText("数量（瓶）")).toHaveValue("12");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "transfer" },
  });
  expect(screen.getByLabelText("数量（瓶）")).toHaveValue("1");
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "consume" },
  });
  expect(screen.getByLabelText("数量（瓶）")).toHaveValue("0.5");
});

it.each([undefined, "bad", "0", "-2", "Infinity"])(
  "无效或缺失默认数量 %s 回退为 1",
  (value) => {
    render(
      <StockActionEditor
        product={{
          ...product,
          quick_consume_amount: value,
          quick_open_amount: value,
        }}
        data={data}
        entries={[
          {
            id: 1,
            stock_id: "batch",
            amount: "30",
            location_id: 1,
            open: 0,
          } as StockEntry,
        ]}
        onChanged={async () => {}}
      />,
    );
    expect(screen.getByLabelText("数量（瓶）")).toHaveValue("1");
    fireEvent.change(screen.getByLabelText("库存动作"), {
      target: { value: "open" },
    });
    expect(screen.getByLabelText("数量（瓶）")).toHaveValue("1");
  },
);

it("手动入库预览显示数量价格日期，取消不发送库存写入", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({
      id: "manual",
      status: "draft",
      payload: { amount: "2" },
    }),
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={[]}
      onChanged={async () => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "add" },
  });
  fireEvent.change(screen.getByLabelText("数量（瓶）"), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText("入库位置"), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText("购买日期"), {
    target: { value: "2026-10-19" },
  });
  fireEvent.change(screen.getByLabelText("保质期日期"), {
    target: { value: "2027-01-01" },
  });
  fireEvent.change(screen.getByLabelText("每库存单位价格（CNY）"), {
    target: { value: "5" },
  });
  fireEvent.click(screen.getByLabelText(/本次入库与订单收货无关/));
  fireEvent.click(screen.getByText("预览库存动作"));
  await screen.findByText("确认库存操作");
  expect(screen.getByText(/手动入库 2 瓶/)).toBeInTheDocument();
  expect(screen.getByText(/每库存单位 5 CNY/)).toBeInTheDocument();
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
    independent_purchase: true,
    location_id: 2,
    amount: "2",
  });
  fireEvent.click(screen.getByText("取消库存预览"));
  await screen.findByLabelText("库存动作");
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    "/api/grocy/manual/preview",
    "/api/grocy/manual/cancel",
  ]);
});
it.each([false, true])(
  "重开后取消原预览可直接改数量，不写入、不填理由，重启恢复=%s",
  async (restored) => {
    const fetch = vi.fn(async (path: string, init: RequestInit) => {
      const id = JSON.parse(String(init.body)).request_id;
      return {
        ok: true,
        json: async () =>
          path.endsWith("cancel")
            ? { id, status: "cancelled", evidence: { cancelled_preview: true } }
            : { id, status: "draft" },
      };
    });
    vi.stubGlobal("fetch", fetch);
    const props = {
      data,
      product,
      entries: [
        {
          id: 1,
          location_id: 1,
          stock_id: "batch",
          amount: "5",
          open: 0,
        } as StockEntry,
      ],
      onChanged: vi.fn(),
    };
    const view = render(<StockActionEditor {...props} />);
    fireEvent.change(screen.getByLabelText("库存动作"), {
      target: { value: "transfer" },
    });
    fireEvent.change(screen.getByLabelText("目标位置"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByLabelText("数量（瓶）"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByText("预览库存动作"));
    await screen.findByText("确认库存操作");
    const id = JSON.parse(String(fetch.mock.calls[0][1].body)).request_id;
    view.unmount();
    const history = [
      {
        id,
        status: restored ? "unknown" : "draft",
        can_cancel_restored_preview: restored,
        error: "",
      },
    ];
    render(<StockActionEditor {...props} history={history} />);
    if (restored) expect(screen.queryByText("确认库存操作")).toBeNull();
    fireEvent.click(
      screen.getByText(restored ? "我只预览过，取消这笔" : "取消库存预览"),
    );
    expect(await screen.findByLabelText("数量（瓶）")).toHaveValue("3");
    expect(screen.getByLabelText("目标位置")).toHaveValue("2");
    expect(screen.queryByLabelText("核对依据")).toBeNull();
    expect(
      localStorage.getItem("beancount-ui.stock.pending.manual-test.1"),
    ).toBeNull();
    expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toEqual({
      request_id: id,
      ...(restored && { confirmed_preview_only: true }),
    });
    fireEvent.change(screen.getByLabelText("数量（瓶）"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByText("预览库存动作"));
    await screen.findByText(/转移 2 瓶/);
    expect(fetch.mock.calls.map(([path]) => path)).toEqual([
      "/api/grocy/manual/preview",
      "/api/grocy/manual/cancel",
      "/api/grocy/manual/preview",
    ]);
    expect(
      JSON.parse(String(fetch.mock.calls[2][1].body)).request_id,
    ).not.toEqual(id);
  },
);

it("取消时服务端已重启，刷新原记录；从同步区关闭后表单自动恢复", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "old", status: "draft" }),
    })
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ detail: "这是重启前的记录" }),
    });
  vi.stubGlobal("fetch", fetch);
  const props = {
    product,
    data,
    entries: [
      {
        id: 1,
        location_id: 1,
        stock_id: "batch",
        amount: "5",
        open: 0,
      } as StockEntry,
    ],
    onChanged: vi.fn(),
  };
  const view = render(<StockActionEditor {...props} />);
  fireEvent.click(screen.getByText("预览库存动作"));
  fireEvent.click(await screen.findByText("取消库存预览"));
  await screen.findByText("这是重启前的记录");
  expect(props.onChanged).toHaveBeenCalledOnce();
  const op = { id: "old", status: "unknown", error: "" };
  view.rerender(
    <StockActionEditor
      {...props}
      history={[{ ...op, can_cancel_restored_preview: true }]}
    />,
  );
  expect(screen.getByText("我只预览过，取消这笔")).toBeVisible();
  view.rerender(
    <StockActionEditor
      {...props}
      history={[
        { ...op, status: "cancelled", evidence: { cancelled_preview: true } },
      ]}
    />,
  );
  expect(await screen.findByLabelText("库存动作")).toBeVisible();
  expect(screen.queryByText("这是重启前的记录")).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("跨位置转移保留原批次，提交超时后恢复同一操作", async () => {
  let fail = true;
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => ({
    ok: !path.endsWith("commit") || !fail,
    status: 503,
    json: async () =>
      path.endsWith("commit") && fail
        ? { detail: "响应丢失" }
        : {
            id: "transfer-original",
            status: "draft",
            payload: { amount: "1" },
          },
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={[
        {
          id: 1,
          stock_id: "batch",
          amount: "2",
          best_before_date: "2027-01-01",
          location_id: 1,
          open: 0,
        },
        {
          id: 2,
          stock_id: "opened",
          amount: "1",
          best_before_date: "2027-01-01",
          location_id: 1,
          open: 1,
        },
      ]}
      onChanged={async () => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("库存动作"), {
    target: { value: "transfer" },
  });
  fireEvent.change(screen.getByLabelText("目标位置"), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText("批次（开封必须选择）"), {
    target: { value: "batch" },
  });
  fireEvent.click(screen.getByText("预览库存动作"));
  fireEvent.click(await screen.findByText("确认库存操作"));
  await screen.findByText("响应丢失");
  expect(screen.queryByText("取消库存预览")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("恢复原预览"));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  expect(screen.queryByText("取消库存预览")).not.toBeInTheDocument();
  fail = false;
  fireEvent.click(screen.getByText("确认库存操作"));
  await screen.findByText("日常库存操作");
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(4));
  const commits = fetch.mock.calls.filter((c) => c[0].endsWith("commit"));
  expect(commits.map((c) => JSON.parse(String(c[1]?.body)))).toEqual([
    { request_id: "transfer-original" },
    { request_id: "transfer-original" },
  ]);
});

it("原退货批次已用完时要求重选；服务端拒绝预览后可改数量继续", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ detail: "批次余量已变动" }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ id: "ready", status: "draft" }),
    });
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      data={data}
      product={product}
      initialStockId="用完"
      entries={[
        {
          id: 2,
          location_id: 1,
          stock_id: "替代",
          amount: "3",
          open: 0,
        } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  expect(screen.getByRole("button", { name: "预览库存动作" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/批次（/), {
    target: { value: "替代" },
  });
  fireEvent.click(screen.getByRole("button", { name: "预览库存动作" }));
  expect(await screen.findByText(/批次余量已变动/)).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "本次操作预览" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/数量（/), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "预览库存动作" }));
  expect(
    await screen.findByRole("heading", { name: "本次操作预览" }),
  ).toBeVisible();
});

it("预览连接中断可用原请求恢复，服务端已取消时回到表单", async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("连接中断"))
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: "cancelled" }),
    });
  vi.stubGlobal("fetch", fetch);
  render(
    <StockActionEditor
      data={data}
      product={product}
      entries={[
        {
          id: 1,
          stock_id: "批次",
          amount: "2",
          open: 0,
          location_id: 1,
        } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "预览库存动作" }));
  expect(
    await screen.findByRole("heading", { name: "等待读取原预览" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "确认库存操作" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "恢复原预览" }));
  expect(await screen.findByText("此预览已取消，请重新填写")).toBeVisible();
  expect(fetch.mock.calls[0][1].body).toEqual(fetch.mock.calls[1][1].body);
});

it("新产品没有库存时从首次入库开始，已有库存的产品默认消耗", () => {
  const view = render(
    <StockActionEditor
      product={product}
      data={data}
      entries={[]}
      onChanged={async () => {}}
    />,
  );
  expect(screen.getByLabelText("库存动作")).toHaveValue("add");
  expect(screen.getByLabelText("入库位置")).toHaveValue(
    String(product.location_id),
  );
  expect(screen.getByRole("button", { name: "预览库存动作" })).toBeDisabled();
  view.unmount();
  render(
    <StockActionEditor
      product={product}
      data={data}
      entries={[
        { id: 4, stock_id: "在库", amount: "1", location_id: 1 } as StockEntry,
      ]}
      onChanged={async () => {}}
    />,
  );
  expect(screen.getByLabelText("库存动作")).toHaveValue("consume");
});
