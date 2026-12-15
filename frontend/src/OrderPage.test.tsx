import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
import OrderPage from "./OrderPage";
import type { Journal } from "./api";

vi.mock("./format", async (original) => ({
  ...(await original<typeof import("./format")>()),
  shanghaiToday: () => "2026-10-25",
}));

it("默认近30天且提示较早待收货，支持全部日期、重置与深链接", async () => {
  const rows = ["2026-09-25", "2026-09-26", "2026-10-25"].map((date) => ({
    id: date,
    source: {
      date,
      payee: "商店",
      narration: date,
      total: "20",
      currency: "CNY",
    },
    items: [],
    receipts: [],
    receipt_state: "pending",
    payment_state: "paid",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url.endsWith("fulfillment/orders") ? rows : []),
    })),
  );
  const props = {
    journal: {
      identity: "date-range",
      revision: "a",
      accounts: [],
    } as unknown as Journal,
    onChanged: async () => {},
  };
  const view = render(<OrderPage {...props} />);
  await screen.findByText("商店 · 2026-10-25");
  expect(screen.getByLabelText("购买起始日期")).toHaveValue("2026-09-26");
  fireEvent.click(screen.getByRole("button", { name: "上月" }));
  expect(screen.getByLabelText("购买起始日期")).toHaveValue("2026-09-01");
  expect(screen.getByLabelText("购买结束日期")).toHaveValue("2026-09-30");
  fireEvent.click(screen.getByRole("button", { name: "全部日期" }));
  expect(
    screen.getByRole("button", { name: "商店 · 2026-09-25" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "近 30 天" }));
  expect(
    screen.queryByRole("button", { name: "商店 · 2026-09-25" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText(/之前还有 1 个待收货/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("查看全部待收货"));
  fireEvent.click(screen.getByRole("button", { name: "商店 · 2026-09-25" }));
  expect(screen.getByText(/原购买：2026-09-25/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("重置筛选"));
  expect(screen.queryByText(/原购买：2026-09-25/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("购买结束日期"), {
    target: { value: "2026-09-01" },
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "起始日期不能晚于结束日期",
  );
  view.unmount();
  render(<OrderPage {...props} initialOrder="2026-09-25" />);
  expect(await screen.findByText(/原购买：2026-09-25/)).toBeInTheDocument();
  expect(screen.getByLabelText("购买起始日期")).toHaveValue("");
});

it("窄屏重复选择同一订单仍定位详情，加入本批后可回到原订单", async () => {
  const scroll = vi.fn();
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = scroll;
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: true })),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () =>
        url.endsWith("fulfillment/orders")
          ? [
              {
                id: "one",
                source: {
                  date: "2026-10-25",
                  payee: "商店",
                  narration: "重复选择",
                  total: "2",
                  currency: "CNY",
                },
                items: [
                  { id: "tea", name: "茶叶", remaining: "2", unit: "盒" },
                ],
                receipts: [],
                receipt_state: "pending",
                payment_state: "paid",
              },
            ]
          : [],
    })),
  );
  try {
    render(
      <OrderPage
        journal={
          {
            identity: "mobile",
            revision: "a",
            accounts: [],
          } as unknown as Journal
        }
        onChanged={async () => {}}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "商店 · 重复选择" }),
    );
    expect(screen.getByRole("region", { name: "订单详情" })).toHaveFocus();
    scroll.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "商店 · 重复选择" }));
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
    const order = screen.getByRole("button", { name: "商店 · 重复选择" });
    const list = screen.getByRole("region", { name: "订单列表" });
    const detail = screen.getByRole("region", { name: "订单详情" });
    // 模拟滚动页面时，浏览器也改变了两个面板各自的滚动位置。
    const scrollBy = vi.fn(() => {
      list.scrollTop = 0;
      detail.scrollTop = 0;
    });
    vi.stubGlobal("scrollBy", scrollBy);
    scroll.mockClear();
    list.scrollTop = 600;
    detail.scrollTop = 240;
    // jsdom 没有布局，模拟上方草稿展开，浏览器已自动补偿一部分位移。
    vi.spyOn(list.parentElement!, "getBoundingClientRect")
      .mockReturnValueOnce(new DOMRect(0, -360))
      .mockReturnValueOnce(new DOMRect(0, -180));
    fireEvent.click(screen.getByText("加入批量收货"));
    expect(scrollBy).toHaveBeenCalledWith(0, 180);
    expect(scroll).not.toHaveBeenCalled();
    expect(list.scrollTop).toBe(600);
    expect(detail.scrollTop).toBe(240);
    const more = within(detail).getByRole("button", { name: "继续选择订单" });
    expect(more).toHaveFocus();
    fireEvent.click(more);
    expect(order).toHaveFocus();
    expect(scroll.mock.instances.at(-1)).toBe(order);
    expect(scroll).toHaveBeenLastCalledWith({ block: "start" });
    expect(order).toHaveAttribute("aria-pressed", "true");
    expect(within(list).getByText("已加入本批")).toBeInTheDocument();
  } finally {
    HTMLElement.prototype.scrollIntoView = original;
  }
});

it("列表显示备注并可搜索，多订单填写后统一预览提交且草稿可恢复", async () => {
  const rows = ["paid", "deferred"].map((mode, index) => ({
    id: mode,
    source: {
      mode,
      unpaid: mode === "paid" ? "0" : "20",
      date: "2026-10-25",
      payee: "商店",
      narration: `订单${index}`,
      note: `备注${index}：家庭采购`,
      currency: "CNY",
      total: "20",
    },
    items: [
      {
        id: `item${index}`,
        name: `食品${index}`,
        remaining: "2",
        quantity: "2",
        unit: "件",
        product_id: null,
      },
    ],
    receipts: [],
    receipt_state: "pending",
    payment_state: mode === "paid" ? "paid" : "unpaid",
  }));
  const financial = {
    items: [{ raw: '2026-10-25 * "账单"' }],
    diffs: { "账本.bean": "+整批账单" },
  };
  const result = {
    request_id: "batch",
    status: "preview",
    financial,
    receipts: rows.map((o) => ({
      request_id: o.id,
      payee: o.source.payee,
      narration: o.source.narration,
      note: o.source.note,
      received_date: "2026-10-25",
      actions: [
        { name: o.items[0].name, quantity: "2", unit: "件", product_id: null },
      ],
      receipt_saved: false,
      settlement_status: o.id === "paid" ? "none" : "pending",
      financial: o.id === "paid" ? null : financial,
      operations: [],
    })),
  };
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => ({
    ok: true,
    json: async () =>
      path.endsWith("fulfillment/orders")
        ? rows
        : path.endsWith("/orders")
          ? []
          : path.endsWith("/commit")
            ? {
                ...result,
                status: "done",
                receipts: result.receipts.map((r) => ({
                  ...r,
                  receipt_saved: true,
                  settlement_status: r.financial ? "done" : "none",
                })),
              }
            : result,
  }));
  vi.stubGlobal("fetch", fetch);
  const journal = {
    identity: "batch-ui",
    revision: "a",
    accounts: [{ name: "Assets:Cash" }],
  } as Journal;
  const view = render(
    <OrderPage journal={journal} onChanged={async () => {}} />,
  );
  expect(await screen.findByText("备注：备注0：家庭采购")).toBeInTheDocument();
  expect(screen.getByText("备注：备注1：家庭采购")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("搜索订单"), {
    target: { value: "备注1" },
  });
  expect(screen.queryByText("商店 · 订单0")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("搜索订单"), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText("搜索订单"), {
    target: { value: "食品0" },
  });
  expect(screen.queryByText("商店 · 订单1")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("搜索订单"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByText("商店 · 订单0"));
  fireEvent.click(screen.getByText("加入批量收货"));
  await screen.findByText("批量收货 · 1 个订单");
  fireEvent.click(screen.getByText("商店 · 订单1"));
  expect(screen.getByLabelText("账单金额")).toHaveValue("");
  fireEvent.click(screen.getByText("结清整单剩余金额"));
  fireEvent.change(screen.getByLabelText("账单账户"), {
    target: { value: "Assets:Cash" },
  });
  fireEvent.click(screen.getByText("加入批量收货"));
  await screen.findByText("批量收货 · 2 个订单");
  expect(fetch.mock.calls.some((c) => c[0].endsWith("/preview"))).toBe(false);
  view.unmount();
  render(<OrderPage journal={journal} onChanged={async () => {}} />);
  await screen.findByText("批量收货 · 2 个订单");
  fireEvent.click(screen.getByText("批量预览收货与入库"));
  await screen.findByText("整批账单变更");
  const body = JSON.parse(
    String(
      fetch.mock.calls.find((c) => c[0].endsWith("/batch/preview"))?.[1]?.body,
    ),
  );
  expect(body.receipts).toHaveLength(2);
  expect(body.receipts[0].settlement).toBeNull();
  expect(body.receipts[1].settlement.account).toBe("Assets:Cash");
  fireEvent.click(screen.getByText("确认整批收货并记账"));
  if (screen.queryByRole("button", { name: "按这些日期入账" }))
    fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
  await screen.findByText(/整批收货已保存/);
  expect(fetch.mock.calls.filter((c) => c[0].endsWith("/commit"))).toHaveLength(
    1,
  );
  fireEvent.click(screen.getByText("完成本批"));
  await waitFor(() =>
    expect(screen.queryByLabelText("批量收货草稿")).not.toBeInTheDocument(),
  );
});

it("大量历史购买只渲染一页选项，支持搜索、翻页并保留已选商品", async () => {
  const candidates = Array.from({ length: 8421 }, (_, i) => ({
    id: `history-${i}`,
    key: `key-${i}`,
    date: "2026-10-19",
    payee: "历史商店",
    narration: `商品${i}`,
    total: "12",
    currency: "CNY",
    mode: "paid",
    raw: `原文${i}`,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () => (path === "/api/orders" ? candidates : []),
    })),
  );
  render(
    <OrderPage
      journal={{ identity: "large", revision: "a" } as Journal}
      onChanged={async () => {}}
    />,
  );
  await waitFor(() => expect(screen.getByText("认领历史购买")).toBeEnabled());
  fireEvent.click(screen.getByText("认领历史购买"));
  await screen.findByRole("option", { name: /商品0 ·/ });
  expect(
    screen.getByLabelText("历史购买").querySelectorAll("option").length,
  ).toBeLessThanOrEqual(51);
  fireEvent.click(screen.getByRole("button", { name: "下一页历史购买" }));
  expect(
    screen.queryByRole("option", { name: /商品0 ·/ }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "上一页历史购买" }));
  expect(screen.getByRole("option", { name: /商品0 ·/ })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("历史购买起始日期"), {
    target: { value: "2026-10-20" },
  });
  expect(
    screen.getByText("没有匹配的历史购买，请调整搜索或日期。"),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("历史购买起始日期"), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText("历史购买结束日期"), {
    target: { value: "2026-10-18" },
  });
  expect(
    screen.getByText("没有匹配的历史购买，请调整搜索或日期。"),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("历史购买结束日期"), {
    target: { value: "2026-10-19" },
  });
  fireEvent.change(screen.getByLabelText("搜索历史购买"), {
    target: { value: "商品8420" },
  });
  fireEvent.change(screen.getByLabelText("历史购买"), {
    target: { value: "history-8420" },
  });
  expect(screen.getByText("原文8420")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("搜索历史购买"), {
    target: { value: "找不到" },
  });
  expect(screen.getByText("原文8420")).toBeInTheDocument();
  expect(screen.getByLabelText("历史购买")).toHaveValue("history-8420");
});

vi.mock("./Orders", () => ({
  default: ({ onAdd }: { onAdd: (item: unknown) => void }) => (
    <button
      onClick={() =>
        onAdd({
          business: "ordinary",
          order: {
            kind: "settle",
            date: "2026-10-19",
            amount: "20",
            account: "Assets:Cash",
          },
        })
      }
    >
      预览账务处理
    </button>
  ),
}));
it("独立页面保留收货和付款状态，结算预览后直接保存", async () => {
  const journal = {
    identity: "test",
    revision: "a",
    accounts: [],
  } as unknown as Journal;
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      calls.push(path);
      return {
        ok: true,
        json: async () =>
          path.endsWith("fulfillment/orders")
            ? [
                {
                  id: "one",
                  source: {
                    payee: "商户",
                    narration: "采购",
                    date: "2026-10-19",
                    total: "20",
                    currency: "CNY",
                    raw: "原购买",
                  },
                  items: [],
                  receipts: [],
                  receipt_state: "pending",
                  payment_state: "paid",
                },
              ]
            : path.endsWith("/orders")
              ? []
              : path.endsWith("ledger")
                ? { revision: "b" }
                : {
                    request_id: "request",
                    status: "preview",
                    items: [{ raw: '2026-10-19 * "结算"\n' }],
                    diffs: { file: "+新增" },
                  },
      };
    }),
  );
  render(<OrderPage journal={journal} onChanged={async () => {}} />);
  expect(await screen.findByText("已付款")).toBeInTheDocument();
  expect(screen.getByText("尚无库存操作")).toBeInTheDocument();
  expect(screen.getAllByText("待收货").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByText("商户 · 采购"));
  expect(screen.getByText("原购买")).toBeInTheDocument();
  fireEvent.click(screen.getByText("单独付款 / 退款"));
  fireEvent.click(screen.getByText("预览账务处理"));
  fireEvent.click(await screen.findByText("确认保存账务"));
  if (screen.queryByRole("button", { name: "按这些日期入账" }))
    fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
  expect(await screen.findByText("账务处理已保存")).toBeInTheDocument();
  expect(calls.filter((p) => p === "/api/commit")).toHaveLength(1);
  expect(calls.some((p) => p.includes("receive"))).toBe(false);
});

it("过期账务原请求经后端核对取消后可继续操作", async () => {
  const key = "beancount-ui.orders.pending.stale-test";
  localStorage.setItem(
    key,
    JSON.stringify({
      path: "/preview",
      body: { request_id: "old" },
      uncertain: true,
      preview: { request_id: "old", items: [], diffs: {} },
    }),
  );
  const fetch = vi.fn(async (path: string) => ({
    ok: !path.endsWith("/commit"),
    status: 409,
    json: async () =>
      path.endsWith("/cancel")
        ? { status: "cancelled" }
        : path.endsWith("/commit")
          ? { detail: "预览后账本已修改" }
          : [],
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <OrderPage
      journal={
        {
          identity: "stale-test",
          revision: "a",
          accounts: [],
        } as unknown as Journal
      }
      onChanged={async () => {}}
    />,
  );
  fireEvent.click(screen.getByText("确认保存账务"));
  if (screen.queryByRole("button", { name: "按这些日期入账" }))
    fireEvent.click(screen.getByRole("button", { name: "按这些日期入账" }));
  await screen.findByText("预览后账本已修改");
  fireEvent.click(screen.getByText("核对并结束原账务请求"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  await screen.findByText("原预览已取消，可重新处理账务");
  expect(localStorage.getItem(key)).toBeNull();
  fireEvent.click(screen.getByText("单独付款 / 退款"));
  expect(screen.getByText("预览账务处理")).toBeEnabled();
});
it("历史购买认领可预览取消，筛选分别读取付款与收货状态", async () => {
  const rows = [
    {
      id: "o",
      source: {
        date: "2026-10-19",
        payee: "商店",
        narration: "水",
        total: "12",
        currency: "CNY",
        raw: "原文",
        events: [{ id: "e", raw: "付款原文" }],
      },
      items: [
        {
          id: "i",
          name: "水",
          quantity: "1",
          unit: "瓶",
          received: "1",
          remaining: "0",
          cancelled: "0",
          product_id: null,
        },
      ],
      receipts: [
        {
          request_id: "r",
          received_date: "2026-10-19",
          lines: [{ item_id: "i", quantity: "1" }],
          voided: true,
          item_snapshots: { i: { name: "历史商品名称", unit: "瓶" } },
        },
      ],
      receipt_state: "received",
      payment_state: "partial",
      source_changed: true,
      operations: [{ id: "op", status: "unknown", error: "需核对" }],
    },
  ];
  const fetch = vi.fn(async (path: string) => ({
    ok: true,
    json: async () =>
      path.endsWith("fulfillment/orders")
        ? rows
        : path.endsWith("/orders")
          ? [
              {
                id: "old",
                key: "old-key",
                date: "2026-09-01",
                payee: "旧商店",
                narration: "茶",
                total: "20",
                currency: "CNY",
                mode: "deferred",
                raw: "历史原文",
              },
            ]
          : path.endsWith("/ledger")
            ? { revision: "a" }
            : { request_id: "claim", diffs: { file: "+关联" }, items: [] },
  }));
  vi.stubGlobal("fetch", fetch);
  render(
    <OrderPage
      journal={
        {
          identity: "filters",
          revision: "a",
          accounts: [],
        } as unknown as Journal
      }
      initialOrder="o"
      onChanged={async () => {}}
    />,
  );
  await screen.findByText("原购买发生变化，请核对账本。");
  expect(
    within(screen.getByRole("region", { name: "订单详情" })).getByText(
      "未关联 Grocy",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/2026.*已作废.*历史商品名称 1 瓶/),
  ).toBeInTheDocument();
  expect(screen.getByText("付款原文")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("搜索订单"), {
    target: { value: "找不到" },
  });
  expect(
    screen.queryByRole("button", { name: "商店 · 水" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("搜索订单"), {
    target: { value: "水" },
  });
  fireEvent.change(screen.getByLabelText("收货状态"), {
    target: { value: "sync" },
  });
  expect(screen.getByRole("button", { name: "商店 · 水" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("购买起始日期"), {
    target: { value: "2026-10-20" },
  });
  expect(
    screen.queryByRole("button", { name: "商店 · 水" }),
  ).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("购买起始日期"), {
    target: { value: "2026-10-01" },
  });
  fireEvent.change(screen.getByLabelText("购买结束日期"), {
    target: { value: "2026-10-18" },
  });
  expect(
    screen.queryByRole("button", { name: "商店 · 水" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("认领历史购买"));
  fireEvent.change(screen.getByLabelText("历史购买"), {
    target: { value: "old" },
  });
  expect(screen.getByText("历史原文")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("原购买付款方式"), {
    target: { value: "paid" },
  });
  fireEvent.click(screen.getByText("预览认领"));
  await screen.findByText("确认认领");
  fireEvent.click(screen.getByText("取消预览"));
  await waitFor(() =>
    expect(screen.queryByText("确认账务处理")).not.toBeInTheDocument(),
  );
  expect(fetch.mock.calls.some((c) => c[0].endsWith("/commit"))).toBe(false);
});

it.each(["保存认领", "核对旧请求"])(
  "%s 后可直接打开时间范围外的原订单",
  async (mode) => {
    const key = "beancount-ui.orders.pending.claim-history";
    const source = {
      id: "source",
      key: "stable",
      payee: "书店",
      narration: "旧书单",
      date: "2025-01-02",
      currency: "CNY",
      total: "8",
      raw: "旧书单原始购买",
      file: "2025.bean",
    };
    const order = {
      id: "stable",
      source,
      items: [],
      receipts: [],
      receipt_state: "received",
      payment_state: "paid",
    };
    const pending = {
      path: "/fulfillment/claim/preview",
      claimKey: "stable",
      body: { source_id: "source", items: [] },
      uncertain: mode === "核对旧请求",
      preview: {
        request_id: "claim-request",
        diffs: {},
        items: [{ raw: '2025-01-02 * "书店" "旧书单"' }],
      },
    };
    localStorage.setItem(key, JSON.stringify(pending));
    let confirmed = false;
    const fetch = vi.fn(async (path: string) => ({
      ok: true,
      json: async () => {
        if (path.endsWith("/commit") || path.endsWith("/preview/cancel")) {
          confirmed = true;
          return { status: "done" };
        }
        if (path.endsWith("/fulfillment/orders"))
          return confirmed ? [order] : [];
        return [source];
      },
    }));
    vi.stubGlobal("fetch", fetch);
    render(
      <OrderPage
        journal={
          { identity: "claim-history", accounts: [] } as unknown as Journal
        }
        onChanged={async () => {}}
      />,
    );
    if (mode === "核对旧请求") {
      fireEvent.click(screen.getByText("核对并结束原账务请求"));
      fireEvent.click(screen.getByText("确认继续"));
    } else {
      fireEvent.click(screen.getByText("确认认领"));
      fireEvent.click(await screen.findByRole("button", { name: "取消" }));
      expect(fetch.mock.calls.some(([path]) => path.endsWith("/commit"))).toBe(
        false,
      );
      await waitFor(() => expect(screen.getByText("确认认领")).toBeEnabled());
      fireEvent.click(screen.getByText("确认认领"));
      fireEvent.click(await screen.findByText("按这些日期入账"));
    }
    const open = await screen.findByText("查看这笔订单");
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    await screen.findByText(/原购买：2025-01-02/);
    expect(screen.getByLabelText("购买起始日期")).toHaveValue("");
    expect(screen.getByLabelText("收货状态")).toHaveValue("all");
    expect(
      fetch.mock.calls.filter(([path]) => path.endsWith("/commit")),
    ).toHaveLength(mode === "核对旧请求" ? 0 : 1);
    expect(localStorage.getItem(key)).toBeNull();
  },
);

it("完整取消后保留已取消订单的详情，解除管理后从空态可重新建单", async () => {
  const source = {
    id: "r",
    mode: "paid",
    date: "2026-10-25",
    payee: "仓储店",
    narration: "家庭纸品",
    total: "24",
    currency: "CNY",
    file: "oct.bean",
  };
  const item = {
    id: "paper",
    name: "纸巾",
    unit: "盒",
    quantity: "4",
    remaining: "4",
    received: "0",
    cancelled: "0",
    product_id: null,
  };
  const row = {
    id: "order-manage",
    source,
    items: [item],
    receipts: [],
    receipt_state: "pending",
    payment_state: "paid",
  };
  let released = false;
  const fetch = vi.fn(async (path: string, init?: RequestInit) => ({
    ok: true,
    json: async () => {
      if (path.endsWith("/fulfillment/corrections")) {
        const body = JSON.parse(String(init?.body));
        if (body.action === "release") released = true;
        else {
          row.receipt_state = "cancelled";
          item.remaining = "0";
          item.cancelled = "4";
        }
        return { message: "更正已保存" };
      }
      return path.endsWith("/fulfillment/orders") && !released ? [row] : [];
    },
  }));
  vi.stubGlobal("fetch", fetch);
  const onCreateOrder = vi.fn();
  render(
    <OrderPage
      journal={{ identity: "cancel-all", accounts: [] } as unknown as Journal}
      onChanged={async () => {}}
      onCreateOrder={onCreateOrder}
    />,
  );
  fireEvent.click(await screen.findByText("仓储店 · 家庭纸品"));
  fireEvent.change(screen.getByLabelText("商品"), {
    target: { value: "paper" },
  });
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "整单缺货取消" },
  });
  fireEvent.click(screen.getByText("确认所选更正"));
  fireEvent.click(screen.getByText("确认继续"));
  const showCancelled = await screen.findByText("查看已取消订单");
  expect(screen.getByText(/待收 0 · 取消 4/)).toBeInTheDocument();
  fireEvent.click(showCancelled);
  expect(screen.getByLabelText("收货状态")).toHaveValue("cancelled");
  fireEvent.change(screen.getByLabelText("更正类型"), {
    target: { value: "release" },
  });
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "取消后解除跟踪" },
  });
  fireEvent.click(screen.getByText("确认所选更正"));
  fireEvent.click(screen.getByText("确认继续"));
  await screen.findByText(/「仓储店 · 家庭纸品」已解除收货管理/);
  await screen.findByText(/尚无收货订单/);
  fireEvent.click(
    within(screen.getByRole("region", { name: "订单列表" })).getByRole(
      "button",
      { name: "记购物订单" },
    ),
  );
  expect(onCreateOrder).toHaveBeenCalledOnce();
});
