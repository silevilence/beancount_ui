import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ReceiptBatch from "./ReceiptBatch";
import Inventory from "./Inventory";
import OrderPage from "./OrderPage";
import type { ReceiptDraft } from "./receiptDraft";
import type { Journal } from "./api";
import { shanghaiToday } from "./format";

const draft = {
  order: {
    id: "order",
    source: { payee: "商店", narration: "米", note: "厨房补货" },
    items: [{ id: "item", name: "米" }],
  },
  body: {
    request_id: "draft",
    order_id: "order",
    received_date: "2026-10-25",
    lines: [{ item_id: "item", quantity: "2" }],
    settlement: null,
  },
} as ReceiptDraft;
const result = {
  request_id: "batch",
  status: "preview",
  financial: null,
  receipts: [
    {
      request_id: "receipt",
      received_date: "2026-10-25",
      payee: "商店",
      narration: "米",
      note: "厨房补货",
      receipt_saved: false,
      settlement_status: "none",
      financial: null,
      operations: [],
      actions: [
        {
          name: "米",
          quantity: "2",
          unit: "袋",
          product_id: 1,
          stock_amount: "2",
          unit_price: "5",
          currency: "CNY",
          location_name: "厨房",
          best_before_date: "2027-01-01",
        },
      ],
    },
  ],
};
function props(identity: string) {
  return {
    journal: { identity } as Journal,
    drafts: [draft],
    onDraftsChange: vi.fn(),
    onEdit: vi.fn(),
    onChanged: vi.fn(async () => {}),
    onLockChange: vi.fn(),
  };
}

function restoreSavedBatch(identity: string, ids: string[]) {
  const receipts = ids.map((id) => ({
    ...result.receipts[0],
    request_id: `receipt-${id}`,
    receipt_saved: true,
    operations: [{ id, product_id: 1, status: "unknown", error: "" }],
  }));
  localStorage.setItem(
    `beancount-ui.receipt-batch.${identity}`,
    JSON.stringify({
      body: { request_id: "batch", receipts: ids.map(() => draft.body) },
      preview: { ...result, status: "done", receipts },
    }),
  );
}

it("两单逆序返回核对结果，重开批次仍显示两笔成功", async () => {
  const p = props("reverse");
  const checks = ["first", "second"].map((id) => ({
    id,
    ...Promise.withResolvers<void>(),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const check = checks.find(({ id }) => path.endsWith(`/${id}/check`))!;
      await check.promise;
      return {
        ok: true,
        json: async () => ({ id: check.id, status: "success", error: "" }),
      };
    }),
  );
  restoreSavedBatch(
    p.journal.identity!,
    checks.map(({ id }) => id),
  );
  const view = render(<ReceiptBatch {...p} />);
  for (const button of screen.getAllByRole("button", {
    name: "核对最新日志与库存",
  }))
    fireEvent.click(button);
  await act(async () => checks[1].resolve());
  expect(screen.getAllByText("同步成功")).toHaveLength(1);
  view.unmount();
  const reopened = render(<ReceiptBatch {...p} />);
  await act(async () => checks[0].resolve());
  expect(screen.getAllByText("同步成功")).toHaveLength(2);
  reopened.unmount();
  render(<ReceiptBatch {...p} />);
  expect(screen.getAllByText("同步成功")).toHaveLength(2);
});

it("完成本批后旧核对结果不覆盖新批次，库存页可查看原操作", async () => {
  const p = props("late");
  restoreSavedBatch("late", ["old-op"]);
  const check = Promise.withResolvers<void>();
  const operation = {
    id: "old-op",
    product_id: 1,
    status: "unknown",
    error: "",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      let data: unknown;
      if (path.endsWith("/old-op/check")) {
        await check.promise;
        operation.status = "success";
        data = operation;
      } else if (path.endsWith("/batch/preview")) {
        data = {
          ...result,
          request_id: JSON.parse(String(init?.body)).request_id,
        };
      } else if (path.endsWith("/grocy/operations")) data = [operation];
      else if (path.endsWith("/grocy/products/1"))
        data = { details: {}, entries: [] };
      else if (path.endsWith("/grocy/inventory"))
        data = {
          products: [{ id: 1, name: "大米", qu_id_stock: 1 }],
          stock: [{ product_id: 1, amount: "2" }],
          units: [{ id: 1, name: "袋" }],
          locations: [],
          alerts: {},
        };
      else throw new Error(path);
      return { ok: true, json: async () => data };
    }),
  );
  const view = render(<ReceiptBatch {...p} />);
  fireEvent.click(screen.getByText("核对最新日志与库存"));
  fireEvent.click(screen.getByText("完成本批"));
  await waitFor(() => expect(p.onDraftsChange).toHaveBeenCalledWith([]));
  view.rerender(<ReceiptBatch {...p} drafts={[]} />);
  expect(screen.queryByLabelText("批量收货草稿")).toBeNull();
  view.rerender(<ReceiptBatch {...p} drafts={[draft]} />);
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  await screen.findByText("确认整批收货并入库");
  const key = "beancount-ui.receipt-batch.late";
  const nextBatch = localStorage.getItem(key);
  await act(async () => check.resolve());
  expect(localStorage.getItem(key)).toBe(nextBatch);
  expect(screen.queryByText("完成本批")).toBeNull();
  expect(screen.getByText("确认整批收货并入库")).toBeInTheDocument();
  view.unmount();
  render(<Inventory />);
  fireEvent.click(await screen.findByRole("button", { name: "大米" }));
  expect(await screen.findByText("操作编号 old-op")).toBeInTheDocument();
  expect(screen.getByText("同步成功")).toBeInTheDocument();
});

it("核对成功后订单列表刷新失败，保留成功结果并可单独刷新订单", async () => {
  restoreSavedBatch("refresh-error", ["checked"]);
  const operation = { id: "checked", status: "unknown", error: "" };
  let failList = false;
  const fetch = vi.fn(async (path: string) => {
    if (path.endsWith("/checked/check")) {
      failList = true;
      operation.status = "success";
      return { ok: true, json: async () => ({ ...operation }) };
    }
    if (path.endsWith("/fulfillment/orders")) {
      if (failList) throw new Error("连接中断");
      return {
        ok: true,
        json: async () => [
          {
            ...draft.order,
            source: { ...draft.order.source, date: shanghaiToday() },
            payment_state: "paid",
            receipt_state: "partial",
            receipts: [],
            operations: [{ ...operation }],
          },
        ],
      };
    }
    return { ok: true, json: async () => [] };
  });
  vi.stubGlobal("fetch", fetch);
  render(
    <OrderPage
      journal={props("refresh-error").journal}
      onChanged={async () => {}}
    />,
  );
  const refresh = await screen.findByRole("button", { name: "刷新订单" });
  fireEvent.click(screen.getByText("核对最新日志与库存"));
  const list = within(screen.getByRole("region", { name: "订单列表" }));
  expect(await list.findByRole("alert")).toHaveTextContent(
    "订单列表刷新失败，请刷新重试",
  );
  expect(list.getByText("库存同步成功")).toBeInTheDocument();
  expect(screen.getByText("同步成功")).toBeInTheDocument();
  failList = false;
  fireEvent.click(refresh);
  await waitFor(() => expect(list.queryByRole("alert")).toBeNull());
  expect(screen.getByText("同步成功")).toBeInTheDocument();
  expect(
    fetch.mock.calls.filter(([path]) => path.endsWith("/check")),
  ).toHaveLength(1);
});

it("提交响应丢失后刷新仍恢复原批次，不另建预览，入库位置展示名称", async () => {
  let commits = 0;
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path.endsWith("/commit") && ++commits === 1)
      throw new Error("网络中断");
    return {
      ok: true,
      json: async () =>
        path.endsWith("/commit")
          ? {
              ...result,
              status: "done",
              receipts: result.receipts.map((r) => ({
                ...r,
                receipt_saved: true,
              })),
            }
          : result,
    };
  });
  vi.stubGlobal("fetch", fetch);
  const p = props("restore");
  const view = render(<ReceiptBatch {...p} />);
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  await screen.findByText(/位置：厨房/);
  fireEvent.click(screen.getByText("确认整批收货并入库"));
  await screen.findByText("网络中断");
  view.unmount();
  render(<ReceiptBatch {...p} />);
  fireEvent.click(screen.getByText("恢复原批次"));
  await screen.findByText(/整批收货已保存/);
  expect(
    fetch.mock.calls.filter((c) => c[0].endsWith("/preview")),
  ).toHaveLength(1);
  expect(
    fetch.mock.calls
      .filter((c) => c[0].endsWith("/commit"))
      .map((c) => JSON.parse(String(c[1]?.body))),
  ).toEqual([{ request_id: "batch" }, { request_id: "batch" }]);
  fireEvent.click(screen.getByText("完成本批"));
  await waitFor(() =>
    expect(
      localStorage.getItem("beancount-ui.receipt-batch.restore"),
    ).toBeNull(),
  );
  expect(p.onDraftsChange).toHaveBeenCalledWith([]);
});

it("批量预览可返回编辑，提交不确定时取消被拒绝仍保留原请求", async () => {
  let rejectCancel = false;
  const fetch = vi.fn(async (path: string) => ({
    ok: !(path.endsWith("/cancel") && rejectCancel),
    status: rejectCancel ? 409 : 200,
    json: async () =>
      path.endsWith("/cancel")
        ? rejectCancel
          ? { detail: "账单已保存，请恢复原批次" }
          : { status: "cancelled" }
        : {
            ...result,
            status: path.endsWith("/commit") ? "needs_review" : "preview",
          },
  }));
  vi.stubGlobal("fetch", fetch);
  const p = props("cancel");
  render(<ReceiptBatch {...p} />);
  fireEvent.click(screen.getByText("编辑该单"));
  expect(p.onEdit).toHaveBeenCalledWith("order");
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  fireEvent.click(await screen.findByText("返回编辑整批"));
  await screen.findByText("批量预览收货与入库");
  expect(localStorage.getItem("beancount-ui.receipt-batch.cancel")).toBeNull();
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  fireEvent.click(await screen.findByText("确认整批收货并入库"));
  await screen.findByText("恢复原批次");
  rejectCancel = true;
  fireEvent.click(screen.getByText("核对并返回编辑"));
  await screen.findByText("账单已保存，请恢复原批次");
  expect(
    localStorage.getItem("beancount-ui.receipt-batch.cancel"),
  ).not.toBeNull();
});

it("整批收货的非今日账单先在页面内确认，取消保留预览，重复点击只提交一次", async () => {
  const preview = {
    ...result,
    financial: {
      request_id: "finance",
      items: [{ raw: '2000-01-01 * "历史结算"\n' }],
      diffs: {},
    },
  };
  const fetch = vi.fn(async (path: string) => ({
    ok: true,
    json: async () =>
      path.endsWith("/commit") ? { ...preview, status: "done" } : preview,
  }));
  vi.stubGlobal("fetch", fetch);
  const p = props("dates");
  render(<ReceiptBatch {...p} />);
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  const save = await screen.findByRole("button", {
    name: "确认整批收货、记账并入库",
  });
  const before = localStorage.getItem("beancount-ui.receipt-batch.dates");
  fireEvent.click(save);
  expect(
    screen.getByRole("dialog", { name: "确认入账日期" }),
  ).toHaveTextContent("2000-01-01：1 笔");
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(save).toBeEnabled());
  expect(localStorage.getItem("beancount-ui.receipt-batch.dates")).toBe(before);
  expect(
    fetch.mock.calls.filter(([path]) => path.endsWith("/commit")),
  ).toHaveLength(0);
  fireEvent.click(save);
  fireEvent.click(save);
  fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
  await waitFor(() => expect(p.onChanged).toHaveBeenCalledOnce());
  expect(
    fetch.mock.calls.filter(([path]) => path.endsWith("/commit")),
  ).toHaveLength(1);
  expect(window.confirm).not.toHaveBeenCalled();
});

it("整批预览被拒时保留两单，直接回到有错订单编辑，不写入或删除其他草稿", async () => {
  const p = props("invalid-quantity");
  const other = {
    ...draft,
    order: {
      ...draft.order,
      id: "second",
      source: { ...draft.order.source, narration: "洗衣液" },
    },
    body: { ...draft.body, order_id: "second" },
  };
  const fetch = vi.fn(async () => ({
    ok: false,
    status: 409,
    json: async () => ({ detail: "第 2 单 商店 洗衣液：超过剩余 1 瓶" }),
  }));
  vi.stubGlobal("fetch", fetch);
  render(<ReceiptBatch {...p} drafts={[draft, other]} />);
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  await screen.findByText(/第 2 单 商店 洗衣液/);
  expect(screen.getByText("商店 · 米")).toBeInTheDocument();
  expect(screen.getByText("商店 · 洗衣液")).toBeInTheDocument();
  expect(screen.getAllByText("移出本批")[0]).toBeDisabled();
  fireEvent.click(screen.getAllByText("编辑该单")[1]);
  expect(p.onEdit).toHaveBeenCalledWith("second");
  expect(p.onDraftsChange).not.toHaveBeenCalled();
  expect(
    localStorage.getItem("beancount-ui.receipt-batch.invalid-quantity"),
  ).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("恢复部分完成批次时逐单区分已保存账单、实收和等待入库", async () => {
  const p = props("partial-report");
  const financial = { items: [], diffs: {} };
  const old = {
    ...result.receipts[0],
    request_id: "saved",
    financial,
    settlement_status: "done",
    settlement_summary: {
      amount: "24",
      currency: "CNY",
      account: "Assets:Cash",
      unpaid_after: "32",
    },
    receipt_saved: true,
  };
  const waiting = {
    ...result.receipts[0],
    request_id: "held",
    narration: "茶",
    financial: null,
    receipt_saved: false,
    error: "请核实该笔远端记录",
  };
  localStorage.setItem(
    "beancount-ui.receipt-batch.partial-report",
    JSON.stringify({
      body: { request_id: "old", receipts: [draft.body, draft.body] },
      uncertain: true,
      preview: {
        ...result,
        request_id: "old",
        status: "needs_review",
        receipts: [old, waiting],
      },
    }),
  );
  render(<ReceiptBatch {...p} />);
  expect(screen.getByText("商店 · 米").closest("article")).toHaveTextContent(
    "账单已保存 · 收货已保存",
  );
  expect(
    screen.getByText(/本次结算 24 CNY/).closest("article"),
  ).toHaveTextContent("本次结算后待付 32 CNY");
  expect(
    screen.getByText("商店 · 茶").closest("article"),
  ).not.toHaveTextContent("付款账户");
  expect(screen.getByText("商店 · 茶").closest("article")).toHaveTextContent(
    /不新增账务 · 等待确认收货 · 等待入库/,
  );
  expect(screen.getByText("恢复原批次")).toBeEnabled();
  expect(screen.queryByText("移出本批")).toBeNull();
  expect(screen.queryByText("完成本批")).toBeNull();
});
