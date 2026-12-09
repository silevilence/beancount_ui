import { useEffect, useState } from "react";
import { api, post, reasonOf } from "./api";
import { Notice } from "./ui";
import { syncLabels } from "./OperationStatus";
import type { ReceiptOptions } from "./receiptDraft";

export interface GrocyConfig {
  url: string;
  enabled: boolean;
  key_configured: boolean;
  instance_id: string;
  default_location_id: number | null;
  default_best_before_days: number | null;
}
interface ConnectionCheck {
  version: string;
  compatible: boolean;
  write_permission: string;
  checks: Record<string, { available: boolean; code: string; message: string }>;
}
const permissionNames: Record<string, string> = {
  "system/info": "服务版本",
  stock: "库存数量",
  "stock/volatile": "库存告警",
  "objects/products": "产品目录",
  "objects/locations": "存放位置",
  "objects/quantity_units": "库存单位",
  "objects/quantity_unit_conversions": "单位换算",
  "objects/shopping_locations": "采购地点",
  "objects/product_groups": "产品分类",
  "objects/stock_log?limit=1": "库存日志",
};
interface Bindings {
  locked: boolean;
  items: {
    order_id: string;
    item_id: string;
    name: string;
    product_id: number;
  }[];
  operations: {
    id: string;
    product_id: number;
    status: string;
    needs_review: boolean;
  }[];
}
export default function GrocySettings({
  onProduct,
  onOrder,
  onOperation,
}: {
  onProduct?: (id: number) => void;
  onOrder?: (id: string) => void;
  onOperation?: (id: string, productId: number) => void;
} = {}) {
  const [check, setCheck] = useState<ConnectionCheck>();
  const [bindings, setBindings] = useState<Bindings>();
  const [saved, setSaved] = useState<GrocyConfig>();
  const [form, setForm] = useState<GrocyConfig>();
  const [key, setKey] = useState("");
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [locations, setLocations] = useState<ReceiptOptions["locations"]>();
  const [products, setProducts] = useState<ReceiptOptions["products"]>([]);
  const [locationError, setLocationError] = useState("");
  const [locationQuery, setLocationQuery] = useState("");
  const [locationAttempt, setLocationAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    api<GrocyConfig>("/grocy/config")
      .then((v) => {
        if (live) {
          setSaved(v);
          setForm(v);
        }
      })
      .catch((e) => {
        if (live) setError(reasonOf(e));
      });
    return () => {
      live = false;
    };
  }, [loadAttempt]);
  const useSavedConnection =
    !!saved?.enabled && saved.key_configured && form?.url === saved.url;
  useEffect(() => {
    const controller = new AbortController();
    setLocations(undefined);
    setProducts([]);
    setLocationError("");
    setLocationQuery("");
    if (useSavedConnection) {
      api<ReceiptOptions>("/fulfillment/receipt/options", {
        signal: controller.signal,
      })
        .then((options) => {
          if (!Array.isArray(options.locations))
            throw new Error("未收到位置清单");
          if (!controller.signal.aborted) {
            setLocations(options.locations);
            setProducts(options.products ?? []);
          }
        })
        .catch((cause) => {
          if (!controller.signal.aborted) setLocationError(reasonOf(cause));
        });
    }
    return () => controller.abort();
  }, [saved, useSavedConnection, locationAttempt]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    setCheck(undefined);
    try {
      await work();
    } catch (e) {
      setError(reasonOf(e));
    } finally {
      setBusy(false);
    }
  }
  const checks = Object.entries(check?.checks ?? {});
  const unreadable = checks
    .filter(([, result]) => !result.available)
    .map(([path]) => permissionNames[path] ?? path);
  return (
    <>
      {error && (
        <Notice
          tone="error"
          action={
            !saved && (
              <button onClick={() => setLoadAttempt((n) => n + 1)}>
                重试读取配置
              </button>
            )
          }
        >
          {error}
        </Notice>
      )}
      {message && <Notice>{message}</Notice>}
      {check && (
        <section aria-label="连接检查结果">
          <Notice tone={check.compatible ? undefined : "warn"}>
            Grocy {check.version || "版本未知"} ·{" "}
            {check.compatible
              ? "版本属于适配范围"
              : "暂仅支持 Grocy 4.x，请核对版本"}{" "}
            · {check.write_permission}
          </Notice>
          <p>
            {unreadable.length
              ? "当前无法读取：" + unreadable.join("、")
              : checks.length
                ? "已检查的读取权限均可用。"
                : "未收到各项读取权限的结果。"}
          </p>
          <details>
            <summary>查看接口权限明细</summary>
            <ul>
              {checks.map(([path, result]) => (
                <li key={path}>
                  {path}：
                  {result.available
                    ? "可读取"
                    : `${result.message}（${result.code}）`}
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}
      <button
        className="ghost"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setBindings(await api<Bindings>("/grocy/bindings"));
          })
        }
      >
        查看实例关联与待处理操作
      </button>
      {bindings && (
        <section aria-label="实例关联">
          <p>
            {bindings.locked
              ? "实例已绑定，不能直接更换地址。"
              : "尚未绑定，可在设置中更换实例。"}
            历史记录不会迁移；已有绑定的地址迁移需停写、备份并核对同一数据库，不支持把旧产品
            ID 重新绑定到另一实例。
          </p>
          {!!bindings.items.length && (
            <>
              <p className="muted small">订单商品关联</p>
              <ul>
                {bindings.items.map((i) => (
                  <li key={`${i.order_id}:${i.item_id}`}>
                    订单 {i.order_id} · {i.name} · Grocy #{i.product_id}
                    {onOrder && (
                      <button
                        className="ghost small"
                        onClick={() => onOrder(i.order_id)}
                      >
                        查看订单
                      </button>
                    )}
                    {onProduct && (
                      <button
                        className="ghost small"
                        onClick={() => onProduct(i.product_id)}
                      >
                        查看商品库存
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!!bindings.operations.length && (
            <>
              <p className="muted small">库存操作记录</p>
              <ul>
                {bindings.operations.map((o) => (
                  <li key={o.id}>
                    操作 {o.id} · Grocy #{o.product_id} ·{" "}
                    {
                      products.find(
                        (p) => Number(p.id) === Number(o.product_id),
                      )?.name
                    }{" "}
                    {syncLabels[o.status] ?? o.status}
                    {o.needs_review ? " · 待处理" : " · 历史记录"}
                    {o.needs_review && onOperation && (
                      <button
                        className="ghost small"
                        onClick={() => onOperation(o.id, o.product_id)}
                      >
                        核对这项操作
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {!bindings.items.length && !bindings.operations.length && (
            <p>
              没有订单商品或库存操作记录。实例保护也可能来自历史主数据操作，请核对状态备份。
            </p>
          )}
        </section>
      )}
      {form && (
        <fieldset disabled={busy} className="grocy-form">
          <label>
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />{" "}
            启用库存联动
          </label>
          <label>
            Grocy 实例地址
            <input
              type="url"
              value={form.url}
              placeholder="http://grocy:80/子路径"
              onChange={(e) => setForm({ ...form, url: e.target.value })}
            />
          </label>
          <label>
            API Key{" "}
            {saved?.key_configured ? "（已配置，留空保留）" : "（未配置）"}
            <input
              type="password"
              autoComplete="new-password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={clear}
              onChange={(e) => {
                setClear(e.target.checked);
                if (e.target.checked) setForm({ ...form, enabled: false });
              }}
            />{" "}
            清除已保存 Key
          </label>
          {locations ? (
            <>
              <label>
                搜索位置名称或编号
                <input
                  type="search"
                  value={locationQuery}
                  onChange={(e) => setLocationQuery(e.target.value)}
                />
              </label>
              <label>
                默认入库位置
                <select
                  aria-label="默认入库位置"
                  value={form.default_location_id ?? ""}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      default_location_id: e.target.value
                        ? Number(e.target.value)
                        : null,
                    })
                  }
                >
                  <option value="">使用产品默认位置</option>
                  {form.default_location_id != null &&
                    !locations.some(
                      (l) => Number(l.id) === form.default_location_id,
                    ) && (
                      <option value={form.default_location_id}>
                        当前保存的位置 #{form.default_location_id}
                        （清单中未找到）
                      </option>
                    )}
                  {locations
                    .filter(
                      (l) =>
                        Number(l.id) === form.default_location_id ||
                        `${l.name} #${l.id}`
                          .toLowerCase()
                          .includes(locationQuery.trim().toLowerCase()),
                    )
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} · #{l.id}
                      </option>
                    ))}
                </select>
              </label>
            </>
          ) : (
            <label>
              默认入库位置 ID（留空使用产品默认）
              <input
                type="number"
                min="1"
                value={form.default_location_id ?? ""}
                onChange={(e) =>
                  setForm({
                    ...form,
                    default_location_id: e.target.value
                      ? Number(e.target.value)
                      : null,
                  })
                }
              />
            </label>
          )}
          {locationError && (
            <Notice
              tone="warn"
              action={
                <button onClick={() => setLocationAttempt((n) => n + 1)}>
                  重新读取位置
                </button>
              }
            >
              位置清单读取失败：{locationError}。仍可按编号设置。
            </Notice>
          )}
          {!useSavedConnection && (
            <small>保存并启用 Grocy 连接后，可直接按名称选择位置。</small>
          )}
          <label>
            默认保质期天数（留空使用产品默认）
            <input
              type="number"
              min="0"
              value={form.default_best_before_days ?? ""}
              onChange={(e) =>
                setForm({
                  ...form,
                  default_best_before_days: e.target.value
                    ? Number(e.target.value)
                    : null,
                })
              }
            />
          </label>
          <div className="toolbar">
            <button
              onClick={() =>
                void run(async () => {
                  const v = await post<GrocyConfig>("/grocy/config", {
                    url: form.url,
                    enabled: form.enabled,
                    api_key: key || null,
                    clear_key: clear,
                    default_location_id: form.default_location_id,
                    default_best_before_days: form.default_best_before_days,
                  });
                  setBindings(undefined);
                  setSaved(v);
                  setForm(v);
                  setKey("");
                  setClear(false);
                  setMessage("Grocy 设置已保存");
                })
              }
            >
              保存 Grocy 设置
            </button>
            <button
              className="ghost"
              onClick={() => {
                setForm(saved);
                setKey("");
                setClear(false);
                setError("");
                setMessage("");
              }}
            >
              取消修改
            </button>
            <button
              className="ghost"
              onClick={() =>
                void run(async () => {
                  const v = await post<ConnectionCheck>("/grocy/check");
                  setCheck(v);
                })
              }
            >
              测试已保存连接
            </button>
          </div>
        </fieldset>
      )}
      <p className="muted small">
        由账本后端访问 Grocy。Key
        仅保存在后端状态目录；更换实例不会迁移旧产品关联。连接测试不会更改库存。
        位置资料可在「库存管理 → 基础资料 → 位置」查看。
      </p>
    </>
  );
}
