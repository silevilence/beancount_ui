import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import OrderCorrections from "./OrderCorrections";
import type { ManagedOrder } from "./OrderPage";
import { blankItem } from "./PurchaseItems";

it("全部作废的商品可更正，仍有有效收货的商品不可选", async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () => ({ message: "更正已记录" }),
  }));
  vi.stubGlobal("fetch", fetch);
  const item = {
    ...blankItem(),
    name: "原商品",
    remaining: "0",
    received: "0",
    cancelled: "1",
  };
  const live = {
    ...blankItem(),
    name: "有效收货商品",
    remaining: "0",
    received: "1",
    cancelled: "0",
  };
  const order = {
    id: "replace-voided",
    source: { currency: "CNY" },
    items: [item, live],
    receipts: [
      {
        request_id: "old",
        voided: true,
        lines: [{ item_id: item.id, quantity: "1" }],
      },
      { request_id: "live", lines: [{ item_id: live.id, quantity: "1" }] },
    ],
  } as unknown as ManagedOrder;
  render(<OrderCorrections order={order} onChanged={async () => {}} />);
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "replace_unreceived" },
  });
  expect(screen.getByRole("option", { name: /原商品/ })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /有效收货商品/ })).toBeNull();
  fireEvent.change(screen.getByLabelText("商品"), {
    target: { value: item.id },
  });
  expect(
    screen.queryByRole("button", { name: "添加商品明细" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "移除此商品" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("商品名称"), {
    target: { value: "正确商品" },
  });
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "原收货已作废并核实" },
  });
  fireEvent.click(screen.getByText("确认所选更正"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  await screen.findByText("更正已记录");
  const sent = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  expect(sent.replacement).toMatchObject({ id: item.id, name: "正确商品" });
  expect(sent.replacement).not.toHaveProperty("received");
});

it("取消剩余只提交显式更正，不触发退款", async () => {
  const fetch = vi.fn(async (_path: string) => ({
    ok: true,
    json: async () => ({ message: "更正已记录" }),
  }));
  vi.stubGlobal("fetch", fetch);
  const order = {
    id: "cancel-test",
    source: { currency: "CNY" },
    items: [{ id: "item", name: "牛奶", remaining: "2", unit: "瓶" }],
    receipts: [],
  } as unknown as ManagedOrder;
  render(<OrderCorrections order={order} onChanged={async () => {}} />);
  fireEvent.change(screen.getByLabelText("商品"), {
    target: { value: "item" },
  });
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "未发货取消剩余" },
  });
  fireEvent.click(screen.getByText("确认所选更正"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  expect(await screen.findByText("更正已记录")).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/fulfillment/corrections");
});

it("作废实收前必须核对，失败保留原请求与历史", async () => {
  let fail = true;
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => ({
    ok: !fail || path.includes("inspect"),
    status: 503,
    json: async () =>
      path.includes("inspect")
        ? { operations: [], guidance: "批次已有消耗，需要人工核对" }
        : fail
          ? { detail: "撤销结果待确认" }
          : { message: "已记录更正" },
  }));
  vi.stubGlobal("fetch", fetch);
  const order = {
    id: "void-test",
    source: { currency: "CNY" },
    items: [],
    receipts: [
      { request_id: "receipt", received_date: "2026-10-19" },
      { request_id: "voided", received_date: "2026-10-18", voided: true },
    ],
    corrections: [{ action: "return_note", reason: "仅记录实物退货说明" }],
  } as unknown as ManagedOrder;
  render(<OrderCorrections order={order} onChanged={async () => {}} />);
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "void_receipt" },
  });
  fireEvent.change(screen.getByLabelText("收货批次"), {
    target: { value: "receipt" },
  });
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "误录收货需要更正" },
  });
  expect(screen.getByText("确认所选更正")).toBeDisabled();
  fireEvent.click(screen.getByText("先核对关联批次与后续操作"));
  await screen.findByText("批次已有消耗，需要人工核对");
  fireEvent.click(screen.getByText("确认所选更正"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  await screen.findByText("撤销结果待确认");
  expect(screen.getByText("恢复原更正")).toBeInTheDocument();
  fail = false;
  fireEvent.click(screen.getByText("恢复原更正"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  await screen.findByText("已记录更正");
  expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual(
    JSON.parse(String(fetch.mock.calls[2]?.[1]?.body)),
  );
});
it("检查失败不允许作废；取消确认和关闭旧请求不写入", async () => {
  localStorage.setItem(
    "beancount-ui.correction.close-test",
    JSON.stringify({ request_id: "old", action: "release" }),
  );
  const fetch = vi.fn(async () => ({
    ok: false,
    status: 503,
    json: async () => ({ detail: "日志不可用" }),
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <OrderCorrections
      order={
        {
          id: "close-test",
          source: { currency: "CNY" },
          items: [],
          receipts: [{ request_id: "r", received_date: "2026-10-19" }],
        } as unknown as ManagedOrder
      }
      onChanged={async () => {}}
    />,
  );
  fireEvent.click(screen.getByText("恢复原更正"));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("核对后关闭"));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByText("恢复原更正")).toBeInTheDocument();
  fireEvent.click(screen.getByText("核对后关闭"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  await waitFor(() =>
    expect(screen.queryByText("恢复原更正")).not.toBeInTheDocument(),
  );
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "return_note" },
  });
  fireEvent.change(screen.getByLabelText("收货批次"), {
    target: { value: "r" },
  });
  fireEvent.click(screen.getByText("先核对关联批次与后续操作"));
  await waitFor(() =>
    expect(screen.getByText("日志不可用")).toBeInTheDocument(),
  );
  expect(screen.getByText("确认所选更正")).toBeDisabled();
});

it("退货核对保留实物商品、入库位置和远端批次进入库存", async () => {
  const onInventory = vi.fn();
  const op = {
    id: "op",
    receipt_id: "arrival",
    item: { id: "paper" },
    status: "success",
    product_id: 4,
    error: "",
    evidence: { transaction: [{ product_id: "4", stock_id: "batch-8" }] },
  };
  const order = {
    id: "returns",
    source: { currency: "CNY" },
    items: [],
    receipts: [
      {
        request_id: "arrival",
        received_date: "2026-12-01",
        item_snapshots: { paper: { name: "纸巾", unit: "包", product_id: 4 } },
        lines: [{ item_id: "paper", quantity: "2", location_id: 9 }],
      },
    ],
    operations: [op],
  } as unknown as ManagedOrder;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ operations: [op], guidance: "已核对原入库记录" }),
    })),
  );
  render(
    <OrderCorrections
      order={order}
      onChanged={async () => {}}
      onInventory={onInventory}
    />,
  );
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "return_note" },
  });
  expect(
    screen.getByRole("option", { name: /纸巾 2 包.*位置 #9/ }),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("收货批次"), {
    target: { value: "arrival" },
  });
  fireEvent.click(screen.getByText("先核对关联批次与后续操作"));
  fireEvent.click(
    await screen.findByRole("button", {
      name: "去库存核对 纸巾 · 批次 batch-8",
    }),
  );
  expect(onInventory).toHaveBeenCalledWith(4, "batch-8", 9);
});

it("解除管理遇到确定性拒绝时保留可编辑依据，成功回执仅解除跟踪", async () => {
  const save = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ detail: "仍有有效收货" }),
    })
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ message: "已解除订单管理" }),
    });
  vi.stubGlobal("fetch", save);
  const onChanged = vi.fn(async () => {});
  render(
    <OrderCorrections
      order={
        {
          id: "release-only",
          source: { payee: "书店", narration: "家庭书单" },
          items: [],
          receipts: [],
        } as unknown as ManagedOrder
      }
      onChanged={onChanged}
    />,
  );
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "release" },
  });
  const reason = screen.getByLabelText("更正／核对依据");
  fireEvent.change(reason, { target: { value: "收货已完成复核" } });
  fireEvent.click(screen.getByText("确认所选更正"));
  expect(screen.getByRole("dialog")).toHaveTextContent("书店 · 家庭书单");
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "原购买和已作废的收货历史将保留",
  );
  fireEvent.click(screen.getByText("确认继续"));
  await screen.findByText("仍有有效收货");
  expect(reason).toBeEnabled();
  expect(reason).toHaveValue("收货已完成复核");
  expect(
    localStorage.getItem("beancount-ui.correction.release-only"),
  ).toBeNull();
  fireEvent.change(reason, { target: { value: "现已作废相关收货" } });
  fireEvent.click(screen.getByText("确认所选更正"));
  fireEvent.click(screen.getByText("确认继续"));
  await screen.findByText("已解除订单管理");
  expect(onChanged).toHaveBeenCalledExactlyOnceWith(true);
  expect(JSON.parse(save.mock.calls[1][1].body)).toMatchObject({
    action: "release",
    reason: "现已作废相关收货",
  });
});

it("实际退货时按商品过滤同批操作，缺少库存批号时只打开商品，保存说明后仍可核对", async () => {
  const onInventory = vi.fn();
  const paper = { id: "paper", name: "纸巾", unit: "包", product_id: 7 };
  const order = {
    id: "return-mixed",
    source: {},
    items: [
      paper,
      { id: "cup", name: "杯子", unit: "个", product_id: 8 },
      { id: "card", name: "赠卡", unit: "张" },
    ],
    receipts: [
      {
        request_id: "r1",
        received_date: "2026-12-03",
        lines: [
          { item_id: "paper", quantity: "1" },
          { item_id: "cup", quantity: "2", location_id: 3 },
          { item_id: "card", quantity: "1" },
        ],
      },
    ],
  };
  const ops = [
    {
      id: "op1",
      status: "success",
      error: "",
      item: { id: "paper" },
      evidence: {
        transaction: [
          { product_id: 99, stock_id: "wrong" },
          { product_id: 7, stock_id: "same" },
          { product_id: "7", stock_id: "same" },
        ],
      },
    },
  ];
  const fetch = vi.fn(async (path: string) => ({
    ok: true,
    json: async () =>
      path.includes("inspect")
        ? { guidance: "按原商品和批次处理", operations: ops }
        : { message: "已保存退货说明" },
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <OrderCorrections
      order={order as unknown as ManagedOrder}
      onChanged={async () => {}}
      onInventory={onInventory}
    />,
  );
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "return_note" },
  });
  fireEvent.change(screen.getByLabelText("收货批次"), {
    target: { value: "r1" },
  });
  fireEvent.click(screen.getByText("先核对关联批次与后续操作"));
  await screen.findByText("按原商品和批次处理");
  expect(
    screen.queryByRole("button", { name: /wrong|去库存核对 赠卡/ }),
  ).not.toBeInTheDocument();
  expect(
    screen.getAllByRole("button", { name: /去库存核对 纸巾/ }),
  ).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "退货实物已寄出" },
  });
  fireEvent.click(screen.getByText("确认所选更正"));
  expect(screen.getByRole("dialog")).toHaveTextContent("纸巾 1 包");
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "实际退回商品需在库存页核对后扣减",
  );
  fireEvent.click(screen.getByText("确认继续"));
  await screen.findByText("已保存退货说明");
  fireEvent.click(screen.getByRole("button", { name: "去库存核对 杯子" }));
  expect(onInventory).toHaveBeenCalledWith(8, undefined, 3);
  expect(fetch.mock.calls.map(([path]) => path)).toEqual([
    expect.stringContaining("/inspect?"),
    "/api/fulfillment/corrections",
  ]);
});
