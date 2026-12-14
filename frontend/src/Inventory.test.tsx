import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import Inventory, { inventoryTree, type InventoryData } from "./Inventory";

it("从产品详情打开日志，切换产品重置日志分页且不读取全部产品日志", async () => {
  const products = [
    { id: 1, name: "牛奶", qu_id_stock: 1 },
    { id: 2, name: "面包", qu_id_stock: 1 },
  ];
  const fetcher = vi.fn(async (path: string) => ({
    ok: true,
    json: async () => {
      if (path.includes("/stock-log?")) {
        const params = new URL(path, "http://local").searchParams;
        return {
          entries: [
            {
              id: params.has("before") ? 9 : 10,
              transaction_type: "purchase",
              amount: params.get("product_id"),
            },
          ],
          next_before: params.has("before") ? null : 10,
          updated_at: "2026-11-09T00:00:00Z",
        };
      }
      if (path.endsWith("/operations")) return [];
      if (path.includes("/products/")) return { details: {}, entries: [] };
      return {
        products,
        stock: products.map((p) => ({ product_id: p.id, amount: "1" })),
        units: [],
        locations: [],
        alerts: {},
      };
    },
  }));
  vi.stubGlobal("fetch", fetcher);
  render(<Inventory />);
  fireEvent.click(await screen.findByRole("button", { name: "牛奶" }));
  expect(fetcher.mock.calls.some(([p]) => p.includes("stock-log"))).toBe(false);
  const detail = within(
    screen.getByRole("region", { name: "库存操作与批次详情" }),
  );
  fireEvent.click(detail.getByRole("button", { name: "查看该产品库存日志" }));
  await detail.findByText("完整字段 #10");
  fireEvent.click(detail.getByRole("button", { name: "下一页日志" }));
  await detail.findByText("完整字段 #9");
  fireEvent.click(screen.getByRole("button", { name: "面包" }));
  await detail.findByText("完整字段 #10");
  expect(
    detail.getByRole("heading", { name: "面包 · 库存日志" }),
  ).toBeInTheDocument();
  expect(detail.queryByText("完整字段 #9")).not.toBeInTheDocument();
  expect(
    fetcher.mock.calls.filter(([p]) => p.includes("stock-log")).map(([p]) => p),
  ).toEqual([
    "/api/grocy/stock-log?product_id=1",
    "/api/grocy/stock-log?product_id=1&before=10",
    "/api/grocy/stock-log?product_id=2",
  ]);
  fireEvent.click(detail.getByRole("button", { name: "收起库存日志" }));
  expect(
    detail.queryByRole("region", { name: "服务端库存日志" }),
  ).not.toBeInTheDocument();
});

it.each([true, false])(
  "人工结论保存后即使库存刷新失败仍显示新状态 applied=%s",
  async (applied) => {
    const product = { id: 1, name: "测试食品", qu_id_stock: 1, location_id: 1 };
    let resolved = false;
    const fetch = vi.fn(async (path: string) => {
      if (path.endsWith("/resolve")) resolved = true;
      const failed = resolved && path.endsWith("/inventory");
      return {
        ok: !failed,
        status: failed ? 503 : 200,
        json: async () => {
          if (failed) return { detail: "库存刷新失败" };
          if (path.endsWith("/resolve"))
            return {
              id: "op",
              product_id: 1,
              status: applied ? "resolved" : "cancelled",
              error: "",
            };
          if (path.endsWith("/operations"))
            return [{ id: "op", product_id: 1, status: "unknown", error: "" }];
          if (path.endsWith("/products/1")) return { details: {}, entries: [] };
          return {
            products: [product],
            stock: [{ product_id: 1, amount: "1" }],
            units: [{ id: 1, name: "件" }],
            locations: [{ id: 1, name: "厨房" }],
            alerts: {},
          };
        },
      };
    });
    vi.stubGlobal("fetch", fetch);
    render(<Inventory />);
    fireEvent.click(await screen.findByRole("button", { name: "测试食品" }));
    fireEvent.click(
      await screen.findByText(applied ? "记录人工核实成功" : "人工核对后停止"),
    );
    fireEvent.change(screen.getByLabelText("核对依据"), {
      target: { value: "已核对远端完整日志与批次并确认原执行停止" },
    });
    fireEvent.click(screen.getByRole("button", { name: "下一步" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认继续" }));
    expect(await screen.findByText(/库存刷新失败/)).toBeInTheDocument();
    expect(
      await screen.findByText(applied ? "已人工核实" : "已停止操作"),
    ).toBeInTheDocument();
    expect(screen.queryByText("结果待确认")).not.toBeInTheDocument();
    expect(
      fetch.mock.calls.filter(([path]) => path.endsWith("/resolve")),
    ).toHaveLength(1);
  },
);

it("接口聚合数量不重复累加，叶子产品保留自有数量，搜索保留上下文", () => {
  const data = {
    products: [
      { id: 1, name: "洗发水", qu_id_stock: 1 },
      { id: 2, name: "海飞丝", parent_product_id: 1, qu_id_stock: 1 },
      { id: 3, name: "补充装", parent_product_id: 2, qu_id_stock: 1 },
    ],
    stock: [
      {
        product_id: 1,
        amount: "0",
        amount_aggregated: "5",
        amount_opened_aggregated: "1",
      },
      { product_id: 2, amount: "2", amount_aggregated: "5" },
      {
        product_id: 3,
        amount: "3",
        amount_aggregated: "0",
        is_aggregated_amount: false,
      },
    ],
    alerts: {},
  } as unknown as InventoryData;
  const rows = inventoryTree(data, "洗发水", false);
  expect(rows.map((r) => r.amount)).toEqual([5, 5, 3]);
  expect(rows.map((r) => r.depth)).toEqual([0, 1, 2]);
  expect(inventoryTree(data, "补充装", false)).toHaveLength(3);
});

it("默认隐藏空库存无告警产品，保留父子树并显示子产品汇总", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        products: [
          {
            id: 1,
            name: "洗发水",
            qu_id_stock: 1,
            cumulate_min_stock_amount_of_sub_products: 1,
            parent_product_id: null,
          },
          { id: 2, name: "海飞丝", qu_id_stock: 1, parent_product_id: 1 },
          { id: 3, name: "空库存", qu_id_stock: 1 },
          { id: 4, name: "需补货", qu_id_stock: 1, min_stock_amount: "2" },
        ],
        stock: [{ product_id: 2, amount: "2", amount_opened: "1" }],
        alerts: {},
        units: [{ id: 1, name: "瓶" }],
        locations: [],
      }),
    })),
  );
  render(<Inventory />);
  await screen.findByText("海飞丝");
  expect(screen.queryByText("空库存")).not.toBeInTheDocument();
  expect(screen.getByText("需补货")).toBeInTheDocument();
  expect(screen.getByText(/含子产品合计 2 瓶/)).toBeInTheDocument();
  expect(screen.getAllByRole("treeitem")).toHaveLength(3);
  fireEvent.click(screen.getByLabelText("收起洗发水"));
  expect(screen.queryByText("海飞丝")).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("展开洗发水"));
  expect(screen.getByText("海飞丝")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("显示全部产品"));
  expect(screen.getByText("空库存")).toBeInTheDocument();
});

it("待收货不抵消库存告警，购买只回传预填信息", async () => {
  const purchase = vi.fn();
  const onOrder = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        instance_id: "one",
        updated_at: "2026-10-19T16:30:00Z",
        products: [
          {
            id: 1,
            name: "牛奶",
            qu_id_stock: 1,
            location_id: 1,
            min_stock_amount: "6",
          },
        ],
        units: [{ id: 1, name: "瓶" }],
        locations: [{ id: 1, name: "冰箱" }],
        stock: [{ product_id: 1, amount: "1" }],
        alerts: { missing_products: [{ id: 1 }] },
        purchase_quantities: {
          "1": {
            pending: "12",
            received_unsynced: "2",
            order_ids: ["order-one"],
          },
        },
      }),
    })),
  );
  render(<Inventory onPurchase={purchase} onOrder={onOrder} />);
  expect(await screen.findByText(/已购买待收货 12 瓶/)).toBeInTheDocument();
  expect(screen.getByText(/更新于 10\/20 00:30/)).toBeInTheDocument();
  expect(screen.getByText("缺货 / 低于最低库存")).toBeInTheDocument();
  fireEvent.click(screen.getByText("购买"));
  expect(purchase).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText(/查看订单/));
  expect(onOrder).toHaveBeenCalledWith("order-one");
});

it("显示库存告警与批次，刷新失败保留旧数据标识", async () => {
  let fail = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: !fail,
      json: async () =>
        fail
          ? { detail: "连接失败" }
          : path.endsWith("inventory")
            ? {
                instance_id: "one",
                updated_at: new Date().toISOString(),
                products: [
                  { id: 1, name: "牛奶", qu_id_stock: 1, location_id: 1 },
                ],
                units: [{ id: 1, name: "瓶" }],
                locations: [{ id: 1, name: "冰箱" }],
                stock: [{ product_id: 1, amount: "1" }],
                alerts: {
                  missing_products: [{ id: 1 }],
                  due_products: [{ product_id: 1 }],
                },
              }
            : {
                entries: [
                  {
                    id: 2,
                    stock_id: "batch",
                    amount: "1",
                    location_id: 1,
                    best_before_date: "2026-10-20",
                    open: 1,
                  },
                ],
                details: {},
              },
    })),
  );
  render(<Inventory />);
  fireEvent.click(await screen.findByText("牛奶"));
  expect(await screen.findByText(/批次 batch/)).toBeInTheDocument();
  expect(screen.getByText("缺货 / 低于最低库存")).toBeInTheDocument();
  expect(screen.getByText("临期")).toBeInTheDocument();
  fail = true;
  fireEvent.click(screen.getByText("刷新库存"));
  expect(await screen.findByText(/以下是旧数据/)).toBeInTheDocument();
});

it("从异常操作打开指定产品，重试历史、按批转移并切回独立目录", async () => {
  const products = [
    { id: 1, name: "牛奶", qu_id_stock: 1, qu_id_purchase: 1, location_id: 1 },
    { id: 2, name: "面包", qu_id_stock: 1, qu_id_purchase: 1, location_id: 2 },
    { id: 3, name: "称重瓶", qu_id_stock: 1, enable_tare_weight_handling: 1 },
  ];
  const row = {
    id: 12,
    stock_id: "milk-3",
    location_id: 2,
    amount: "2",
    open: 0,
    best_before_date: "2999-12-31",
  };
  let fail = true;
  vi.stubGlobal("scrollTo", vi.fn());
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/operations") && fail)
        return {
          ok: false,
          status: 503,
          json: async () => ({ detail: "离线" }),
        };
      return {
        ok: true,
        json: async () =>
          path.endsWith("/operations")
            ? [
                {
                  id: "delivery",
                  product_id: 1,
                  status: "success",
                  action: "transfer",
                  payload: {
                    amount: "2",
                    location_id_from: 1,
                    location_id_to: 2,
                    stock_entry_id: "milk-3",
                  },
                  evidence: {
                    checked_at: 100,
                    transaction: [{ id: 15, stock_id: "milk-3" }],
                  },
                },
              ]
            : path.includes("/products/")
              ? { entries: [row] }
              : {
                  products,
                  stock: [
                    {
                      product_id: 1,
                      amount: "2",
                      best_before_date: "2999-12-31",
                    },
                  ],
                  locations: [
                    { id: 1, name: "仓库" },
                    { id: 2, name: "冰箱" },
                  ],
                  units: [{ id: 1, name: "瓶" }],
                  alerts: { due_products: [{ product_id: 1 }] },
                  shopping_locations: [],
                  conversions: [],
                },
      };
    }),
  );
  render(<Inventory initialOperation="delivery" />);
  expect(await screen.findByText(/操作历史读取失败/)).toBeVisible();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "重试操作历史" }));
  expect(await screen.findByText(/实际存放：冰箱 2 瓶/)).toBeVisible();
  expect(screen.getByText(/仓库 → 冰箱/)).toBeVisible();
  expect(screen.getByText(/远端流水/)).toHaveTextContent("#15");
  fireEvent.click(screen.getByRole("button", { name: "转移这批" }));
  expect(screen.getByLabelText("库存动作")).toHaveValue("transfer");
  expect(screen.getByLabelText(/批次（/)).toHaveValue("milk-3");
  expect(screen.getByRole("button", { name: "预览库存动作" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("目标位置"), {
    target: { value: "1" },
  });
  expect(screen.getByRole("button", { name: "预览库存动作" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "编辑牛奶" }));
  expect(screen.queryByLabelText("搜索产品")).not.toBeInTheDocument();
  expect(screen.getByLabelText("名称")).toHaveValue("牛奶");
  fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
  await screen.findByRole("button", { name: "编辑牛奶" });
  fireEvent.click(screen.getByRole("button", { name: "基础资料" }));
  expect(screen.getByLabelText("搜索位置")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "返回库存浏览" }));
  fireEvent.change(screen.getByLabelText("搜索产品"), {
    target: { value: "称重" },
  });
  expect(
    screen.queryByRole("button", { name: "预览库存动作" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "称重瓶" }));
  expect(await screen.findByText(/此产品按皮重管理/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("筛选告警"), {
    target: { value: "due_products" },
  });
  expect(screen.getByText("没有符合当前筛选的产品。")).toBeVisible();
  fireEvent.change(screen.getByLabelText("搜索产品"), {
    target: { value: "" },
  });
  expect(screen.getByRole("button", { name: "牛奶" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "面包" }),
  ).not.toBeInTheDocument();
});

it("在预览里取消后，同一笔旧记录立即从库存同步消失，其他操作保留", async () => {
  const body = {
    request_id: "old",
    action: "consume",
    amount: "3",
    location_id: 1,
  };
  localStorage.setItem(
    "beancount-ui.stock.pending.test.1",
    JSON.stringify({
      body,
      preview: { id: "old", status: "draft" },
    }),
  );
  const old = {
    id: "old",
    product_id: 1,
    status: "unknown",
    can_cancel_restored_preview: true,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () => {
        if (path.endsWith("/operations"))
          return [old, { id: "other", product_id: 1, status: "success" }];
        if (path.endsWith("/manual/cancel"))
          return {
            ...old,
            status: "cancelled",
            evidence: { cancelled_preview: true },
          };
        if (path.endsWith("/products/1"))
          return {
            entries: [
              {
                id: 1,
                stock_id: "batch",
                amount: "5",
                location_id: 1,
                open: 0,
              },
            ],
          };
        return {
          instance_id: "test",
          products: [{ id: 1, name: "红茶", location_id: 1, qu_id_stock: 1 }],
          stock: [{ product_id: 1, amount: "5" }],
          units: [{ id: 1, name: "袋" }],
          locations: [{ id: 1, name: "茶柜" }],
          alerts: {},
        };
      },
    })),
  );
  render(<Inventory />);
  fireEvent.click(await screen.findByRole("button", { name: "红茶" }));
  expect(await screen.findByText("操作编号 old")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "我只预览过，取消这笔" }));
  expect(await screen.findByLabelText("数量（袋）")).toHaveValue("3");
  expect(screen.queryByText("操作编号 old")).toBeNull();
  expect(screen.queryByText("人工核对后停止")).toBeNull();
  expect(screen.getByText("操作编号 other")).toBeVisible();
  expect(screen.getByText("预览库存动作")).toBeEnabled();
});

it("预览、确认和余量刷新期间，批次按钮等待本次操作完成再接受下一次选择", async () => {
  const catalogue = {
    instance_id: "test",
    products: [{ id: 1, name: "红茶", location_id: 1, qu_id_stock: 1 }],
    stock: [{ product_id: 1, amount: "4" }],
    locations: [
      { id: 1, name: "茶柜" },
      { id: 2, name: "冰箱" },
    ],
    units: [{ id: 1, name: "袋" }],
    alerts: {},
  };
  let release!: () => void,
    afterCommit = false;
  const snapshot = new Promise<void>((r) => {
    release = r;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/inventory") && afterCommit) await snapshot;
      if (path.endsWith("/commit")) afterCommit = true;
      return {
        ok: true,
        json: async () =>
          path.endsWith("/inventory")
            ? catalogue
            : path.endsWith("/operations")
              ? []
              : path.endsWith("/products/1")
                ? {
                    entries: [
                      {
                        id: 1,
                        stock_id: "new",
                        amount: "4",
                        location_id: 1,
                        open: 0,
                      },
                    ],
                  }
                : {
                    id: "one",
                    status: path.endsWith("/preview") ? "draft" : "success",
                  },
      };
    }),
  );
  render(<Inventory />);
  fireEvent.click(await screen.findByRole("button", { name: "红茶" }));
  fireEvent.click(await screen.findByRole("button", { name: "开封这批" }));
  fireEvent.click(screen.getByRole("button", { name: "预览库存动作" }));
  const confirm = await screen.findByRole("button", { name: "确认库存操作" });
  const transfer = screen.getByRole("button", { name: "转移这批" });
  expect(transfer).toBeDisabled();
  fireEvent.click(confirm);
  await waitFor(() => expect(afterCommit).toBe(true));
  expect(transfer).toBeDisabled();
  release();
  await waitFor(() => expect(transfer).toBeEnabled());
  fireEvent.click(transfer);
  expect(screen.getByLabelText("库存动作")).toHaveValue("transfer");
  expect(screen.getByLabelText(/批次（/)).toHaveValue("new");
});
