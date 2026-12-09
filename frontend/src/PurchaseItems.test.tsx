import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import PurchaseItems, {
  PurchaseSummary,
  blankItem,
  linkedItem,
  shortagePurchase,
  type PurchaseItem,
} from "./PurchaseItems";
import type { InventoryData, Product } from "./Inventory";

it("旧商品单价还原分配金额时消除浮点尾数，金额变化重新计算", () => {
  function Form() {
    const [items, setItems] = useState([
      {
        ...blankItem(),
        name: "水",
        product_id: 1,
        unit_price: "0.1",
        quantity: "3",
        currency: "CNY",
      },
    ]);
    const [amount, setAmount] = useState("");
    return (
      <>
        <input
          aria-label="订单金额"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <PurchaseItems
          items={items}
          onChange={(next) => setItems(next as typeof items)}
          amount={amount}
          currency="CNY"
        />
      </>
    );
  }
  render(<Form />);
  expect(screen.getByLabelText(/分配金额/)).toHaveValue("0.3");
  fireEvent.change(screen.getByLabelText("订单金额"), {
    target: { value: "6" },
  });
  expect(screen.getByLabelText(/每库存单位价格/)).toHaveValue("2");
});

it("忽略 Grocy 币种并随数量自动计算单价，禁止选择无自有库存父产品", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        instance_id: "one",
        currency: "USD",
        products: [
          { id: 1, name: "水", qu_id_stock: 1, qu_id_purchase: 2 },
          { id: 2, name: "饮料", no_own_stock: 1 },
        ],
        units: [
          { id: 1, name: "瓶" },
          { id: 2, name: "箱" },
        ],
        conversions: [
          { product_id: 1, from_qu_id: 2, to_qu_id: 1, factor: "12" },
        ],
      }),
    })),
  );
  function Form() {
    const [items, setItems] = useState([blankItem()]);
    return (
      <PurchaseItems
        items={items}
        onChange={setItems}
        amount="120"
        currency="CNY"
      />
    );
  }
  render(<Form />);
  fireEvent.click(screen.getByText("读取 Grocy 产品"));
  expect(await screen.findByRole("option", { name: /饮料/ })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("关联 Grocy 产品"), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText("采购数量"), {
    target: { value: "2" },
  });
  expect(screen.getByLabelText(/每库存单位价格/)).toHaveValue("5");
  expect(screen.queryByText(/币种不同/)).not.toBeInTheDocument();
});

it("告警建议扣除在途与已收未同步，换算缺失或无净缺口时不猜数量", () => {
  const product = {
    id: 1,
    name: "水",
    qu_id_purchase: 2,
    qu_id_stock: 1,
    min_stock_amount: "30",
  } as Product;
  const data = {
    instance_id: "one",
    currency: "CNY",
    units: [],
    stock: [{ product_id: 1, amount: "1" }],
    conversions: [{ product_id: 1, from_qu_id: 2, to_qu_id: 1, factor: "12" }],
    purchase_quantities: {
      "1": { pending: "12", received_unsynced: "5", order_ids: [] },
    },
  } as unknown as InventoryData;
  expect(shortagePurchase(product, data).quantity).toBe("1");
  expect(
    shortagePurchase({ ...product, min_stock_amount: "6" }, data).quantity,
  ).toBe("");
  expect(shortagePurchase(product, { ...data, conversions: [] }).quantity).toBe(
    "",
  );
  expect(
    shortagePurchase(product, {
      ...data,
      stock: [],
      purchase_quantities: undefined,
    }).quantity,
  ).toBe("3");
  expect(
    shortagePurchase({ ...product, min_stock_amount: "bad" }, data).quantity,
  ).toBe("");
});

it("2 箱每箱 12 瓶计算每瓶 5 元，多商品不自动分配整单金额", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        instance_id: "one",
        currency: "CNY",
        products: [{ id: 1, name: "水", qu_id_stock: 1, qu_id_purchase: 2 }],
        units: [
          { id: 1, name: "瓶" },
          { id: 2, name: "箱" },
        ],
        conversions: [
          { product_id: 1, from_qu_id: 2, to_qu_id: 1, factor: "12" },
        ],
      }),
    })),
  );
  function Form() {
    const [items, setItems] = useState([blankItem()]);
    return (
      <PurchaseItems
        items={items}
        onChange={setItems}
        amount="120"
        currency="CNY"
      />
    );
  }
  render(<Form />);
  fireEvent.click(screen.getByText("读取 Grocy 产品"));
  await screen.findByRole("option", { name: "水" });
  fireEvent.change(screen.getByLabelText("关联 Grocy 产品"), {
    target: { value: "1" },
  });
  fireEvent.change(screen.getByLabelText("采购数量"), {
    target: { value: "2" },
  });
  expect(screen.getByLabelText(/每库存单位价格/)).toHaveValue("5");
  expect(screen.getByText(/本次 24 瓶/)).toBeInTheDocument();
  fireEvent.click(screen.getByText("添加商品明细"));
  expect(screen.queryByText("按单商品金额计算单价")).toBeNull();
  fireEvent.change(screen.getAllByLabelText(/分配金额/)[0], {
    target: { value: "72" },
  });
  fireEvent.change(screen.getAllByLabelText(/分配金额/)[1], {
    target: { value: "48" },
  });
  expect(screen.getByLabelText(/每库存单位价格/)).toHaveValue("3");
  expect(screen.getByRole("status")).toHaveTextContent("剩余 0.00");
});

it("断连仍可取消关联并编辑普通商品", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ detail: "Grocy 已停用" }),
    })),
  );
  function Form() {
    const [items, setItems] = useState<PurchaseItem[]>([
      {
        ...blankItem(),
        product_id: 1,
        name: "保存的水",
        currency: "USD",
        factor: "",
        stock_unit: "瓶",
      },
    ]);
    return (
      <PurchaseItems
        items={items}
        onChange={setItems}
        amount="120"
        currency="CNY"
      />
    );
  }
  render(<Form />);
  fireEvent.click(screen.getByText("读取 Grocy 产品"));
  await screen.findByText(/可继续记录未关联商品/);
  fireEvent.change(screen.getByLabelText("关联 Grocy 产品"), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText("商品名称"), {
    target: { value: "普通商品" },
  });
  fireEvent.change(screen.getByLabelText("采购单位"), {
    target: { value: "袋" },
  });
  expect(screen.getByLabelText("商品名称")).toHaveValue("普通商品");
  fireEvent.click(screen.getByText("移除此商品"));
  expect(screen.queryByLabelText("商品名称")).not.toBeInTheDocument();
});
it("优先产品换算，同单位不换算，缺失换算不可猜测", () => {
  const data = {
    instance_id: "one",
    currency: "CNY",
    units: [],
    conversions: [
      { from_qu_id: 2, to_qu_id: 1, product_id: null, factor: "10" },
      { from_qu_id: 2, to_qu_id: 1, product_id: 1, factor: "12" },
    ],
  } as unknown as InventoryData;
  const product = {
    id: 1,
    name: "水",
    qu_id_stock: 1,
    qu_id_purchase: 2,
    location_id: 1,
    default_best_before_days: -1,
  } as Product;
  expect(linkedItem(product, data).factor).toBe("12");
  expect(linkedItem({ ...product, id: 2 }, data).factor).toBe("10");
  expect(linkedItem({ ...product, qu_id_purchase: 1 }, data).factor).toBe("1");
  expect(linkedItem({ ...product, qu_id_purchase: 3 }, data).factor).toBe("");
});

it("缺货购买使用已有库存选项，预览分别说明关联商品与只收货商品", () => {
  const data = {
    instance_id: "one",
    products: [
      { id: 4, name: "面粉", qu_id_purchase: 2, qu_id_stock: 1 },
      { id: 5, name: "旧米", active: 0 },
    ],
    units: [
      { id: 1, name: "袋" },
      { id: 2, name: "箱" },
    ],
    conversions: [{ from_qu_id: 2, to_qu_id: 1, factor: "5" }],
  } as unknown as InventoryData;
  const item = {
    ...linkedItem(data.products[0], data),
    quantity: "2",
    allocated_amount: "80",
    currency: "CNY",
  };
  const paper = { ...blankItem(), name: "纸巾", quantity: "1" };
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const view = render(
    <PurchaseItems
      items={[item]}
      initialInventory={data}
      onChange={vi.fn()}
      amount="80"
      currency="CNY"
    />,
  );
  expect(screen.getByLabelText("关联 Grocy 产品")).toHaveValue("4");
  expect(screen.getByRole("option", { name: "旧米（已停用）" })).toBeDisabled();
  expect(screen.queryByText(/保存的关联，请刷新核对/)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  view.rerender(<PurchaseSummary items={[item, paper]} />);
  const [linked, unlinked] = screen.getAllByRole("listitem");
  expect(linked).toHaveTextContent(
    "面粉 × 2 箱 · 分配 80 CNY · 关联 Grocy #4（袋）",
  );
  expect(unlinked).toHaveTextContent("纸巾 × 1 件 · 仅跟踪收货");
  view.rerender(<PurchaseSummary items={[]} />);
  expect(screen.queryByRole("heading", { name: "本次购买商品" })).toBeNull();
});
