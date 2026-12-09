import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import GrocySettings from "./GrocySettings";
const config = {
  url: "http://grocy",
  enabled: true,
  key_configured: true,
  instance_id: "one",
  default_location_id: null,
  default_best_before_days: null,
};
it("修改默认位置与保质期、取消、清除凭据和测试连接", async () => {
  const fetch = vi.fn(async (path: string, init?: RequestInit) => ({
    ok: true,
    json: async () =>
      path.endsWith("/receipt/options")
        ? { locations: [{ id: 2, name: "厨房" }] }
        : path.endsWith("check")
          ? { version: "4.7.1", write_permission: "未执行写入" }
          : init
            ? { ...config, ...JSON.parse(String(init.body)) }
            : config,
  }));
  vi.stubGlobal("fetch", fetch);
  render(<GrocySettings />);
  const url = await screen.findByLabelText("Grocy 实例地址");
  expect(
    await screen.findByRole("option", { name: "厨房 · #2" }),
  ).toBeInTheDocument();
  fireEvent.change(url, { target: { value: "http://other" } });
  fireEvent.change(screen.getByLabelText(/默认入库位置/), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText(/默认保质期/), {
    target: { value: "30" },
  });
  fireEvent.click(screen.getByText("取消修改"));
  expect(url).toHaveValue("http://grocy");
  fireEvent.change(screen.getByLabelText(/默认入库位置/), {
    target: { value: "2" },
  });
  fireEvent.change(screen.getByLabelText(/默认入库位置/), {
    target: { value: "" },
  });
  fireEvent.change(screen.getByLabelText(/默认保质期/), {
    target: { value: "30" },
  });
  fireEvent.change(screen.getByLabelText(/默认保质期/), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByLabelText("清除已保存 Key"));
  expect(screen.getByLabelText("启用库存联动")).not.toBeChecked();
  fireEvent.click(screen.getByText("保存 Grocy 设置"));
  await screen.findByText("Grocy 设置已保存");
  const save = fetch.mock.calls.find(
    ([path, init]) => path.endsWith("/grocy/config") && init?.method === "POST",
  );
  expect(JSON.parse(String(save?.[1]?.body))).toMatchObject({
    clear_key: true,
    api_key: null,
    enabled: false,
  });
  fireEvent.click(screen.getByText("测试已保存连接"));
  expect(await screen.findByText(/Grocy 4.7.1/)).toBeInTheDocument();
});
it("读取失败有说明", async () => {
  let failed = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: !failed,
      status: 500,
      json: async () => (failed ? { detail: "配置读取失败" } : config),
    })),
  );
  render(<GrocySettings />);
  expect(await screen.findByText("配置读取失败")).toBeInTheDocument();
  failed = false;
  fireEvent.click(screen.getByRole("button", { name: "重试读取配置" }));
  expect(await screen.findByLabelText("Grocy 实例地址")).toHaveValue(
    "http://grocy",
  );
});
it("保存失败保留未提交的 Key 供修正", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, init?: RequestInit) => ({
      ok: !init,
      status: 503,
      json: async () =>
        init ? { detail: "保存失败" } : { ...config, key_configured: false },
    })),
  );
  render(<GrocySettings />);
  const key = await screen.findByLabelText(/API Key/);
  fireEvent.change(key, { target: { value: "test-only-key" } });
  fireEvent.click(screen.getByLabelText("启用库存联动"));
  fireEvent.click(screen.getByText("保存 Grocy 设置"));
  await waitFor(() => expect(screen.getByText("保存失败")).toBeInTheDocument());
  expect(key).toHaveValue("test-only-key");
});

it("逐接口展示权限失败和成功，并可查看实例关联", async () => {
  const onOrder = vi.fn();
  const onProduct = vi.fn();
  const onOperation = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path.endsWith("check")
          ? {
              version: "4.7.1",
              compatible: true,
              write_permission: "未执行写入",
              checks: {
                stock: { available: true, code: "ok", message: "可读取" },
                "objects/products": {
                  available: false,
                  code: "permission",
                  message: "权限不足",
                },
              },
            }
          : path.endsWith("bindings")
            ? {
                locked: true,
                items: [
                  {
                    order_id: "order-one",
                    item_id: "item",
                    name: "水",
                    product_id: 1,
                  },
                ],
                operations: [
                  {
                    id: "op",
                    product_id: 1,
                    status: "unknown",
                    needs_review: true,
                  },
                ],
              }
            : config,
    })),
  );
  render(
    <GrocySettings
      onOrder={onOrder}
      onProduct={onProduct}
      onOperation={onOperation}
    />,
  );
  fireEvent.click(await screen.findByText("测试已保存连接"));
  expect(await screen.findByText("当前无法读取：产品目录")).toBeVisible();
  fireEvent.click(screen.getByText("查看接口权限明细"));
  expect(await screen.findByText("stock：可读取")).toBeInTheDocument();
  expect(
    screen.getByText(/objects\/products：权限不足（permission）/),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByText("查看实例关联与待处理操作"));
  expect(await screen.findByText(/订单 order-one · 水/)).toBeInTheDocument();
  expect(screen.getByText(/操作 op.*待处理/)).toBeInTheDocument();
  expect(screen.getByText(/操作 op.*结果待确认/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "查看订单" }));
  fireEvent.click(screen.getByRole("button", { name: "查看商品库存" }));
  fireEvent.click(screen.getByRole("button", { name: "核对这项操作" }));
  expect(onOrder).toHaveBeenCalledWith("order-one");
  expect(onProduct).toHaveBeenCalledWith(1);
  expect(onOperation).toHaveBeenCalledWith("op", 1);
});

it("未绑定实例和历史处理结果可见", async () => {
  let locked = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path.endsWith("bindings")
          ? {
              locked,
              items: [],
              operations: locked
                ? [
                    {
                      id: "done",
                      product_id: 1,
                      status: "success",
                      needs_review: false,
                    },
                  ]
                : [],
            }
          : config,
    })),
  );
  render(<GrocySettings />);
  fireEvent.click(await screen.findByText("查看实例关联与待处理操作"));
  expect(
    await screen.findByText(/尚未绑定，可在设置中更换实例/),
  ).toBeInTheDocument();
  expect(screen.getByText(/没有订单商品或库存操作记录/)).toBeInTheDocument();
  locked = true;
  await waitFor(() =>
    expect(screen.getByText("查看实例关联与待处理操作")).toBeEnabled(),
  );
  fireEvent.click(screen.getByText("查看实例关联与待处理操作"));
  expect(await screen.findByText(/操作 done.*历史记录/)).toBeInTheDocument();
});

it("位置读取失败可重试，搜索名称和编号，保留清单外的旧默认值", async () => {
  let offline = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/receipt/options"))
        return {
          ok: !offline,
          status: offline ? 503 : 200,
          json: async () =>
            offline
              ? { detail: "暂时离线" }
              : {
                  locations: [
                    { id: 2, name: "厨房" },
                    { id: 8, name: "地下室" },
                  ],
                },
        };
      return {
        ok: true,
        json: async () => ({ ...config, default_location_id: 32 }),
      };
    }),
  );
  render(<GrocySettings />);
  const retry = await screen.findByRole("button", { name: "重新读取位置" });
  expect(screen.getByLabelText(/默认入库位置/)).toHaveValue(32);
  offline = false;
  fireEvent.click(retry);
  const select = await screen.findByRole("combobox", { name: "默认入库位置" });
  expect(select).toHaveValue("32");
  expect(
    screen.getByRole("option", { name: /当前保存的位置 #32/ }),
  ).toBeVisible();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "厨房" } });
  expect(screen.queryByRole("option", { name: /地下室/ })).toBeNull();
  fireEvent.change(select, { target: { value: "2" } });
  fireEvent.change(search, { target: { value: "#8" } });
  expect(screen.getByRole("option", { name: /地下室/ })).toBeVisible();
  expect(select).toHaveValue("2");
  fireEvent.change(select, { target: { value: "" } });
  expect(select).toHaveValue("");
});

it("不兼容版本仍显示各项结果，无版本号及权限清单时给出可识别结果", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => ({
      ok: true,
      json: async () =>
        path.endsWith("/check")
          ? { version: "", compatible: false, write_permission: "未执行写入" }
          : { ...config, enabled: false },
    })),
  );
  render(<GrocySettings />);
  fireEvent.click(
    await screen.findByRole("button", { name: "测试已保存连接" }),
  );
  expect(await screen.findByText(/版本未知/)).toHaveTextContent(
    "暂仅支持 Grocy 4.x",
  );
});
