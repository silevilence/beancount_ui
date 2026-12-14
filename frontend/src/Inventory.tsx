import { useEffect, useRef, useState } from "react";
import { api, reasonOf } from "./api";
import { stampOf } from "./format";
import { Chip, Notice } from "./ui";
import MasterData from "./MasterData";
import StockLog from "./StockLog";
import StockActionEditor from "./StockActionEditor";
import OperationStatus, {
  updateStockOperation,
  type StockOperation,
} from "./OperationStatus";

export interface Product {
  id: number;
  name: string;
  qu_id_stock: number;
  qu_id_purchase: number;
  location_id: number;
  min_stock_amount: string;
  default_best_before_days?: number;
  default_consume_location_id?: number;
  enable_tare_weight_handling?: number;
  parent_product_id?: number | null;
  no_own_stock?: number | string;
  active?: number | string;
  product_group_id?: number | null;
  quick_consume_amount?: number | string;
  quick_open_amount?: number | string;
}
export interface Named {
  id: number;
  name: string;
}
export interface InventoryData {
  purchase_quantities?: Record<
    string,
    {
      pending: string;
      received_unsynced: string;
      order_ids: string[];
      order_labels?: Record<string, string>;
      order_pending?: Record<string, string>;
    }
  >;
  currency: string;
  instance_id: string;
  updated_at: string;
  products: Product[];
  locations: Named[];
  units: Named[];
  shopping_locations: Named[];
  product_groups?: Named[];
  conversions: {
    id: number;
    product_id: number | null;
    from_qu_id: number;
    to_qu_id: number;
    factor: string;
  }[];
  stock: {
    product_id: number;
    amount: string;
    amount_opened?: string;
    amount_aggregated?: string;
    amount_opened_aggregated?: string;
    is_aggregated_amount?: boolean | number | string;
    best_before_date?: string;
    product: Product;
  }[];
  alerts: Record<
    string,
    { id?: number; product_id?: number; product?: Product }[]
  >;
}
export interface StockEntry {
  id: number;
  stock_id: string;
  amount: string;
  opened_date?: string;
  open?: number;
  best_before_date: string;
  location_id: number;
  price?: string;
}
interface ProductView {
  details: Record<string, unknown>;
  entries: StockEntry[];
  updated_at: string;
}
export function nameOf(rows: Named[], id: number) {
  return rows.find((r) => String(r.id) === String(id))?.name ?? String(id);
}

/** Keep ancestor context when filtering; use Grocy's aggregate without summing it twice. */
export function inventoryTree(
  data: InventoryData,
  query: string,
  showAll: boolean,
) {
  const products = new Map(data.products.map((p) => [String(p.id), p]));
  const children = (id: number) =>
    data.products.filter(
      (p) => String(p.parent_product_id) === String(id) && p.id !== id,
    );
  function totals(
    p: Product,
    seen = new Set<string>(),
  ): { amount: number; opened: number } {
    if (seen.has(String(p.id))) return { amount: 0, opened: 0 };
    const next = new Set(seen).add(String(p.id));
    const s = data.stock.find(
      (s) => String(s.product_id ?? s.product?.id) === String(p.id),
    );
    const own = {
      amount: Number(s?.amount ?? 0),
      opened: Number(s?.amount_opened ?? 0),
    };
    const sum = children(p.id)
      .filter((c) => String(c.qu_id_stock) === String(p.qu_id_stock))
      .reduce((acc, c) => {
        const child = totals(c, next);
        return {
          amount: acc.amount + child.amount,
          opened: acc.opened + child.opened,
        };
      }, own);
    const aggregate =
      children(p.id).length > 0 || Number(s?.is_aggregated_amount) === 1;
    return {
      amount: Number(
        (aggregate ? s?.amount_aggregated : undefined) ?? sum.amount,
      ),
      opened: Number(
        (aggregate ? s?.amount_opened_aggregated : undefined) ?? sum.opened,
      ),
    };
  }
  const visible = new Set<string>();
  for (const p of data.products) {
    const alert = Object.values(data.alerts).some((rows) =>
      rows.some(
        (a) => String(a.product_id ?? a.product?.id ?? a.id) === String(p.id),
      ),
    );
    if (!(
      showAll ||
      query.trim() ||
      Number(data.purchase_quantities?.[String(p.id)]?.pending) > 0 ||
      Number(data.purchase_quantities?.[String(p.id)]?.received_unsynced) > 0 ||
      totals(p).amount > 0 ||
      Number(p.min_stock_amount) > 0 ||
      alert
    ))
      continue;
    let match: Product | undefined = p;
    const searched = new Set<string>();
    while (
      match &&
      !searched.has(String(match.id)) &&
      !`${match.name} ${match.id}`.toLowerCase().includes(query.toLowerCase())
    ) {
      searched.add(String(match.id));
      match = products.get(String(match.parent_product_id));
    }
    if (!match || searched.has(String(match.id))) continue;
    let current: Product | undefined = p;
    const seen = new Set<string>();
    while (current && !seen.has(String(current.id))) {
      seen.add(String(current.id));
      visible.add(String(current.id));
      current = products.get(String(current.parent_product_id));
    }
  }
  const result: {
    product: Product;
    depth: number;
    amount: number;
    opened: number;
    parent: boolean;
  }[] = [];
  const visited = new Set<string>();
  function walk(p: Product, depth: number) {
    if (visited.has(String(p.id)) || !visible.has(String(p.id))) return;
    visited.add(String(p.id));
    result.push({
      product: p,
      depth,
      ...totals(p),
      parent: children(p.id).length > 0,
    });
    children(p.id).forEach((c) => walk(c, depth + 1));
  }
  data.products
    .filter((p) => !products.has(String(p.parent_product_id)))
    .forEach((p) => walk(p, 0));
  data.products.forEach((p) => walk(p, 0)); // Broken or cyclic external hierarchy stays accessible.
  return result;
}
export default function Inventory({
  onPurchase,
  onOrder,
  onSettings,
  initialProductId,
  initialStockId,
  initialLocationId,
  initialOperation,
}: {
  initialProductId?: number;
  initialStockId?: string;
  initialLocationId?: number;
  initialOperation?: string;
  onPurchase?: (product: Product, inventory: InventoryData) => void;
  onOrder?: (id: string) => void;
  onSettings?: () => void;
}) {
  const [data, setData] = useState<InventoryData>();
  const [selected, setSelected] = useState<Product>();
  const [detail, setDetail] = useState<ProductView>();
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [collapsed, setCollapsed] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [busy, setBusy] = useState(false);
  const [manage, setManage] = useState<"products" | "base" | "edit">();
  const [notice, setNotice] = useState("");
  const [alertFilter, setAlertFilter] = useState("");
  const [opsError, setOpsError] = useState("");
  const opsSequence = useRef(0);
  const returnScroll = useRef({ page: 0, panel: 0 });
  const [batchAction, setBatchAction] = useState<{
    stockId: string;
    locationId: number;
    action: string;
  }>();
  const [actionLocked, setActionLocked] = useState(false);
  const actionPanel = useRef<HTMLDivElement>(null);
  const openedLink = useRef("");
  const activeProduct = useRef<number | undefined>(undefined);
  async function loadOperations() {
    const seq = ++opsSequence.current;
    try {
      const ops = await api<StockOperation[]>("/grocy/operations");
      if (seq === opsSequence.current) {
        setOperations(Array.isArray(ops) ? ops : []);
        setOpsError("");
      }
    } catch (e) {
      if (seq === opsSequence.current) setOpsError(reasonOf(e));
    }
  }
  const [showLog, setShowLog] = useState(false);
  const [operations, setOperations] = useState<StockOperation[]>([]);
  const refreshSequence = useRef(0);
  const sequence = useRef(0);
  const detailPanel = useRef<HTMLElement>(null);
  const productList = useRef<HTMLElement>(null);
  useEffect(() => {
    if (detailPanel.current) detailPanel.current.scrollTop = 0;
    if (selected && window.matchMedia?.("(max-width: 760px)").matches)
      detailPanel.current?.scrollIntoView?.({ block: "start" });
  }, [selected?.id]);
  async function refresh() {
    const seq = ++refreshSequence.current;
    setBusy(true);
    setError("");
    try {
      const inventory = await api<InventoryData>("/grocy/inventory");
      if (seq !== refreshSequence.current) return;
      setData(inventory);
      const active = inventory.products.find(
        (p) => String(p.id) === String(activeProduct.current),
      );
      setSelected(active);
      await Promise.all([
        loadOperations(),
        active ? loadDetail(active.id) : undefined,
      ]);
    } catch (e) {
      if (seq === refreshSequence.current) setError(reasonOf(e));
    } finally {
      if (seq === refreshSequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      ++sequence.current;
    };
  }, []);
  async function pick(product: Product) {
    if (
      product.id === selected?.id &&
      window.matchMedia?.("(max-width: 760px)").matches
    )
      detailPanel.current?.scrollIntoView?.({ block: "start" });
    if (activeProduct.current !== product.id) setBatchAction(undefined);
    activeProduct.current = product.id;
    setSelected(product);
    setDetail(undefined);
    await loadDetail(product.id);
  }
  async function loadDetail(id: number) {
    const seq = ++sequence.current;
    setDetailError("");
    try {
      const v = await api<ProductView>(`/grocy/products/${id}`);
      if (seq === sequence.current) setDetail(v);
    } catch (e) {
      if (seq === sequence.current) {
        setDetail(undefined);
        setDetailError(reasonOf(e));
      }
    }
  }
  function has(kind: string, id: number) {
    return data?.alerts[kind]?.some(
      (a) => String(a.product_id ?? a.product?.id ?? a.id) === String(id),
    );
  }
  const linkProduct =
    initialProductId ??
    operations.find((o) => o.id === initialOperation)?.product_id;
  useEffect(() => {
    const token = [
      linkProduct,
      initialStockId,
      initialLocationId,
      initialOperation,
    ].join("/");
    if (!data || !linkProduct || openedLink.current === token) return;
    openedLink.current = token;
    const p = data.products.find((p) => String(p.id) === String(linkProduct));
    if (!p) {
      setNotice("关联产品已不在当前目录");
      return;
    }
    setShowAll(true);
    void pick(p);
  }, [data, linkProduct, initialStockId, initialLocationId, initialOperation]);
  useEffect(() => {
    if (initialOperation && detail)
      document
        .getElementById("stock-op-" + initialOperation)
        ?.scrollIntoView?.({ block: "center" });
  }, [initialOperation, detail, operations]);
  const alertOptions = [
    ["missing_products", "缺货"],
    ["due_products", "临期"],
    ["overdue_products", "已过最佳食用期"],
    ["expired_products", "已过期"],
  ];
  let hiddenBelow = Infinity;
  const rows = (data ? inventoryTree(data, query.trim(), showAll) : []).filter(
    (row) => {
      if (alertFilter) return has(alertFilter, row.product.id);
      if (row.depth > hiddenBelow) return false;
      hiddenBelow =
        !query && collapsed.includes(row.product.id) ? row.depth : Infinity;
      return true;
    },
  );
  const distribution = new Map<number, number>();
  for (const entry of detail?.entries ?? []) {
    distribution.set(
      entry.location_id,
      (distribution.get(entry.location_id) ?? 0) + Number(entry.amount),
    );
  }
  const visibleSelected = rows.some((r) => r.product.id === selected?.id);
  function showManagement(value: typeof manage) {
    returnScroll.current = {
      page: window.scrollY,
      panel: detailPanel.current?.scrollTop ?? 0,
    };
    setNotice("");
    setManage(value);
  }
  function leaveManagement(message?: string) {
    setManage(undefined);
    setNotice(message ?? "");
    requestAnimationFrame(() => {
      window.scrollTo?.(0, returnScroll.current.page);
      if (detailPanel.current)
        detailPanel.current.scrollTop = returnScroll.current.panel;
    });
  }
  if (manage && data)
    return (
      <>
        {error && (
          <Notice tone="error">
            {error}
            <button onClick={() => void refresh()}>重试读取资料</button>
          </Notice>
        )}
        <MasterData
          data={data}
          section={manage === "base" ? "base" : "products"}
          initialProduct={manage === "edit" ? selected : undefined}
          onChanged={refresh}
          onClose={leaveManagement}
          onViewProduct={(p) => {
            setManage(undefined);
            setNotice("");
            setQuery(p.name);
            setAlertFilter("");
            void pick(p);
            requestAnimationFrame(() =>
              detailPanel.current?.scrollIntoView?.({ block: "start" }),
            );
          }}
        />
      </>
    );
  return (
    <section className="settings-page inventory-page">
      <header className="page-heading">
        <p className="eyebrow">STOCK / 家中库存</p>
        <h1>库存管理</h1>
        <p className="muted">
          下单不会增加库存。收到商品后，在订单页确认收货。
        </p>
        <button
          disabled={busy}
          onClick={() => {
            void refresh();
          }}
        >
          {busy ? "正在读取…" : "刷新库存"}
        </button>
        {data && <small> · 更新于 {stampOf(data.updated_at)}</small>}
      </header>
      {error && (
        <Notice
          tone="error"
          action={
            onSettings && (
              <button className="ghost small" onClick={onSettings}>
                检查库存连接设置
              </button>
            )
          }
        >
          {error}
          {data && "。以下是旧数据，无法确认最新库存。"}
        </Notice>
      )}
      {notice && <Notice>{notice}</Notice>}
      {opsError && (
        <Notice tone="warn">
          操作历史读取失败：{opsError}{" "}
          <button onClick={() => void loadOperations()}>重试操作历史</button>
        </Notice>
      )}
      <div className="toolbar">
        <button
          className="ghost"
          disabled={!data || !!error}
          onClick={() => showManagement("products")}
        >
          产品管理
        </button>
        <button
          className="ghost"
          disabled={!data || !!error}
          onClick={() => showManagement("base")}
        >
          基础资料
        </button>
      </div>
      <label className="field">
        搜索产品
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="名称或产品编号"
        />
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={showAll}
          onChange={(e) => setShowAll(e.target.checked)}
        />
        显示全部产品
      </label>
      {data && (
        <label className="field">
          筛选告警
          <select
            value={alertFilter}
            onChange={(e) => setAlertFilter(e.target.value)}
          >
            <option value="">全部状态</option>
            {alertOptions.map(([key, label]) => (
              <option key={key} value={key}>
                {label}（{data.alerts[key]?.length ?? 0}）
              </option>
            ))}
          </select>
        </label>
      )}
      {data && (
        <div className="inventory-grid">
          <section className="panel card" ref={productList}>
            <h2>产品与告警</h2>
            {!data.products.length && (
              <p className="muted">暂无产品，请先建立产品资料。</p>
            )}
            {!!data.products.length && !rows.length && (
              <p className="muted">
                {query || alertFilter
                  ? "没有符合当前筛选的产品。"
                  : "暂无有库存或告警的产品，可开启“显示全部产品”。"}
              </p>
            )}
            <div role="tree" aria-label="产品库存树">
              {rows.map(({ product: p, depth, amount, opened, parent }) => {
                const expiry = data.stock.find(
                  (s) => String(s.product_id) === String(p.id),
                )?.best_before_date;
                return (
                  <article
                    className={`inventory-row${depth ? " inventory-child" : ""}`}
                    role="treeitem"
                    aria-level={depth + 1}
                    aria-expanded={
                      parent && !alertFilter
                        ? !collapsed.includes(p.id) || !!query
                        : undefined
                    }
                    style={{ marginLeft: `${depth * 1.25}rem` }}
                    key={p.id}
                  >
                    <div className="inventory-title">
                      {parent && !query && !alertFilter && (
                        <button
                          className="ghost small"
                          aria-label={`${collapsed.includes(p.id) && !query ? "展开" : "收起"}${p.name}`}
                          onClick={() =>
                            setCollapsed((ids) =>
                              ids.includes(p.id)
                                ? ids.filter((id) => id !== p.id)
                                : [...ids, p.id],
                            )
                          }
                        >
                          {collapsed.includes(p.id) && !query ? "▸" : "▾"}
                        </button>
                      )}
                      <button
                        className="ghost"
                        onClick={() => void pick(p)}
                        aria-pressed={selected?.id === p.id}
                      >
                        {p.name}
                      </button>
                    </div>
                    <strong>
                      {parent ? "含子产品合计 " : ""}
                      {amount} {nameOf(data.units, p.qu_id_stock)}
                    </strong>
                    <small>
                      已开封 {opened} · 默认入库位置：
                      {nameOf(data.locations, p.location_id)}
                    </small>
                    {p.id === selected?.id && distribution.size > 0 && (
                      <small>
                        实际存放：
                        {Array.from(
                          distribution,
                          ([id, qty]) =>
                            nameOf(data.locations, id) +
                            " " +
                            qty.toLocaleString("zh-CN", {
                              maximumFractionDigits: 8,
                            }) +
                            " " +
                            nameOf(data.units, p.qu_id_stock),
                        ).join("、")}
                      </small>
                    )}
                    {data.purchase_quantities?.[String(p.id)] && (
                      <div className="muted small">
                        <p>
                          已购买待收货{" "}
                          {data.purchase_quantities[String(p.id)].pending}{" "}
                          {nameOf(data.units, p.qu_id_stock)} · 已收货未入库确认{" "}
                          {
                            data.purchase_quantities[String(p.id)]
                              .received_unsynced
                          }
                        </p>
                        {data.purchase_quantities[String(p.id)].order_ids.map(
                          (id) => (
                            <button
                              key={id}
                              className="ghost small"
                              onClick={() => onOrder?.(id)}
                            >
                              查看订单{" "}
                              {data.purchase_quantities?.[String(p.id)]
                                ?.order_labels?.[id] || id.slice(0, 8)}
                              {data.purchase_quantities?.[String(p.id)]
                                ?.order_pending?.[id] != null &&
                                " · 待收 " +
                                  data.purchase_quantities[String(p.id)]
                                    .order_pending?.[id] +
                                  " " +
                                  nameOf(data.units, p.qu_id_stock)}
                            </button>
                          ),
                        )}
                      </div>
                    )}
                    {expiry && (
                      <small>
                        最近到期：{expiry.replace("2999-12-31", "不过期")}
                      </small>
                    )}
                    <div className="inventory-alerts">
                      {has("missing_products", p.id) && (
                        <>
                          <Chip tone="warn">缺货 / 低于最低库存</Chip>
                          {onPurchase && !Number(p.no_own_stock) && (
                            <button
                              className="ghost small"
                              disabled={!!error}
                              onClick={() => onPurchase(p, data)}
                            >
                              购买
                            </button>
                          )}
                        </>
                      )}
                      {has("due_products", p.id) && (
                        <Chip tone="warn">临期</Chip>
                      )}
                      {has("overdue_products", p.id) && (
                        <Chip tone="danger">已过最佳食用期</Chip>
                      )}
                      {has("expired_products", p.id) && (
                        <Chip tone="danger">已过期</Chip>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
          <section
            ref={detailPanel}
            className="panel card inventory-detail"
            aria-label="库存操作与批次详情"
            tabIndex={0}
          >
            {selected && !visibleSelected ? (
              <p className="muted">
                从当前筛选结果中选择产品，再查看批次或操作。
              </p>
            ) : (
              <>
                <h2>{selected?.name ?? "批次详情"}</h2>
                {selected && (
                  <button
                    className="ghost small"
                    disabled={!!error}
                    onClick={() => showManagement("edit")}
                  >
                    编辑{selected.name}
                  </button>
                )}
                <button
                  className="ghost small receipt-back"
                  onClick={() =>
                    productList.current?.scrollIntoView?.({ block: "start" })
                  }
                >
                  返回产品列表
                </button>
                {selected && (
                  <>
                    <button
                      className="ghost"
                      aria-expanded={showLog}
                      aria-controls="product-stock-log"
                      onClick={() => setShowLog(!showLog)}
                    >
                      {showLog ? "收起库存日志" : "查看该产品库存日志"}
                    </button>
                    {showLog && (
                      <div id="product-stock-log">
                        <StockLog
                          product={selected}
                          unit={nameOf(data.units, selected.qu_id_stock)}
                          locations={data.locations}
                        />
                      </div>
                    )}
                  </>
                )}
                {!selected && (
                  <p className="muted">
                    选择产品，查看每个位置的数量、开封与保质期。
                  </p>
                )}
                {detailError && (
                  <Notice
                    tone="error"
                    action={
                      selected && (
                        <button
                          className="ghost small"
                          onClick={() => void pick(selected)}
                        >
                          重试产品详情
                        </button>
                      )
                    }
                  >
                    {detailError}。详情不可用，请重试。
                  </Notice>
                )}
                {selected && !detail && !detailError && <p>正在读取批次…</p>}
                {selected && detail && (
                  <>
                    {detail.entries.length > 0 && (
                      <p>
                        当前批次合计{" "}
                        {detail.entries
                          .reduce((sum, e) => sum + Number(e.amount), 0)
                          .toLocaleString("zh-CN", {
                            maximumFractionDigits: 8,
                          })}{" "}
                        {nameOf(data.units, selected.qu_id_stock)}
                      </p>
                    )}
                    {!detail.entries.length && (
                      <p className="muted">当前无库存批次。</p>
                    )}
                    {actionLocked && (
                      <p role="status">
                        请先在下方处理当前库存操作，再选择其他批次。
                      </p>
                    )}
                    {detail.entries.map((e) => (
                      <article className="inventory-row" key={e.id}>
                        <strong>
                          {e.amount}{" "}
                          {selected && nameOf(data.units, selected.qu_id_stock)}
                        </strong>
                        <span>
                          {nameOf(data.locations, e.location_id)} · 批次{" "}
                          {e.stock_id}
                        </span>
                        <small>
                          保质期{" "}
                          {e.best_before_date === "2999-12-31"
                            ? "不过期"
                            : e.best_before_date}{" "}
                          ·{" "}
                          {Number(e.open)
                            ? `已开封 ${e.opened_date ?? ""}`
                            : "未开封"}
                        </small>
                        {selected &&
                          !Number(selected.no_own_stock) &&
                          !Number(selected.enable_tare_weight_handling) &&
                          !error && (
                            <div className="toolbar">
                              {[
                                ["consume", "消耗"],
                                ["open", "开封"],
                                ["transfer", "转移"],
                              ]
                                .filter(
                                  ([key]) => key !== "open" || !Number(e.open),
                                )
                                .map(([action, label]) => (
                                  <button
                                    className="ghost small"
                                    key={action}
                                    disabled={actionLocked}
                                    onClick={() => {
                                      setBatchAction({
                                        action,
                                        stockId: e.stock_id,
                                        locationId: e.location_id,
                                      });
                                      requestAnimationFrame(() =>
                                        actionPanel.current?.scrollIntoView?.({
                                          block: "center",
                                        }),
                                      );
                                    }}
                                  >
                                    {label}这批
                                  </button>
                                ))}
                            </div>
                          )}
                      </article>
                    ))}
                    {selected &&
                      Number(selected.enable_tare_weight_handling) > 0 && (
                        <Notice>此产品按皮重管理，请在 Grocy 中操作。</Notice>
                      )}
                    {selected && Number(selected.no_own_stock) > 0 && (
                      <p>
                        此产品汇总子产品库存，请选择可操作的子产品。
                        {data.products
                          .filter(
                            (p) =>
                              String(p.parent_product_id) ===
                              String(selected.id),
                          )
                          .map((p) => (
                            <button
                              className="ghost small"
                              key={p.id}
                              onClick={() => {
                                setQuery("");
                                setAlertFilter("");
                                setShowAll(true);
                                setCollapsed([]);
                                void pick(p);
                              }}
                            >
                              {p.name}的批次
                            </button>
                          ))}
                      </p>
                    )}
                    <div ref={actionPanel}>
                      {selected &&
                        !Number(selected.no_own_stock) &&
                        !Number(selected.enable_tare_weight_handling) &&
                        !error &&
                        !detailError && (
                          <StockActionEditor
                            key={selected.id}
                            product={selected}
                            data={data}
                            entries={detail.entries}
                            history={operations}
                            onPreviewCancelled={(operation) =>
                              setOperations((previous) =>
                                updateStockOperation(previous, operation),
                              )
                            }
                            onLockChange={setActionLocked}
                            batchAction={batchAction}
                            initialStockId={
                              String(selected.id) === String(initialProductId)
                                ? initialStockId
                                : undefined
                            }
                            initialLocationId={
                              String(selected.id) === String(initialProductId)
                                ? initialLocationId
                                : undefined
                            }
                            onChanged={refresh}
                          />
                        )}
                    </div>
                    <OperationStatus
                      anchor
                      inventory={data}
                      operations={operations.filter(
                        (o) =>
                          String(o.product_id) === String(selected?.id) &&
                          o.status !== "draft" &&
                          !o.evidence?.cancelled_preview,
                      )}
                      onChanged={async (operation) => {
                        setOperations((previous) =>
                          updateStockOperation(previous, operation),
                        );
                        await refresh();
                      }}
                    />
                  </>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
