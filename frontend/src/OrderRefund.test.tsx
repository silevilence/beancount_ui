import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import OrderPage from "./OrderPage";
import type { Journal } from "./api";

it("同额订单的退款页分清 Grocy 关联，可单独取消待收并留在原退款表单", async () => {
  const orders = ["first", "second"].map((id, index) => ({
    id,
    source: {
      id: "tx-" + id,
      key: id,
      date: "2026-10-25",
      payee: "淘宝",
      narration: "米饭",
      mode: "paid",
      total: "60.90",
      unpaid: "0",
      refunded: "0",
      account: "Assets:Cash",
      categories: { "Expenses:Food": "60.90" },
      currency: "CNY",
    },
    items: [
      {
        id: "item-" + id,
        name: "米饭",
        quantity: "1",
        remaining: "1",
        unit: "盒",
        product_id: index ? 8 : null,
      },
    ],
    receipts: [],
    receipt_state: "pending",
    payment_state: "paid",
  }));
  const posted: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => ({
      ok: true,
      json: async () => {
        if (init?.method === "POST") {
          posted.push(JSON.parse(String(init.body)));
          orders[0].receipt_state = "cancelled";
          orders[0].items[0].remaining = "0";
          return { message: "已取消待收" };
        }
        return path.endsWith("/fulfillment/orders")
          ? orders
          : orders.map((o) => o.source);
      },
    })),
  );
  render(
    <OrderPage
      initialOrder="first"
      journal={{ accounts: [] } as unknown as Journal}
      onChanged={async () => {}}
    />,
  );
  await screen.findAllByText("淘宝 · 米饭");
  fireEvent.click(screen.getByRole("button", { name: "单独付款 / 退款" }));
  await screen.findByRole("button", { name: /淘宝.*Grocy #8/ });
  fireEvent.click(screen.getByRole("button", { name: /淘宝.*未关联 Grocy/ }));
  expect(screen.getByText(/无需先确认收货/)).toBeInTheDocument();
  expect(screen.queryByText("未结算负债冲回")).toBeNull();
  fireEvent.change(screen.getByLabelText("本次处理金额"), {
    target: { value: "60.90" },
  });
  fireEvent.click(screen.getByText("取消剩余待收"));
  fireEvent.change(screen.getByLabelText("更正／核对依据"), {
    target: { value: "商家未发货" },
  });
  fireEvent.click(screen.getByText("确认取消待收"));
  fireEvent.click(screen.getByText("确认继续"));
  await screen.findByRole("button", { name: /淘宝.*已取消.*未关联 Grocy/ });
  expect(screen.getByText(/取消待收不会自动退款/)).toBeInTheDocument();
  expect(screen.getByLabelText("本次处理金额")).toHaveValue("60.90");
  expect(posted).toEqual([
    expect.objectContaining({
      action: "cancel_remaining",
      order_id: "first",
      item_id: "item-first",
    }),
  ]);
});
