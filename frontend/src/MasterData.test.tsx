import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MasterData from "./MasterData";
import type { InventoryData, Product } from "./Inventory";

it("产品编辑包含分类父产品和该产品的换算，保存转换使用产品 ID", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return {
        ok: true,
        json: async () => ({ status: "done", message: "已保存" }),
      };
    }),
  );
  const data = {
    instance_id: "one",
    products: [
      {
        id: 1,
        name: "洗发水",
        no_own_stock: 1,
        qu_id_stock: 1,
        qu_id_purchase: 1,
      },
      {
        id: 2,
        name: "海飞丝",
        parent_product_id: 1,
        product_group_id: 1,
        qu_id_stock: 1,
        qu_id_purchase: 2,
        location_id: 1,
      },
    ],
    product_groups: [{ id: 1, name: "日用品" }],
    locations: [{ id: 1, name: "浴室" }],
    units: [
      { id: 1, name: "瓶" },
      { id: 2, name: "箱" },
    ],
    shopping_locations: [],
    conversions: [
      { id: 5, product_id: 2, from_qu_id: 2, to_qu_id: 1, factor: "12" },
      { id: 6, product_id: 1, from_qu_id: 2, to_qu_id: 1, factor: "99" },
    ],
  } as unknown as InventoryData;
  render(<MasterData data={data} onChanged={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /海飞丝/ }));
  expect(screen.getByLabelText("父产品")).toHaveValue("1");
  expect(screen.getByLabelText("产品分类")).toHaveValue("1");
  expect(screen.queryByRole("option", { name: /99/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /12 瓶 · 修改换算/ }));
  fireEvent.change(screen.getByLabelText("换算倍数"), {
    target: { value: "24" },
  });
  fireEvent.click(screen.getByText("保存单位换算"));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toMatchObject({
    entity: "quantity_unit_conversions",
    entity_id: 5,
    data: { product_id: 2, from_qu_id: 2, to_qu_id: 1, factor: "24" },
  });
});

it("产品更新保留 ID，删除先确认，未知结果不发起新请求", async () => {
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return {
        ok: true,
        json: async () => ({ status: "unknown", message: "引用限制，请核对" }),
      };
    }),
  );
  const data = {
    instance_id: "one",
    products: [
      {
        id: 2,
        name: "牛奶",
        location_id: 1,
        qu_id_stock: 1,
        qu_id_purchase: 1,
      },
    ],
    locations: [{ id: 1, name: "冰箱" }],
    units: [{ id: 1, name: "瓶" }],
    conversions: [],
    shopping_locations: [],
  } as unknown as InventoryData;
  render(<MasterData data={data} onChanged={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /牛奶/ }));
  expect(screen.getByLabelText("名称")).toHaveValue("牛奶");
  fireEvent.click(screen.getByText("删除产品"));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  expect(await screen.findByText("引用限制，请核对")).toBeInTheDocument();
  fireEvent.click(screen.getByText("读取原请求结果"));
  await screen.findByText("引用限制，请核对");
  expect(bodies[0].entity_id).toBe(2);
  expect(bodies[0].delete).toBe(true);
  expect(bodies[1].request_id).toBe(bodies[0].request_id);
});

const catalogue = {
  instance_id: "editor-tests",
  products: [],
  locations: [{ id: 2, name: "面包柜" }],
  units: [{ id: 1, name: "个" }],
  product_groups: [],
  shopping_locations: [],
  conversions: [],
} as unknown as InventoryData;

it("新建产品过程中补采购单位，返回后保留名称、库位、焦点和新单位", async () => {
  const submitted: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      submitted.push(JSON.parse(String(init.body)));
      return {
        ok: true,
        json: async () => ({
          status: "done",
          response: { created_object_id: 13 },
        }),
      };
    }),
  );
  render(<MasterData data={catalogue} onChanged={async () => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "新建产品" }));
  fireEvent.click(screen.getByRole("button", { name: "保存产品" }));
  expect(screen.getByText("请填写名称")).toBeVisible();
  expect(screen.getByLabelText("名称")).toHaveFocus();
  expect(submitted).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("名称"), {
    target: { value: "全麦面包" },
  });
  fireEvent.change(screen.getByLabelText("默认位置"), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText("库存单位"), {
    target: { value: "1" },
  });
  fireEvent.click(screen.getAllByRole("button", { name: "新增单位" })[0]);
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "袋" } });
  fireEvent.click(screen.getByRole("button", { name: "保存单位" }));
  expect(await screen.findByDisplayValue("全麦面包")).toBeVisible();
  expect(screen.getByLabelText("默认位置")).toHaveValue("2");
  expect(screen.getByLabelText("采购单位")).toHaveValue("13");
  expect(screen.getByLabelText("采购单位")).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: "保存产品" }));
  await screen.findByRole("button", { name: "新建产品" });
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toMatchObject({
    entity: "products",
    data: {
      name: "全麦面包",
      qu_id_purchase: 13,
      qu_id_stock: 1,
      location_id: 2,
    },
  });
});

it("在基础资料中切换目录、搜索、取消和修正明确未发送的请求", async () => {
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ status: "rejected", message: "未发送，可重试" }),
  }));
  vi.stubGlobal("fetch", fetch);
  const close = vi.fn();
  render(
    <MasterData
      data={catalogue}
      onChanged={async () => {}}
      section="base"
      onClose={close}
    />,
  );
  fireEvent.change(screen.getByLabelText("搜索位置"), {
    target: { value: "不存在" },
  });
  expect(screen.getByText("没有匹配的位置。")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "单位" }));
  fireEvent.click(screen.getByRole("button", { name: "新建单位" }));
  fireEvent.change(screen.getByLabelText("名称"), { target: { value: "盒" } });
  fireEvent.click(screen.getByRole("button", { name: "保存单位" }));
  expect(await screen.findByText("未发送，可重试")).toBeVisible();
  expect(screen.getByLabelText("名称")).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  fireEvent.click(await screen.findByRole("button", { name: "返回库存浏览" }));
  expect(close).toHaveBeenCalledOnce();
});

it("保存当前产品等待目录刷新后才返回，立即重开使用更新后的保质期", async () => {
  const product = {
    id: 4,
    name: "鲜牛奶",
    qu_id_stock: 1,
    qu_id_purchase: 1,
    location_id: 2,
    default_best_before_days: 7,
  } as Product;
  const data = { ...catalogue, products: [product] };
  let finish!: () => void;
  const onChanged = vi.fn(
    () =>
      new Promise<void>((r) => {
        finish = r;
      }),
  );
  const onClose = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ status: "done" }) })),
  );
  render(
    <MasterData
      data={data}
      initialProduct={product}
      onChanged={onChanged}
      onClose={onClose}
    />,
  );
  fireEvent.change(screen.getByLabelText("默认保质期天数"), {
    target: { value: "11" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存产品" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "保存产品" })).toBeDisabled();
  finish();
  await waitFor(() =>
    expect(onClose).toHaveBeenCalledWith("已保存产品「鲜牛奶」"),
  );
});

it("保留原请求恢复旧换算，明确校验失败释放表单", async () => {
  const original = {
    entity: "quantity_unit_conversions",
    entity_id: 8,
    instance_id: catalogue.instance_id,
    request_id: "same-request",
    delete: false,
    data: { factor: "20" },
  };
  const key =
    "beancount-ui.master.pending." + catalogue.instance_id + ".conversion.42";
  localStorage.setItem(key, JSON.stringify(original));
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: "done", message: "已保存原换算" }),
    })
    .mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({ detail: "位置名称过长" }),
    });
  vi.stubGlobal("fetch", fetch);
  render(
    <MasterData data={catalogue} section="base" onChanged={async () => {}} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "读取原请求结果" }));
  await screen.findByText("已核对：已保存原换算");
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(original);
  expect(localStorage.getItem(key)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /面包柜/ }));
  fireEvent.click(screen.getByLabelText("冷冻位置"));
  fireEvent.click(screen.getByRole("button", { name: "保存位置" }));
  expect(await screen.findByText("位置名称过长")).toBeVisible();
  expect(screen.getByLabelText("名称")).toBeEnabled();
  expect(screen.getByLabelText("冷冻位置")).toBeChecked();
});

it("换算区按需打开，拦截同单位及无效倍数，取消后仍在原产品", async () => {
  const product = {
    id: 4,
    name: "牛奶",
    qu_id_stock: 1,
    qu_id_purchase: 1,
    location_id: 2,
  } as Product;
  const data = {
    ...catalogue,
    products: [product],
    units: [...catalogue.units, { id: 2, name: "箱" }],
  };
  render(
    <MasterData
      data={data}
      initialProduct={product}
      onChanged={async () => {}}
    />,
  );
  expect(screen.queryByLabelText("换算倍数")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "新增单位换算" }));
  fireEvent.click(screen.getByRole("button", { name: "保存单位换算" }));
  expect(screen.getByText("请选择不同的目标单位")).toBeVisible();
  expect(screen.getByText("换算倍数必须大于 0")).toBeVisible();
  fireEvent.change(screen.getByLabelText("来源单位"), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText("换算倍数"), {
    target: { value: "12" },
  });
  expect(screen.getByText(/入库 24 个/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "取消编辑" }));
  fireEvent.click(screen.getByRole("button", { name: "确认继续" }));
  expect(
    await screen.findByRole("heading", { name: "编辑牛奶" }),
  ).toBeVisible();
  fireEvent.click(screen.getByLabelText("不过期"));
  expect(
    screen.queryByRole("spinbutton", { name: "默认保质期天数" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("不过期"));
  expect(screen.getByLabelText("默认保质期天数")).toHaveValue(0);
});

it("从无结果搜索建档，保存可直达库存或编辑 Grocy 自动建立的换算", async () => {
  const fresh = {
    id: 8,
    name: "红茶",
    location_id: 2,
    qu_id_purchase: 5,
    qu_id_stock: 1,
  } as Product;
  const data = {
    ...catalogue,
    units: [...catalogue.units, { id: 5, name: "盒" }],
  };
  const linked = {
    id: 91,
    product_id: 8,
    from_qu_id: 5,
    to_qu_id: 1,
    factor: "2",
  };
  const open = vi.fn(),
    fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        status: "done",
        response: { created_object_id: 8 },
      }),
    }));
  vi.stubGlobal("fetch", fetch);
  const refresh = async () =>
    view.rerender(
      <MasterData
        data={{ ...data, products: [fresh], conversions: [linked] }}
        onChanged={refresh}
        onViewProduct={open}
      />,
    );
  const view = render(
    <MasterData data={data} onChanged={refresh} onViewProduct={open} />,
  );
  fireEvent.change(screen.getByLabelText("搜索产品"), {
    target: { value: "黑麦" },
  });
  fireEvent.click(screen.getByRole("button", { name: "新建产品" }));
  for (const [field, value] of [
    ["名称", "红茶"],
    ["默认位置", "2"],
    ["采购单位", "5"],
    ["库存单位", "1"],
  ])
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "保存产品" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "查看红茶的库存" }),
  );
  expect(open).toHaveBeenCalledWith(fresh);
  expect(screen.getByLabelText("搜索产品")).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "设置单位换算" }));
  expect(screen.getByLabelText("换算倍数")).toHaveValue("2");
  fireEvent.change(screen.getByLabelText("换算倍数"), {
    target: { value: "6" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存单位换算" }));
  await screen.findByRole("heading", { name: "编辑红茶" });
  const [, args] = vi.mocked(fetch).mock.calls.at(-1)! as unknown as [
    string,
    RequestInit,
  ];
  expect(JSON.parse(String(args.body))).toMatchObject({
    entity_id: 91,
    data: { product_id: 8, factor: "6" },
  });
});
